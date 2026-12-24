// @ts-check
// Sends 1 USDT from a wallet that needs no TRX. TronWeb signs here, the key never leaves this program.
// Runs on TRON mainnet: it moves real USDT and spends real TRX from your Tronergy balance.
//   npm install tronergy tronweb
//   TRONERGY_API_KEY=... SENDER_PRIVATE_KEY=... RECIPIENT=T... node send-usdt.mjs
import { OperationFailedError, Tronergy } from 'tronergy'
import { TronWeb } from 'tronweb'

const { TRONERGY_API_KEY, TRONERGY_API_URL, SENDER_PRIVATE_KEY = '', RECIPIENT = '', AMOUNT = '1' } = process.env

const tronergy = new Tronergy({ apiKey: TRONERGY_API_KEY, baseUrl: TRONERGY_API_URL })
const tronWeb = new TronWeb({ fullHost: 'https://api.trongrid.io' })
const sender = String(TronWeb.address.fromPrivateKey(SENDER_PRIVATE_KEY))

try {
  const { operationId } = await tronergy.usdt.send({
    sender,
    recipient: RECIPIENT,
    amount: AMOUNT,
    sign: (transaction) => tronWeb.trx.sign(transaction, SENDER_PRIVATE_KEY),
  })
  const { txHash } = await tronergy.operations.wait(operationId)
  console.log(`Sent: https://tronscan.org/#/transaction/${txHash}`)
} catch (error) {
  if (!(error instanceof OperationFailedError)) throw error
  const { txHash } = error.operation
  console.error(`Ended with ${error.code}.`)
  if (txHash)
    console.error(
      `It may still have moved the USDT. Check before you send again: https://tronscan.org/#/transaction/${txHash}`,
    )
  process.exitCode = 1
}
