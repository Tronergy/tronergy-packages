import { createHash } from 'node:crypto'
import { SimulationRevertedError, TronergyError, type TronTransaction, toUsdtUnits } from 'tronergy'
import { TronWeb } from 'tronweb'
import { describe, expect, test } from 'vitest'
import { errorOf, FAILING_ADDRESS, RECIPIENT, REVERTING_ADDRESS, TEST_WALLET, useMockApi } from './mock.js'

const mock = useMockApi()
const sender = TEST_WALLET.address
const tronWeb = new TronWeb({ fullHost: 'http://127.0.0.1:9' })
const sign = (transaction: TronTransaction) => tronWeb.trx.sign(transaction, TEST_WALLET.privateKey)

test('USDT amounts are converted without rounding, and anything unclear is refused', () => {
  expect(toUsdtUnits('0.1')).toBe('100000')
  expect(toUsdtUnits('12.5')).toBe('12500000')
  expect(toUsdtUnits('9007199254740993.000001')).toBe('9007199254740993000001')
  for (const bad of ['0', '0.0', '-1', '1.0000001', '1e3', '', ' 1', '1,5', '.5', '1.']) {
    expect(() => toUsdtUnits(bad), bad).toThrow(expect.objectContaining({ code: 'INVALID_AMOUNT' }))
  }
})

describe('energy', () => {
  test('a rental is for 1 hour and can carry a quote', async () => {
    const quoteId = crypto.randomUUID()
    await mock.client().energy.rent({ address: sender, energy: 65_000, quoteId })
    const [{ body } = { body: undefined }] = await mock.log()
    expect(body).toMatchObject({
      chain: 'tron',
      mode: 'delegate_energy',
      quoteId,
      payload: { target_address: sender, energy_amount: 65_000, duration_seconds: 3600 },
    })
  })

  test('an estimate asks for the same rental and orders nothing', async () => {
    const { unit } = await mock.client().energy.estimate({ address: sender, energy: 65_000 })
    expect(unit).toBe('TRX')
    expect((await mock.log()).map(({ path }) => path)).toEqual(['/chain_relayers/portal/estimate'])
  })
})

describe('required energy', () => {
  // The recorded estimates are 64,285 and 130,285.
  test('is never below 65,000 when the recipient holds USDT, and 131,000 when it holds none', async () => {
    const { usdt } = mock.client()
    expect(await usdt.requiredEnergy({ sender, recipient: RECIPIENT, amount: '5' })).toBe(65_000)
    expect(await usdt.requiredEnergy({ sender, recipient: FAILING_ADDRESS, amount: '5' })).toBe(131_000)
  })

  test.each([
    [{ effectiveEnergyAmount: 150_000, recipientHasTokenBalance: true }, 150_000],
    [{ energyAmount: 140_000 }, 140_000],
    [{ energyAmount: 'unknown' }, 131_000],
    [null, 131_000],
  ])('with the breakdown %o it is %i', async (breakdown, energy) => {
    const answer = async () => Response.json({ ok: true, estimatedCostNative: '1', unit: 'TRX', breakdown })
    const { usdt } = mock.client({ fetch: answer })
    expect(await usdt.requiredEnergy({ sender, recipient: RECIPIENT, amount: '5' })).toBe(energy)
  })

  test('a transfer that would fail on chain throws', async () => {
    const transfer = { sender, recipient: REVERTING_ADDRESS, amount: '5' }
    const error = await errorOf(mock.client().usdt.requiredEnergy(transfer), SimulationRevertedError)
    expect(error.reason).toBe('REVERT opcode executed')
  })
})

describe('sending USDT', () => {
  const transfer = { sender, recipient: RECIPIENT, amount: '12.5' }

  test('TronWeb signs the transfer, and only the signed transaction is sent', async () => {
    let unsigned: TronTransaction | undefined
    const idempotencyKey = crypto.randomUUID()
    const { status } = await mock.client().usdt.send(
      {
        ...transfer,
        sign: (transaction) => {
          unsigned = structuredClone(transaction)
          return sign(transaction)
        },
      },
      { idempotencyKey },
    )
    expect(status).toBe('pending')
    const log = await mock.log()
    expect(log.map(({ path }) => path.split('/').at(-1))).toEqual(['construct-tx', 'execute'])
    expect(log[0]?.body.parameter).toEqual([
      { type: 'address', value: RECIPIENT },
      { type: 'uint256', value: '12500000' },
    ])
    const { signature, ...sent } = log[1]?.body.payload.signed_tx ?? {}
    expect(sent).toEqual(unsigned)
    expect(signature).toHaveLength(1)
    expect(log[1]?.body.idempotencyKey).toBe(idempotencyKey)
    expect(JSON.stringify(log)).not.toContain(TEST_WALLET.privateKey)
  })

  test('nothing is ordered when signing fails or is stopped', async () => {
    const refuse = () => Promise.reject(new Error('The user said no'))
    await expect(mock.client().usdt.send({ ...transfer, sign: refuse })).rejects.toThrow('The user said no')
    const controller = new AbortController()
    const stopAndSign = (transaction: TronTransaction) => {
      controller.abort()
      return sign(transaction)
    }
    const options = { signal: controller.signal }
    await expect(mock.client().usdt.send({ ...transfer, sign: stopAndSign }, options)).rejects.toMatchObject({
      code: 'ABORTED',
    })
    expect((await mock.log()).filter(({ path }) => path.endsWith('/execute'))).toEqual([])
  })

  test.each<[string, (transaction: TronTransaction) => void]>([
    ['recipient', ({ raw_data }) => swapData(raw_data, (data) => data.replace(/5cbdd8/, '5cbdd9'))],
    ['amount', ({ raw_data }) => swapData(raw_data, (data) => `${data.slice(0, -1)}1`)],
    ['ID', (transaction) => Object.assign(transaction, { txID: '0'.repeat(64) })],
    [
      'hex',
      (transaction) =>
        Object.assign(transaction, { raw_data_hex: transaction.raw_data_hex.replace('a9059cbb', '095ea7b3') }),
    ],
    [
      'hex that has a matching ID',
      (transaction) => {
        transaction.raw_data_hex = transaction.raw_data_hex.replace('5cbdd8', '5cbdd9')
        transaction.txID = createHash('sha256').update(transaction.raw_data_hex, 'hex').digest('hex')
      },
    ],
    ['second call', ({ raw_data }) => raw_data.contract.push(raw_data.contract[0])],
    ['contract type', ({ raw_data }) => Object.assign(raw_data.contract[0], { type: 'TransferContract' })],
  ])('a transaction with a changed %s is not given to sign', async (_name, change) => {
    const tamper: typeof fetch = async (input, init) => {
      const answer = await (await fetch(input, init)).json()
      change(answer.unsignedTxs[0].tx)
      return Response.json(answer)
    }
    let asked = false
    const watch = () => {
      asked = true
      return {}
    }
    const error = await errorOf(mock.client({ fetch: tamper }).usdt.send({ ...transfer, sign: watch }), TronergyError)
    expect(error.code).toBe('TRANSACTION_MISMATCH')
    expect(asked).toBe(false)
  })
})

function swapData(rawData: TronTransaction['raw_data'], change: (data: string) => string) {
  const call = rawData.contract[0].parameter.value
  const changed = change(call.data)
  expect(changed).not.toBe(call.data)
  call.data = changed
}
