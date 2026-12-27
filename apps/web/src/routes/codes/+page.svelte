<script lang="ts">
  import { renderSvg } from '@qr-universe/qr'
  import { api, type QrCode } from '#lib/api.ts'
  import { session } from '#lib/session.svelte.ts'
  import { count, day, destination } from '#lib/words.ts'

  let items = $state<QrCode[] | null>(null)
  let next = $state<string | null>(null)
  let problem = $state('')

  async function load(cursor = '') {
    try {
      const page = await api<{ items: QrCode[]; nextCursor: string | null }>('GET', `/qr-codes?limit=50${cursor && `&cursor=${cursor}`}`)
      items = cursor ? [...(items ?? []), ...page.items] : page.items
      next = page.nextCursor
    } catch (error) {
      problem = (error as Error).message
    }
  }

  // Again after signing in, when a guest's codes arrive.
  $effect(() => {
    if (!session.ready || session.signInOpen) return
    if (session.signedIn || session.guest) void load()
    else items = []
  })
</script>

<svelte:head><title>Your codes</title></svelte:head>

<main class="page">
  <div class="top">
    <h1>Your codes</h1>
    <a class="button" href="/">New code</a>
  </div>

  {#if session.guest && items?.length}
    <p>These stop working after 5 days. <button class="link" onclick={() => (session.signInOpen = true)}>Sign up free to keep them</button>.</p>
  {/if}
  {#if problem}<p class="wrong">{problem}</p>{/if}

  {#if items?.length === 0}
    <p class="quiet">Nothing here yet. {#if !session.signedIn && !session.guest}Make a code, or sign in to see the ones you have.{:else}Make your first code and it will show up here.{/if}</p>
  {:else if items}
    <ul>
      {#each items as code (code.id)}
        <li>
          <a href="/codes/{code.id}">
            <span class="mini" aria-hidden="true">{@html renderSvg(code.content, { ...code.style, logo: null }, 64)}</span>
            <span class="what"><strong>{code.name}</strong><span class="quiet">{destination(code)}</span>{#if code.role !== 'owner'}<span class="quiet">Shared by {code.ownerName ?? 'someone'}</span>{/if}</span>
            <span class="number">
              {#if code.status === 'expired'}Paused
              {:else if !code.dynamic}<span class="quiet">Not counted</span>
              {:else}{count(code.scanCount, 'scan')}{/if}
              {#if code.expiresAt && code.status === 'active'}<span class="quiet">until {day(code.expiresAt)}</span>{/if}
            </span>
          </a>
        </li>
      {/each}
    </ul>
    {#if next}<button class="button plain" onclick={() => load(next!)}>Show more</button>{/if}
  {/if}
</main>

<style>
  main { display: grid; gap: 1.25rem; justify-items: start }
  .top { display: flex; justify-content: space-between; align-items: center; width: 100%; gap: 1rem }
  ul { list-style: none; margin: 0; padding: 0; width: 100%; border-top: 2px solid var(--ink) }
  li { border-bottom: 1px solid var(--line) }
  li a { display: grid; grid-template-columns: 4rem 1fr auto; gap: 1rem; align-items: center; padding: 0.875rem 0; text-decoration: none }
  li a:hover strong { text-decoration: underline; text-underline-offset: 0.2em }
  .mini { display: block; line-height: 0; background: #fff }
  .what, .number { display: grid; min-width: 0 }
  .what > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
  .number { text-align: right; font-variant-numeric: tabular-nums }
</style>
