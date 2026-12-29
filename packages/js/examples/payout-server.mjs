// @ts-check
// An Express server that rents energy and then sends USDT from your own wallet, and receives Tronergy webhooks.
// Made by Tronergy. MIT licence. An example to read and to test before you use real money.
//
// WARNING: without DATABASE_URL the only record of a payout is a file in PAYOUT_DIR. The disk must stay. If your host
// gives the app a new disk and the same payout is ordered again, the USDT is sent a second time. App hosts often
// replace the disk at each release: set DATABASE_URL to a Postgres database there.
// DATABASE_URL must be the direct address of the database, not a connection pooler.
//
// Runs on TRON mainnet: it moves real USDT and spends real TRX from your Tronergy balance. That balance is prepaid and
// can not be withdrawn.
//   npm install tronergy tronweb express pg
//   TRONERGY_API_KEY=... SENDER_PRIVATE_KEY=... PAYOUT_TOKEN=... DATABASE_URL=... node payout-server.mjs
//   POST /payouts {"id": "<UUID>", "recipient": "T...", "amount": "12.5"} with the header "authorization: Bearer <PAYOUT_TOKEN>"
//   GET  /payouts/<id>
// Secrets, only for the server, never for a browser, an app or the repository: TRONERGY_API_KEY, SENDER_PRIVATE_KEY,
// PAYOUT_TOKEN, DATABASE_URL, TRONERGY_WEBHOOK_SECRET.
// HOST=0.0.0.0 opens the server to the network. Do that only behind HTTPS, because the token is in each request.
//
// Each payout is recorded before anything is paid. A recorded ID is never paid again, not even after a crash.
//   sent       the transfer succeeded on the blockchain and can not be undone any more
//   broadcast  a node took the transfer, no more than that
//   failed     no USDT was sent. The energy can be rented and paid
//   check      a person must look. With a `txID`, look for that transaction on the blockchain first. Without one, no
//              USDT was sent, but the energy can be rented and paid
// After a crash, files stay as they are: look at each one that is not `sent` or `failed`. With Postgres the next start
// or the next question about a payout does it: a saved txID is looked up on the blockchain and becomes `sent` or
// `check`, and a payout without one becomes `check`.
//
// With Postgres, several copies of this server can run. One of them at a time pays from the wallet, under a lock that
// ends with its database connection. If that connection is lost before the txID is saved, nothing is sent. If it is
// lost after that, the one transfer with that txID can still go out, and another copy can already start the next
// payout. The same payout is never sent twice. Do not send from this wallet with other programs at the same time.
import { createHash, timingSafeEqual } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import express from 'express'
import { Tronergy, toUsdtUnits, USDT_CONTRACT, verifyWebhook } from 'tronergy'
import { TronWeb } from 'tronweb'
import { openFiles, openPostgres } from './payout-store.mjs'

const {
  TRONERGY_API_KEY,
  TRONERGY_API_URL,
  TRONERGY_WEBHOOK_SECRET = '',
  SENDER_PRIVATE_KEY = '',
  PAYOUT_TOKEN = '',
  DATABASE_URL,
  PAYOUT_DIR = 'payouts',
  TRON_NODE = 'https://api.trongrid.io',
  HOST = '127.0.0.1',
  PORT = '3000',
  RECEIPT_INTERVAL_MS = '5000',
  RECEIPT_TIMEOUT_MS = '600000',
} = process.env
if (!PAYOUT_TOKEN) throw new Error('Set PAYOUT_TOKEN to a long random text. Everyone who has it can send your USDT')

const FEE_LIMIT_SUN = 20_000_000
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const tronergy = new Tronergy({ apiKey: TRONERGY_API_KEY, baseUrl: TRONERGY_API_URL })
const tronWeb = new TronWeb({ fullHost: TRON_NODE, privateKey: SENDER_PRIVATE_KEY })
const sender = String(TronWeb.address.fromPrivateKey(SENDER_PRIVATE_KEY))

/** @typedef {import('./payout-store.mjs').Payout} Payout */

/** Only the code or the text: a whole error can hold an address, a key or the signed transfer. @param {any} error */
const reasonOf = (error) => String(error?.code ?? error?.message ?? error)
/** The address of the database is a secret, and some errors have it in their text. @param {any} error @returns {never} */
function refuse(error) {
  throw new Error(`The record of the payouts can not be used: ${error?.code ?? error?.name}`)
}
const store = await (DATABASE_URL
  ? openPostgres({ url: DATABASE_URL, sender, oldFolder: PAYOUT_DIR }).catch(refuse)
  : openFiles(PAYOUT_DIR))

/**
 * Returns the payout when a node took the transfer.
 * @param {Payout} payout @param {import('./payout-store.mjs').Save} saveTxID @returns {Promise<Payout | undefined>}
 */
async function pay(payout, saveTxID) {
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
  await saveTxID({ ...payout, status: 'sending', txID })
  const { result, code } = await tronWeb.trx.sendRawTransaction(signed)
  if (!result) {
    await store.save({ ...payout, status: 'check', txID, error: String(code) })
    return undefined
  }
  await store.save({ ...payout, status: 'broadcast', txID })
  return { ...payout, txID }
}

/** Reads the receipt from the final blocks. A transaction in a new block can still disappear. @param {Payout} payout */
async function confirm(payout) {
  const deadline = Date.now() + Number(RECEIPT_TIMEOUT_MS)
  while (Date.now() < deadline) {
    await sleep(Number(RECEIPT_INTERVAL_MS))
    const { receipt } = await tronWeb.trx.getTransactionInfo(String(payout.txID)).catch(() => ({ receipt: undefined }))
    if (!receipt) continue
    const error = String(receipt.result)
    await store.save(error === 'SUCCESS' ? { ...payout, status: 'sent' } : { ...payout, status: 'check', error })
    return
  }
  await store.save({ ...payout, status: 'check', error: 'NO_RECEIPT' })
}

/** @param {string} header */
function hasToken(header) {
  const digest = (/** @type {string} */ text) => createHash('sha256').update(text).digest()
  return timingSafeEqual(digest(header), digest(`Bearer ${PAYOUT_TOKEN}`))
}

/** The IDs this server is working on. One request more for the same ID adds it once more. @type {string[]} */
const active = []
const release = (/** @type {string} */ id) => active.splice(active.indexOf(id), 1)

let queue = Promise.resolve()
/** One payout after the other, so that two of them never count on the same energy. @param {Payout} payout */
function enqueue(payout) {
  const { id } = payout
  queue = queue
    .then(() => store.whileLocked((saveTxID) => pay(payout, saveTxID)))
    .catch(async (error) => {
      const txID = (await store.read(id))?.txID
      await store.save({ ...payout, status: txID ? 'check' : 'failed', txID, error: reasonOf(error) })
    })
    .catch((error) => console.error(id, reasonOf(error)))
    .then((sent) => {
      if (sent) follow(sent)
      else release(id)
    })
}

/** Waits for the receipt without holding up the next payout. @param {Payout} payout */
const follow = (payout) =>
  confirm(payout)
    .catch((error) => console.error(payout.id, reasonOf(error)))
    .finally(() => release(payout.id))

/** @type {Promise<void> | undefined} */
let recovery
/** Payouts that a stopped server left behind. It looks for their transfers, but never pays. */
function recover() {
  recovery ??= store
    .takeOver((id) => active.includes(id))
    .then((payouts) => {
      for (const payout of payouts.filter(({ txID }) => txID)) {
        active.push(payout.id)
        follow(payout)
      }
    })
    .finally(() => {
      recovery = undefined
    })
  return recovery
}
/** @param {string} id */
async function read(id) {
  await recover()
  return store.read(id)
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
  active.push(id)
  const isNew = await store.create(payout).catch((error) => {
    release(id)
    throw error
  })
  if (isNew) {
    enqueue(payout)
    response.status(202).json(payout)
    return
  }
  release(id)
  const known = await read(id)
  const isSame = known?.recipient === recipient && known?.amount === amount
  response.status(isSame ? 200 : 409).json(isSame ? known : { error: 'This ID belongs to another payout' })
})

app.get('/payouts/:id', async (request, response) => {
  const payout = UUID.test(request.params.id) ? await read(request.params.id) : undefined
  if (payout) response.json(payout)
  else response.sendStatus(404)
})

// Express knows an error handler by its four arguments.
app.use(
  (
    /** @type {any} */ error,
    /** @type {express.Request} */ _request,
    /** @type {express.Response} */ response,
    /** @type {express.NextFunction} */ _next,
  ) => {
    const status = error.status ?? 500
    if (status === 500) console.error(reasonOf(error))
    const text =
      status === 500 ? 'Not known. Ask again with the same ID, never with a new one' : 'The request can not be read'
    response.status(status).json({ error: text })
  },
)

await recover().catch(refuse)
const server = app.listen(Number(PORT), HOST, () => {
  const address = server.address()
  console.log(`Ready on http://${HOST}:${typeof address === 'object' ? address?.port : PORT}`)
  if (!DATABASE_URL) console.log(`Payouts are recorded only in the folder ${PAYOUT_DIR}. This disk must stay`)
})
