import { describe, expect, it, vi } from 'vitest'
import { detectSpdxIdentifier } from '../src/core/detect-spdx'
import { rankLicenses } from '../src/core/rank'
import * as sourceLiterals from '../src/core/source-literals'
import {
  hasValidSpdxExpressionShape,
  hasSpdxIdToken,
  isSpdxExpressionOperator,
  isSpdxExpressionIdToken,
  isSpdxLikeIdToken,
  spdxLineExpressions,
} from '../src/core/spdx-expression'
import { licenses } from '../src/data/licenses.generated'
import { sourceLiteralCases } from './fixtures/source-code'

const knownIds = new Set(licenses.map((license) => license.licenseId))

const nearLimitTails = [
  [
    'ordinary notes',
    'ordinary note;',
    70_000,
    'also Apache-2.0 for this project',
  ],
  ['repeated IDs', 'MIT;', 200_000, ''],
  ['bounded fallback', 'x;', 300_000, 'also Apache-2.0 for this project'],
] as const

function semicolonInput(
  segment: string,
  count: number,
  suffix: string,
): string {
  return 'SPDX-License-Identifier: MIT; ' + segment.repeat(count) + suffix
}

describe.runIf(process.env.WHAT_LICENSE_PERF === '1')(
  'SPDX tail performance',
  () => {
    it.each(nearLimitTails)(
      'scans %s in under one second',
      (_name, segment, count, suffix) => {
        const input = semicolonInput(segment, count, suffix)
        const samples = Array.from({ length: 3 }, () => {
          const start = performance.now()
          const result = detectSpdxIdentifier(input, knownIds)
          const elapsed = performance.now() - start
          expect(result).toBeUndefined()
          return elapsed
        })
        expect(samples.sort((a, b) => a - b)[1]).toBeLessThan(1_000)
      },
    )
  },
)

describe('SPDX expression token helpers', () => {
  it('recognizes SPDX expression operators case-insensitively', () => {
    for (const token of [
      'AND',
      'OR',
      'WITH',
      'and',
      'or',
      'with',
      'And',
      'Or',
      'With',
    ]) {
      expect(isSpdxExpressionOperator(token), token).toBe(true)
    }
  })

  it('only accepts identifier-shaped non-operator tokens', () => {
    for (const token of [
      'MIT',
      'Apache-2.0',
      'GPL-2.0+',
      'LicenseRef-Custom',
      'DocumentRef-example:LicenseRef-Custom',
    ]) {
      expect(isSpdxExpressionIdToken(token), token).toBe(true)
    }

    for (const token of [
      'AND',
      'OR',
      'WITH',
      'and',
      '(',
      ')',
      '',
      '+',
      '.',
      ':',
      '---',
      '<MIT>',
    ]) {
      expect(isSpdxExpressionIdToken(token), token).toBe(false)
    }
  })

  it('requires complete custom SPDX reference tokens', () => {
    for (const token of [
      'LicenseRef-Custom',
      'LicenseRef-23',
      'DocumentRef-example:LicenseRef-Custom',
      'DocumentRef-spdx-tool-1.2:LicenseRef-MIT-Style-2',
    ]) {
      expect(isSpdxLikeIdToken(token, knownIds), token).toBe(true)
      expect(hasValidSpdxExpressionShape(token), token).toBe(true)
    }

    for (const token of [
      'LicenseRef-',
      'LicenseRef-Custom+Exception',
      'LicenseRef-foo:bar',
      'licenseref-Custom',
      'DocumentRef-guide',
      'DocumentRef-doc:Section-1',
      'DocumentRef-example+tool:LicenseRef-Custom',
      'DocumentRef-:LicenseRef-Custom',
      'DocumentRef-doc:LicenseRef-',
      'DocumentRef-doc:LicenseRef-Custom+Exception',
      'documentref-doc:LicenseRef-Custom',
      'DocumentRef-doc:licenseref-Custom',
      'DocumentRef-doc:LicenseRef-Custom:extra',
    ]) {
      expect(isSpdxLikeIdToken(token, knownIds), token).toBe(false)
      expect(hasValidSpdxExpressionShape(token), token).toBe(false)
    }
  })

  it('does not treat arbitrary product version tokens as SPDX-like IDs', () => {
    for (const token of [
      'Product-1.0',
      'Project-2.0',
      'Widget-2026.1',
      '3D-1.0',
      'AI-2.0',
      'US-1.0',
    ]) {
      expect(isSpdxLikeIdToken(token, knownIds), token).toBe(false)
      expect(hasSpdxIdToken(token, knownIds), token).toBe(false)
    }

    for (const token of [
      'SSPL-1.0',
      'sspl-1.0',
      'BUSL-1.1',
      'CC-BY-4.0',
      'CECILL-2.1',
      'Elastic-2.0',
      'NAIST-2003',
      'naist-2003',
      'OFL-1.1',
      'OSL-3.0',
      'osl-3.0',
      'PolyForm-Noncommercial-1.0.0',
      'W3C-20150513',
      'ZPL-2.1',
    ]) {
      expect(isSpdxLikeIdToken(token, knownIds), token).toBe(true)
      expect(hasSpdxIdToken(token, knownIds), token).toBe(true)
    }
  })

  it('rejects SPDX IDs with year-like suffixes in semicolon tails', () => {
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: MIT; NAIST-2003',
        knownIds,
      ),
    ).toBeUndefined()
  })
})

describe('SPDX identifier detection', () => {
  describe('inline declaration boundaries', () => {
    describe('bare SPDX source context', () => {
      it.each(['\n', '\r\n', '\r'])(
        'keeps prior source declarations across lines: %j',
        (newline) => {
          const input = [
            'SPDX-License-Identifier: MIT',
            'let x = 1;',
            '--x; /* SPDX-License-Identifier: Apache-2.0 */',
          ].join(newline)
          expect(spdxLineExpressions(input, knownIds)).toEqual([
            'MIT',
            'Apache-2.0',
          ])
          expect(
            rankLicenses(input, licenses, { includeDiffs: false }),
          ).toMatchObject({
            spdxExpression: 'MIT AND Apache-2.0',
            results: [],
          })
        },
      )

      it.each([
        'let x = 1;\n// note\n--x; /* SPDX-License-Identifier: Apache-2.0 */',
        'let x = 1;\n--x;\n--x; /* SPDX-License-Identifier: Apache-2.0 */',
        'let x = 1;\nfunction f() {\n--x; /* SPDX-License-Identifier: Apache-2.0 */ }',
        'let x = 1;\nconst f = () =>\n--x; /* SPDX-License-Identifier: Apache-2.0 */',
      ])('retains continuous confirmed source context: %s', (code) => {
        const input = 'SPDX-License-Identifier: MIT\n' + code
        expect(spdxLineExpressions(input, knownIds)).toEqual([
          'MIT',
          'Apache-2.0',
        ])
      })

      it.each([
        'x = 1;\n--x; /* SPDX-License-Identifier: Apache-2.0 */',
        '--Example; let x = 1;\n--x; /* SPDX-License-Identifier: Apache-2.0 */',
        '--Example;\n--x; let x = 1; /* SPDX-License-Identifier: Apache-2.0 */',
        '/* let x = 1; */\n--x; /* SPDX-License-Identifier: Apache-2.0 */',
        'Do not use this example.\nlet x = 1;\n--x; /* SPDX-License-Identifier: Apache-2.0 */',
      ])('does not bridge SQL or prose into confirmed source: %s', (code) => {
        const input = 'SPDX-License-Identifier: MIT\n' + code
        expect(spdxLineExpressions(input, knownIds)).toEqual(['MIT'])
        expect(detectSpdxIdentifier(input, knownIds)).toMatchObject({
          expression: 'MIT',
          hasCompoundExpression: false,
        })
      })

      it('does not erase comment openers from declaration tails', () => {
        const input =
          'SPDX-License-Identifier: MIT /*\nlet x = 1;\n--x; /* SPDX-License-Identifier: Apache-2.0 */'
        expect(spdxLineExpressions(input, knownIds)).toEqual(['MIT'])
      })

      it('analyzes repeated prefix decrements once per input', () => {
        const analyze = vi.spyOn(sourceLiterals, 'sourcePrefixDecrementStarts')
        try {
          const input =
            'SPDX-License-Identifier: MIT\nlet x = 32;\n' +
            '--x; /* SPDX-License-Identifier: Apache-2.0 */\n'.repeat(32)
          expect(spdxLineExpressions(input, knownIds)).toEqual([
            'MIT',
            ...Array<string>(32).fill('Apache-2.0'),
          ])
          expect(analyze).toHaveBeenCalledTimes(1)
        } finally {
          analyze.mockRestore()
        }
      })
    })

    it.each([
      'var value = 1; /* SPDX-License-Identifier: MIT */ ',
      'var value = 1; --value; /* SPDX-License-Identifier: MIT */ ',
    ])(
      'scans dense inline declarations without repeated source parsing: %s',
      (code) => {
        const input = code.repeat(1_000)
        const started = performance.now()
        expect(spdxLineExpressions(input, knownIds)).toEqual(
          Array(1_000).fill('MIT'),
        )
        expect(performance.now() - started).toBeLessThan(1_500)
      },
    )

    describe('source punctuation after inline comments', () => {
      it.each([
        'const x = 1 /* note */;',
        'const x = 1; /* note */',
        'const x = 1 /* first */ /* second */;',
        'const x = 1 /* note\n */;',
        'const x = 1 /* note */, y = 2;',
        'const x = 1 /* note */ + 2;',
        'const x = 2 /* note */ * 3;',
        'const x = 2 /* note */ - 1;',
      ])('retains declarations after source punctuation: %s', (code) => {
        const input =
          '/* SPDX-License-Identifier: MIT */ ' +
          code +
          ' /* SPDX-License-Identifier: Apache-2.0 */'
        expect(spdxLineExpressions(input, knownIds)).toEqual([
          'MIT',
          'Apache-2.0',
        ])
        expect(detectSpdxIdentifier(input, knownIds)).toMatchObject({
          expression: 'MIT AND Apache-2.0',
          ids: ['MIT', 'Apache-2.0'],
          hasCompoundExpression: true,
        })
      })

      it('does not rank a declaration after a source semicolon as MIT alone', () => {
        const input =
          '/* SPDX-License-Identifier: MIT */ const x = 1 /* note */; /* SPDX-License-Identifier: Apache-2.0 */'
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }),
        ).toMatchObject({
          inputType: 'spdx-expression',
          spdxExpression: 'MIT AND Apache-2.0',
          results: [],
        })
      })

      it.each([
        '; /* SPDX-License-Identifier: Apache-2.0 */',
        '; const x = 1 /* note */; /* SPDX-License-Identifier: Apache-2.0 */',
        '/* note */; const x = 1; /* SPDX-License-Identifier: Apache-2.0 */',
        'Do not use /* note */; /* SPDX-License-Identifier: Apache-2.0 */',
        '/* Example: const x = 1 /* note */; /* SPDX-License-Identifier: Apache-2.0 */',
        'const x = 1 /* note */; // Example: /* SPDX-License-Identifier: Apache-2.0 */',
      ])(
        'preserves comment and prose boundaries around punctuation: %s',
        (tail) => {
          const input = '/* SPDX-License-Identifier: MIT */ ' + tail
          expect(spdxLineExpressions(input, knownIds)).toEqual(['MIT'])
          expect(detectSpdxIdentifier(input, knownIds)).toMatchObject({
            expression: 'MIT',
            ids: ['MIT'],
            hasCompoundExpression: false,
          })
        },
      )
    })

    it.each([
      '/* SPDX-License-Identifier: MIT */ /* SPDX-License-Identifier: Apache-2.0 */',
      '/* SPDX-License-Identifier: MIT */\nconst x = 1; // SPDX-License-Identifier: Apache-2.0',
      '/* SPDX-License-Identifier: MIT */ let x = 1; --x; /* SPDX-License-Identifier: Apache-2.0 */',
    ])(
      'does not rank multiple declarations as one exact license: %s',
      (input) => {
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }),
        ).toMatchObject({
          inputType: 'spdx-expression',
          spdxExpression: 'MIT AND Apache-2.0',
          results: [],
        })
      },
    )

    it.each([
      '/* SPDX-License-Identifier: MIT */ /* SPDX-License-Identifier: Apache-2.0 */',
      '/* SPDX-License-Identifier: MIT *//* SPDX-License-Identifier: Apache-2.0 */',
      '/* SPDX-License-Identifier: MIT */\nconst x = 1; // SPDX-License-Identifier: Apache-2.0',
      '/* SPDX-License-Identifier: MIT */ const x = 1; /* SPDX-License-Identifier: Apache-2.0 */',
      '/* SPDX-License-Identifier: MIT */\n/* SPDX-License-Identifier: Apache-2.0 */',
      '/*\n * SPDX-License-Identifier: MIT\n */ /* SPDX-License-Identifier: Apache-2.0 */',
      '<!-- SPDX-License-Identifier: MIT --> <!-- SPDX-License-Identifier: Apache-2.0 -->',
      '/* SPDX-License-Identifier: MIT */ <!-- SPDX-License-Identifier: Apache-2.0 -->',
      'SPDX-License-Identifier: MIT\nconst x = 1; /* SPDX-License-Identifier: Apache-2.0 */',
      'const x = 1; /* SPDX-License-Identifier: MIT */ const y = 2; // SPDX-License-Identifier: Apache-2.0',
      '/* SPDX-License-Identifier: MIT */ let x = 1; x--; // SPDX-License-Identifier: Apache-2.0',
      '/* SPDX-License-Identifier: MIT */ let x = 1; --x; /* SPDX-License-Identifier: Apache-2.0 */',
      '/* SPDX-License-Identifier: MIT */ let x = 1; -- x; /* SPDX-License-Identifier: Apache-2.0 */',
      '/* SPDX-License-Identifier: MIT */ let x = 1;\n--x; /* SPDX-License-Identifier: Apache-2.0 */',
      '/* SPDX-License-Identifier: MIT */ let x = 1; const y = --x; /* SPDX-License-Identifier: Apache-2.0 */',
      '/* SPDX-License-Identifier: MIT */ let x = 1; (--x); /* SPDX-License-Identifier: Apache-2.0 */',
      '/* SPDX-License-Identifier: MIT */ const obj = { x: 1 }; --obj.x; /* SPDX-License-Identifier: Apache-2.0 */',
      '/* SPDX-License-Identifier: MIT */ function f(x) { --x; /* SPDX-License-Identifier: Apache-2.0 */ }',
      '/* SPDX-License-Identifier: MIT */ let x = 1; --/* note */x; /* SPDX-License-Identifier: Apache-2.0 */',
      'const x = `prefix ${1 /* SPDX-License-Identifier: MIT */ + 2 /* SPDX-License-Identifier: Apache-2.0 */}`;',
      '/* SPDX-License-Identifier: MIT */ const x = "/* SPDX-License-Identifier: ISC */"; // SPDX-License-Identifier: Apache-2.0',
      '<script>/* SPDX-License-Identifier: MIT */ const x = 1; // SPDX-License-Identifier: Apache-2.0\n</script>',
      '```js\n/* SPDX-License-Identifier: MIT */ const x = 1; // SPDX-License-Identifier: Apache-2.0\n```',
    ])('extracts every real declaration: %s', (input) => {
      expect(spdxLineExpressions(input, knownIds)).toEqual([
        'MIT',
        'Apache-2.0',
      ])
      expect(detectSpdxIdentifier(input, knownIds)).toMatchObject({
        expression: 'MIT AND Apache-2.0',
        ids: ['MIT', 'Apache-2.0'],
        hasCompoundExpression: true,
        hasConjunctiveExpression: true,
      })
    })

    it.each(['//', '///', '//!', '/**', '/*!', '<!--', '#', ';', '--', '-'])(
      'retains the supported comment shell after a closed comment: %s',
      (marker) => {
        const close = marker.startsWith('/*')
          ? ' */'
          : marker === '<!--'
            ? ' -->'
            : ''
        const input =
          '/* SPDX-License-Identifier: MIT */ ' +
          marker +
          ' SPDX-License-Identifier: Apache-2.0' +
          close
        expect(spdxLineExpressions(input, knownIds)).toEqual([
          'MIT',
          'Apache-2.0',
        ])
      },
    )

    it.each(['\n', '\r\n', '\r', '\u2028', '\u2029'])(
      'preserves source line terminators: %j',
      (newline) => {
        const input =
          '// SPDX-License-Identifier: MIT' +
          newline +
          'const x = 1; // SPDX-License-Identifier: Apache-2.0'
        expect(spdxLineExpressions(input, knownIds)).toEqual([
          'MIT',
          'Apache-2.0',
        ])
      },
    )

    it.each([
      'Do not use /* SPDX-License-Identifier: Apache-2.0 */',
      'Example: // SPDX-License-Identifier: Apache-2.0',
      'Example: <!-- SPDX-License-Identifier: Apache-2.0 -->',
      '/* Example: /* SPDX-License-Identifier: Apache-2.0 */',
      '// Example: */ /* SPDX-License-Identifier: Apache-2.0 */',
      '# Example: */ /* SPDX-License-Identifier: Apache-2.0 */',
      '; Example: */ /* SPDX-License-Identifier: Apache-2.0 */',
      '-- Example: */ /* SPDX-License-Identifier: Apache-2.0 */',
      '<!-- Example: */ /* SPDX-License-Identifier: Apache-2.0 */ -->',
      '/* Example: --> <!-- SPDX-License-Identifier: Apache-2.0 --> */',
      '/* Example:\n * const x = 1; // SPDX-License-Identifier: Apache-2.0\n */',
      '<!-- Example:\nconst x = 1; /* SPDX-License-Identifier: Apache-2.0 */\n-->',
      '-- Example; const x = 1; /* SPDX-License-Identifier: Apache-2.0 */',
      'x = 1; -- note; /* SPDX-License-Identifier: Apache-2.0 */',
      'x = 1;--note; /* SPDX-License-Identifier: Apache-2.0 */',
      'x = 1; --x; /* SPDX-License-Identifier: Apache-2.0 */',
      '--Example; const x = 1; --x; /* SPDX-License-Identifier: Apache-2.0 */',
      '--Example; const x = 1;\n--x; /* SPDX-License-Identifier: Apache-2.0 */',
      '/* let x = 1; */ --x; /* SPDX-License-Identifier: Apache-2.0 */',
      'x = 1; -- note; const x = 1; --x; /* SPDX-License-Identifier: Apache-2.0 */',
      '--Example;\n--x; const x = 1; /* SPDX-License-Identifier: Apache-2.0 */',
      '/* Example */ Do not use /* SPDX-License-Identifier: Apache-2.0 */',
      'const x = "/* SPDX-License-Identifier: Apache-2.0 */";',
      'const x = `/* SPDX-License-Identifier: Apache-2.0 */`;',
      'const x = /[/*] SPDX-License-Identifier: Apache-2.0/;',
      '<div title="/* SPDX-License-Identifier: Apache-2.0 */"></div>',
      '<script type="application/json">"/* SPDX-License-Identifier: Apache-2.0 */"</script>',
    ])(
      'does not promote prose or masked data into a declaration: %s',
      (tail) => {
        expect(spdxLineExpressions(tail, knownIds)).toEqual([])
        for (const separator of [' ', '\n']) {
          const input = '/* SPDX-License-Identifier: MIT */' + separator + tail
          expect(spdxLineExpressions(input, knownIds)).toEqual(['MIT'])
          expect(detectSpdxIdentifier(input, knownIds)).toMatchObject({
            expression: 'MIT',
            ids: ['MIT'],
            hasCompoundExpression: false,
          })
        }
      },
    )

    it.each(['Apache-2.0 OR', '', '[Apache-2.0]'])(
      'keeps malformed inline declarations instead of returning a single ID: %s',
      (expression) => {
        const input =
          '/* SPDX-License-Identifier: MIT */ /* SPDX-License-Identifier: ' +
          expression +
          ' */'
        expect(spdxLineExpressions(input, knownIds)).toEqual([
          'MIT',
          expression,
        ])
        expect(detectSpdxIdentifier(input, knownIds)).toBeUndefined()
      },
    )

    it('deduplicates repeated same-line declarations through the detector', () => {
      const input =
        '/* SPDX-License-Identifier: MIT */ /* SPDX-License-Identifier: mit */'
      expect(spdxLineExpressions(input, knownIds)).toEqual(['MIT', 'mit'])
      expect(detectSpdxIdentifier(input, knownIds)).toMatchObject({
        expression: 'MIT',
        ids: ['MIT'],
        hasCompoundExpression: false,
      })
    })
  })

  it.each(sourceLiteralCases)(
    'uses source operand boundaries for SPDX extraction: $name',
    ({ code }) => {
      expect(spdxLineExpressions(code, knownIds)).toEqual([])
      expect(detectSpdxIdentifier(code, knownIds)).toBeUndefined()
      expect(
        detectSpdxIdentifier(
          '/* SPDX-License-Identifier: MIT */\n' + code,
          knownIds,
        ),
      ).toMatchObject({
        expression: 'MIT',
        ids: ['MIT'],
        hasCompoundExpression: false,
      })
    },
  )

  it.each([
    'const a = 1; f();',
    'const a = 1; f("x;y");',
    'const a = 1; f(g());',
    'const a = 1; f("hello world");',
    'const a = 1;;',
  ])(
    'ignores quoted SPDX declarations after same-line source statements: %s',
    (prefix) => {
      const literal =
        prefix + ' const value = `\nSPDX-License-Identifier: MIT\n`;'
      expect(spdxLineExpressions(literal, knownIds)).toEqual([])
      expect(detectSpdxIdentifier(literal, knownIds)).toBeUndefined()
      expect(
        detectSpdxIdentifier(
          '/* SPDX-License-Identifier: Apache-2.0 */ ' + literal,
          knownIds,
        ),
      ).toMatchObject({ ids: ['Apache-2.0'], hasCompoundExpression: false })
    },
  )

  it.each([
    'const value = `\nSPDX-License-Identifier: MIT\n`;',
    'const value = `\n/* SPDX-License-Identifier: MIT */\n`;',
    'const value = `\n// SPDX-License-Identifier: MIT\n`;',
    'const value = `outer\n${`inner\nSPDX-License-Identifier: MIT\n`}\n`;',
    'const value =\n`\nSPDX-License-Identifier: MIT\n`;',
    'let value = r#"\nSPDX-License-Identifier: MIT\n"#;',
    'const char* value = R"tag(\nSPDX-License-Identifier: MIT\n)tag";',
  ])('ignores SPDX declarations inside source literals: %s', (input) => {
    expect(spdxLineExpressions(input, knownIds)).toEqual([])
    expect(detectSpdxIdentifier(input, knownIds)).toBeUndefined()
  })

  it.each(['\n', '\r\n', '\r'])(
    'keeps real SPDX declarations around multiline source literals: %j',
    (newline) => {
      const literal = [
        'const value = `',
        '// SPDX-License-Identifier: Apache-2.0',
        '`;',
      ].join(newline)
      const header = '/* SPDX-License-Identifier: MIT */'
      for (const input of [
        header + newline + literal,
        literal + newline + header,
      ]) {
        expect(spdxLineExpressions(input, knownIds)).toEqual(['MIT'])
        expect(detectSpdxIdentifier(input, knownIds)).toMatchObject({
          expression: 'MIT',
          ids: ['MIT'],
          hasCompoundExpression: false,
        })
      }
      expect(
        detectSpdxIdentifier(
          literal +
            newline +
            header +
            newline +
            '// SPDX-License-Identifier: Apache-2.0',
          knownIds,
        ),
      ).toMatchObject({
        ids: ['MIT', 'Apache-2.0'],
        hasCompoundExpression: true,
      })
    },
  )

  it.each([
    '/* SPDX-License-Identifier: MIT */',
    '// SPDX-License-Identifier: MIT',
  ])(
    'retains real SPDX comments inside multiline template expressions: %s',
    (comment) => {
      const input = ['const value = `', '${', comment, '1 }', '`;'].join('\n')
      expect(spdxLineExpressions(input, knownIds)).toEqual(['MIT'])
      expect(detectSpdxIdentifier(input, knownIds)).toMatchObject({
        expression: 'MIT',
        ids: ['MIT'],
      })
    },
  )

  it.each([
    '\n\n  SPDX-License-Identifier: MIT',
    '/*\n\n SPDX-License-Identifier: MIT */',
    '/*\r\n\r\n SPDX-License-Identifier: MIT */',
  ])('keeps wrapped declarations after blank-line padding: %s', (input) => {
    expect(spdxLineExpressions(input, knownIds)).toEqual(['MIT'])
  })

  it('scans dense blank-line input without repeated suffix scans', () => {
    const input = 'x\n' + '\n'.repeat(60_000) + 'x'
    const started = performance.now()
    expect(spdxLineExpressions(input, knownIds)).toEqual([])
    expect(performance.now() - started).toBeLessThan(1_500)
  })

  it('detects a standard SPDX license identifier line', () => {
    expect(
      detectSpdxIdentifier('SPDX-License-Identifier: MIT', knownIds),
    ).toMatchObject({
      expression: 'MIT',
      ids: ['MIT'],
    })
  })

  it('uses the current known ID set contents', () => {
    const mutableKnownIds = new Set(['MIT'])
    expect(
      detectSpdxIdentifier('SPDX-License-Identifier: mit', mutableKnownIds),
    ).toMatchObject({
      ids: ['MIT'],
      unsupportedIds: [],
    })
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: MIT; isc',
        mutableKnownIds,
      ),
    ).toMatchObject({
      ids: ['MIT'],
      unsupportedIds: [],
    })

    mutableKnownIds.add('Apache-2.0')
    mutableKnownIds.add('ISC')
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: apache-2.0',
        mutableKnownIds,
      ),
    ).toMatchObject({
      ids: ['Apache-2.0'],
      unsupportedIds: [],
    })

    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: MIT; isc',
        mutableKnownIds,
      ),
    ).toBeUndefined()

    mutableKnownIds.delete('MIT')
    mutableKnownIds.add('Zlib')
    expect(isSpdxLikeIdToken('zlib', mutableKnownIds)).toBe(true)
    expect(isSpdxLikeIdToken('mit', mutableKnownIds)).toBe(false)
    expect(
      detectSpdxIdentifier('SPDX-License-Identifier: zlib', mutableKnownIds),
    ).toMatchObject({
      ids: ['Zlib'],
      unsupportedIds: [],
    })

    const caseConflictingKnownIds = new Set(['Foo-Bar', 'foo-bar'])
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: foo-bar',
        caseConflictingKnownIds,
      ),
    ).toMatchObject({
      ids: ['foo-bar'],
      unsupportedIds: [],
    })

    caseConflictingKnownIds.delete('Foo-Bar')
    caseConflictingKnownIds.add('Foo-Bar')
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: foo-bar',
        caseConflictingKnownIds,
      ),
    ).toMatchObject({
      ids: ['Foo-Bar'],
      unsupportedIds: [],
    })
  })

  it('detects bare expressions with whitespace around parentheses', () => {
    expect(
      detectSpdxIdentifier('( MIT OR Apache-2.0 )', knownIds),
    ).toMatchObject({
      expression: '( MIT OR Apache-2.0 )',
      ids: ['MIT', 'Apache-2.0'],
      unsupportedIds: [],
      hasCompoundExpression: true,
    })
  })

  it('deduplicates repeated IDs in one expression', () => {
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: LicenseRef-Foo OR LicenseRef-Foo',
        knownIds,
      ),
    ).toMatchObject({
      ids: ['LicenseRef-Foo'],
      unsupportedIds: ['LicenseRef-Foo'],
      hasCompoundExpression: true,
    })
  })

  it('detects bare official SPDX IDs outside the support set', () => {
    expect(detectSpdxIdentifier('BSD-4-Clause', knownIds)).toMatchObject({
      expression: 'BSD-4-Clause',
      ids: ['BSD-4-Clause'],
      unsupportedIds: ['BSD-4-Clause'],
      hasCompoundExpression: false,
      hasConjunctiveExpression: false,
    })
    expect(detectSpdxIdentifier('bsd-4-clause', knownIds)).toMatchObject({
      expression: 'bsd-4-clause',
      ids: ['BSD-4-Clause'],
      unsupportedIds: ['BSD-4-Clause'],
      hasCompoundExpression: false,
      hasConjunctiveExpression: false,
    })
    expect(
      detectSpdxIdentifier('MIT AND BSD-4-Clause', knownIds),
    ).toMatchObject({
      expression: 'MIT AND BSD-4-Clause',
      ids: ['MIT', 'BSD-4-Clause'],
      unsupportedIds: ['BSD-4-Clause'],
      hasCompoundExpression: true,
      hasConjunctiveExpression: true,
    })
    expect(
      detectSpdxIdentifier('GPL-2.0-with-GCC-exception', knownIds),
    ).toMatchObject({
      expression: 'GPL-2.0-with-GCC-exception',
      ids: ['GPL-2.0-with-GCC-exception'],
      unsupportedIds: ['GPL-2.0-with-GCC-exception'],
      hasCompoundExpression: false,
      hasConjunctiveExpression: false,
    })
    expect(detectSpdxIdentifier('Not-A-License', knownIds)).toBeUndefined()
  })

  it('does not read SPDX identifiers from empty tags', () => {
    for (const input of [
      'SPDX-License-Identifier:',
      'SPDX-License-Identifier:\nMIT',
      'SPDX-License-Identifier: # MIT',
      'SPDX-License-Identifier: // MIT',
      'SPDX-License-Identifier: ; MIT',
      '/* SPDX-License-Identifier: */',
      'SPDX-License-Identifier: AND',
      'SPDX-License-Identifier: OR',
      'SPDX-License-Identifier: WITH',
      'SPDX-License-Identifier: (AND OR)',
      'SPDX-License-Identifier: <MIT>',
      'SPDX-License-Identifier: [MIT]',
      'SPDX-License-Identifier: {MIT}',
      'SPDX-License-Identifier: Copyright:',
      'SPDX-License-Identifier: DocumentRef-example:MIT',
      'SPDX-License-Identifier: MIT)',
      'SPDX-License-Identifier: (MIT',
      'SPDX-License-Identifier: (MIT OR)',
      'SPDX-License-Identifier: (OR MIT)',
      'SPDX-License-Identifier: MIT AND',
      'SPDX-License-Identifier: ---',
      'SPDX-License-Identifier: MIT OR ---',
      'SPDX-License-Identifier: MIT WITH ---',
      'SPDX-License-Identifier: MIT Apache-2.0',
      'SPDX-License-Identifier: DocumentRef-guide',
      'SPDX-License-Identifier: DocumentRef-doc:Section-1',
      'SPDX-License-Identifier: MIT WITH (Classpath-exception-2.0)',
      'SPDX-License-Identifier: (MIT) WITH Classpath-exception-2.0',
      'SPDX-License-Identifier: (MIT OR Apache-2.0) WITH Classpath-exception-2.0',
      'SPDX-License-Identifier: MIT WITH GPL-2.0-only',
      'SPDX-License-Identifier: MIT WITH LicenseRef-Custom',
      'SPDX-License-Identifier: MIT WITH LicenseRef-Custom+Exception',
      'SPDX-License-Identifier: MIT WITH Apache-2.0 WITH GPL-2.0-only',
      'SPDX-License-Identifier: MIT WITH GPL-2.0-with-GCC-exception',
      'SPDX-License-Identifier: MIT WITH MPL-2.0-no-copyleft-exception',
      'SPDX-License-Identifier: Classpath-exception-2.0',
      'SPDX-License-Identifier: MIT AND Classpath-exception-2.0',
      'SPDX-License-Identifier: LicenseRef-',
      'SPDX-License-Identifier: LicenseRef-Custom+Exception',
      'SPDX-License-Identifier: LicenseRef-foo:bar',
      'SPDX-License-Identifier: licenseref-Custom',
      'SPDX-License-Identifier: DocumentRef-example+tool:LicenseRef-Custom',
      'SPDX-License-Identifier: DocumentRef-:LicenseRef-Custom',
      'SPDX-License-Identifier: DocumentRef-doc:LicenseRef-',
      'SPDX-License-Identifier: DocumentRef-doc:LicenseRef-Custom+Exception',
      'SPDX-License-Identifier: documentref-doc:LicenseRef-Custom',
      'SPDX-License-Identifier: DocumentRef-doc:licenseref-Custom',
      'SPDX-License-Identifier: DocumentRef-doc:LicenseRef-Custom:extra',
    ]) {
      expect(detectSpdxIdentifier(input, knownIds), input).toBeUndefined()
    }
  })

  it('ignores prose that only mentions an SPDX tag', () => {
    expect(
      detectSpdxIdentifier('Do not use SPDX-License-Identifier: MIT', knownIds),
    ).toBeUndefined()
  })

  it('detects SPDX identifiers in comments', () => {
    for (const input of [
      '<!-- SPDX-License-Identifier: MIT --> Copyright 2026',
      '/* SPDX-License-Identifier: MIT */ Copyright 2026',
      '/** SPDX-License-Identifier: MIT */ Copyright 2026',
      '/// SPDX-License-Identifier: MIT',
      '//! SPDX-License-Identifier: MIT',
      '- SPDX-License-Identifier: MIT',
    ]) {
      expect(detectSpdxIdentifier(input, knownIds)).toMatchObject({
        expression: 'MIT',
        ids: ['MIT'],
        unsupportedIds: [],
        hasCompoundExpression: false,
      })
    }
  })

  it('trims inline comments after SPDX identifier lines', () => {
    for (const input of [
      'SPDX-License-Identifier: MIT # internal note',
      'SPDX-License-Identifier: MIT // internal note',
      'SPDX-License-Identifier: MIT ; internal note',
      'SPDX-License-Identifier: MIT -- internal note',
      'SPDX-License-Identifier: MIT; internal note',
      'SPDX-License-Identifier: MIT; internal note 2026',
      'SPDX-License-Identifier: MIT; internal-note-here',
      'SPDX-License-Identifier: MIT; issue-123',
      'SPDX-License-Identifier: MIT; note2',
      'SPDX-License-Identifier: MIT; TODO',
      'SPDX-License-Identifier: MIT; TODO-2026',
      'SPDX-License-Identifier: MIT; TODO internal note',
      'SPDX-License-Identifier: MIT; NOTE',
      'SPDX-License-Identifier: MIT; NOTE internal note',
      'SPDX-License-Identifier: MIT; NOTE, internal review',
      'SPDX-License-Identifier: MIT; additional license information',
      'SPDX-License-Identifier: MIT; also see LICENSE',
      'SPDX-License-Identifier: MIT; also see license file',
      'SPDX-License-Identifier: MIT; License, Terms Apply',
      'SPDX-License-Identifier: MIT; Acme, Corp',
      'SPDX-License-Identifier: MIT; Copyright, Holder',
      'SPDX-License-Identifier: MIT; ISC, Inc',
      'SPDX-License-Identifier: MIT; Zlib, Ltd',
      'SPDX-License-Identifier: MIT; INTERNAL, TESTING',
      'SPDX-License-Identifier: MIT; UnknownLicense, AnotherUnknown',
      'SPDX-License-Identifier: MIT; Foo, Bar',
      'SPDX-License-Identifier: MIT; Foo,',
      'SPDX-License-Identifier: MIT; ACME-2024',
      'SPDX-License-Identifier: MIT; TODO AND NOTE',
      'SPDX-License-Identifier: MIT; DocumentRef-guide',
      'SPDX-License-Identifier: MIT; Reference: DocumentRef-guide',
      'SPDX-License-Identifier: MIT; DocumentRef-doc:Section-1',
      'SPDX-License-Identifier: MIT; Apache-2.0 for dependencies',
      'SPDX-License-Identifier: MIT; Apache-2.0 for dependencies; ISC',
      'SPDX-License-Identifier: MIT; Apache-2.0 for package dependencies',
      'SPDX-License-Identifier: MIT; Apache-2.0 for the project dependencies',
      'SPDX-License-Identifier: MIT; Apache License 2.0 for source code dependencies',
      'SPDX-License-Identifier: MIT; also Apache-2.0 for dependencies',
      'SPDX-License-Identifier: MIT; also; Apache-2.0 for dependencies',
      'SPDX-License-Identifier: MIT; also Apache-2.0 for dependencies; ISC',
      'SPDX-License-Identifier: MIT; also; Apache-2.0 for dependencies; ISC',
      'SPDX-License-Identifier: MIT; also under Apache-2.0 for dependencies',
      'SPDX-License-Identifier: MIT; also licensed under Apache-2.0 for runtime dependencies',
      'SPDX-License-Identifier: MIT; also licensed under Apache License 2.0 for dependencies',
      'SPDX-License-Identifier: MIT; see also Apache-2.0 for dependencies',
      'SPDX-License-Identifier: MIT; Apache-2.0 with runtime dependencies',
      'SPDX-License-Identifier: MIT; Apache-2.0 (runtime dependency)',
      'SPDX-License-Identifier: MIT; Apache-2.0 and ISC for dependencies',
      'SPDX-License-Identifier: MIT; UTF-8',
      'SPDX-License-Identifier: MIT; RFC-2119',
      'SPDX-License-Identifier: MIT; ISO-639-1',
      'SPDX-License-Identifier: MIT-- internal note',
      'SPDX-License-Identifier: MIT// internal note',
      'SPDX-License-Identifier: MIT# internal note',
      'SPDX-License-Identifier: MIT /* internal note */',
      'SPDX-License-Identifier: MIT/* internal note */',
    ]) {
      expect(detectSpdxIdentifier(input, knownIds)).toMatchObject({
        expression: 'MIT',
        ids: ['MIT'],
        unsupportedIds: [],
        hasCompoundExpression: false,
      })
    }
  })

  it('trims inline comments after parenthesized SPDX expressions', () => {
    for (const input of [
      'SPDX-License-Identifier: (MIT OR Apache-2.0) # internal note',
      'SPDX-License-Identifier: (MIT OR Apache-2.0) // internal note',
      'SPDX-License-Identifier: (MIT OR Apache-2.0) ; internal note',
      'SPDX-License-Identifier: (MIT OR Apache-2.0) -- internal note',
      'SPDX-License-Identifier: (MIT OR Apache-2.0); internal note',
      'SPDX-License-Identifier: (MIT OR Apache-2.0)// internal note',
      'SPDX-License-Identifier: (MIT OR Apache-2.0)# internal note',
    ]) {
      expect(detectSpdxIdentifier(input, knownIds)).toMatchObject({
        expression: '(MIT OR Apache-2.0)',
        ids: ['MIT', 'Apache-2.0'],
        unsupportedIds: [],
        hasCompoundExpression: true,
      })
    }
  })

  it('rejects semicolon-separated SPDX IDs instead of trimming them', () => {
    for (const input of [
      'SPDX-License-Identifier: MIT; Apache-2.0',
      'SPDX-License-Identifier: MIT; and Apache-2.0',
      'SPDX-License-Identifier: MIT; or Apache-2.0',
      'SPDX-License-Identifier: MIT; with Classpath-exception-2.0',
      'SPDX-License-Identifier: MIT; Apache-2.0 (Apache License)',
      'SPDX-License-Identifier: MIT; Apache-2.0 OR ISC',
      'SPDX-License-Identifier: MIT; Apache-2.0 and ISC',
      'SPDX-License-Identifier: MIT; Zlib',
      'SPDX-License-Identifier: MIT; zlib',
      'SPDX-License-Identifier: MIT; Unlicense',
      'SPDX-License-Identifier: MIT; unlicense',
      'SPDX-License-Identifier: MIT; PostgreSQL',
      'SPDX-License-Identifier: MIT; postgresql',
      'SPDX-License-Identifier: MIT; Apache-2.0 WITH Classpath-exception-2.0',
      'SPDX-License-Identifier: MIT; Apache-2.0 WITH GPL-2.0-only',
      'SPDX-License-Identifier: MIT; Apache-2.0 AND ISC for dependencies',
      'SPDX-License-Identifier: MIT; Classpath-exception-2.0',
      'SPDX-License-Identifier: MIT; Apache-2.0; internal note',
      'SPDX-License-Identifier: MIT; Apache-2.0; ISC',
      'SPDX-License-Identifier: MIT; internal note; also Apache-2.0',
      'SPDX-License-Identifier: MIT; dual license; Apache-2.0',
      'SPDX-License-Identifier: MIT; dual licensed; Apache-2.0',
      'SPDX-License-Identifier: MIT; dual-licensed; Apache-2.0',
      'SPDX-License-Identifier: MIT; dual licensing; Apache-2.0',
      'SPDX-License-Identifier: MIT; additional license; Apache-2.0',
      'SPDX-License-Identifier: MIT; additional licenses; Apache-2.0',
      'SPDX-License-Identifier: MIT; additional licensing; Apache-2.0',
      'SPDX-License-Identifier: MIT; multiple licenses; Apache-2.0',
      'SPDX-License-Identifier: MIT; alternative licensing; Apache-2.0',
      'SPDX-License-Identifier: MIT; other licences; Apache-2.0',
      'SPDX-License-Identifier: MIT; alternatively licensed; Apache-2.0',
      'SPDX-License-Identifier: MIT; also available; ISC',
      'SPDX-License-Identifier: MIT; also Apache-2.0',
      'SPDX-License-Identifier: MIT; also; ISC',
      'SPDX-License-Identifier: MIT; also under Apache-2.0',
      'SPDX-License-Identifier: MIT; also under Apache 2.0',
      'SPDX-License-Identifier: MIT; also under BSD 3-Clause',
      'SPDX-License-Identifier: MIT; dual license; LicenseRef-',
      'SPDX-License-Identifier: MIT; dual license; DocumentRef-doc:LicenseRef-',
      'SPDX-License-Identifier: MIT; also licensed under Apache License 2.0',
      'SPDX-License-Identifier: MIT; also under; Apache License 2.0',
      'SPDX-License-Identifier: MIT; also licensed under Apache-2.0',
      'SPDX-License-Identifier: MIT; also released under Apache-2.0',
      'SPDX-License-Identifier: MIT; additional licenses Apache License 2.0',
      'SPDX-License-Identifier: MIT; additional licenses Creative Commons Zero v1.0 Universal',
      'SPDX-License-Identifier: MIT; dual license; Common Development and Distribution License 1.0',
      'SPDX-License-Identifier: MIT; alternatively licensed under Do What The F*ck You Want To Public License',
      'SPDX-License-Identifier: MIT; Apache-2.0 or later',
      'SPDX-License-Identifier: MIT; Apache-2.0 for dependencies and source code',
      'SPDX-License-Identifier: MIT; Apache-2.0 for dependencies and this project',
      'SPDX-License-Identifier: MIT; Apache-2.0 for dependencies and BSD-3-Clause for this project',
      'SPDX-License-Identifier: MIT; Apache License 2.0 for dependencies and BSD 3-Clause for source code',
      'SPDX-License-Identifier: MIT; Apache-2.0 for this project and runtime dependencies',
      'SPDX-License-Identifier: MIT; Apache-2.0 for dependencies; GPL-2.0 for this project',
      'SPDX-License-Identifier: MIT; Apache-2.0, ISC',
      'SPDX-License-Identifier: MIT; Not-A-License, ISC',
      'SPDX-License-Identifier: MIT; UnknownLicense, Apache-2.0',
      'SPDX-License-Identifier: Apache-2.0; MIT',
      'SPDX-License-Identifier: MIT; ISC',
      'SPDX-License-Identifier: MIT; Unlicense',
      'SPDX-License-Identifier: MIT; Not-A-License',
      'SPDX-License-Identifier: MIT; LicenseRef-Proprietary',
      'SPDX-License-Identifier: MIT; LicenseRef-',
      'SPDX-License-Identifier: MIT; DocumentRef-doc:LicenseRef-',
      'SPDX-License-Identifier: MIT; SSPL-1.0',
      'SPDX-License-Identifier: MIT; SSPL-1.0 (Server Side Public License)',
      'SPDX-License-Identifier: MIT; BUSL-1.1',
      'SPDX-License-Identifier: MIT; Elastic-2.0',
      'SPDX-License-Identifier: MIT; PolyForm-Noncommercial-1.0.0',
      'SPDX-License-Identifier: MIT; GPL-2.0+',
      'SPDX-License-Identifier: MIT; gpl-2.0+',
      'SPDX-License-Identifier: MIT; gpl-2.0+ (GNU General Public License)',
    ]) {
      expect(detectSpdxIdentifier(input, knownIds), input).toBeUndefined()
    }
  })

  it('trims semicolon notes before later license-looking text without secondary cues', () => {
    for (const input of [
      'SPDX-License-Identifier: MIT; internal note; Apache-2.0',
      'SPDX-License-Identifier: MIT; also internal note; Apache-2.0',
      'SPDX-License-Identifier: MIT; note; Apache License 2.0',
      'SPDX-License-Identifier: MIT; note; BSD 3-Clause',
      'SPDX-License-Identifier: MIT; see also; ISC',
    ]) {
      expect(detectSpdxIdentifier(input, knownIds), input).toMatchObject({
        expression: 'MIT',
        ids: ['MIT'],
        unsupportedIds: [],
        hasCompoundExpression: false,
      })
    }
  })

  it('scans repeated semicolon secondary-license cues without rescanning tails', () => {
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: MIT; ' + 'also; '.repeat(20_000),
        knownIds,
      ),
    ).toMatchObject({
      expression: 'MIT',
      ids: ['MIT'],
      unsupportedIds: [],
      hasCompoundExpression: false,
    })
  })

  it.each(nearLimitTails)(
    'rejects a near-limit semicolon tail with %s',
    (_name, segment, count, suffix) => {
      expect(
        detectSpdxIdentifier(semicolonInput(segment, count, suffix), knownIds),
      ).toBeUndefined()
    },
  )

  it('rejects unscanned secondary license tails after the semicolon scan limit', () => {
    for (const input of [
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(100)}also Apache-2.0`,
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(199)}also; Apache-2.0`,
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(200)}other licences; Apache-2.0`,
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(200)}also Apache-2.0; GPL-2.0 for dependencies`,
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(199)}also Apache-2.0 for dependencies; GPL-2.0 for this project`,
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(200)}Apache-2.0 for dependencies; ${'note; '.repeat(101)}also GPL-2.0`,
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(200)}Apache-2.0 for dependencies; ${'note; '.repeat(101)}also; GPL-2.0`,
    ]) {
      expect(detectSpdxIdentifier(input, knownIds), input).toBeUndefined()
    }
  })

  it('fails closed when a secondary license follows the fallback window', () => {
    const prefix = 'SPDX-License-Identifier: MIT; ' + 'note; '.repeat(100_200)

    for (const suffix of [
      'also Apache-2.0',
      '(also); Apache-2.0',
      '(also_); Apache-2.0',
      'dual-licensed under Apache-2.0',
      '_dual-license_terms under Apache-2.0',
    ]) {
      expect(detectSpdxIdentifier(prefix + suffix, knownIds)).toBeUndefined()
    }
  })

  it('fails closed when dependency scope exceeds the proof window', () => {
    const input =
      'SPDX-License-Identifier: MIT; ' +
      'note; '.repeat(100_100) +
      'also; ' +
      'Apache-2.0 for dependencies; ' +
      'note; '.repeat(100) +
      'GPL-2.0 for this project'

    expect(detectSpdxIdentifier(input, knownIds)).toBeUndefined()
  })

  it('fails closed when a dependency-only tail exceeds the proof window', () => {
    const input =
      'SPDX-License-Identifier: MIT; ' +
      'note; '.repeat(100_200) +
      'also; Apache-2.0 for dependencies'

    expect(detectSpdxIdentifier(input, knownIds)).toBeUndefined()
  })

  it('trims unscanned semicolon notes without secondary license tails', () => {
    for (const input of [
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(100)}internal note`,
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(100)}other Apache-2.0`,
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(200)}see also; ISC`,
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(200)}the second paragraph mentions Apache-2.0`,
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(100)}other Apache-2.0; ${'note; '.repeat(999)}`,
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(1_100)}other Apache-2.0`,
    ]) {
      expect(detectSpdxIdentifier(input, knownIds), input).toMatchObject({
        expression: 'MIT',
        ids: ['MIT'],
        unsupportedIds: [],
        hasCompoundExpression: false,
      })
    }
  })

  it('trims unscanned dependency-scoped license tails after the scan limit', () => {
    for (const input of [
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(100)}also Apache-2.0 for dependencies`,
      `SPDX-License-Identifier: MIT; also; ${'note; '.repeat(100)}Apache-2.0 for dependencies`,
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(199)}also; Apache-2.0 for dependencies`,
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(200)}also Apache-2.0 for dependencies`,
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(200)}also Apache-2.0 for dependencies; ISC`,
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(200)}also Apache-2.0 for dependencies; internal note`,
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(200)}also Apache-2.0 for dependencies; GPL-2.0 for dependencies`,
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(100)}also Apache-2.0 for dependencies; ${'note; '.repeat(999)}`,
    ]) {
      expect(detectSpdxIdentifier(input, knownIds), input).toMatchObject({
        expression: 'MIT',
        ids: ['MIT'],
        unsupportedIds: [],
        hasCompoundExpression: false,
      })
    }
  })

  it('accepts a dependency-scoped tail ending at the scan boundary', () => {
    const input =
      'SPDX-License-Identifier: MIT; ' +
      'note; '.repeat(100) +
      'Apache-2.0 for dependencies; ' +
      'note; '.repeat(99_999)

    expect(detectSpdxIdentifier(input, knownIds)).toMatchObject({
      expression: 'MIT',
      ids: ['MIT'],
      unsupportedIds: [],
      hasCompoundExpression: false,
    })
  })

  it('preserves tail semantics beyond the bounded fallback scan', () => {
    const longNotes = 'note; '.repeat(100_000)

    for (const input of [
      `SPDX-License-Identifier: MIT; ${'note; '.repeat(100)}other Apache-2.0; ${longNotes}`,
      `SPDX-License-Identifier: MIT; also; ${longNotes}Apache-2.0 for dependencies`,
    ]) {
      expect(detectSpdxIdentifier(input, knownIds), input).toMatchObject({
        expression: 'MIT',
        ids: ['MIT'],
        unsupportedIds: [],
        hasCompoundExpression: false,
      })
    }

    expect(
      detectSpdxIdentifier(
        `SPDX-License-Identifier: MIT; also; ${longNotes}Apache-2.0 for this project`,
        knownIds,
      ),
    ).toBeUndefined()
  })

  it('detects GNU or-later IDs without treating them as compound expressions', () => {
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: GPL-3.0-or-later',
        knownIds,
      ),
    ).toMatchObject({
      expression: 'GPL-3.0-or-later',
      ids: ['GPL-3.0-or-later'],
      unsupportedIds: [],
      hasCompoundExpression: false,
      hasWithException: false,
    })
  })

  it('deduplicates repeated SPDX lines after canonicalizing IDs', () => {
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: MIT\nSPDX-License-Identifier: mit',
        knownIds,
      ),
    ).toMatchObject({
      expression: 'MIT',
      ids: ['MIT'],
      unsupportedIds: [],
      hasCompoundExpression: false,
    })
  })

  it('keeps distinct SPDX expressions with the same IDs', () => {
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: MIT OR Apache-2.0\nSPDX-License-Identifier: MIT AND Apache-2.0',
        knownIds,
      ),
    ).toMatchObject({
      expression: '(MIT OR Apache-2.0) AND (MIT AND Apache-2.0)',
      ids: ['MIT', 'Apache-2.0'],
      unsupportedIds: [],
      hasCompoundExpression: true,
    })
  })

  it('deduplicates repeated SPDX expressions with different spacing', () => {
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: MIT OR Apache-2.0\nSPDX-License-Identifier: MIT  OR   apache-2.0',
        knownIds,
      ),
    ).toMatchObject({
      expression: 'MIT OR Apache-2.0',
      ids: ['MIT', 'Apache-2.0'],
      unsupportedIds: [],
      hasCompoundExpression: true,
    })
  })

  it('deduplicates repeated SPDX expressions with redundant outer parentheses', () => {
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: (MIT OR Apache-2.0)\nSPDX-License-Identifier: MIT OR Apache-2.0',
        knownIds,
      ),
    ).toMatchObject({
      expression: '(MIT OR Apache-2.0)',
      ids: ['MIT', 'Apache-2.0'],
      unsupportedIds: [],
      hasCompoundExpression: true,
    })
  })

  it('deduplicates repeated SPDX expressions with redundant operand parentheses', () => {
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: (MIT) OR Apache-2.0\nSPDX-License-Identifier: MIT OR Apache-2.0',
        knownIds,
      ),
    ).toMatchObject({
      expression: '(MIT) OR Apache-2.0',
      ids: ['MIT', 'Apache-2.0'],
      unsupportedIds: [],
      hasCompoundExpression: true,
    })
  })

  it('keeps distinct SPDX expressions with different internal grouping', () => {
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: MIT AND (Apache-2.0 OR BSD-2-Clause)\nSPDX-License-Identifier: MIT AND Apache-2.0 OR BSD-2-Clause',
        knownIds,
      ),
    ).toMatchObject({
      expression:
        '(MIT AND (Apache-2.0 OR BSD-2-Clause)) AND (MIT AND Apache-2.0 OR BSD-2-Clause)',
      ids: ['MIT', 'Apache-2.0', 'BSD-2-Clause'],
      unsupportedIds: [],
      hasCompoundExpression: true,
    })
  })

  it('deduplicates deeply nested outer parentheses', () => {
    const expression = '('.repeat(30_000) + 'MIT' + ')'.repeat(30_000)
    expect(
      detectSpdxIdentifier(
        `SPDX-License-Identifier: ${expression}\nSPDX-License-Identifier: mit`,
        knownIds,
      ),
    ).toMatchObject({
      ids: ['MIT'],
      unsupportedIds: [],
      hasCompoundExpression: false,
      hasConjunctiveExpression: false,
    })
  })

  it('deduplicates deeply nested operands within compound expressions', () => {
    const expression =
      '('.repeat(30_000) + 'MIT' + ')'.repeat(30_000) + ' OR Apache-2.0'
    expect(
      detectSpdxIdentifier(
        `SPDX-License-Identifier: ${expression}\nSPDX-License-Identifier: MIT OR apache-2.0`,
        knownIds,
      ),
    ).toMatchObject({
      ids: ['MIT', 'Apache-2.0'],
      unsupportedIds: [],
      hasCompoundExpression: true,
      hasConjunctiveExpression: false,
    })
  })

  it('removes mixed redundant wrappers without changing compound grouping', () => {
    const expression = '(((MIT) OR (Apache-2.0 AND ((BSD-2-Clause)))))'
    expect(
      detectSpdxIdentifier(
        `SPDX-License-Identifier: ${expression}\n` +
          'SPDX-License-Identifier: MIT OR (Apache-2.0 AND BSD-2-Clause)',
        knownIds,
      ),
    ).toMatchObject({
      expression,
      ids: ['MIT', 'Apache-2.0', 'BSD-2-Clause'],
      hasCompoundExpression: true,
      hasConjunctiveExpression: true,
    })
  })

  it('deduplicates repeated SPDX expressions before combining distinct ones', () => {
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: MIT OR Apache-2.0\nSPDX-License-Identifier: MIT  OR   apache-2.0\nSPDX-License-Identifier: MIT AND Apache-2.0',
        knownIds,
      ),
    ).toMatchObject({
      expression: '(MIT OR Apache-2.0) AND (MIT AND Apache-2.0)',
      ids: ['MIT', 'Apache-2.0'],
      unsupportedIds: [],
      hasCompoundExpression: true,
    })
  })

  it('deduplicates repeated SPDX WITH expressions with exception casing differences', () => {
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception\nSPDX-License-Identifier: apache-2.0 WITH llvm-exception',
        knownIds,
      ),
    ).toMatchObject({
      expression: 'Apache-2.0 WITH LLVM-exception',
      ids: ['Apache-2.0', 'LLVM-exception'],
      unsupportedIds: [],
      hasCompoundExpression: false,
      hasWithException: true,
    })
  })

  it('deduplicates repeated unsupported SPDX expressions with casing differences', () => {
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: Not-A-License\nSPDX-License-Identifier: not-a-license',
        knownIds,
      ),
    ).toMatchObject({
      expression: 'Not-A-License',
      ids: ['Not-A-License'],
      unsupportedIds: ['Not-A-License'],
      hasCompoundExpression: false,
    })
  })

  it('keeps distinct custom SPDX references with different casing', () => {
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: LicenseRef-Foo\nSPDX-License-Identifier: LicenseRef-foo',
        knownIds,
      ),
    ).toMatchObject({
      expression: 'LicenseRef-Foo AND LicenseRef-foo',
      ids: ['LicenseRef-Foo', 'LicenseRef-foo'],
      unsupportedIds: ['LicenseRef-Foo', 'LicenseRef-foo'],
      hasCompoundExpression: true,
    })
  })

  it('normalizes identifier casing to canonical SPDX IDs', () => {
    expect(
      detectSpdxIdentifier('SPDX-License-Identifier: mit', knownIds),
    ).toMatchObject({
      expression: 'mit',
      ids: ['MIT'],
    })
  })

  it('treats SPDX list IDs as case-insensitive SPDX-like tokens', () => {
    expect(isSpdxLikeIdToken('beerware')).toBe(true)
    expect(isSpdxLikeIdToken('vim')).toBe(true)
    expect(isSpdxLikeIdToken('w3c')).toBe(true)
  })

  it('keeps unsupported IDs from explicit SPDX lines', () => {
    expect(
      detectSpdxIdentifier('SPDX-License-Identifier: Not-A-License', knownIds),
    ).toMatchObject({
      expression: 'Not-A-License',
      ids: ['Not-A-License'],
      unsupportedIds: ['Not-A-License'],
      hasCompoundExpression: false,
      hasWithException: false,
    })
    expect(detectSpdxIdentifier('Not-A-License', knownIds)).toBeUndefined()
  })

  it('keeps LicenseRef IDs from explicit SPDX lines', () => {
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: DocumentRef-example:LicenseRef-Custom',
        knownIds,
      ),
    ).toMatchObject({
      expression: 'DocumentRef-example:LicenseRef-Custom',
      ids: ['DocumentRef-example:LicenseRef-Custom'],
      unsupportedIds: ['DocumentRef-example:LicenseRef-Custom'],
      hasCompoundExpression: false,
      hasWithException: false,
    })
  })

  it('does not treat double hyphens inside IDs as inline comments', () => {
    expect(
      detectSpdxIdentifier('SPDX-License-Identifier: MIT--custom', knownIds),
    ).toMatchObject({
      expression: 'MIT--custom',
      ids: ['MIT--custom'],
      unsupportedIds: ['MIT--custom'],
    })
  })

  it('keeps unsupported IDs and WITH exceptions out of exact single-license matches', () => {
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: MIT OR Not-A-License',
        knownIds,
      ),
    ).toMatchObject({
      expression: 'MIT OR Not-A-License',
      ids: ['MIT', 'Not-A-License'],
      unsupportedIds: ['Not-A-License'],
      hasCompoundExpression: true,
    })
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception',
        knownIds,
      ),
    ).toMatchObject({
      expression: 'Apache-2.0 WITH LLVM-exception',
      ids: ['Apache-2.0', 'LLVM-exception'],
      unsupportedIds: [],
      hasCompoundExpression: false,
      hasWithException: true,
    })
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: GPL-2.0-only WITH SHL-2.0',
        knownIds,
      ),
    ).toMatchObject({
      expression: 'GPL-2.0-only WITH SHL-2.0',
      ids: ['GPL-2.0-only', 'SHL-2.0'],
      unsupportedIds: [],
      hasCompoundExpression: false,
      hasWithException: true,
    })
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: MIT WITH Foo-exception',
        knownIds,
      ),
    ).toMatchObject({
      expression: 'MIT WITH Foo-exception',
      ids: ['MIT', 'Foo-exception'],
      unsupportedIds: [],
      hasCompoundExpression: false,
      hasWithException: true,
    })
  })

  it('rejects same-line SPDX IDs without an operator', () => {
    expect(
      detectSpdxIdentifier('SPDX-License-Identifier: MIT Apache-2.0', knownIds),
    ).toBeUndefined()
  })

  it('rejects multi-line SPDX input when any explicit line is malformed', () => {
    for (const input of [
      'SPDX-License-Identifier: MIT AND\nSPDX-License-Identifier: Apache-2.0',
      'SPDX-License-Identifier: [MIT]\nSPDX-License-Identifier: Apache-2.0',
      'SPDX-License-Identifier:\nSPDX-License-Identifier: MIT',
      'SPDX-License-Identifier: MIT\nSPDX-License-Identifier:',
      'SPDX-License-Identifier: MIT\nSPDX-License-Identifier: Apache-2.0 OR',
    ]) {
      expect(detectSpdxIdentifier(input, knownIds), input).toBeUndefined()
    }
  })

  it('marks conflicting repeated SPDX lines as compound input', () => {
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: MIT\nSPDX-License-Identifier: Apache-2.0',
        knownIds,
      ),
    ).toMatchObject({
      expression: 'MIT AND Apache-2.0',
      ids: ['MIT', 'Apache-2.0'],
      unsupportedIds: [],
      hasCompoundExpression: true,
    })
  })

  it('parenthesizes compound SPDX lines before combining them', () => {
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: MIT OR Apache-2.0' +
          String.fromCharCode(10) +
          'SPDX-License-Identifier: GPL-3.0-only',
        knownIds,
      ),
    ).toMatchObject({
      expression: '(MIT OR Apache-2.0) AND GPL-3.0-only',
      ids: ['MIT', 'Apache-2.0', 'GPL-3.0-only'],
      unsupportedIds: [],
      hasCompoundExpression: true,
    })
  })

  it('detects bare parenthesized SPDX compound expressions', () => {
    expect(detectSpdxIdentifier('(MIT OR Apache-2.0)', knownIds)).toMatchObject(
      {
        expression: '(MIT OR Apache-2.0)',
        ids: ['MIT', 'Apache-2.0'],
        unsupportedIds: [],
        hasCompoundExpression: true,
      },
    )

    expect(
      detectSpdxIdentifier('MIT AND (Apache-2.0 OR BSD-2-Clause)', knownIds),
    ).toMatchObject({
      expression: 'MIT AND (Apache-2.0 OR BSD-2-Clause)',
      ids: ['MIT', 'Apache-2.0', 'BSD-2-Clause'],
      unsupportedIds: [],
      hasCompoundExpression: true,
    })
  })

  it('detects SPDX expressions with lowercase compound operators', () => {
    expect(detectSpdxIdentifier('MIT or Apache-2.0', knownIds)).toMatchObject({
      expression: 'MIT or Apache-2.0',
      ids: ['MIT', 'Apache-2.0'],
      unsupportedIds: [],
      hasCompoundExpression: true,
    })
    expect(
      detectSpdxIdentifier(
        'SPDX-License-Identifier: MIT Or Apache-2.0',
        knownIds,
      ),
    ).toMatchObject({
      expression: 'MIT Or Apache-2.0',
      ids: ['MIT', 'Apache-2.0'],
      unsupportedIds: [],
      hasCompoundExpression: true,
    })
  })

  it('rejects invalid bare SPDX-like prose without ambiguous operator matching', () => {
    const input = 'MIT OR '.repeat(40) + '!'

    expect(detectSpdxIdentifier(input, knownIds)).toBeUndefined()
    expect(detectSpdxIdentifier('MIT or whatever', knownIds)).toBeUndefined()
  })

  it('detects bare WITH expressions as unsupported SPDX input', () => {
    expect(
      detectSpdxIdentifier('Apache-2.0 WITH LLVM-exception', knownIds),
    ).toMatchObject({
      expression: 'Apache-2.0 WITH LLVM-exception',
      ids: ['Apache-2.0', 'LLVM-exception'],
      unsupportedIds: [],
      hasCompoundExpression: false,
      hasWithException: true,
    })
    expect(
      detectSpdxIdentifier('Apache-2.0 with LLVM-exception', knownIds),
    ).toMatchObject({
      expression: 'Apache-2.0 with LLVM-exception',
      ids: ['Apache-2.0', 'LLVM-exception'],
      unsupportedIds: [],
      hasCompoundExpression: false,
      hasWithException: true,
    })
  })

  it('rejects bare WITH expressions with remaining unsupported IDs', () => {
    expect(
      detectSpdxIdentifier(
        'Apache-2.0 WITH LLVM-exception AND Not-A-License',
        knownIds,
      ),
    ).toBeUndefined()
  })

  it('detects plus-form legacy GNU identifiers', () => {
    for (const input of ['SPDX-License-Identifier: GPL-2.0+', 'GPL-2.0+']) {
      expect(detectSpdxIdentifier(input, knownIds)).toMatchObject({
        ids: ['GPL-2.0+'],
        unsupportedIds: [],
        hasCompoundExpression: false,
        hasWithException: false,
        legacyAlias: {
          legacyId: 'GPL-2.0+',
          candidates: ['GPL-2.0-or-later'],
        },
      })
    }
  })

  it('detects legacy GNU identifiers separately', () => {
    expect(
      detectSpdxIdentifier('SPDX-License-Identifier: GPL-2.0', knownIds)
        ?.legacyAlias,
    ).toMatchObject({
      legacyId: 'GPL-2.0',
      candidates: ['GPL-2.0-only', 'GPL-2.0-or-later'],
    })
  })
})
