# Our API behind a Go provider interface

A read-only contract test. It checks how our answers fit the `TronEnergyProvider` interface of the open source [crypto-payment-gateway](https://github.com/vrlda/crypto-payment-gateway) (MIT, commit `18c1fcf`). We are Tronergy, an energy provider. This is our own test, not a part of that project.

It cannot buy energy: `CreateEnergyOrder` always returns an error and sends nothing.

```sh
go test ./...
```

| Interface | Our API | Fits |
| --- | --- | --- |
| `GetPriceInfo` | `priceSun` and `billedEnergy` of the public price, no key | Yes, for 1 hour. The price of 2 transfers is not exactly 2 times the price of 1 |
| `GetAccountInfo` | `available`, TRX as text | Yes, after conversion to sun. There is no deposit address in this answer |
| `GetOrder` | `status` of an operation | Yes. An unknown status stays unknown |
| `GetOrderByOrderNo` | None | No. We have no read-only lookup by the client's number. Repeating the order with the same `idempotencyKey` returns the first one |
| `OrderNo` | `idempotencyKey`, a UUID | After conversion. The same number must always give the same UUID |
| `DurationHours` | `duration_seconds`, only 3600 | Only 1 hour. Other values must be refused |
| `TransferCount` | `energy_amount` | 65,000 for each transfer. A recipient without USDT needs 131,000, which a count cannot express |
