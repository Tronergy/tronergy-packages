// The energy orders that need no account (/energy_shop/public), for the stand-in in mock-api.mjs.
// Nothing is real. It never reads or sends anything on TRON: a reported transaction hash counts as the payment.
// The recipient of the order chooses the outcome. Each read of an order or payment moves it one step.
//   POST /__clock {forwardSeconds}   moves the time of these orders forward, for expired orders and late payments
//   POST /__price {sun}           the price of 65,000 energy from now on. Open orders keep their price
//   POST /__checkout {steps}         for tests only: each read of an order shows the next step, [{status, payment, creditReason}],
//                                    whatever was paid. The last one stays. Without steps the orders are normal again
import { createHash, createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto'

export const NOTICE = 'Local stand-in. Nothing here is real: no TRX, no energy, no TRON. Prices are fixed example values.'
// The checksum is wrong on purpose, so that a wallet refuses to send real TRX to it.
export const PAY_TO = 'TNotReaLDoNotPayThisStandin1111111'
// Test wallets only, see testWallet in mock-api.mjs.
export const DELAYED_ADDRESS = 'TFSKZ2g1YSvcZPKirGjN8m3xEus47MpCta'
export const WRONG_AMOUNT_ADDRESS = 'THCoAJw6ZygeE378kzL8LfhF5bZaHxKrp4'
// Stands for an address that was never used on TRON: quotes and orders for it include its activation. Nobody has a key for it.
export const NEW_ADDRESS = 'TAptagNEe1vzTqtYLXtvh1p9SRR65G2KEj'

const MIN_ENERGY = 65_000
const MAX_ENERGY = 131_000
const EXAMPLE_PRICE_SUN = 2_028_500 // for MIN_ENERGY
const EXAMPLE_ACTIVATION_SUN = 1_100_000
const PRICE_STEP_SUN = 10_000
const ORDER_SECONDS = 900
const LATE_GRACE_SECONDS = 120
const DETECTION_SECONDS = 120
const REPORT_SECONDS = 3_600
const DELIVERY_SECONDS = 30
const MAX_OPEN_ORDERS = 3
const MAX_REPORTS = 3
const EXAMPLE_HASH = 'c0ffee00'.repeat(8)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

const trx = (sun) => (sun / 1e6).toFixed(6)
const energyFor = (transfers) => (transfers > 1 ? Math.max(transfers * MIN_ENERGY, MAX_ENERGY) : MIN_ENERGY)
const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0

function hasValidChecksum(address) {
  const number = [...address].reduce((sum, char) => sum * 58n + BigInt(BASE58.indexOf(char)), 0n)
  const bytes = Buffer.from(number.toString(16).padStart(50, '0'), 'hex')
  const sha256 = (data) => createHash('sha256').update(data).digest()
  return bytes.length === 25 && bytes[0] === 0x41 && sha256(sha256(bytes.subarray(0, 21))).subarray(0, 4).equals(bytes.subarray(21))
}

class Refusal extends Error {
  constructor(status, error, message, extra) {
    super(message)
    Object.assign(this, { status, body: { ok: false, error, message, ...extra } })
  }
}
const invalid = (field, problem) =>
  new Refusal(422, 'INVALID_INPUT', 'Invalid request', { details: { formErrors: field ? [] : [problem], fieldErrors: field ? { [field]: [problem] } : {} } })
const noOrder = () => new Refusal(404, 'NOT_FOUND', 'Order not found')

function readRequest(body) {
  if (body === undefined) throw new Refusal(422, 'INVALID_INPUT', 'Invalid request body')
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid(null, 'Expected an object')
  const recipient = typeof body.recipient === 'string' ? body.recipient.trim() : ''
  if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(recipient)) throw invalid('recipient', 'Invalid TRON address')
  const { transfers, energyAmount, idempotencyKey } = body
  if (transfers !== undefined && ![1, 2, 5, 10].includes(transfers)) throw invalid('transfers', 'Give 1, 2, 5 or 10')
  if (energyAmount !== undefined && !positiveInteger(energyAmount)) throw invalid('energyAmount', 'Give a whole number above 0')
  if ((transfers === undefined) === (energyAmount === undefined)) throw invalid(null, 'Give transfers or energyAmount')
  return { recipient, energy: energyAmount ?? energyFor(transfers), key: idempotencyKey }
}

function checkEnergy(energy) {
  if (energy < MIN_ENERGY) throw new Refusal(422, 'ENERGY_AMOUNT_BELOW_MINIMUM', `Minimum order is ${MIN_ENERGY} energy`)
  if (energy > MAX_ENERGY) throw new Refusal(422, 'ENERGY_AMOUNT_ABOVE_MAXIMUM', `Maximum order is ${MAX_ENERGY} energy`)
}

function checkRecipient(recipient) {
  if (!hasValidChecksum(recipient)) throw new Refusal(422, 'RECIPIENT_NOT_ALLOWED', 'This is not a valid TRON address')
}

export function createEnergyShop({ failingAddress }) {
  const secret = randomBytes(32)
  const orders = new Map()
  const ordersByKey = new Map()
  const payments = new Map()
  let clockOffset = 0
  let priceSun = EXAMPLE_PRICE_SUN
  let script
  const now = () => Date.now() + clockOffset
  const exampleSun = (energy) => Math.ceil((energy * priceSun) / MIN_ENERGY)
  const activationSun = (recipient) => (recipient === NEW_ADDRESS ? EXAMPLE_ACTIVATION_SUN : 0)
  const roundedSun = (energy, recipient) => Math.ceil((exampleSun(energy) + activationSun(recipient)) / PRICE_STEP_SUN) * PRICE_STEP_SUN
  const breakdown = (energy, recipient) => ({ energySun: String(exampleSun(energy)), activationSun: String(activationSun(recipient)), bandwidthSun: '0' })

  // What each read shows: 'unseen', 'seen' (in a block, not accepted yet) or a payment status, with the reason of a refund.
  function stepsOf({ order, second, late }) {
    if (second) return [['unseen'], ['credited', 'ambiguous']]
    if (order.recipient === WRONG_AMOUNT_ADDRESS) return [['unseen'], ['credited', 'overpaid']]
    if (late) return [['seen'], ['credited', 'late']]
    if (order.recipient === failingAddress) return [['seen'], ['dispatched'], ['credited', 'delivery_failed']]
    const delay = order.recipient === DELAYED_ADDRESS ? [['outcome_unknown'], ['outcome_unknown']] : []
    return [['seen'], ['dispatched'], ...delay, ['delivered']]
  }

  function advance(payment) {
    if (!payment) return
    payment.step = Math.min(payment.step + 1, payment.steps.length - 1)
    if (statusOf(payment) === 'delivered') payment.deliveredAt ??= new Date(now()).toISOString()
  }
  const statusOf = (payment) => payment?.steps[payment.step]?.[0] ?? 'unseen'
  const isRecorded = (payment) => !['unseen', 'seen'].includes(statusOf(payment))
  const amountOf = ({ order }) => order.amountSun + (order.recipient === WRONG_AMOUNT_ADDRESS ? PRICE_STEP_SUN : 0)

  function refundOf(payment) {
    const reason = payment.steps[payment.step][1]
    if (!reason) return null
    const amountSun = amountOf(payment)
    return { status: 'owed', reason, amountSun: String(amountSun), amountTrx: trx(amountSun), toAddress: payment.order.recipient, txHash: null }
  }

  const isPaid = (order) => Boolean(order.payment?.pays) && isRecorded(order.payment)
  const isOpen = (order) => !isPaid(order) && now() < order.expiresAt

  function stateOf(order) {
    const states = { delivered: 'delivered', credited: 'refund_owed', outcome_unknown: 'delayed', dispatched: 'delivering', seen: 'confirming' }
    const state = states[statusOf(order.payment)]
    if (state) return { state, final: state === 'delivered' }
    if (now() < order.expiresAt) return { state: 'awaiting_payment', final: false }
    return { state: 'expired', final: now() > order.expiresAt + (LATE_GRACE_SECONDS + DETECTION_SECONDS) * 1000 }
  }

  function view(order) {
    const { payment } = order
    const status = isPaid(order) ? 'paid' : isOpen(order) ? 'awaiting_payment' : 'expired'
    return {
      id: order.id,
      recipient: order.recipient,
      energyAmount: order.energy,
      durationSeconds: 3_600,
      payTo: PAY_TO,
      amountSun: String(order.amountSun),
      amountTrx: trx(order.amountSun),
      breakdown: order.breakdown,
      expiresAt: new Date(order.expiresAt).toISOString(),
      status,
      payment: isRecorded(payment)
        ? {
            txHash: payment.txHash,
            status: statusOf(payment),
            creditReason: refundOf(payment)?.reason ?? null,
            delegationTxHash: payment.deliveredAt ? EXAMPLE_HASH : null,
            deliveredAt: payment.deliveredAt ?? null,
          }
        : null,
      ...stateOf(order),
      secondsLeftToPay: status === 'awaiting_payment' ? Math.floor((order.expiresAt - now()) / 1000) : 0,
      reportedTxHash: order.reported,
      estimatedDeliverySeconds: DELIVERY_SECONDS,
      refund: isRecorded(payment) ? refundOf(payment) : null,
    }
  }

  /** The order with the scripted status and payment. It has no `state`, which would say something else. */
  function scriptedView(order) {
    const { state, final, refund, ...rest } = view(order)
    const { status, payment, creditReason = null } = script[Math.min(order.scriptedReads, script.length - 1)]
    order.scriptedReads += 1
    const delivered = payment === 'delivered' ? { delegationTxHash: EXAMPLE_HASH, deliveredAt: new Date(now()).toISOString() } : {}
    const shown = payment && { txHash: EXAMPLE_HASH, status: payment, creditReason, delegationTxHash: null, deliveredAt: null, ...delivered }
    return { ...rest, status, payment: shown ?? null }
  }

  function createOrder(body) {
    const { recipient, energy, key } = readRequest(body)
    if (key !== undefined && !(typeof key === 'string' && UUID.test(key))) throw invalid('idempotencyKey', 'Invalid UUID')
    const known = key && ordersByKey.get(key.toLowerCase())
    if (known) {
      if (known.recipient !== recipient || known.energy !== energy) {
        throw new Refusal(409, 'IDEMPOTENCY_KEY_REUSED', 'This idempotency key belongs to a different order. Use a new key for a new order.')
      }
      return { status: 200, body: { ok: true, order: view(known), accessToken: known.token } }
    }
    if ([...orders.values()].filter(isOpen).length >= MAX_OPEN_ORDERS) {
      throw new Refusal(429, 'TOO_MANY_OPEN_ORDERS', 'You already have open orders. Pay or wait for them to expire first.')
    }
    checkRecipient(recipient)
    checkEnergy(energy)
    const usedAmounts = new Set([...orders.values()].map((order) => order.amountSun))
    let amountSun
    do amountSun = roundedSun(energy, recipient) + randomInt(1, PRICE_STEP_SUN)
    while (usedAmounts.has(amountSun))
    const id = randomUUID()
    const token = createHmac('sha256', secret).update(key?.toLowerCase() ?? id).digest('base64url')
    const order = { id, token, recipient, energy, amountSun, breakdown: breakdown(energy, recipient), expiresAt: now() + ORDER_SECONDS * 1000, reported: null, reports: 0, payment: null, scriptedReads: 0 }
    orders.set(id, order)
    if (key) ordersByKey.set(key.toLowerCase(), order)
    return { status: 201, body: { ok: true, order: view(order), accessToken: token } }
  }

  function findOrder(id, token) {
    const order = orders.get(id.toLowerCase())
    if (!order || order.token !== token) throw noOrder()
    return order
  }

  function report(order, body) {
    if (body === undefined) throw new Refusal(422, 'INVALID_INPUT', 'Invalid request body')
    const txHash = typeof body?.txHash === 'string' ? body.txHash.trim().toLowerCase() : ''
    if (!/^[0-9a-f]{64}$/.test(txHash)) throw invalid('txHash', 'Give the 64 hex characters of the transaction hash')
    if (!isPaid(order) && order.reported !== txHash) {
      if (now() > order.expiresAt + REPORT_SECONDS * 1000) throw new Refusal(409, 'ORDER_CLOSED', 'This order ended more than an hour ago.')
      if (order.reports >= MAX_REPORTS) {
        throw new Refusal(429, 'TOO_MANY_PAYMENT_REPORTS', 'Too many different transactions were reported for this order.')
      }
      order.reported = txHash
      order.reports += 1
    }
    if (!payments.has(txHash)) {
      const late = now() > order.expiresAt + LATE_GRACE_SECONDS * 1000
      const second = Boolean(order.payment?.pays)
      const payment = { txHash, order, second, late, step: -1, pays: !second && !late && order.recipient !== WRONG_AMOUNT_ADDRESS }
      payment.steps = stepsOf(payment)
      payments.set(txHash, payment)
      if (!second) order.payment = payment
    }
    return { status: 202, body: { ok: true, order: view(order) } }
  }

  function readPayment(txHash) {
    const payment = payments.get(txHash.toLowerCase())
    advance(payment)
    if (!isRecorded(payment)) {
      const hint = /^[0-9a-f]{64}$/i.test(txHash) ? ` New payments usually show up within ${DELIVERY_SECONDS} seconds.` : ''
      throw new Refusal(404, 'NOT_FOUND', `This payment has not been seen yet.${hint}`)
    }
    const { order, pays } = payment
    const refund = refundOf(payment)
    return {
      status: 200,
      body: {
        ok: true,
        payment: {
          status: statusOf(payment),
          mode: pays ? 'order' : 'none',
          amountSun: String(amountOf(payment)),
          recipient: pays ? order.recipient : null,
          energyAmount: pays ? order.energy : null,
          creditReason: refund?.reason ?? null,
          delegationTxHash: payment.deliveredAt ? EXAMPLE_HASH : null,
          refund,
        },
      },
    }
  }

  function offer() {
    const tiers = [1, 2].map((transfers) => {
      const energyAmount = energyFor(transfers)
      return { transfers, energyAmount, amountSun: String(roundedSun(energyAmount)), amountTrx: trx(roundedSun(energyAmount)) }
    })
    return {
      ok: true,
      payTo: PAY_TO,
      boardId: '00000000-0000-4000-8000-000000000003',
      validUntil: new Date(now() + ORDER_SECONDS * 1000).toISOString(),
      tiers,
      orderTtlSeconds: ORDER_SECONDS,
      minEnergy: MIN_ENERGY,
      maxEnergy: MAX_ENERGY,
      estimatedDeliverySeconds: DELIVERY_SECONDS,
    }
  }

  function price(text) {
    const energyAmount = Number(text ?? NaN)
    if (!positiveInteger(energyAmount)) throw invalid('energyAmount', 'Give a whole number above 0')
    checkEnergy(energyAmount)
    const low = roundedSun(energyAmount)
    const high = low + 5 * PRICE_STEP_SUN - 1
    return { ok: true, energyAmount, durationSeconds: 3_600, amountSun: String(low), amountTrx: trx(low), maxAmountSun: String(high), maxAmountTrx: trx(high) }
  }

  function quote(body) {
    const { recipient, energy } = readRequest(body)
    checkEnergy(energy)
    checkRecipient(recipient)
    return { ok: true, energyAmount: energy, amountTrx: trx(exampleSun(energy) + activationSun(recipient)), breakdown: breakdown(energy, recipient) }
  }

  function route(method, url, body) {
    const [name, id, action, ...rest] = url.pathname.replace('/energy_shop/public/', '').split('/')
    const request = `${method} ${name}${id === undefined ? '' : '/{id}'}${action === undefined ? '' : `/${action}`}`
    if (rest.length === 0) {
      if (request === 'GET offer') return { status: 200, body: offer() }
      if (request === 'GET price') return { status: 200, body: price(url.searchParams.get('energyAmount')) }
      if (request === 'POST quote') return { status: 200, body: quote(body) }
      if (request === 'POST orders') return createOrder(body)
      if (request === 'GET payments/{id}') return readPayment(id)
      if (request === 'POST orders/{id}/payment') return report(findOrder(id, url.searchParams.get('token')), body)
      if (request === 'GET orders/{id}') {
        const order = findOrder(id, url.searchParams.get('token'))
        if (script) return { status: 200, body: { ok: true, order: scriptedView(order) } }
        advance(order.payment)
        return { status: 200, body: { ok: true, order: view(order) } }
      }
    }
    throw new Refusal(404, 'Not found', 'The stand-in does not know this request')
  }

  return {
    script(steps) {
      script = steps?.length > 0 ? steps : undefined
    },
    setPrice(sun) {
      if (!positiveInteger(sun)) return { status: 422, body: { error: 'Give sun, a whole number above 0' } }
      priceSun = sun
      return { status: 200, body: {} }
    },
    forward(seconds) {
      if (!positiveInteger(seconds)) return { status: 422, body: { error: 'Give forwardSeconds, a whole number above 0' } }
      clockOffset += seconds * 1000
      return { status: 200, body: { now: new Date(now()).toISOString() } }
    },
    answer({ method, path, body }) {
      try {
        return route(method, new URL(path, 'http://stand-in'), body)
      } catch (error) {
        if (error instanceof Refusal) return error
        throw error
      }
    },
  }
}
