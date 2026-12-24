# Tronergy SDK for TypeScript and JavaScript

Rent TRON energy and send USDT (TRC-20) from wallets that hold no TRX.

- Read the live price without an API key
- Get a quote before you send
- Rent energy for any TRON address for 1 hour
- Submit a transfer your user has signed, and follow it until it is final

Tronergy is a paid service that sells TRON energy. Reading prices is free and needs no account.

Your user's private key never goes to Tronergy. You sign locally and send only the signed transaction.

**Before you start:** every request runs on TRON mainnet and uses real funds. Relays and rentals are paid from a prepaid TRX balance. Keep your API key on your server, never in a browser or mobile app.

## Install

```sh
npm install tronergy
```

Needs Node.js 20.3 or newer. The package is an ES module and has no dependencies.

## Read the price

No API key needed.

```ts
import { Tronergy } from 'tronergy'

const tronergy = new Tronergy()
const { priceTrx } = await tronergy.price(65_000)
const { usdtTransfer } = await tronergy.priceFeed()

console.log(`65,000 energy costs ${priceTrx} TRX`)
console.log(`One gasless USDT transfer costs ${usdtTransfer?.existingRecipient.totalTrx} TRX`)
```

## Is renting worth it?

The package contains an example that compares renting with burning TRX and with another provider's price. It needs no API key and sends no order. One of its answers is "do not rent".

```sh
node node_modules/tronergy/examples/compare-energy-cost/compare.mjs
```

Add `--live` for the prices of this moment. How to use your own cases: [examples/compare-energy-cost](https://github.com/Tronergy/tronergy-packages/tree/main/examples/compare-energy-cost)

## Send USDT from a wallet without TRX

Create an API key in the [dashboard](https://dash.tronergy.io/signup?utm_source=npm&utm_medium=package&utm_campaign=js-sdk) and add TRX to your balance. The SDK builds the transfer, your code signs it, and the SDK submits it. This example signs with [TronWeb](https://www.npmjs.com/package/tronweb).

```ts
const tronergy = new Tronergy({ apiKey: process.env.TRONERGY_API_KEY })

const { operationId } = await tronergy.sendUsdt({
  sender,
  recipient,
  amount: '1',
  sign: (transaction) => tronWeb.trx.sign(transaction, privateKey),
})
const operation = await tronergy.waitForOperation(operationId)
console.log(operation.status, operation.txHash)
```

Complete script: [examples/send-usdt.ts](examples/send-usdt.ts)

## Rent energy before a payout

If your server already sends USDT on TRON, you do not need to change how you sign. Rent the energy first, then send as usual.

```ts
const energy = await tronergy.usdtTransferEnergy({ sender, recipient, amount: '25' })
const { operationId } = await tronergy.rentEnergy({ address: sender, energy })
const rental = await tronergy.waitForOperation(operationId)
if (rental.status !== 'completed') throw new Error(rental.errorCode ?? rental.status)
// Now send the USDT with your own code.
```

- `usdtTransferEnergy` asks for the real recipient. An address that holds no USDT, because it is new or sent all of it away, needs about twice as much energy.
- The rental lasts 1 hour, so send within that time.
- The idempotency key of a rental protects only the rental, never the USDT transfer. Record each transfer's transaction ID before you broadcast it, so a second run can not pay twice.
- An idempotency key you use again returns the first rental, still `completed`, even when its energy is used or its hour is over. Check the energy on the address before you send.
- Rented energy does not cover bandwidth. Keep a little TRX or free bandwidth on the sending address.
- Decide what happens if the energy does not arrive in time: stop the payout, or continue and burn TRX.

## Errors and retries

Every failed call throws a `TronergyError`. Match on its `code`, for example `INSUFFICIENT_BALANCE`. The text can change.

The SDK retries on its own after a network error, a 429 or a 5xx answer. Each order carries an idempotency key, so a retry never pays twice. To be safe after a crash of your own program, save a UUID with the order and pass it as `idempotencyKey`: the same key always returns the first order.

## Webhooks

```ts
import { verifyWebhook } from 'tronergy'

const genuine = await verifyWebhook({
  body,
  timestamp: request.headers.get('x-tronergy-timestamp'),
  signature: request.headers.get('x-tronergy-signature'),
  secret: process.env.TRONERGY_WEBHOOK_SECRET!,
})
```

Pass the raw request body, before any JSON parsing.

## All endpoints

Operations history, batches, deposits, webhooks and API keys are covered by generated functions, one per endpoint:

```ts
import { api, Tronergy } from 'tronergy'

const { client } = new Tronergy({ apiKey: process.env.TRONERGY_API_KEY })
const { data } = await api.listOperations({ client, query: { status: ['failed'] } })
```

Quickstart: https://docs.tronergy.io/docs/quickstart

This is the official SDK, maintained by Tronergy. MIT licence.
