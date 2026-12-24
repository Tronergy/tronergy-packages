import type { ApiPromise } from '../core/api-promise.js'
import type { OrderOptions, RequestOptions, Transport } from '../core/transport.js'
import * as api from '../generated/sdk.gen.js'
import type { BatchAccepted, BatchRequest, BatchResult, BatchRetryResult } from '../generated/types.gen.js'

export class Batches {
  readonly #transport: Transport

  constructor(transport: Transport) {
    this.#transport = transport
  }

  /**
   * Orders many relays or rentals of one mode. Spends real TRX. `idempotencyKey` protects the whole batch.
   * Throws `BatchDispatchError` when no item could be started. Then use `retry` with its `batchId`.
   */
  submit(
    request: Omit<BatchRequest, 'chain' | 'batchIdempotencyKey'>,
    options: OrderOptions = {},
  ): ApiPromise<BatchAccepted> {
    return this.#transport.order(options, 'batchId', (call, batchIdempotencyKey) =>
      api.submitBatch({ ...call, body: { chain: 'tron', ...request, batchIdempotencyKey } }),
    )
  }

  /** The batch and the operation of every item. */
  get(id: string, options: RequestOptions = {}): ApiPromise<BatchResult> {
    return this.#transport.call({ repeatable: true }, options, (call) => api.getBatch({ ...call, path: { id } }))
  }

  /** Orders the failed, expired and voided items again. Spends real TRX. Check `skipped` in the answer. */
  retry(id: string, options: RequestOptions = {}): ApiPromise<BatchRetryResult> {
    return this.#transport.call({ repeatable: false, confirmedBy: 'batchId' }, options, (call) =>
      api.retryBatch({ ...call, path: { id } }),
    )
  }
}
