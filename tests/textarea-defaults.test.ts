import { describe, expect, it } from 'vitest'
import { maskCodeLiterals } from '../src/core/normalize'
import { rankLicenses } from '../src/core/rank'
import { spdxLineExpressions } from '../src/core/spdx-expression'
import { licenses } from '../src/data/licenses.generated'

const declaration = 'SPDX-License-Identifier: MIT'
const outside = '<!-- SPDX-License-Identifier: Apache-2.0 -->'

describe('HTML textarea defaults', () => {
  it.each([
    ['html', []],
    ['jsx', ['MIT']],
  ] as const)(
    'uses the explicit %s fence language for the same form',
    (lang, ids) => {
      const form =
        '<form method="post"><textarea>{/* ' +
        declaration +
        ' */}</textarea></form>'
      const fence = ['~~~' + lang, form, '~~~'].join('\r\n')
      const comment = '<!-- SPDX-License-Identifier: ISC -->'
      const input = 'Example \u{1f600}\r\n' + fence + '\r\n' + comment
      expect(spdxLineExpressions(fence)).toEqual(ids)
      expect(spdxLineExpressions(comment + '\n' + fence)).toEqual([
        'ISC',
        ...ids,
      ])
      expect(spdxLineExpressions(input)).toEqual([...ids, 'ISC'])
      const masked = maskCodeLiterals(input)
      expect(masked).toHaveLength(input.length)
      expect(masked.indexOf(comment)).toBe(input.indexOf(comment))
      expect(maskCodeLiterals(masked)).toBe(masked)
      expect(spdxLineExpressions(masked)).toEqual([...ids, 'ISC'])
      if (lang === 'html') {
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results[0],
        ).toMatchObject({
          licenseId: 'ISC',
          confidence: 'Exact',
        })
      }
    },
  )

  it.each([
    ['multiline', '\n', '1 < 2'],
    ['inline siblings', '', '1 < 2'],
    ['multiline default', '\r\n', '\r\n1 < 2\r\n'],
  ])('keeps single-root HTML in document context: %s', (_name, gap, value) => {
    const body = '<p>{name}\nSPDX-License-Identifier: Apache-2.0\n</p>'
    const input =
      '<form><textarea>' + value + '</textarea>' + gap + body + gap + '</form>'
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    const masked = maskCodeLiterals(input)
    expect(masked.indexOf(body)).toBe(input.indexOf(body))
    expect(masked).not.toContain('1 < 2')
    expect(maskCodeLiterals(masked)).toBe(masked)
    expect(spdxLineExpressions(masked)).toEqual(['Apache-2.0'])
  })

  it('preserves HTML context around an empty textarea', () => {
    const body = '<p>{name}\nSPDX-License-Identifier: Apache-2.0\n</p>'
    const input = '<!doctype html><textarea></textarea>\n' + body
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    expect(maskCodeLiterals(input)).toContain(body)
    expect(spdxLineExpressions('<textarea></textarea>\n' + body)).toEqual([
      'Apache-2.0',
    ])
    expect(spdxLineExpressions('const view = ' + body)).toEqual([])
  })

  it('keeps an immediately following inline comment separate from the field', () => {
    const input = '<textarea>1 < 2</textarea>' + outside
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    const masked = maskCodeLiterals(input)
    expect(masked.indexOf(outside)).toBe(input.indexOf(outside))
    expect(spdxLineExpressions(masked)).toEqual(['Apache-2.0'])
  })

  it('treats JSX-looking comments in an HTML default as data, not source', () => {
    const field = '<textarea>{/* ' + declaration + ' */}</textarea>'
    expect(spdxLineExpressions(outside + '\n' + field)).toEqual(['Apache-2.0'])
    expect(spdxLineExpressions('const field = ' + field)).toEqual(['MIT'])
    expect(spdxLineExpressions(outside + '\nconst field = ' + field)).toEqual([
      'Apache-2.0',
      'MIT',
    ])
    const jsx = field.replace('<textarea>', '<textarea value={name}>')
    expect(spdxLineExpressions(outside + '\n' + jsx)).toEqual([
      'Apache-2.0',
      'MIT',
    ])
  })

  it.each([
    ['<!-- A form -->', []],
    ['<!-- SPDX-License-Identifier: ISC -->', ['ISC']],
  ] as const)('keeps root text alongside HTML markup: %s', (comment, ids) => {
    const field = '<textarea>{/* ' + declaration + ' */}</textarea>'
    const input = [comment, field, 'Footer'].join('\n')
    const { results } = rankLicenses(input, licenses, { includeDiffs: false })
    expect(
      results.map(({ licenseId, confidence }) => [licenseId, confidence]),
    ).toEqual(ids.map((id) => [id, 'Exact']))
    expect(spdxLineExpressions(input)).toEqual(ids)
    const jsx = [comment, 'const field = ' + field, 'Footer'].join('\n')
    expect(spdxLineExpressions(jsx)).toEqual([...ids, 'MIT'])
  })

  it('does not enter textarea mode for a quoted tag mention before a real control', () => {
    const prose = 'Use the `<textarea>` element:\n\n'
    const input =
      prose + '<textarea name="example">\n' + declaration + '\n</textarea>'
    expect(spdxLineExpressions(input)).toEqual([])
    expect(maskCodeLiterals(input)).toHaveLength(input.length)
    expect(spdxLineExpressions(prose + declaration)).toEqual(['MIT'])
    const withOffsets =
      'Example \u{1f600}: ' + input.replaceAll('\n', '\r\n') + '\r\n' + outside
    for (const separateContainers of [false, true]) {
      const masked = maskCodeLiterals(withOffsets, { separateContainers })
      expect(masked).toHaveLength(withOffsets.length)
      expect(masked).not.toContain(declaration)
      expect(masked.indexOf(outside)).toBe(withOffsets.indexOf(outside))
      if (!separateContainers) expect(maskCodeLiterals(masked)).toBe(masked)
    }
  })

  it.each([
    ['bare declaration', '<textarea>\n' + declaration + '\n</textarea>'],
    [
      'quoted markup and attributes',
      '<TEXTAREA title="</textarea>">' +
        '\r\n"<section>\r\n<!-- ' +
        declaration +
        ' -->\r\n</section>"\r\n' +
        '</TeXtArEa >',
    ],
    [
      'template content',
      '<template><textarea>\n' + declaration + '\n</textarea></template>',
    ],
    ['unclosed control', '<form><textarea>\r\n<!-- ' + declaration + ' -->'],
    [
      'unclosed inline HTML control',
      '<!doctype html>Default: <textarea>\n' + declaration,
    ],
    [
      'unclosed inline control after markup',
      '<label>Example</label> Default: <textarea>\n' + declaration,
    ],
    ['self-closing slash ignored in HTML', '<textarea/>\n' + declaration],
  ])(
    'masks %s while preserving offsets and outside comments',
    (_name, html) => {
      const input = outside + '\r\n' + html
      const masked = maskCodeLiterals(input)
      expect(masked).not.toContain(declaration)
      expect(masked).toHaveLength(input.length)
      expect(masked.match(/[\r\n]/g)).toEqual(input.match(/[\r\n]/g))
      expect(maskCodeLiterals(masked)).toBe(masked)
      expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    },
  )

  it('ignores complete license text in a default but ranks the following comment', () => {
    const mit = licenses.find((license) => license.licenseId === 'MIT')!.text
    const html = '<textarea>\n' + mit + '\n</textarea>'
    expect(
      rankLicenses(html, licenses, { includeDiffs: false }).results,
    ).toEqual([])
    const input = html + '\n' + outside
    expect(maskCodeLiterals(input).indexOf(outside)).toBe(
      input.indexOf(outside),
    )
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results[0],
    ).toMatchObject({
      licenseId: 'Apache-2.0',
      confidence: 'Exact',
    })
  })

  it('ends a default at its parsed closing tag even inside quoted example HTML', () => {
    const input = '<textarea>"<div title=\'</textarea>\'>"\n' + outside
    expect(maskCodeLiterals(input)).not.toContain('<div title=')
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
  })

  it.each([
    [
      'prose mention',
      'Use the <textarea> element to enter a value.\n' + declaration,
    ],
    [
      'prose mention after a comment',
      '<!-- notes -->\nUse the <textarea> element to enter a value.\n' +
        declaration,
    ],
    [
      'quoted tag names in prose',
      'Start with "<textarea>".\n' + declaration + '\nEnd with "</textarea>".',
    ],
    [
      'tag in an HTML attribute',
      '<div title="<textarea>">\n' + declaration + '\n</div>',
    ],
    [
      'escaped markup',
      '&lt;textarea&gt;\n' + declaration + '\n&lt;/textarea&gt;',
    ],
    ['HTML comment', '<!-- <textarea>\n' + declaration + '\n</textarea> -->'],
    ['visible prose', '<p>\n' + declaration + '\n</p>'],
    [
      'foreign element',
      '<svg><textarea>\n' + declaration + '\n</textarea></svg>',
    ],
    ['source comment', '/* <textarea>\n' + declaration + '\n</textarea> */'],
    [
      'JSX expression',
      'const field = <textarea>{/* ' + declaration + ' */}</textarea>',
    ],
    [
      'unclosed tag in a source string',
      'const tag = "<textarea>";\n// ' + declaration,
    ],
  ])('preserves the declaration in %s', (_name, input) => {
    expect(maskCodeLiterals(input)).toContain(declaration)
    expect(spdxLineExpressions(input)).toEqual(['MIT'])
  })
})
