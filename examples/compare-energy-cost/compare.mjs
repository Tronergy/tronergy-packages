#!/usr/bin/env node
// Is renting TRON energy worth it for this payout? Read-only: no key, no address, no order.
//   node compare.mjs [cases.csv]          prices saved in prices.json
//   node compare.mjs [cases.csv] --live   prices of this moment
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isMain } from '../../scripts/is-main.mjs'
import { decide, livePrices, readCases, trx } from './decide.mjs'

export { decide, livePrices, readCases }

const here = (file) => fileURLToPath(new URL(file, import.meta.url))

async function main() {
  const args = process.argv.slice(2)
  const rows = readCases(readFileSync(args.find((arg) => !arg.startsWith('--')) ?? here('cases.csv'), 'utf8'))
  const prices = args.includes('--live') ? await livePrices(rows) : JSON.parse(readFileSync(here('prices.json'), 'utf8'))
  console.log(`Prices read at ${prices.readAt}. They change during the day.\n`)
  for (const row of rows) {
    const result = decide(row, prices.quotes[row.missing_energy], prices.burnSun)
    console.log(`${row.case}: ${result.answer}, ${result.why}`)
    if (!result.rent) continue
    const other = result.other === null ? '' : `, other provider ${trx(result.other)}`
    console.log(`  missing ${result.missing}, billed ${result.billed}, rent ${trx(result.rent)} (${result.sunPerMissingEnergy.toFixed(1)} sun for each missing energy), burn ${trx(result.burn)}${other}`)
  }
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
