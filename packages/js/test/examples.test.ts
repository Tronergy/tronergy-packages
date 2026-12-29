// Runs the examples as they are, against the stand-ins for the API, the TRON node and Telegram.
import { type ChildProcess, spawn } from 'node:child_process'
import { createHmac, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type MockNode, startMockNode } from 'tron-mock-node'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'
import { FAILING_ADDRESS, RECIPIENT, TEST_KEY, TEST_WALLET, useMockApi } from './mock.js'

const mock = useMockApi()
const running: ChildProcess[] = []
afterEach(() => {
  for (const child of running.splice(0)) child.kill()
})

function start(file: string, environment: Record<string, string>) {
  const env = { PATH: process.env.PATH, TRONERGY_API_URL: mock.url(), TRONERGY_API_KEY: TEST_KEY, ...environment }
  const child = spawn(process.execPath, [file], { env })
  running.push(child)
  const output = { text: '' }
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (output.text += chunk))
  const ended = new Promise<number | null>((done) => child.on('close', done))
  return { output, ended }
}
const example = (name: string, environment: Record<string, string> = {}) =>
  start(fileURLToPath(new URL(`../examples/${name}`, import.meta.url)), environment)

async function until<Value>(read: () => Promise<Value | undefined> | Value | undefined): Promise<Value> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const value = await read()
    if (value !== undefined) return value
    await new Promise((done) => setTimeout(done, 50))
  }
  throw new Error('It did not happen in time')
}

test('price.cjs', async () => {
  const { output, ended } = example('price.cjs')
  expect(await ended, output.text).toBe(0)
  expect(output.text).toMatch(/costs \d+\.\d+ TRX/)
})

test('send-usdt.mjs signs with TronWeb and waits for the result', async () => {
  const { output, ended } = example('send-usdt.mjs', { SENDER_PRIVATE_KEY: TEST_WALLET.privateKey, RECIPIENT })
  expect(await ended, output.text).toBe(0)
  expect(output.text).toMatch(/tronscan\.org\/#\/transaction\/[0-9a-f]{64}/)
  const log = await mock.log()
  expect(log.find(({ path }) => path.endsWith('/execute'))?.body.payload.signed_tx.signature).toHaveLength(1)
  expect(JSON.stringify(log)).not.toContain(TEST_WALLET.privateKey)
})

test.each([
  { errorCode: 'BROADCAST_OUTCOME_UNKNOWN', retryable: false, txHash: null, safe: false },
  { errorCode: 'X', retryable: false, txHash: 'ef'.repeat(32), safe: false },
  { errorCode: 'NO_PROVIDER', retryable: true, txHash: null, safe: true },
])('send-usdt.mjs says whether it is safe to send again: %o', async ({ safe, ...outcome }) => {
  const operation = { id: 'x', mode: 'sponsored_broadcast', createdAt: '', status: 'failed', ...outcome }
  const api = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    if (request.method === 'GET') return response.end(JSON.stringify({ ok: true, operation }))
    const headers = { 'x-api-key': TEST_KEY, 'content-type': 'application/json' }
    const answer = await fetch(mock.url() + request.url, { method: 'POST', headers, body })
    return response.end(await answer.text())
  })
  await new Promise<void>((done) => api.listen(0, '127.0.0.1', done))
  try {
    const { output, ended } = example('send-usdt.mjs', {
      SENDER_PRIVATE_KEY: TEST_WALLET.privateKey,
      RECIPIENT,
      TRONERGY_API_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
    })
    expect(await ended).toBe(1)
    expect(output.text).toContain(outcome.errorCode)
    expect(output.text.includes('It is safe to send again')).toBe(safe)
    expect(output.text.includes('The USDT may have moved')).toBe(!safe)
    expect(output.text).not.toContain('Not sent')
    if (outcome.txHash) expect(output.text).toContain(outcome.txHash)
  } finally {
    api.closeAllConnections()
    api.close()
  }
})

test('buy-energy.mjs tells the buyer what to pay and reports a refund', async () => {
  await mock.checkout([{ status: 'paid', payment: 'delivered' }])
  const bought = example('buy-energy.mjs', { RECIPIENT })
  expect(await bought.ended, bought.output.text).toBe(0)
  const [, id = '', accessToken = ''] = /^Order (\S+), access token (\S+)$/m.exec(bought.output.text) ?? []
  const order = await mock.client().checkout.getOrder(id, accessToken)
  expect(bought.output.text).toContain(
    `Send exactly ${order.amountTrx} TRX to ${order.payTo} before ${order.expiresAt}`,
  )
  expect(bought.output.text).toContain(`65000 energy is on ${RECIPIENT}`)
  await mock.checkout([{ status: 'paid', payment: 'credited', creditReason: 'underpaid' }])
  const refunded = example('buy-energy.mjs', { RECIPIENT })
  expect(await refunded.ended).toBe(1)
  expect(refunded.output.text).toContain('underpaid')
})

test('telegram-bot.mjs answers /price', async () => {
  const sent: { chat_id: number; text: string }[] = []
  const updates = ['/price', 'hello', '/start'].map((text, index) => ({
    update_id: index + 1,
    message: { text, chat: { id: 7 } },
  }))
  const telegram = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request) text += chunk
    const body = JSON.parse(text)
    let result: unknown = {}
    if (request.url?.endsWith('/sendMessage')) sent.push(body)
    else {
      result = updates.filter(({ update_id }) => update_id >= body.offset)
      if (body.offset > updates.length) await new Promise((done) => setTimeout(done, 100))
    }
    response.end(JSON.stringify({ ok: true, result }))
  })
  await new Promise<void>((done) => telegram.listen(0, '127.0.0.1', done))
  const { port } = telegram.address() as AddressInfo
  try {
    example('telegram-bot.mjs', { TELEGRAM_BOT_TOKEN: 'test', TELEGRAM_API: `http://127.0.0.1:${port}` })
    await until(() => (sent.length >= 2 ? true : undefined))
    expect(sent).toMatchObject([{ chat_id: 7 }, { chat_id: 7, text: 'Send /price for the live price.' }])
    expect(sent[0]?.text).toMatch(/\d+\.\d+ TRX to an address that holds USDT/)
    expect(sent[0]?.text).toContain('never used on TRON, add 1.000000 TRX once')
    expect((await mock.log()).map(({ path }) => path)).toEqual(['/relayer_tron/public/price-feed'])
  } finally {
    telegram.closeAllConnections()
    telegram.close()
  }
})

describe('payout-server.mjs', () => {
  // Not the public TRON node: it blocks an address for some seconds after too many requests.
  let tron: MockNode
  beforeAll(async () => {
    tron = await startMockNode({ accounts: { [TEST_WALLET.address]: { usdt: '1000' }, [RECIPIENT]: { usdt: '1' } } })
  })
  afterAll(() => tron.close())

  const authorization = 'Bearer a long random text'
  const freePort = () =>
    new Promise<number>((done) => {
      const server = createServer().listen(0, '127.0.0.1', () => {
        const { port } = server.address() as AddressInfo
        server.close(() => done(port))
      })
    })

  async function startServer(privateKey = TEST_WALLET.privateKey) {
    const [port, nodePort] = [await freePort(), await freePort()]
    const folder = mkdtempSync(join(tmpdir(), 'tronergy-js-payouts-'))
    // Passes requests on to the mock node, but keeps every broadcast.
    start(fileURLToPath(new URL('../../../tests/no-broadcast-node.mjs', import.meta.url)), {
      PORT: String(nodePort),
      TRON_UPSTREAM: tron.url,
    })
    const node = `http://127.0.0.1:${nodePort}`
    await until(() => fetch(`${node}/__broadcasts`).catch(() => undefined))
    const { output } = example('payout-server.mjs', {
      SENDER_PRIVATE_KEY: privateKey,
      PAYOUT_TOKEN: 'a long random text',
      PAYOUT_DIR: folder,
      TRONERGY_WEBHOOK_SECRET: 'whsec_test',
      TRON_NODE: node,
      PORT: String(port),
      RECEIPT_INTERVAL_MS: '50',
    })
    await until(() => (output.text.includes('Ready') ? true : undefined))
    const url = `http://127.0.0.1:${port}`
    const order = (body: object, headers: Record<string, string> = { authorization }) =>
      fetch(`${url}/payouts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      })
    const finished = (id: string) =>
      until(async () => {
        const payout = await (await fetch(`${url}/payouts/${id}`, { headers: { authorization } })).json()
        return ['started', 'sending', 'broadcast'].includes(payout.status) ? undefined : payout
      })
    const statusOf = (id: string, status: string) =>
      until(async () => {
        const payout = await (await fetch(`${url}/payouts/${id}`, { headers: { authorization } })).json()
        return payout.status === status ? payout : undefined
      })
    const chain = (state: object) => fetch(`${node}/__state`, { method: 'POST', body: JSON.stringify(state) })
    const broadcasts = async () => (await fetch(`${node}/__broadcasts`)).json()
    return {
      url,
      output,
      order,
      finished,
      statusOf,
      chain,
      broadcasts,
      remove: () => rmSync(folder, { recursive: true }),
    }
  }

  test('rents, then sends once, and the same ID never pays again', async () => {
    const { order, finished, statusOf, chain, broadcasts, output, remove } = await startServer()
    const payout = { id: randomUUID(), recipient: RECIPIENT, amount: '1.5' }
    expect((await order(payout)).status).toBe(202)
    await statusOf(payout.id, 'broadcast')
    await new Promise((done) => setTimeout(done, 300))
    await statusOf(payout.id, 'broadcast')
    await chain({ outcome: 'SUCCESS' })
    const result = await finished(payout.id)
    expect(result, output.text).toMatchObject({ status: 'sent', txID: expect.stringMatching(/^[0-9a-f]{64}$/) })
    const [transaction, ...others] = await broadcasts()
    expect(others).toEqual([])
    expect(transaction.txID).toBe(result.txID)
    expect(BigInt(`0x${transaction.raw_data.contract[0].parameter.value.data.slice(-64)}`)).toBe(1_500_000n)
    const execute = (await mock.log()).find(({ path }) => path.endsWith('/execute'))
    expect(execute?.body).toMatchObject({ idempotencyKey: payout.id, payload: { energy_amount: 65_000 } })

    const again = await order(payout)
    expect([again.status, await again.json()]).toEqual([200, result])
    expect((await order({ ...payout, amount: '2' })).status).toBe(409)
    expect(await broadcasts()).toEqual([])
    expect(await mock.log()).toEqual([])
    remove()
  })

  test('a transfer that failed on the blockchain is never called sent', async () => {
    const { order, finished, chain, remove } = await startServer()
    await chain({ outcome: 'FAILED' })
    const id = randomUUID()
    await order({ id, recipient: RECIPIENT, amount: '1' })
    expect(await finished(id)).toMatchObject({ status: 'check', error: 'OUT_OF_ENERGY' })
    remove()
  })

  test('sends no USDT when the energy does not arrive', async () => {
    const wallet = (await import('../../../tests/mock-api.mjs')).WALLET_WITHOUT_ENERGY
    const { order, finished, broadcasts, remove } = await startServer(wallet.privateKey)
    expect(wallet.address).toBe(FAILING_ADDRESS)
    const id = randomUUID()
    await order({ id, recipient: RECIPIENT, amount: '1' })
    expect(await finished(id)).toMatchObject({ status: 'failed', error: 'ENERGY_NOT_DELIVERED' })
    expect(await broadcasts()).toEqual([])
    remove()
  })

  test('refuses strangers, wrong input and webhooks that are not ours', async () => {
    const { url, order, output, remove } = await startServer()
    const payout = { id: randomUUID(), recipient: RECIPIENT, amount: '1' }
    expect((await order(payout, { authorization: 'Bearer wrong' })).status).toBe(401)
    for (const wrong of [{ id: '../../x' }, { recipient: 'T123' }, { amount: 1 }, { amount: '1e3' }]) {
      expect((await order({ ...payout, ...wrong })).status).toBe(422)
    }
    expect(await mock.log()).toEqual([])
    const body = JSON.stringify({ id: 'event-1', type: 'operation.completed', createdAt: '', data: {} })
    const timestamp = String(Math.floor(Date.now() / 1000))
    const signature = `v1=${createHmac('sha256', 'whsec_test').update(`${timestamp}.${body}`).digest('hex')}`
    const send = (value: string) =>
      fetch(`${url}/webhooks/tronergy`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-tronergy-timestamp': timestamp,
          'x-tronergy-signature': value,
        },
        body,
      })
    expect((await send(signature)).status).toBe(204)
    expect((await send(signature.replace(/.$/, (last) => (last === '0' ? '1' : '0')))).status).toBe(400)
    await until(() => (output.text.includes('operation.completed event-1') ? true : undefined))
    remove()
  })
})
