<?php

// For `php -S`. /301 to /308 redirect to /stolen, /hang never answers, /body sends a little for ever, /cut stops halfway.
file_put_contents((string) getenv('REQUEST_LOG'), $_SERVER['REQUEST_URI'] . "\n", FILE_APPEND);
$kind = explode('/', $_SERVER['REQUEST_URI'])[1];
if (ctype_digit($kind)) {
    header("Location: http://localhost:{$_SERVER['SERVER_PORT']}/stolen", true, (int) $kind);
    exit;
}
header('Content-Type: application/json');
if ($kind === 'cut') {
    header('Content-Length: 1000');
    echo '{';
    exit;
}
for ($sent = 0; $sent < 100; $sent++) {
    usleep(50_000);
    if ($kind === 'body') {
        echo ' ';
        flush();
    }
}
