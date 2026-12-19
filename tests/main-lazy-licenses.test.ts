/// <reference types="vite/client" />
import { afterEach, expect, it, vi } from 'vitest'
import type {
  RankWorkerRequest,
  RankWorkerResponse,
} from '../src/core/rank-worker'
import type { MatchResponse } from '../src/core/types'
import { renderResponse } from '../src/ui/render'

const canonicalText = 'Permission is hereby granted.'
const reply: MatchResponse = {
  inputType: 'full-license-text',
  message: 'Ranked license text.',
  results: [
    {
      licenseId: 'MIT',
      name: 'MIT License',
      inputType: 'full-license-text',
      confidence: 'Likely',
      score: { f1: 1, precision: 1, recall: 1 },
      scoreIsSynthetic: false,
      flags: {
        isOsiApproved: true,
        isDeprecated: false,
        needsManualReview: false,
      },
      explanation: 'Matched the license body.',
      seeAlso: [],
    },
  ],
}

async function startApp({ failData = false, failRequest = false } = {}) {
  const loadData = vi.fn(() => {
    if (failData) throw new Error('License data unavailable')
    return { licenses: [{ licenseId: 'MIT', text: canonicalText }] }
  })
  vi.doMock('../src/data/licenses.generated', loadData)
  const postMessage = vi.fn(
    ({ id }: RankWorkerRequest): RankWorkerResponse =>
      failRequest
        ? { id, error: 'Ranking failed' }
        : {
            id,
            response: reply,
            diffInputs: { indexes: [0], values: [canonicalText] },
          },
  )
  vi.stubGlobal(
    'Worker',
    class {
      onmessage!: (event: MessageEvent<RankWorkerResponse>) => void
      postMessage(request: RankWorkerRequest) {
        this.onmessage(
          new MessageEvent('message', { data: postMessage(request) }),
        )
      }
    },
  )
  document.body.innerHTML = '<div id="app"></div>'
  await import('../src/main')
  const input = document.querySelector('textarea')!
  input.value = 'Introductory note\n\n' + canonicalText
  input.dispatchEvent(new Event('input'))
  await vi.waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1))
  return { loadData, postMessage, input }
}

function selectMitFullText() {
  const sample = Array.from(document.querySelectorAll('button')).find(
    (button) => button.textContent === 'MIT full text',
  )!
  sample.click()
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.doUnmock('../src/data/licenses.generated')
  vi.doUnmock('../src/core/result-diff')
  vi.resetModules()
  document.body.replaceChildren()
})

it.each(['collapse', 'replace'])(
  'skips diff computation after %s while loaders are pending',
  async (action) => {
    const root = document.createElement('div')
    document.body.append(root)
    const loaders = {
      loadDiffSegments: vi.fn(() => []),
      loadDiff: vi.fn(() => 'Loaded diff'),
    }
    let finish!: (value: typeof loaders) => void
    const pending = new Promise<typeof loaders>((resolve) => {
      finish = resolve
    })
    const getLoaders = vi.fn(() => pending)
    renderResponse(root, reply, getLoaders)
    const details = root.querySelector('details')!
    const open = () => {
      details.open = true
      details.dispatchEvent(new Event('toggle'))
    }
    open()
    expect(getLoaders).toHaveBeenCalledTimes(1)

    if (action === 'collapse') details.open = false
    else renderResponse(root, { ...reply, results: [] })
    finish(loaders)
    await pending
    expect(loaders.loadDiffSegments).not.toHaveBeenCalled()
    expect(loaders.loadDiff).not.toHaveBeenCalled()

    if (action === 'collapse') {
      open()
      await pending
      expect(loaders.loadDiffSegments).toHaveBeenCalledTimes(1)
      expect(loaders.loadDiff).toHaveBeenCalledTimes(1)
      expect(details.querySelector('.diff-text')?.textContent).toBe(
        'Loaded diff',
      )
    }
  },
)

it('renders worker results without loading licenses until a diff is opened', async () => {
  const { loadData, postMessage, input } = await startApp()
  expect(postMessage).toHaveBeenCalledWith({ id: 1, input: input.value })
  expect(document.querySelector('[data-copy="MIT"]')).not.toBeNull()
  expect(loadData).not.toHaveBeenCalled()

  const details = document.querySelector('details')!
  details.open = true
  details.dispatchEvent(new Event('toggle'))
  await vi.dynamicImportSettled()
  expect(details.querySelector('.diff-text')?.textContent).toBe(
    'No material differences after normalization.',
  )
  selectMitFullText()
  await vi.waitFor(() => expect(input.value).toBe(canonicalText))
  expect(postMessage).toHaveBeenLastCalledWith({ id: 2, input: canonicalText })
  expect(loadData).toHaveBeenCalledTimes(1)
})

it('can use a full-text sample and copy when the diff chunk is unavailable', async () => {
  const loadCode = vi.fn(() => {
    throw new Error('Diff chunk unavailable')
  })
  vi.doMock('../src/core/result-diff', loadCode)
  const { loadData, postMessage } = await startApp()
  selectMitFullText()
  await vi.waitFor(() => expect(postMessage).toHaveBeenCalledTimes(2))
  expect(loadData).toHaveBeenCalledTimes(1)
  expect(loadCode).not.toHaveBeenCalled()
  document.querySelector('details')!.open = true
  await vi.waitFor(() =>
    expect(document.querySelector('.diff-text')?.textContent).toBe(
      'Unable to load diff summary.',
    ),
  )
  expect(loadCode).toHaveBeenCalledTimes(1)
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('')
  const write = vi
    .spyOn(await import('../src/ui/clipboard'), 'writeClipboardText')
    .mockResolvedValue()
  document.querySelector<HTMLButtonElement>('[data-copy="MIT"]')!.click()
  expect(write).toHaveBeenCalledWith('MIT')
})

it('reports worker request errors without requesting main-thread licenses', async () => {
  const { loadData } = await startApp({ failRequest: true })
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    'Unable to analyze the current input.',
  )
  expect(document.querySelector('#results')?.hasAttribute('aria-busy')).toBe(
    false,
  )
  expect(document.querySelector('[data-copy]')).toBeNull()
  expect(loadData).not.toHaveBeenCalled()
})

it('keeps a failed diff request local to the result and reports failed samples', async () => {
  const { loadData, input } = await startApp({ failData: true })
  const previousInput = input.value
  expect(loadData).not.toHaveBeenCalled()
  document.querySelector('details')!.open = true
  await vi.waitFor(() =>
    expect(document.querySelector('.diff-text')?.textContent).toBe(
      'Unable to load diff summary.',
    ),
  )
  const writeClipboardText = vi
    .spyOn(await import('../src/ui/clipboard'), 'writeClipboardText')
    .mockResolvedValue()
  document.querySelector<HTMLButtonElement>('[data-copy="MIT"]')!.click()
  expect(writeClipboardText).toHaveBeenCalledWith('MIT')
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('')

  selectMitFullText()
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      'Unable to load license data.',
    ),
  )
  expect(input.value).toBe(previousInput)
  expect(document.querySelector('[data-copy]')).toBeNull()
})
