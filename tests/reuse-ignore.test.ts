import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import {
  maskSpdxSource,
  spdxLineExpressions,
} from '../src/core/spdx-expression'
import { licenses } from '../src/data/licenses.generated'

const start = 'REUSE-IgnoreStart'
const end = 'REUSE-IgnoreEnd'
const mit = 'SPDX-License-Identifier: MIT'
const apache = 'SPDX-License-Identifier: Apache-2.0'
const restriction = 'Commercial use is prohibited.'
const rank = (text: string) =>
  rankLicenses(text, licenses, { includeDiffs: false })

function expectApache(text: string) {
  expect(spdxLineExpressions(text)).toEqual(['Apache-2.0'])
  expect(rank(text)).toMatchObject({
    spdxExpression: 'Apache-2.0',
    results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
  })
}

describe('REUSE ignore blocks', () => {
  it('distinguishes JavaScript empty statements from Lisp semicolon comments', () => {
    const js = ['// ' + mit, 'let REUSE = 2, IgnoreStart = 1, IgnoreEnd = 0;']
    for (const closer of ['// ' + end, ';' + end]) {
      const live = [';' + start, '// This project is proprietary.', closer]
      expect(rank([...js, ...live].join('\n'))).toMatchObject({
        inputType: 'mixed-license-text',
        results: [],
      })
    }
    expectApache(
      [
        '(defvar answer 42)',
        '; ' + start,
        '; ' + mit,
        '; ' + end,
        '; ' + apache,
      ].join('\n'),
    )
  })
  it.each([
    ['# ', ''],
    ['// ', ''],
    ['/* ', ' */'],
    ['<!--', '-->'],
  ])('keeps only the exterior evidence with shell %j %j', (open, close) => {
    const wrap = (line: string) => open + line + close
    const block = [start, mit, restriction, end].map(wrap).join('\n')
    expect(rank(block).results).toEqual([])
    expect(spdxLineExpressions(block)).toEqual([])
    expectApache(wrap(apache) + '\n' + block)
    expectApache(block + '\n' + wrap(apache))
    expect(
      rank([wrap(apache), block, wrap(restriction)].join('\n')),
    ).toMatchObject({
      inputType: 'mixed-license-text',
      results: [],
    })
  })

  it.each(['\n', '\r\n', '\r'])('preserves offsets and %j newlines', (nl) => {
    const block = [start, mit, 'sample \u{1f680}', end]
      .map((line) => ' * ' + line)
      .join(nl)
    const input = ['/*', block, ' */', '// ' + apache].join(nl)
    const masked = maskSpdxSource(input)
    expect(masked).toBe(input.replace(block, block.replace(/[^\r\n]/g, ' ')))
    expect(maskSpdxSource(masked)).toBe(masked)
    expectApache(input)
  })

  it('keeps evidence beside unmatched markers and bare executable identifiers', () => {
    for (const [open, close] of [
      ['# ' + start, ''],
      ['', '# ' + end],
      ['let REUSE = 1, IgnoreStart = 0;\n' + start, '// ' + end],
      ['// ' + start, end],
    ]) {
      expectApache([open, '# ' + apache, close].join('\n'))
      expect(
        rank(['# ' + mit, open, '# ' + restriction, close].join('\n')),
      ).toMatchObject({
        inputType: 'mixed-license-text',
        results: [],
      })
    }
  })

  it('masks a proved nested pair without suppressing the unclosed outer body', () => {
    expectApache(
      [start, apache, start, mit, end].map((line) => '# ' + line).join('\n'),
    )
  })

  it('does not treat a bare JavaScript subtraction as an ignore directive', () => {
    const lines = [
      '// ' + mit,
      'let REUSE = 2, IgnoreStart = 1;',
      start,
      '// ' + restriction,
      '// ' + end,
    ]
    expect(rank(lines.join('\n'))).toMatchObject({
      inputType: 'mixed-license-text',
      results: [],
    })
  })

  it.each([
    ['const tag = "<pre>";', 'const close = "</pre>";'],
    ['const tick = "`";', 'const tick2 = "`";'],
  ])(
    'keeps source comments between quoted example delimiters: %s',
    (before, after) => {
      expectApache(
        [
          before,
          '// ' + start,
          '// ' + mit,
          '// ' + end,
          after,
          '// ' + apache,
        ].join('\n'),
      )
    },
  )

  it.each([
    ['~~~js', '~~~'],
    ['<script>', '</script>'],
  ])('does not pair a marker across the boundary of %s', (open, close) => {
    expectApache(
      [open, '// ' + start, close, '// ' + apache, '// ' + end].join('\n'),
    )
    expectApache(
      ['// ' + start, '// ' + apache, open, '// ' + end, close].join('\n'),
    )
  })

  it('does not interchange REUSE and snippet ends', () => {
    for (const [open, stray, close] of [
      [start, 'SPDX-SnippetEnd', end],
      ['SPDX-SnippetBegin', end, 'SPDX-SnippetEnd'],
    ]) {
      expectApache(
        [open, stray, mit, close, apache]
          .map((line) => '// ' + line)
          .join('\n'),
      )
    }
  })

  it('keeps restrictions after a closing boundary even with a foreign opener inside', () => {
    for (const fields of [
      ['SPDX-SnippetBegin', start, 'SPDX-SnippetEnd', restriction, end],
      [start, 'SPDX-SnippetBegin', end, restriction, 'SPDX-SnippetEnd'],
    ]) {
      const text = [apache, ...fields].map((line) => '// ' + line).join('\n')
      expect(rank(text)).toMatchObject({
        inputType: 'mixed-license-text',
        results: [],
      })
    }
  })

  it.each([
    'const example = `\n// MARK\n`;',
    'sample = """\n# MARK\n"""',
    '// For details see MARK.',
    '// MARK: sample',
    '// Example:\n// MARK',
    'Example:\n\n~~~js\n// MARK\n~~~',
    '<pre>\n<!-- MARK -->\n</pre>',
    'The inline example is `shown here:\n// MARK\nlike this`.',
  ])('does not take boundaries from %j', (template) => {
    expectApache(
      [template.replace('MARK', start), '// ' + apache, '// ' + end].join('\n'),
    )
    expectApache(
      [
        '// ' + start,
        template.replace('MARK', end),
        '// ' + mit,
        '// ' + end,
        '// ' + apache,
      ].join('\n'),
    )
  })

  it('does not take either boundary from shell here-document data', () => {
    const doc = (marker: string) => ["cat <<'DOC'", '# ' + marker, 'DOC']
    expectApache(
      ['#!/bin/sh', ...doc(start), '# ' + apache, '# ' + end].join('\n'),
    )
    expectApache(
      [
        '#!/bin/sh',
        '# ' + start,
        ...doc(end),
        '# ' + mit,
        '# ' + end,
        '# ' + apache,
      ].join('\n'),
    )
  })

  it('keeps exterior license terms without any SPDX declaration', () => {
    const terms = licenses.find((entry) => entry.licenseId === 'MIT')!.text
    const block = ['# ' + start, restriction, '# ' + end].join('\n')
    expect(rank(block + '\n' + terms).results).toEqual(rank(terms).results)
    expect(rank(['# ' + start, terms, '# ' + end].join('\n')).results).toEqual(
      [],
    )
  })
})
