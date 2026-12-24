"""Read-only LangChain tools for TRON transfer costs. They need no key and cannot spend anything."""

import json
from typing import Any, Callable
from urllib.request import Request, urlopen

from langchain_core.tools import BaseTool, ToolException, tool

PRICE_URL = "https://apiv2.tronergy.io/api/relayer_tron/public/rate?energy={energy}"
NETWORK_URL = "https://api.trongrid.io/wallet/getchainparameters"
SUN = 1_000_000
ENERGY_TO_HOLDER = 64_285
ENERGY_TO_EMPTY = 130_285

__all__ = ["tron_energy_price", "usdt_transfer_cost", "get_tools"]


def _read(url: str) -> dict[str, Any]:
    request = Request(url, headers={"User-Agent": "langchain-tronergy/0.1.0", "Accept": "application/json"})
    try:
        with urlopen(request, timeout=15) as response:
            return json.load(response)
    except (OSError, ValueError) as error:
        raise ToolException(f"The price could not be read: {error}. Do not guess a price.") from error


def _rental(energy: int, read: Callable[[str], dict[str, Any]]) -> dict[str, Any]:
    quote = read(PRICE_URL.format(energy=energy))
    sun = str(quote.get("priceSun", ""))
    billed = quote.get("billedEnergy")
    if quote.get("ok") is not True or quote.get("currency") != "TRX" or not sun.isdigit() or int(sun) == 0:
        raise ToolException(f"There is no price for {energy} energy. Do not guess one.")
    if not isinstance(billed, int) or billed < energy:
        raise ToolException(f"There is no price that covers {energy} energy. Do not guess one.")
    return {"price_trx": int(sun) / SUN, "billed_energy": billed, "quoted_at": quote.get("quotedAt")}


def _burn_sun(read: Callable[[str], dict[str, Any]]) -> int:
    for item in read(NETWORK_URL).get("chainParameter", []):
        if item.get("key") == "getEnergyFee" and isinstance(item.get("value"), int) and item["value"] > 0:
            return item["value"]
    raise ToolException("The network energy price could not be read. Do not guess it.")


@tool
def tron_energy_price(energy: int) -> dict[str, Any]:
    """Current Tronergy price in TRX for renting TRON energy for 1 hour, from 10,000 to 10,000,000 energy.
    The price changes during the day. This only reads a price. It does not order anything."""
    if not 10_000 <= energy <= 10_000_000:
        raise ToolException("Ask for 10,000 to 10,000,000 energy.")
    return {"energy": energy, "seller": "Tronergy", **_rental(energy, _read)}


@tool
def usdt_transfer_cost(recipient_holds_usdt: bool, available_energy: int = 0) -> dict[str, Any]:
    """Energy cost in TRX of one normal USDT (TRC-20) transfer on TRON: burning TRX against renting from Tronergy.
    available_energy is the energy the sender can use now, which is EnergyLimit minus EnergyUsed.
    Bandwidth is not included. Other sellers may cost less. This only compares. It does not send or order anything."""
    if available_energy < 0:
        raise ToolException("available_energy cannot be negative.")
    needed = ENERGY_TO_HOLDER if recipient_holds_usdt else ENERGY_TO_EMPTY
    missing = max(needed - available_energy, 0)
    result: dict[str, Any] = {"needed_energy": needed, "missing_energy": missing}
    if missing == 0:
        return {**result, "answer": "no rental needed"}
    burn = missing * _burn_sun(_read) / SUN
    result["burn_trx"] = burn
    if missing < 10_000:
        return {**result, "answer": "burn", "why": "Tronergy has no price below 10,000 energy"}
    rental = _rental(missing, _read)
    return {**result, "rent": rental, "answer": "rent" if rental["price_trx"] < burn else "burn"}


for _tool in (tron_energy_price, usdt_transfer_cost):
    _tool.handle_tool_error = True


def get_tools() -> list[BaseTool]:
    return [tron_energy_price, usdt_transfer_cost]
