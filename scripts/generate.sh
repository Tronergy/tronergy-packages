#!/bin/sh
# Rebuilds openapi.json and the generated clients. Hand-written code is never touched.
set -eu
cd "$(dirname "$0")/.."
GENERATOR=openapitools/openapi-generator-cli:v7.16.0
OUT=build/generated

npm run -s spec
npx openapi-ts

rm -rf "$OUT"
mkdir -p "$OUT"
docker run --rm -u "$(id -u):$(id -g)" -v "$PWD:/work" "$GENERATOR" generate \
  -i /work/openapi/.openapi.no-stream.json -g python -o "/work/$OUT/python" \
  --additional-properties=packageName=tronergy.generated,generateSourceCodeOnly=true,hideGenerationTimestamp=true > "$OUT/python.log" 2>&1
docker run --rm -u "$(id -u):$(id -g)" -v "$PWD:/work" "$GENERATOR" generate \
  -i /work/openapi/.openapi.no-stream.json -g php -o "/work/$OUT/php" \
  --additional-properties='invokerPackage=Tronergy\Generated,srcBasePath=lib,hideGenerationTimestamp=true' > "$OUT/php.log" 2>&1

rm -rf packages/python/src/tronergy/generated packages/php/lib/Generated
mkdir -p packages/python/src/tronergy packages/php/lib
cp -R "$OUT/python/tronergy/generated" packages/python/src/tronergy/generated
cp -R "$OUT/php/lib" packages/php/lib/Generated
# Guzzle 8 has no Utils::jsonEncode any more. PHP's own function works with Guzzle 7 and 8.
perl -pi -e 's/\\GuzzleHttp\\Utils::jsonEncode\((.*)\);$/\\json_encode($1, \\JSON_THROW_ON_ERROR);/' packages/php/lib/Generated/Api/*.php
rm -rf packages/python/src/tronergy/generated/docs packages/python/src/tronergy/generated/test

node scripts/postman.mjs
