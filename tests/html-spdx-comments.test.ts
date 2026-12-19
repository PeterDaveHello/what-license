import { describe, expect, it } from 'vitest'
import { detectSpdxIdentifier } from '../src/core/detect-spdx'
import { rankLicenses } from '../src/core/rank'
import {
  maskSpdxSource,
  spdxLineExpressions,
} from '../src/core/spdx-expression'
import { licenses } from '../src/data/licenses.generated'

const mit = '<!-- SPDX-License-Identifier: MIT -->'
const apache = '<!-- SPDX-License-Identifier: Apache-2.0 -->'
const head = `<head>${mit}</head>`
const knownIds = new Set(['MIT', 'Apache-2.0'])

describe('HTML SPDX comment boundaries', () => {
  it.each([
    ['plaintext', apache + '\n<plaintext>\n' + mit + '\n</plaintext>\n' + mit],
    ['noscript', '<noscript>\n' + mit + '\n</noscript>\n' + apache],
    ['noframes', '<noframes>\n' + mit + '\n</noframes>\n' + apache],
  ])('keeps only comments outside HTML %s', (_tag, document) => {
    const terms = '<!-- This project is proprietary. -->'
    const input =
      '<!doctype html>\n' + document.replace(mit, mit + '\n' + terms)
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }),
    ).toMatchObject({
      inputType: 'spdx-expression',
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
    expect(
      rankLicenses(terms + '\n' + input, licenses, { includeDiffs: false })
        .inputType,
    ).toBe('mixed-license-text')
  })

  it.each(['plaintext', 'noscript', 'noframes'])(
    'keeps real comments inside SVG %s',
    (tag) => {
      const input =
        '<!doctype html><svg><' + tag + '>' + mit + '</' + tag + '></svg>'
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }),
      ).toMatchObject({
        inputType: 'spdx-expression',
        spdxExpression: 'MIT',
        results: [{ licenseId: 'MIT', confidence: 'Exact' }],
      })
    },
  )

  it.each(['SPDX-License-Identifier: MIT', mit])(
    'ignores raw xmp data but retains adjacent file declarations (%#)',
    (data) => {
      const raw = '<xmp>\n' + data + '\n</xmp>'
      for (const document of [raw, apache + raw, raw + apache]) {
        const input = '<!doctype html>\n' + document
        const result = rankLicenses(input, licenses, { includeDiffs: false })
        if (document === raw) expect(result.results).toEqual([])
        else
          expect(result.results).toMatchObject([
            { licenseId: 'Apache-2.0', confidence: 'Exact' },
          ])
      }
    },
  )

  it.each(['', '\r\n'])(
    'does not treat iframe fallback data as HTML comments (%#)',
    (gap) => {
      const frame = '<IFRAME src="about:blank">' + gap + mit + gap + '</iframe>'
      expect(
        rankLicenses(frame, licenses, { includeDiffs: false }).results,
      ).toEqual([])
      for (const input of [apache + '\n' + frame, frame + apache]) {
        expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }),
        ).toMatchObject({
          inputType: 'spdx-expression',
          results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
        })
        const masked = maskSpdxSource(input)
        expect(masked).toHaveLength(input.length)
        expect(masked.indexOf(apache)).toBe(input.indexOf(apache))
        expect(maskSpdxSource(masked)).toBe(masked)
      }
    },
  )

  it('preserves a source comment between quoted iframe tag fragments', () => {
    const input =
      "printf '<iframe>example'\n# SPDX-License-Identifier: Apache-2.0\nprintf 'end</iframe>'"
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
  })

  it('does not insert a boundary before an ordinary comment', () => {
    const prefix = '<head><!-- ordinary comment -->'
    const input = prefix + mit + '</head>\n' + apache
    expect(maskSpdxSource(input, true)).toContain(prefix)
    expect(spdxLineExpressions(input)).toEqual(['MIT', 'Apache-2.0'])
  })

  it('recognizes a declaration directly inside the head', () => {
    expect(spdxLineExpressions(head)).toEqual(['MIT'])
    expect(rankLicenses(head, licenses, { includeDiffs: false })).toMatchObject(
      {
        inputType: 'spdx-expression',
        spdxExpression: 'MIT',
        results: [{ licenseId: 'MIT', confidence: 'Exact' }],
      },
    )
  })

  it.each([
    [
      'top-level Markdown code after an HTML comment',
      `${apache}\n\n    ${head}`,
      `<!doctype html><html><head></head><body>\nRelease notes\n<div>${mit}</div>\n</body></html>\n${apache}`,
      'MIT AND Apache-2.0',
    ],
    [
      'Markdown code after a closed HTML document',
      `<!doctype html><html><body>${apache}</body></html>\n\n    ${head}`,
      `<body>\nRelease notes\n\n    <div>${mit}</div>\n</body>\n${apache}`,
      'MIT AND Apache-2.0',
    ],
    [
      'indented Markdown example',
      `Here is an example:\n\n    ${head}\n\n${apache}`,
      `<!doctype html>\n<html>\n\n    ${head}\n</html>\n${apache}`,
      'MIT AND Apache-2.0',
    ],
    [
      'multiline source string',
      `# SPDX-License-Identifier: Apache-2.0\nexample = """\n${head}\n"""`,
      `# SPDX-License-Identifier: Apache-2.0\n${head}`,
      'Apache-2.0 AND MIT',
    ],
  ])('distinguishes %s from HTML', (_name, example, document, expression) => {
    expect(
      rankLicenses(example, licenses, { includeDiffs: false }),
    ).toMatchObject({
      inputType: 'spdx-expression',
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
    expect(
      rankLicenses(document, licenses, { includeDiffs: false }),
    ).toMatchObject({
      inputType: 'spdx-expression',
      spdxExpression: expression,
      results: [],
    })
  })

  it.each([
    [head + '\n' + apache, ['MIT', 'Apache-2.0']],
    [apache + '\r\n' + head, ['Apache-2.0', 'MIT']],
    [head + apache, ['MIT', 'Apache-2.0']],
    [
      `<main>Release notes\n\n    <div>${mit}</div>\n</main>\n${apache}`,
      ['MIT', 'Apache-2.0'],
    ],
    [
      head + '\n/* SPDX-License-Identifier: Apache-2.0 */',
      ['MIT', 'Apache-2.0'],
    ],
    [`<head><!-- header -->${mit}</head>\n${apache}`, ['MIT', 'Apache-2.0']],
    [`<head\n  >${mit}</head>\n${apache}`, ['MIT', 'Apache-2.0']],
  ] as const)('keeps both declarations in source order: %s', (input, ids) => {
    expect(spdxLineExpressions(input)).toEqual(ids)
    expect(detectSpdxIdentifier(input, knownIds)).toMatchObject({
      expression: ids.join(' AND '),
      hasConjunctiveExpression: true,
    })
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }),
    ).toMatchObject({
      inputType: 'spdx-expression',
      spdxExpression: ids.join(' AND '),
      results: [],
    })
  })

  it.each([
    ['attribute', `<div title="${head}"></div>`],
    ['script literal', `<script>const example = "${head}";</script>`],
    ['raw text', `<style>${head}</style>`],
    ['textarea', `<textarea>${head}</textarea>`],
    ['source literal', `const example = "${head}";`],
    ['source comment', `/* Example: ${head} */`],
    ['unclosed comment', '<head><!-- SPDX-License-Identifier: MIT'],
    ['prose example', `Example: ${head}`],
    ['visible example', `<p>Example: ${mit}</p>`],
    ['marked-up example', `<p>Example: <b>${mit}</b></p>`],
    ['code example', `<pre><code>${mit}</code></pre>`],
    ['Markdown example', `\`\`\`html\n${head}\n\`\`\``],
  ])('ignores %s beside a real declaration', (_name, example) => {
    expect(spdxLineExpressions(apache + '\n' + example)).toEqual(['Apache-2.0'])
  })
})
