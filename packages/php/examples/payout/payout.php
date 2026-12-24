<?php

declare(strict_types=1);

/*
 * Rents energy, waits for it, then sends USDT with your own signing code. Runs on TRON mainnet and moves real funds.
 *
 * Install tronergy/tronergy-php as its README says, then:
 * composer require iexbase/tron-api:^6.0      (iexbase/tron-api 6 needs PHP 8.4, this example also needs ext-curl)
 *
 * TRONERGY_API_KEY   your Tronergy key
 * SENDER_PRIVATE_KEY the wallet that pays out. It is used here only, never sent anywhere
 * RECIPIENT, AMOUNT  who gets how much USDT, for example 12.5
 * PAYOUT_ID          your own unique ID of this payout, for example payout-1042. It protects the USDT transfer:
 *                    if a run stops or you do not know how it ended, run it again with the same ID. It never pays twice
 * RENTAL_KEY         a UUID you saved with this payout. It protects only the energy rental, never the USDT transfer.
 *                    Use a new one after a failed rental, or when the rented energy is gone
 * IF_NO_ENERGY       stop (default) or burn
 * PAYOUT_DIR         where sent payouts are recorded, "payouts" by default. Never delete it, and let every server that
 *                    sends payouts use the same folder. Without the record, a second run pays again
 * RESEND             only when a run asks for it: the ID of an earlier transfer that never reached the blockchain
 * TRON_NODE          a node that keeps the full history, https://api.trongrid.io by default
 *
 * Send one payout at a time per wallet: two transfers at once would share the same energy.
 */

use GuzzleHttp\Client;
use GuzzleHttp\Handler\CurlHandler;
use GuzzleHttp\HandlerStack;
use IEXBase\TronAPI\Configuration\NodeConfiguration;
use IEXBase\TronAPI\Crypto\LocalPrivateKeySigner;
use IEXBase\TronAPI\Http\GuzzleTransport;
use IEXBase\TronAPI\Tron;
use IEXBase\TronAPI\Value\Address;
use IEXBase\TronAPI\Value\Amount;
use Tronergy\Tronergy;
use Tronergy\TronergyException;

require getenv('COMPOSER_AUTOLOAD') ?: __DIR__ . '/vendor/autoload.php';

const USDT_DECIMALS = 6;
const FEE_LIMIT_TRX = '30';
// Public nodes can be minutes behind each other.
const EXPIRY_MARGIN_MS = 15 * 60_000;
// The energy a rental gives moves slightly with the network's total stake.
const ENERGY_TOLERANCE = 0.995;

/** Rents the energy for one transfer and returns when it is on the sender's address. It stays there for 1 hour. */
function rentEnergyForPayout(
    Tronergy $tronergy,
    Tron $tron,
    string $sender,
    string $recipient,
    string $amount,
    string $rentalKey,
): void {
    $energy = $tronergy->usdtTransferEnergy($sender, $recipient, $amount);
    $rental = $tronergy->rentEnergy($sender, $energy, $rentalKey);
    $operation = $tronergy->waitForOperation($rental->getOperationId(), timeoutSeconds: 90);
    if ($operation->getStatus() !== 'completed') {
        throw new TronergyException(
            $operation->getErrorCode() ?? 'ENERGY_NOT_DELIVERED',
            "The energy did not arrive: {$operation->getStatus()}",
        );
    }
    // A used RENTAL_KEY returns its first rental, still "completed" after the energy was used or the hour ended.
    for ($try = 0; $try < 5; $try++) {
        $resources = $tron->accounts()->resources(Address::fromBase58($sender));
        $available = (int) ($resources['EnergyLimit'] ?? 0) - (int) ($resources['EnergyUsed'] ?? 0);
        if ($available >= $energy * ENERGY_TOLERANCE) {
            echo "{$energy} energy is ready on {$sender}\n";

            return;
        }
        sleep(3);
    }
    throw new TronergyException(
        'ENERGY_NOT_ON_ADDRESS',
        'The rented energy was used or has expired. Use a new RENTAL_KEY',
    );
}

function stop(string $reason): never
{
    fwrite(STDERR, "Payout stopped, no USDT was sent by this run. {$reason}\n");
    exit(1);
}

/**
 * Returns where to record the next transfer of this payout. Stops if an earlier one landed or can still land.
 *
 * @param array<string, string> $payout
 */
function nextRecord(Tron $tron, string $folder, string $payoutId, array $payout): string
{
    if (preg_match('/^[A-Za-z0-9_-]{1,64}$/D', $payoutId) !== 1) {
        stop('PAYOUT_ID may have only letters, digits, - and _, at most 64');
    }
    $attempt = 1;
    while (file_exists("{$folder}/{$payoutId}.{$attempt}.json")) {
        $attempt++;
    }
    $path = "{$folder}/{$payoutId}.{$attempt}.json";
    if ($attempt === 1) {
        return $path;
    }

    $record = (string) file_get_contents("{$folder}/{$payoutId}." . ($attempt - 1) . '.json');
    $earlier = json_decode($record, true, flags: JSON_THROW_ON_ERROR);
    if ($earlier['payout'] !== $payout) {
        stop("PAYOUT_ID {$payoutId} belongs to another payout: {$record}");
    }
    $finalTime = $tron->blocks()->latest()->timestampMilliseconds;
    $receipt = $tron->transactions()->receipt($earlier['txID']);
    if ($receipt === null) {
        if ($finalTime <= $earlier['expiration'] + EXPIRY_MARGIN_MS) {
            stop("Transfer {$earlier['txID']} was already sent and is not final yet. "
                . 'Run again in 20 minutes with the same PAYOUT_ID');
        }
        // A node that is behind also answers "not found", so a person confirms that the transfer is really missing.
        if (getenv('RESEND') !== $earlier['txID']) {
            stop("Transfer {$earlier['txID']} was sent earlier but this node does not know it. Look it up on "
                . 'tronscan.org. Only if it is not there, run again with RESEND set to its ID');
        }

        return $path;
    }
    if (($receipt->rawData()['result'] ?? null) !== 'FAILED') {
        echo "Already sent, nothing to do: https://tronscan.org/#/transaction/{$earlier['txID']}\n";
        exit(0);
    }

    return $path;
}

/**
 * Your existing payout code goes here. This one uses iexbase/tron-api. Keep the order: sign, record, broadcast.
 *
 * @param array<string, string> $payout
 */
function sendUsdt(Tron $tron, LocalPrivateKeySigner $signer, array $payout, string $record): string
{
    $transaction = $tron->contracts()
        ->trc20(Address::fromBase58(Tronergy::USDT_CONTRACT), $signer->address())
        ->transfer(
            Address::fromBase58($payout['recipient']),
            Amount::fromDecimal($payout['amount'], USDT_DECIMALS),
            Amount::fromDecimal(FEE_LIMIT_TRX),
        );
    $signed = $tron->transactions()->appendSignature($transaction, $signer);
    $content = json_encode([
        'txID' => $signed->id(),
        'expiration' => $signed->rawData()['expiration'],
        'payout' => $payout,
    ], JSON_THROW_ON_ERROR);
    // "x" fails if the file exists, so two runs at the same moment can not both send.
    $file = @fopen($record, 'x');
    if ($file === false) {
        stop("Could not create {$record}. Another run may be sending this payout");
    }
    if (fwrite($file, $content) !== strlen($content) || !fsync($file)) {
        stop("Could not write {$record}");
    }

    try {
        return $tron->transactions()->broadcast($signed)->transactionId;
    } catch (Throwable $error) {
        fwrite(STDERR, "This run does not know if transfer {$signed->id()} was sent: {$error->getMessage()}\n"
            . "Do not pay in another way. Run again in 20 minutes with the same PAYOUT_ID, it never pays twice.\n");
        exit(1);
    }
}

function env(string $name, ?string $default = null): string
{
    $value = getenv($name);
    if ($value !== false && $value !== '') {
        return $value;
    }

    return $default ?? throw new RuntimeException("Set {$name}");
}

$signer = new LocalPrivateKeySigner(env('SENDER_PRIVATE_KEY'));
$sender = $signer->address()->toBase58();
$recipient = env('RECIPIENT');
$amount = env('AMOUNT');
$rentalKey = env('RENTAL_KEY');
$payout = ['sender' => $sender, 'recipient' => $recipient, 'amount' => $amount];
$ifNoEnergy = env('IF_NO_ENERGY', 'stop');
$tronergy = new Tronergy(env('TRONERGY_API_KEY'), env('TRONERGY_API', 'https://apiv2.tronergy.io/api'));
// iexbase/tron-api 6.0.3 reads answers as a stream and fails when the end of an answer comes a moment after its text,
// also after a broadcast that worked. Curl reads the whole answer first.
$transport = new GuzzleTransport(new Client(['handler' => HandlerStack::create(new CurlHandler())]));
$tron = Tron::create(NodeConfiguration::custom(env('TRON_NODE', 'https://api.trongrid.io')), $transport);
$folder = env('PAYOUT_DIR', 'payouts');
if (!is_dir($folder) && !mkdir($folder, 0o700, true)) {
    stop("Could not create {$folder}");
}
$record = nextRecord($tron, $folder, env('PAYOUT_ID'), $payout);

try {
    rentEnergyForPayout($tronergy, $tron, $sender, $recipient, $amount, $rentalKey);
} catch (TronergyException $error) {
    $wouldFailAnyway = $error->errorCode === 'SIMULATION_REVERTED';
    if ($ifNoEnergy !== 'burn' || $wouldFailAnyway) {
        stop("{$error->errorCode}: {$error->getMessage()}");
    }
    echo "No energy ({$error->errorCode}). Sending anyway, this burns TRX.\n";
}

$transactionId = sendUsdt($tron, $signer, $payout, $record);
echo "https://tronscan.org/#/transaction/{$transactionId}\n";
