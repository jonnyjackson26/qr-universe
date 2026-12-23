<script lang="ts">
  import type { Snippet } from 'svelte'

  /** The corners a camera draws around a code. `found` pulls them in. */
  let { found = false, children }: { found?: boolean; children: Snippet } = $props()
</script>

<div class={['brackets', { found }]}>
  <i></i><i></i><i></i><i></i>
  {@render children()}
</div>

<style>
  .brackets { position: relative; view-transition-name: frame; --reach: 0.75rem }
  .brackets.found { --reach: 0.25rem }
  i {
    position: absolute; width: 1.75rem; height: 1.75rem; border: 0 solid var(--ink); pointer-events: none;
    inset: calc(-1 * var(--reach)) auto auto calc(-1 * var(--reach)); border-width: 5px 0 0 5px;
    transition: inset 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  i:nth-of-type(2) { inset: calc(-1 * var(--reach)) calc(-1 * var(--reach)) auto auto; border-width: 5px 5px 0 0 }
  i:nth-of-type(3) { inset: auto calc(-1 * var(--reach)) calc(-1 * var(--reach)) auto; border-width: 0 5px 5px 0 }
  i:nth-of-type(4) { inset: auto auto calc(-1 * var(--reach)) calc(-1 * var(--reach)); border-width: 0 0 5px 5px }
</style>
