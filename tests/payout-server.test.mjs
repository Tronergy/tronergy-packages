// Runs packages/js/examples/payout-server.mjs with both of its records: files, and a real Postgres in a container.
// The API is the stand-in, the TRON node is tron-mock-node. Nothing leaves this computer and nothing is paid.
// Needs Docker and a built packages/js.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { startMockNode } from 'tron-mock-node'
import { startMockApi, TEST_KEY, TEST_WALLET } from './mock-api.mjs'

const pg = createRequire(new URL('../packages/js/package.json', import.meta.url))('pg')
const execute = promisify(execFile)
const EXAMPLE = fileURLToPath(new URL('../packages/js/examples/payout-server.mjs', import.meta.url))
const RECIPIENT = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8'
const TOKEN = 'a long random text'
const PASSWORD = 'database-password'
const BROADCAST = '/wallet/broadcasttransaction'
const RENT = '/execute'
const RENTAL = '/operations/'

let container
let admin
let api
let node
let databaseUrl
let gates
let calls
let servers
const folders = []

/**
 * Passes requests on to a stand-in. A gate stops the next request to a path, before it arrives or before its answer
 * goes back, so that a test can end a server or its database connection at exactly that moment.
 */
function startProxy(target) {
  const proxy = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const gate = gates.find(({ path }) => request.url.includes(path))
    if (gate) gates.splice(gates.indexOf(gate), 1)
    if (gate?.when === 'before') await gate.run()
    calls.push({ path: request.url, body: body && JSON.parse(body) })
    const headers = { 'content-type': 'application/json', 'x-api-key': request.headers['x-api-key'] ?? '' }
    const answer = await fetch(target() + request.url, { method: request.method, headers, body: body || undefined })
    const text = await answer.text()
    if (gate?.when === 'after') await gate.run()
    if (gate?.loseAnswer) return request.socket.destroy()
    response.writeHead(answer.status, { 'content-type': 'application/json' })
    response.end(text)
  })
  return new Promise((done) => {
    proxy.listen(0, '127.0.0.1', () => done({ proxy, url: `http://127.0.0.1:${proxy.address().port}` }))
  })
}
let apiProxy
let nodeProxy

/** Runs `run` at the next request to `path`. Resolves when it has run. */
const atNext = (path, when, run = () => {}, options = {}) =>
  new Promise((done, fail) => {
    gates.push({ path, when, ...options, run: async () => done(await Promise.resolve().then(run).catch(fail)) })
  })

async function until(read, text = 'It did not happen in time') {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const value = await read()
    if (value) return value
    await sleep(50)
  }
  throw new Error(text)
}

before(async () => {
  const { stdout } = await execute('docker', ['run', '-d', '--rm', '-e', `POSTGRES_PASSWORD=${PASSWORD}`, '-p', '127.0.0.1::5432', 'postgres:16-alpine'])
  container = stdout.trim()
  const { stdout: address } = await execute('docker', ['port', container, '5432'])
  databaseUrl = (name) => `postgres://postgres:${PASSWORD}@${address.trim().split('\n')[0]}/${name}`
  // The image starts Postgres twice. Only the second one listens on the network.
  admin = await until(async () => {
    const client = new pg.Client({ connectionString: databaseUrl('postgres') })
    client.on('error', () => {})
    return client.connect().then(() => client, () => undefined)
  }, 'Postgres did not start')
  api = await startMockApi()
  apiProxy = await startProxy(() => api.url.replace(/\/api$/, ''))
  nodeProxy = await startProxy(() => node.url)
})
after(async () => {
  await admin?.end()
  if (container) await execute('docker', ['rm', '-f', container])
  for (const server of [api?.server, apiProxy?.proxy, nodeProxy?.proxy]) {
    server?.closeAllConnections()
    server?.close()
  }
})
beforeEach(async () => {
  gates = []
  calls = []
  servers = []
  node = await startMockNode({
    accounts: { [TEST_WALLET.address]: { trx: '100', usdt: '1000', energy: 1_000_000, bandwidth: 100_000 }, [RECIPIENT]: { usdt: '1' } },
  })
})
afterEach(async () => {
  await Promise.all(servers.map((server) => server.stop()))
  await node.close()
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

const newFolder = () => {
  const folder = mkdtempSync(join(tmpdir(), 'tronergy-payout-server-'))
  folders.push(folder)
  return folder
}
async function newDatabase() {
  const name = `payouts_${randomUUID().replaceAll('-', '')}`
  await admin.query(`CREATE DATABASE ${name}`)
  return { name, url: databaseUrl(name) }
}
const dropConnections = ({ name }) => admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1', [name])

async function startServer(environment = {}) {
  const child = spawn(process.execPath, [EXAMPLE], {
    env: {
      PATH: process.env.PATH,
      TRONERGY_API_KEY: TEST_KEY,
      TRONERGY_API_URL: `${apiProxy.url}/api`,
      TRON_NODE: nodeProxy.url,
      SENDER_PRIVATE_KEY: TEST_WALLET.privateKey,
      PAYOUT_TOKEN: TOKEN,
      PAYOUT_DIR: newFolder(),
      PORT: '0',
      RECEIPT_INTERVAL_MS: '50',
      RECEIPT_TIMEOUT_MS: '3000',
      ...environment,
    },
  })
  const output = { text: '' }
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (output.text += chunk))
  const ended = new Promise((done) => child.on('close', done))
  const stop = () => {
    child.kill('SIGKILL')
    return ended
  }
  const server = { output, ended, stop }
  servers.push(server)
  const isReady = await Promise.race([until(() => output.text.includes('Ready on')), ended.then(() => false)])
  if (!isReady) return server
  const [, url] = /Ready on (\S+)/.exec(output.text)
  const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }
  const answerOf = async (response) => ({ http: response.status, ...(await response.json()) })
  const read = async (id) => answerOf(await fetch(`${url}/payouts/${id}`, { headers }))
  return Object.assign(server, {
    url,
    read,
    order: async (payout) => answerOf(await fetch(`${url}/payouts`, { method: 'POST', headers, body: JSON.stringify(payout) })),
    reaches: (id, ...statuses) =>
      until(async () => {
        const payout = await read(id)
        return statuses.includes(payout.status) && payout
      }, `${id} never became ${statuses}\n${output.text}`),
  })
}

const newPayout = (amount = '1.5') => ({ id: randomUUID(), recipient: RECIPIENT, amount })
const makeFinal = () => {
  node.mine()
  node.solidify()
}
const broadcasts = () => node.requests.filter(({ path }) => path === BROADCAST.slice(1))
const rentals = () => calls.filter(({ path }) => path.endsWith(RENT))

test('files: when the disk is replaced, the same payout is paid a second time', async () => {
  const payout = newPayout()
  const folder = newFolder()
  for (const copies of [1, 2]) {
    const server = await startServer({ PAYOUT_DIR: folder })
    assert.equal((await server.order(payout)).http, 202)
    await server.reaches(payout.id, 'broadcast')
    makeFinal()
    await server.reaches(payout.id, 'sent')
    await server.stop()
    assert.equal(broadcasts().length, copies)
    rmSync(folder, { recursive: true })
  }
  assert.equal(new Set(broadcasts().map(({ body }) => body.txID)).size, 2)
})

test('Postgres: when the disk is replaced, the same payout is paid once', async () => {
  const { url: DATABASE_URL } = await newDatabase()
  const payout = newPayout()
  const first = await startServer({ DATABASE_URL })
  assert.equal((await first.order(payout)).http, 202)
  await first.reaches(payout.id, 'broadcast')
  makeFinal()
  const { http: _, ...sent } = await first.reaches(payout.id, 'sent')
  await first.stop()

  const second = await startServer({ DATABASE_URL })
  assert.deepEqual(await second.order(payout), { http: 200, ...sent })
  assert.deepEqual(sent, { ...payout, status: 'sent', txID: broadcasts()[0].body.txID })
  assert.equal(broadcasts().length, 1)
  assert.equal(rentals().length, 1)
})

test('Postgres: the same ID with another amount or recipient is refused', async () => {
  const { url: DATABASE_URL } = await newDatabase()
  const server = await startServer({ DATABASE_URL })
  const payout = newPayout()
  await server.order(payout)
  for (const other of [{ amount: '2' }, { recipient: TEST_WALLET.address }]) {
    assert.equal((await server.order({ ...payout, ...other })).http, 409)
  }
  await server.reaches(payout.id, 'broadcast')
  assert.equal(broadcasts().length, 1)
})

test('Postgres: equal requests at the same moment, to one server and to two', async () => {
  const { url: DATABASE_URL } = await newDatabase()
  // Both create the table at the same moment too.
  const servers = await Promise.all([startServer({ DATABASE_URL }), startServer({ DATABASE_URL })])
  const [one, two] = [newPayout('1'), newPayout('2')]
  const same = await Promise.all(Array.from({ length: 6 }, () => servers[0].order(one)))
  assert.deepEqual(same.map(({ http }) => http).sort(), [200, 200, 200, 200, 200, 202])
  const both = await Promise.all(Array.from({ length: 6 }, (_, index) => servers[index % 2].order(two)))
  assert.deepEqual(both.map(({ http }) => http).sort(), [200, 200, 200, 200, 200, 202])
  for (const { id } of [one, two]) await servers[1].reaches(id, 'broadcast')
  await sleep(500)
  assert.equal(broadcasts().length, 2)
  assert.equal(rentals().length, 2)
})

test('Postgres: two servers pay one after the other from one wallet', async () => {
  const { url: DATABASE_URL } = await newDatabase()
  const environment = { DATABASE_URL, RECEIPT_TIMEOUT_MS: '60000' }
  const servers = [await startServer(environment), await startServer(environment)]
  const payouts = ['1', '2', '3', '4'].map(newPayout)
  await Promise.all(payouts.map((payout, index) => servers[index % 2].order(payout)))
  for (const { id } of payouts) await servers[0].reaches(id, 'broadcast')
  const steps = calls.map(({ path }) => (path.endsWith(RENT) ? 'rent' : path === BROADCAST ? 'send' : '')).filter(Boolean)
  assert.deepEqual(steps, payouts.flatMap(() => ['rent', 'send']))
  makeFinal()
  for (const { id } of payouts) await servers[1].reaches(id, 'sent')
  assert.equal(broadcasts().length, 4)
})

test('Postgres: questions while new payouts arrive never stop a payout of the same server', async () => {
  const { url: DATABASE_URL } = await newDatabase()
  const server = await startServer({ DATABASE_URL, RECEIPT_TIMEOUT_MS: '600000' })
  // Many arrive, because the danger is the moment of the insert. Each payment takes 2 seconds, so only the first ones
  // are followed to their transfer.
  const payouts = Array.from({ length: 300 }, () => newPayout('0.1'))
  const followed = payouts.slice(0, 5)
  let isAsking = true
  const askers = Array.from({ length: 8 }, async () => {
    while (isAsking) await fetch(`${server.url}/payouts/${randomUUID()}`, { headers: { authorization: `Bearer ${TOKEN}` } })
  })
  try {
    for (const payout of payouts) assert.equal((await server.order(payout)).http, 202)
    for (const { id } of followed) assert.equal((await server.reaches(id, 'broadcast', 'check', 'failed')).status, 'broadcast')
    for (const { id } of payouts) {
      const { status, error } = await server.read(id)
      assert.ok(['started', 'sending', 'broadcast'].includes(status), `${status} ${error}`)
    }
  } finally {
    isAsking = false
    await Promise.all(askers)
  }
  const sent = new Set(broadcasts().map(({ body }) => body.txID))
  for (const { id } of followed) assert.ok(sent.has((await server.read(id)).txID))
  assert.equal(sent.size, broadcasts().length)
})

test('Postgres: a server that starts leaves the payout of a running server alone', async () => {
  const { url: DATABASE_URL } = await newDatabase()
  const server = await startServer({ DATABASE_URL })
  const payout = newPayout()
  let started
  const reached = atNext(RENT, 'after', async () => {
    started = await startServer({ DATABASE_URL })
    assert.equal((await started.read(payout.id)).status, 'started')
  })
  await server.order(payout)
  await reached
  await started.reaches(payout.id, 'broadcast')
  makeFinal()
  await started.reaches(payout.id, 'sent')
  assert.equal(broadcasts().length, 1)
})

for (const { moment, path, when, transfers, rented, ends } of [
  { moment: 'before renting', path: RENT, when: 'before', transfers: 0, rented: 0, ends: { status: 'check', error: 'STOPPED' } },
  { moment: 'after renting', path: RENTAL, when: 'before', transfers: 0, rented: 1, ends: { status: 'check', error: 'STOPPED' } },
  { moment: 'after saving the txID', path: BROADCAST, when: 'before', transfers: 0, rented: 1, ends: { status: 'check', error: 'NO_RECEIPT' } },
  { moment: 'after the broadcast', path: BROADCAST, when: 'after', transfers: 1, rented: 1, ends: { status: 'sent' } },
]) {
  test(`Postgres: a server that stops ${moment} never pays again`, async () => {
    const { url: DATABASE_URL } = await newDatabase()
    const payout = newPayout()
    const first = await startServer({ DATABASE_URL })
    // `before`: the request never arrives at the stand-in.
    atNext(path, when, () => first.stop().then(() => when === 'before' && new Promise(() => {})))
    assert.equal((await first.order(payout)).http, 202)
    await first.ended
    makeFinal()

    const second = await startServer({ DATABASE_URL })
    const known = await second.order(payout)
    assert.equal(known.http, 200)
    const { http: _, txID, ...result } = await second.reaches(payout.id, 'sent', 'check', 'failed')
    assert.deepEqual(result, { ...payout, ...ends })
    assert.equal(Boolean(txID), path === BROADCAST)
    if (transfers) assert.equal(txID, broadcasts()[0].body.txID)
    assert.equal((await second.order(payout)).http, 200)
    await sleep(300)
    assert.equal(broadcasts().length, transfers)
    assert.equal(rentals().length, rented)
  })
}

test('Postgres: an unclear answer to the broadcast is for a person, and is not sent again', async () => {
  const { url: DATABASE_URL } = await newDatabase()
  const server = await startServer({ DATABASE_URL })
  const payout = newPayout()
  atNext(BROADCAST, 'after', () => {}, { loseAnswer: true })
  await server.order(payout)
  const result = await server.reaches(payout.id, 'check', 'sent', 'failed')
  assert.equal(result.status, 'check')
  assert.equal(result.txID, broadcasts()[0].body.txID)
  assert.equal((await server.order(payout)).http, 200)
  await server.stop()
  const second = await startServer({ DATABASE_URL })
  assert.equal((await second.order(payout)).status, 'check')
  await sleep(300)
  assert.equal(broadcasts().length, 1)
})

test('Postgres: a lock that is lost before the txID is saved sends nothing, and the next payout works', async () => {
  const database = await newDatabase()
  const server = await startServer({ DATABASE_URL: database.url })
  const [lost, next] = [newPayout('1'), newPayout('2')]
  const reached = atNext(RENTAL, 'after', () => dropConnections(database))
  await server.order(lost)
  await reached
  const { http: _, ...result } = await server.reaches(lost.id, 'failed', 'check', 'broadcast')
  // Whoever asks first: this server says that it stopped, or finds the payout without its owner.
  assert.ok(['LOCK_LOST', 'STOPPED'].includes(result.error), JSON.stringify(result))
  assert.equal(result.txID, undefined)
  assert.equal(broadcasts().length, 0)
  await server.order(next)
  await server.reaches(next.id, 'broadcast')
  assert.equal((await server.order(lost)).http, 200)
  await sleep(300)
  assert.equal(broadcasts().length, 1)
})

test('Postgres: a server without its lock can not send what another server took over', async () => {
  const database = await newDatabase()
  const [first, second] = [await startServer({ DATABASE_URL: database.url }), await startServer({ DATABASE_URL: database.url })]
  const [lost, next] = [newPayout('1'), newPayout('2')]
  const reached = atNext(RENTAL, 'after', async () => {
    await dropConnections(database)
    assert.equal((await second.reaches(lost.id, 'check')).error, 'STOPPED')
    await second.order(next)
    await second.reaches(next.id, 'broadcast')
  })
  await first.order(lost)
  await reached
  await sleep(3_000)
  assert.equal((await first.read(lost.id)).status, 'check')
  assert.equal(broadcasts().length, 1)
  assert.equal((await second.read(next.id)).txID, broadcasts()[0].body.txID)
})

test('Postgres: a lock that is lost at the broadcast leads to one transfer', async () => {
  const database = await newDatabase()
  const [first, second] = [await startServer({ DATABASE_URL: database.url }), await startServer({ DATABASE_URL: database.url })]
  const payout = newPayout()
  const reached = atNext(BROADCAST, 'before', async () => {
    await dropConnections(database)
    // The other server finds a payout without its owner. It looks for the transfer and does not pay.
    assert.equal((await second.order(payout)).status, 'sending')
  })
  await first.order(payout)
  await reached
  await until(() => broadcasts().length)
  makeFinal()
  await second.reaches(payout.id, 'sent')
  assert.equal((await first.order(payout)).status, 'sent')
  assert.equal(broadcasts().length, 1)
  assert.equal(rentals().length, 1)
})

test('Postgres: a database that is away in the middle of a payout, and its address in no output', async () => {
  const database = await newDatabase()
  const server = await startServer({ DATABASE_URL: database.url })
  const payout = newPayout()
  const allow = (value) => admin.query(`ALTER DATABASE ${database.name} ALLOW_CONNECTIONS ${value}`)
  const reached = atNext(RENTAL, 'after', async () => {
    await allow(false)
    await dropConnections(database)
  })
  await server.order(payout)
  await reached
  await until(() => server.output.text.includes(payout.id), 'The server did not report the error')
  assert.equal((await server.order(payout)).http, 500)
  assert.equal((await server.read(payout.id)).http, 500, 'not 404, which would say that this payout does not exist')
  await allow(true)
  const { http: _, ...result } = await server.reaches(payout.id, 'check', 'failed', 'broadcast')
  assert.deepEqual(result, { ...payout, status: 'check', error: 'STOPPED' })
  assert.equal(broadcasts().length, 0)
  const secrets = [PASSWORD, new URL(database.url).host, TOKEN, TEST_KEY, TEST_WALLET.privateKey]
  for (const secret of secrets) assert.ok(!server.output.text.includes(secret), server.output.text)
})

test('Postgres: a wrong DATABASE_URL stops the start without showing it', async () => {
  for (const DATABASE_URL of [
    `postgres://user:${PASSWORD}@no-such-host.invalid/payouts`,
    `postgres://user:${PASSWORD}@127.0.0.1:1/payouts`,
    `postgres://user:${PASSWORD}@127.0.0.1:notaport/payouts`,
    databaseUrl('postgres').replace(PASSWORD, `${PASSWORD}-wrong`),
  ]) {
    const server = await startServer({ DATABASE_URL })
    assert.equal(await server.ended, 1)
    assert.match(server.output.text, /The record of the payouts can not be used: \w+/)
    for (const secret of [PASSWORD, 'no-such-host', '127.0.0.1']) assert.ok(!server.output.text.includes(secret), server.output.text)
  }
})

test('Postgres: payouts recorded in files before are known in the table', async () => {
  const { url: DATABASE_URL } = await newDatabase()
  const PAYOUT_DIR = newFolder()
  const [paid, stopped] = [newPayout('1'), newPayout('2')]
  const files = await startServer({ PAYOUT_DIR })
  await files.order(paid)
  await files.reaches(paid.id, 'broadcast')
  makeFinal()
  const sent = await files.reaches(paid.id, 'sent')
  await files.stop()
  writeFileSync(join(PAYOUT_DIR, `${stopped.id}.json`), JSON.stringify({ ...stopped, status: 'started' }))

  for (const _ of [1, 2]) {
    const server = await startServer({ PAYOUT_DIR, DATABASE_URL })
    assert.deepEqual(await server.order(paid), sent)
    assert.equal((await server.order(stopped)).status, 'check')
    await server.stop()
  }
  assert.equal(broadcasts().length, 1)
})

test('HOST decides who can reach the server, and the token is still needed', async () => {
  const closed = await startServer()
  assert.match(closed.url, /^http:\/\/127\.0\.0\.1:/)
  const open = await startServer({ HOST: '0.0.0.0' })
  assert.match(open.url, /^http:\/\/0\.0\.0\.0:/)
  const response = await fetch(`${open.url}/payouts`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })
  assert.equal(response.status, 401)
  assert.match(open.output.text, /This disk must stay/)
})
