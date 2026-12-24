import { InvalidInputError, WebhookVerificationError } from './core/errors.js'
import type { WebhookEventType } from './generated/types.gen.js'

const TOLERANCE_SECONDS = 300

export interface WebhookEvent {
  /** The same event can arrive twice. Remember the ID and handle it once. */
  id: string
  type: WebhookEventType | 'webhook.test' | (string & {})
  createdAt: string
  data: Record<string, unknown>
}

type WebhookHeaders = Headers | Record<string, string | string[] | undefined>

export interface VerifyWebhookInput {
  /** The request body as received, before any JSON parsing. */
  body: string | Uint8Array
  /** The headers of the request. */
  headers: WebhookHeaders
  /** The secret of your webhook endpoint, starting with `whsec_`. */
  secret: string
  /** How old a request may be, 300 seconds by default. This stops someone from sending an old request again. */
  toleranceSeconds?: number | undefined
}

/** Checks that a webhook came from Tronergy and returns its event. Throws `WebhookVerificationError` when it did not. */
export async function verifyWebhook({
  body,
  headers,
  secret,
  toleranceSeconds = TOLERANCE_SECONDS,
}: VerifyWebhookInput): Promise<WebhookEvent> {
  if (!Number.isFinite(toleranceSeconds) || toleranceSeconds < 0) {
    throw new InvalidInputError('INVALID_TOLERANCE', 'toleranceSeconds must be a number, 0 or more')
  }
  // Not `instanceof`: a test runner can have its own `Uint8Array`.
  if (typeof body !== 'string' && Object.prototype.toString.call(body) !== '[object Uint8Array]') {
    throw new WebhookVerificationError('Pass the body as received, as text or bytes, before any JSON parsing')
  }
  if (!secret) throw new WebhookVerificationError('The webhook secret is empty')
  const timestamp = readHeader(headers, 'x-tronergy-timestamp')
  const signatures = readHeader(headers, 'x-tronergy-signature')
  if (!timestamp || !signatures || !/^\d+$/.test(timestamp)) {
    throw new WebhookVerificationError('The signature headers are missing')
  }
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > toleranceSeconds) {
    throw new WebhookVerificationError('The timestamp is too old or in the future')
  }
  const encoder = new TextEncoder()
  const content = typeof body === 'string' ? encoder.encode(body) : body
  const prefix = encoder.encode(`${timestamp}.`)
  const signed = new Uint8Array(prefix.length + content.length)
  signed.set(prefix)
  signed.set(content, prefix.length)
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'verify',
  ])
  for (const part of signatures.split(',')) {
    const signature = /^v1=((?:[0-9a-f]{2}){32})$/i.exec(part.trim())?.[1]
    if (!signature) continue
    const bytes = Uint8Array.from(signature.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))
    if (await crypto.subtle.verify('HMAC', key, bytes, signed)) return parseEvent(content)
  }
  throw new WebhookVerificationError('The signature does not match')
}

function readHeader(headers: WebhookHeaders, name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined
  const value = Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1]
  return Array.isArray(value) ? value.join(',') : value
}

function parseEvent(content: Uint8Array): WebhookEvent {
  try {
    return JSON.parse(new TextDecoder().decode(content))
  } catch {
    throw new WebhookVerificationError('The body is not JSON')
  }
}
