// Opt in after npm run build: node tests/benchmark-parser-worker.mjs [dist]
/* global Blob, Buffer, URL, Worker, clearTimeout, console, performance, process, setTimeout, window */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from '@playwright/test'

const assets = join(process.argv[2] ?? 'dist', 'assets')
const workers = (await readdir(assets)).filter((name) =>
  /^rank-worker-.*\.js$/.test(name),
)
assert.equal(workers.length, 1, 'Expected one production rank worker')
const bundle = await readFile(join(assets, workers[0]), 'utf8')
const source = await readFile('node_modules/@babel/parser/lib/index.js', 'utf8')
const input = '// SPDX-License-Identifier: MIT\n' + source
assert.ok(Buffer.byteLength(input) <= 1024 * 1024)
console.log(workers[0], Buffer.byteLength(input), 'bytes including SPDX')

const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  await page.route('http://benchmark.test/', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
  )
  await page.goto('http://benchmark.test/')
  const url = await page.evaluate((code) => {
    return URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
  }, bundle)
  let previous
  for (const id of [1, 2]) {
    const { ms, data } = await page.evaluate(
      async ({ url, input, id }) => {
        const start = performance.now()
        const worker = (window.rankWorker ??= new Worker(url, {
          type: 'module',
        }))
        const data = await new Promise((resolve, reject) => {
          // Observe slow baselines without changing the application's deadline.
          const timer = setTimeout(
            () => reject(Error('benchmark timeout')),
            120_000,
          )
          worker.onmessage = (event) => {
            clearTimeout(timer)
            resolve(event.data)
          }
          worker.onerror = (event) => reject(Error(event.message))
          worker.postMessage({ id, input })
        })
        return { ms: performance.now() - start, data }
      },
      { url, input, id },
    )
    assert.equal(data.id, id)
    assert.equal(data.error, undefined)
    assert.equal(data.response.spdxExpression, 'MIT')
    assert.equal(data.response.results[0]?.licenseId, 'MIT')
    const digest = createHash('sha256')
      .update(JSON.stringify([data.response, data.diffInputs]))
      .digest('hex')
    console.log(id === 1 ? 'cold' : 'warm', Math.round(ms), 'ms', digest)
    if (previous) assert.equal(digest, previous)
    previous = digest
    if (ms >= 30_000) process.exitCode = 1
  }
} finally {
  await browser.close()
}
