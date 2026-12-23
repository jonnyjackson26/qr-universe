/** Text that goes inside a static code. Phones read these formats directly. */

export type Wifi = { ssid: string; password?: string; security: 'WPA' | 'WEP' | 'nopass'; hidden?: boolean }

export type Contact = {
  firstName: string
  lastName?: string
  organization?: string
  title?: string
  phone?: string
  email?: string
  website?: string
}

const escapeWifi = (value: string) => value.replace(/([\\;,:"])/g, '\\$1')

export function wifiContent({ ssid, password, security, hidden }: Wifi): string {
  const secret = security === 'nopass' ? '' : `P:${escapeWifi(password ?? '')};`
  return `WIFI:T:${security};S:${escapeWifi(ssid)};${secret}${hidden ? 'H:true;' : ''};`
}

const escapeVcard = (value: string) =>
  value.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1')

export function contactVcard(contact: Contact): string {
  const { firstName, lastName = '', organization, title, phone, email, website } = contact
  const line = (key: string, value?: string) => (value ? [`${key}:${escapeVcard(value)}`] : [])
  return [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `N:${escapeVcard(lastName)};${escapeVcard(firstName)};;;`,
    `FN:${escapeVcard([firstName, lastName].filter(Boolean).join(' '))}`,
    ...line('ORG', organization),
    ...line('TITLE', title),
    ...line('TEL;TYPE=CELL', phone),
    ...line('EMAIL', email),
    ...line('URL', website),
    'END:VCARD',
    '',
  ].join('\r\n')
}
