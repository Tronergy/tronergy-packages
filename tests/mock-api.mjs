// A local stand-in for the API. It answers with the recorded answers in fixtures/ (or the examples in openapi.json
// for answers that would cost money), rejects requests that openapi.json does not allow, and logs what it received.
//   POST /__fail {times, ...}   the next `times` requests fail, with one of:
//        {status, retryAfter, error}  this status and error code, or with {body} exactly this answer
//        {lost: 'request'}            the connection closes and the request is not processed
//        {lost: 'answer'}             the request is processed, but the connection closes in the middle of the answer
//        {noAnswer: true}             the request is processed, but no answer comes and the connection stays open
//        {delayMs}                    the normal answer, late
//   GET  /__log                 every request since the last read, with the status of the answer
//   POST /__operations {count, newPerRead}   List operations has `count` entries, and more after each read
// The energy orders that need no account are in mock-energy-shop.mjs, with /__clock, /__price and /__checkout.
import { createServer } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { isMain } from '../scripts/is-main.mjs'
import { checkRequestBody, operationFor, resolve } from '../scripts/spec.mjs'
import { createEnergyShop, NOTICE } from './mock-energy-shop.mjs'

export const TEST_KEY = 'omk_test0000.local'
// Test wallets only. Anyone can derive these keys, so never send funds to them.
const testWallet = (address, phrase) => ({ address, privateKey: createHash('sha256').update(phrase).digest('hex') })
export const TEST_WALLET = testWallet('TJ3acYsMjtPQSAGBURpwKqWcx5DsemLsCQ', 'tronergy-packages test sender')
export const WALLET_WITHOUT_ENERGY = testWallet('TAbVPKWCJpKZXJA9PHTYoFTimVXNpHZWu3', 'tronergy-packages test sender without energy')
export const FAILING_ADDRESS = WALLET_WITHOUT_ENERGY.address
/** A USDT transfer to this address fails in the simulation. */
export const REVERTING_ADDRESS = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'

const parseJson = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
const recorded = (name) => JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8'))
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const addressToHex = (address) =>
  [...address].reduce((value, character) => value * 58n + BigInt(BASE58.indexOf(character)), 0n).toString(16).slice(0, 42)
const receiverOf = (call) => `41${call.data.slice(32, 72)}`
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
  let operationList

  function execute(operation, body) {
    const { target_address: target, energy_amount: energy } = body.payload
    const pair = body.mode === 'token_pay' ? readPair(body.payload) : undefined
    if (pair?.error) return { status: 400, body: { ok: false, error: pair.error, message: pair.message } }
    if (body.mode === 'delegate_energy' && energy < 32_000) return recorded('executeBelowMinimum')
    const known = operationsByKey.get(body.idempotencyKey)
    if (known) return { status: 200, body: { ...example(operation, '202'), operationId: known } }
    const id = randomUUID()
    operationsByKey.set(body.idempotencyKey, id)
    operationsById.set(id, { reads: 0, outcome: target === FAILING_ADDRESS ? 'getOperationFailed' : 'getOperationCompleted', pair })
    return { status: 202, body: { ...example(operation, '202'), operationId: id } }
  }

  function readOperation(id) {
    const state = operationsById.get(id)
    if (!state) return recorded('getOperationNotFound')
    state.reads += 1
    const answer = recorded(state.reads === 1 ? 'getOperationPending' : state.outcome)
    answer.body.operation.id = id
    if (state.pair) describePair(answer.body.operation, state.pair)
    return answer
  }

  /** The two signed transfers of `token_pay`, checked as far as it is possible without a chain. */
  function readPair({ fee_signed_tx: fee, user_signed_tx: user, fee_recipient: feeRecipient }) {
    const [feeCall, userCall] = [fee, user].map((tx) => tx?.raw_data?.contract?.[0]?.parameter?.value)
    if (!feeCall?.data || !userCall?.data || !fee.signature?.length || !user.signature?.length) return { error: 'TX_DECODE_FAILED', message: 'Send both transactions as the wallet signed them.' }
    if (fee.txID === user.txID) return { error: 'TX_DECODE_FAILED', message: 'The fee and the transfer are the same transaction.' }
    if (feeCall.owner_address !== userCall.owner_address) return { error: 'TX_DECODE_FAILED', message: 'One wallet must sign both transactions.' }
    if (feeRecipient && receiverOf(feeCall) !== addressToHex(feeRecipient)) return { error: 'FEE_RECIPIENT_MISMATCH', message: 'The fee transaction does not pay fee_recipient.' }
    return { feeTxId: fee.txID, userTxId: user.txID, transferFails: receiverOf(userCall) === addressToHex(FAILING_ADDRESS) }
  }

  /** A transfer to FAILING_ADDRESS fails after its fee was paid. That is the case a wallet must be able to show. */
  function describePair(operation, { feeTxId, userTxId, transferFails }) {
    Object.assign(operation, { mode: 'token_pay', chainDetails: null })
    if (operation.status === 'pending') return
    if (!transferFails) return Object.assign(operation, { txHash: userTxId, txHashSecondary: feeTxId, feePaid: true, feeTxHash: feeTxId })
    Object.assign(operation, {
      status: 'failed', errorCode: 'RELAY_STEP_FAILED', errorMessage: 'The fee was paid, the transfer was not sent', retryable: false, actualFee: null, actualFeeUsd: null,
      txHash: null, txHashSecondary: feeTxId, feePaid: true, feeTxHash: feeTxId, progress: { phase: 'failed' },
    })
  }

  function estimatePair(body) {
    const answer = recorded('estimateTokenPay')
    const [recipient] = body.payload.user_parameter ?? []
    const holdsUsdt = recipient?.value !== FAILING_ADDRESS
    const energy = 64_285 + (holdsUsdt ? 64_285 : 130_285)
    Object.assign(answer.body, { estimatedCostNative: holdsUsdt ? '2.980000' : '4.160000', estimatedCostUsd: holdsUsdt ? '0.85000000' : '1.19000000' })
    Object.assign(answer.body.breakdown, {
      energyAmount: energy, requestedEnergyAmount: energy, effectiveEnergyAmount: energy, bandwidthAmount: 690, bandwidthActivationFeeSun: '0',
      recipientActivated: true, recipientHasTokenBalance: holdsUsdt,
    })
    return answer
  }

  function estimate(body) {
    if (body.mode === 'token_pay') return estimatePair(body)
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

  /** Two transfers: the fee to the address of the app, then the transfer of the user. */
  function constructPair(body) {
    if (!body.feeTokenContract) return { status: 422, body: { ok: false, error: 'Missing fee token contract' } }
    if (!body.feeAmountSun) return { status: 422, body: { ok: false, error: 'Missing fee amount' } }
    if (!body.feeRecipient) return { status: 422, body: { ok: false, error: 'Fee payment is not available right now. Please contact support.' } }
    const answer = constructTransfer(body)
    const fee = constructTransfer({
      ...body, parameter: [{ type: 'address', value: body.feeRecipient }, { type: 'uint256', value: String(body.feeAmountSun) }],
    })
    answer.body.unsignedTxs = [
      { ...fee.body.unsignedTxs[0], id: 'fee_tx', label: 'Fee Payment' },
      { ...answer.body.unsignedTxs[0], id: 'user_tx', label: 'User Transaction' },
    ]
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

  function answer({ method, path, headers, body }) {
    const operation = operationFor(method, path)
    if (!operation) return { status: 404, body: { ok: false, error: 'Not found' } }
    if (!operation.security && headers['x-api-key'] !== TEST_KEY) return recorded('unauthorized')
    const problems = checkRequestBody(operation, body)
    if (problems.length > 0) return { status: 422, body: { ok: false, error: 'Validation failed', details: { problems } } }
    if (operation.operationId === 'executeRelay') return execute(operation, body)
    if (operation.operationId === 'getOperation') return readOperation(path.split('/').at(-1))
    if (operation.operationId === 'estimateRelay') return estimate(body)
    if (operation.operationId === 'constructTransaction') return body.mode === 'token_pay' ? constructPair(body) : constructTransfer(body)
    if (operation.operationId === 'listOperations') return listOperations(path)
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
    let failing
    const reply = (status, value, headers = {}) => {
      if (failing?.noAnswer) return
      response.writeHead(status, { 'content-type': 'application/json', 'x-railway-request-id': randomUUID(), ...shopHeaders, ...headers })
      if (failing?.lost !== 'answer') return response.end(JSON.stringify(isShop ? { ...value, standIn: NOTICE } : value))
      response.write('{"ok":')
      setTimeout(() => response.destroy(), 20)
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
    if (path === '/__operations') {
      operationList = body?.count === undefined ? undefined : body
      return reply(200, {})
    }
    if (path === '/__checkout') {
      energyShop.script(body?.steps)
      return reply(200, {})
    }
    if (path === '/__price') {
      const changed = energyShop.setPrice(body?.sun)
      return reply(changed.status, changed.body)
    }
    if (path === '/__clock') {
      const moved = energyShop.forward(body?.forwardSeconds)
      return reply(moved.status, moved.body)
    }
    // The price of burning, as a TRON node answers it.
    if (path === '/wallet/getchainparameters') return reply(200, { chainParameter: [{ key: 'getEnergyFee', value: 100 }] })
    const entry = { method: request.method, path, body, userAgent: request.headers['user-agent'], withKey: 'x-api-key' in request.headers }
    log.push(entry)
    if (failure.times > 0) {
      failure.times -= 1
      failing = failure
      if (failure.lost === 'request') return request.socket.destroy()
      if (failure.status) {
        const headers = failure.retryAfter === undefined ? {} : { 'retry-after': String(failure.retryAfter) }
        const refusal = { ok: false, error: failure.error ?? 'TEST_FAILURE', message: 'Asked for with /__fail' }
        return reply(failure.status, failure.body ?? refusal, headers)
      }
      if (failure.delayMs) await sleep(failure.delayMs)
    }
    const operation = operationFor(request.method, path)
    if (operation?.operationId === 'streamOperation' && request.headers['x-api-key'] === TEST_KEY) {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const event = (id, status) => `data: ${JSON.stringify({ id, payload: { operationId: 'x', status }, timestamp: 1 })}\n\n`
      return response.end(`:heartbeat\n\n${event('chain_relayers.operation.progressed', 'executing')}${event('chain_relayers.operation.completed', 'completed')}`)
    }
    const result = isShop ? energyShop.answer({ method: request.method, path, body }) : answer({ method: request.method, path, headers: request.headers, body })
    entry.status = result.status
    reply(result.status, result.body)
  })
  return new Promise((done) => server.listen(port, () => done({ server, url: `http://127.0.0.1:${server.address().port}/api` })))
}

if (isMain(import.meta.url)) {
  const { url } = await startMockApi(Number(process.env.PORT ?? 4010))
  console.log(url)
  console.log(NOTICE)
}
