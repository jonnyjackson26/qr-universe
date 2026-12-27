import { Hono } from 'hono'
import type { Env } from '../env.ts'

/** Tells phones which apps may open invite links. Apple and Google read these files, and only invite links are listed. */
export function appLinkRoutes(env: Env) {
  const android = new Map<string, string[]>()
  for (const entry of env.APP_LINKS_ANDROID) {
    const [name = '', print = ''] = entry.split('=')
    android.set(name, [...(android.get(name) ?? []), print])
  }
  return new Hono()
    .get('/.well-known/apple-app-site-association', (c) =>
      c.json({ applinks: { details: env.APP_LINKS_IOS.length ? [{ appIDs: env.APP_LINKS_IOS, components: [{ '/': '/join/*' }] }] : [] } }),
    )
    .get('/.well-known/assetlinks.json', (c) =>
      c.json(
        [...android].map(([name, prints]) => ({
          relation: ['delegate_permission/common.handle_all_urls'],
          target: { namespace: 'android_app', package_name: name, sha256_cert_fingerprints: prints },
        })),
      ),
    )
}
