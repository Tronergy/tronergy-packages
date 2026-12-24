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
  apiKey?: string | undefined
  /** Must start with `https://`. Only `localhost` and loopback addresses may use `http://`. */
  baseUrl?: string | undefined
  /** Time for one attempt, 30 seconds by default. */
  timeoutMs?: number | undefined
  /** How often a repeatable request is sent again after 429, 5xx or a lost connection. 2 by default. */
  maxRetries?: number | undefined
  fetch?: typeof fetch | undefined
}

export interface RequestOptions {
  signal?: AbortSignal | undefined
  /** Time for one attempt. */
  timeoutMs?: number | undefined
  maxRetries?: number | undefined
}

export interface OrderOptions extends RequestOptions {
  /**
   * A UUID. The same key always returns the first order and never pays twice. Leave the option out and the SDK makes a
   * new key per call. Save your own key with the order to be safe when your program crashes. A key that is present but
   * `undefined` is an error, because it would be a second order.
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
  /** A field that a successful answer must have. Without it nobody knows if the order exists. */
  confirmedBy?: string
}

interface Progress {
  /** True after an attempt without a clear answer. */
  isUnclear: boolean
  /** Method and address of the request, without the query: that can carry an access token. */
  target: string
}

type GeneratedCall<Data> = (options: CallOptions) => Promise<{ data?: Data; error?: unknown; response?: Response }>

export class Transport {
  readonly #client: Client
  readonly #apiKey: string | undefined
  readonly #fetch: typeof fetch
  readonly timeoutMs: number
  readonly #maxRetries: number

  constructor(options: TronergyOptions) {
    checkApiKey(options.apiKey)
    checkBaseUrl(options.baseUrl)
    this.#apiKey = options.apiKey
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init))
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.#maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES
    this.#client = withoutClientOption(
      createClient(
        createConfig({
          baseUrl: options.baseUrl ?? DEFAULT_BASE_URL,
          auth: options.apiKey,
          headers: runsInNode() ? { 'user-agent': `tronergy-js/${version}` } : {},
          parseAs: 'json',
        }),
      ),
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

  /** Sends a paid order. Its key makes it safe to send again. `confirmedBy` names the ID in the answer. */
  order<Answer>(
    options: OrderOptions,
    confirmedBy: string,
    send: (call: CallOptions, idempotencyKey: string) => ReturnType<GeneratedCall<Answer>>,
  ): ApiPromise<Answer> {
    const order = async () => {
      const key = orderKey(options)
      const policy = { repeatable: true, idempotencyKey: key, confirmedBy }
      return this.#call(
        policy,
        options,
        (call) => send(call, key),
        (answer: Answer) => answer,
      )
    }
    return new ApiPromise(order())
  }

  async #call<Answer, Data>(
    policy: Policy,
    options: RequestOptions,
    send: GeneratedCall<Answer>,
    pick: (answer: Answer) => Data,
  ): Promise<WithResponse<Data>> {
    const progress: Progress = { isUnclear: false, target: '' }
    try {
      this.#checkKey(policy)
      const { data, error, response } = await send({
        client: this.#client,
        fetch: (input) => this.#sendWithRetries(input as Request, policy, options, progress),
        signal: options.signal,
      })
      if (!response) throw error instanceof TronergyError ? error : this.#connectionError(error)
      if (!response.ok) throw errorForResponse(response, error, progress.target)
      if (!data || typeof data !== 'object') {
        progress.isUnclear = true
        throw new APIError(
          response,
          {},
          'INVALID_RESPONSE',
          `The answer is not JSON (${progress.target}). Check baseUrl`,
        )
      }
      if (policy.confirmedBy) assertConfirmed(data, policy.confirmedBy, response, progress)
      return { data: pick(data), response, requestId: requestIdOf(response) }
    } catch (error) {
      if (error instanceof TronergyError) {
        error.idempotencyKey = policy.idempotencyKey
        error.mayHaveBeenProcessed = progress.isUnclear
      }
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
      fetch: (input) =>
        withLimits(timeoutMs, close, async (signal) => {
          const request = input as Request
          const response = await this.#fetch(request, { signal, redirect: 'manual' })
          refuseRedirect(response)
          if (response.ok) return response
          throw errorForResponse(response, await response.json().catch(() => undefined), targetOf(request))
        }),
    }
  }

  #checkKey({ needsKey = true }: Policy): void {
    if (needsKey && !this.#apiKey) {
      throw new InvalidInputError(
        'MISSING_API_KEY',
        'This call needs an API key. Create one at https://dash.tronergy.io/signup?utm_source=npm&utm_medium=package&utm_campaign=js-sdk',
      )
    }
  }

  async #sendWithRetries(
    request: Request,
    policy: Policy,
    options: RequestOptions,
    progress: Progress,
  ): Promise<Response> {
    const { signal } = options
    const retries = policy.once ? 0 : (options.maxRetries ?? this.#maxRetries)
    for (let attempt = 0; ; attempt += 1) {
      const outcome = await this.#attempt(request.clone(), options, progress)
      const wait = retryDelayMs(outcome, attempt, policy.repeatable)
      if (attempt >= retries || wait === undefined) {
        if (outcome instanceof Error) throw outcome
        return outcome
      }
      await sleep(wait, signal)
    }
  }

  /** The body is read here, so that an answer that breaks off counts as a lost connection. */
  async #attempt(request: Request, options: RequestOptions, progress: Progress): Promise<Response | ConnectionError> {
    if (options.signal?.aborted) throw new RequestAbortedError(options.signal.reason)
    const wasUnclear = progress.isUnclear
    progress.isUnclear = true
    progress.target = targetOf(request)
    try {
      return await withLimits(options.timeoutMs ?? this.timeoutMs, options.signal, async (signal) => {
        const response = await this.#fetch(request, { signal, redirect: 'manual' })
        refuseRedirect(response)
        const text = await response.text()
        const { status, statusText, headers } = response
        if (status < 500) progress.isUnclear = wasUnclear
        return new Response(text || null, { status, statusText, headers })
      })
    } catch (error) {
      if (error instanceof ConnectionError) return error
      if (error instanceof TronergyError) throw error
      return this.#connectionError(error)
    }
  }

  #connectionError(cause: unknown): ConnectionError {
    const reason = innermostText(cause)
    const text = this.#apiKey ? reason.replaceAll(this.#apiKey, '[API key]') : reason
    return new ConnectionError(`The API could not be reached${text && `: ${text}`}`, { cause })
  }
}

/**
 * Ends the work after `timeoutMs` or when `outer` is aborted. The race makes sure of it: a `Request` made with a signal
 * forgets that signal when the garbage collector runs, and an own `fetch` can ignore it.
 */
async function withLimits<Result>(
  timeoutMs: number,
  outer: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<Result>,
): Promise<Result> {
  if (outer?.aborted) throw new RequestAbortedError(outer.reason)
  const controller = new AbortController()
  let stop = (_error: TronergyError) => {}
  const stopped = new Promise<never>((_, reject) => {
    stop = (error) => {
      reject(error)
      controller.abort(error)
    }
  })
  const timer = setTimeout(() => stop(new ConnectionTimeoutError(timeoutMs)), timeoutMs)
  const abort = () => stop(new RequestAbortedError(outer?.reason))
  outer?.addEventListener('abort', abort, { once: true })
  try {
    return await Promise.race([work(controller.signal), stopped])
  } finally {
    clearTimeout(timer)
    outer?.removeEventListener('abort', abort)
  }
}

/** `fetch failed` says nothing. The reason, for example `ECONNREFUSED`, is in the cause of its cause. */
function innermostText(error: unknown): string {
  let last = error
  while (last instanceof Error && last.cause) last = last.cause
  const { code, message } = (last ?? {}) as { code?: unknown; message?: unknown }
  const isNew = typeof code === 'string' && !String(message).includes(code)
  return [isNew && code, message].filter(Boolean).join(' ')
}

function targetOf({ method, url }: Request): string {
  return `${method} ${url.split('?')[0]}`
}

/** The generated functions pass their `client` on to `new Request`, where Deno expects a client of its own. */
function withoutClientOption(client: Client): Client {
  const strip = <Send extends (options: never) => unknown>(send: Send) =>
    (({ client: _client, ...options }: { client?: unknown }) => send(options as never)) as unknown as Send
  return {
    ...client,
    get: strip(client.get),
    post: strip(client.post),
    put: strip(client.put),
    patch: strip(client.patch),
    delete: strip(client.delete),
    sse: { ...client.sse, get: strip(client.sse.get) },
  }
}

/** The API key and the order must not go to another host, and the API never redirects. */
function refuseRedirect(response: Response): void {
  const { status, type, redirected } = response
  if (type !== 'opaqueredirect' && !redirected && (status < 300 || status > 399)) return
  const message = 'The answer was a redirect, and the SDK does not follow it. Check baseUrl and your proxy'
  throw new APIError(response, {}, 'REDIRECTED', message)
}

function assertConfirmed(answer: object, idField: string, response: Response, progress: Progress): void {
  const { ok, status, [idField]: id } = answer as Record<string, unknown>
  if (status === 'dispatch_failed') throw errorForResponse(response, answer)
  if (ok === true && typeof id === 'string' && id) return
  progress.isUnclear = true
  const message = 'The API did not confirm the order. It may exist: do not order again with a new key'
  throw new APIError(response, answer, 'INVALID_RESPONSE', message)
}

/** The key you passed, or a new one when the option is left out. */
export function orderKey(options: OrderOptions): string {
  if (!('idempotencyKey' in options)) return crypto.randomUUID()
  if (typeof options.idempotencyKey === 'string' && options.idempotencyKey) return options.idempotencyKey
  throw new InvalidInputError(
    'INVALID_IDEMPOTENCY_KEY',
    'The option idempotencyKey is there but has no key in it. Pass your key, or leave the option out for a new order',
  )
}

/** Otherwise the header is refused later, by an error that repeats the whole key. */
function checkApiKey(apiKey: string | undefined): void {
  if (apiKey && !/^[\x21-\x7e]+$/.test(apiKey)) {
    throw new InvalidInputError(
      'INVALID_API_KEY',
      'The API key has a space, a line break or another character that no key has. Copy it again',
    )
  }
}

function checkBaseUrl(baseUrl = DEFAULT_BASE_URL): void {
  const url = URL.canParse(baseUrl) ? new URL(baseUrl) : undefined
  const isLocal = /^(localhost|127(\.\d+){3}|\[::1\])$/.test(url?.hostname ?? '')
  const isSafe = url?.protocol === 'https:' || (url?.protocol === 'http:' && isLocal)
  if (!isSafe || url?.username || url?.password) {
    throw new InvalidInputError(
      'INVALID_BASE_URL',
      'baseUrl must start with https://, without a user name. Only this computer may use http://',
    )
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
