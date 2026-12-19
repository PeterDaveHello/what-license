import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'
import lgpl from './fixtures/LGPL-3.0.txt?raw'

const denial = 'The following license does not apply to this project:'
const text = (id: string) =>
  licenses.find((entry) => entry.licenseId === id)!.text
const mit = text('MIT')
const isc = text('ISC')
const rank = (input: string) =>
  rankLicenses(input, licenses, { includeDiffs: false })

function block(...parts: string[]): string {
  return (
    '/*\n' +
    parts
      .join('\n\n')
      .trimEnd()
      .split('\n')
      .map((line) => (line ? ' * ' + line : ' *'))
      .join('\n') +
    '\n */'
  )
}

describe('following license denial in a block comment', () => {
  it('excludes a body inside the comment without claiming a project license', () => {
    const response = rank(block(denial, mit))
    expect(response.results).toEqual([])
    expect(response.message).toContain('excluded')
  })

  it.each([
    block(denial, mit) + '\n' + isc,
    isc + '\n' + block(denial, mit),
    block(denial, mit, isc),
    block(isc, denial, mit),
    block(denial, mit) + '\n' + block(isc),
    block(isc) + '\n' + block(denial, mit),
    block(denial.replace('not apply', 'not\napply'), mit) + '\n' + isc,
  ])('preserves the independent ISC body (%#)', (input) => {
    expect(rank(input).results.map((r) => r.licenseId)).toEqual(['ISC'])
  })

  it('preserves the raw comment suffix, punctuation and independent prose', () => {
    const crlf = (input: string) => input.replaceAll('\n', '\r\n')
    const suffix = '！另見𠮷。'
    const input = crlf(block(denial, mit.trimEnd() + suffix) + '\n' + isc)
    expect(rank(input)).toEqual(rank(crlf(block(suffix) + '\n' + isc)))
  })

  it('does not bind a comment heading to a body outside its closing delimiter', () => {
    expect(rank(block(denial) + '\n' + mit).results[0]?.licenseId).toBe('MIT')
  })

  it('retains an unasserted denial inside the comment', () => {
    expect(
      rank(block('It is not true that\n' + denial, mit)).results[0]?.licenseId,
    ).toBe('MIT')
  })

  it.each([
    block('Third-party notices:', denial, mit),
    'Third-party notices:\n' + block(denial, mit),
  ])('keeps the inherited third-party scope (%#)', (input) => {
    const response = rank(input)
    expect(response.results).toEqual([])
    expect(response.message).toContain('third-party')
  })

  it('does not exclude a body modified by an additional comment paragraph', () => {
    const changed = mit.replace(
      'Permission is hereby',
      '不得轉售。\n\nPermission is hereby',
    )
    expect(rank(block(denial, changed)).message).not.toContain(
      'explicitly excluded',
    )
    expect(rank(block(denial, changed)).results.length).toBeGreaterThan(0)
  })

  it('does not interpret comment-like string data as a declaration', () => {
    const source = 'const example = `' + block(denial, mit) + '`;'
    expect(rank(source).message).not.toContain('explicitly excluded')
    expect(
      rank(source + '\n/* SPDX-License-Identifier: MIT */').results.map(
        (r) => r.licenseId,
      ),
    ).toEqual(['MIT'])
  })

  it('keeps source string data separate from a real license comment', () => {
    const source = 'const example = "note";\n' + block(denial, mit)
    expect(
      rank(source + '\n/* SPDX-License-Identifier: ISC */').results.map(
        (r) => r.licenseId,
      ),
    ).toEqual(['ISC'])
  })

  it('keeps a source prefix and the independent prose after its comment', () => {
    const prefix = 'const flag = 1;\n'
    expect(rank(prefix + block(denial, mit) + '\n' + isc)).toEqual(
      rank(prefix + '\n' + isc),
    )
  })
})

function lineComments(...parts: string[]): string {
  return parts
    .map((part) => part.trimEnd())
    .join('\n\n')
    .split('\n')
    .map((line) => '// ' + line)
    .join('\n')
}

describe('following license denial in consecutive line comments', () => {
  const denied = lineComments(denial, mit)
  const spdx = '/* SPDX-License-Identifier: ISC */'

  it('excludes only the denied body in source', () => {
    expect(rank(denied).message).toContain('explicitly excluded')
    expect(rank(denied + '\n' + spdx)).toEqual(rank(spdx))
  })

  it.each([
    lineComments(denial, mit, isc),
    lineComments(denial, mit, isc).replaceAll('\n', '\r\n  '),
    denied + '\n' + block(isc),
    denied + '\n' + isc,
    isc + '\n' + denied,
  ])('retains the independent adjacent ISC body (%#)', (input) => {
    expect(rank(input).results.map((result) => result.licenseId)).toEqual([
      'ISC',
    ])
  })

  it.each(['\n\n', '\nconst x = 1;\n', '\n/* independent */\n'])(
    'does not bind separate comment runs (%#)',
    (gap) => {
      const response = rank(lineComments(denial) + gap + lineComments(mit))
      expect(response.results[0]?.licenseId).toBe('MIT')
    },
  )

  it('does not bind a line comment heading to a block comment body', () => {
    const response = rank(lineComments(denial) + '\n' + block(mit))
    expect(response.results[0]?.licenseId).toBe('MIT')
  })

  it('keeps a source prefix and the plain license after the comment run', () => {
    const prefix = 'const flag = 1;\n'
    expect(rank(prefix + denied + '\n' + isc)).toEqual(
      rank(prefix + '\n' + isc),
    )
  })

  it('keeps template literal data separate from real line comments', () => {
    const source = 'const example = `\n' + denied + '\n`;\n'
    expect(rank(source).message).not.toContain('explicitly excluded')
    expect(rank(source + denied + '\n' + spdx)).toEqual(rank(source + spdx))
  })

  it('retains third-party scope in the same run', () => {
    const response = rank(lineComments('Third-party notices:', denial, mit))
    expect(response.message).toContain('third-party')
  })

  it('preserves the raw suffix of a denied body across CRLF', () => {
    const crlf = (input: string) => input.replaceAll('\n', '\r\n')
    const suffix = '！另見𠮷。'
    expect(rank(crlf(denied + suffix + '\n' + isc))).toEqual(
      rank(crlf(lineComments(suffix) + '\n' + isc)),
    )
  })
})

describe('following license denial', () => {
  it.each(['\n', '\r\n  '])(
    'accepts one soft wrap within the heading (%#)',
    (gap) => {
      const prefix = denial.replace('not apply', 'not' + gap + 'apply')
      expect(
        rank([prefix, mit, isc].join('\n')).results.map((r) => r.licenseId),
      ).toEqual(['ISC'])
    },
  )

  it('does not join a heading across a blank paragraph', () => {
    const prefix = denial.replace('not apply', 'not\n \napply')
    expect(rank(prefix + '\n' + mit).results[0]?.licenseId).toBe('MIT')
  })

  it.each([lgpl, lgpl.replace('<http://fsf.org/>', '<https://fsf.org/>')])(
    'excludes only the complete standalone LGPL publication (%#)',
    (body) => {
      expect(rank(denial + '\n' + body).results).toEqual([])
      expect(
        rank([denial, body, isc].join('\n')).results.map((r) => r.licenseId),
      ).toEqual(['ISC'])
    },
  )

  it('does not erase modified standalone LGPL terms', () => {
    const changed = lgpl.replace(
      '0. Additional Definitions.',
      '0. Additional Definitions.\n另有條款。',
    )
    expect(rank(denial + '\n' + changed).results.length).toBeGreaterThan(0)
  })

  it('does not consume punctuation or prose after the standalone publication', () => {
    const tail = '！另有條款。\n' + isc
    expect(rank(denial + '\n' + lgpl.trimEnd() + tail)).toEqual(rank(tail))
  })

  it('prefers the whole SPDX LGPL body over its standalone prefix', () => {
    const response = rank([denial, text('LGPL-3.0-only'), isc].join('\n'))
    expect(response.results.map((r) => r.licenseId)).toEqual(['ISC'])
  })

  it('ends a third-party section at an affirmative project declaration', () => {
    const input = [
      'Third-party notices:',
      isc,
      'This project is licensed under ISC.',
      denial,
      mit,
    ]
    expect(rank(input.join('\n')).results.map((r) => r.licenseId)).toEqual([
      'ISC',
    ])
  })

  it.each([
    'Previously, this project was licensed under ISC.',
    'If this project is licensed under ISC, contact the author.',
    'Previously,\nthis project was licensed under ISC.',
    'Suppose\nthis project is licensed under ISC.',
    'This project is licensed under ISC?',
  ])(
    'keeps a non-current declaration in third-party scope: %s',
    (declaration) => {
      const input = ['Third-party notices:', isc, declaration, denial, mit]
      const response = rank(input.join('\n'))
      expect(response.results.map((r) => r.licenseId)).toEqual(['MIT', 'ISC'])
    },
  )

  it('does not let a dependency declaration reopen project scope', () => {
    const response = rank(
      [
        'Third-party notices:',
        isc,
        'The bundled dependency is licensed under ISC.',
        denial,
        mit,
      ].join('\n'),
    )
    expect(response.results).toEqual([])
    expect(response.message).toContain('third-party')
  })

  it('does not offer a complete body explicitly excluded from the project', () => {
    expect(rank(denial + '\n\n' + mit).results).toEqual([])
  })

  it.each([
    [denial, mit, isc],
    [isc, denial, mit],
    [denial, isc, isc],
    [denial, mit, denial, text('BSD-2-Clause'), isc],
  ])('retains an independent complete body (%#)', (...parts) => {
    expect(rank(parts.join('\n\n')).results).toEqual([rank(isc).results[0]])
  })

  it('preserves both independent bodies on either side', () => {
    const apache = text('Apache-2.0')
    const ids = (input: string) => rank(input).results.map((r) => r.licenseId)
    const expected = ids([isc, apache].join('\n\n'))
    expect(expected).toEqual(expect.arrayContaining(['ISC', 'Apache-2.0']))
    expect(ids([isc, denial, mit, apache].join('\n\n'))).toEqual(expected)
  })

  it('accepts an inline start, reflowed text and a filled copyright field', () => {
    const body = mit.replace(
      '<year> <copyright holders>',
      '2025 Example Authors',
    )
    expect(rank(denial + ' ' + body.replace(/\s+/g, ' ')).results).toEqual([])
  })

  it('does not discard a payment condition inside the copyright field', () => {
    const changed = mit.replace(
      '<year> <copyright holders>',
      '2025 Jane Doe provided a fee is paid per copy',
    )
    const response = rank(denial + '\n\n' + changed)
    expect(response.message).not.toContain('explicitly excluded')
    expect(response.results[0]?.flags.needsManualReview).toBe(true)
  })

  it.each([
    'Confidential Computing Consortium',
    'Confidential\nComputing Consortium',
  ])(
    'excludes the same MIT body regardless of a soft wrap in the organization name: %s',
    (name) => {
      const filled = mit.replace('<year> <copyright holders>', '2025 ' + name)
      expect(
        rank(
          [denial, filled, '/* SPDX-License-Identifier: ISC */'].join('\n\n'),
        ).results.map((result) => result.licenseId),
      ).toEqual(['ISC'])
    },
  )

  it('does not treat a paragraph break in an owner as a soft wrap', () => {
    const changed = mit.replace(
      '<year> <copyright holders>',
      '2025 Confidential\n\nComputing Consortium',
    )
    expect(rank(denial + '\n\n' + changed).message).not.toContain(
      'explicitly excluded',
    )
  })

  it('respects a sentence boundary without a line break', () => {
    expect(rank(isc.trimEnd() + ' ' + denial + ' ' + mit).results).toEqual([
      rank(isc).results[0],
    ])
  })

  it.each([
    'If the following license does not apply to this project:',
    'It is not true that the following license does not apply to this project:',
    'Previously, the following license did not apply to this project:',
    'If\n' + denial,
    'It is not true that\n' + denial,
    'Previously,\n' + denial,
  ])('does not activate a non-project or unasserted denial: %s', (prefix) => {
    expect(rank(prefix + '\n\n' + mit).results[0]?.licenseId).toBe('MIT')
  })

  it.each([
    'The following license does not apply to the bundled dependency:',
    'Third-party notices:\n' + denial,
  ])('preserves third-party scope: %s', (prefix) => {
    const response = rank(prefix + '\n' + mit)
    expect(response.results).toEqual([])
    expect(response.message).toContain('third-party')
  })

  it('does not skip an incomplete body to deny the next complete one', () => {
    const partial = mit.slice(0, mit.indexOf('THE SOFTWARE IS PROVIDED'))
    expect(rank([denial, partial, isc].join('\n')).results[0]?.licenseId).toBe(
      'ISC',
    )
  })

  it('does not resolve an ambiguous intervening reference by proximity', () => {
    const response = rank([denial, 'MIT or ISC?', mit, isc].join('\n'))
    expect(response.results.map((r) => r.licenseId)).toEqual(['MIT', 'ISC'])
  })

  it.each([
    '另有附加條款。\n' + mit,
    mit.replace('Permission is hereby', '不得轉售。\n\nPermission is hereby'),
    mit.replace('<year> <copyright holders>', '2025 Example Authors\n附款'),
    mit.replace('free of charge,', 'free of charge;'),
  ])('does not erase changes invisible to loose matching (%#)', (body) => {
    expect(rank(denial + '\n' + body).results.length).toBeGreaterThan(0)
  })

  it.each(['另有條款。', '；另有條款！', '!', '\n\n另有條款。'])(
    'leaves the raw suffix and independent body intact (%#)',
    (suffix) => {
      const remaining = suffix + '\n\n' + isc
      expect(rank(denial + '\n' + mit.trimEnd() + remaining)).toEqual(
        rank(remaining),
      )
    },
  )

  it('keeps both original slices across CRLF and non-BMP characters', () => {
    const before = isc.trimEnd() + '\r\n另見𠮷：\r\n'
    const after = '！\r\n另有條款。'
    const body = mit.trimEnd().replaceAll('\n', '\r\n')
    const expected = rank(before + after)
    expect(expected.results[0]?.licenseId).toBe('ISC')
    expect(rank(before + denial + '\r\n' + body + after)).toEqual(expected)
  })
})
