# An AI agent buys TRON energy inside your limits

Full guide: https://docs.tronergy.io/docs/guides/ai-agent-energy

An AI agent with its own TRON wallet can buy energy without an account or API key and pay with one TRX transfer. You set the limits in code: which addresses may get energy, how much, the highest price of one order and the highest total for 24 hours.

Try it. It needs Node.js 22.18 or newer, sends nothing to TRON and pays nothing:

```sh
git clone https://github.com/Tronergy/tronergy-packages.git
cd tronergy-packages && npm ci
node --no-warnings examples/agent-energy/demo.mjs
```

```text
Buy: delivered, payments sent: 1
Same id again: delivered, payments sent: 0
Unknown address: LIMIT_RECIPIENT, payments sent: 0
Too much energy: LIMIT_ENERGY, payments sent: 0
Price too high: LIMIT_ORDER, payments sent: 0
Energy not delivered: refund_owed (delivery_failed), payments sent: 1
Next one while a refund is open: REFUND_OPEN, payments sent: 0
```

## Files

| File | What it does |
| --- | --- |
| `agent-energy.ts` | The limits, the saved state and the function `buy` that you give to the agent |
| `keyless-energy.ts` | Creates one order, pays it once and follows it. From the [guide for orders without an account](https://docs.tronergy.io/docs/guides/energy-without-account) |
| `tron-signer.ts` | Signs and sends the TRX with [TronWeb](https://github.com/tronprotocol/tronweb) 6 |
| `tool.ts` | Turns `buy` into a tool for the model, and keeps the model to payouts that your program knows |
| `demo.mjs` | Runs `buy` on the stand-in for the API in this repository |

Copy the `.ts` files into your project and run `npm install tronweb`:

```ts
import { TronWeb } from 'tronweb'
import { createEnergyBuyer, createState } from './agent-energy.ts'
import { createTronSigner } from './tron-signer.ts'

// Once, before the first start: createState('purchases.db')

const agentAddress = 'T...' // the wallet of the agent
const buy = createEnergyBuyer({
  file: 'purchases.db',
  limits: { recipients: [agentAddress], maxEnergy: 131_000, maxOrderSun: 5_000_000, maxDaySun: 20_000_000 },
  signer: createTronSigner(new TronWeb({ fullHost: 'https://api.trongrid.io' }), agentAddress, readPrivateKey),
})

const { order } = await buy({ id: 'payout-1042', recipient: agentAddress, energyAmount: 65_000 })
```

**A new `id` is a new payment.** The same `id` never pays twice, but another `id` for the same payout pays again, and only `maxDaySun` stops it. So let your program set the ids. With `tool.ts` the model can only name a payout that your program knows:

```ts
import { createEnergyTool, onlyKnownPayouts } from './tool.ts'

const payouts = new Map([['payout-1042', { recipient: agentAddress, energyAmount: 65_000 }]])
export const energyTool = createEnergyTool(onlyKnownPayouts(buy, async (id) => payouts.get(id)), console.error)
```

The model gets only the error texts of this example. Every other error, for example from your secret store, goes to the last argument, here `console.error`. `readPrivateKey` is yours. The key never goes to Tronergy, and the agent must not see it.

## What to know before it runs live

- **It spends real TRX on TRON mainnet.** There is no test network. Put only a small amount into the wallet of the agent.
- **The limits are in your code.** Tronergy does not enforce them. Somebody with the private key can ignore them.
- **Use one state file for each wallet, on a disk that stays.** Without the file, `buy` refuses. Two purchases never run at once.
- **Every signed payment counts for 24 hours,** also when it expired or its TRX is owed back.
- **After `refund_owed` it buys nothing new** until the TRX is back. A person sends it by hand.
- **The demo does not test the real payment.** The stand-in believes every transaction hash. Make one small purchase yourself before the agent does.
- The agent needs TRX, also for bandwidth. `tron-signer.ts` refuses with `NOT_ENOUGH_TRX` before anything is ordered. With only USDT it cannot use this.
- **It pays the address that the API answers.** To allow only one address, set `payTo` in the limits.
- This is not x402, and Tronergy does not support x402.

Tests: `node --no-warnings --test tests/agent-energy.test.mjs`
