# langchain-tronergy

Two LangChain tools that tell an agent what a USDT transfer on TRON costs. They only read public prices. They need no API key and cannot send or order anything.

| Tool | Answers |
|---|---|
| `tron_energy_price` | What do 10,000 to 10,000,000 energy cost for 1 hour at Tronergy now? |
| `usdt_transfer_cost` | Is it cheaper to burn TRX or to rent energy for this transfer? |

```python
from langchain_tronergy import get_tools

tools = get_tools()
print(tools[1].invoke({"recipient_holds_usdt": True}))
```

A transfer to an address that already holds USDT needs 64,285 energy. A transfer to an address with no USDT needs 130,285. The cost of bandwidth is not included, and the comparison covers burning and Tronergy only. Other sellers may cost less.

The tools send the energy amount to our price API and ask TronGrid for the network price. They send no wallet address.
