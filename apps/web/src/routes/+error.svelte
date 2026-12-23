<script lang="ts">
  import { page } from '$app/state'
</script>

<svelte:head><title>Page not found</title></svelte:head>
<main class="page">
  <h1>{page.status === 404 ? 'There’s no page here' : 'Something went wrong'}</h1>
  <p>{page.status === 404 ? 'The link may be old or mistyped.' : 'Reload the page to try again.'} <a href="/">Make a QR code</a>.</p>
</main>
