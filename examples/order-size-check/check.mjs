#!/usr/bin/env node
// Which energy order sizes does your present route cover, and where would another one help?
// Read-only: no key, no address, no order.
//   node check.mjs [route.json]          prices saved in prices.json
//   node check.mjs [route.json] --live   prices of this moment
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isMain } from '../../scripts/is-main.mjs'

const API = process.env.TRONERGY_API_URL || 'https://apiv2.tronergy.io/api'
const SUN = 1_000_000
export const SIZES = [5_000, 32_000, 40_500, 65_000, 131_000, 200_000, 1_500_000, 10_000_001]
const trx = (sun) => (sun / SUN).toFixed(3)

/** The energy your present route bills for a gap, or null when it cannot serve it. */
export function presentRoute(route, missing) {
  for (const field of ['min', 'max', 'step', 'sun_per_energy']) {
    if (!(route[field] > 0)) throw new Error(`route: ${field} must be a number above 0`)
  }
  const billed = Math.max(Math.ceil(missing / route.step) * route.step, route.min)
  return billed > route.max ? null : { billed, sun: Math.round(billed * route.sun_per_energy) }
}

const whole = (value) => (Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null)

/** `account` answers /relayer_tron/public/rate, `shop` answers /energy_shop/public/price. */
export function compare(route, missing, { account, shop }, burnSun) {
  if (!Number.isSafeInteger(missing) || missing <= 0) throw new Error(`missing energy: "${missing}" is not a whole number above 0`)
  const options = [{ name: 'burn', billed: 0, sun: missing * burnSun, needsAccount: false }]
  const present = presentRoute(route, missing)
  if (present) options.push({ name: 'present route', ...present, needsAccount: route.needs_account === true })
  if (account?.ok === true && account.billedEnergy >= missing && whole(account.priceSun)) {
    options.push({ name: 'Tronergy, prepaid account', billed: account.billedEnergy, sun: whole(account.priceSun), needsAccount: true })
  }
  // Each order without an account gets its own exact amount up to maxAmountSun. Compare with the highest one.
  if (shop?.ok === true && shop.energyAmount >= missing && whole(shop.maxAmountSun)) {
    options.push({ name: 'Tronergy, no account', billed: shop.energyAmount, sun: whole(shop.maxAmountSun), needsAccount: false })
  }
  // On an equal price the first option stays: burning, then your present route.
  const lowest = (list) => list.reduce((best, option) => (option.sun < best.sun ? option : best))
  const unread = [account?.unread && 'Tronergy, prepaid account', shop?.unread && 'Tronergy, no account'].filter(Boolean)
  return { missing, options, unread, withoutAccount: lowest(options.filter((option) => !option.needsAccount)), any: lowest(options) }
}

async function readJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) })
  if (response.status !== 422 && !response.ok) throw new Error(`${url} answered ${response.status}`)
  return response.json()
}

/** Asks a second time after a short wait. A price that still cannot be read is marked, so the other prices stay useful. */
async function readTwice(url, request, waitMs) {
  try {
    return await request(url)
  } catch {
    await new Promise((resolve) => setTimeout(resolve, waitMs))
  }
  return request(url).catch(() => ({ ok: false, unread: true }))
}

export async function livePrices(sizes, request = readJson, waitMs = 1_000) {
  const quotes = {}
  for (const size of sizes) {
    quotes[size] = {
      account: await readTwice(`${API}/relayer_tron/public/rate?energy=${size}`, request, waitMs),
      shop: await readTwice(`${API}/energy_shop/public/price?energyAmount=${size}`, request, waitMs),
    }
  }
  return { readAt: new Date().toISOString(), burnSun: 100, quotes }
}

async function main() {
  const args = process.argv.slice(2)
  const here = (file) => fileURLToPath(new URL(file, import.meta.url))
  const route = JSON.parse(readFileSync(args.find((arg) => !arg.startsWith('--')) ?? here('route.json'), 'utf8'))
  const prices = args.includes('--live') ? await livePrices(SIZES) : JSON.parse(readFileSync(here('prices.json'), 'utf8'))
  console.log(`Prices read at ${prices.readAt}. They change during the day.\n`)
  for (const size of SIZES) {
    const result = compare(route, size, prices.quotes[size], prices.burnSun)
    const partly = result.unread.length ? ', of the prices that could be read' : ''
    console.log(`Missing ${size}: lowest without an account: ${result.withoutAccount.name}. Lowest of all: ${result.any.name}${partly}`)
    for (const { name, billed, sun } of result.options) console.log(`  ${name}: ${billed ? `billed ${billed}, ` : ''}${trx(sun)} TRX`)
    for (const name of result.unread) console.log(`  ${name}: price missing`)
  }
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
