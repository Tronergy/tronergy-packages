// Runs the deposit workflow inside the real n8n Docker image, called by a small deposit tracker. Needs Docker.
// The transfers and the price come from a stand-in on this computer. Each run is a new n8n process with the same database.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const IMAGE = process.env.N8N_IMAGE ?? 'docker.n8n.io/n8nio/n8n:3.7.5'
const HOST = 'host.docker.internal'
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
const WALLET = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8'
const OTHER_WALLET = 'TFSKZ2g1YSvcZPKirGjN8m3xEus47MpCta'
const STRANGER = 'TAbVPKWCJpKZXJA9PHTYoFTimVXNpHZWu3'
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'))
const template = readJson('n8n-template/deposit-sweep-decision.json')
const folder = mkdtempSync(join(tmpdir(), 'tronergy-n8n-deposits-'))

const n8n = (...args) =>
  new Promise((done) => {
    const flags = ['run', '--rm', `--add-host=${HOST}:host-gateway`, '-v', `${folder}:/home/node/.n8n`, '-e', 'N8N_DIAGNOSTICS_ENABLED=false', '--entrypoint', 'n8n', IMAGE]
    execFile('docker', [...flags, ...args], { maxBuffer: 1e8 }, (error, stdout, stderr) => done({ status: error ? error.code : 0, text: stdout + stderr }))
  })
async function execute(id) {
  const { text } = await n8n('execute', `--id=${id}`, '--rawOutput')
  const json = /^\{$[\s\S]*?^\}$/m.exec(text)
  assert.ok(json, text)
  return JSON.parse(json[0]).data.resultData
}
const outputOf = ({ runData }, name) => (runData[name]?.[0].data.main[0] ?? []).map(({ json }) => json)

const world = {}
beforeEach(() => Object.assign(world, { transfers: [], priceFails: false, priceRequests: [] }))
let ids = 0
/** A transfer as TronScan gives it. */
const transfer = (usdt, changes = {}) => ({
  transaction_id: String((ids += 1)).padStart(64, 'e'), to_address: WALLET, contract_address: USDT, quant: String(Math.round(usdt * 1e6)),
  confirmed: true, contractRet: 'SUCCESS', finalResult: 'SUCCESS', revert: false, tokenInfo: { tokenAbbr: 'USDT', tokenDecimal: 6 }, ...changes,
})
/** What the tracker gets back: "verdict amount". */
async function track(tracker = 'tracker') {
  const result = await execute(tracker)
  assert.equal(result.error, undefined, JSON.stringify(result.error))
  return outputOf(result, 'Decide on deposits').filter(({ verdict }) => verdict)
}
const short = (answers) => answers.map(({ verdict, amountUsdt }) => `${verdict} ${amountUsdt}`).sort()

let server
before(async () => {
  server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const reply = (status, value) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
    if (request.url === '/transfers') return reply(200, { token_transfers: world.transfers })
    world.priceRequests.push({ method: request.method, url: request.url, headers: request.headers, body })
    if (world.priceFails) return reply(503, { ok: false, error: 'PRICE_UNAVAILABLE' })
    const feed = readJson('fixtures/getPriceFeed.json').body
    feed.usdtTransfer.existingRecipient.totalTrx = '2.000000'
    feed.usdtTransfer.inactiveSenderActivationTrx = '1.000000'
    return reply(200, feed)
  })
  await new Promise((done) => server.listen(0, done))
  const local = `http://${HOST}:${server.address().port}`

  const decision = (id, rules = {}) => {
    const workflow = structuredClone(template)
    const node = (name) => workflow.nodes.find((candidate) => candidate.name === name)
    node('Get the live price').parameters.url = `${local}/price-feed`
    node('Get the live price').waitBetweenTries = 100
    for (const assignment of node('Your rules').parameters.assignments.assignments) {
      assignment.value = { trxPriceUsdt: 0.3, ...rules }[assignment.name] ?? assignment.value
    }
    return { id, active: false, ...workflow }
  }
  // The same nodes as the public "USDT and TRC20 wallet tracker" template: read, then split into "Transfers".
  const tracker = (id, calls, after = []) => {
    const nodes = [
      { name: 'Start', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, parameters: {} },
      { name: 'Read', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, parameters: { url: `${local}/transfers`, options: {} } },
      { name: 'Split', type: 'n8n-nodes-base.splitOut', typeVersion: 1, parameters: { fieldToSplitOut: 'token_transfers', options: { destinationFieldName: 'Transfers' } } },
      ...after,
      { name: 'Decide on deposits', type: 'n8n-nodes-base.executeWorkflow', typeVersion: 1.2, parameters: { workflowId: { __rl: true, mode: 'id', value: calls }, options: {} } },
    ].map((node, index) => ({ id: `${id}-${index}`, position: [index * 200, 0], ...node }))
    return {
      id, name: id, active: false, settings: { executionOrder: 'v1' }, nodes,
      connections: Object.fromEntries(nodes.slice(0, -1).map(({ name }, index) => [name, { main: [[{ node: nodes[index + 1].name, type: 'main', index: 0 }]] }])),
    }
  }
  // Shortened copies of two nodes of template 2053, read from its public JSON on 25 December 2026.
  const filter = {
    name: 'Filter', type: 'n8n-nodes-base.filter', typeVersion: 1,
    parameters: { conditions: { string: [{ value1: '={{ $json.Transfers.to_address }}', value2: WALLET, operation: 'regex' }] } },
  }
  const finalResults = {
    name: 'Final Results', type: 'n8n-nodes-base.set', typeVersion: 3.2,
    parameters: {
      include: 'none', options: {},
      fields: { values: [{ name: 'To Address', stringValue: '={{ $json.Transfers.to_address }}' }, { name: 'Amount', stringValue: '={{ $json.Transfers.quant }}' }] },
    },
  }
  const byHand = decision('by-hand')
  byHand.nodes = byHand.nodes.filter(({ name }) => name !== 'When a tracker finds deposits') // the command line would start there
  delete byHand.connections['When a tracker finds deposits']
  writeFileSync(join(folder, 'workflows.json'), JSON.stringify([
    decision('decision'), tracker('tracker', 'decision'), byHand,
    tracker('after-filter', 'decision', [filter]), tracker('after-final-results', 'decision', [filter, finalResults]),
    decision('own-wallets', { receivingWallets: `${WALLET}, ${OTHER_WALLET}` }), tracker('tracker-own-wallets', 'own-wallets'),
    decision('wrong-wallets', { receivingWallets: `${WALLET}, my main wallet` }), tracker('tracker-wrong-wallets', 'wrong-wallets'),
    decision('active', { depositWalletsAreActivated: true }), tracker('tracker-active', 'active'),
    decision('no-rule', { trxPriceUsdt: 0 }), tracker('tracker-no-rule', 'no-rule'),
  ]))
  chmodSync(folder, 0o777)
  const { status, text } = await n8n('import:workflow', '--input=/home/node/.n8n/workflows.json')
  assert.equal(status, 0, text)
  for (const id of ['decision', 'own-wallets', 'wrong-wallets', 'active', 'no-rule']) {
    const published = await n8n('publish:workflow', `--id=${id}`)
    assert.equal(published.status, 0, published.text)
  }
  // A workflow that is published on the command line can be called after the next start of n8n.
  const container = `tronergy-n8n-deposits-${process.pid}`
  const docker = (...args) => new Promise((done) => execFile('docker', args, (_, stdout, stderr) => done(stdout + stderr)))
  await docker('run', '-d', '--name', container, '-v', `${folder}:/home/node/.n8n`, '-e', 'N8N_DIAGNOSTICS_ENABLED=false', IMAGE)
  for (let waited = 0; !(await docker('logs', container)).includes('Editor is now accessible'); waited += 1) {
    assert.ok(waited < 240, 'n8n did not start')
    await sleep(500)
  }
  await docker('stop', container)
  await docker('rm', '-f', container)
})
after(async () => {
  server.close()
  // On Linux the files belong to the user of the container, so only a container may delete them.
  await new Promise((done) => execFile('docker', ['run', '--rm', '--user', '0', '-v', `${folder}:/data`, '--entrypoint', 'find', IMAGE, '/data', '-mindepth', '1', '-delete'], done))
  rmSync(folder, { recursive: true, force: true })
})

test('the template has no node that could send, sign or store, and holds no private data', () => {
  const types = template.nodes.map(({ type }) => type.replace('n8n-nodes-base.', ''))
  const harmless = ['stickyNote', 'executeWorkflowTrigger', 'manualTrigger', 'code', 'set', 'if', 'httpRequest', 'removeDuplicates', 'noOp', 'merge']
  assert.deepEqual(types.filter((type) => !harmless.includes(type)), [])
  const [request, ...others] = template.nodes.filter(({ type }) => type.endsWith('.httpRequest'))
  assert.equal(others.length, 0)
  assert.deepEqual([request.parameters.method, request.parameters.url], [undefined, 'https://apiv2.tronergy.io/api/relayer_tron/public/price-feed'])
  assert.ok(template.nodes.every(({ credentials }) => credentials === undefined))
  assert.deepEqual([...new Set(JSON.stringify(template).match(/\bT[1-9A-HJ-NP-Za-km-z]{33}\b/g))].sort(), [WALLET, USDT].sort())
})

test('the invented deposits show each result once', async () => {
  const result = await execute('by-hand')
  assert.equal(result.error, undefined, JSON.stringify(result.error))
  assert.deepEqual(short(outputOf(result, 'Answer to your tracker')), ['low_value 3', 'unconfirmed 250', 'worth_moving 250'])
})

test('confirmed, low, unconfirmed, repeated, failed and false deposits', async () => {
  const large = transfer(100)
  const pending = transfer(200, { confirmed: false })
  world.transfers = [
    large, large, transfer(5), pending,
    transfer(300, { finalResult: 'OUT_OF_ENERGY' }), transfer(400, { revert: true }),
    transfer(500, { contract_address: 'TFSKZ2g1YSvcZPKirGjN8m3xEus47MpCta' }), // calls itself USDT
  ]
  const answers = await track()
  assert.deepEqual(short(answers), ['low_value 5', 'not_a_deposit 300', 'not_a_deposit 400', 'not_a_deposit 500', 'unconfirmed 200', 'worth_moving 100'])
  // By hand: 2 TRX for the transfer and 1 TRX for a new wallet, at 0.3 USDT for each TRX.
  const worth = answers.find(({ verdict }) => verdict === 'worth_moving')
  assert.deepEqual([worth.moveCostTrx, worth.moveCostUsdt, worth.costPercent], [3, 0.9, 0.9])
  assert.equal(answers.find(({ verdict }) => verdict === 'low_value').costPercent, 18)

  assert.equal(world.priceRequests.length, 1, 'one price for all deposits')
  const [{ method, url, body, headers }] = world.priceRequests
  assert.deepEqual([method, url, body], ['GET', '/price-feed', ''])
  assert.doesNotMatch(JSON.stringify(headers), /TJRab|eeee|100000000/)

  world.transfers = [large, { ...pending, confirmed: true }]
  assert.deepEqual(short(await track()), ['worth_moving 200'], 'the seen one is gone, the pending one is decided now')
  assert.deepEqual(short(await track()), [], 'nothing is new')
})

test('without a price the run fails and the deposit is not lost', async () => {
  world.transfers = [transfer(70)]
  world.priceFails = true
  const { error } = await execute('tracker')
  assert.ok(error, 'the run must fail')
  assert.equal(world.priceRequests.length, 3)
  world.priceFails = false
  assert.deepEqual(short(await track()), ['worth_moving 70'])
})

test('the limit itself is still worth it, and the balance of the wallet counts', async () => {
  world.transfers = [transfer(18), transfer(17.9), transfer(1, { walletBalanceUsdt: 90 })]
  assert.deepEqual(short(await track()), ['low_value 17.9', 'worth_moving 1', 'worth_moving 18'])
})

test('wallets that are in use cost no activation, and the TronGrid format works', async () => {
  const fromTronGrid = { transaction_id: 'ab'.repeat(32), token_info: { address: USDT, decimals: 6, symbol: 'USDT' }, to: WALLET, type: 'Transfer', value: '12000000' }
  world.transfers = [fromTronGrid]
  assert.deepEqual(short(await track('tracker-active')), ['unconfirmed 12'], 'TronGrid does not say that it is final')
  world.transfers = [{ ...fromTronGrid, confirmed: true }]
  const [answer] = await track('tracker-active')
  assert.deepEqual([answer.verdict, answer.moveCostTrx, answer.costPercent], ['worth_moving', 2, 5])
})

test('an approval, an unknown type and an impossible amount are never deposits', async () => {
  // The first one is as TronGrid answered on 25 December 2026, also with only_to=true: an approval without a limit.
  const approval = {
    transaction_id: 'bedbce0a2f8d5a5aa5d73705ded61714952580ee77cd4c37e8b75ced8c038800', token_info: { symbol: 'USDT', address: USDT, decimals: 6, name: 'Tether USD' },
    from: STRANGER, to: WALLET, type: 'Approval', value: '115792089237316195423570985008687907853269984665640564039457584007913129639935', confirmed: true,
  }
  world.transfers = [
    approval, { ...approval, transaction_id: 'c1'.repeat(32), value: '50000000' },
    transfer(60, { event_type: 'Approval' }), transfer(61, { type: '' }), transfer(100_000_000_001), transfer(62, { walletBalanceUsdt: 1e30 }),
    transfer(63, { type: 'Transfer', event_type: 'Transfer' }),
  ]
  const answers = await track()
  assert.deepEqual(answers.filter(({ verdict }) => verdict !== 'not_a_deposit').map(({ verdict, amountUsdt }) => [verdict, amountUsdt]), [['worth_moving', 63]])
  assert.equal(answers.length, 7)
  assert.match(answers.find(({ txId }) => txId === approval.transaction_id).reason, /Approval, not a Transfer/)
  assert.match(answers.find(({ amountUsdt }) => amountUsdt === 100_000_000_001).reason, /more than all USDT on TRON/)
})

test('with your own wallets, an outgoing transfer is dropped; without them the answer says that direction was not checked', async () => {
  const [incoming, second, outgoing] = [transfer(81), transfer(82, { to_address: OTHER_WALLET, confirmed: false }), transfer(83, { to_address: STRANGER })]
  world.transfers = [incoming, second, outgoing]
  const checked = await track('tracker-own-wallets')
  assert.deepEqual(short(checked), ['unconfirmed 82', 'worth_moving 81'])
  assert.ok(checked.every(({ directionChecked, reason }) => directionChecked === true && !/Direction/.test(reason)))

  const unchecked = await track()
  assert.deepEqual(short(unchecked), ['unconfirmed 82', 'worth_moving 81', 'worth_moving 83'])
  assert.ok(unchecked.every(({ directionChecked, reason }) => directionChecked === false && /Direction was not checked/.test(reason)))

  world.transfers = [outgoing]
  assert.deepEqual(await track('tracker-own-wallets'), [])
  world.transfers = [incoming]
  assert.match(JSON.stringify((await execute('tracker-wrong-wallets')).error), /my main wallet/, 'a typing error must not drop deposits in silence')
})

test('in template 2053 the call works after "Filter" and not after "Final Results"', async () => {
  world.transfers = [transfer(91), transfer(92, { to_address: STRANGER })]
  assert.deepEqual((await track('after-final-results')).map(({ verdict }) => verdict), ['not_a_deposit'])
  assert.deepEqual(short(await track('after-filter')), ['worth_moving 91'])
})

test('a missing TRX price is an error and not a decision', async () => {
  world.transfers = [transfer(100)]
  const { error } = await execute('tracker-no-rule')
  assert.match(JSON.stringify(error), /Set maxCostPercent and trxPriceUsdt above 0/)
})
