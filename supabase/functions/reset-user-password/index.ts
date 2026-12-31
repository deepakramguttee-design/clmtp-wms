import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.121.0' // version testée : ne pas laisser flotter

// F-007/F-013 : origine restreinte via variable d'env ALLOWED_ORIGIN (repli '*'
// pour ne rien casser si non définie — à positionner sur l'URL Netlify de prod).
const ALLOWED_ORIGIN = Deno.env.get('ALLOWED_ORIGIN') || '*'
const CORS = {
  'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Vary': 'Origin',
}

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

    const { auth_id, password } = await req.json()
    if (!auth_id || !password) return json({ error: 'auth_id et password requis' }, 400)
    if (typeof password !== 'string' || password.length < 8) return json({ error: 'Mot de passe trop court (min. 8 caractères)' }, 400)

    // F-006 : la cible doit exister dans utilisateurs et NE PAS être un admin.
    const { data: target } = await supabaseAdmin
      .from('utilisateurs')
      .select('role, email')
      .eq('auth_id', auth_id)
      .single()
    if (!target) return json({ error: 'Utilisateur introuvable' }, 404)
    if (target.role === 'admin') {
      return json({ error: "Réinitialisation d'un administrateur interdite (utiliser le dashboard Supabase)" }, 403)
    }

    const { error } = await supabaseAdmin.auth.admin.updateUserById(auth_id, { password })
    if (error) return json({ error: error.message }, 400)

    // Supabase ferme lui-même toutes les sessions du compte quand un admin change son mot de passe.

    // F-006 : journalisation de l'action (best-effort, ne fait pas échouer la requête).
    const { error: auditErr } = await supabaseAdmin.from('admin_audit_log').insert({
      action: 'reset_password',
      actor_id: caller.id,
      actor_email: caller.email,
      target: target.email ?? auth_id,
      details: { target_role: target.role },
    })
    if (auditErr) console.error('Journal non écrit', auditErr)

    return json({ ok: true })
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
