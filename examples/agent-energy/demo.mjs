// Shows the agent buyer on a stand-in for the API. No TRX, no key, no wallet: nothing here can reach the live API or TRON.
//   node examples/agent-energy/demo.mjs
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startMockApi } from '../../tests/mock-api.mjs'
import { createEnergyBuyer, createState } from './agent-energy.ts'

const LIVE = 'https://apiv2.tronergy.io/api'
const WALLET = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8'
const FAILS = 'TAbVPKWCJpKZXJA9PHTYoFTimVXNpHZWu3' // the stand-in never delivers to it

const standIn = await startMockApi()
const realFetch = globalThis.fetch
globalThis.fetch = (url, init) => {
  if (!String(url).startsWith(LIVE)) throw new Error(`Not the stand-in: ${url}`)
  return realFetch(String(url).replace(LIVE, standIn.url), init)
}

const folder = mkdtempSync(join(tmpdir(), 'agent-energy-'))
const file = join(folder, 'purchases.db')
createState(file)

let payments = 0
const buy = createEnergyBuyer({
  file,
  limits: { recipients: [WALLET, FAILS], maxEnergy: 65_000, maxOrderSun: 2_200_000, maxDaySun: 5_000_000 },
  signer: {
    sign: async () => ({ txID: randomBytes(32).toString('hex') }), // not a real transaction
    broadcast: async () => void (payments += 1), // sends nothing
  },
})

async function show(title, request) {
  const before = payments
  const text = await buy({ energyAmount: 65_000, recipient: WALLET, ...request }).then(
    ({ order }) => order.state + (order.refund ? ` (${order.refund.reason})` : ''),
    (error) => error.code,
  )
  console.log(`${title}: ${text}, payments sent: ${payments - before}`)
}

await show('Buy', { id: 'payout-1' })
await show('Same id again', { id: 'payout-1' })
await show('Unknown address', { id: 'payout-2', recipient: 'TFSKZ2g1YSvcZPKirGjN8m3xEus47MpCta' })
await show('Too much energy', { id: 'payout-3', energyAmount: 131_000 })
await realFetch(`${standIn.url}/__price`, { method: 'POST', body: '{"sun":2500000}' })
await show('Price too high', { id: 'payout-4' })
await realFetch(`${standIn.url}/__price`, { method: 'POST', body: '{"sun":2028500}' })
await show('Energy not delivered', { id: 'payout-5', recipient: FAILS })
await show('Next one while a refund is open', { id: 'payout-6' })

standIn.server.closeAllConnections()
standIn.server.close()
rmSync(folder, { recursive: true })
