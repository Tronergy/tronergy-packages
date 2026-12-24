import { ConnectionError, RateLimitError, ServerError, WaitTimeoutError } from './errors.js'
import { checkPositive, type RequestOptions, sleep } from './transport.js'

export interface WaitOptions {
  /** How long to wait in total. */
  timeoutMs?: number | undefined
  /** Time between two reads. */
  intervalMs?: number | undefined
  signal?: AbortSignal | undefined
}

interface Poll<Value> {
  timeoutMs: number
  intervalMs: number
  signal?: AbortSignal | undefined
  /** Longest time for one read. */
  requestTimeoutMs: number
  read: (options: RequestOptions) => Promise<Value>
  /** Returns the value when it is final, `undefined` to go on, and throws when it can not succeed any more. */
  settle: (value: Value) => Value | undefined
  /** Names what is waited for in the error. */
  subject: string
  statusOf: (value: Value) => string
}

/** A read that fails for a moment does not end the wait: the order is already paid. */
export async function poll<Value>(options: Poll<Value>): Promise<Value> {
  const { timeoutMs, intervalMs, signal } = options
  checkPositive('timeoutMs', timeoutMs)
  checkPositive('intervalMs', intervalMs)
  const deadline = Date.now() + timeoutMs
  let last: Value | undefined
  let problem: unknown
  for (;;) {
    let pause = intervalMs
    try {
      const attemptMs = Math.max(1, Math.min(options.requestTimeoutMs, deadline - Date.now()))
      last = await options.read({ signal, timeoutMs: attemptMs, maxRetries: 0 })
      problem = undefined
    } catch (error) {
      const passes = error instanceof ConnectionError || error instanceof RateLimitError || error instanceof ServerError
      if (!passes) throw error
      problem = error
      if (error instanceof RateLimitError) pause = Math.max(pause, error.retryAfterMs ?? 0)
    }
    if (last !== undefined && problem === undefined) {
      const settled = options.settle(last)
      if (settled !== undefined) return settled
    }
    if (Date.now() + pause > deadline) {
      const state = last === undefined ? 'could not be read' : `is still ${options.statusOf(last)}`
      throw new WaitTimeoutError(`${options.subject} ${state} after ${timeoutMs} ms`, last, { cause: problem })
    }
    await sleep(pause, signal)
  }
}
