import { inspect } from 'node:util'
import {
  APIError,
  AuthenticationError,
  ConflictError,
  ConnectionError,
  ConnectionTimeoutError,
  InvalidInputError,
  InvalidRequestError,
  NotFoundError,
  PermissionDeniedError,
  RateLimitError,
  RequestAbortedError,
  ServerError,
  TronergyError,
} from 'tronergy'
import { afterEach, describe, expect, test, vi } from 'vitest'
import packageJson from '../package.json' with { type: 'json' }
import { errorOf, RECIPIENT, TEST_KEY, useMockApi } from './mock.js'

const mock = useMockApi()
const rental = { address: RECIPIENT, energy: 65_000 }
const elapsed = async (work: PromiseLike<unknown>) => {
  const started = performance.now()
  await work
  return performance.now() - started
}

afterEach(() => vi.unstubAllGlobals())

describe('retries', () => {
  test.each([429, 500, 502, 503])('an order is sent again after %i, with the same key', async (status) => {
    await mock.fail({ times: 2, status })
    const { operationId } = await mock.client().energy.rent(rental)
    expect(operationId).toMatch(/^[0-9a-f-]{36}$/)
    const keys = (await mock.log()).map(({ body }) => body.idempotencyKey)
    expect(keys).toHaveLength(3)
    expect(new Set(keys).size).toBe(1)
  })

  test('two orders get two keys', async () => {
    const tronergy = mock.client()
    const [first, second] = await Promise.all([tronergy.energy.rent(rental), tronergy.energy.rent(rental)])
    expect(first.operationId).not.toBe(second.operationId)
  })

  test('an order whose answer is lost is not paid twice', async () => {
    await mock.fail({ times: 1, lost: 'answer' })
    const idempotencyKey = crypto.randomUUID()
    const { operationId } = await mock.client().energy.rent(rental, { idempotencyKey })
    expect((await mock.log()).map(({ body }) => body.idempotencyKey)).toEqual([idempotencyKey, idempotencyKey])
    const again = await mock.client().energy.rent(rental, { idempotencyKey })
    expect(again.operationId).toBe(operationId)
  })

  test('a batch is protected in the same way', async () => {
    await mock.fail({ times: 1, lost: 'answer' })
    await mock.client().batches.submit({ mode: 'delegate_energy', items: [{ payload: {} }] })
    const keys = (await mock.log()).map(({ body }) => body.batchIdempotencyKey)
    expect(keys).toHaveLength(2)
    expect(new Set(keys).size).toBe(1)
  })

  test('the error of an order names its key, so that you can repeat it safely', async () => {
    await mock.fail({ times: 5, lost: 'request' })
    const error = await errorOf(mock.client({ maxRetries: 1 }).energy.rent(rental), ConnectionError)
    expect(error.code).toBe('NETWORK_ERROR')
    const log = await mock.log()
    expect(log).toHaveLength(2)
    expect(error.idempotencyKey).toBe(log[0]?.body.idempotencyKey)
  })

  test('Retry-After is honoured', async () => {
    await mock.fail({ times: 1, status: 429, retryAfter: 1 })
    expect(await elapsed(mock.client().balance.get())).toBeGreaterThan(950)
    expect(await mock.log()).toHaveLength(2)
  })

  test('a Retry-After of more than a minute is given back to you at once', async () => {
    await mock.fail({ times: 1, status: 429, retryAfter: 90 })
    const error = await errorOf(mock.client().balance.get(), RateLimitError)
    expect(error.retryAfterMs).toBe(90_000)
    expect(await mock.log()).toHaveLength(1)
  })

  test('a Retry-After date is understood', async () => {
    await mock.fail({ times: 1, status: 429, retryAfter: new Date(Date.now() + 600_000).toUTCString() })
    const { retryAfterMs = 0 } = await errorOf(mock.client().balance.get(), RateLimitError)
    expect(retryAfterMs).toBeGreaterThan(590_000)
    expect(retryAfterMs).toBeLessThanOrEqual(600_000)
  })

  test.each([{ status: 502 }, { lost: 'answer' as const }])(
    'a change without a key is sent once: %o',
    async (failure) => {
      await mock.fail({ times: 1, ...failure })
      await errorOf(mock.client().webhooks.create({ url: 'https://example.com' }), TronergyError)
      expect(await mock.log()).toHaveLength(1)
    },
  )

  test('a change that was refused with 429 is sent again', async () => {
    await mock.fail({ times: 1, status: 429, retryAfter: 0 })
    const { secret } = await mock.client().webhooks.create({ url: 'https://example.com' })
    expect(secret).toMatch(/^whsec_/)
    expect(await mock.log()).toHaveLength(2)
  })

  test('a refusal is not repeated', async () => {
    await mock.fail({ times: 1, status: 422 })
    await errorOf(mock.client().energy.rent(rental), InvalidRequestError)
    expect(await mock.log()).toHaveLength(1)
  })

  test('maxRetries can be set for one request', async () => {
    await mock.fail({ times: 1, status: 503 })
    await errorOf(mock.client().balance.get({ maxRetries: 0 }), ServerError)
    expect(await mock.log()).toHaveLength(1)
  })
})

describe('time limits and signals', () => {
  test('timeoutMs limits one attempt, and the next one can work', async () => {
    await mock.fail({ times: 1, delayMs: 400 })
    const balance = await mock.client().balance.get({ timeoutMs: 150 })
    expect(balance.currency).toBe('TRX')
    expect(await mock.log()).toHaveLength(2)
  })

  test('without a retry the time limit is an error of its own', async () => {
    await mock.fail({ times: 1, delayMs: 400 })
    const error = await errorOf(mock.client({ timeoutMs: 50, maxRetries: 0 }).balance.get(), ConnectionTimeoutError)
    expect(error).toBeInstanceOf(ConnectionError)
    expect(error.code).toBe('TIMEOUT')
  })

  test.each([Number.POSITIVE_INFINITY, 2 ** 31, 2 ** 40])(
    'timeoutMs %d is a very long limit, not none',
    async (timeoutMs) => {
      await mock.fail({ times: 2, delayMs: 50 })
      const { currency } = await mock.client({ maxRetries: 0 }).balance.get({ timeoutMs })
      expect(currency).toBe('TRX')
      expect((await mock.client({ maxRetries: 0, timeoutMs }).balance.get()).currency).toBe('TRX')
    },
  )

  test.each([
    ['timeoutMs', Number.NaN],
    ['timeoutMs', 0],
    ['timeoutMs', -1],
    ['timeoutMs', '5000'],
    ['maxRetries', Number.NaN],
    ['maxRetries', -1],
    ['maxRetries', '2'],
  ])('%s %o is refused before anything is sent', async (name, value) => {
    const options = { [name]: value }
    const code = 'INVALID_OPTION'
    expect(() => mock.client(options)).toThrow(
      expect.objectContaining({ code, message: expect.stringContaining(name) }),
    )
    const error = await errorOf(mock.client().energy.rent(rental, options), InvalidInputError)
    expect(error).toMatchObject({ code, mayHaveBeenProcessed: false })
    if (name === 'timeoutMs') {
      const stream = mock.client().operations.stream('x', options)
      expect((await errorOf(stream.next(), InvalidInputError)).code).toBe(code)
    }
    expect(await mock.log()).toEqual([])
  })

  test.each([{ intervalMs: Number.NaN }, { timeoutMs: Number.NaN }, { intervalMs: -5 }])(
    'a wait with %o is refused, it would ask without a pause',
    async (options) => {
      const error = await errorOf(mock.client().operations.wait('x', options), InvalidInputError)
      expect(error.code).toBe('INVALID_OPTION')
      expect(await mock.log()).toEqual([])
    },
  )

  test('a pause of more than 24 days between two reads is not no pause', async () => {
    const running = { id: 'x', status: 'executing', mode: 'm', createdAt: '' }
    let reads = 0
    const fetch = async () => {
      reads += 1
      return Response.json({ ok: true, operation: running })
    }
    const options = { intervalMs: 2 ** 31, timeoutMs: Number.POSITIVE_INFINITY, signal: AbortSignal.timeout(100) }
    await errorOf(mock.client({ fetch }).operations.wait('x', options), RequestAbortedError)
    expect(reads).toBe(1)
  })

  test('an own fetch that only takes the request is ended by the time limit', async () => {
    await mock.fail({ times: 1, delayMs: 1_000 })
    let ended: unknown
    const own: typeof fetch = async (request) => {
      try {
        return await fetch(request)
      } catch (error) {
        ended = error
        throw error
      }
    }
    const tronergy = mock.client({ fetch: own, maxRetries: 0 })
    await errorOf(tronergy.balance.get({ timeoutMs: 100 }), ConnectionTimeoutError)
    await vi.waitFor(() => expect(ended).toBeInstanceOf(ConnectionTimeoutError), 300)
  })

  test('an aborted request stops at once and is not sent again', async () => {
    await mock.fail({ times: 1, delayMs: 1_000 })
    const controller = new AbortController()
    setTimeout(() => controller.abort('changed my mind'), 50)
    const started = performance.now()
    const error = await errorOf(mock.client().energy.rent(rental, { signal: controller.signal }), RequestAbortedError)
    expect(performance.now() - started).toBeLessThan(500)
    expect(error.cause).toBe('changed my mind')
    const log = await mock.log()
    expect(log).toHaveLength(1)
    expect(error.idempotencyKey).toBe(log[0]?.body.idempotencyKey)
  })

  test('an abort is told apart from a lost connection, also without retries', async () => {
    await mock.fail({ times: 1, delayMs: 500 })
    const options = { signal: AbortSignal.timeout(50), maxRetries: 0 }
    await errorOf(mock.client().balance.get(options), RequestAbortedError)
  })

  test('an abort ends the pause before a retry', async () => {
    await mock.fail({ times: 1, status: 429, retryAfter: 30 })
    const error = await errorOf(mock.client().balance.get({ signal: AbortSignal.timeout(80) }), RequestAbortedError)
    expect(error.code).toBe('ABORTED')
    expect(await mock.log()).toHaveLength(1)
  })

  test('with an aborted signal nothing is sent', async () => {
    await errorOf(mock.client().energy.rent(rental, { signal: AbortSignal.abort() }), RequestAbortedError)
    expect(await mock.log()).toEqual([])
  })
})

describe('errors', () => {
  test.each([
    [400, InvalidRequestError],
    [401, AuthenticationError],
    [403, PermissionDeniedError],
    [404, NotFoundError],
    [409, ConflictError],
    [418, APIError],
    [422, InvalidRequestError],
    [429, RateLimitError],
    [500, ServerError],
  ])('%i has its own class', async (status, type) => {
    const body = { ok: false, error: 'SOME_CODE', message: 'Some text', hint: 'Do this' }
    await mock.fail({ times: 1, status, body })
    const error = await errorOf(mock.client({ maxRetries: 0 }).balance.get(), type)
    expect(error).toMatchObject({
      code: 'SOME_CODE',
      message: expect.stringMatching(/^Some text/),
      hint: 'Do this',
      status,
      body,
      name: type.name,
    })
    expect(error.requestId).toMatch(/^[0-9a-f-]{36}$/)
  })

  test('the suggested amount of the API is on the error', async () => {
    const error = await errorOf(mock.client().energy.rent({ address: RECIPIENT, energy: 100 }), InvalidRequestError)
    expect(error.code).toBe('ENERGY_AMOUNT_BELOW_MINIMUM')
    expect(error.body.details?.suggestedEnergyAmount).toBe(32_000)
  })

  test('a web page instead of JSON is an error, not a result', async () => {
    const page = async () => new Response('<html>', { headers: { 'content-type': 'text/html' } })
    const error = await errorOf(mock.client({ fetch: page }).balance.get(), APIError)
    expect(error.code).toBe('INVALID_RESPONSE')
  })

  test('without a key nothing is sent, and prices still work', async () => {
    const tronergy = mock.client({ apiKey: undefined })
    const error = await errorOf(tronergy.balance.get(), InvalidInputError)
    expect(error.code).toBe('MISSING_API_KEY')
    expect(await mock.log()).toEqual([])
    expect((await tronergy.prices.current()).currency).toBe('TRX')
  })
})

describe('error texts', () => {
  test('the problems of each field are in the text', async () => {
    const details = {
      formErrors: ['Too many fields'],
      fieldErrors: { idempotencyKey: ['Invalid UUID'], mode: ['Required', 'Unknown'] },
    }
    await mock.fail({ times: 1, status: 422, body: { ok: false, error: 'Validation failed', details } })
    const error = await errorOf(mock.client().energy.rent(rental), InvalidRequestError)
    expect(error.code).toBe('Validation failed')
    expect(error.message).toBe(
      'Validation failed: Too many fields; idempotencyKey: Invalid UUID; mode: Required, Unknown',
    )
  })

  test('a connection error names its cause, and never the key', async () => {
    const closed = mock.client({ baseUrl: 'http://127.0.0.1:1', maxRetries: 0 })
    expect((await errorOf(closed.balance.get(), ConnectionError)).message).toMatch(
      /could not be reached.*(ECONNREFUSED|bad port)/,
    )
    const leaking: typeof fetch = async () => {
      throw new TypeError('fetch failed', { cause: new Error(`invalid header ${TEST_KEY}`) })
    }
    const error = await errorOf(mock.client({ fetch: leaking, maxRetries: 0 }).balance.get(), ConnectionError)
    expect(error.message).toContain('invalid header')
    expect(error.message).not.toContain(TEST_KEY)
  })

  test.each<[string, () => unknown]>([
    ['in its text', () => new Error(`refused ${TEST_KEY}`)],
    ['deep in its causes', () => new Error('a', { cause: new Error('b', { cause: new Error(TEST_KEY) }) })],
    ['in a field, as in the errors of axios', () => Object.assign(new Error('x'), { config: { key: TEST_KEY } })],
    ['in a header object', () => Object.assign(new Error('x'), { request: { headers: { 'X-API-Key': TEST_KEY } } })],
    ['in a plain text', () => `refused ${TEST_KEY}`],
    ['as its code', () => Object.assign(new Error('x'), { code: TEST_KEY })],
    ['in several errors', () => new AggregateError([new Error(TEST_KEY)], 'x')],
  ])('an error that has the key %s does not carry it on', async (_name, make) => {
    const fetch = async () => {
      throw make()
    }
    const error = await errorOf(mock.client({ fetch, maxRetries: 0 }).balance.get(), ConnectionError)
    expect(inspect(error, { depth: 20, showHidden: true })).not.toContain(TEST_KEY)
    expect(error.stack).not.toContain(TEST_KEY)
    const stream = mock.client({ fetch }).operations.stream('x')
    const streamError = await errorOf(stream.next(), ConnectionError)
    expect(inspect(streamError, { depth: 20, showHidden: true })).not.toContain(TEST_KEY)
  })

  test('the cause still says what happened', async () => {
    const socket = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
    const fetch = async () => {
      throw new TypeError('fetch failed', { cause: socket })
    }
    const error = await errorOf(mock.client({ fetch, maxRetries: 0 }).balance.get(), ConnectionError)
    expect(error.cause).toMatchObject({ message: 'read ECONNRESET', code: 'ECONNRESET' })
  })

  test('a 404 and an answer that is not JSON name the address, without its secret part', async () => {
    const page = (status: number) => async () => new Response('<html>', { status })
    const wrong = mock.client({ baseUrl: 'https://example.com', fetch: page(404) })
    const missing = await errorOf(wrong.balance.get(), NotFoundError)
    expect(missing.message).toContain('GET https://example.com/gas_tank/portal/balance')
    const strange = await errorOf(
      mock.client({ baseUrl: 'https://example.com', fetch: page(200) }).balance.get(),
      APIError,
    )
    expect(strange.message).toContain('GET https://example.com/gas_tank/portal/balance')
    const order = await errorOf(wrong.checkout.getOrder('id', 'secret-token'), NotFoundError)
    expect(order.message).toContain('/energy_shop/public/orders/id')
    expect(order.message).not.toContain('secret-token')
  })
})

describe('what is sent', () => {
  test('the generated `client` does not reach the request: Deno refuses it', async () => {
    const original = Request
    vi.stubGlobal(
      'Request',
      class extends original {
        constructor(input: RequestInfo | URL, init?: RequestInit) {
          if (init && 'client' in init && init.client) throw new TypeError('`client` must be a Deno.HttpClient')
          super(input, init)
        }
      },
    )
    const tronergy = mock.client()
    expect((await tronergy.prices.current()).currency).toBe('TRX')
    await tronergy.energy.rent(rental)
    for await (const { payload } of tronergy.operations.stream('x')) expect(payload.status).toBeDefined()
    await tronergy.webhooks.update('x', { isActive: false } as never)
    await tronergy.webhooks.delete('x')
  })

  test('Node names the SDK and its version, and public endpoints get no key', async () => {
    const tronergy = mock.client()
    await tronergy.prices.current()
    await tronergy.balance.get()
    const agent = `tronergy-js/${packageJson.version}`
    expect(await mock.log()).toMatchObject([
      { path: '/relayer_tron/public/rate?energy=65000', userAgent: agent, withKey: false },
      { path: '/gas_tank/portal/balance', userAgent: agent, withKey: true },
    ])
  })

  test('a browser sends no header that would need a CORS permission', async () => {
    vi.stubGlobal('document', {})
    let sent: string[] = []
    const spy: typeof fetch = async (input, init) => {
      sent = [...new Request(input, init).headers.keys()]
      return fetch(input, init)
    }
    await mock.client({ apiKey: undefined, fetch: spy }).prices.current()
    expect(sent).toEqual([])
  })

  test('withResponse gives the status, headers and request ID next to the result', async () => {
    const { data, response, requestId } = await mock.client().energy.rent(rental).withResponse()
    expect(data.status).toBe('pending')
    expect(response.status).toBe(202)
    expect(requestId).toBe(response.headers.get('x-railway-request-id'))
    await expect(mock.client({ apiKey: 'wrong' }).balance.get().withResponse()).rejects.toMatchObject({ status: 401 })
  })

  test('an answer is a normal promise', async () => {
    const tronergy = mock.client()
    expect(await tronergy.balance.get().then(({ currency }) => currency)).toBe('TRX')
    expect(await Promise.all([tronergy.balance.get(), 1])).toMatchObject([{ currency: 'TRX' }, 1])
    let finished = false
    const failed = mock.client({ apiKey: 'wrong' }).balance.get()
    const code = await failed.catch((error: TronergyError) => error.code).finally(() => (finished = true))
    expect([code, finished]).toEqual(['Authentication required', true])
  })
})
