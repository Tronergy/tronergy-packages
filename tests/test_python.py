import hashlib
import hmac
import json
import os
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
import urllib3

from tronergy import Tronergy, TronergyError, to_usdt_units, verify_webhook
from tronergy.generated.api import APIKeysApi, BalanceApi, BatchesApi, OperationsApi, RelaysApi, WebhooksApi
from tronergy.generated.models import CreateWebhookEndpointRequest

MOCK = os.environ["MOCK_API"]
KEY = "omk_test0000.local"
SENDER = "TJ3acYsMjtPQSAGBURpwKqWcx5DsemLsCQ"
RECIPIENT = "TJRabPrwbZy45sbavfcjinPJC18kjpRTv8"
FAILING_ADDRESS = "TAbVPKWCJpKZXJA9PHTYoFTimVXNpHZWu3"


def control(path, body=None):
    data = json.dumps(body).encode() if body else None
    with urllib.request.urlopen(urllib.request.Request(MOCK + path, data=data)) as answer:
        return json.load(answer)


@pytest.fixture
def client():
    control("/__fail", {"times": 0})
    control("/__log")
    return Tronergy(KEY, base_url=MOCK)


def test_live_public_prices():
    live = Tronergy()
    rate = live.price(131_000)
    assert rate.billed_energy == 131_000
    assert round(float(rate.price_trx) * 1e6) == int(rate.price_sun)
    feed = live.price_feed().usdt_transfer
    assert float(feed.new_recipient.total_trx) > float(feed.existing_recipient.total_trx)
    assert len(live.price_history(hours=24).points) == 24


def test_live_wrong_key():
    with pytest.raises(TronergyError) as error:
        Tronergy("omk_wrong000.key").balance()
    assert (error.value.status, error.value.code) == (401, "Authentication required")


def test_missing_key_sends_nothing(client):
    with pytest.raises(TronergyError, match="needs an API key"):
        Tronergy(base_url=MOCK).balance()
    assert control("/__log") == []


def test_usdt_units():
    assert to_usdt_units("0.1") == "100000"
    assert to_usdt_units("9007199254740993.000001") == "9007199254740993000001"
    for bad in ["0", "-1", "1.0000001", "1e3", "", " 1", "1,5", "1\n", "١"]:
        with pytest.raises(TronergyError):
            to_usdt_units(bad)


def test_energy_depends_on_the_recipient(client):
    assert client.usdt_transfer_energy(SENDER, RECIPIENT, "5") == 65_000
    assert client.usdt_transfer_energy(SENDER, FAILING_ADDRESS, "5") == 131_000


def test_rent_and_wait(client):
    rented = client.rent_energy(SENDER, 65_000)
    operation = client.wait_for_operation(rented.operation_id, interval=0.01)
    assert (operation.status, operation.actual_fee) == ("completed", "1.283500000000000000")
    execute = next(entry for entry in control("/__log") if entry["path"].endswith("/execute"))
    assert execute["body"]["payload"] == {"target_address": SENDER, "energy_amount": 65_000, "duration_seconds": 3600}
    assert execute["userAgent"].startswith("tronergy-python/")

    failing = client.rent_energy(FAILING_ADDRESS, 65_000)
    operation = client.wait_for_operation(failing.operation_id, interval=0.01)
    assert (operation.status, operation.error_code) == ("failed", "ENERGY_NOT_DELIVERED")


def test_retry_repeats_the_same_key(client):
    control("/__fail", {"status": 502, "times": 2})
    client.rent_energy(SENDER, 65_000)
    keys = [entry["body"]["idempotencyKey"] for entry in control("/__log")]
    assert len(keys) == 3 and len(set(keys)) == 1


def test_gives_up_after_the_last_retry(client):
    control("/__fail", {"status": 429, "times": 9, "retryAfter": 0})
    with pytest.raises(TronergyError) as error:
        client.balance()
    assert error.value.status == 429
    assert len(control("/__log")) == 3


def test_unreachable_api():
    with pytest.raises(TronergyError) as error:
        Tronergy(KEY, base_url="http://127.0.0.1:9", max_retries=0).balance()
    assert error.value.code == "NETWORK_ERROR"


@pytest.fixture
def bad_server():
    """/301 to /308 redirect to /stolen, /hang never answers, /headers and /body send a little for ever."""
    requests = []

    class Handler(BaseHTTPRequestHandler):
        def answer(self):
            requests.append(self.path)
            kind = self.path.split("/")[1]
            if kind.isdigit():
                self.send_response(int(kind))
                self.send_header("Location", f"http://localhost:{self.server.server_port}/stolen")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if kind == "body":
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
            if kind == "headers":
                self.wfile.write(b"HTTP/1.1 200 OK\r\n")
            try:
                for _ in range(100):
                    time.sleep(0.05)
                    if kind != "hang":
                        self.wfile.write(b"x: 1\r\n" if kind == "headers" else b" ")
            except OSError:
                pass

        do_GET = do_POST = answer

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}", requests
    server.shutdown()


@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
def test_a_redirect_never_gets_the_key_or_the_order(bad_server, status):
    url, requests = bad_server
    client = Tronergy(KEY, base_url=f"{url}/{status}")
    for call in (client.balance, lambda: client.rent_energy(SENDER, 65_000)):
        with pytest.raises(TronergyError) as error:
            call()
        assert (error.value.code, error.value.status) == (f"HTTP_{status}", status)
    assert len(requests) == 2 and "/stolen" not in requests


@pytest.mark.parametrize("kind", ["hang", "headers", "body"])
def test_the_timeout_limits_the_whole_request(bad_server, kind):
    client = Tronergy(KEY, base_url=f"{bad_server[0]}/{kind}", timeout=0.3, max_retries=0)
    for call in (client.balance, lambda: client.rent_energy(SENDER, 65_000)):
        started = time.monotonic()
        with pytest.raises(TronergyError) as error:
            call()
        assert error.value.code == "NETWORK_ERROR"
        assert time.monotonic() - started < 2


def test_the_timeout_limits_generated_classes_too(bad_server):
    client = Tronergy(KEY, base_url=f"{bad_server[0]}/hang", timeout=0.3)
    started = time.monotonic()
    with pytest.raises(urllib3.exceptions.TimeoutError):
        OperationsApi(client.api_client).list_operations()
    assert time.monotonic() - started < 2


def test_too_small_a_rental(client):
    with pytest.raises(TronergyError) as error:
        client.rent_energy(SENDER, 100)
    assert error.value.code == "ENERGY_AMOUNT_BELOW_MINIMUM"
    assert error.value.body["details"]["suggestedEnergyAmount"] == 32_000


def test_send_usdt_relays_exactly_what_was_signed(client):
    seen = {}

    def sign(transaction):
        seen.update(json.loads(json.dumps(transaction)))
        return {**transaction, "signature": ["aa"]}

    client.send_usdt(SENDER, RECIPIENT, "1", sign)
    sent = control("/__log")[-1]["body"]["payload"]["signed_tx"]
    assert sent == {**seen, "signature": ["aa"]}
    assert hashlib.sha256(bytes.fromhex(sent["raw_data_hex"])).hexdigest() == sent["txID"]


def test_every_recorded_answer_parses(client):
    some_id = "00000000-0000-4000-8000-000000000003"
    api = client.api_client
    assert RelaysApi(api).list_modes().providers[0].provider_key == "tron"
    assert OperationsApi(api).list_operations(status=["failed", "expired"]).total == 3
    assert "status=failed,expired" in control("/__log")[-1]["path"].replace("%2C", ",")
    assert OperationsApi(api).get_operation_stats().relays_today == 3
    assert OperationsApi(api).cancel_operation(some_id).status == "voided"
    assert BatchesApi(api).get_batch(some_id).batch.status == "accepted"
    assert BalanceApi(api).list_balances().accounts[0].currency == "TRX"
    assert BalanceApi(api).get_balance_stats().active_accounts == 1
    assert BalanceApi(api).get_balance_alerts(some_id).config.low_balance_enabled is True
    assert BalanceApi(api).list_transactions(direction="deposit").items[0].amount == "50000000"
    assert BalanceApi(api).get_usage(period="week").network_burn_rate_sun == 420
    assert BalanceApi(api).get_deposit_address("tron").payment.token == "TRX"
    webhooks = WebhooksApi(api)
    created = webhooks.create_webhook_endpoint(CreateWebhookEndpointRequest(url="https://example.com"))
    assert created.secret.startswith("whsec_")
    assert webhooks.list_webhook_endpoints().items[0].is_active is True
    assert webhooks.list_webhook_deliveries().items[0].last_response_code == 405
    assert webhooks.test_webhook_endpoint(some_id).delivery.status == "dead"
    assert APIKeysApi(api).list_api_keys().limit == 25


def test_webhook_signature():
    body, timestamp, now = b'{"id":"1"}', "1798080708", 1798080710

    def sign(secret):
        return "v1=" + hmac.new(secret, timestamp.encode() + b"." + body, hashlib.sha256).hexdigest()

    signature = f"{sign(b'new')},{sign(b'old')}"
    assert verify_webhook(body, timestamp, signature, "old", now)
    assert not verify_webhook(body + b" ", timestamp, signature, "old", now)
    assert not verify_webhook(body, timestamp, signature, "other", now)
    assert not verify_webhook(body, timestamp, signature, "old", now + 400)
    assert not verify_webhook(body, timestamp, "v1=zz", "old", now)
    assert not verify_webhook(body, None, signature, "old", now)
