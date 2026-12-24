// A local stand-in for the API. It answers with the recorded answers in fixtures/ (or the examples in openapi.json
// for answers that would cost money), rejects requests that openapi.json does not allow, and logs what it received.
//   POST /__fail {times, ...}   the next `times` requests fail, with one of:
//        {status, retryAfter, body}   this answer
//        {lost: 'request'}            the connection closes and the request is not processed
//        {lost: 'answer'}             the request is processed, but the connection closes in the middle of the answer
//        {delayMs}                    the normal answer, late
//   GET  /__log                  every request since the last read
//   POST /__operations {count, newPerRead}   List operations has `count` entries, and more after each read
//   POST /__checkout {steps}     what each read of a checkout order shows: [{status, payment, creditReason}]
import { createServer } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { checkRequestBody, operationFor, resolve } from '../scripts/spec.mjs'

export const TEST_KEY = 'omk_test0000.local'
// Test wallets only. Anyone can derive these keys, so never send funds to them.
const testWallet = (address, phrase) => ({ address, privateKey: createHash('sha256').update(phrase).digest('hex') })
export const TEST_WALLET = testWallet('TJ3acYsMjtPQSAGBURpwKqWcx5DsemLsCQ', 'tronergy-packages test sender')
export const WALLET_WITHOUT_ENERGY = testWallet('TAbVPKWCJpKZXJA9PHTYoFTimVXNpHZWu3', 'tronergy-packages test sender without energy')
export const FAILING_ADDRESS = WALLET_WITHOUT_ENERGY.address
/** A USDT transfer to this address fails in the simulation. */
export const REVERTING_ADDRESS = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
const CHECKOUT_TOKEN = 'A'.repeat(43)
const DELIVERED = [
  { status: 'awaiting_payment' },
  { status: 'paid', payment: 'dispatched' },
  { status: 'paid', payment: 'delivered' },
]

const recorded = (name) => JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8'))
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const addressToHex = (address) =>
  [...address].reduce((value, character) => value * 58n + BigInt(BASE58.indexOf(character)), 0n).toString(16).slice(0, 42)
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
  let log = []
  let failure = { times: 0 }
  let operationList
  let checkoutSteps = DELIVERED
  const checkoutReads = new Map()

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
    if (recipient.value === REVERTING_ADDRESS) answer.body.simulation = { reverted: true, reason: 'REVERT opcode executed' }
    Object.assign(answer.body, { mode: body.mode })
    Object.assign(answer.body.breakdown, {
      energyAmount: holdsUsdt ? 64_285 : 130_285,
      effectiveEnergyAmount: holdsUsdt ? 64_285 : 130_285,
      recipientHasTokenBalance: holdsUsdt,
    })
    return answer
  }

  /** The recorded transfer, with the sender, recipient and amount of the request in it. */
  function constructTransfer(body) {
    const answer = recorded('constructTransaction')
    if (body.functionSelector !== 'transfer(address,uint256)') return answer
    const { tx } = answer.body.unsignedTxs[0]
    const call = tx.raw_data.contract[0].parameter.value
    const [recipient, amount] = body.parameter
    const owner = addressToHex(body.senderAddress)
    const data = `a9059cbb${addressToHex(recipient.value).slice(2).padStart(64, '0')}${BigInt(amount.value).toString(16).padStart(64, '0')}`
    tx.raw_data_hex = tx.raw_data_hex.replace(call.owner_address, owner).replace(call.data, data)
    tx.txID = createHash('sha256').update(tx.raw_data_hex, 'hex').digest('hex')
    Object.assign(call, { owner_address: owner, data })
    Object.assign(answer.body.decoded, { sender: body.senderAddress, recipient: recipient.value, amount: amount.value })
    return answer
  }

  function listOperations(path) {
    if (!operationList) return recorded('listOperations')
    const query = new URLSearchParams(path.split('?')[1])
    const page = Number(query.get('page') ?? 1)
    const pageSize = Number(query.get('pageSize') ?? 20)
    const answer = recorded('listOperations')
    const [sample] = answer.body.operations
    const { count } = operationList
    const operations = Array.from({ length: count }, (_, index) => ({ ...sample, id: `operation-${count - index}` }))
    Object.assign(answer.body, {
      operations: operations.slice((page - 1) * pageSize, page * pageSize), total: count, page, pageSize, totalPages: Math.ceil(count / pageSize),
    })
    operationList.count += operationList.newPerRead ?? 0
    return answer
  }

  function createCheckoutOrder(body) {
    if ((body.energyAmount === undefined) === (body.transfers === undefined)) {
      return { status: 422, body: { ok: false, error: 'INVALID_INPUT', message: 'Invalid request' } }
    }
    const answer = recorded('createCheckoutOrder')
    Object.assign(answer.body.order, { id: randomUUID(), recipient: body.recipient, energyAmount: body.energyAmount ?? body.transfers * 65_000 })
    checkoutReads.set(answer.body.order.id, { reads: 0, order: answer.body.order })
    return answer
  }

  function readCheckoutOrder(path) {
    const [id, query] = path.split('/').at(-1).split('?')
    const state = checkoutReads.get(id)
    if (!state || new URLSearchParams(query).get('token') !== CHECKOUT_TOKEN) {
      return { status: 404, body: { ok: false, error: 'NOT_FOUND', message: 'Order not found' } }
    }
    const { status, payment, creditReason = null } = checkoutSteps[Math.min(state.reads, checkoutSteps.length - 1)]
    state.reads += 1
    const recordedPayment = recorded('getCheckoutOrder').body.order.payment
    const order = { ...state.order, status, payment: payment ? { ...recordedPayment, status: payment, creditReason } : null }
    return { status: 200, body: { ok: true, order } }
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
    if (operation.operationId === 'constructTransaction') return constructTransfer(body)
    if (operation.operationId === 'listOperations') return listOperations(path)
    if (operation.operationId === 'createCheckoutOrder') return createCheckoutOrder(body)
    if (operation.operationId === 'getCheckoutOrder') return readCheckoutOrder(path)
    const name = FIXTURE_NAMES[operation.operationId] ?? operation.operationId
    return existsSync(new URL(`../fixtures/${name}.json`, import.meta.url))
      ? recorded(name)
      : { status: 200, body: example(operation, operation.responses['200'] ? '200' : '202') }
  }

  const server = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request) text += chunk
    const body = text ? JSON.parse(text) : undefined
    const path = request.url.replace(/^\/api/, '')
    let failing
    const reply = (status, value, headers = {}) => {
      response.writeHead(status, { 'content-type': 'application/json', 'x-railway-request-id': randomUUID(), ...headers })
      if (failing?.lost !== 'answer') return response.end(JSON.stringify(value))
      response.write('{"ok":')
      setTimeout(() => response.destroy(), 20)
    }
    if (path === '/__log') {
      reply(200, log)
      log = []
      return
    }
    if (path === '/__fail') {
      failure = body
      return reply(200, {})
    }
    if (path === '/__operations') {
      operationList = body.count === undefined ? undefined : body
      return reply(200, {})
    }
    if (path === '/__checkout') {
      checkoutSteps = body.steps ?? DELIVERED
      return reply(200, {})
    }
    // The price of burning, as a TRON node answers it.
    if (path === '/wallet/getchainparameters') return reply(200, { chainParameter: [{ key: 'getEnergyFee', value: 100 }] })
    log.push({ method: request.method, path, body, userAgent: request.headers['user-agent'], withKey: 'x-api-key' in request.headers })
    if (failure.times > 0) {
      failure.times -= 1
      failing = failure
      if (failure.lost === 'request') return request.socket.destroy()
      if (failure.status) {
        const headers = failure.retryAfter === undefined ? {} : { 'retry-after': String(failure.retryAfter) }
        return reply(failure.status, failure.body ?? { ok: false, error: 'TEST_FAILURE' }, headers)
      }
      if (failure.delayMs) await sleep(failure.delayMs)
    }
    const operation = operationFor(request.method, path)
    if (operation?.operationId === 'streamOperation' && request.headers['x-api-key'] === TEST_KEY) {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const event = (id, status) => `data: ${JSON.stringify({ id, payload: { operationId: 'x', status }, timestamp: 1 })}\n\n`
      return response.end(`:heartbeat\n\n${event('chain_relayers.operation.progressed', 'executing')}${event('chain_relayers.operation.completed', 'completed')}`)
    }
    const result = answer({ method: request.method, path, headers: request.headers, body })
    reply(result.status, result.body)
  })
  return new Promise((done) => server.listen(port, () => done({ server, url: `http://127.0.0.1:${server.address().port}/api` })))
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const { url } = await startMockApi(Number(process.env.PORT ?? 4010))
  console.log(url)
}
