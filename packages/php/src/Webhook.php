<?php

declare(strict_types=1);

namespace Tronergy;

final class Webhook
{
    private const TOLERANCE_SECONDS = 300;

    /**
     * Checks that a webhook came from Tronergy. Pass the raw request body (`file_get_contents('php://input')`).
     * `$timestamp` is the `X-Tronergy-Timestamp` header, `$signature` is `X-Tronergy-Signature`.
     */
    public static function verify(
        string $body,
        ?string $timestamp,
        ?string $signature,
        string $secret,
        ?int $now = null,
    ): bool {
        if ($timestamp === null || $signature === null || !ctype_digit($timestamp)) {
            return false;
        }
        if (abs(($now ?? time()) - (int) $timestamp) > self::TOLERANCE_SECONDS) {
            return false;
        }
        $expected = hash_hmac('sha256', $timestamp . '.' . $body, $secret);
        foreach (explode(',', $signature) as $part) {
            $part = trim($part);
            if (str_starts_with($part, 'v1=') && hash_equals($expected, substr($part, 3))) {
                return true;
            }
        }

        return false;
    }
}
