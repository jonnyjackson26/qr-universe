<script lang="ts">
  import { api, type Me } from './api.ts'

  let { me, action = 'Save', onsaved }: { me: Me | null; action?: string; onsaved: (me: Me) => void | Promise<void> } = $props()

  // Only the starting value. After that it's whatever they type.
  // svelte-ignore state_referenced_locally
  let name = $state(me?.name ?? '')
  let busy = $state(false)
  let problem = $state('')

  async function save(event: SubmitEvent) {
    event.preventDefault()
    busy = true
    problem = ''
    try {
      await onsaved(await api<Me>('PATCH', '/me', { name }))
    } catch (error) {
      problem = (error as Error).message
    } finally {
      busy = false
    }
  }
</script>

<form onsubmit={save}>
  <label class="field"><span>Name</span><input bind:value={name} required maxlength="60" autocomplete="name" /></label>
  <button class="button" disabled={busy || !name.trim() || name.trim() === me?.name}>{action}</button>
</form>
{#if problem}<p class="wrong" role="alert">{problem}</p>{/if}

<style>
  form { display: grid; grid-template-columns: 1fr auto; gap: 0.75rem; align-items: end; width: 100%; max-width: 28rem }
</style>
