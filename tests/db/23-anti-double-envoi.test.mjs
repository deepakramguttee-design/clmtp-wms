// Anti double envoi : une cle (uuid) par validation. Meme cle + memes donnees = resultat d'origine sans
// rien reecrire ; donnees differentes = refus ; une operation refusee ne consomme pas la cle.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { demarrerBase } from './harness.mjs'

const SITE = 'claisse_rail'
const NB_ENVOIS = 8
const ATTENTE_MAX_MS = 10_000

/** Appel RPC en notation nommee, comme PostgREST. */
async function rpc(client, nom, args) {
  const cles = Object.keys(args)
  const valeurs = cles.map(c => (args[c] !== null && typeof args[c] === 'object' ? JSON.stringify(args[c]) : args[c]))
  const { rows } = await client.query(
    `SELECT to_jsonb(r) AS r FROM public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')}) r`, valeurs)
  return rows[0].r
}
const refuse = (promesse, code, hint) => assert.rejects(promesse, e => {
  assert.equal(e.code, code, e.message)
  assert.equal(e.hint, hint, e.message)
  return true
})

describe('23 — anti double envoi', { timeout: 120_000 }, () => {
  let base, mag, collegue, admin
  const appel = (nom, args, qui = mag) => base.commeUtilisateur(qui, c => rpc(c, nom, args))
  const stock = async article => (await base.sql(
    'SELECT stock FROM public.stock_overrides WHERE article_id = $1 AND site_id = $2', [article, SITE]))[0]?.stock
  const compter = async (table, colonne, valeur) => (await base.sql(
    `SELECT count(*)::int AS n FROM public.${table} WHERE ${colonne} = $1`, [valeur]))[0].n
  const nbCles = cle => compter('wms_cles_operation', 'cle', cle)
  const article = async (id, quantite = 20) => {
    await base.sql('INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ($1, $2, $3)', [id, SITE, quantite])
    return id
  }
  const creerOrdre = async (...articles) => (await appel('creer_ordre_reparation', { p_site: SITE, p_donnees: {
    machine: 'Bourreuse', pieces: articles.map(id => ({ id, name: id, qte: 2, sortie: false })) } })).id

  // Une preparation par fonction : arguments, article mouvemente, et effets attendus d'UN SEUL envoi.
  const CAS = {
    appliquer_mouvement: async id => ({
      args: { p_site: SITE, p_article_id: await article(id), p_article_name: 'Piece', p_type: 'entree', p_quantite: 3, p_prix_unitaire: 2.5, p_stock_initial: 5 },
      autre: { p_quantite: 4 },
      verifier: async () => {
        assert.equal(await stock(id), 23)
        assert.equal(await compter('mouvements', 'article_id', id), 1)
        assert.equal(await compter('lots_achat', 'article_id', id), 1)
      },
    }),
    appliquer_mouvements: async id => ({
      args: { p_site: SITE, p_type: 'sortie', p_lignes: [{ article_id: await article(id), quantite: 1, stock_initial: 5 }, { article_id: id, quantite: 2 }] },
      autre: { p_lignes: [{ article_id: id, quantite: 1 }] },
      verifier: async () => {
        assert.equal(await stock(id), 17)
        assert.equal(await compter('mouvements', 'article_id', id), 2)
      },
    }),
    creer_ordre_reparation: async id => ({
      args: { p_site: SITE, p_donnees: { machine: id, type_panne: 'Frein', pieces: [{ id: 'X', qte: 1 }] } },
      autre: { p_donnees: { machine: id, type_panne: 'Moteur' } },
      verifier: async () => assert.equal(await compter('ordres_reparation', 'machine', id), 1),
    }),
    sortir_piece_ordre: async id => {
      await article(id)
      return {
        args: { p_ordre_id: await creerOrdre(id, `${id}-BIS`), p_article_id: id },
        autre: { p_article_id: `${id}-BIS` },
        verifier: async () => {
          assert.equal(await stock(id), 18)
          assert.equal(await compter('mouvements', 'article_id', id), 1)
        },
      }
    },
  }

  before(async () => {
    base = await demarrerBase()
    mag = await base.creerUtilisateur({ role: 'magasinier', site: SITE })
    collegue = await base.creerUtilisateur({ role: 'magasinier', site: SITE })
    admin = await base.creerUtilisateur({ role: 'admin', site: SITE })
  })
  after(() => base?.arreter())

  for (const [nom, preparer] of Object.entries(CAS)) {
    test(`${nom} : rejeu sequentiel -> resultat d'origine, une seule ecriture`, async () => {
      const { args, verifier } = await preparer(`SEQ-${nom}`)
      const p_cle = randomUUID()
      const premier = await appel(nom, { ...args, p_cle })
      assert.deepEqual(await appel(nom, { ...args, p_cle }), premier)
      assert.deepEqual(await appel(nom, { ...args, p_cle }), premier)
      await verifier()
    })

    test(`${nom} : ${NB_ENVOIS} envois simultanes de la meme cle -> un seul enregistre, tous la meme reponse`, async () => {
      const { args, verifier } = await preparer(`SIM-${nom}`)
      const p_cle = randomUUID()
      // Les envois sont tous partis et bloques avant d'etre liberes : la simultaneite est certaine.
      const verrou = await base.pool.connect()
      let envois
      try {
        await verrou.query('BEGIN')
        await verrou.query('LOCK TABLE public.stock_overrides, public.ordres_reparation IN ACCESS EXCLUSIVE MODE')
        envois = Promise.all(Array.from({ length: NB_ENVOIS }, () => appel(nom, { ...args, p_cle })))
        envois.catch(() => {})
        const limite = Date.now() + ATTENTE_MAX_MS
        let bloques = 0
        while (bloques < NB_ENVOIS) {
          assert.ok(Date.now() < limite, `${bloques}/${NB_ENVOIS} envois bloques seulement`)
          bloques = (await base.sql(`SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE wait_event_type = 'Lock' AND query LIKE '%public.${nom}(%'`))[0].n
        }
      } finally {
        await verrou.query('ROLLBACK')
        verrou.release()
      }
      const reponses = await envois
      for (const r of reponses) assert.deepEqual(r, reponses[0])
      await verifier()
    })

    test(`${nom} : meme cle, donnees differentes -> refus CLE_REUTILISEE, rien d'ecrit`, async () => {
      const { args, autre, verifier } = await preparer(`DIF-${nom}`)
      const p_cle = randomUUID()
      await appel(nom, { ...args, p_cle })
      await refuse(appel(nom, { ...args, ...autre, p_cle }), 'WMS06', 'CLE_REUTILISEE')
      await verifier()
    })

    test(`${nom} : acces retire entre les deux envois -> refus, le resultat n'est pas rendu`, async () => {
      const { args, verifier } = await preparer(`ACC-${nom}`)
      const parti = await base.creerUtilisateur({ role: 'magasinier', site: SITE })
      const p_cle = randomUUID()
      await appel(nom, { ...args, p_cle }, parti)
      const changer = (role, site, actif) => base.sql(
        'UPDATE public.utilisateurs SET role = $2, site_id = $3, actif = $4 WHERE id = $1', [parti.id, role, site, actif])
      await changer('lecteur', SITE, true)
      await refuse(appel(nom, { ...args, p_cle }, parti), '42501', 'ROLE_INTERDIT')
      await changer('magasinier', SITE, false)
      await refuse(appel(nom, { ...args, p_cle }, parti), '42501', 'COMPTE_INACTIF')
      await changer('magasinier', 'stmf', true)
      const [code, hint] = nom === 'sortir_piece_ordre' ? ['WMS03', 'ORDRE_INTROUVABLE'] : ['42501', 'SITE_INTERDIT']
      await refuse(appel(nom, { ...args, p_cle }, parti), code, hint)
      await verifier()
    })

    test(`${nom} : cle NULL -> aucune cle enregistree`, async () => {
      const { args, verifier } = await preparer(`NUL-${nom}`)
      const avant = (await base.sql('SELECT count(*)::int AS n FROM public.wms_cles_operation'))[0].n
      await appel(nom, { ...args, p_cle: null })
      assert.equal((await base.sql('SELECT count(*)::int AS n FROM public.wms_cles_operation'))[0].n, avant)
      await verifier()
    })
  }

  test('sans cle : deux envois identiques restent deux mouvements (comportement actuel)', async () => {
    const id = await article('SANS-CLE')
    const args = { p_site: SITE, p_article_id: id, p_article_name: 'P', p_type: 'sortie', p_quantite: 1 }
    await appel('appliquer_mouvement', args)
    await appel('appliquer_mouvement', args)
    assert.equal(await stock(id), 18)
  })

  test('autre utilisateur avec la meme cle : operation independante, aucun resultat d\'autrui', async () => {
    const id = await article('AUTRE-UTIL')
    const args = { p_site: SITE, p_article_id: id, p_article_name: 'P', p_type: 'sortie', p_quantite: 1, p_cle: randomUUID() }
    const a = await appel('appliquer_mouvement', args)
    const b = await appel('appliquer_mouvement', args, collegue)
    assert.notEqual(b.mouvement.id, a.mouvement.id)
    assert.equal(await stock(id), 18)
    assert.equal(await nbCles(args.p_cle), 2)
  })

  test('meme cle sur une autre fonction -> refus, rien d\'ecrit', async () => {
    const id = await article('AUTRE-FN')
    const p_cle = randomUUID()
    await appel('appliquer_mouvement', { p_site: SITE, p_article_id: id, p_article_name: 'P', p_type: 'sortie', p_quantite: 1, p_cle })
    await refuse(appel('creer_ordre_reparation', { p_site: SITE, p_donnees: { machine: 'AUTRE-FN' }, p_cle }), 'WMS06', 'CLE_REUTILISEE')
    assert.equal(await compter('ordres_reparation', 'machine', 'AUTRE-FN'), 0)
  })

  test('reception : refus, correction, renvoi avec la meme cle -> enregistre une fois ; autre contenu ensuite -> refus', async () => {
    const id = await article('RECEPTION')
    const p_cle = randomUUID()
    const lot = (...quantites) => appel('appliquer_mouvements', { p_site: SITE, p_type: 'entree', p_num_bl: 'BL-R', p_cle,
      p_lignes: quantites.map(quantite => ({ article_id: id, quantite })) })
    await refuse(lot(1, 0), '22023', 'PARAMETRE_INVALIDE')
    const premier = await lot(1, 2)
    assert.deepEqual(await lot(1, 2), premier)
    for (const autre of [[1, 3], [3], [1, 2, 1], [2, 1]]) await refuse(lot(...autre), 'WMS06', 'CLE_REUTILISEE')
    assert.equal(await stock(id), 23)
    assert.equal(await compter('mouvements', 'article_id', id), 2)
  })

  test('refus (stock insuffisant) : cle non consommee, le nouvel essai passe une fois le stock recu', async () => {
    const id = await article('REFUS', 1)
    const p_cle = randomUUID()
    const cas = [
      ['appliquer_mouvement', { p_site: SITE, p_article_id: id, p_article_name: 'P', p_type: 'sortie', p_quantite: 2, p_cle }],
      ['appliquer_mouvements', { p_site: SITE, p_type: 'sortie', p_lignes: [{ article_id: id, quantite: 2 }], p_cle: randomUUID() }],
      ['sortir_piece_ordre', { p_ordre_id: await creerOrdre(id), p_article_id: id, p_cle: randomUUID() }],
    ]
    for (const [nom, args] of cas) {
      await refuse(appel(nom, args), 'WMS01', 'STOCK_INSUFFISANT')
      assert.equal(await nbCles(args.p_cle), 0)
    }
    await base.sql('UPDATE public.stock_overrides SET stock = 6 WHERE article_id = $1', [id])
    for (const [nom, args] of cas) await appel(nom, args)
    assert.equal(await stock(id), 0)
  })

  test('premier envoi annule pendant que le second attend : le second enregistre l\'operation', async () => {
    const id = await article('ANNULE')
    const args = { p_site: SITE, p_article_id: id, p_article_name: 'P', p_type: 'sortie', p_quantite: 1, p_cle: randomUUID() }
    let second
    await base.commeUtilisateur(mag, async c => {
      await c.query('BEGIN')
      await rpc(c, 'appliquer_mouvement', args)
      second = appel('appliquer_mouvement', args)
      second.catch(() => {})
      const limite = Date.now() + ATTENTE_MAX_MS
      while ((await base.sql(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock'`))[0].n === 0) {
        assert.ok(Date.now() < limite, 'le second envoi n\'attend pas le premier')
      }
      await c.query('ROLLBACK')
    })
    assert.equal((await second).stock, 19)
    assert.equal(await stock(id), 19)
  })

  test('stock_initial (valeur de catalogue, jamais saisie) peut changer entre les deux envois', async () => {
    const id = await article('INITIAL')
    const p_cle = randomUUID()
    const seul = { p_site: SITE, p_article_id: id, p_article_name: 'P', p_type: 'sortie', p_quantite: 1, p_cle }
    assert.deepEqual(await appel('appliquer_mouvement', { ...seul, p_stock_initial: 3 }), await appel('appliquer_mouvement', { ...seul, p_stock_initial: 9 }))
    const lot = n => ({ p_site: SITE, p_type: 'sortie', p_lignes: [{ article_id: id, quantite: 1, stock_initial: n }], p_cle: cleLot })
    const cleLot = randomUUID()
    assert.deepEqual(await appel('appliquer_mouvements', lot(3)), await appel('appliquer_mouvements', lot(9)))
    assert.equal(await stock(id), 18)
  })

  test('rejeu d\'une sortie de piece apres cloture de l\'ordre : resultat d\'origine', async () => {
    const id = await article('CLOS')
    const args = { p_ordre_id: await creerOrdre(id), p_article_id: id, p_cle: randomUUID() }
    const premier = await appel('sortir_piece_ordre', args)
    await base.sql(`UPDATE public.ordres_reparation SET statut = 'termine' WHERE id = $1`, [args.p_ordre_id])
    assert.deepEqual(await appel('sortir_piece_ordre', args), premier)
    assert.equal(await stock(id), 18)
  })

  test('table des cles : aucun droit client, RLS active sans politique, fonctions internes fermees', async () => {
    const [etat] = await base.sql(`SELECT c.relrowsecurity AS rls,
        (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS politiques,
        (SELECT count(*)::int FROM aclexplode(c.relacl) a WHERE a.grantee IN (0, 'anon'::regrole, 'authenticated'::regrole)) AS droits
      FROM pg_class c WHERE c.oid = 'public.wms_cles_operation'::regclass`)
    assert.deepEqual(etat, { rls: true, politiques: 0, droits: 0 })
    for (const qui of [mag, admin]) {
      await assert.rejects(base.commeUtilisateur(qui, c => c.query('SELECT * FROM public.wms_cles_operation')), { code: '42501' })
      await assert.rejects(base.commeUtilisateur(qui, c => c.query('DELETE FROM public.wms_cles_operation')), { code: '42501' })
    }
    const ouvertes = await base.sql(`SELECT proname FROM pg_proc WHERE proname IN ('wms_reserver_cle', 'wms_conclure_cle')
      AND has_function_privilege('authenticated', oid, 'EXECUTE')`)
    assert.deepEqual(ouvertes, [])
  })

  test('purge : une nouvelle cle emporte celles de plus de 30 jours, et elles seules', async () => {
    const id = await article('PURGE')
    const envoyer = p_cle => appel('appliquer_mouvement', { p_site: SITE, p_article_id: id, p_article_name: 'P', p_type: 'sortie', p_quantite: 1, p_cle })
    const [vieille, recente, neuve] = [randomUUID(), randomUUID(), randomUUID()]
    await envoyer(vieille)
    await envoyer(recente)
    await base.sql(`UPDATE public.wms_cles_operation SET cree_le = now() - interval '31 days' WHERE cle = $1`, [vieille])
    await base.sql(`UPDATE public.wms_cles_operation SET cree_le = now() - interval '29 days' WHERE cle = $1`, [recente])
    await envoyer(neuve)
    assert.deepEqual([await nbCles(vieille), await nbCles(recente), await nbCles(neuve)], [0, 1, 1])
  })

  test('migration rejouee : pas de surcharge des fonctions, cles conservees', async () => {
    const compte = () => base.sql('SELECT count(*)::int AS n FROM public.wms_cles_operation')
    const avant = await compte()
    await base.appliquerMigrations()
    assert.deepEqual(await compte(), avant)
    const signatures = await base.sql(`SELECT proname, count(*)::int AS n FROM pg_proc
      WHERE pronamespace = 'public'::regnamespace AND proname = ANY ($1) GROUP BY 1`, [Object.keys(CAS)])
    assert.equal(signatures.length, 4)
    assert.ok(signatures.every(s => s.n === 1), JSON.stringify(signatures))
  })
})
