import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import {
  maskSpdxSource,
  spdxLineExpressions,
} from '../src/core/spdx-expression'
import { licenses } from '../src/data/licenses.generated'
import { renderResponse } from '../src/ui/render'

const sample = '    // SPDX-License-Identifier: Apache-2.0'
const example = 'Example:\n\n' + sample
const header = '// SPDX-License-Identifier: MIT'
const mitGrant = 'Licensed under the MIT License.'
const mitBlock = ['    ' + header, '    // ' + mitGrant]
const labeledMit = ['Example:', '', ...mitBlock, '', ''].join('\n')
const apache = '// SPDX-License-Identifier: Apache-2.0'
const rank = (input: string) =>
  rankLicenses(input, licenses, { includeDiffs: false })

describe('single-line SPDX examples', () => {
  it.each(['', '// ', '# ', '/* FIELD */', '<!-- FIELD -->'])(
    'uses the same declaration grammar for the example as for real fields (%j)',
    (shell) => {
      const field = 'SPDX-License-Identifier: MIT'
      const line = shell.includes('FIELD')
        ? shell.replace('FIELD', field)
        : shell + field
      for (const newline of ['\n', '\r\n', '\r']) {
        const example = 'Example:' + newline + line
        expect(spdxLineExpressions(example)).toEqual([])
        expect(rank(example).results).toEqual([])
        for (const input of [
          apache + newline + example,
          example + newline + apache,
        ]) {
          expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
          expect(rank(input)).toMatchObject(rank(apache))
          const masked = maskSpdxSource(input)
          expect(maskSpdxSource(masked)).toBe(masked)
        }
      }
    },
  )

  it('keeps declarations after a different paragraph or executable JS label', () => {
    for (const prefix of [
      'Example:\nRelease notes.\n',
      'function start() {\nExample:\n',
    ]) {
      const input =
        prefix +
        header +
        (prefix.startsWith('function') ? '\nreturn 1;\n}' : '')
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
    }
  })

  it.each(['# Example:', '// Example:', '**Example:**', 'For example:'])(
    'limits %s to one field without hiding subsequent project terms',
    (label) => {
      const text = [
        label,
        header,
        apache,
        'Commercial use is prohibited.',
      ].join('\n')
      expect(spdxLineExpressions(text)).toEqual(['Apache-2.0'])
      expect(rank(text)).toMatchObject({
        inputType: 'mixed-license-text',
        results: [],
      })
    },
  )

  it('does not turn labels in fenced source into prose captions', () => {
    for (const [lang, signature] of [
      ['js', 'function run()'],
      ['c', 'int run()'],
    ]) {
      const input = [
        '~~~' + lang,
        signature + ' {',
        'Example:',
        header,
        'return 0;',
        '}',
        '~~~',
      ].join('\n')
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
    }
  })

  it.each(['const x = 1;', 'int main() { return 0; }'])(
    'keeps a comment caption distinct from an executable label in %s',
    (source) => {
      const input = [
        '/*',
        'Example:',
        '# SPDX-License-Identifier: ISC',
        '*/',
        header,
        source,
      ].join('\n')
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
      expect(rank(input)).toMatchObject(rank(header))
    },
  )
})

describe('labeled Markdown indented code', () => {
  it.each([
    ['indented', sample],
    ['fenced', '~~~js\n' + apache + '\n~~~'],
  ])(
    'uses the visible label only for the adjacent %s block',
    (_name, block) => {
      const real = '~~~js\n' + header + '\n~~~'
      for (const label of ['Example:', '**Example:**', '**Example**:']) {
        const input = [label, block, real].join('\n\n')
        expect(spdxLineExpressions(input)).toEqual(['MIT'])
        expect(rank(input)).toEqual(rank(header))
        for (const prefix of [label + '\n\nNotes.', '> ' + label]) {
          const independent = prefix + '\n\n' + block
          expect(spdxLineExpressions(independent)).toEqual(['Apache-2.0'])
          expect(rank(independent)).toEqual(rank(apache))
        }
      }
      expect(rank('**Not an example:**\n\n' + block)).toEqual(rank(apache))
    },
  )

  it.each([
    ['without a fence', apache],
    ['with an unrelated later fence', apache + '\n\n~~~text\nnotes\n~~~'],
    [
      'with the real header in a separate source fence',
      '~~~js\n' + apache + '\n~~~',
    ],
  ])('offers only Apache for copying %s', (_name, tail) => {
    const input = labeledMit + tail
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    const result = rank(input)
    expect(result).toMatchObject({
      inputType: 'spdx-expression',
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
    const container = document.createElement('div')
    renderResponse(container, result)
    expect(
      Array.from(container.querySelectorAll('button[data-copy]'), (button) =>
        button.getAttribute('data-copy'),
      ),
    ).toEqual(['Apache-2.0'])
  })

  it('blanks only the example and preserves line offsets', () => {
    const lines = ['Example:', '', ...mitBlock, '', mitGrant, apache]
    const masked = maskSpdxSource(lines.join('\r\n'))
    expect(masked).toBe(
      [
        'Example:',
        '',
        '.'.padEnd(mitBlock[0].length),
        ' '.repeat(mitBlock[1].length),
        '',
        mitGrant,
        apache,
      ].join('\r\n'),
    )
  })

  it.each([
    [mitGrant, ['MIT']],
    ['Commercial use is prohibited.', []],
  ] as const)('retains the independent paragraph: %s', (paragraph, ids) => {
    const result = rank(apache + '\n\n' + labeledMit + paragraph)
    expect(result.inputType).toBe('mixed-license-text')
    expect(result.spdxExpression).toBe('Apache-2.0')
    expect(result.results.map((entry) => entry.licenseId)).toEqual(ids)
  })

  it.each([
    ['without a fence', ''],
    ['with an unrelated later fence', '\n\n~~~text\nnotes\n~~~'],
  ])('ignores the example %s', (_name, suffix) => {
    const input = example + suffix
    expect.soft(spdxLineExpressions(input)).toEqual([])
    expect(rank(input).spdxExpression).toBeUndefined()
  })

  it.each([
    ['before the example', header + '\n\n' + example],
    ['after the example', example + '\n\n' + header],
    [
      'in ordinary indented source',
      '// Example:\nfunction run() {\n\n    ' + header + '\n}',
    ],
  ])('keeps the real header %s', (_name, input) => {
    expect.soft(spdxLineExpressions(input)).toEqual(['MIT'])
    expect(rank(input)).toMatchObject({
      inputType: 'spdx-expression',
      spdxExpression: 'MIT',
      results: [{ licenseId: 'MIT', confidence: 'Exact' }],
    })
  })
})
