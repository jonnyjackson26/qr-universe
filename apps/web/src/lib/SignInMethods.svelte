<script lang="ts">
  import type { AuthError, User } from '@supabase/supabase-js'
  import { supabase } from './api.ts'
  import { appleButton, googleButton } from './providers.ts'
  import { session } from './session.svelte.ts'
  import { toPhone } from './words.ts'

  /** One account, several ways in. The rules match the mobile app's. */
  type Channel = 'email' | 'phone'
  type Provider = Channel | 'google' | 'apple'
  const names = { email: 'Email', phone: 'Phone', google: 'Google', apple: 'Apple' } as const
  const things = { email: 'That email', phone: 'That phone number', google: 'That Google account', apple: 'That Apple Account' } as const

  let user = $state<User | null>(null)
  let adding = $state<Channel | null>(null)
  let sentTo = $state('')
  let value = $state('')
  let code = $state('')
  let busy = $state(false)
  let problem = $state('')
  let said = $state('')

  const methods = $derived(session.config.signIn)
  const identity = (provider: Provider) => user?.identities?.find((item) => item.provider === provider)
  const rows = $derived(
    ([
      ['email', user?.email, methods.email],
      ['phone', user?.phone && `+${user.phone}`, methods.phone],
      ['google', identity('google') && (identity('google')!.identity_data?.email ?? 'Connected'), !!methods.googleClientId],
      ['apple', identity('apple') && (identity('apple')!.identity_data?.email ?? 'Connected'), !!methods.appleClientId],
    ] as [Provider, string | undefined, boolean][]).filter(([, detail, offered]) => detail || offered),
  )

  const taken = (provider: Provider) => `${things[provider]} already belongs to another account. Sign in with it and delete that account, then add it here.`

  async function load() {
    const { data } = await supabase().auth.getUser()
    if (data.user) user = data.user
  }
  $effect(() => void load())

  async function run(work: () => Promise<void>) {
    if (busy) return
    busy = true
    problem = said = ''
    try { await work() } catch (error) { problem = (error as Error).message } finally { busy = false }
  }

  /** The saved session has its own copy of the account, so refresh that too. */
  async function changed(message: string) {
    await supabase().auth.refreshSession()
    await load()
    adding = null
    value = code = sentTo = ''
    said = message
  }

  function start(channel: Channel) {
    adding = channel
    value = code = sentTo = problem = said = ''
  }

  const replies: Record<string, string> = {
    rate_limited: 'Too many codes. Try again later.',
    send_failed: 'The code couldn’t be sent. Check it and try again.',
    wrong_code: 'That code didn’t work. Check it, or send a new one.',
    expired: 'That code has expired. Send a new one.',
    too_many_attempts: 'Too many tries. Send a new code.',
    invalid: 'Check that and try again.',
  }
  async function linkCode(body: Record<string, string>) {
    const { error } = await supabase().functions.invoke('link-code', { body })
    if (!error) return
    const reply = (await (error as any).context?.json?.().catch(() => null))?.error
    throw new Error(reply === 'already_used' ? taken(adding!) : (replies[reply] ?? 'Something went wrong. Try again.'))
  }

  const send = () => run(async () => {
    const target = adding === 'phone' ? toPhone(value) : value.trim().toLowerCase()
    if (adding === 'phone' ? target.length < 9 : !/^\S+@\S+\.\S+$/.test(target)) throw new Error(adding === 'phone' ? 'Enter a phone number.' : 'Enter an email address.')
    await linkCode({ action: 'send', channel: adding!, value: target })
    sentTo = target
    code = ''
  })
  const verify = () => run(async () => {
    const channel = adding!
    await linkCode({ action: 'verify', channel, value: sentTo, code: code.replace(/\D/g, '') })
    await changed(`${names[channel]} added.`)
  })

  const explain = (provider: Provider, error: AuthError) =>
    new Error(error.code === 'identity_already_exists' ? taken(provider) : error.message || 'Something went wrong. Try again.')

  const link = (provider: 'google' | 'apple') => (token: string, nonce?: string) =>
    void run(async () => {
      const { error } = await supabase().auth.linkIdentity({ provider, token, nonce })
      if (error) throw explain(provider, error)
      await changed(`${names[provider]} added.`)
    })

  const remove = (provider: Provider) => {
    if (!confirm(`Stop signing in with ${names[provider]}?`)) return
    void run(async () => {
      const { error } = await supabase().auth.unlinkIdentity(identity(provider)!)
      if (error) throw error.code === 'single_identity_not_deletable' ? new Error('This is the only way you sign in. Add another first.') : explain(provider, error)
      await changed(`${names[provider]} removed.${provider === 'apple' ? ' You can also remove QR Universe in your Apple Account settings.' : ''}`)
    })
  }
</script>

<section>
  <h2>Ways to sign in</h2>
  <p>Add more than one, so you can still get in if you lose one.</p>
  <p class="status" aria-live="polite">{#if problem}<span class="wrong">{problem}</span>{:else}{said}{/if}</p>
  {#if user}
    <ul>
      {#each rows as [provider, detail] (provider)}
        <li>
          <div class="row">
            <span><strong>{names[provider]}</strong> <span class="quiet">{detail || 'Not added'}</span></span>
            {#if detail}
              {#if identity(provider) && user.identities!.length > 1}
                <button class="link" disabled={busy} onclick={() => remove(provider)}>Remove <span class="sr">{names[provider]}</span></button>
              {/if}
            {:else if (provider === 'email' || provider === 'phone') && adding !== provider}
              <button class="link" onclick={() => start(provider)}>Add <span class="sr">{names[provider]}</span></button>
            {:else if adding === provider}
              <button class="link" onclick={() => (adding = null)}>Cancel</button>
            {/if}
          </div>
          {#if !detail && provider === 'google' && methods.googleClientId}
            <div class="provider" {@attach googleButton(methods.googleClientId, link('google'))}></div>
          {:else if !detail && provider === 'apple' && methods.appleClientId}
            <div class="provider apple" data-type="continue" data-border-radius="0" {@attach appleButton(methods.appleClientId, link('apple'), () => (problem = 'Apple couldn’t confirm it’s you. Try again.'))}></div>
          {/if}
          {#if !detail && adding === provider}
            {#if !sentTo}
              <form onsubmit={(event) => { event.preventDefault(); send() }} novalidate>
                <!-- svelte-ignore a11y_autofocus -->
                <label class="field"><span>{provider === 'phone' ? 'Phone number' : 'Email address'}</span><input bind:value type={provider === 'phone' ? 'tel' : 'email'} autocomplete={provider === 'phone' ? 'tel' : 'email'} autofocus /></label>
                <button class="button" disabled={busy}>{busy ? 'Sending…' : 'Send code'}</button>
              </form>
            {:else}
              <p>We sent 6 digits to {sentTo}.</p>
              <form onsubmit={(event) => { event.preventDefault(); verify() }}>
                <!-- svelte-ignore a11y_autofocus -->
                <label class="field"><span>Code</span><input bind:value={code} inputmode="numeric" autocomplete="one-time-code" maxlength="7" required autofocus /></label>
                <button class="button" disabled={busy}>{busy ? 'Checking…' : `Add ${provider}`}</button>
              </form>
              <button class="link" disabled={busy} onclick={send}>Send a new code</button>
            {/if}
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  section { display: grid; gap: 1rem; width: 100% }
  .status:empty { display: none }
  ul { list-style: none; margin: 0; padding: 0; border-top: 2px solid var(--ink) }
  li { display: grid; gap: 0.75rem; padding: 0.75rem 0; border-bottom: 1px solid var(--line); justify-items: start }
  .row { display: flex; justify-content: space-between; gap: 1rem; width: 100% }
  .row > span { min-width: 0; overflow-wrap: anywhere } strong { display: inline-block; min-width: 5rem }
  form { display: flex; flex-wrap: wrap; align-items: end; gap: 0.75rem; width: 100% } .field { flex: 1 1 14rem }
  .provider { width: min(100%, 20rem); min-height: 2.75rem } .apple { height: 2.75rem; cursor: pointer }
</style>
