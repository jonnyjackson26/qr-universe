<script lang="ts">
  import '../app.css'
  import { onNavigate } from '$app/navigation'
  import { onMount, type Snippet } from 'svelte'
  import SignIn from '#lib/SignIn.svelte'
  import { claimGuest, session, start } from '#lib/session.svelte.ts'

  let { children }: { children: Snippet } = $props()

  onMount(() => void start().then(claimGuest).catch(() => {}))

  onNavigate((navigation) => {
    if (!document.startViewTransition) return
    return new Promise((resolve) => {
      const transition = document.startViewTransition(async () => {
        resolve()
        await navigation.complete
      })
      // Skipped when the window is resized or hidden. The page still changes.
      transition.ready.catch(() => {})
    })
  })
</script>

<header>
  <a class="name" href="/">
    <svg viewBox="0 0 7 7" width="22" height="22" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M0 0h7v7H0zM1 1v5h5V1zM2 2h3v3H2z" /></svg>
    {session.config.appName}
  </a>
  <nav>
    {#if session.ready}
      {#if session.signedIn || session.guest}<a href="/codes">Your codes</a>{/if}
      {#if session.signedIn}<a href="/account">Account</a>{:else}<button class="link" onclick={() => (session.signInOpen = true)}>Sign in</button>{/if}
    {/if}
  </nav>
</header>

{@render children()}
<SignIn />

<style>
  header { display: flex; justify-content: space-between; align-items: center; gap: 1rem; min-height: 4rem; padding: 0 1.25rem }
  .name { display: inline-flex; align-items: center; gap: 0.625rem; font-weight: 650; text-decoration: none; white-space: nowrap }
  nav { display: flex; gap: 1.25rem; white-space: nowrap }
</style>
