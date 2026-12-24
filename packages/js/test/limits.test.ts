import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from 'vitest'

test('time limits and aborts still work after garbage collection', async () => {
  const script = fileURLToPath(new URL('./limits-after-gc.mjs', import.meta.url))
  const { stdout } = await promisify(execFile)(process.execPath, ['--expose-gc', script])
  expect(JSON.parse(stdout)).toEqual({
    timeout: { TIMEOUT: 20 },
    timeoutInBody: { TIMEOUT: 20 },
    abort: { ABORTED: 20 },
    abortWithTimeoutSignal: { ABORTED: 20 },
    timeoutWithOwnFetch: { TIMEOUT: 20 },
    streamTimeout: { TIMEOUT: 20 },
    streamAbort: { ABORTED: 20 },
  })
})
