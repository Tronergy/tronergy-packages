// The file for the Python and PHP generators. It leaves out two things:
// - the endless event stream, which OpenAPI Generator's clients cannot read
// - the checkout, which is in beta and only in the JavaScript package so far
import { readFileSync, writeFileSync } from 'node:fs'

const spec = JSON.parse(readFileSync('openapi/openapi.json', 'utf8'))
delete spec.paths['/chain_relayers/portal/stream']
delete spec.components.schemas.OperationEvent
delete spec.components.schemas.OperationEventPayload
for (const path of Object.keys(spec.paths)) if (path.startsWith('/energy_shop/')) delete spec.paths[path]
for (const group of Object.values(spec.components)) {
  for (const name of Object.keys(group)) if (name.startsWith('Checkout')) delete group[name]
}
delete spec.components.requestBodies
spec.tags = spec.tags.filter(({ name }) => name !== 'Checkout')
writeFileSync('openapi/.openapi.no-stream.json', JSON.stringify(spec, null, 2))
