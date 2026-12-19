import { expect, test, type Page } from '@playwright/test'
import {
  inputDebounceMs,
  inputTooLargeMessage,
  maxInputSize,
  rankWorkerTimeoutMessage,
  rankWorkerTimeoutMs,
} from '../src/core/constants'
import type {
  RankWorkerRequest,
  RankWorkerResponse,
} from '../src/core/rank-worker'
import type { MatchResponse } from '../src/core/types'

const unavailableMessage = 'Background analysis is unavailable.'
const unableToAnalyzeMessage = 'Unable to analyze the current input.'
const emptyMessage = 'Paste license text to identify it.'
const fencedMitInput =
  'SPDX-License-Identifier: MIT\n\n' + '```js\nconst a=1;\n```\n'.repeat(500)

type WorkerFailure =
  | 'undefined'
  | 'constructor'
  | 'error'
  | 'messageerror'
  | 'postMessage'
type WorkerSignal = 'success' | 'reply-error' | 'error' | 'messageerror'

interface ControlledWorker {
  onerror: ((event: ErrorEvent) => void) | null
  onmessage: ((event: MessageEvent<RankWorkerResponse>) => void) | null
  onmessageerror: ((event: MessageEvent) => void) | null
  requests: RankWorkerRequest[]
  terminations: number
}

interface SchedulingState {
  constructions: number
  workers: ControlledWorker[]
  pendingTimers: number[]
  scheduledTimers: number
  clearedTimers: number
  errorPrevented: boolean
  restoreWorker: () => void
}

type SchedulingWindow = Window & { __rankScheduling: SchedulingState }

async function installControlledWorker(
  page: Page,
  failure?: WorkerFailure,
): Promise<void> {
  await page.addInitScript((initialFailure) => {
    let failure: WorkerFailure | undefined = initialFailure
    const state: SchedulingState = {
      constructions: 0,
      workers: [],
      pendingTimers: [],
      scheduledTimers: 0,
      clearedTimers: 0,
      errorPrevented: false,
      restoreWorker: () => {
        failure = undefined
        window.Worker = TestWorker as unknown as typeof Worker
      },
    }
    const stateWindow = window as unknown as SchedulingWindow
    stateWindow.__rankScheduling = state

    class TestWorker implements ControlledWorker {
      onerror: ControlledWorker['onerror'] = null
      onmessage: ControlledWorker['onmessage'] = null
      onmessageerror: ControlledWorker['onmessageerror'] = null
      requests: RankWorkerRequest[] = []
      terminations = 0

      constructor() {
        state.constructions += 1
        if (failure === 'constructor') throw new Error('Worker unavailable')
        state.workers.push(this)
      }

      postMessage(request: RankWorkerRequest): void {
        this.requests.push(request)
        if (failure === 'postMessage') throw new Error('Transport unavailable')
        if (failure === 'error') {
          const event = new ErrorEvent('error', { cancelable: true })
          this.onerror?.(event)
          state.errorPrevented = event.defaultPrevented
        }
        if (failure === 'messageerror') {
          this.onmessageerror?.(new MessageEvent('messageerror'))
        }
      }

      terminate(): void {
        this.terminations += 1
      }
    }

    window.Worker = (failure === 'undefined'
      ? undefined
      : TestWorker) as unknown as typeof Worker
  }, failure)
  await page.goto('./')
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') })
  await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'))
  await page.evaluate((timeoutMs) => {
    const state = (window as unknown as SchedulingWindow).__rankScheduling
    const nativeSetTimeout = window.setTimeout.bind(window)
    const nativeClearTimeout = window.clearTimeout.bind(window)
    window.setTimeout = ((
      handler: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ) => {
      const id = nativeSetTimeout(handler, delay, ...args)
      if (delay === timeoutMs) {
        state.pendingTimers.push(id)
        state.scheduledTimers += 1
      }
      return id
    }) as typeof window.setTimeout
    window.clearTimeout = (id) => {
      if (typeof id === 'number' && state.pendingTimers.includes(id)) {
        state.pendingTimers = state.pendingTimers.filter(
          (timer) => timer !== id,
        )
        state.clearedTimers += 1
      }
      nativeClearTimeout(id)
    }
  }, rankWorkerTimeoutMs)
}

async function enterInput(page: Page, input: string): Promise<void> {
  await page.getByLabel('License text').evaluate((node, value) => {
    const textarea = node as HTMLTextAreaElement
    textarea.value = value
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  }, input)
}

function workerStats(page: Page) {
  return page.evaluate(() => {
    const state = (window as unknown as SchedulingWindow).__rankScheduling
    return {
      constructions: state.constructions,
      requests: state.workers.flatMap((worker) => worker.requests),
      terminations: state.workers.map((worker) => worker.terminations),
      pendingTimers: state.pendingTimers.length,
      scheduledTimers: state.scheduledTimers,
      clearedTimers: state.clearedTimers,
      errorPrevented: state.errorPrevented,
    }
  })
}

async function expectRequestCount(page: Page, count: number): Promise<void> {
  await expect
    .poll(async () => (await workerStats(page)).requests.length)
    .toBe(count)
}

async function sendWorkerSignal(
  page: Page,
  workerIndex: number,
  signal: WorkerSignal,
  {
    requestIndex = 0,
    id,
    licenseId = 'MIT',
  }: {
    requestIndex?: number
    id?: number
    licenseId?: string
  } = {},
): Promise<void> {
  const response: MatchResponse = {
    inputType: 'spdx-expression',
    spdxExpression: licenseId,
    message: 'Controlled worker response.',
    results: [
      {
        licenseId,
        name: licenseId,
        confidence: 'Exact',
        inputType: 'spdx-expression',
        score: { precision: 1, recall: 1, f1: 1 },
        scoreIsSynthetic: true,
        flags: {
          isDeprecated: false,
          isOsiApproved: true,
          needsManualReview: false,
        },
        explanation: 'Controlled worker response.',
        seeAlso: [],
      },
    ],
  }
  await page.evaluate(
    ({ workerIndex, requestIndex, id, signal, response }) => {
      const worker = (window as unknown as SchedulingWindow).__rankScheduling
        .workers[workerIndex]
      if (signal === 'error') {
        worker.onerror?.(new ErrorEvent('error', { cancelable: true }))
      } else if (signal === 'messageerror') {
        worker.onmessageerror?.(new MessageEvent('messageerror'))
      } else {
        const requestId = id ?? worker.requests[requestIndex].id
        const data: RankWorkerResponse =
          signal === 'success'
            ? {
                id: requestId,
                response,
                diffInputs: { indexes: [null], values: [] },
              }
            : { id: requestId, error: 'Controlled ranking error.' }
        worker.onmessage?.(new MessageEvent('message', { data }))
      }
    },
    { workerIndex, requestIndex, id, signal, response },
  )
}

async function expectAnalysisError(
  page: Page,
  input: string,
  message: string,
): Promise<void> {
  await expect(page.getByRole('alert')).toHaveText(message)
  await expect(page.getByLabel('License text')).toHaveValue(input)
  await expect(page.getByLabel('License text')).not.toHaveAttribute(
    'aria-invalid',
  )
  const results = page.locator('#results')
  await expect(results).toContainText(unableToAnalyzeMessage)
  await expect(results).not.toContainText('Unknown')
  await expect(results).not.toHaveAttribute('aria-busy')
  await expect(results.locator('article')).toHaveCount(0)
  await expect(results.locator('[data-copy]')).toHaveCount(0)
}

test('cancels a real worker after sending the exact 500-fence input', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const state = { requests: [] as RankWorkerRequest[], terminations: 0 }
    Object.defineProperty(window, '__realRankWorker', { value: state })
    window.Worker = new Proxy(window.Worker, {
      construct(target, args, newTarget) {
        const worker = Reflect.construct(target, args, newTarget) as Worker
        const postMessage = worker.postMessage.bind(worker)
        const terminate = worker.terminate.bind(worker)
        worker.postMessage = (request: RankWorkerRequest) => {
          postMessage(request)
          state.requests.push(request)
        }
        worker.terminate = () => {
          state.terminations += 1
          terminate()
        }
        return worker
      },
    })
  })
  await page.goto('./')
  expect(Buffer.byteLength(fencedMitInput)).toBe(10_530)
  await enterInput(page, fencedMitInput)
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as typeof window & {
            __realRankWorker: { requests: RankWorkerRequest[] }
          }
        ).__realRankWorker.requests.map(({ input }) => input),
      ),
    )
    .toEqual([fencedMitInput])
  await expect(page.locator('#results')).toHaveAttribute('aria-busy', 'true')
  await page
    .getByRole('button', { name: 'Clear', exact: true })
    .click({ timeout: 2_000 })
  await expect(page.getByLabel('License text')).toHaveValue('', {
    timeout: 2_000,
  })
  await expect(page.locator('#results')).toContainText(emptyMessage)
  await expect(page.locator('#results')).not.toHaveAttribute('aria-busy')
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(
    await page.evaluate(
      () =>
        (
          window as typeof window & {
            __realRankWorker: { terminations: number }
          }
        ).__realRankWorker.terminations,
    ),
  ).toBe(1)
})

test('completes the small 500-fence input without blocking the page', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const state = {
      inputs: [] as string[],
      gaps: [] as number[],
      lastTick: 0,
      timer: 0,
    }
    Object.defineProperty(window, '__rankHeartbeat', { value: state })
    window.Worker = new Proxy(window.Worker, {
      construct(target, args, newTarget) {
        const worker = Reflect.construct(target, args, newTarget) as Worker
        const postMessage = worker.postMessage.bind(worker)
        worker.postMessage = (request: RankWorkerRequest) => {
          state.lastTick = performance.now()
          state.timer = window.setInterval(() => {
            const now = performance.now()
            state.gaps.push(now - state.lastTick)
            state.lastTick = now
          }, 50)
          postMessage(request)
          state.inputs.push(request.input)
        }
        return worker
      },
    })
  })
  let workers = 0
  page.on('worker', () => {
    workers += 1
  })
  await page.goto('./')
  expect(Buffer.byteLength(fencedMitInput)).toBe(10_530)
  await enterInput(page, fencedMitInput)
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as typeof window & {
              __rankHeartbeat: { inputs: string[] }
            }
          ).__rankHeartbeat.inputs,
      ),
    )
    .toEqual([fencedMitInput])
  await expect(page.locator('#results')).toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('[data-copy="MIT"]')).toBeEnabled({
    timeout: rankWorkerTimeoutMs,
  })
  await expect(
    page.locator('#results').getByText('Exact', { exact: true }),
  ).toBeVisible()
  await expect(page.locator('#results').locator('article')).toHaveCount(1)
  await expect(page.locator('#results')).not.toHaveAttribute('aria-busy')
  await expect(page.getByRole('alert')).toHaveCount(0)
  const gaps = await page.evaluate(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 50))
    const state = (
      window as typeof window & {
        __rankHeartbeat: { gaps: number[]; timer: number }
      }
    ).__rankHeartbeat
    clearInterval(state.timer)
    return state.gaps
  })
  expect(gaps.length).toBeGreaterThan(0)
  expect(Math.max(...gaps)).toBeLessThan(2_000)
  expect(workers).toBe(1)
})

for (const failure of [
  'undefined',
  'constructor',
  'error',
  'messageerror',
  'postMessage',
] as const) {
  test(`rejects analysis without synchronous fallback after Worker ${failure}`, async ({
    page,
  }) => {
    await installControlledWorker(page, failure)
    await enterInput(page, fencedMitInput)
    await page.clock.fastForward(inputDebounceMs)
    await expectAnalysisError(page, fencedMitInput, unavailableMessage)
    const failed = await workerStats(page)
    const hasWorker = failure !== 'undefined' && failure !== 'constructor'
    expect(failed.constructions).toBe(failure === 'undefined' ? 0 : 1)
    expect(failed.requests.map(({ input }) => input)).toEqual(
      hasWorker ? [fencedMitInput] : [],
    )
    expect(failed.terminations).toEqual(hasWorker ? [1] : [])
    expect(failed.pendingTimers).toBe(0)
    expect(failed.scheduledTimers).toBe(hasWorker ? 1 : 0)
    expect(failed.clearedTimers).toBe(failed.scheduledTimers)
    expect(failed.errorPrevented).toBe(failure === 'error')

    await page.evaluate(() =>
      (window as unknown as SchedulingWindow).__rankScheduling.restoreWorker(),
    )
    const nextInput = fencedMitInput.replace('MIT', 'Apache-2.0')
    await enterInput(page, nextInput)
    await page.clock.fastForward(inputDebounceMs)
    await expectAnalysisError(page, nextInput, unavailableMessage)
    expect(await workerStats(page)).toEqual(failed)
    await page.clock.fastForward(rankWorkerTimeoutMs)
    await expectAnalysisError(page, nextInput, unavailableMessage)
    expect(await workerStats(page)).toEqual(failed)
    await page
      .getByRole('button', { name: 'Clear', exact: true })
      .click({ timeout: 2_000 })
    await expect(page.getByLabel('License text')).toHaveValue('')
    await expect(page.locator('#results')).toContainText(emptyMessage)
    await expect(page.getByRole('alert')).toHaveCount(0)
  })
}

for (const [label, input] of [
  ['empty', ''],
  ['whitespace-only', ' \t\r\n'.repeat(64)],
  ['oversized', 'x'.repeat(maxInputSize + 1)],
]) {
  test(`does not create a worker for ${label} input`, async ({ page }) => {
    await installControlledWorker(page)
    await enterInput(page, input)
    await page.clock.fastForward(inputDebounceMs)
    if (label === 'oversized') {
      await expect(page.getByRole('alert')).toHaveText(inputTooLargeMessage)
      await expect(page.getByLabel('License text')).toHaveAttribute(
        'aria-invalid',
        'true',
      )
      await expect(page.locator('#results')).toContainText(
        unableToAnalyzeMessage,
      )
    } else {
      await expect(page.getByRole('alert')).toHaveCount(0)
      await expect(page.locator('#results')).toContainText(emptyMessage)
    }
    await expect(page.locator('#results')).not.toHaveAttribute('aria-busy')
    const state = await workerStats(page)
    expect(state.constructions).toBe(0)
    expect(state.requests).toEqual([])
    expect(state.scheduledTimers).toBe(0)
  })
}

for (const action of ['Clear', 'empty input', 'new input', 'sample'] as const) {
  test(`ignores old worker success and errors after ${action}`, async ({
    page,
  }) => {
    await installControlledWorker(page)
    await enterInput(page, fencedMitInput)
    await page.clock.fastForward(inputDebounceMs)
    await expectRequestCount(page, 1)
    await expect(page.locator('#results')).toHaveAttribute('aria-busy', 'true')
    if (action === 'Clear') {
      await page
        .getByRole('button', { name: 'Clear', exact: true })
        .click({ timeout: 2_000 })
    } else if (action === 'sample') {
      await page
        .getByRole('button', { name: 'SPDX identifier', exact: true })
        .click()
    } else {
      await enterInput(
        page,
        action === 'new input' ? 'SPDX-License-Identifier: Apache-2.0' : '',
      )
      await page.clock.fastForward(inputDebounceMs)
    }
    const hasNewRequest = action === 'new input' || action === 'sample'
    await expectRequestCount(page, hasNewRequest ? 2 : 1)
    const state = await workerStats(page)
    expect(state.terminations).toEqual(hasNewRequest ? [1, 0] : [1])
    expect(state.pendingTimers).toBe(hasNewRequest ? 1 : 0)
    expect(state.clearedTimers).toBe(1)
    const signals: WorkerSignal[] = [
      'success',
      'reply-error',
      'error',
      'messageerror',
    ]
    for (const signal of signals) {
      await sendWorkerSignal(page, 0, signal, {
        id: state.requests.at(-1)!.id,
        licenseId: 'BSD-2-Clause',
      })
      await expect(page.getByRole('alert')).toHaveCount(0)
      await expect(page.locator('#results').locator('[data-copy]')).toHaveCount(
        0,
      )
      if (hasNewRequest) {
        await expect(page.locator('#results')).toHaveAttribute(
          'aria-busy',
          'true',
        )
      } else {
        await expect(page.getByLabel('License text')).toHaveValue('')
        await expect(page.locator('#results')).toContainText(emptyMessage)
        await expect(page.locator('#results')).not.toHaveAttribute('aria-busy')
      }
    }
    expect(await workerStats(page)).toEqual(state)
    if (hasNewRequest) {
      const licenseId = action === 'new input' ? 'Apache-2.0' : 'MIT'
      await sendWorkerSignal(page, 1, 'success', { licenseId })
      await expect(page.locator(`[data-copy="${licenseId}"]`)).toBeEnabled()
      for (const signal of signals) {
        await sendWorkerSignal(page, 0, signal, {
          id: state.requests[1].id,
          licenseId: 'BSD-2-Clause',
        })
        await expect(page.locator(`[data-copy="${licenseId}"]`)).toBeEnabled()
        await expect(page.getByRole('alert')).toHaveCount(0)
      }
      await expect(page.locator('#results').locator('article')).toHaveCount(1)
      expect((await workerStats(page)).pendingTimers).toBe(0)
    }
  })
}

test('reuses a worker and ignores replies for its completed request', async ({
  page,
}) => {
  await installControlledWorker(page)
  await enterInput(page, 'SPDX-License-Identifier: MIT')
  await page.clock.fastForward(inputDebounceMs)
  await expectRequestCount(page, 1)
  await sendWorkerSignal(page, 0, 'success')
  await expect(page.locator('[data-copy="MIT"]')).toBeEnabled()
  await enterInput(page, 'SPDX-License-Identifier: Apache-2.0')
  await page.clock.fastForward(inputDebounceMs)
  await expectRequestCount(page, 2)
  const pending = await workerStats(page)
  expect(pending.constructions).toBe(1)
  expect(pending.terminations).toEqual([0])
  expect(pending.requests[1].id).not.toBe(pending.requests[0].id)
  for (const signal of ['success', 'reply-error'] as const) {
    await sendWorkerSignal(page, 0, signal)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.locator('#results')).toHaveAttribute('aria-busy', 'true')
    await expect(page.locator('#results').locator('[data-copy]')).toHaveCount(0)
  }
  expect(await workerStats(page)).toEqual(pending)
  await sendWorkerSignal(page, 0, 'success', {
    requestIndex: 1,
    licenseId: 'Apache-2.0',
  })
  await expect(page.locator('[data-copy="Apache-2.0"]')).toBeEnabled()
  for (const signal of ['success', 'reply-error'] as const) {
    await sendWorkerSignal(page, 0, signal)
    await expect(page.locator('[data-copy="Apache-2.0"]')).toBeEnabled()
    await expect(page.getByRole('alert')).toHaveCount(0)
  }
  const completed = await workerStats(page)
  expect(completed.pendingTimers).toBe(0)
  expect(completed.clearedTimers).toBe(2)
})

test('rejects worker error replies without disabling the worker or retrying synchronously', async ({
  page,
}) => {
  await installControlledWorker(page)
  await enterInput(page, fencedMitInput)
  await page.clock.fastForward(inputDebounceMs)
  await expectRequestCount(page, 1)
  await sendWorkerSignal(page, 0, 'reply-error')
  await expectAnalysisError(page, fencedMitInput, unableToAnalyzeMessage)
  const failed = await workerStats(page)
  expect(failed.pendingTimers).toBe(0)
  expect(failed.clearedTimers).toBe(1)
  expect(failed.terminations).toEqual([0])
  await enterInput(page, 'SPDX-License-Identifier: MIT')
  await page.clock.fastForward(inputDebounceMs)
  await expectRequestCount(page, 2)
  expect((await workerStats(page)).constructions).toBe(1)
  await sendWorkerSignal(page, 0, 'success', { requestIndex: 1 })
  await expect(page.locator('[data-copy="MIT"]')).toBeEnabled()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('rebuilds a worker after the unchanged 30-second timeout', async ({
  page,
}) => {
  await installControlledWorker(page)
  await enterInput(page, fencedMitInput)
  await page.clock.fastForward(inputDebounceMs)
  await expectRequestCount(page, 1)
  await page.clock.fastForward(rankWorkerTimeoutMs - 1)
  await expect(page.locator('#results')).toHaveAttribute('aria-busy', 'true')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.clock.fastForward(1)
  await expectAnalysisError(page, fencedMitInput, rankWorkerTimeoutMessage)
  const timedOut = await workerStats(page)
  expect(timedOut.terminations).toEqual([1])
  expect(timedOut.pendingTimers).toBe(0)
  expect(timedOut.clearedTimers).toBe(1)
  await enterInput(page, 'SPDX-License-Identifier: MIT')
  await page.clock.fastForward(inputDebounceMs)
  await expectRequestCount(page, 2)
  expect((await workerStats(page)).constructions).toBe(2)
  await sendWorkerSignal(page, 1, 'success')
  await expect(page.locator('[data-copy="MIT"]')).toBeEnabled()
  await expect(page.getByRole('alert')).toHaveCount(0)
  const recovered = await workerStats(page)
  expect(recovered.terminations).toEqual([1, 0])
  expect(recovered.pendingTimers).toBe(0)
  expect(recovered.clearedTimers).toBe(2)
})
