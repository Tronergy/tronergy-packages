import { parseArgs } from 'node:util'
import { Tronergy, TronergyError } from 'tronergy'
import { decide, livePrices, trx } from '../../../../examples/compare-energy-cost/decide.mjs'
import { version } from '../version.js'

const HELP = `tronergy ${version}: live TRON energy prices. This tool only reads. It never places an order.

  tronergy price [energy]      what energy costs right now. No API key needed
  tronergy compare [energy]    rent this energy or burn TRX for it. No API key needed
      --extra-trx <trx>        what you pay only because you rent, for example a payment transaction
      --other-trx <trx>        the full price at another provider for the same energy and time
  tronergy status <id>         one of your operations. Reads the API key from TRONERGY_API_KEY

  --json       print JSON
  --version    print the version
  --help       print this text

Tronergy is a paid service. Prices are free to read. Everything else runs on TRON mainnet with real funds.
https://docs.tronergy.io/?utm_source=npm&utm_medium=package&utm_campaign=js-sdk`

const DEFAULT_ENERGY = 65_000
const SMALLEST_ENERGY = 10_000
const LARGEST_ENERGY = 10_000_000

interface Decision {
  answer: string
  why: string
  /** Only when there is a price. Amounts in sun. */
  costs?: { missing: number; billed: number; rent: number; burn: number; other: number | null }
}

class UsageError extends Error {}

export interface Output {
  out: (text: string) => void
  err: (text: string) => void
}

interface Answer {
  data: unknown
  text: string
  /** True when there is an answer to show but no result in it. */
  failed?: boolean
}

interface Flags {
  'extra-trx'?: string
  'other-trx'?: string
}

type Environment = Record<string, string | undefined>

/** Returns the exit code: 0 for a result, 1 when it could not be read, 2 for a wrong command. */
export async function run(args: string[], environment: Environment, { out, err }: Output): Promise<number> {
  const json = args.includes('--json')
  try {
    const { values, positionals } = readArguments(args)
    if (values.version) {
      out(version)
      return 0
    }
    if (values.help || positionals.length === 0) {
      out(HELP)
      return 0
    }
    const { data, text, failed } = await answer(positionals, values, environment)
    out(json ? JSON.stringify(data, null, 2) : text)
    return failed ? 1 : 0
  } catch (error) {
    const isUsage = error instanceof UsageError
    const message = error instanceof Error ? error.message : String(error)
    const code = error instanceof TronergyError ? error.code : isUsage ? 'USAGE' : 'ERROR'
    err(json ? JSON.stringify({ error: { code, message } }) : `${message}${isUsage ? '\nRun tronergy --help' : ''}`)
    return isUsage ? 2 : 1
  }
}

function readArguments(args: string[]) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: {
        json: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
        'extra-trx': { type: 'string' },
        'other-trx': { type: 'string' },
      },
    })
  } catch (error) {
    throw new UsageError((error as Error).message)
  }
}

async function answer([command, argument, ...rest]: string[], flags: Flags, environment: Environment): Promise<Answer> {
  if (rest.length > 0) throw new UsageError(`Unexpected: ${rest.join(' ')}`)
  const compares = flags['extra-trx'] !== undefined || flags['other-trx'] !== undefined
  if (compares && command !== 'compare') throw new UsageError('--extra-trx and --other-trx belong to compare')
  const connection = { baseUrl: environment.TRONERGY_API_URL || undefined }
  if (command === 'price') return price(new Tronergy(connection), argument)
  if (command === 'compare') return compare(argument, flags)
  if (command === 'status') {
    return status(new Tronergy({ ...connection, apiKey: environment.TRONERGY_API_KEY }), argument)
  }
  throw new UsageError(`Unknown command: ${command}`)
}

async function price(tronergy: Tronergy, energy: string | undefined): Promise<Answer> {
  if (energy !== undefined) {
    const rate = await tronergy.prices.current(energyAmount(energy))
    const text = `${units(rate.billedEnergy)} energy for 1 hour: ${rate.priceTrx} TRX\nRead at ${rate.quotedAt}. Bandwidth is not included.`
    return { data: rate, text }
  }
  const feed = await tronergy.prices.feed()
  const lines = (feed.energy ?? []).map(
    ({ energy: amount, priceTrx }) => `${units(amount)} energy for 1 hour: ${priceTrx} TRX`,
  )
  if (feed.usdtTransfer) {
    const { existingRecipient, newRecipient, inactiveSenderActivationTrx } = feed.usdtTransfer
    lines.push(
      '',
      'One USDT transfer from a wallet without TRX, with energy and bandwidth:',
      `  to an address that holds USDT:    ${existingRecipient.totalTrx} TRX`,
      `  to an address that holds no USDT: ${newRecipient.totalTrx} TRX`,
    )
    if (inactiveSenderActivationTrx) {
      lines.push(`  once more, if the sending wallet was never used on TRON: ${inactiveSenderActivationTrx} TRX`)
    }
  }
  lines.push('', `Read at ${feed.quotedAt}. Prices change during the day.`)
  return { data: feed, text: lines.join('\n') }
}

async function compare(energy: string | undefined, flags: Flags): Promise<Answer> {
  const row = {
    last_order: 'none',
    missing_energy: String(energy === undefined ? DEFAULT_ENERGY : energyAmount(energy)),
    extra_trx: trxAmount(flags['extra-trx'], '--extra-trx') ?? '0',
    other_provider_trx: trxAmount(flags['other-trx'], '--other-trx') ?? '',
  }
  const prices = await livePrices([row])
  const { answer, why, costs } = decideOn(row, prices)
  const data = {
    answer,
    reason: why,
    readAt: prices.readAt,
    ...(costs && {
      missingEnergy: costs.missing,
      billedEnergy: costs.billed,
      rentSun: costs.rent,
      burnSun: costs.burn,
      otherProviderSun: costs.other,
    }),
  }
  const lines = [`${answer}: ${why}`]
  if (costs) {
    lines.push(
      `  ${units(costs.missing)} energy missing, ${units(costs.billed)} billed`,
      `  rent ${trx(costs.rent)}, burn ${trx(costs.burn)}${costs.other === null ? '' : `, other provider ${trx(costs.other)}`}`,
      `Read at ${prices.readAt}. Prices change during the day. Bandwidth is not included.`,
    )
  }
  return { data, text: lines.join('\n'), failed: answer === 'NO PRICE' }
}

function decideOn(row: Parameters<typeof decide>[0], prices: Awaited<ReturnType<typeof livePrices>>): Decision {
  const { answer, why, ...costs } = decide(row, prices.quotes[row.missing_energy], prices.burnSun)
  return 'rent' in costs ? { answer, why, costs } : { answer, why }
}

async function status(tronergy: Tronergy, id: string | undefined): Promise<Answer> {
  if (!id) throw new UsageError('Give the ID of an operation')
  const operation = await tronergy.operations.get(id)
  const lines = [`${operation.id}: ${operation.status}`, `  mode ${operation.mode}, created ${operation.createdAt}`]
  if (operation.actualFee) lines.push(`  charged ${operation.actualFee} ${operation.feeUnit ?? ''}`.trimEnd())
  if (operation.txHash) lines.push(`  transaction ${operation.txHash}`)
  if (operation.errorCode) lines.push(`  ${operation.errorCode}: ${operation.errorMessage ?? ''}`)
  return { data: operation, text: lines.join('\n') }
}

function energyAmount(text: string): number {
  const value = /^\d[\d_,]*$/.test(text) ? Number(text.replaceAll(/[_,]/g, '')) : Number.NaN
  if (!(value >= SMALLEST_ENERGY && value <= LARGEST_ENERGY)) {
    throw new UsageError(
      `Energy must be a whole number from ${units(SMALLEST_ENERGY)} to ${units(LARGEST_ENERGY)}: ${text}`,
    )
  }
  return value
}

function trxAmount(text: string | undefined, flag: string): string | undefined {
  if (text !== undefined && !/^\d+(\.\d{1,6})?$/.test(text))
    throw new UsageError(`${flag}: not an amount of TRX: ${text}`)
  return text
}

const units = (energy: number) => energy.toLocaleString('en-US')
