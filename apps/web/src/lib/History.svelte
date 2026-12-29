<script lang="ts">
  import { api, type HistoryEntry } from './api.ts'
  import { historyDay, historyText, time } from './words.ts'

  /** `changes` goes up whenever something may have changed, to look again. */
  let { id, changes }: { id: string; changes: number } = $props()

  const FEW = 5
  const MORE = 25
  type Page = { items: HistoryEntry[]; nextCursor: string | null }

  let entries = $state<HistoryEntry[]>([])
  let next = $state<string | null>(null)
  let busy = $state(false)
  let problem = $state('')
  let asked = 0

  async function load(cursor: string | null) {
    const turn = ++asked
    busy = true
    problem = ''
    try {
      const page = await api<Page>('GET', `/qr-codes/${id}/history?limit=${cursor ? MORE : FEW}${cursor ? `&cursor=${cursor}` : ''}`)
      if (turn !== asked) return
      entries = cursor ? [...entries, ...page.items] : page.items
      next = page.nextCursor
    } catch (error) {
      if (turn === asked) problem = (error as Error).message
    } finally {
      if (turn === asked) busy = false
    }
  }
  $effect(() => {
    void changes
    void load(null)
  })

  const days = $derived.by(() => {
    const groups: { title: string; entries: HistoryEntry[] }[] = []
    for (const entry of entries) {
      const title = historyDay(entry.at)
      if (groups.at(-1)?.title === title) groups.at(-1)!.entries.push(entry)
      else groups.push({ title, entries: [entry] })
    }
    return groups
  })
</script>

<section>
  <h2>History</h2>
  {#each days as { title, entries } (title)}
    <div>
      <h3>{title}</h3>
      <ul>
        {#each entries as entry (entry.id)}
          <li><span>{historyText(entry)}</span><time class="quiet" datetime={entry.at}>{time(entry.at)}</time></li>
        {/each}
      </ul>
    </div>
  {/each}
  {#if next}<button class="button plain" disabled={busy} onclick={() => load(next)}>Show more</button>{/if}
  {#if problem}<p class="wrong" role="alert">{problem}</p>{/if}
</section>

<style>
  section { display: grid; gap: 1rem; width: 100%; min-width: 0 }
  h3 { margin: 0 0 0.375rem; font-size: 1rem; font-weight: 600 }
  ul { list-style: none; margin: 0; padding: 0; border-top: 2px solid var(--ink) }
  li { display: flex; justify-content: space-between; align-items: baseline; gap: 0.5rem 1rem; padding: 0.75rem 0; border-bottom: 1px solid var(--line) }
  li > :first-child { min-width: 0; overflow-wrap: anywhere }
  time { white-space: nowrap; font-variant-numeric: tabular-nums }
  button { justify-self: start }
</style>
