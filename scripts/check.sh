#!/bin/sh
# Everything that must pass before a release. Needs Node 22.18+, Docker and uv. No API key, nothing is paid.
# Talks to the live public price endpoints and to a TRON node, but never broadcasts.
set -eu
cd "$(dirname "$0")/.."
export MOCK_API=http://127.0.0.1:4010/api

PORT=4010 node tests/mock-api.mjs & MOCK=$!
PORT=4011 node tests/no-broadcast-node.mjs & NODE=$!
trap 'kill $MOCK $NODE 2>/dev/null' EXIT

echo '== API file'
npx redocly lint openapi/openapi.yaml
node scripts/contract.mjs --live
node --no-warnings --test tests/contract.test.mjs tests/postman.test.mjs tests/http-requests.test.mjs tests/release.test.mjs

echo '== JavaScript'
npm --prefix packages/js run -s lint
npm --prefix packages/js run -s typecheck
npm --prefix packages/js run -s build
npm --prefix packages/js run -s test
npm --prefix packages/js run -s check:package
node --test tests/js-package.test.mjs tests/token-pay.test.mjs
node --test tests/payout-server.test.mjs

echo '== Energy orders without an account, on the stand-in'
node --no-warnings --test tests/energy-shop.test.mjs tests/agent-energy.test.mjs

echo '== Python'
for python in 3.9 3.14; do
  uv run -q --isolated --no-project --refresh-package tronergy -p "$python" --with ./packages/python --with pytest==8.4.2 \
    pytest -q -p no:cacheprovider tests/test_python.py
done
uv run -q --isolated --no-project -p 3.12 --with ./packages/python --with mypy==1.19.0 --with types-python-dateutil \
  mypy --strict --follow-imports=silent packages/python/src/tronergy/client.py
uvx -q ruff@0.14.10 check packages/python tests/test_python.py

echo '== LangChain, with the oldest and the newest langchain-core'
for versions in '3.10 langchain-core==0.3.0' '3.14 langchain-core'; do
  uv run -q --isolated --no-project --refresh-package langchain-tronergy -p "${versions%% *}" --with ./packages/langchain-tronergy \
    --with "${versions#* }" --with pytest==8.4.2 pytest -q -p no:cacheprovider packages/langchain-tronergy/tests
done
uv run -q --isolated --no-project -p 3.12 --with ./packages/langchain-tronergy --with mypy==1.19.0 \
  mypy --strict packages/langchain-tronergy/src
uvx -q ruff@0.14.10 check packages/langchain-tronergy

echo '== PHP'
docker build -q -t tronergy-php-test tests/php > /dev/null
docker run --rm -v "$PWD:/work" -w /work/tests/php -e MOCK_API=http://host.docker.internal:4010/api \
  --add-host=host.docker.internal:host-gateway tronergy-php-test sh -euc '
    for guzzle in 7 8; do
      rm -rf vendor/tronergy && composer update -q --no-interaction -W --with "guzzlehttp/guzzle:^$guzzle"
      composer show guzzlehttp/guzzle | grep "^versions"
      vendor/bin/phpunit --colors=never TronergyTest.php
    done
    vendor/bin/phpstan analyse --no-progress --memory-limit=1G --error-format=raw
    COMPOSER_ROOT_VERSION=1.0.4 composer validate --strict -d ../../packages/php'

echo '== Cost comparison example'
node --test tests/compare-energy-cost.test.mjs

echo '== Fee cases for wallet agents'
node --test tests/agent-fee-cases.test.mjs

echo '== Renewal replay and order sizes'
node --test tests/renewal-replay.test.mjs tests/order-size-check.test.mjs

echo '== Go provider contract'
docker run --rm --network none -v "$PWD:/work:ro" -w /work/examples/go-energy-provider golang:1.25-alpine go test ./...

echo '== Commands from other folders'
node --test tests/commands.test.mjs

echo '== Fee budget example'
node --test tests/fee-budget.test.mjs

echo '== Payout recipes'
node --test tests/payout.test.mjs

echo '== n8n'
[ -d packages/n8n-nodes-tronergy/node_modules ] || npm --prefix packages/n8n-nodes-tronergy ci --ignore-scripts
npm --prefix packages/n8n-nodes-tronergy run lint
node --no-warnings --test tests/n8n.test.mjs tests/n8n-deposits.test.mjs

echo '== Install commands of the READMEs'
node --test tests/install.test.mjs

echo 'All checks passed.'
