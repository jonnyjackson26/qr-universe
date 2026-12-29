<script lang="ts">
  import { renderSvg, styleWarnings, type QrStyle } from '@qr-universe/qr'
  import { goto } from '$app/navigation'
  import { page } from '$app/state'
  import { api, type QrCode, type QrType, type Stats } from '#lib/api.ts'
  import Brackets from '#lib/Brackets.svelte'
  import Fields from '#lib/Fields.svelte'
  import History from '#lib/History.svelte'
  import People from '#lib/People.svelte'
  import { session } from '#lib/session.svelte.ts'
  import { carryOver, count, day, destination, kindName, switchable } from '#lib/words.ts'

  let code = $state<QrCode | null>(null)
  let stats = $state<Stats | null>(null)
  let type = $state<QrType>('url')
  let data = $state<Record<string, any>>({})
  let name = $state('')
  let style = $state<QrStyle | null>(null)
  let problem = $state('')
  let said = $state('')
  let saving = $state(false)
  /** Counts what may be new in the history. */
  let changes = $state(0)

  const clean = (value: Record<string, any>) => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== '' && v !== undefined))

  const id = $derived(page.params.id)
  const canEdit = $derived(!!code && code.role !== 'viewer')
  const svg = $derived(code && style ? renderSvg(code.content, style, 512) : '')
  const warnings = $derived(style ? styleWarnings(style) : [])
  const detailsChanged = $derived(!!code && (name.trim() !== code.name || type !== code.type || JSON.stringify(clean(data)) !== JSON.stringify(code.data)))
  const styleChanged = $derived(!!code && !!style && JSON.stringify(style) !== JSON.stringify(code.style))

  function show(next: QrCode) {
    code = next
    name = next.name
    type = next.type
    data = { ...next.data }
    style = { ...next.style }
  }

  /** Only on screen until Save. Going back to the saved type brings its details back. */
  function choose(next: QrType) {
    data = next === code!.type ? { ...code!.data } : carryOver(type, data, next)
    type = next
  }

  $effect(() => {
    if (!session.ready || session.signInOpen) return
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
    void (async () => {
      try {
        const next = await api<QrCode>('GET', `/qr-codes/${id}`)
        show(next)
        if (next.dynamic) stats = await api<Stats>('GET', `/qr-codes/${id}/stats?days=30&timezone=${encodeURIComponent(timezone)}`)
      } catch (error) {
        problem = (error as Error).message
      }
    })()
  })

  async function save(body: Record<string, unknown>, done: string) {
    saving = true
    problem = said = ''
    try {
      const keep = { type, data: { ...data }, name, style: { ...style! } }
      show(await api<QrCode>('PATCH', `/qr-codes/${id}`, body))
      changes += 1
      // Saving one form shouldn't undo what's half done in the other.
      if (body.style) ({ type, data, name } = keep)
      else style = keep.style
      said = done
    } catch (error) {
      problem = (error as Error).message
    } finally {
      saving = false
    }
  }

  const saveDetails = (event: SubmitEvent) => {
    event.preventDefault()
    void save({ name, ...(code!.dynamic ? { type, data: clean(data) } : {}) }, code!.dynamic ? 'Saved. Printed copies follow along.' : 'Saved.')
  }

  async function download(format: 'svg' | 'png') {
    if (styleChanged) await save({ style }, '')
    if (problem || !code) return
    const picture = renderSvg(code.content, style!, 2048)
    let blob = new Blob([picture], { type: 'image/svg+xml' })
    if (format === 'png') {
      const image = new Image()
      image.src = `data:image/svg+xml;base64,${btoa(picture)}`
      await image.decode()
      const canvas = Object.assign(document.createElement('canvas'), { width: 2048, height: 2048 })
      canvas.getContext('2d')!.drawImage(image, 0, 0, 2048, 2048)
      blob = await new Promise<Blob>((resolve) => canvas.toBlob((made) => resolve(made!), 'image/png'))
    }
    const link = Object.assign(document.createElement('a'), {
      href: URL.createObjectURL(blob),
      download: `${code.name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'qr-code'}.${format}`,
    })
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000)
  }

  async function addLogo(event: Event) {
    const input = event.currentTarget as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file || !style) return
    problem = ''
    try {
      // Shrunk here, so any photo works and nothing big is uploaded.
      const bitmap = await createImageBitmap(file)
      const scale = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height))
      const canvas = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(bitmap.width * scale)), height: Math.max(1, Math.round(bitmap.height * scale)) })
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      style.logo = canvas.toDataURL('image/png')
    } catch {
      problem = 'That picture couldn’t be opened. Try a PNG or JPEG.'
    }
  }

  async function remove() {
    if (!confirm(`Delete this code and its history? Printed copies will stop working${code!.people ? ', and the people you share it with lose it too' : ''}. You can’t undo it.`)) return
    try {
      await api('DELETE', `/qr-codes/${id}`)
      await goto('/codes')
    } catch (error) {
      problem = (error as Error).message
    }
  }

  const most = $derived(Math.max(1, ...(stats?.days.map((d) => d.scans) ?? [])))
  const country = new Intl.DisplayNames(undefined, { type: 'region' })
  const countryName = (value: string | null) => {
    try { return value ? (country.of(value) ?? value) : 'Unknown' } catch { return value ?? 'Unknown' }
  }
</script>

<svelte:head><title>{code?.name ?? 'QR code'}</title></svelte:head>

<main class="page">
  {#if code && style}
    <section class="picture">
      <Brackets>
        <div class="code" role="img" aria-label="QR code for {destination(code)}">{@html svg}</div>
      </Brackets>
      <p class="pill">{destination(code)}</p>
      <div class="downloads">
        <button class="button" onclick={() => download('png')}>Download PNG</button>
        <button class="button plain" onclick={() => download('svg')}>SVG</button>
      </div>
      {#if code.status === 'expired'}
        <p>This code is paused. <button class="link" onclick={() => (session.signInOpen = true)}>Sign up free to switch it back on</button>.</p>
      {:else if code.expiresAt}
        <p>{code.dynamic ? 'Works' : 'Saved here'} until <strong>{day(code.expiresAt)}</strong>. <button class="link" onclick={() => (session.signInOpen = true)}>Sign up free to keep it</button>{code.dynamic ? ' before you print it.' : '.'}</p>
      {/if}
      {#each warnings as warning}<p class="wrong">{warning}</p>{/each}
    </section>

    <div class="controls">
      <p class="status" aria-live="polite">{#if problem}<span class="wrong">{problem}</span>{:else}{said}{/if}</p>

      {#if code.role !== 'owner'}
        <div><h1>{code.name}</h1><p class="quiet">Shared by {code.ownerName ?? 'someone'}. {canEdit ? 'Your changes show for everyone.' : 'You can look and download, but not change it.'}</p></div>
      {/if}

      {#if canEdit}
      <form onsubmit={saveDetails}>
        {#if code.dynamic}
          <label class="field"><span>Type</span>
            <select value={type} onchange={(event) => choose(event.currentTarget.value as QrType)}>
              {#each switchable as kind}<option value={kind}>{kindName[kind]}</option>{/each}
            </select>
          </label>
        {/if}
        {#if type === 'url'}
          <label class="field"><span>Goes to</span><input bind:value={data.url} inputmode="url" required autocomplete="off" spellcheck="false" /></label>
        {:else if code.dynamic}
          <Fields {type} bind:data />
        {:else}
          <p class="quiet">Wi-Fi details are inside the picture. To change them, make a new code and print it again.</p>
        {/if}
        <label class="field"><span>Name in your list</span><input bind:value={name} required maxlength="120" autocomplete="off" /></label>
        <button class="button" disabled={saving || !detailsChanged}>Save</button>
      </form>

      <fieldset>
        <legend><h2>Style</h2></legend>
        <div class="row">
          <label class="swatch"><input type="color" bind:value={style.foreground} /><span>Code</span></label>
          <label class="swatch"><input type="color" value={style.background === 'transparent' ? '#ffffff' : style.background} oninput={(event) => (style!.background = event.currentTarget.value)} /><span>Background</span></label>
          <label class="check"><input type="checkbox" checked={style.background === 'transparent'} onchange={(event) => (style!.background = event.currentTarget.checked ? 'transparent' : '#ffffff')} /><span>No background</span></label>
        </div>
        {#each [['dots', 'Dots'], ['corners', 'Corners']] as const as [part, label]}
          <div class="row" role="radiogroup" aria-label={label}>
            <span class="row-label">{label}</span>
            {#each ['square', 'rounded', 'circle'] as const as shape}
              <label class="shape"><input class="sr" type="radio" name={part} value={shape} bind:group={style[part]} /><i class={shape}></i><span>{shape === 'circle' ? 'Round' : shape === 'rounded' ? 'Soft' : 'Square'}</span></label>
            {/each}
          </div>
        {/each}
        <div class="row">
          <label class="button plain file">{style.logo ? 'Change logo' : 'Add a logo'}<input class="sr" type="file" accept="image/png,image/jpeg,image/webp" onchange={addLogo} /></label>
          {#if style.logo}<button type="button" class="link" onclick={() => (style!.logo = null)}>Remove logo</button>{/if}
          <button type="button" class="button" disabled={saving || !styleChanged} onclick={() => save({ style }, 'Style saved.')}>Save style</button>
        </div>
      </fieldset>
      {/if}

      {#if stats}
        <section class="scans">
          <h2>{stats.total ? `${count(stats.total, 'scan')} in the last 30 days` : 'No scans in the last 30 days'}</h2>
          {#if stats.total}
            <ol class="days" aria-label="Scans per day">
              {#each stats.days as { date, scans }}
                <li title="{day(`${date}T12:00`)}: {count(scans, 'scan')}"><span class="sr">{day(`${date}T12:00`)}: {scans}</span><i style:height="{(scans / most) * 100}%"></i></li>
              {/each}
            </ol>
            <div class="tables">
              {#each [['Where', stats.cities.some((c) => c.name) ? stats.cities.map((c) => ({ ...c, name: c.name ?? 'Unknown' })) : stats.countries.map((c) => ({ ...c, name: countryName(c.name) }))], ['Phone or computer', stats.systems]] as const as [title, rows]}
                <table>
                  <thead><tr><th colspan="2">{title}</th></tr></thead>
                  <tbody>{#each rows.slice(0, 5) as row}<tr><td>{row.name ?? 'Unknown'}</td><td>{row.scans}</td></tr>{/each}</tbody>
                </table>
              {/each}
            </div>
          {/if}
        </section>
      {/if}

      {#key code.id}
        <People {code} onchange={() => (changes += 1)} />
        <History id={code.id} {changes} />
      {/key}

      {#if code.role === 'owner'}<button class="link delete" onclick={remove}>Delete this code</button>{/if}
    </div>
  {:else if problem}
    <div><h1>Can’t open this code</h1><p>{problem}</p><p><a href="/codes">See your codes</a></p></div>
  {/if}
</main>

<style>
  main { display: grid; grid-template-columns: minmax(0, 24rem) minmax(0, 1fr); gap: 2rem 5rem; align-items: start }
  .picture { display: grid; gap: 1.25rem; padding: 0.75rem 0.75rem 0; position: sticky; top: 1rem }
  .code { line-height: 0; background: repeating-conic-gradient(#ddd 0 25%, #fff 0 50%) 0 0 / 1rem 1rem }
  .code :global(svg) { width: 100%; height: auto }
  .pill { justify-self: center; max-width: 100%; margin-top: 0.75rem; padding: 0.25rem 0.875rem; border-radius: 1rem; background: var(--found); color: #000; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
  .downloads { display: grid; grid-template-columns: 1fr auto; gap: 0.75rem }
  .controls { display: grid; gap: 2.25rem; justify-items: start }
  .controls > * { width: 100% }
  .status:empty { display: none }
  form { display: grid; gap: 1rem; justify-items: start }
  form > :global(*:not(button)) { width: 100% }
  fieldset { display: grid; gap: 1rem; margin: 0; padding: 0; border: 0; min-width: 0 }
  legend { padding: 0; margin-bottom: 0.75rem }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem 1.25rem }
  .row-label { width: 4.5rem }
  .swatch, .check, .shape { display: inline-flex; align-items: center; gap: 0.5rem; cursor: pointer; min-height: 2.75rem }
  .swatch input { width: 2.75rem; height: 2.75rem; padding: 0; border: 2px solid var(--line); background: none; cursor: pointer }
  .swatch input::-webkit-color-swatch-wrapper { padding: 0 } .swatch input::-webkit-color-swatch { border: 0; border-radius: 0 }
  .check input { width: 1.25rem; height: 1.25rem; accent-color: var(--ink) }
  .shape i { width: 1.25rem; height: 1.25rem; border: 2px solid var(--quiet) }
  .shape i.rounded { border-radius: 0.4rem } .shape i.circle { border-radius: 50% }
  .shape:has(:checked) { font-weight: 650 } .shape:has(:checked) i { background: var(--ink); border-color: var(--ink) }
  .shape:has(:focus-visible), .file:has(:focus-visible) { outline: 3px solid var(--ink); outline-offset: 3px }
  .scans { display: grid; gap: 1.25rem }
  .days { display: flex; align-items: flex-end; gap: 3px; height: 7rem; margin: 0; padding: 0; list-style: none; border-bottom: 2px solid var(--ink) }
  .days li { flex: 1; height: 100%; display: flex; align-items: flex-end } .days i { display: block; width: 100%; background: var(--ink) } .days li:hover i { background: var(--found) }
  .tables { display: grid; grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); gap: 1.5rem 3rem; align-items: start }
  table { width: 100%; border-collapse: collapse } th { text-align: left; font-weight: 600; padding-bottom: 0.25rem } td { padding: 0.25rem 0; border-top: 1px solid var(--line) } td:last-child { text-align: right; font-variant-numeric: tabular-nums }
  .delete { width: auto; color: var(--wrong) }
  @media (max-width: 52rem) {
    main { grid-template-columns: minmax(0, 1fr) }
    .picture { position: static }
    .row-label { width: 100%; margin-bottom: -0.75rem }
  }
</style>
