# Is renting TRON energy worth it for this payout?

Your wallet is missing 10,000 energy. A provider quotes 27.7 sun for each unit, and burning costs 100. Renting looks almost four times cheaper.

The smallest rental we bill is 32,000 energy, so the quote is 0.886 TRX. Burning TRX for the missing 10,000 costs 1 TRX. You save 0.114 TRX, and if the provider needs an extra payment transaction that costs 0.345 TRX, you lose 0.231 TRX.

This example does that comparison for your own cases. It sends no order and needs no API key, address or wallet. It has no dependencies and needs Node.js 20 or newer.

```sh
node compare.mjs                     # prices saved in prices.json
node compare.mjs --live              # prices of this moment
node compare.mjs my-cases.csv --live
```

```text
Small gap: RENT, it saves 0.114 TRX against burning
  missing 10000, billed 32000, rent 0.886 TRX (88.6 sun for each missing energy), burn 1.000 TRX
```

## Columns of the CSV file

| Column | Meaning |
| --- | --- |
| `case` | A name for you. Do not use commas |
| `last_order` | What you know about the last rental for this payout: `none`, `rejected`, `unknown` or `delivered` |
| `missing_energy` | The energy the transfer needs minus the energy the wallet has |
| `extra_trx` | What you pay only because you rent, for example a payment transaction to the provider. `0` if you use a prepaid balance |
| `other_provider_trx` | The full price at your other provider for the same energy and the same time, or empty |

With `--live`, the example asks a TRON node for the burn price and our public price endpoint for the rental price. The only value from your file that leaves your computer is `missing_energy`. Rows with `unknown` or `delivered` are not priced.

The price endpoint answers for 10,000 to 10,000,000 energy. Outside this range, or when a price cannot be read, the row shows `NO PRICE` with the cost of burning, and the other rows still run. If you gave another provider's price and it is below burning, the answer is `OTHER PROVIDER`. `NO PRICE` does not mean free. When two options cost the same, the answer is `TIE`.

## Why a timeout is not a rejection

If your request timed out, the provider may still have accepted the order. A second order would then be paid as well. The example answers `WAIT` for `unknown`. Look up the first order, or read the energy of the wallet on the chain. Order somewhere else only after the provider clearly said no.

With the Tronergy API, send the same `idempotencyKey` again to repeat a request safely.

## What it does not tell you

- The saved prices are one observation of 24 December 2026. Prices change during the day.
- A lower price says nothing about how fast or how reliably a provider delivers.
- Bandwidth and the activation of a new address are not included.
- A Tronergy rental lasts 1 hour. Compare it with a 1 hour price.
