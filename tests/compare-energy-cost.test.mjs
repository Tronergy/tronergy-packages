import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { decide, livePrices, readCases } from '../examples/compare-energy-cost/compare.mjs'

const folder = new URL('../examples/compare-energy-cost/', import.meta.url)
const prices = JSON.parse(readFileSync(new URL('prices.json', folder), 'utf8'))
const row = (change) => ({ case: 'x', last_order: 'none', missing_energy: '65000', extra_trx: '0', other_provider_trx: '', ...change })
const answer = (change) => decide(row(change), prices.quotes[row(change).missing_energy], prices.burnSun)

test('the sample cases give the answers the readme explains', () => {
  const rows = readCases(readFileSync(new URL('cases.csv', folder), 'utf8'))
  const answers = rows.map((item) => decide(item, prices.quotes[item.missing_energy], prices.burnSun).answer)
  assert.deepEqual(answers, ['SEND', 'RENT', 'BURN', 'RENT', 'RENT', 'OTHER PROVIDER', 'RENT', 'WAIT', 'CHECK'])
  const output = execFileSync(process.execPath, ['compare.mjs'], { cwd: folder, encoding: 'utf8' })
  const shown = readFileSync(new URL('README.md', folder), 'utf8').match(/```text\n([\s\S]+?)```/)[1]
  assert.ok(output.includes(shown))
})

test('the minimum billing counts against the energy that is missing', () => {
  const small = answer({ missing_energy: '10000' })
  assert.equal(small.billed, 32000)
  assert.equal(small.sunPerMissingEnergy, 88.6)
  assert.equal(small.burn - small.rent, 114_000)
  const extra = answer({ missing_energy: '10000', extra_trx: '0.345' })
  assert.equal(extra.rent - extra.burn, 231_000)
})

test('an equal price is never shown as a saving', () => {
  assert.equal(answer({ other_provider_trx: '1.81' }).answer, 'TIE')
  assert.equal(answer({ extra_trx: '4.69' }).answer, 'TIE')
  assert.equal(answer({ extra_trx: '4.69', other_provider_trx: '1' }).answer, 'OTHER PROVIDER')
  assert.equal(answer({ extra_trx: '10', other_provider_trx: '7' }).answer, 'BURN')
})

test('an order with an unknown result never leads to a second order', () => {
  for (const other_provider_trx of ['', '0.1']) assert.equal(answer({ last_order: 'unknown', other_provider_trx }).answer, 'WAIT')
})

test('it guesses nothing', () => {
  assert.equal(decide(row({ missing_energy: '64999' }), undefined, prices.burnSun).answer, 'NO PRICE')
  for (const change of [{ last_order: 'failed' }, { missing_energy: '-1' }, { missing_energy: '' }, { extra_trx: '' }, { extra_trx: '-1' }, { other_provider_trx: 'cheap' }]) {
    assert.throws(() => answer(change), Error, JSON.stringify(change))
  }
  assert.throws(() => readCases('case,energy\na,1'), /first line/)
  assert.throws(() => readCases('case,last_order,missing_energy,extra_trx,other_provider_trx\na,none,1'), /Line 2/)
})

const liveRow = (n, state = 'none') => ({ missing_energy: String(n), last_order: state, extra_trx: '0', other_provider_trx: '' })
const q = { ok: true, currency: 'TRX', billedEnergy: 65000, priceSun: '1810000' }
const network = { chainParameter: [{ key: 'getEnergyFee', value: 100 }] }
const decision = (prices, r) => decide(r, prices.quotes[r.missing_energy], prices.burnSun).answer

test('reconciliation-only batch makes no requests', async () => {
  const rows = [liveRow(5000, 'unknown'), liveRow(65000, 'delivered'), liveRow(0)]
  let calls = 0
  const p = await livePrices(rows, async () => { calls++ })
  assert.equal(calls, 0)
  assert.deepEqual(rows.map(r => decision(p,r)), ['WAIT','CHECK','SEND'])
})
test('unquotable row leaves valid rows usable and duplicate quotes are deduplicated', async () => {
  const rows = [liveRow(5000), liveRow(65000), liveRow(65000, 'rejected'), liveRow(10000001)]
  const calls = []
  const p = await livePrices(rows, async url => { calls.push(url); return url.endsWith('getchainparameters') ? network : q })
  assert.equal(calls.length, 2)
  assert.match(calls[1], /energy=65000$/)
  assert.deepEqual(rows.map(r => decision(p,r)), ['NO PRICE','RENT','RENT','NO PRICE'])
})
test('failed quote leaves later rows usable', async () => {
  const rows = [liveRow(10000),liveRow(65000)]
  const p = await livePrices(rows, async url => {
    if (url.endsWith('getchainparameters')) return network
    if (url.endsWith('=10000')) throw new Error('test 503')
    return q
  })
  assert.deepEqual(rows.map(r => decision(p,r)), ['NO PRICE','RENT'])
})
test('missing network price preserves an unresolved order', async () => {
  const rows = [liveRow(65000),liveRow(65000,'unknown')]
  const p = await livePrices(rows, async () => { throw new Error('test outage') })
  assert.deepEqual(rows.map(r => decision(p,r)), ['NO PRICE','WAIT'])
})
test('malformed provider prices are never a recommendation', () => {
  for (const change of [{ok:false},{currency:'USD'},{priceSun:undefined},{priceSun:'0'},{billedEnergy:1000}]) {
    assert.equal(decide(liveRow(65000),{...q,...change},100).answer,'NO PRICE')
  }
})
test('ties do not imply savings', () => {
  assert.equal(decide({...liveRow(65000),other_provider_trx:'1.81'},q,100).answer,'TIE')
  assert.equal(decide(liveRow(65000),{...q,priceSun:'6500000'},100).answer,'TIE')
})

test('another provider still counts when we have no price', () => {
  const small = (other_provider_trx) => decide(row({ missing_energy: '5000', other_provider_trx }), undefined, 100)
  assert.equal(small('0.3').answer, 'OTHER PROVIDER')
  assert.match(small('0.3').why, /0\.200 TRX less than burning/)
  assert.equal(small('0.5').answer, 'NO PRICE')
  assert.match(small('').why, /Burning costs 0\.500 TRX/)
  assert.equal(decide(row({ missing_energy: '5000', other_provider_trx: '0.3' }), undefined, null).answer, 'NO PRICE')
})
test('amounts are not rounded down', () => {
  assert.match(decide(row({ missing_energy: '64285' }), undefined, 100).why, /6\.4285 TRX/)
})
