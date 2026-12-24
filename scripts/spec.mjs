// Finds operations in openapi.json and checks requests and answers against it.
import { readFileSync } from 'node:fs'
import Ajv from 'ajv'
import addFormats from 'ajv-formats'

export const spec = JSON.parse(readFileSync(new URL('../openapi/openapi.json', import.meta.url), 'utf8'))
const ajv = addFormats(new Ajv({ strict: false, allErrors: true }))

function toJsonSchema(node) {
  if (Array.isArray(node)) return node.map(toJsonSchema)
  if (!node || typeof node !== 'object') return node
  const out = Object.fromEntries(Object.entries(node).map(([key, value]) => [key, toJsonSchema(value)]))
  if (node.nullable !== true) return out
  delete out.nullable
  return { anyOf: [out, { type: 'null' }] }
}

const root = { $id: 'spec', components: toJsonSchema(spec.components) }
ajv.addSchema(root)

export function resolve(node) {
  return node?.$ref ? node.$ref.slice(2).split('/').reduce((current, key) => current[key], spec) : node
}

export function operationFor(method, path) {
  const segments = path.split('?')[0].split('/')
  const candidates = Object.keys(spec.paths).filter((template) => {
    const parts = template.split('/')
    return parts.length === segments.length && parts.every((part, index) => part.startsWith('{') || part === segments[index])
  })
  candidates.sort((left, right) => left.split('{').length - right.split('{').length)
  return spec.paths[candidates[0]]?.[method.toLowerCase()]
}

function validate(schema, value) {
  const check = ajv.compile(JSON.parse(JSON.stringify(toJsonSchema(schema)).replaceAll('"#/components', '"spec#/components')))
  return check(value) ? [] : check.errors.map((error) => `${error.instancePath || '/'} ${error.message}`)
}

export function checkRequestBody(operation, body) {
  const schema = resolve(operation.requestBody)?.content['application/json'].schema
  return schema ? validate(schema, body ?? {}) : []
}

export function checkAnswer({ request, status, body }) {
  const operation = operationFor(request.method, request.path)
  if (!operation) return [`no operation for ${request.method} ${request.path}`]
  const response = resolve(operation.responses[String(status)])
  if (!response) return [`status ${status} is not described for ${request.method} ${request.path}`]
  const problems = validate(response.content['application/json'].schema, body)
  if (status < 300 && request.body) {
    problems.push(...checkRequestBody(operation, request.body))
  }
  return problems
}
