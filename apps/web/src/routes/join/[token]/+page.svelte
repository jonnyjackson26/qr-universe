<script lang="ts">
  import { goto } from '$app/navigation'
  import { page } from '$app/state'
  import { api, type InvitePreview, type Me } from '#lib/api.ts'
  import NameForm from '#lib/NameForm.svelte'
  import { session } from '#lib/session.svelte.ts'

  let invite = $state<InvitePreview | null>(null)
  let me = $state<Me | null>(null)
  let busy = $state(false)
  let problem = $state('')

  const path = $derived(`/invites/${encodeURIComponent(page.params.token!)}`)
  // An editor link still does something for a viewer. Otherwise there is nothing left to join.
  const alreadyIn = $derived(!!invite?.yourRole && !(invite.yourRole === 'viewer' && invite.role === 'editor'))

  // Again after signing in, when we know who's asking.
  $effect(() => {
    if (!session.ready || session.signInOpen) return
    const { signedIn } = session
    void (async () => {
      try {
        ;[invite, me] = await Promise.all([api<InvitePreview>('GET', path), signedIn ? api<Me>('GET', '/me') : null])
        problem = ''
      } catch (error) {
        problem = (error as Error).message
      }
    })()
  })

  async function join() {
    busy = true
    problem = ''
    try {
      const { qrCodeId } = await api<{ qrCodeId: string }>('POST', `${path}/accept`)
      await goto(`/codes/${qrCodeId}`, { replaceState: true })
    } catch (error) {
      problem = (error as Error).message
    } finally {
      busy = false
    }
  }
</script>

<svelte:head>
  <title>Join a QR code</title>
  <meta name="robots" content="noindex" />
  <meta name="referrer" content="no-referrer" />
</svelte:head>

<main class="page">
  {#if invite}
    <div>
      <p class="quiet">{invite.invitedBy ?? 'Someone'} shared a QR code with you</p>
      <h1>{invite.qrCode.name}</h1>
    </div>
    {#if alreadyIn}
      <p>You already have this QR code.</p>
      <a class="button" href="/codes/{invite.qrCode.id}">Open it</a>
    {:else}
      <p>{invite.role === 'editor' ? 'You’ll be able to see it, download it and change it.' : 'You’ll be able to see it and download it.'} Everyone on it sees your name, but not your email or phone number.</p>
      {#if !session.signedIn}
        <button class="button" onclick={() => (session.signInOpen = true)}>Sign in to join</button>
      {:else if me && !me.name}
        <NameForm {me} action="Join" onsaved={async (next) => { await join(); me = next }} />
      {:else if me}
        <p>Joining as <strong>{me.name}</strong>. <a href="/account">Change your name</a></p>
        <button class="button" disabled={busy} onclick={join}>Join</button>
      {/if}
    {/if}
    {#if problem}<p class="wrong" role="alert">{problem}</p>{/if}
  {:else if problem}
    <h1>Can’t open this invite</h1>
    <p>{problem}</p>
  {/if}
</main>

<style>
  main { display: grid; gap: 1.25rem; justify-items: start; max-width: 36rem }
  h1 { overflow-wrap: anywhere }
</style>
