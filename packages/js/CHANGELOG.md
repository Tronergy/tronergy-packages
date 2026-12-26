# Changelog

## 2.1.1

- The README says when 65,000 energy is not enough for a USDT transfer.
- The homepage in the package data is https://tronergy.io. Nothing in the code changed.

## 2.1.0

### Added

- `checkout.createOrder` takes an `idempotencyKey` and sends one with every order. The same key returns the same order and token.
- `checkout.reportPayment` tells the API which TRX transaction pays an order.
- `checkout.price` reads the price of an amount of energy without creating an order.
- An order has `state`, `final`, `secondsLeftToPay`, `estimatedDeliverySeconds`, `reportedTxHash` and `refund`. A payment has `refund`.

### Changed

- `checkout.createOrder` is sent again after a lost answer, a 429 or a 5xx, like every other order. It was sent only once, because it had no key.

## 2.0.0

A rewrite. The README has a table for the move from 1.x.

### Added

- Works with `require` as well as `import`, with types for both.
- A method for every endpoint, in groups: `prices`, `energy`, `usdt`, `operations`, `batches`, `relays`, `balance`, `webhooks`, `keys`.
- `checkout` (beta): buy energy without an account or API key.
- `npx tronergy price`, `compare` and `status`. The tool only reads.
- An error class for each kind of failure. `error.idempotencyKey` lets you repeat a failed order safely.
- Lists that read the next pages on their own with `for await`.
- `signal`, `timeoutMs` and `maxRetries` for a single request.
- `withResponse()` for the status, headers and request ID.
- `usdt.send` and `usdt.build` check every byte of the transaction before you sign it. It must be the transfer you asked for and nothing else.
- `error.mayHaveBeenProcessed` tells whether an order can exist although the call failed.
- Addresses with a typing error are refused before anything is sent.
- Examples for CommonJS, an Express payout server and a Telegram bot.

### Changed

- `baseUrl` must use `https://`, except on your own computer.
- A `timeoutMs`, `intervalMs` or `maxRetries` that is not a usable number is an error. `Infinity` means no time limit.
- An `idempotencyKey` that is present but `undefined` is an error. It was a new order.
- An order that the API does not confirm with an ID is an error, and so is a batch of which no item could be started.
- `operations.wait` throws when an operation fails. `waitForOperation` returned it.
- `verifyWebhook` takes the headers, returns the event, and throws when the request is not genuine.
- A timeout has the code `TIMEOUT`. It was `NETWORK_ERROR`, which now only means a lost connection.
- `status` and `body` are only on `APIError`. Every `TronergyError` had them.
- An answer that breaks off in the middle counts as a lost connection, so an order is repeated with the same key.
- A `Retry-After` of more than a minute is reported at once. 1.x tried again after a minute.
- While waiting, a read that fails for a moment no longer ends the wait.

### Removed

- The flat methods of 1.x, `tronergy.client`, and the generated functions in `api`.
- `examples/compare-energy-cost` inside the package. `npx tronergy compare` replaces it. The example is still on GitHub.

### Fixed

- The texts of errors name the wrong field, the cause of a lost connection, and the address of a 404.

## 1.0.2

- `timeoutMs` works again after the garbage collector ran, and with an own `fetch` that takes only the request. Before, a call could wait for minutes or forever.
- Redirects are not followed. The error has the code `REDIRECTED`. Before, a redirect sent the API key and the order to another host.

## 1.0.1

- First version on npm.

## 1.0.0

- First version, as a file on GitHub.
