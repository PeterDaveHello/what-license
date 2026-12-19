import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import {
  readSpdxDeclaration,
  spdxLineExpressions,
} from '../src/core/spdx-expression'
import { licenses } from '../src/data/licenses.generated'

const field = 'SPDX-License-Identifier: '
const rank = (input: string) =>
  rankLicenses(input, licenses, { includeDiffs: false })

describe('hash-prefixed SPDX declarations', () => {
  it.each([
    ['#', 'MIT', '##', 'Apache-2.0'],
    ['##', 'Apache-2.0', '#', 'MIT'],
  ])('preserves shell header order (%#)', (a, first, b, second) => {
    const input = `#!/bin/sh\r\n${a} ${field}${first}\r\n${b} ${field}${second}`
    expect(spdxLineExpressions(input)).toEqual([first, second])
    expect(rank(input)).toMatchObject({
      inputType: 'spdx-expression',
      spdxExpression: first + ' AND ' + second,
      results: [],
    })
  })

  it('keeps wrapper offsets local and retains the terms after a wrapped field', () => {
    const prefix = '// \u{1f4cc}\r\n'
    const line = '/* ' + field + 'MIT */ Commercial use is prohibited.'
    const source = prefix + line
    const wrapped = readSpdxDeclaration(source, prefix.length)
    expect(wrapped).toEqual({
      marker: '/*',
      wrapper: '*/',
      valueStart: source.indexOf('MIT'),
      value: 'MIT */ Commercial use is prohibited.',
    })
    const input = source + '\n## ' + field + 'MIT'
    expect(spdxLineExpressions(input)).toEqual(['MIT', 'MIT'])
    const result = rank(input)
    expect(result).toMatchObject({
      inputType: 'mixed-license-text',
      spdxExpression: 'MIT',
    })
    expect(
      result.results.some(({ confidence }) => confidence === 'Exact'),
    ).toBe(false)
  })

  it.each([
    'MIT',
    'MIT OR Apache-2.0',
    'MIT AND',
    'LicenseRef-Local',
    'MIT ; Commercial use is prohibited.',
    "MIT\nThis project's license is Apache-2.0.",
  ])(
    'treats the declaration and its remaining body like a single hash: %s',
    (value) => {
      const single = '# ' + field + value
      const repeated = '### ' + field + value
      expect(spdxLineExpressions(repeated)).toEqual(spdxLineExpressions(single))
      expect(rank(repeated)).toEqual(rank(single))
    },
  )

  describe.each(['#', '##'])('%s header context', (hash) => {
    const header = hash + ' ' + field + 'MIT'
    it.each([
      hash + ' Example: ' + field + 'MIT',
      'Example: ' + header,
      'Example:\n' + header,
      '### Example:\r\n\r\n' + header,
      'echo "' + header + '"',
      'Example:\n```sh\n' + header + '\n```',
      '> Sample:\n> ~~~sh\n> ' + header + '\n> ~~~',
    ])('does not promote an example to a declaration (%#)', (example) => {
      expect(spdxLineExpressions(example)).toEqual([])
      const sample = rank(example)
      expect(sample.spdxExpression).toBeUndefined()
      expect(
        sample.results.some(({ confidence }) => confidence === 'Exact'),
      ).toBe(false)
      const input = example + '\n## ' + field + 'Apache-2.0'
      expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
      expect(rank(input)).toMatchObject({
        spdxExpression: 'Apache-2.0',
        results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
      })
    })

    it('keeps an actual shell comment in a source fence', () => {
      const source = '~~~sh\n' + header + '\n~~~'
      expect(spdxLineExpressions(source)).toEqual(['MIT'])
      expect(rank(source)).toMatchObject({
        spdxExpression: 'MIT',
        results: [{ licenseId: 'MIT', confidence: 'Exact' }],
      })
    })
  })
})

describe('Lisp SPDX declaration boundaries', () => {
  const symbol = '(|\n;;; ' + field + 'MIT\n|)'
  it.each([
    "(defparameter *example* '(rx " + symbol + '))',
    "(defparameter *example* ' ; quoted list\n (rx " + symbol + '))',
    '(defparameter *example* (quote (rx ' + symbol + ')))',
    "(require 'rx)\n(defvar example '(nested (rx " + symbol + ')))',
    '(defvar example "(require \'rx)")\n(rx ' + symbol + ')',
    "(defvar example t) ; (require 'rx)\n(rx " + symbol + ')',
    "(defvar example '(require 'rx))\n(rx " + symbol + ')',
    '(defparameter *example* (rx (| name with \\|\n;;; ' + field + 'MIT\n|)))',
  ])(
    'does not read a field inside a closed Common Lisp symbol (%#)',
    (form) => {
      const input = form + '\n;;; ' + field + 'Apache-2.0'
      expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
      expect(rank(input)).toMatchObject({
        spdxExpression: 'Apache-2.0',
        results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
      })
    },
  )

  it.each([
    "(require ; feature\n 'rx)\n(rx (|\n;;; " +
      field +
      'MIT\n digit (seq "a" "b")))',
    '(defconst pattern (rx (| "yes" "no"))) ;;; ' + field + 'MIT',
  ])('keeps comments around an evaluated rx alternative (%#)', (form) => {
    const input = form + '\n;;; ' + field + 'Apache-2.0'
    expect(spdxLineExpressions(input)).toEqual(['MIT', 'Apache-2.0'])
    expect(rank(input)).toMatchObject({
      spdxExpression: 'MIT AND Apache-2.0',
      results: [],
    })
  })

  it.each(['|', 'or'])('keeps declarations around an rx %s form', (op) => {
    const input = `;;; ${field}MIT\n(require 'rx)\n(rx (${op} "yes" "no"))\n;;; ${field}Apache-2.0`
    expect(spdxLineExpressions(input)).toEqual(['MIT', 'Apache-2.0'])
    expect(rank(input)).toMatchObject({
      inputType: 'spdx-expression',
      spdxExpression: 'MIT AND Apache-2.0',
      results: [],
    })
  })

  it.each([
    "(print '|escaped \\|\n;;; " + field + 'MIT\n|)',
    String.raw`(print #\|)`,
    '#| Example:\n#| nested |#\n;;; ' + field + 'MIT\n|#',
  ])('keeps Common Lisp reader syntax outside rx (%#)', (form) => {
    const input =
      '(rx (seq (| "a" "b")))\n' + form + '\n;;; ' + field + 'Apache-2.0'
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    expect(rank(input)).toMatchObject({
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
  })
})
