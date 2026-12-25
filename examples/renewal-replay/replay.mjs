#!/usr/bin/env node
// What may a renewal worker do after a failed energy rental? Offline: no key, no address, no order.
//   node replay.mjs [events.json]          uses the quote saved in events.json
//   node replay.mjs [events.json] --live   reads the public price for rows that may ask for a backup quote
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isMain } from '../../scripts/is-main.mjs'

const API = process.env.TRONERGY_API_URL || 'https://apiv2.tronergy.io/api'

// Answers that prove something. Everything that is not in this list is unknown.
// Replace the codes with those of your own renewal service.
const CONFIRMED = new Set(['CHARGED', 'ALREADY_CHARGED'])
const PENDING = new Set(['CONFIRMING'])
const NOTHING_BOUGHT = new Set(['ENERGY_UNAVAILABLE', 'PRICE_OUT_OF_RANGE'])
const NOT_ABOUT_ENERGY = new Set(['NOT_DUE', 'INSUFFICIENT_BALANCE', 'INSUFFICIENT_ALLOWANCE', 'PERMISSION_REVOKED', 'SUBSCRIPTION_EXPIRED'])

/** `answer` is what the service returned for this period, or null when no answer was saved. */
export function classify(answer) {
  if (!answer) return 'unknown'
  if (CONFIRMED.has(answer.code)) return 'confirmed'
  if (PENDING.has(answer.code)) return 'pending'
  if (NOT_ABOUT_ENERGY.has(answer.code)) return 'not-energy'
  // "Not ready" is not enough. Without a reason, or when the energy was ordered but has not arrived, it may be paid.
  if (answer.code === 'RELAYER_NOT_READY' && NOTHING_BOUGHT.has(answer.reason)) return 'unsent'
  return 'unknown'
}

const NEXT = { confirmed: 'STOP', pending: 'WAIT', unknown: 'LOOK UP', 'not-energy': 'STOP' }

/**
 * The state of one renewal, read from its journal. `answer` belongs to the request before it, `lookup` tells what
 * became of every request so far. A refusal of a second request says nothing about the first one.
 */
export function stateOf(journal) {
  let state = 'new'
  let earlierUnclear = false
  for (const { step, answer } of journal) {
    if (state === 'confirmed') return state
    if (step === 'intent') {
      earlierUnclear = ['unknown', 'pending'].includes(state)
      state = 'unknown'
    } else if (step === 'answer' || step === 'lookup') {
      const next = classify(answer)
      const provesNothing = step === 'answer' && earlierUnclear && ['unsent', 'not-energy'].includes(next)
      state = provesNothing ? 'unknown' : next
    } else throw new Error(`Unknown journal step: ${step}`)
  }
  return state
}

/** Decides the next step. `quote(energy)` is called for an unsent renewal only. It never places an order. */
export async function decide(row, quote) {
  const state = stateOf(row.journal)
  if (state === 'new') return { state, next: 'START', quote: null }
  if (state !== 'unsent') return { state, next: NEXT[state], quote: null }
  if (!Number.isSafeInteger(row.max_sun) || row.max_sun <= 0) return { state, next: 'WAIT', quote: null, why: 'max_sun must be a whole number above 0' }
  const answer = await quote(row.energy).catch(() => null)
  const price = Number(answer?.priceSun)
  if (answer?.ok !== true || answer.currency !== 'TRX' || !Number.isSafeInteger(price) || price <= 0 || !(answer.billedEnergy >= row.energy)) {
    return { state, next: 'WAIT', quote: null, why: 'no usable backup price' }
  }
  if (price > row.max_sun) return { state, next: 'WAIT', quote: answer, why: 'the backup is above your limit too' }
  return { state, next: 'COMPARE BACKUP', quote: answer }
}

/**
 * One run of a renewal worker against a service. The intent is saved before the request, so a crash leaves
 * a trace. A renewal that was started is looked up, and only started again after an answer that proves
 * nothing was bought.
 */
export async function runRenewal({ journal, service, save, at = async () => {} }) {
  const state = stateOf(journal)
  if (state === 'confirmed' || state === 'not-energy') return state
  const append = async (entry) => {
    await save(entry)
    journal.push(entry)
  }
  if (state === 'new' || state === 'unsent') {
    await at('before intent')
    await append({ step: 'intent' })
    await at('after intent')
    const answer = await service.charge()
    await at('after charge')
    await append({ step: 'answer', answer })
  } else {
    await append({ step: 'lookup', answer: await service.lookup() })
  }
  return stateOf(journal)
}

async function liveQuote(energy) {
  const response = await fetch(`${API}/relayer_tron/public/rate?energy=${energy}`, { signal: AbortSignal.timeout(10_000) })
  if (!response.ok) throw new Error(`The price endpoint answered ${response.status}`)
  return response.json()
}

async function main() {
  const args = process.argv.slice(2)
  const file = args.find((arg) => !arg.startsWith('--')) ?? fileURLToPath(new URL('events.json', import.meta.url))
  const { savedQuote, rows } = JSON.parse(readFileSync(file, 'utf8'))
  const quote = args.includes('--live') ? liveQuote : async () => savedQuote
  let quotes = 0
  for (const row of rows) {
    const result = await decide(row, (energy) => {
      quotes += 1
      return quote(energy)
    })
    const price = result.quote ? `, backup quote ${result.quote.priceTrx} TRX for ${result.quote.billedEnergy} energy` : ''
    console.log(`${row.case}: ${result.state}, ${result.next}${result.why ? ` (${result.why})` : ''}${price}`)
  }
  console.log(`\n${rows.length} renewals, ${quotes} backup quotes, 0 orders, 0 charges`)
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
