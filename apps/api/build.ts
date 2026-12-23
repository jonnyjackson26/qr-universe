import { build } from 'esbuild'

// Bundled so production needs no install step. resvg is a compiled add-on, so it stays outside.
await build({
  entryPoints: ['src/server.ts', 'src/vercel.ts', 'src/migrate.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outdir: 'dist',
  external: ['@resvg/resvg-js'],
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  logLevel: 'warning',
})
