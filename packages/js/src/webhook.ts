const TOLERANCE_SECONDS = 300

/**
 * Checks that a webhook came from Tronergy. Pass the raw request body, before any JSON parsing.
 * `timestamp` is the `X-Tronergy-Timestamp` header, `signature` is `X-Tronergy-Signature`.
 */
export async function verifyWebhook(input: {
  body: string
  timestamp: string | null | undefined
  signature: string | null | undefined
  secret: string
  nowSeconds?: number
}): Promise<boolean> {
  const { body, timestamp, signature, secret, nowSeconds = Date.now() / 1000 } = input
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return false
  if (Math.abs(nowSeconds - Number(timestamp)) > TOLERANCE_SECONDS) return false
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
  const signed = encoder.encode(`${timestamp}.${body}`)
  for (const part of signature.split(',')) {
    const given = /^v1=([0-9a-f]{64})$/i.exec(part.trim())?.[1]
    if (!given) continue
    const bytes = Uint8Array.from(given.match(/../g)!, (pair) => Number.parseInt(pair, 16))
    if (await crypto.subtle.verify('HMAC', key, bytes, signed)) return true
  }
  return false
}
