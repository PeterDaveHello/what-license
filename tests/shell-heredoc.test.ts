import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { maskShellHereDocuments } from '../src/core/shell-heredoc'
import { spdxLineExpressions } from '../src/core/spdx-expression'
import { licenses } from '../src/data/licenses.generated'

const header = '# SPDX-License-Identifier: MIT'
const sample = '# SPDX-License-Identifier: Apache-2.0'
const restriction = '# Commercial use is prohibited.'
const rank = (input: string) =>
  rankLicenses(input, licenses, { includeDiffs: false })

describe('shell here-document data', () => {
  it.each([
    ["cat <<$'EOF'", 'EOF'],
    [String.raw`cat <<E$'\u004E'D`, 'END'],
    ["cat <<$\\\r\n'EOF'", 'EOF'],
    [String.raw`cat <<-E$'\x4f\106'`, '\tEOF'],
    [String.raw`cat <<$'can\'t\\stop\t!'`, "can't\\stop\t!"],
    ['cat <<EO\\\r\nF', 'EOF'],
    ['cat <<\\\r\n "EO\\\r\nF"', 'EOF'],
    ["cat <\\\r\n<-\\\r\n$'END'", '\tEND'],
    ['cat <<$(printf END)', '$(printf END)'],
    ['cat <<E${tag:-a b}', 'E${tag:-a b}'],
    ['cat <<`printf END`', '`printf END`'],
  ])('uses the entire delimiter in %s', (command, terminator) => {
    const payload = ['EO', header, restriction, '\u{1f4cc}'].join('\r\n')
    const doc = [command, payload, terminator].join('\r\n')
    for (const lines of [
      [sample, doc],
      [doc, sample],
    ]) {
      const input = ['#!/bin/bash', ...lines].join('\r\n')
      const masked = maskShellHereDocuments(input)
      expect(rank(input)).toMatchObject({
        spdxExpression: 'Apache-2.0',
        results: [
          {
            licenseId: 'Apache-2.0',
            confidence: 'Exact',
            flags: { needsManualReview: false },
          },
        ],
      })
      expect(masked.indexOf(sample)).toBe(input.indexOf(sample))
      expect(masked).toHaveLength(input.length)
      expect([...masked.matchAll(/\r\n/g)].map((m) => m.index)).toEqual(
        [...input.matchAll(/\r\n/g)].map((m) => m.index),
      )
      expect(maskShellHereDocuments(masked)).toBe(masked)
      expect(rank(input + '\r\n' + restriction)).toMatchObject({
        inputType: 'mixed-license-text',
        results: [],
      })
    }
    const incomplete = ['#!/bin/bash', sample, command, payload].join('\r\n')
    expect(rank(incomplete)).toMatchObject({
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
  })

  it.each([
    ['#!/bin/bash', 'cat <<A <<E$"ND"', 'END'],
    ['#!/bin/sh', "cat <<E$'ND'", 'END'],
    ['#!/bin/bash', 'cat <<$(printf "%s" END)', '$(printf "%s" END)'],
    ['#!/bin/bash', String.raw`cat <<$'E\xff'`, 'E'],
  ])(
    'does not resume on a guessed delimiter: %s %s',
    (shell, command, guess) => {
      const doc = [command, 'A', guess, sample, restriction].join('\n')
      const only = [shell, doc].join('\n')
      const input = [shell, header, doc].join('\n')
      for (const code of [
        input,
        only,
        [shell, header, restriction, doc].join('\n'),
      ]) {
        expect(rank(code)).toEqual({
          inputType: 'unknown',
          results: [],
          message: expect.stringMatching(/here-document.*manual review/i),
        })
      }
      const masked = maskShellHereDocuments(input)
      expect(masked.slice(input.indexOf(command))).toBe(
        'cat ' + doc.slice(4).replace(/[^\n]/g, ' '),
      )
      expect(maskShellHereDocuments(masked)).toBe(masked)
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
    },
  )

  it.each([
    'cat <<\\\n<word',
    'cat <<\\\n # no word',
    "printf '%s' $\\\n'can\\'t <<DATA'",
    String.raw`printf '%s' $'can\'t <<DATA'`,
    'printf ok # <\\\n# <DATA',
  ])('keeps ordinary shell code: %s', (command) => {
    const input = ['#!/bin/bash', command, header, restriction].join('\n')
    expect(maskShellHereDocuments(input)).toBe(
      input.replace(/%s|can\\'t <<DATA/g, (data) => ' '.repeat(data.length)),
    )
    expect(rank(input)).toMatchObject({
      spdxExpression: 'MIT',
      inputType: 'mixed-license-text',
    })
  })

  it('only reports an uncertain queued body after the known one ends', () => {
    const prefix = ['#!/bin/bash', header, 'cat <<FIRST <<$"LAST"']
    expect(rank([...prefix, sample, restriction].join('\n'))).toMatchObject({
      spdxExpression: 'MIT',
      results: [{ licenseId: 'MIT', confidence: 'Exact' }],
    })
    expect(
      rank([...prefix, 'FIRST', 'LAST', restriction].join('\n')),
    ).toMatchObject({
      inputType: 'unknown',
      results: [],
    })
  })

  it.each([
    [
      'single-quoted data',
      ["msg='first \u{1f4cc}", header, restriction, "last'"],
    ],
    ['double-quoted data', ['msg="first', header, restriction, 'last"']],
    ['quoted redirection text', ["echo 'first", '<<EOF', "last'"]],
    ['quoted data after a substitution', ['msg="$(echo ok)', header, 'end"']],
    ['parameter subscript shift', ['echo ${names[index << 1]}']],
    [
      'parameter subscript with fallback',
      ['echo ${names[index << 1]:-fallback}'],
    ],
    ['parameter subscript with length prefix', ['echo ${#names[index << 1]}']],
    [
      'parameter subscript with a heredoc in its fallback',
      [
        'echo ${names[index << 1]:-$(cat <<EOF',
        header,
        restriction,
        'EOF',
        ')}',
      ],
    ],
    [
      'parameter subscript with a heredoc in its command substitution',
      ['echo ${names[$(cat <<EOF', header, restriction, 'EOF', ')]}'],
    ],
    ['continued body line', ['cat <<EOF', 'x\\', 'EOF', header, 'EOF']],
    ['joined terminator', ['cat <<EOF', header, 'EO\\', 'F']],
    ['continued unquoted opener', ['cat <<EO\\', 'F', header, 'EO\\', 'F']],
    ['dollar-quoted physical lines', ["cat <<$'EOF'", header, 'x\\', 'EOF']],
    ['even trailing backslashes', ['cat <<EOF', 'x\\\\', 'EOF']],
    [
      'odd trailing backslashes',
      ['cat <<EOF', 'x\\\\\\', 'EOF', header, 'EOF'],
    ],
    ['quoted physical lines', ["cat <<'EOF'", header, 'x\\', 'EOF']],
    ['joined tab-stripped terminator', ['cat <<-EOF', '\tE\\', 'OF']],
    [
      'interior tab after a join',
      ['cat <<-EOF', 'E\\', '\tOF', header, '\tEOF'],
    ],
    ['mixed delimiter word', ["cat <<'E'OF", 'E', header, 'EOF']],
    ['partly quoted physical lines', ['cat <<E"O"F', header, 'x\\', 'EOF']],
    ['backslash-quoted word segment', ['cat <<E\\OF', header, 'x\\', 'EOF']],
  ] as const)('preserves file evidence around %s', (_, lines) => {
    const shell = '#!/bin/bash'
    const input = [shell, ...lines, sample].join('\r\n')
    expect(rank(input)).toMatchObject({
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
    for (const restricted of [
      [shell, restriction, ...lines, sample],
      [shell, ...lines, sample, restriction],
    ])
      expect(rank(restricted.join('\r\n')).inputType).toBe('mixed-license-text')
    const masked = maskShellHereDocuments(input)
    expect(masked).not.toContain(header)
    expect(masked).toHaveLength(input.length)
    expect(masked.indexOf(sample)).toBe(input.indexOf(sample))
    expect(masked.match(/\r\n/g)).toEqual(input.match(/\r\n/g))
    expect(maskShellHereDocuments(masked)).toBe(masked)
  })

  it.each([
    ['#!/bin/sh', 'cat <<EOF', 'EOF'],
    ['#!/usr/bin/env bash', "cat <<'END DATA'", 'END DATA'],
    ['#!/usr/bin/bash -eu', 'cat 3<<-"END"', '\t\tEND'],
    ['#!/bin/dash', 'cat << \\STOP', 'STOP'],
    ['#!/usr/bin/env -S bash -eu', 'cat <<@END@ # <<FAKE', '@END@'],
    ['#!/usr/bin/env -S LANG=C bash', "cat <<$'EOF'", 'EOF'],
    ['#!/bin/busybox sh', 'cat <<EOF', 'EOF'],
    ['#!/bin/busybox ash', 'cat <<EOF', 'EOF'],
  ])(
    'ignores data and resumes at the exact delimiter (%#)',
    (shell, cmd, end) => {
      const input = [shell, cmd, sample, restriction, end, header].join('\r\n')
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
      expect(rank(input)).toMatchObject({
        spdxExpression: 'MIT',
        results: [{ licenseId: 'MIT', confidence: 'Exact' }],
      })
    },
  )

  it('does not promote a data-only declaration', () => {
    const input = ['#!/bin/sh', 'cat <<EOF', sample, 'EOF'].join('\n')
    expect(rank(input).spdxExpression).toBeUndefined()
    expect(spdxLineExpressions(input)).toEqual([])
  })

  it.each(["'", '"'])(
    'masks same-line %s data but keeps real shell terms',
    (quote) => {
      const terms = 'This project is proprietary.'
      const prefix = '#!/bin/sh\r\n' + header + '\r\ntest "$response" = '
      const input = prefix + quote + terms + quote
      expect(maskShellHereDocuments(input)).toBe(
        prefix + quote + ' '.repeat(terms.length) + quote,
      )
      expect(rank(input)).toEqual(rank(header))
      expect(rank(input + ' # ' + terms)).toMatchObject({
        spdxExpression: 'MIT',
        inputType: 'mixed-license-text',
      })
    },
  )

  it('keeps a real comment between two quoted segments of a substitution', () => {
    const input = [
      '#!/bin/sh',
      'msg="data',
      header,
      '$(',
      sample,
      'printf ok',
      ')',
      header,
      'end"',
    ].join('\n')
    const masked = maskShellHereDocuments(input)
    expect(masked).not.toContain(header)
    expect(masked).toContain(sample)
    expect(maskShellHereDocuments(masked)).toBe(masked)
    expect(rank(input)).toMatchObject({
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
  })

  it('masks same-line data on both sides of a command substitution', () => {
    const terms = 'This project is proprietary.'
    const command = 'echo "' + terms + '$(printf ok)' + terms + '"'
    const input = ['#!/bin/sh', header, command].join('\n')
    expect(maskShellHereDocuments(input)).toBe(
      input.replaceAll(terms, ' '.repeat(terms.length)),
    )
    expect(rank(input)).toEqual(rank(header))
    const withComment = input.replace(
      'printf ok)',
      'printf ok # ' + terms + '\n)',
    )
    expect(rank(withComment).inputType).toBe('mixed-license-text')
  })

  it.each([
    ['$()', '$(', ')'],
    ['backticks', '`', '`'],
  ])('keeps command comments inside double-quoted %s', (_, open, close) => {
    const quoted = (comment: string) => [
      'msg="before' + open,
      comment,
      'printf ok',
      close,
      header,
      'after"',
    ]
    const input = ['#!/bin/bash', ...quoted(sample)].join('\n')
    expect(rank(input)).toMatchObject({
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
    expect(rank(input + '\n' + restriction).inputType).toBe(
      'mixed-license-text',
    )
    expect(
      rank(['#!/bin/bash', header, ...quoted(restriction)].join('\n')),
    ).toMatchObject({
      spdxExpression: 'MIT',
      inputType: 'mixed-license-text',
    })
    const masked = maskShellHereDocuments(input)
    expect(masked).not.toContain(header)
    expect(masked).toContain(sample)
    expect(maskShellHereDocuments(masked)).toBe(masked)
  })

  it.each(['# comment`', '# escaped \\` then closed \\\\`'])(
    'resumes the outer quote after a backtick in a command comment: %s',
    (comment) => {
      const input = [
        '#!/bin/bash',
        'msg="before`printf ok ' + comment,
        header,
        restriction,
        'after"',
        sample,
      ].join('\n')
      expect(rank(input)).toMatchObject({
        spdxExpression: 'Apache-2.0',
        results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
      })
      expect(rank(input + '\n' + restriction).inputType).toBe(
        'mixed-license-text',
      )
      const masked = maskShellHereDocuments(input)
      expect(masked).not.toContain(header)
      expect(maskShellHereDocuments(masked)).toBe(masked)
    },
  )

  it('keeps the command open after an escaped backtick in a comment', () => {
    const input = [
      '#!/bin/bash',
      'msg="before`printf ok # escaped \\`',
      sample,
      'printf ok`',
      header,
      'after"',
    ].join('\n')
    expect(rank(input)).toMatchObject({
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
  })

  it.each([
    ['"before\\`', '\\`after"'],
    ["'before`", "`after'"],
  ])('keeps literal backticks in %s as data', (open, close) => {
    const input = [
      '#!/bin/bash',
      sample,
      'msg=' + open,
      header,
      restriction,
      close,
    ].join('\n')
    expect(rank(input)).toMatchObject({
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
    expect(rank(input + '\n' + restriction).inputType).toBe(
      'mixed-license-text',
    )
  })

  it('keeps offsets, line endings, and declarations on both sides across passes', () => {
    const prefix = '#!/bin/bash\r\n' + header + '\r\n'
    const suffix = '\r\n' + sample
    const payload = 'x\u{1f4cc}\r\n# /* " <<BAD\r\n' + restriction
    const input = prefix + 'cat <<EOF\r\n' + payload + '\r\nEOF' + suffix
    const masked = maskShellHereDocuments(input)
    expect(masked.length).toBe(input.length)
    expect(masked.match(/\r\n|\r|\n/g)).toEqual(input.match(/\r\n|\r|\n/g))
    expect(masked.slice(0, prefix.length)).toBe(prefix)
    expect(masked.slice(-suffix.length)).toBe(suffix)
    expect(maskShellHereDocuments(masked)).toBe(masked)
    expect(spdxLineExpressions(input)).toEqual(['MIT', 'Apache-2.0'])
  })

  it('treats an unterminated document as data through end of input', () => {
    const input = ['#!/bin/sh', header, 'cat <<EOF', sample].join('\n')
    expect(spdxLineExpressions(input)).toEqual(['MIT'])
  })

  it('does not treat data-only prose as a conflicting file term', () => {
    const input = ['#!/bin/sh', header, 'cat <<EOF', restriction, 'EOF'].join(
      '\n',
    )
    expect(rank(input)).toMatchObject({
      spdxExpression: 'MIT',
      results: [{ licenseId: 'MIT', confidence: 'Exact' }],
    })
    expect(rank(input + '\n' + restriction).inputType).toBe(
      'mixed-license-text',
    )
  })

  it('reads queued delimiters in order and strips only leading tabs for <<-', () => {
    const input = [
      '#!/bin/bash',
      'cat <<A <<-B',
      '\tA',
      sample,
      'A',
      ' B',
      sample,
      '\tB ',
      sample,
      '\tB',
      header,
    ].join('\n')
    expect(spdxLineExpressions(input)).toEqual(['MIT'])
  })

  it.each(['table[n << 1]=42', '_slots2[index[m] << bits]+=1'])(
    'keeps file declarations and terms after a subscript shift: %s',
    (assignment) => {
      const input = ['#!/bin/bash', assignment, sample].join('\n')
      expect(maskShellHereDocuments(input)).toBe(input)
      expect(rank(input)).toMatchObject({
        spdxExpression: 'Apache-2.0',
        results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
      })
      expect(rank(input + '\n' + restriction).inputType).toBe(
        'mixed-license-text',
      )
    },
  )

  it.each([
    ["message=\"$(cat <<'EOF'", ')"'],
    ['message="pre $( (printf "%s" ")"; cat <<EOF', ') ) <<NOT_DATA"'],
    ['message="$(printf "%s" "$(cat <<EOF', ')") <<NOT_DATA"'],
    ['printf "%s" word[index <<EOF', ''],
  ])('masks only the real redirection in %s', (command, close) => {
    const input = [
      '#!/bin/bash',
      command,
      header,
      restriction,
      'EOF',
      close,
      sample,
    ].join('\n')
    const masked = maskShellHereDocuments(input)
    expect(masked).not.toContain(header)
    expect(masked).not.toContain(restriction)
    const tail = close.replace('<<NOT_DATA', ' '.repeat('<<NOT_DATA'.length))
    expect(masked.endsWith(tail + '\n' + sample)).toBe(true)
    expect(masked.length).toBe(input.length)
    expect(maskShellHereDocuments(masked)).toBe(masked)
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    expect(rank(input)).toMatchObject({
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
  })

  it.each([
    ['#!/bin/bash', 'echo table[n << 1]=42'],
    ['#!/bin/sh', 'table[n << 1]=42'],
  ])(
    'does not infer a Bash assignment from an ordinary word (%#)',
    (shell, cmd) => {
      const input = [shell, cmd, header, '1]=42', sample].join('\n')
      expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    },
  )

  it.each(['n=$((', '((n = '])(
    'isolates a here-document between arithmetic shifts in %s',
    (open) => {
      const shell = '#!/bin/bash'
      const isc = '# SPDX-License-Identifier: ISC'
      const before = open + '(1 << 2) + (($(wc -l '
      const after = '))) << 1))'
      const input = [shell, before + '<<EOF', header, 'EOF', after, isc].join(
        '\n',
      )
      const clean = [shell, isc].join('\n')
      expect(rank(input)).toEqual(rank(clean))
      expect(rank(input + '\n' + restriction)).toEqual(
        rank(clean + '\n' + restriction),
      )
      expect(maskShellHereDocuments(input)).toBe(
        [
          shell,
          before + ' '.repeat(5),
          ' '.repeat(header.length),
          '   ',
          after,
          isc,
        ].join('\n'),
      )
    },
  )

  it.each([
    '${digits:1<<1:1}',
    '${digits[i]:1<<1:1}',
    '${digits[${i}]:1<<1:1}',
    '${digits[${i}<<1]}',
    '${digits:-${i:-0}<<WORD}',
    '"${digits:-"x<<WORD"}"',
    '"${digits:-"it\'s }<<WORD"}"',
  ])('keeps file evidence after the parameter expansion %s', (parameter) => {
    const shell = '#!/bin/bash'
    const isc = '# SPDX-License-Identifier: ISC'
    const command = [
      'digits=12345',
      'i=0',
      'n=$(( $(printf %s ' + parameter,
      ') + 1 ))',
    ]
    for (const [before, after] of [
      [[isc], [restriction]],
      [[], [isc]],
      [[], [isc, restriction]],
    ]) {
      const input = [shell, ...before, ...command, ...after].join('\n')
      expect(rank(input)).toEqual(rank([shell, ...before, ...after].join('\n')))
      const projected = parameter.startsWith('"')
        ? parameter.replace(/digits:-|x<<WORD|it's }<<WORD/g, (data) =>
            ' '.repeat(data.length),
          )
        : parameter
      expect(maskShellHereDocuments(input)).toBe(
        input.replace(parameter, projected),
      )
    }
  })

  it.each(['$(', '<('])(
    'reads a real %s command in a parameter default',
    (open) => {
      const shell = '#!/bin/bash'
      const lines = [
        'value=${unset:-a<<WORD' + open + 'cat <<INNER',
        header,
        restriction,
        'INNER',
        ')b<<TEXT}',
      ]
      const input = [shell, ...lines, sample].join('\n')
      const masked = maskShellHereDocuments(input)
      expect(masked).toContain('a<<WORD' + open + 'cat ')
      expect(masked).toContain(')b<<TEXT}')
      expect(masked).not.toContain(header)
      expect(masked).not.toContain(restriction)
      expect(maskShellHereDocuments(masked)).toBe(masked)
      expect(rank(input)).toEqual(rank([shell, sample].join('\n')))
      expect(rank(input + '\n' + restriction)).toEqual(
        rank([shell, sample, restriction].join('\n')),
      )
    },
  )

  it('resumes substring arithmetic and command redirects after a nested here-document', () => {
    const shell = '#!/bin/bash'
    const command = [
      'set -- 12345',
      'n=$(( $(printf %s ${1:$(wc -l <<INNER',
      header,
      'INNER',
      ')<<${step:-1}:1<<0} <<OUTER',
      restriction,
      'OUTER',
      ') << 1 ))',
    ]
    for (const terms of [[sample], [sample, restriction]]) {
      const input = [shell, ...command, ...terms].join('\n')
      expect(rank(input)).toEqual(rank([shell, ...terms].join('\n')))
      const masked = maskShellHereDocuments(input)
      expect(masked).toContain(')<<${step:-1}:1<<0}')
      expect(masked).not.toContain(header)
      expect(masked).not.toContain('OUTER')
      expect(maskShellHereDocuments(masked)).toBe(masked)
    }
  })

  it('resumes a quoted parameter word after a real command comment', () => {
    const input = [
      '#!/bin/bash',
      'msg="${unset:-"first',
      header,
      '$(',
      sample,
      'printf ok',
      ')',
      restriction,
      'last"}"',
    ].join('\n')
    const masked = maskShellHereDocuments(input)
    expect(masked).not.toContain(header)
    expect(masked).not.toContain(restriction)
    expect(masked).toContain(sample)
    expect(maskShellHereDocuments(masked)).toBe(masked)
    expect(rank(input)).toEqual(rank('#!/bin/bash\n' + sample))
  })

  it('keeps command comments but not quoted data inside arithmetic', () => {
    const shell = '#!/bin/bash'
    const isc = '# SPDX-License-Identifier: ISC'
    const command = [
      'n=$(( $(',
      'value="first',
      header,
      restriction,
      'last"',
      isc,
      'printf 1',
    ]
    for (const comments of [[], [restriction]]) {
      const input = [shell, ...command, ...comments, ') << 1 ))'].join('\n')
      expect(rank(input)).toEqual(rank([shell, isc, ...comments].join('\n')))
    }
  })

  it('reads inner documents before resuming the enclosing command', () => {
    const input = [
      '#!/bin/bash',
      'cat <<OUT "$(cat <<IN',
      header,
      'IN',
      ')"',
      restriction,
      header,
      'OUT',
      sample,
    ].join('\n')
    const masked = maskShellHereDocuments(input)
    expect(masked).not.toContain(header)
    expect(masked).not.toContain(restriction)
    expect(maskShellHereDocuments(masked)).toBe(masked)
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
  })

  it.each([
    ['#!/bin/sh', 'echo "<<EOF"', 'echo "     "'],
    [
      '#!/bin/bash',
      'echo "$(printf "%s" "<<INNER") <<OUTER"',
      'echo "$(printf "  " "       ")        "',
    ],
    ['#!/bin/sh', 'echo ok # cat <<EOF'],
    ['#!/bin/sh', 'printf "%s" \\<\\<EOF', 'printf "  " \\<\\<EOF'],
    ['#!/bin/bash', 'cat <<<EOF'],
    ['#!/bin/bash', 'echo $((value << shift))'],
    ['#!/bin/bash', '((value <<= shift))'],
    ['#!/usr/bin/env python', 'value = bits << COUNT'],
    ['#!/usr/bin/env node', 'const value = bits << COUNT'],
    ['#!/usr/bin/env bashful', 'value << EOF'],
    ['', 'cat <<EOF'],
  ])(
    'preserves declarations after non-openers (%#)',
    (prefix, cmd, projected = cmd) => {
      const input = [prefix, cmd, header, 'EOF'].join('\n')
      expect(maskShellHereDocuments(input)).toBe(input.replace(cmd, projected))
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
    },
  )

  it.each([
    "#!/usr/bin/env -S LANG=C printf 'bash'",
    '#!/usr/bin/env -S LANG=C python bash',
    "#!/bin/busybox echo 'bash'",
  ])('does not select a shell from an argument in %s', (shebang) => {
    const input = [shebang, 'cat <<EOF', header, 'EOF'].join('\n')
    expect(maskShellHereDocuments(input)).toBe(input)
    expect(rank(input)).toMatchObject({
      spdxExpression: 'MIT',
      results: [{ licenseId: 'MIT', confidence: 'Exact' }],
    })
  })
})
