import { createHmac } from 'node:crypto'
import { Tronergy, type VerifyWebhookInput, verifyWebhook, WebhookVerificationError } from 'tronergy'
import { expect, test } from 'vitest'
import { errorOf } from './mock.js'

const event = { id: '1', type: 'operation.completed', createdAt: '2026-12-24T00:00:00.000Z', data: { name: 'Zoë' } }
const body = JSON.stringify(event)
const now = () => String(Math.floor(Date.now() / 1000))
const sign = (secret: string, timestamp: string, text = body) =>
  `v1=${createHmac('sha256', secret).update(`${timestamp}.${text}`).digest('hex')}`

function signed(change: Partial<VerifyWebhookInput> = {}, timestamp = now()): VerifyWebhookInput {
  const headers = { 'x-tronergy-timestamp': timestamp, 'x-tronergy-signature': sign('secret', timestamp) }
  return { body, headers, secret: 'secret', ...change }
}

test('returns the event of a genuine request, for text, bytes, and every kind of headers', async () => {
  const input = signed()
  const plain = input.headers as Record<string, string>
  const capitals = Object.fromEntries(Object.entries(plain).map(([name, value]) => [name.toUpperCase(), [value]]))
  for (const headers of [plain, new Headers(plain), capitals]) {
    expect(await verifyWebhook({ ...input, headers })).toEqual(event)
    expect(await new Tronergy().webhooks.verify({ ...input, body: Buffer.from(body), headers })).toEqual(event)
  }
})

test('accepts the old and the new secret while a secret is changed', async () => {
  const timestamp = now()
  const headers = {
    'x-tronergy-timestamp': timestamp,
    'x-tronergy-signature': `${sign('new', timestamp)}, ${sign('old', timestamp)}`,
  }
  for (const secret of ['new', 'old']) expect(await verifyWebhook({ body, headers, secret })).toEqual(event)
  await errorOf(verifyWebhook({ body, headers, secret: 'other' }), WebhookVerificationError)
})

test.each<[string, () => VerifyWebhookInput]>([
  ['a changed body', () => signed({ body: `${body} ` })],
  ['a wrong secret', () => signed({ secret: 'other' })],
  ['an empty secret', () => signed({ secret: '' })],
  ['no headers', () => signed({ headers: {} })],
  ['a broken signature', () => signed({ headers: { 'x-tronergy-timestamp': now(), 'x-tronergy-signature': 'v1=zz' } })],
  ['an old request', () => signed({}, String(Number(now()) - 301))],
  ['a request from the future', () => signed({}, String(Number(now()) + 310))],
  ['an own time limit', () => signed({ toleranceSeconds: 10 }, String(Number(now()) - 12))],
])('refuses %s', async (_name, input) => {
  expect((await errorOf(verifyWebhook(input()), WebhookVerificationError)).code).toBe('WEBHOOK_NOT_VERIFIED')
})
