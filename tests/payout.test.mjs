// Runs both payout recipes against the mock API and a real TRON node that never broadcasts.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { TronWeb, utils } from 'tronweb'
import { TEST_WALLET, WALLET_WITHOUT_ENERGY } from './mock-api.mjs'

const RECIPIENT = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8'
const OTHER_ADDRESS = 'TFSKZ2g1YSvcZPKirGjN8m3xEus47MpCta'
const API_PORT = 4010
const NODE_PORT = 4011
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const records = mkdtempSync(join(tmpdir(), 'tronergy-payouts-'))
after(() => rmSync(records, { recursive: true, force: true }))

const read = async (port, path) => (await fetch(`http://127.0.0.1:${port}${path}`)).json()

// Not the sync version: it blocks this process for longer than the stand-in servers keep an idle connection open,
// so fetch would not notice that they closed it and would use it again.
const start = (command, args, options) =>
  new Promise((done) => {
    execFile(command, args, { ...options, encoding: 'utf8' }, (error, stdout, stderr) => done({ status: error ? error.code : 0, stdout, stderr }))
  })

/** PHP writes an uncaught error to stdout, so a failed assertion shows both. */
const assertStatus = ({ status, stdout, stderr }, expected) =>
  assert.equal(status, expected, `exit status ${status}, not ${expected}\nstdout: ${stdout}\nstderr: ${stderr}`)

const environment = (host, values) => ({
  TRONERGY_API: `http://${host}:${API_PORT}/api`,
  TRON_NODE: `http://${host}:${NODE_PORT}`,
  TRONERGY_API_KEY: 'omk_test0000.local',
  RECIPIENT,
  AMOUNT: '1.5',
  RENTAL_KEY: randomUUID(),
  PAYOUT_ID: randomUUID(),
  PAYOUT_DIR: records,
  ...values,
})

const recipes = {
  python: (values) =>
    start(
      'uv',
      ['run', '-q', '--isolated', '--no-project', '-p', '3.12', '--with', './packages/python', '--with', 'tronpy[offline]==0.8.0',
        'python', 'packages/python/examples/payout/payout.py'],
      { cwd: ROOT, env: { ...process.env, ...environment('127.0.0.1', values) } },
    ),
  php: (values) => {
    const variables = { ...environment('host.docker.internal', values), COMPOSER_AUTOLOAD: '/work/tests/php/vendor/autoload.php', PAYOUT_DIR: '/records' }
    const flags = Object.entries(variables).flatMap(([name, value]) => ['-e', `${name}=${value}`])
    return start(
      'docker',
      ['run', '--rm', '--add-host=host.docker.internal:host-gateway', '-v', `${ROOT}:/work`, '-v', `${records}:/records`, ...flags, 'tronergy-php-test', 'php', '/work/packages/php/examples/payout/payout.php'],
    )
  },
}

for (const [language, run] of Object.entries(recipes)) {
  const payout = async (values, state = {}) => {
    await fetch(`http://127.0.0.1:${NODE_PORT}/__state`, { method: 'POST', body: JSON.stringify(state) })
    await read(API_PORT, '/api/__log')
    await read(NODE_PORT, '/__broadcasts')
    const result = await run(values)
    return { ...result, requests: await read(API_PORT, '/api/__log'), broadcasts: await read(NODE_PORT, '/__broadcasts') }
  }

  test(`${language}: rents, waits, then sends`, async () => {
    const rentalKey = randomUUID()
    const run = await payout({ SENDER_PRIVATE_KEY: TEST_WALLET.privateKey, RENTAL_KEY: rentalKey })
    assertStatus(run, 0)
    const { stdout, requests, broadcasts } = run
    assert.match(stdout, /65000 energy is ready/)
    const execute = requests.find(({ path }) => path.endsWith('/execute'))
    assert.equal(execute.body.mode, 'delegate_energy')
    assert.equal(execute.body.idempotencyKey, rentalKey)
    assert.match(requests.at(-1).path, /operations\//)
    assert.equal(broadcasts.length, 1)
    const call = broadcasts[0].raw_data.contract[0].parameter.value
    assert.equal(call.data.slice(0, 8), 'a9059cbb')
    assert.equal(BigInt(`0x${call.data.slice(-64)}`), 1_500_000n)
    assert.equal(broadcasts[0].signature.length, 1)
    assert.ok(!JSON.stringify(requests).includes(TEST_WALLET.privateKey))
  })

  test(`${language}: a dishonest node never gets a signature for another transfer`, async () => {
    const [recipient, other] = [RECIPIENT, OTHER_ADDRESS].map((address) => TronWeb.address.toHex(address).slice(2).toLowerCase())
    const { stdout, stderr, broadcasts } = await payout({ SENDER_PRIVATE_KEY: TEST_WALLET.privateKey }, { swap: [recipient, other] })
    for (const transaction of broadcasts) {
      assert.ok(!transaction.raw_data_hex.includes(other), `signed a transfer to ${OTHER_ADDRESS}`)
      assert.ok(transaction.raw_data_hex.includes(recipient))
      assert.ok(utils.transaction.txCheck(transaction), 'the signed hash is not the hash of the transfer')
    }
    if (broadcasts.length === 0) assert.match(stdout + stderr, /does not match the approved intent/)
  })

  test(`${language}: stops when the energy does not arrive`, async () => {
    const run = await payout({ SENDER_PRIVATE_KEY: WALLET_WITHOUT_ENERGY.privateKey })
    assertStatus(run, 1)
    const { stderr, broadcasts } = run
    assert.match(stderr, /no USDT was sent by this run. ENERGY_NOT_DELIVERED/)
    assert.deepEqual(broadcasts, [])
  })

  test(`${language}: burns TRX only when told to`, async () => {
    const run = await payout({ SENDER_PRIVATE_KEY: WALLET_WITHOUT_ENERGY.privateKey, IF_NO_ENERGY: 'burn' })
    assertStatus(run, 0)
    const { stdout, broadcasts } = run
    assert.match(stdout, /this burns TRX/)
    assert.equal(broadcasts.length, 1)
  })

  test(`${language}: the same payout is sent once, unless its transfer failed or never landed`, async () => {
    const values = { SENDER_PRIVATE_KEY: TEST_WALLET.privateKey, RENTAL_KEY: randomUUID(), PAYOUT_ID: `order-${randomUUID()}` }
    const first = await payout(values)
    assertStatus(first, 0)
    assert.equal(first.broadcasts.length, 1)
    const { txID } = first.broadcasts[0]
    const file = readdirSync(records).find((name) => name.startsWith(values.PAYOUT_ID))
    assert.equal(JSON.parse(readFileSync(join(records, file), 'utf8')).txID, txID)

    const notFinal = await payout(values)
    assertStatus(notFinal, 1)
    assert.match(notFinal.stderr, new RegExp(`${txID} was already sent and is not final yet`))
    const landed = await payout(values, { outcome: 'SUCCESS', aheadMs: 7_200_000 })
    assertStatus(landed, 0)
    assert.match(landed.stdout, new RegExp(`Already sent, nothing to do: .*${txID}`))
    const otherAmount = await payout({ ...values, AMOUNT: '2' }, { aheadMs: 7_200_000 })
    assertStatus(otherAmount, 1)
    assert.match(otherAmount.stderr, /belongs to another payout/)
    const missing = await payout(values, { aheadMs: 7_200_000 })
    assertStatus(missing, 1)
    assert.match(missing.stderr, /Only if it is not there, run again with RESEND/)
    const resendTooEarly = await payout({ ...values, RESEND: txID })
    assertStatus(resendTooEarly, 1)
    for (const { broadcasts, requests } of [notFinal, landed, otherAmount, missing, resendTooEarly]) {
      assert.deepEqual(broadcasts, [])
      assert.deepEqual(requests, [], 'nothing was rented')
    }

    const expired = await payout({ ...values, RESEND: txID }, { aheadMs: 7_200_000 })
    assertStatus(expired, 0)
    assert.equal(expired.broadcasts.length, 1)
    const failedOnChain = await payout(values, { outcome: 'FAILED' })
    assertStatus(failedOnChain, 0)
    assert.equal(failedOnChain.broadcasts.length, 1)
    assert.equal(readdirSync(records).filter((name) => name.startsWith(values.PAYOUT_ID)).length, 3)
  })

  test(`${language}: a transfer whose answer is lost is reported, and not sent again`, async () => {
    const values = { SENDER_PRIVATE_KEY: TEST_WALLET.privateKey, RENTAL_KEY: randomUUID(), PAYOUT_ID: `order-${randomUUID()}` }
    const lost = await payout(values, { broadcastAnswer: 'lost' })
    assertStatus(lost, 1)
    assert.equal(new Set(lost.broadcasts.map(({ txID }) => txID)).size, 1)
    const { txID } = lost.broadcasts[0]
    assert.match(lost.stderr, new RegExp(`does not know if transfer ${txID} was sent`))
    assert.match(lost.stderr, /run again in 20 minutes with the same PAYOUT_ID/i)
    assert.doesNotMatch(lost.stderr + lost.stdout, /no USDT was sent|Stack trace|Traceback/)
    const again = await payout(values)
    assertStatus(again, 1)
    assert.deepEqual(again.broadcasts, [])
    const landed = await payout(values, { outcome: 'SUCCESS' })
    assertStatus(landed, 0)
    assert.deepEqual(landed.broadcasts, [])
  })

  test(`${language}: an answer that ends late is a normal answer`, async () => {
    const run = await payout({ SENDER_PRIVATE_KEY: TEST_WALLET.privateKey }, { broadcastAnswer: 'slowEnd' })
    assertStatus(run, 0)
    assert.match(run.stdout, new RegExp(`transaction/${run.broadcasts[0].txID}`))
  })

  test(`${language}: an old rental whose energy is gone does not count`, async () => {
    const rental = { SENDER_PRIVATE_KEY: TEST_WALLET.privateKey, RENTAL_KEY: randomUUID() }
    assertStatus(await payout(rental), 0)
    const run = await payout(rental, { energy: 20_000 })
    assertStatus(run, 1)
    const { stderr, requests, broadcasts } = run
    assert.ok(requests.some(({ path }) => path.includes('/operations/')))
    assert.match(stderr, /ENERGY_NOT_ON_ADDRESS/)
    assert.deepEqual(broadcasts, [])
  })
}
