import type { Request, Result } from './agent-energy.ts'

// A tool for the model. Most agent frameworks take a name, a description, a JSON schema and a function.
// The limits are not in it, so no text that the model reads can change them.
export function createEnergyTool(buy: (request: Request) => Promise<Result>) {
  return {
    name: 'buy_tron_energy',
    description:
      'Buys TRON energy for one address for 1 hour and pays with real TRX. ' +
      'Use one id for each purchase and repeat it after an error or an order that is not final: the same id never pays twice. ' +
      'After refund_owed, REFUND_OPEN or a LIMIT error, stop and tell the user.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The name of this purchase, for example the ID of the payout it is for.' },
        recipient: { type: 'string', description: 'The TRON address that gets the energy. It is the one that will send the USDT.' },
        energyAmount: { type: 'integer', description: '65000 if the receiver of the USDT holds USDT now, 131000 if it holds none.' },
      },
      required: ['id', 'recipient', 'energyAmount'],
      additionalProperties: false,
    },
    async run(request: Request) {
      try {
        const { signed, order } = await buy(request)
        const { state, final, energyAmount, amountTrx, refund } = order
        return { signed, state, final, energyAmount, amountTrx, refund }
      } catch (error) {
        const { code = 'ERROR', message } = error as { code?: string; message: string }
        return { error: code, message }
      }
    },
  }
}
