# Changelog

## 1.0.3

- The README says how much energy a USDT transfer needs and what it burns without energy. Nothing in the code changed.

## 1.0.2

- The homepage in the package data is https://tronergy.io. Nothing in the code changed.

## 1.0.1

- First version on Packagist. Install it with `composer require tronergy/tronergy-php`.
- `Estimate` has the new field `next_step`, read with `getNextStep()`. A batch takes up to 25 items, as the API does. The package allowed 100.
- The payout example says what to do when a broadcast fails in an unclear way, and reads answers of the TRON node with curl.
- `src/Tronergy.php` is unchanged, except for the version it reports.

## 1.0.0

- First version, as a file on GitHub.
