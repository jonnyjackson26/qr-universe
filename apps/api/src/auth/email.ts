import type { Env } from '../env.ts'
import * as template from './code-email.ts'

const escape = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

/**
 * The code email. The auth server fetches it from us and fills in {{ .Token }};
 * for emails we send ourselves, pass the code.
 */
export function codeEmail(env: Env, code = '{{ .Token }}') {
  const fill = (text: string, clean = (value: string) => value) =>
    text
      .replaceAll('[[APP_NAME]]', () => clean(env.APP_NAME))
      .replaceAll('[[COLOR]]', env.BRAND_COLOR)
      .replaceAll('[[MINUTES]]', '15')
      .replaceAll('[[CODE]]', code)
  return { subject: fill(template.subject), html: fill(template.html, escape) }
}

export async function sendCodeEmail(env: Env, to: string, code: string): Promise<boolean> {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: `"${env.APP_NAME.replace(/["\\]/g, '')}" <${env.EMAIL_FROM}>`, to: [to], ...codeEmail(env, code) }),
  })
  if (!res.ok) console.error('resend: send failed', res.status)
  return res.ok
}

/** Twilio Verify sends and checks phone codes itself. */
export async function twilio(env: Env, path: 'Verifications' | 'VerificationCheck', form: Record<string, string>) {
  return fetch(`https://verify.twilio.com/v2/Services/${env.TWILIO_VERIFY_SID}/${path}`, {
    method: 'POST',
    headers: { authorization: `Basic ${Buffer.from(`${env.TWILIO_KEY_SID}:${env.TWILIO_KEY_SECRET}`).toString('base64')}` },
    body: new URLSearchParams(form),
  })
}
