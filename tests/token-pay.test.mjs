// A wallet takes its fee in USDT: two signed transfers in one relay, against the stand-in. No key, no funds.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { TronWeb } from 'tronweb'
import { FAILING_ADDRESS, startMockApi, TEST_KEY, TEST_WALLET } from './mock-api.mjs'

const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
const RECIPIENT = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8'
const FEE_ADDRESS = TronWeb.address.fromPrivateKey('11'.repeat(32))
const tronWeb = new TronWeb({ fullHost: 'http://127.0.0.1:1' })
const to = (address, units) => [{ type: 'address', value: address }, { type: 'uint256', value: units }]

let api
before(async () => {
  api = await startMockApi()
})
after(() => api.server.close())

async function call(path, body) {
  const response = await fetch(`${api.url}/chain_relayers/portal/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', 'x-api-key': TEST_KEY },
    body: body && JSON.stringify(body),
  })
  return { http: response.status, ...(await response.json()) }
}
const build = (recipient, changed = {}) => call('construct-tx', {
  chain: 'tron', mode: 'token_pay', senderAddress: TEST_WALLET.address, contractAddress: USDT, functionSelector: 'transfer(address,uint256)',
  parameter: to(recipient, '25000000'), feeTokenContract: USDT, feeAmountSun: '1500000', feeRecipient: FEE_ADDRESS, ...changed,
})
async function signed(recipient) {
  const { unsignedTxs } = await build(recipient)
  const [fee, user] = await Promise.all(unsignedTxs.map(({ tx }) => tronWeb.trx.sign(tx, TEST_WALLET.privateKey)))
  return { fee_signed_tx: fee, user_signed_tx: user, fee_recipient: FEE_ADDRESS }
}
const execute = (payload) => call('execute', { chain: 'tron', mode: 'token_pay', idempotencyKey: randomUUID(), payload })
async function result(operationId) {
  await call(`operations/${operationId}`)
  return (await call(`operations/${operationId}`)).operation
}

test('the two transactions are the fee and the transfer, and one wallet can sign both', async () => {
  const { unsignedTxs } = await build(RECIPIENT)
  assert.deepEqual(unsignedTxs.map(({ id }) => id), ['fee_tx', 'user_tx'])
  const payload = await signed(RECIPIENT)
  const { operationId, http } = await execute(payload)
  assert.equal(http, 202)
  const operation = await result(operationId)
  assert.deepEqual([operation.status, operation.txHash, operation.txHashSecondary], ['completed', payload.user_signed_tx.txID, payload.fee_signed_tx.txID])
})

test('a transfer that fails after the fee says that the fee was paid', async () => {
  const payload = await signed(FAILING_ADDRESS)
  const operation = await result((await execute(payload)).operationId)
  assert.deepEqual([operation.status, operation.txHash, operation.feePaid, operation.feeTxHash], ['failed', null, true, payload.fee_signed_tx.txID])
})

test('a wrong fee address, a missing signature and the same transaction twice are refused', async () => {
  const payload = await signed(RECIPIENT)
  assert.equal((await execute({ ...payload, fee_recipient: RECIPIENT })).error, 'FEE_RECIPIENT_MISMATCH')
  assert.equal((await execute({ ...payload, user_signed_tx: { ...payload.user_signed_tx, signature: [] } })).error, 'TX_DECODE_FAILED')
  assert.equal((await execute({ ...payload, user_signed_tx: payload.fee_signed_tx })).error, 'TX_DECODE_FAILED')
})

test('a request without the fee gets the answer of the real API', async () => {
  assert.equal((await build(RECIPIENT, { feeTokenContract: undefined })).error, 'Missing fee token contract')
  assert.equal((await build(RECIPIENT, { feeAmountSun: undefined })).error, 'Missing fee amount')
  assert.equal((await build(RECIPIENT, { feeRecipient: undefined })).http, 422)
})

test('the estimate counts the energy of both transfers, and more for a receiver without USDT', async () => {
  const estimate = (recipient) => call('estimate', {
    chain: 'tron', mode: 'token_pay',
    payload: {
      fee_contract_address: USDT, fee_function_selector: 'transfer(address,uint256)', fee_parameter: to(FEE_ADDRESS, '1000000'), fee_user_address: TEST_WALLET.address,
      user_contract_address: USDT, user_function_selector: 'transfer(address,uint256)', user_parameter: to(recipient, '25000000'), user_user_address: TEST_WALLET.address,
    },
  })
  const [known, fresh] = [await estimate(RECIPIENT), await estimate(FAILING_ADDRESS)]
  assert.deepEqual([known.breakdown.energyAmount, fresh.breakdown.energyAmount], [128_570, 194_570])
  assert.ok(Number(fresh.estimatedCostUsd) > Number(known.estimatedCostUsd))
})
