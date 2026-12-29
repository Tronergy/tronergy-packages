<?php

declare(strict_types=1);

use IEXBase\TronAPI\Crypto\LocalPrivateKeySigner;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use Tronergy\Generated\Api\APIKeysApi;
use Tronergy\Generated\Api\BalanceApi;
use Tronergy\Generated\Api\BatchesApi;
use Tronergy\Generated\Api\OperationsApi;
use Tronergy\Generated\Api\RelaysApi;
use Tronergy\Generated\Api\WebhooksApi;
use Tronergy\Generated\ApiException;
use Tronergy\Generated\Model\CreateWebhookEndpointRequest;
use Tronergy\Tronergy;
use Tronergy\TronergyException;
use Tronergy\Webhook;

final class TronergyTest extends TestCase
{
    private const KEY = 'omk_test0000.local';
    private const SENDER = 'TJ3acYsMjtPQSAGBURpwKqWcx5DsemLsCQ';
    private const RECIPIENT = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8';
    private const FAILING_ADDRESS = 'TAbVPKWCJpKZXJA9PHTYoFTimVXNpHZWu3';

    private Tronergy $client;
    /** @var resource|null */
    private static $badServer = null;

    protected function setUp(): void
    {
        self::control('/__fail', ['times' => 0]);
        self::control('/__log');
        $this->client = new Tronergy(self::KEY, self::mock());
    }

    public function testLivePublicPrices(): void
    {
        $live = new Tronergy();
        $rate = $live->price(131_000);
        self::assertSame(131_000, $rate->getBilledEnergy());
        self::assertSame((int) $rate->getPriceSun(), (int) round((float) $rate->getPriceTrx() * 1e6));
        $transfer = $live->priceFeed()->getUsdtTransfer();
        self::assertGreaterThan(
            (float) $transfer->getExistingRecipient()->getTotalTrx(),
            (float) $transfer->getNewRecipient()->getTotalTrx(),
        );
        self::assertCount(24, $live->priceHistory(24)->getPoints());
    }

    public function testLiveWrongKey(): void
    {
        $error = self::failure(static fn () => (new Tronergy('omk_wrong000.key'))->balance());
        self::assertSame([401, 'Authentication required'], [$error->status, $error->errorCode]);
    }

    public function testMissingKeySendsNothing(): void
    {
        $error = self::failure(static fn () => (new Tronergy(null, self::mock()))->balance());
        self::assertSame('MISSING_API_KEY', $error->errorCode);
        self::assertSame([], self::control('/__log'));
    }

    public function testUsdtUnits(): void
    {
        self::assertSame('100000', Tronergy::toUsdtUnits('0.1'));
        self::assertSame('9007199254740993000001', Tronergy::toUsdtUnits('9007199254740993.000001'));
    }

    #[DataProvider('unclearAmounts')]
    public function testRefusesUnclearAmounts(string $amount): void
    {
        self::assertSame('INVALID_AMOUNT', self::failure(static fn () => Tronergy::toUsdtUnits($amount))->errorCode);
    }

    /** @return list<array{string}> */
    public static function unclearAmounts(): array
    {
        return [['0'], ['-1'], ['1.0000001'], ['1e3'], [''], [' 1'], ['1,5'], ["1\n"], ['0.000000']];
    }

    public function testEnergyDependsOnTheRecipient(): void
    {
        self::assertSame(65_000, $this->client->usdtTransferEnergy(self::SENDER, self::RECIPIENT, '5'));
        self::assertSame(131_000, $this->client->usdtTransferEnergy(self::SENDER, self::FAILING_ADDRESS, '5'));
    }

    public function testRentAndWait(): void
    {
        $rented = $this->client->rentEnergy(self::SENDER, 65_000);
        $operation = $this->client->waitForOperation($rented->getOperationId(), 5, 0.01);
        self::assertSame('completed', $operation->getStatus());
        $execute = array_values(array_filter(
            self::control('/__log'),
            static fn (array $entry): bool => str_ends_with($entry['path'], '/execute'),
        ))[0];
        self::assertSame(
            ['target_address' => self::SENDER, 'energy_amount' => 65_000, 'duration_seconds' => 3600],
            $execute['body']['payload'],
        );
        self::assertStringStartsWith('tronergy-php/', $execute['userAgent']);

        $failing = $this->client->rentEnergy(self::FAILING_ADDRESS, 65_000);
        $operation = $this->client->waitForOperation($failing->getOperationId(), 5, 0.01);
        self::assertSame(['failed', 'ENERGY_NOT_DELIVERED'], [$operation->getStatus(), $operation->getErrorCode()]);
    }

    public function testRetryRepeatsTheSameKey(): void
    {
        self::control('/__fail', ['status' => 502, 'times' => 2]);
        $this->client->rentEnergy(self::SENDER, 65_000);
        $keys = array_map(static fn (array $entry): string => $entry['body']['idempotencyKey'], self::control('/__log'));
        self::assertCount(3, $keys);
        self::assertCount(1, array_unique($keys));
    }

    public function testGivesUpAfterTheLastRetry(): void
    {
        self::control('/__fail', ['status' => 429, 'times' => 9, 'retryAfter' => 0]);
        self::assertSame(429, self::failure(fn () => $this->client->balance())->status);
        self::assertCount(3, self::control('/__log'));
    }

    public function testUnreachableApi(): void
    {
        $client = new Tronergy(self::KEY, 'http://127.0.0.1:9', maxRetries: 0);
        self::assertSame('NETWORK_ERROR', self::failure(static fn () => $client->balance())->errorCode);
    }

    #[DataProvider('redirects')]
    public function testARedirectNeverGetsTheKeyOrTheOrder(int $status): void
    {
        [$url, $log] = self::badServer();
        $client = new Tronergy(self::KEY, "{$url}/{$status}");
        foreach ([fn () => $client->balance(), fn () => $client->rentEnergy(self::SENDER, 65_000)] as $call) {
            $error = self::failure($call);
            self::assertSame(["HTTP_{$status}", $status], [$error->errorCode, $error->status]);
        }
        $requests = file($log);
        self::assertCount(2, $requests);
        self::assertNotContains("/stolen\n", $requests);
    }

    /** @return list<array{int}> */
    public static function redirects(): array
    {
        return [[301], [302], [303], [307], [308]];
    }

    #[DataProvider('slowAnswers')]
    public function testTheTimeoutLimitsTheWholeRequest(string $kind): void
    {
        $client = new Tronergy(self::KEY, self::badServer()[0] . "/{$kind}", 0.3, 0);
        $calls = [
            fn () => $client->balance(),
            fn () => $client->rentEnergy(self::SENDER, 65_000),
        ];
        foreach ($calls as $call) {
            $started = microtime(true);
            self::assertSame('NETWORK_ERROR', self::failure($call)->errorCode);
            self::assertLessThan(2, microtime(true) - $started);
        }
        $started = microtime(true);
        try {
            (new OperationsApi($client->http, $client->configuration))->listOperations();
            self::fail('The generated class has no time limit');
        } catch (ApiException) {
            self::assertLessThan(2, microtime(true) - $started);
        }
    }

    /** @return list<array{string}> */
    public static function slowAnswers(): array
    {
        return [['hang'], ['body'], ['cut']];
    }

    public function testTooSmallARental(): void
    {
        $error = self::failure(fn () => $this->client->rentEnergy(self::SENDER, 100));
        self::assertSame('ENERGY_AMOUNT_BELOW_MINIMUM', $error->errorCode);
        self::assertSame(32_000, $error->body['details']['suggestedEnergyAmount']);
    }

    public function testSendUsdtRelaysExactlyWhatWasSigned(): void
    {
        $signer = new LocalPrivateKeySigner(str_repeat('0', 63) . '7');
        $seen = [];
        $this->client->sendUsdt(
            $signer->address()->toBase58(),
            self::RECIPIENT,
            '1',
            static function (array $transaction) use ($signer, &$seen): array {
                $seen = $transaction;

                return [...$transaction, 'signature' => [$signer->signDigest($transaction['txID'])->toHex()]];
            },
        );
        $log = self::control('/__log');
        $sent = end($log)['body']['payload']['signed_tx'];
        $signature = $sent['signature'][0];
        unset($sent['signature']);
        self::assertSame($seen, $sent);
        self::assertSame($sent['txID'], hash('sha256', (string) hex2bin($sent['raw_data_hex'])));
        self::assertMatchesRegularExpression('/^[0-9a-f]{130}$/', $signature);
    }

    public function testEveryRecordedAnswerParses(): void
    {
        $id = '00000000-0000-4000-8000-000000000003';
        [$http, $configuration] = [$this->client->http, $this->client->configuration];
        self::assertSame('tron', (new RelaysApi($http, $configuration))->listModes()->getProviders()[0]->getProviderKey());
        $operations = new OperationsApi($http, $configuration);
        self::assertSame(3, $operations->listOperations(1, 20, ['failed', 'expired'])->getTotal());
        self::assertStringContainsString('status=failed,expired', urldecode(self::control('/__log')[1]['path']));
        self::assertSame(3, $operations->getOperationStats()->getRelaysToday());
        self::assertSame('voided', $operations->cancelOperation($id)->getStatus());
        self::assertSame('accepted', (new BatchesApi($http, $configuration))->getBatch($id)->getBatch()->getStatus());
        $balance = new BalanceApi($http, $configuration);
        self::assertSame('50', $balance->getBalance()->getAvailable());
        self::assertSame('TRX', $balance->listBalances()->getAccounts()[0]->getCurrency());
        self::assertSame(1, $balance->getBalanceStats()->getActiveAccounts());
        self::assertTrue($balance->getBalanceAlerts($id)->getConfig()->getLowBalanceEnabled());
        self::assertSame('50000000', $balance->listTransactions()->getItems()[0]->getAmount());
        self::assertEquals(420, $balance->getUsage()->getNetworkBurnRateSun());
        self::assertSame('TRX', $balance->getDepositAddress('tron')->getPayment()->getToken());
        $webhooks = new WebhooksApi($http, $configuration);
        $created = $webhooks->createWebhookEndpoint(new CreateWebhookEndpointRequest(['url' => 'https://example.com']));
        self::assertStringStartsWith('whsec_', $created->getSecret());
        self::assertSame(405, $webhooks->listWebhookDeliveries()->getItems()[0]->getLastResponseCode());
        self::assertSame(25, (new APIKeysApi($http, $configuration))->listApiKeys()->getLimit());
    }

    public function testWebhookSignature(): void
    {
        [$body, $timestamp, $now] = ['{"id":"1"}', '1798080708', 1798080710];
        $sign = static fn (string $secret): string => 'v1=' . hash_hmac('sha256', "{$timestamp}.{$body}", $secret);
        $signature = "{$sign('new')},{$sign('old')}";
        self::assertTrue(Webhook::verify($body, $timestamp, $signature, 'old', $now));
        self::assertFalse(Webhook::verify("{$body} ", $timestamp, $signature, 'old', $now));
        self::assertFalse(Webhook::verify($body, $timestamp, $signature, 'other', $now));
        self::assertFalse(Webhook::verify($body, $timestamp, $signature, 'old', $now + 400));
        self::assertFalse(Webhook::verify($body, $timestamp, 'v1=zz', 'old', $now));
        self::assertFalse(Webhook::verify($body, null, $signature, 'old', $now));
    }

    public static function tearDownAfterClass(): void
    {
        if (self::$badServer !== null) {
            proc_terminate(self::$badServer);
        }
    }

    /** @return array{string, string} the address of bad-server.php and the empty file it logs to */
    private static function badServer(): array
    {
        $log = sys_get_temp_dir() . '/bad-server.log';
        if (self::$badServer === null) {
            self::$badServer = proc_open(
                ['php', '-S', '127.0.0.1:4999', __DIR__ . '/bad-server.php'],
                [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']],
                $pipes,
                null,
                [...getenv(), 'REQUEST_LOG' => $log, 'PHP_CLI_SERVER_WORKERS' => '8'],
            ) ?: null;
            for ($waited = 0; !@fsockopen('127.0.0.1', 4999); $waited++) {
                self::assertLessThan(100, $waited, 'bad-server.php did not start');
                usleep(50_000);
            }
        }
        file_put_contents($log, '');

        return ['http://127.0.0.1:4999', $log];
    }

    private static function mock(): string
    {
        return (string) getenv('MOCK_API');
    }

    /** @param array<string, mixed>|null $body */
    private static function control(string $path, ?array $body = null): mixed
    {
        $options = $body === null ? [] : ['http' => ['method' => 'POST', 'header' => 'content-type: application/json', 'content' => json_encode($body)]];

        return json_decode((string) file_get_contents(self::mock() . $path, false, stream_context_create($options)), true);
    }

    private static function failure(callable $action): TronergyException
    {
        try {
            $action();
        } catch (TronergyException $error) {
            return $error;
        }
        self::fail('Expected a TronergyException');
    }
}
