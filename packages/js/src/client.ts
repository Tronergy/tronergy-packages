import { Transport, type TronergyOptions } from './core/transport.js'
import { Balance } from './resources/balance.js'
import { Batches } from './resources/batches.js'
import { Checkout } from './resources/checkout.js'
import { Energy } from './resources/energy.js'
import { Keys } from './resources/keys.js'
import { Operations } from './resources/operations.js'
import { Prices } from './resources/prices.js'
import { Relays } from './resources/relays.js'
import { Usdt } from './resources/usdt.js'
import { Webhooks } from './resources/webhooks.js'

/** The Tronergy API. Everything runs on TRON mainnet with real funds. */
export class Tronergy {
  /** Live prices, free and without a key. */
  readonly prices: Prices
  /** Rent energy for an address. */
  readonly energy: Energy
  /** Send USDT from wallets that hold no TRX. */
  readonly usdt: Usdt
  /** Follow what you ordered. */
  readonly operations: Operations
  /** Order many relays at once. */
  readonly batches: Batches
  /** Every relay mode, close to the API. */
  readonly relays: Relays
  /** Your prepaid TRX balance. */
  readonly balance: Balance
  readonly webhooks: Webhooks
  readonly keys: Keys
  /** Beta. Buy energy without an account. */
  readonly checkout: Checkout

  constructor(options: TronergyOptions = {}) {
    const transport = new Transport(options)
    this.prices = new Prices(transport)
    this.relays = new Relays(transport)
    this.energy = new Energy(this.relays)
    this.usdt = new Usdt(this.relays)
    this.operations = new Operations(transport)
    this.batches = new Batches(transport)
    this.balance = new Balance(transport)
    this.webhooks = new Webhooks(transport)
    this.keys = new Keys(transport)
    this.checkout = new Checkout(transport)
  }
}
