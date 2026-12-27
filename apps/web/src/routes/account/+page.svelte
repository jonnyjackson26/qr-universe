<script lang="ts">
  import { goto } from '$app/navigation'
  import { api, supabase, type ApiKey, type Me } from '#lib/api.ts'
  import NameForm from '#lib/NameForm.svelte'
  import SignInMethods from '#lib/SignInMethods.svelte'
  import { session } from '#lib/session.svelte.ts'
  import { day } from '#lib/words.ts'

  let me = $state<Me | null>(null)
  let keys = $state<ApiKey[]>([])
  let name = $state('')
  let access = $state<'read' | 'write'>('write')
  let fresh = $state('')
  let copied = $state(false)
  let problem = $state('')

  async function run(work: () => Promise<void>) {
    problem = ''
    try { await work() } catch (error) { problem = (error as Error).message }
  }
  const load = () => run(async () => {
    const [found, list] = await Promise.all([api<Me>('GET', '/me'), api<{ items: ApiKey[] }>('GET', '/api-keys')])
    me = found
    keys = list.items
  })

  $effect(() => {
    if (session.ready && session.signedIn && !session.signInOpen) void load()
  })

  const create = (event: SubmitEvent) => {
    event.preventDefault()
    void run(async () => {
      fresh = (await api<{ key: string }>('POST', '/api-keys', { name, access })).key
      name = ''
      copied = false
      await load()
    })
  }
  const remove = (key: ApiKey) => {
    if (confirm(`Delete “${key.name}”? Anything using it stops working right away.`)) void run(async () => { await api('DELETE', `/api-keys/${key.id}`); await load() })
  }
  const signOut = () => run(async () => {
    await supabase().auth.signOut({ scope: 'local' })
    await goto('/')
  })
  const deleteAccount = () => {
    void run(async () => {
      // Asked now, because other people may have joined since the page opened.
      const { shared } = await api<Me>('GET', '/me')
      const others = shared ? ` You share ${shared === 1 ? 'one of them' : `${shared} of them`} with other people, who lose ${shared === 1 ? 'it' : 'them'} too.` : ''
      if (!confirm(`Delete your account? All your codes stop working, including printed ones.${others} You can’t undo this.`)) return
      const { error } = await supabase().functions.invoke('delete-account', { body: {} })
      if (error) {
        const reply = await (error as any).context?.json?.().catch(() => null)
        throw new Error(reply?.error === 'reauth_required' ? 'To be safe, sign out, sign back in, then delete your account within 10 minutes.' : 'Your account couldn’t be deleted. Try again.')
      }
      await supabase().auth.signOut({ scope: 'local' })
      await goto('/')
    })
  }
</script>

<svelte:head><title>Account</title></svelte:head>

<main class="page">
  {#if session.signedIn}
    <div><h1>Account</h1><p class="quiet">{session.label}</p></div>
    {#if problem}<p class="wrong" role="alert">{problem}</p>{/if}

    {#if me}
      <section>
        <h2>Your name</h2>
        <p>People see it when you share a QR code or join one.</p>
        <NameForm {me} onsaved={(next) => { me = next }} />
      </section>
    {/if}

    <section>
      <h2>API keys</h2>
      <p>Make and change codes from your own programs. <a href="/docs" rel="external">Read the API docs</a>.</p>
      {#if fresh}
        <div class="fresh">
          <p><strong>Copy your key now.</strong> You won’t see it again.</p>
          <code>{fresh}</code>
          <button class="button" onclick={async () => { await navigator.clipboard.writeText(fresh); copied = true }}>{copied ? 'Copied' : 'Copy key'}</button>
        </div>
      {/if}
      {#if keys.length}
        <ul>
          {#each keys as key (key.id)}
            <li>
              <span><strong>{key.name}</strong> <span class="quiet">{key.prefix}… {key.access === 'read' ? 'can only read' : 'can make changes'}, {key.lastUsedAt ? `last used ${day(key.lastUsedAt)}` : 'never used'}</span></span>
              <button class="link" onclick={() => remove(key)}>Delete <span class="sr">{key.name}</span></button>
            </li>
          {/each}
        </ul>
      {/if}
      <form onsubmit={create}>
        <label class="field"><span>Name</span><input bind:value={name} required maxlength="80" placeholder="My website" autocomplete="off" /></label>
        <label class="field"><span>It can</span><select bind:value={access}><option value="write">Make changes</option><option value="read">Only read</option></select></label>
        <button class="button">Create key</button>
      </form>
    </section>

    <!-- The sign-in box draws Google's button too, and only one can be live. -->
    {#if !session.signInOpen}<SignInMethods />{/if}

    <section class="end">
      <button class="button plain" onclick={signOut}>Sign out</button>
      <button class="link wrong" onclick={deleteAccount}>Delete account</button>
    </section>
  {:else if session.ready}
    <div><h1>Account</h1><p>Sign in to see your account.</p></div>
    <button class="button" onclick={() => (session.signInOpen = true)}>Sign in</button>
  {/if}
</main>

<style>
  main { display: grid; gap: 2.5rem; max-width: 44rem; justify-items: start }
  main > section { display: grid; gap: 1rem; width: 100% }
  .fresh { display: grid; gap: 0.75rem; justify-items: start; padding: 1rem; background: var(--found); color: #000 }
  .fresh .button { background: #000; border-color: #000; color: #fff } code { overflow-wrap: anywhere; font-size: 1rem }
  ul { list-style: none; margin: 0; padding: 0; border-top: 2px solid var(--ink) } li { display: flex; justify-content: space-between; gap: 1rem; padding: 0.75rem 0; border-bottom: 1px solid var(--line) }
  form { display: grid; grid-template-columns: 1fr auto auto; gap: 0.75rem; align-items: end }
  main > .end { display: flex; justify-content: space-between; align-items: center }
  @media (max-width: 34rem) { form { grid-template-columns: 1fr } }
</style>
