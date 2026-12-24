import type { ApiPromise } from '../core/api-promise.js'
import type { OrderOptions, RequestOptions, Transport } from '../core/transport.js'
import * as api from '../generated/sdk.gen.js'
import type {
  ConstructedTransaction,
  ConstructTransactionRequest,
  Estimate,
  EstimateRequest,
  ExecuteRequest,
  ExecuteResult,
  ModeGroup,
} from '../generated/types.gen.js'

const QUOTE = { repeatable: true }

/** Every relay mode, close to the API. For rentals and USDT transfers `energy` and `usdt` are easier. */
export class Relays {
  readonly #transport: Transport

  constructor(transport: Transport) {
    this.#transport = transport
  }

  /** What a relay or rental will cost. Free, nothing is bought. */
  estimate(request: Omit<EstimateRequest, 'chain'>, options: RequestOptions = {}): ApiPromise<Estimate> {
    return this.#transport.call(QUOTE, options, (call) =>
      api.estimateRelay({ ...call, body: { chain: 'tron', ...request } }),
    )
  }

  /**
   * Builds the transactions your user signs. They expire after about 5 minutes. They are not checked here: compare
   * sender, contract, recipient and amount before you sign. `usdt.build` does this for a USDT transfer.
   */
  build(
    request: Omit<ConstructTransactionRequest, 'chain'>,
    options: RequestOptions = {},
  ): ApiPromise<ConstructedTransaction> {
    return this.#transport.call(QUOTE, options, (call) =>
      api.constructTransaction({ ...call, body: { chain: 'tron', ...request } }),
    )
  }

  /** Orders a relay or rental. Spends real TRX from your balance. */
  submit(
    request: Omit<ExecuteRequest, 'chain' | 'idempotencyKey'>,
    options: OrderOptions = {},
  ): ApiPromise<ExecuteResult> {
    return this.#transport.order(options, 'operationId', (call, idempotencyKey) =>
      api.executeRelay({ ...call, body: { chain: 'tron', ...request, idempotencyKey } }),
    )
  }

  /** The modes enabled for your account. */
  modes(options: RequestOptions = {}): ApiPromise<ModeGroup[]> {
    return this.#transport.call(QUOTE, options, api.listModes, ({ providers }) => providers)
  }
}
