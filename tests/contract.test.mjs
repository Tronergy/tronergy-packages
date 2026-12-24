// The recorded answers prove the API file only if a wrong answer is caught.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { checkAnswer } from '../scripts/spec.mjs'

const folder = new URL('../fixtures/', import.meta.url)
const answers = readdirSync(folder).map((name) => ({ name, ...JSON.parse(readFileSync(new URL(name, folder), 'utf8')) }))

for (const { name, ...answer } of answers) {
  test(`${name}: matches, and a missing field is noticed`, () => {
    assert.deepEqual(checkAnswer(answer), [])
    const withoutOneField = Object.keys(answer.body).map((field) => {
      const { [field]: removed, ...body } = answer.body
      return checkAnswer({ ...answer, body })
    })
    assert.ok(withoutOneField.some((problems) => problems.length > 0))
  })
}
