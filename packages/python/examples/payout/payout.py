"""Rents energy, waits for it, then sends USDT with your own signing code. Runs on TRON mainnet and moves real funds.

Install tronergy as its README says, then: pip install "tronpy[offline]>=0.8"      (it needs Python 3.11)

TRONERGY_API_KEY   your Tronergy key
SENDER_PRIVATE_KEY the wallet that pays out. It is used here only, never sent anywhere
RECIPIENT, AMOUNT  who gets how much USDT, for example 12.5
PAYOUT_ID          your own unique ID of this payout, for example payout-1042. It protects the USDT transfer:
                   if a run stops or you do not know how it ended, run it again with the same ID. It never pays twice
RENTAL_KEY         a UUID you saved with this payout. It protects only the energy rental, never the USDT transfer.
                   Use a new one after a failed rental, or when the rented energy is gone
IF_NO_ENERGY       stop (default) or burn
PAYOUT_DIR         where sent payouts are recorded, "payouts" by default. Never delete it, and let every server that
                   sends payouts use the same folder. Without the record, a second run pays again
RESEND             only when a run asks for it: the ID of an earlier transfer that never reached the blockchain
TRON_NODE          a node that keeps the full history, https://api.trongrid.io by default

Send one payout at a time per wallet: two transfers at once would share the same energy.
"""

import json
import os
import re
import sys
import time
from pathlib import Path
from typing import NoReturn

from tronpy import Contract, Tron
from tronpy.exceptions import TransactionNotFound
from tronpy.keys import PrivateKey
from tronpy.providers import HTTPProvider

from tronergy import USDT_CONTRACT, Tronergy, TronergyError, to_usdt_units

FEE_LIMIT_SUN = 30_000_000
TRANSFER_ABI = [
    {
        "type": "function",
        "name": "transfer",
        "inputs": [{"name": "to", "type": "address"}, {"name": "value", "type": "uint256"}],
    }
]
# Public nodes can be minutes behind each other.
EXPIRY_MARGIN_MS = 15 * 60_000
# The energy a rental gives moves slightly with the network's total stake.
ENERGY_TOLERANCE = 0.995


def rent_energy_for_payout(
    tronergy: Tronergy, tron: Tron, sender: str, recipient: str, amount: str, rental_key: str
) -> None:
    """Rent the energy for one transfer and return when it is on the sender's address. Send within 50 minutes."""
    energy = tronergy.usdt_transfer_energy(sender, recipient, amount)
    rental = tronergy.rent_energy(sender, energy, idempotency_key=rental_key)
    operation = tronergy.wait_for_operation(rental.operation_id, timeout=90)
    if operation.status != "completed":
        code = operation.error_code or "ENERGY_NOT_DELIVERED"
        raise TronergyError(code, f"The energy did not arrive: {operation.status}")
    # A used RENTAL_KEY returns its first rental, still "completed" after the energy was used or the hour ended.
    for _ in range(5):
        if tron.get_energy(sender) >= energy * ENERGY_TOLERANCE:
            print(f"{energy} energy is ready on {sender}")
            return
        time.sleep(3)
    raise TronergyError("ENERGY_NOT_ON_ADDRESS", "The rented energy was used or has expired. Use a new RENTAL_KEY")


def stop(reason: str) -> NoReturn:
    sys.exit(f"Payout stopped, no USDT was sent by this run. {reason}")


def next_record(tron: Tron, folder: Path, payout_id: str, payout: dict) -> Path:
    """Return where to record the next transfer of this payout. Stops if an earlier one landed or can still land."""
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", payout_id):
        stop("PAYOUT_ID may have only letters, digits, - and _, at most 64")
    attempt = 1
    while (folder / f"{payout_id}.{attempt}.json").exists():
        attempt += 1
    path = folder / f"{payout_id}.{attempt}.json"
    if attempt == 1:
        return path

    earlier = json.loads((folder / f"{payout_id}.{attempt - 1}.json").read_text())
    if earlier["payout"] != payout:
        stop(f"PAYOUT_ID {payout_id} belongs to another payout: {earlier}")
    final_time = tron.get_latest_solid_block()["block_header"]["raw_data"]["timestamp"]
    try:
        receipt = tron.get_solid_transaction_info(earlier["txID"])
    except TransactionNotFound:
        if final_time <= earlier["expiration"] + EXPIRY_MARGIN_MS:
            stop(
                f"Transfer {earlier['txID']} was already sent and is not final yet. "
                "Run again in 20 minutes with the same PAYOUT_ID"
            )
        # A node that is behind also answers "not found", so a person confirms that the transfer is really missing.
        if os.environ.get("RESEND") != earlier["txID"]:
            stop(
                f"Transfer {earlier['txID']} was sent earlier but this node does not know it. Look it up on "
                "tronscan.org. Only if it is not there, run again with RESEND set to its ID"
            )
        return path
    if receipt.get("result") != "FAILED":
        print(f"Already sent, nothing to do: https://tronscan.org/#/transaction/{earlier['txID']}")
        sys.exit(0)
    return path


def send_usdt(tron: Tron, key: PrivateKey, payout: dict, record: Path) -> str:
    """Your existing payout code goes here. This one uses tronpy. Keep the order: sign, record, broadcast.

    The transfer is built on this computer. After a plain build(), sign() signs the hash that the node returned, and
    a dishonest node can return the hash of a transfer to its own address. Here it only gives the ID of a recent block.
    """
    transaction = (
        Contract(USDT_CONTRACT, abi=TRANSFER_ABI, client=tron)
        .functions.transfer(payout["recipient"], int(payout["units"]))
        .with_owner(payout["sender"])
        .fee_limit(FEE_LIMIT_SUN)
        .build(offline=True, ref_block_id=tron.get_latest_solid_block_id())
        .sign(key)
    )
    expiration = transaction.to_json()["raw_data"]["expiration"]
    # "x" fails if the file exists, so two runs at the same moment can not both send.
    try:
        file = record.open("x")
    except FileExistsError:
        stop(f"Could not create {record}. Another run is sending this payout")
    with file:
        json.dump({"txID": transaction.txid, "expiration": expiration, "payout": payout}, file)
        file.flush()
        os.fsync(file.fileno())
    try:
        tron.broadcast(transaction)
    except Exception as error:
        sys.exit(
            f"This run does not know if transfer {transaction.txid} was sent: {error}\n"
            "Do not pay in another way. Run again in 20 minutes with the same PAYOUT_ID, it never pays twice."
        )
    return transaction.txid


def main() -> None:
    key = PrivateKey(bytes.fromhex(os.environ["SENDER_PRIVATE_KEY"]))
    sender = key.public_key.to_base58check_address()
    recipient, amount = os.environ["RECIPIENT"], os.environ["AMOUNT"]
    payout = {"sender": sender, "recipient": recipient, "units": to_usdt_units(amount)}
    tronergy = Tronergy(
        os.environ["TRONERGY_API_KEY"],
        base_url=os.environ.get("TRONERGY_API", "https://apiv2.tronergy.io/api"),
    )
    tron = Tron(HTTPProvider(os.environ.get("TRON_NODE", "https://api.trongrid.io")))
    folder = Path(os.environ.get("PAYOUT_DIR", "payouts"))
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    record = next_record(tron, folder, os.environ["PAYOUT_ID"], payout)

    try:
        rent_energy_for_payout(tronergy, tron, sender, recipient, amount, os.environ["RENTAL_KEY"])
    except TronergyError as error:
        would_fail_anyway = error.code == "SIMULATION_REVERTED"
        if os.environ.get("IF_NO_ENERGY", "stop") != "burn" or would_fail_anyway:
            stop(f"{error.code}: {error}")
        print(f"No energy ({error.code}). Sending anyway, this burns TRX.")

    print(f"https://tronscan.org/#/transaction/{send_usdt(tron, key, payout, record)}")


if __name__ == "__main__":
    main()
