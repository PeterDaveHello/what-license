import './styles.css'
import {
  inputDebounceMs,
  rankWorkerTimeoutMessage,
  rankWorkerTimeoutMs,
} from './core/constants'
import { restoreWorkerResponseDiffInputs } from './core/worker-transfer'
import type { LicenseEntry, MatchResponse } from './core/types'
import type { RankWorkerRequest, RankWorkerResponse } from './core/rank-worker'
import { writeClipboardText } from './ui/clipboard'
import { debounce, requireElement } from './ui/events'
import {
  bindFileDrop,
  inputTooLargeMessage,
  maxInputSize,
} from './ui/file-drop'
import { renderResponse } from './ui/render'

const pasteTooLargeMessage =
  'Pasted text would make the input too large; the existing input was not changed.'
const pastePlainTextUnavailableMessage =
  'Pasted content must include plain text; the existing input was not changed.'
const droppedFileTooLargeResultMessage = 'Dropped file is too large to analyze.'
const unableToAnalyzeInputMessage = 'Unable to analyze the current input.'
const unableToLoadLicenseDataMessage = 'Unable to load license data.'
const rankWorkerUnavailableMessage = 'Background analysis is unavailable.'

let licenseDataPromise: Promise<LicenseEntry[]> | undefined
let rankWorker: Worker | undefined
let rankWorkerUnavailable = false
let nextRankWorkerRequestId = 0
let activeRankRequest:
  | {
      id: number
      reject: (reason: Error) => void
      resolve: (response: MatchResponse) => void
      timeout: ReturnType<typeof setTimeout>
      worker: Worker
    }
  | undefined

function loadLicenses(): Promise<LicenseEntry[]> {
  licenseDataPromise ??= import('./data/licenses.generated')
    .then(({ licenses }) => licenses)
    .catch((error: unknown) => {
      licenseDataPromise = undefined
      throw error
    })
  return licenseDataPromise
}

function clearActiveRankRequest(): typeof activeRankRequest {
  const active = activeRankRequest
  if (!active) return
  activeRankRequest = undefined
  clearTimeout(active.timeout)
  return active
}

function terminateRankWorker(worker: Worker): void {
  if (rankWorker === worker) rankWorker = undefined
  worker.terminate()
}

function stopActiveRankWorker(): void {
  const active = clearActiveRankRequest()
  if (!active) return
  terminateRankWorker(active.worker)
  active.reject(new DOMException('Ranking cancelled.', 'AbortError'))
}

function failRankWorker(worker: Worker): void {
  if (rankWorker !== worker) return
  const active =
    activeRankRequest?.worker === worker ? clearActiveRankRequest() : undefined
  rankWorkerUnavailable = true
  terminateRankWorker(worker)
  active?.reject(new Error(rankWorkerUnavailableMessage))
}

function getRankWorker(): Worker {
  if (rankWorker) return rankWorker
  const worker = new Worker(new URL('./core/rank-worker.ts', import.meta.url), {
    type: 'module',
  })
  rankWorker = worker
  worker.onmessage = ({ data }: MessageEvent<RankWorkerResponse>) => {
    const active = activeRankRequest
    if (!active || active.worker !== worker || active.id !== data.id) return
    clearActiveRankRequest()
    if ('error' in data) {
      active.reject(new Error(data.error))
    } else {
      active.resolve(
        restoreWorkerResponseDiffInputs(data.response, data.diffInputs),
      )
    }
  }
  worker.onerror = (event) => {
    event.preventDefault()
    failRankWorker(worker)
  }
  worker.onmessageerror = () => {
    failRankWorker(worker)
  }
  return worker
}

function rankInput(input: string): Promise<MatchResponse> {
  stopActiveRankWorker()
  if (rankWorkerUnavailable || typeof Worker === 'undefined') {
    rankWorkerUnavailable = true
    return Promise.reject(new Error(rankWorkerUnavailableMessage))
  }
  return new Promise((resolve, reject) => {
    let worker: Worker
    try {
      worker = getRankWorker()
    } catch {
      rankWorkerUnavailable = true
      reject(new Error(rankWorkerUnavailableMessage))
      return
    }
    const id = ++nextRankWorkerRequestId
    const timeout = setTimeout(() => {
      const active = activeRankRequest
      if (!active || active.worker !== worker || active.id !== id) return
      clearActiveRankRequest()
      terminateRankWorker(worker)
      reject(new Error(rankWorkerTimeoutMessage))
    }, rankWorkerTimeoutMs)
    activeRankRequest = {
      id,
      reject,
      resolve,
      timeout,
      worker,
    }
    const request: RankWorkerRequest = { id, input }
    try {
      worker.postMessage(request)
    } catch {
      failRankWorker(worker)
    }
  })
}

function disposeRankWorker(): void {
  stopActiveRankWorker()
  if (rankWorker) terminateRankWorker(rankWorker)
}

function emptyInputResponse(): MatchResponse {
  return {
    inputType: 'unknown',
    results: [],
    message: 'Paste license text to identify it.',
  }
}

function licenseText(licenses: LicenseEntry[], licenseId: string): string {
  return licenses.find((license) => license.licenseId === licenseId)?.text || ''
}

const sampleInputs = [
  {
    label: 'MIT full text',
    getText: async () => licenseText(await loadLicenses(), 'MIT'),
  },
  {
    label: 'MIT notice',
    getText: () =>
      'Copyright (c) 2026 Example\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction.\n\nThe above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.',
  },
  {
    label: 'Apache-2.0 full text',
    getText: async () => licenseText(await loadLicenses(), 'Apache-2.0'),
  },
  {
    label: 'Apache header',
    getText: () =>
      'Licensed under the Apache License, Version 2.0 (the "License"); you may not use this file except in compliance with the License.',
  },
  {
    label: 'GPL-3.0-only',
    getText: async () => licenseText(await loadLicenses(), 'GPL-3.0-only'),
  },
  {
    label: 'BSD-3-Clause',
    getText: async () => licenseText(await loadLicenses(), 'BSD-3-Clause'),
  },
  {
    label: 'SPDX identifier',
    getText: () => 'SPDX-License-Identifier: MIT',
  },
  {
    label: 'Unknown text',
    getText: () =>
      'This README describes project setup, screenshots, and release notes. It is not a software license.',
  },
]

function button(label: string, className: string): HTMLButtonElement {
  const node = document.createElement('button')
  node.type = 'button'
  node.className = className
  node.textContent = label
  return node
}

function inputExceedsSizeLimit(text: string): boolean {
  return inputSizeInBytes(text) > maxInputSize
}

function inputSizeInBytes(text: string): number {
  return new Blob([text]).size
}

type PastedText =
  | { kind: 'missing-clipboard' }
  | { kind: 'plain-text'; text: string }
  | { kind: 'plain-text-unavailable' }

function readPastedText(clipboard: DataTransfer | null): PastedText {
  if (!clipboard) return { kind: 'missing-clipboard' }
  if (!Array.from(clipboard.types).includes('text/plain')) {
    return { kind: 'plain-text-unavailable' }
  }
  return { kind: 'plain-text', text: clipboard.getData('text/plain') }
}

function renderApp(): void {
  const app = requireElement<HTMLDivElement>('#app')
  app.className = 'min-h-screen'
  app.replaceChildren()

  const shell = document.createElement('main')
  shell.className =
    'mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6 lg:px-8'

  const header = document.createElement('header')
  header.className =
    'grid gap-3 border-b border-stone-200 pb-5 md:grid-cols-[1fr_auto] md:items-end'
  const titleGroup = document.createElement('div')
  const title = document.createElement('h1')
  title.className = 'text-4xl font-bold tracking-normal text-stone-950'
  title.textContent = 'what-license'
  const subtitle = document.createElement('p')
  subtitle.className = 'mt-2 max-w-3xl text-base leading-7 text-stone-700'
  subtitle.textContent =
    'Privacy-friendly browser-only identification for likely open-source license text.'
  titleGroup.append(title, subtitle)
  const github = document.createElement('a')
  github.href = 'https://github.com/PeterDaveHello/what-license'
  github.className = 'text-sm font-semibold text-blue-700 hover:text-blue-900'
  github.textContent = 'GitHub'
  header.append(titleGroup, github)

  const workArea = document.createElement('section')
  workArea.className = 'grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]'
  const inputPanel = document.createElement('div')
  inputPanel.setAttribute('data-testid', 'drop-zone')
  inputPanel.className =
    'rounded-lg border border-stone-200 bg-white p-4 shadow-sm'
  const label = document.createElement('label')
  label.className = 'text-sm font-semibold text-stone-900'
  label.htmlFor = 'license-input'
  label.textContent = 'License text'
  const textarea = document.createElement('textarea')
  textarea.id = 'license-input'
  textarea.setAttribute('aria-describedby', 'license-input-error')
  textarea.className =
    'mt-3 min-h-80 w-full resize-y rounded-lg border border-stone-300 bg-white p-4 font-mono text-sm leading-6 text-stone-900 shadow-inner'
  textarea.placeholder =
    'Paste a license, SPDX identifier, source header, or drag a LICENSE file here.'
  const controls = document.createElement('div')
  controls.className = 'mt-3 flex flex-wrap gap-2'
  const secondaryClass =
    'rounded-md border border-stone-300 bg-white px-3 py-2 text-sm font-semibold text-stone-800 hover:bg-stone-50'
  const clearButton = button('Clear', secondaryClass)
  controls.append(clearButton)
  inputPanel.append(label, textarea, controls)

  const sidePanel = document.createElement('aside')
  sidePanel.className = 'grid content-start gap-4'
  const samples = document.createElement('div')
  samples.className =
    'rounded-lg border border-stone-200 bg-white p-4 shadow-sm'
  const samplesTitle = document.createElement('h2')
  samplesTitle.className =
    'text-sm font-semibold uppercase tracking-wide text-stone-500'
  samplesTitle.textContent = 'Samples'
  const sampleList = document.createElement('div')
  sampleList.className = 'mt-3 grid gap-2'
  for (const sample of sampleInputs) {
    const sampleButton = button(sample.label, secondaryClass + ' text-left')
    sampleButton.addEventListener('click', async () => {
      invalidatePendingAsyncInput()
      const requestId = asyncInputRequestId
      debouncedRun.cancel()
      try {
        const text = await sample.getText()
        if (requestId !== asyncInputRequestId) return
        textarea.value = text
        void runMatch()
        textarea.focus()
      } catch {
        if (requestId !== asyncInputRequestId) return
        renderErrorResponse(unableToLoadLicenseDataMessage)
      }
    })
    sampleList.append(sampleButton)
  }
  samples.append(samplesTitle, sampleList)

  const notes = document.createElement('div')
  notes.className =
    'rounded-lg border border-stone-200 bg-white p-4 text-sm leading-6 text-stone-700 shadow-sm'
  const privacy = document.createElement('p')
  privacy.textContent =
    'All matching runs locally in the browser. Pasted text is not uploaded to any server.'
  const disclaimer = document.createElement('p')
  disclaimer.className = 'mt-3'
  disclaimer.textContent =
    'This tool is for quick identification only and does not provide legal advice.'
  notes.append(privacy, disclaimer)
  sidePanel.append(samples, notes)
  workArea.append(inputPanel, sidePanel)

  const live = document.createElement('section')
  live.id = 'results'
  live.className = 'min-h-32'
  live.setAttribute('aria-live', 'polite')

  const error = document.createElement('p')
  error.id = 'license-input-error'
  error.className = 'text-sm font-medium text-red-700'
  error.hidden = true
  error.setAttribute('role', 'alert')

  shell.append(header, workArea, error, live)
  app.append(shell)

  let errorSource: 'clipboard' | undefined
  let clipboardWritePending = false

  function setCopyControlsDisabled(disabled: boolean): void {
    live
      .querySelectorAll<HTMLButtonElement>('button[data-copy]')
      .forEach((button) => {
        button.disabled = disabled
      })
  }

  function setError(
    message = '',
    {
      inputInvalid,
      source,
    }: { inputInvalid?: boolean; source?: 'clipboard' } = {},
  ): void {
    const hasError = Boolean(message)
    errorSource = hasError ? source : undefined
    error.textContent = message
    error.hidden = !hasError
    if (inputInvalid === true) {
      textarea.setAttribute('aria-invalid', 'true')
    } else if (!hasError || inputInvalid === false) {
      textarea.removeAttribute('aria-invalid')
    }
  }

  function renderResultResponse(
    response: Parameters<typeof renderResponse>[1],
    options?: Parameters<typeof renderResponse>[2],
  ): void {
    live.setAttribute('aria-live', 'polite')
    live.removeAttribute('aria-busy')
    renderResponse(live, response, options)
    if (clipboardWritePending) setCopyControlsDisabled(true)
  }

  function renderErrorResponse(
    message: string,
    resultMessage = unableToAnalyzeInputMessage,
    { inputInvalid }: { inputInvalid?: boolean } = {},
  ): void {
    setError(message, { inputInvalid })
    live.setAttribute('aria-live', 'off')
    live.removeAttribute('aria-busy')
    renderResponse(live, {
      inputType: 'unknown',
      results: [],
      message: resultMessage,
    })
  }

  function renderPendingResponse(): void {
    live.setAttribute('aria-live', 'polite')
    live.setAttribute('aria-busy', 'true')
    renderResponse(live, {
      inputType: 'unknown',
      results: [],
      message: 'Analyzing license text...',
    })
  }

  function renderTooLargeInput(
    message = inputTooLargeMessage,
    { inputInvalid = true } = {},
  ): void {
    debouncedRun.cancel()
    renderErrorResponse(message, unableToAnalyzeInputMessage, {
      inputInvalid,
    })
  }

  async function runMatch(): Promise<void> {
    const requestId = asyncInputRequestId
    setError()
    const input = textarea.value
    const inputSize = inputSizeInBytes(input)
    if (inputSize > maxInputSize) {
      renderTooLargeInput()
      return
    }
    if (!input.trim()) {
      disposeRankWorker()
      renderResultResponse(emptyInputResponse())
      return
    }
    renderPendingResponse()
    let response: MatchResponse
    try {
      response = await rankInput(input)
    } catch (rankError) {
      if (rankError instanceof DOMException && rankError.name === 'AbortError')
        return
      if (requestId !== asyncInputRequestId || textarea.value !== input) return
      renderErrorResponse(
        rankError instanceof Error &&
          (rankError.message === rankWorkerTimeoutMessage ||
            rankError.message === rankWorkerUnavailableMessage)
          ? rankError.message
          : unableToAnalyzeInputMessage,
      )
      return
    }
    if (requestId !== asyncInputRequestId || textarea.value !== input) return
    const shouldLoadDiffs =
      response.inputType === 'full-license-text' ||
      response.inputType === 'mixed-license-text'
    renderResultResponse(
      response,
      shouldLoadDiffs
        ? async () => {
            const [{ diffForResult, diffSegmentsForResult }, licenses] =
              await Promise.all([import('./core/result-diff'), loadLicenses()])
            return {
              loadDiff: (result) => diffForResult(input, result, licenses),
              loadDiffSegments: (result) =>
                diffSegmentsForResult(input, result, licenses),
            }
          }
        : undefined,
    )
  }

  const copyLabels = new WeakMap<HTMLElement, string>()
  const copyTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>()

  const debouncedRun = debounce(runMatch, inputDebounceMs)
  let asyncInputRequestId = 0
  function nextAsyncInputRequest(): number {
    asyncInputRequestId += 1
    return asyncInputRequestId
  }
  function invalidatePendingAsyncInput(): void {
    nextAsyncInputRequest()
    stopActiveRankWorker()
    live.removeAttribute('aria-busy')
  }
  textarea.addEventListener('input', () => {
    invalidatePendingAsyncInput()
    if (!textarea.value.trim()) {
      debouncedRun.cancel()
      void runMatch()
      return
    }
    renderPendingResponse()
    debouncedRun()
  })
  textarea.addEventListener('paste', (event) => {
    const paste = readPastedText(event.clipboardData)
    if (paste.kind === 'missing-clipboard') return
    if (paste.kind === 'plain-text-unavailable') {
      event.preventDefault()
      invalidatePendingAsyncInput()
      debouncedRun.cancel()
      void runMatch()
      setError(pastePlainTextUnavailableMessage)
      return
    }
    const clipboardText = paste.text
    if (!clipboardText) return
    invalidatePendingAsyncInput()

    const selectionStart = textarea.selectionStart ?? textarea.value.length
    const selectionEnd = textarea.selectionEnd ?? selectionStart
    const beforePaste = textarea.value.slice(0, selectionStart)
    const afterPaste = textarea.value.slice(selectionEnd)
    // CRLF is the only textarea conversion that can halve the input length.
    if (
      clipboardText.length <= 2 * maxInputSize &&
      !inputExceedsSizeLimit(
        beforePaste + clipboardText.replace(/\r\n?/g, '\n') + afterPaste,
      )
    ) {
      if (
        error.textContent === pasteTooLargeMessage ||
        error.textContent === pastePlainTextUnavailableMessage
      ) {
        setError()
      }
      return
    }

    event.preventDefault()
    debouncedRun.cancel()
    if (inputExceedsSizeLimit(textarea.value)) {
      renderTooLargeInput(pasteTooLargeMessage)
      return
    }
    void runMatch()
    setError(pasteTooLargeMessage)
  })
  clearButton.addEventListener('click', () => {
    invalidatePendingAsyncInput()
    textarea.value = ''
    void runMatch()
    textarea.focus()
  })
  live.addEventListener('click', async (event) => {
    const eventTarget = event.target
    const elementTarget =
      eventTarget instanceof Element
        ? eventTarget
        : eventTarget instanceof Node
          ? eventTarget.parentElement
          : undefined
    const copyTarget = elementTarget?.closest<HTMLElement>('[data-copy]')
    if (!copyTarget || !live.contains(copyTarget)) return
    if (copyTarget instanceof HTMLButtonElement && copyTarget.disabled) return
    const value = copyTarget.dataset.copy
    if (!value || clipboardWritePending) return
    const shouldRestoreFocus =
      event.detail === 0 && document.activeElement === copyTarget
    let focusRestoreCancelled = false
    const cancelFocusRestore = (focusEvent: Event): void => {
      if (
        focusEvent.type === 'focusin' &&
        (focusEvent.target === document.body ||
          focusEvent.target === document.documentElement)
      )
        return
      focusRestoreCancelled = true
    }
    if (shouldRestoreFocus) {
      document.addEventListener('focusin', cancelFocusRestore)
      document.addEventListener('pointerdown', cancelFocusRestore)
    }
    clipboardWritePending = true
    setCopyControlsDisabled(true)
    try {
      await writeClipboardText(value)
      if (errorSource === 'clipboard') setError()
      const originalText =
        copyLabels.get(copyTarget) || copyTarget.textContent || 'Copy SPDX ID'
      const previousTimer = copyTimers.get(copyTarget)
      if (previousTimer !== undefined) clearTimeout(previousTimer)
      copyLabels.set(copyTarget, originalText)
      copyTarget.textContent = 'Copied'
      copyTimers.set(
        copyTarget,
        setTimeout(() => {
          copyTarget.textContent = originalText
          copyLabels.delete(copyTarget)
          copyTimers.delete(copyTarget)
        }, 1200),
      )
    } catch (clipboardError) {
      const originalText = copyLabels.get(copyTarget)
      if (originalText !== undefined) {
        const previousTimer = copyTimers.get(copyTarget)
        if (previousTimer !== undefined) clearTimeout(previousTimer)
        copyTarget.textContent = originalText
        copyLabels.delete(copyTarget)
        copyTimers.delete(copyTarget)
      }
      const message =
        clipboardError instanceof Error
          ? clipboardError.message
          : 'Unable to write clipboard.'
      if (!error.textContent || errorSource === 'clipboard') {
        setError(message, { source: 'clipboard' })
      }
    } finally {
      document.removeEventListener('focusin', cancelFocusRestore)
      document.removeEventListener('pointerdown', cancelFocusRestore)
      clipboardWritePending = false
      setCopyControlsDisabled(false)
      if (
        shouldRestoreFocus &&
        !focusRestoreCancelled &&
        copyTarget.isConnected &&
        (!document.activeElement || document.activeElement === document.body)
      ) {
        copyTarget.focus()
      }
    }
  })

  const unbindFileDrop = bindFileDrop(
    inputPanel,
    (text) => {
      textarea.value = text
      void runMatch()
    },
    (message) => {
      const inputInvalid = inputExceedsSizeLimit(textarea.value)
      if (message === inputTooLargeMessage) {
        renderTooLargeInput(droppedFileTooLargeResultMessage, {
          inputInvalid,
        })
        return
      }
      if (textarea.value.trim() && !inputInvalid) {
        debouncedRun.cancel()
        void runMatch()
        setError(message, { inputInvalid: false })
        return
      }
      renderErrorResponse(message, 'Unable to analyze dropped file.', {
        inputInvalid,
      })
    },
    () => {
      invalidatePendingAsyncInput()
      const requestId = asyncInputRequestId
      debouncedRun.cancel()
      return requestId
    },
    (requestId) => requestId === asyncInputRequestId,
    inputExceedsSizeLimit,
  )

  if (import.meta.hot) {
    import.meta.hot.dispose(() => {
      unbindFileDrop()
      disposeRankWorker()
    })
  }

  void runMatch()
}

renderApp()
