import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { decide, readCases } from '../examples/compare-energy-cost/compare.mjs'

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

test('an equal price is no reason to rent', () => {
  assert.equal(answer({ other_provider_trx: '1.81' }).answer, 'OTHER PROVIDER')
  assert.equal(answer({ extra_trx: '4.69' }).answer, 'BURN')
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
