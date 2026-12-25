# langchain-tronergy

Two LangChain tools that compare the energy cost of a USDT (TRC-20) transfer on TRON: burning TRX or renting energy from [Tronergy](https://tronergy.io). They only read public prices. They need no API key and cannot send or order anything.

## Install

```sh
pip install langchain-tronergy
```

Needs Python 3.10 or newer and works with `langchain-core` 0.3 and 1.x.

## Use

| Tool | Answers |
|---|---|
| `tron_energy_price` | What do 10,000 to 10,000,000 energy cost for 1 hour at Tronergy now? |
| `usdt_transfer_cost` | Is it cheaper to burn TRX or to rent energy for this transfer? |

```python
from langchain_tronergy import get_tools

tools = get_tools()
print(tools[1].invoke({"recipient_holds_usdt": True}))
```

Pass `get_tools()` to your agent like any other list of LangChain tools. When a price cannot be read, or the agent sends wrong input, the tool answers with a text that says so. It never makes up a price.

## What the numbers mean

- A transfer to an address that already holds USDT usually needs 64,285 energy, and one to an address with no USDT 130,285. These two amounts are fixed in the package. They were measured on chain in December 2026, and TRON can raise or lower them.
- The price of burned energy comes from TronGrid and is kept for 10 minutes. The rental price comes live from our price API. A rental can be billed for more energy than you ask for. `billed_energy` shows the amount.
- Bandwidth is not included.
- The comparison covers burning and Tronergy only. Other sellers may cost less.

The tools send the energy amount to our price API and ask TronGrid for the network price. They send no wallet address.

Documentation: https://docs.tronergy.io

This is the official package, maintained by Tronergy. MIT licence.
