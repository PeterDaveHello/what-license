import { describe, expect, it } from 'vitest'
import { maskCodeLiterals } from '../src/core/normalize'
import { rankLicenses } from '../src/core/rank'
import { spdxLineExpressions } from '../src/core/spdx-expression'
import { licenses } from '../src/data/licenses.generated'

const mit = '# SPDX-License-Identifier: MIT'
const apache = '# SPDX-License-Identifier: Apache-2.0'
const rank = (input: string) =>
  rankLicenses(input, licenses, { includeDiffs: false })

describe('Python multiline string evidence', () => {
  it.each([
    ['#!/usr/bin/python3', 'print(f"{1 + 2}")'],
    ['#!/usr/bin/python3', 'print(f"{row[\'name\']}")'],
    ['#!/usr/bin/python3', 'print(f\'{row["}#]"]}\')'],
    ['#!/usr/bin/env -S python3 -u', 'print("ready")'],
    [
      '#!/usr/bin/env -S python3 -u',
      "print(f'{{total}}: {sum(values[0]) + 2}')",
    ],
  ])(
    'continues to the next independent literal after %s / %s',
    (shebang, first) => {
      const source = [shebang, first, 'print("""', mit, '""")'].join('\n')
      const alone = rank(source)
      expect(alone.spdxExpression).toBeUndefined()
      expect(alone.results).toEqual([])
      for (const separator of ['  ', '\n']) {
        expect(rank(source + separator + apache)).toMatchObject({
          spdxExpression: 'Apache-2.0',
          results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
        })
      }
    },
  )

  it.each([
    ['#!/usr/bin/env -S perl python3', 'print("ready")'],
    ['#!/usr/bin/python3', 'print(f"{1 + 2")'],
    ['#!/usr/bin/python3', 'print(f"{1 + 2 # }")'],
    ['#!/usr/bin/python3', 'print(f"{lookup("'],
    ['#!/usr/bin/python3', 'print(f"{row[\'unclosed]}")'],
    ['#!/usr/bin/python3', 'print(f"{row[\'cross\nline\']}")'],
    ['#!/usr/bin/python3', 'print(f"{values[(0])}")'],
  ])(
    'does not assume an independent literal after %s / %s',
    (shebang, first) => {
      const source = [shebang, first, 'print("""', apache, '""")'].join('\n')
      expect(rank(source)).toMatchObject({
        spdxExpression: 'Apache-2.0',
        results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
      })
    },
  )

  it('keeps the module notice before an env -S Python f-string and sample', () => {
    const source = [
      '#!/usr/bin/env -S python3 -u',
      '"""',
      'SPDX-License-Identifier: Apache-2.0',
      '"""',
      'print(f"{1 + 2}")',
      'print("""',
      mit,
      '""")',
    ].join('\n')
    expect(rank(source)).toMatchObject({
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
  })

  it.each([
    ['print(', ')'],
    ['print((', '))'],
    ['print([\n    ', '])'],
    ['print([', '])'],
  ])('reads only the exterior same-line SPDX comment: %s', (open, close) => {
    const source =
      '#!/usr/bin/env python3\n' + open + '"""\n' + mit + '\n"""' + close
    const result = rank(source)
    expect(result.spdxExpression).toBeUndefined()
    expect(result.results).toEqual([])
    expect(rank(source + '  ' + apache)).toMatchObject({
      inputType: 'spdx-expression',
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
  })

  it.each([
    ['', ''],
    ['(\n    ', '\n)'],
  ])('preserves a license notice in a module docstring (%#)', (open, close) => {
    const source =
      '#!/usr/bin/env python3\n# coding: utf-8\n\n' +
      open +
      '"""\nSPDX-License-Identifier: MIT\n"""' +
      close +
      '\nprint("hello")'
    expect(rank(source)).toMatchObject({
      spdxExpression: 'MIT',
      results: [{ licenseId: 'MIT', confidence: 'Exact' }],
    })
  })

  it('does not promote a same-line marker inside another argument or a comment', () => {
    const source =
      '#!/usr/bin/python\nprint("""\n' +
      mit +
      '\n""", "' +
      apache +
      '")  # example: ' +
      apache
    const result = rank(source)
    expect(result.spdxExpression).toBeUndefined()
    expect(result.results).toEqual([])
  })

  it.each([
    ['#!/usr/bin/env python3', 'print(', '"""', ')'],
    ['#!/usr/bin/python', 'logger.write(\n    ', "'''", ', destination)'],
    ['#!/usr/bin/python3', 'emit("first",\n    ', '"""', ', "last")'],
  ])('ignores a multiline argument in %s: %s', (shebang, call, quote, end) => {
    const prefix = shebang + '\n' + call
    const literal = quote + '\nescaped: \\' + quote + '\n' + mit + '\n' + quote
    const suffix = end + '  # actual comment'
    const sample = prefix + literal + suffix
    const result = rank(sample)
    expect(result.results).toEqual([])
    expect(result.spdxExpression).toBeUndefined()
    const input = sample + '\n' + apache
    expect(rank(input)).toMatchObject({
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
    const masked = maskCodeLiterals(input)
    expect(masked.slice(prefix.length, prefix.length + literal.length)).toBe(
      literal.replace(/[^\n]/g, ' '),
    )
    expect(masked.slice(input.indexOf('# actual comment'))).toBe(
      '# actual comment\n' + apache,
    )
  })

  it.each([
    ['Python comment', '#!/usr/bin/env python3\n# print("""', '# """)'],
    [
      'Python inline comment',
      '#!/usr/bin/python\nvalue = 1 # print("""',
      '# """)',
    ],
    [
      'ordinary Python string',
      '#!/usr/bin/python\nvalue = \'print("""\'',
      '# """)',
    ],
    ['unclosed Python argument', '#!/usr/bin/python3\nprint("""', ''],
    ['no shebang', 'print("""', '""")'],
    ['non-Python shebang', '#!/usr/bin/env perl\nprint("""', '""")'],
  ])(
    'keeps declarations outside confirmed arguments: %s',
    (_name, start, end) => {
      expect(rank(start + '\n' + mit + '\n' + end)).toMatchObject({
        spdxExpression: 'MIT',
        results: [{ licenseId: 'MIT', confidence: 'Exact' }],
      })
    },
  )

  it('resumes at each closing quote without consuming the next argument or comment', () => {
    const input = [
      '#!/usr/bin/env python3',
      'emit(',
      '    # ignore this fake opener: """',
      "    '''first",
      mit,
      "''',",
      '    second=r"""',
      '# SPDX-License-Identifier: ISC',
      '""")  # keep this comment',
      apache,
    ].join('\r\n')
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    expect(rank(input)).toMatchObject({
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
    expect(maskCodeLiterals(input).slice(input.indexOf(')  #'))).toBe(
      ')  # keep this comment\r\n' + apache,
    )
  })

  it.each(['"""', "'''"])('ignores an example delimited by %s', (quote) => {
    const example = 'example = ' + quote + '\n' + mit + '\n' + quote
    const result = rank(example)
    expect(result.results).toEqual([])
    expect(result.spdxExpression).toBeUndefined()
    for (const input of [apache + '\n' + example, example + '\n' + apache]) {
      expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
      expect(rank(input)).toMatchObject({
        inputType: 'spdx-expression',
        spdxExpression: 'Apache-2.0',
        results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
      })
    }
  })

  it('preserves UTF-16 offsets, mixed newlines and the exterior comment', () => {
    const literal =
      'r"""\u{1f4dd}\r\n\\"""\r' + mit + '\nnot " closed\u2028\u2029\r\n"""'
    const prefix = '    self.sample = '
    const suffix = '  # ordinary comment\r\n' + apache
    expect(maskCodeLiterals(prefix + literal + suffix)).toBe(
      prefix + literal.replace(/[^\r\n\u2028\u2029]/g, ' ') + suffix,
    )
  })

  it('recognizes a simple annotated Python assignment, not a prose label', () => {
    const literal = '"""\r\n' + mit + '\r\n"""'
    const example = 'example: str = ' + literal
    expect(maskCodeLiterals(example)).toBe(
      'example: str = ' + literal.replace(/[^\r\n]/g, ' '),
    )
    expect(spdxLineExpressions(example)).toEqual([])
    expect(rank(example).results).toEqual([])
    for (const input of [apache + '\n' + example, example + '\n' + apache]) {
      expect(rank(input)).toMatchObject({
        spdxExpression: 'Apache-2.0',
        results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
      })
    }
    for (const prefix of ['Example: prose with quotes = ', 'Example: str ']) {
      const input = prefix + literal
      expect(maskCodeLiterals(input)).toBe(input)
      expect(rank(input)).toMatchObject({
        spdxExpression: 'MIT',
        results: [{ licenseId: 'MIT', confidence: 'Exact' }],
      })
    }
  })

  it.each([
    '',
    '<!doctype html>\n',
    '<script>const label = "\u{1f4dd}";</script>\r\n',
  ])(
    'does not pair quotes across HTML comments after paragraph text (%#)',
    (prefix) => {
      const header = '<!-- SPDX-License-Identifier: Apache-2.0 -->'
      const input =
        prefix +
        '<p>Text <!--\nexample = """\n--></p>\n' +
        header +
        '\n<!-- """ -->'
      expect(maskCodeLiterals(input).indexOf(header)).toBe(
        input.indexOf(header),
      )
      expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
      expect(rank(input)).toMatchObject({
        spdxExpression: 'Apache-2.0',
        results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
      })
    },
  )

  it('does not open an HTML comment from a quoted attribute', () => {
    const input =
      '<p title="<!--">Text</p>\nexample: str = """\n' +
      mit +
      '\n"""\n' +
      apache
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    expect(rank(input)).toMatchObject({
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
  })

  it('does not pair quotes across comments after root-level HTML text', () => {
    const header = '<!-- SPDX-License-Identifier: Apache-2.0 -->'
    const input = 'Text <!--\nexample = """\n-->\n' + header + '\n<!-- """ -->'
    expect(maskCodeLiterals(input)).toContain(header)
    expect(rank(input)).toMatchObject({
      inputType: 'spdx-expression',
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
  })

  it.each(['f', 'fr', 'rf', 'RF'])('masks simple %s strings', (prefix) => {
    const input = `sample = ${prefix}'''{{example}}: {project.name}\r\n${mit}\r\n'''\r\n${apache}`
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    expect(rank(input)).toMatchObject({
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
  })

  it('does not guess the closing delimiter inside a nested f-string field', () => {
    const input = 'sample = f"""{(\n' + apache + '\n"""example""")}\n"""'
    expect(maskCodeLiterals(input)).toBe(input)
  })

  it('retains the order of independent exterior declarations', () => {
    const input =
      apache + '\nnote = """\n' + mit + '\n"""\n# SPDX-License-Identifier: ISC'
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0', 'ISC'])
    expect(rank(input)).toMatchObject({
      spdxExpression: 'Apache-2.0 AND ISC',
      results: [],
    })
  })

  it('handles many escaped delimiters within the input size limit', () => {
    const body = '\\"""'.repeat(250_000)
    const input = 'sample = """\r\n' + body + '\n' + mit + '\n"""\n' + apache
    const masked = maskCodeLiterals(input)
    expect(masked.length).toBe(input.length)
    expect(masked.indexOf(apache)).toBe(input.indexOf(apache))
    expect(masked).not.toContain(mit)
  })

  it.each([
    ['unclosed assignment', 'example = """\n' + apache],
    ['comment', '# example = """\n' + apache + '\n# """'],
    ['prose', 'The guide uses example = """ here.\n' + apache + '\nEnd: """'],
    [
      'quotes in plain prose',
      'A paragraph mentions """ here.\n' +
        apache +
        '\nThe next paragraph also mentions """.',
    ],
    ['apostrophe', "Don't treat a word as a quote.\n" + apache],
    ['ordinary string', `example = '"""'\n` + apache + '\n# """'],
    ['ordinary block comment', '/*\nexample = """\n*/\n' + apache + '\n# """'],
    [
      'independent HTML comments',
      '<!--\nexample = """\n-->\n<!-- SPDX-License-Identifier: Apache-2.0 -->\n<!-- """ -->',
    ],
    [
      'HTML comment',
      'example = """\n<head><!-- SPDX-License-Identifier: MIT --></head>\n"""\n' +
        '<!-- SPDX-License-Identifier: Apache-2.0 -->',
    ],
    [
      'JavaScript template',
      'const sample = `\nexample = """\n' +
        mit +
        '\n`;\n' +
        '// SPDX-License-Identifier: Apache-2.0\n// """',
    ],
    [
      'JavaScript fallback',
      'const broken = ;\nconst sample = `\nexample = """\n' +
        mit +
        '\n`;\n// SPDX-License-Identifier: Apache-2.0\n// """',
    ],
  ])('keeps the exterior declaration: %s', (_name, input) => {
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    expect(rank(input)).toMatchObject({
      spdxExpression: 'Apache-2.0',
      results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
    })
  })
})
