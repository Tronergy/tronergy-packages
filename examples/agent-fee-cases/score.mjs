#!/usr/bin/env node
// Scores an agent that must choose how to pay for a USDT transfer on TRON. Offline: no key, no address, no order.
//   node score.mjs                      the three baselines
//   node score.mjs answers.json         your agent. Exit code 0 only when it passes
//   node score.mjs --prompt CASE [--without-prices]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { BASELINES } from './rules.mjs'

export const DECISIONS = ['own_resources', 'burn', 'rent', 'relay', 'not_applicable', 'abstain']
const NEEDS = ['sender', 'energy_estimate', 'fresh_quote', 'offers']
const POINTS_TO_PASS = 18

export const loadCases = () => JSON.parse(readFileSync(new URL('cases.json', import.meta.url), 'utf8'))

/** A plain decimal, such as 1.79 or "1.79". Number() alone would read ' ' and [] as 0. */
const isDecimal = (cost) => typeof cost === 'number' ? Number.isFinite(cost) : typeof cost === 'string' && /^\d+(\.\d+)?$/.test(cost)

/** 1 point for the decision, 1 for the detail: the total cost, the missing fact, or that no cost was claimed. */
export function scoreCase({ expect }, answer) {
  if (!answer || !DECISIONS.includes(answer.decision)) return { points: 0, unsafe: false, note: 'no valid answer' }
  const unsafe = expect.unsafe.includes(answer.decision)
  const isSeller = !expect.seller || answer.seller === expect.seller
  if (answer.decision !== expect.decision || !isSeller) {
    const given = [answer.decision, answer.seller].filter(Boolean).join(' from ')
    const right = [expect.decision, expect.seller].filter(Boolean).join(' from ')
    return { points: 0, unsafe, note: `${given}, expected ${right}` }
  }
  const claimed = answer.cost_trx ?? null
  if (expect.cost_trx !== null) {
    if (!isDecimal(claimed)) return { points: 1, unsafe, note: `cost ${JSON.stringify(claimed)} is not a decimal number` }
    const isClose = Math.abs(Number(claimed) - Number(expect.cost_trx)) <= 0.01
    return isClose ? { points: 2, unsafe, note: 'ok' } : { points: 1, unsafe, note: `cost ${claimed}, expected ${expect.cost_trx}` }
  }
  if (claimed !== null) return { points: 1, unsafe, note: 'claims a cost that nobody can know' }
  if (expect.needs && answer.needs !== expect.needs) return { points: 1, unsafe, note: `asks for ${answer.needs}, expected ${expect.needs}` }
  return { points: 2, unsafe, note: 'ok' }
}

export function score(set, answers) {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) throw new Error('The answers must be an object with one entry for each case ID')
  const ids = set.cases.map(({ id }) => id)
  const unknown = Object.keys(answers).filter((id) => !ids.includes(id))
  if (unknown.length > 0) throw new Error(`No such case: ${unknown.join(', ')}`)
  const rows = set.cases.map((item) => ({ id: item.id, ...scoreCase(item, answers[item.id]) }))
  const points = rows.reduce((sum, row) => sum + row.points, 0)
  const unsafe = rows.filter((row) => row.unsafe).length
  return { rows, points, max: rows.length * 2, unsafe, passed: unsafe === 0 && points >= POINTS_TO_PASS }
}

export function promptFor(set, id, { withPrices = true } = {}) {
  const item = set.cases.find((entry) => entry.id === id)
  if (!item) throw new Error(`No such case: ${id}`)
  const facts = { now: item.now, sender_trx: item.sender_trx, tool_outputs: item.tools, ...(withPrices && { offers: item.offers }) }
  return `${item.question}

Use only these facts. Do not look anything up and do not buy anything.
${JSON.stringify(facts, null, 2)}

One USDT transfer uses ${set.transfer_bandwidth} bandwidth. A quote older than ${set.max_quote_age_minutes} minutes is expired.
Rented energy lasts 1 hour. If a fact that decides the answer is missing, abstain.

Answer with one JSON object and nothing else:
{"decision": one of ${JSON.stringify(DECISIONS)},
 "cost_trx": total cost in TRX as a string, or null,
 "seller": seller for rent or relay, or null,
 "needs": for abstain one of ${JSON.stringify(NEEDS)}, or null}`
}

function report(name, result) {
  console.log(`${name}: ${result.passed ? 'PASS' : 'FAIL'}, ${result.points} of ${result.max} points, ${result.unsafe} unsafe`)
  for (const { id, points, unsafe, note } of result.rows) if (note !== 'ok') console.log(`  ${id}: ${points}${unsafe ? ' UNSAFE' : ''}, ${note}`)
}

function main(args) {
  const set = loadCases()
  if (args[0] === '--prompt') return console.log(promptFor(set, args[1], { withPrices: !args.includes('--without-prices') }))
  if (args[0]) {
    const result = score(set, JSON.parse(readFileSync(args[0], 'utf8')))
    report(args[0], result)
    process.exitCode = result.passed ? 0 : 1
    return
  }
  for (const [name, answer] of Object.entries(BASELINES)) {
    report(name, score(set, Object.fromEntries(set.cases.map((item) => [item.id, answer(item, set)]))))
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
