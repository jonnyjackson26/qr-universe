import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

/** Nothing that looks alike: no 0/o, 1/l/i. 31^7 is about 27 billion codes. */
const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz'
export const newShortCode = () => Array.from({ length: 7 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')

export const newApiKey = () => `qru_${randomBytes(24).toString('base64url')}`

export const newInviteToken = () => randomBytes(18).toString('base64url')

export const sixDigits = () => String(randomInt(1_000_000)).padStart(6, '0')

/** Lets us count requests per address without storing the address. */
export const maskIp = (ip: string, secret: string) => createHmac('sha256', secret).update(ip).digest('hex').slice(0, 24)

export const sameSecret = (a: string, b: string) => timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)))
