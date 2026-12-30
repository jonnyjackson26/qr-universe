import { api, supabase } from './api.ts'

export type Config = { appName: string; signIn: { email: boolean; phone: boolean; googleClientId: string | null; appleClientId: string | null } }

export const session = $state({
  /** False until we've looked for a saved session. */
  ready: false,
  signedIn: false,
  guest: false,
  label: '',
  config: { appName: 'QR Universe', signIn: { email: false, phone: false, googleClientId: null, appleClientId: null } } as Config,
  signInOpen: false,
  /** Signed in, but the guest's codes may still belong to the guest. */
  moving: false,
})

/** Pages wait for this to load. Halfway through a sign-in, your own codes aren't yours yet. */
export const settled = () => session.ready && !session.signInOpen && !session.moving

export async function start() {
  supabase().auth.onAuthStateChange((_event, current) => {
    const user = current?.user
    session.signedIn = !!user && !user.is_anonymous
    session.guest = !!user?.is_anonymous
    session.label = user?.email || (user?.phone ? `+${user.phone}` : '') || 'Your account'
  })
  const [config] = await Promise.all([
    fetch('/config.json').then((res) => (res.ok ? (res.json() as Promise<Config>) : null), () => null),
    supabase().auth.getSession(),
  ])
  if (config) session.config = config
  // Left over if the codes couldn't move last time.
  await claimGuest().catch(() => {})
  session.ready = true
}

/** Someone's first code gives them a guest account, not their first visit. */
export async function ensureSomeone() {
  const { data } = await supabase().auth.getSession()
  if (data.session) return
  const { error } = await supabase().auth.signInAnonymously()
  if (error) throw new Error(error.message)
}

/**
 * Runs a sign-in, then brings the guest's codes along. A failure to move them
 * is worth saying, because they would stop working.
 */
export async function signInKeepingCodes(signIn: () => Promise<{ error: { message: string } | null }>) {
  const before = (await supabase().auth.getSession()).data.session
  const guestToken = before?.user.is_anonymous ? before.access_token : null
  session.moving = !!guestToken
  try {
    const { error } = await signIn()
    if (error) throw new Error(error.message)
    if (!guestToken) return
    localStorage.setItem('guest', guestToken)
    await claimGuest()
  } finally {
    session.moving = false
  }
}

/** Tried again on the next visit if it didn't work the first time. */
export async function claimGuest() {
  const guestToken = localStorage.getItem('guest')
  if (!guestToken || !session.signedIn) return
  try {
    await api('POST', '/me/claim-guest', { guestToken })
    localStorage.removeItem('guest')
  } catch (problem) {
    if ((problem as { code?: string }).code === 'invalid_guest') localStorage.removeItem('guest')
    else throw new Error('You’re signed in, but your guest codes haven’t moved over yet. Reload the page to try again.')
  }
}
