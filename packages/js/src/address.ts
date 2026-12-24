import { ApiPromise } from './core/api-promise.js'
import { InvalidInputError } from './core/errors.js'

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const ADDRESS = /^T[1-9A-HJ-NP-Za-km-z]{33}$/
const CHECKSUM_LENGTH = 8

export async function sha256(hex: string): Promise<string> {
  const bytes = Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** 21 bytes as hex: `41` and the account. Throws when the checksum is wrong, which catches typing errors. */
export async function addressToHex(address: string): Promise<string> {
  if (typeof address === 'string' && ADDRESS.test(address)) {
    let value = 0n
    for (const character of address) value = value * 58n + BigInt(BASE58.indexOf(character))
    const decoded = value.toString(16).padStart(50, '0')
    const account = decoded.slice(0, -CHECKSUM_LENGTH)
    const checksum = (await sha256(await sha256(account))).slice(0, CHECKSUM_LENGTH)
    if (account.startsWith('41') && decoded.endsWith(checksum)) return account
  }
  throw new InvalidInputError('INVALID_ADDRESS', `Not a TRON address, or it has a typing error: ${address}`)
}

export function withCheckedAddress<Data>(address: string, send: () => ApiPromise<Data>): ApiPromise<Data> {
  return new ApiPromise(addressToHex(address).then(() => send().withResponse()))
}
