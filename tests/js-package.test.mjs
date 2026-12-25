// Packs the JavaScript package, installs it in a clean folder and uses it in the ways customers do.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { buildRelease } from '../scripts/build-release.mjs'
import { versions } from '../scripts/release.mjs'
import { startMockApi } from './mock-api.mjs'

const execute = promisify(execFile)
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const folder = mkdtempSync(join(tmpdir(), 'tronergy-js-package-'))
let mock
const run = (command, ...args) => execute(command, args, { cwd: folder, env: { ...process.env, TRONERGY_API_URL: mock.url } })

before(async () => {
  mock = await startMockApi()
  const out = buildRelease('js')
  writeFileSync(join(folder, 'package.json'), '{ "private": true }')
  await run('npm', 'install', '--no-audit', '--no-fund', join(out, `tronergy-${versions.js()[0]}.tgz`))
})
after(() => {
  mock.server.closeAllConnections()
  mock.server.close()
  rmSync(folder, { recursive: true, force: true })
})

const USE = `
const tronergy = new Tronergy({ baseUrl: process.env.TRONERGY_API_URL })
tronergy.prices.current().then(({ priceTrx }) => console.log('PRICE', priceTrx))
tronergy.balance.get().catch((error) => console.log(error instanceof TronergyError, error.code))`

test('import and require', async () => {
  writeFileSync(join(folder, 'esm.mjs'), `import { Tronergy, TronergyError } from 'tronergy'${USE}`)
  writeFileSync(join(folder, 'common.cjs'), `const { Tronergy, TronergyError } = require('tronergy')${USE}`)
  for (const file of ['esm.mjs', 'common.cjs']) {
    const { stdout } = await run(process.execPath, file)
    assert.match(stdout, /^PRICE \d+\.\d+$/m, file)
    assert.match(stdout, /^true MISSING_API_KEY$/m, file)
  }
})

test('npx tronergy price', async () => {
  const { stdout } = await run('npx', '--no-install', 'tronergy', 'price')
  assert.match(stdout, /65,000 energy for 1 hour: \d+\.\d+ TRX/)
})

test('TypeScript, with every module resolution', async () => {
  const code = `
import { type Operation, OperationFailedError, type PagePromise, type OperationSummary, Tronergy, verifyWebhook } from 'tronergy'
const tronergy = new Tronergy({ apiKey: 'x' })
export async function use(): Promise<string> {
  const operation: Operation = await tronergy.operations.wait('id')
  const list: PagePromise<OperationSummary, unknown> = tronergy.operations.list({ status: ['failed'] })
  for await (const { id } of list) console.log(id)
  const { data, requestId } = await tronergy.energy.rent({ address: 'T', energy: 65_000 }, { idempotencyKey: 'key' }).withResponse()
  const event = await verifyWebhook({ body: '', headers: {}, secret: '' })
  // @ts-expect-error an order needs an amount of energy
  tronergy.energy.rent({ address: 'T' })
  // @ts-expect-error energy or transfers, not both
  tronergy.checkout.quote({ recipient: 'T', energy: 1, transfers: 1 })
  tronergy.checkout.createOrder({ recipient: 'T', energy: 1 }, { idempotencyKey: 'key', maxRetries: 1 })
  return operation.status + data.operationId + requestId + event.type
}
export const failed = (error: unknown) => error instanceof OperationFailedError && error.operation.status
`
  writeFileSync(join(folder, 'esm.mts'), code)
  writeFileSync(join(folder, 'common.cts'), code)
  writeFileSync(join(folder, 'bundled.ts'), code)
  const compile = (file, ...options) =>
    run(process.execPath, join(ROOT, 'node_modules/typescript/bin/tsc'), '--noEmit', '--strict', '--target', 'es2022', ...options, file)
      .catch(({ stdout }) => assert.fail(`${file}\n${stdout}`))
  await compile('esm.mts', '--module', 'nodenext')
  await compile('common.cts', '--module', 'nodenext')
  writeFileSync(join(folder, 'exact.mts'), `
import { Tronergy, type VerifyWebhookInput } from 'tronergy'
declare const signal: AbortSignal | undefined, text: string | undefined, number: number | undefined
const tronergy = new Tronergy({ apiKey: text, baseUrl: text, timeoutMs: number, maxRetries: number, fetch: undefined })
tronergy.balance.get({ signal, timeoutMs: number, maxRetries: number })
tronergy.operations.wait('id', { signal, timeoutMs: number, intervalMs: number })
tronergy.energy.rent({ address: 'T', energy: 1, quoteId: text }, { signal })
export const input: VerifyWebhookInput = { body: '', headers: {}, secret: '', toleranceSeconds: number }
// @ts-expect-error a key that is undefined would be a second order
tronergy.energy.rent({ address: 'T', energy: 1 }, { idempotencyKey: text })
// @ts-expect-error the same for an order without an account
tronergy.checkout.createOrder({ recipient: 'T', energy: 1 }, { idempotencyKey: text })
`)
  await compile('exact.mts', '--module', 'nodenext', '--exactOptionalPropertyTypes')
  await compile('bundled.ts', '--module', 'esnext', '--moduleResolution', 'bundler')
})

test('has no dependencies, needs nothing from Node.js in a browser, and carries only what it should', () => {
  const installed = join(folder, 'node_modules/tronergy')
  const { dependencies, version } = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'))
  assert.equal(dependencies, undefined)
  assert.equal(version, versions.js()[0])
  assert.deepEqual(readdirSync(join(folder, 'node_modules')).filter((name) => !name.startsWith('.')), ['tronergy'])
  assert.doesNotMatch(readFileSync(join(installed, 'dist/index.js'), 'utf8'), /^import /m)
  assert.deepEqual(readdirSync(installed).sort(), ['CHANGELOG.md', 'LICENSE', 'README.md', 'THIRD_PARTY_LICENSES', 'dist', 'examples', 'package.json'])
})
