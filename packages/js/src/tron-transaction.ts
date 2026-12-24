import { InvalidInputError, TronergyError } from './core/errors.js'
import { toUsdtUnits, USDT_CONTRACT, type UsdtTransfer } from './usdt.js'

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const TRANSFER_SELECTOR = 'a9059cbb'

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

/** 21 bytes as hex: `41` and the account. The 4 bytes of the checksum are cut off. */
function addressToHex(address: string): string {
  let value = 0n
  for (const character of address) {
    const digit = BASE58.indexOf(character)
    if (digit < 0) throw new InvalidInputError('INVALID_ADDRESS', `Not a TRON address: ${address}`)
    value = value * 58n + BigInt(digit)
  }
  return value.toString(16).padStart(50, '0').slice(0, 42)
}

async function sha256(hex: string): Promise<string> {
  const bytes = Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * You are about to sign this, so it must be the transfer you asked for: one contract call, with your sender, recipient
 * and amount, and an ID that belongs to it.
 */
export async function assertIsTransfer(transaction: TronTransaction, transfer: UsdtTransfer): Promise<void> {
  const sender = addressToHex(transfer.sender)
  const token = addressToHex(USDT_CONTRACT)
  const recipient = addressToHex(transfer.recipient).slice(2).padStart(64, '0')
  const amount = BigInt(toUsdtUnits(transfer.amount)).toString(16).padStart(64, '0')
  const data = `${TRANSFER_SELECTOR}${recipient}${amount}`
  const contracts = transaction.raw_data?.contract ?? []
  const call = contracts[0]?.parameter?.value ?? {}
  // The three fields of the call in protobuf, one after the other. An attached TRX amount would stand between them.
  const encoded = `0a15${sender}1215${token}2244${data}`
  const matches =
    contracts.length === 1 &&
    contracts[0].type === 'TriggerSmartContract' &&
    [sender, transfer.sender].includes(call.owner_address) &&
    [token, USDT_CONTRACT].includes(call.contract_address) &&
    call.data === data &&
    transaction.raw_data_hex.includes(encoded) &&
    transaction.txID === (await sha256(transaction.raw_data_hex))
  if (!matches) {
    throw new TronergyError(
      'TRANSACTION_MISMATCH',
      'The API returned a transaction that is not this transfer. Do not sign it',
    )
  }
}
