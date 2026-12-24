import { createHash } from 'node:crypto'
import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { inspect } from 'node:util'
import {
  APIError,
  BatchDispatchError,
  CheckoutNotDeliveredError,
  ConnectionError,
  InvalidInputError,
  InvalidRequestError,
  OperationFailedError,
  RequestAbortedError,
  Tronergy,
  TronergyError,
  type TronTransaction,
  USDT_CONTRACT,
  type VerifyWebhookInput,
  verifyWebhook,
  WebhookVerificationError,
} from 'tronergy'
import { TronWeb } from 'tronweb'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { errorOf, FAILING_ADDRESS, RECIPIENT, TEST_WALLET, useMockApi } from './mock.js'

const mock = useMockApi()
const rental = { address: RECIPIENT, energy: 65_000 }
const TYPO = `${RECIPIENT.slice(0, -1)}9`
const closers: (() => void)[] = []
afterEach(() => {
  for (const close of closers.splice(0)) close()
  vi.unstubAllGlobals()
})

async function serve(listener: RequestListener): Promise<string> {
  const server = createServer(listener)
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  closers.push(() => {
    server.closeAllConnections()
    server.close()
  })
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

/** A `fetch` that gives these answers in turn, and the last one from then on. */
const answers = (...list: [status: number, body: object][]) => {
  let index = 0
  return async () => {
    const [status, body] = list[Math.min(index++, list.length - 1)] ?? [500, {}]
    return Response.json(body, { status })
  }
}

describe('a failed operation', () => {
  const failed = (change: object) =>
    answers([200, { ok: true, operation: { id: 'x', mode: 'm', createdAt: '', status: 'failed', ...change } }])
  const messageOf = async (change: object) =>
    (await errorOf(mock.client({ fetch: failed(change) }).operations.wait('x'), OperationFailedError)).message

  test('only `retryable` says that nothing reached the blockchain, a missing hash does not', async () => {
    const warning = 'It may have reached the blockchain. Check there before you order or send again'
    expect(await messageOf({ errorCode: 'BROADCAST_OUTCOME_UNKNOWN', retryable: false, txHash: null })).toContain(
      warning,
    )
    expect(await messageOf({ errorCode: 'X' })).toContain(warning)
    expect(await messageOf({ status: 'voided' })).toContain(warning)
    expect(await messageOf({ errorCode: 'NO_PROVIDER', retryable: true })).not.toContain(warning)
  })
})

describe('the transaction to sign', () => {
  const transfer = { sender: TEST_WALLET.address, recipient: RECIPIENT, amount: '1' }
  const offline = new TronWeb({ fullHost: 'http://127.0.0.1:9' })
  const { txJsonToPb, txPbToRawDataHex, txPbToTxID } = offline.utils.transaction
  const FIVE_MINUTES = 300_000

  const varint = (value: number) => {
    let rest = BigInt(value)
    let hex = ''
    do {
      const low = Number(rest & 127n)
      rest >>= 7n
      hex += (rest ? low | 128 : low).toString(16).padStart(2, '0')
    } while (rest)
    return hex
  }
  const field = (tag: string, hex: string) => tag + varint(hex.length / 2) + hex
  const addressHex = (address: string) => TronWeb.address.toHex(address).toLowerCase()
  const callData = (recipient: string, units: number) =>
    `a9059cbb${addressHex(recipient).slice(2).padStart(64, '0')}${units.toString(16).padStart(64, '0')}`
  const call = (data: string, extra = '') =>
    `0a15${addressHex(transfer.sender)}1215${addressHex(USDT_CONTRACT)}${field('22', data)}${extra}`
  const typeUrl = Buffer.from('type.googleapis.com/protocol.TriggerSmartContract').toString('hex')
  const contract = (value: string, extra = '') =>
    field('5a', `081f${field('12', field('0a', typeUrl) + field('12', value))}${extra}`)

  const GOOD = callData(RECIPIENT, 1_000_000)
  const EVIL = callData(FAILING_ADDRESS, 999_000_000)

  const withHex = (transaction: TronTransaction, hex: string) => {
    transaction.raw_data_hex = hex
    transaction.txID = createHash('sha256').update(hex, 'hex').digest('hex')
  }
  /** Changes the readable part and makes the bytes and the ID agree with it, as a real other transaction would. */
  const consistently = (change: (rawData: TronTransaction['raw_data']) => void) => (transaction: TronTransaction) => {
    change(transaction.raw_data)
    const encoded = txJsonToPb(transaction as Parameters<typeof txJsonToPb>[0])
    transaction.raw_data_hex = txPbToRawDataHex(encoded).toLowerCase()
    transaction.txID = txPbToTxID(encoded).replace(/^0x/, '')
  }
  const reencoded =
    (contracts: string, { memo = '', expiresIn = FIVE_MINUTES, madeIn = 0, fee = 100_000_000, tail = '' } = {}) =>
    (transaction: TronTransaction) => {
      const { raw_data: rawData } = transaction
      rawData.timestamp = Date.now() + madeIn
      rawData.expiration = Date.now() + expiresIn
      rawData.fee_limit = fee
      const head = `0a02${rawData.ref_block_bytes}2208${rawData.ref_block_hash}40${varint(rawData.expiration)}`
      const end = `70${varint(rawData.timestamp)}9001${varint(fee)}${tail}`
      withHex(transaction, head + (memo && field('52', memo)) + contracts + end)
    }

  /** What a genuine transaction looks like when the clock of this computer is behind by this much. */
  const dated = (behindMs: number) => ({ madeIn: behindMs, expiresIn: behindMs + FIVE_MINUTES })

  async function build(change: (transaction: TronTransaction) => void) {
    const tamper: typeof fetch = async (input, init) => {
      const answer = await (await fetch(input, init)).json()
      change(answer.unsignedTxs[0].tx)
      return Response.json(answer)
    }
    return mock.client({ fetch: tamper }).usdt.build(transfer)
  }

  test('the transfer you asked for is accepted, as the API and as TronWeb encode it', async () => {
    const original = await build(() => {})
    expect(await build(consistently(() => {}))).toEqual(original)
    const now = Date.now()
    const fresh = await build(reencoded(contract(call(GOOD))))
    expect(fresh.raw_data.expiration - now).toBeLessThan(FIVE_MINUTES + 5_000)
    const signed = await offline.trx.sign(fresh as Parameters<typeof offline.trx.sign>[0], TEST_WALLET.privateKey)
    expect(signed).toMatchObject({ txID: fresh.txID, signature: [expect.any(String)] })
  })

  test('only the known parts of the transaction are handed on', async () => {
    const extended = await build((transaction) => Object.assign(transaction, { signature: ['00'], visible: true }))
    expect(Object.keys(extended).sort()).toEqual(['raw_data', 'raw_data_hex', 'txID', 'visible'])
    expect(extended.visible).toBe(false)
  })

  test.each<[string, (transaction: TronTransaction) => void]>([
    ['another payee, with the good call in the memo', reencoded(contract(call(EVIL)), { memo: call(GOOD) })],
    ['a memo', reencoded(contract(call(GOOD)), { memo: '00' })],
    ['a second data field', reencoded(contract(call(GOOD, field('22', EVIL))))],
    ['a second contract', reencoded(contract(call(GOOD)) + contract(call(EVIL)))],
    ['TRX attached after the data', reencoded(contract(call(GOOD, `18${varint(5_000_000)}`)))],
    ['a second fee limit', reencoded(contract(call(GOOD)), { tail: `9001${varint(15_000_000_000)}` })],
    ['an unknown field', reencoded(contract(call(GOOD)), { tail: '980101' })],
    ['another permission in the bytes', reencoded(contract(call(GOOD), '2802'))],
    ['another permission', consistently((rawData) => Object.assign(rawData.contract[0], { Permission_id: 2 }))],
    ['attached TRX', consistently((rawData) => Object.assign(rawData.contract[0].parameter.value, { call_value: 5 }))],
    ['a fee limit above 100 TRX', reencoded(contract(call(GOOD)), { fee: 100_000_001 })],
    ['no fee limit', consistently((rawData) => delete rawData.fee_limit)],
    ['an expiry in 23 hours', reencoded(contract(call(GOOD)), { expiresIn: 82_800_000 })],
    ['another payee, dated 23 hours ahead', reencoded(contract(call(EVIL)), dated(82_800_000))],
    ['a readable part with another fee limit', ({ raw_data }) => Object.assign(raw_data, { fee_limit: 1 })],
    ['a readable part with a memo', ({ raw_data }) => Object.assign(raw_data, { data: '00' })],
    ['a readable part with another expiry', ({ raw_data }) => Object.assign(raw_data, { expiration: 1 })],
    ['no readable part', (transaction) => Object.assign(transaction, { raw_data: undefined })],
    ['no bytes', (transaction) => Object.assign(transaction, { raw_data_hex: undefined })],
    ['hidden text in a field', ({ raw_data }) => Object.assign(raw_data, { ref_block_bytes: '1876\n' })],
  ])('refuses %s', async (_name, change) => {
    expect((await errorOf(build(change), TronergyError)).code).toBe('TRANSACTION_MISMATCH')
  })
})

describe('a wrong clock on this computer', () => {
  const transfer = { sender: TEST_WALLET.address, recipient: RECIPIENT, amount: '1' }
  const MINUTE = 60_000
  afterEach(() => vi.useRealTimers())

  /** Asks for the genuine recorded transaction, with a clock that is ahead or behind. */
  async function buildAt(offsetMs: number) {
    const { raw_data: rawData } = await mock.client().usdt.build(transfer)
    vi.useFakeTimers({ toFake: ['Date'], now: rawData.timestamp + offsetMs })
    return mock.client().usdt.build(transfer)
  }

  test.each([-9 * MINUTE, 0, 9 * MINUTE, 60 * MINUTE])('%i ms off does not matter', async (offsetMs) => {
    expect((await buildAt(offsetMs)).txID).toMatch(/^[0-9a-f]{64}$/)
  })

  test.each([-11 * MINUTE, -23 * 60 * MINUTE])('%i ms off is named as the reason', async (offsetMs) => {
    const error = await errorOf(buildAt(offsetMs), TronergyError)
    expect(error.code).toBe('CLOCK_MISMATCH')
    expect(error.message).toMatch(/clock of this computer/)
    expect(error.message).toContain('If the clock is right, do not sign')
  })
})

describe('redirects', () => {
  const received: (string | undefined)[] = []
  async function redirecting(status: number) {
    received.length = 0
    const other = await serve((request, response) => {
      received.push(String(request.headers['x-api-key']))
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ ok: true, operationId: 'other', status: 'pending' }))
    })
    return serve((request, response) => {
      response.writeHead(status, { location: other.replace('127.0.0.1', 'localhost') + request.url })
      response.end()
    })
  }

  test.each([301, 302, 303, 307, 308])('%i is an error, and the other host receives nothing', async (status) => {
    const tronergy = mock.client({ baseUrl: await redirecting(status) })
    const error = await errorOf(tronergy.energy.rent(rental), APIError)
    expect(error).toMatchObject({ code: 'REDIRECTED', status, idempotencyKey: expect.any(String) })
    const stream = tronergy.operations.stream('x')
    expect((await errorOf(stream.next(), TronergyError)).code).toBe('REDIRECTED')
    expect(received).toEqual([])
  })

  test.each<[string, typeof fetch]>([
    ['only takes the request', (request) => fetch(request)],
    ['makes a new request', (request) => fetch(new Request(request))],
  ])('an own fetch that %s sends the key to no other host', async (_name, own) => {
    for (const status of [301, 307]) {
      const tronergy = mock.client({ baseUrl: await redirecting(status), fetch: own })
      expect((await errorOf(tronergy.energy.rent(rental), APIError)).code).toBe('REDIRECTED')
      expect((await errorOf(tronergy.operations.stream('x').next(), TronergyError)).code).toBe('REDIRECTED')
      expect(received).toEqual([])
    }
  })

  test('the redirect a browser hides, and one that `fetch` already followed, are errors too', async () => {
    const hidden = Object.defineProperties(new Response(null), {
      type: { value: 'opaqueredirect' },
      status: { value: 0 },
      ok: { value: false },
    })
    const followed = Object.defineProperty(Response.json({ ok: true }), 'redirected', { value: true })
    for (const response of [hidden, followed]) {
      const fetch = async () => response
      expect((await errorOf(mock.client({ fetch }).energy.rent(rental), TronergyError)).code).toBe('REDIRECTED')
    }
  })

  test('the key is only sent over https, or to this computer', () => {
    for (const baseUrl of [
      'http://apiv2.tronergy.io/api',
      'http://localhost.example.com',
      'http://127.0.0.1.example.com',
      'ftp://localhost',
      'apiv2.tronergy.io/api',
      'https://user:password@example.com',
    ]) {
      expect(() => new Tronergy({ baseUrl }), baseUrl).toThrow(expect.objectContaining({ code: 'INVALID_BASE_URL' }))
    }
    for (const baseUrl of ['https://example.com/api', 'http://localhost:1', 'http://127.0.0.5:1', 'http://[::1]:1']) {
      expect(() => new Tronergy({ baseUrl }), baseUrl).not.toThrow()
    }
  })
})

describe('a batch that could not be started', () => {
  const batch = { mode: 'delegate_energy' as const, items: [{ payload: {} }] }
  const refused = { batchId: 'b1', status: 'dispatch_failed' }

  test.each([
    ['repeated answer', 2, answers([502, { ok: false, ...refused }], [200, { ok: true, ...refused, itemCount: 1 }])],
    ['first answer', 0, answers([502, { ok: false, ...refused }])],
  ])('throws with the batch and the key, for the %s', async (_name, maxRetries, fetch) => {
    const idempotencyKey = crypto.randomUUID()
    const submit = mock.client({ fetch, maxRetries }).batches.submit(batch, { idempotencyKey })
    const error = await errorOf(submit, BatchDispatchError)
    expect(error).toMatchObject({ code: 'BATCH_DISPATCH_FAILED', batchId: 'b1', idempotencyKey })
    expect(error.message).toContain("batches.retry('b1')")
  })
})

describe('idempotency keys', () => {
  test.each([undefined, null, '', 5])('a key option that is %o is refused, and nothing is sent', async (value) => {
    const tronergy = mock.client()
    const options = { idempotencyKey: value as string }
    const sign = () => ({})
    const transfer = { sender: TEST_WALLET.address, recipient: RECIPIENT, amount: '1', sign }
    for (const order of [
      () => tronergy.energy.rent(rental, options),
      () => tronergy.usdt.submit({}, options),
      () => tronergy.usdt.send(transfer, options),
      () => tronergy.relays.submit({ mode: 'delegate_energy', payload: {} }, options),
      () => tronergy.batches.submit({ mode: 'delegate_energy', items: [{ payload: {} }] }, options),
    ]) {
      expect((await errorOf(order(), InvalidInputError)).code).toBe('INVALID_IDEMPOTENCY_KEY')
    }
    expect(await mock.log()).toEqual([])
  })
})

describe('mayHaveBeenProcessed', () => {
  const refusal = { status: 422, body: { ok: false, error: 'INSUFFICIENT_BALANCE' } }

  test('a refusal after a lost answer does not mean that nothing was ordered', async () => {
    let sent = 0
    const fetch = async () => {
      sent += 1
      if (sent === 1) throw new TypeError('socket closed')
      return Response.json(refusal.body, { status: 422 })
    }
    const error = await errorOf(mock.client({ fetch }).energy.rent(rental), InvalidRequestError)
    expect(error).toMatchObject({ code: 'INSUFFICIENT_BALANCE', mayHaveBeenProcessed: true })
  })

  test('is true after a 5xx, a lost connection, a time limit and an abort on the way', async () => {
    const tronergy = mock.client({ maxRetries: 0 })
    await mock.fail({ times: 1, status: 503 })
    expect((await errorOf(tronergy.energy.rent(rental), TronergyError)).mayHaveBeenProcessed).toBe(true)
    await mock.fail({ times: 1, lost: 'answer' })
    expect((await errorOf(tronergy.energy.rent(rental), ConnectionError)).mayHaveBeenProcessed).toBe(true)
    await mock.fail({ times: 1, delayMs: 300 })
    const slow = tronergy.energy.rent(rental, { timeoutMs: 40 })
    expect((await errorOf(slow, ConnectionError)).mayHaveBeenProcessed).toBe(true)
    await mock.fail({ times: 1, delayMs: 300 })
    const stopped = tronergy.energy.rent(rental, { signal: AbortSignal.timeout(40) })
    expect((await errorOf(stopped, RequestAbortedError)).mayHaveBeenProcessed).toBe(true)
  })

  test('is false when every answer was a clear refusal, and when nothing was sent', async () => {
    const tronergy = mock.client({ maxRetries: 0 })
    for (const failure of [refusal, { status: 429 }]) {
      await mock.fail({ times: 1, ...failure })
      const error = await errorOf(tronergy.energy.rent(rental), APIError)
      expect(error.mayHaveBeenProcessed).toBe(false)
    }
    expect((await errorOf(new Tronergy().balance.get(), InvalidInputError)).mayHaveBeenProcessed).toBe(false)
    const aborted = tronergy.energy.rent(rental, { signal: AbortSignal.abort() })
    expect((await errorOf(aborted, RequestAbortedError)).mayHaveBeenProcessed).toBe(false)
  })

  test('a refusal that comes after the time limit of its attempt changes nothing', async () => {
    let sent = 0
    let answerFirst = (_response: Response) => {}
    const ignoresTheSignal: typeof fetch = () => {
      sent += 1
      if (sent === 1) {
        return new Promise((resolve) => {
          answerFirst = resolve
        })
      }
      answerFirst(Response.json(refusal.body, { status: 422 }))
      return new Promise((_, reject) => setTimeout(() => reject(new Error('lost')), 20))
    }
    const tronergy = mock.client({ fetch: ignoresTheSignal, maxRetries: 1, timeoutMs: 100 })
    const error = await errorOf(tronergy.energy.rent(rental), ConnectionError)
    expect(sent).toBe(2)
    expect(error).toMatchObject({ code: 'NETWORK_ERROR', mayHaveBeenProcessed: true })
  })

  test('an earlier unclear attempt is remembered while waiting for the next one', async () => {
    await mock.fail({ times: 5, lost: 'request' })
    const waiting = mock.client().energy.rent(rental, { signal: AbortSignal.timeout(200) })
    expect((await errorOf(waiting, RequestAbortedError)).mayHaveBeenProcessed).toBe(true)
  })
})

describe('an answer that confirms no order', () => {
  test.each([
    {},
    { ok: false, error: 'X' },
    { ok: true },
    { operationId: 'a', status: 'pending' },
    { ok: true, operationId: '' },
  ])('an order answered with 200 and %o is an error with the key', async (body) => {
    const tronergy = mock.client({ fetch: answers([200, body]) })
    const idempotencyKey = crypto.randomUUID()
    for (const order of [
      () => tronergy.energy.rent(rental, { idempotencyKey }),
      () => tronergy.batches.submit({ mode: 'delegate_energy', items: [{ payload: {} }] }, { idempotencyKey }),
    ]) {
      const error = await errorOf(order(), APIError)
      expect(error).toMatchObject({ code: 'INVALID_RESPONSE', idempotencyKey, mayHaveBeenProcessed: true })
    }
    expect((await errorOf(tronergy.batches.retry('b'), APIError)).code).toBe('INVALID_RESPONSE')
  })
})

describe('input that would lose money or a secret', () => {
  test.each(['omk_SECRET\nabc', 'omk_SECRET\n', 'omk_SECRET…', 'omk SECRET'])(
    'an API key with a character that no key has is refused without repeating it: %j',
    (apiKey) => {
      let error: unknown
      try {
        new Tronergy({ apiKey })
      } catch (caught) {
        error = caught
      }
      expect(error).toMatchObject({ code: 'INVALID_API_KEY' })
      expect(inspect(error, { depth: 9, showHidden: true })).not.toContain('SECRET')
    },
  )

  test('an address with a typing error is refused before anything is sent', async () => {
    const tronergy = mock.client()
    const transfer = { sender: TEST_WALLET.address, recipient: TYPO, amount: '1' }
    for (const wrong of [TYPO, RECIPIENT.slice(1), `${RECIPIENT}1`, `1${RECIPIENT}`, '', 'T0', undefined as never]) {
      for (const call of [
        () => tronergy.energy.rent({ address: wrong, energy: 65_000 }),
        () => tronergy.energy.estimate({ address: wrong, energy: 65_000 }),
        () => tronergy.usdt.build({ ...transfer, recipient: wrong }),
        () => tronergy.usdt.build({ ...transfer, recipient: RECIPIENT, sender: wrong }),
        () => tronergy.usdt.requiredEnergy({ ...transfer, recipient: wrong }),
        () => tronergy.checkout.quote({ recipient: wrong, energy: 65_000 }),
        () => tronergy.checkout.createOrder({ recipient: wrong, energy: 65_000 }),
      ]) {
        expect((await errorOf(call(), InvalidInputError)).code).toBe('INVALID_ADDRESS')
      }
    }
    expect(await mock.log()).toEqual([])
  })
})

describe('webhooks', () => {
  const input = (change: object) =>
    ({
      body: '{}',
      headers: { 'x-tronergy-timestamp': '1', 'x-tronergy-signature': 'v1=00' },
      secret: 's',
      ...change,
    }) as VerifyWebhookInput

  test.each([Number.NaN, -1, Number.POSITIVE_INFINITY, '300'])(
    'a time limit of %o is refused',
    async (toleranceSeconds) => {
      const error = await errorOf(verifyWebhook(input({ toleranceSeconds })), InvalidInputError)
      expect(error.code).toBe('INVALID_TOLERANCE')
    },
  )

  test.each([undefined, null, {}, { id: 'parsed' }, 5])('a body that is %o is not verified', async (body) => {
    const error = await errorOf(verifyWebhook(input({ body })), WebhookVerificationError)
    expect(error.message).toContain('before any JSON parsing')
  })
})

describe('checkout', () => {
  const created = (change: object) =>
    answers([
      201,
      {
        ok: true,
        accessToken: 'token',
        order: { id: 'o', recipient: RECIPIENT, energyAmount: 65_000, payTo: 'T', amountTrx: '1', ...change },
      },
    ])
  const create = (change: object, request: { energy: number } | { transfers: number } = { energy: 65_000 }) =>
    mock.client({ fetch: created(change) }).checkout.createOrder({ recipient: RECIPIENT, ...request })

  test('more energy than asked for is fine: the shop can add some', async () => {
    expect((await create({ energyAmount: 70_000 })).order.energyAmount).toBe(70_000)
    expect((await create({ energyAmount: 131_000 }, { transfers: 2 })).order.energyAmount).toBe(131_000)
  })

  test('an order for someone else or with less energy is not handed out to be paid', async () => {
    expect((await create({})).order.id).toBe('o')
    expect((await create({ energyAmount: 130_000 }, { transfers: 2 })).order.id).toBe('o')
    for (const wrong of [
      () => create({ recipient: FAILING_ADDRESS }),
      () => create({ energyAmount: 32_000 }),
      () => create({ energyAmount: 65_000 }, { transfers: 2 }),
      () => create({ energyAmount: 64_999 }),
      () => create({ energyAmount: undefined }),
      () => create({ energyAmount: '65000' }),
    ]) {
      expect((await errorOf(wrong(), TronergyError)).code).toBe('ORDER_MISMATCH')
    }
    expect((await errorOf(create({ id: undefined }), TronergyError)).code).toBe('ORDER_MISMATCH')
  })

  test.each([
    [{ status: 'credited', creditReason: 'late' }, 'Staff refund the payment by hand'],
    [{ status: 'credited', creditReason: 'dust' }, 'This payment is too small to be sent back'],
    [{ status: 'delivery_failed', creditReason: null }, 'Ask support what happens with the payment'],
    [{ status: 'ignored_internal', creditReason: null }, 'Ask support what happens with the payment'],
  ])('the error for %o promises no more than what happens', async (payment, text) => {
    const order = { id: 'o', status: 'paid', payment }
    const { checkout } = mock.client({ fetch: answers([200, { ok: true, order }]) })
    const error = await errorOf(checkout.waitForDelivery({ id: 'o', accessToken: 'a' }), CheckoutNotDeliveredError)
    expect(error.message).toContain(text)
    if (!text.includes('refund')) expect(error.message).not.toMatch(/refund/i)
  })
})
