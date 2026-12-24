// Sends 1 USDT from a wallet that needs no TRX. Runs on TRON mainnet and moves real funds.
import { Tronergy } from 'tronergy'
import { TronWeb } from 'tronweb'

const tronergy = new Tronergy({ apiKey: process.env.TRONERGY_API_KEY! })
const privateKey = process.env.SENDER_PRIVATE_KEY!
const tronWeb = new TronWeb({ fullHost: 'https://api.trongrid.io' })

const { operationId } = await tronergy.sendUsdt({
  sender: TronWeb.address.fromPrivateKey(privateKey) as string,
  recipient: process.env.RECIPIENT!,
  amount: '1',
  sign: (transaction) => tronWeb.trx.sign(transaction, privateKey),
})

const operation = await tronergy.waitForOperation(operationId)
if (operation.status !== 'completed') throw new Error(`${operation.status}: ${operation.errorCode}`)
console.log(`https://tronscan.org/#/transaction/${operation.txHash}`)
