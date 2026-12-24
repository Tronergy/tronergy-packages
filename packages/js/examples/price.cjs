// The live price in a CommonJS project. No API key needed: node price.cjs
const { Tronergy } = require('tronergy')

async function main() {
  const tronergy = new Tronergy({ baseUrl: process.env.TRONERGY_API_URL })
  const { priceTrx } = await tronergy.prices.current(65_000)
  console.log(`65,000 energy for 1 hour costs ${priceTrx} TRX`)
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
