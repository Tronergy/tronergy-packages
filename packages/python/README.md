# Tronergy SDK for Python

Rent TRON energy and send USDT (TRC-20) from wallets that hold no TRX, with [Tronergy](https://tronergy.io).

- Read the live price without an API key
- Get a quote before you send
- Rent energy for any TRON address for 1 hour
- Submit a transfer your user has signed, and follow it until it is final

Your user's private key never goes to Tronergy. You sign locally and send only the signed transaction.

**Before you start:** every request runs on TRON mainnet and uses real funds. Relays and rentals are paid from a prepaid TRX balance. Keep your API key on your server, never in a browser or mobile app.

## Install

```sh
pip install tronergy
```

Needs Python 3.9 or newer.

## Read the price

No API key needed.

```python
from tronergy import Tronergy

tronergy = Tronergy()
rate = tronergy.price(65_000)
transfer = tronergy.price_feed().usdt_transfer

print(f"65,000 energy costs {rate.price_trx} TRX")
print(f"One gasless USDT transfer costs {transfer.existing_recipient.total_trx} TRX")
```

## Send USDT from a wallet without TRX

Create an API key at https://dash.tronergy.io and add TRX to your balance. The SDK builds the transfer, your code signs it, and the SDK submits it. This example signs with [tronpy](https://pypi.org/project/tronpy/).

```python
tronergy = Tronergy(os.environ["TRONERGY_API_KEY"])

def sign(transaction):
    signature = key.sign_msg_hash(bytes.fromhex(transaction["txID"])).hex()
    return {**transaction, "signature": [signature]}

relay = tronergy.send_usdt(sender, recipient, "1", sign)
operation = tronergy.wait_for_operation(relay.operation_id)
print(operation.status, operation.tx_hash)
```

Complete script: [examples/send_usdt.py](https://github.com/Tronergy/tronergy-packages/blob/main/packages/python/examples/send_usdt.py)

## Rent energy before a payout

If your server already sends USDT on TRON, you do not need to change how you sign. Rent the energy first, then send as usual.

```python
energy = tronergy.usdt_transfer_energy(sender, recipient, "25")
rental = tronergy.rent_energy(sender, energy)
operation = tronergy.wait_for_operation(rental.operation_id)
if operation.status != "completed":
    raise RuntimeError(operation.error_code)
# Now send the USDT with your own code.
```

- `usdt_transfer_energy` asks for the real recipient. An address that holds no USDT, because it is new or sent all of it away, needs about twice as much energy.
- The rental lasts 1 hour. Send within 50 minutes, because unused energy can go back a few minutes early.
- Rented energy does not cover bandwidth. Keep a little TRX or free bandwidth on the sending address.
- The idempotency key of a rental protects only the rental, never the USDT transfer. Record each transfer's transaction ID before you broadcast it, so a second run can not pay twice.
- An idempotency key you use again returns the first rental, still `completed`, even when its energy is used or its hour is over. Check the energy on the address before you send.
- Decide what happens if the energy does not arrive in time: stop the payout, or continue and burn TRX.

Complete payout script that does all of this: [examples/payout/payout.py](https://github.com/Tronergy/tronergy-packages/blob/main/packages/python/examples/payout/payout.py)

## Errors and retries

Every failed call raises a `TronergyError`. Match on its `code`, for example `INSUFFICIENT_BALANCE`. The text can change.

The SDK retries on its own after a network error, a 429 or a 5xx answer. Each order carries an idempotency key, so a retry never pays twice. To be safe after a crash of your own program, save a UUID with the order and pass it as `idempotency_key`: the same key always returns the first order.

A request that has no complete answer after 30 seconds counts as a network error. Change the limit with `Tronergy(api_key, timeout=10)`.

## Webhooks

```python
from tronergy import verify_webhook

genuine = verify_webhook(
    body=raw_body,
    timestamp=headers.get("X-Tronergy-Timestamp"),
    signature=headers.get("X-Tronergy-Signature"),
    secret=os.environ["TRONERGY_WEBHOOK_SECRET"],
)
```

Pass the raw request body, before any JSON parsing.

## All endpoints

Operations history, batches, deposits, webhooks and API keys are covered by generated classes, one method per endpoint:

```python
from tronergy.generated.api import OperationsApi

failed = OperationsApi(tronergy.api_client).list_operations(status=["failed"])
```

Quickstart: https://docs.tronergy.io/docs/quickstart

This is the official SDK, maintained by Tronergy. MIT licence.
