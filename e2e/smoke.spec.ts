import { expect, test, type Page } from '@playwright/test'
import {
  inputDebounceMs,
  maxInputSize,
  rankWorkerTimeoutMessage,
  rankWorkerTimeoutMs,
} from '../src/core/constants'
import { licenses } from '../src/data/licenses.generated'

const inputTooLargeError =
  'Input is too large; the limit is 1 MiB. Use a smaller file or paste less text.'
const pasteTooLargeError =
  'Pasted text would make the input too large; the existing input was not changed.'
const pastePlainTextUnavailableError =
  'Pasted content must include plain text; the existing input was not changed.'
const droppedFileEmptyError = 'Dropped file is empty.'
const droppedFileTooLargeResult = 'Dropped file is too large to analyze.'
const unableToAnalyzeInputResult = 'Unable to analyze the current input.'
const unableToReadDroppedFileError = 'Unable to read the dropped file.'
const backgroundAnalysisUnavailableError = 'Background analysis is unavailable.'
const overOneMiBByteLength = 1024 * 1024 + 1
const longInputFixtureThreshold = 64 * 1024
const normalizationExpandedText = 'ﷺ'.repeat(32_000)
const workerInputText = (
  'License: MIT\n' + 'ordinary note '.repeat(8_000)
).slice(0, longInputFixtureThreshold + 6 * 1024)

const byId = new Map(
  licenses.map((license) => [license.licenseId, license.text]),
)

function requireLicenseText(id: string): string {
  const text = byId.get(id)
  if (!text) throw new Error('Missing license fixture: ' + id)
  return text
}

function requireReplace(
  text: string,
  search: string | RegExp,
  replacement: string,
): string {
  const replaced = text.replace(search, replacement)
  if (replaced === text) throw new Error('Missing fixture text: ' + search)
  return replaced
}

async function trackWorkerCreations(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker
    Object.defineProperty(window, '__rankWorkerCreations', {
      configurable: true,
      value: 0,
      writable: true,
    })
    Object.defineProperty(window, '__rankWorkerTraffic', {
      configurable: true,
      value: { responses: 0, errors: 0 },
    })
    window.Worker = new Proxy(NativeWorker, {
      construct(target, argumentsList, newTarget) {
        const workerWindow = window as typeof window & {
          __rankWorkerCreations: number
          __rankWorkerTraffic: { responses: number; errors: number }
        }
        workerWindow.__rankWorkerCreations += 1
        const worker = Reflect.construct(
          target,
          argumentsList,
          newTarget,
        ) as Worker
        worker.addEventListener('message', ({ data }) => {
          if (data && typeof data === 'object' && 'response' in data)
            workerWindow.__rankWorkerTraffic.responses += 1
          else workerWindow.__rankWorkerTraffic.errors += 1
        })
        worker.addEventListener('error', () => {
          workerWindow.__rankWorkerTraffic.errors += 1
        })
        return worker
      },
    })
  })
}

async function expectWorkerTraffic(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as typeof window & {
              __rankWorkerTraffic: { responses: number; errors: number }
            }
          ).__rankWorkerTraffic,
      ),
    )
    .toEqual({ responses: 1, errors: 0 })
  await expect.poll(() => workerCreationCount(page)).toBe(1)
}

function workerCreationCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      (window as typeof window & { __rankWorkerCreations: number })
        .__rankWorkerCreations,
  )
}

async function enterWorkerInput(page: Page): Promise<void> {
  await page.getByLabel('License text').evaluate((node, text) => {
    const textarea = node as HTMLTextAreaElement
    textarea.value = text
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  }, workerInputText)
}

async function trackBusyTransitions(page: Page): Promise<void> {
  await page.locator('#results').evaluate((node) => {
    Object.defineProperty(window, '__rankBusyTransitions', {
      configurable: true,
      value: 0,
      writable: true,
    })
    new MutationObserver(() => {
      if (node.getAttribute('aria-busy') !== 'true') return
      const stateWindow = window as typeof window & {
        __rankBusyTransitions: number
      }
      stateWindow.__rankBusyTransitions += 1
    }).observe(node, { attributeFilter: ['aria-busy'] })
  })
}

function busyTransitionCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      (window as typeof window & { __rankBusyTransitions: number })
        .__rankBusyTransitions,
  )
}

function licenseSection(text: string, start: string, end: string): string {
  const startIndex = text.indexOf(start)
  const endIndex = text.indexOf(end, startIndex)
  if (startIndex < 0 || endIndex < 0) {
    throw new Error(`Missing section boundary: ${start}`)
  }
  return text.slice(startIndex, endIndex)
}

async function checkText(
  page: Page,
  text: string,
  expected: string,
): Promise<void> {
  await page.getByLabel('License text').fill(text)
  await expect(
    page.locator('#results').getByText(expected).first(),
  ).toBeVisible()
}

async function enterFreshLicenseText(page: Page, text: string): Promise<void> {
  await page.goto('./')
  const results = page.locator('#results')
  await expect(results).toContainText('Paste license text to identify it.')
  await page.getByLabel('License text').evaluate((node, value) => {
    const textarea = node as HTMLTextAreaElement
    textarea.value = value
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  }, text)
  await expect(results).not.toContainText(
    /Paste license text to identify it\.|Analyzing license text\.\.\./,
  )
  await expect(results).not.toHaveAttribute('aria-busy')
}

function errorBanner(page: Page) {
  return page.getByRole('alert')
}

async function dispatchNativePaste(page: Page, text: string): Promise<boolean> {
  return page.getByLabel('License text').evaluate((node, pastedText) => {
    const data = new DataTransfer()
    data.setData('text/plain', pastedText)
    const defaultPrevented = !node.dispatchEvent(
      new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      }),
    )

    if (!defaultPrevented) {
      const textarea = node as HTMLTextAreaElement
      const start = textarea.selectionStart
      const end = textarea.selectionEnd
      textarea.setRangeText(pastedText, start, end, 'end')
      textarea.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          data: pastedText,
          inputType: 'insertFromPaste',
        }),
      )
    }

    return defaultPrevented
  }, text)
}

async function dispatchNativePasteWithoutPlainText(
  page: Page,
): Promise<boolean> {
  return page.getByLabel('License text').evaluate((node, byteLength) => {
    const data = new DataTransfer()
    data.setData('text/html', '<p>' + 'x'.repeat(byteLength) + '</p>')
    return !node.dispatchEvent(
      new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      }),
    )
  }, overOneMiBByteLength)
}

async function dispatchNativePasteWithoutClipboardData(
  page: Page,
): Promise<boolean> {
  return page.getByLabel('License text').evaluate((node) => {
    return !node.dispatchEvent(
      new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
      }),
    )
  })
}

async function dropFile(
  page: Page,
  fileBits: string | number[],
  type = 'text/plain',
): Promise<void> {
  await page.getByTestId('drop-zone').dispatchEvent('drop', {
    dataTransfer: await page.evaluateHandle(
      ({ bits, fileType }) => {
        const data = new DataTransfer()
        const filePart = typeof bits === 'string' ? bits : new Uint8Array(bits)
        data.items.add(new File([filePart], 'LICENSE', { type: fileType }))
        return data
      },
      { bits: fileBits, fileType: type },
    ),
  })
}

function utf16Bytes(text: string, endian: 'le' | 'be', withBom: boolean) {
  const bytes = new Uint8Array((withBom ? 2 : 0) + text.length * 2)
  let offset = 0
  if (withBom) {
    bytes[0] = endian === 'le' ? 0xff : 0xfe
    bytes[1] = endian === 'le' ? 0xfe : 0xff
    offset = 2
  }
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    bytes[offset + index * 2] = endian === 'le' ? code & 0xff : code >> 8
    bytes[offset + index * 2 + 1] = endian === 'le' ? code >> 8 : code & 0xff
  }
  return Array.from(bytes)
}

test('identifies common license text and unknown input', async ({ page }) => {
  await page.goto('./')
  await checkText(page, requireLicenseText('MIT'), 'MIT')
  await checkText(page, requireLicenseText('Apache-2.0'), 'Apache-2.0')
  await checkText(page, requireLicenseText('GPL-3.0-only'), 'GPL-3.0-only')
  await checkText(page, 'SPDX-License-Identifier: MIT', 'Exact')
  await expect(page.locator('#results').getByText('Diff summary')).toHaveCount(
    0,
  )
  const exactSpdxCard = page.locator('#results article').first()
  const licenseDetailsLink = exactSpdxCard.getByRole('link', {
    name: 'MIT License (opens in a new tab)',
    exact: true,
  })
  await expect(licenseDetailsLink).toHaveAttribute('href', /^https:\/\//)
  await expect(licenseDetailsLink).toHaveAttribute('rel', 'noopener noreferrer')
  await expect(exactSpdxCard.getByText('Text similarity (F1)')).toHaveCount(0)
  await checkText(page, 'Licensed under MIT', 'Likely')
  await expect(page.locator('#results').getByText('Diff summary')).toHaveCount(
    0,
  )
  await checkText(
    page,
    'Release notes, screenshots, install tips, and unrelated README text.',
    'Unknown',
  )
})

test('blocks SPDX copying for permission-limited non-SPDX headers', async ({
  page,
}) => {
  for (const header of ['License: MIT', 'Licensed under the MIT License.']) {
    await page.goto('./')
    await checkText(page, header, 'Likely')
    await expect(page.locator('[data-copy="MIT"]')).toBeEnabled()
    await checkText(
      page,
      `${header}\nDistribution requires prior written consent.`,
      'Unknown',
    )
    await expect(page.locator('#results [data-copy]')).toHaveCount(0)
    await checkText(
      page,
      `${header}\nThird-party notices:\nDistribution requires prior written consent.`,
      'Likely',
    )
    await expect(page.locator('[data-copy="MIT"]')).toBeEnabled()
  }
})

test('keeps matching CDDL SPDX declarations exact without version conflicts', async ({
  page,
}) => {
  for (const licenseId of ['CDDL-1.0', 'CDDL-1.1']) {
    await enterFreshLicenseText(
      page,
      `SPDX-License-Identifier: ${licenseId}\n\n${requireLicenseText(licenseId)}`,
    )
    const results = page.locator('#results')
    const card = results.locator('article')
    await expect(card).toHaveCount(1)
    await expect(card.getByText(licenseId, { exact: true })).toBeVisible()
    await expect(card.getByText('Exact', { exact: true })).toBeVisible()
    await expect(results).not.toContainText(/conflict|restrictive/i)
    await expect(card.locator(`[data-copy="${licenseId}"]`)).toBeEnabled()
  }
})

test('matches labeled canonical bodies without treating their terms as restrictions', async ({
  page,
}) => {
  for (const licenseId of [
    'Apache-2.0',
    'MPL-2.0',
    'GPL-2.0-only',
    'Artistic-2.0',
  ]) {
    await enterFreshLicenseText(
      page,
      `License: ${licenseId}\n\n${requireLicenseText(licenseId)}`,
    )
    const results = page.locator('#results')
    const card = results.locator('article')
    await expect(card).toHaveCount(1)
    await expect(card.getByText(licenseId, { exact: true })).toBeVisible()
    await expect(card.getByText('Exact', { exact: true })).toBeVisible()
    await expect(
      card.getByText('full-license-text', { exact: true }),
    ).toBeVisible()
    await expect(card.getByText('Text similarity (F1)')).toBeVisible()
    await expect(card.getByText('Diff summary')).toBeVisible()
    await expect(results).not.toContainText(
      /conflict|restrictive|Manual review/i,
    )
    await expect(card.locator(`[data-copy="${licenseId}"]`)).toBeEnabled()
  }
})

test('rejects a project permission restriction outside a labeled canonical body', async ({
  page,
}) => {
  for (const restriction of [
    'Distribution requires prior written consent.',
    'Commercial use requires a separate license.',
    'A separate commercial license is required.',
    'A separate commercial license is required for your use of this software.',
  ]) {
    await enterFreshLicenseText(
      page,
      `License: Apache-2.0\n\n${requireLicenseText('Apache-2.0')}\n\n${restriction}`,
    )
    const results = page.locator('#results')
    await expect(results).toContainText(
      /Unknown|conflicts with restrictive license text/,
    )
    await expect(results.locator('article')).toHaveCount(0)
    await expect(results.locator('[data-copy]')).toHaveCount(0)
    await expect(
      results.getByRole('button', { name: 'Copy SPDX ID', exact: true }),
    ).toHaveCount(0)
  }
})

test('rejects restrictive additions inside otherwise matching full bodies', async ({
  page,
}) => {
  const apache = requireLicenseText('Apache-2.0')
  const gpl = requireLicenseText('GPL-3.0-only')
  const marker = '2. Grant of Copyright License.'
  const results = page.locator('#results')
  for (const input of [
    requireReplace(
      apache,
      marker,
      `${marker}\n\nThis project is proprietary.\n\n`,
    ),
    'SPDX-License-Identifier: GPL-3.0-only\n\n' +
      requireReplace(
        gpl,
        '<program>',
        'Example\n\nThis project is proprietary.\n\n',
      ),
  ]) {
    await enterFreshLicenseText(page, input)
    await expect(results).toContainText('restrictive license text')
    await expect(results.locator('article')).toHaveCount(0)
    await expect(results.locator('[data-copy]')).toHaveCount(0)
  }

  await enterFreshLicenseText(
    page,
    requireReplace(
      apache,
      marker,
      `${marker}\n\nThis project is not proprietary.\n\n`,
    ),
  )
  await expect(results.locator('[data-copy="Apache-2.0"]')).toBeEnabled()
  await enterFreshLicenseText(
    page,
    'SPDX-License-Identifier: GPL-3.0-only\n\n' +
      requireReplace(gpl, '<program>', 'Example'),
  )
  await expect(results.getByText('Exact', { exact: true })).toBeVisible()
  await expect(results.locator('[data-copy="GPL-3.0-only"]')).toBeEnabled()
})

test('keeps project restrictions ahead of foreign SPDX body matches', async ({
  page,
}) => {
  const body = requireLicenseText('Apache-2.0')
  const results = page.locator('#results')
  for (const declaration of [
    'SPDX-License-Identifier: MIT',
    'SPDX-License-Identifier: MIT OR BSD-3-Clause',
    'License: MIT',
  ]) {
    await enterFreshLicenseText(
      page,
      `${declaration}\n\n${body}\n\nThis project is proprietary.`,
    )
    await expect(results).toContainText('restrictive license text')
    await expect(results.locator('article')).toHaveCount(0)
    await expect(results.locator('[data-copy]')).toHaveCount(0)
  }

  await enterFreshLicenseText(page, `SPDX-License-Identifier: MIT\n\n${body}`)
  await expect(results.getByText('Exact', { exact: true })).toBeVisible()
  await expect(results.locator('[data-copy="Apache-2.0"]')).toBeEnabled()

  const historical =
    'SPDX-License-Identifier: MIT\n\nPreviously, this project was proprietary.\n' +
    'This project is licensed under Apache-2.0.\n\n' +
    body
  await enterFreshLicenseText(page, historical)
  await expect(results.getByText('Exact', { exact: true })).toBeVisible()
  await expect(results.locator('[data-copy="Apache-2.0"]')).toBeEnabled()

  await enterFreshLicenseText(
    page,
    historical + '\n\nThis project is proprietary.',
  )
  await expect(results.locator('article')).toHaveCount(0)
  await expect(results.locator('[data-copy]')).toHaveCount(0)

  const thirdParty =
    `SPDX-License-Identifier: MIT\n\n${body}\n\n` +
    'The library is proprietary (bundled dependency). It is restricted to internal use only.'
  await enterFreshLicenseText(page, thirdParty)
  await expect(results.getByText('Exact', { exact: true })).toBeVisible()
  await expect(results.locator('[data-copy="Apache-2.0"]')).toBeEnabled()

  await enterFreshLicenseText(
    page,
    `SPDX-License-Identifier: MIT\n\n${body}\n\n` +
      'The library is proprietary (bundled dependency). ' +
      'The library is for internal use only. Redistribution\nrequires prior written consent.',
  )
  await expect(results.getByText('Exact', { exact: true })).toBeVisible()
  await expect(results.locator('[data-copy="Apache-2.0"]')).toBeEnabled()

  for (const restriction of [
    'This project is proprietary.',
    'Redistribution of this project requires prior written consent.',
    'Redistribution of this project\nrequires prior written consent.',
  ]) {
    await enterFreshLicenseText(page, thirdParty + '\n\n' + restriction)
    await expect(results).toContainText('restrictive license text')
    await expect(results.locator('article')).toHaveCount(0)
    await expect(results.locator('[data-copy]')).toHaveCount(0)
  }

  await enterFreshLicenseText(
    page,
    'SPDX-License-Identifier: MIT\n\n' +
      requireLicenseText('MIT') +
      '\n\nCommercial use\nrequires prior written consent.',
  )
  await expect(results).toContainText('restrictive license text')
  await expect(results.locator('article')).toHaveCount(0)
  await expect(results.locator('[data-copy]')).toHaveCount(0)

  await enterFreshLicenseText(
    page,
    requireLicenseText('MIT') + '\n\nThis library\nis proprietary.',
  )
  await expect(results).toContainText('restrictive license text')
  await expect(results.locator('article')).toHaveCount(0)
  await expect(results.locator('[data-copy]')).toHaveCount(0)

  await enterFreshLicenseText(
    page,
    'SPDX-License-Identifier: MIT\n\n' +
      requireLicenseText('MIT') +
      '\n\nCommercial use\nrequires permission\nnotice retention.',
  )
  await expect(results.getByText('Exact', { exact: true })).toBeVisible()
  await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
})

test('preserves complete clauses around wrapped license tails', async ({
  page,
}) => {
  const results = page.locator('#results')
  for (const tail of [
    'Proprietary\nSee LICENSE for details.',
    'Commercial use requires permission\nNotice retention is optional.',
    'Commercial use requires permission\nNotice retention applies to source copies.',
  ]) {
    await enterFreshLicenseText(page, requireLicenseText('MIT') + '\n\n' + tail)
    await expect(results).toContainText('restrictive license text')
    await expect(results.locator('article')).toHaveCount(0)
    await expect(results.locator('[data-copy]')).toHaveCount(0)
  }
  for (const tail of [
    'No\nredistribution\nrestrictions apply.',
    'Commercial use\nrequires permission\nnotice that must remain intact.',
  ]) {
    await enterFreshLicenseText(
      page,
      'SPDX-License-Identifier: MIT\n\n' +
        requireLicenseText('MIT') +
        '\n\n' +
        tail,
    )
    await expect(results.getByText('Exact', { exact: true })).toBeVisible()
    await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
  }
  await enterFreshLicenseText(
    page,
    'SPDX-License-Identifier: MIT\n\n' +
      requireLicenseText('Apache-2.0') +
      '\n\nThe library is proprietary (\nbundled dependency).',
  )
  await expect(results.getByText('Exact', { exact: true })).toBeVisible()
  await expect(results.locator('[data-copy="Apache-2.0"]')).toBeEnabled()
})

test('preserves sentence boundaries after consecutive license bodies', async ({
  page,
}) => {
  const results = page.locator('#results')
  const mit = requireLicenseText('MIT')
  for (const [lastBody, tail] of [
    [mit, 'Commercial use requires permission.\nNotice retention.'],
    [requireLicenseText('ISC'), 'No redistribution.\nRestrictions apply.'],
  ]) {
    await enterFreshLicenseText(
      page,
      ['SPDX-License-Identifier: MIT', mit, lastBody, tail].join('\n\n'),
    )
    await expect(results).toContainText('restrictive license text')
    await expect(results.locator('article')).toHaveCount(0)
    await expect(results.locator('[data-copy]')).toHaveCount(0)
  }
  await enterFreshLicenseText(
    page,
    [
      'SPDX-License-Identifier: MIT',
      mit,
      mit,
      'Commercial use\nrequires permission\nnotice retention.',
    ].join('\n\n'),
  )
  await expect(results.getByText('Exact', { exact: true })).toBeVisible()
  await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
})

test('preserves original clauses around third-party full bodies', async ({
  page,
}) => {
  const results = page.locator('#results')
  const mit = requireLicenseText('MIT')
  for (const tail of [
    'Commercial use requires permission.\nNotice retention.',
    'Commercial use\nrequires prior\nwritten consent.',
  ]) {
    await enterFreshLicenseText(
      page,
      [
        'SPDX-License-Identifier: MIT',
        mit,
        tail,
        'Third-party notices:',
        mit,
      ].join('\n\n'),
    )
    await expect(results).toContainText('restrictive license text')
    await expect(results.locator('article')).toHaveCount(0)
    await expect(results.locator('[data-copy]')).toHaveCount(0)
  }
  await enterFreshLicenseText(
    page,
    [
      'SPDX-License-Identifier: MIT',
      mit,
      'Commercial use requires permission',
      'Third-party notices:',
      mit,
      'License notice',
      'retention.',
    ].join('\n\n'),
  )
  await expect(results).toContainText('restrictive license text')
  await expect(results.locator('article')).toHaveCount(0)
  await expect(results.locator('[data-copy]')).toHaveCount(0)
  await enterFreshLicenseText(
    page,
    [
      'SPDX-License-Identifier: MIT',
      mit,
      'Commercial use\nrequires permission\nnotice retention.',
      'Third-party notices:',
      mit,
    ].join('\n\n'),
  )
  await expect(results.getByText('Exact', { exact: true })).toBeVisible()
  await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
})

test('retains restrictions inside comment wrappers and after inline code', async ({
  page,
}) => {
  const results = page.locator('#results')
  for (const input of [
    '/* SPDX-License-Identifier: MIT; internal use only */',
    '<!-- SPDX-License-Identifier: MIT; internal use only -->',
    '/* MIT License */ const x = 1; // No commercial use.',
    '/* MIT License */ function f() { /* This project is not licensed under MIT */ }',
    '/* MIT License */ const x = `${ /* This project is not licensed under MIT */ 1 }`;',
  ]) {
    await enterFreshLicenseText(page, input)
    await expect(results).toContainText(/Unknown|restrictive/)
    await expect(results.locator('article')).toHaveCount(0)
    await expect(results.locator('[data-copy]')).toHaveCount(0)
  }

  await enterFreshLicenseText(
    page,
    '/* MIT License */ const x = 1; // ordinary application comment',
  )
  await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()

  await enterFreshLicenseText(
    page,
    '/* MIT License */ const x = `${ "/* This project is not licensed under MIT */" }`;',
  )
  await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
})

test('keeps restrictive project tails beyond named-header lookahead', async ({
  page,
}) => {
  const header =
    'Licensed under the MIT License. ' +
    'See the documentation for details. '.repeat(50)
  const results = page.locator('#results')
  for (const tail of [
    'This project is proprietary.',
    'This project is restricted to internal use.',
    'Redistribution is prohibited.',
  ]) {
    await enterFreshLicenseText(page, header + tail)
    await expect(results).toContainText(/Unknown|restrictive/)
    await expect(results.locator('article')).toHaveCount(0)
    await expect(results.locator('[data-copy]')).toHaveCount(0)
  }

  await enterFreshLicenseText(
    page,
    header + 'The bundled library is proprietary.',
  )
  await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()

  const historical =
    'Previously, this project was proprietary. This project is licensed under MIT. ' +
    'See the documentation for details. '.repeat(50)
  await enterFreshLicenseText(page, historical)
  await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()

  await enterFreshLicenseText(
    page,
    historical + 'This project is restricted to internal use.',
  )
  await expect(results.locator('article')).toHaveCount(0)
  await expect(results.locator('[data-copy]')).toHaveCount(0)
})

test('keeps source literals separate from real SPDX grants', async ({
  page,
}) => {
  const results = page.locator('#results')
  const literal = 'const value = `\n// SPDX-License-Identifier: Apache-2.0\n`;'
  await enterFreshLicenseText(page, literal)
  await expect(results).toContainText('Unknown')
  await expect(results.locator('article')).toHaveCount(0)
  await expect(results.locator('[data-copy]')).toHaveCount(0)

  for (const input of [
    '/* SPDX-License-Identifier: MIT */\n' + literal,
    literal + '\n/* SPDX-License-Identifier: MIT */',
    '/* SPDX-License-Identifier: MIT */ const text = "This project is not licensed under MIT";',
    '/* SPDX-License-Identifier: MIT */\n \t\nconst text = "// This project is not licensed under MIT";',
  ]) {
    await enterFreshLicenseText(page, input)
    await expect(results.getByText('Exact', { exact: true })).toBeVisible()
    await expect(results.locator('article')).toHaveCount(1)
    await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
    await expect(results.locator('[data-copy="Apache-2.0"]')).toHaveCount(0)
  }

  await enterFreshLicenseText(
    page,
    '/* SPDX-License-Identifier: MIT */\n' +
      literal +
      '\n/* This project is not licensed under MIT */',
  )
  await expect(results).toContainText('restrictive license text')
  await expect(results.locator('article')).toHaveCount(0)
  await expect(results.locator('[data-copy]')).toHaveCount(0)
})

test('preserves multiline interpolation comments and blank-line source context', async ({
  page,
}) => {
  const results = page.locator('#results')
  for (const code of [
    'const value = `\n${ /* This project is not licensed under MIT */ 1 }\n`;',
    'const value = `head\n${ 1 // This project is not licensed under MIT\n}\ntail`;',
  ]) {
    await enterFreshLicenseText(page, '/* MIT License */ ' + code)
    await expect(results).toContainText('Unknown')
    await expect(results.locator('article')).toHaveCount(0)
    await expect(results.locator('[data-copy]')).toHaveCount(0)
  }
  for (const code of [
    'const value = `\n/* This project is not licensed under MIT */\n`;',
    'const value = `outer\n${`inner ${ "/* This project is not licensed under MIT */" }`}\n`;',
    '\n\nconst text = "This project is not licensed under MIT";',
  ]) {
    await enterFreshLicenseText(page, '/* MIT License */ ' + code)
    await expect(results.getByText('Likely', { exact: true })).toBeVisible()
    await expect(results.locator('article')).toHaveCount(1)
    await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
  }
})

test('distinguishes mandatory and optional commercial license purchases', async ({
  page,
}) => {
  const results = page.locator('#results')
  await enterFreshLicenseText(
    page,
    'SPDX-License-Identifier: MIT\nYou must purchase a commercial license to use this project.',
  )
  await expect(results).toContainText('restrictive license text')
  await expect(results.locator('article')).toHaveCount(0)
  await expect(results.locator('[data-copy]')).toHaveCount(0)

  await enterFreshLicenseText(
    page,
    'SPDX-License-Identifier: MIT\nYou may purchase a commercial license to use this project.',
  )
  await expect(results.getByText('Exact', { exact: true })).toBeVisible()
  await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
})

test('keeps source statement boundaries and quoted restrictions authoritative', async ({
  page,
}) => {
  const results = page.locator('#results')
  for (const input of [
    'const a = 1; f(); const value = `\nSPDX-License-Identifier: MIT\n`;',
    '/* SPDX-License-Identifier: MIT */ function f() {} This project is not licensed under "MIT".',
    '/* MIT License */ obj.x = 1 # "This project is not licensed under MIT"',
    '/* MIT License */ obj.x = 1 -- "This project is not licensed under MIT"',
    '/* SPDX-License-Identifier: MIT */\r// note\rif (ok) /"/; /* This project is not licensed under MIT */\rconst s = "";',
  ]) {
    await enterFreshLicenseText(page, input)
    await expect(results).toContainText(/Unknown|restrictive/)
    await expect(results.locator('article')).toHaveCount(0)
    await expect(results.locator('[data-copy]')).toHaveCount(0)
  }
  await enterFreshLicenseText(
    page,
    '/* SPDX-License-Identifier: MIT */ const a = 1; f(); const value = `\nSPDX-License-Identifier: Apache-2.0\n`;',
  )
  await expect(results.getByText('Exact', { exact: true })).toBeVisible()
  await expect(results.locator('article')).toHaveCount(1)
  await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
})

test('validates copyright fields before trusting an SPDX body', async ({
  page,
}) => {
  const body = requireReplace(
    requireLicenseText('MIT'),
    '<year> <copyright holders>',
    '2026 Example Corporation',
  )
  const results = page.locator('#results')
  await enterFreshLicenseText(page, `SPDX-License-Identifier: MIT\n\n${body}`)
  await expect(results.getByText('Exact', { exact: true })).toBeVisible()
  await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()

  const injected = requireReplace(
    body,
    'Example Corporation',
    'Example Corporation\nNo redistribution.',
  )
  for (const input of [
    `SPDX-License-Identifier: MIT\n\n${injected}`,
    [requireLicenseText('MIT'), injected, requireLicenseText('ISC')].join(
      '\n\n',
    ),
    'SPDX-License-Identifier: BSD-3-Clause\n\n' +
      requireReplace(
        requireLicenseText('BSD-3-Clause'),
        '<owner>',
        'Example Corporation No redistribution',
      ),
  ]) {
    await enterFreshLicenseText(page, input)
    await expect(results).toContainText(/Unknown|restrictive/)
    await expect(results.locator('article')).toHaveCount(0)
    await expect(results.locator('[data-copy]')).toHaveCount(0)
  }
})

test('accepts filled copyright fields without hiding injected license denials', async ({
  page,
}) => {
  const body = requireReplace(
    requireReplace(requireLicenseText('Apache-2.0'), '[yyyy]', '2026'),
    '[name of copyright owner]',
    'Example Corporation',
  )
  await enterFreshLicenseText(page, `License: Apache-2.0\n\n${body}`)
  const results = page.locator('#results')
  const card = results.locator('article')
  await expect(card).toHaveCount(1)
  await expect(card.getByText('Apache-2.0', { exact: true })).toBeVisible()
  await expect(card.getByText('Text similarity (F1)')).toBeVisible()
  await expect(card.getByText('Diff summary')).toBeVisible()
  await expect(card.getByText('Manual review', { exact: true })).toHaveCount(0)
  await expect(card.locator('[data-copy="Apache-2.0"]')).toBeEnabled()

  const injected = requireReplace(
    body,
    'Example Corporation',
    'Example Corporation This project is not licensed under Apache-2.0',
  )
  await enterFreshLicenseText(page, `License: Apache-2.0\n\n${injected}`)
  await expect(results).toContainText(/conflicts|Unknown/)
  await expect(results.locator('article')).toHaveCount(0)
  await expect(results.locator('[data-copy]')).toHaveCount(0)
})

test('keeps all three complete license bodies in either input order', async ({
  page,
}) => {
  const licenseIds = ['MIT', 'ISC', 'BSD-3-Clause']
  for (const order of [licenseIds, [...licenseIds].reverse()]) {
    await enterFreshLicenseText(
      page,
      order.map(requireLicenseText).join('\n\n'),
    )
    const results = page.locator('#results')
    for (const licenseId of licenseIds) {
      const card = results
        .locator('article')
        .filter({ has: page.getByText(licenseId, { exact: true }) })
      await expect(card).toHaveCount(1)
      await expect(card.getByText('Text similarity (F1)')).toBeVisible()
      await expect(card.locator(`[data-copy="${licenseId}"]`)).toBeEnabled()
    }
    await expect(results).not.toContainText(/Unknown|restrictive/i)
  }
})

test('uses explicit GNU grant wording for canonical body results', async ({
  page,
}) => {
  for (const { notice, licenseId, counterpartId, suffix } of [
    {
      notice: 'GNU General Public License version 3 or later',
      licenseId: 'GPL-3.0-or-later',
      counterpartId: 'GPL-3.0-only',
      suffix: false,
    },
    {
      notice: 'GNU General Public License version 2 only',
      licenseId: 'GPL-2.0-only',
      counterpartId: 'GPL-2.0-or-later',
      suffix: false,
    },
    {
      notice: 'This project is licensed under GPL-3.0-or-later.',
      licenseId: 'GPL-3.0-or-later',
      counterpartId: 'GPL-3.0-only',
      suffix: true,
    },
    {
      notice: 'GNU General Public License version 2 only',
      licenseId: 'GPL-2.0-only',
      counterpartId: 'GPL-2.0-or-later',
      suffix: true,
    },
  ]) {
    await enterFreshLicenseText(
      page,
      (suffix
        ? [requireLicenseText(licenseId), notice]
        : [notice, requireLicenseText(licenseId)]
      ).join('\n\n'),
    )
    const results = page.locator('#results')
    const card = results.locator('article').first()
    await expect(card.getByText(licenseId, { exact: true })).toBeVisible()
    await expect(
      card.getByText('full-license-text', { exact: true }),
    ).toBeVisible()
    await expect(card.getByText('Text similarity (F1)')).toBeVisible()
    await expect(card.getByText('Diff summary')).toBeVisible()
    await expect(card.getByText('Possible', { exact: true })).toHaveCount(0)
    await expect(card.getByText('Manual review', { exact: true })).toHaveCount(
      0,
    )
    const counterpart = results.locator('article').filter({
      has: page.getByText(counterpartId, { exact: true }),
    })
    if ((await counterpart.count()) > 0) {
      await expect(
        counterpart.getByText('Possible', { exact: true }),
      ).toBeVisible()
      await expect(
        counterpart.getByText('Manual review', { exact: true }),
      ).toBeVisible()
    }
    await expect(results).not.toContainText(/conflict|restrictive/i)
    await expect(card.locator(`[data-copy="${licenseId}"]`)).toBeEnabled()
  }
})

test('keeps opposing GNU project grants visibly under review', async ({
  page,
}) => {
  const body = requireLicenseText('GPL-2.0-only')
  const conflicting = `This project is licensed under GPL-2.0-only.\n\n${body}\n\nThis project is licensed under GPL-2.0-or-later.`
  const results = page.locator('#results')
  for (const input of [
    conflicting,
    `This project is licensed under GPL-2.0-only, but this project is licensed under GPL-2.0-or-later.\n\n${body}`,
    `This project is licensed under GPL-2.0-only and GPL-2.0-or-later.\n\n${body}`,
    `This project is licensed under GPL-2.0-only\nand GPL-2.0-or-later.\n\n${body}`,
    `This project is licensed under GPL-2.0-only\nand the GNU General Public\nLicense version 2 or later.\n\n${body}`,
  ]) {
    await enterFreshLicenseText(page, input)
    await expect(results).toContainText('GNU project declarations conflict')
    await expect(results.locator('article')).toHaveCount(2)
    for (const licenseId of ['GPL-2.0-only', 'GPL-2.0-or-later']) {
      const card = results.locator('article').filter({
        has: page.getByText(licenseId, { exact: true }),
      })
      await expect(card.getByText('Possible', { exact: true })).toBeVisible()
      await expect(
        card.getByText('Manual review', { exact: true }),
      ).toBeVisible()
      await expect(card.getByText('Text similarity (F1)')).toBeVisible()
      await expect(card.getByText('Exact', { exact: true })).toHaveCount(0)
    }
  }

  await enterFreshLicenseText(
    page,
    `SPDX-License-Identifier:\n\n${conflicting}`,
  )
  await expect(results).toContainText('Malformed SPDX identifier ignored')
  await expect(results.locator('article')).toHaveCount(2)
  await expect(results.getByText('Possible', { exact: true })).toHaveCount(2)
  await expect(results.getByText('Manual review', { exact: true })).toHaveCount(
    2,
  )
  await expect(results.getByText('Exact', { exact: true })).toHaveCount(0)

  await enterFreshLicenseText(
    page,
    `This project is licensed under GPL-2.0-only.\n\n${body}\n\nThis project is not licensed under GPL-2.0-only.`,
  )
  await expect(results).toContainText('conflicts with a project license denial')
  await expect(results.locator('article')).toHaveCount(0)
  await expect(results.locator('[data-copy]')).toHaveCount(0)

  await enterFreshLicenseText(
    page,
    `This project is licensed under GPL-2.0-or-later.\n\n${body}\n\nThis project is not licensed under MIT\nor GPL-2.0-or-later.`,
  )
  await expect(results).toContainText('conflicts with a project license denial')
  await expect(results.locator('article')).toHaveCount(0)
  await expect(results.locator('[data-copy]')).toHaveCount(0)
})

test('rejects GPL labels backed only by embedded terms in an LGPL body', async ({
  page,
}) => {
  await enterFreshLicenseText(
    page,
    `License: GPL-3.0-only\n\n${requireLicenseText('LGPL-3.0-only')}`,
  )
  const results = page.locator('#results')
  await expect(results).toContainText(
    'conflicts with the detected license text',
  )
  await expect(results.locator('article')).toHaveCount(0)
  await expect(results.locator('[data-copy]')).toHaveCount(0)
})

test('does not let mixed MIT labels override a project denial', async ({
  page,
}) => {
  const labels = 'License: MIT\nLicense: MIT License'
  await enterFreshLicenseText(
    page,
    `${labels}\nThis project is not licensed under MIT.`,
  )
  const results = page.locator('#results')
  await expect(results).toContainText(
    /Unknown|conflicts with restrictive license text/,
  )
  await expect(results.locator('article')).toHaveCount(0)
  await expect(results.locator('[data-copy]')).toHaveCount(0)
  await expect(
    results.getByRole('button', { name: 'Copy SPDX ID', exact: true }),
  ).toHaveCount(0)

  await enterFreshLicenseText(
    page,
    `${labels}\nThird-party notices:\nThis bundled library is not licensed under MIT.`,
  )
  const card = results.locator('article')
  await expect(card).toHaveCount(1)
  await expect(card.getByText('MIT', { exact: true })).toBeVisible()
  await expect(card.getByText('Likely', { exact: true })).toBeVisible()
  await expect(card.locator('[data-copy="MIT"]')).toBeEnabled()

  await enterFreshLicenseText(
    page,
    `${labels}\nThis project is not licensed under Apache-2.0. The bundled library is not licensed under MIT.`,
  )
  await expect(card).toHaveCount(1)
  await expect(card.getByText('MIT', { exact: true })).toBeVisible()
  await expect(card.getByText('Likely', { exact: true })).toBeVisible()
  await expect(card.locator('[data-copy="MIT"]')).toBeEnabled()
})

test('keeps repeated license labels responsive in a worker', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  await page.goto('./')
  const input = 'License: MIT\n'.repeat(1_200)
  expect(input.length).toBeLessThan(longInputFixtureThreshold)
  await page.getByLabel('License text').evaluate((node, text) => {
    const textarea = node as HTMLTextAreaElement
    textarea.value = text
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  }, input)
  await expect(page.locator('#results').getByText('Likely')).toBeVisible({
    timeout: 2_000,
  })
  expect(await workerCreationCount(page)).toBe(1)
  await page.getByRole('button', { name: 'Clear', exact: true }).click()
  await expect(page.getByLabel('License text')).toHaveValue('')
  await expect(page.locator('#results')).toContainText(
    'Paste license text to identify it.',
  )
})

test('removes stale copy controls before debounced input analysis', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const copied: string[] = []
    Object.defineProperty(window, '__copiedSpdxIds', { value: copied })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          copied.push(value)
        },
      },
    })
  })
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') })
  await page.goto('./')
  await checkText(page, 'SPDX-License-Identifier: MIT', 'Exact')
  const results = page.locator('#results')
  await results.locator('[data-copy="MIT"]').click()
  await expect(results.locator('[data-copy="MIT"]')).toHaveText('Copied')
  await page.clock.pauseAt(new Date('2026-01-01T00:10:00Z'))

  await page
    .getByLabel('License text')
    .fill('SPDX-License-Identifier: Apache-2.0')
  await expect(results).toHaveAttribute('aria-busy', 'true')
  await expect(results.locator('[data-copy]')).toHaveCount(0)
  await page.clock.fastForward(inputDebounceMs - 1)
  await expect(results).toHaveAttribute('aria-busy', 'true')
  await expect(results.locator('[data-copy]')).toHaveCount(0)
  await page.clock.fastForward(1)

  const currentCopy = results.locator('[data-copy="Apache-2.0"]')
  await expect(currentCopy).toBeEnabled()
  await currentCopy.click()
  await expect(currentCopy).toHaveText('Copied')
  expect(
    await page.evaluate(
      () => (window as Window & { __copiedSpdxIds?: string[] }).__copiedSpdxIds,
    ),
  ).toEqual(['MIT', 'Apache-2.0'])
})

for (const outcome of ['resolve', 'reject'] as const) {
  test(`does not restore stale copy controls when an older write ${outcome}s`, async ({
    page,
  }) => {
    await page.addInitScript((result: 'resolve' | 'reject') => {
      const copied: string[] = []
      const testWindow = window as Window & {
        finishClipboardWrite?: () => void
      }
      Object.defineProperty(window, '__copiedSpdxIds', { value: copied })
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: (value: string) => {
            copied.push(value)
            if (copied.length > 1) return Promise.resolve()
            return new Promise<void>((resolve, reject) => {
              testWindow.finishClipboardWrite = () => {
                if (result === 'resolve') resolve()
                else reject(new Error('Earlier clipboard write failed.'))
              }
            })
          },
        },
      })
    }, outcome)
    await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') })
    await page.goto('./')
    await checkText(page, 'SPDX-License-Identifier: MIT', 'Exact')
    const results = page.locator('#results')
    await results.locator('[data-copy="MIT"]').click()
    await expect(results.locator('[data-copy="MIT"]')).toBeDisabled()
    await page.clock.pauseAt(new Date('2026-01-01T00:10:00Z'))

    await page
      .getByLabel('License text')
      .fill('SPDX-License-Identifier: Apache-2.0')
    await page.evaluate(() => {
      const finish = (window as Window & { finishClipboardWrite?: () => void })
        .finishClipboardWrite
      if (!finish) throw new Error('Missing pending clipboard write')
      finish()
    })
    await expect(results).toHaveAttribute('aria-busy', 'true')
    await expect(results.locator('[data-copy]')).toHaveCount(0)
    await page.clock.fastForward(inputDebounceMs)

    const currentCopy = results.locator('[data-copy="Apache-2.0"]')
    await expect(currentCopy).toBeEnabled()
    await currentCopy.click()
    await expect(currentCopy).toHaveText('Copied')
    expect(
      await page.evaluate(
        () =>
          (window as Window & { __copiedSpdxIds?: string[] }).__copiedSpdxIds,
      ),
    ).toEqual(['MIT', 'Apache-2.0'])
    await expect(errorBanner(page)).toBeHidden()
  })
}

test('clears a clipboard error after a successful retry', async ({ page }) => {
  await page.addInitScript(() => {
    let attempts = 0
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async () => {
          attempts += 1
          if (attempts === 1) throw new Error('Mock clipboard failure.')
        },
      },
    })
  })
  await page.goto('./')
  await checkText(page, 'SPDX-License-Identifier: MIT', 'Exact')
  const copyButton = page.locator('[data-copy="MIT"]')

  await copyButton.click()
  await expect(errorBanner(page)).toHaveText('Mock clipboard failure.')

  await copyButton.click()
  await expect(copyButton).toHaveText('Copied')
  await expect(errorBanner(page)).toBeHidden()
})

test('keeps a newer input error after a pending copy succeeds', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: () =>
          new Promise<void>((resolve) => {
            const testWindow = window as Window & {
              resolveClipboardWrite?: () => void
            }
            testWindow.resolveClipboardWrite = resolve
          }),
      },
    })
  })
  await page.goto('./')
  await checkText(page, 'SPDX-License-Identifier: MIT', 'Exact')
  const copyButton = page.locator('[data-copy="MIT"]')

  await copyButton.click()
  await dispatchNativePaste(page, '界'.repeat(400_000))
  await expect(errorBanner(page)).toHaveText(pasteTooLargeError)
  const resolvedClipboardWrite = await page.evaluate(() => {
    const testWindow = window as Window & {
      resolveClipboardWrite?: () => void
    }
    const resolve = testWindow.resolveClipboardWrite
    resolve?.()
    return Boolean(resolve)
  })

  expect(resolvedClipboardWrite).toBe(true)
  await expect(errorBanner(page)).toHaveText(pasteTooLargeError)
})

test('keeps a newer input error after a pending copy fails', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: () =>
          new Promise<void>((_resolve, reject) => {
            const testWindow = window as Window & {
              rejectClipboardWrite?: (reason?: unknown) => void
            }
            testWindow.rejectClipboardWrite = reject
          }),
      },
    })
  })
  await page.goto('./')
  await checkText(page, 'SPDX-License-Identifier: MIT', 'Exact')
  const copyButton = page.locator('[data-copy="MIT"]')

  await copyButton.click()
  await dispatchNativePaste(page, '界'.repeat(400_000))
  await expect(errorBanner(page)).toHaveText(pasteTooLargeError)
  const rejectedClipboardWrite = await page.evaluate(() => {
    const testWindow = window as Window & {
      rejectClipboardWrite?: (reason?: unknown) => void
    }
    const reject = testWindow.rejectClipboardWrite
    reject?.(new Error('Stale clipboard failure.'))
    return Boolean(reject)
  })

  expect(rejectedClipboardWrite).toBe(true)
  await expect(errorBanner(page)).toHaveText(pasteTooLargeError)
})

test('does not defer clipboard writes beyond their click activation', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const testWindow = window as Window & {
      clipboardText?: string
      pendingClipboardWrites?: Array<{
        value: string
        reject: (reason?: unknown) => void
        resolve: () => void
      }>
    }
    testWindow.pendingClipboardWrites = []
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (value: string) =>
          new Promise<void>((resolve, reject) => {
            testWindow.pendingClipboardWrites?.push({
              value,
              reject,
              resolve: () => {
                testWindow.clipboardText = value
                resolve()
              },
            })
          }),
      },
    })
  })
  await page.goto('./')
  await checkText(page, 'SPDX-License-Identifier: MIT', 'Exact')
  const copyButton = page.locator('[data-copy="MIT"]')

  await copyButton.click()
  await expect(copyButton).toBeDisabled()
  await checkText(page, 'SPDX-License-Identifier: Apache-2.0', 'Exact')
  const latestCopyButton = page.locator('[data-copy="Apache-2.0"]')
  await expect(latestCopyButton).toBeDisabled()
  const firstState = await page.evaluate(() => {
    const testWindow = window as Window & {
      pendingClipboardWrites?: Array<{
        value: string
        resolve: () => void
      }>
    }
    const write = testWindow.pendingClipboardWrites?.[0]
    write?.resolve()
    return {
      count: testWindow.pendingClipboardWrites?.length,
      value: write?.value,
    }
  })
  expect(firstState).toEqual({ count: 1, value: 'MIT' })
  await expect(latestCopyButton).toBeEnabled()

  await latestCopyButton.click()
  const latestState = await page.evaluate(() => {
    const testWindow = window as Window & {
      clipboardText?: string
      pendingClipboardWrites?: Array<{
        value: string
        resolve: () => void
      }>
    }
    const write = testWindow.pendingClipboardWrites?.[1]
    write?.resolve()
    return {
      clipboardText: testWindow.clipboardText,
      count: testWindow.pendingClipboardWrites?.length,
      value: write?.value,
    }
  })

  expect(latestState.count).toBe(2)
  expect(latestState.value).toBe('Apache-2.0')
  await expect(latestCopyButton).toHaveText('Copied')
  await expect(errorBanner(page)).toBeHidden()
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as Window & { clipboardText?: string }).clipboardText,
      ),
    )
    .toBe('Apache-2.0')
})

test('restores keyboard focus after an async copy', async ({ page }) => {
  await page.addInitScript(() => {
    const testWindow = window as Window & {
      resolveClipboardWrite?: () => void
    }
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: () =>
          new Promise<void>((resolve) => {
            testWindow.resolveClipboardWrite = resolve
          }),
      },
    })
  })
  await page.goto('./')
  await checkText(page, 'SPDX-License-Identifier: MIT', 'Exact')
  const copyButton = page.locator('[data-copy="MIT"]')

  await copyButton.focus()
  await copyButton.press('Enter')
  await expect(copyButton).toBeDisabled()
  await page.evaluate(() => {
    ;(
      window as Window & { resolveClipboardWrite?: () => void }
    ).resolveClipboardWrite?.()
  })

  await expect(copyButton).toBeEnabled()
  await expect(copyButton).toBeFocused()
})

test('does not restore copy focus after pointer activation', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const testWindow = window as Window & {
      resolveClipboardWrite?: () => void
    }
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: () =>
          new Promise<void>((resolve) => {
            testWindow.resolveClipboardWrite = resolve
          }),
      },
    })
  })
  await page.goto('./')
  await checkText(page, 'SPDX-License-Identifier: MIT', 'Exact')
  const copyButton = page.locator('[data-copy="MIT"]')

  await copyButton.click()
  await expect(copyButton).toBeDisabled()
  await page.evaluate(() => {
    ;(
      window as Window & { resolveClipboardWrite?: () => void }
    ).resolveClipboardWrite?.()
  })

  await expect(copyButton).toBeEnabled()
  await expect(copyButton).not.toBeFocused()
})

test('does not restore copy focus after later user interaction', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const testWindow = window as Window & {
      resolveClipboardWrite?: () => void
    }
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: () =>
          new Promise<void>((resolve) => {
            testWindow.resolveClipboardWrite = resolve
          }),
      },
    })
  })
  await page.goto('./')
  await checkText(page, 'SPDX-License-Identifier: MIT', 'Exact')
  const copyButton = page.locator('[data-copy="MIT"]')

  await copyButton.focus()
  await copyButton.press('Enter')
  await expect(copyButton).toBeDisabled()
  await page.getByRole('heading', { level: 1 }).click()
  await page.evaluate(() => {
    ;(
      window as Window & { resolveClipboardWrite?: () => void }
    ).resolveClipboardWrite?.()
  })

  await expect(copyButton).toBeEnabled()
  await expect(copyButton).not.toBeFocused()
})

test('restores the copy label when a later copy fails', async ({ page }) => {
  await page.addInitScript(() => {
    const testWindow = window as Window & {
      pendingClipboardWrites?: Array<{
        reject: (reason?: unknown) => void
        resolve: () => void
      }>
    }
    testWindow.pendingClipboardWrites = []
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: () =>
          new Promise<void>((resolve, reject) => {
            testWindow.pendingClipboardWrites?.push({ reject, resolve })
          }),
      },
    })
  })
  await page.goto('./')
  await checkText(page, 'SPDX-License-Identifier: MIT', 'Exact')
  const copyButton = page.locator('[data-copy="MIT"]')
  const originalLabel = await copyButton.textContent()

  await copyButton.click()
  await page.waitForFunction(() => {
    const testWindow = window as Window & { pendingClipboardWrites?: unknown[] }
    return testWindow.pendingClipboardWrites?.length === 1
  })
  await page.evaluate(() => {
    const testWindow = window as Window & {
      pendingClipboardWrites?: Array<{ resolve: () => void }>
    }
    testWindow.pendingClipboardWrites?.[0]?.resolve()
  })
  await expect(copyButton).toHaveText('Copied')

  await copyButton.click()
  await page.waitForFunction(() => {
    const testWindow = window as Window & { pendingClipboardWrites?: unknown[] }
    return testWindow.pendingClipboardWrites?.length === 2
  })
  await page.evaluate(() => {
    const testWindow = window as Window & {
      pendingClipboardWrites?: Array<{
        reject: (reason?: unknown) => void
      }>
    }
    testWindow.pendingClipboardWrites?.[1]?.reject(
      new Error('Latest clipboard failure.'),
    )
  })

  await expect(copyButton).toHaveText(originalLabel || 'Copy SPDX ID')
  await expect(errorBanner(page)).toHaveText('Latest clipboard failure.')
})

test('shows GNU family conflicts without offering a single SPDX ID', async ({
  page,
}) => {
  const gpl = requireLicenseText('GPL-3.0-only')
  const agpl = requireLicenseText('AGPL-3.0-only')
  const hybrid = requireReplace(
    gpl,
    licenseSection(
      gpl,
      '13. Use with the GNU Affero General Public License.',
      '14. Revised Versions of this License.',
    ),
    licenseSection(
      agpl,
      '13. Remote Network Interaction; Use with the GNU General Public License.',
      '14. Revised Versions of this License.',
    ),
  )
  let agplIdentity = requireReplace(
    requireReplace(
      hybrid,
      /GNU GENERAL PUBLIC LICENSE/g,
      'GNU AFFERO GENERAL PUBLIC LICENSE',
    ),
    '“This License” refers to version 3 of the GNU General Public License.',
    '“This License” refers to version 3 of the GNU Affero General Public License.',
  )
  const section14 = agplIdentity.indexOf(
    '14. Revised Versions of this License.',
  )
  if (section14 < 0) throw new Error('Missing GPL identity boundary')
  agplIdentity =
    agplIdentity.slice(0, section14) +
    requireReplace(
      agplIdentity.slice(section14),
      /GNU General Public License/g,
      'GNU Affero General Public License',
    )

  await page.goto('./')
  await page.getByLabel('License text').fill(hybrid)
  const results = page.locator('#results')
  await expect(results).toContainText('Manual review required')
  await expect(results).toContainText(
    'the input is not a standard text for either license',
  )
  for (const licenseId of [
    'GPL-3.0-only',
    'GPL-3.0-or-later',
    'AGPL-3.0-only',
    'AGPL-3.0-or-later',
  ]) {
    await expect(results.getByText(licenseId, { exact: true })).toBeVisible()
  }
  await expect(
    results.getByRole('button', { name: 'Copy SPDX ID' }),
  ).toHaveCount(4)
  for (const button of await results
    .getByRole('button', { name: 'Copy SPDX ID' })
    .all()) {
    await expect(button).toBeDisabled()
  }
  const blockedCopyButton = results
    .getByRole('button', { name: 'Copy SPDX ID' })
    .first()
  await expect(blockedCopyButton).toHaveAttribute('aria-disabled', 'true')
  await expect(blockedCopyButton).toHaveAttribute(
    'aria-describedby',
    /copy-unavailable-/,
  )
  await blockedCopyButton.focus()
  await expect(blockedCopyButton).toBeFocused()

  const firstDiff = results.getByText('Diff summary').first()
  await firstDiff.click()
  await expect(results.locator('ins').first()).toBeVisible()
  await expect(results.locator('del').first()).toBeVisible()

  const fourthCard = results.locator('article').nth(3)
  await fourthCard.getByText('Diff summary').click()
  await expect(fourthCard.locator('ins').first()).toBeVisible()
  await expect(fourthCard.locator('del').first()).toBeVisible()

  await page.getByLabel('License text').fill(agplIdentity)
  await expect(results).toContainText('GNU license identity detected')
  await expect(results).toContainText('Document identity: AGPL-3.0')
  await expect(results).toContainText('Closest full license text: GPL-3.0')
  await expect(results.locator('article').first()).toContainText(
    'AGPL-3.0-only',
  )
  await expect(
    results.getByRole('button', { name: 'Copy SPDX ID' }).first(),
  ).toBeEnabled()
  const closestGplCard = results
    .locator('article')
    .filter({ has: page.getByText('GPL-3.0-only', { exact: true }) })
    .first()
  await expect(
    closestGplCard.getByRole('button', { name: 'Copy SPDX ID' }),
  ).toBeDisabled()
  await expect(closestGplCard).toContainText(
    'Unavailable because the formal terms identify AGPL-3.0.',
  )

  await page
    .getByLabel('License text')
    .fill(
      requireReplace(
        gpl,
        'GNU GENERAL PUBLIC LICENSE',
        'GNU AFFERO GENERAL PUBLIC LICENSE',
      ),
    )
  await expect(results).toContainText('Manual review required')
  await expect(results).toContainText(
    'Majority identity anchors: GPL-3.0 (Section 0, Section 14)',
  )
  await expect(results).toContainText(
    'conflicting GPL-3.0 and AGPL-3.0 identity evidence',
  )
  const copyButtons = results.getByRole('button', { name: 'Copy SPDX ID' })
  await expect(copyButtons).toHaveCount(4)
  for (const button of await copyButtons.all()) {
    await expect(button).toBeDisabled()
  }

  await page
    .getByLabel('License text')
    .fill(
      requireReplace(
        requireReplace(
          gpl,
          'GNU GENERAL PUBLIC LICENSE',
          'GNU AFFERO GENERAL PUBLIC LICENSE',
        ),
        /The Free Software Foundation may publish revised and\/or new versions of the GNU General Public License/g,
        'The Free Software Foundation may publish revised versions of this License',
      ),
    )
  await expect(results).toContainText('GPL-3.0 identity evidence: Section 0')
  await expect(results).toContainText('AGPL-3.0 identity evidence: Title')
  await expect(results).not.toContainText('Majority identity anchors')
  await expect(copyButtons).toHaveCount(4)
  for (const button of await copyButtons.all()) {
    await expect(button).toBeDisabled()
  }

  await page
    .getByLabel('License text')
    .fill(
      requireReplace(
        requireReplace(
          requireReplace(
            gpl,
            'GNU GENERAL PUBLIC LICENSE',
            'GNU AFFERO GENERAL PUBLIC LICENSE',
          ),
          '“This License” refers to version 3 of the GNU General Public License.',
          '“This License” refers to version 3 of this License.',
        ),
        /The Free Software Foundation may publish revised and\/or new versions of the GNU General Public License/g,
        'The Free Software Foundation may publish revised versions of this License',
      ),
    )
  await expect(results).toContainText('GPL-3.0 identity evidence: None')
  await expect(results).toContainText('AGPL-3.0 identity evidence: Title')
  await expect(results).toContainText(
    'One identity anchor names AGPL-3.0, but the formal terms are closest to GPL-3.0',
  )
  await expect(copyButtons).toHaveCount(4)
  for (const button of await copyButtons.all()) {
    await expect(button).toBeDisabled()
  }

  await page.getByLabel('License text').fill(gpl)
  await expect(
    results.locator('article').first().getByText('GPL-3.0-only', {
      exact: true,
    }),
  ).toBeVisible()
  await expect(results).not.toContainText('Manual review required')
  await expect(results).not.toContainText('Document identity')
  await expect(
    results.getByRole('button', { name: 'Copy SPDX ID' }).first(),
  ).toBeEnabled()
})

test('keeps GNU body identity conflicts under review across input forms', async ({
  page,
}) => {
  const hybrid = requireReplace(
    requireLicenseText('GPL-3.0-only'),
    'GNU GENERAL PUBLIC LICENSE',
    'GNU AFFERO GENERAL PUBLIC LICENSE',
  )
  const results = page.locator('#results')
  for (const input of [
    'SPDX-License-Identifier: GPL-3.0-only\n\n' + hybrid.replace(/\s+/g, ' '),
    'SPDX-License-Identifier: GPL-3.0-only OR AGPL-3.0-only\n\n' +
      'This project is licensed under GPL-3.0-only.\n\n' +
      hybrid,
    'SPDX-License-Identifier: MIT OR Apache-2.0\n\n' +
      'This project is licensed under GPL-3.0-only.\n\n' +
      hybrid,
  ]) {
    await enterFreshLicenseText(page, input)
    await expect(results.locator('article')).toHaveCount(4)
    await expect(
      results.getByText('Manual review', { exact: true }),
    ).toHaveCount(4)
    await expect(results.getByText('Possible', { exact: true })).toHaveCount(4)
    await expect(results.getByText('Exact', { exact: true })).toHaveCount(0)
    await expect(results.getByText('Text similarity (F1)')).toHaveCount(4)
  }
  await enterFreshLicenseText(page, 'SPDX-License-Identifier: GPL-3.0-only')
  await expect(results.getByText('Exact', { exact: true })).toBeVisible()
  await expect(results.locator('[data-copy="GPL-3.0-only"]')).toBeEnabled()
})

test('keeps partially reflowed embedded GNU terms within their LGPL owner', async ({
  page,
}) => {
  const body = requireReplace(
    requireLicenseText('LGPL-3.0-only'),
    'LICENSE\nVersion 3',
    'LICENSE Version 3',
  )
  const wrappedDate = requireReplace(
    body,
    'Version 3, 29 June 2007',
    'Version 3,\n29 June 2007',
  )
  const results = page.locator('#results')
  for (const input of [body, wrappedDate].flatMap((body) => [
    body,
    requireReplace(
      body,
      'GNU GENERAL PUBLIC LICENSE',
      'GNU AFFERO GENERAL PUBLIC LICENSE',
    ),
  ])) {
    await enterFreshLicenseText(page, input)
    await expect(results.locator('article')).toHaveCount(2)
    for (const licenseId of ['LGPL-3.0-only', 'LGPL-3.0-or-later']) {
      await expect(results.getByText(licenseId, { exact: true })).toBeVisible()
    }
    await expect(results).not.toContainText('GNU license identity conflict')
  }
})

test('keeps reflowed comparison references out of GNU identity warnings', async ({
  page,
}) => {
  const body = requireReplace(
    requireLicenseText('GPL-3.0-only'),
    'Copyright © 2007',
    'For comparison, see GNU Affero General Public License version 3. Copyright © 2007',
  ).replace(/\s+/g, ' ')
  await enterFreshLicenseText(page, body)
  const results = page.locator('#results')
  await expect(results.locator('article')).toHaveCount(2)
  for (const licenseId of ['GPL-3.0-only', 'GPL-3.0-or-later']) {
    await expect(results.getByText(licenseId, { exact: true })).toBeVisible()
  }
  await expect(results.getByText('AGPL-3.0-only', { exact: true })).toHaveCount(
    0,
  )
})

test('rejects ambiguous GNU bodies in compound declarations', async ({
  page,
}) => {
  const body = requireReplace(
    requireLicenseText('GPL-3.0-only'),
    'END OF TERMS AND CONDITIONS',
    '',
  )
  const results = page.locator('#results')
  for (const expression of [
    'MIT OR Apache-2.0',
    'GPL-3.0-only OR AGPL-3.0-only',
    'GPL-3.0-only WITH Classpath-exception-2.0',
  ]) {
    await enterFreshLicenseText(
      page,
      `SPDX-License-Identifier: ${expression}\n\nThis project is licensed under GPL-3.0-only.\n\n${body}`,
    )
    await expect(results).toContainText('ambiguous document boundaries')
    await expect(results.locator('article')).toHaveCount(0)
    await expect(results.locator('[data-copy]')).toHaveCount(0)
  }
})

test('shows unsupported SPDX expressions without exact matches', async ({
  page,
}) => {
  await page.goto('./')
  for (const expression of [
    'MIT OR Apache-2.0',
    'Apache-2.0 WITH LLVM-exception',
  ]) {
    await page
      .getByLabel('License text')
      .fill('SPDX-License-Identifier: ' + expression)
    await expect(page.locator('#results')).toContainText('future parser')
    await expect(page.locator('#results')).toContainText(
      'SPDX expression: ' + expression,
    )
    await expect(page.locator('#results').getByText('Exact')).toHaveCount(0)
  }
})

for (const width of [320, 375, 1280]) {
  test(`wraps long SPDX expressions without clipping at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('./')
    const results = page.locator('#results')
    for (const expression of [
      'LicenseRef-' + 'a'.repeat(128),
      'DocumentRef-' + 'b'.repeat(256) + ':LicenseRef-' + 'a'.repeat(256),
    ]) {
      await page
        .getByLabel('License text')
        .fill('SPDX-License-Identifier: ' + expression)
      const expressionText = 'SPDX expression: ' + expression
      const paragraph = results.getByText(expressionText, { exact: true })
      await expect(paragraph).toBeVisible()
      await expect(paragraph).toHaveText(expressionText)
      await expect(results).not.toHaveAttribute('aria-busy')

      const dimensions = await paragraph.evaluate((node) => {
        const bounds = node.getBoundingClientRect()
        const range = document.createRange()
        range.selectNodeContents(node)
        const textRects = Array.from(range.getClientRects())
        return {
          width: node.clientWidth,
          scrollWidth: node.scrollWidth,
          height: node.clientHeight,
          scrollHeight: node.scrollHeight,
          left: bounds.left,
          right: bounds.right,
          pageWidth: document.documentElement.clientWidth,
          pageScrollWidth: document.documentElement.scrollWidth,
          textFits:
            textRects.length > 0 &&
            textRects.every(
              (rect) =>
                rect.left >= bounds.left - 1 &&
                rect.right <= bounds.right + 1 &&
                rect.top >= bounds.top - 1 &&
                rect.bottom <= bounds.bottom + 1,
            ),
        }
      })
      expect(dimensions.width).toBeGreaterThan(0)
      expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.width)
      expect(dimensions.scrollHeight).toBeLessThanOrEqual(dimensions.height)
      expect(dimensions.left).toBeGreaterThanOrEqual(0)
      expect(dimensions.right).toBeLessThanOrEqual(dimensions.pageWidth)
      expect(dimensions.pageScrollWidth).toBeLessThanOrEqual(
        dimensions.pageWidth,
      )
      expect(dimensions.textFits).toBe(true)
    }
  })
}

test('deduplicates deep SPDX wrappers in a worker', async ({ page }) => {
  await trackWorkerCreations(page)
  await page.goto('./')
  const operand = '('.repeat(30_000) + 'MIT' + ')'.repeat(30_000)
  for (const compound of [false, true]) {
    const expression = compound ? operand + ' OR Apache-2.0' : operand
    const plain = compound ? 'MIT OR Apache-2.0' : 'MIT'
    const input =
      `SPDX-License-Identifier: ${expression}\n` +
      `SPDX-License-Identifier: ${plain}`
    expect(input.length).toBeLessThan(longInputFixtureThreshold)
    // Native editing of this bracket run is slow independently of parsing.
    await page.getByLabel('License text').evaluate((node, text) => {
      const textarea = node as HTMLTextAreaElement
      textarea.value = text
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    }, input)
    await expect(
      page
        .locator('#results')
        .getByText(compound ? 'future parser' : 'Exact')
        .first(),
    ).toBeVisible()
    expect(await workerCreationCount(page)).toBe(1)
    const dimensions = await page.evaluate(() => ({
      width: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }))
    expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.width)
  }
})

test('loads dropped LICENSE file text', async ({ page }) => {
  await page.goto('./')
  const text = requireLicenseText('MIT')
  await dropFile(page, text)
  await expect(page.locator('#results').getByText('MIT').first()).toBeVisible()
})

test('loads dropped UTF-16 LICENSE file text', async ({ page }) => {
  await page.goto('./')
  const text = requireLicenseText('MIT')

  for (const [endian, withBom] of [
    ['le', true],
    ['be', true],
    ['le', false],
    ['be', false],
  ] as const) {
    await page.getByLabel('License text').fill('')
    await expect(page.getByLabel('License text')).toHaveValue('')
    await dropFile(page, utf16Bytes(text, endian, withBom))
    await expect(page.getByLabel('License text')).toHaveValue(text)
    await expect(
      page.locator('#results').getByText('MIT').first(),
    ).toBeVisible()
  }
})

test('rejects dropped binary-looking files', async ({ page }) => {
  await page.goto('./')
  await checkText(page, requireLicenseText('MIT'), 'MIT')

  await dropFile(page, [0, 1, 2, 3, 4, 5, 6, 7], 'application/octet-stream')

  await expect(
    page.getByText(
      'Dropped file does not look like text. Paste license text or drop a text file.',
    ),
  ).toBeVisible()
  await expect(page.locator('#results').getByText('MIT').first()).toBeVisible()
  await expect(page.locator('#results')).not.toContainText(
    'Unable to analyze dropped file.',
  )
})

test('rejects empty dropped files without clearing current input', async ({
  page,
}) => {
  await page.goto('./')
  const mitText = requireLicenseText('MIT')
  await checkText(page, mitText, 'MIT')

  await dropFile(page, '')

  await expect(page.getByText(droppedFileEmptyError)).toBeVisible()
  await expect(page.getByLabel('License text')).toHaveValue(mitText)
  await expect(page.locator('#results').getByText('MIT').first()).toBeVisible()
  await expect(page.locator('#results')).not.toContainText(
    'Unable to analyze dropped file.',
  )
})

test('clears stale invalid state when dropped-file errors follow valid input', async ({
  page,
}) => {
  await page.clock.install()
  await page.goto('./')
  await page.getByLabel('License text').evaluate((node) => {
    const textarea = node as HTMLTextAreaElement
    textarea.value = 'a'.repeat(1_100_000)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await expect(errorBanner(page)).toHaveText(inputTooLargeError)
  await expect(page.getByLabel('License text')).toHaveAttribute(
    'aria-invalid',
    'true',
  )

  await page.getByLabel('License text').evaluate((node) => {
    const textarea = node as HTMLTextAreaElement
    textarea.value = 'SPDX-License-Identifier: MIT'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await dropFile(page, '')

  await expect(errorBanner(page)).toHaveText(droppedFileEmptyError)
  await expect(page.getByLabel('License text')).not.toHaveAttribute(
    'aria-invalid',
  )
  await page.clock.fastForward(inputDebounceMs + 100)
  await expect(errorBanner(page)).toHaveText(droppedFileEmptyError)
  await expect(page.getByLabel('License text')).not.toHaveAttribute(
    'aria-invalid',
  )
})

test('prevents file drops outside the drop zone from navigating away', async ({
  page,
}) => {
  await page.goto('./')
  const defaultPrevented = await page.evaluate(() => {
    const data = new DataTransfer()
    data.items.add(new File(['text'], 'LICENSE', { type: 'text/plain' }))
    const event = new DragEvent('drop', {
      bubbles: true,
      cancelable: true,
      dataTransfer: data,
    })
    return !document.body.dispatchEvent(event)
  })

  expect(defaultPrevented).toBe(true)
  await expect(page.getByLabel('License text')).toBeVisible()
})

test('clears stale results after rejecting an oversized dropped file', async ({
  page,
}) => {
  await page.goto('./')
  await checkText(page, requireLicenseText('MIT'), 'MIT')

  await page.getByTestId('drop-zone').dispatchEvent('drop', {
    dataTransfer: await page.evaluateHandle((byteLength) => {
      const data = new DataTransfer()
      data.items.add(new File(['x'.repeat(byteLength)], 'LICENSE'))
      return data
    }, overOneMiBByteLength),
  })

  await expect(errorBanner(page)).toHaveText(droppedFileTooLargeResult)
  await expect(page.getByLabel('License text')).not.toHaveAttribute(
    'aria-invalid',
  )
  await expect(page.getByLabel('License text')).toHaveAttribute(
    'aria-describedby',
    'license-input-error',
  )
  await expect(page.locator('#results')).toHaveAttribute('aria-live', 'off')
  await expect(page.locator('#results')).toContainText(
    unableToAnalyzeInputResult,
  )
  await expect(page.locator('#results')).not.toContainText(
    droppedFileTooLargeResult,
  )
  await expect(page.locator('#results')).not.toContainText('MIT License')

  await checkText(page, requireLicenseText('ISC'), 'ISC')
  await expect(errorBanner(page)).toHaveCount(0)
  await expect(page.locator('#results')).toHaveAttribute('aria-live', 'polite')
})

test('loads dropped file text within the raw byte limit', async ({ page }) => {
  await page.goto('./')
  const mitText = requireLicenseText('MIT')
  await checkText(page, mitText, 'MIT')

  await dropFile(page, normalizationExpandedText)

  await expect(page.getByText(inputTooLargeError)).toHaveCount(0)
  await expect(page.getByLabel('License text')).toHaveValue(
    normalizationExpandedText,
  )
  await expect(page.locator('#results')).toContainText('Unknown')
  await expect(page.locator('#results')).not.toContainText(
    droppedFileTooLargeResult,
  )
})

test('keeps oversized drop results after a pending input debounce', async ({
  page,
}) => {
  await page.clock.install()
  await page.goto('./')
  await page.getByLabel('License text').fill('SPDX-License-Identifier: MIT')

  await page.getByTestId('drop-zone').dispatchEvent('drop', {
    dataTransfer: await page.evaluateHandle((byteLength) => {
      const data = new DataTransfer()
      data.items.add(new File(['x'.repeat(byteLength)], 'LICENSE'))
      return data
    }, overOneMiBByteLength),
  })

  await expect(errorBanner(page)).toHaveText(droppedFileTooLargeResult)
  await page.clock.fastForward(inputDebounceMs + 100)
  await expect(page.locator('#results')).toContainText(
    unableToAnalyzeInputResult,
  )
  await expect(page.locator('#results')).not.toContainText(
    droppedFileTooLargeResult,
  )
  await expect(page.locator('#results')).not.toContainText('MIT License')
})

test('keeps invalid state when oversized drop follows oversized input', async ({
  page,
}) => {
  await page.goto('./')
  await page.getByLabel('License text').evaluate((node) => {
    const textarea = node as HTMLTextAreaElement
    textarea.value = 'a'.repeat(1_100_000)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await expect(errorBanner(page)).toHaveText(inputTooLargeError)
  await expect(page.getByLabel('License text')).toHaveAttribute(
    'aria-invalid',
    'true',
  )

  await page.getByTestId('drop-zone').dispatchEvent('drop', {
    dataTransfer: await page.evaluateHandle((byteLength) => {
      const data = new DataTransfer()
      data.items.add(new File(['x'.repeat(byteLength)], 'LICENSE'))
      return data
    }, overOneMiBByteLength),
  })

  await expect(errorBanner(page)).toHaveText(droppedFileTooLargeResult)
  await expect(page.getByLabel('License text')).toHaveAttribute(
    'aria-invalid',
    'true',
  )
  await expect(page.locator('#results')).toContainText(
    unableToAnalyzeInputResult,
  )
  await expect(page.locator('#results')).not.toContainText(inputTooLargeError)
  await expect(page.locator('#results')).not.toContainText(
    droppedFileTooLargeResult,
  )
})

test('keeps current results after dropped-file read errors', async ({
  page,
}) => {
  await page.clock.install()
  await page.goto('./')
  await page.getByLabel('License text').fill('SPDX-License-Identifier: MIT')

  await page.getByTestId('drop-zone').dispatchEvent('drop', {
    dataTransfer: await page.evaluateHandle(() => {
      const file = new File(['MIT text'], 'LICENSE', { type: 'text/plain' })
      Object.defineProperty(file, 'arrayBuffer', {
        value: () => Promise.reject(new Error('Read failed')),
      })
      const data = new DataTransfer()
      data.items.add(file)
      return data
    }),
  })

  await expect(page.getByText(unableToReadDroppedFileError)).toBeVisible()
  await page.clock.fastForward(inputDebounceMs + 100)
  await expect(page.getByText(unableToReadDroppedFileError)).toBeVisible()
  await expect(page.locator('#results')).not.toContainText(
    'Unable to analyze dropped file.',
  )
  await expect(page.locator('#results').getByText('MIT License')).toBeVisible()
})

test('normal native paste invalidates pending dropped-file reads', async ({
  page,
}) => {
  await page.goto('./')
  const initialText = 'SPDX-License-Identifier: ISC'
  const droppedText = 'SPDX-License-Identifier: Apache-2.0'
  const pastedText = 'MIT'

  await page.getByLabel('License text').fill(initialText)
  await page.getByTestId('drop-zone').dispatchEvent('drop', {
    dataTransfer: await page.evaluateHandle((text) => {
      const file = new File([''], 'LICENSE', { type: 'text/plain' })
      Object.defineProperty(file, 'arrayBuffer', {
        value: () =>
          new Promise<ArrayBuffer>((resolve) => {
            const testWindow = window as Window & {
              resolveDroppedText?: () => void
            }
            testWindow.resolveDroppedText = () => {
              const bytes = new TextEncoder().encode(text)
              const buffer = new ArrayBuffer(bytes.byteLength)
              new Uint8Array(buffer).set(bytes)
              resolve(buffer)
            }
          }),
      })
      const data = new DataTransfer()
      data.items.add(file)
      return data
    }, droppedText),
  })

  await page.getByLabel('License text').evaluate((node) => {
    const textarea = node as HTMLTextAreaElement
    textarea.selectionStart = textarea.value.length
    textarea.selectionEnd = textarea.value.length
  })
  await dispatchNativePaste(page, pastedText)
  await expect(page.getByLabel('License text')).toHaveValue(
    initialText + pastedText,
  )
  await page.evaluate(() => {
    const testWindow = window as Window & { resolveDroppedText?: () => void }
    testWindow.resolveDroppedText?.()
  })

  await expect(page.getByLabel('License text')).toHaveValue(
    initialText + pastedText,
  )
})

test('unreadable native paste invalidates pending dropped-file reads', async ({
  page,
}) => {
  await page.goto('./')
  const initialText = 'SPDX-License-Identifier: ISC'
  const droppedText = 'SPDX-License-Identifier: Apache-2.0'

  await page.getByLabel('License text').fill(initialText)
  await expect(page.locator('#results').getByText('ISC').first()).toBeVisible()
  await page.getByTestId('drop-zone').dispatchEvent('drop', {
    dataTransfer: await page.evaluateHandle((text) => {
      const file = new File([''], 'LICENSE', { type: 'text/plain' })
      Object.defineProperty(file, 'arrayBuffer', {
        value: () =>
          new Promise<ArrayBuffer>((resolve) => {
            const testWindow = window as Window & {
              resolveDroppedText?: () => void
            }
            testWindow.resolveDroppedText = () => {
              const bytes = new TextEncoder().encode(text)
              const buffer = new ArrayBuffer(bytes.byteLength)
              new Uint8Array(buffer).set(bytes)
              resolve(buffer)
            }
          }),
      })
      const data = new DataTransfer()
      data.items.add(file)
      return data
    }, droppedText),
  })

  const defaultPrevented = await dispatchNativePasteWithoutPlainText(page)

  expect(defaultPrevented).toBe(true)
  await expect(errorBanner(page)).toHaveText(pastePlainTextUnavailableError)
  await expect(page.getByLabel('License text')).toHaveValue(initialText)
  await page.evaluate(() => {
    const testWindow = window as Window & { resolveDroppedText?: () => void }
    testWindow.resolveDroppedText?.()
  })

  await expect(page.getByLabel('License text')).toHaveValue(initialText)
  await expect(errorBanner(page)).toHaveText(pastePlainTextUnavailableError)
  await expect(page.locator('#results')).not.toContainText('Apache-2.0')
})

test('shows color-coded diff summaries for changed full texts', async ({
  page,
}) => {
  await page.goto('./')
  const gplText = requireLicenseText('GPL-3.0-only')
  const text = gplText.replace(
    'freedom to share and change',
    'freedom to share and inspect',
  )
  expect(text).not.toBe(gplText)

  await page.getByLabel('License text').fill(text)
  await expect(page.locator('summary').first()).toBeVisible()
  await page.locator('summary').first().click()
  await expect(page.locator('#results ins').first()).toBeVisible()
  await expect(page.locator('#results del').first()).toBeVisible()
})

test('rejects oversized native paste without clearing current results', async ({
  page,
}) => {
  await page.goto('./')
  const mitText = requireLicenseText('MIT')
  await page.getByLabel('License text').fill(mitText)
  await expect(page.locator('#results').getByText('MIT').first()).toBeVisible()
  // Keep the initial debounced match on real timers before controlling the pending input below.
  await page.clock.install()

  await page.getByLabel('License text').evaluate((node) => {
    node.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const defaultPrevented = await dispatchNativePaste(page, '界'.repeat(400_000))

  expect(defaultPrevented).toBe(true)
  await expect(page.getByText(pasteTooLargeError)).toBeVisible()
  await page.clock.fastForward(inputDebounceMs + 100)
  await expect(page.getByText(pasteTooLargeError)).toBeVisible()
  await expect(page.getByLabel('License text')).toHaveValue(mitText)
  await expect(page.locator('#results').getByText('MIT').first()).toBeVisible()
  await expect(page.locator('#results')).not.toContainText(
    unableToAnalyzeInputResult,
  )
})

test('rejects native paste without readable plain text', async ({ page }) => {
  await page.goto('./')
  const mitText = requireLicenseText('MIT')
  await page.getByLabel('License text').fill(mitText)
  await expect(page.locator('#results').getByText('MIT').first()).toBeVisible()

  const defaultPrevented = await dispatchNativePasteWithoutPlainText(page)

  expect(defaultPrevented).toBe(true)
  await expect(page.getByText(pastePlainTextUnavailableError)).toBeVisible()
  await expect(page.getByLabel('License text')).not.toHaveAttribute(
    'aria-invalid',
  )
  await expect(page.getByLabel('License text')).toHaveValue(mitText)
  await expect(page.locator('#results').getByText('MIT').first()).toBeVisible()
})

test('clears a stale paste error after a valid native paste', async ({
  page,
}) => {
  await page.goto('./')
  await page.getByLabel('License text').fill('SPDX-License-Identifier: MIT')
  await expect(page.locator('#results').getByText('MIT').first()).toBeVisible()
  await dispatchNativePasteWithoutPlainText(page)
  await expect(errorBanner(page)).toHaveText(pastePlainTextUnavailableError)

  const defaultPrevented = await dispatchNativePaste(page, ' note')

  expect(defaultPrevented).toBe(false)
  await expect(errorBanner(page)).toBeHidden()
})

test('keeps invalid state when unreadable paste follows oversized input', async ({
  page,
}) => {
  await page.goto('./')
  await page.getByLabel('License text').evaluate((node) => {
    const textarea = node as HTMLTextAreaElement
    textarea.value = 'a'.repeat(1_100_000)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await expect(errorBanner(page)).toHaveText(inputTooLargeError)

  const defaultPrevented = await dispatchNativePasteWithoutPlainText(page)

  expect(defaultPrevented).toBe(true)
  await expect(errorBanner(page)).toHaveText(pastePlainTextUnavailableError)
  await expect(page.getByLabel('License text')).toHaveAttribute(
    'aria-invalid',
    'true',
  )
  await expect(page.locator('#results')).toContainText(
    unableToAnalyzeInputResult,
  )
  await expect(page.locator('#results')).not.toContainText(inputTooLargeError)
  await expect(page.locator('#results')).not.toContainText(
    pastePlainTextUnavailableError,
  )
})

test('ignores synthetic paste events without clipboard data', async ({
  page,
}) => {
  await page.goto('./')
  const mitText = requireLicenseText('MIT')
  await page.getByLabel('License text').fill(mitText)
  await expect(page.locator('#results').getByText('MIT').first()).toBeVisible()

  const defaultPrevented = await dispatchNativePasteWithoutClipboardData(page)

  expect(defaultPrevented).toBe(false)
  await expect(page.getByText(pastePlainTextUnavailableError)).toHaveCount(0)
  await expect(page.getByLabel('License text')).toHaveValue(mitText)
})

test('accepts native paste within the raw byte limit', async ({ page }) => {
  await page.goto('./')
  const mitText = requireLicenseText('MIT')
  await page.getByLabel('License text').fill(mitText)
  await expect(page.locator('#results').getByText('MIT').first()).toBeVisible()

  const defaultPrevented = await dispatchNativePaste(
    page,
    normalizationExpandedText,
  )

  expect(defaultPrevented).toBe(false)
  await expect(page.getByText(pasteTooLargeError)).toHaveCount(0)
  await expect(page.getByLabel('License text')).toHaveValue(
    mitText + normalizationExpandedText,
  )
  await expect(page.locator('#results').getByText('MIT').first()).toBeVisible()
})

test('checks the normalized textarea byte limit for a CRLF paste over a selection', async ({
  page,
}) => {
  await page.goto('./')
  const input = page.getByLabel('License text')
  await input.evaluate((node) => {
    const textarea = node as HTMLTextAreaElement
    textarea.value = 'PkeepZ'
    textarea.setSelectionRange(1, 5)
  })
  const clipboard = 'a'.repeat(maxInputSize - 6) + '\r\n界'
  expect(await dispatchNativePaste(page, clipboard + 'b')).toBe(true)
  await expect(input).toHaveValue('PkeepZ')
  await expect(errorBanner(page)).toHaveText(pasteTooLargeError)

  expect(await dispatchNativePaste(page, clipboard)).toBe(false)
  await expect(errorBanner(page)).toHaveCount(0)
  expect(
    await input.evaluate((node) => {
      const { value } = node as HTMLTextAreaElement
      return [value[0], value.slice(-3), new Blob([value]).size]
    }),
  ).toEqual(['P', '\n界Z', maxInputSize])
})

test('updates pending input results after rejecting oversized native paste', async ({
  page,
}) => {
  await page.goto('./')
  await page.getByLabel('License text').fill(requireLicenseText('MIT'))
  await expect(page.locator('#results').getByText('MIT').first()).toBeVisible()

  await page.getByLabel('License text').evaluate((node) => {
    const textarea = node as HTMLTextAreaElement
    textarea.value =
      'Release notes, screenshots, install tips, and unrelated README text.'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const defaultPrevented = await dispatchNativePaste(page, '界'.repeat(400_000))

  expect(defaultPrevented).toBe(true)
  await expect(page.getByText(pasteTooLargeError)).toBeVisible()
  await expect(page.locator('#results')).toContainText('Unknown')
  await expect(page.locator('#results')).not.toContainText('MIT License')
})

test('rejects paste that would make the combined input too large', async ({
  page,
}) => {
  await page.goto('./')
  await page.getByLabel('License text').evaluate((node) => {
    const textarea = node as HTMLTextAreaElement
    textarea.value = 'a'.repeat(900_000)
    textarea.selectionStart = textarea.value.length
    textarea.selectionEnd = textarea.value.length
  })
  const defaultPrevented = await dispatchNativePaste(page, 'b'.repeat(200_000))

  expect(defaultPrevented).toBe(true)
  await expect(page.getByText(pasteTooLargeError)).toBeVisible()
  await expect(page.getByLabel('License text')).not.toHaveAttribute(
    'aria-invalid',
  )
  await expect(page.getByLabel('License text')).toHaveValue('a'.repeat(900_000))

  const acceptedPastePrevented = await dispatchNativePaste(page, 'c')

  expect(acceptedPastePrevented).toBe(false)
  await expect(errorBanner(page)).toHaveCount(0)
  await expect(page.getByLabel('License text')).toHaveValue(
    'a'.repeat(900_000) + 'c',
  )
})

test('shows paste-specific error when existing input is already too large', async ({
  page,
}) => {
  await page.clock.install()
  await page.goto('./')
  await page.getByLabel('License text').evaluate((node) => {
    const textarea = node as HTMLTextAreaElement
    textarea.value = 'a'.repeat(1_100_000)
    textarea.selectionStart = textarea.value.length
    textarea.selectionEnd = textarea.value.length

    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const defaultPrevented = await dispatchNativePaste(page, 'b')

  expect(defaultPrevented).toBe(true)
  await expect(errorBanner(page)).toHaveText(pasteTooLargeError)
  await expect(page.getByLabel('License text')).toHaveAttribute(
    'aria-invalid',
    'true',
  )
  await page.clock.fastForward(inputDebounceMs + 100)
  await expect(errorBanner(page)).toHaveText(pasteTooLargeError)
  await expect(errorBanner(page)).not.toHaveText(inputTooLargeError)
  await expect(page.locator('#results')).toContainText(
    unableToAnalyzeInputResult,
  )
  await expect(page.locator('#results')).not.toContainText(pasteTooLargeError)
  await expect(page.locator('#results')).not.toContainText(inputTooLargeError)
  await expect(page.getByLabel('License text')).toHaveValue(
    'a'.repeat(1_100_000),
  )
})

test('rejects oversized textarea input by byte size before matching', async ({
  page,
}) => {
  await page.goto('./')
  await page.getByLabel('License text').evaluate((node) => {
    const textarea = node as HTMLTextAreaElement
    textarea.value = '界'.repeat(400_000)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })

  await expect(errorBanner(page)).toHaveText(inputTooLargeError)
  await expect(page.getByLabel('License text')).toHaveAttribute(
    'aria-invalid',
    'true',
  )
  await expect(page.locator('#results')).toContainText(
    unableToAnalyzeInputResult,
  )
  await expect(page.locator('#results')).not.toContainText(inputTooLargeError)
})

test('handles dense blank-line input in a worker', async ({ page }) => {
  await trackWorkerCreations(page)
  await page.goto('./')
  await enterFreshLicenseText(page, 'x\n' + '\n'.repeat(60_000) + 'x')
  const results = page.locator('#results')
  await expect(results).toContainText('Unknown')
  await expect(results.locator('[data-copy]')).toHaveCount(0)
  await expect(results).not.toHaveAttribute('aria-busy')
  expect(await workerCreationCount(page)).toBe(1)
  await enterFreshLicenseText(page, 'SPDX-License-Identifier: MIT')
  await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
})

test('keeps controls responsive while ranking a maximum-size input', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  await page.goto('./')
  await trackBusyTransitions(page)
  await page.locator('#results').evaluate((node) => {
    node.setAttribute('aria-live', 'off')
  })
  await page.getByLabel('License text').evaluate((node) => {
    const textarea = node as HTMLTextAreaElement
    textarea.value = (
      'License: MIT\n' + 'ordinary note '.repeat(100_000)
    ).slice(0, 1024 * 1024)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await expect(page.locator('#results')).toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('#results')).toHaveAttribute('aria-live', 'polite')
  await expect.poll(() => workerCreationCount(page)).toBe(1)
  await page.getByRole('button', { name: 'Clear' }).click({ timeout: 2_000 })

  await expect(page.getByLabel('License text')).toHaveValue('')
  await expect(page.locator('#results')).not.toHaveAttribute('aria-busy')
  await expect(page.locator('#results')).toContainText(
    'Paste license text to identify it.',
  )

  const beforeSecondRank = await busyTransitionCount(page)
  await enterWorkerInput(page)
  await expect
    .poll(() => busyTransitionCount(page))
    .toBeGreaterThan(beforeSecondRank)
  await expect(page.locator('#results').getByText('MIT').first()).toBeVisible()
  await expect(page.locator('#results')).not.toHaveAttribute('aria-busy')

  const beforeThirdRank = await busyTransitionCount(page)
  await page.getByLabel('License text').evaluate((node) => {
    const textarea = node as HTMLTextAreaElement
    textarea.value += ' updated'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await expect
    .poll(() => busyTransitionCount(page))
    .toBeGreaterThan(beforeThirdRank)
  await expect(page.locator('#results')).not.toHaveAttribute('aria-busy')
  await expect.poll(() => workerCreationCount(page)).toBe(2)
})

test('reports unavailable analysis when a ranking worker cannot start', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.Worker = class UnavailableWorker {
      constructor() {
        throw new Error('Worker unavailable')
      }
    } as unknown as typeof Worker
  })
  await page.goto('./')
  await enterWorkerInput(page)

  await expect(errorBanner(page)).toHaveText(backgroundAnalysisUnavailableError)
  await expect(page.locator('#results')).toContainText(
    unableToAnalyzeInputResult,
  )
  await expect(page.locator('#results').locator('[data-copy]')).toHaveCount(0)
  await expect(page.getByLabel('License text')).not.toHaveAttribute(
    'aria-invalid',
  )
  await expect(page.locator('#results')).not.toHaveAttribute('aria-busy')
})

test('reports unavailable analysis when a ranking worker cannot receive input', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.Worker = class UnavailableWorker {
      onerror = null
      onmessage = null
      onmessageerror = null

      postMessage() {
        throw new Error('Worker transport unavailable')
      }

      terminate() {}
    } as unknown as typeof Worker
  })
  await page.goto('./')
  await enterWorkerInput(page)

  await expect(errorBanner(page)).toHaveText(backgroundAnalysisUnavailableError)
  await expect(page.locator('#results')).toContainText(
    unableToAnalyzeInputResult,
  )
  await expect(page.locator('#results').locator('[data-copy]')).toHaveCount(0)
  await expect(page.getByLabel('License text')).not.toHaveAttribute(
    'aria-invalid',
  )
  await expect(page.locator('#results')).not.toHaveAttribute('aria-busy')
})

test('ignores a late worker transport failure after Clear', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, '__workerFailureCancelSettled', {
      configurable: true,
      value: false,
      writable: true,
    })
    window.Worker = class UnavailableWorker {
      onerror = null
      onmessage = null
      onmessageerror = null

      postMessage() {
        queueMicrotask(() => {
          const clearButton = Array.from(
            document.querySelectorAll('button'),
          ).find((button) => button.textContent === 'Clear')
          clearButton?.click()
          setTimeout(() => {
            const stateWindow = window as typeof window & {
              __workerFailureCancelSettled: boolean
            }
            stateWindow.__workerFailureCancelSettled = true
          }, 0)
        })
        throw new Error('Worker transport unavailable')
      }

      terminate() {}
    } as unknown as typeof Worker
  })
  await page.goto('./')
  await page.getByLabel('License text').evaluate((node) => {
    const textarea = node as HTMLTextAreaElement
    textarea.value = (
      'License: MIT\n' + 'ordinary note '.repeat(100_000)
    ).slice(0, 1024 * 1024)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })

  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            (
              window as typeof window & {
                __workerFailureCancelSettled: boolean
              }
            ).__workerFailureCancelSettled,
        ),
      { timeout: 2_000 },
    )
    .toBe(true)
  await expect(page.getByLabel('License text')).toHaveValue('')
  await expect(page.locator('#results')).toContainText(
    'Paste license text to identify it.',
  )
  await expect(errorBanner(page)).toHaveCount(0)
  await expect(page.locator('#results')).not.toHaveAttribute('aria-busy')
})

test('keeps scoped lazy diffs after worker transport', async ({ page }) => {
  await trackWorkerCreations(page)
  await page.goto('./')
  const input =
    'SPDX-License-Identifier: MIT\n\nThird-party notices\n\n' +
    requireLicenseText('Apache-2.0') +
    '\n\nProject license\n\n' +
    ' '.repeat(longInputFixtureThreshold + 6 * 1024) +
    requireLicenseText('BSD-2-Clause')
  await page.getByLabel('License text').evaluate((node, text) => {
    const textarea = node as HTMLTextAreaElement
    textarea.value = text
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  }, input)

  await expect(
    page.locator('#results').getByText('BSD-2-Clause').first(),
  ).toBeVisible()
  await page.locator('summary').first().click()
  await expect(page.locator('.diff-text').first()).not.toContainText(
    /spdx license identifier mit/i,
  )
  await expect.poll(() => workerCreationCount(page)).toBe(1)
})

test('clears pending results immediately when input becomes empty', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.Worker = class UnresponsiveWorker {
      onerror = null
      onmessage = null
      onmessageerror = null

      postMessage() {
        const state = window as Window & { __rankWorkerStarted?: boolean }
        state.__rankWorkerStarted = true
      }

      terminate() {}
    } as unknown as typeof Worker
  })
  await page.goto('./')
  await page.clock.install()
  await enterWorkerInput(page)
  await page.clock.fastForward(inputDebounceMs + 100)
  await expect(page.locator('#results')).toHaveAttribute('aria-busy', 'true')
  await expect
    .poll(() =>
      page.evaluate(() =>
        Boolean(
          (window as Window & { __rankWorkerStarted?: boolean })
            .__rankWorkerStarted,
        ),
      ),
    )
    .toBe(true)

  await page.getByLabel('License text').evaluate((node) => {
    const textarea = node as HTMLTextAreaElement
    textarea.value = ''
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })

  await expect(page.locator('#results')).not.toHaveAttribute('aria-busy')
  await expect(page.locator('#results')).toContainText(
    'Paste license text to identify it.',
  )
})

test('keeps ignored source literals out of lazy diffs for small and padded inputs', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  for (const usePaddedInput of [false, true]) {
    const input =
      '/*\n' +
      requireLicenseText('MIT') +
      '\n*/ const s = `\n' +
      'SOURCE_LITERAL_SENTINEL_9A41\n' +
      (usePaddedInput
        ? ' '.repeat(longInputFixtureThreshold + 6 * 1024) + '\n'
        : '') +
      '// SPDX-License-Identifier: Apache-2.0 // `;'
    await enterFreshLicenseText(page, input)
    const results = page.locator('#results')
    await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
    await expect(results.locator('summary').first()).toBeVisible()
    await results.locator('summary').first().click()
    await expect(results.locator('.diff-text').first()).toContainText(
      'No material differences after normalization.',
    )
    await expect(results.locator('.diff-text').first()).not.toContainText(
      /source_literal_sentinel|const s|spdx license identifier apache/i,
    )
    await expect.poll(() => workerCreationCount(page)).toBe(1)
  }
})

test('keeps completed source expressions and statement continuations scoped', async ({
  page,
}) => {
  const results = page.locator('#results')
  for (const input of [
    '/* SPDX-License-Identifier: MIT */ foo.bar() This project is "proprietary".',
    '/* SPDX-License-Identifier: MIT */\nif (count-- > 0)\n/"/; /* This project is not licensed under MIT */\nconst s = "";',
    'if (ok) obj.value = {} || `\nSPDX-License-Identifier: MIT\n`;',
    'const a = 1; f("hello world"); const value = `\nSPDX-License-Identifier: MIT\n`;',
    'const a = 1;; const value = `\nSPDX-License-Identifier: MIT\n`;',
  ]) {
    await enterFreshLicenseText(page, input)
    await expect(results).toContainText(/Unknown|restrictive/)
    await expect(results.locator('article')).toHaveCount(0)
    await expect(results.locator('[data-copy]')).toHaveCount(0)
  }
  await enterFreshLicenseText(
    page,
    '/* SPDX-License-Identifier: MIT */\nif (ok) // note\n`\nSPDX-License-Identifier: Apache-2.0\n`;',
  )
  await expect(results.getByText('Exact', { exact: true })).toBeVisible()
  await expect(results.locator('article')).toHaveCount(1)
  await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
})

test('keeps parsed TypeScript and JSX literals out of results for small and padded inputs', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const results = page.locator('#results')
  for (const usePaddedInput of [false, true]) {
    for (const code of [
      'const value = <string>`\nSPDX-License-Identifier: Apache-2.0\n`;',
      'const value = <T,>(value: T) => <pre>\nSPDX-License-Identifier: Apache-2.0\n</pre>;',
    ]) {
      const padding = usePaddedInput
        ? ' '.repeat(longInputFixtureThreshold + 6 * 1024)
        : ''
      await enterFreshLicenseText(page, code + padding)
      await expect(results.locator('article')).toHaveCount(0)
      await expect(results.locator('[data-copy]')).toHaveCount(0)
      await enterFreshLicenseText(
        page,
        '/* SPDX-License-Identifier: MIT */\n' + code + padding,
      )
      await expect(results.getByText('Exact', { exact: true })).toBeVisible()
      await expect(results.locator('article')).toHaveCount(1)
      await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
      await expect.poll(() => workerCreationCount(page)).toBe(1)
    }
  }
})

test('keeps compact source comments and side-effect imports authoritative', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const results = page.locator('#results')
  for (const operand of ['"x"', "'x'", '`x`', 'R"tag(x)tag"', 'r#"x"#']) {
    await enterFreshLicenseText(
      page,
      `/* MIT License */ value.attr = ${operand} --GPL-3.0-only`,
    )
    await expect(results.locator('article')).toHaveCount(0)
    await expect(results.locator('[data-copy]')).toHaveCount(0)
  }
  for (const usePaddedInput of [false, true]) {
    const input =
      '/*\n' +
      requireLicenseText('MIT') +
      '\n*/\nimport "x";' +
      (usePaddedInput ? ' '.repeat(longInputFixtureThreshold + 6 * 1024) : '')
    await enterFreshLicenseText(page, input)
    await expect(results.getByText('Exact', { exact: true })).toBeVisible()
    await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
    await results.locator('summary').first().click()
    await expect(results.locator('.diff-text').first()).toContainText(
      'No material differences after normalization.',
    )
    await expect.poll(() => workerCreationCount(page)).toBe(1)
  }
})

test('preserves wrapped license prose and typed source boundaries', async ({
  page,
}) => {
  const body = requireReplace(
    requireLicenseText('MIT'),
    '<year> <copyright holders>',
    '2024 Jane Doe',
  )
  const results = page.locator('#results')
  for (const input of [
    `<pre>${body}</pre>`,
    `<>${body}</>`,
    `<pre title="\nSPDX-License-Identifier: Apache-2.0\n">${body}</pre>`,
    'MIT("licence")',
    'MIT("License.")',
  ]) {
    await enterFreshLicenseText(page, input)
    await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
    await expect(results).not.toContainText(
      'Paste license text to identify it.',
    )
  }
  for (const [input, licenseId] of [
    ['PostgreSQL("License")', 'PostgreSQL'],
    ['MIT("No Attribution")', 'MIT-0'],
    ['Boost("Software License version 1.0")', 'BSL-1.0'],
  ]) {
    await enterFreshLicenseText(page, input)
    await expect(results.getByText('Likely', { exact: true })).toBeVisible()
    await expect(results.locator(`[data-copy="${licenseId}"]`)).toBeEnabled()
  }
  await enterFreshLicenseText(page, '/* Licensed under */ GPL("v2+")')
  await expect(results.locator('article')).toHaveCount(2)
  await expect(results.getByText('Possible', { exact: true })).toHaveCount(2)
  await expect(results).not.toContainText('Unknown')
  const typed = '(MIT<`\nSPDX-License-Identifier: Apache-2.0\n`>("license"))'
  await enterFreshLicenseText(page, typed)
  await expect(results.locator('article')).toHaveCount(0)
  await expect(results.locator('[data-copy]')).toHaveCount(0)
  await enterFreshLicenseText(
    page,
    '/* SPDX-License-Identifier: MIT */\n' + typed,
  )
  await expect(results.getByText('Exact', { exact: true })).toBeVisible()
  await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
  await expect(results.locator('[data-copy="Apache-2.0"]')).toHaveCount(0)
})

test('keeps bare JSX data separate from visible license prose', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const results = page.locator('#results')
  for (const usePaddedInput of [false, true]) {
    for (const code of [
      '<pre title={`\nSPDX-License-Identifier: Apache-2.0\n`} />',
      '<pre\nSPDX-License-Identifier: MIT\n/>',
      '<\nSPDX-License-Identifier:MIT\n/>',
      '<SPDX-License-Identifier:MIT>Example</\nSPDX-License-Identifier:MIT\n>',
      '<>{`\nSPDX-License-Identifier: Apache-2.0\n`}</>',
      '<Component<`\nSPDX-License-Identifier: Apache-2.0\n`> />',
    ]) {
      const padding = usePaddedInput
        ? ' '.repeat(longInputFixtureThreshold + 6 * 1024)
        : ''
      await enterFreshLicenseText(page, code + padding)
      await expect(results).toContainText('Unknown:')
      await expect(results.locator('article')).toHaveCount(0)
      await expect(results.locator('[data-copy]')).toHaveCount(0)
      await enterFreshLicenseText(
        page,
        '/* SPDX-License-Identifier: MIT */\n' + code + padding,
      )
      await expect(results.getByText('Exact', { exact: true })).toBeVisible()
      await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
      await expect(results.locator('[data-copy="Apache-2.0"]')).toHaveCount(0)
      await expect.poll(() => workerCreationCount(page)).toBe(1)
    }
  }
})

test('keeps quoted restrictions around plain markup authoritative', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const body = requireReplace(
    requireLicenseText('MIT'),
    '<year> <copyright holders>',
    '2024 Jane Doe',
  )
  const results = page.locator('#results')
  for (const usePaddedInput of [false, true]) {
    const padding = usePaddedInput
      ? ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const quote of ['"', '`']) {
      const restriction = quote + 'This project is proprietary.' + quote
      for (const input of [
        restriction + ';\n<pre>' + body + '</pre>',
        '<pre>' + body + '</pre>;\n' + restriction + ';',
      ]) {
        await enterFreshLicenseText(page, input + padding)
        await expect(results).toContainText('restrictive')
        await expect(results.locator('article')).toHaveCount(0)
        await expect(results.locator('[data-copy]')).toHaveCount(0)
        await expect.poll(() => workerCreationCount(page)).toBe(1)
      }
    }
  }
})

test('keeps interpolated templates separate from true source comments', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const template = '`${1}\nSPDX-License-Identifier: Apache-2.0\n`'
  const results = page.locator('#results')
  for (const usePaddedInput of [false, true]) {
    const padding = usePaddedInput
      ? ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const code of [
      template + ';\n<pre />',
      '[' + template + '];\n<pre />',
      'void ' + template + ';\n<pre />',
    ]) {
      await enterFreshLicenseText(page, code + padding)
      await expect(results).toContainText('Unknown:')
      await expect(results.locator('article')).toHaveCount(0)
      await expect(results.locator('[data-copy]')).toHaveCount(0)
      await enterFreshLicenseText(
        page,
        '/* SPDX-License-Identifier: MIT */\n' + code + padding,
      )
      await expect(results.getByText('Exact', { exact: true })).toBeVisible()
      await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
      await expect(results.locator('[data-copy="Apache-2.0"]')).toHaveCount(0)
      await expect.poll(() => workerCreationCount(page)).toBe(1)
    }
    await enterFreshLicenseText(
      page,
      '`${ /* SPDX-License-Identifier: MIT */ 1}\nSPDX-License-Identifier: Apache-2.0\n`;\n<pre />' +
        padding,
    )
    await expect(results.getByText('Exact', { exact: true })).toBeVisible()
    await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
    await expect(results.locator('[data-copy="Apache-2.0"]')).toHaveCount(0)
  }
})

test('keeps interpolation operator prefixes for small and padded inputs', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const template = '`${1}\nSPDX-License-Identifier: Apache-2.0\n`'
  const results = page.locator('#results')
  for (const usePaddedInput of [false, true]) {
    const padding = usePaddedInput
      ? ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const prefix of ['!', '0, ', 'value + ']) {
      const code = prefix + template + ';'
      await enterFreshLicenseText(page, code + padding)
      await expect(results).toContainText('Unknown:')
      await expect(results.locator('article')).toHaveCount(0)
      await expect(results.locator('[data-copy]')).toHaveCount(0)
      await enterFreshLicenseText(
        page,
        '/* SPDX-License-Identifier: MIT */\n' + code + padding,
      )
      await expect(results.getByText('Exact', { exact: true })).toBeVisible()
      await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
      await expect(results.locator('[data-copy="Apache-2.0"]')).toHaveCount(0)
      await expect.poll(() => workerCreationCount(page)).toBe(1)
    }
    await enterFreshLicenseText(
      page,
      '!`${\n/* SPDX-License-Identifier: MIT */ 1}\nSPDX-License-Identifier: Apache-2.0\n`;' +
        padding,
    )
    await expect(results.getByText('Exact', { exact: true })).toBeVisible()
    await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
    await expect(results.locator('[data-copy="Apache-2.0"]')).toHaveCount(0)
    await enterFreshLicenseText(
      page,
      '"This project is proprietary. `${1}`";\n<pre>MIT License</pre>' +
        padding,
    )
    await expect(results).toContainText('Unknown:')
    await expect(results.locator('article')).toHaveCount(0)
    await expect(results.locator('[data-copy]')).toHaveCount(0)
  }
})

test('preserves license labels beside interpolation-like comments', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const results = page.locator('#results')
  for (const usePaddedInput of [false, true]) {
    const padding = usePaddedInput
      ? ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const hint of ['/* `${}` */', '// `${}', '/* ` */\n/* ${} */']) {
      await enterFreshLicenseText(page, hint + '\nLicense: "MIT"' + padding)
      await expect(results.getByText('Likely', { exact: true })).toBeVisible()
      await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
      for (const [before, after] of [
        [hint + '\n', ''],
        ['', '\n' + hint],
      ]) {
        await enterFreshLicenseText(
          page,
          '/* SPDX-License-Identifier: MIT */\n' +
            before +
            'License: "Proprietary"' +
            after +
            padding,
        )
        await expect(results).toContainText('restrictive')
        await expect(results.locator('article')).toHaveCount(0)
        await expect(results.locator('[data-copy]')).toHaveCount(0)
        await expect.poll(() => workerCreationCount(page)).toBe(1)
      }
    }
  }
})

for (const [kind, codes] of [
  [
    'assigned',
    [
      'const pattern = /This project is licensed under "MIT"/;',
      'const pattern = /This project is licensed under MIT/;',
      'const pattern = /proprietary/i;',
    ],
  ],
  [
    'leading',
    [
      '/This project is licensed under MIT/.test(value);',
      '/proprietary/.test("example");',
      '/proprietary/;',
    ],
  ],
] as const) {
  test(`keeps regex data separate from project license comments (${kind})`, async ({
    page,
  }) => {
    await trackWorkerCreations(page)
    const results = page.locator('#results')
    for (const usePaddedInput of [false, true]) {
      const padding = usePaddedInput
        ? ' '.repeat(longInputFixtureThreshold + 6 * 1024)
        : ''
      for (const code of codes) {
        await enterFreshLicenseText(page, code + padding)
        await expect(results).toContainText('Unknown:')
        await expect(results.locator('article')).toHaveCount(0)
        await expectWorkerTraffic(page)
        await enterFreshLicenseText(
          page,
          '/* SPDX-License-Identifier: MIT */\n' + code + padding,
        )
        await expect(results.getByText('Exact', { exact: true })).toBeVisible()
        await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
        await expectWorkerTraffic(page)
        await enterFreshLicenseText(
          page,
          '/* SPDX-License-Identifier: MIT */\n' +
            code +
            '\n/* This project is not licensed under MIT */' +
            padding,
        )
        await expect(results).toContainText('restrictive')
        await expect(results.locator('article')).toHaveCount(0)
        await expect(results.locator('[data-copy]')).toHaveCount(0)
        await expectWorkerTraffic(page)
      }
    }
  })
}

for (const usePaddedInput of [false, true]) {
  test(`keeps restrictive words in source and copyright names separate from license terms (${usePaddedInput ? 'padded' : 'small'})`, async ({
    page,
  }) => {
    await trackWorkerCreations(page)
    const results = page.locator('#results')
    const namedMit = requireReplace(
      requireLicenseText('MIT'),
      '<copyright holders>',
      'Confidential Computing Consortium',
    )
    const padding = usePaddedInput
      ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const { input, confidence, restriction } of [
      {
        input: '// SPDX-License-Identifier: MIT\nconst proprietary = false;',
        confidence: 'Exact',
        restriction: '\n// This project is proprietary.',
      },
      {
        input:
          '// SPDX-License-Identifier: MIT\nconst result = options.is.proprietary;',
        confidence: 'Exact',
        restriction: '\n// Confidential and proprietary.',
      },
      {
        input: namedMit,
        confidence: 'Likely',
        restriction: '\nThis project is confidential.',
      },
      {
        input: requireReplace(
          namedMit,
          'Confidential Computing Consortium',
          'Example Inc. and Confidential Computing Consortium',
        ),
        confidence: 'Likely',
        restriction: '\nThis project is proprietary.',
      },
    ]) {
      await enterFreshLicenseText(page, input + padding)
      await expect(
        results.getByText(confidence, { exact: true }).first(),
      ).toBeVisible()
      await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
      await expectWorkerTraffic(page)
      await enterFreshLicenseText(page, input + restriction + padding)
      await expect(results).toContainText('restrictive')
      await expect(results.locator('article')).toHaveCount(0)
      await expect(results.locator('[data-copy]')).toHaveCount(0)
      await expectWorkerTraffic(page)
    }
    for (const input of [
      '```sql\n/* SPDX-License-Identifier: MIT */\n-- Confidential\n```',
      '```sql\n/* SPDX-License-Identifier: MIT */\n--Confidential\nSELECT(1);\n```',
      '```sql\n/* SPDX-License-Identifier: MIT */\n--Internal; Confidential\n```',
      '```sql\n/* SPDX-License-Identifier: MIT */\n--Internal; {Confidential!}\n```',
      '```sql\n/* SPDX-License-Identifier: MIT */\n--Internal; Confidential()\n```',
      'SPDX-License-Identifier: MIT\nCopyright 2026 Example Corporation - Licensed as proprietary software',
      'SPDX-License-Identifier: MIT\nCopyright 2026 Acme - Confidential information of Acme',
      'SPDX-License-Identifier: MIT\nCopyright 2026 Acme - Proprietary software (not open source)',
    ]) {
      await enterFreshLicenseText(page, input + padding)
      await expect(results).toContainText('restrictive')
      await expect(results.locator('article')).toHaveCount(0)
      await expect(results.locator('[data-copy]')).toHaveCount(0)
      await expectWorkerTraffic(page)
    }
    await enterFreshLicenseText(
      page,
      '```js\n/* SPDX-License-Identifier: MIT */\n-- confidential\n```' +
        padding,
    )
    await expect(results.getByText('Exact', { exact: true })).toBeVisible()
    await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
    await expectWorkerTraffic(page)
  })
}

test('retains restrictions in copyright clauses and symbol-prefixed fields', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const results = page.locator('#results')
  const inputs = [
    'SPDX-License-Identifier: MIT\nCopyright 2026 Acme - Confidential business information',
    'SPDX-License-Identifier: MIT\nCopyright 2026 Acme and confidential until publication by Acme Corporation',
    'SPDX-License-Identifier: MIT\nCopyright 2026 Confidential business information (Acme Inc.)',
    ...['(c)', '\u00a9'].map(
      (marker) =>
        'SPDX-License-Identifier: MIT\n\n' +
        requireReplace(
          requireLicenseText('MIT'),
          'Copyright (c) <year> <copyright holders>',
          marker + ' 2026 Example Corp. Proprietary. Example holder.',
        ),
    ),
  ]
  for (const usePaddedInput of [false, true]) {
    const padding = usePaddedInput
      ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const input of inputs) {
      await enterFreshLicenseText(page, input + padding)
      await expect(results).toContainText('restrictive')
      await expect(results.locator('article')).toHaveCount(0)
      await expect(results.locator('[data-copy]')).toHaveCount(0)
      await expectWorkerTraffic(page)
    }
  }
})

test('keeps copyright-line third-party restrictions separate for small and padded inputs', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const results = page.locator('#results')
  for (const usePaddedInput of [false, true]) {
    const padding = usePaddedInput
      ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const { note, restricted } of [
      {
        note: 'The bundled dependency is proprietary.',
        restricted: false,
      },
      {
        note: 'The bundled library is documented separately. It is proprietary.',
        restricted: false,
      },
      {
        note: 'The bundled dependency is proprietary and this project is confidential.',
        restricted: true,
      },
    ]) {
      await enterFreshLicenseText(
        page,
        requireReplace(
          requireLicenseText('MIT'),
          '<copyright holders>',
          'Example Corp. ' + note,
        ) + padding,
      )
      if (restricted) {
        await expect(results).toContainText('restrictive')
        await expect(results.locator('article')).toHaveCount(0)
        await expect(results.locator('[data-copy]')).toHaveCount(0)
      } else {
        await expect(
          results.getByText('Likely', { exact: true }).first(),
        ).toBeVisible()
        await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
      }
      await expectWorkerTraffic(page)
    }
  }
})

test('keeps Markdown license prose and fenced source distinct for small and padded inputs', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const results = page.locator('#results')
  for (const usePaddedInput of [false, true]) {
    const padding = usePaddedInput
      ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const opening of ['```', '```text', '~~~text']) {
      const fence = opening.startsWith('~') ? '~~~' : '```'
      const input = opening + '\n' + requireLicenseText('MIT') + '\n' + fence
      await enterFreshLicenseText(page, input + padding)
      await expect(
        results.getByText('Exact', { exact: true }).first(),
      ).toBeVisible()
      await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
      await results.locator('summary').first().click()
      await expect(results.locator('.diff-text').first()).toContainText(
        'mit license',
      )
      await expectWorkerTraffic(page)
      await enterFreshLicenseText(
        page,
        input + '\nThis project is "proprietary".' + padding,
      )
      await expect(results).toContainText('restrictive')
      await expect(results.locator('article')).toHaveCount(0)
      await expectWorkerTraffic(page)
    }
    const fake = 'const text = `\nSPDX-License-Identifier: MIT\n`;'
    await enterFreshLicenseText(page, '```js\n' + fake + '\n```' + padding)
    await expect(results).toContainText('Unknown:')
    await expect(results.locator('article')).toHaveCount(0)
    await expectWorkerTraffic(page)
    await enterFreshLicenseText(
      page,
      '```js\n/* SPDX-License-Identifier: Apache-2.0 */\n' +
        fake +
        '\n```' +
        padding,
    )
    await expect(results.locator('[data-copy="Apache-2.0"]')).toBeEnabled()
    await expect(results.getByText('Exact', { exact: true })).toBeVisible()
    await expectWorkerTraffic(page)
  }
})

test('keeps HTML script data separate from real license evidence for small and padded inputs', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const results = page.locator('#results')
  for (const usePaddedInput of [false, true]) {
    const padding = usePaddedInput
      ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    const fake = 'const text = `\nSPDX-License-Identifier: MIT\n`;'
    await enterFreshLicenseText(
      page,
      '<script>\n' + fake + '\n</script>' + padding,
    )
    await expect(results).toContainText('Unknown:')
    await expect(results.locator('article')).toHaveCount(0)
    await expectWorkerTraffic(page)
    await enterFreshLicenseText(
      page,
      '<script>\n/* SPDX-License-Identifier: Apache-2.0 */\n' +
        fake +
        '\n</script>' +
        padding,
    )
    await expect(results.getByText('Exact', { exact: true })).toBeVisible()
    await expect(results.locator('[data-copy="Apache-2.0"]')).toBeEnabled()
    await expectWorkerTraffic(page)
    await enterFreshLicenseText(
      page,
      '<script>\n/* SPDX-License-Identifier: MIT */\nconst text = `${/* This project is not licensed under MIT */ 1}`;\n</script>' +
        padding,
    )
    await expect(results).toContainText('restrictive')
    await expect(results.locator('article')).toHaveCount(0)
    await expect(results.locator('[data-copy]')).toHaveCount(0)
    await expectWorkerTraffic(page)
    await enterFreshLicenseText(
      page,
      '<script>\n/*\n' +
        requireLicenseText('MIT') +
        '\n*/\nconst text = "SCRIPT_DATA_SENTINEL_93C7";\n</script>' +
        padding,
    )
    await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
    await results.locator('summary').first().click()
    await expect(results.locator('.diff-text').first()).not.toBeEmpty()
    await expect(results.locator('.diff-text').first()).not.toContainText(
      /script_data_sentinel/i,
    )
    await expectWorkerTraffic(page)
  }
})

test('keeps nested source calls out of SPDX declarations for small and padded inputs', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const results = page.locator('#results')
  for (const usePaddedInput of [false, true]) {
    const padding = usePaddedInput
      ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const source of [
      '[console.log(`\nSPDX-License-Identifier: MIT\n`)];',
      '({ value: console.log(`\nSPDX-License-Identifier: MIT\n`) });',
    ]) {
      await enterFreshLicenseText(page, source + padding)
      await expect(results).toContainText('Unknown:')
      await expect(results.locator('article')).toHaveCount(0)
      await expectWorkerTraffic(page)
      await enterFreshLicenseText(
        page,
        '/* SPDX-License-Identifier: Apache-2.0 */\n' + source + padding,
      )
      await expect(results.getByText('Exact', { exact: true })).toBeVisible()
      await expect(results.locator('article')).toHaveCount(1)
      await expect(results.locator('[data-copy="Apache-2.0"]')).toBeEnabled()
      await expectWorkerTraffic(page)
    }
  }
})

test('keeps object methods and property data out of results for small and padded inputs', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const results = page.locator('#results')
  for (const usePaddedInput of [false, true]) {
    const padding = usePaddedInput
      ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const source of [
      '({ get text() { return `\nSPDX-License-Identifier: MIT\n`; } });',
      'registry[`\nSPDX-License-Identifier: MIT\n`];',
      'registry?.[`\nSPDX-License-Identifier: MIT\n`];',
      '({ [`\nSPDX-License-Identifier: MIT\n`]: 1 });',
    ]) {
      await enterFreshLicenseText(page, source + padding)
      await expect(results).toContainText('Unknown:')
      await expect(results.locator('article')).toHaveCount(0)
      await expectWorkerTraffic(page)
      await enterFreshLicenseText(
        page,
        '/* SPDX-License-Identifier: Apache-2.0 */\n' + source + padding,
      )
      await expect(results.getByText('Exact', { exact: true })).toBeVisible()
      await expect(results.locator('article')).toHaveCount(1)
      await expect(results.locator('[data-copy="Apache-2.0"]')).toBeEnabled()
      await expectWorkerTraffic(page)
    }
  }
})

test('follows script type and language rules for small and padded inputs', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const results = page.locator('#results')
  for (const usePaddedInput of [false, true]) {
    const padding = usePaddedInput
      ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const attributes of ['language="vbscript"', 'type=" "']) {
      const script =
        '<script ' + attributes + '>\nSPDX-License-Identifier: MIT\n</script>'
      await enterFreshLicenseText(page, script + padding)
      await expect(results).toContainText('Unknown:')
      await expect(results.locator('article')).toHaveCount(0)
      await expectWorkerTraffic(page)
      await enterFreshLicenseText(
        page,
        '<!-- SPDX-License-Identifier: Apache-2.0 -->\n' + script + padding,
      )
      await expect(results.getByText('Exact', { exact: true })).toBeVisible()
      await expect(results.locator('article')).toHaveCount(1)
      await expect(results.locator('[data-copy="Apache-2.0"]')).toBeEnabled()
      await expectWorkerTraffic(page)
    }
    await enterFreshLicenseText(
      page,
      '<script type="" language="vbscript">/* SPDX-License-Identifier: MIT */</script>' +
        padding,
    )
    await expect(results.getByText('Exact', { exact: true })).toBeVisible()
    await expect(results.locator('article')).toHaveCount(1)
    await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
    await expectWorkerTraffic(page)
  }
})

test('preserves Unicode comment boundaries for small and padded inputs', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const results = page.locator('#results')
  for (const usePaddedInput of [false, true]) {
    const padding = usePaddedInput
      ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const newline of ['\u2028', '\u2029']) {
      await enterFreshLicenseText(
        page,
        '// SPDX-License-Identifier: MIT' +
          newline +
          '// This project is proprietary.\nconst value = 1;' +
          padding,
      )
      await expect(results).toContainText(
        'SPDX identifier conflicts with restrictive license text.',
      )
      await expect(results.locator('article')).toHaveCount(0)
      await expectWorkerTraffic(page)
      for (const source of [
        '// SPDX-License-Identifier: MIT' +
          newline +
          'const value = "\u2028SPDX-License-Identifier: Apache-2.0\u2029";',
        'const value = "unrelated";' +
          newline +
          '// SPDX-License-Identifier: MIT',
      ]) {
        await enterFreshLicenseText(page, source + padding)
        await expect(results.getByText('Exact', { exact: true })).toBeVisible()
        await expect(results.locator('article')).toHaveCount(1)
        await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
        await expectWorkerTraffic(page)
      }
    }
  }
})

for (const usePaddedInput of [false, true]) {
  test(`recognizes project-owned license requirements (${usePaddedInput ? 'padded' : 'small'})`, async ({
    page,
  }) => {
    await trackWorkerCreations(page)
    const results = page.locator('#results')
    const padding = usePaddedInput
      ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const tail of [
      'This project requires a paid license for commercial use.',
      'This project requires a paid license for priority support and a commercial license for commercial use.',
      'This project requires a paid license for priority support and a commercial license for your commercial use.',
    ]) {
      await enterFreshLicenseText(
        page,
        'SPDX-License-Identifier: MIT\n' + tail + padding,
      )
      await expect(results).toContainText(
        'SPDX identifier conflicts with restrictive license text.',
      )
      await expect(results.locator('article')).toHaveCount(0)
      await expectWorkerTraffic(page)
    }
    for (const tail of [
      'This project does not require a paid license for commercial use.',
      'This project requires a paid license for priority support.',
      'This project requires a paid license to use priority support.',
      'This project requires a paid license for modification support.',
      'This project requires a paid license to use priority support for this project.',
      'This project requires a paid license to use priority support for this project and its tools.',
      'This project requires a paid license to use priority support and technical support.',
      'This project requires a paid license to use priority support and to use technical support.',
      'This project requires a paid license to use priority support and a commercial license to use technical support.',
      'This project requires a paid license to use priority support only and a commercial license to use technical support.',
      'This project requires a paid license for priority support and a commercial license for your technical support.',
      'Please contact us if\nthis project requires a paid license for commercial use.',
      'The bundled dependency requires a paid license for commercial use.',
    ]) {
      await enterFreshLicenseText(
        page,
        'SPDX-License-Identifier: MIT\n' + tail + padding,
      )
      await expect(results.getByText('Exact', { exact: true })).toBeVisible()
      await expect(results.locator('article')).toHaveCount(1)
      await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
      await expectWorkerTraffic(page)
    }
  })
}

for (const usePaddedInput of [false, true]) {
  test(`recognizes reordered project permission denials (${usePaddedInput ? 'padded' : 'small'})`, async ({
    page,
  }) => {
    await trackWorkerCreations(page)
    const results = page.locator('#results')
    const padding = usePaddedInput
      ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const tail of [
      'No permission to redistribute this software is granted.',
      'No permission to redistribute\nthis software is granted.',
    ]) {
      await enterFreshLicenseText(
        page,
        'SPDX-License-Identifier: MIT\n' + tail + padding,
      )
      await expect(results).toContainText(
        'SPDX identifier conflicts with restrictive license text.',
      )
      await expect(results.locator('article')).toHaveCount(0)
      await expectWorkerTraffic(page)
    }
    for (const tail of [
      'Permission to redistribute this software is granted.',
      'No permission to redistribute this software is required.',
      'No permission to redistribute the bundled dependency is granted.',
      'It is not true that no permission to redistribute this software is granted.',
      'For the bundled dependency, no permission to redistribute this software is granted.',
      'The bundled dependency states that attribution is required and no permission to redistribute this software is granted.',
      'The bundled dependency states THAT\nno\npermission to redistribute this software is granted.',
      'The claim that no permission to redistribute this software is granted is false.',
      'The claim that no permission to redistribute this software is granted\nis false.',
      'The claim\nthat no permission to redistribute this software is granted is false.',
      'The bundled dependency states that attribution is required\nand no permission to redistribute this software is granted.',
      'The bundled dependency states that attribution is required and, unlike this project, no permission to redistribute this software is granted.',
      'The bundled dependency states that attribution is required and\nunlike this project,\nno permission to redistribute this software is granted.',
    ]) {
      await enterFreshLicenseText(
        page,
        'SPDX-License-Identifier: MIT\n' + tail + padding,
      )
      await expect(results.getByText('Exact', { exact: true })).toBeVisible()
      await expect(results.locator('article')).toHaveCount(1)
      await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
      await expectWorkerTraffic(page)
    }
  })
}

test('keeps restrictive source identifiers out of results for small and padded inputs', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const results = page.locator('#results')
  for (const usePaddedInput of [false, true]) {
    const padding = usePaddedInput
      ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const code of [
      'api.confidential();',
      'api.confidential;',
      'api?.confidential();',
      'this.project.requires(a.paid.license);',
      'this.project.requires(a.paid.license.for.commercial.use);',
      'this.project[requires](a.paid.license);',
      'this.project[requires ?? "requires"](a.paid.license);',
      'this.project[requires!](a.paid.license);',
      'this_project_requires(a_paid_license);',
    ]) {
      await enterFreshLicenseText(
        page,
        '// SPDX-License-Identifier: MIT\n' + code + padding,
      )
      await expect(results.getByText('Exact', { exact: true })).toBeVisible()
      await expect(results.locator('article')).toHaveCount(1)
      await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
      await expectWorkerTraffic(page)
    }
    for (const code of [
      'api.confidential();\n// This project is proprietary.',
      '--Internal; api.confidential();',
    ]) {
      await enterFreshLicenseText(
        page,
        '/* SPDX-License-Identifier: MIT */\n' + code + padding,
      )
      await expect(results).toContainText(
        'SPDX identifier conflicts with restrictive license text.',
      )
      await expect(results.locator('article')).toHaveCount(0)
      await expectWorkerTraffic(page)
    }
  }
})

test('keeps HTML attributes out of SPDX declarations for small and padded inputs', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const results = page.locator('#results')
  const element = '<div title="\nSPDX-License-Identifier: MIT\n">Example</div>'
  for (const usePaddedInput of [false, true]) {
    const padding = usePaddedInput
      ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const html of ['<!doctype html>' + element, element + '<p>Note</p>']) {
      await enterFreshLicenseText(page, html + padding)
      await expect(results).toContainText('Unknown:')
      await expect(results.locator('article')).toHaveCount(0)
      await expectWorkerTraffic(page)
      await enterFreshLicenseText(
        page,
        '<!-- SPDX-License-Identifier: Apache-2.0 -->\n' + html + padding,
      )
      await expect(results.getByText('Exact', { exact: true })).toBeVisible()
      await expect(results.locator('article')).toHaveCount(1)
      await expect(results.locator('[data-copy="Apache-2.0"]')).toBeEnabled()
      await expectWorkerTraffic(page)
    }
  }
})

for (const [kind, inputs] of [
  [
    'attributes',
    [
      "<div x=1 x='/*\nSPDX-License-Identifier: MIT\n*/'></div>",
      "<body><body title='\nSPDX-License-Identifier: MIT\n'>",
      "<!doctype html><x-note title='/*\nSPDX-License-Identifier: MIT\n*/'>",
      "<!doctype html><div title='/*'></div><span title='\nSPDX-License-Identifier: MIT\n'></span>",
      '<!doctype html><div>Note</div title="\nSPDX-License-Identifier: MIT\n">',
    ],
  ],
  [
    'context',
    [
      "template <input title='/*\nSPDX-License-Identifier: MIT\n*/'><p>Note</p>",
      'template <input title=/*\nSPDX-License-Identifier: MIT\n*/><p>Note</p>',
      "<!doctype html><script title='/*'></script><div title='\nSPDX-License-Identifier: MIT\n'></div>",
      "<p>/*<p title='\nSPDX-License-Identifier: MIT\n'>Note",
      '<header>Example</header><x-note>/*<input title="\nSPDX-License-Identifier: MIT\n">',
    ],
  ],
  [
    'styles',
    [
      "<!doctype html><style>/*</style><div title='\nSPDX-License-Identifier: MIT\n'></div>",
      "template <style>/*</style><div title='\nSPDX-License-Identifier: MIT\n'></div>",
      "template <style>body { color: red; } /*</style><div title='\nSPDX-License-Identifier: MIT\n'></div>",
      "template <style>body { color: red; }; /*</style><div title='\nSPDX-License-Identifier: MIT\n'></div>",
      "template <style>body {} @media (min-width:1px) {} /*</style><div title='\nSPDX-License-Identifier: MIT\n'></div>",
    ],
  ],
] as const) {
  test(`keeps merged and duplicate HTML metadata out of results for small and padded inputs (${kind})`, async ({
    page,
  }) => {
    await trackWorkerCreations(page)
    const results = page.locator('#results')
    for (const usePaddedInput of [false, true]) {
      const padding = usePaddedInput
        ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
        : ''
      for (const html of inputs) {
        await enterFreshLicenseText(page, html + padding)
        await expect(results).toContainText('Unknown:')
        await expect(results.locator('article')).toHaveCount(0)
        await expectWorkerTraffic(page)
        await enterFreshLicenseText(
          page,
          '<!-- SPDX-License-Identifier: Apache-2.0 -->\n' + html + padding,
        )
        await expect(results.getByText('Exact', { exact: true })).toBeVisible()
        await expect(results.locator('article')).toHaveCount(1)
        await expect(results.locator('[data-copy="Apache-2.0"]')).toBeEnabled()
        await expectWorkerTraffic(page)
      }
    }
  })
}

for (const usePaddedInput of [false, true]) {
  test(`retains source comments that resemble HTML metadata (${usePaddedInput ? 'padded' : 'small'})`, async ({
    page,
  }) => {
    await trackWorkerCreations(page)
    const results = page.locator('#results')
    const padding = usePaddedInput
      ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const source of [
      'type X<T extends string=/* This project is not licensed under MIT. */string> = T;',
      'const x = a <b == /* This project is not licensed under MIT. */ c > d;',
      'std::vector<input /* This project is not licensed under MIT. */> records;',
      'const char* s = "";\nstd::vector<input /* This project is not licensed under MIT. */> records;',
      'const char* s = "";\nstd::vector<int> rows /* <div>Example</div> */;\nstd::vector<input /* This project is not licensed under MIT. */> records;',
      'std::vector<span> /* <div>Example</div> </span> */ (&records)[1] = values;\nstd::vector<input /* This project is not licensed under MIT. */> denied;',
      'std::vector<span> make(const char* label = "}") {/* <div>Example</div> </span> */ return {}; }\nstd::vector<input /* This project is not licensed under MIT. */> denied;',
      'template <typename T> int /* <div>Example</div> </typename> */ value = 1;\nstd::vector<input /* This project is not licensed under MIT. */> denied;',
      '#include <vector>\n#define api_export\nstruct input {};\napi_export std::vector<input /* This project is not licensed under MIT. */> records;',
      '#include <vector>\r\nstruct input {};\r\nstd::vector<input /* This project is not licensed under MIT. */> records;',
      '#include <vector>\n/* export marker */ #define api_export\nstruct input {};\napi_export std::vector<input /* This project is not licensed under MIT. */> records;',
      'Copyright (c) <year> <copyright holders>\n/*\n<script type="text/plain">\nThis project is proprietary.\n</script>\n*/',
      '#ifndef EXAMPLE_H\n#define EXAMPLE_H\n#include <vector>\nstruct input {};\nstd::vector<input /* This project is not licensed under MIT. */> records;\n#endif',
    ]) {
      await enterFreshLicenseText(
        page,
        '/* SPDX-License-Identifier: MIT */\n' + source + padding,
      )
      await expect(results).toContainText('restrictive')
      await expect(results.locator('article')).toHaveCount(0)
      await expect(results.locator('[data-copy]')).toHaveCount(0)
      await expectWorkerTraffic(page)
    }
    await enterFreshLicenseText(
      page,
      'type X<T extends string=/*\nSPDX-License-Identifier: MIT\n*/string> = T;' +
        padding,
    )
    await expect(results.getByText('Exact', { exact: true })).toBeVisible()
    await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
    await expectWorkerTraffic(page)
  })
}

test('recognizes script declarations at tag boundaries for small and padded inputs', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const results = page.locator('#results')
  for (const usePaddedInput of [false, true]) {
    const padding = usePaddedInput
      ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const html of [
      '<script>/* SPDX-License-Identifier: Apache-2.0 */</script>',
      '<script>// SPDX-License-Identifier: Apache-2.0</script>',
      '<p>/*<p>Note<script>// SPDX-License-Identifier: Apache-2.0</script>',
      '<x-note>/*<script>// SPDX-License-Identifier: Apache-2.0</script>',
    ]) {
      await enterFreshLicenseText(page, html + padding)
      await expect(results.getByText('Exact', { exact: true })).toBeVisible()
      await expect(results.locator('article')).toHaveCount(1)
      await expect(results.locator('[data-copy="Apache-2.0"]')).toBeEnabled()
      await expectWorkerTraffic(page)
    }
  }
})

test('keeps document markers inside literal and comment boundaries for small and padded inputs', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const results = page.locator('#results')
  for (const usePaddedInput of [false, true]) {
    const padding = usePaddedInput
      ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const source of [
      'const char* value = MACRO R"tag(\n<script>\nSPDX-License-Identifier: MIT\n</script>\n)tag";',
      'let value = r#"\n~~~text\nSPDX-License-Identifier: MIT\n~~~\n"#;',
      'const value = `\n<script>\nSPDX-License-Identifier: MIT\n</script>\n`;\nThis is an ordinary note.',
    ]) {
      await enterFreshLicenseText(page, source + padding)
      await expect(results).toContainText('Unknown:')
      await expect(results.locator('article')).toHaveCount(0)
      await expectWorkerTraffic(page)
      await enterFreshLicenseText(
        page,
        '/* SPDX-License-Identifier: Apache-2.0 */\n' + source + padding,
      )
      await expect(results.locator('[data-copy="Apache-2.0"]')).toBeEnabled()
      await expect(results.getByText('Exact', { exact: true })).toBeVisible()
      await expectWorkerTraffic(page)
    }
    for (const restriction of [
      '/*\n<script type="text/plain">\nThis project is proprietary.\n</script>\n*/',
      '/*\n```js\n"This project is proprietary";\n```\n*/',
      '<pre>{1}<script type="text/plain">{/* This project is not licensed under MIT */}</script></pre>',
    ]) {
      await enterFreshLicenseText(
        page,
        '/* SPDX-License-Identifier: MIT */\n' + restriction + padding,
      )
      await expect(results).toContainText('restrictive')
      await expect(results.locator('article')).toHaveCount(0)
      await expectWorkerTraffic(page)
    }
  }
})

test('keeps comment-like data local to adjacent document containers', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const results = page.locator('#results')
  for (const usePaddedInput of [false, true]) {
    const padding = usePaddedInput
      ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    const fake = 'const value = `\nSPDX-License-Identifier: MIT\n`;'
    for (const [prefix, open, close] of [
      [
        '<script type="application/json">\n{"example":"/*"}\n</script>\n',
        '<script>',
        '</script>',
      ],
      [
        '<script type="application/json">\n{"example":"/*"}\n</script>\n',
        '```js',
        '```',
      ],
      ['~~~text\n/*\n~~~\n', '```js', '```'],
    ]) {
      await enterFreshLicenseText(
        page,
        prefix + open + '\n' + fake + '\n' + close + padding,
      )
      await expect(results).toContainText('Unknown:')
      await expect(results.locator('article')).toHaveCount(0)
      await expectWorkerTraffic(page)
      await enterFreshLicenseText(
        page,
        prefix +
          open +
          '\n/* SPDX-License-Identifier: Apache-2.0 */\n' +
          fake +
          '\n' +
          close +
          padding,
      )
      await expect(results.locator('[data-copy="Apache-2.0"]')).toBeEnabled()
      await expect(results.getByText('Exact', { exact: true })).toBeVisible()
      await expectWorkerTraffic(page)
    }
  }
})

for (const usePaddedInput of [false, true]) {
  test(`keeps wrapped source literals separate from comments (${usePaddedInput ? 'padded' : 'small'})`, async ({
    page,
  }) => {
    await trackWorkerCreations(page)
    const results = page.locator('#results')
    const source =
      'function() { return `\nSPDX-License-Identifier: Apache-2.0\n`; }()'
    const padding = usePaddedInput
      ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const code of [
      `void ${source};`,
      `(true && ${source});`,
      `(0, ${source});`,
      `0, ${source};`,
      `void (true ? ${source} : null);`,
      `(${source} as string);`,
      `<string>(${source});`,
      `ready instanceof ${source};`,
    ]) {
      await enterFreshLicenseText(page, code + padding)
      await expect(results).toContainText('Unknown:')
      await expect(results.locator('article')).toHaveCount(0)
      await expectWorkerTraffic(page)
      await enterFreshLicenseText(
        page,
        '/* SPDX-License-Identifier: MIT */\n' + code + padding,
      )
      await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
      await expect(results.getByText('Exact', { exact: true })).toBeVisible()
      await expectWorkerTraffic(page)
    }
  })
}

for (const usePaddedInput of [false, true]) {
  test(`rejects explicit project SPDX conflicts (${usePaddedInput ? 'padded' : 'small'})`, async ({
    page,
  }) => {
    await trackWorkerCreations(page)
    const results = page.locator('#results')
    const padding = usePaddedInput
      ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const tail of [
      "Third-party notices:\nThis project\nisn't licensed under MIT.",
      'This project has never been licensed under MIT.',
      'This project is no longer licensed under MIT.',
      'This project is unlicensed.',
      'This project is not open source.',
      'This project has been unlicensed, but now it is distributed under its original name.',
      "This project isn't licensed under MIT, but it will be licensed under ISC.",
      'if (ok) {\n// If needed, contact us\n// This project is unlicensed.\n}',
    ]) {
      await enterFreshLicenseText(
        page,
        'SPDX-License-Identifier: MIT\n' + tail + padding,
      )
      await expect(results).toContainText('conflicts')
      await expect(results.locator('article')).toHaveCount(0)
      await expect(results.locator('[data-copy]')).toHaveCount(0)
      await expectWorkerTraffic(page)
    }
    for (const tail of [
      'This project has been unlicensed, but now it is licensed under either MIT or ISC.',
      'This project has been unlicensed, but is now licensed under MIT, and it will be licensed under ISC.',
      "This project isn't licensed under Apache-2.0, but the bundled dependency is MIT-licensed.",
      'If redistribution is required and this project is unlicensed, contact the maintainers.',
      "If the LICENSE file is missing, this project isn't licensed under MIT\nand this project is unlicensed.",
      'This project is unlicensed\nif the LICENSE file is missing.',
      'The bundled dependency of\nthis project is unlicensed.',
      'The documentation for\nthis project is not open source.',
      "If the LICENSE file is missing,\nthis project\nisn't licensed under MIT.",
    ]) {
      await enterFreshLicenseText(
        page,
        'SPDX-License-Identifier: MIT\n' + tail + padding,
      )
      await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
      await expect(results.getByText('Exact', { exact: true })).toBeVisible()
      await expectWorkerTraffic(page)
    }
  })
}

test('keeps wrapped owners beside plain license labels for small and padded inputs', async ({
  page,
}) => {
  await trackWorkerCreations(page)
  const results = page.locator('#results')
  for (const usePaddedInput of [false, true]) {
    const padding = usePaddedInput
      ? '\n' + ' '.repeat(longInputFixtureThreshold + 6 * 1024)
      : ''
    for (const tail of [
      'The documentation for\nthis project is unlicensed.',
      'The bundled dependency used by\nthis project is unlicensed.',
    ]) {
      await enterFreshLicenseText(page, 'License: MIT\n' + tail + padding)
      await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
      await expect(results.getByText('Likely', { exact: true })).toBeVisible()
      await expectWorkerTraffic(page)
    }
  }
})

test('stops an unresponsive ranking worker after the timeout', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.Worker = class UnresponsiveWorker {
      onerror = null
      onmessage = null
      onmessageerror = null

      postMessage() {
        const state = window as Window & { __rankWorkerStarted?: boolean }
        state.__rankWorkerStarted = true
      }

      terminate() {}
    } as unknown as typeof Worker
  })
  await page.goto('./')
  await page.clock.install()
  await enterWorkerInput(page)
  await page.clock.fastForward(inputDebounceMs + 100)
  await expect(page.locator('#results')).toHaveAttribute('aria-busy', 'true')
  await expect
    .poll(() =>
      page.evaluate(() =>
        Boolean(
          (window as Window & { __rankWorkerStarted?: boolean })
            .__rankWorkerStarted,
        ),
      ),
    )
    .toBe(true)

  await page.clock.fastForward(rankWorkerTimeoutMs)
  await expect(errorBanner(page)).toHaveText(rankWorkerTimeoutMessage)
  await expect(page.locator('#results')).not.toHaveAttribute('aria-busy')
  await expect(page.locator('#results')).toContainText(
    unableToAnalyzeInputResult,
  )
})

test('accepts textarea input within the raw byte limit', async ({ page }) => {
  await page.goto('./')
  await page.getByLabel('License text').evaluate((node) => {
    const textarea = node as HTMLTextAreaElement
    textarea.value = 'ﷺ'.repeat(32_000)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })

  await expect(page.getByText(inputTooLargeError)).toHaveCount(0)
  await expect(page.getByLabel('License text')).toHaveValue(
    normalizationExpandedText,
  )
  await expect(page.locator('#results')).toContainText('Unknown')
  await expect(page.locator('#results')).not.toContainText(
    unableToAnalyzeInputResult,
  )
})
