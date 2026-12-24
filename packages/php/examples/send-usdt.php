<?php

declare(strict_types=1);

// Sends 1 USDT from a wallet that needs no TRX. Runs on TRON mainnet and moves real funds.
// Install tronergy/tronergy-php as its README says, then:
// composer require iexbase/tron-api:^6.0      (iexbase/tron-api 6 needs PHP 8.4)

use IEXBase\TronAPI\Crypto\LocalPrivateKeySigner;
use Tronergy\Tronergy;

require getenv('COMPOSER_AUTOLOAD') ?: __DIR__ . '/vendor/autoload.php';

$signer = new LocalPrivateKeySigner((string) getenv('SENDER_PRIVATE_KEY'));
$tronergy = new Tronergy((string) getenv('TRONERGY_API_KEY'));

$relay = $tronergy->sendUsdt(
    $signer->address()->toBase58(),
    (string) getenv('RECIPIENT'),
    '1',
    fn (array $transaction): array => [
        ...$transaction,
        'signature' => [$signer->signDigest($transaction['txID'])->toHex()],
    ],
);
$operation = $tronergy->waitForOperation($relay->getOperationId());
if ($operation->getStatus() !== 'completed') {
    throw new RuntimeException("{$operation->getStatus()}: {$operation->getErrorCode()}");
}
echo "https://tronscan.org/#/transaction/{$operation->getTxHash()}\n";
