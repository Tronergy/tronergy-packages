import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, afterEach, before, beforeEach, describe, test } from 'node:test'
import { TronWeb } from '../packages/js/node_modules/tronweb/lib/esm/index.js'
import { checkAnswer } from '../scripts/spec.mjs'
import { FAILING_ADDRESS, startMockApi } from './mock-api.mjs'
import { DELAYED_ADDRESS, NEW_ADDRESS, NOTICE, PAY_TO, WRONG_AMOUNT_ADDRESS } from './mock-energy-shop.mjs'
import { buyEnergy } from '../examples/agent-energy/keyless-energy.ts'

const RECIPIENT = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8'
const MINUTE = 60
const hash = (digit) => String(digit).repeat(64)
let mock

const send = async (path, body, raw = body && JSON.stringify(body)) => {
  const response = await fetch(mock.url + path, raw === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw })
  return { status: response.status, headers: response.headers, body: await response.json() }
}
const shop = (path, body, raw) => send(`/energy_shop/public${path}`, body, raw)
const forward = (minutes) => send('/__clock', { forwardSeconds: minutes * MINUTE })
const order = (changes = {}) => shop('/orders', { recipient: RECIPIENT, energyAmount: 65_000, idempotencyKey: randomUUID(), ...changes })
const refused = (answer) => [answer.status, answer.body.ok, answer.body.error]

async function openOrder(recipient = RECIPIENT) {
  const { body } = await order({ recipient })
  const path = `/orders/${body.order.id}`
  const token = `?token=${body.accessToken}`
  return {
    ...body,
    read: async () => (await shop(path + token)).body.order,
    report: (txHash) => shop(`${path}/payment${token}`, { txHash }),
  }
}

async function statesOf(created, reads) {
  const states = []
  for (let read = 0; read < reads; read++) states.push((await created.read()).state)
  return states
}

beforeEach(async () => {
  mock = await startMockApi()
})
afterEach(() => {
  mock.server.closeAllConnections()
  mock.server.close()
})

describe('requests', () => {
  test('offer, price and quote give the example values of the guide and say that nothing is real', async () => {
    const [offer, price, quote] = [await shop('/offer'), await shop('/price?energyAmount=65000'), await shop('/quote', { recipient: RECIPIENT, transfers: 1 })]
    assert.deepEqual([offer.body.payTo, offer.body.minEnergy, offer.body.maxEnergy, offer.body.tiers.length], [PAY_TO, 65_000, 131_000, 2])
    assert.deepEqual([price.body.amountTrx, price.body.maxAmountTrx], ['2.030000', '2.079999'])
    assert.deepEqual([quote.body.energyAmount, quote.body.amountTrx, quote.body.breakdown.energySun], [65_000, '2.028500', '2028500'])
    const forNewAddress = await shop('/quote', { recipient: NEW_ADDRESS, transfers: 1 })
    assert.deepEqual([forNewAddress.body.amountTrx, forNewAddress.body.breakdown.activationSun], ['3.128500', '1100000'])
    for (const answer of [offer, price, quote, forNewAddress, await shop('/unknown')]) {
      assert.equal(answer.body.standIn, NOTICE)
      assert.equal(answer.headers.get('access-control-allow-origin'), '*')
    }
    assert.equal(TronWeb.isAddress(PAY_TO), false, 'a wallet could send real TRX to payTo')
    const preflight = await fetch(`${mock.url}/energy_shop/public/orders`, { method: 'OPTIONS' })
    assert.deepEqual([preflight.status, preflight.headers.get('access-control-allow-headers')], [204, 'content-type'])
  })

  test('the same key returns the same order and token, a changed body gets 409', async () => {
    const idempotencyKey = randomUUID()
    const first = await order({ idempotencyKey })
    const again = await order({ idempotencyKey: idempotencyKey.toUpperCase(), energyAmount: undefined, transfers: 1 })
    assert.deepEqual([first.status, again.status], [201, 200])
    assert.deepEqual([again.body.order.id, again.body.accessToken], [first.body.order.id, first.body.accessToken])
    assert.match(first.body.accessToken, /^[A-Za-z0-9_-]{43}$/)
    assert.ok(Number(first.body.order.amountSun) > 2_030_000 && Number(first.body.order.amountSun) < 2_040_000)
    for (const change of [{ energyAmount: 131_000 }, { recipient: DELAYED_ADDRESS }]) {
      assert.deepEqual(refused(await order({ idempotencyKey, ...change })), [409, false, 'IDEMPOTENCY_KEY_REUSED'])
    }
  })

  test('an order needs its own token', async () => {
    const [one, two] = [await openOrder(), await openOrder()]
    for (const token of ['', '?token=wrong', `?token=${two.accessToken}`]) {
      assert.deepEqual(refused(await shop(`/orders/${one.order.id}${token}`)), [404, false, 'NOT_FOUND'])
      assert.deepEqual(refused(await shop(`/orders/${one.order.id}/payment${token}`, { txHash: hash(1) })), [404, false, 'NOT_FOUND'])
    }
    assert.equal((await one.read()).state, 'awaiting_payment')
  })

  test('wrong requests get the codes of the real API', async () => {
    const cases = [
      [{ recipient: 'nonsense' }, 'INVALID_INPUT'],
      [{ transfers: 1 }, 'INVALID_INPUT'],
      [{ energyAmount: 65_000.5 }, 'INVALID_INPUT'],
      [{ idempotencyKey: 'not-a-uuid' }, 'INVALID_INPUT'],
      [{ recipient: `${RECIPIENT.slice(0, -1)}9` }, 'RECIPIENT_NOT_ALLOWED'],
      [{ energyAmount: 64_999 }, 'ENERGY_AMOUNT_BELOW_MINIMUM'],
      [{ energyAmount: 131_001 }, 'ENERGY_AMOUNT_ABOVE_MAXIMUM'],
    ]
    for (const [change, code] of cases) assert.deepEqual(refused(await order(change)), [422, false, code])
    assert.deepEqual(refused(await shop('/orders', null, '{broken')), [422, false, 'INVALID_INPUT'])
    assert.deepEqual(refused(await shop('/price')), [422, false, 'INVALID_INPUT'])
    assert.deepEqual(refused(await (await openOrder()).report('abc')), [422, false, 'INVALID_INPUT'])
  })

  test('allows 3 unpaid orders; a paid or expired one makes room', async () => {
    const first = await openOrder()
    const idempotencyKey = randomUUID()
    await order({ idempotencyKey })
    await openOrder()
    assert.deepEqual(refused(await order()), [429, false, 'TOO_MANY_OPEN_ORDERS'])
    assert.equal((await order({ idempotencyKey })).status, 200)
    await first.report(hash(1))
    await statesOf(first, 2)
    assert.equal((await order()).status, 201)
    assert.equal((await order()).status, 429)
    await forward(15)
    assert.equal((await order()).status, 201)
  })

  test('an unpaid order expires after 15 minutes and is final a few minutes later', async () => {
    const created = await openOrder()
    assert.ok(created.order.secondsLeftToPay >= 899)
    await forward(15)
    const expired = await created.read()
    assert.deepEqual([expired.state, expired.status, expired.final, expired.secondsLeftToPay], ['expired', 'expired', false, 0])
    await forward(5)
    assert.equal((await created.read()).final, true)
    await forward(60)
    assert.deepEqual(refused(await created.report(hash(1))), [409, false, 'ORDER_CLOSED'])
    assert.equal((await send('/__clock', { forwardSeconds: -1 })).status, 422)
  })

  test('the recipient chooses what happens after the payment is reported', async () => {
    const cases = [
      [RECIPIENT, ['confirming', 'delivering', 'delivered'], null],
      [DELAYED_ADDRESS, ['confirming', 'delivering', 'delayed', 'delayed', 'delivered'], null],
      [FAILING_ADDRESS, ['confirming', 'delivering', 'refund_owed'], 'delivery_failed'],
      [WRONG_AMOUNT_ADDRESS, ['awaiting_payment', 'refund_owed'], 'overpaid'],
    ]
    for (const [index, [recipient, states, reason]] of cases.entries()) {
      const created = await openOrder(recipient)
      const reported = await created.report(hash(index))
      assert.deepEqual([reported.status, reported.body.order.state, reported.body.order.reportedTxHash], [202, 'awaiting_payment', hash(index)])
      assert.deepEqual(await statesOf(created, states.length), states)
      const { final, payment, refund } = await created.read()
      assert.deepEqual([final, payment.txHash, payment.creditReason, refund?.reason ?? null], [reason === null, hash(index), reason, reason])
      if (refund) assert.deepEqual([refund.status, refund.toAddress], ['owed', recipient])
      const found = (await shop(`/payments/${hash(index)}`)).body.payment
      assert.deepEqual([found.status, found.creditReason], [reason ? 'credited' : 'delivered', reason])
      if (recipient === WRONG_AMOUNT_ADDRESS) assert.notEqual(found.amountSun, created.order.amountSun)
      else assert.equal(found.amountSun, created.order.amountSun)
    }
  })

  test('a late payment and a second payment are owed back', async () => {
    const late = await openOrder()
    await forward(18)
    await late.report(hash(1))
    assert.deepEqual(await statesOf(late, 2), ['confirming', 'refund_owed'])
    assert.equal((await late.read()).refund.reason, 'late')

    const twice = await openOrder()
    await twice.report(hash(2))
    await statesOf(twice, 3)
    await twice.report(hash(3))
    assert.equal((await shop(`/payments/${hash(3)}`)).status, 404)
    assert.equal((await shop(`/payments/${hash(3)}`)).body.payment.creditReason, 'ambiguous')
    assert.equal((await twice.read()).state, 'delivered')
  })

  test('an order takes 3 different hashes and repeats of the same one', async () => {
    const created = await openOrder(WRONG_AMOUNT_ADDRESS)
    for (const digit of [1, 1, 2, 3, 3]) assert.equal((await created.report(hash(digit))).status, 202)
    assert.deepEqual(refused(await created.report(hash(4))), [429, false, 'TOO_MANY_PAYMENT_REPORTS'])
    assert.deepEqual(refused(await shop(`/payments/${hash(9)}`)), [404, false, 'NOT_FOUND'])
  })

  test('the answers match openapi.json, and a missing field is noticed', async () => {
    const created = await openOrder()
    const orderPath = `/orders/${created.order.id}?token=${created.accessToken}`
    const reads = [['GET', '/offer', 200], ['POST', '/quote', 200], ['POST', '/orders', 201], ['GET', orderPath, 200], ['GET', orderPath, 200], ['GET', orderPath, 200]]
    const check = async (method, path, status) => {
      const answer = await shop(path, method === 'POST' ? { recipient: RECIPIENT, energyAmount: 65_000 } : undefined)
      assert.equal(answer.status, status, path)
      const request = { method, path: `/energy_shop/public${path}` }
      assert.deepEqual(checkAnswer({ request, status, body: answer.body }), [], path)
      const missing = Object.keys(answer.body).map((field) => checkAnswer({ request, status, body: { ...answer.body, [field]: undefined } }))
      assert.ok(missing.some((problems) => problems.length > 0), path)
      return answer.body
    }
    await check('GET', orderPath, 200)
    await created.report(hash(1))
    let last
    for (const read of reads) last = await check(...read)
    assert.equal(last.order.state, 'delivered')
    await check('GET', `/payments/${hash(1)}`, 200)
    await check('GET', '/payments/unknown', 404)
  })

  test('__checkout shows the scripted steps until it is called without steps', async () => {
    const created = await openOrder()
    await send('/__checkout', { steps: [{ status: 'in_review' }, { status: 'paid', payment: 'credited', creditReason: 'underpaid' }] })
    const shown = [await created.read(), await created.read(), await created.read()]
    assert.deepEqual(shown.map(({ status, payment }) => [status, payment?.creditReason]), [['in_review', undefined], ['paid', 'underpaid'], ['paid', 'underpaid']])
    await send('/__checkout', {})
    assert.equal((await created.read()).state, 'awaiting_payment')
  })

  test('__fail can also lose the request, lose the answer, be late or give a chosen body', async () => {
    const path = `${mock.url}/energy_shop/public/orders`
    const create = (idempotencyKey) => fetch(path, { method: 'POST', body: JSON.stringify({ recipient: RECIPIENT, energyAmount: 65_000, idempotencyKey }) })
    for (const [lost, status] of [['request', 201], ['answer', 200]]) {
      await send('/__fail', { times: 1, lost })
      const idempotencyKey = randomUUID()
      await assert.rejects(create(idempotencyKey).then((response) => response.json()), lost)
      assert.equal((await order({ idempotencyKey })).status, status, lost)
    }
    await send('/__fail', { times: 1, delayMs: 150 })
    const start = performance.now()
    assert.equal((await shop('/offer')).status, 200)
    assert.ok(performance.now() - start >= 140)
    await send('/__fail', { times: 1, status: 429, retryAfter: 7, body: { ok: false, error: 'CHOSEN' } })
    const chosen = await shop('/offer')
    assert.deepEqual([...refused(chosen), chosen.headers.get('retry-after')], [429, false, 'CHOSEN', '7'])
  })

  test('__fail gives SHOP_BUSY, or does the work and gives no answer', async () => {
    await send('/__fail', { status: 503, times: 1, error: 'SHOP_BUSY' })
    assert.deepEqual(refused(await order()), [503, false, 'SHOP_BUSY'])
    await send('/__fail', { times: 1, noAnswer: true })
    const idempotencyKey = randomUUID()
    const body = JSON.stringify({ recipient: RECIPIENT, energyAmount: 65_000, idempotencyKey })
    await assert.rejects(fetch(`${mock.url}/energy_shop/public/orders`, { method: 'POST', body, signal: AbortSignal.timeout(200) }), { name: 'TimeoutError' })
    assert.equal((await order({ idempotencyKey })).status, 200)
  })
})

describe('the code of the guide', () => {
  const realFetch = globalThis.fetch
  const realSetTimeout = globalThis.setTimeout
  before(() => {
    globalThis.fetch = (input, init) => {
      const url = String(input).replace('https://apiv2.tronergy.io/api', mock.url)
      assert.ok(url.startsWith(mock.url), `${url} is not the stand-in`)
      return realFetch(url, init)
    }
    // Waits are 20 times shorter: the 10 second limit of a request becomes half a second.
    globalThis.setTimeout = (run, ms = 0, ...values) => realSetTimeout(run, ms / 20, ...values)
  })
  after(() => Object.assign(globalThis, { fetch: realFetch, setTimeout: realSetTimeout }))
  const newPurchase = (recipient = RECIPIENT) => ({ key: randomUUID(), recipient, energyAmount: 65_000, maxSun: '2128500' })
  function testWallet(changes = {}) {
    const device = {
      signed: 0,
      save: async (purchase) => void (device.saved = structuredClone(purchase)),
      confirm: async () => true,
      sign: async () => ({ txID: hash(++device.signed) }),
      broadcast: async () => undefined,
      ...changes,
    }
    return device
  }
  const requests = async (path) => (await send('/__log')).body.filter((entry) => entry.method === 'POST' && entry.path.endsWith(path))

  test('delivered', async () => {
    const result = await buyEnergy(newPurchase(), testWallet())
    assert.deepEqual([result.state, result.final], ['delivered', true])
  })

  test('delayed, then delivered', async () => {
    assert.equal((await buyEnergy(newPurchase(DELAYED_ADDRESS), testWallet())).state, 'delivered')
  })

  test('wrong amount', async () => {
    const result = await buyEnergy(newPurchase(WRONG_AMOUNT_ADDRESS), testWallet())
    assert.deepEqual([result.state, result.final, result.refund.status], ['refund_owed', false, 'owed'])
  })

  test('time out: the order is repeated with the same key and paid once', async () => {
    await send('/__fail', { times: 1, noAnswer: true })
    const wallet = testWallet()
    assert.equal((await buyEnergy(newPurchase(), wallet)).state, 'delivered')
    const created = await requests('/orders')
    assert.deepEqual([created.length, created[0].body.idempotencyKey === created[1].body.idempotencyKey, wallet.signed], [2, true, 1])
  })

  test('busy', async () => {
    await send('/__fail', { status: 503, times: 2, error: 'SHOP_BUSY' })
    assert.equal((await buyEnergy(newPurchase(), testWallet())).state, 'delivered')
  })

  test('restart after signing: the same payment is sent, nothing is signed again', async () => {
    const stopped = testWallet({
      save: async (purchase) => {
        stopped.saved = structuredClone(purchase)
        if (purchase.signedTx) throw new Error('the app was closed')
      },
    })
    await assert.rejects(buyEnergy(newPurchase(), stopped), /closed/)
    const sent = []
    const restarted = testWallet({ broadcast: async (tx) => void sent.push(tx.txID) })
    assert.equal((await buyEnergy(stopped.saved, restarted)).state, 'delivered')
    assert.deepEqual([stopped.signed, restarted.signed, sent], [1, 0, [hash(1)]])
  })

  test('late payment', async () => {
    const wallet = testWallet({ broadcast: () => forward(18) })
    const result = await buyEnergy(newPurchase(), wallet)
    assert.deepEqual([result.state, result.refund.reason], ['refund_owed', 'late'])
  })
})
