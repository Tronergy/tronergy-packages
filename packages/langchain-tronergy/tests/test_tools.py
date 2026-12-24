import asyncio
import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import langchain_tronergy as package
import pytest

NETWORK = {"chainParameter": [{"key": "getEnergyFee", "value": 100}]}


def quote(energy, sun="1933500"):
    return {"ok": True, "currency": "TRX", "billedEnergy": energy, "priceSun": sun, "quotedAt": "now"}


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    monkeypatch.setattr(package, "RETRY_SECONDS", 0)
    monkeypatch.setattr(package, "_network_price", {"sun": 0, "read_at": 0.0})


@pytest.fixture
def answers(monkeypatch):
    replies = {"network": NETWORK, "price": quote(131_000)}
    calls = []

    def read(url):
        calls.append(url)
        return replies["network" if url == package.NETWORK_URL else "price"]

    monkeypatch.setattr(package, "_read", read)
    return replies, calls


def price_from(monkeypatch, replies):
    """What the price tool returns when the price API sends these raw answers, one per request."""

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.wfile.write(replies.pop(0))

        def log_message(self, *args):
            pass

    with HTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        monkeypatch.setattr(package, "PRICE_URL", f"http://127.0.0.1:{server.server_port}/{{energy}}")
        result = package.tron_energy_price.invoke({"energy": 65_000})
        server.shutdown()
    return result


def test_rent_when_it_costs_less(answers):
    result = package.usdt_transfer_cost.invoke({"recipient_holds_usdt": True})
    assert (result["answer"], result["burn_trx"], result["rent"]["price_trx"]) == ("rent", 6.4285, 1.9335)
    assert answers[1][1].endswith("energy=64285")


def test_burn_when_the_rental_costs_more(answers):
    answers[0]["price"] = quote(32_000, "1200000")
    result = package.usdt_transfer_cost.invoke({"recipient_holds_usdt": True, "available_energy": 54_285})
    assert (result["answer"], result["burn_trx"]) == ("burn", 1.0)


def test_the_network_price_is_read_once(answers):
    for _ in range(3):
        assert package.usdt_transfer_cost.invoke({"recipient_holds_usdt": True})["burn_trx"] == 6.4285
    assert answers[1].count(package.NETWORK_URL) == 1 and len(answers[1]) == 4
    package._network_price["read_at"] -= package.NETWORK_PRICE_SECONDS
    package.usdt_transfer_cost.invoke({"recipient_holds_usdt": True})
    assert answers[1].count(package.NETWORK_URL) == 2


def test_no_request_when_the_wallet_has_enough(answers):
    result = package.usdt_transfer_cost.invoke({"recipient_holds_usdt": True, "available_energy": 64_285})
    assert result["answer"] == "no rental needed" and answers[1] == []


def test_no_price_below_the_minimum(answers):
    result = package.usdt_transfer_cost.invoke({"recipient_holds_usdt": False, "available_energy": 130_000})
    assert result["answer"] == "burn" and len(answers[1]) == 1


@pytest.mark.parametrize(
    "bad", [{}, {"ok": True, "currency": "USD"}, quote(65_000, "0"), quote(65_000, "²"), quote(10_000)]
)
def test_a_bad_quote_is_never_a_price(answers, bad):
    answers[0]["price"] = bad
    text = package.tron_energy_price.invoke({"energy": 65_000})
    assert isinstance(text, str) and "Do not guess" in text


@pytest.mark.parametrize("bad", [{}, {"chainParameter": None}, {"chainParameter": [1, {"key": "getEnergyFee"}]}])
def test_a_bad_network_price_is_never_a_price(answers, bad):
    answers[0]["network"] = bad
    text = package.usdt_transfer_cost.invoke({"recipient_holds_usdt": True})
    assert isinstance(text, str) and "Do not guess" in text


@pytest.mark.parametrize(
    "answer",
    [
        b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n{",
        b"HTTP/1.1 200 OK\r\n\r\n[]",
        b"HTTP/1.1 200 OK\r\n\r\n<html>",
        b"HTTP/1.1 429 Too Many Requests\r\n\r\n",
        b"nonsense\r\n\r\n",
        b"",
    ],
)
def test_a_broken_answer_becomes_a_text_for_the_agent(monkeypatch, answer):
    text = price_from(monkeypatch, [answer, answer])
    assert isinstance(text, str) and "Do not guess" in text


def test_one_more_try_when_there_were_too_many_requests(monkeypatch):
    body = json.dumps(quote(65_000)).encode()
    result = price_from(monkeypatch, [b"HTTP/1.1 429 Too Many Requests\r\n\r\n", b"HTTP/1.1 200 OK\r\n\r\n" + body])
    assert result["price_trx"] == 1.9335


@pytest.mark.parametrize("energy", [9_999, 10_000_001, -1, 65_000.5, "many", None])
def test_wrong_input_becomes_a_text_for_the_agent(answers, energy):
    call = {"name": "tron_energy_price", "args": {"energy": energy}, "id": "1", "type": "tool_call"}
    message = package.tron_energy_price.invoke(call)
    assert message.status == "error" and "energy" in message.content
    assert answers[1] == []


def test_live_prices(monkeypatch):
    monkeypatch.setattr(package, "RETRY_SECONDS", 5)
    price = asyncio.run(package.tron_energy_price.ainvoke({"energy": 10_000}))
    assert price["price_trx"] > 0 and price["billed_energy"] >= 10_000
    for holds_usdt, energy in ((True, 64_285), (False, 130_285)):
        result = package.usdt_transfer_cost.invoke({"recipient_holds_usdt": holds_usdt})
        assert result["missing_energy"] == energy and result["rent"]["billed_energy"] >= energy
        assert result["answer"] == ("rent" if result["rent"]["price_trx"] < result["burn_trx"] else "burn")


def test_every_tool_only_reads():
    assert [tool.name for tool in package.get_tools()] == ["tron_energy_price", "usdt_transfer_cost"]
