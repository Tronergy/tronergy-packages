import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import { after, before, beforeEach, test } from 'node:test'
import { promisify } from 'node:util'
import { TronWeb } from '../packages/js/node_modules/tronweb/lib/esm/index.js'
import { api, toUsdtUnits, Tronergy, TronergyError, verifyWebhook } from '../packages/js/dist/index.js'
import { FAILING_ADDRESS, startMockApi, TEST_KEY, TEST_WALLET } from './mock-api.mjs'

const SENDER = TEST_WALLET.address
const RECIPIENT = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8'
let mock
let tronergy

const control = async (path, body) =>
  (await fetch(mock.url + path, body ? { method: 'POST', body: JSON.stringify(body) } : {})).json()

before(async () => {
  mock = await startMockApi()
  tronergy = new Tronergy({ apiKey: TEST_KEY, baseUrl: mock.url })
})
beforeEach(async () => {
  await control('/__fail', { times: 0 })
  await control('/__log')
})
after(() => mock.server.close())

test('reads the live public prices without a key', async () => {
  const live = new Tronergy()
  const [rate, feed, history] = await Promise.all([live.price(131_000), live.priceFeed(), live.priceHistory(24)])
  assert.equal(rate.billedEnergy, 131_000)
  assert.equal(Math.round(Number(rate.priceTrx) * 1e6), Number(rate.priceSun))
  assert.ok(Number(feed.usdtTransfer.newRecipient.totalTrx) > Number(feed.usdtTransfer.existingRecipient.totalTrx))
  assert.equal(history.points.length, 24)
})

test('live: a wrong key is reported as an API error with its status', async () => {
  await assert.rejects(new Tronergy({ apiKey: 'omk_wrong000.key' }).balance(), (error) =>
    error instanceof TronergyError && error.status === 401 && error.code === 'Authentication required')
})

test('calls that need a key fail before any request when there is none', async () => {
  await assert.rejects(new Tronergy({ baseUrl: mock.url }).balance(), { code: 'MISSING_API_KEY' })
  assert.deepEqual(await control('/__log'), [])
})

test('converts USDT without floating point errors and refuses anything unclear', () => {
  assert.equal(toUsdtUnits('0.1'), '100000')
  assert.equal(toUsdtUnits('9007199254740993.000001'), '9007199254740993000001')
  for (const bad of ['0', '-1', '1.0000001', '1e3', '', ' 1', '1,5']) assert.throws(() => toUsdtUnits(bad), { code: 'INVALID_AMOUNT' })
})

test('sizes the rental by whether the recipient holds USDT, never below the usual amount', async () => {
  assert.equal(await tronergy.usdtTransferEnergy({ sender: SENDER, recipient: RECIPIENT, amount: '5' }), 65_000)
  assert.equal(await tronergy.usdtTransferEnergy({ sender: SENDER, recipient: FAILING_ADDRESS, amount: '5' }), 131_000)
})

test('rents energy, waits, and returns failed operations instead of hiding them', async () => {
  const rented = await tronergy.rentEnergy({ address: SENDER, energy: 65_000 })
  assert.equal((await tronergy.waitForOperation(rented.operationId, { intervalMs: 5 })).status, 'completed')
  const { body } = (await control('/__log')).find((entry) => entry.path.endsWith('/execute'))
  assert.deepEqual(body.payload, { target_address: SENDER, energy_amount: 65_000, duration_seconds: 3600 })

  const failing = await tronergy.rentEnergy({ address: FAILING_ADDRESS, energy: 65_000 })
  const operation = await tronergy.waitForOperation(failing.operationId, { intervalMs: 5 })
  assert.deepEqual([operation.status, operation.errorCode], ['failed', 'ENERGY_NOT_DELIVERED'])
})

test('a retry after a server error repeats the same idempotency key', async () => {
  await control('/__fail', { status: 502, times: 2 })
  await tronergy.rentEnergy({ address: SENDER, energy: 65_000 })
  const keys = (await control('/__log')).map((entry) => entry.body.idempotencyKey)
  assert.equal(keys.length, 3)
  assert.equal(new Set(keys).size, 1)
})

test('honours Retry-After on 429', async () => {
  await control('/__fail', { status: 429, times: 1, retryAfter: 1 })
  const started = Date.now()
  await tronergy.balance()
  assert.ok(Date.now() - started >= 950)
})

test('a redirect is refused, and the key and the order go to no other host', async () => {
  const received = []
  const other = createServer((request, response) => {
    received.push(request.headers['x-api-key'])
    response.setHeader('content-type', 'application/json').end('{"ok":true,"operationId":"other","status":"pending"}')
  })
  await new Promise((done) => other.listen(0, '127.0.0.1', done))
  const first = createServer((request, response) => {
    response.writeHead(307, { location: `http://localhost:${other.address().port}${request.url}` }).end()
  })
  await new Promise((done) => first.listen(0, '127.0.0.1', done))
  const baseUrl = `http://127.0.0.1:${first.address().port}`
  try {
    for (const own of [{}, { fetch: (request) => fetch(request) }]) {
      const redirected = new Tronergy({ apiKey: TEST_KEY, baseUrl, ...own })
      await assert.rejects(redirected.rentEnergy({ address: SENDER, energy: 65_000 }), { code: 'REDIRECTED' })
      assert.deepEqual(received, [])
    }
  } finally {
    for (const server of [first, other]) {
      server.closeAllConnections()
      server.close()
    }
  }
})

for (const ownFetch of ['', 'takes only the request']) {
  test(`timeoutMs still works after garbage collection ${ownFetch}`, async () => {
    const script = new URL('./js-timeout-after-gc.mjs', import.meta.url).pathname
    const { stdout } = await promisify(execFile)(process.execPath, ['--expose-gc', script, ownFetch])
    assert.deepEqual(JSON.parse(stdout), { silent: 20, cutOff: 20 })
  })
}

test('timeoutMs works with an own fetch that takes only the request', async () => {
  const silent = createServer(() => {})
  await new Promise((done) => silent.listen(0, '127.0.0.1', done))
  const baseUrl = `http://127.0.0.1:${silent.address().port}`
  const slow = new Tronergy({ apiKey: TEST_KEY, baseUrl, timeoutMs: 100, maxRetries: 0, fetch: (request) => fetch(request) })
  try {
    const stillWaiting = new Promise((resolve) => setTimeout(resolve, 2_000, 'still waiting'))
    assert.equal(await Promise.race([slow.balance().catch(({ code }) => code), stillWaiting]), 'NETWORK_ERROR')
  } finally {
    silent.closeAllConnections()
    silent.close()
  }
})

test('does not repeat a request that could create something twice', async () => {
  await control('/__fail', { status: 502, times: 1 })
  const { response } = await api.createWebhookEndpoint({ client: tronergy.client, body: { url: 'https://example.com' } })
  assert.equal(response.status, 502)
  assert.equal((await control('/__log')).length, 1)
})

test('gives the suggested amount when the rental is too small', async () => {
  await assert.rejects(tronergy.rentEnergy({ address: SENDER, energy: 100 }), (error) =>
    error.code === 'ENERGY_AMOUNT_BELOW_MINIMUM' && error.body.details.suggestedEnergyAmount === 32_000)
})

test('sendUsdt signs with TronWeb and relays the signed transaction unchanged', async () => {
  const { privateKey } = TEST_WALLET
  const tronWeb = new TronWeb({ fullHost: 'https://api.trongrid.io' })
  let unsigned
  const result = await tronergy.sendUsdt({
    sender: SENDER,
    recipient: RECIPIENT,
    amount: '1',
    sign: (transaction) => {
      unsigned = structuredClone(transaction)
      return tronWeb.trx.sign(transaction, privateKey)
    },
  })
  assert.equal(result.status, 'pending')
  const log = await control('/__log')
  const { signature, ...sent } = log.at(-1).body.payload.signed_tx
  assert.deepEqual(sent, unsigned)
  assert.equal(signature.length, 1)
  assert.equal(JSON.stringify(log).includes(privateKey), false)
})

test('waiting gives up with a clear error', async () => {
  const { operationId } = await tronergy.rentEnergy({ address: SENDER, energy: 65_000 })
  await assert.rejects(tronergy.waitForOperation(operationId, { timeoutMs: 1, intervalMs: 50 }), { code: 'WAIT_TIMEOUT' })
})

test('the generated stream call yields events', async () => {
  const { stream } = await api.streamOperation({
    client: tronergy.client,
    query: { operationId: '00000000-0000-4000-8000-000000000003' },
    sseMaxRetryAttempts: 1,
  })
  const statuses = []
  for await (const event of stream) statuses.push(event.payload.status)
  assert.deepEqual(statuses, ['executing', 'completed'])
})

test('verifies webhooks: rotation, changed body, wrong secret, old timestamp', async () => {
  const body = '{"id":"1","type":"operation.completed"}'
  const timestamp = '1798080708'
  const sign = (secret) => `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`
  const input = { body, timestamp, signature: `${sign('new')},${sign('old')}`, secret: 'old', nowSeconds: 1798080710 }
  assert.equal(await verifyWebhook(input), true)
  assert.equal(await verifyWebhook({ ...input, body: `${body} ` }), false)
  assert.equal(await verifyWebhook({ ...input, secret: 'other' }), false)
  assert.equal(await verifyWebhook({ ...input, nowSeconds: 1798081100 }), false)
  assert.equal(await verifyWebhook({ ...input, signature: 'v1=zz' }), false)
  assert.equal(await verifyWebhook({ ...input, signature: undefined }), false)
})
