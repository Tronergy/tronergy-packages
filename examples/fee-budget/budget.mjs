// The work behind check.mjs: runs a command and measures what it buys and sends.
// The command gets a stand-in for the Tronergy API and a mock TRON node. Nothing is real: no TRX, no USDT, no key.
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { startMockNode } from 'tron-mock-node'
import { TronWeb } from 'tronweb'
import { startMockApi, TEST_KEY, TEST_WALLET } from '../../tests/mock-api.mjs'

const BURN_SUN = 100 // what the network burns for one missing energy
const TIME_LIMIT_MS = 120_000
const TRANSFER = 'a9059cbb'
const units = (value) => (Number(value) / 1e6).toString()
const base58 = (address) => (address.startsWith('T') ? address : TronWeb.address.fromHex(address))

/** The rounding from https://docs.tronergy.io/docs/api/pricing. An order below 32,000 is refused. */
export function billedEnergy(energy) {
  const step = energy > 2_000_000 ? 100_000 : energy > 200_000 ? 10_000 : 1_000
  return Math.max(Math.ceil(energy / step) * step, 32_000)
}

function describeTransfer(transaction) {
  const { type, parameter } = transaction.raw_data.contract[0]
  const { to_address: to, amount, data = '' } = parameter.value
  if (type === 'TransferContract') return `send ${units(amount)} TRX to ${base58(to)}`
  if (!data.startsWith(TRANSFER)) return `call a contract: ${data.slice(0, 8)}`
  return `send ${units(BigInt(`0x${data.slice(72, 136)}`))} USDT to ${base58(`41${data.slice(32, 72)}`)}`
}

function hours(seconds) {
  if (seconds === 3600) return '1 hour'
  return seconds % 3600 === 0 ? `${seconds / 3600} hours` : `${seconds ?? 'unknown'} seconds`
}
const rentalOf = (mode, { energy_amount: energy }) => (mode === 'delegate_energy' ? billedEnergy(energy) : 0)

function describeOrder(mode, payload) {
  if (mode === 'delegate_energy') return `rent energy for ${hours(payload.duration_seconds)}, billed ${billedEnergy(payload.energy_amount)}`
  const signed = [payload.fee_signed_tx, payload.user_signed_tx, payload.signed_tx, ...(payload.signed_txs ?? [])].filter(Boolean)
  return `relay ${mode}: ${signed.map((entry) => describeTransfer(typeof entry === 'string' ? JSON.parse(entry) : entry)).join(', ')}`
}

/** Only orders that the API accepted. A repeat with the same idempotency key gets 200 and is not billed. */
function readOrders(log) {
  const orders = []
  for (const { method, path, body, status } of log) {
    if (method !== 'POST' || status >= 400) continue
    if (path.startsWith('/energy_shop/public/orders') || path.endsWith('/retry')) throw new Error(`This check cannot count POST ${path}`)
    if (path.endsWith('/portal/execute') && status === 202) orders.push({ mode: body.mode, payload: body.payload })
    if (path.endsWith('/portal/batch')) orders.push(...body.items.map(({ payload }) => ({ mode: body.mode, payload })))
  }
  return orders
}

/** Transactions in a block. The same signed transaction sent twice pays once, so its ID counts once. */
async function readTransfers(node) {
  const sent = new Map()
  for (const { path, body } of node.requests) if (path === 'wallet/broadcasttransaction' && body.txID) sent.set(body.txID, body)
  const transfers = []
  for (const [value, transaction] of sent) {
    const answer = await fetch(`${node.url}/wallet/gettransactioninfobyid`, { method: 'POST', body: JSON.stringify({ value }) })
    const { id, receipt } = await answer.json()
    if (id) transfers.push({ text: describeTransfer(transaction), energy: receipt.energy_usage_total ?? 0, failed: (receipt.result ?? 'SUCCESS') !== 'SUCCESS' })
  }
  return transfers
}

function runCommand([command, ...args], environment) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, ...environment } })
    const timer = setTimeout(() => child.kill('SIGKILL'), TIME_LIMIT_MS)
    child.on('error', fail)
    child.on('close', (code) => {
      clearTimeout(timer)
      done(code)
    })
  })
}

async function measure(command, accounts) {
  const api = await startMockApi()
  const node = await startMockNode({ accounts })
  let mined = 0
  // One block after each broadcast, final at once.
  const mine = () => {
    const broadcasts = node.requests.filter(({ path, status }) => path === 'wallet/broadcasttransaction' && status !== null).length
    if (broadcasts === mined) return
    mined = broadcasts
    node.mine()
    node.solidify()
  }
  const timer = setInterval(mine, 20)
  try {
    const code = await runCommand(command, {
      TRONERGY_API_URL: api.url,
      TRONERGY_API: api.url,
      TRON_NODE_URL: node.url,
      TRON_NODE: node.url,
      TRONERGY_API_KEY: TEST_KEY,
      SENDER_PRIVATE_KEY: TEST_WALLET.privateKey,
    })
    if (code !== 0) throw new Error(`Your command ended with ${code ?? `a time limit of ${TIME_LIMIT_MS / 1000} seconds`}`)
    mine()
    const orders = readOrders(await (await fetch(`${api.url}/__log`)).json())
    const transfers = await readTransfers(node)
    if (orders.length + transfers.length === 0) {
      throw new Error('Your command ordered and sent nothing here. Does it read TRONERGY_API_URL and TRON_NODE_URL?')
    }
    const billed = orders.reduce((sum, { mode, payload }) => sum + rentalOf(mode, payload), 0)
    const used = transfers.reduce((sum, { energy }) => sum + energy, 0)
    return {
      billedEnergy: billed,
      missingEnergy: Math.max(used - billed, 0),
      steps: [
        ...orders.map(({ mode, payload }) => describeOrder(mode, payload)),
        ...transfers.map(({ text, failed }) => (failed ? `FAILED: ${text}` : text)),
      ].sort(),
    }
  } finally {
    clearInterval(timer)
    api.server.closeAllConnections()
    api.server.close()
    await node.close()
  }
}

const count = (steps) => steps.reduce((counts, step) => counts.set(step, (counts.get(step) ?? 0) + 1), new Map())

/** Readable differences. An empty list means that the budget holds. */
export function compare(expected, actual) {
  const [before, now] = [count(expected.steps), count(actual.steps)]
  const lines = []
  for (const step of [...new Set([...before.keys(), ...now.keys()])].sort()) {
    const [old, fresh] = [before.get(step) ?? 0, now.get(step) ?? 0]
    if (old !== fresh) lines.push(`${step}: ${old} before, ${fresh} now${old > 0 && fresh > old && step.startsWith('send') ? '. Is this payout sent twice?' : ''}`)
  }
  if (expected.billedEnergy !== actual.billedEnergy) lines.push(`billed energy: ${expected.billedEnergy} before, ${actual.billedEnergy} now`)
  if (expected.missingEnergy !== actual.missingEnergy) {
    lines.push(`energy that nobody rented: ${expected.missingEnergy} before, ${actual.missingEnergy} now. Burning it costs ${units(actual.missingEnergy * BURN_SUN)} TRX`)
  }
  return lines
}

/** Returns true when the budget holds or was saved, and false when something changed. Throws when it could not check. */
export async function main(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { budget: { type: 'string', default: fileURLToPath(new URL('fee-budget.json', import.meta.url)) }, update: { type: 'boolean', default: false } },
  })
  if (positionals.length === 0) throw new Error('Give your command after --, for example: node check.mjs -- node payouts.mjs')
  const budget = JSON.parse(readFileSync(values.budget, 'utf8'))
  if (!budget.expected?.steps && !values.update) throw new Error(`${values.budget} has no "expected" steps yet. Run this once with --update`)
  const actual = await measure(positionals, budget.accounts)
  if (values.update) {
    writeFileSync(values.budget, `${JSON.stringify({ accounts: budget.accounts, expected: actual }, null, 2)}\n`)
    console.log(`Saved in ${values.budget}. Look at the difference before you commit it.`)
    return true
  }
  const lines = compare(budget.expected, actual)
  if (lines.length === 0) console.log(`Fee budget OK: ${actual.steps.length} steps, ${actual.billedEnergy} billed energy, ${actual.missingEnergy} missing.`)
  else console.error(`Fee budget changed:\n${lines.map((line) => `  ${line}`).join('\n')}\nIf you want this, run the check with --update and commit the file.`)
  return lines.length === 0
}
