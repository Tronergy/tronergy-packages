import type { ApiPromise } from '../core/api-promise.js'
import { type PagePromise, readPages } from '../core/page.js'
import type { RequestOptions, Transport } from '../core/transport.js'
import * as api from '../generated/sdk.gen.js'
import type {
  BalanceAccount,
  BalanceAlertConfig,
  BalanceStats,
  BalanceTransaction,
  DepositPayment,
  GetUsageData,
  ListTransactionsData,
  Balance as PrepaidBalance,
  TransactionList,
  Usage,
} from '../generated/types.gen.js'

const READ = { repeatable: true }

export type ListTransactionsParams = NonNullable<ListTransactionsData['query']>
export type UsageParams = NonNullable<GetUsageData['query']>

/** Your prepaid TRX balance. */
export class Balance {
  readonly #transport: Transport

  constructor(transport: Transport) {
    this.#transport = transport
  }

  /** Amounts in TRX. `available` is what you can spend now. */
  get(options: RequestOptions = {}): ApiPromise<PrepaidBalance> {
    return this.#transport.call(READ, options, api.getBalance)
  }

  /** Your personal address for deposits. Send TRX to it to top up. It does not change. */
  depositAddress(options: RequestOptions = {}): ApiPromise<DepositPayment> {
    return this.#transport.call(
      READ,
      options,
      (call) => api.getDepositAddress({ ...call, query: { chain: 'tron' } }),
      ({ payment }) => payment,
    )
  }

  /** Amounts in sun. 1 TRX is 1,000,000 sun. */
  accounts(options: RequestOptions = {}): ApiPromise<BalanceAccount[]> {
    return this.#transport.call(READ, options, api.listBalances, ({ accounts }) => accounts)
  }

  /** Totals in sun. */
  stats(options: RequestOptions = {}): ApiPromise<BalanceStats> {
    return this.#transport.call(READ, options, api.getBalanceStats)
  }

  /** Deposits, charges and refunds, newest first, in sun. `page.body.incoming` holds deposits not credited yet. */
  transactions(
    params: ListTransactionsParams = {},
    options: RequestOptions = {},
  ): PagePromise<BalanceTransaction, TransactionList> {
    return readPages(
      params,
      (page = params.page) =>
        this.#transport.call(READ, options, (call) => api.listTransactions({ ...call, query: { ...params, page } })),
      ({ items }) => items,
    )
  }

  /** What you spent in a period, in sun. */
  usage(params: UsageParams = {}, options: RequestOptions = {}): ApiPromise<Usage> {
    return this.#transport.call(READ, options, (call) => api.getUsage({ ...call, query: params }))
  }

  /** Low balance and budget alerts of one account from `accounts`. Change them in the dashboard. */
  alerts(accountId: string, options: RequestOptions = {}): ApiPromise<BalanceAlertConfig> {
    return this.#transport.call(
      READ,
      options,
      (call) => api.getBalanceAlerts({ ...call, path: { id: accountId } }),
      ({ config }) => config,
    )
  }
}
