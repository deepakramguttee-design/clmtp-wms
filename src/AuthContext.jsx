import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { estCompteInconnu, garderSiIdentique } from './profilStable.js'
import { COMPTE_DESACTIVE } from './identifiant.js'
import { supabase } from './supabase.js'

const CACHE_DONNEES = 'supabase-cache' // nom fixé dans vite.config.js

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [authUser, setAuthUser] = useState(null)
  const [profil, setProfil] = useState(null)
  const [modules, setModules] = useState(null)
  const [loading, setLoading] = useState(true)
  const [refus, setRefus] = useState('') // pourquoi l'app vient de renvoyer à l'écran de connexion

  const compte = useRef(null) // dernier compte demandé

  // Rappelé par Supabase à chaque retour sur l'onglet : un profil inchangé garde le même objet.
  async function loadProfil(au) {
    const memeCompte = Boolean(au) && compte.current === au.id
    compte.current = au?.id ?? null
    if (!au) { setProfil(null); setModules(null); return }
    const { data: p, error } = await supabase
      .from('utilisateurs')
      .select('id,nom,prenom,email,role,actif,site_id')
      .eq('auth_id', au.id)
      .single()
    if (compte.current !== au.id) return // déconnecté ou changé de compte entre-temps
    if (!p) {
      if (memeCompte && !estCompteInconnu(error)) return // réseau coupé : on ne renvoie pas à l'écran de connexion
      setProfil(null); setModules(null); return
    }
    if (!p.actif) {
      setProfil(null); setModules(null); setRefus(COMPTE_DESACTIVE)
      await supabase.auth.signOut({ scope: 'local' })
      return
    }
    if (!memeCompte) supabase.rpc('noter_connexion').then(({ error: e }) => { if (e) console.warn('Dernière connexion non notée', e.message) })
    const { data: pm, error: erreurDroits } = await supabase
      .from('user_permissions')
      .select('modules')
      .eq('user_id', p.id)
      .limit(1)
    if (compte.current !== au.id) return
    setProfil(ancien => garderSiIdentique(ancien, p))
    if (erreurDroits && memeCompte) return
    const droits = pm?.[0]?.modules ?? null
    setModules(ancien => garderSiIdentique(ancien, droits))
  }

  async function refreshModules() {
    if (!profil) return
    const { data } = await supabase
      .from('user_permissions')
      .select('modules')
      .eq('user_id', profil.id)
      .limit(1)
    setModules(data?.[0]?.modules ?? null)
  }

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setAuthUser(session?.user ?? null)
      loadProfil(session?.user ?? null).finally(() => setLoading(false))
    })
    const { data: { subscription } } = supabase.auth.onAuthStateChange((evenement, session) => {
      // Tablette partagée : la personne suivante ne doit rien relire des données de la précédente.
      if (evenement === 'SIGNED_OUT') globalThis.caches?.delete(CACHE_DONNEES).catch(() => {})
      const au = session?.user ?? null
      setAuthUser(ancien => garderSiIdentique(ancien, au))
      loadProfil(au)
    })
    return () => subscription.unsubscribe()
  }, [])

  async function signIn(email, password) {
    setRefus('')
    return supabase.auth.signInWithPassword({ email, password })
  }

  async function signOut() {
    await supabase.auth.signOut()
  }

  return (
    <AuthContext.Provider value={{
      authUser, profil, role: profil?.role ?? null, modules, loading, refus,
      signIn, signOut, refreshModules,
    }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  return useContext(AuthContext)
}
