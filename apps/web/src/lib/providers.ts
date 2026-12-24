import type { Attachment } from 'svelte/attachments'

/** Google and Apple draw their own buttons and hand back a token that proves who it is. */
const scripts = new Map<string, Promise<void>>()
function load(src: string): Promise<void> {
  const loading =
    scripts.get(src) ??
    new Promise<void>((resolve, reject) => {
      const script = Object.assign(document.createElement('script'), { src, async: true, onload: () => resolve(), onerror: reject })
      document.head.append(script)
    })
  scripts.set(src, loading)
  loading.catch(() => scripts.delete(src)) // so opening it again retries
  return loading
}

export type OnToken = (token: string, nonce?: string) => void

export const googleButton = (clientId: string, onToken: OnToken): Attachment<HTMLElement> => (node) => {
  let gone = false
  void load('https://accounts.google.com/gsi/client').then(() => {
    const google = (window as any).google?.accounts?.id
    if (gone || !google) return
    google.initialize({ client_id: clientId, callback: ({ credential }: { credential: string }) => onToken(credential) })
    google.renderButton(node, { theme: 'outline', size: 'large', shape: 'square', text: 'continue_with', width: Math.min(node.clientWidth, 400) })
  }, () => {})
  return () => void (gone = true)
}

const hex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')

export const appleButton = (clientId: string, onToken: OnToken, onProblem: () => void): Attachment<HTMLElement> => (node) => {
  const stop = new AbortController()
  void (async () => {
    await load('https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js')
    const nonce = hex(crypto.getRandomValues(new Uint8Array(32)))
    const hashed = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce))))
    if (stop.signal.aborted) return
    const { signal } = stop
    document.addEventListener('AppleIDSignInOnSuccess', (event) => onToken((event as CustomEvent).detail.authorization.id_token, nonce), { signal })
    document.addEventListener('AppleIDSignInOnFailure', (event) => {
      if (!/popup_closed|user_cancelled/.test(String((event as CustomEvent).detail?.error))) onProblem()
    }, { signal })
    // Apple looks for this exact ID, then draws its button inside.
    node.id = 'appleid-signin'
    ;(window as any).AppleID.auth.init({ clientId, scope: 'email', redirectURI: `${location.origin}/`, nonce: hashed, usePopup: true })
  })().catch(() => {})
  return () => stop.abort()
}
