"""Sends 1 USDT from a wallet that needs no TRX. Runs on TRON mainnet and moves real funds.

Install tronergy as its README says, then: pip install tronpy
"""

import os

from tronpy.keys import PrivateKey

from tronergy import Tronergy

tronergy = Tronergy(os.environ["TRONERGY_API_KEY"])
key = PrivateKey(bytes.fromhex(os.environ["SENDER_PRIVATE_KEY"]))


def sign(transaction):
    signature = key.sign_msg_hash(bytes.fromhex(transaction["txID"])).hex()
    return {**transaction, "signature": [signature]}


relay = tronergy.send_usdt(
    sender=key.public_key.to_base58check_address(),
    recipient=os.environ["RECIPIENT"],
    amount="1",
    sign=sign,
)
operation = tronergy.wait_for_operation(relay.operation_id)
if operation.status != "completed":
    raise SystemExit(f"{operation.status}: {operation.error_code}")
print(f"https://tronscan.org/#/transaction/{operation.tx_hash}")
