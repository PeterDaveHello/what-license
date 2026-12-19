import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import {
  maskSpdxSource,
  spdxLineExpressions,
} from '../src/core/spdx-expression'
import { licenses } from '../src/data/licenses.generated'

const mit = 'SPDX-License-Identifier: MIT'
const apache = '<!-- SPDX-License-Identifier: Apache-2.0 -->'
const restriction =
  'Distribution of this software requires prior written permission.'
const rank = (text: string) =>
  rankLicenses(text, licenses, { includeDiffs: false })
const exactApache = {
  inputType: 'spdx-expression',
  spdxExpression: 'Apache-2.0',
  results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
}

describe('HTML notice ownership', () => {
  const header = '// Licensed under the MIT License.'
  const block = '<pre><code>' + header + '</code></pre>'
  const outer = '<!-- Licensed under the Apache License, Version 2.0. -->'
  const ids = (input: string) => rank(input).results.map((r) => r.licenseId)

  it.each(['<p>Example:</p>', '<p>Example:'])(
    'attributes a labeled HTML source example to %s only',
    (label) => {
      const example = label + block
      expect(ids(outer)).toEqual(['Apache-2.0'])
      expect(ids(example)).toEqual([])
      for (const input of [example + '\n' + outer, outer + '\n' + example]) {
        expect(rank(input).results).toEqual(rank(outer).results)
        expect(maskSpdxSource(input).indexOf(outer)).toBe(input.indexOf(outer))
      }
    },
  )

  it.each([
    '<p>Example:</p>',
    '<p>Example:',
    '<p class="label"><strong>Example:</strong></p>',
    '<h3>For <em>samples</em>:</h3>',
  ])('keeps the outer Apache SPDX comment beside %s', (label) => {
    const example = block.replace('<pre>', '<pre class="source">')
    for (const input of [
      apache + '\n' + label + example,
      label + example + '\n' + apache,
      label + apache + example,
    ]) {
      const masked = maskSpdxSource(input)
      expect(masked.indexOf(apache)).toBe(input.indexOf(apache))
      expect(masked).not.toContain(header)
      expect(maskSpdxSource(masked)).toBe(masked)
      expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
      expect(rank(input)).toMatchObject(exactApache)
    }
  })

  it('retains trailing comments inside an implicitly closed label paragraph', () => {
    const gap = '<!-- note -->\r\n' + apache + '\r\n'
    const input = '<p><strong>Example:</strong>\r\n' + gap + block
    const masked = maskSpdxSource(input)
    expect(masked.indexOf(gap)).toBe(input.indexOf(gap))
    expect(masked).not.toContain(header)
    expect(rank(input)).toMatchObject(exactApache)
  })

  it.each([
    '<strong hidden>Example:</strong>',
    '<em aria-hidden="true">Example:</em>',
    '<!-- Example: -->',
    'Example:<img src="sample.png">',
  ])('does not infer a visible label from %s', (label) => {
    for (const close of ['</p>', '']) {
      const masked = maskSpdxSource('<p>' + label + close + block)
      expect(masked).toContain(header)
      expect(maskSpdxSource(masked)).toContain(header)
    }
  })

  it.each([
    header,
    block,
    '```js\n' + header + '\n```',
    '<p>Example:</p><p>Current file:</p>' + block,
    '<p>Current file:' + block,
    '<p>Example:<p>Current file:' + block,
    '<p>Example:</p>' + block + block,
    'const view = <><p>Example:</p><pre>{\n/* Licensed under the MIT License. */\nvalue}</pre></>;',
  ])('retains an independent source header: %s', (input) => {
    expect(ids(input)).toEqual(['MIT'])
  })

  it.each([
    ['noembed', '<NOEMBED>\r\n/* ' + mit + ' */\r\n</noembed>'],
    [
      'CSS string',
      '<style>p { content: "a\\\n/* ' + mit + ' */\\\nb"; }</style>',
    ],
    ['unclosed style', '<style>p { content: "a\\\n/* ' + mit + ' */\\\nb"; }'],
  ])('excludes SPDX and natural headers in %s data', (_, input) => {
    for (const data of [
      input,
      input.replace(mit, 'Licensed under the MIT License.'),
    ]) {
      expect(spdxLineExpressions(data)).toEqual([])
      expect(ids(data)).toEqual([])
      const mixed = data + '\n' + apache
      const masked = maskSpdxSource(mixed)
      expect(masked.indexOf(apache)).toBe(mixed.indexOf(apache))
      expect(maskSpdxSource(masked)).toBe(masked)
      expect(spdxLineExpressions(mixed)).toEqual(['Apache-2.0'])
      expect(rank(mixed)).toMatchObject(exactApache)
    }
  })

  it.each(['\n', '\r\n', '\r'])(
    'keeps real CSS comments after a continued string (%j)',
    (nl) => {
      const css =
        "<style>\n/* don't pair this quote */\np { content: 'a\\" +
        nl +
        '/* ' +
        mit +
        ' */\\' +
        nl +
        "b'; }\n"
      const real = '/* SPDX-License-Identifier: Apache-2.0 */'
      expect(spdxLineExpressions(css + real + '\n</style>')).toEqual([
        'Apache-2.0',
      ])
      expect(rank(css + real + '\n</style>')).toMatchObject(exactApache)
      expect(
        ids(css + '/* Licensed under the ISC License. */\n</style>'),
      ).toEqual(['ISC'])
    },
  )
})

describe('HTML SPDX examples', () => {
  it.each([
    ['\n', ''],
    ['\r\n', ' The guide continues.'],
  ])('excludes a closed example embedded in prose: %j %j', (newline, tail) => {
    const before = 'For example: <code>' + newline
    const field = `<!-- ${mit} -->`
    const after = newline + '(end of example)</code>' + tail
    const example = before + field + after
    expect(spdxLineExpressions(example)).toEqual([])
    expect(rank(example).results).toEqual([])
    const input = example + newline + apache
    expect(maskSpdxSource(input)).toBe(
      before + ' '.repeat(field.length) + after + newline + apache,
    )
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    expect(rank(input)).toMatchObject(exactApache)
  })

  it.each([
    ['For example: "<code>"', apache, '(end of example)"</code>"'],
    [
      "const open = 'For example: <code>';",
      '// SPDX-License-Identifier: Apache-2.0',
      "const close = '(end of example)</code>';",
    ],
    [
      "printf 'For example: <code>start'",
      '# SPDX-License-Identifier: Apache-2.0',
      "printf '(end of example)</code> done'",
    ],
    [
      'const view = <code>{',
      '/* SPDX-License-Identifier: Apache-2.0 */',
      'value}</code>;',
    ],
  ])(
    'retains a real declaration between non-HTML delimiters: %s',
    (...lines) => {
      const input = lines.join('\n')
      const masked = maskSpdxSource(input)
      const id = 'SPDX-License-Identifier: Apache-2.0'
      expect(masked.length).toBe(input.length)
      expect(masked.indexOf(id)).toBe(input.indexOf(id))
      expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
      expect(rank(input)).toMatchObject(exactApache)
    },
  )

  it('keeps only the real declaration following a nested multiline example', () => {
    const example = `<pre><code>\n<!-- ${mit} -->\n</code></pre>`
    for (const input of [example, example + '\n' + apache]) {
      const masked = maskSpdxSource(input)
      expect(masked).not.toContain('MIT')
      expect(maskSpdxSource(masked)).toBe(masked)
      if (input === example) {
        expect(rank(input).results).toEqual([])
      } else {
        expect(rank(input)).toMatchObject(exactApache)
      }
    }
  })

  it.each(['pre', 'code', 'samp', 'template'])(
    'excludes inline and standalone declarations inside <%s>',
    (tag) => {
      const example = `<${tag}><!-- ${mit} -->\n${mit}\n<!-- ${mit} -->\n</${tag}>`
      expect(spdxLineExpressions(example)).toEqual([])
      const response = rank(example)
      expect(response.inputType).not.toBe('spdx-expression')
      expect(response.results).toEqual([])
      for (const input of [example + apache, apache + '\n' + example]) {
        expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
        expect(rank(input)).toMatchObject(exactApache)
      }
    },
  )

  it('preserves original UTF-16 offsets and line endings around nested examples', () => {
    const example = `<PRE title=">">\r\n<code>\r<!-- ${mit} -->\n</code></PRE>`
    const input = '<p>&#169; \u{1f4d6}</p>' + example + '\r\n' + apache
    const masked = maskSpdxSource(input)
    expect(masked).not.toContain(mit)
    expect(masked.length).toBe(input.length)
    expect(masked.indexOf(apache)).toBe(input.indexOf(apache))
    expect(masked.replace(/[^\r\n]/g, ' ')).toBe(input.replace(/[^\r\n]/g, ' '))
  })

  it('keeps restrictive body text outside an example', () => {
    const input = `${apache}\n<pre>\n${mit}\n</pre>\n${restriction}`
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    const response = rank(input)
    expect(response.results).toEqual([])
    expect(response.message).toContain('restrictive license text')
  })

  it('keeps independent restrictive text on the same line inside an example', () => {
    const input = `${apache}\n<pre>\n<!-- ${mit} --> ${restriction}\n</pre>`
    expect(rank(`${apache}\n<pre>\n${restriction}\n</pre>`).results).toEqual([])
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    const response = rank(input)
    expect(response.results).toEqual([])
    expect(response.message).toContain('restrictive license text')
  })

  it.each([
    'See the <pre> element for examples.\n' + apache,
    'const tag = "<pre>";\n// SPDX-License-Identifier: Apache-2.0',
    'The string "<code>" starts an example.\n' + apache,
    'The string "<code>" starts an example.\n' +
      apache +
      '\nIt ends with "</code>".',
    "printf '<pre>'\n# SPDX-License-Identifier: Apache-2.0\nprintf '</pre>'",
    "printf '<pre>Example'\n# SPDX-License-Identifier: Apache-2.0\nprintf '</pre>'",
    '/* The <samp> tag denotes sample output.\n * SPDX-License-Identifier: Apache-2.0\n */',
  ])('preserves declarations in non-HTML input: %s', (input) => {
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    expect(rank(input)).toMatchObject(exactApache)
  })

  it('uses the source extent of an unclosed example in an HTML document', () => {
    const input = `<!doctype html>\n${apache}\n<pre>\n${mit}`
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    expect(rank(input)).toMatchObject(exactApache)
  })

  it.each([
    '<!-- SPDX-License-Identifier: ??? MIT / GPL-3.0-only -->',
    '<!-- SPDX-License-Identifier: ???; MIT -->',
    '<!-- SPDX-License-Identifier: (MIT OR ISC) AND BSD-3-Clause -->',
    '<!-- SPDX-License-Identifier: MIT --><!-- SPDX-License-Identifier: ISC -->',
    'SPDX-License-Identifier: MIT\nSPDX-License-Identifier: ISC',
  ])('keeps the complete example field out of ranking: %s', (fields) => {
    const example = `<pre><code>\n${fields}\n</code></pre>`
    expect(rank(example).results).toEqual([])
    const input = example + '\n' + apache
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    expect(rank(input)).toMatchObject(exactApache)
  })
})
