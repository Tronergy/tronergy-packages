# Tronergy SDK for PHP

Rent TRON energy and send USDT (TRC-20) from wallets that hold no TRX, with [Tronergy](https://tronergy.io).

In December 2026 one USDT transfer needs 64,285 energy if the recipient holds USDT and 130,285 if it holds none. You rent 65,000 or 131,000. A server that sends without energy burns 6.4285 or 13.0285 TRX for each transfer, plus up to 0.345 TRX for bandwidth. `usdtTransferEnergy()` in this package asks our API, which simulates your transfer and answers with the size to rent. To check it on a public node without our API, run `npx tron-usdt-fee RECIPIENT`.

- Read the live price without an API key
- Get a quote before you send
- Rent energy for any TRON address for 1 hour
- Submit a transfer your user has signed, and follow it until it is final

Your user's private key never goes to Tronergy. You sign locally and send only the signed transaction.

**Before you start:** every request runs on TRON mainnet and uses real funds. Relays and rentals are paid from a prepaid TRX balance. Keep your API key on your server, never in a browser or mobile app.

## Install

```sh
composer require tronergy/tronergy-php
```

Needs PHP 8.1 or newer.

## Read the price

No API key needed.

```php
use Tronergy\Tronergy;

$tronergy = new Tronergy();
$rate = $tronergy->price(65_000);
$transfer = $tronergy->priceFeed()->getUsdtTransfer();

echo "65,000 energy costs {$rate->getPriceTrx()} TRX\n";
echo "One relayed USDT transfer costs {$transfer->getExistingRecipient()->getTotalTrx()} TRX\n";
```

## Send USDT from a wallet without TRX

Create an API key at https://dash.tronergy.io and add TRX to your balance. The SDK builds the transfer, your code signs it, and the SDK submits it. This example signs with [iexbase/tron-api](https://packagist.org/packages/iexbase/tron-api), which needs PHP 8.4.

```php
$tronergy = new Tronergy(getenv('TRONERGY_API_KEY'));

$relay = $tronergy->sendUsdt($sender, $recipient, '1', fn (array $transaction): array => [
    ...$transaction,
    'signature' => [$signer->signDigest($transaction['txID'])->toHex()],
]);
$operation = $tronergy->waitForOperation($relay->getOperationId());
echo $operation->getStatus(), ' ', $operation->getTxHash(), "\n";
```

Complete script: [examples/send-usdt.php](examples/send-usdt.php)

## Rent energy before a payout

If your server already sends USDT on TRON, you do not need to change how you sign. Rent the energy first, then send as usual.

```php
$energy = $tronergy->usdtTransferEnergy($sender, $recipient, '25');
$rental = $tronergy->rentEnergy($sender, $energy);
$operation = $tronergy->waitForOperation($rental->getOperationId());
if ($operation->getStatus() !== 'completed') {
    throw new RuntimeException($operation->getErrorCode() ?? $operation->getStatus());
}
// Now send the USDT with your own code.
```

- `usdtTransferEnergy` asks for the real recipient. An address that holds no USDT, because it is new or sent all of it away, needs about twice as much energy.
- The rental lasts 1 hour. Send within 50 minutes, because unused energy can go back a few minutes early.
- Rented energy does not cover bandwidth. Keep a little TRX or free bandwidth on the sending address.
- The idempotency key of a rental protects only the rental, never the USDT transfer. Record each transfer's transaction ID before you broadcast it, so a second run can not pay twice.
- An idempotency key you use again returns the first rental, still `completed`, even when its energy is used or its hour is over. Check the energy on the address before you send.
- Decide what happens if the energy does not arrive in time: stop the payout, or continue and burn TRX.

Complete payout script that does all of this: [examples/payout/payout.php](examples/payout/payout.php)

## Errors and retries

Every failed call throws a `Tronergy\TronergyException`. Match on its `errorCode`, for example `INSUFFICIENT_BALANCE`. The text can change.

The SDK retries on its own after a network error, a 429 or a 5xx answer. Each order carries an idempotency key, so a retry never pays twice. To be safe after a crash of your own program, save a UUID with the order and pass it as `idempotencyKey`: the same key always returns the first order.

## Webhooks

```php
use Tronergy\Webhook;

$genuine = Webhook::verify(
    file_get_contents('php://input'),
    $_SERVER['HTTP_X_TRONERGY_TIMESTAMP'] ?? null,
    $_SERVER['HTTP_X_TRONERGY_SIGNATURE'] ?? null,
    getenv('TRONERGY_WEBHOOK_SECRET'),
);
```

Pass the raw request body, before any JSON parsing.

## All endpoints

Operations history, batches, deposits, webhooks and API keys are covered by generated classes, one method per endpoint:

```php
use Tronergy\Generated\Api\OperationsApi;

$failed = (new OperationsApi($tronergy->http, $tronergy->configuration))->listOperations(status: ['failed']);
```

Quickstart: https://docs.tronergy.io/docs/quickstart

Only one transfer, and no code? You can [buy the energy without an account](https://dash.tronergy.io/buy) or [order it in a chat with an AI assistant](https://docs.tronergy.io/docs/guides/order-in-chat).

This is the official SDK, maintained by Tronergy. MIT licence.
