import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

/**
 * The website's files, for self-hosting. On Vercel its CDN serves them instead.
 * Public pages are files (/privacy is privacy.html); the rest open in the app.
 */
export function website(folder: string) {
  const shell = readFileSync(join(folder, '200.html'), 'utf8')
  const root = relative(process.cwd(), folder) || '.'
  const inApp = /^\/(codes(\/[^/.]+)?|account|join\/[^/.]+)\/?$/
  return new Hono()
    .use('/_app/immutable/*', async (c, next) => {
      await next()
      if (c.res.ok) c.res.headers.set('cache-control', 'public, max-age=31536000, immutable')
    })
    .get('/', serveStatic({ root, path: 'index.html' }))
    .get('/*', serveStatic({ root }))
    .get('/*', serveStatic({ root, rewriteRequestPath: (path) => (/\.[a-z0-9]+$/i.test(path) ? path : `${path.replace(/\/$/, '')}.html`) }))
    .get('/*', async (c, next) => {
      if (inApp.test(c.req.path)) return c.html(shell, 200, { 'cache-control': 'no-cache' })
      await next()
      // A person following a bad link gets a page, not JSON.
      if (c.res.status === 404 && c.req.header('accept')?.includes('text/html') && !c.res.headers.get('content-type')?.includes('html')) c.res = c.html(shell, 404)
    })
}
