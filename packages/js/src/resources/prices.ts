import type { ApiPromise } from '../core/api-promise.js'
import type { RequestOptions, Transport } from '../core/transport.js'
import * as api from '../generated/sdk.gen.js'
import type { PriceFeed, PriceHistory, Rate } from '../generated/types.gen.js'
import { ENERGY_TO_USDT_HOLDER } from '../usdt.js'

const PUBLIC_READ = { needsKey: false, repeatable: true }

/** Free to read, no API key needed. */
export class Prices {
  readonly #transport: Transport

  constructor(transport: Transport) {
    this.#transport = transport
  }

  /** What `energy` units cost for 1 hour right now. Bandwidth and activation are not included. */
  current(energy: number = ENERGY_TO_USDT_HOLDER, options: RequestOptions = {}): ApiPromise<Rate> {
    return this.#transport.call(PUBLIC_READ, options, (call) => api.getRate({ ...call, query: { energy } }))
  }

  /**
   * The full price of one USDT transfer from a wallet without TRX.
   * With `soft`, a missing price is an answer with `available: false` instead of an error.
   */
  feed({ soft = false }: { soft?: boolean | undefined } = {}, options: RequestOptions = {}): ApiPromise<PriceFeed> {
    return this.#transport.call(PUBLIC_READ, options, (call) =>
      api.getPriceFeed({ ...call, query: soft ? { soft: '1' } : {} }),
    )
  }

  /** One price per hour, oldest first. At most 168 hours back. */
  history(
    params: { hours?: number | undefined; energy?: number | undefined } = {},
    options: RequestOptions = {},
  ): ApiPromise<PriceHistory> {
    return this.#transport.call(PUBLIC_READ, options, (call) => api.getPriceHistory({ ...call, query: params }))
  }
}
