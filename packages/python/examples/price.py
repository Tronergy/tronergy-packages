from tronergy import Tronergy

transfer = Tronergy().price_feed().usdt_transfer

print(f"To an address that holds USDT: {transfer.existing_recipient.total_trx} TRX")
print(f"To an address that holds no USDT: {transfer.new_recipient.total_trx} TRX")
