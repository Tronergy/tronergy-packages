// A local stand-in for the API. It answers with the recorded answers in fixtures/ (or the examples in openapi.json
// for answers that would cost money), rejects requests that openapi.json does not allow, and logs what it received.
//   POST /__fail {status, times, retryAfter, error}   the next `times` requests fail
//   POST /__fail {times, noAnswer: true}              the next `times` requests do their work but get no answer
//   GET  /__log                                       every request since the last read
// The energy orders that need no account are in mock-energy-shop.mjs.
import { createServer } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { checkRequestBody, operationFor, resolve } from '../scripts/spec.mjs'
import { createEnergyShop, NOTICE } from './mock-energy-shop.mjs'

export const TEST_KEY = 'omk_test0000.local'
// Test wallets only. Anyone can derive these keys, so never send funds to them.
const testWallet = (address, phrase) => ({ address, privateKey: createHash('sha256').update(phrase).digest('hex') })
export const TEST_WALLET = testWallet('TJ3acYsMjtPQSAGBURpwKqWcx5DsemLsCQ', 'tronergy-packages test sender')
export const WALLET_WITHOUT_ENERGY = testWallet('TAbVPKWCJpKZXJA9PHTYoFTimVXNpHZWu3', 'tronergy-packages test sender without energy')
export const FAILING_ADDRESS = WALLET_WITHOUT_ENERGY.address

const parseJson = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
const recorded = (name) => JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8'))
const example = (operation, status) => resolve(operation.responses[status]).content['application/json'].example
const FIXTURE_NAMES = {
  createWebhookEndpoint: 'createWebhook',
  listWebhookEndpoints: 'listWebhooks',
  updateWebhookEndpoint: 'updateWebhook',
  deleteWebhookEndpoint: 'deleteWebhook',
  testWebhookEndpoint: 'testWebhook',
  listWebhookDeliveries: 'listDeliveries',
  redeliverWebhook: 'redeliver',
  listApiKeys: 'listKeys',
  revokeApiKey: 'revokeKey',
  getOperationStats: 'operationStats',
  getBalanceStats: 'balanceStats',
  getBalanceAlerts: 'getAlerts',
  constructTransaction: 'constructTransaction',
}

export function startMockApi(port = 0) {
  const operationsByKey = new Map()
  const operationsById = new Map()
  const energyShop = createEnergyShop({ failingAddress: FAILING_ADDRESS })
  let log = []
  let failure = { times: 0 }

  function execute(operation, body) {
    const { target_address: target, energy_amount: energy } = body.payload
    if (body.mode === 'delegate_energy' && energy < 32_000) return recorded('executeBelowMinimum')
    const known = operationsByKey.get(body.idempotencyKey)
    if (known) return { status: 200, body: { ...example(operation, '202'), operationId: known } }
    const id = randomUUID()
    operationsByKey.set(body.idempotencyKey, id)
    operationsById.set(id, { reads: 0, outcome: target === FAILING_ADDRESS ? 'getOperationFailed' : 'getOperationCompleted' })
    return { status: 202, body: { ...example(operation, '202'), operationId: id } }
  }

  function readOperation(id) {
    const state = operationsById.get(id)
    if (!state) return recorded('getOperationNotFound')
    state.reads += 1
    const answer = recorded(state.reads === 1 ? 'getOperationPending' : state.outcome)
    answer.body.operation.id = id
    return answer
  }

  function estimate(body) {
    const answer = recorded('estimateRelay')
    if (body.mode !== 'sponsored_broadcast') return answer
    const [recipient] = body.payload.parameter
    const holdsUsdt = recipient.value !== FAILING_ADDRESS
    Object.assign(answer.body, { mode: body.mode })
    Object.assign(answer.body.breakdown, {
      energyAmount: holdsUsdt ? 64_285 : 130_285,
      effectiveEnergyAmount: holdsUsdt ? 64_285 : 130_285,
      recipientHasTokenBalance: holdsUsdt,
    })
    return answer
  }

  function answer({ method, path, headers, body }) {
    const operation = operationFor(method, path)
    if (!operation) return { status: 404, body: { ok: false, error: 'Not found' } }
    if (!operation.security && headers['x-api-key'] !== TEST_KEY) return recorded('unauthorized')
    const problems = checkRequestBody(operation, body)
    if (problems.length > 0) return { status: 422, body: { ok: false, error: 'Validation failed', details: { problems } } }
    if (operation.operationId === 'executeRelay') return execute(operation, body)
    if (operation.operationId === 'getOperation') return readOperation(path.split('/').at(-1))
    if (operation.operationId === 'estimateRelay') return estimate(body)
    const name = FIXTURE_NAMES[operation.operationId] ?? operation.operationId
    return existsSync(new URL(`../fixtures/${name}.json`, import.meta.url))
      ? recorded(name)
      : { status: 200, body: example(operation, operation.responses['200'] ? '200' : '202') }
  }

  const server = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request) text += chunk
    const body = parseJson(text)
    const path = request.url.replace(/^\/api/, '')
    const isShop = path.startsWith('/energy_shop/public/')
    const shopHeaders = isShop ? { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type' } : {}
    const reply = (status, value, headers = {}) => {
      response.writeHead(status, { 'content-type': 'application/json', ...shopHeaders, ...headers })
      response.end(JSON.stringify(isShop ? { ...value, standIn: NOTICE } : value))
    }
    if (isShop && request.method === 'OPTIONS') {
      response.writeHead(204, shopHeaders)
      return response.end()
    }
    if (path === '/__log') {
      reply(200, log)
      log = []
      return
    }
    if (path === '/__fail') {
      failure = body ?? { times: 0 }
      return reply(200, {})
    }
    if (path === '/__clock') {
      const moved = energyShop.forward(body?.forwardSeconds)
      return reply(moved.status, moved.body)
    }
    log.push({ method: request.method, path, body, userAgent: request.headers['user-agent'] })
    const failing = failure.times > 0
    const noAnswer = failing && failure.noAnswer === true
    if (failing) failure.times -= 1
    if (failing && !noAnswer) {
      const headers = failure.retryAfter === undefined ? {} : { 'retry-after': String(failure.retryAfter) }
      return reply(failure.status, { ok: false, error: failure.error ?? 'TEST_FAILURE', message: 'Asked for with /__fail' }, headers)
    }
    const operation = operationFor(request.method, path)
    if (operation?.operationId === 'streamOperation' && request.headers['x-api-key'] === TEST_KEY) {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const event = (id, status) => `data: ${JSON.stringify({ id, payload: { operationId: 'x', status }, timestamp: 1 })}\n\n`
      return response.end(`:heartbeat\n\n${event('chain_relayers.operation.progressed', 'executing')}${event('chain_relayers.operation.completed', 'completed')}`)
    }
    const result = isShop ? energyShop.answer({ method: request.method, path, body }) : answer({ method: request.method, path, headers: request.headers, body })
    if (!noAnswer) reply(result.status, result.body)
  })
  return new Promise((done) => server.listen(port, () => done({ server, url: `http://127.0.0.1:${server.address().port}/api` })))
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const { url } = await startMockApi(Number(process.env.PORT ?? 4010))
  console.log(url)
  console.log(NOTICE)
}
