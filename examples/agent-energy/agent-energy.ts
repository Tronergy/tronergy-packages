import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { buyEnergy, type Order, type Purchase, type SignedTx } from './keyless-energy.ts'

const QUOTE_URL = 'https://apiv2.tronergy.io/api/energy_shop/public/quote'
const DAY_MS = 24 * 60 * 60 * 1000
const REUSE_ORDER_MS = 12 * 60 * 1000 // an order can be paid for 15 minutes

// Trying again does not help with these answers of the API.
const REFUSED_FOR_GOOD: Record<string, string> = {
  ENERGY_AMOUNT_BELOW_MINIMUM: 'This is less energy than one order can have. Nothing was paid.',
  ENERGY_AMOUNT_ABOVE_MAXIMUM: 'This is more energy than one order can have. Nothing was paid.',
  RECIPIENT_NOT_ALLOWED: 'This address cannot get energy. Nothing was paid.',
}

// 1 TRX is 1_000_000 sun.
export type Limits = {
  recipients: string[] // the only addresses that may get energy
  maxEnergy: number // for one order
  maxOrderSun: number // for one order
  maxDaySun: number // for all payments of the last 24 hours together
  payTo?: string // pay only to this address. Without it, the code trusts the address in the answer of the API
}

export type Signer = {
  check?(amountSun: number): Promise<void> // throws if the wallet cannot pay this. Runs before the order and before sign
  sign(order: Order): Promise<SignedTx> // amountSun to payTo, must expire before expiresAt. Must not broadcast
  broadcast(tx: SignedTx): Promise<unknown> // throws if the node refused it
}

export type Request = {
  id: string // your name for this purchase. The same id never pays twice
  recipient: string
  energyAmount: number
}

export type Result = {
  signed: boolean // true: a payment was signed and counts towards the limit of the day
  order: Order
  broadcastError?: string // why the node did not take the payment, or gave no answer. The payment still counts
}

type Row = { id: string; created_at: number; signed_at: number | null; purchase: string; last_order: string | null }

// Only errors of this class have a text that is safe for the model.
export class EnergyError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(`${code}: ${message}`)
    this.code = code
  }
}
export const refuse = (code: string, message: string) => new EnergyError(code, message)

// Run it once. A file that is missing later is an error, because the money spent before would be forgotten.
export function createState(file: string): void {
  if (existsSync(file)) throw refuse('STATE_EXISTS', `${file} is already there.`)
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE purchases (
    id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, signed_at INTEGER, amount_sun INTEGER,
    purchase TEXT NOT NULL, last_order TEXT,
    CHECK ((signed_at IS NULL) = (amount_sun IS NULL))
  ) STRICT`)
  db.close()
}

// The lock stays until close() or until the process ends, so a crash cannot leave it behind.
function openState(file: string): DatabaseSync {
  if (!existsSync(file)) throw refuse('STATE_UNREADABLE', `${file} is missing. Nothing was paid.`)
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA locking_mode = EXCLUSIVE; PRAGMA synchronous = FULL; BEGIN EXCLUSIVE; COMMIT')
    db.prepare('SELECT amount_sun FROM purchases').all()
    return db
  } catch (error) {
    db.close()
    if ((error as { errcode?: number }).errcode === 5) throw refuse('BUSY', 'Another purchase is running. Try again later.')
    throw refuse('STATE_UNREADABLE', `${file} cannot be read. Nothing was paid.`)
  }
}

export function createEnergyBuyer({ limits, file, signer }: { limits: Limits; file: string; signer: Signer }) {
  const { recipients, maxEnergy, maxOrderSun, maxDaySun, payTo } = structuredClone(limits)
  const areNumbers = [maxEnergy, maxOrderSun, maxDaySun].every((value) => Number.isSafeInteger(value) && value > 0)
  if (!Array.isArray(recipients) || !areNumbers) throw refuse('BAD_LIMITS', 'Give recipients, and whole numbers above 0.')

  function checkAmount(db: DatabaseSync, amount: number): void {
    if (!Number.isSafeInteger(amount) || amount <= 0) throw refuse('NO_PRICE', 'There is no usable price. Nothing was paid.')
    if (amount > maxOrderSun) throw refuse('LIMIT_ORDER', `It can cost ${amount} sun, the limit is ${maxOrderSun}. Nothing was paid.`)
    const spent = db.prepare('SELECT coalesce(sum(amount_sun), 0) AS sun FROM purchases WHERE signed_at > ?').get(Date.now() - DAY_MS)
    if (Number(spent?.sun) + amount > maxDaySun) {
      throw refuse('LIMIT_DAY', `${spent?.sun} sun were spent in 24 hours, and ${amount} more is above ${maxDaySun}. Nothing was paid.`)
    }
  }

  // Creates and pays the order, or goes on with it.
  async function follow(db: DatabaseSync, { id, purchase }: Row): Promise<Result> {
    let amountSun: number | null = null
    let broadcastError: string | undefined
    const order = await buyEnergy({ ...JSON.parse(purchase), maxSun: String(maxOrderSun) }, {
      // Runs again with the signed payment, before the broadcast. From then on the payment counts as spent.
      async save(changed) {
        db.prepare('UPDATE purchases SET purchase = ?, amount_sun = ?, signed_at = ? WHERE id = ?')
          .run(JSON.stringify(changed), amountSun, amountSun && Date.now(), id)
      },
      confirm: async () => true, // the limits are in sign, the last step before the payment
      async sign(order) {
        checkAmount(db, Number(order.amountSun))
        if (payTo && order.payTo !== payTo) throw refuse('PAY_TO_CHANGED', 'The order asks to pay another address. Nothing was paid.')
        await signer.check?.(Number(order.amountSun))
        const tx = await signer.sign(order)
        if (!/^[0-9a-f]{64}$/i.test(tx?.txID)) throw refuse('NOT_SIGNED', 'The signer gave no transaction. Nothing was paid.')
        amountSun = Number(order.amountSun)
        return tx
      },
      async broadcast(tx) {
        await signer.broadcast(tx).catch((error) => {
          broadcastError = /^[A-Z_]{1,60}$/.test(error?.code) ? error.code : 'NO_ANSWER'
        })
      },
    })
    db.prepare('UPDATE purchases SET last_order = ? WHERE id = ?').run(JSON.stringify(order), id)
    const signed = db.prepare('SELECT signed_at FROM purchases WHERE id = ?').get(id)?.signed_at !== null
    return { signed, order, ...(broadcastError && order.state !== 'delivered' && { broadcastError }) }
  }

  async function run(db: DatabaseSync, { id, recipient, energyAmount }: Request): Promise<Result> {
    const find = () => db.prepare('SELECT * FROM purchases WHERE id = ?').get(id) as Row | undefined
    const finalOrder = ({ last_order }: Row): Order | undefined => {
      const order = last_order ? (JSON.parse(last_order) as Order) : undefined
      return order?.final ? order : undefined
    }

    if (typeof id !== 'string' || !id) throw refuse('BAD_REQUEST', 'Give an id. Nothing was paid.')
    const known = find()
    if (known) {
      const before = JSON.parse(known.purchase) as Purchase
      if (before.recipient !== recipient || before.energyAmount !== energyAmount) {
        throw refuse('ID_REUSED', 'This id belongs to another purchase. Use a new id for a new purchase.')
      }
      const order = finalOrder(known)
      if (known.signed_at) return order ? { signed: true, order } : follow(db, known)
    }

    if (!recipients.includes(recipient)) throw refuse('LIMIT_RECIPIENT', 'This address is not on the list. Nothing was paid.')
    if (!Number.isSafeInteger(energyAmount) || energyAmount <= 0 || energyAmount > maxEnergy) {
      throw refuse('LIMIT_ENERGY', `One order can have ${maxEnergy} energy at most. Nothing was paid.`)
    }

    const signed = db.prepare('SELECT * FROM purchases WHERE signed_at IS NOT NULL').all() as Row[]
    for (const row of signed.filter((row) => !finalOrder(row))) {
      const { order } = await follow(db, row)
      if (order.final || order.refund?.status === 'too_small') continue
      if (order.state === 'refund_owed') throw refuse('REFUND_OPEN', `The TRX of purchase ${row.id} is not back yet. No new purchase before that.`)
      throw refuse('UNFINISHED', `Purchase ${row.id} has no result yet. Ask for it again with its own id.`)
    }

    // An unpaid order takes one of 3 places, so check the price for this address first. It includes the activation of a new address.
    const quote = await fetch(QUOTE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ recipient, energyAmount }),
      signal: AbortSignal.timeout(10_000),
    })
      .then((response) => response.json())
      .catch(() => undefined)
    if (Object.hasOwn(REFUSED_FOR_GOOD, String(quote?.error))) throw refuse(quote.error, REFUSED_FOR_GOOD[quote.error])
    // An order is rounded up to 0.01 TRX, and up to 0.05 TRX is added so that its amount is unique.
    const highestSun = Math.ceil(Math.round(Number(quote?.amountTrx) * 1_000_000) / 10_000) * 10_000 + 49_999
    checkAmount(db, Number(quote?.amountTrx) > 0 ? highestSun : Number.NaN)
    await signer.check?.(highestSun)

    if (!known || Date.now() - known.created_at > REUSE_ORDER_MS) {
      const purchase: Purchase = { key: randomUUID(), recipient, energyAmount, maxSun: String(maxOrderSun) }
      db.prepare('INSERT OR REPLACE INTO purchases (id, created_at, purchase) VALUES (?, ?, ?)').run(id, Date.now(), JSON.stringify(purchase))
    }
    return follow(db, find() as Row)
  }

  // Call it again with the same id after an error, a restart or an order that is not final.
  return async function buy(request: Request): Promise<Result> {
    const db = openState(file)
    try {
      return await run(db, request)
    } finally {
      db.close()
    }
  }
}
