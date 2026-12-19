import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import {
  maskSpdxSource,
  spdxLineExpressions,
} from '../src/core/spdx-expression'
import { licenses } from '../src/data/licenses.generated'

const begin = 'SPDX-SnippetBegin'
const end = 'SPDX-SnippetEnd'
const mit = 'SPDX-License-Identifier: MIT'
const apache = '// SPDX-License-Identifier: Apache-2.0'
const rank = (text: string) =>
  rankLicenses(text, licenses, { includeDiffs: false })

describe('snippet declarations are not file declarations', () => {
  it.each([
    ['', ''],
    ['# ', ''],
    ['// ', ''],
    [';;; ', ''],
    ['-- ', ''],
    ['/* ', ' */'],
    ['<!-- ', ' -->'],
  ])('recognizes standalone tags in %j ... %j', (open, close) => {
    const wrap = (field: string) => open + field + close
    const snippet = [wrap(begin), wrap(mit), wrap(end)].join('\r\n')
    expect.soft(rank(snippet).spdxExpression).toBeUndefined()
    expect(rank(snippet).results).toEqual([])
    expect(spdxLineExpressions(snippet)).toEqual([])
    for (const text of [apache + '\n' + snippet, snippet + '\n' + apache]) {
      expect(spdxLineExpressions(text)).toEqual(['Apache-2.0'])
      expect(rank(text)).toMatchObject({
        spdxExpression: 'Apache-2.0',
        results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
      })
    }
  })

  it('does not promote a declaration from a source file containing only a snippet', () => {
    const text = [
      'const original = 1;',
      '/* ' + begin + ' */',
      '// ' + mit,
      'const imported = 2;',
      '/* ' + end + ' */',
    ].join('\n')
    expect(rank(text).results).toEqual([])
    expect(spdxLineExpressions(text)).toEqual([])
  })

  it('does not close a snippet at a JavaScript decrement', () => {
    const text = [
      '// ' + begin,
      'let SPDX = 3, SnippetEnd = 1;',
      '--SPDX-SnippetEnd',
      '// ' + mit,
      '// ' + end,
      apache,
    ].join('\n')
    expect(spdxLineExpressions(text)).toEqual(['Apache-2.0'])
  })

  it.each([
    '#if 1 /*',
    '# if 1 /*',
    '#define VALUE 42 /*',
    '#define LABEL "/*" /*',
  ])('keeps snippets opened inside %s out of file scope', (directive) => {
    const snippet = [
      directive,
      ' * ' + begin,
      ' * ' + mit,
      ' */',
      'int x;',
      '// ' + end,
      '#endif',
    ].join('\n')
    expect(spdxLineExpressions(snippet)).toEqual([])
    expect(rank(snippet).results).toEqual([])
    expect(rank(snippet + '\n' + apache)).toMatchObject({
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
  })

  it.each([
    '#define SAMPLE "/*"',
    '#if 1 // /*',
    '# a shell comment /*',
    '#!/bin/sh\n#if 1 /*',
  ])('does not start a snippet after a false opener: %s', (prefix) => {
    const input = [prefix, ' * ' + begin, apache].join('\n')
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
  })

  it.each([
    ['int x; /*', ' * ' + end, ' */'],
    ['#if 1 /*', ' * ' + end, ' */', '#endif'],
    ['int x; /* first */ /*', ' * ' + end, ' */'],
    ['const char *s = "//"; /*', ' * ' + end, ' */'],
    ['// Example:', '// ' + end],
  ])('resumes file scope after %s', (...ending) => {
    const snippet = ['// ' + begin, ...ending].join('\n')
    const after = snippet + '\n' + apache
    expect(spdxLineExpressions(after)).toEqual(['Apache-2.0'])
    expect(rank(after)).toMatchObject({
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
    const restricted = [
      apache,
      snippet,
      '// Commercial use is prohibited.',
    ].join('\n')
    expect(maskSpdxSource(restricted)).toContain(
      'Commercial use is prohibited.',
    )
    expect(rank(restricted)).toMatchObject({
      inputType: 'mixed-license-text',
      results: [],
    })
  })

  it.each([
    ['const char *s = "/*";', ' * ' + end],
    ['int x; // fake /*', ' * ' + end],
    ['// fake /*', ' * ' + end],
    ['# fake /*', ' * ' + end],
    ['Example:', '~~~js', '// ' + end, '~~~'],
    ['<pre>', '<!-- ' + end + ' -->', '</pre>'],
  ])('does not end a real snippet inside %s', (...example) => {
    const input = [
      '// ' + begin,
      ...example,
      '// ' + mit,
      '// Commercial use is prohibited.',
      '// ' + end,
      apache,
    ].join('\n')
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    expect(rank(input)).toMatchObject({
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
  })

  it('retains the file header beside a compact HTML snippet field', () => {
    const input = [
      '<!--' + begin + '-->',
      '<!--' + mit + '-->',
      '<!--' + end + '-->',
      apache,
    ].join('\n')
    expect(rank(input)).toMatchObject({
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
  })

  it('preserves file declaration order around nested source snippets', () => {
    const input = [
      apache,
      '/*',
      ' * ' + begin,
      ' * ' + mit,
      ' */',
      '// ' + begin,
      '// SPDX-License-Identifier: BSD-3-Clause',
      '// ' + end,
      'const result = 1; // ' + mit,
      '// ' + end,
      '// SPDX-License-Identifier: ISC',
    ].join('\n')
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0', 'ISC'])
    expect(rank(input).spdxExpression).toBe('Apache-2.0 AND ISC')
  })

  it('keeps an unclosed snippet local through EOF and ignores a stray end', () => {
    const input = ['// ' + end, apache, '// ' + begin, '// ' + mit].join('\n')
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    expect(rank(input).results[0]?.confidence).toBe('Exact')
  })

  it.each([
    'const doc = `\n// ' + begin + '\n`;',
    'sample = """\n# ' + begin + '\n"""',
    '// See ' + begin + ' for details.',
    '// ' + begin + ': example',
    '// "' + begin + '"',
    '// Example:\n// ' + begin,
    '/* Example:\n * ' + begin + '\n */',
    '* ' + begin,
    '// ' + begin + ' */',
    'Example:\n\n~~~js\n// ' + begin + '\n~~~',
    '<pre>\n<!-- ' + begin + ' -->\n</pre>',
  ])('keeps a file declaration after a non-marker (%#)', (prefix) => {
    const text = prefix + '\n' + apache
    expect(spdxLineExpressions(text)).toEqual(['Apache-2.0'])
    expect(rank(text).results[0]?.confidence).toBe('Exact')
  })

  it('ignores a literal end inside a real snippet in either projection', () => {
    const input = [
      '~~~js',
      '// ' + begin,
      'const sample = `\n// ' + end + '\n`;',
      '// ' + mit,
      '// Commercial use is prohibited.',
      '// ' + end,
      '~~~',
      apache,
    ].join('\r\n')
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    expect(rank(input)).toMatchObject({
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
  })

  it.each([
    ['~~~js', '~~~'],
    ['<script>', '</script>'],
  ])(
    'bounds an unclosed snippet to its embedded source in %s',
    (open, close) => {
      const input = [open, '// ' + begin, '// ' + mit, close, apache].join('\n')
      expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
      expect(rank(input)).toMatchObject({
        results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
      })
      const outer = [
        '// ' + begin,
        open,
        '// ' + end,
        close,
        '// ' + mit,
        '// ' + end,
        apache,
      ].join('\n')
      expect(spdxLineExpressions(outer)).toEqual(['Apache-2.0'])
    },
  )

  it.each([
    'Snippet use is restricted to non-commercial purposes.',
    'Commercial use is prohibited.',
    licenses.find((entry) => entry.licenseId === 'MIT')!.text,
  ])(
    'excludes the whole C snippet without hiding exterior restrictions (%#)',
    (body) => {
      const snippet = [
        ' * ' + begin,
        ' * ' + mit,
        ...body.split('\n').map((line) => ' * ' + line),
        ' * ' + end,
      ].join('\r\n')
      const text = [apache, '/*', snippet, ' */'].join('\r\n')
      expect(maskSpdxSource(text)).toBe(
        text.replace(snippet, snippet.replace(/[^\r\n]/g, ' ')),
      )
      expect(rank(text)).toMatchObject({
        results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
      })
      for (const restricted of [
        '// Commercial use is prohibited.\n' + text,
        text.replace(' */', ' * Commercial use is prohibited.\r\n */'),
      ]) {
        expect(spdxLineExpressions(restricted)).toEqual(['Apache-2.0'])
        expect(rank(restricted)).toMatchObject({
          inputType: 'mixed-license-text',
          results: [],
        })
      }
    },
  )
})
