# Fee budget check for pull requests

A small change in payout code can cost real TRX: a second transfer after a slow answer, one more rental for each payout, or one unit of energy too many, so that 66,000 is billed and not 65,000. This check finds these changes in a pull request. It runs your code against stand-ins on the same computer. No TRX, no API key, no testnet.

```sh
git clone https://github.com/Tronergy/tronergy-packages.git
cd tronergy-packages
npm ci
npm run fee-budget
```

```text
Fee budget OK: 6 steps, 261000 billed energy, 0 missing.
```

You need Node.js 22.24 or newer. The run takes about 10 seconds.

## See it fail

`bad-changes` has four changes that look harmless:

```sh
patch examples/fee-budget/payouts.mjs examples/fee-budget/bad-changes/bigger-size.patch
npm run fee-budget
```

```text
Fee budget changed:
  rent energy for 1 hour, billed 131000: 1 before, 0 now
  rent energy for 1 hour, billed 132000: 0 before, 1 now
  rent energy for 1 hour, billed 65000: 2 before, 0 now
  rent energy for 1 hour, billed 66000: 0 before, 2 now
  billed energy: 261000 before, 264000 now
If you want this, run the check with --update and commit the file.
```

To undo it, run the same `patch` command with `-R`.

| Exit code | Meaning |
| --- | --- |
| 0 | The code buys and sends the same as before |
| 1 | Something changed. Also when it became cheaper |
| 2 | Not checked: your command failed or did not use the stand-ins, an option or file is wrong, or `npm ci` is missing |

## Use it for your code

1. Copy `fee-budget.json` to your repository and delete `expected`. In `accounts`, give each recipient that holds USDT a balance. Keep the first account, it is the sender.
2. Your code must read the addresses and keys from `TRONERGY_API_URL`, `TRON_NODE_URL`, `TRONERGY_API_KEY` and `SENDER_PRIVATE_KEY`. The check sets them, with keys for tests only. Any language works.
3. Save the budget once, look at it and commit it:

```sh
node ../tronergy-packages/examples/fee-budget/check.mjs --budget fee-budget.json --update -- node my-payouts.mjs
```

Without `--update` the same command is the check. In GitHub Actions:

```yaml
- uses: actions/checkout@v5
- uses: actions/checkout@v5
  with: { repository: Tronergy/tronergy-packages, path: tronergy-packages }
- uses: actions/setup-node@v5
  with: { node-version: 24 }
- run: npm ci
- run: npm ci --prefix tronergy-packages
- run: node tronergy-packages/examples/fee-budget/check.mjs --budget fee-budget.json -- node my-payouts.mjs
```

The job needs no secrets. Do not give it any.

## What it does not tell you

- **Prices.** It compares amounts of energy and rental times, not TRX. For the price of today run `npx tronergy price`.
- **Energy that a wallet already has.** "Energy that nobody rented" is what the transfers used minus what you rented. If your wallet has staked energy, you do not burn TRX for it.
- **Other energy sellers.** It counts orders to the Tronergy API and transactions to the node. Orders without an account are not supported and end with exit code 2.
- **Different code paths.** It runs your command once, without errors from the API. To test timeouts, use [tron-mock-node](https://github.com/Tronergy/tron-mock-node).
- In the stand-in, only `TAbVPKWCJpKZXJA9PHTYoFTimVXNpHZWu3` counts as a recipient without USDT when the API estimates energy.
