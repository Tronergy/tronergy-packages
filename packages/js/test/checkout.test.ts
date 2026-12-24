import {
  CheckoutExpiredError,
  CheckoutNotDeliveredError,
  type CheckoutOrder,
  NotFoundError,
  TronergyError,
  WaitTimeoutError,
} from 'tronergy'
import { expect, test } from 'vitest'
import { errorOf, RECIPIENT, useMockApi } from './mock.js'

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
  const { order } = await mock.client().checkout.createOrder({ recipient: RECIPIENT, energy: 65_000 })
  expect(order).toMatchObject({
    amountTrx: '1.810137',
    amountSun: '1810137',
    status: 'awaiting_payment',
    payment: null,
  })
  const [request] = await mock.log()
  expect(request).toMatchObject({ body: { recipient: RECIPIENT, energyAmount: 65_000 }, withKey: false })
})

test.each([{ status: 429, retryAfter: 0 }, { status: 503 }, { lost: 'answer' as const }, { lost: 'request' as const }])(
  'creating an order is never repeated: %o',
  async (failure) => {
    await mock.fail({ times: 1, ...failure })
    const { checkout } = mock.client({ maxRetries: 5 })
    await errorOf(checkout.createOrder({ recipient: RECIPIENT, energy: 65_000 }), TronergyError)
    expect(await mock.log()).toHaveLength(1)
  },
)

test('waits from the payment to the delivery', async () => {
  const order = await newOrder()
  const delivered = await checkout().waitForDelivery(order, fast)
  expect(delivered.payment).toMatchObject({ status: 'delivered', delegationTxHash: 'cd'.repeat(32) })
  expect(await mock.log()).toHaveLength(4)
})

test('a payment that is refunded is an error with the reason', async () => {
  await mock.checkout([
    { status: 'paid', payment: 'received' },
    { status: 'expired', payment: 'credited', creditReason: 'late' },
  ])
  const error = await errorOf(checkout().waitForDelivery(await newOrder(), fast), CheckoutNotDeliveredError)
  expect(error.message).toContain('late')
  expect(error.order.payment?.creditReason).toBe('late')
})

test('an expired order can still be delivered when the payment was sent in time', async () => {
  await mock.checkout([
    { status: 'awaiting_payment' },
    { status: 'expired' },
    { status: 'expired' },
    { status: 'paid', payment: 'delivered' },
  ])
  expect((await checkout().waitForDelivery(await newOrder(), fast)).status).toBe('paid')
})

test('an expired order without a payment ends the wait', async () => {
  await mock.checkout([{ status: 'expired' }])
  const error = await errorOf(
    checkout().waitForDelivery(await newOrder(), { ...fast, latePaymentMs: 30 }),
    CheckoutExpiredError,
  )
  expect(error.order.payment).toBeNull()
})

test('statuses added later do not end the wait', async () => {
  await mock.checkout([
    { status: 'in_review' },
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
  const { id } = await newOrder()
  await errorOf(checkout().getOrder(id, 'B'.repeat(43)), NotFoundError)
  expect(await checkout().payment('ab'.repeat(32))).toMatchObject({ status: 'delivered', mode: 'order' })
})
