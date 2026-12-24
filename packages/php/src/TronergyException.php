<?php

declare(strict_types=1);

namespace Tronergy;

/** `errorCode` is the `error` field of the API, for example `INSUFFICIENT_BALANCE`. Match on it. */
final class TronergyException extends \RuntimeException
{
    /** @param array<string, mixed> $body */
    public function __construct(
        public readonly string $errorCode,
        string $message,
        public readonly int $status = 0,
        public readonly array $body = [],
        ?\Throwable $previous = null,
    ) {
        parent::__construct($message, $status, $previous);
    }
}
