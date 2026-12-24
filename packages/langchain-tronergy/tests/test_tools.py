import pytest

import langchain_tronergy as package

NETWORK = {"chainParameter": [{"key": "getEnergyFee", "value": 100}]}


def quote(energy, sun="1933500"):
    return {"ok": True, "currency": "TRX", "billedEnergy": energy, "priceSun": sun, "quotedAt": "now"}


@pytest.fixture
def answers(monkeypatch):
    replies = {"network": NETWORK, "price": quote(131_000)}
    calls = []

    def read(url):
        calls.append(url)
        return replies["network" if url == package.NETWORK_URL else "price"]

    monkeypatch.setattr(package, "_read", read)
    return replies, calls


def test_rent_when_it_costs_less(answers):
    result = package.usdt_transfer_cost.invoke({"recipient_holds_usdt": True})
    assert (result["answer"], result["burn_trx"], result["rent"]["price_trx"]) == ("rent", 6.4285, 1.9335)
    assert answers[1][1].endswith("energy=64285")


def test_burn_when_the_rental_costs_more(answers):
    answers[0]["price"] = quote(32_000, "1200000")
    result = package.usdt_transfer_cost.invoke({"recipient_holds_usdt": True, "available_energy": 54_285})
    assert (result["answer"], result["burn_trx"]) == ("burn", 1.0)


def test_no_request_when_the_wallet_has_enough(answers):
    result = package.usdt_transfer_cost.invoke({"recipient_holds_usdt": True, "available_energy": 64_285})
    assert result["answer"] == "no rental needed" and answers[1] == []


def test_no_price_below_the_minimum(answers):
    result = package.usdt_transfer_cost.invoke({"recipient_holds_usdt": False, "available_energy": 130_000})
    assert result["answer"] == "burn" and len(answers[1]) == 1


@pytest.mark.parametrize("bad", [{}, {"ok": True, "currency": "USD"}, quote(65_000, "0"), quote(10_000)])
def test_a_bad_quote_is_never_a_price(answers, bad):
    answers[0]["price"] = bad
    text = package.tron_energy_price.invoke({"energy": 65_000})
    assert isinstance(text, str) and "Do not guess" in text


def test_every_tool_only_reads():
    assert [tool.name for tool in package.get_tools()] == ["tron_energy_price", "usdt_transfer_cost"]
