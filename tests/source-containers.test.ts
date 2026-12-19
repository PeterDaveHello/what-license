import { fromMarkdown } from 'mdast-util-from-markdown'
import { describe, expect, it, vi } from 'vitest'
import { maskCodeLiterals, normalizeStrict } from '../src/core/normalize'
import { rankLicenses } from '../src/core/rank'
import { spdxLineExpressions } from '../src/core/spdx-expression'
import { sourceContainerExclusions } from '../src/core/source-literals'
import { licenses } from '../src/data/licenses.generated'
import {
  sourceDeclarationExpressions,
  sourceDecoratorExpressions,
} from './fixtures/source-code'
import {
  benignParentheticalComments,
  parentheticalCommentInputs,
  preservedParentheticalComments,
} from './fixtures/parenthetical-comments'

vi.mock('mdast-util-from-markdown', { spy: true })

const mit = licenses.find((license) => license.licenseId === 'MIT')!.text
const fake = 'const text = `\nSPDX-License-Identifier: MIT\n`;'
const apacheComment = '/* SPDX-License-Identifier: Apache-2.0 */'

function expectStableMask(input: string): string {
  const masked = maskCodeLiterals(input)
  expect(masked).toHaveLength(input.length)
  expect(masked.match(/\r\n|\r|\n/g)).toEqual(input.match(/\r\n|\r|\n/g))
  expect(maskCodeLiterals(masked)).toBe(masked)
  return masked
}

describe('Markdown source containers', () => {
  const rank = (input: string) =>
    rankLicenses(input, licenses, { includeDiffs: false })
  const header = 'SPDX-License-Identifier: MIT'

  it.each(['`', '``'])('isolates a multiline %s code span', (ticks) => {
    const before = 'SPDX-License-Identifier: ISC'
    const after = 'SPDX-License-Identifier: Apache-2.0'
    const span = [ticks + '資料𠮷', header, '結束' + ticks].join('\r\n')
    const paragraph = '請參閱：' + span + '。'
    const input = [before, paragraph, after].join('\r\n')
    expect(expectStableMask(input)).toBe(
      input.replace(span, span.replace(/[^\r\n]/g, ' ')),
    )
    expect(spdxLineExpressions(input)).toEqual(['ISC', 'Apache-2.0'])
    expect(rank(input)).toEqual(rank(before + '\r\n' + after))
    expect(rank(paragraph)).toEqual(rank('Notes.'))
    expect(rank(paragraph.replace('結束' + ticks, '結束'))).toEqual(
      rank(header),
    )
  })

  it.each([
    ['JavaScript interpolation', 'const x = `text ${\n// ' + header + '\n1}`;'],
    ['shell comments', '#!/bin/sh\n# `open\n# ' + header + '\n# close`'],
    ['compact shell comments', '#note `open\n#' + header + '\n#close`'],
    ['C comment', 'int x; /* `open\n * ' + header + '\n close` */'],
    [
      'C++ comments',
      'namespace doc {\n// `open\n// ' + header + '\n// close`\n}',
    ],
    [
      'Lisp comments',
      '(defvar x 1)\n;;; `open\n;;; ' + header + '\n;;; close`',
    ],
    ['bare Lisp comments', ';;; `open\n;;; ' + header + '\n;;; close`'],
    ['code fence', '~~~js\n// `open\n// ' + header + '\n// close`\n~~~'],
  ])('preserves real declarations in %s', (_name, input) => {
    expect(spdxLineExpressions(input)).toEqual(['MIT'])
    expect(rank(input)).toEqual(rank(header))
  })

  it.each([
    "SELECT '`';",
    "SELECT 'first line\n`';",
    "SELECT 'it''s a\n` mark';",
    'emit "a \\"quoted\\"\n` mark";',
  ])(
    'keeps declarations between independent string literals: %s',
    (statement) => {
      const declarations = [
        '-- ' + header,
        '-- SPDX-License-Identifier: Apache-2.0',
      ]
      const input = [
        statement,
        declarations[0],
        statement,
        declarations[1],
      ].join('\n')
      expect(spdxLineExpressions(input)).toEqual(['MIT', 'Apache-2.0'])
      expect(rank(input)).toEqual(rank(declarations.join('\n')))
      const example =
        'For example: `open\nSPDX-License-Identifier: ISC\nclose`.'
      expect(spdxLineExpressions(input + '\n\n' + example)).toEqual([
        'MIT',
        'Apache-2.0',
      ])
    },
  )

  it('masks a quoted Markdown example only with a real opening delimiter', () => {
    const example = 'For example: "`open\n' + header + '\nclose`".'
    expect(spdxLineExpressions(example)).toEqual([])
    expect(spdxLineExpressions(example.replace('`open', '\\`open'))).toEqual([
      'MIT',
    ])
  })

  it('skips Markdown parsing for single-line spans in separate paragraphs', () => {
    vi.mocked(fromMarkdown).mockClear()
    for (const newline of ['\n', '\r\n', '\r']) {
      const input = ['See `one`.', ' \t', header, '', 'See `two`.'].join(
        newline,
      )
      expect(maskCodeLiterals(input)).toContain(header)
    }
    expect(fromMarkdown).not.toHaveBeenCalled()
  })

  it.each(sourceDeclarationExpressions)(
    'masks explicit source declaration data in TypeScript fences: $name',
    ({ code }) => {
      const comment = '/* SPDX-License-Identifier: MIT */'
      const input = '```ts\n' + comment + '\n' + code + '\n```'
      const masked = expectStableMask(input)
      expect(masked).not.toContain('Apache-2.0')
      expect(masked.indexOf(comment)).toBe(input.indexOf(comment))
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
    },
  )

  it.each(sourceDecoratorExpressions)(
    'masks decorator literals in TypeScript fences: $name',
    ({ code }) => {
      const comment = '/* SPDX-License-Identifier: MIT */'
      const input = '```ts\n' + comment + '\n' + code + '\n```'
      const masked = expectStableMask(input)
      expect(masked).not.toContain('Apache-2.0')
      expect(masked.indexOf(comment)).toBe(input.indexOf(comment))
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
    },
  )

  it('keeps plain markup beside a source fence in document mode', () => {
    const input =
      '<pre>ordinary note</pre>\n```js\n' +
      apacheComment +
      '\n' +
      fake +
      '\n```'
    expect(expectStableMask(input)).toContain(apacheComment)
    expect(maskCodeLiterals(input)).not.toContain(
      'SPDX-License-Identifier: MIT',
    )
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results[0],
    ).toMatchObject({ licenseId: 'Apache-2.0', confidence: 'Exact' })
  })

  it.each(['```', '```text', '~~~text', '````plaintext'])(
    'keeps full license prose in %s fences',
    (opening) => {
      const fence = /^(`+|~+)/.exec(opening)![0]
      const input = `${opening}\n${mit}\n${fence}`
      expect(expectStableMask(input)).toContain(mit)
      expect(normalizeStrict(input)).toContain('permission is hereby granted')
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results[0],
      ).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    },
  )

  it.each(['js', 'javascript', 'ts', 'typescript', 'jsx', 'tsx'])(
    'masks only source data in %s fences',
    (language) => {
      const input =
        '```' + language + '\n' + apacheComment + '\n' + fake + '\n```'
      const masked = expectStableMask(input)
      expect(masked).not.toContain('SPDX-License-Identifier: MIT')
      expect(masked.indexOf(apacheComment)).toBe(input.indexOf(apacheComment))
      expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    },
  )

  it.each(['\n', '\r\n', '\r'])(
    'preserves original offsets and %j line endings in nested fences',
    (newline) => {
      for (const prefix of ['', '> ', '> > ', '  ']) {
        const input = [
          '```js',
          apacheComment,
          'const x = "\u{1f600} proprietary";',
          '```',
        ]
          .map((line) => prefix + line)
          .join(newline)
        const masked = expectStableMask(input)
        expect(masked).not.toContain('proprietary')
        expect(masked.indexOf(apacheComment)).toBe(input.indexOf(apacheComment))
      }
    },
  )

  it.each([
    '```js\n`SPDX-License-Identifier: MIT`;\n```',
    '```js\n"This project is licensed under MIT";\n```',
    '```js\n/SPDX-License-Identifier: MIT/;\n```',
    '```js\n' + fake,
    '~~~js\n' + fake + '\n~~~',
    '- ```js\n  const value = "SPDX-License-Identifier: MIT";\n  ```',
    '1. ```js\n   const value = "SPDX-License-Identifier: MIT";\n   ```',
    'const text = `\n~~~text\nSPDX-License-Identifier: MIT\n~~~\n`;',
  ])('does not expose fenced string data: %s', (input) => {
    expect(expectStableMask(input)).not.toContain(
      'SPDX-License-Identifier: MIT',
    )
    expect(spdxLineExpressions(input)).toEqual([])
  })

  it('keeps an actual source comment containing fence-like text intact', () => {
    const input =
      '/*\n~~~text\nSPDX-License-Identifier: MIT\n~~~\n*/\nconst x = 1;'
    expect(expectStableMask(input)).toBe(input)
  })

  it.each(['before', 'after'])(
    'keeps quoted restrictions %s a fenced license authoritative',
    (position) => {
      const fence = '```text\n' + mit + '\n```'
      const denial = 'This project is "proprietary".'
      const input =
        position === 'before' ? denial + '\n' + fence : fence + '\n' + denial
      expect(expectStableMask(input)).toContain(denial)
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    },
  )

  it('does not interpret fence metadata as license evidence', () => {
    const input = '```text title="proprietary"\n' + mit + '\n```'
    expect(expectStableMask(input)).not.toContain('proprietary')
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results[0],
    ).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })

  it('ranks real comments inside source fences', () => {
    const input = '```js\n' + apacheComment + '\n' + fake + '\n```'
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results[0],
    ).toMatchObject({
      licenseId: 'Apache-2.0',
      confidence: 'Exact',
    })
    expect(
      rankLicenses('```js\n' + fake + '\n```', licenses, {
        includeDiffs: false,
      }).results,
    ).toHaveLength(0)
  })
})

describe('HTML source containers', () => {
  it.each([
    '<script>',
    '<SCRIPT type="module">',
    '<script type="text/javascript">',
    '<script type="application/javascript">',
    '<script data-description="proprietary > MIT">',
  ])('masks literal data but preserves comments after %s', (opening) => {
    const input = opening + '\n' + apacheComment + '\n' + fake + '\n</script>'
    const masked = expectStableMask(input)
    expect(masked).not.toContain('SPDX-License-Identifier: MIT')
    expect(masked).not.toContain('proprietary')
    expect(masked.indexOf(apacheComment)).toBe(input.indexOf(apacheComment))
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
  })

  it.each(['\n', '\r\n', '\r'])(
    'preserves script comments and UTF-16 offsets with %j line endings',
    (newline) => {
      const comment = '/* This project is not licensed under MIT */'
      for (const tag of ['script', 'SCRIPT', 'sCrIpT']) {
        const input = [
          '<' + tag + '>',
          apacheComment,
          'const s = `\u{1f600} ${' + comment + ' 1} proprietary`;',
          '</' + tag + '>',
        ].join(newline)
        const masked = expectStableMask(input)
        expect(masked).not.toContain('proprietary')
        expect(masked.indexOf(comment)).toBe(input.indexOf(comment))
        expect(masked.indexOf(apacheComment)).toBe(input.indexOf(apacheComment))
      }
    },
  )

  it.each([
    '<script>\n' + fake + '\n</script>',
    '<script>\n' + fake,
    '<script>`SPDX-License-Identifier: MIT`;</script>',
    '<script>"This project is licensed under MIT";</script>',
    '<script>/SPDX-License-Identifier: MIT/;</script>',
    '<script type="application/json">{"license": "MIT"}</script>',
    '<script type="text/plain">SPDX-License-Identifier: MIT</script>',
    '<script type="proprietary">SPDX-License-Identifier: MIT</script>',
    '<script type\n=\n"proprietary">SPDX-License-Identifier: MIT</script>',
    'const value = `<script>\nSPDX-License-Identifier: MIT\n</script>`;',
    'const view = <script>SPDX-License-Identifier: MIT</script>;',
    'const view = <script>{"SPDX-License-Identifier: MIT"}</script>;',
    '```html\n<script>\n' + fake + '\n</script>\n```',
  ])('does not expose script data as a grant: %s', (input) => {
    expect(expectStableMask(input)).not.toContain(
      'SPDX-License-Identifier: MIT',
    )
    expect(spdxLineExpressions(input)).toEqual([])
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results,
    ).toHaveLength(0)
  })

  it('preserves an actual comment containing a script-like example', () => {
    const input =
      '/* <script> SPDX-License-Identifier: MIT </script> */\nconst x = 1;'
    expect(expectStableMask(input)).toBe(input)
  })

  it('preserves real declarations across multiple script elements', () => {
    const input =
      '<script>\n' +
      fake +
      '\n</script>\n<script>\n' +
      apacheComment +
      '\nconst data = "proprietary";\n</script>'
    expectStableMask(input)
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results[0],
    ).toMatchObject({
      licenseId: 'Apache-2.0',
      confidence: 'Exact',
    })
  })

  it.each(['before', 'after', 'inside'])(
    'retains actual restrictions %s a script',
    (position) => {
      const denial = 'This project is not licensed under "MIT".'
      const body =
        '/* SPDX-License-Identifier: MIT */\n' +
        (position === 'inside'
          ? 'const data = `${/* ' + denial + ' */ 1}`;'
          : fake)
      const script = '<script>\n' + body + '\n</script>'
      const input =
        position === 'before'
          ? denial + '\n' + script
          : position === 'after'
            ? script + '\n' + denial
            : script
      expect(expectStableMask(input)).toContain(denial)
      expect(spdxLineExpressions(input)).toContain('MIT')
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    },
  )

  it('keeps surrounding full license markup eligible', () => {
    const input =
      '<pre>\n' + mit + '\n</pre>\n<script>const text = "proprietary";</script>'
    expectStableMask(input)
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results[0],
    ).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })
})

describe('Script type and language rules', () => {
  it.each([
    'language="vbscript"',
    'LANGUAGE="VbScRiPt"',
    'language=" "',
    'language=" javascript"',
    'language="javascript "',
    'language="module"',
    'language="application/javascript"',
    'type=" "',
    'type=" \t\n\f\r "',
    'type="\u00a0"',
    'type="\u00a0text/javascript\u00a0"',
    'type="\vtext/javascript"',
    'type=" module "',
    'type="text/vbscript" language="javascript"',
    'type=" " language="javascript"',
    'type="text/javascript; charset=utf-8"',
    'TYPE="text/plain" type="text/javascript"',
    'language="vbscript" language="javascript"',
  ])(
    'excludes data selected by %s without hiding outside declarations',
    (attributes) => {
      const script =
        '<script ' + attributes + '>\nSPDX-License-Identifier: MIT\n</script>'
      expect(expectStableMask(script)).not.toContain(
        'SPDX-License-Identifier: MIT',
      )
      expect(spdxLineExpressions(script)).toEqual([])
      expect(
        rankLicenses(script, licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
      const input = '<!-- SPDX-License-Identifier: Apache-2.0 -->\n' + script
      expect(expectStableMask(input)).toContain('Apache-2.0')
      expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toMatchObject([{ licenseId: 'Apache-2.0', confidence: 'Exact' }])
    },
  )

  it.each([
    '',
    'type',
    'type=""',
    'language',
    'language=""',
    'type="" language="vbscript"',
    'type="text/javascript" language="vbscript"',
    'type="\ttext/javascript \n"',
    'type="\fapplication/javascript\r"',
    'type="module"',
    'type="MoDuLe"',
    'language="javascript"',
    'language="JavaScript1.5"',
    'language="ecmascript"',
    'language="livescript"',
    'language="x-javascript"',
    'type="text/javascript" type="text/plain"',
    'language="javascript" language="vbscript"',
  ])('preserves JavaScript comments selected by %s', (attributes) => {
    const input =
      '<script ' +
      attributes +
      '>\n' +
      apacheComment +
      '\n' +
      fake +
      '\n</script>'
    const masked = expectStableMask(input)
    expect(masked.indexOf(apacheComment)).toBe(input.indexOf(apacheComment))
    expect(masked).not.toContain('SPDX-License-Identifier: MIT')
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results,
    ).toMatchObject([{ licenseId: 'Apache-2.0', confidence: 'Exact' }])
  })

  it.each(['language="vbscript"', 'type=" "', 'type="\u00a0text/javascript"'])(
    'keeps %s data separate from adjacent script comments in HTML fences',
    (attributes) => {
      const input =
        '```html\n<script ' +
        attributes +
        '>\nSPDX-License-Identifier: MIT\n</script>\n<script>' +
        apacheComment +
        '</script>\n```'
      expect(expectStableMask(input)).not.toContain(
        'SPDX-License-Identifier: MIT',
      )
      expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toMatchObject([{ licenseId: 'Apache-2.0', confidence: 'Exact' }])
    },
  )
})

describe('HTML attribute boundaries', () => {
  const attribute = 'title="\nSPDX-License-Identifier: MIT\n"'
  const macroPrefixes = [
    '#define api_export\napi_export ',
    '#define x\nx ',
    '#define api_export()\napi_export() ',
    '#define api_export __attribute__((used))\napi_export ',
    '#define API_EXPORT\nAPI_EXPORT ',
    '/* export marker */ #define api_export\napi_export ',
    '/* export marker */\n#define api_export\napi_export ',
  ]
  const cases = [
    { name: 'doctype', html: `<!doctype html><div ${attribute}>Example</div>` },
    {
      name: 'multiple roots',
      html: `<div ${attribute}>Example</div><p>Note</p>`,
    },
    {
      name: 'document root',
      html: `<!doctype html><html ${attribute}><body>Example</body></html>`,
    },
    {
      name: 'document body',
      html: `<!doctype html><html><body ${attribute}>Example</body></html>`,
    },
    {
      name: 'document head',
      html: `<!doctype html><html><head ${attribute}></head><body>Example</body></html>`,
    },
    { name: 'void element', html: `<input ${attribute}>` },
    {
      name: 'duplicate attributes',
      html: `<!doctype html><div title="note" ${attribute}>Example</div>`,
    },
    {
      name: 'custom element',
      html: `<custom-example ${attribute}>Example</custom-example><p>Note</p>`,
    },
    {
      name: 'unquoted and boolean attributes',
      html: '<div title=example\nSPDX-License-Identifier: MIT\n>Example</div>',
    },
    {
      name: 'table row fragment',
      html: `<tr ${attribute}><td>Example</td></tr><tr><td>Note</td></tr>`,
    },
    {
      name: 'script-like attribute value',
      html: '<!doctype html><div title="<script>\nSPDX-License-Identifier: MIT\n</script>">Example</div>',
    },
    {
      name: 'UTF-16 and CRLF metadata',
      html: '<!doctype html><div title="\u{1f600}\r\nSPDX-License-Identifier: MIT\r\n">Example</div>',
    },
    {
      name: 'comment-like duplicate attribute',
      html: "<div x=1 x='/*\nSPDX-License-Identifier: MIT\n*/'></div>",
    },
    {
      name: 'comment-like duplicate CRLF attribute',
      html: "<div x=1 x='/*\u{1f4dd}\r\nSPDX-License-Identifier: MIT\r\n*/'></div>",
    },
    {
      name: 'HTML-only comment-like boolean attributes',
      html: '<!doctype html><div /*\nSPDX-License-Identifier: MIT\n*/>Example</div>',
    },
    {
      name: 'comment-like unquoted attribute',
      html: '<div title=/*\nSPDX-License-Identifier: MIT\n*/>Example</div>',
    },
    {
      name: 'merged body attribute',
      html: "<body><body title='\nSPDX-License-Identifier: MIT\n'>",
    },
    {
      name: 'merged body CRLF attribute',
      html: "<body><body title='\u{1f4dd}\r\nSPDX-License-Identifier: MIT\r\n'>",
    },
    {
      name: 'frameset without an explicit document root',
      html: "<!doctype html><frameset><frame title='\nSPDX-License-Identifier: MIT\n'></frameset>",
    },
    {
      name: 'frameset with an explicit document root',
      html: "<!doctype html><html><frameset><frame title='\nSPDX-License-Identifier: MIT\n'></frameset></html>",
    },
    {
      name: 'unclosed custom element with comment-like data',
      html: "<!doctype html><x-note title='/*\nSPDX-License-Identifier: MIT\n*/'>",
    },
    {
      name: 'unclosed custom fragment with comment-like data',
      html: "<x-note title='/*\nSPDX-License-Identifier: MIT\n*/'>",
    },
    {
      name: 'ordinary template word in an HTML document',
      html: "<!doctype html>\ntemplate <x-note title='/*\nSPDX-License-Identifier: MIT\n*/'>",
    },
    ...['/*', '//', '#', '--'].map((opener) => ({
      name: `comment-like ${opener} data before another attribute`,
      html: `<!doctype html><div title='${opener}'></div><span title='\nSPDX-License-Identifier: MIT\n'></span>`,
    })),
    {
      name: 'comment-like data before another fragment attribute',
      html: "<div title='/*'></div><span title='\nSPDX-License-Identifier: MIT\n'></span>",
    },
    {
      name: 'comment-like data before another CRLF attribute',
      html: "<!doctype html><div title='/*'></div><span title='\u{1f4dd}\r\nSPDX-License-Identifier: MIT\r\n'></span>",
    },
    {
      name: 'successive comment-like attribute values',
      html: "<!doctype html><div title='/*'></div><p title='/*'></p><span title='\nSPDX-License-Identifier: MIT\n'></span>",
    },
    ...['template ', 'std::vector'].flatMap((prefix) =>
      [
        attribute,
        "title='/*\nSPDX-License-Identifier: MIT\n*/'",
        "title=example title='/*\nSPDX-License-Identifier: MIT\n*/'",
        "title=example title='//\nSPDX-License-Identifier: MIT\n'",
        'title=/*\nSPDX-License-Identifier: MIT\n*/',
        '/*\nSPDX-License-Identifier: MIT\n*/',
      ].map((metadata) => ({
        name: `HTML metadata after ordinary ${prefix} text: ${metadata}`,
        html: `${metadata.startsWith('/*') ? '<!doctype html>' : ''}${prefix}<input ${metadata}><p>Note</p>`,
      })),
    ),
    ...[
      "<!doctype html><script title='/*'></script>",
      '<!doctype html><script>/*</script>',
      '<!doctype html><script>const value = "/*";</script>',
      '<!doctype html><script type="application/json">{"value":"/*"}</script>',
      '```text\n/*\n```\n',
    ].map((prefix) => ({
      name: `comment-like data inside an earlier container: ${prefix}`,
      html: `${prefix}<div ${attribute}></div><p>Note</p>`,
    })),
    ...['style', 'textarea', 'div', 'x-note'].flatMap((tag) =>
      ['', '<!doctype html>'].map((doctype) => ({
        name: `comment-like data inside an earlier ${doctype}${tag} element`,
        html: `${doctype}<${tag}>/*</${tag}><div ${attribute}></div>`,
      })),
    ),
    {
      name: 'comment-like document text inside an unclosed element',
      html: `<!doctype html><div>/*<input ${attribute}>`,
    },
    {
      name: 'implicit paragraph end',
      html: `<p>/*<p ${attribute}>Note`,
    },
    {
      name: 'implicit list item end',
      html: `<li>/*<li ${attribute}>Note`,
    },
    {
      name: 'implicit table cell end',
      html: `<table><tr><td>/*<td ${attribute}>Note</table>`,
    },
    {
      name: 'implicit paragraph end with CRLF',
      html: `<p>/*<p ${attribute}>Note`.replaceAll('\n', '\r\n'),
    },
    {
      name: 'end tag attributes',
      html: `<!doctype html><div>Note</div ${attribute}>`,
    },
    {
      name: 'end tag attributes after a masked opening',
      html: `<div title=example>Note</div ${attribute}>`,
    },
    {
      name: 'unmatched end tag attributes',
      html: `</span ${attribute}>`,
    },
    {
      name: 'end tag attributes with CRLF',
      html: `<!doctype html><div>Note</div ${attribute}>`.replaceAll(
        '\n',
        '\r\n',
      ),
    },
    {
      name: 'macro definition inside attribute data',
      html: '<div title="\n#define api_export\nSPDX-License-Identifier: MIT\n">Note</div>',
    },
    ...[
      '<header>Example</header><x-note>',
      '<x-note>',
      '<x-note selected>',
      '<x-note>\r\n',
    ].map((prefix) => ({
      name: `unclosed custom element: ${prefix}`,
      html: `${prefix}/*<input ${attribute}>`,
    })),
    ...['template ', 'std::vector'].map((prefix) => ({
      name: `ordinary ${prefix} text before a closed HTML body`,
      html: `${prefix}<style>/*</style><div ${attribute}></div>`,
    })),
    ...['template ', 'std::vector'].flatMap((prefix) =>
      [
        'body {}',
        'body { color: red; }',
        'body { color: red; };',
        'body {} @media (min-width:1px) {}',
      ].map((css) => ({
        name: `ordinary ${prefix} text before CSS ${css}`,
        html: `${prefix}<style>${css} /*</style><div ${attribute}></div>`,
      })),
    ),
  ]

  it.each(cases)(
    'does not expose HTML attribute declarations: $name',
    ({ html }) => {
      expect(expectStableMask(html)).not.toContain(
        'SPDX-License-Identifier: MIT',
      )
      expect(spdxLineExpressions(html)).toEqual([])
      expect(
        rankLicenses(html, licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    },
  )

  it.each(cases)(
    'keeps real declarations beside HTML attributes: $name',
    ({ html }) => {
      const input = '<!-- SPDX-License-Identifier: Apache-2.0 -->\n' + html
      expect(expectStableMask(input)).not.toContain(
        'SPDX-License-Identifier: MIT',
      )
      expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results[0],
      ).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Exact',
      })
    },
  )

  it('keeps surrounding attributes from contaminating a script declaration', () => {
    const input = `<section ${attribute}><script>\n${apacheComment}\n</script></section>`
    expect(expectStableMask(input)).not.toContain(
      'SPDX-License-Identifier: MIT',
    )
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results[0],
    ).toMatchObject({
      licenseId: 'Apache-2.0',
      confidence: 'Exact',
    })
  })

  it('does not let an attribute open a source comment around a later script', () => {
    const input =
      "<!doctype html><div title='/*'>Example</div><script>" +
      apacheComment +
      '</script>'
    expect(expectStableMask(input)).toContain(apacheComment)
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results[0],
    ).toMatchObject({
      licenseId: 'Apache-2.0',
      confidence: 'Exact',
    })
  })

  it.each(['style', 'textarea', 'div'])(
    'does not let %s text open a source comment around a later script',
    (tag) => {
      const input = `<${tag}>/*</${tag}><script>${apacheComment}</script>`
      expect(expectStableMask(input)).toContain(apacheComment)
      expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    },
  )

  it.each([
    '<p>/*<p>Note',
    '<li>/*<li>Note',
    '<p>/*<p>Note\r\n',
    '<x-note>/*',
    '<header>Example</header><x-note>/*',
    '<x-note selected>/*',
  ])(
    'keeps a script declaration after an implicitly closed element: %s',
    (prefix) => {
      const input =
        prefix + '<script>// SPDX-License-Identifier: Apache-2.0</script>'
      expectStableMask(input)
      expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results[0],
      ).toMatchObject({ licenseId: 'Apache-2.0', confidence: 'Exact' })
    },
  )

  it.each([
    '<div title=example>{1}\nSPDX-License-Identifier: MIT\n</div>',
    '<div title=example>"This project is proprietary."\nSPDX-License-Identifier: MIT\n</div>',
  ])(
    'preserves visible HTML text after masking non-JSX attributes: %s',
    (input) => {
      const masked = expectStableMask(input)
      expect(masked).toContain('SPDX-License-Identifier: MIT')
      if (input.includes('proprietary'))
        expect(masked).toContain('"This project is proprietary."')
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
    },
  )

  it.each([mit, mit + '\n<p>Note</p>'])(
    'preserves plain license placeholders: %s',
    (input) => {
      expect(expectStableMask(input)).toBe(input)
    },
  )

  it.each(['\n', '\r\n', '\r'])(
    'preserves true declarations after license placeholders with %j newlines',
    (newline) => {
      for (const tag of ['<input title=', '</input title=']) {
        const input = [
          'Copyright (c) <year> <copyright holders>',
          '/*',
          tag,
          'SPDX-License-Identifier: Apache-2.0',
          '>',
          '*/',
        ].join(newline)
        expect(expectStableMask(input)).toBe(input)
        expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results[0],
        ).toMatchObject({ licenseId: 'Apache-2.0', confidence: 'Exact' })
      }
    },
  )

  it.each(['\n', '\r\n', '\r'])(
    'preserves true restrictions after license placeholders with %j newlines',
    (newline) => {
      for (const body of [
        '<input\nThis project is not licensed under MIT.\n>',
        '<script type="text/plain">\nThis project is proprietary.\n</script>',
      ]) {
        const input = [
          'SPDX-License-Identifier: MIT',
          'Copyright (c) <year> <copyright holders>',
          '/*',
          body,
          '*/',
        ]
          .join('\n')
          .replace(/\n/g, newline)
        expect(expectStableMask(input)).toBe(input)
        expect(spdxLineExpressions(input)).toEqual(['MIT'])
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      }
    },
  )

  it.each(['\n', '\r\n', '\r'])(
    'preserves C++ declarations across %j line endings',
    (newline) => {
      for (const prefix of ['', '#define api_export\napi_export ']) {
        const input = (
          '#include <vector>\nstruct input {};\n' +
          prefix +
          `std::vector<input\n${apacheComment}\n> records;`
        ).replace(/\n/g, newline)
        expect(expectStableMask(input)).toContain(apacheComment)
        expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results[0],
        ).toMatchObject({ licenseId: 'Apache-2.0', confidence: 'Exact' })
      }
    },
  )

  it.each(['\n', '\r\n', '\r'])(
    'preserves C++ restrictions across %j line endings',
    (newline) => {
      for (const prefix of ['', '#define api_export\napi_export ']) {
        const input = (
          '/* SPDX-License-Identifier: MIT */\n' +
          '#include <vector>\nstruct input {};\n' +
          prefix +
          'std::vector<input /* This project is not licensed under MIT. */> records;'
        ).replace(/\n/g, newline)
        expect(expectStableMask(input)).toContain(
          'This project is not licensed under MIT.',
        )
        expect(spdxLineExpressions(input)).toEqual(['MIT'])
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      }
    },
  )

  it.each(['\n', '\r\n', '\r'])(
    'preserves C++ declarations before EOF directives with %j newlines',
    (newline) => {
      for (const macro of ['', '#define api_export\napi_export ']) {
        for (const ending of ['', '\n']) {
          const input = (
            '#ifndef EXAMPLE_H\n#define EXAMPLE_H\n#include <vector>\nstruct input {};\n' +
            macro +
            `std::vector<input\n${apacheComment}\n> records;\n#endif` +
            ending
          ).replace(/\n/g, newline)
          expect(expectStableMask(input)).toContain(apacheComment)
          expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
          expect(
            rankLicenses(input, licenses, { includeDiffs: false }).results[0],
          ).toMatchObject({ licenseId: 'Apache-2.0', confidence: 'Exact' })
        }
      }
    },
  )

  it.each(['\n', '\r\n', '\r'])(
    'preserves C++ restrictions before EOF directives with %j newlines',
    (newline) => {
      for (const macro of ['', '#define api_export\napi_export ']) {
        for (const ending of ['', '\n']) {
          const input = (
            '/* SPDX-License-Identifier: MIT */\n' +
            '#ifndef EXAMPLE_H\n#define EXAMPLE_H\n#include <vector>\nstruct input {};\n' +
            macro +
            'std::vector<input /* This project is not licensed under MIT. */> records;\n#endif' +
            ending
          ).replace(/\n/g, newline)
          expect(expectStableMask(input)).toContain(
            'This project is not licensed under MIT.',
          )
          expect(spdxLineExpressions(input)).toEqual(['MIT'])
          expect(
            rankLicenses(input, licenses, { includeDiffs: false }).results,
          ).toHaveLength(0)
        }
      }
    },
  )

  it.each([
    `const value = consume<T\n${apacheComment}\n>();`,
    `label: consume<T\n${apacheComment}\n>();`,
    `type X<T extends string=\n${apacheComment}\nstring> = T;`,
    `std::vector<T\n${apacheComment}\n> example;`,
    `const char* s = "";\nstd::vector<input\n${apacheComment}\n> example;`,
    ...macroPrefixes.map(
      (prefix) =>
        '#include <vector>\nstruct input {};\n' +
        prefix +
        `std::vector<input\n${apacheComment}\n> records;`,
    ),
  ])('preserves actual source comments beside type parameters: %s', (input) => {
    expect(expectStableMask(input)).toContain(apacheComment)
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
  })

  it.each([
    'type X<T extends string=/* This project is not licensed under MIT. */string> = T;',
    'type X<T extends string = /* This project is not licensed under MIT. */ string> = T;',
    'const x = a <b == /* This project is not licensed under MIT. */ c > d;',
    'type X<T extends string=/* \u{1f4dd}\r\nThis project is not licensed under MIT.\r\n*/string> = T;',
    'template <typename T=/* This project is not licensed under MIT. */int> struct Example {};',
    ...[
      'std::vector',
      'std :: vector',
      'std /* note */ :: vector',
      'std::vector /* note */',
    ].map(
      (prefix) =>
        prefix +
        '<input /* This project is not licensed under MIT. */> records;',
    ),
    '/* <!doctype html> */\nstd::vector<input /* This project is not licensed under MIT. */> records;',
    'const char* s = "";\nstd::vector<input /* This project is not licensed under MIT. */> records;',
    'const int size = 1;\nstd::vector<input /* This project is not licensed under MIT. */> records;',
    'const char* s = "";\ntemplate <typename T=/* This project is not licensed under MIT. */int> struct Example {};',
    ...macroPrefixes.map(
      (prefix) =>
        '#include <vector>\nstruct input {};\n' +
        prefix +
        'std::vector<input /* This project is not licensed under MIT. */> records;',
    ),
    ...[
      'std::vector<int> rows /* <div>Example</div> */;',
      'std::vector<int> rows /* <!doctype html> */;',
      'std::vector<const char*> rows{"<div>Example</div>"};',
    ].map(
      (statement) =>
        'const char* s = "";\n' +
        statement +
        '\nstd::vector<input /* This project is not licensed under MIT. */> records;',
    ),
    ...[
      'std::vector<span> /* <div>Example</div> </span> */ (&records)[1] = values;',
      'std::vector<span> /* <div>Example</div> </span> */ (*records)[1] = values;',
      'std::vector<span> records{/* <div>Example</div> </span> */};',
      'std::vector<span> records() {/* <div>Example</div> </span> */ return {}; }',
      'std::vector<span> make(const char* label = "}") {/* <div>Example</div> </span> */ return {}; }',
      'template <typename T> int /* <div>Example</div> </typename> */ value = 1;',
    ].map(
      (statement) =>
        statement +
        '\nstd::vector<input /* This project is not licensed under MIT. */> denied;',
    ),
  ])(
    'preserves true source denials that resemble HTML attributes: %s',
    (source) => {
      const input = '/* SPDX-License-Identifier: MIT */\n' + source
      expect(expectStableMask(input)).toContain(
        'This project is not licensed under MIT.',
      )
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    },
  )

  it('preserves actual JSX comments between attributes', () => {
    const input =
      'const view = <div /*\nSPDX-License-Identifier: Apache-2.0\n*/>Example</div>;'
    expect(expectStableMask(input)).toContain(
      'SPDX-License-Identifier: Apache-2.0',
    )
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results[0],
    ).toMatchObject({
      licenseId: 'Apache-2.0',
      confidence: 'Exact',
    })
  })

  it.each([
    'std::vector<span> records;\n/* <input title="This project is not licensed under MIT."> </span> */',
    'const char* s = "";\nFoo bar /* <input title="This project is not licensed under MIT."> */;',
  ])(
    'keeps HTML examples inside actual C++ comments outside document mode: %s',
    (source) => {
      const input = '/* SPDX-License-Identifier: MIT */\n' + source
      expect(expectStableMask(input)).toBe(input)
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
    },
  )

  it('preserves true comments in a comparison with a JSX operand', () => {
    const input =
      'const value = template < input /*\nSPDX-License-Identifier: Apache-2.0\n*/ > <p>Note</p>;'
    expect(expectStableMask(input)).toContain(
      'SPDX-License-Identifier: Apache-2.0',
    )
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
  })

  it('keeps a C++ comment before its generic variable declarator', () => {
    const input =
      '/* SPDX-License-Identifier: MIT */\n' +
      'std::vector<span> /* <input title="This project is not licensed under MIT."> </span> */ records;'
    expect(expectStableMask(input)).toBe(input)
    expect(spdxLineExpressions(input)).toEqual(['MIT'])
  })
})

describe('Script declaration boundaries', () => {
  it.each([
    `<script>${apacheComment}</script>`,
    `<script>\n${apacheComment}</script>`,
    `<script>${apacheComment}\n</script>`,
    `<script>\r\n${apacheComment}</script>`,
    `<script>\r${apacheComment}</script>`,
    '<script>// SPDX-License-Identifier: Apache-2.0</script>',
    '<script>\n// SPDX-License-Identifier: Apache-2.0</script>',
    '<script>\r\n// SPDX-License-Identifier: Apache-2.0</script>',
    '<script>/*! SPDX-License-Identifier: Apache-2.0 */</script>',
    `<script type="module">${apacheComment}</script>`,
    `<script>${apacheComment}`,
    `<section>Note<script>${apacheComment}</script>More text</section>`,
    `<script>${fake}</script><script>${apacheComment}</script>`,
    `\`\`\`html\n<script>${apacheComment}</script>\n\`\`\``,
    `> \`\`\`html\n> <script>${apacheComment}</script>\n> \`\`\``,
  ])(
    'recognizes real comments independently of tag formatting: %s',
    (input) => {
      const masked = expectStableMask(input)
      expect(masked).toContain('SPDX-License-Identifier: Apache-2.0')
      expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results[0],
      ).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Exact',
      })
    },
  )

  it('keeps adjacent scripts as separate declarations', () => {
    const input = `<script>/* SPDX-License-Identifier: MIT */</script><script>${apacheComment}</script>`
    expectStableMask(input)
    expect(spdxLineExpressions(input)).toEqual(['MIT', 'Apache-2.0'])
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results,
    ).toHaveLength(0)
  })

  it('retains a real denial beside an inline script declaration', () => {
    const input =
      '<script>/* SPDX-License-Identifier: MIT */\n/* This project is not licensed under MIT. */</script>'
    expectStableMask(input)
    expect(spdxLineExpressions(input)).toEqual(['MIT'])
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results,
    ).toHaveLength(0)
  })
})

describe('Source and document boundaries', () => {
  it.each(['HTML', 'Markdown'])(
    'masks sibling %s containers without reordering their contents',
    (format) => {
      const markers = Array.from({ length: 32 }, (_, i) => `/* keep ${i} */`)
      const siblings = markers.map((marker) => {
        const body = `${marker} const value = "hidden";`
        return format === 'HTML'
          ? `<script>${body}</script>`
          : ['> ~~~js', '> ' + body, '> ~~~'].join('\n')
      })
      const input =
        format === 'HTML'
          ? '<template>' + siblings.join('\n') + '</template>'
          : siblings.join('\n>\n')
      const masked = maskCodeLiterals(input)
      expect(masked).not.toContain('hidden')
      expect(masked.match(/\/\* keep \d+ \*\//g)).toEqual(markers)
    },
  )

  describe('standalone license block code continuation', () => {
    describe('review follow-up parenthesized permission comments', () => {
      it.each(benignParentheticalComments)(
        'ranks past implementation prose: %s',
        (comment) => {
          for (const input of parentheticalCommentInputs(comment)) {
            const masked = expectStableMask(input)
            expect(masked.indexOf(comment)).toBe(input.indexOf(comment))
            expect(normalizeStrict(input)).toBe('mit license')
            expect(
              rankLicenses(input, licenses, { includeDiffs: false }).results[0],
            ).toMatchObject({
              licenseId: 'MIT',
              confidence: 'Likely',
              flags: { needsManualReview: false },
            })
          }
        },
      )

      it.each(preservedParentheticalComments)(
        'keeps possible license evidence authoritative: %s',
        (comment) => {
          for (const input of parentheticalCommentInputs(comment)) {
            const masked = expectStableMask(input)
            expect(masked.indexOf(comment)).toBe(input.indexOf(comment))
            expect(normalizeStrict(input)).toContain(
              comment.toLowerCase().replace(/\s+/g, ' ').replace(/\.$/, ''),
            )
            expect(
              rankLicenses(input, licenses, { includeDiffs: false }).results,
            ).toHaveLength(0)
          }
        },
      )
    })

    it.each([
      '/* implementation */ const b = ;',
      '/* implementation */ /* detail */ let b = 1 + ;',
      '/* implementation; detail */ var b = ;',
    ])(
      'rejects incomplete declarations after ordinary comments: %s',
      (tail) => {
        for (const separator of ['\n', ' ']) {
          const input =
            '/* MIT License */' +
            separator +
            'const a = 1; ' +
            tail +
            '\nconst c = 3;'
          expectStableMask(input)
          expect(
            rankLicenses(input, licenses, { includeDiffs: false }).results,
          ).toHaveLength(0)
        }
      },
    )

    it.each([
      '/* implementation */ const b = 2;',
      '/* implementation */ /* detail */ let b = "value";',
      '/* implementation; detail */ var b = 2;',
    ])('ranks complete declarations after ordinary comments: %s', (tail) => {
      for (const separator of ['\n', ' ']) {
        const input =
          '/* MIT License */' +
          separator +
          'const a = 1; ' +
          tail +
          '\nconst c = 3;'
        expectStableMask(input)
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results[0],
        ).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Likely',
          flags: { needsManualReview: false },
        })
      }
    })

    it('keeps a real prohibition before a second declaration authoritative', () => {
      for (const separator of ['\n', ' ']) {
        const input =
          '/* MIT License */' +
          separator +
          'const a = 1; /* Use is prohibited. */ const b = 2;\nconst c = 3;'
        expectStableMask(input)
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      }
    })

    it.each([
      'Commercial use is permitted.',
      'Use is permitted for personal use.',
      'Distribution is allowed.',
      'Commercial use is permitted. Do not edit generated code.',
      'Commercial use is permitted, do not edit generated code.',
      'Do not edit generated code. Commercial use is permitted.',
      'Distribution is allowed. This function only formats output.',
      'Commercial use is permitted. Return HTTP 403 Forbidden when clients use expired tokens.',
      'Commercial use is permitted, return HTTP 403 Forbidden when clients use expired tokens.',
      'Only personal use is logged.',
      'Only for personal use is this message logged.',
      'Commercial use-case identifiers are permitted.',
      'Use-cases are permitted. Do not edit generated code.',
      'Only personal use-case identifiers are logged. Commercial use is permitted.',
      'Use is permitted, but only errors are logged.',
      'Use is permitted, and only personal use is logged.',
    ])('keeps benign permission comments beside source: %s', (notice) => {
      for (const separator of [' ', '\nconst a = 1;\n']) {
        for (const shell of [`// ${notice}`, `/* ${notice} */`]) {
          const input =
            '/* MIT License */' + separator + 'const b = 2; ' + shell
          expectStableMask(input)
          expect(
            rankLicenses(input, licenses, { includeDiffs: false }).results[0],
          ).toMatchObject({
            licenseId: 'MIT',
            confidence: 'Likely',
            flags: { needsManualReview: false },
          })
        }
      }
    })

    it.each([
      'Only personal use-case identifiers are logged.',
      'Only for personal use-cases is this message logged.',
      'Use of read-only buffers is allowed.',
      'Use of no-op callbacks is permitted.',
      'Only personal use-case identifiers are logged, but commercial use is permitted.',
    ])('ranks past hyphenated implementation terms: %s', (notice) => {
      for (const shell of [`// ${notice}`, `/* ${notice} */`]) {
        const input =
          '/* MIT License */\nconst a = 1; ' + shell + '\nconst b = 2;'
        expectStableMask(input)
        expect(normalizeStrict(input)).toBe('mit license')
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results[0],
        ).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Likely',
          flags: { needsManualReview: false },
        })
      }
    })

    it.each(['/* MIT License */', '/*\n * MIT License\n */'])(
      'retains source after incomplete closing-line declarations: %j',
      (header) => {
        expect(
          rankLicenses(header + ' const a = ;\nconst b = 2;', licenses, {
            includeDiffs: false,
          }).results,
        ).toHaveLength(0)
      },
    )

    it.each([
      'Use is permitted only for personal use.',
      'Usage is allowed for research use only.',
      'Distribution is only permitted for academic use.',
      'Use is permitted (for personal use only).',
      'Use is permitted (only for personal use).',
      'Use is permitted (for personal use only), not for commercial use.',
    ])('keeps an exclusive permission comment authoritative: %s', (comment) => {
      for (const shell of [`// ${comment}`, `/* ${comment} */`]) {
        const input = '/* MIT License */\nconst a = 1;\nconst b = 2; ' + shell
        const masked = expectStableMask(input)
        expect(masked.indexOf(comment)).toBe(input.indexOf(comment))
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      }
    })

    it.each([
      'const b = ;',
      'let b = 1 + ;',
      'var b = /* implementation */;',
      'const b = call(,);',
      'const b = 2,;',
    ])(
      'keeps incomplete declaration operands out of ranking: %s',
      (declaration) => {
        const input =
          '/* MIT License */\nconst a = 1;\n' + declaration + '\nconst c = 3;'
        expectStableMask(input)
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      },
    )

    it.each([
      'Use is prohibited.',
      'Distribution is forbidden.',
      'Modification is not allowed.',
      'Use is not permitted.',
      'No use is permitted.',
      'Use is never allowed.',
      'Use is permitted. Distribution is prohibited.',
      'Commercial use is permitted. Use is prohibited.',
      'Use is prohibited. Commercial use is permitted.',
      'Use is permitted for personal use only. Do not edit generated code.',
      'Use is permitted. For personal use only.',
      'Use is permitted; only for personal use.',
      'For personal use only (including evaluation).',
      'For personal use only including evaluation.',
      'Only personal use (including evaluation).',
      'Only for personal use: evaluation.',
      'Only personal use - evaluation.',
      'Only personal use-cases are permitted.',
      'Only for personal use-cases are allowed.',
      'Only personal use-cases.',
      'Only for personal use-cases: evaluation.',
      'For personal use-cases only.',
      'Use is permitted for personal use-cases only.',
      'Only personal use-cases are not allowed.',
      'No commercial use-cases are permitted.',
      'Use of read-only buffers is not allowed.',
      'Use of no-op callbacks is only permitted for personal use.',
      'Use is permitted, but for personal use only.',
      'Use is permitted, but only for personal use.',
      'Use is permitted for (personal use only).',
      'Use is permitted (personal use only).',
      'Use is permitted and for personal use only.',
      'Use is permitted, however, only for personal use.',
      'Use is permitted, yet for personal use only.',
      'Use is permitted; however, for personal use only.',
      'Use is permitted. But only personal use.',
      'Use is permitted, but (for personal use only).',
      'Use is permitted, and for (personal use only).',
      'Use is permitted, but for (personal use only).',
      'Use is permitted, however for (personal use only).',
      'Use is permitted, yet for (personal use only).',
      'Use is permitted, and only for (personal use).',
      'Use is permitted, but only for (personal use).',
      'Use is permitted, however only for (personal use).',
      'Use is permitted, yet only for (personal use).',
      'For (personal use only).',
      'Only for (personal use).',
      'Only personal use is permitted.',
      'No commercial use is permitted.',
      'Use is permitted for non  commercial use only.',
      'Use is permitted for non-commercial use only.',
      'Use of this software is prohibited.',
    ])('retains a finite prohibition after source: %s', (comment) => {
      for (const shell of [`// ${comment}`, `/* ${comment} */`]) {
        const input = '/* MIT License */\nconst a = 1;\nconst b = 2; ' + shell
        const masked = expectStableMask(input)
        expect(masked.indexOf(comment)).toBe(input.indexOf(comment))
        expect(normalizeStrict(input)).toContain(
          comment.toLowerCase().replace(/\s+/g, ' ').replace(/\.$/, ''),
        )
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      }
    })

    it.each(['const b = (];', 'const b = 2);', 'const b = ([)];'])(
      'retains mismatched continuation delimiters: %s',
      (declaration) => {
        const input =
          '/* MIT License */\nconst a = 1;\n' + declaration + '\nconst c = 3;'
        expectStableMask(input)
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      },
    )
    it.each(['/* MIT License */', '/*\n * MIT License\n */'])(
      'ranks continuation past ordinary inline comments after %j',
      (header) => {
        for (const comments of [
          '/* implementation */',
          '/* implementation */ /* detail */',
        ]) {
          const input = header + ' ' + comments + ' const a = 1;\nconst b = 2;'
          expectStableMask(input)
          expect(
            rankLicenses(input, licenses, { includeDiffs: false }).results[0],
          ).toMatchObject({
            licenseId: 'MIT',
            confidence: 'Likely',
            flags: { needsManualReview: false },
          })
        }
      },
    )

    it.each(['const b = (1);', 'let b = [1, 2];', 'var b = { value: [1] };'])(
      'ranks continuation past balanced declaration delimiters: %s',
      (declaration) => {
        const input =
          '/* MIT License */\nconst a = 1;\n' + declaration + '\nconst c = 3;'
        expectStableMask(input)
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results[0],
        ).toMatchObject({ licenseId: 'MIT', confidence: 'Likely' })
      },
    )

    it.each([
      'const a = 1; // Redistribution is prohibited.',
      'const a = 1; /* Redistribution is prohibited. */',
      '/* Redistribution is prohibited. */ const a = 1;',
    ])('preserves restrictions beside ordinary inline comments: %s', (tail) => {
      for (const header of ['/* MIT License */', '/*\n * MIT License\n */']) {
        const input =
          header + ' /* implementation */ ' + tail + '\nconst b = 2;'
        const comment = tail.slice(tail.indexOf('/'))
        const masked = expectStableMask(input)
        expect(masked.indexOf(comment)).toBe(input.indexOf(comment))
        expect(normalizeStrict(input)).toContain('redistribution is prohibited')
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      }
    })

    it('keeps license prose after ordinary inline comments and source', () => {
      for (const header of ['/* MIT License */', '/*\n * MIT License\n */']) {
        const input =
          header + ' /* implementation */ const a = 1;\nconst b = 2;\n' + mit
        const masked = expectStableMask(input)
        expect(masked.indexOf(mit)).toBe(input.indexOf(mit))
        expect(normalizeStrict(input)).toContain(normalizeStrict(mit))
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results[0],
        ).toMatchObject({ licenseId: 'MIT', confidence: 'Exact' })
      }
    })

    it.each(['/* MIT License */', '/*\n * MIT License\n */'])(
      'ranks code starting on the closing line of %j',
      (header) => {
        const input = header + ' const a = 1;\nconst b = 2;'
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results[0],
        ).toMatchObject({ licenseId: 'MIT', confidence: 'Likely' })
        expect(
          rankLicenses(input + '\n// Redistribution is prohibited.', licenses, {
            includeDiffs: false,
          }).results,
        ).toHaveLength(0)
      },
    )

    it.each(['\n', '\r\n', '\r', '\u2028', '\u2029'])(
      'ranks successive declarations across %j line endings',
      (newline) => {
        for (const header of [
          '/* MIT License */',
          ['/*', ' * MIT License', ' */'].join(newline),
        ]) {
          const input = [header, 'const a = 1;', 'const b = 2;'].join(newline)
          const masked = expectStableMask(input)
          expect(masked.slice(0, header.length)).toBe(header)
          expect(masked.match(/[\r\n\u2028\u2029]/g)).toEqual(
            input.match(/[\r\n\u2028\u2029]/g),
          )
          expect(
            rankLicenses(input, licenses, { includeDiffs: false }).results[0],
          ).toMatchObject({ licenseId: 'MIT', confidence: 'Likely' })
        }
        expect(
          rankLicenses(
            '/* MIT License */ const a = 1; const b = 2;',
            licenses,
            { includeDiffs: false },
          ).results[0],
        ).toMatchObject({ licenseId: 'MIT', confidence: 'Likely' })
      },
    )

    it.each([
      '\nconst b = 2;',
      '\n \t\nconst b = 2;',
      '\nstate.value = 2;\napi.run();',
      '\n++count;\ncount++;',
      '\nif (ready) { api.run(); }\nwhile (ready) break;',
    ])('ranks bounded recognized continuation: %j', (code) => {
      const input = '/* MIT License */\nconst a = 1;' + code
      expectStableMask(input)
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results[0],
      ).toMatchObject({ licenseId: 'MIT', confidence: 'Likely' })
    })

    it.each([
      '// Redistribution is prohibited.',
      '/* This project is not licensed under MIT. */',
      'const c = 3; // Redistribution is prohibited.',
      'const c = 3; /* This project is not licensed under MIT. */',
    ])('keeps genuine restrictions authoritative: %s', (tail) => {
      const input = '/* MIT License */\nconst a = 1;\nconst b = 2;\n' + tail
      const comment = tail.slice(tail.indexOf('/'))
      const masked = expectStableMask(input)
      expect(masked.indexOf(comment)).toBe(input.indexOf(comment))
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    })

    it('keeps a real full license body after successive source statements', () => {
      const input = '/* MIT License */\nconst a = 1;\nconst b = 2;\n' + mit
      const masked = expectStableMask(input)
      expect(masked.indexOf(mit)).toBe(input.indexOf(mit))
      expect(normalizeStrict(input)).toContain(normalizeStrict(mit))
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results[0],
      ).toMatchObject({ licenseId: 'MIT', confidence: 'Exact' })
    })

    it.each(['\u2028', '\u2029', '\u000b', '\u000c', '\u0085'])(
      'retains ambiguous SQL restrictions across %j controls',
      (separator) => {
        const sql = '-- Redistribution is prohibited.' + separator + 'SELECT 1;'
        const input = '/* MIT License */\nconst a = 1;\nconst b = 2;\n' + sql
        const masked = expectStableMask(input)
        expect(masked.indexOf(sql)).toBe(input.indexOf(sql))
        expect(normalizeStrict(input)).toContain('redistribution is prohibited')
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      },
    )
  })

  describe('review follow-up license denial source boundaries', () => {
    it.each([
      ['angle assertion', '(<boolean>this_project_is_not_licensed_under_MIT);'],
      [
        'call after a declaration',
        'const marker = true;\nthis_project_is_not_licensed_under_MIT();',
      ],
      ['never denial', '(<boolean>this_project_is_never_licensed_under_MIT);'],
      [
        'no-longer denial',
        '(<boolean>this_project_is_no_longer_licensed_under_MIT);',
      ],
      [
        'contracted denial',
        '(<boolean>this_project_isn_t_licensed_under_MIT);',
      ],
      [
        'license list',
        '(<boolean>this_project_is_not_licensed_under_ISC_or_MIT);',
      ],
      ['licensed adjective', '(<boolean>this_project_is_not_MIT_licensed);'],
    ])('retains a full MIT comment before source: %s', (_name, code) => {
      const comment = `/*\n${mit}\n*/`
      const input = comment + '\n' + code
      const masked = expectStableMask(input)
      expect(masked.slice(0, comment.length)).toBe(comment)
      const result = rankLicenses(input, licenses, { includeDiffs: false })
      expect(result.results[0]).toMatchObject({
        licenseId: 'MIT',
        flags: { needsManualReview: false },
      })
      expect(result.results[0].confidence).not.toBe('Possible')

      const denial = '// This project is not licensed under MIT.'
      const restricted = input + '\n' + denial
      const restrictedMask = expectStableMask(restricted)
      expect(restrictedMask.indexOf(denial)).toBe(restricted.indexOf(denial))
      expect(
        rankLicenses(restricted, licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    })

    it.each([
      ['TypeScript fence', '```ts\n', '\n```'],
      ['text fence', '```text\n', '\n```'],
      ['HTML script', '<script>\n', '\n</script>'],
    ])('preserves actual denial comments in a %s', (_name, prefix, suffix) => {
      const comment = '/* SPDX-License-Identifier: MIT */'
      const identifier = 'this_project_is_not_licensed_under_MIT'
      const denial = '// This project is not licensed under MIT.'
      const input = `${prefix}${comment}\nconst marker = true;\n${identifier}();\n${denial}${suffix}`
      const masked = expectStableMask(input)
      expect(masked).not.toContain(identifier)
      expect(masked.indexOf(comment)).toBe(input.indexOf(comment))
      expect(masked.indexOf(denial)).toBe(input.indexOf(denial))
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    })
  })

  describe('review follow-up type assertion boundaries', () => {
    it.each([
      '<pre>"MIT License"',
      '(<pre>"MIT License")',
      '<License>"MIT"',
      '<license.text>"MIT"',
      '<object>"MIT License"',
    ])('preserves ambiguous unclosed markup: %s', (input) => {
      expect(expectStableMask(input)).toBe(input)
    })

    it.each([
      ['asserted script', '(', ' as const);'],
      ['nested satisfies script', '[(', ' satisfies unknown)];'],
    ])('excludes %s from HTML data masking', (_name, prefix, suffix) => {
      const comment = '/* SPDX-License-Identifier: MIT */'
      const element = `<script type="text/plain">\n{${comment}}\nSPDX-License-Identifier: Apache-2.0\n</script>`
      const input = prefix + element + suffix
      expect(
        sourceContainerExclusions(input, new Set([prefix.length])),
      ).toContainEqual({
        start: prefix.length,
        end: prefix.length + element.length,
        includeStart: true,
      })
      const masked = expectStableMask(input)
      expect(masked).not.toContain('Apache-2.0')
      expect(masked.indexOf(comment)).toBe(input.indexOf(comment))
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
    })

    it.each(['', 'ts', 'text'])(
      'retains type syntax as source evidence in %j fences',
      (language) => {
        const comment = '// SPDX-License-Identifier: MIT'
        const input = `\`\`\`${language}\n${comment}\n(\`\nSPDX-License-Identifier: Apache-2.0\n\` as const);\n\`\`\``
        const masked = expectStableMask(input)
        expect(masked).not.toContain('Apache-2.0')
        expect(masked.indexOf(comment)).toBe(input.indexOf(comment))
        expect(spdxLineExpressions(input)).toEqual(['MIT'])
      },
    )

    it('preserves plain markup and parenthesized license prose beside a fence', () => {
      const input =
        '<pre>MIT License</pre>;\n("Proprietary");\n```text\nRedistribution is prohibited.\n```'
      const masked = expectStableMask(input)
      expect(masked).toContain('MIT License')
      expect(masked).toContain('("Proprietary")')
      expect(masked).toContain('Redistribution is prohibited.')
    })
  })

  it.each([
    '<script type="text/plain"></script>`SPDX-License-Identifier: MIT`;',
    '<script>{1}</script>`SPDX-License-Identifier: MIT`;',
  ])('keeps real JSX template tags in source mode: %s', (input) => {
    expect(expectStableMask(input)).not.toContain(
      'SPDX-License-Identifier: MIT',
    )
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results,
    ).toHaveLength(0)
  })

  it.each([
    '<script type="application/json">\n{"example":"/*"}\n</script>',
    '~~~text\n/*\n~~~',
    '```text\n/*\n```',
  ])(
    'does not let comment-like data escape an earlier container: %s',
    (prefix) => {
      for (const [open, close] of [
        ['<script>', '</script>'],
        ['```js', '```'],
      ]) {
        const input = prefix + '\n' + open + '\n' + fake + '\n' + close
        expect(expectStableMask(input)).not.toContain(
          'SPDX-License-Identifier: MIT',
        )
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
        const declared =
          prefix +
          '\n' +
          open +
          '\n' +
          apacheComment +
          '\n' +
          fake +
          '\n' +
          close
        expect(expectStableMask(declared)).toContain(apacheComment)
        expect(
          rankLicenses(declared, licenses, { includeDiffs: false }).results[0],
        ).toMatchObject({ licenseId: 'Apache-2.0', confidence: 'Exact' })
      }
    },
  )

  it.each([
    ['C macro raw string', 'const char* value = MACRO R"tag(\n', '\n)tag";'],
    ['adjacent C string', 'const char* value = "prefix" R"tag(\n', '\n)tag";'],
    ['Rust raw string', 'let value = r#"\n', '\n"#;'],
    [
      'template with trailing prose',
      'const value = `\n',
      '\n`;\nThis is an ordinary note.',
    ],
  ])('keeps wrapper-like contents inside %s', (_name, opening, closing) => {
    for (const payload of [
      '<script>\nSPDX-License-Identifier: MIT\n</script>',
      '~~~text\nSPDX-License-Identifier: MIT\n~~~',
    ]) {
      const input = opening + payload + closing
      expect(expectStableMask(input)).not.toContain(
        'SPDX-License-Identifier: MIT',
      )
      expect(spdxLineExpressions(input)).toEqual([])
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
      expect(
        rankLicenses(apacheComment + '\n' + input, licenses, {
          includeDiffs: false,
        }).results[0],
      ).toMatchObject({ licenseId: 'Apache-2.0', confidence: 'Exact' })
    }
  })

  it.each([
    '<script type="text/plain">\nThis project is proprietary.\n</script>',
    '```js\n"This project is proprietary";\n```',
  ])(
    'does not reinterpret document markers in a real block comment: %s',
    (content) => {
      const input =
        '/* SPDX-License-Identifier: MIT */\n/*\n' + content + '\n*/'
      expect(expectStableMask(input)).toBe(input)
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    },
  )

  it.each([
    '<pre>{1}<script type="text/plain">{/* This project is not licensed under MIT */}</script></pre>',
    '<><script type="text/plain">{/* This project is not licensed under MIT */}</script>{1}</>',
    '<script type={"text/plain"}>{/* This project is not licensed under MIT */}</script>',
  ])(
    'preserves actual JSX restrictions around script-like elements: %s',
    (code) => {
      const input = '/* SPDX-License-Identifier: MIT */\n' + code
      expect(expectStableMask(input)).toContain(
        'This project is not licensed under MIT',
      )
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    },
  )
})
