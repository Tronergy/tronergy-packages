// The code under test: rents energy for each payout, waits for it, then sends the USDT.
// It is short to show the check. For real money start from packages/js/examples/payout-server.mjs, which survives a crash.
import { randomUUID } from 'node:crypto'
import { Tronergy, toUsdtUnits, USDT_CONTRACT } from 'tronergy'
import { TronWeb } from 'tronweb'

const { TRONERGY_API_KEY, TRONERGY_API_URL, TRON_NODE_URL, SENDER_PRIVATE_KEY } = process.env
const PAYOUTS = [
  { recipient: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8', amount: '25' },
  { recipient: 'TFSKZ2g1YSvcZPKirGjN8m3xEus47MpCta', amount: '12.5' },
  { recipient: 'TAbVPKWCJpKZXJA9PHTYoFTimVXNpHZWu3', amount: '40' }, // holds no USDT, so it needs twice the energy
]

const tronergy = new Tronergy({ apiKey: TRONERGY_API_KEY, baseUrl: TRONERGY_API_URL })
const tronWeb = new TronWeb({ fullHost: TRON_NODE_URL, privateKey: SENDER_PRIVATE_KEY })
const sender = String(TronWeb.address.fromPrivateKey(SENDER_PRIVATE_KEY))

async function send({ recipient, amount }) {
  const { transaction } = await tronWeb.transactionBuilder.triggerSmartContract(
    USDT_CONTRACT,
    'transfer(address,uint256)',
    { feeLimit: 30_000_000 },
    [{ type: 'address', value: recipient }, { type: 'uint256', value: toUsdtUnits(amount) }],
  )
  const { result, code } = await tronWeb.trx.sendRawTransaction(await tronWeb.trx.sign(transaction))
  if (!result) throw new Error(`The node refused the transfer: ${code}`)
}

for (const payout of PAYOUTS) {
  const energy = await tronergy.usdt.requiredEnergy({ sender, ...payout })
  const { operationId } = await tronergy.energy.rent({ address: sender, energy }, { idempotencyKey: randomUUID() })
  await tronergy.operations.wait(operationId)
  await send(payout)
}
