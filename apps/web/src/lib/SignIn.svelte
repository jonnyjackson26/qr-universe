<script lang="ts">
  import { supabase } from './api.ts'
  import { session, signInKeepingCodes } from './session.svelte.ts'

  let dialog: HTMLDialogElement
  let step = $state<'address' | 'code'>('address')
  let address = $state('')
  let code = $state('')
  let busy = $state(false)
  let problem = $state('')
  let resent = $state(false)

  const methods = $derived(session.config.signIn)
  type Target = { email: string } | { phone: string }
  const target = $derived<Target>(address.includes('@') ? { email: address.trim().toLowerCase() } : { phone: toPhone(address) })
  const prompt = $derived(methods.email && methods.phone ? 'Email or phone number' : methods.phone ? 'Phone number' : 'Email')

  $effect(() => {
    if (session.signInOpen && !dialog.open) {
      step = 'address'
      code = problem = ''
      dialog.showModal()
    } else if (!session.signInOpen && dialog.open) dialog.close()
  })

  /** Numbers without a country code are read as US numbers. */
  function toPhone(text: string) {
    const digits = text.replace(/\D/g, '')
    if (text.trim().startsWith('+')) return `+${digits}`
    return digits.length === 10 ? `+1${digits}` : `+${digits}`
  }

  async function run(work: () => Promise<void>) {
    busy = true
    problem = ''
    try {
      await work()
    } catch (error) {
      problem = (error as Error).message
    } finally {
      busy = false
    }
  }

  async function sendCode() {
    const usable = 'email' in target ? methods.email && /^\S+@\S+\.\S+$/.test(target.email) : methods.phone && target.phone.length >= 9
    if (!usable) throw new Error(`Enter ${prompt === 'Email' ? 'an email address' : prompt === 'Phone number' ? 'a phone number' : 'an email address or phone number'}.`)
    const { error } = await supabase().auth.signInWithOtp(target)
    if (error) throw new Error(/seconds/.test(error.message) ? 'Wait a minute before asking for another code.' : error.message)
  }

  const submitAddress = () => run(async () => {
    await sendCode()
    resent = false
    step = 'code'
  })

  const submitCode = () => run(async () => {
    await signInKeepingCodes(async () => {
      const token = code.replace(/\D/g, '')
      const { error } = 'email' in target
        ? await supabase().auth.verifyOtp({ email: target.email, token, type: 'email' })
        : await supabase().auth.verifyOtp({ phone: target.phone, token, type: 'sms' })
      return { error: error && { message: /expired|invalid/i.test(error.message) ? 'That code didn’t work. Check it, or send a new one.' : error.message } }
    })
    session.signInOpen = false
  })

  /** Google draws its own button and hands back a token. */
  function googleButton(node: HTMLElement) {
    const id = methods.googleClientId
    const draw = () => {
      const google = (window as any).google?.accounts?.id
      google?.initialize({
        client_id: id,
        callback: ({ credential }: { credential: string }) =>
          run(async () => {
            await signInKeepingCodes(() => supabase().auth.signInWithIdToken({ provider: 'google', token: credential }))
            session.signInOpen = false
          }),
      })
      google?.renderButton(node, { theme: 'outline', size: 'large', shape: 'square', text: 'continue_with', width: Math.min(node.clientWidth, 400) })
    }
    if ((window as any).google?.accounts?.id) return draw()
    const script = Object.assign(document.createElement('script'), { src: 'https://accounts.google.com/gsi/client', async: true, onload: draw })
    document.head.append(script)
  }
</script>

<dialog bind:this={dialog} aria-labelledby="sign-in-title" onclose={() => (session.signInOpen = false)} onclick={(event) => event.target === dialog && dialog.close()}>
  <div class="body">
    <header>
      <h1 id="sign-in-title">{step === 'address' ? 'Sign in' : 'Enter your code'}</h1>
      <button class="link" onclick={() => dialog.close()}>Close</button>
    </header>

    {#if step === 'address'}
      <p class="quiet">{session.guest ? 'Your codes come with you and stop expiring.' : 'New here? This makes your account too.'}</p>
      {#if methods.email || methods.phone}
        <form onsubmit={(event) => { event.preventDefault(); submitAddress() }} novalidate>
          <label class="field">
            <span>{prompt}</span>
            <!-- svelte-ignore a11y_autofocus -->
            <input bind:value={address} name="username" autocomplete="username" inputmode={methods.phone && !methods.email ? 'tel' : 'email'} autocapitalize="off" spellcheck="false" autofocus aria-describedby="sign-in-problem" />
          </label>
          <button class="button" disabled={busy}>{busy ? 'Sending…' : 'Send code'}</button>
        </form>
      {/if}
      {#if session.signInOpen && methods.googleClientId}
        <div class="google" {@attach googleButton}></div>
      {/if}
      {#if !methods.email && !methods.phone && !methods.googleClientId}
        <p>Sign-in isn’t set up on this server yet. The person who runs it can turn it on in the settings file.</p>
      {/if}
    {:else}
      <p class="quiet">We sent 6 digits to {'email' in target ? target.email : target.phone}.</p>
      <form onsubmit={(event) => { event.preventDefault(); submitCode() }}>
        <label class="field">
          <span>Code</span>
          <!-- svelte-ignore a11y_autofocus -->
          <input class="code" bind:value={code} name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required autofocus aria-describedby="sign-in-problem" />
        </label>
        <button class="button" disabled={busy}>{busy ? 'Checking…' : 'Sign in'}</button>
      </form>
      <p class="options">
        <button class="link" disabled={busy} onclick={() => run(async () => { await sendCode(); resent = true })}>{resent ? 'Sent again' : 'Send a new code'}</button>
        <button class="link" onclick={() => { step = 'address'; code = problem = '' }}>Use a different {'email' in target ? 'email' : 'number'}</button>
      </p>
    {/if}
    <p id="sign-in-problem" class="wrong" aria-live="polite">{problem}</p>
  </div>
</dialog>

<style>
  dialog { width: min(100% - 2rem, 26rem); padding: 0; border: 3px solid var(--ink); background: var(--paper); color: var(--ink); overscroll-behavior: contain }
  dialog::backdrop { background: rgb(0 0 0 / 0.55) }
  .body { display: grid; gap: 1rem; padding: 1.5rem }
  header, .options { display: flex; justify-content: space-between; align-items: baseline; gap: 1rem; flex-wrap: wrap }
  form { display: grid; gap: 0.75rem }
  .code { font-size: 1.75rem; letter-spacing: 0.25em; font-variant-numeric: tabular-nums; min-height: 3.5rem !important }
  .google { min-height: 2.75rem }
  #sign-in-problem:empty { display: none }
</style>
