import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.121.0' // version testée : ne pas laisser flotter

// F-007/F-013 : origine restreinte via variable d'env ALLOWED_ORIGIN (repli '*'
// pour ne rien casser si non définie — à positionner sur l'URL Netlify de prod).
const ALLOWED_ORIGIN = Deno.env.get('ALLOWED_ORIGIN') || '*'
const CORS = {
  'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Vary': 'Origin',
}

// F-007 : listes blanches. Les rôles suivent la contrainte utilisateurs_role_check (vérifié par tests/db/42).
const VALID_ROLES = ['admin', 'responsable_atelier', 'responsable_materiel', 'magasinier', 'magasinier_preparateur', 'technicien', 'preparateur', 'lecteur']
const VALID_SITES = ['clmtp_sable', 'claisse_rail', 'stmf']

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    const jeton = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    if (!jeton) return json({ error: 'Unauthorized' }, 401)

    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )

    // L'appelant doit être un admin ACTIF : le jeton d'un compte désactivé reste valable jusqu'à une heure.
    const { data: { user: caller } } = await supabaseAdmin.auth.getUser(jeton)
    if (!caller) return json({ error: 'Unauthorized' }, 401)

    const { data: callerProfile } = await supabaseAdmin
      .from('utilisateurs')
      .select('role, actif')
      .eq('auth_id', caller.id)
      .single()

    if (callerProfile?.role !== 'admin' || callerProfile.actif !== true) return json({ error: 'Forbidden' }, 403)

    const { email, password, nom, prenom, role, site_id } = await req.json()
    if (!email || !password || !nom || !prenom || !role || !site_id) {
      return json({ error: 'Champs requis manquants' }, 400)
    }
    if (typeof password !== 'string' || password.length < 8) return json({ error: 'Mot de passe trop court (min. 8 caractères)' }, 400)

    // F-007 : validation stricte du rôle et du site contre les listes blanches.
    if (!VALID_ROLES.includes(role)) return json({ error: 'Rôle invalide' }, 400)
    if (!VALID_SITES.includes(site_id)) return json({ error: 'Site invalide' }, 400)
    // Décision Deepak : un admin PEUT créer un autre admin (action journalisée ci-dessous).

    // Create Supabase Auth account (auto-confirmed, no email sent)
    const { data: authData, error: authErr } = await supabaseAdmin.auth.admin.createUser({
      email: email.toLowerCase().trim(),
      password,
      email_confirm: true,
    })
    if (authErr) return json({ error: authErr.message }, 400)

    const auth_id = authData.user.id

    // Insert profile row
    const { data: utilisateur, error: dbErr } = await supabaseAdmin
      .from('utilisateurs')
      .insert([{ nom, prenom, email: email.toLowerCase().trim(), role, site_id, actif: true, auth_id }])
      .select()
      .single()

    if (dbErr) {
      const { error: retraitErr } = await supabaseAdmin.auth.admin.deleteUser(auth_id)
      if (retraitErr) console.error('Accès sans fiche, à supprimer dans Supabase', auth_id, retraitErr)
      return json({ error: dbErr.message + (retraitErr ? " (l'accès créé est resté : supprimez-le dans Supabase avant de réessayer)" : '') }, 400)
    }

    // F-007 : journalisation de la création (best-effort, non bloquant).
    const { error: auditErr } = await supabaseAdmin.from('admin_audit_log').insert({
      action: 'create_user',
      actor_id: caller.id,
      actor_email: caller.email,
      target: email.toLowerCase().trim(),
      details: { role, site_id },
    })
    if (auditErr) console.error('Journal non écrit', auditErr)

    return json({ user: utilisateur })
  } catch (err) {
    console.error(err)
    return json({ error: 'Erreur interne' }, 500)
  }
})

function json(body: object, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}
