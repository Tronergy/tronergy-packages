# Changelog

## 1.0.3

- Security, only `examples/payout/payout.py`: the example signed the hash that the TRON node returned, so a dishonest node could get a signature for a transfer to another address. It now builds the transfer and its hash itself, with `tronpy[offline]`. If you copied this example, or your own code calls `.build().sign(key)` with tronpy, change it the same way. Nothing in the package code changed.

## 1.0.2

- The homepage in the package data is https://tronergy.io. Nothing in the code changed.

## 1.0.1

- First version on PyPI. Install it with `pip install tronergy`.
- `timeout` now limits the whole request. Before, an answer that arrived very slowly could keep a call waiting without end.
- The generated classes, for example `OperationsApi(tronergy.api_client)`, use the same `timeout`. They had none.
- `Estimate` has the new field `next_step`. A batch takes up to 25 items, as the API does. The package allowed 100.
- The payout example says what to do when a broadcast fails in an unclear way.

## 1.0.0

- First version, as a file on GitHub.
