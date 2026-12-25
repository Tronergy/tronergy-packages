# Which energy order sizes does your route cover?

Energy routes have a smallest order, a largest order and a rounding step. A wallet that is missing 32,000 energy may have to buy 42,000 or 65,000. This check shows what each size really costs, and where your present route is the better one.

It places no order and needs no API key, address or wallet. It has no dependencies and needs Node.js 20 or newer.

```sh
node check.mjs                     # prices saved in prices.json
node check.mjs --live              # our prices of this moment
node check.mjs my-route.json --live
```

```text
Missing 32000: lowest without an account: present route. Lowest of all: Tronergy, prepaid account
  burn: 3.200 TRX
  present route: billed 42000, 1.008 TRX
  Tronergy, prepaid account: billed 32000, 0.721 TRX
Missing 40500: lowest without an account: present route. Lowest of all: Tronergy, prepaid account
  burn: 4.050 TRX
  present route: billed 42000, 1.008 TRX
  Tronergy, prepaid account: billed 41000, 0.918 TRX
Missing 65000: lowest without an account: Tronergy, no account. Lowest of all: Tronergy, prepaid account
  burn: 6.500 TRX
  present route: billed 70000, 1.680 TRX
  Tronergy, prepaid account: billed 65000, 1.444 TRX
  Tronergy, no account: billed 65000, 1.500 TRX
```

`route.json` is an invented route: its limits, step and price belong to no provider or wallet. Put in your own limits and price: `min`, `max`, `step`, `sun_per_energy` for 1 hour, and `needs_account`.

## Limits of our two routes

| | Prepaid account, by API | One order, no account |
| --- | --- | --- |
| Smallest order billed | 32,000 | 65,000 |
| Largest | 10,000,000 | 131,000 |
| Rounds up to | 1,000; above 200,000 to 10,000; above 2,000,000 to 100,000 | no rounding |

So a small gap without an account belongs to another route, or to burning. For an order without an account the check uses the highest price of the range the API returns.

## What it does not tell you

- The saved prices are one observation. Prices change during the day.
- The payment transaction, bandwidth and the activation of a new address are not included.
- A price says nothing about delivery time.
- With `--live`, a price that cannot be read is asked once more after a second. If it fails again, the table shows `price missing` for it. The lowest price is then only the lowest of the others.

We are Tronergy, an energy provider.
