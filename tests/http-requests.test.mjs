// The .http files for editors: the price requests run on the live API, the order runs on the stand-in.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { checkAnswer } from '../scripts/spec.mjs'
import { startMockApi } from './mock-api.mjs'

/** The part of the format that both files use: ### between requests, # comments, @name = value, {{name}}. */
function readRequests(file, changed = {}) {
  const variables = {}
  const requests = []
  for (const part of readFileSync(new URL(`../examples/http-requests/${file}`, import.meta.url), 'utf8').split(/^###.*$/m)) {
    const lines = part.split('\n').filter((line) => !line.startsWith('#'))
    for (const line of lines) {
      const [, name, value] = /^@(\w+) = (.+)$/.exec(line) ?? []
      if (name) variables[name] = changed[name] ?? value
    }
    const text = lines.filter((line) => !line.startsWith('@')).join('\n').trim().replace(/{{(\w+)}}/g, (_, name) => variables[name])
    if (!text) continue
    const [head, ...body] = text.split('\n\n')
    const [first, ...headers] = head.split('\n')
    const [method, url] = first.split(' ')
    requests.push({ url, method, headers: Object.fromEntries(headers.map((line) => line.split(': '))), body: body.join('\n\n') || undefined })
  }
  return requests
}
const send = async ({ url, ...request }) => {
  const response = await fetch(url, request)
  return { status: response.status, body: await response.json() }
}
const sun = (trx) => Math.round(Number(trx) * 1e6)

let api
before(async () => {
  api = await startMockApi()
})
after(() => api.server.close())

test('pricing.http has four public GET requests without a key', () => {
  const requests = readRequests('pricing.http')
  assert.equal(requests.length, 4)
  for (const { url, method, headers, body } of requests) {
    assert.equal(method, 'GET')
    assert.ok(url.startsWith('https://apiv2.tronergy.io/api/relayer_tron/public/'), url)
    assert.deepEqual([Object.keys(headers), body], [['Accept'], undefined])
  }
})

test('pricing.http works on the live API, with the fields and units of the documentation', async () => {
  const answers = []
  for (const request of readRequests('pricing.http')) {
    const answer = await send(request)
    assert.equal(answer.status, 200, request.url)
    assert.deepEqual(checkAnswer({ request: { method: 'GET', path: request.url.split('.io/api')[1] }, ...answer }), [])
    answers.push(answer.body)
  }
  const [feed, small, large, history] = answers
  assert.deepEqual([small.billedEnergy, large.billedEnergy], [65_000, 131_000])
  for (const price of [small, large, ...feed.energy]) assert.equal(Number(price.priceSun), sun(price.priceTrx))
  for (const { priceSun, billedEnergy, sunPerEnergy } of [small, large]) assert.ok(Math.abs(priceSun / billedEnergy - sunPerEnergy) < 0.0001)
  for (const { energyTrx, bandwidthTrx, networkFeeTrx, totalTrx, totalSun } of [feed.usdtTransfer.existingRecipient, feed.usdtTransfer.newRecipient]) {
    assert.equal(sun(energyTrx) + sun(bandwidthTrx) + sun(networkFeeTrx), sun(totalTrx))
    assert.equal(Number(totalSun), sun(totalTrx))
  }
  assert.ok(history.points.length > 0 && history.points.length <= 48)
  for (const { priceTrx, basis } of history.points) {
    assert.ok(['quote', 'sale', 'carried', null].includes(basis), basis)
    assert.equal(typeof (priceTrx ?? 0), 'number')
  }
})

test('mock-order.http talks only to this computer', () => {
  for (const { url } of readRequests('mock-order.http')) assert.equal(new URL(url).hostname, '127.0.0.1')
})

test('mock-order.http: order, repeat, refusal and result', async () => {
  const [order, tooSmall] = readRequests('mock-order.http', { api: api.url })
  const [first, second] = [await send(order), await send(order)]
  assert.deepEqual([first.status, second.status], [202, 200])
  assert.equal(second.body.operationId, first.body.operationId)

  const refused = await send(tooSmall)
  assert.deepEqual([refused.status, refused.body.error], [422, 'ENERGY_AMOUNT_BELOW_MINIMUM'])

  const [, , follow] = readRequests('mock-order.http', { api: api.url, operationId: first.body.operationId })
  assert.deepEqual([(await send(follow)).body.operation.status, (await send(follow)).body.operation.status], ['pending', 'completed'])
})
