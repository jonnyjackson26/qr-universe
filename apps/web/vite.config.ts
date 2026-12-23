import adapter from '@sveltejs/adapter-static'
import { sveltekit } from '@sveltejs/kit/vite'
import { defineConfig } from 'vite'

const api = 'http://localhost:3000'

export default defineConfig({
  // Public pages are built to HTML. Everything else opens 200.html and runs in the browser.
  plugins: [sveltekit({ adapter: adapter({ fallback: '200.html', precompress: false }) })],
  server: { proxy: { '/v1': api, '/auth': api, '/functions': api, '/config.json': api, '/r/': api } },
})
