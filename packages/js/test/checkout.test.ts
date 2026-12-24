import {
  CheckoutExpiredError,
  CheckoutNotDeliveredError,
  type CheckoutOrder,
  ConflictError,
  ConnectionError,
  InvalidInputError,
  NotFoundError,
  WaitTimeoutError,
} from 'tronergy'
import { expect, test } from 'vitest'
import { errorOf, FAILING_ADDRESS, RECIPIENT, useMockApi } from './mock.js'

const mock = useMockApi()
const checkout = () => mock.client({ apiKey: undefined }).checkout
const fast = { intervalMs: 5 }

async function newOrder() {
  const { order, accessToken } = await checkout().createOrder({ recipient: RECIPIENT, energy: 65_000 })
  return { id: order.id, accessToken }
}

test('the offer and a quote need no key and create nothing', async () => {
  const offer = await checkout().offer()
  expect(offer.tiers[0]).toMatchObject({ transfers: 1, energyAmount: 65_000 })
  const quote = await checkout().quote({ recipient: RECIPIENT, transfers: 2 })
  expect(quote.amountTrx).toMatch(/^\d+\.\d{6}$/)
  expect(await mock.log()).toMatchObject([
    { method: 'GET', path: '/energy_shop/public/offer' },
    { method: 'POST', path: '/energy_shop/public/quote', body: { recipient: RECIPIENT, transfers: 2 } },
  ])
})

test('an order names the exact amount, and is sent without an API key', async () => {
  let answered: unknown
  const watch: typeof fetch = async (input, init) => {
    const response = await fetch(input, init)
    answered = await response.clone().json()
    return response
  }
  const created = await mock.client({ fetch: watch }).checkout.createOrder({ recipient: RECIPIENT, energy: 65_000 })
  expect(created).toEqual(answered)
  const { order } = created
  expect(order).toMatchObject({ recipient: RECIPIENT, energyAmount: 65_000, status: 'awaiting_payment', payment: null })
  expect(order.amountSun).toMatch(/^203\d{4}$/)
  expect(order.amountTrx).toBe((Number(order.amountSun) / 1e6).toFixed(6))
  const [request] = await mock.log()
  expect(request).toMatchObject({ body: { recipient: RECIPIENT, energyAmount: 65_000 }, withKey: false })
})

test.each([{ status: 429, retryAfter: 0 }, { status: 503 }, { lost: 'answer' as const }, { lost: 'request' as const }])(
  'creating an order is repeated with the same key: %o',
  async (failure) => {
    await mock.fail({ times: 1, ...failure })
    const { order } = await checkout().createOrder({ recipient: RECIPIENT, energy: 65_000 })
    const sent = await mock.log()
    expect(sent.map(({ body }) => body.idempotencyKey)).toEqual(Array(2).fill(sent[0]?.body.idempotencyKey))
    expect(sent[0]?.body.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/)
    expect(order.state).toBe('awaiting_payment')
  },
)

test('your own key returns the same order and token, and not an order for something else', async () => {
  const options = { idempotencyKey: crypto.randomUUID() }
  const first = await checkout().createOrder({ recipient: RECIPIENT, energy: 65_000 }, options)
  const again = await checkout().createOrder({ recipient: RECIPIENT, energy: 65_000 }, options)
  expect([again.order.id, again.accessToken]).toEqual([first.order.id, first.accessToken])
  const other = checkout().createOrder({ recipient: RECIPIENT, energy: 131_000 }, options)
  expect(await errorOf(other, ConflictError)).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED', ...options })
  await mock.log()
  const missing = { idempotencyKey: undefined } as unknown as { idempotencyKey: string }
  await errorOf(checkout().createOrder({ recipient: RECIPIENT, energy: 65_000 }, missing), InvalidInputError)
  expect(await mock.log()).toEqual([])
})

test('an error keeps the key, so that the order can be found again', async () => {
  await mock.fail({ times: 1, lost: 'answer' })
  const failing = checkout().createOrder({ recipient: RECIPIENT, energy: 65_000 }, { maxRetries: 0 })
  const { idempotencyKey, mayHaveBeenProcessed } = await errorOf(failing, ConnectionError)
  expect(mayHaveBeenProcessed).toBe(true)
  const options = { idempotencyKey: idempotencyKey ?? '' }
  const { response } = await checkout().createOrder({ recipient: RECIPIENT, energy: 65_000 }, options).withResponse()
  expect(response.status).toBe(200)
})

test('the price of an amount of energy needs no key and creates nothing', async () => {
  expect(await checkout().price(65_000)).toMatchObject({ amountTrx: '2.030000', maxAmountSun: '2079999' })
  expect(await mock.log()).toMatchObject([{ path: '/energy_shop/public/price?energyAmount=65000', withKey: false }])
})

test('a reported payment is followed to the end, and can be reported again', async () => {
  const order = await newOrder()
  const txHash = 'ab'.repeat(32)
  await mock.fail({ times: 1, lost: 'answer' })
  const reported = await checkout().reportPayment({ ...order, txHash })
  expect(reported).toMatchObject({ reportedTxHash: txHash, final: false })
  const delivered = await checkout().waitForDelivery(order, fast)
  expect(delivered).toMatchObject({ state: 'delivered', final: true, secondsLeftToPay: 0, refund: null })
})

test('an order shows the refund that is owed', async () => {
  const { order, accessToken } = await checkout().createOrder({ recipient: FAILING_ADDRESS, energy: 65_000 })
  await checkout().reportPayment({ id: order.id, accessToken, txHash: 'cd'.repeat(32) })
  const { order: last } = await errorOf(
    checkout().waitForDelivery({ id: order.id, accessToken }, fast),
    CheckoutNotDeliveredError,
  )
  expect(last).toMatchObject({
    state: 'refund_owed',
    refund: { status: 'owed', reason: 'delivery_failed', txHash: null },
  })
})

test('waits from the payment to the delivery', async () => {
  const order = await newOrder()
  const txHash = await mock.pay(order)
  await mock.log()
  const delivered = await checkout().waitForDelivery(order, fast)
  expect(delivered.payment).toMatchObject({ status: 'delivered', txHash, delegationTxHash: 'c0ffee00'.repeat(8) })
  expect(await mock.log()).toHaveLength(3)
})

test('a payment that is refunded is an error with the reason', async () => {
  const order = await newOrder()
  await mock.forward(18)
  await mock.pay(order)
  const error = await errorOf(checkout().waitForDelivery(order, fast), CheckoutNotDeliveredError)
  expect(error.message).toContain('late')
  expect(error.order).toMatchObject({ status: 'expired', payment: { status: 'credited', creditReason: 'late' } })
})

test('an expired order can still be delivered when the payment was sent in time', async () => {
  const order = await newOrder()
  await mock.forward(15)
  const waiting = checkout().waitForDelivery(order, fast)
  for (let reads = 0; reads < 2; ) reads += (await mock.log()).filter(({ method }) => method === 'GET').length
  await mock.pay(order)
  expect(await waiting).toMatchObject({ status: 'paid', payment: { status: 'delivered' } })
})

test('an expired order without a payment ends the wait', async () => {
  const order = await newOrder()
  await mock.forward(15)
  const error = await errorOf(checkout().waitForDelivery(order, { ...fast, latePaymentMs: 30 }), CheckoutExpiredError)
  expect(error.order).toMatchObject({ status: 'expired', payment: null })
})

test('statuses added later do not end the wait', async () => {
  await mock.checkout([
    { status: 'in_review' },
    { status: 'paid', payment: 'received' },
    { status: 'paid', payment: 'new_step' },
    { status: 'paid', payment: 'outcome_unknown' },
    { status: 'paid', payment: 'delivered' },
  ])
  expect((await checkout().waitForDelivery(await newOrder(), fast)).payment?.status).toBe('delivered')
  await mock.checkout([{ status: 'paid', payment: 'new_step' }])
  const late = checkout().waitForDelivery(await newOrder(), { ...fast, timeoutMs: 40 })
  const error = await errorOf(late, WaitTimeoutError<CheckoutOrder>)
  expect(error.last?.payment?.status).toBe('new_step')
})

test('a wrong token finds no order, and a payment is found by its hash', async () => {
  const order = await newOrder()
  await errorOf(checkout().getOrder(order.id, 'B'.repeat(43)), NotFoundError)
  const txHash = await mock.pay(order)
  await errorOf(checkout().payment(txHash), NotFoundError)
  expect(await checkout().payment(txHash)).toMatchObject({ status: 'dispatched', mode: 'order' })
  expect(await checkout().payment(txHash)).toMatchObject({ status: 'delivered', mode: 'order', recipient: RECIPIENT })
})
