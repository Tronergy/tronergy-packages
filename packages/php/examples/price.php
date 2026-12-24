<?php

declare(strict_types=1);

require getenv('COMPOSER_AUTOLOAD') ?: __DIR__ . '/vendor/autoload.php';

$transfer = (new Tronergy\Tronergy())->priceFeed()->getUsdtTransfer();

echo "To an address that holds USDT: {$transfer->getExistingRecipient()->getTotalTrx()} TRX\n";
echo "To an address that holds no USDT: {$transfer->getNewRecipient()->getTotalTrx()} TRX\n";
