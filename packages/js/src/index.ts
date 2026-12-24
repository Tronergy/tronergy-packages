import { createClient, createConfig, type Client } from './generated/client/index.js'
import * as api from './generated/sdk.gen.js'
import type {
  ApiError,
  Balance,
  ConstructedTransaction,
  Estimate,
  EstimateRequest,
  ExecuteRequest,
  ExecuteResult,
  Operation,
  PriceFeed,
  PriceHistory,
  Rate,
} from './generated/types.gen.js'

export * from './generated/index.js'
export { api }
export { verifyWebhook } from './webhook.js'

export const USDT_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
export const FINAL_STATUSES: readonly string[] = ['completed', 'failed', 'voided', 'expired']

const VERSION = '1.0.2'
const DEFAULT_BASE_URL = 'https://apiv2.tronergy.io/api'
const LONGEST_TIMER_MS = 2 ** 31 - 1
const RENTAL_SECONDS = 3600
const ENERGY_EXISTING_HOLDER = 65_000
const ENERGY_NEW_HOLDER = 131_000
const MAX_RETRY_DELAY_MS = 60_000

export type SignedTransaction = Record<string, unknown>
export type SignTransaction = (transaction: any) => Promise<object> | object

export interface TronergyOptions {
  /** Needed for everything except prices. Keep it on your server. */
  apiKey?: string
  baseUrl?: string
  timeoutMs?: number
  /** How often a safe request is repeated after 429, 5xx or a network failure. */
  maxRetries?: number
  fetch?: typeof fetch
}

export interface UsdtTransfer {
  sender: string
  recipient: string
  /** USDT as a decimal string, for example `"12.5"`. */
  amount: string
}

export interface WaitOptions {
  timeoutMs?: number
  intervalMs?: number
}

/** `code` is the `error` field of the API, for example `INSUFFICIENT_BALANCE`. Match on it. */
export class TronergyError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 0,
    readonly body: Partial<ApiError> = {},
  ) {
    super(message)
    this.name = 'TronergyError'
  }
}

/** Turns `"12.5"` USDT into `"12500000"`, its smallest unit. */
export function toUsdtUnits(amount: string): string {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(amount)
  const units = match ? BigInt(match[1]!) * 1_000_000n + BigInt((match[2] ?? '').padEnd(6, '0')) : 0n
  if (units <= 0n) throw new TronergyError('INVALID_AMOUNT', `Not a positive USDT amount with at most 6 decimals: ${amount}`)
  return units.toString()
}

export class Tronergy {
  /** Pass this as `client` to any function in `api`, for the endpoints without a method here. */
  readonly client: Client
  private readonly hasKey: boolean

  constructor(options: TronergyOptions = {}) {
    this.hasKey = Boolean(options.apiKey)
    this.client = createClient(
      createConfig({
        baseUrl: options.baseUrl ?? DEFAULT_BASE_URL,
        auth: options.apiKey,
        headers: runsInNode() ? { 'user-agent': `tronergy-js/${VERSION}` } : {},
        fetch: retryingFetch(options.fetch ?? fetch, options.timeoutMs ?? 30_000, options.maxRetries ?? 2),
      }),
    )
  }

  /** Current price of `energy` units. No API key needed. */
  price(energy = ENERGY_EXISTING_HOLDER): Promise<Rate> {
    return unwrap(api.getRate({ client: this.client, query: { energy } }))
  }

  /** Current price of one gasless USDT transfer. No API key needed. */
  priceFeed(): Promise<PriceFeed> {
    return unwrap(api.getPriceFeed({ client: this.client }))
  }

  /** Hourly prices, at most 168 hours back. No API key needed. */
  priceHistory(hours = 48, energy = ENERGY_EXISTING_HOLDER): Promise<PriceHistory> {
    return unwrap(api.getPriceHistory({ client: this.client, query: { hours, energy } }))
  }

  /** Your prepaid balance in TRX. */
  async balance(): Promise<Balance> {
    this.requireKey()
    return unwrap(api.getBalance({ client: this.client }))
  }

  async estimate(request: Omit<EstimateRequest, 'chain'>): Promise<Estimate> {
    this.requireKey()
    return unwrap(api.estimateRelay({ client: this.client, body: { chain: 'tron', ...request } }))
  }

  /** Submits a relay. Spends real TRX. Save `idempotencyKey` before the call if you need to repeat it after a crash. */
  async execute(
    request: Omit<ExecuteRequest, 'chain' | 'idempotencyKey'> & { idempotencyKey?: string },
  ): Promise<ExecuteResult> {
    this.requireKey()
    const idempotencyKey = request.idempotencyKey ?? crypto.randomUUID()
    return unwrap(api.executeRelay({ client: this.client, body: { chain: 'tron', ...request, idempotencyKey } }))
  }

  /**
   * Energy one USDT transfer needs. Sending to an address that holds no USDT needs about twice as much.
   * Never returns less than the usual amount: an estimate leaves out energy the sender already has, and
   * another payout may use that energy first.
   */
  async usdtTransferEnergy(transfer: UsdtTransfer): Promise<number> {
    const { breakdown, simulation } = await this.estimate({
      mode: 'sponsored_broadcast',
      payload: {
        user_address: transfer.sender,
        contract_address: USDT_CONTRACT,
        function_selector: 'transfer(address,uint256)',
        parameter: usdtTransferParameters(transfer),
      },
    })
    if (simulation?.reverted) {
      throw new TronergyError('SIMULATION_REVERTED', `This transfer would fail on chain: ${simulation.reason ?? 'unknown reason'}`)
    }
    const estimated = Number(breakdown?.effectiveEnergyAmount ?? breakdown?.energyAmount ?? 0)
    return Math.max(estimated, breakdown?.recipientHasTokenBalance === true ? ENERGY_EXISTING_HOLDER : ENERGY_NEW_HOLDER)
  }

  /** Rents energy for `address` for 1 hour. Energy only, bandwidth is not covered. Spends real TRX. */
  rentEnergy(rental: { address: string; energy: number; idempotencyKey?: string; quoteId?: string }): Promise<ExecuteResult> {
    const { address, energy, ...rest } = rental
    return this.execute({
      ...rest,
      mode: 'delegate_energy',
      payload: { target_address: address, energy_amount: energy, duration_seconds: RENTAL_SECONDS },
    })
  }

  /** Builds an unsigned USDT transfer. It expires after about 5 minutes. */
  async buildUsdtTransfer(transfer: UsdtTransfer): Promise<ConstructedTransaction> {
    this.requireKey()
    return unwrap(
      api.constructTransaction({
        client: this.client,
        body: {
          chain: 'tron',
          mode: 'sponsored_broadcast',
          senderAddress: transfer.sender,
          contractAddress: USDT_CONTRACT,
          functionSelector: 'transfer(address,uint256)',
          parameter: usdtTransferParameters(transfer),
        },
      }),
    )
  }

  /** Relays a transaction your user signed. You pay its network cost. */
  relay(signedTransaction: object, options: { idempotencyKey?: string } = {}): Promise<ExecuteResult> {
    return this.execute({ ...options, mode: 'sponsored_broadcast', payload: { signed_tx: signedTransaction } })
  }

  /**
   * Builds a USDT transfer, has `sign` sign it on your side, and relays it. The sender needs no TRX.
   * Your private key never leaves your code.
   */
  async sendUsdt(transfer: UsdtTransfer & { sign: SignTransaction; idempotencyKey?: string }): Promise<ExecuteResult> {
    const built = await this.buildUsdtTransfer(transfer)
    const unsigned = built.unsignedTxs[0]?.tx
    if (!unsigned) throw new TronergyError('NO_TRANSACTION', 'The API returned no transaction to sign')
    return this.relay(await transfer.sign(unsigned), { idempotencyKey: transfer.idempotencyKey })
  }

  async operation(id: string): Promise<Operation> {
    this.requireKey()
    return (await unwrap(api.getOperation({ client: this.client, path: { id } }))).operation
  }

  /** Reads the operation until it is final and returns it. Check `status`: it can be `failed`. */
  async waitForOperation(id: string, { timeoutMs = 120_000, intervalMs = 2_000 }: WaitOptions = {}): Promise<Operation> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const operation = await this.operation(id)
      if (FINAL_STATUSES.includes(operation.status)) return operation
      if (Date.now() + intervalMs > deadline) {
        throw new TronergyError('WAIT_TIMEOUT', `Operation ${id} is still ${operation.status} after ${timeoutMs} ms`)
      }
      await sleep(intervalMs)
    }
  }

  private requireKey(): void {
    if (!this.hasKey) {
      throw new TronergyError('MISSING_API_KEY', 'This call needs an API key. Create one at https://dash.tronergy.io')
    }
  }
}

/** Browsers must not send a custom user agent: it would fail the CORS check of the price endpoints. */
function runsInNode(): boolean {
  return 'process' in globalThis && !('document' in globalThis)
}

function usdtTransferParameters({ recipient, amount }: UsdtTransfer) {
  return [
    { type: 'address', value: recipient },
    { type: 'uint256', value: toUsdtUnits(amount) },
  ]
}

async function unwrap<Data>(
  call: Promise<{ data?: Data; error?: unknown; response?: Response }>,
): Promise<NonNullable<Data>> {
  const { data, error, response } = await call
  if (response?.ok && data) return data
  if (error instanceof TronergyError) throw error
  if (!response) {
    throw new TronergyError('NETWORK_ERROR', error instanceof Error ? error.message : 'The API could not be reached')
  }
  const body = (error && typeof error === 'object' ? error : {}) as Partial<ApiError>
  const code = body.error ?? `HTTP_${response.status}`
  throw new TronergyError(code, body.message ?? code, response.status, body)
}

/** Requests that change nothing twice: reads, quotes, and submits that carry an idempotency key. */
function isRepeatable(request: Request): boolean {
  return request.method === 'GET' || /\/portal\/(estimate|construct-tx|execute|batch)$/.test(new URL(request.url).pathname)
}

function retryingFetch(send: typeof fetch, timeoutMs: number, maxRetries: number): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init)
    const streaming = new URL(request.url).pathname.endsWith('/portal/stream')
    for (let attempt = 0; ; attempt += 1) {
      const lastAttempt = attempt >= maxRetries || streaming
      try {
        const response = await sendWithin(send, request.clone(), request.signal, streaming ? undefined : timeoutMs)
        if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
          throw new TronergyError('REDIRECTED', 'The answer was a redirect, and the SDK does not follow it. Check baseUrl', response.status)
        }
        const retry = response.status === 429 || (response.status >= 500 && isRepeatable(request))
        if (!retry || lastAttempt) return response
        await response.body?.cancel()
        await sleep(retryDelayMs(response, attempt))
      } catch (error) {
        if (error instanceof TronergyError || lastAttempt || request.signal.aborted || !isRepeatable(request)) throw error
        await sleep(retryDelayMs(undefined, attempt))
      }
    }
  }
}

/**
 * A `Request` made with a signal forgets it when the garbage collector runs, an own `fetch` may take only its first
 * argument, and Node 20 can lose `AbortSignal.timeout`. So the signal is in both places, the timer is our own, and the
 * race ends the call in any case. Without `timeoutMs` the answer is a stream, and its body is not read here.
 */
async function sendWithin(send: typeof fetch, request: Request, outer: AbortSignal, timeoutMs?: number): Promise<Response> {
  outer.throwIfAborted()
  const controller = new AbortController()
  let stop = (_reason: unknown) => {}
  const stopped = new Promise<never>((_, reject) => {
    stop = (reason) => {
      reject(reason)
      controller.abort(reason)
    }
  })
  stopped.catch(() => {}) // An own `fetch` can throw at once. Then nobody listens, and Node would end the program.
  outer.addEventListener('abort', () => stop(outer.reason), { once: true })
  const timeUp = () => stop(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
  const timer = timeoutMs === undefined ? undefined : setTimeout(timeUp, Math.min(timeoutMs, LONGEST_TIMER_MS))
  const limits = { signal: controller.signal, redirect: 'manual' } as const
  try {
    const response = await Promise.race([send(new Request(request, limits), limits), stopped])
    const isRedirect = response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)
    if (timeoutMs === undefined || isRedirect) return response
    const text = await Promise.race([response.text(), stopped])
    return new Response(text || null, { status: response.status, statusText: response.statusText, headers: response.headers })
  } finally {
    clearTimeout(timer)
  }
}

function retryDelayMs(response: Response | undefined, attempt: number): number {
  const seconds = Number(response?.headers.get('retry-after') ?? Number.NaN)
  return Math.min(Number.isFinite(seconds) ? seconds * 1000 : 500 * 2 ** attempt, MAX_RETRY_DELAY_MS)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
