import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { classify, decide, runRenewal, stateOf } from '../examples/renewal-replay/replay.mjs'

const folder = new URL('../examples/renewal-replay/', import.meta.url)
const { savedQuote, rows } = JSON.parse(readFileSync(new URL('events.json', folder), 'utf8'))
const UNAVAILABLE = { code: 'RELAYER_NOT_READY', reason: 'ENERGY_UNAVAILABLE' }
const NOT_DELEGATED = { code: 'RELAYER_NOT_READY', reason: 'ENERGY_NOT_DELEGATED' }
const unsentRow = (change) => ({ energy: 152303, max_sun: 9138180, journal: [{ step: 'intent' }, { step: 'answer', answer: UNAVAILABLE }], ...change })

test('only the renewal that is proven unsent asks for a backup quote', async () => {
  const asked = []
  for (const row of rows) {
    const { state } = await decide(row, async () => {
      asked.push(row.case)
      return savedQuote
    })
    assert.equal(state === 'unsent', asked.includes(row.case), row.case)
  }
  assert.deepEqual(asked, ['Energy market empty'])
})

test('the readme shows the real output', () => {
  const output = execFileSync(process.execPath, ['replay.mjs'], { cwd: folder, encoding: 'utf8' })
  const shown = readFileSync(new URL('README.md', folder), 'utf8').match(/```text\n([\s\S]+?)```/)[1]
  assert.equal(output, shown)
})

test('anything that is not a listed proof is unknown', () => {
  for (const answer of [null, undefined, {}, { code: 'TIMEOUT' }, { code: 'RELAYER_NOT_READY' }, NOT_DELEGATED,
    { code: 'A_NEW_CODE' }, { code: 'NOT_FOUND' }, { code: 'charged' }, { code: 'OTHER', reason: 'ENERGY_UNAVAILABLE' }]) {
    assert.equal(classify(answer), 'unknown', JSON.stringify(answer))
  }
})

test('a refusal of a second request does not clear the first one, a lookup does', () => {
  const journal = [{ step: 'intent' }, { step: 'answer', answer: { code: 'TIMEOUT' } }, { step: 'intent' }, { step: 'answer', answer: UNAVAILABLE }]
  assert.equal(stateOf(journal), 'unknown')
  assert.equal(stateOf([...journal, { step: 'lookup', answer: UNAVAILABLE }]), 'unsent')
  assert.equal(stateOf([...journal, { step: 'lookup', answer: { code: 'CHARGED' } }, { step: 'intent' }]), 'confirmed')
  assert.throws(() => stateOf([{ step: 'other' }]), /Unknown journal step/)
})

test('a missing, unusable or too high backup price leads to waiting', async () => {
  const bad = [null, {}, { ...savedQuote, ok: false }, { ...savedQuote, currency: 'USDT' }, { ...savedQuote, priceSun: '0' },
    { ...savedQuote, priceSun: 'x' }, { ...savedQuote, billedEnergy: 65000 }]
  for (const quote of bad) assert.equal((await decide(unsentRow(), async () => quote)).next, 'WAIT', JSON.stringify(quote))
  assert.equal((await decide(unsentRow(), async () => { throw new Error('down') })).next, 'WAIT')
  assert.equal((await decide(unsentRow({ max_sun: 1 }), async () => savedQuote)).next, 'WAIT')
})

test('without a usable limit the next step is to wait, and no price is asked', async () => {
  const none = unsentRow()
  delete none.max_sun
  const rows = [none, ...[null, '9138180', 'x', '', NaN, Infinity, -1, 0].map((max_sun) => unsentRow({ max_sun }))]
  for (const row of rows) {
    let asked = 0
    const result = await decide(row, async () => {
      asked += 1
      return savedQuote
    })
    assert.deepEqual([result.next, asked], ['WAIT', 0], `max_sun: ${row.max_sun} (${typeof row.max_sun})`)
  }
})

test('only the energy amount reaches the price source', async () => {
  const seen = []
  await decide(unsentRow({ subscription: 'secret-token', customer: 'secret-name' }), async (...args) => {
    seen.push(args)
    return savedQuote
  })
  assert.deepEqual(seen, [[152303]])
})

class Crash extends Error {}

/** A service with a ledger. `lost` drops the answer after the work was done. */
function service(outcome, lost) {
  const ledger = { charges: 0, energyOrders: 0 }
  const truth = () => {
    if (ledger.charges > 0) return { code: 'CHARGED' }
    return ledger.energyOrders > 0 ? NOT_DELEGATED : UNAVAILABLE
  }
  return {
    ledger,
    async charge() {
      if (outcome !== 'nothing bought') ledger.energyOrders += 1
      if (outcome === 'charged') ledger.charges += 1
      return lost ? { code: 'TIMEOUT' } : truth()
    },
    lookup: async () => truth(),
  }
}

async function replay(worker, outcome, lost, crashAt) {
  const fake = service(outcome, lost)
  const saved = []
  let crashed = false
  let quotes = 0
  let unsafeQuotes = 0
  for (let run = 0; run < 4; run++) {
    const at = async (point) => {
      if (point === crashAt && !crashed) {
        crashed = true
        throw new Crash(point)
      }
    }
    try {
      await worker({ journal: [...saved], service: fake, save: async (entry) => void saved.push(entry), at })
    } catch (error) {
      if (!(error instanceof Crash)) throw error
    }
    await decide(unsentRow({ journal: saved }), async () => {
      quotes += 1
      if (fake.ledger.energyOrders > 0) unsafeQuotes += 1
      return savedQuote
    })
  }
  return { ...fake.ledger, quotes, unsafeQuotes, state: stateOf(saved) }
}

const OUTCOMES = ['charged', 'energy ordered, not charged', 'nothing bought']
const CRASHES = [null, 'before intent', 'after intent', 'after charge']

test('a crash between any two steps never pays twice or asks for a backup too early', async () => {
  let cases = 0
  for (const outcome of OUTCOMES) for (const lost of [false, true]) for (const crashAt of CRASHES) {
    const result = await replay(runRenewal, outcome, lost, crashAt)
    const name = `${outcome}, answer lost: ${lost}, crash: ${crashAt}`
    assert.ok(result.charges <= 1, name)
    assert.ok(result.energyOrders <= 1, name)
    assert.equal(result.unsafeQuotes, 0, name)
    if (outcome === 'charged') assert.deepEqual([result.charges, result.state], [1, 'confirmed'], name)
    // A crash before sending bought nothing either, so a quote is right there too.
    assert.equal(result.quotes > 0, outcome === 'nothing bought' || crashAt === 'after intent', name)
    cases += 1
  }
  assert.equal(cases, 24)
})

test('the replay does catch a worker that starts again after a lost answer', async () => {
  const careless = async ({ journal, service: fake, save, at }) => {
    if (journal.some(({ answer }) => answer?.code === 'CHARGED')) return
    const answer = await fake.charge()
    await at('after charge')
    await save({ step: 'answer', answer })
  }
  assert.ok((await replay(careless, 'charged', false, 'after charge')).charges > 1)
  assert.ok((await replay(careless, 'charged', true, null)).charges > 1)
})
