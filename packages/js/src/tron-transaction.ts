import { addressToHex, sha256 } from './address.js'
import { TronergyError } from './core/errors.js'
import { toUsdtUnits, USDT_CONTRACT, type UsdtTransfer } from './usdt.js'

const TRANSFER_SELECTOR = 'a9059cbb'
const TYPE_URL = 'type.googleapis.com/protocol.TriggerSmartContract'
/** The API never asks for more than 100 TRX. */
const MAX_FEE_LIMIT_SUN = 100_000_000
/** The API builds transactions that live 5 minutes. The rest is for a clock that is not exact. */
const MAX_LIFETIME_MS = 900_000

/** An unsigned transaction in the format of TronWeb. */
export interface TronTransaction {
  visible: boolean
  txID: string
  // biome-ignore lint/suspicious/noExplicitAny: TronWeb types this with its own enums, and no other type fits its `sign`
  raw_data: any
  raw_data_hex: string
}

/** Signs on your side and returns the transaction with its `signature`. */
export type SignTransaction = (transaction: TronTransaction) => Promise<object> | object

/**
 * You are about to sign this, so it must be the transfer you asked for and nothing else. The API chooses only the
 * block reference, the two times and the fee limit. With these the whole transaction is built here again, and every
 * byte must be the same. So a memo, a second call, attached TRX or anything unknown is refused.
 *
 * A transaction from the future is refused as well: it could be sent long after you gave up on it. A clock that is
 * behind looks the same, so that gets an error of its own.
 */
export async function checkedTransfer(received: unknown, transfer: UsdtTransfer): Promise<TronTransaction> {
  const { raw_data: rawData, raw_data_hex: hex, txID } = (received ?? {}) as Partial<TronTransaction>
  const { ref_block_bytes, ref_block_hash, expiration, timestamp, fee_limit } = rawData ?? {}
  const isPlausible =
    isHex(ref_block_bytes, 4) &&
    isHex(ref_block_hash, 16) &&
    isPositive(timestamp) &&
    isPositive(expiration) &&
    expiration - timestamp <= MAX_LIFETIME_MS &&
    isPositive(fee_limit) &&
    fee_limit <= MAX_FEE_LIMIT_SUN
  if (isPlausible) {
    const value = {
      owner_address: await addressToHex(transfer.sender),
      contract_address: await addressToHex(USDT_CONTRACT),
      data: await transferCall(transfer),
    }
    const expected = {
      ref_block_bytes,
      ref_block_hash,
      expiration,
      contract: [{ parameter: { value, type_url: TYPE_URL }, type: 'TriggerSmartContract' }],
      timestamp,
      fee_limit,
    }
    const call = bytes(1, value.owner_address) + bytes(2, value.contract_address) + bytes(4, value.data)
    const parameter = bytes(1, textToHex(TYPE_URL)) + bytes(2, call)
    // The field numbers of `Transaction.raw` in the TRON protocol, in the order every encoder writes them.
    const encoded =
      bytes(1, ref_block_bytes) +
      bytes(4, ref_block_hash) +
      number(8, expiration) +
      bytes(11, number(1, 31) + bytes(2, parameter)) +
      number(14, timestamp) +
      number(18, fee_limit)
    if (hex === encoded && txID === (await sha256(encoded)) && isSame(rawData, expected)) {
      if (expiration > Date.now() + MAX_LIFETIME_MS) {
        throw new TronergyError(
          'CLOCK_MISMATCH',
          'This is the transfer you asked for, but its times are in the future. The clock of this computer is probably ' +
            'more than 10 minutes behind. Set it and build the transfer again. If the clock is right, do not sign',
        )
      }
      return { visible: false, txID, raw_data: rawData, raw_data_hex: hex }
    }
  }
  throw new TronergyError(
    'TRANSACTION_MISMATCH',
    'The API returned a transaction that is not exactly this transfer. Do not sign it',
  )
}

async function transferCall({ recipient, amount }: UsdtTransfer): Promise<string> {
  const account = (await addressToHex(recipient)).slice(2)
  return TRANSFER_SELECTOR + account.padStart(64, '0') + BigInt(toUsdtUnits(amount)).toString(16).padStart(64, '0')
}

const isHex = (value: unknown, length: number): value is string =>
  typeof value === 'string' && value.length === length && /^[0-9a-f]+$/.test(value)
const isPositive = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0

const textToHex = (text: string) =>
  Array.from(new TextEncoder().encode(text), (byte) => byte.toString(16).padStart(2, '0')).join('')

function varint(value: number): string {
  const [low, rest] = [value % 128, Math.floor(value / 128)]
  return (rest > 0 ? low + 128 : low).toString(16).padStart(2, '0') + (rest > 0 ? varint(rest) : '')
}
const number = (field: number, value: number) => varint(field * 8) + varint(value)
const bytes = (field: number, hex: string) => varint(field * 8 + 2) + varint(hex.length / 2) + hex

function isSame(left: unknown, right: unknown): boolean {
  if (typeof left !== 'object' || typeof right !== 'object' || !left || !right) return left === right
  const [leftEntries, rightKeys] = [Object.entries(left), Object.keys(right)]
  return (
    Array.isArray(left) === Array.isArray(right) &&
    leftEntries.length === rightKeys.length &&
    leftEntries.every(([key, value]) => Object.hasOwn(right, key) && isSame(value, right[key as keyof typeof right]))
  )
}
