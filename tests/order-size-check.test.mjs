import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { compare, livePrices, presentRoute, SIZES } from '../examples/order-size-check/check.mjs'

const folder = new URL('../examples/order-size-check/', import.meta.url)
const load = (file) => JSON.parse(readFileSync(new URL(file, folder), 'utf8'))
const route = load('route.json')
const { quotes, burnSun } = load('prices.json')
const row = (size, change = {}) => compare({ ...route, ...change }, size, quotes[size], burnSun)
const names = (size) => row(size).options.map(({ name }) => name)

test('sizes round up as each route bills them', () => {
  assert.deepEqual(SIZES.map((size) => presentRoute(route, size)?.billed ?? null), [42000, 42000, 42000, 70000, 133000, 203000, null, null])
  assert.deepEqual(SIZES.map((size) => quotes[size].account.billedEnergy ?? null), [null, 32000, 41000, 65000, 131000, 200000, 1500000, null])
  assert.deepEqual(SIZES.map((size) => quotes[size].shop.ok), [false, false, false, true, true, false, false, false])
})

test('the present route or burning wins where it should', () => {
  assert.equal(row(5000).any.name, 'burn')
  for (const size of [32000, 40500, 200000]) assert.equal(row(size).withoutAccount.name, 'present route')
  assert.equal(row(65000, { sun_per_energy: 20 }).any.name, 'present route')
  assert.deepEqual(names(10_000_001), ['burn'])
})

test('an equal price keeps the present route', () => {
  const equal = Number(quotes[65000].account.priceSun) / presentRoute(route, 65000).billed
  assert.equal(row(65000, { sun_per_energy: equal }).any.name, 'present route')
})

test('an order without an account counts with its highest price', () => {
  const shop = row(65000).options.find(({ name }) => name === 'Tronergy, no account')
  assert.equal(shop.sun, Number(quotes[65000].shop.maxAmountSun))
})

test('broken input and broken prices are not used', () => {
  for (const size of [0, -1, 1.5, NaN, '65000']) assert.throws(() => compare(route, size, {}, burnSun), /whole number/)
  for (const field of ['min', 'max', 'step', 'sun_per_energy']) assert.throws(() => presentRoute({ ...route, [field]: 0 }, 1), new RegExp(field))
  const broken = { account: { ...quotes[65000].account, billedEnergy: 32000 }, shop: { ...quotes[65000].shop, maxAmountSun: 'x' } }
  assert.deepEqual(compare(route, 65000, broken, burnSun).options.map(({ name }) => name), ['burn', 'present route'])
})

test('only the energy amount leaves the computer', async () => {
  const seen = []
  await livePrices([40500], async (url) => {
    seen.push(url)
    return { ok: false }
  })
  assert.deepEqual(seen.map((url) => new URL(url).search), ['?energy=40500', '?energyAmount=40500'])
})

test('the readme shows the real output', () => {
  const output = execFileSync(process.execPath, ['check.mjs'], { cwd: folder, encoding: 'utf8' })
  assert.ok(output.includes(readFileSync(new URL('README.md', folder), 'utf8').match(/```text\n([\s\S]+?)```/)[1]))
})

/** Runs `check.mjs --live` against a local copy of the saved prices. `fail(size, count)` may return another status. */
async function live(fail) {
  const seen = {}
  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url, 'http://local')
    const kind = pathname.endsWith('/energy_shop/public/price') ? 'shop' : 'account'
    const size = searchParams.get('energyAmount') ?? searchParams.get('energy')
    const key = `${kind} ${size}`
    seen[key] = (seen[key] ?? 0) + 1
    const status = fail(key, seen[key]) ?? (quotes[size][kind].ok ? 200 : 422)
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(status >= 500 ? 'Service Unavailable' : JSON.stringify(quotes[size][kind]))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const env = { ...process.env, TRONERGY_API_URL: `http://127.0.0.1:${server.address().port}/api` }
    const { stdout } = await promisify(execFile)(process.execPath, ['check.mjs', '--live'], { cwd: folder, env })
    return { seen, table: stdout.split('\n').slice(2).join('\n') }
  } finally {
    server.close()
  }
}

const savedTable = () => execFileSync(process.execPath, ['check.mjs'], { cwd: folder, encoding: 'utf8' }).split('\n').slice(2).join('\n')

test('one 503 is asked again and changes nothing in the live table', async () => {
  const { seen, table } = await live((key, count) => (key === 'shop 65000' && count === 1 ? 503 : null))
  assert.equal(table, savedTable())
  assert.equal(seen['shop 65000'], 2)
  assert.equal(Object.values(seen).reduce((sum, count) => sum + count, 0), SIZES.length * 2 + 1)
})

test('a price that stays away is marked as missing, and every other price stays', async () => {
  const { seen, table } = await live((key) => (key === 'account 131000' ? 503 : null))
  assert.equal(seen['account 131000'], 2)
  assert.equal(Object.keys(seen).length, SIZES.length * 2)
  const block = (text, size) => text.split(/^(?=Missing )/m).find((part) => part.startsWith(`Missing ${size}:`))
  for (const size of SIZES.filter((size) => size !== 131000)) assert.equal(block(table, size), block(savedTable(), size))
  assert.match(block(table, 131000), /Lowest of all: Tronergy, no account, of the prices that could be read\n/)
  assert.match(block(table, 131000), /Tronergy, prepaid account: price missing\n/)
})
