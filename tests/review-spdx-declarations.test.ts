import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import {
  maskSpdxSource,
  spdxLineExpressions,
} from '../src/core/spdx-expression'
import { licenses } from '../src/data/licenses.generated'

const mit = 'SPDX-License-Identifier: MIT'
const apache = 'SPDX-License-Identifier: Apache-2.0'
const rank = (input: string) =>
  rankLicenses(input, licenses, { includeDiffs: false })

describe('project possessive SPDX body declarations', () => {
  it.each([
    [mit, "This project's license is Apache-2.0."],
    [
      ';;; ' + mit,
      'Release notes.\nThis project\u2019s license is Apache-2.0.',
    ],
  ])('reports the conflicting project license (%#)', (header, body) => {
    const result = rank(header + '\n' + body)
    expect(result.inputType).toBe('mixed-license-text')
    expect(result.spdxExpression).toBe('MIT')
    expect(result.results.map((entry) => entry.licenseId)).toEqual([
      'Apache-2.0',
    ])
  })

  it.each([
    "This project's license is MIT.",
    "This dependency's license is Apache-2.0.",
    "This project's license was Apache-2.0.",
    "For example:\nThis project's license is Apache-2.0.",
    "This project's license is Apache-2.0?",
  ])('keeps the SPDX header for %s', (body) => {
    const result = rank(mit + '\n' + body)
    expect(result.inputType).toBe('spdx-expression')
    expect(result.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })
})

describe('Lisp SPDX declaration prefixes', () => {
  const binding = '(defvar example "\n;;; ' + apache + '\n")'
  const afterRequire =
    "(require 'cl-lib)\n" + binding.replace('defvar', 'defconst')
  const message = '(message "see also:\n;;; ' + apache + '\nConfidential.")'

  it.each([
    ['; ' + mit + '\n' + binding, ['MIT']],
    ['; ' + mit + '\n' + binding.replace('defvar ', 'defvar\n '), ['MIT']],
    [binding.replace('(defvar ', '(\n DEFVAR ; binding name\r\n '), []],
    [message.replace('message ', 'message\r\n ') + ' ;;; ' + mit, ['MIT']],
    [binding, []],
    [binding.replace(';;; ', ''), []],
    [binding.replace(';;; ', '') + '\n' + mit, ['MIT']],
    [message.replace(';;; ', '') + ' ;; ' + mit, ['MIT']],
    [binding + '\n;;; ' + mit, ['MIT']],
    [binding + ' ;;; ' + mit, ['MIT']],
    [binding.replace('"\n', '"escaped \\" quote\n') + ' ;; ' + mit, ['MIT']],
    [message, []],
    [message + ' ;;; ' + mit, ['MIT']],
    ['(setq enabled t) ;;; ' + mit, ['MIT']],
    ['(setq enabled t) ; note ;;; ' + apache, []],
    [afterRequire, []],
    [afterRequire + ' ;;; ' + mit, ['MIT']],
    ['(defparameter *x* 1) #| " |# ;;; ' + mit, ['MIT']],
    [
      '#| preamble #| nested |# " |#\n' +
        binding +
        '\n#| #| nested |#\r\n" |#\n;;; ' +
        mit,
      ['MIT'],
    ],
    ['(message "#|") ; |# " \n;;; ' + mit, ['MIT']],
    ['; "\n' + message + '\n;;; ' + mit, ['MIT']],
    [
      '; ' + mit + '\n' + binding + ' ;;; SPDX-License-Identifier: ISC',
      ['MIT', 'ISC'],
    ],
  ] as const)(
    'takes declarations only outside a Lisp string (%#)',
    (input, ids) => {
      expect(spdxLineExpressions(input)).toEqual(ids)
      const result = rank(input)
      expect(result.spdxExpression).toBe(ids.join(' AND ') || undefined)
      if (ids.length === 0) expect(result.results).toEqual([])
      if (ids.length === 1)
        expect(result.results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
        })
    },
  )

  it('resumes after deeply nested block comments', () => {
    const depth = 16_384
    const block = '#|'.repeat(depth) + '"' + '|#'.repeat(depth)
    expect(spdxLineExpressions('(setq x t) ' + block + ' ;;; ' + mit)).toEqual([
      'MIT',
    ])
  })

  it.each(['?|', '?\\|', '?/'])(
    'keeps declarations around an Emacs Lisp character: %s',
    (literal) => {
      const input = `;;; ${mit}\n(require 'cl-lib)\n(defconst separator ${literal})\n;;; ${apache}`
      expect(spdxLineExpressions(input)).toEqual(['MIT', 'Apache-2.0'])
      expect(rank(input)).toMatchObject({
        inputType: 'spdx-expression',
        spdxExpression: 'MIT AND Apache-2.0',
        results: [],
      })
    },
  )

  it.each([
    ["(print '|#|) ;;; " + mit + '\n;;; ' + apache, ['MIT', 'Apache-2.0']],
    ['(print \'|escaped \\| "\n;;; ' + apache + '\n|) ;;; ' + mit, ['MIT']],
    ["(print '|ends in \\\\|) ;;; " + mit, ['MIT']],
    ['(print "| #| \\"") ;;; ' + mit, ['MIT']],
    [
      '#| Example:\n(defvar msg "\n;;; ' + apache + '\n")\n|#\n;;; ' + mit,
      ['MIT'],
    ],
    ['#| Example: #|\n;;; ' + apache + '\n|#\n|# ;;; ' + mit, ['MIT']],
    ['#| SPDX-License-Identifier: MIT |# ;;; ' + apache, ['MIT', 'Apache-2.0']],
    ['#|\r\nSPDX-FileCopyrightText: Example\r\n;;; ' + mit + '\r\n|#', ['MIT']],
    ['#|\n;;; ' + apache, []],
  ] as const)(
    'distinguishes Lisp symbols, headers and disabled examples (%#)',
    (body, ids) => {
      const form = body.startsWith('#|')
        ? '(defparameter *x* 1)'
        : '(defvar x "value")'
      const input = form + '\n' + body
      expect(spdxLineExpressions(input)).toEqual(ids)
      const result = rank(input)
      expect(result.spdxExpression).toBe(ids.join(' AND ') || undefined)
      if (ids.length === 1)
        expect(result).toMatchObject({
          inputType: 'spdx-expression',
          results: [{ licenseId: 'MIT', confidence: 'Exact' }],
        })
    },
  )

  it.each([
    '#| Commercial use is prohibited. |#',
    '#|\r\nFor non-commercial use only.\r\n|#',
    '#|\n' + mit + '\nCommercial use is prohibited.\n|#',
  ])(
    'retains the terms and boundaries of an ordinary Lisp comment (%#)',
    (block) => {
      const input = ';;; ' + mit + '\n(defvar x "value")\n' + block
      expect(maskSpdxSource(input)).toBe(input.replace('"value"', '       '))
      expect(rank(input)).toMatchObject({
        inputType: 'mixed-license-text',
        results: [],
      })
    },
  )

  it('preserves prose beside a disabled SPDX marker', () => {
    const input =
      '(defparameter *x* 1)\n#| Commercial use is prohibited.\n' +
      binding +
      '\n|#\n;;; ' +
      mit
    expect(maskSpdxSource(input)).toBe(
      input.replace(apache, ' '.repeat(apache.length)),
    )
    expect(spdxLineExpressions(input)).toEqual(['MIT'])
  })

  it('keeps a restriction after a disabled SPDX expression on the same line', () => {
    const field = apache + ' OR ISC'
    const input =
      ';;; ' +
      mit +
      '\n(defparameter *x* 1)\n#| Example:\n;;; ' +
      field +
      '; Commercial use is prohibited.\n|#'
    expect(maskSpdxSource(input)).toBe(
      input.replace(field, ' '.repeat(field.length)),
    )
    expect(rank(input)).toMatchObject({
      inputType: 'mixed-license-text',
      spdxExpression: 'MIT',
      results: [],
    })
  })

  it.each([
    ['  ;; ' + mit, mit, ['MIT']],
    [
      ';;;' + mit + '\n;; ' + apache,
      mit + '\n' + apache,
      ['MIT', 'Apache-2.0'],
    ],
    [mit + '\n;;;; ' + mit, mit + '\n' + mit, ['MIT', 'MIT']],
  ] as const)('agrees with bare declaration lines (%#)', (input, bare, ids) => {
    expect(spdxLineExpressions(input)).toEqual(ids)
    expect(rank(input)).toEqual(rank(bare))
  })

  it.each([
    'const notice = ";; ' + apache + '"',
    'const notice = `\n;;; ' + apache + '\n`',
    'doWork();; ' + apache,
    '(message + "example");;; ' + apache,
    "(require('cl-lib'));;; " + apache,
    "(require 'cl-lib');;; " + apache,
    '(setq + enabled);;; ' + apache,
    'const example = `\n' + binding + '\n`',
  ])('ignores a marker inside source code (%#)', (code) => {
    const input = code + '\n;; ' + mit
    expect(spdxLineExpressions(code)).toEqual([])
    expect(rank(code).spdxExpression).toBeUndefined()
    expect(spdxLineExpressions(input)).toEqual(['MIT'])
    expect(rank(input).spdxExpression).toBe('MIT')
  })
})
