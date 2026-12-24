<script lang="ts">
  import { goto } from '$app/navigation'
  import { onMount, tick } from 'svelte'
  import { api, type QrCode, type QrType } from '#lib/api.ts'
  import Brackets from '#lib/Brackets.svelte'
  import Fields from '#lib/Fields.svelte'
  import { ensureSomeone } from '#lib/session.svelte.ts'
  import { looksLikeLink } from '#lib/words.ts'

  const blank = { app_store: {}, contact: {}, wifi: { security: 'WPA' } } as const
  const others = [['wifi', 'Wi-Fi'], ['contact', 'a contact'], ['app_store', 'an app']] as const

  let type = $state<QrType>('url')
  let link = $state('')
  let data = $state<Record<string, any>>({})
  let busy = $state(false)
  let problem = $state('')
  let input = $state<HTMLInputElement>()

  const found = $derived(type === 'url' && looksLikeLink(link))

  // Ready to type on a computer. On a phone this would throw up the keyboard.
  onMount(() => { if (matchMedia('(pointer: fine)').matches) input?.focus() })

  async function choose(next: QrType) {
    type = next
    problem = ''
    data = next === 'url' ? {} : { ...blank[next] }
    await tick()
    ;(next === 'url' ? input : document.querySelector<HTMLInputElement>('.fields input'))?.focus()
  }

  async function make(event: SubmitEvent) {
    event.preventDefault()
    problem = ''
    if (type === 'url' && !found) {
      problem = link.trim() ? 'That doesn’t look like a web link. Try something like example.com.' : 'Paste or type a link first.'
      input?.focus()
      return
    }
    busy = true
    try {
      await ensureSomeone()
      const details = type === 'url' ? { url: link } : Object.fromEntries(Object.entries(data).filter(([, value]) => value !== ''))
      const { id } = await api<QrCode>('POST', '/qr-codes', { type, data: details })
      await goto(`/codes/${id}?new`)
    } catch (error) {
      problem = (error as Error).message
      busy = false
    }
  }
</script>

<svelte:head>
  <title>QR Universe: free QR codes you can change after printing</title>
  <meta property="og:title" content="QR codes you can change after printing" />
  <meta property="og:description" content="Paste a link, get a QR code. Free, and no sign-up needed to start." />
  <meta property="og:type" content="website" />
  <meta name="description" content="Paste a link, get a QR code. Change where it goes any time, even after you print it, and see how often it’s scanned. Free, and no sign-up needed to start." />
</svelte:head>

<main>
  <form onsubmit={make} novalidate={type === 'url' || type === 'app_store'}>
    <h1 class={{ sr: type !== 'url' }}>Paste a link, get a QR code.</h1>

    {#if type === 'url'}
      <Brackets {found}>
        <div class="bar">
          <label class="sr" for="link">Web link</label>
          <input id="link" bind:this={input} bind:value={link} oninput={() => (problem = '')} inputmode="url" enterkeyhint="go" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="example.com" aria-describedby="problem" aria-invalid={!!problem} />
          <button class={['make', { found }]} disabled={busy}>{busy ? 'Making…' : 'Make code'}</button>
        </div>
      </Brackets>
    {:else}
      <Brackets>
        <div class="other">
          <h2>{type === 'wifi' ? 'Wi-Fi code' : type === 'contact' ? 'Contact code' : 'App code'}</h2>
          <Fields {type} bind:data />
          {#if type === 'wifi'}<p class="quiet">The password goes inside the picture, so this kind can’t be changed after you print it.</p>{/if}
          <button class="button" disabled={busy}>{busy ? 'Making…' : 'Make code'}</button>
        </div>
      </Brackets>
    {/if}

    <p id="problem" class="wrong" aria-live="polite">{problem}</p>
    <p class="quiet">
      {#if type === 'url'}You can change the link later, even after you print it. Free, no sign-up.{/if}
    </p>
    <p>
      Make one for
      {#each others.filter(([kind]) => kind !== type) as [kind, label], i (kind)}{i ? (i === others.filter(([k]) => k !== type).length - 1 && type === 'url' ? ' or ' : ', ') : ''}<button type="button" class="link" onclick={() => choose(kind)}>{label}</button>{/each}{#if type !== 'url'}{' or '}<button type="button" class="link" onclick={() => choose('url')}>a link</button>{/if}.
    </p>
  </form>
</main>

<footer class="quiet">
  <a href="/docs" rel="external">API</a>
  <a href="https://github.com/jonnyjackson26/qr-universe">Source code</a>
  <a href="/privacy">Privacy</a>
  <a href="/terms">Terms</a>
</footer>

<style>
  main { display: grid; grid-template-columns: minmax(0, 1fr); align-items: center; min-height: calc(100svh - 8rem); padding: 2rem 1.75rem }
  form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.25rem; width: min(100%, 50rem); margin: 0 auto }
  h1 { margin-bottom: 0.75rem }
  .bar { display: flex; background: var(--paper) }
  .bar input {
    flex: 1; min-width: 0; height: clamp(4.25rem, 11vw, 6.5rem); padding: 0 clamp(0.75rem, 2.5vw, 1.5rem); border: 0; background: none;
    font-size: clamp(1.375rem, 4.4vw, 2.625rem); font-weight: 500; letter-spacing: -0.02em;
  }
  .bar input:focus { outline: none }
  .bar input::placeholder { color: var(--quiet); opacity: 0.6 }
  .make { padding: 0 clamp(1rem, 2.5vw, 2rem); border: 0; background: var(--ink); color: var(--paper); font-size: 1.125rem; font-weight: 650; white-space: nowrap; cursor: pointer }
  .make.found, .make:hover { background: var(--found); color: #000 }
  .other { display: grid; gap: 1.25rem; justify-items: start; padding: 1.25rem }
  .other > :global(.fields) { width: 100% }
  #problem { margin-top: 0.25rem } #problem:empty, p:empty { display: none }
  footer { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.5rem 1.5rem; min-height: 4rem; align-items: center; padding: 0 1.25rem 1rem; font-size: 0.9375rem }
  @media (max-width: 34rem) {
    .bar { flex-direction: column }
    .bar input { flex: none; width: 100%; height: 5rem }
    .make { min-height: 3.5rem }
  }
</style>
