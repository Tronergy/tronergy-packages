import type { TronWeb, Types } from 'tronweb'
import type { Signer } from './agent-energy.ts'

// The wallet of the agent, with TronWeb 6. It holds real TRX: keep only a small amount in it.
export function createTronSigner(tronWeb: TronWeb, address: string, readPrivateKey: () => Promise<string>): Signer {
  return {
    async sign(order) {
      const tx = await tronWeb.transactionBuilder.sendTrx(order.payTo, Number(order.amountSun), address)
      if (tx.raw_data.expiration > Date.parse(order.expiresAt)) throw new Error('Too late to pay this order')
      return tronWeb.trx.sign(tx, await readPrivateKey())
    },
    broadcast: (tx) => tronWeb.trx.sendRawTransaction(tx as Types.SignedTransaction),
  }
}
