from __future__ import annotations

import hashlib
import hmac
import json
import re
import threading
import time
import uuid
from concurrent.futures import Future
from concurrent.futures import TimeoutError as FutureTimeoutError
from contextvars import copy_context
from typing import Any, Callable, Dict, List, Optional, TypeVar

import certifi
import urllib3

from .generated.api.balance_api import BalanceApi
from .generated.api.operations_api import OperationsApi
from .generated.api.pricing_api import PricingApi
from .generated.api.relays_api import RelaysApi
from .generated.api_client import ApiClient
from .generated.configuration import Configuration
from .generated.exceptions import ApiException
from .generated.models.balance import Balance
from .generated.models.construct_transaction_request import ConstructTransactionRequest
from .generated.models.constructed_transaction import ConstructedTransaction
from .generated.models.estimate import Estimate
from .generated.models.estimate_request import EstimateRequest
from .generated.models.execute_request import ExecuteRequest
from .generated.models.execute_result import ExecuteResult
from .generated.models.operation import Operation
from .generated.models.price_feed import PriceFeed
from .generated.models.price_history import PriceHistory
from .generated.models.rate import Rate
from .generated.rest import RESTResponse

USDT_CONTRACT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t"
FINAL_STATUSES = frozenset({"completed", "failed", "voided", "expired"})

_DEFAULT_BASE_URL = "https://apiv2.tronergy.io/api"
_RENTAL_SECONDS = 3600
_ENERGY_EXISTING_HOLDER = 65_000
_ENERGY_NEW_HOLDER = 131_000
_MAX_RETRY_DELAY_SECONDS = 60.0
_WEBHOOK_TOLERANCE_SECONDS = 300

Result = TypeVar("Result")


class TronergyError(Exception):
    """``code`` is the ``error`` field of the API, for example ``INSUFFICIENT_BALANCE``. Match on it."""

    def __init__(self, code: str, message: str, status: int = 0, body: Optional[Dict[str, Any]] = None) -> None:
        super().__init__(message)
        self.code = code
        self.status = status
        self.body = body or {}


def to_usdt_units(amount: str) -> str:
    """Turn ``"12.5"`` USDT into ``"12500000"``, its smallest unit."""
    match = re.fullmatch(r"([0-9]+)(?:\.([0-9]{1,6}))?", amount)
    units = int(match[1]) * 1_000_000 + int((match[2] or "").ljust(6, "0")) if match else 0
    if units <= 0:
        raise TronergyError("INVALID_AMOUNT", f"Not a positive USDT amount with at most 6 decimals: {amount}")
    return str(units)


def verify_webhook(
    body: bytes,
    timestamp: Optional[str],
    signature: Optional[str],
    secret: str,
    now: Optional[float] = None,
) -> bool:
    """Check that a webhook came from Tronergy. Pass the raw request body, before any JSON parsing.

    ``timestamp`` is the ``X-Tronergy-Timestamp`` header, ``signature`` is ``X-Tronergy-Signature``.
    """
    if not timestamp or not signature or not re.fullmatch(r"[0-9]+", timestamp):
        return False
    if abs((time.time() if now is None else now) - int(timestamp)) > _WEBHOOK_TOLERANCE_SECONDS:
        return False
    expected = hmac.new(secret.encode(), timestamp.encode() + b"." + body, hashlib.sha256).hexdigest()
    given = [part.strip()[3:] for part in signature.split(",") if part.strip().startswith("v1=")]
    return any(hmac.compare_digest(value.encode(), expected.encode()) for value in given)


class _ApiClient(ApiClient):
    """Gives every call a time limit, also those of the generated classes.

    urllib3 only limits the wait for the next bytes, so an answer that arrives very slowly would never time out.
    """

    def __init__(self, configuration: Configuration, timeout: float) -> None:
        super().__init__(configuration)
        self._timeout = timeout

    def call_api(self, *args: Any, _request_timeout: Any = None, **kwargs: Any) -> RESTResponse:
        limit = _request_timeout or self._timeout
        call = super().call_api

        def request() -> RESTResponse:
            response = call(*args, **{**kwargs, "_request_timeout": limit})
            response.read()  # type: ignore[no-untyped-call]
            return response

        if not limit or not isinstance(limit, (int, float)):
            return request()
        answer: Future[RESTResponse] = Future()

        def run() -> None:
            try:
                answer.set_result(request())
            except BaseException as error:
                answer.set_exception(error)

        threading.Thread(target=copy_context().run, args=(run,), daemon=True).start()
        try:
            return answer.result(limit)
        except FutureTimeoutError:
            if answer.done():
                return answer.result()
            raise urllib3.exceptions.TimeoutError(f"No complete answer within {limit} seconds") from None


class Tronergy:
    """Client for the Tronergy API. Prices work without ``api_key``, everything else needs one.

    ``api_client`` can be passed to any class in ``tronergy.generated.api`` for the endpoints without a method here.
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        base_url: str = _DEFAULT_BASE_URL,
        timeout: float = 30.0,
        max_retries: int = 2,
    ) -> None:
        configuration = Configuration(host=base_url, api_key={"apiKey": api_key} if api_key else None)
        configuration.retries = False
        configuration.ssl_ca_cert = certifi.where()
        self.api_client = _ApiClient(configuration, float(timeout))
        self.api_client.user_agent = "tronergy-python/1.0.2"
        self._has_key = bool(api_key)
        self._max_retries = max_retries
        self._pricing = PricingApi(self.api_client)
        self._relays = RelaysApi(self.api_client)
        self._operations = OperationsApi(self.api_client)
        self._balance = BalanceApi(self.api_client)

    def price(self, energy: int = _ENERGY_EXISTING_HOLDER) -> Rate:
        """Current price of ``energy`` units. No API key needed."""
        return self._call(lambda: self._pricing.get_rate(energy=energy))

    def price_feed(self) -> PriceFeed:
        """Current price of one gasless USDT transfer. No API key needed."""
        return self._call(lambda: self._pricing.get_price_feed())

    def price_history(self, hours: int = 48, energy: int = _ENERGY_EXISTING_HOLDER) -> PriceHistory:
        """Hourly prices, at most 168 hours back. No API key needed."""
        return self._call(lambda: self._pricing.get_price_history(hours=hours, energy=energy))

    def balance(self) -> Balance:
        """Your prepaid balance in TRX."""
        self._require_key()
        return self._call(lambda: self._balance.get_balance())

    def estimate(self, mode: str, payload: Dict[str, Any]) -> Estimate:
        self._require_key()
        request = EstimateRequest.model_validate({"chain": "tron", "mode": mode, "payload": payload})
        return self._call(lambda: self._relays.estimate_relay(request))

    def execute(
        self,
        mode: str,
        payload: Dict[str, Any],
        idempotency_key: Optional[str] = None,
        quote_id: Optional[str] = None,
    ) -> ExecuteResult:
        """Submit a relay. Spends real TRX.

        Save ``idempotency_key`` before the call if you need to repeat it after a crash.
        """
        self._require_key()
        fields = {
            "chain": "tron",
            "mode": mode,
            "payload": payload,
            "idempotencyKey": idempotency_key or str(uuid.uuid4()),
            "quoteId": quote_id,
        }
        request = ExecuteRequest.model_validate({name: value for name, value in fields.items() if value is not None})
        return self._call(lambda: self._relays.execute_relay(request))

    def usdt_transfer_energy(self, sender: str, recipient: str, amount: str) -> int:
        """Energy one USDT transfer needs. Sending to an address that holds no USDT needs about twice as much.

        Never returns less than the usual amount: an estimate leaves out energy the sender already has, and another
        payout may use that energy first.
        """
        quote = self.estimate(
            "sponsored_broadcast",
            {
                "user_address": sender,
                "contract_address": USDT_CONTRACT,
                "function_selector": "transfer(address,uint256)",
                "parameter": _usdt_transfer_parameters(recipient, amount),
            },
        )
        if quote.simulation and quote.simulation.reverted:
            reason = quote.simulation.reason or "unknown reason"
            raise TronergyError("SIMULATION_REVERTED", f"This transfer would fail on chain: {reason}")
        breakdown = quote.breakdown or {}
        estimated = int(breakdown.get("effectiveEnergyAmount") or breakdown.get("energyAmount") or 0)
        holds_usdt = breakdown.get("recipientHasTokenBalance") is True
        return max(estimated, _ENERGY_EXISTING_HOLDER if holds_usdt else _ENERGY_NEW_HOLDER)

    def rent_energy(
        self,
        address: str,
        energy: int,
        idempotency_key: Optional[str] = None,
        quote_id: Optional[str] = None,
    ) -> ExecuteResult:
        """Rent energy for ``address`` for 1 hour. Energy only, bandwidth is not covered. Spends real TRX."""
        payload = {"target_address": address, "energy_amount": energy, "duration_seconds": _RENTAL_SECONDS}
        return self.execute("delegate_energy", payload, idempotency_key, quote_id)

    def build_usdt_transfer(self, sender: str, recipient: str, amount: str) -> ConstructedTransaction:
        """Build an unsigned USDT transfer. It expires after about 5 minutes."""
        self._require_key()
        request = ConstructTransactionRequest.model_validate(
            {
                "chain": "tron",
                "mode": "sponsored_broadcast",
                "senderAddress": sender,
                "contractAddress": USDT_CONTRACT,
                "functionSelector": "transfer(address,uint256)",
                "parameter": _usdt_transfer_parameters(recipient, amount),
            }
        )
        return self._call(lambda: self._relays.construct_transaction(request))

    def relay(self, signed_transaction: Dict[str, Any], idempotency_key: Optional[str] = None) -> ExecuteResult:
        """Relay a transaction your user signed. You pay its network cost."""
        return self.execute("sponsored_broadcast", {"signed_tx": signed_transaction}, idempotency_key)

    def send_usdt(
        self,
        sender: str,
        recipient: str,
        amount: str,
        sign: Callable[[Dict[str, Any]], Dict[str, Any]],
        idempotency_key: Optional[str] = None,
    ) -> ExecuteResult:
        """Build a USDT transfer, have ``sign`` sign it on your side, and relay it. The sender needs no TRX.

        Your private key never leaves your code.
        """
        built = self.build_usdt_transfer(sender, recipient, amount)
        if not built.unsigned_txs:
            raise TronergyError("NO_TRANSACTION", "The API returned no transaction to sign")
        return self.relay(sign(built.unsigned_txs[0].tx), idempotency_key)

    def operation(self, operation_id: str) -> Operation:
        self._require_key()
        result = self._call(lambda: self._operations.get_operation(operation_id))
        return result.operation

    def wait_for_operation(self, operation_id: str, timeout: float = 120.0, interval: float = 2.0) -> Operation:
        """Read the operation until it is final and return it. Check ``status``: it can be ``failed``."""
        deadline = time.monotonic() + timeout
        while True:
            operation = self.operation(operation_id)
            if operation.status in FINAL_STATUSES:
                return operation
            if time.monotonic() + interval > deadline:
                raise TronergyError(
                    "WAIT_TIMEOUT", f"Operation {operation_id} is still {operation.status} after {timeout} seconds"
                )
            time.sleep(interval)

    def _require_key(self) -> None:
        if not self._has_key:
            raise TronergyError("MISSING_API_KEY", "This call needs an API key. Create one at https://dash.tronergy.io")

    def _call(self, request: Callable[[], Result]) -> Result:
        """Every request made here is safe to repeat: it reads, quotes, or carries an idempotency key."""
        attempt = 0
        while True:
            try:
                return request()
            except ApiException as error:
                status = error.status or 0
                if attempt >= self._max_retries or (status not in (0, 429) and status < 500):
                    raise _to_tronergy_error(error) from error
                delay = _retry_after(error)
            except urllib3.exceptions.HTTPError as error:
                if attempt >= self._max_retries:
                    raise TronergyError("NETWORK_ERROR", str(error)) from error
                delay = None
            time.sleep(min(0.5 * 2**attempt if delay is None else delay, _MAX_RETRY_DELAY_SECONDS))
            attempt += 1


def _usdt_transfer_parameters(recipient: str, amount: str) -> List[Dict[str, str]]:
    return [{"type": "address", "value": recipient}, {"type": "uint256", "value": to_usdt_units(amount)}]


def _retry_after(error: ApiException) -> Optional[float]:
    value = (error.headers or {}).get("Retry-After", "")
    return float(value) if re.fullmatch(r"[0-9]+", value) else None


def _to_tronergy_error(error: ApiException) -> TronergyError:
    if not error.status:
        return TronergyError("NETWORK_ERROR", str(error.reason or "The API could not be reached"))
    try:
        body = json.loads(error.body or "{}")
    except ValueError:
        body = {}
    if not isinstance(body, dict):
        body = {}
    code = str(body.get("error") or f"HTTP_{error.status}")
    return TronergyError(code, str(body.get("message") or code), error.status, body)
