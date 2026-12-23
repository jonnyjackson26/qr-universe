<script lang="ts">
  import type { QrType } from './api.ts'

  /** The details each kind of code needs. */
  let { type, data = $bindable() }: { type: Exclude<QrType, 'url'>; data: Record<string, any> } = $props()
</script>

<div class="fields">
  {#if type === 'wifi'}
    <label class="field wide"><span>Network name</span><input bind:value={data.ssid} required maxlength="32" autocomplete="off" spellcheck="false" /></label>
    <label class="field"><span>Security</span>
      <select bind:value={data.security}><option value="WPA">WPA (most networks)</option><option value="WEP">WEP</option><option value="nopass">No password</option></select>
    </label>
    {#if data.security !== 'nopass'}
      <label class="field"><span>Password</span><input bind:value={data.password} required maxlength="63" autocomplete="off" spellcheck="false" /></label>
    {/if}
  {:else if type === 'contact'}
    <label class="field"><span>First name</span><input bind:value={data.firstName} required maxlength="100" autocomplete="off" /></label>
    <label class="field"><span>Last name</span><input bind:value={data.lastName} maxlength="100" autocomplete="off" /></label>
    <label class="field"><span>Phone</span><input bind:value={data.phone} type="tel" maxlength="40" autocomplete="off" /></label>
    <label class="field"><span>Email</span><input bind:value={data.email} type="email" autocomplete="off" spellcheck="false" /></label>
    <label class="field"><span>Company</span><input bind:value={data.organization} maxlength="200" autocomplete="off" /></label>
    <label class="field"><span>Website</span><input bind:value={data.website} inputmode="url" autocomplete="off" spellcheck="false" /></label>
  {:else}
    <label class="field wide"><span>App Store link</span><input bind:value={data.appStoreUrl} inputmode="url" placeholder="apps.apple.com/app/…" autocomplete="off" spellcheck="false" /></label>
    <label class="field wide"><span>Google Play link</span><input bind:value={data.playStoreUrl} inputmode="url" placeholder="play.google.com/store/apps/…" autocomplete="off" spellcheck="false" /></label>
    <label class="field wide"><span>Everyone else goes to</span><input bind:value={data.fallbackUrl} inputmode="url" placeholder="example.com" autocomplete="off" spellcheck="false" /></label>
  {/if}
</div>

<style>
  .fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr)); gap: 1rem }
  .wide { grid-column: 1 / -1 }
</style>
