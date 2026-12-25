// The fee budget example: the unchanged code passes, and each change in bad-changes fails for its own reason.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { billedEnergy, compare } from '../examples/fee-budget/budget.mjs'
import { makePlaces } from './places.mjs'

const EXAMPLE = fileURLToPath(new URL('../examples/fee-budget/', import.meta.url))
const BUDGET = join(EXAMPLE, 'fee-budget.json')
// Inside the example, so that the copies find node_modules.
const folder = mkdtempSync(join(EXAMPLE, 'build-'))
after(() => rmSync(folder, { recursive: true, force: true }))

const run = (command, args, options) =>
  new Promise((done) => {
    execFile(command, args, { encoding: 'utf8', ...options }, (error, stdout, stderr) => done({ status: error ? error.code : 0, stdout, stderr }))
  })
const check = (file, ...options) => run(process.execPath, [join(EXAMPLE, 'check.mjs'), ...options, '--', process.execPath, file])

async function changed(name) {
  const file = join(folder, `${name}.mjs`)
  copyFileSync(join(EXAMPLE, 'payouts.mjs'), file)
  const { status, stderr } = await run('patch', [file, join(EXAMPLE, `bad-changes/${name}.patch`)])
  assert.equal(status, 0, stderr)
  return file
}
function written(name, code) {
  const file = join(folder, `${name}.mjs`)
  writeFileSync(file, code)
  return file
}

test('the unchanged payout code is inside the budget', async () => {
  const { status, stdout, stderr } = await check(join(EXAMPLE, 'payouts.mjs'))
  assert.equal(status, 0, stderr)
  assert.match(stdout, /Fee budget OK: 6 steps, 261000 billed energy, 0 missing/)
})

const BAD = {
  'send-twice': [/send 25 USDT to TJRabPrwbZy45sbavfcjinPJC18kjpRTv8: 1 before, 2 now\. Is this payout sent twice\?/, /energy that nobody rented: 0 before/],
  'extra-step': [/rent energy for 1 hour, billed 65000: 2 before, 5 now/, /billed energy: 261000 before, 456000 now/],
  'bigger-size': [/rent energy for 1 hour, billed 65000: 2 before, 0 now/, /rent energy for 1 hour, billed 66000: 0 before, 2 now/, /billed energy: 261000 before, 264000 now/],
  'too-small-size': [/billed energy: 261000 before, 195000 now/, /energy that nobody rented: 0 before, 63855 now\. Burning it costs 6\.3855 TRX/],
}
for (const [name, messages] of Object.entries(BAD)) {
  test(`${name} fails`, async () => {
    const { status, stderr } = await check(await changed(name))
    assert.equal(status, 1, stderr)
    for (const message of messages) assert.match(stderr, message)
  })
}

const { places, remove } = makePlaces()
after(remove)
for (const [place, root] of Object.entries(places)) {
  test(`from ${place}: the unchanged code passes and each bad change fails`, async () => {
    const example = join(root, 'examples/fee-budget')
    const checkHere = (file) => run(process.execPath, [join(example, 'check.mjs'), '--', process.execPath, file])
    const good = await checkHere(join(example, 'payouts.mjs'))
    assert.equal(good.status, 0, good.stderr)
    assert.match(good.stdout, /Fee budget OK: 6 steps/)
    for (const name of Object.keys(BAD)) {
      const bad = await checkHere(await changed(name))
      assert.equal(bad.status, 1, `${name}: ${bad.stdout}${bad.stderr}`)
      assert.match(bad.stderr, /Fee budget changed/)
    }
  })
}

test('the same energy for a longer time fails', async () => {
  // The SDK always rents for 1 hour, so this code calls the API itself.
  const renting = (seconds) => written(`rent-${seconds}`, `
    const answer = await fetch(process.env.TRONERGY_API_URL + '/chain_relayers/portal/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.TRONERGY_API_KEY },
      body: JSON.stringify({ chain: 'tron', mode: 'delegate_energy', idempotencyKey: crypto.randomUUID(),
        payload: { target_address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8', energy_amount: 65000, duration_seconds: ${seconds} } }),
    })
    if (!answer.ok) throw new Error(await answer.text())`)
  const budget = join(folder, 'one-hour.json')
  copyFileSync(BUDGET, budget)
  assert.equal((await check(renting(3600), '--budget', budget, '--update')).status, 0)
  assert.equal((await check(renting(3600), '--budget', budget)).status, 0)
  const { status, stderr } = await check(renting(86_400), '--budget', budget)
  assert.equal(status, 1, stderr)
  assert.match(stderr, /rent energy for 1 hour, billed 65000: 1 before, 0 now/)
  assert.match(stderr, /rent energy for 24 hours, billed 65000: 0 before, 1 now/)
})

test('a run that checked nothing ends with 2, also when it cannot start', async () => {
  const good = join(EXAMPLE, 'payouts.mjs')
  const unknown = await check(good, '--budgett', BUDGET)
  assert.deepEqual([unknown.status, /Fee budget not checked/.test(unknown.stderr)], [2, true])
  assert.equal((await check(good, '--budget', join(folder, 'no-such-file.json'))).status, 2)
  const empty = join(folder, 'empty.json')
  writeFileSync(empty, JSON.stringify({ accounts: JSON.parse(readFileSync(BUDGET, 'utf8')).accounts, expected: {} }))
  assert.equal((await check(good, '--budget', empty)).status, 2)

  // A copy without "npm ci": the packages are missing.
  const root = join(places['/tmp'], '..', 'not-installed')
  cpSync(join(places['/tmp'], 'examples/fee-budget'), join(root, 'examples/fee-budget'), { recursive: true })
  const { status, stderr } = await run(process.execPath, [join(root, 'examples/fee-budget/check.mjs'), '--', process.execPath, good])
  assert.deepEqual([status, /Fee budget not checked: Cannot find/.test(stderr)], [2, true], stderr)
})

test('a safe repeat is not a second payment: the same key, and the same signed transaction', async () => {
  const code = readFileSync(join(EXAMPLE, 'payouts.mjs'), 'utf8')
  const file = written('safe-repeat', code
    .replace('{ idempotencyKey: randomUUID() })', '{ idempotencyKey: key })\n  await tronergy.energy.rent({ address: sender, energy }, { idempotencyKey: key })')
    .replace('  const energy = await', '  const key = randomUUID()\n  const energy = await')
    .replace('const { result, code } = await tronWeb.trx.sendRawTransaction(await tronWeb.trx.sign(transaction))',
      'const signed = await tronWeb.trx.sign(transaction)\n  const { result, code } = await tronWeb.trx.sendRawTransaction(signed)\n  await tronWeb.trx.sendRawTransaction(signed)'))
  assert.match(readFileSync(file, 'utf8'), /key \}\)[\s\S]*key \}\)/)
  const { status, stderr } = await check(file)
  assert.equal(status, 0, stderr)
})

test('a command that fails or uses other servers is an error, never a pass', async () => {
  const failing = await check(written('failing', 'process.exit(3)'))
  assert.deepEqual([failing.status, /ended with 3/.test(failing.stderr)], [2, true])
  const elsewhere = await check(written('elsewhere', 'console.log("paid somewhere else")'))
  assert.deepEqual([elsewhere.status, /ordered and sent nothing here/.test(elsewhere.stderr)], [2, true])
  const missing = await run(process.execPath, [join(EXAMPLE, 'check.mjs')])
  assert.deepEqual([missing.status, /Give your command/.test(missing.stderr)], [2, true])
})

test('the command gets test keys, also when real ones are set', async () => {
  const file = written('keys', 'console.log(process.env.TRONERGY_API_KEY, process.env.SENDER_PRIVATE_KEY)')
  const { stdout } = await run(process.execPath, [join(EXAMPLE, 'check.mjs'), '--', process.execPath, file], {
    env: { ...process.env, TRONERGY_API_KEY: 'omk_real.key', SENDER_PRIVATE_KEY: 'real-key' },
  })
  assert.match(stdout, /^omk_test0000\.local [0-9a-f]{64}$/m)
  assert.doesNotMatch(stdout, /real/)
})

test('--update writes the new budget, and the next check passes with it', async () => {
  const budget = join(folder, 'budget.json')
  const { accounts } = JSON.parse(readFileSync(BUDGET, 'utf8'))
  writeFileSync(budget, JSON.stringify({ accounts }))
  const file = await changed('bigger-size')
  assert.equal((await check(file, '--budget', budget, '--update')).status, 0)
  assert.equal(JSON.parse(readFileSync(budget, 'utf8')).expected.billedEnergy, 264_000)
  assert.equal((await check(file, '--budget', budget)).status, 0)
  assert.equal((await check(join(EXAMPLE, 'payouts.mjs'), '--budget', budget)).status, 1)
})

test('billed sizes follow the rounding of the live API', () => {
  // Read from /relayer_tron/public/rate on 25 December 2026.
  const live = { 10_000: 32_000, 32_000: 32_000, 64_000: 64_000, 65_000: 65_000, 65_001: 66_000, 131_001: 132_000, 200_000: 200_000, 200_001: 210_000, 2_000_000: 2_000_000, 2_000_001: 2_100_000 }
  for (const [asked, billed] of Object.entries(live)) assert.equal(billedEnergy(Number(asked)), billed, asked)
})

test('compare: equal budgets have no differences, and the order of steps does not matter', () => {
  const budget = { billedEnergy: 65_000, missingEnergy: 0, steps: ['a', 'b', 'b'] }
  assert.deepEqual(compare(budget, { ...budget, steps: ['b', 'a', 'b'] }), [])
  assert.deepEqual(compare(budget, { ...budget, steps: ['a', 'b'] }), ['b: 2 before, 1 now'])
})
