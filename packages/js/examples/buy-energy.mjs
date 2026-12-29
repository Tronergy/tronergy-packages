// @ts-check
// Beta. Buys energy without an account. You pay the order yourself, from your own wallet: this program never pays.
//   RECIPIENT=T... node buy-energy.mjs
// RECIPIENT gets the energy: it is the wallet that sends the USDT.
// 65,000 energy covers one USDT transfer only if the address that receives the USDT already holds USDT.
// If it holds none, or if you do not know: ENERGY=131000
import { CheckoutExpiredError, CheckoutNotDeliveredError, Tronergy } from 'tronergy'

const tronergy = new Tronergy({ baseUrl: process.env.TRONERGY_API_URL })
const { order, accessToken } = await tronergy.checkout.createOrder({
  recipient: process.env.RECIPIENT ?? '',
  energy: Number(process.env.ENERGY ?? 65_000),
})

console.log(`Order ${order.id}, access token ${accessToken}`)
console.log(`Send exactly ${order.amountTrx} TRX to ${order.payTo} before ${order.expiresAt}.`)
console.log('Use your own wallet, not an exchange. A small difference often still buys energy,')
console.log('but only for the wallet that paid. Otherwise staff send the TRX back by hand.')

try {
  const { payment } = await tronergy.checkout.waitForDelivery({ id: order.id, accessToken })
  console.log(`${order.energyAmount} energy is on ${order.recipient}. Transaction ${payment?.delegationTxHash}`)
} catch (error) {
  if (!(error instanceof CheckoutExpiredError || error instanceof CheckoutNotDeliveredError)) throw error
  console.error(error.message)
  process.exitCode = 1
}
