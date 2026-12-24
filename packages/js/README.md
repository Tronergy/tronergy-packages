# Tronergy SDK for JavaScript and TypeScript

Rent TRON energy before a USDT (TRC-20) transfer, or send USDT from a wallet that holds no TRX.

Tronergy is a paid service that sells TRON energy. Reading prices is free and needs no account. Everything else runs on TRON mainnet with real funds. There is no test network.

## See a price now

You need Node.js 20.3 or newer. No account, no key:

```sh
npx tronergy price
```

Is renting worth it for your transfer, or is it better to burn TRX?

```sh
npx tronergy compare 65000
```

One of the possible answers is `BURN`.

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
const { operationId } = await tronergy.energy.rent({ address: sender, energy }, { idempotencyKey: payoutId })
await tronergy.operations.wait(operationId)
// The energy is on the address for 1 hour. Now send the USDT with your own code.
```

- An address that holds no USDT needs about twice as much energy. `requiredEnergy` asks for the real recipient. It never returns less than 65,000, or 131,000 when the recipient holds no USDT. It throws when the transfer would fail.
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

Before `sign` is called, the SDK checks that the transaction is the transfer you asked for. When another device signs, use `usdt.build` and `usdt.submit`.

## Wait for the result

`operations.wait(id)` returns only when the operation is `completed`. In every other case it throws:

| Error                  | Meaning                                                                                                                                                                                                           |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OperationFailedError` | It ended as `failed`, `voided` or `expired`. See `error.code` and `error.operation`. When `error.operation.txHash` is set, look it up on the blockchain before you send again: the transfer can still have landed |
| `WaitTimeoutError`     | It was still running after 2 minutes, or your `timeoutMs`. It can still complete, so do not order again. Call `wait` again                                                                                        |

## Buy energy without an account (beta)

`checkout` needs no API key. You create an order, pay it in TRX from your own wallet, and the energy goes to the recipient. This part is new and can change.

```js
const { order, accessToken } = await new Tronergy().checkout.createOrder({ recipient, energy: 65_000 })
console.log(`Send exactly ${order.amountTrx} TRX to ${order.payTo} before ${order.expiresAt}`)
const delivered = await new Tronergy().checkout.waitForDelivery({ id: order.id, accessToken })
```

- **Send the exact amount.** Do not round it.
- **Pay from your own wallet, not from an exchange.** An exchange can change the amount or send it late, and a refund goes to the wallet that paid.
- A wrong or late amount is not delivered. Our staff refund it by hand.
- The SDK never pays for you, and it never repeats `createOrder` on its own, because an order has no idempotency key. If the call fails without an answer, an order may exist. It costs nothing while it is unpaid, and it expires. Pay only an order you have in your hands.
- `waitForDelivery` throws `CheckoutNotDeliveredError` when the payment will be refunded, and `CheckoutExpiredError` when no payment was seen.

## All methods

|                   |                                                                                           |
| ----------------- | ----------------------------------------------------------------------------------------- |
| `prices`          | `current` `feed` `history`                                                                |
| `energy`          | `rent` `estimate`                                                                         |
| `usdt`            | `requiredEnergy` `send` `build` `submit`                                                  |
| `operations`      | `get` `list` `wait` `cancel` `stats` `stream`                                             |
| `batches`         | `submit` `get` `retry`                                                                    |
| `relays`          | `estimate` `build` `submit` `modes`, for every relay mode, close to the API               |
| `balance`         | `get` `depositAddress` `accounts` `stats` `transactions` `usage` `alerts`                 |
| `webhooks`        | `list` `create` `update` `delete` `rotateSecret` `test` `deliveries` `redeliver` `verify` |
| `keys`            | `list` `revoke`                                                                           |
| `checkout` (beta) | `offer` `quote` `createOrder` `getOrder` `waitForDelivery` `payment`                      |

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

Set `timeoutMs`, `maxRetries`, `baseUrl` and `fetch` for all requests in `new Tronergy({ ... })`. `timeoutMs` counts for one attempt and is 30 seconds by default.

### Status, headers and request ID

```js
const { data, response, requestId } = await tronergy.balance.get().withResponse()
```

## Errors and retries

Every error is a `TronergyError` with a `code`, for example `INSUFFICIENT_BALANCE`. Match on `code` or on the class. The text can change.

| Class                                          | When                                                   |
| ---------------------------------------------- | ------------------------------------------------------ |
| `InvalidRequestError`                          | 400 or 422, the request can not be processed as sent   |
| `AuthenticationError`, `PermissionDeniedError` | 401, 403                                               |
| `NotFoundError`, `ConflictError`               | 404, 409                                               |
| `RateLimitError`                               | 429, see `retryAfterMs`                                |
| `ServerError`                                  | 5xx                                                    |
| `ConnectionError`, `ConnectionTimeoutError`    | No answer. The API may still have received the request |
| `RequestAbortedError`                          | Your `signal` was aborted                              |
| `InvalidInputError`, `SimulationRevertedError` | Noticed before anything was ordered                    |

The first five groups are also an `APIError`, with `status`, `body`, `hint` and `requestId`.

After a lost connection, a 429 or a 5xx, the SDK sends a request again, twice by default. It does this only when a repeat is safe. Every order with an API key carries an idempotency key, so a repeat never pays twice. If an order still fails, `error.idempotencyKey` is the key it used. Pass it again to repeat the same order:

```js
await tronergy.energy.rent(rental, { idempotencyKey: error.idempotencyKey })
```

The same key always returns the same order, also when that order failed. Use a new key, or another seller, only when you know that the first order ended without success.

To be safe when your own program crashes, save a UUID with the order first and pass it as `idempotencyKey`.

## Webhooks

```js
import { verifyWebhook } from 'tronergy'

app.post('/webhooks/tronergy', express.raw({ type: '*/*' }), async (request, response) => {
  const event = await verifyWebhook({ body: request.body, headers: request.headers, secret })
  // event.id, event.type, event.data
  response.sendStatus(204)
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

## Coming from 1.x

| 1.x                                                            | 2.0                                                                     |
| -------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `price()` `priceFeed()`                                        | `prices.current()` `prices.feed()`                                      |
| `priceHistory(hours, energy)`                                  | `prices.history({ hours, energy })`                                     |
| `balance()`                                                    | `balance.get()`                                                         |
| `usdtTransferEnergy(transfer)`                                 | `usdt.requiredEnergy(transfer)`                                         |
| `rentEnergy({ address, energy, idempotencyKey })`              | `energy.rent({ address, energy }, { idempotencyKey })`                  |
| `sendUsdt({ ..., idempotencyKey })`                            | `usdt.send({ ... }, { idempotencyKey })`                                |
| `buildUsdtTransfer(transfer)`                                  | `usdt.build(transfer)`, returns the transaction itself                  |
| `relay(signed)`                                                | `usdt.submit(signed)`                                                   |
| `estimate(request)` `execute(request)`                         | `relays.estimate(request)` `relays.submit(request, { idempotencyKey })` |
| `operation(id)`                                                | `operations.get(id)`                                                    |
| `api.listOperations({ client })` and other generated functions | A method for every endpoint, see above                                  |

Three changes in behaviour:

- `waitForOperation` returned a failed operation. `operations.wait` throws `OperationFailedError` instead.
- `verifyWebhook` takes `headers` instead of `timestamp` and `signature`. It returns the event and throws when the request is not genuine. It returned `true` or `false`.
- A timeout has the code `TIMEOUT`, no longer `NETWORK_ERROR`.

All changes: [CHANGELOG.md](https://github.com/Tronergy/tronergy-packages/blob/main/packages/js/CHANGELOG.md)

## More

[Quickstart](https://docs.tronergy.io/docs/quickstart?utm_source=npm&utm_medium=package&utm_campaign=js-sdk) · [All guides](https://docs.tronergy.io/?utm_source=npm&utm_medium=package&utm_campaign=js-sdk) · [Report a problem](https://github.com/Tronergy/tronergy-packages/issues)

This is the official SDK, maintained by Tronergy. MIT licence.
