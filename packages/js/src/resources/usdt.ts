import type { ApiPromise } from '../core/api-promise.js'
import { RequestAbortedError, SimulationRevertedError, TronergyError } from '../core/errors.js'
import type { OrderOptions, RequestOptions } from '../core/transport.js'
import type { ExecuteResult } from '../generated/types.gen.js'
import { assertIsTransfer, type SignTransaction, type TronTransaction } from '../tron-transaction.js'
import {
  ENERGY_TO_NEW_HOLDER,
  ENERGY_TO_USDT_HOLDER,
  USDT_CONTRACT,
  USDT_TRANSFER,
  type UsdtTransfer,
  usdtTransferParameters,
} from '../usdt.js'
import type { Relays } from './relays.js'

export class Usdt {
  readonly #relays: Relays

  constructor(relays: Relays) {
    this.#relays = relays
  }

  /**
   * Energy one USDT transfer needs. Free. Throws `SimulationRevertedError` when the transfer would fail on chain.
   * Never less than 65,000, or 131,000 when the recipient holds no USDT: an estimate leaves out energy the sender
   * already has, and another payout may use that energy first.
   */
  async requiredEnergy(transfer: UsdtTransfer, options: RequestOptions = {}): Promise<number> {
    const { breakdown, simulation } = await this.#relays.estimate(
      {
        mode: 'sponsored_broadcast',
        payload: {
          user_address: transfer.sender,
          contract_address: USDT_CONTRACT,
          function_selector: USDT_TRANSFER,
          parameter: usdtTransferParameters(transfer),
        },
      },
      options,
    )
    if (simulation?.reverted) throw new SimulationRevertedError(simulation.reason ?? 'unknown reason')
    const estimated = Number(breakdown?.effectiveEnergyAmount ?? breakdown?.energyAmount) || 0
    const usual = breakdown?.recipientHasTokenBalance === true ? ENERGY_TO_USDT_HOLDER : ENERGY_TO_NEW_HOLDER
    return Math.max(estimated, usual)
  }

  /** Builds the unsigned transfer and checks that it is the one you asked for. Free. Expires after about 5 minutes. */
  async build(transfer: UsdtTransfer, options: RequestOptions = {}): Promise<TronTransaction> {
    const { unsignedTxs } = await this.#relays.build(
      {
        mode: 'sponsored_broadcast',
        senderAddress: transfer.sender,
        contractAddress: USDT_CONTRACT,
        functionSelector: USDT_TRANSFER,
        parameter: usdtTransferParameters(transfer),
      },
      options,
    )
    const transaction = unsignedTxs[0]?.tx as TronTransaction | undefined
    if (!transaction) throw new TronergyError('NO_TRANSACTION', 'The API returned no transaction to sign')
    await assertIsTransfer(transaction, transfer)
    return transaction
  }

  /** Relays a transaction your user signed. You pay its network cost in real TRX, and it moves real USDT. */
  submit(signedTransaction: object, options: OrderOptions = {}): ApiPromise<ExecuteResult> {
    return this.#relays.submit({ mode: 'sponsored_broadcast', payload: { signed_tx: signedTransaction } }, options)
  }

  /**
   * Builds a transfer, lets `sign` sign it on your side, and relays it. The sender needs no TRX.
   * The private key never leaves your code: only the signed transaction is sent.
   */
  async send(
    { sign, ...transfer }: UsdtTransfer & { sign: SignTransaction },
    options: OrderOptions = {},
  ): Promise<ExecuteResult> {
    const { idempotencyKey, ...requestOptions } = options
    const signed = await sign(await this.build(transfer, requestOptions))
    if (options.signal?.aborted) throw new RequestAbortedError(options.signal.reason)
    return this.submit(signed, options)
  }
}
