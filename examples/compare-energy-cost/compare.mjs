#!/usr/bin/env node
// Is renting TRON energy worth it for this payout? Read-only: no key, no address, no order.
//   node compare.mjs [cases.csv]          prices saved in prices.json
//   node compare.mjs [cases.csv] --live   prices of this moment
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const API = process.env.TRONERGY_API_URL ?? 'https://apiv2.tronergy.io/api'
const TRON_NODE = process.env.TRON_NODE_URL ?? 'https://api.trongrid.io'
const COLUMNS = ['case', 'last_order', 'missing_energy', 'extra_trx', 'other_provider_trx']
const SUN = 1_000_000

const here = (file) => fileURLToPath(new URL(file, import.meta.url))
const trx = (sun) => `${(sun / SUN).toFixed(3)} TRX`

function amount(text, column) {
  if (!/^\d+(\.\d{1,6})?$/.test(text)) throw new Error(`${column}: "${text}" is not an amount of TRX`)
  return Math.round(Number(text) * SUN)
}

export function readCases(csv) {
  const [head, ...lines] = csv.replace(/^\uFEFF/, '').trim().split(/\r?\n/)
  if (head !== COLUMNS.join(',')) throw new Error(`The first line must be: ${COLUMNS.join(',')}`)
  return lines.filter(Boolean).map((line, index) => {
    const values = line.split(',').map((value) => value.trim())
    if (values.length !== COLUMNS.length) throw new Error(`Line ${index + 2} needs ${COLUMNS.length} columns`)
    return Object.fromEntries(COLUMNS.map((column, position) => [column, values[position]]))
  })
}

/** `quote` is an answer of GET /relayer_tron/public/rate, `burnSun` is the network's price of one energy. */
export function decide(row, quote, burnSun) {
  if (row.last_order === 'unknown') return { answer: 'WAIT', why: 'the last order may have worked. Look it up before you order again' }
  if (row.last_order === 'delivered') return { answer: 'CHECK', why: 'energy arrived. Read the wallet again before you rent more' }
  if (!['none', 'rejected'].includes(row.last_order)) throw new Error(`last_order: "${row.last_order}" must be none, rejected, unknown or delivered`)
  if (!/^\d+$/.test(row.missing_energy)) throw new Error(`missing_energy: "${row.missing_energy}" is not a whole number`)
  const missing = Number(row.missing_energy)
  if (missing === 0) return { answer: 'SEND', why: 'the wallet has enough energy' }
  if (!quote) return { answer: 'NO PRICE', why: `no price for ${missing} energy` }
  const rent = Number(quote.priceSun) + amount(row.extra_trx, 'extra_trx')
  const burn = missing * burnSun
  const other = row.other_provider_trx === '' ? null : amount(row.other_provider_trx, 'other_provider_trx')
  const facts = { missing, billed: quote.billedEnergy, rent, burn, other, sunPerMissingEnergy: rent / missing }
  if (other !== null && other <= rent && other < burn) return { answer: 'OTHER PROVIDER', why: `it costs ${trx(rent - other)} less`, ...facts }
  if (burn <= rent) return { answer: 'BURN', why: `renting costs ${trx(rent - burn)} more`, ...facts }
  return { answer: 'RENT', why: `it saves ${trx(burn - rent)} against burning`, ...facts }
}

async function readJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) })
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  return response.json()
}

async function livePrices(amounts) {
  const { chainParameter } = await readJson(`${TRON_NODE}/wallet/getchainparameters`)
  const quotes = {}
  for (const energy of amounts) quotes[energy] = await readJson(`${API}/relayer_tron/public/rate?energy=${energy}`)
  return { readAt: new Date().toISOString(), burnSun: chainParameter.find(({ key }) => key === 'getEnergyFee').value, quotes }
}

async function main() {
  const args = process.argv.slice(2)
  const rows = readCases(readFileSync(args.find((arg) => !arg.startsWith('--')) ?? here('cases.csv'), 'utf8'))
  const amounts = [...new Set(rows.map((row) => row.missing_energy).filter((energy) => Number(energy) > 0))]
  const prices = args.includes('--live') ? await livePrices(amounts) : JSON.parse(readFileSync(here('prices.json'), 'utf8'))
  console.log(`Prices read at ${prices.readAt}. They change during the day.\n`)
  for (const row of rows) {
    const result = decide(row, prices.quotes[row.missing_energy], prices.burnSun)
    console.log(`${row.case}: ${result.answer}, ${result.why}`)
    if (!result.rent) continue
    const other = result.other === null ? '' : `, other provider ${trx(result.other)}`
    console.log(`  missing ${result.missing}, billed ${result.billed}, rent ${trx(result.rent)} (${result.sunPerMissingEnergy.toFixed(1)} sun for each missing energy), burn ${trx(result.burn)}${other}`)
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
