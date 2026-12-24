import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import packageJson from '../package.json' with { type: 'json' }
import { RECIPIENT, TEST_KEY, useMockApi } from './mock.js'

const mock = useMockApi()
const program = fileURLToPath(new URL('../dist/cli.js', import.meta.url))

function cli(args: string[], environment: Record<string, string> = {}) {
  const env = { PATH: process.env.PATH, TRONERGY_API_URL: mock.url(), TRON_NODE_URL: mock.url(), ...environment }
  return new Promise<{ code: unknown; stdout: string; stderr: string }>((done) => {
    execFile(process.execPath, [program, ...args], { env }, (error, stdout, stderr) =>
      done({ code: error ? error.code : 0, stdout, stderr }),
    )
  })
}

test('price shows the prices, for people and as JSON', async () => {
  const { code, stdout } = await cli(['price'])
  expect(code).toBe(0)
  expect(stdout).toMatch(/^65,000 energy for 1 hour: \d+\.\d+ TRX$/m)
  expect(stdout).toMatch(/to an address that holds no USDT: \d+\.\d+ TRX/)
  expect(stdout).toContain('if the sending wallet was never used on TRON: 1.000000 TRX')
  expect(stdout).not.toContain('everything included')
  const json = JSON.parse((await cli(['price', '--json'])).stdout)
  expect(json.usdtTransfer.senderTrxRequired).toBe('0')
  expect(JSON.parse((await cli(['price', '131000', '--json'])).stdout)).toHaveProperty('priceTrx')
  expect((await mock.log()).at(-1)?.path).toBe('/relayer_tron/public/rate?energy=131000')
})

test('compare can say rent and burn', async () => {
  const rent = JSON.parse((await cli(['compare', '--json'])).stdout)
  expect(rent).toMatchObject({ answer: 'RENT', missingEnergy: 65_000, burnSun: 6_500_000 })
  const burn = await cli(['compare', '65000', '--extra-trx', '6.5'])
  expect(burn.stdout).toMatch(/^BURN: renting costs/)
  const other = JSON.parse((await cli(['compare', '--other-trx', '0.1', '--json'])).stdout)
  expect(other).toMatchObject({ answer: 'OTHER PROVIDER', otherProviderSun: 100_000 })
})

test('an empty TRONERGY_API_URL means the normal address', async () => {
  const { answer } = JSON.parse((await cli(['compare', '--json'], { TRONERGY_API_URL: '' })).stdout)
  expect(answer).not.toBe('NO PRICE')
})

test('compare without a price is a failure, not a recommendation', async () => {
  const { code, stdout } = await cli(['compare', '--json'], { TRON_NODE_URL: 'http://127.0.0.1:9' })
  expect(code).toBe(1)
  expect(JSON.parse(stdout).answer).toBe('NO PRICE')
})

test('status reads one operation with the key from the environment', async () => {
  const { operationId } = await mock.client().energy.rent({ address: RECIPIENT, energy: 65_000 })
  const { stdout, code } = await cli(['status', operationId], { TRONERGY_API_KEY: TEST_KEY })
  expect([code, stdout.split('\n')[0]]).toEqual([0, `${operationId}: pending`])
  const json = await cli(['status', operationId, '--json'], { TRONERGY_API_KEY: TEST_KEY })
  expect(JSON.parse(json.stdout)).toMatchObject({ id: operationId, status: 'completed' })
  const withoutKey = await cli(['status', operationId, '--json'])
  expect([withoutKey.code, JSON.parse(withoutKey.stderr).error.code]).toEqual([1, 'MISSING_API_KEY'])
})

test('it only ever reads', async () => {
  const words = ['rent', 'send', 'order', 'buy', 'cancel', 'execute', 'checkout']
  for (const word of words) expect((await cli([word, '65000'], { TRONERGY_API_KEY: TEST_KEY })).code, word).toBe(2)
  for (const args of [['price'], ['compare'], ['status', 'x']]) await cli(args, { TRONERGY_API_KEY: TEST_KEY })
  const log = await mock.log()
  expect(log.length).toBeGreaterThanOrEqual(3)
  expect(log.filter(({ method }) => method !== 'GET')).toEqual([])
})

test.each([
  ['price', '5'],
  ['price', 'x'],
  ['price', '65000', '1'],
  ['price', '--extra-trx', '1'],
  ['compare', '--extra-trx', '-1'],
  ['status'],
  ['--wrong'],
])('explains a wrong command: %s %s', async (...args) => {
  const { code, stderr } = await cli(args)
  expect(code).toBe(2)
  expect(stderr).toContain('tronergy --help')
})

test('help and version', async () => {
  expect((await cli([])).stdout).toContain('It never places an order')
  expect((await cli(['--version'])).stdout.trim()).toBe(packageJson.version)
})
