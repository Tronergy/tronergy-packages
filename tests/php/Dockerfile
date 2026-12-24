FROM composer:2.8.12 AS composer
FROM php:8.4-cli-alpine
RUN apk add --no-cache gmp-dev $PHPIZE_DEPS && docker-php-ext-install bcmath gmp
COPY --from=composer /usr/bin/composer /usr/bin/composer
ENV COMPOSER_HOME=/tmp/composer COMPOSER_ALLOW_SUPERUSER=1
