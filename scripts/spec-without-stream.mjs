// OpenAPI Generator's Python and PHP clients cannot read an endless event stream, so they get the file without it.
import { readFileSync, writeFileSync } from 'node:fs'

const spec = JSON.parse(readFileSync('openapi/openapi.json', 'utf8'))
delete spec.paths['/chain_relayers/portal/stream']
delete spec.components.schemas.OperationEvent
delete spec.components.schemas.OperationEventPayload
writeFileSync('openapi/.openapi.no-stream.json', JSON.stringify(spec, null, 2))
