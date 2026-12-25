// Runs the packed n8n node and the price alert template inside the real n8n Docker image.
// Both talk to local stand-ins for the Tronergy API and for Telegram. Needs Docker.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { startMockApi, TEST_KEY } from './mock-api.mjs'

const IMAGE = process.env.N8N_IMAGE ?? 'docker.n8n.io/n8nio/n8n:3.7.5'
const HOST = 'host.docker.internal'
const ADD_HOST = `--add-host=${HOST}:host-gateway`
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const PACKAGE = join(ROOT, 'packages/n8n-nodes-tronergy')
const ADDRESS = 'TJ3acYsMjtPQSAGBURpwKqWcx5DsemLsCQ'
const CONTAINER = `tronergy-n8n-test-${process.pid}`
const folder = mkdtempSync(join(tmpdir(), 'tronergy-n8n-'))
const recorded = (name) => JSON.parse(readFileSync(join(ROOT, `fixtures/${name}.json`), 'utf8')).body
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))

// Not the sync version: the stand-in servers live in this process and must keep answering.
const docker = (...args) =>
  new Promise((done) => {
    execFile('docker', args, { maxBuffer: 1e8 }, (error, stdout, stderr) => done({ status: error ? error.code : 0, stdout, stderr }))
  })
const n8nOnce = (...args) =>
  docker('run', '--rm', ADD_HOST, '-v', `${folder}:/home/node/.n8n`, '-e', 'N8N_DIAGNOSTICS_ENABLED=false', '--entrypoint', 'n8n', IMAGE, ...args)
const executeWorkflow = async (id) => {
  const { stdout, stderr } = await n8nOnce('execute', `--id=${id}`, '--rawOutput')
  const json = /^\{$[\s\S]*?^\}$/m.exec(stdout)
  assert.ok(json, stdout + stderr)
  return JSON.parse(json[0]).data.resultData
}

const logs = async () => {
  const { stdout, stderr } = await docker('logs', CONTAINER)
  return stdout + stderr
}
async function startN8n() {
  await docker('run', '-d', ADD_HOST, '--name', CONTAINER, '-v', `${folder}:/home/node/.n8n`, '-e', 'N8N_DIAGNOSTICS_ENABLED=false', IMAGE)
  for (let waited = 0; !(await logs()).includes('Editor is now accessible'); waited += 1) {
    assert.ok(waited < 240, 'n8n did not start')
    await sleep(500)
  }
}
const stopN8n = async () => {
  await docker('stop', CONTAINER)
  await docker('rm', '-f', CONTAINER)
}

let api
let priceServer
const market = { priceTrx: 2, failures: 0, telegramFailures: 0, requests: 0, messages: [] }

function startPriceAndTelegram() {
  const server = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request) text += chunk
    const reply = (status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (request.url.includes('/sendMessage')) {
      if (market.telegramFailures > 0) {
        market.telegramFailures -= 1
        return reply(502, { ok: false, description: 'Bad Gateway' })
      }
      market.messages.push(JSON.parse(text))
      return reply(200, { ok: true, result: { message_id: 1 } })
    }
    market.requests += 1
    if (market.failures > 0) {
      market.failures -= 1
      return reply(502, { ok: false })
    }
    const feed = recorded('getPriceFeed')
    feed.usdtTransfer.existingRecipient.totalTrx = market.priceTrx.toFixed(6)
    return reply(200, feed)
  })
  return new Promise((done) => server.listen(0, () => done(server)))
}

const manual = { id: 'start', name: 'Start', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 0], parameters: {} }
const tronergy = (name, parameters, extra = {}) => ({
  id: `id-${name}`, name, type: 'n8n-nodes-tronergy.tronergy', typeVersion: 1, position: [0, 0], parameters,
  credentials: { tronergyApi: { id: 'tronergy-key', name: 'Tronergy' } }, ...extra,
})
const chain = (id, nodes) => ({
  id, name: id, active: false, settings: { executionOrder: 'v1' }, nodes,
  connections: Object.fromEntries(nodes.slice(0, -1).map((node, index) => [
    node.name, { main: [[{ node: nodes[index + 1].name, type: 'main', index: 0 }]] },
  ])),
})

function priceAlert() {
  const workflow = readJson(join(ROOT, 'n8n-template/usdt-price-alert.json'))
  const node = (name) => workflow.nodes.find((candidate) => candidate.name === name)
  node('Every hour').parameters.rule.interval = [{ field: 'seconds', secondsInterval: 3 }]
  node('Get the live price').parameters.url = `http://${HOST}:${priceServer.address().port}/price-feed`
  node('Get the live price').waitBetweenTries = 100
  node('Send Telegram alert').waitBetweenTries = 100
  node('Send Telegram alert').credentials = { telegramApi: { id: 'telegram', name: 'Telegram' } }
  return { id: 'price-alert', active: false, ...workflow }
}

before(async () => {
  api = await startMockApi()
  priceServer = await startPriceAndTelegram()
  const apiPort = api.server.address().port

  mkdirSync(join(folder, 'nodes'), { recursive: true })
  execFileSync('npm', ['run', '-s', 'build'], { cwd: PACKAGE, stdio: 'ignore' })
  const [{ filename, files }] = JSON.parse(execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', folder], { cwd: PACKAGE, encoding: 'utf8' }))
  assert.ok(!files.some(({ path }) => path.endsWith('.tsbuildinfo')))
  execFileSync('npm', ['install', '--prefix', join(folder, 'nodes'), '--omit=peer', '--ignore-scripts', '--no-audit', '--no-fund', join(folder, filename)], { stdio: 'ignore' })
  const installed = join(folder, 'nodes/node_modules/n8n-nodes-tronergy/dist')
  const nodeFile = join(installed, 'nodes/Tronergy/Tronergy.node.js')
  const source = readFileSync(nodeFile, 'utf8')
  assert.ok(source.includes('https://apiv2.tronergy.io/api'))
  writeFileSync(nodeFile, source.replace('https://apiv2.tronergy.io/api', `http://${HOST}:${apiPort}/api`))

  const workflows = [
    chain('rental', [
      manual,
      tronergy('Price', { operation: 'getPrice', energy: 131000 }, { credentials: {} }),
      tronergy('Estimate', { operation: 'estimateRental', address: ADDRESS, energy: 65000 }),
      tronergy('Rent', { operation: 'rentEnergy', address: ADDRESS, energy: 65000 }),
      tronergy('Rent with key', { operation: 'rentEnergy', address: ADDRESS, energy: 65000, idempotencyKey: '00000000-0000-4000-8000-000000000001' }),
      tronergy('Pending', { operation: 'getOperation', operationId: "={{ $('Rent').item.json.operationId }}" }),
      tronergy('Done', { operation: 'getOperation', operationId: "={{ $('Rent').item.json.operationId }}" }),
      tronergy('Balance', { operation: 'getBalance' }),
    ]),
    chain('retry', [
      manual,
      tronergy('Rent', { operation: 'rentEnergy', address: ADDRESS, energy: 65000 }, { retryOnFail: true, maxTries: 3, waitBetweenTries: 10 }),
    ]),
    chain('too-small', [manual, tronergy('Rent', { operation: 'rentEnergy', address: ADDRESS, energy: 100 })]),
    priceAlert(),
  ]
  writeFileSync(join(folder, 'workflows.json'), JSON.stringify(workflows))
  writeFileSync(join(folder, 'credentials.json'), JSON.stringify([
    { id: 'tronergy-key', name: 'Tronergy', type: 'tronergyApi', data: { apiKey: TEST_KEY } },
    { id: 'telegram', name: 'Telegram', type: 'telegramApi', data: { accessToken: '1:test', baseUrl: `http://${HOST}:${priceServer.address().port}` } },
  ]))
  chmodSync(folder, 0o777)
  // The first start creates the encryption key that the import needs.
  await startN8n()
  await stopN8n()
  for (const kind of ['credentials', 'workflow']) {
    const file = kind === 'workflow' ? 'workflows' : kind
    const { status, stdout, stderr } = await n8nOnce(`import:${kind}`, `--input=/home/node/.n8n/${file}.json`)
    assert.equal(status, 0, stdout + stderr)
  }
})

after(async () => {
  await docker('rm', '-f', CONTAINER)
  api.server.close()
  priceServer.close()
  rmSync(folder, { recursive: true, force: true })
})

test('the node reads the price, estimates, rents, and follows the rental', async () => {
  const control = (path, body) => fetch(api.url + path, body && { method: 'POST', body: JSON.stringify(body) }).then((answer) => answer.json())
  await control('/__log')
  const { runData, error } = await executeWorkflow('rental')
  assert.equal(error, undefined, JSON.stringify(error))
  const output = (name) => runData[name][0].data.main[0][0].json
  assert.equal(output('Price').billedEnergy, 65000)
  assert.equal(output('Estimate').mode, 'delegate_energy')
  assert.equal(output('Pending').id, output('Rent').operationId)
  assert.equal(output('Done').status, 'completed')
  assert.equal(output('Balance').currency, 'TRX')

  const log = await control('/__log')
  assert.equal(log[0].path, '/relayer_tron/public/rate?energy=131000')
  const [rent, rentWithKey] = log.filter(({ path }) => path.endsWith('/execute')).map(({ body }) => body)
  assert.deepEqual(rent.payload, { target_address: ADDRESS, energy_amount: 65000, duration_seconds: 3600 })
  assert.match(rent.idempotencyKey, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(rentWithKey.idempotencyKey, '00000000-0000-4000-8000-000000000001')
})

test('rentals for another address or amount never share an automatic key', async () => {
  const { addIdempotencyKey } = createRequire(import.meta.url)(join(PACKAGE, 'dist/nodes/Tronergy/idempotencyKey.js'))
  const keyFor = async (parameters) => {
    const step = {
      getNodeParameter: (name, fallback) => parameters[name] ?? fallback,
      getInstanceBaseUrl: () => 'http://localhost', getWorkflow: () => ({ id: 'w' }), getExecutionId: () => '1',
      getNode: () => ({ id: 'n' }), evaluateExpression: () => 0, getItemIndex: () => 0,
    }
    return (await addIdempotencyKey.call(step, { body: {} })).body.idempotencyKey
  }
  const first = await keyFor({ address: ADDRESS, energy: 65000 })
  assert.equal(await keyFor({ address: ADDRESS, energy: 65000 }), first)
  assert.notEqual(await keyFor({ address: ADDRESS, energy: 131000 }), first)
  assert.notEqual(await keyFor({ address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8', energy: 65000 }), first)
})

test('n8n retries a failed rental with the same key', async () => {
  const { url } = api
  await fetch(`${url}/__log`)
  await fetch(`${url}/__fail`, { method: 'POST', body: JSON.stringify({ status: 502, times: 2 }) })
  const { error } = await executeWorkflow('retry')
  assert.equal(error, undefined, JSON.stringify(error))
  const keys = (await (await fetch(`${url}/__log`)).json()).map(({ body }) => body.idempotencyKey)
  assert.equal(keys.length, 3)
  assert.equal(new Set(keys).size, 1)
})

test('the node shows why the API refused a rental', async () => {
  const { error } = await executeWorkflow('too-small')
  assert.match(JSON.stringify(error), /ENERGY_AMOUNT_BELOW_MINIMUM/)
})

test('the published price alert sends one message per drop', async () => {
  const { status, stdout, stderr } = await n8nOnce('publish:workflow', '--id=price-alert')
  assert.equal(status, 0, stdout + stderr)
  await startN8n()
  const runs = async (count) => {
    const goal = market.requests + count
    for (let waited = 0; market.requests < goal; waited += 1) {
      assert.ok(waited < 180, 'No run started')
      await sleep(500)
    }
    await sleep(1500)
  }

  await runs(2)
  assert.equal(market.messages.length, 0, 'above the limit')
  market.priceTrx = 1.8
  await runs(3)
  assert.equal(market.messages.length, 1, 'only the first run below the limit')
  assert.match(market.messages[0].text, /^Tronergy's price for sending USDT dropped to 1.8 TRX. Your limit is 1.9 TRX./)
  market.priceTrx = 2
  await runs(2)
  market.priceTrx = 1.9
  await runs(2)
  assert.equal(market.messages.length, 2, 'a second drop, exactly to the limit')

  market.priceTrx = 2
  await runs(2)
  market.telegramFailures = 3
  market.priceTrx = 1.7
  await runs(4)
  assert.equal(market.telegramFailures, 0)
  assert.equal(market.messages.length, 3, 'a message that failed is sent by the next run, once')

  market.failures = 3
  await runs(4)
  assert.equal(market.messages.length, 3, 'no message without a price')
  await stopN8n()
  const database = new DatabaseSync(join(folder, 'database.sqlite'))
  const failed = database.prepare(
    `SELECT data FROM execution_entity JOIN execution_data ON executionId = id WHERE status = 'error' AND mode = 'trigger'`,
  ).all()
  database.close()
  assert.equal(failed.length, 2, 'one run without Telegram, one without a price')
  assert.equal(failed.filter(({ data }) => data.includes('The price could not be read after 3 tries')).length, 1)
})
