<script lang="ts">
  import { goto } from '$app/navigation'
  import { api, type Invite, type Me, type Person, type QrCode, type Role } from './api.ts'
  import NameForm from './NameForm.svelte'
  import { session, settled } from './session.svelte.ts'
  import { count, day, roleName } from './words.ts'

  let { code, onchange }: { code: QrCode; onchange: () => void } = $props()

  let people = $state<Person[]>([])
  let invites = $state<Invite[]>([])
  let me = $state<Me | null>(null)
  let copied = $state('')
  let busy = $state(false)
  let problem = $state('')
  let role = $state<'viewer' | 'editor'>('viewer')
  let maxUses = $state<number | null>(null)
  let expiresInDays = $state<number | null>(7)

  const manages = $derived(code.role === 'owner' || code.role === 'admin')
  const path = $derived(`/qr-codes/${code.id}`)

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

  const load = () => run(async () => {
    const [who, links, you] = await Promise.all([
      api<{ items: Person[] }>('GET', `${path}/people`),
      manages ? api<{ items: Invite[] }>('GET', `${path}/invites`) : { items: [] },
      api<Me>('GET', '/me'),
    ])
    people = who.items
    invites = links.items
    me = you
  })
  $effect(() => {
    if (settled() && session.signedIn) void load()
  })

  const changeRole = (person: Person, next: Role) => run(async () => {
    try {
      await api('PATCH', `${path}/people/${person.id}`, { role: next })
      onchange()
    } finally {
      await load()
    }
    // Making yourself less than an admin changes what this page may show.
    if (person.you) location.reload()
  })

  const remove = (person: Person) => {
    if (!confirm(person.you ? `Leave “${code.name}”? You’ll need a new invite to come back.` : `Remove ${person.name ?? 'this person'}? They lose this QR code right away.`)) return
    void run(async () => {
      await api('DELETE', `${path}/people/${person.id}`)
      if (person.you) return void (await goto('/codes'))
      onchange()
      people = people.filter((other) => other.id !== person.id)
      if (invites.length && confirm('Turn off the invite links too? Anyone who still has one can join again.')) {
        await api('DELETE', `${path}/invites`)
        invites = []
      }
    })
  }

  const create = (event: SubmitEvent) => {
    event.preventDefault()
    void run(async () => {
      const made = await api<Invite>('POST', `${path}/invites`, { role, maxUses, expiresInDays })
      invites = [made, ...invites]
      await copy(made)
    })
  }

  async function copy(invite: Invite) {
    try {
      await navigator.clipboard.writeText(invite.url)
      copied = invite.id
    } catch {
      copied = '' // The link is on screen, to copy by hand.
    }
  }

  const turnOff = (invite: Invite) => run(async () => {
    await api('DELETE', `${path}/invites/${invite.id}`)
    invites = invites.filter((other) => other.id !== invite.id)
  })
</script>

<section>
  <h2>People</h2>
  {#if !session.signedIn}
    <p><button class="link" onclick={() => (session.signInOpen = true)}>Sign up free</button> to share this QR code with other people.</p>
  {:else}
    {#if people.length > 1}
      <ul>
        {#each people as person (person.id)}
          <li>
            <span><strong>{person.name ?? 'No name yet'}</strong>{#if person.you}{' '}<span class="quiet">(you)</span>{/if}</span>
            <span class="actions">
              {#if manages && person.role !== 'owner'}
                <select aria-label="Role of {person.name}" value={person.role} disabled={busy} onchange={(event) => changeRole(person, event.currentTarget.value as Role)}>
                  {#each ['viewer', 'editor', 'admin'] as const as option}<option value={option}>{roleName[option]}</option>{/each}
                </select>
              {:else}<span class="quiet">{roleName[person.role]}</span>{/if}
              {#if person.role !== 'owner' && (manages || person.you)}
                <button class="link" disabled={busy} onclick={() => remove(person)}>{person.you ? 'Leave' : 'Remove'} <span class="sr">{person.name}</span></button>
              {/if}
            </span>
          </li>
        {/each}
      </ul>
    {/if}

    {#if manages}
      {#if me && !me.name}
        <p>To share this QR code, choose the name other people will see.</p>
        <NameForm {me} action="Continue" onsaved={(next) => { me = next; void load() }} />
      {:else if me}
        <p>Send someone a link to let them in. Viewers can look and download. Editors can change it too. Admins also manage people.</p>
        {#if code.type === 'wifi'}<p><strong>Everyone you share this with can see the Wi-Fi password.</strong></p>{/if}
        {#if invites.length}
          <ul>
            {#each invites as invite (invite.id)}
              <li class="invite">
                <span class="about">
                  <span class="url">{invite.url}</span>
                  <span class="quiet">{roleName[invite.role]}, {invite.maxUses ? `${invite.uses} of ${count(invite.maxUses, 'person', 'people')} joined` : `${invite.uses} joined`}, {invite.expiresAt ? `until ${day(invite.expiresAt)}` : 'never expires'}</span>
                </span>
                <span class="actions">
                  <button class="link" onclick={() => copy(invite)}>{copied === invite.id ? 'Copied' : 'Copy'}</button>
                  <button class="link" disabled={busy} onclick={() => turnOff(invite)}>Turn off</button>
                </span>
              </li>
            {/each}
          </ul>
        {/if}
        <form onsubmit={create}>
          <label class="field"><span>They join as</span><select bind:value={role}><option value="viewer">Viewer</option><option value="editor">Editor</option></select></label>
          <label class="field"><span>Works for</span>
            <select bind:value={maxUses}><option value={null}>Any number</option>{#each [1, 5, 10, 25] as people}<option value={people}>{count(people, 'person', 'people')}</option>{/each}</select>
          </label>
          <label class="field"><span>Expires</span>
            <select bind:value={expiresInDays}><option value={1}>In 1 day</option><option value={7}>In 7 days</option><option value={30}>In 30 days</option><option value={null}>Never</option></select>
          </label>
          <button class="button" disabled={busy}>Create link</button>
        </form>
      {/if}
    {/if}
  {/if}
  {#if problem}<p class="wrong" role="alert">{problem}</p>{/if}
</section>

<style>
  section { display: grid; gap: 1rem; width: 100%; min-width: 0 }
  ul { list-style: none; margin: 0; padding: 0; border-top: 2px solid var(--ink) }
  li { display: flex; justify-content: space-between; align-items: center; gap: 0.5rem 1rem; min-height: 3.25rem; padding: 0.375rem 0; border-bottom: 1px solid var(--line) }
  li > :first-child { min-width: 0; overflow-wrap: anywhere }
  .actions { display: inline-flex; align-items: center; gap: 1rem; white-space: nowrap }
  li select { min-height: 2.5rem; padding: 0 0.5rem; border: 2px solid var(--line); background: var(--paper) }
  .about { display: grid } .url { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; user-select: all }
  form { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0.75rem }
  form .button { justify-self: start }
  @media (max-width: 40rem) { form { grid-template-columns: 1fr } .invite { flex-wrap: wrap } }
</style>
