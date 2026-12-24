# Changelog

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
- `usdt.send` and `usdt.build` check that the transaction is the transfer you asked for before you sign it.
- Examples for CommonJS, an Express payout server and a Telegram bot.

### Changed

- `operations.wait` throws when an operation fails. `waitForOperation` returned it.
- `verifyWebhook` takes the headers, returns the event, and throws when the request is not genuine.
- An answer that breaks off in the middle counts as a lost connection, so an order is repeated with the same key.
- A `Retry-After` of more than a minute is reported at once. 1.x tried again after a minute.
- While waiting, a read that fails for a moment no longer ends the wait.

### Removed

- The flat methods of 1.x, and the generated functions in `api`.
- `examples/compare-energy-cost` inside the package. `npx tronergy compare` replaces it. The example is still on GitHub.

## 1.0.1

- First version on npm.

## 1.0.0

- First version, as a file on GitHub.
