import { EnergyError, refuse, type Request, type Result } from './agent-energy.ts'

type Buy = (request: Request) => Promise<Result>

const STATES = ['awaiting_payment', 'confirming', 'delivering', 'delayed', 'delivered', 'refund_owed', 'refunded', 'payment_reverted', 'expired']
const REFUNDS = ['owed', 'sent', 'too_small']
const API_CODES = ['ORDER_NOT_AS_AGREED', 'TOO_MANY_OPEN_ORDERS', 'TOO_MANY_ORDERS_TODAY', 'SHOP_DISABLED', 'SHOP_BUSY', 'PRICE_UNAVAILABLE', 'NO_ANSWER']
const known = (words: string[], word: unknown) => words.find((one) => one === word) ?? 'unknown'

// The safest way: your program knows the payouts, and the model can only name one of them. It cannot invent an id,
// so it cannot pay twice for one payout. `find` returns the address and the energy, or undefined.
export function onlyKnownPayouts(buy: Buy, find: (id: string) => Promise<Omit<Request, 'id'> | undefined>): Buy {
  return async ({ id }) => {
    const payout = await find(id)
    if (!payout) throw refuse('UNKNOWN_ID', 'There is no payout with this id. Nothing was paid.')
    return buy({ recipient: payout.recipient, energyAmount: payout.energyAmount, id })
  }
}

// A tool for the model. Most agent frameworks take a name, a description, a JSON schema and a function.
// The limits are not in it, so no text that the model reads can change them.
// The model gets only texts of this example. Every other error goes to onError, because it can hold a secret.
export function createEnergyTool(buy: Buy, onError: (error: unknown) => void) {
  return {
    name: 'buy_tron_energy',
    description:
      'Buys TRON energy for one address for 1 hour and pays with real TRX. ' +
      'A new id is a new payment. Use the ID of the payout as the id, and never make another id for the same payout. ' +
      'Repeat the same id after a temporary error or an order that is not final: the same id never pays twice. ' +
      'Stop and tell the user after refund_owed, refunded, payment_reverted, expired with signed true, a broadcastError, ' +
      'REFUND_OPEN, NOT_ENOUGH_TRX, UNKNOWN_ID, a LIMIT error or a wrong address or energy amount.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The ID of the payout this energy is for. Never change it for a new try.' },
        recipient: { type: 'string', description: 'The TRON address that gets the energy. It is the one that will send the USDT.' },
        energyAmount: {
          type: 'integer',
          minimum: 65_000,
          maximum: 131_000,
          description: '65000 if the receiver of the USDT holds USDT now, 131000 if it holds none.',
        },
      },
      required: ['id', 'recipient', 'energyAmount'],
      additionalProperties: false,
    },
    async run(request: Request) {
      try {
        const { signed, order, broadcastError } = await buy(request)
        return {
          signed,
          state: known(STATES, order.state),
          final: order.final === true,
          energyAmount: Number(order.energyAmount),
          amountTrx: Number(order.amountTrx),
          refund: order.refund && { status: known(REFUNDS, order.refund.status), amountTrx: Number(order.refund.amountTrx) },
          ...(broadcastError && { broadcastError }),
        }
      } catch (error) {
        if (error instanceof EnergyError) return { error: error.code, message: error.message }
        onError(error)
        const code = known(API_CODES, (error as { code?: unknown } | undefined)?.code)
        return { error: code === 'unknown' ? 'ERROR' : code, message: 'The purchase has no result. See the log of the program.' }
      }
    },
  }
}
