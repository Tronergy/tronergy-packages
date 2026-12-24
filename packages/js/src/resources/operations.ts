import type { ApiPromise } from '../core/api-promise.js'
import { ConnectionError, OperationFailedError, RequestAbortedError, TronergyError } from '../core/errors.js'
import { type PagePromise, readPages } from '../core/page.js'
import { poll, type WaitOptions } from '../core/poll.js'
import type { RequestOptions, Transport } from '../core/transport.js'
import * as api from '../generated/sdk.gen.js'
import type {
  CancelResult,
  ListOperationsData,
  Operation,
  OperationEvent,
  OperationList,
  OperationStats,
  OperationSummary,
} from '../generated/types.gen.js'

const READ = { repeatable: true }

export type ListOperationsParams = NonNullable<ListOperationsData['query']>
export type OperationStatus = NonNullable<ListOperationsParams['status']>[number]

/**
 * The work on an operation has ended with one of these. In rare cases `completed` becomes `voided` later, when the
 * blockchain drops the transaction. You get an `operation.failed` webhook with the status `voided` then.
 */
export const FINAL_STATUSES: readonly string[] = [
  'completed',
  'failed',
  'voided',
  'expired',
] satisfies OperationStatus[]

export class Operations {
  readonly #transport: Transport

  constructor(transport: Transport) {
    this.#transport = transport
  }

  get(id: string, options: RequestOptions = {}): ApiPromise<Operation> {
    return this.#transport.call(
      READ,
      options,
      (call) => api.getOperation({ ...call, path: { id } }),
      ({ operation }) => operation,
    )
  }

  /** Newest first. */
  list(params: ListOperationsParams = {}, options: RequestOptions = {}): PagePromise<OperationSummary, OperationList> {
    return readPages(
      params,
      (page = params.page) =>
        this.#transport.call(READ, options, (call) => api.listOperations({ ...call, query: { ...params, page } })),
      ({ operations }) => operations,
    )
  }

  /** Counts of today and the average cost of this month. */
  stats(options: RequestOptions = {}): ApiPromise<OperationStats> {
    return this.#transport.call(READ, options, api.getOperationStats)
  }

  /** Works only while the status is `pending` or `reserved`. Throws `ConflictError` later. */
  cancel(id: string, options: RequestOptions = {}): ApiPromise<CancelResult> {
    return this.#transport.call({ repeatable: false }, options, (call) =>
      api.cancelOperation({ ...call, path: { id } }),
    )
  }

  /**
   * Waits until the operation is `completed` and returns it, 2 minutes at most by default.
   * Throws `OperationFailedError` when it ends as `failed`, `voided` or `expired`, and `WaitTimeoutError` when it is
   * still running: it can still complete then, so do not order again.
   */
  wait(id: string, { timeoutMs = 120_000, intervalMs = 2_000, signal }: WaitOptions = {}): Promise<Operation> {
    return poll({
      timeoutMs,
      intervalMs,
      signal,
      requestTimeoutMs: this.#transport.timeoutMs,
      subject: `Operation ${id}`,
      read: (options) => this.get(id, options),
      statusOf: ({ status }) => status,
      settle: (operation) => {
        if (operation.status === 'completed') return operation
        if (FINAL_STATUSES.includes(operation.status)) throw new OperationFailedError(operation)
        return undefined
      },
    })
  }

  /**
   * Status changes as they happen. Ends after the final one. Past events are not repeated: when the operation is already
   * final nothing comes, so prefer `wait` unless you show progress. Throws `ConnectionError` when the stream breaks off.
   */
  async *stream(
    id: string,
    options: Omit<RequestOptions, 'maxRetries'> = {},
  ): AsyncGenerator<OperationEvent, void, undefined> {
    const { signal } = options
    if (signal?.aborted) throw new RequestAbortedError(signal.reason)
    const closing = new AbortController()
    let problem: unknown
    try {
      const { stream } = await api.streamOperation({
        ...this.#transport.openStream(options, signal ? AbortSignal.any([signal, closing.signal]) : closing.signal),
        query: { operationId: id },
        sseMaxRetryAttempts: 1,
        onSseError: (error) => {
          problem = error
        },
      })
      for await (const event of stream) {
        yield event
        if (FINAL_STATUSES.includes(event.payload.status ?? '')) return
      }
      if (signal?.aborted) throw new RequestAbortedError(signal.reason)
      if (problem instanceof TronergyError) throw problem
      const cause = problem && this.#transport.reasonOf(problem)
      throw new ConnectionError('The stream ended before the operation was final', { cause })
    } finally {
      closing.abort()
    }
  }
}
