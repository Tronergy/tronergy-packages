import { withCheckedAddress } from '../address.js'
import type { ApiPromise } from '../core/api-promise.js'
import { CheckoutExpiredError, CheckoutNotDeliveredError, TronergyError } from '../core/errors.js'
import { poll, type WaitOptions } from '../core/poll.js'
import { type OrderOptions, orderKey, type RequestOptions, type Transport } from '../core/transport.js'
import * as api from '../generated/sdk.gen.js'
import type {
  CheckoutOffer,
  CheckoutOrder,
  CheckoutOrderCreated,
  CheckoutPayment,
  CheckoutPrice,
  CheckoutQuote,
} from '../generated/types.gen.js'

/** Reads, and the report of a payment: sending it twice changes nothing. */
const PUBLIC_READ = { needsKey: false, repeatable: true }
const NOT_DELIVERED = ['credited', 'delivery_failed', 'ignored_internal']
const LATE_PAYMENT_MS = 180_000
const ENERGY_PER_TRANSFER = 65_000

export type CheckoutRequest = {
  /** The address that gets the energy. */
  recipient: string
} & (
  | {
      /** Between `minEnergy` and `maxEnergy` of the offer. */
      energy: number
      transfers?: undefined
    }
  | {
      /** A number of transfers in the live `offer`, each with 65,000 energy. */
      transfers: number
      energy?: undefined
    }
)

/**
 * Beta. Buys energy without an account or API key: the buyer pays an exact TRX amount from their own wallet.
 * This SDK never pays by itself.
 */
export class Checkout {
  readonly #transport: Transport

  constructor(transport: Transport) {
    this.#transport = transport
  }

  /** The address to pay and the ready-made amounts of this moment. Their energy goes to the wallet that pays. */
  offer(options: RequestOptions = {}): ApiPromise<CheckoutOffer> {
    return this.#transport.call(PUBLIC_READ, options, api.getCheckoutOffer)
  }

  /** The price for an active address. An order at this price costs `amountTrx` to `maxAmountTrx`. Creates nothing. */
  price(energy: number, options: RequestOptions = {}): ApiPromise<CheckoutPrice> {
    return this.#transport.call(PUBLIC_READ, options, (call) =>
      api.getCheckoutPrice({ ...call, query: { energyAmount: energy } }),
    )
  }

  /** An estimate for one recipient. The price is not locked. */
  quote(request: CheckoutRequest, options: RequestOptions = {}): ApiPromise<CheckoutQuote> {
    return withCheckedAddress(request.recipient, () =>
      this.#transport.call(PUBLIC_READ, options, (call) => api.quoteCheckout({ ...call, body: orderBody(request) })),
    )
  }

  /**
   * Locks a price until `order.expiresAt`. Then send exactly `order.amountTrx` to `order.payTo`, from your own wallet and
   * not from an exchange. A small difference often still buys energy, but only for the wallet that paid. Otherwise staff
   * send the TRX back by hand. Save `accessToken`.
   *
   * `order.energyAmount` is what you pay for. It can be higher than what you asked for, never lower.
   *
   * The same `idempotencyKey` returns the same order and token, so this is repeated after a lost answer. Save your own
   * key first, to get the same order again after a crash. An unpaid order costs nothing and expires.
   */
  createOrder(request: CheckoutRequest, options: OrderOptions = {}): ApiPromise<CheckoutOrderCreated> {
    return withCheckedAddress(request.recipient, () => {
      const idempotencyKey = orderKey(options)
      const policy = { needsKey: false, repeatable: true, idempotencyKey, confirmedBy: 'accessToken' }
      return this.#transport.call(
        policy,
        options,
        (call) => api.createCheckoutOrder({ ...call, body: { ...orderBody(request), idempotencyKey } }),
        (created) => {
          assertIsOrderFor(request, created.order)
          return created
        },
      )
    })
  }

  /** `accessToken` comes from `createOrder`. With a wrong one the order is not found. */
  getOrder(id: string, accessToken: string, options: RequestOptions = {}): ApiPromise<CheckoutOrder> {
    return this.#transport.call(
      PUBLIC_READ,
      options,
      (call) => api.getCheckoutOrder({ ...call, path: { id }, query: { token: accessToken } }),
      ({ order }) => order,
    )
  }

  /**
   * Tells the API which TRX transaction pays the order, and returns the order. It never pays. An exact payment is found
   * without it too, but this can be faster, and only with it the order shows a payment of a wrong amount. Report the
   * hash again after an error: the same hash can be repeated, and one order takes up to 3 different ones.
   */
  reportPayment(
    { id, accessToken, txHash }: { id: string; accessToken: string; txHash: string },
    options: RequestOptions = {},
  ): ApiPromise<CheckoutOrder> {
    return this.#transport.call(
      PUBLIC_READ,
      options,
      (call) => api.reportCheckoutPayment({ ...call, path: { id }, query: { token: accessToken }, body: { txHash } }),
      ({ order }) => order,
    )
  }

  /**
   * Waits until the energy is on the address and returns the order, 20 minutes at most by default.
   * Throws `CheckoutNotDeliveredError` when there will be no delivery, `CheckoutExpiredError` when no payment was
   * seen, and `WaitTimeoutError` when it is still running.
   */
  waitForDelivery(
    { id, accessToken }: { id: string; accessToken: string },
    {
      timeoutMs = 1_200_000,
      intervalMs = 5_000,
      latePaymentMs = LATE_PAYMENT_MS,
      signal,
    }: WaitOptions & {
      /** A payment sent in time can show up after the order expired. How long to look for it, 3 minutes by default. */
      latePaymentMs?: number | undefined
    } = {},
  ): Promise<CheckoutOrder> {
    let expiredSince: number | undefined
    return poll({
      timeoutMs,
      intervalMs,
      signal,
      requestTimeoutMs: this.#transport.timeoutMs,
      subject: `Order ${id}`,
      read: (options) => this.getOrder(id, accessToken, options),
      statusOf: ({ status, payment }) => payment?.status ?? status,
      settle: (order) => {
        if (order.payment?.status === 'delivered') return order
        if (order.payment && NOT_DELIVERED.includes(order.payment.status)) throw new CheckoutNotDeliveredError(order)
        if (order.status !== 'expired' || order.payment) return undefined
        expiredSince ??= Date.now()
        if (Date.now() - expiredSince >= latePaymentMs) throw new CheckoutExpiredError(order)
        return undefined
      },
    })
  }

  /** Finds a payment by the hash of the TRX transaction. `NotFoundError` until it shows up, which can take about a minute. */
  payment(txHash: string, options: RequestOptions = {}): ApiPromise<CheckoutPayment> {
    return this.#transport.call(
      PUBLIC_READ,
      options,
      (call) => api.getCheckoutPayment({ ...call, path: { txHash } }),
      ({ payment }) => payment,
    )
  }
}

function assertIsOrderFor({ recipient, energy, transfers = 0 }: CheckoutRequest, order: CheckoutOrder): void {
  const requested = energy ?? transfers * ENERGY_PER_TRANSFER
  const isEnough = Number.isFinite(order?.energyAmount) && order.energyAmount >= requested
  if (!order?.id || order.recipient !== recipient || !isEnough) {
    throw new TronergyError(
      'ORDER_MISMATCH',
      'The API returned an order that is not the one you asked for. Do not pay it',
    )
  }
}

function orderBody({ recipient, energy, transfers }: CheckoutRequest) {
  return { recipient, energyAmount: energy, transfers }
}
