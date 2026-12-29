# Tronergy SDK for JavaScript and TypeScript

Rent TRON energy before a USDT (TRC-20) transfer, or send USDT from a wallet that holds no TRX.

[Tronergy](https://tronergy.io) is a paid service that sells TRON energy. Reading prices is free and needs no account. Everything else runs on TRON mainnet with real funds. There is no test network.

## See a price now

You need Node.js 20.3 or newer, or a current Bun or Deno. No account, no key:

```sh
npx tronergy price
```

Is renting worth it for your transfer, or is it better to burn TRX?

```sh
npx tronergy compare 65000
```

One of the possible answers is `BURN`.

Prefer to see the requests? Open [pricing.http](https://github.com/Tronergy/tronergy-packages/tree/main/examples/http-requests) in VS Code or a JetBrains IDE. The folder also has a test order that runs on your computer.

## Install

```sh
npm install tronergy
```

It works with `import` and with `require`, has types, and has no dependencies.

```js
import { Tronergy } from 'tronergy' // or: const { Tronergy } = require('tronergy')

const tronergy = new Tronergy()
const { priceTrx } = await tronergy.prices.current(65_000)
console.log(`65,000 energy for 1 hour costs ${priceTrx} TRX`)
```

For orders, create an API key in the [dashboard](https://dash.tronergy.io/signup?utm_source=npm&utm_medium=package&utm_campaign=js-sdk) and add TRX to your balance. Keep the key on your server, never in a browser or mobile app.

## Rent energy before a payout

For a server that already sends USDT. You keep your own code for signing and sending.

```js
const tronergy = new Tronergy({ apiKey: process.env.TRONERGY_API_KEY })

const energy = await tronergy.usdt.requiredEnergy({ sender, recipient, amount: '25' })
const { operationId } = await tronergy.energy.rent({ address: sender, energy }, { idempotencyKey: payoutId }) // a UUID
await tronergy.operations.wait(operationId)
// The energy is on the address. Now send the USDT with your own code, within 50 minutes.
```

- An address that holds no USDT needs about twice as much energy. `requiredEnergy` asks for the real recipient. It never returns less than 65,000, or 131,000 when the recipient holds no USDT. It throws when the transfer would fail.
- `payoutId` must be a UUID, for example from `crypto.randomUUID()`. Save it with the payout. The API refuses any other text.
- The key protects the rental, not your USDT transfer. Save the ID of each transfer before you broadcast it, so that a second run can not pay twice.
- A key you use again returns the first rental, still `completed`, even when its hour is over. Check the energy on the address before you send.
- Rented energy does not cover bandwidth. Keep a little TRX or free bandwidth on the sending address.

## Send USDT from a wallet without TRX

The SDK builds the transfer, your code signs it, the SDK sends the signed transaction. The private key never leaves your code. Here [TronWeb](https://www.npmjs.com/package/tronweb) signs:

```js
const { operationId } = await tronergy.usdt.send({
  sender,
  recipient,
  amount: '12.5',
  sign: (transaction) => tronWeb.trx.sign(transaction, privateKey),
})
const { txHash } = await tronergy.operations.wait(operationId)
```

Before `sign` is called, the SDK checks every byte of the transaction: it must be the transfer you asked for and nothing else, with a fee limit of at most 100 TRX. The clock of your computer must be right: if it is more than about 10 minutes behind, you get the error `CLOCK_MISMATCH`. When another device signs, use `usdt.build` and `usdt.submit`.

## Wait for the result

`operations.wait(id)` returns only when the operation is `completed`. In every other case it throws:

| Error                  | Meaning                                                                                                                    |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `OperationFailedError` | It ended as `failed`, `voided` or `expired`. See `error.code` and `error.operation`, and read the rule below               |
| `WaitTimeoutError`     | It was still running after 2 minutes, or your `timeoutMs`. It can still complete, so do not order again. Call `wait` again |

**Send again only when `error.operation.retryable === true`.** In every other case the transfer can have reached the blockchain, so check there first. A missing `txHash` proves nothing: with `BROADCAST_OUTCOME_UNKNOWN` we do not know yet if the transaction landed. For a rental, "send again" means to order it again with a new key.

In rare cases a `completed` operation becomes `voided` later, because the blockchain dropped its transaction. You get an `operation.failed` webhook with the status `voided`. Treat the payout as not done and undo what you booked for it.

## Buy energy without an account (beta)

The code below needs version 2.1.0 or newer. Version 2.0 sends no idempotency key and has no `price` and no `reportPayment`: `npm view tronergy version` shows what npm has now.

`checkout` needs no API key. You create an order, pay it in TRX from your own wallet, and the energy goes to the recipient. This part is new and can change.

```js
const { checkout } = new Tronergy()
const idempotencyKey = crypto.randomUUID() // save it first
const { order, accessToken } = await checkout.createOrder({ recipient, energy: 65_000 }, { idempotencyKey })
console.log(`Send exactly ${order.amountTrx} TRX to ${order.payTo} before ${order.expiresAt}`)
// After you sent the TRX with your own wallet:
await checkout.reportPayment({ id: order.id, accessToken, txHash })
const delivered = await checkout.waitForDelivery({ id: order.id, accessToken })
```

- **Check who receives the USDT before you order.** 65,000 energy covers one USDT transfer only if that address already holds USDT. If it holds none, order `energy: 131_000`. With less, also with 70,000, the transfer burns TRX or fails with `OUT_OF_ENERGY`, and the energy is used up.
- `recipient` is the address that gets the energy: the wallet that sends the USDT.
- **Send the exact amount.** Do not round it. A small difference often still buys energy, but only for the wallet that paid. Otherwise staff send the TRX back by hand.
- **Pay from your own wallet, not from an exchange.** An exchange can change the amount or send it late, and a refund goes to the wallet that paid.
- A late payment brings no energy. Staff send the TRX back by hand.
- When more was paid than the price, `refund` can be filled in on a `delivered` order: it is only the rest.
- The SDK never pays for you. `createOrder` is safe to repeat with the same `idempotencyKey`: it returns the same order and token. The key protects the order and not your TRX transfer, so save the signed transaction before you send it, and never sign a second one for the same order.
- `reportPayment` never pays either. We find an exact payment without it too, but it can be faster, and only with it the order shows a payment of a wrong amount.
- `order.energyAmount` is the energy you pay for. It can be higher than what you asked for, so check it and `order.amountTrx` before you pay.
- `createOrder` throws `ORDER_MISMATCH` when the order is for another recipient or has less energy than you asked for. Do not pay it.
- `waitForDelivery` throws `CheckoutNotDeliveredError` when there will be no delivery. Its text says if staff refund the payment: very small payments are not sent back. It throws `CheckoutExpiredError` when no payment was seen.
- With `getOrder` you follow an order yourself: read `state`, and stop when `final` is `true`. After `refund_owed` do not buy again in a loop.
- One IP address can have 3 unpaid orders at a time and 50 new orders a day.

## All methods

|                   |                                                                                              |
| ----------------- | -------------------------------------------------------------------------------------------- |
| `prices`          | `current` `feed` `history`                                                                   |
| `energy`          | `rent` `estimate`                                                                            |
| `usdt`            | `requiredEnergy` `send` `build` `submit`                                                     |
| `operations`      | `get` `list` `wait` `cancel` `stats` `stream`                                                |
| `batches`         | `submit` `get` `retry`                                                                       |
| `relays`          | `estimate` `build` `submit` `modes`, for every relay mode, close to the API                  |
| `balance`         | `get` `depositAddress` `accounts` `stats` `transactions` `usage` `alerts`                    |
| `webhooks`        | `list` `create` `update` `delete` `rotateSecret` `test` `deliveries` `redeliver` `verify`    |
| `keys`            | `list` `revoke`                                                                              |
| `checkout` (beta) | `offer` `price` `quote` `createOrder` `reportPayment` `getOrder` `waitForDelivery` `payment` |

These spend real TRX: `energy.rent`, `usdt.send`, `usdt.submit`, `relays.submit`, `batches.submit` and `batches.retry`.

### Lists

Await a list for one page, or loop over it to read every page:

```js
for await (const operation of tronergy.operations.list({ status: ['failed'] })) console.log(operation.id)

const page = await tronergy.operations.list({ pageSize: 50 }) // page.items, page.total, page.nextPage()
```

### Options of one request

The last argument of every method that sends one request:

```js
await tronergy.balance.get({ signal, timeoutMs: 5_000, maxRetries: 0 })
```

Set `timeoutMs`, `maxRetries`, `baseUrl` and `fetch` for all requests in `new Tronergy({ ... })`. `baseUrl` must use `https://`, except on your own computer, and redirects are never followed, so your key goes to no other host. `timeoutMs` counts for one attempt and is 30 seconds by default. `Infinity` means no limit.

### Status, headers and request ID

```js
const { data, response, requestId } = await tronergy.balance.get().withResponse()
```

## Errors and retries

Every error is a `TronergyError` with a `code`, for example `INSUFFICIENT_BALANCE`. Match on `code` or on the class. The text can change. Some codes are short sentences, for example `Validation failed` or `Authentication required`.

| Class                                          | When                                                   |
| ---------------------------------------------- | ------------------------------------------------------ |
| `InvalidRequestError`                          | 400 or 422, the request can not be processed as sent   |
| `AuthenticationError`, `PermissionDeniedError` | 401, 403                                               |
| `NotFoundError`, `ConflictError`               | 404, 409                                               |
| `RateLimitError`                               | 429, see `retryAfterMs`                                |
| `BatchDispatchError`                           | No item of a batch could be started, see `batchId`     |
| `ServerError`                                  | 5xx                                                    |
| `ConnectionError`, `ConnectionTimeoutError`    | No answer. The API may still have received the request |
| `RequestAbortedError`                          | Your `signal` was aborted                              |
| `InvalidInputError`, `SimulationRevertedError` | Noticed before anything was ordered                    |

The first five groups are also an `APIError`, with `status`, `body`, `hint` and `requestId`.

After a lost connection, a 429 or a 5xx, the SDK sends a request again, twice by default. It does this only when a repeat is safe. Every order with an API key carries an idempotency key, so a repeat never pays twice.

Make the key yourself, and save it with your order before you call. Then you can repeat the order after any error, or after a crash of your own program:

```js
const idempotencyKey = crypto.randomUUID() // save it first
try {
  await tronergy.energy.rent(rental, { idempotencyKey })
} catch (error) {
  if (!error.mayHaveBeenProcessed) throw error // a clear refusal: nothing was ordered
  await tronergy.energy.rent(rental, { idempotencyKey }) // the same key, so the same order
}
```

- `error.mayHaveBeenProcessed` is `true` when an attempt ended with a lost connection, a time limit, a 5xx or an answer that makes no sense. The order may exist then, even when a later attempt was refused with a 4xx.
- The same key always returns the same order, also when that order failed. Use a new key, or another seller, only when you know that the first order ended without success.
- Leave `idempotencyKey` out and the SDK makes a new key, which you find in `error.idempotencyKey`. A key that is present but `undefined` is an error, because it would be a second order.
- `batches.submit` throws `BatchDispatchError` when no item could be started. Call `batches.retry(error.batchId)`.

## Webhooks

```js
import { verifyWebhook } from 'tronergy'

app.post('/webhooks/tronergy', express.raw({ type: '*/*' }), async (request, response) => {
  try {
    const event = await verifyWebhook({ body: request.body, headers: request.headers, secret })
    // event.id, event.type, event.data
    response.sendStatus(204)
  } catch {
    response.sendStatus(400)
  }
})
```

It throws `WebhookVerificationError` when the request is not from Tronergy or is older than 5 minutes. Pass the body as received, before any JSON parsing. An event can arrive twice, so remember its `id`.

## Command line

```text
tronergy price [energy]      what energy costs right now
tronergy compare [energy]    rent this energy or burn TRX for it
tronergy status <id>         one of your operations, with the key from TRONERGY_API_KEY
```

Add `--json` for programs. The tool only reads. It never places an order. To compare many cases from a file, use [compare-energy-cost](https://github.com/Tronergy/tronergy-packages/tree/main/examples/compare-energy-cost).

## Examples

| File                                            | What it does                                                          | Costs                 |
| ----------------------------------------------- | --------------------------------------------------------------------- | --------------------- |
| [price.cjs](examples/price.cjs)                 | The price in a CommonJS project                                       | Nothing               |
| [telegram-bot.mjs](examples/telegram-bot.mjs)   | A Telegram bot that answers `/price`                                  | Nothing               |
| [payout-server.mjs](examples/payout-server.mjs) | An Express server that rents energy, sends USDT and receives webhooks | Real TRX and USDT     |
| [send-usdt.mjs](examples/send-usdt.mjs)         | Sends USDT from a wallet without TRX, signed with TronWeb             | Real TRX and USDT     |
| [buy-energy.mjs](examples/buy-energy.mjs)       | Creates an order without an account (beta)                            | Nothing until you pay |

To try them without paying, [run the stand-in for the API on your computer](https://docs.tronergy.io/docs/guides/test-on-your-computer?utm_source=npm&utm_medium=package&utm_campaign=js-sdk) and set `TRONERGY_API_URL` to its address.

### The payout server

> **Without `DATABASE_URL` the disk must stay.** The only record of a payout is then a file. If your host gives the app a new disk and the same payout is ordered again, the USDT is sent a second time. On an app host, set `DATABASE_URL` to a Postgres database.

Made by Tronergy, MIT licence. This is an example: read it, and test it before you use real money. We tested it on our own computer with a stand-in for the API, a mock TRON node and Postgres 16. We did not test it on Replit or Lovable. It spends your Tronergy balance, which is prepaid and cannot be withdrawn.

Copy [payout-server.mjs](examples/payout-server.mjs) and [payout-store.mjs](examples/payout-store.mjs) into one folder, and run `npm install tronergy tronweb express pg` there.

These are secrets. Keep them in the secret settings of your server, never in a browser, an app or a repository: `TRONERGY_API_KEY`, `SENDER_PRIVATE_KEY`, `PAYOUT_TOKEN`, `DATABASE_URL`, `TRONERGY_WEBHOOK_SECRET`.

- The server writes the payout to the table before it rents or sends anything. The same ID with the same recipient and amount returns the saved payout. With other values the answer is 409.
- After a crash it never pays by itself. A payout with a saved `txID` is looked up on the blockchain and becomes `sent` or `check`. One without a `txID` becomes `check`. A person has to look at each `check`.
- Several copies of the server can run. One at a time pays from the wallet, under a Postgres lock. If the connection with the lock is lost before the `txID` is saved, nothing is sent. If it is lost later, that one transfer can still go out, and another copy can already start the next payout. No payout is sent twice.
- `DATABASE_URL` must be the direct address of the database, not a connection pooler. Some hosts show the pooler address first. A pooler in transaction mode breaks the lock: payouts can then stay at `started`. The server does not notice this.
- The table is now the only protection. Do not empty it, do not go back to files, and after restoring an old backup compare it with the blockchain before you send again.
- `HOST` is `127.0.0.1`. Use `HOST=0.0.0.0` only behind HTTPS, because each request carries the token.

Try it without paying. You need git, Docker and a current Node.js 22, 24 or 26:

```sh
git clone https://github.com/Tronergy/tronergy-packages.git && cd tronergy-packages
npm ci && npm ci --prefix packages/js && npm --prefix packages/js run build
node --test tests/payout-server.test.mjs
```

The test starts everything itself. It also shows the danger: with files and a new disk, the same payout is sent twice.

## Coming from 1.x

| 1.x                                                                               | 2.0                                                                     |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `price()` `priceFeed()`                                                           | `prices.current()` `prices.feed()`                                      |
| `priceHistory(hours, energy)`                                                     | `prices.history({ hours, energy })`                                     |
| `balance()`                                                                       | `balance.get()`                                                         |
| `usdtTransferEnergy(transfer)`                                                    | `usdt.requiredEnergy(transfer)`                                         |
| `rentEnergy({ address, energy, idempotencyKey })`                                 | `energy.rent({ address, energy }, { idempotencyKey })`                  |
| `sendUsdt({ ..., idempotencyKey })`                                               | `usdt.send({ ... }, { idempotencyKey })`                                |
| `buildUsdtTransfer(transfer)`                                                     | `usdt.build(transfer)`, returns the transaction itself                  |
| `relay(signed)`                                                                   | `usdt.submit(signed)`                                                   |
| `estimate(request)` `execute(request)`                                            | `relays.estimate(request)` `relays.submit(request, { idempotencyKey })` |
| `operation(id)`                                                                   | `operations.get(id)`                                                    |
| `tronergy.client`, `api.listOperations({ client })` and other generated functions | A method for every endpoint, see above                                  |

Changes in behaviour:

- `waitForOperation` returned a failed operation. `operations.wait` throws `OperationFailedError` instead.
- `verifyWebhook` takes `headers` instead of `timestamp` and `signature`. It returns the event and throws when the request is not genuine. It returned `true` or `false`.
- A timeout has the code `TIMEOUT`, no longer `NETWORK_ERROR`. Only a lost connection is `NETWORK_ERROR`.
- `status` and `body` are only on an `APIError`. Other errors had `status` 0 and an empty `body`.

All changes: [CHANGELOG.md](https://github.com/Tronergy/tronergy-packages/blob/main/packages/js/CHANGELOG.md)

## Related tools

Small open tools that work without a Tronergy account:

- [tron-usdt-fee](https://github.com/Tronergy/tron-usdt-fee): what one USDT transfer will cost. `npx tron-usdt-fee RECIPIENT`
- [tron-tx-verdict](https://github.com/Tronergy/tron-tx-verdict): is a sent transaction final, and is it safe to pay again
- [tron-error-explainer](https://github.com/Tronergy/tron-error-explainer): what a TRON error means and what to do next
- [tron-mock-node](https://github.com/Tronergy/tron-mock-node): a mock TRON node for tests of timeouts, lost and failed payments
- [tron-permissions](https://github.com/Tronergy/tron-permissions): read, build and check multisig permissions

## More

[Quickstart](https://docs.tronergy.io/docs/quickstart?utm_source=npm&utm_medium=package&utm_campaign=js-sdk) · [All guides](https://docs.tronergy.io/?utm_source=npm&utm_medium=package&utm_campaign=js-sdk) · [Report a problem](https://github.com/Tronergy/tronergy-packages/issues)

This is the official SDK, maintained by Tronergy. MIT licence.
