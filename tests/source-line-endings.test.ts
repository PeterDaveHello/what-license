import { describe, expect, it } from 'vitest'
import { maskCodeLiterals, normalizeStrict } from '../src/core/normalize'
import { rankLicenses } from '../src/core/rank'
import { maskJavaScriptLiterals } from '../src/core/source-literals'
import { spdxLineExpressions } from '../src/core/spdx-expression'
import { licenses } from '../src/data/licenses.generated'
import {
  sourceLicenseRequirementExpressions,
  sourceRestrictiveMemberExpressions,
} from './fixtures/source-code'

const lineEndings = [
  { name: 'LF', newline: '\n' },
  { name: 'CRLF', newline: '\r\n' },
  { name: 'CR', newline: '\r' },
  { name: 'LS', newline: '\u2028' },
  { name: 'PS', newline: '\u2029' },
]

describe('JavaScript line terminator boundaries', () => {
  it.each(lineEndings)(
    'keeps requirement identifiers out of license text across $name',
    ({ newline }) => {
      for (const { code } of sourceLicenseRequirementExpressions) {
        const input = '// SPDX-License-Identifier: MIT' + newline + code
        const masked = maskCodeLiterals(input)
        expect(masked).toHaveLength(input.length)
        expect(masked.replace(/_+/g, ' ')).not.toMatch(
          /\b(?:requires?|needs?)\b/,
        )
        expect(maskCodeLiterals(masked)).toBe(masked)
        expect(spdxLineExpressions(input)).toEqual(['MIT'])
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toMatchObject([
          {
            licenseId: 'MIT',
            confidence: 'Exact',
            flags: { needsManualReview: false },
          },
        ])
        const restriction = '// This project is proprietary.'
        const restricted = input + newline + restriction
        expect(maskCodeLiterals(restricted).indexOf(restriction)).toBe(
          restricted.indexOf(restriction),
        )
        expect(
          rankLicenses(restricted, licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      }
    },
  )

  it.each(lineEndings)(
    'keeps restrictive member identifiers out of license text across $name',
    ({ newline }) => {
      for (const { code } of sourceRestrictiveMemberExpressions) {
        const input = '// SPDX-License-Identifier: MIT' + newline + code
        expect(maskCodeLiterals(input)).not.toContain('confidential')
        expect(spdxLineExpressions(input)).toEqual(['MIT'])
        const response = rankLicenses(input, licenses, { includeDiffs: false })
        expect(response.results).toHaveLength(1)
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
        for (const comment of [
          '// This project is proprietary.',
          '/* Confidential() */',
        ]) {
          const restricted = input + newline + comment
          expect(maskCodeLiterals(restricted).indexOf(comment)).toBe(
            restricted.indexOf(comment),
          )
          expect(
            rankLicenses(restricted, licenses, { includeDiffs: false }).results,
          ).toHaveLength(0)
        }
      }
    },
  )

  it.each(lineEndings)(
    'preserves SQL scope before member expressions across $name',
    ({ newline }) => {
      for (const separator of ['; ', ';' + newline]) {
        const input =
          '/* SPDX-License-Identifier: MIT */\n--Internal; Confidential' +
          separator +
          'api.confidential();'
        expect(maskCodeLiterals(input)).toBe(input)
        expect(
          maskCodeLiterals(input, { normalizeSourceLineEndings: true }),
        ).toBe(input)
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      }
    },
  )

  it('keeps literal SPDX data inside a restrictive member call masked', () => {
    const input =
      '// SPDX-License-Identifier: MIT\n' +
      'api.confidential("\u2028SPDX-License-Identifier: Apache-2.0\u2029");'
    const masked = maskCodeLiterals(input)
    expect(masked).toHaveLength(input.length)
    expect(masked).not.toContain('confidential')
    expect(masked).not.toContain('Apache-2.0')
    expect(maskCodeLiterals(masked)).toBe(masked)
    expect(spdxLineExpressions(input)).toEqual(['MIT'])
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results,
    ).toMatchObject([{ licenseId: 'MIT', confidence: 'Exact' }])
  })

  it.each(lineEndings)(
    'keeps comment-only restrictions across $name',
    ({ newline }) => {
      const input =
        '// SPDX-License-Identifier: MIT' +
        newline +
        '// This project is proprietary.'
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    },
  )

  it.each(lineEndings)(
    'extracts separate SPDX comments across $name',
    ({ newline }) => {
      const input = [
        '// SPDX-License-Identifier: MIT',
        '// SPDX-License-Identifier: Apache-2.0',
        'const value = 1;',
      ].join(newline)
      expect(spdxLineExpressions(input)).toEqual(['MIT', 'Apache-2.0'])
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).spdxExpression,
      ).toBe('MIT AND Apache-2.0')
    },
  )

  it.each(lineEndings)(
    'retains restrictive comments following SPDX across $name',
    ({ newline }) => {
      for (const restriction of [
        '// This project is proprietary.',
        '// This project is not licensed under MIT.',
      ]) {
        const input = [
          '// SPDX-License-Identifier: MIT',
          restriction,
          'const value = 1;',
        ].join(newline)
        const masked = maskCodeLiterals(input)
        expect(masked).toHaveLength(input.length)
        expect(masked.indexOf(restriction)).toBe(input.indexOf(restriction))
        expect(spdxLineExpressions(input)).toEqual(['MIT'])
        expect(normalizeStrict(input)).toContain(
          restriction.includes('proprietary')
            ? 'proprietary'
            : 'not licensed under mit',
        )
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      }
    },
  )

  it.each(lineEndings)(
    'retains restrictive comments preceding SPDX across $name',
    ({ newline }) => {
      const input = [
        '// This project is proprietary.',
        '// SPDX-License-Identifier: MIT',
        'const value = 1;',
      ].join(newline)
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    },
  )

  it.each(lineEndings)(
    'recognizes an SPDX comment following code across $name',
    ({ newline }) => {
      const input =
        'const value = "unrelated";' +
        newline +
        '// SPDX-License-Identifier: MIT'
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toMatchObject([{ licenseId: 'MIT', confidence: 'Exact' }])
    },
  )

  it.each(lineEndings)(
    'masks a Unicode-containing string after a leading $name comment',
    ({ newline }) => {
      const input =
        '// SPDX-License-Identifier: MIT' +
        newline +
        'const value = "\u2028SPDX-License-Identifier: Apache-2.0\u2029";'
      expect(maskJavaScriptLiterals(input)).not.toBeUndefined()
      expect(maskCodeLiterals(input)).not.toContain('Apache-2.0')
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toMatchObject([{ licenseId: 'MIT', confidence: 'Exact' }])
    },
  )

  it.each(
    lineEndings
      .slice(-2)
      .flatMap(({ name, newline }) =>
        ['"', "'", '`'].map((quote) => ({ name, newline, quote })),
      ),
  )(
    'keeps $quote literal data containing $name separate from comment boundaries',
    ({ newline, quote }) => {
      const source =
        'const value = ' +
        quote +
        newline +
        'SPDX-License-Identifier: Apache-2.0' +
        newline +
        quote +
        ';'
      const input = '/* SPDX-License-Identifier: MIT */\n' + source
      const masked = maskJavaScriptLiterals(input)
      expect(masked).toHaveLength(input.length)
      expect(masked).not.toContain('Apache-2.0')
      expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
      expect(spdxLineExpressions(source)).toEqual([])
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toMatchObject([{ licenseId: 'MIT', confidence: 'Exact' }])
    },
  )

  it.each(['\u0085', '\u00a0', '\v', '\f'])(
    'does not treat non-terminating whitespace %j as a new comment line',
    (whitespace) => {
      const input =
        '// ordinary note' +
        whitespace +
        '// SPDX-License-Identifier: MIT\nconst value = 1;'
      expect(spdxLineExpressions(input)).toEqual([])
    },
  )

  it.each(lineEndings.slice(-2))(
    'keeps genuine interpolated-template comments separated by $name',
    ({ newline }) => {
      const declaration = '// SPDX-License-Identifier: MIT'
      const restriction = '// This project is proprietary.'
      const input =
        'const value = `${\n' + declaration + newline + restriction + '\n1}`;'
      const masked = maskCodeLiterals(input)
      expect(masked).toHaveLength(input.length)
      expect(masked.indexOf(declaration)).toBe(input.indexOf(declaration))
      expect(masked.indexOf(restriction)).toBe(input.indexOf(restriction))
      expect(masked[input.indexOf(newline)]).toBe(newline)
      expect(maskCodeLiterals(masked)).toBe(masked)
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    },
  )

  it.each(lineEndings.slice(-2))(
    'recognizes source after leading comments and a shebang separated by $name',
    ({ newline }) => {
      for (const prefix of ['// ordinary note', '#!/usr/bin/env node']) {
        const input = [
          prefix,
          'const value = "SPDX-License-Identifier: Apache-2.0";',
          '// SPDX-License-Identifier: MIT',
        ].join(newline)
        expect(maskCodeLiterals(input)).not.toContain('Apache-2.0')
        expect(spdxLineExpressions(input)).toEqual(['MIT'])
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toMatchObject([{ licenseId: 'MIT', confidence: 'Exact' }])
      }
    },
  )

  it.each(lineEndings.slice(-2))(
    'preserves original container positions and $name comment boundaries',
    ({ newline }) => {
      const body =
        '// SPDX-License-Identifier: MIT' +
        newline +
        '// This project is proprietary.\nconst value = 1;'
      const containers = [
        '```js\n' + body + '\n```\nAFTER',
        '> ```js\n' +
          body
            .split('\n')
            .map((line) => '> ' + line)
            .join('\n') +
          '\n> ```\nAFTER',
        '<script>\n' + body + '\n</script>\nAFTER',
        '```html\n<script>\n' + body + '\n</script>\n```\nAFTER',
      ]
      for (const input of containers) {
        const masked = maskCodeLiterals(input)
        expect(masked).toHaveLength(input.length)
        expect(masked.indexOf('AFTER')).toBe(input.indexOf('AFTER'))
        expect(masked.indexOf('// This project')).toBe(
          input.indexOf('// This project'),
        )
        expect(masked[input.indexOf(newline)]).toBe(newline)
        expect(maskCodeLiterals(masked)).toBe(masked)
        expect(spdxLineExpressions(input)).toEqual(['MIT'])
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
        const grant = input.replace(
          'This project is proprietary.',
          'ordinary note',
        )
        expect(
          rankLicenses(grant, licenses, { includeDiffs: false }).results,
        ).toMatchObject([{ licenseId: 'MIT', confidence: 'Exact' }])
      }
    },
  )

  it.each(lineEndings.slice(-2))(
    'does not reinterpret ambiguous SQL comments at $name',
    ({ newline }) => {
      const input =
        '/* SPDX-License-Identifier: MIT */\n--Internal;' +
        newline +
        'const confidential = 1;'
      expect(maskCodeLiterals(input)).toBe(input)
      expect(
        maskCodeLiterals(input, { normalizeSourceLineEndings: true }),
      ).toBe(input)
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    },
  )

  it.each(lineEndings.slice(-2))(
    'does not rewrite $name in non-JavaScript input',
    ({ newline }) => {
      for (const input of [
        'MIT License' + newline + 'This project is proprietary.',
        '// SPDX-License-Identifier: MIT' +
          newline +
          '// This project is proprietary.\nint main() {}',
        '# SPDX-License-Identifier: MIT' +
          newline +
          '# This project is proprietary.\nprint(1)',
      ]) {
        expect(
          maskCodeLiterals(input, { normalizeSourceLineEndings: true }),
        ).toBe(maskCodeLiterals(input))
      }
    },
  )

  it('does not interpret escaped Unicode characters as line boundaries', () => {
    const source =
      'const value = "\\u2028SPDX-License-Identifier: Apache-2.0\\u2029";'
    expect(spdxLineExpressions(source)).toEqual([])
    expect(
      rankLicenses(source, licenses, { includeDiffs: false }).results,
    ).toHaveLength(0)
  })

  it.each(lineEndings.slice(-2))(
    'keeps quoted license labels as prose beside $name',
    ({ newline }) => {
      const input = 'License: "MIT"' + newline
      expect(maskJavaScriptLiterals(input)).toBeUndefined()
      expect(
        maskCodeLiterals(input, { normalizeSourceLineEndings: true }),
      ).toBe(input)
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toMatchObject([{ licenseId: 'MIT', confidence: 'Likely' }])
    },
  )
})
