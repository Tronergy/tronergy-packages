// Sends every request of the Postman collection: the public ones to the live API, all of them to the mock API.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import newman from 'newman'
import { startMockApi, TEST_KEY } from './mock-api.mjs'

const collection = JSON.parse(readFileSync(new URL('../postman/tronergy.postman_collection.json', import.meta.url), 'utf8'))
const recorded = (name) => JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8')).body

const run = (options) =>
  new Promise((done, fail) => {
    newman.run({ collection, reporters: [], ...options }, (error, { run: result }) => {
      if (error) return fail(error)
      return done(result.executions.map(({ item, response }) => ({ name: item.name, code: response?.code, body: response?.json() })))
    })
  })

let api
before(async () => {
  api = await startMockApi()
})
after(() => api.server.close())

test('folder 1 works on the live API right after import', async () => {
  const answers = await run({ folder: '1. Try it without a key' })
  assert.deepEqual(answers.map(({ code }) => code), [200, 200, 200])
  assert.equal(answers[0].name, 'Current energy price')
  assert.ok(Number(answers[0].body.priceTrx) > 0)
})

test('Execute spends nothing on the live API while the key is empty', async () => {
  const answers = await run({ folder: '2. Rent energy' })
  assert.deepEqual(answers.map(({ code }) => code), [401, 401, 401])
})

test('every request is valid, and Get follows the operation from Execute', async () => {
  const signed = { ...recorded('constructTransaction').unsignedTxs[0].tx, signature: ['aa'] }
  const values = {
    baseUrl: api.url,
    apiKey: TEST_KEY,
    address: 'TJ3acYsMjtPQSAGBURpwKqWcx5DsemLsCQ',
    recipient: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
    signedTransaction: JSON.stringify(signed),
  }
  const envVar = Object.entries(values).map(([key, value]) => ({ key, value }))
  const answers = await run({ envVar })
  assert.deepEqual(answers.filter(({ code }) => code !== 200 && code !== 202), [])
  const byName = (start) => answers.find(({ name }) => name.startsWith(start)).body
  assert.equal(byName('Get the rental').operation.id, byName('Execute: rent').operationId)
  assert.equal(byName('Get the transfer').operation.id, byName('Execute: relay').operationId)
  const log = await (await fetch(`${api.url}/__log`)).json()
  assert.deepEqual(log.filter(({ path }) => path.endsWith('/execute'))[1].body.payload.signed_tx, signed)
})

test('no key or address is stored, and every request has an example answer', () => {
  const stored = Object.fromEntries(collection.variable.map(({ key, value }) => [key, value]))
  assert.deepEqual([stored.apiKey, stored.address, stored.recipient], ['', '', ''])
  for (const { response } of collection.item.flatMap(({ item }) => item)) assert.equal(response.length, 1)
})
