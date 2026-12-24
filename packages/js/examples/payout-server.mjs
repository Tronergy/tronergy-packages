// @ts-check
// An Express server that rents energy and then sends USDT from your own wallet, and receives Tronergy webhooks.
// Runs on TRON mainnet: it moves real USDT and spends real TRX from your Tronergy balance.
//   npm install tronergy tronweb express
//   TRONERGY_API_KEY=... SENDER_PRIVATE_KEY=... PAYOUT_TOKEN=... node payout-server.mjs
//   POST /payouts {"id": "<UUID>", "recipient": "T...", "amount": "12.5"} with the header "authorization: Bearer <PAYOUT_TOKEN>"
//   GET  /payouts/<id>
//
// Each payout has a file, written before anything is paid. An ID that has a file is never paid again, not even after a
// crash. The status `sent` means that the transfer succeeded on the blockchain and can not be undone any more.
// `broadcast` means only that a node took it. When a file stays at another status than `sent` or `failed`, look at it:
// with a `txID` in it, check that transaction on the blockchain first.
import { createHash, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import express from 'express'
import { Tronergy, toUsdtUnits, USDT_CONTRACT, verifyWebhook } from 'tronergy'
import { TronWeb } from 'tronweb'

const {
  TRONERGY_API_KEY,
  TRONERGY_API_URL,
  TRONERGY_WEBHOOK_SECRET = '',
  SENDER_PRIVATE_KEY = '',
  PAYOUT_TOKEN = '',
  PAYOUT_DIR = 'payouts',
  TRON_NODE = 'https://api.trongrid.io',
  PORT = '3000',
  RECEIPT_INTERVAL_MS = '5000',
} = process.env
if (!PAYOUT_TOKEN) throw new Error('Set PAYOUT_TOKEN to a long random text. Everyone who has it can send your USDT')

const FEE_LIMIT_SUN = 20_000_000
/** A transfer is final after about a minute. After this time a person has to look. */
const RECEIPT_TIMEOUT_MS = 600_000
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const tronergy = new Tronergy({ apiKey: TRONERGY_API_KEY, baseUrl: TRONERGY_API_URL })
const tronWeb = new TronWeb({ fullHost: TRON_NODE, privateKey: SENDER_PRIVATE_KEY })
const sender = String(TronWeb.address.fromPrivateKey(SENDER_PRIVATE_KEY))

/** @typedef {{ id: string, recipient: string, amount: string, status: string, txID?: string, error?: string }} Payout */

/** @param {string} id */
const fileOf = (id) => join(PAYOUT_DIR, `${id}.json`)

/** @param {string} id @returns {Promise<Payout>} */
const read = async (id) => JSON.parse(await readFile(fileOf(id), 'utf8'))

/** @param {Payout} payout */
async function save(payout) {
  const draft = `${fileOf(payout.id)}.tmp`
  await writeFile(draft, JSON.stringify(payout))
  await rename(draft, fileOf(payout.id))
}

/** @param {Payout} payout */
async function pay(payout) {
  const { id, recipient, amount } = payout
  const energy = await tronergy.usdt.requiredEnergy({ sender, recipient, amount })
  const { operationId } = await tronergy.energy.rent({ address: sender, energy }, { idempotencyKey: id })
  await tronergy.operations.wait(operationId)

  const { transaction } = await tronWeb.transactionBuilder.triggerSmartContract(
    USDT_CONTRACT,
    'transfer(address,uint256)',
    { feeLimit: FEE_LIMIT_SUN },
    [
      { type: 'address', value: recipient },
      { type: 'uint256', value: toUsdtUnits(amount) },
    ],
    sender,
  )
  const signed = await tronWeb.trx.sign(transaction, SENDER_PRIVATE_KEY)
  const { txID } = signed
  await save({ ...payout, status: 'sending', txID })
  const { result, code } = await tronWeb.trx.sendRawTransaction(signed)
  if (!result) {
    await save({ ...payout, status: 'check', txID, error: String(code) })
    return
  }
  await save({ ...payout, status: 'broadcast', txID })
  confirm({ ...payout, txID }, txID).catch((error) => console.error(id, error))
}

/** Reads the receipt from the final blocks. A transaction in a new block can still disappear. @param {Payout} payout @param {string} txID */
async function confirm(payout, txID) {
  const deadline = Date.now() + RECEIPT_TIMEOUT_MS
  while (Date.now() < deadline) {
    await sleep(Number(RECEIPT_INTERVAL_MS))
    const { receipt } = await tronWeb.trx.getTransactionInfo(txID).catch(() => ({ receipt: undefined }))
    if (!receipt) continue
    const error = String(receipt.result)
    await save(error === 'SUCCESS' ? { ...payout, status: 'sent' } : { ...payout, status: 'check', error })
    return
  }
  await save({ ...payout, status: 'check', error: 'NO_RECEIPT' })
}

/** @param {string} header */
function hasToken(header) {
  const digest = (/** @type {string} */ text) => createHash('sha256').update(text).digest()
  return timingSafeEqual(digest(header), digest(`Bearer ${PAYOUT_TOKEN}`))
}

let queue = Promise.resolve()
/** One payout after the other, so that two of them never count on the same energy. @param {Payout} payout */
function enqueue(payout) {
  queue = queue
    .then(() => pay(payout))
    .catch(async (error) => {
      const { txID } = await read(payout.id)
      await save({ ...payout, status: txID ? 'check' : 'failed', txID, error: error.code ?? error.message })
    })
    .catch((error) => console.error(payout.id, error))
}

const app = express()

app.post('/webhooks/tronergy', express.raw({ type: '*/*' }), async (request, response) => {
  try {
    const event = await verifyWebhook({ body: request.body, headers: request.headers, secret: TRONERGY_WEBHOOK_SECRET })
    console.log(event.type, event.id)
    response.sendStatus(204)
  } catch {
    response.sendStatus(400)
  }
})

app.use('/payouts', (request, response, next) => {
  if (hasToken(request.get('authorization') ?? '')) next()
  else response.sendStatus(401)
})

app.post('/payouts', express.json(), async (request, response) => {
  const { id, recipient, amount } = request.body ?? {}
  if (
    !UUID.test(id) ||
    !TronWeb.isAddress(recipient) ||
    typeof amount !== 'string' ||
    !/^\d+(\.\d{1,6})?$/.test(amount)
  ) {
    response.status(422).json({ error: 'Send id (a UUID in small letters), recipient and amount as a text' })
    return
  }
  const payout = { id, recipient, amount, status: 'started' }
  try {
    await writeFile(fileOf(id), JSON.stringify(payout), { flag: 'wx' })
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error
    const known = await read(id)
    const isSame = known.recipient === recipient && known.amount === amount
    response.status(isSame ? 200 : 409).json(isSame ? known : { error: 'This ID belongs to another payout' })
    return
  }
  enqueue(payout)
  response.status(202).json(payout)
})

app.get('/payouts/:id', async (request, response) => {
  const payout = UUID.test(request.params.id) ? await read(request.params.id).catch(() => undefined) : undefined
  if (payout) response.json(payout)
  else response.sendStatus(404)
})

await mkdir(PAYOUT_DIR, { recursive: true })
app.listen(Number(PORT), '127.0.0.1', () => console.log(`Ready on http://127.0.0.1:${PORT}`))
