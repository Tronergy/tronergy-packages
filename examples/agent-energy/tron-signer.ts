import type { TronWeb, Types } from 'tronweb'
import { refuse, type Signer } from './agent-energy.ts'

const BANDWIDTH_SUN = 650_000 // the most that TRON burns for the payment and the USDT transfer when the free bandwidth is used up

// The wallet of the agent, with TronWeb 6. It holds real TRX: keep only a small amount in it.
export function createTronSigner(tronWeb: TronWeb, address: string, readPrivateKey: () => Promise<string>): Signer {
  return {
    async check(amountSun) {
      const needed = amountSun + BANDWIDTH_SUN
      const balance = Number(await tronWeb.trx.getUnconfirmedBalance(address))
      if (!(balance >= needed)) {
        throw refuse('NOT_ENOUGH_TRX', `The wallet has ${balance} sun and needs ${needed}, bandwidth included. Nothing was paid.`)
      }
    },
    async sign(order) {
      const tx = await tronWeb.transactionBuilder.sendTrx(order.payTo, Number(order.amountSun), address)
      if (tx.raw_data.expiration > Date.parse(order.expiresAt)) throw new Error('Too late to pay this order')
      return tronWeb.trx.sign(tx, await readPrivateKey())
    },
    // TronWeb does not throw when the node refuses a transaction.
    async broadcast(tx) {
      const answer = await tronWeb.trx.sendRawTransaction(tx as Types.SignedTransaction)
      const code = String(answer.code)
      if (!answer.result && code !== 'DUP_TRANSACTION_ERROR') throw Object.assign(new Error(`The node refused it: ${code}`), { code })
    },
  }
}
