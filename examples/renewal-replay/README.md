# Can this failed renewal use a backup energy provider?

A subscription renewal needs energy, and the rental fails. If you ask a second provider while the first order can still arrive, you may pay for both. This replay reads the journal of each renewal and allows a backup quote only when an answer proves that nothing was bought.

It places no order and needs no API key, address or wallet. It has no dependencies and needs Node.js 20 or newer.

```sh
node replay.mjs                    # the quote saved in events.json
node replay.mjs --live             # our price of this moment
node replay.mjs my-events.json
```

```text
Energy market empty: unsent, COMPARE BACKUP, backup quote 3.370700 TRX for 153000 energy
Energy ordered but not arrived: unknown, LOOK UP
Charge sent, not final: pending, WAIT
Request timed out: unknown, LOOK UP
Worker crashed after sending: unknown, LOOK UP
Period paid: confirmed, STOP
Customer has no balance: not-energy, STOP

7 renewals, 1 backup quotes, 0 orders, 0 charges
```

## The rule

| State | Proof | Next step |
| --- | --- | --- |
| `unsent` | The answer says that nothing was bought | Compare a backup quote with your limit |
| `pending` | It was sent and is not final | Wait |
| `unknown` | No answer, an unclear answer, or a crash after the intent was saved | Look it up. Do not order |
| `confirmed` | The period is paid | Stop |
| `not-energy` | The customer cannot be charged | Stop. More energy does not help |

`ENERGY_NOT_DELEGATED` is the case that is easy to get wrong: the renewal was not charged, but the energy may already be ordered and paid.

Save the intent before you send the request. Then a crash leaves a journal without an answer, and the next run looks it up. "Not found" is not a proof: the order may only be late. The [tests](../../tests/renewal-replay.test.mjs) crash the worker at each step.

The codes at the top of `replay.mjs` are an example. Replace them with the codes of your service. `max_sun` is your price limit in SUN. Without a whole number above 0 the answer is `WAIT`. With `--live`, the only value that leaves your computer is the energy amount.

We are Tronergy, an energy provider. The rule is the same for any provider. The code that places orders is in our guide [Add a second energy provider](https://docs.tronergy.io/docs/guides/second-provider).
