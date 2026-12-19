import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'
import { excludedDeclarations } from './fixtures/declaration-scope'

const mit = 'SPDX-License-Identifier: MIT'
const isc = 'SPDX-License-Identifier: ISC'
const denial = 'The above license does not apply to this project.'
const rank = (input: string) =>
  rankLicenses(input, licenses, { includeDiffs: false })

describe('a reference to the above license', () => {
  const block = (lines: string[], margin = '', newline = '\n') =>
    ['/*', ...lines.map((line) => margin + line), '*/'].join(newline)

  const notice = 'SPDX-FileCopyrightText: 2024 Example Authors'
  const bsd = 'SPDX-License-Identifier: BSD-3-Clause'

  it.each([
    'Redistribution Disallowed.',
    'Redistribution Restricted.',
    '王小明. Redistribution Restricted.',
    '禁商用',
    '禁止商用',
    '勿外傳',
    '非商用',
    '本軟體僅供內部使用',
    '未經書面同意不得重新散布本軟體。',
  ])('retains a restriction in place of an owner: %s', (field) => {
    const prefix = [mit, 'SPDX-FileCopyrightText: 2025 ' + field]
    const control = rank([...prefix, isc].join('\n'))
    const result = rank([...prefix, denial, isc].join('\n'))
    expect(result.spdxExpression).toBe(control.spdxExpression)
    expect(result.spdxExpression).toBe('MIT AND ISC')
    expect(result).not.toEqual(rank(isc))
  })

  it.each(['王小明', 'Олена Коваль', 'Redistribution Research Foundation'])(
    'accepts an attribution without a licensing predicate: %s',
    (owner) => {
      expect(
        rank(
          [mit, 'SPDX-FileCopyrightText: 2025 ' + owner, denial, isc].join(
            '\n',
          ),
        ),
      ).toEqual(rank(isc))
    },
  )

  it.each(['file', 'software', 'project'])(
    'resolves a line-final denial of this %s only before a header',
    (object) => {
      const bare = 'The above license does not apply to this ' + object
      for (const wrap of [
        (lines: string[]) => lines.join('\n'),
        (lines: string[]) => lines.map((line) => '// ' + line).join('\n'),
        (lines: string[]) => block(lines, ' * ', '\r\n'),
        (lines: string[]) =>
          lines.map((line) => '/* ' + line + ' */').join('\n'),
      ]) {
        expect(rank(wrap([mit, bare, isc, bare, '', bsd]))).toEqual(rank(bsd))
        for (const continuation of [
          'dependency.',
          'unless approved.',
          '?',
          'is licensed under the ISC License.',
          'SPDX-License-Identifier: Example-Unknown',
        ]) {
          const suffix = [isc, bare, continuation, bsd]
          const unchanged = rank(wrap(suffix))
          expect(rank(wrap([mit, bare, ...suffix]))).toEqual(unchanged)
          expect(unchanged.spdxExpression).toBe(
            rank(wrap([isc, continuation, bsd])).spdxExpression,
          )
          expect(unchanged).not.toEqual(rank(bsd))
        }
      }
    },
  )

  it.each(['License: ISC', 'ISC License'])(
    'recognizes an independent non-SPDX header: %s',
    (header) => {
      expect(rank([mit, denial.slice(0, -1), header].join('\n'))).toEqual(
        rank(header),
      )
    },
  )

  it('looks ahead across repeated unpunctuated declarations inside a comment', () => {
    const pairs = Array.from({ length: 128 }, () => [
      mit,
      denial.slice(0, -1),
    ]).flat()
    expect(rank(block([...pairs, isc], ' * '))).toEqual(rank(isc))
  })

  it.each([
    [notice, mit, denial, isc].join('\n'),
    [mit, notice, denial, isc].join('\n'),
    [mit, notice + '. All rights reserved.', denial, isc].join('\n'),
    block([notice, mit, notice, denial, isc], ' * '),
  ])(
    'ignores verified attribution when resolving the antecedent (%#)',
    (input) => {
      expect(rank(input)).toEqual(rank(isc))
    },
  )

  it.each([
    notice + '. Do not redistribute this software.',
    notice + ' for internal use only.',
    notice + '. This project is licensed under the ISC License.',
    'SPDX-FileCopyrightText: 2024 Pay Royalties.',
    'SPDX-FileCopyrightText: 2024 Retain Notices.',
    'SPDX-FileCopyrightText: 2024 Attribution Required.',
    'Copyright (c) 2026 Acme Inc. Do not redistribute this software.',
    'Copyright 2026 Acme for internal use only.',
  ])('does not discard terms in an attribution: %s', (line) => {
    const prefix = [mit, line].join('\n')
    const result = rank([prefix, denial, bsd].join('\n'))
    const control = rank([prefix, bsd].join('\n'))
    expect(result.spdxExpression).toBe(control.spdxExpression)
    expect(result.results.map((entry) => entry.licenseId)).toEqual(
      control.results.map((entry) => entry.licenseId),
    )
    expect(result).not.toEqual(rank(bsd))
  })

  it('does not assemble a grant from fragments across an attribution', () => {
    const input = [
      'This project is licensed',
      notice,
      'under the MIT License.',
      denial,
    ]
    expect(
      rank(input.filter((line) => line !== notice).join('\n')).message,
    ).toMatch(/explicitly excluded/i)
    expect(rank(input.join('\n')).message).not.toMatch(/explicitly excluded/i)
  })

  it.each(['file', 'software', 'project'])(
    'requires this %s to be the object',
    (subject) => {
      const applies = (object: string) =>
        rank([mit, denial.replace('this project', object), isc].join('\n'))
      expect(applies('this ' + subject)).toEqual(rank(isc))
      expect(applies('the dependency of this ' + subject).spdxExpression).toBe(
        'MIT AND ISC',
      )
    },
  )

  it.each([
    (lines: string[]) => lines.join('\n'),
    (lines: string[]) => lines.map((line) => '// ' + line).join('\n'),
    (lines: string[]) => block(lines, ' * ', '\r\n'),
    (lines: string[]) => lines.map((line) => '/* ' + line + ' */').join('\n'),
    (lines: string[]) => lines.map((line) => '/*' + line + '*/').join('\n'),
  ])('consumes only consecutive unambiguous pairs (%#)', (wrap) => {
    expect(rank(wrap([mit, denial, isc, denial, bsd]))).toEqual(rank(bsd))
    expect(rank(wrap([mit, denial, isc, bsd, denial])).spdxExpression).toBe(
      'ISC AND BSD-3-Clause',
    )
  })

  it.each([
    block([mit, denial, isc]),
    block([mit, denial, isc], ' * '),
    block([mit, '', denial, '', isc], ' * ', '\r\n'),
    '/* SPDX-License-Identifier:MIT\n' +
      denial +
      '\nSPDX-License-Identifier:\tISC */',
    block([mit, denial]) + '\n' + block([isc]),
    '/* ' + mit + ' */\n' + block([denial, isc], ' * '),
  ])(
    'keeps the independent SPDX declaration after a block denial (%#)',
    (input) => {
      expect(rank(input)).toEqual(rank(isc))
    },
  )

  it('preserves the final grant after many pairs in one block', () => {
    const repeated = Array.from({ length: 128 }, () => [mit, denial]).flat()
    expect(rank(block([...repeated, isc], ' * '))).toEqual(rank(isc))
  })

  it.each([
    block([mit, isc, denial], ' * '),
    block([mit, '', isc, denial], '', '\r\n'),
    block([mit, 'For example:', denial, isc]),
    block([mit, denial.replace('.', ' unless approved.'), isc], ' * '),
  ])(
    'preserves both declarations without a unique asserted denial (%#)',
    (input) => {
      expect(rank(input).spdxExpression).toBe('MIT AND ISC')
    },
  )

  it('does not infer a complete block from a truncated comment', () => {
    const open = '/*\n * ' + mit + '\n * '
    expect(rank(open + denial + '\n * ' + isc)).toEqual(
      rank(open + 'See above.' + '\n * ' + isc),
    )
  })

  it.each([
    mit + '\n' + denial,
    '// ' + mit + '\n' + denial,
    '// ' + mit + '\n// ' + denial,
    '/* ' + mit + ' */\n' + denial,
    '/*\n * ' + mit + '\n * ' + denial + '\n */',
    'License: ISC\n' + denial,
    'This project is licensed under the MIT License. ' + denial,
  ])('excludes a uniquely declared preceding license: %s', (input) => {
    const result = rank(input)
    expect(result.results).toEqual([])
    expect(result.message).toMatch(/declar.*(?:denied|excluded)/i)
  })

  it.each([isc, licenses.find((entry) => entry.licenseId === 'ISC')!.text])(
    'preserves a later independent grant (%#)',
    (grant) => {
      const result = rank(mit + '\n' + denial + '\n' + grant)
      expect(result.results).toHaveLength(1)
      expect(result.results[0]).toMatchObject({
        licenseId: 'ISC',
        confidence: 'Exact',
      })
    },
  )

  it.each([
    [denial + '\n' + mit, mit],
    [mit + '\n' + denial.replace('.', '?'), mit],
    [
      mit +
        '\nIf ' +
        denial.toLowerCase().replace('.', ', contact the author.'),
      mit,
    ],
    [mit + '\n' + denial.replace('.', ' unless approval is given.'), mit],
    [mit + '\nThird-party notices:\n' + denial, mit],
    [mit + '\n' + denial.replace('this project', 'the dependency'), mit],
    [mit + '\n' + isc + '\n' + denial, mit + '\n' + isc],
    [mit + '\n' + mit + '\n' + denial, mit],
    [mit + '\nBundled dependency: ISC.\n' + denial, mit],
    [mit + '\nFor example:\n' + denial, mit],
    [mit + '\nconst note = "' + denial + '";', mit],
    [mit + ' OR ISC\n' + denial, mit + ' OR ISC'],
  ])(
    'does not infer a denial from an unresolved reference: %s',
    (input, base) => {
      const result = rank(input)
      const original = rank(base)
      expect(result.results).toEqual(original.results)
      expect(result.spdxExpression).toBe(original.spdxExpression)
      expect(result.message).not.toMatch(/explicitly excluded/i)
    },
  )

  it.each([
    'Release notes.',
    'License:',
    'Some unnamed terms.',
    'If needed, use MIT.',
    'SPDX-License-Identifier:\nMIT',
  ])('does not treat ordinary prose as a declaration: %s', (prefix) => {
    expect(rank(prefix + '\n' + denial).message).not.toMatch(/excluded|denied/i)
  })
})

describe('a denial naming the preceding license', () => {
  const named = 'The MIT License does not apply to this file.'
  const namedBsd = 'The BSD 3-Clause License does not apply to this file.'
  const namedIsc = 'The ISC License does not apply to this file.'
  const custom = 'The Custom License does not apply to this file.'
  const apache = 'SPDX-License-Identifier: Apache-2.0'
  const notice = 'SPDX-FileCopyrightText: 2024 Example Authors'

  it.each(excludedDeclarations)(
    'excludes a declaration with %s',
    (_, input) => {
      expect(rank(input)).toEqual(rank(mit + '\n' + named))
      expect(rank(input + '\n' + isc)).toEqual(rank(isc))
    },
  )

  it('keeps equivalent spellings within the same paragraph and comment', () => {
    for (const nl of ['\n', '\r\n']) {
      const lines = [
        'SPDX-License-Identifier: (( MIT ))',
        'Copyright (c) 2026 Acme Inc.',
        'The MIT License does',
        'not\tapply to this file.',
      ]
      for (const input of [
        lines.join(nl),
        lines.map((line) => '// ' + line).join(nl),
        ['/*', ...lines.map((line) => ' * ' + line), ' */'].join(nl),
      ]) {
        expect(rank(input).message, input).toMatch(/explicitly excluded/i)
      }
    }
  })

  it.each(['// ', '# ', ';; ', ' * '])(
    'accepts each soft wrap inside %j',
    (margin) => {
      const words = named.split(' ')
      for (let at = 1; at < words.length; at++) {
        const lines = [
          mit,
          words.slice(0, at).join(' '),
          words.slice(at).join(' '),
        ].map((line) => margin + line)
        const input = (margin === ' * ' ? ['/*', ...lines, ' */'] : lines).join(
          '\r\n',
        )
        expect(rank(input).message, input).toMatch(/explicitly excluded/i)
      }
    },
  )

  it.each([
    named.replace('apply ', 'apply\n\n'),
    '// ' + named.replace('apply ', 'apply\n//\n// '),
    '/* ' + named.replace('apply ', 'apply */\n/* ') + ' */',
    '// ' + named.replace('apply ', 'apply\n'),
    '# ' + named.replace('apply ', 'apply\n// '),
    '# ' + named.replace('MIT ', 'MIT\n#\n# '),
    named.replace('apply ', 'apply\n# '),
    named.replace('apply ', 'apply\nconst n = 1\n'),
  ])('does not join a denial across separate contexts: %s', (text) => {
    expect(rank(mit + '\n' + text).message).not.toMatch(/explicitly excluded/i)
  })

  it.each([
    '(MIT',
    '(MIT) AND MIT',
    '(MIT OR ISC)',
    '(MIT) WITH LLVM-exception',
    '(Unknown-License)',
    '(MIT) extra',
  ])('does not collapse %s to a single preceding ID', (value) => {
    const input = 'SPDX-License-Identifier: ' + value + '\n' + named
    expect(rank(input).message).not.toMatch(/explicitly excluded/i)
  })

  it.each([
    [mit, named],
    [mit, named.replace('MIT', 'Expat')],
    ['SPDX-License-Identifier: BSD-3-Clause', namedBsd],
    [
      'SPDX-License-Identifier: Apache-2.0',
      named.replace('MIT License', 'Apache License 2.0'),
    ],
  ])(
    'excludes a declaration only when its ID matches the name: %s',
    (header, text) => {
      const result = rank([header, text].join('\n'))
      expect(result.results).toEqual([])
      expect(result.message).toMatch(/explicitly excluded/i)
    },
  )

  it.each([isc, mit, mit + ' OR ISC'])(
    'preserves a later declaration: %s',
    (live) => {
      expect(rank([mit, notice, named, live].join('\n'))).toEqual(rank(live))
    },
  )

  it.each(['Apache License Version 2.0', 'Apache License, Version 2.0'])(
    'resolves the versioned alias %s against the preceding declaration',
    (name) => {
      const text = named.replace('MIT License', name)
      expect(rank([apache, text].join('\n')).results).toEqual([])
      expect(rank([mit, text].join('\n'))).toEqual(rank(mit))
    },
  )

  it.each(['Apache, License Version 2.0', 'Apache License Version 2,0'])(
    'does not erase the declaration for misplaced punctuation in %s',
    (name) => {
      const result = rank(
        [apache, named.replace('MIT License', name)].join('\n'),
      )
      expect(result.results.map((entry) => entry.licenseId)).toEqual([
        'Apache-2.0',
      ])
    },
  )

  it.each([
    custom,
    custom.replace('Custom', 'Acme Community'),
    custom.replace('Custom', 'Acme for Artists'),
    custom.replace('Custom', 'macOS'),
    custom.replace('Custom', '3Com'),
    custom.replace('Custom', "Acme's"),
    custom.replace('Custom', 'Acme & Co'),
    custom.replace('Custom', 'University of the Arts'),
    custom.replace('Custom', 'Acme v2'),
    custom.replace('Custom License', 'Acme License v2'),
    custom.replace('Custom', 'Acme Open Source Community'),
    named.replace('MIT License', 'GPL-2.0'),
  ])(
    'keeps scanning the same declaration after an unresolved name: %s',
    (unresolved) => {
      for (const lines of [
        [mit, unresolved, named],
        [mit, named, isc, unresolved, namedIsc],
      ]) {
        const result = rank(lines.join('\n'))
        expect(result.results).toEqual([])
        expect(result.message).toMatch(/explicitly excluded/i)
        expect(rank([...lines, isc].join('\n'))).toEqual(rank(isc))
      }
      expect(rank([mit, unresolved, namedIsc].join('\n'))).toEqual(rank(mit))
      expect(rank([mit, unresolved, isc, namedIsc].join('\n'))).toEqual(
        rank(mit),
      )
    },
  )

  it.each([
    'For example:',
    'Third-party notices:',
    'SPDX-FileComment:',
    'Release notes.',
  ])('does not carry an unresolved denial across %s', (boundary) => {
    expect(rank([mit, custom, boundary, named].join('\n')).spdxExpression).toBe(
      'MIT',
    )
  })

  it('requires a complete, unambiguous alias in the group', () => {
    for (const other of ['MIT-0', 'MIT-X', 'NotMIT', 'MIT-', 'Acme MIT']) {
      expect(
        rank([mit, custom, named.replace('MIT', other)].join('\n')),
      ).toEqual(rank(mit))
    }
    const gpl = 'SPDX-License-Identifier: GPL-2.0-only'
    const ambiguous = named.replace('MIT License', 'GPL-2.0')
    expect(rank([gpl, ambiguous].join('\n'))).toMatchObject({
      results: [],
      message: expect.stringMatching(/manual review/i),
    })
    expect(rank([mit, ambiguous].join('\n'))).toEqual(rank(mit))
    // The legacy name might cover the declared variant. Preserve the
    // independent ID without claiming it is the sole remaining grant.
    expect(rank([gpl, ambiguous, isc].join('\n'))).toMatchObject({
      spdxExpression: 'GPL-2.0-only AND ISC',
      message: expect.stringMatching(/manual review/i),
      results: [],
    })
    expect(
      rank([gpl, named.replace('MIT', 'GPL-2.0')].join('\n')).message,
    ).toMatch(/manual review/i)
    const definite = named.replace('MIT License', 'GPL-2.0-only')
    expect(rank([gpl, ambiguous, definite, isc].join('\n'))).toEqual(rank(isc))
  })

  it.each([
    ['GPL-3.0-only', 'GPL'],
    ['GPL-3.0-only', 'GNU General Public'],
    ['LGPL-2.1-only', 'GNU Lesser General Public'],
    ['BSD-3-Clause', 'BSD'],
    ['LGPL-2.1-only', 'LGPL'],
  ])(
    'does not certify %s after an ambiguous exclusion of its family',
    (id, family) => {
      const denial = named.replace('MIT', family)
      expect(
        rank('SPDX-License-Identifier: ' + id + '\n' + denial),
      ).toMatchObject({
        results: [],
        message: expect.stringMatching(/manual review/i),
      })
      expect(rank(mit + '\n' + denial)).toEqual(rank(mit))
    },
  )

  it.each([
    'notice says the MIT',
    'Notice Says MIT',
    'Acme If Approved',
    'Acme Provided That',
    'Acme Permission Required',
    'Bundled Acme',
    'Acme Dependency',
    'Third-Party Acme',
    'Acme Community Edition Public Beta',
  ])('does not scan past prose or a scoped title: %s', (title) => {
    const text = custom.replace('Custom', title)
    expect(rank([mit, text, named].join('\n'))).toEqual(rank(mit))
  })

  it('preserves restrictions around unresolved names', () => {
    const restriction = 'Commercial use is prohibited.'
    expect(rank([mit, custom, named, restriction, isc].join('\n'))).toEqual(
      rank([restriction, isc].join('\n')),
    )
    for (const text of [
      custom.replace('Custom', 'Proprietary'),
      custom.replace('Custom', 'commercial use is prohibited and the Custom'),
    ]) {
      const result = rank([mit, named, text, isc].join('\n'))
      expect(result.spdxExpression).toBe('ISC')
      expect(result.message).toMatch(/restrictive/i)
    }
  })

  it('resolves consecutive named denials against one declaration', () => {
    expect(rank([mit, namedIsc, namedIsc].join('\n'))).toEqual(rank(mit))
    expect(rank([mit, namedIsc, namedIsc, isc].join('\n'))).toEqual(
      rank([mit, isc].join('\n')),
    )
    for (const group of [
      [namedIsc, named],
      [named, namedIsc],
    ]) {
      expect(rank([mit, ...group].join('\n')).results).toEqual([])
      expect(rank([mit, ...group, isc].join('\n'))).toEqual(rank(isc))
    }
    expect(rank([mit, namedIsc, namedIsc, isc, namedIsc].join('\n'))).toEqual(
      rank(mit),
    )
  })

  it.each([
    (lines: string[]) => lines.join('\n'),
    (lines: string[]) => lines.map((line) => '// ' + line).join('\n'),
    (lines: string[]) =>
      ['/*', ...lines.map((line) => ' * ' + line), ' */'].join('\r\n'),
  ])('retains the other ID across consecutive pairs (%#)', (wrap) => {
    expect(rank(wrap([isc, named, mit, named]))).toEqual(rank(isc))
  })

  it.each([
    [isc, named],
    [mit, namedBsd],
    [mit, named.replace('MIT', 'MIT-0')],
    [mit + ' OR ISC', named],
    [mit + '\n' + isc, named],
    [mit + '\n' + notice + '. Do not redistribute this software.', named],
    [mit, 'Third-party notices:\n' + named],
    [mit, named.replace('this file', 'the bundled dependency')],
    [mit, named.replace('.', '?')],
    [mit, '"' + named + '"'],
    [mit, 'SPDX-FileComment: ' + named],
    [mit, notice + '. ' + named],
    [mit, 'For example:\n' + named],
    [mit, '> ' + named],
  ])(
    'retains declarations outside a matching assertion (%#)',
    (prefix, text) => {
      const control = rank(prefix)
      const result = rank(prefix + '\n' + text)
      expect(result.spdxExpression).toBe(control.spdxExpression)
      expect(result.results).toEqual(control.results)
      expect(result.message).not.toMatch(/explicitly excluded/i)
    },
  )
})

describe('project free software status', () => {
  it.each([
    'The claim that this project is not free software is false.',
    'The statement that this project is not free software is not true.',
  ])('preserves MIT when the project status claim is denied: %s', (claim) => {
    expect(rank(mit + '\n' + claim)).toEqual(rank(mit))
  })

  it.each([
    'The claim that this project is not free software is true.',
    'The claim that this project is not free software is not false.',
    'The claim that this project is not free software is false, but this project is not free software.',
    'This project is not free software, but the claim that this project is not free software is false.',
  ])('retains an affirmed or independent status declaration: %s', (claim) => {
    expect(rank(mit + '\n' + claim).results).toEqual([])
  })

  it.each([
    'This project is not free software.',
    "This project isn't free software.",
  ])('rejects a conflicting current project state: %s', (statement) => {
    expect(rank(mit + '\n' + statement).results).toEqual([])
  })

  it.each([
    'This project is not free software?',
    'This project is not free software now?',
    'Is this project not free software?',
    'The bundled dependency of this project is not free software.',
    'If this project is not free software, contact the author.',
    'This project is not free software unless approval is given.',
  ])('keeps a grant outside an asserted project state: %s', (statement) => {
    expect(rank(mit + '\n' + statement).results).toEqual(rank(mit).results)
  })

  it('keeps a separate assertion after a question', () => {
    expect(
      rank(
        mit +
          '\nThis project is not free software? This project is not free software.',
      ).results,
    ).toEqual([])
  })

  it('distinguishes a question from a status declaration after a license label', () => {
    const label = 'License: MIT'
    expect(
      rank(label + '\nThis project is not free software.').results,
    ).toEqual([])
    expect(
      rank(label + '\nThis project is not free software?').results[0]
        ?.licenseId,
    ).toBe('MIT')
  })

  it.each([
    'This project is not free software.',
    'This project is not free software?',
    'The bundled dependency is not free software.',
    'If this project is not free software, contact the author.',
  ])(
    'treats status after a full license body like not open source: %s',
    (statement) => {
      const body =
        licenses.find((entry) => entry.licenseId === 'MIT')!.text + '\n\n'
      const matches = (tail: string) =>
        rank(body + tail).results.map(({ licenseId, confidence }) => ({
          licenseId,
          confidence,
        }))
      expect(matches(statement)).toEqual(
        matches(statement.replace('free software', 'open source')),
      )
    },
  )
})
