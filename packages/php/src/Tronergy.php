<?php

declare(strict_types=1);

namespace Tronergy;

use GuzzleHttp\Client;
use GuzzleHttp\Exception\ConnectException;
use GuzzleHttp\Exception\TransferException;
use GuzzleHttp\HandlerStack;
use Psr\Http\Message\RequestInterface;
use Tronergy\Generated\Api\BalanceApi;
use Tronergy\Generated\Api\OperationsApi;
use Tronergy\Generated\Api\PricingApi;
use Tronergy\Generated\Api\RelaysApi;
use Tronergy\Generated\ApiException;
use Tronergy\Generated\Configuration;
use Tronergy\Generated\Model\ApiError;
use Tronergy\Generated\Model\Balance;
use Tronergy\Generated\Model\ConstructedTransaction;
use Tronergy\Generated\Model\ConstructTransactionRequest;
use Tronergy\Generated\Model\ContractParameter;
use Tronergy\Generated\Model\Estimate;
use Tronergy\Generated\Model\EstimateRequest;
use Tronergy\Generated\Model\ExecuteRequest;
use Tronergy\Generated\Model\ExecuteResult;
use Tronergy\Generated\Model\Operation;
use Tronergy\Generated\Model\PriceFeed;
use Tronergy\Generated\Model\PriceHistory;
use Tronergy\Generated\Model\Rate;

/**
 * Client for the Tronergy API. Prices work without an API key, everything else needs one.
 *
 * Pass `$http` and `$configuration` to any class in `Tronergy\Generated\Api` for the endpoints without a method here.
 */
final class Tronergy
{
    public const USDT_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
    public const FINAL_STATUSES = ['completed', 'failed', 'voided', 'expired'];

    private const DEFAULT_BASE_URL = 'https://apiv2.tronergy.io/api';
    private const RENTAL_SECONDS = 3600;
    private const ENERGY_EXISTING_HOLDER = 65_000;
    private const ENERGY_NEW_HOLDER = 131_000;
    private const MAX_RETRY_DELAY_SECONDS = 60.0;

    public readonly Client $http;
    public readonly Configuration $configuration;
    private readonly PricingApi $pricing;
    private readonly RelaysApi $relays;
    private readonly OperationsApi $operations;
    private readonly BalanceApi $balance;

    public function __construct(
        #[\SensitiveParameter] private readonly ?string $apiKey = null,
        string $baseUrl = self::DEFAULT_BASE_URL,
        float $timeoutSeconds = 30.0,
        private readonly int $maxRetries = 2,
    ) {
        $this->http = new Client([
            'handler' => self::handler(),
            'timeout' => $timeoutSeconds,
            'allow_redirects' => false,
        ]);
        $this->configuration = (new Configuration())->setHost($baseUrl)->setUserAgent('tronergy-php/1.0.4');
        if ($apiKey !== null) {
            $this->configuration->setApiKey('x-api-key', $apiKey);
        }
        $this->pricing = new PricingApi($this->http, $this->configuration);
        $this->relays = new RelaysApi($this->http, $this->configuration);
        $this->operations = new OperationsApi($this->http, $this->configuration);
        $this->balance = new BalanceApi($this->http, $this->configuration);
    }

    /** Turns `"12.5"` USDT into `"12500000"`, its smallest unit. */
    public static function toUsdtUnits(string $amount): string
    {
        $valid = preg_match('/^(\d+)(?:\.(\d{1,6}))?$/D', $amount, $match) === 1;
        $units = $valid ? ltrim($match[1] . str_pad($match[2] ?? '', 6, '0'), '0') : '';
        if ($units === '') {
            throw new TronergyException(
                'INVALID_AMOUNT',
                "Not a positive USDT amount with at most 6 decimals: {$amount}",
            );
        }

        return $units;
    }

    /** Current price of `$energy` units. No API key needed. */
    public function price(int $energy = self::ENERGY_EXISTING_HOLDER): Rate
    {
        return $this->call(fn () => $this->pricing->getRate($energy));
    }

    /** Current price of one gasless USDT transfer. No API key needed. */
    public function priceFeed(): PriceFeed
    {
        return $this->call(fn () => $this->pricing->getPriceFeed());
    }

    /** Hourly prices, at most 168 hours back. No API key needed. */
    public function priceHistory(int $hours = 48, int $energy = self::ENERGY_EXISTING_HOLDER): PriceHistory
    {
        return $this->call(fn () => $this->pricing->getPriceHistory($hours, $energy));
    }

    /** Your prepaid balance in TRX. */
    public function balance(): Balance
    {
        $this->requireKey();

        return $this->call(fn () => $this->balance->getBalance());
    }

    /** @param array<string, mixed> $payload */
    public function estimate(string $mode, array $payload): Estimate
    {
        $this->requireKey();
        $request = new EstimateRequest(['chain' => 'tron', 'mode' => $mode, 'payload' => $payload]);

        return $this->call(fn () => $this->relays->estimateRelay($request));
    }

    /**
     * Submits a relay. Spends real TRX. Save `$idempotencyKey` before the call if you need to repeat it after a crash.
     *
     * @param array<string, mixed> $payload
     */
    public function execute(
        string $mode,
        array $payload,
        ?string $idempotencyKey = null,
        ?string $quoteId = null,
    ): ExecuteResult {
        $this->requireKey();
        $request = new ExecuteRequest(array_filter([
            'chain' => 'tron',
            'mode' => $mode,
            'payload' => $payload,
            'idempotency_key' => $idempotencyKey ?? self::uuid(),
            'quote_id' => $quoteId,
        ], static fn (mixed $value): bool => $value !== null));

        return $this->call(fn () => $this->relays->executeRelay($request));
    }

    /**
     * Energy one USDT transfer needs. Sending to an address that holds no USDT needs about twice as much.
     *
     * Never returns less than the usual amount: an estimate leaves out energy the sender already has, and another
     * payout may use that energy first.
     */
    public function usdtTransferEnergy(string $sender, string $recipient, string $amount): int
    {
        $quote = $this->estimate('sponsored_broadcast', [
            'user_address' => $sender,
            'contract_address' => self::USDT_CONTRACT,
            'function_selector' => 'transfer(address,uint256)',
            'parameter' => [
                ['type' => 'address', 'value' => $recipient],
                ['type' => 'uint256', 'value' => self::toUsdtUnits($amount)],
            ],
        ]);
        if ($quote->getSimulation()?->getReverted() === true) {
            $reason = $quote->getSimulation()->getReason() ?? 'unknown reason';
            throw new TronergyException('SIMULATION_REVERTED', "This transfer would fail on chain: {$reason}");
        }
        $breakdown = (array) $quote->getBreakdown();
        $estimated = (int) ($breakdown['effectiveEnergyAmount'] ?? $breakdown['energyAmount'] ?? 0);
        $holdsUsdt = ($breakdown['recipientHasTokenBalance'] ?? null) === true;

        return max($estimated, $holdsUsdt ? self::ENERGY_EXISTING_HOLDER : self::ENERGY_NEW_HOLDER);
    }

    /** Rents energy for `$address` for 1 hour. Energy only, bandwidth is not covered. Spends real TRX. */
    public function rentEnergy(
        string $address,
        int $energy,
        ?string $idempotencyKey = null,
        ?string $quoteId = null,
    ): ExecuteResult {
        return $this->execute('delegate_energy', [
            'target_address' => $address,
            'energy_amount' => $energy,
            'duration_seconds' => self::RENTAL_SECONDS,
        ], $idempotencyKey, $quoteId);
    }

    /** Builds an unsigned USDT transfer. It expires after about 5 minutes. */
    public function buildUsdtTransfer(string $sender, string $recipient, string $amount): ConstructedTransaction
    {
        $this->requireKey();
        $request = new ConstructTransactionRequest([
            'chain' => 'tron',
            'mode' => 'sponsored_broadcast',
            'sender_address' => $sender,
            'contract_address' => self::USDT_CONTRACT,
            'function_selector' => 'transfer(address,uint256)',
            'parameter' => [
                new ContractParameter(['type' => 'address', 'value' => $recipient]),
                new ContractParameter(['type' => 'uint256', 'value' => self::toUsdtUnits($amount)]),
            ],
        ]);

        return $this->call(fn () => $this->relays->constructTransaction($request));
    }

    /**
     * Relays a transaction your user signed. You pay its network cost.
     *
     * @param array<string, mixed> $signedTransaction
     */
    public function relay(array $signedTransaction, ?string $idempotencyKey = null): ExecuteResult
    {
        return $this->execute('sponsored_broadcast', ['signed_tx' => $signedTransaction], $idempotencyKey);
    }

    /**
     * Builds a USDT transfer, has `$sign` sign it on your side, and relays it. The sender needs no TRX.
     * Your private key never leaves your code.
     *
     * @param callable(array<string, mixed>): array<string, mixed> $sign
     */
    public function sendUsdt(
        string $sender,
        string $recipient,
        string $amount,
        callable $sign,
        ?string $idempotencyKey = null,
    ): ExecuteResult {
        $unsigned = $this->buildUsdtTransfer($sender, $recipient, $amount)->getUnsignedTxs()[0] ?? null;
        if ($unsigned === null) {
            throw new TronergyException('NO_TRANSACTION', 'The API returned no transaction to sign');
        }
        $transaction = json_decode(json_encode($unsigned->getTx(), JSON_THROW_ON_ERROR), true, 512, JSON_THROW_ON_ERROR);

        return $this->relay($sign($transaction), $idempotencyKey);
    }

    public function operation(string $id): Operation
    {
        $this->requireKey();

        return $this->call(fn () => $this->operations->getOperation($id))->getOperation();
    }

    /** Reads the operation until it is final and returns it. Check `getStatus()`: it can be `failed`. */
    public function waitForOperation(string $id, float $timeoutSeconds = 120.0, float $intervalSeconds = 2.0): Operation
    {
        $deadline = microtime(true) + $timeoutSeconds;
        while (true) {
            $operation = $this->operation($id);
            if (in_array($operation->getStatus(), self::FINAL_STATUSES, true)) {
                return $operation;
            }
            if (microtime(true) + $intervalSeconds > $deadline) {
                throw new TronergyException(
                    'WAIT_TIMEOUT',
                    "Operation {$id} is still {$operation->getStatus()} after {$timeoutSeconds} seconds",
                );
            }
            self::sleep($intervalSeconds);
        }
    }

    private function requireKey(): void
    {
        if ($this->apiKey === null || $this->apiKey === '') {
            throw new TronergyException(
                'MISSING_API_KEY',
                'This call needs an API key. Create one at https://dash.tronergy.io',
            );
        }
    }

    /**
     * Every request made here is safe to repeat: it reads, quotes, or carries an idempotency key.
     *
     * @template Result
     * @param callable(): (Result|ApiError) $request
     * @return Result
     */
    private function call(callable $request): mixed
    {
        for ($attempt = 0; ; $attempt++) {
            try {
                $answer = $request();
                if ($answer instanceof ApiError) {
                    throw new TronergyException((string) $answer->getError(), (string) $answer->getMessage());
                }

                return $answer;
            } catch (ApiException $error) {
                $status = (int) $error->getCode();
                $temporary = $status === 0 || $status === 429 || $status >= 500;
                if (!$temporary || $attempt >= $this->maxRetries) {
                    throw self::toException($error);
                }
                self::sleep(min(self::retryAfter($error) ?? 0.5 * 2 ** $attempt, self::MAX_RETRY_DELAY_SECONDS));
            }
        }
    }

    /**
     * Every error here means that no complete answer arrived. Guzzle 7 and 8 have different classes for that, and some
     * carry the status 200 of the unfinished answer. The generated classes understand a ConnectException from both.
     */
    private static function handler(): callable
    {
        $stack = HandlerStack::create();
        $stack->push(
            static fn (callable $next): callable => static fn (RequestInterface $request, array $options) => $next(
                $request,
                $options,
            )->otherwise(static fn (mixed $error) => throw $error instanceof TransferException
                ? new ConnectException($error->getMessage(), $request, $error)
                : $error),
        );

        return $stack;
    }

    private static function retryAfter(ApiException $error): ?float
    {
        $headers = array_change_key_case($error->getResponseHeaders() ?? [], CASE_LOWER);
        $value = (string) ($headers['retry-after'][0] ?? '');

        return ctype_digit($value) ? (float) $value : null;
    }

    private static function toException(ApiException $error): TronergyException
    {
        $status = (int) $error->getCode();
        if ($status === 0) {
            return new TronergyException('NETWORK_ERROR', $error->getMessage(), previous: $error);
        }
        $rawBody = $error->getResponseBody();
        $body = is_string($rawBody) ? json_decode($rawBody, true) : null;
        $body = is_array($body) ? $body : [];
        $code = (string) ($body['error'] ?? "HTTP_{$status}");

        return new TronergyException($code, (string) ($body['message'] ?? $code), $status, $body, $error);
    }

    private static function uuid(): string
    {
        $bytes = random_bytes(16);
        $bytes[6] = chr(ord($bytes[6]) & 0x0f | 0x40);
        $bytes[8] = chr(ord($bytes[8]) & 0x3f | 0x80);

        return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($bytes), 4));
    }

    private static function sleep(float $seconds): void
    {
        usleep((int) round($seconds * 1_000_000));
    }
}
