import { type Client, createClient, createConfig } from '../generated/client/index.js'
import { version } from '../version.js'
import { ApiPromise, type WithResponse } from './api-promise.js'
import {
  APIError,
  ConnectionError,
  ConnectionTimeoutError,
  errorForResponse,
  InvalidInputError,
  RequestAbortedError,
  requestIdOf,
  retryAfterMs,
  TronergyError,
} from './errors.js'

const DEFAULT_BASE_URL = 'https://apiv2.tronergy.io/api'
const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_MAX_RETRIES = 2
const FIRST_RETRY_MS = 500
const LONGEST_BACKOFF_MS = 8_000
const LONGEST_RETRY_AFTER_MS = 60_000

export interface TronergyOptions {
  /** Needed for everything except `prices` and `checkout`. Keep it on your server. */
  apiKey?: string
  baseUrl?: string
  /** Time for one attempt, 30 seconds by default. */
  timeoutMs?: number
  /** How often a repeatable request is sent again after 429, 5xx or a lost connection. 2 by default. */
  maxRetries?: number
  fetch?: typeof fetch
}

export interface RequestOptions {
  signal?: AbortSignal
  /** Time for one attempt. */
  timeoutMs?: number
  maxRetries?: number
}

export interface OrderOptions extends RequestOptions {
  /**
   * A UUID. The same key always returns the first order and never pays twice. Without one the SDK makes a new key per
   * call. Save your own key with the order to be safe when your program crashes.
   */
  idempotencyKey?: string
}

/** Goes into every generated function. */
export interface CallOptions {
  client: Client
  fetch: typeof fetch
  signal?: AbortSignal
}

interface Policy {
  /** False for the public endpoints. */
  needsKey?: boolean
  /** True when sending it twice changes nothing: reads, quotes, and orders with an idempotency key. */
  repeatable: boolean
  /** Never send it again, not even after a clear refusal. */
  once?: boolean
  idempotencyKey?: string
}

type GeneratedCall<Data> = (options: CallOptions) => Promise<{ data?: Data; error?: unknown; response?: Response }>

export class Transport {
  readonly #client: Client
  readonly #hasKey: boolean
  readonly #fetch: typeof fetch
  readonly timeoutMs: number
  readonly #maxRetries: number

  constructor(options: TronergyOptions) {
    this.#hasKey = Boolean(options.apiKey)
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init))
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.#maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES
    this.#client = createClient(
      createConfig({
        baseUrl: options.baseUrl ?? DEFAULT_BASE_URL,
        auth: options.apiKey,
        headers: runsInNode() ? { 'user-agent': `tronergy-js/${version}` } : {},
        parseAs: 'json',
      }),
    )
  }

  /** Sends one request. `pick` takes the useful part out of the answer. */
  call<Answer, Data = Answer>(
    policy: Policy,
    options: RequestOptions,
    send: GeneratedCall<Answer>,
    pick: (answer: Answer) => Data = (answer) => answer as unknown as Data,
  ): ApiPromise<Data> {
    return new ApiPromise(this.#call(policy, options, send, pick))
  }

  async #call<Answer, Data>(
    policy: Policy,
    options: RequestOptions,
    send: GeneratedCall<Answer>,
    pick: (answer: Answer) => Data,
  ): Promise<WithResponse<Data>> {
    try {
      this.#checkKey(policy)
      const { data, error, response } = await send({
        client: this.#client,
        fetch: (input) => this.#sendWithRetries(input as Request, policy, options),
        signal: options.signal,
      })
      if (!response) throw error instanceof TronergyError ? error : new ConnectionError(undefined, { cause: error })
      if (!response.ok) throw errorForResponse(response, error)
      if (!data || typeof data !== 'object') {
        throw new APIError(response, {}, 'INVALID_RESPONSE', 'The API sent an answer that is not JSON')
      }
      return { data: pick(data), response, requestId: requestIdOf(response) }
    } catch (error) {
      if (error instanceof TronergyError) error.idempotencyKey = policy.idempotencyKey
      throw error
    }
  }

  /** Opens an endless answer. It has a time limit until the answer starts, and is never sent again. */
  openStream(options: RequestOptions, close: AbortSignal): CallOptions {
    this.#checkKey({ repeatable: false })
    const timeoutMs = options.timeoutMs ?? this.timeoutMs
    return {
      client: this.#client,
      signal: close,
      fetch: async (input) => {
        const timeout = new AbortController()
        const timer = setTimeout(() => timeout.abort(), timeoutMs)
        const request = input as Request
        try {
          const response = await this.#fetch(
            new Request(request, { signal: AbortSignal.any([request.signal, timeout.signal]) }),
          )
          if (!response.ok) throw errorForResponse(response, await response.json().catch(() => undefined))
          return response
        } catch (error) {
          if (timeout.signal.aborted) throw new ConnectionTimeoutError(timeoutMs, { cause: error })
          throw error
        } finally {
          clearTimeout(timer)
        }
      },
    }
  }

  #checkKey({ needsKey = true }: Policy): void {
    if (needsKey && !this.#hasKey) {
      throw new InvalidInputError(
        'MISSING_API_KEY',
        'This call needs an API key. Create one at https://dash.tronergy.io/signup?utm_source=npm&utm_medium=package&utm_campaign=js-sdk',
      )
    }
  }

  async #sendWithRetries(request: Request, policy: Policy, options: RequestOptions): Promise<Response> {
    const { signal } = options
    const retries = policy.once ? 0 : (options.maxRetries ?? this.#maxRetries)
    for (let attempt = 0; ; attempt += 1) {
      const outcome = await this.#attempt(request.clone(), options)
      const wait = retryDelayMs(outcome, attempt, policy.repeatable)
      if (attempt >= retries || wait === undefined) {
        if (outcome instanceof Error) throw outcome
        return outcome
      }
      await sleep(wait, signal)
    }
  }

  /** The body is read here, so that an answer that breaks off counts as a lost connection. */
  async #attempt(request: Request, options: RequestOptions): Promise<Response | ConnectionError> {
    const timeoutMs = options.timeoutMs ?? this.timeoutMs
    const timeout = AbortSignal.timeout(timeoutMs)
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
    try {
      const response = await this.#fetch(new Request(request, { signal }))
      const text = await response.text()
      const { status, statusText, headers } = response
      return new Response(text || null, { status, statusText, headers })
    } catch (cause) {
      if (options.signal?.aborted) throw new RequestAbortedError(options.signal.reason)
      if (timeout.aborted) return new ConnectionTimeoutError(timeoutMs, { cause })
      return new ConnectionError(undefined, { cause })
    }
  }
}

/** `undefined` means: do not send it again. A 429 was refused before anything happened, so any request can follow it. */
function retryDelayMs(outcome: Response | ConnectionError, attempt: number, repeatable: boolean): number | undefined {
  const backoff = Math.min(FIRST_RETRY_MS * 2 ** attempt, LONGEST_BACKOFF_MS) * (1 - Math.random() / 4)
  if (outcome instanceof Error) return repeatable ? backoff : undefined
  if (outcome.status !== 429 && !(outcome.status >= 500 && repeatable)) return undefined
  const asked = retryAfterMs(outcome.headers) ?? backoff
  return asked <= LONGEST_RETRY_AFTER_MS ? asked : undefined
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new RequestAbortedError(signal.reason))
    const stop = () => {
      clearTimeout(timer)
      reject(new RequestAbortedError(signal?.reason))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop)
      resolve()
    }, ms)
    signal?.addEventListener('abort', stop, { once: true })
  })
}

/** Browsers must not send a custom user agent: it would fail the CORS check of the price endpoints. */
function runsInNode(): boolean {
  return !('document' in globalThis) && Boolean(globalThis.process?.versions?.node)
}
