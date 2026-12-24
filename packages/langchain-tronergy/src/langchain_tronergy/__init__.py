"""Read-only LangChain tools for the energy cost of TRON transfers. They need no key and cannot spend anything."""

import json
import ssl
import time
from http.client import HTTPException
from typing import Any, Callable
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import certifi
from langchain_core.tools import BaseTool, ToolException, tool

PRICE_URL = "https://apiv2.tronergy.io/api/relayer_tron/public/rate?energy={energy}"
NETWORK_URL = "https://api.trongrid.io/wallet/getchainparameters"
SUN = 1_000_000
# What a USDT transfer used on chain in December 2026. TRON can raise or lower it.
ENERGY_TO_HOLDER = 64_285
ENERGY_TO_EMPTY = 130_285
RETRY_SECONDS = 2
# The network price changes only by a vote on TRON, and TronGrid soon refuses readers without a key.
NETWORK_PRICE_SECONDS = 600
_network_price = {"sun": 0, "read_at": 0.0}

__all__ = ["tron_energy_price", "usdt_transfer_cost", "get_tools"]


def _read(url: str) -> dict[str, Any]:
    request = Request(url, headers={"User-Agent": "langchain-tronergy/0.1.0", "Accept": "application/json"})
    # Some Python installations, for example the one from python.org on a Mac, come without root certificates.
    context = ssl.create_default_context()
    context.load_verify_locations(certifi.where())
    try:
        try:
            response = urlopen(request, timeout=15, context=context)
        except HTTPError as error:
            if error.code != 429:
                raise
            time.sleep(RETRY_SECONDS)
            response = urlopen(request, timeout=15, context=context)
        with response:
            answer = json.load(response)
    except (OSError, ValueError, HTTPException) as error:
        host = request.host.split(":")[0]
        raise ToolException(f"The price could not be read from {host}: {error}. Do not guess a price.") from error
    if not isinstance(answer, dict):
        raise ToolException("The price could not be read: unexpected answer. Do not guess a price.")
    return answer


def _rental(energy: int, read: Callable[[str], dict[str, Any]]) -> dict[str, Any]:
    quote = read(PRICE_URL.format(energy=energy))
    sun = str(quote.get("priceSun", ""))
    billed = quote.get("billedEnergy")
    if quote.get("ok") is not True or quote.get("currency") != "TRX" or not sun.isdecimal() or int(sun) == 0:
        raise ToolException(f"There is no price for {energy} energy. Do not guess one.")
    if not isinstance(billed, int) or billed < energy:
        raise ToolException(f"There is no price that covers {energy} energy. Do not guess one.")
    return {"price_trx": int(sun) / SUN, "billed_energy": billed, "quoted_at": quote.get("quotedAt")}


def _burn_sun(read: Callable[[str], dict[str, Any]]) -> int:
    if _network_price["sun"] and time.monotonic() - _network_price["read_at"] < NETWORK_PRICE_SECONDS:
        return int(_network_price["sun"])
    parameters = read(NETWORK_URL).get("chainParameter")
    for item in parameters if isinstance(parameters, list) else []:
        if isinstance(item, dict) and item.get("key") == "getEnergyFee":
            price = item.get("value")
            if isinstance(price, int) and price > 0:
                _network_price.update(sun=price, read_at=time.monotonic())
                return price
    raise ToolException("The network energy price could not be read. Do not guess it.")


@tool
def tron_energy_price(energy: int) -> dict[str, Any]:
    """Current Tronergy price in TRX for renting TRON energy for 1 hour, from 10,000 to 10,000,000 energy.
    billed_energy is the amount the price is for. It can be higher than the amount asked for.
    The price changes during the day. This only reads a price. It does not order anything."""
    if not 10_000 <= energy <= 10_000_000:
        raise ToolException("Ask for 10,000 to 10,000,000 energy.")
    return {"energy": energy, "seller": "Tronergy", **_rental(energy, _read)}


@tool
def usdt_transfer_cost(recipient_holds_usdt: bool, available_energy: int = 0) -> dict[str, Any]:
    """Energy cost in TRX of one normal USDT (TRC-20) transfer on TRON: burning TRX against renting from Tronergy.
    If you do not know whether the recipient holds USDT now, ask for both. An empty address needs twice the energy.
    available_energy is the energy the sender can use now, which is EnergyLimit minus EnergyUsed.
    The energy amounts are the usual ones and can change. Bandwidth is not included. Other sellers may cost less.
    This only compares. It does not send or order anything."""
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


def _wrong_input(error: Any) -> str:
    return "Wrong input. " + ". ".join(f"{'.'.join(map(str, item['loc']))}: {item['msg']}" for item in error.errors())


for _tool in (tron_energy_price, usdt_transfer_cost):
    _tool.handle_tool_error = True
    _tool.handle_validation_error = _wrong_input


def get_tools() -> list[BaseTool]:
    return [tron_energy_price, usdt_transfer_cost]
