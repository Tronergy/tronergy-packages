import { Tronergy } from 'tronergy'

const { usdtTransfer } = await new Tronergy().priceFeed()

console.log(`To an address that holds USDT: ${usdtTransfer?.existingRecipient.totalTrx} TRX`)
console.log(`To an address that holds no USDT: ${usdtTransfer?.newRecipient.totalTrx} TRX`)
