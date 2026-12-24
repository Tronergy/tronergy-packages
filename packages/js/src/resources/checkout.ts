import { withCheckedAddress } from '../address.js'
import type { ApiPromise } from '../core/api-promise.js'
import { CheckoutExpiredError, CheckoutNotDeliveredError, TronergyError } from '../core/errors.js'
import { poll, type WaitOptions } from '../core/poll.js'
import type { RequestOptions, Transport } from '../core/transport.js'
import * as api from '../generated/sdk.gen.js'
import type {
  CheckoutOffer,
  CheckoutOrder,
  CheckoutOrderCreated,
  CheckoutPayment,
  CheckoutQuote,
} from '../generated/types.gen.js'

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

  /** An estimate for one recipient. The price is not locked. */
  quote(request: CheckoutRequest, options: RequestOptions = {}): ApiPromise<CheckoutQuote> {
    return withCheckedAddress(request.recipient, () =>
      this.#transport.call(PUBLIC_READ, options, (call) => api.quoteCheckout({ ...call, body: orderBody(request) })),
    )
  }

  /**
   * Locks a price until `order.expiresAt`. Then send exactly `order.amountTrx` to `order.payTo`, from your own wallet and
   * not from an exchange. A wrong or late amount is not delivered; staff refund it. Save `accessToken`.
   *
   * `order.energyAmount` is what you pay for. It can be higher than what you asked for, never lower.
   *
   * There is no idempotency key, so this is never sent twice. If it fails without an answer an order may exist, but
   * an unpaid order costs nothing and expires.
   */
  createOrder(
    request: CheckoutRequest,
    options: Omit<RequestOptions, 'maxRetries'> = {},
  ): ApiPromise<CheckoutOrderCreated> {
    const policy = { needsKey: false, repeatable: false, once: true, confirmedBy: 'accessToken' }
    return withCheckedAddress(request.recipient, () =>
      this.#transport.call(
        policy,
        options,
        (call) => api.createCheckoutOrder({ ...call, body: orderBody(request) }),
        (created) => {
          assertIsOrderFor(request, created.order)
          return created
        },
      ),
    )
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

  /** Finds a payment by the hash of the TRX transaction. A new one shows up after about a minute, `NotFoundError` until then. */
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
