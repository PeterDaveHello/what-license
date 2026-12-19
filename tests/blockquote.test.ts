import { describe, expect, it } from 'vitest'
import { licenses } from '../src/data/licenses.generated'
import {
  normalizeLoose,
  maskCompleteMarkdownQuote,
  normalizeStrict,
  tokenizeWords,
} from '../src/core/normalize'
import { rankLicenses } from '../src/core/rank'
import { scoreText } from '../src/core/score'

const mit = licenses.find((license) => license.licenseId === 'MIT')!.text

describe('complete Markdown blockquotes', () => {
  it.each(['\n', '\r\n', '\r'])(
    'preserves original offsets and line endings: %s',
    (newline) => {
      const input = '> First <year>' + newline + '> > Second > comparison'
      const masked = maskCompleteMarkdownQuote(input)
      expect(masked).toHaveLength(input.length)
      expect(masked).toBe(
        '  First <year>' + newline + '    Second > comparison',
      )
      expect(maskCompleteMarkdownQuote(masked)).toBe(masked)
    },
  )

  it.each(['    > ', '>> ', '>'])(
    'does not expand unsupported quote layouts: %s',
    (prefix) => {
      const input = mit
        .split('\n')
        .map((line) => prefix + line)
        .join('\n')
      expect(maskCompleteMarkdownQuote(input)).toBe(input)
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toEqual([])
    },
  )
  for (const newline of ['\n', '\r\n', '\r']) {
    it.each(['> ', ' > ', '   > ', '> > ', '>\t'])(
      `recognizes quoted MIT with ${JSON.stringify(newline)} and %s`,
      (prefix) => {
        const input = mit
          .split('\n')
          .map((line) => prefix + line)
          .join(newline)
        expect(normalizeLoose(input)).toBe(normalizeLoose(mit))
        expect(scoreText(input, mit)).toEqual({
          precision: 1,
          recall: 1,
          f1: 1,
        })
        const result = rankLicenses(input, licenses, { includeDiffs: false })
        expect(result.results[0]?.licenseId).toBe('MIT')
        expect(result.results[0]?.confidence).toBe('Exact')
        expect(result.results[0]?.flags.needsManualReview).toBe(false)
        expect(normalizeStrict(input)).toContain('>')
      },
    )
  }

  it('retains placeholders and bare quoted blank lines', () => {
    expect(
      normalizeLoose(
        '> Copyright <year> <copyright holders>\n>\n> Permission granted.',
      ),
    ).toBe('copyright <year> <copyright holders> permission granted')
  })

  it.each([
    'value > limit',
    'value\n> limit',
    'value\n>> limit',
    '>= limit\n> value',
    '    > value\n    > limit',
    '<div\n>value</div>',
  ])('preserves nonquote operators: %s', (input) => {
    expect(tokenizeWords(input)).toContain(input.includes('>>') ? '>>' : '>')
  })

  it.each([
    'You must not distribute this software.',
    'This project is proprietary.',
    'Redistribution of this software is prohibited.',
    'You must not\ndistribute this software.',
    'You must not distribute this software without paying a license fee.',
  ])('retains restrictions inside a complete quote: %s', (restriction) => {
    const input = `${mit}\n${restriction}`
      .split('\n')
      .map((line) => '> ' + line)
      .join('\n')
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results,
    ).toEqual([])
  })

  it('keeps template literal license data masked', () => {
    const input =
      'const example = `\n' +
      mit
        .split('\n')
        .map((line) => '> ' + line)
        .join('\n') +
      '\n`;'
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results,
    ).toEqual([])
  })

  it('preserves comparison signs inside quoted content', () => {
    expect(normalizeLoose('> value > limit\n> copyright <year>')).toBe(
      'value > limit copyright <year>',
    )
  })

  it('does not promote quoted fenced source data to license evidence', () => {
    const input =
      '> ```js\n> const license = "SPDX-License-Identifier: MIT";\n> ```'
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results,
    ).toEqual([])
  })
})
