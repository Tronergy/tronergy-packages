import type { ApiError as ApiErrorBody, CheckoutOrder, Operation } from '../generated/types.gen.js'

export type { ApiErrorBody }

/**
 * Every error this package throws. Match on `code`: it stays the same when the text changes. Most codes look like
 * `INSUFFICIENT_BALANCE`, some are short sentences like `Validation failed`.
 */
export class TronergyError extends Error {
  /** Set when a paid order failed. Pass the same key again to repeat the order without paying twice. */
  idempotencyKey?: string
  /**
   * Set when a request failed. True when an attempt ended without a clear answer from the API, for example with a lost
   * connection, a time limit or a 5xx. An order may exist then, also when the last answer was a refusal: do not order
   * with a new key or at another provider before you know.
   */
  mayHaveBeenProcessed?: boolean

  constructor(
    readonly code: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = new.target.name
  }
}

/** Wrong input that was noticed before any request, for example `INVALID_AMOUNT` or `MISSING_API_KEY`. */
export class InvalidInputError extends TronergyError {}

/** The API answered with an error. `code` is the `error` field of the answer, for example `INSUFFICIENT_BALANCE`. */
export class APIError extends TronergyError {
  /** The answer as sent by the API. */
  readonly body: Partial<ApiErrorBody>
  readonly status: number
  readonly headers: Headers
  /** Give this to support. Browsers hide it from scripts. */
  readonly requestId: string | undefined

  constructor(response: Response, body: Partial<ApiErrorBody>, code?: string, message?: string) {
    const errorCode = code ?? body.error ?? `HTTP_${response.status}`
    super(errorCode, [message ?? body.message ?? errorCode, fieldProblems(body.details)].filter(Boolean).join(': '))
    this.body = body
    this.status = response.status
    this.headers = response.headers
    this.requestId = requestIdOf(response)
  }

  /** What to do next, when the API says so. */
  get hint(): string | undefined {
    return this.body.hint
  }
}

/** 400 and 422: the request can not be processed as sent. */
export class InvalidRequestError extends APIError {}
/** 401: the API key is missing, wrong, expired or revoked. */
export class AuthenticationError extends APIError {}
/** 403: this key may not do this, or an address is blocked. */
export class PermissionDeniedError extends APIError {}
/** 404: unknown ID, or not yours. */
export class NotFoundError extends APIError {}
/** 409: the current state does not allow this. */
export class ConflictError extends APIError {}
/** 5xx: something failed on the side of the API. */
export class ServerError extends APIError {}

/** The batch exists, but none of its items could be started. Order them again with `batches.retry(batchId)`. */
export class BatchDispatchError extends APIError {
  readonly batchId: string

  constructor(response: Response, body: Partial<ApiErrorBody>, batchId: string) {
    const message = `No item of the batch could be started. Order them again with batches.retry('${batchId}')`
    super(response, body, 'BATCH_DISPATCH_FAILED', message)
    this.batchId = batchId
  }
}

/** 429: too many requests. */
export class RateLimitError extends APIError {
  /** How long the API asks you to wait. */
  get retryAfterMs(): number | undefined {
    return retryAfterMs(this.headers)
  }
}

/** No answer arrived. The API may still have received the request. */
export class ConnectionError extends TronergyError {
  constructor(message = 'The API could not be reached', options?: { cause?: unknown }, code = 'NETWORK_ERROR') {
    super(code, message, options)
  }
}

/** No answer within `timeoutMs`. The API may still have received the request. */
export class ConnectionTimeoutError extends ConnectionError {
  constructor(timeoutMs: number, options?: { cause?: unknown }) {
    super(`No answer within ${timeoutMs} ms`, options, 'TIMEOUT')
  }
}

/** Your `signal` was aborted. A request that was already sent may still have been processed. */
export class RequestAbortedError extends TronergyError {
  constructor(cause?: unknown) {
    super('ABORTED', 'The request was aborted', { cause })
  }
}

/** The transfer would fail on the blockchain, so nothing was rented or sent. */
export class SimulationRevertedError extends TronergyError {
  constructor(readonly reason: string) {
    super('SIMULATION_REVERTED', `This transfer would fail on chain: ${reason}`)
  }
}

/**
 * The operation ended, but not in `completed`. `code` is its `errorCode`, or its status in capitals.
 * Only `operation.retryable === true` says that nothing reached the blockchain. In every other case check there before
 * you order or send again, also without a `txHash`: with `BROADCAST_OUTCOME_UNKNOWN` nobody knows yet if it landed.
 */
export class OperationFailedError extends TronergyError {
  constructor(readonly operation: Operation) {
    const reason = operation.errorMessage ? `: ${operation.errorMessage.replace(/\.$/, '')}` : ''
    const advice =
      operation.retryable === true
        ? ''
        : '. It may have reached the blockchain. Check there before you order or send again'
    super(
      operation.errorCode ?? operation.status.toUpperCase(),
      `Operation ${operation.id} is ${operation.status}${reason}${advice}`,
    )
  }
}

/**
 * The energy of a checkout order will not be delivered. Staff refund the payment by hand when `payment.status` is
 * `credited`, except a very small one (`creditReason` is `dust`). In other cases ask support.
 */
export class CheckoutNotDeliveredError extends TronergyError {
  constructor(readonly order: CheckoutOrder) {
    const { status, creditReason: reason } = order.payment ?? {}
    const isRefunded = status === 'credited' && reason !== 'dust'
    const next = isRefunded
      ? 'Staff refund the payment by hand'
      : reason === 'dust'
        ? 'This payment is too small to be sent back'
        : 'Ask support what happens with the payment'
    super('CHECKOUT_NOT_DELIVERED', `Order ${order.id} will not be delivered${reason ? ` (${reason})` : ''}. ${next}`)
  }
}

/** The checkout order expired and no payment was seen. */
export class CheckoutExpiredError extends TronergyError {
  constructor(readonly order: CheckoutOrder) {
    super(
      'CHECKOUT_EXPIRED',
      `Order ${order.id} expired and no payment was seen. If you paid, look the payment up by its hash`,
    )
  }
}

/** It was not final in time, and it can still complete. Do not order again before you know the result. */
export class WaitTimeoutError<Value = unknown> extends TronergyError {
  constructor(
    message: string,
    /** What was read last. */
    readonly last: Value | undefined,
    options?: { cause?: unknown },
  ) {
    super('WAIT_TIMEOUT', message, options)
  }
}

/** The request did not come from Tronergy, was changed, or is too old. Answer it with an error status. */
export class WebhookVerificationError extends TronergyError {
  constructor(message: string) {
    super('WEBHOOK_NOT_VERIFIED', message)
  }
}

export function requestIdOf({ headers }: Response): string | undefined {
  return headers.get('x-request-id') ?? headers.get('x-railway-request-id') ?? undefined
}

/** `Retry-After` is a number of seconds or a date. */
export function retryAfterMs(headers: Headers): number | undefined {
  const value = headers.get('retry-after')
  if (!value) return undefined
  const seconds = Number(value)
  const wait = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now()
  return Number.isFinite(wait) ? Math.max(0, wait) : undefined
}

/** `idempotencyKey: Invalid UUID; amount: Required` */
function fieldProblems(details: Partial<ApiErrorBody>['details']): string {
  const { formErrors, fieldErrors } = (details ?? {}) as { formErrors?: unknown; fieldErrors?: unknown }
  const general = Array.isArray(formErrors) ? formErrors : []
  const fields = Object.entries(fieldErrors ?? {}).map(
    ([field, problems]) => `${field}: ${[problems].flat().join(', ')}`,
  )
  return [...general, ...fields].join('; ')
}

/** `target` is named when the address itself can be wrong. */
export function errorForResponse(response: Response, answer: unknown, target = ''): APIError {
  const body = (answer && typeof answer === 'object' ? answer : {}) as Partial<ApiErrorBody>
  const { status: state, batchId } = body as { status?: unknown; batchId?: unknown }
  if (state === 'dispatch_failed' && typeof batchId === 'string') return new BatchDispatchError(response, body, batchId)
  const { status } = response
  if (status === 400 || status === 422) return new InvalidRequestError(response, body)
  if (status === 401) return new AuthenticationError(response, body)
  if (status === 403) return new PermissionDeniedError(response, body)
  if (status === 404) {
    const text = body.message ?? body.error ?? 'Nothing was found at this address'
    return new NotFoundError(response, body, undefined, target ? `${text} (${target})` : text)
  }
  if (status === 409) return new ConflictError(response, body)
  if (status === 429) return new RateLimitError(response, body)
  if (status >= 500) return new ServerError(response, body)
  return new APIError(response, body)
}
