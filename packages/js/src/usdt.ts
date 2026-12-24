import { InvalidInputError } from './core/errors.js'

export const USDT_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
export const USDT_TRANSFER = 'transfer(address,uint256)'
/** Energy of one USDT transfer to an address that holds USDT. */
export const ENERGY_TO_USDT_HOLDER = 65_000
/** Energy of one USDT transfer to an address that holds no USDT. */
export const ENERGY_TO_NEW_HOLDER = 131_000

export interface UsdtTransfer {
  sender: string
  recipient: string
  /** USDT as a decimal string, for example `"12.5"`. */
  amount: string
}

/** Turns `"12.5"` USDT into `"12500000"`, its smallest unit. */
export function toUsdtUnits(amount: string): string {
  const [, whole, fraction = ''] = /^(\d+)(?:\.(\d{1,6}))?$/.exec(amount) ?? []
  const units = whole === undefined ? 0n : BigInt(whole + fraction.padEnd(6, '0'))
  if (units <= 0n) {
    throw new InvalidInputError('INVALID_AMOUNT', `Not a positive USDT amount with at most 6 decimals: ${amount}`)
  }
  return units.toString()
}

export function usdtTransferParameters({ recipient, amount }: UsdtTransfer) {
  return [
    { type: 'address', value: recipient },
    { type: 'uint256', value: toUsdtUnits(amount) },
  ]
}
