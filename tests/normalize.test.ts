import { describe, expect, it } from 'vitest'
import {
  maskCodeLiterals,
  normalizeLoose,
  normalizeStrict,
  stripCommentShell,
  tokenizeWords,
} from '../src/core/normalize'
import {
  sourceCommentOperands,
  sourceDecrementConditions,
  sourceLicenseDenialExpressions,
  sourceLiteralCases,
  sourcePassiveProhibitionExpressions,
  sourceProsePrefixes,
  sourceRestrictivePhraseExpressions,
  sourceSideEffectImports,
} from './fixtures/source-code'
import {
  benignParentheticalComments,
  parentheticalCommentInputs,
  preservedParentheticalComments,
} from './fixtures/parenthetical-comments'

function expectElapsedBelow(start: number, limit: number) {
  if (process.env.WHAT_LICENSE_PERF === '1') {
    expect(performance.now() - start).toBeLessThan(limit)
  }
}

describe('normalization', () => {
  describe('review follow-up license denial masking', () => {
    it.each(sourceLicenseDenialExpressions)(
      'reaches source masking without quoted data: $name',
      ({ code, identifier }) => {
        const comment = '/* MIT License */'
        for (const input of [code, comment + '\n' + code]) {
          const masked = maskCodeLiterals(input)
          expect(masked).toHaveLength(input.length)
          expect(masked).not.toContain(identifier)
          if (input.startsWith(comment)) expect(masked).toContain(comment)
          expect(maskCodeLiterals(masked)).toBe(masked)
        }
      },
    )

    it.each([
      'this_project_is_not_licensed_under_MIT',
      'this_project_is_never_licensed_under_MIT',
      'this_project_isn_t_licensed_under_MIT',
    ])('rechecks %s after legacy literal masking', (identifier) => {
      const comment = '/* MIT License */'
      const denial = '// This project is not licensed under MIT.'
      const input = `${comment}\nlet marker = r#"example"#;\n${identifier}();\n${denial}`
      const masked = maskCodeLiterals(input)
      expect(masked).toHaveLength(input.length)
      expect(masked).not.toContain(identifier)
      expect(masked.indexOf(comment)).toBe(input.indexOf(comment))
      expect(masked.indexOf(denial)).toBe(input.indexOf(denial))
      expect(maskCodeLiterals(masked)).toBe(masked)
    })

    it.each([
      'License: MIT',
      'License: "MIT"',
      'License: "This project is not licensed under MIT."',
      'SPDX-License-Identifier: MIT\nThis project is not licensed under MIT.',
      '/* MIT License */\n--Internal; (<boolean>this_project_is_not_licensed_under_MIT);',
      '/* MIT License */\n--Internal; const marker = true; this_project_is_not_licensed_under_MIT();',
    ])('preserves plain license text and SQL ambiguity: %s', (input) => {
      expect(maskCodeLiterals(input)).toBe(input)
    })
  })

  describe('review follow-up passive prohibition masking', () => {
    it.each(sourcePassiveProhibitionExpressions)(
      'reaches the lexical source gate without quoted data: $name',
      ({ code }) => {
        const comment = '// SPDX-License-Identifier: MIT'
        for (const input of [code, comment + '\n' + code]) {
          const masked = maskCodeLiterals(input)
          if (code.startsWith('api.') && input === code) {
            expect(masked).toBe(input)
            continue
          }
          expect(masked).toHaveLength(input.length)
          expect(masked.normalize('NFKC').replace(/_+/g, ' ')).not.toMatch(
            /\b(?:prohibited|forbidden|permitted|allowed)\b/i,
          )
          if (input.startsWith(comment)) expect(masked).toContain(comment)
          expect(maskCodeLiterals(masked)).toBe(masked)
        }
      },
    )

    it.each([
      'redistribution_is_prohibited',
      'copying_is_not_allowed',
      'modification_has_been_forbidden',
      'use_of_this_software_is_permitted_for_personal_use_only',
      'use_of_this_software_is_allowed_only_for_personal_use',
    ])('rechecks %s after legacy literal masking', (name) => {
      const comment = '// SPDX-License-Identifier: MIT'
      const restriction = '// Redistribution is prohibited.'
      const input = `${comment}\nlet ${name} = r#"example"#;\n${restriction}`
      const masked = maskCodeLiterals(input)
      expect(masked).toHaveLength(input.length)
      expect(masked).not.toContain(name)
      expect(masked.indexOf(comment)).toBe(input.indexOf(comment))
      expect(masked.indexOf(restriction)).toBe(input.indexOf(restriction))
      expect(maskCodeLiterals(masked)).toBe(masked)
    })

    it.each([
      'License: "Redistribution is prohibited."',
      'SPDX-License-Identifier: MIT\nRedistribution is prohibited.',
      'License: "Use of this software is permitted for personal use only."',
      'SPDX-License-Identifier: MIT\nUse of this software is allowed only for personal use.',
      '/* SPDX-License-Identifier: MIT */\n--Internal; const redistribution_is_prohibited = false;',
    ])('preserves prose and SQL ambiguity: %s', (input) => {
      expect(maskCodeLiterals(input)).toBe(input)
    })

    it.each([
      ['JavaScript fence', '```js\n', '\n```'],
      ['HTML script', '<script>\n', '\n</script>'],
    ])(
      'preserves actual prohibition comments in a %s',
      (_name, prefix, suffix) => {
        const comment = '// SPDX-License-Identifier: MIT'
        const restriction = '// Copying is not allowed.'
        const input = `${prefix}${comment}\nconst copying_is_not_allowed = false;\n${restriction}${suffix}`
        const masked = maskCodeLiterals(input)
        expect(masked).toHaveLength(input.length)
        expect(masked).not.toContain('copying_is_not_allowed')
        expect(masked.indexOf(comment)).toBe(input.indexOf(comment))
        expect(masked.indexOf(restriction)).toBe(input.indexOf(restriction))
        expect(maskCodeLiterals(masked)).toBe(masked)
      },
    )

    it('preserves source without lexical restriction clues', () => {
      const input = 'const result = value + 1;'
      expect(maskCodeLiterals(input)).toBe(input)
    })
  })

  it.each(sourceRestrictivePhraseExpressions)(
    'reaches source masking for restrictive phrase identifiers: $name',
    ({ code }) => {
      const input = '// SPDX-License-Identifier: MIT\n' + code
      for (const source of [
        input,
        '```js\n' + input + '\n```',
        '<script>\n' + input + '\n</script>',
      ]) {
        const masked = maskCodeLiterals(source)
        expect(masked).toHaveLength(source.length)
        expect(masked).not.toMatch(
          /all_rights_reserved|redistribution_prohibited/,
        )
        expect(masked).toContain('SPDX-License-Identifier: MIT')
        expect(maskCodeLiterals(masked)).toBe(masked)
      }
    },
  )

  it.each(['all_rights_reserved', 'redistribution_prohibited'])(
    'rechecks restrictive phrase identifiers after legacy masking: %s',
    (name) => {
      const input = `// SPDX-License-Identifier: MIT\nlet ${name} = r#"example"#;`
      const masked = maskCodeLiterals(input)
      expect(masked).toHaveLength(input.length)
      expect(masked).not.toContain(name)
      expect(masked).toContain('SPDX-License-Identifier: MIT')
      expect(maskCodeLiterals(masked)).toBe(masked)
    },
  )

  it.each([
    '"All rights reserved."',
    'License: "Redistribution prohibited."',
    'SPDX-License-Identifier: MIT\nRedistribution prohibited.',
    '/* SPDX-License-Identifier: MIT */\n--Internal; const all_rights_reserved = false;',
  ])('preserves restrictive phrase prose and SQL context: %s', (input) => {
    expect(maskCodeLiterals(input)).toBe(input)
  })

  it.each([
    '-- Confidential',
    '-- Proprietary',
    '--Confidential\nSELECT(1);',
    'SELECT(1);\n--Proprietary',
    '--Internal; Confidential',
    '--Internal; License: Confidential',
    '--Internal; {Confidential}',
    '--Internal; {Confidential!}',
    '--Internal; Confidential()',
    '--Internal; const confidential = 1;',
    '--Internal, Confidential\nSELECT(1);',
    '--Internal & Proprietary\nSELECT(1);',
  ])('preserves ambiguous double-dash restriction comments: %s', (comment) => {
    const text = '/* SPDX-License-Identifier: MIT */\n' + comment
    for (const input of [
      text,
      '```\n' + text + '\n```',
      '```sql\n' + text + '\n```',
      '```text\n' + text + '\n```',
    ]) {
      const masked = maskCodeLiterals(input)
      expect(masked).toContain(comment)
      expect(masked).toHaveLength(input.length)
      expect(maskCodeLiterals(masked)).toBe(masked)
    }
    const code = '```js\n' + text + '\n```'
    const masked = maskCodeLiterals(code)
    expect(masked).not.toMatch(/confidential|proprietary/i)
    expect(masked).toContain('SPDX-License-Identifier: MIT')
    expect(maskCodeLiterals(masked)).toBe(masked)
  })

  it.each([
    'const proprietary = false;',
    'const options = { confidential: false };',
    'const result = options.is.proprietary;',
    '{ let proprietary = false; proprietary; }',
    'const closed_source = false;',
    'const non_disclosure = false;',
    'let proprietary = r#"example"#;',
  ])('keeps restriction-like source identifiers masked: %s', (code) => {
    for (const input of [
      code,
      '```js\n' + code + '\n```',
      '<script>\n' + code + '\n</script>',
    ]) {
      const masked = maskCodeLiterals(input)
      expect(masked).toHaveLength(input.length)
      expect(masked).not.toMatch(
        /proprietary|confidential|closed_source|non_disclosure/,
      )
      expect(maskCodeLiterals(masked)).toBe(masked)
    }
  })

  it.each(sourceCommentOperands)(
    'retains compact license comments after source literals: %s',
    (operand) => {
      for (const marker of ['--', '#', '//']) {
        const input = `/* MIT License */ value.attr = ${operand} ${marker}GPL-3.0-only`
        const masked = maskCodeLiterals(input)
        expect(masked).toHaveLength(input.length)
        expect(maskCodeLiterals(masked)).toBe(masked)
        expect(normalizeStrict(input)).toContain('gpl-3.0-only')
      }
    },
  )

  it.each(sourceSideEffectImports)(
    'retains side-effect import boundaries: %s',
    (code) => {
      expect(normalizeStrict('/* MIT License */\n' + code)).toBe('mit license')
    },
  )

  it.each(sourceLiteralCases)(
    'masks source operands without inventing SPDX declarations: $name',
    ({ code }) => {
      const masked = maskCodeLiterals(code)
      expect(masked).toHaveLength(code.length)
      expect(masked).not.toContain('SPDX-License-Identifier:')
      expect(maskCodeLiterals(masked)).toBe(masked)
    },
  )

  it.each(sourceProsePrefixes)(
    'keeps real prose after complete source expressions: %s',
    (prefix) => {
      for (const tail of [
        'This project is "proprietary".',
        'This project is not licensed under "MIT".',
      ]) {
        const input = `/* SPDX-License-Identifier: MIT */ ${prefix} ${tail}`
        expect(maskCodeLiterals(input)).toContain(tail)
      }
    },
  )

  it.each(sourceDecrementConditions)(
    'keeps decrement operators separate from source comment shells: %s',
    (condition) => {
      for (const newline of ['\n', '\r\n', '\r']) {
        const input = [
          '/* SPDX-License-Identifier: MIT */',
          `if (${condition})`,
          '/"/; /* This project is not licensed under MIT */',
          'const s = "";',
        ].join(newline)
        const masked = maskCodeLiterals(input)
        expect(masked).not.toContain('/"/')
        expect(masked).toContain('/* This project is not licensed under MIT */')
        expect(masked.match(/\r\n|\r|\n/g)).toEqual(input.match(/\r\n|\r|\n/g))
      }
    },
  )

  it('normalizes unicode, whitespace, copyright years, and comment shells', () => {
    expect(normalizeStrict('/* Copyright © 2026  Example  */')).toBe(
      'copyright <year> example',
    )
    expect(normalizeStrict('/*! MIT License */')).toBe('mit license')
    expect(normalizeStrict('/**! MIT License */')).toBe('mit license')
    expect(normalizeStrict('Copyright © 2020–2024 Example')).toBe(
      'copyright <year> example',
    )
    expect(normalizeStrict('Copyright 2020—2024 Example')).toBe(
      'copyright <year> example',
    )
    expect(normalizeStrict('Copyright 2020, 2021 and 2022 Example')).toBe(
      'copyright <year> example',
    )
    expect(normalizeStrict('Copyright © 2020 or 2021 Example')).toBe(
      'copyright <year> example',
    )
    expect(normalizeStrict('Copyright 2020 2021 2022 Example')).toBe(
      'copyright <year> example',
    )
    expect(normalizeStrict('Copyright 2020 --- 2021 Example')).toBe(
      'copyright <year> example',
    )
    expect(normalizeStrict('Copyright © 2020 , , 2021 Example')).toBe(
      'copyright <year> example',
    )
  })

  it('removes shebang comment lines before stripping comment shells', () => {
    expect(normalizeStrict('#!/usr/bin/env node\n// MIT License')).toBe(
      'mit license',
    )
  })

  it('normalizes CRLF input while stripping comment shells', () => {
    expect(stripCommentShell('/*\r\n * MIT License\r\n */')).toBe('MIT License')
  })

  it.each([
    'No commercial use.',
    'Commercial use is prohibited.',
    'For non-commercial use only.',
  ])('preserves usage restrictions in trailing code comments: %s', (notice) => {
    for (const comment of [`// ${notice}`, `/* ${notice} */`]) {
      expect(normalizeStrict(`/* MIT License */ const x = 1; ${comment}`)).toBe(
        'mit license ' + notice.toLowerCase(),
      )
    }
  })

  it('retains project license denials in nested block comments', () => {
    expect(
      normalizeStrict(
        '/* MIT License */ function f() { /* This project is not licensed under MIT */ }',
      ),
    ).toContain('this project is not licensed under mit')
    expect(
      normalizeStrict(
        '/* MIT License */ function f() { const text = "This project is not licensed under MIT"; }',
      ),
    ).toBe('mit license')
  })

  it.each([
    'const x = `${ /* This project is not licensed under MIT */ 1 }`;',
    'function f() { return `outer ${`inner ${ /* This project is not licensed under MIT */ 1 }`}`; }',
    'const x = `${ (() => { /* This project is not licensed under MIT */ return 1 })() }`;',
    'const x = `\n${ /* This project is not licensed under MIT */ 1 }\n`;',
    'const x = `outer\n${`inner ${ /* This project is not licensed under MIT */ 1 }`}\n`;',
    'const x = `head\n${ 1 // This project is not licensed under MIT\n}\ntail`;',
    'const x =\n`\n${ /* This project is not licensed under MIT */ 1 }\n`;',
  ])(
    'retains project denials in template interpolation comments: %s',
    (code) => {
      expect(normalizeStrict(`/* MIT License */ ${code}`)).toContain(
        'this project is not licensed under mit',
      )
    },
  )

  it.each([
    'const x = `/* This project is not licensed under MIT */`;',
    'const x = `${ "/* This project is not licensed under MIT */" }`;',
    'const x = `\\${ /* This project is not licensed under MIT */ }`;',
    'const x = `${ `/* This project is not licensed under MIT */` }`;',
    'const x = `\n/* This project is not licensed under MIT */\n`;',
    'const x = `outer\n${`inner ${ "/* This project is not licensed under MIT */" }`}\n`;',
    'const x = `head\n// This project is not licensed under MIT\n${ 1 }\ntail`;',
    'const x =\n`\n/* This project is not licensed under MIT */\n`;',
  ])('ignores comment-like template string contents: %s', (code) => {
    expect(normalizeStrict(`/* MIT License */ ${code}`)).toBe('mit license')
  })

  it.each(['\n', '\r\n', '\r'])(
    'keeps source comment offsets and line endings while masking literals: %j',
    (newline) => {
      const comment = '/* This project is not licensed under MIT */'
      const lineComment = '// SPDX-License-Identifier: Apache-2.0'
      const input = [
        'const text = `',
        'SPDX-License-Identifier: MIT',
        '${ ' + comment + ' 1 }',
        '${ 1 ' + lineComment,
        '}',
        '`;',
      ].join(newline)
      const masked = maskCodeLiterals(input)
      expect(masked).toHaveLength(input.length)
      expect(masked).not.toContain('SPDX-License-Identifier: MIT')
      expect(masked.indexOf(comment)).toBe(input.indexOf(comment))
      expect(masked.indexOf(lineComment)).toBe(input.indexOf(lineComment))
      expect(masked.match(/\r\n|\r|\n/g)).toEqual(input.match(/\r\n|\r|\n/g))
      expect(maskCodeLiterals(masked)).toBe(masked)
    },
  )

  it('keeps dense template interpolation denial comments responsive', () => {
    const input =
      '/* MIT License */ const x = `' +
      '${ /* This project is not licensed under MIT */ 1 }'.repeat(2_000) +
      '`;'
    const started = performance.now()
    const normalized = normalizeStrict(input)
    expect(normalized).toContain('this project is not licensed under mit')
    expectElapsedBelow(started, 1_000)
  })

  it.each([
    'const a = 1; f();',
    'const a = 1; f("x;y");',
    'const a = 1; f(g());',
    'const a = 1; f("hello world");',
    'const a = 1;;',
  ])(
    'keeps source literal boundaries after same-line statements: %s',
    (prefix) => {
      const input =
        prefix + ' const value = `\nSPDX-License-Identifier: MIT\n`;'
      expect(maskCodeLiterals(input)).not.toContain('SPDX-License-Identifier')
      expect(normalizeStrict(input)).not.toContain('spdx-license-identifier')
    },
  )

  it.each(['#', '--', '//'])(
    'preserves quoted restrictions in established source comment shells: %s',
    (marker) => {
      const input =
        '/* MIT License */ obj.x = 1 ' +
        marker +
        ' "This project is not licensed under MIT"'
      expect(maskCodeLiterals(input)).toBe(input)
      expect(normalizeStrict(input)).toContain(
        '"this project is not licensed under mit"',
      )
    },
  )

  it.each(['\n', '\r\n', '\r'])(
    'keeps source regex and comment boundaries across line endings: %j',
    (newline) => {
      for (const marker of ['//', '#', '--']) {
        const input = [
          '/* SPDX-License-Identifier: MIT */',
          marker + ' note "',
          'if (ok) /"/; /* This project is not licensed under MIT */',
          'const s = "";',
        ].join(newline)
        expect(maskCodeLiterals(input)).toHaveLength(input.length)
        expect(maskCodeLiterals(input)).toContain(
          '/* This project is not licensed under MIT */',
        )
        expect(normalizeStrict(input)).toContain(
          'this project is not licensed under mit',
        )
      }
    },
  )

  it.each([
    'function f() {}',
    'if (ok) {}',
    'class Example {}',
    'do {} while (ok);',
  ])(
    'preserves quoted license prose after complete source blocks: %s',
    (code) => {
      for (const tail of [
        'This project is not licensed under "MIT".',
        'This project is "proprietary".',
        'The software is provided "AS IS".',
      ]) {
        const input = `/* MIT License */ ${code} ${tail}`
        expect(maskCodeLiterals(input)).toBe(input)
        expect(normalizeStrict(input)).toContain(
          tail.slice(tail.indexOf('"')).toLowerCase(),
        )
      }
    },
  )

  it.each([
    'const { value } = { value: `\nSPDX-License-Identifier: MIT\n` };',
    'const value = { nested: {} }[`\nSPDX-License-Identifier: MIT\n`];',
    'const value = (() => ({}))().value || `\nSPDX-License-Identifier: MIT\n`;',
    'const value = (() => {})(); const text = `\nSPDX-License-Identifier: MIT\n`;',
  ])('keeps literals after source expression braces: %s', (input) => {
    expect(maskCodeLiterals(input)).not.toContain('SPDX-License-Identifier')
  })

  it.each(['', 'if (ok) '])(
    'keeps repeated incomplete nested source comments responsive: %s',
    (statement) => {
      const prefix = '/* /* */\n'.repeat(8_000)
      const input = statement + prefix + 'const text = "";'
      const started = performance.now()
      const masked = maskCodeLiterals(input)
      expect(
        masked.slice(statement.length, statement.length + prefix.length),
      ).toBe(prefix)
      expect(masked).toContain('const text = "";')
      expectElapsedBelow(started, 1_000)
    },
  )

  it('normalizes dense blank-line input without repeated suffix scans', () => {
    const input = 'x\n' + '\n'.repeat(60_000) + 'x'
    const started = performance.now()
    expect(normalizeStrict(input)).toBe('x\n\nx')
    expectElapsedBelow(started, 1_500)
  })

  it('keeps dense source decrement expressions responsive', () => {
    const input =
      'const count = 1; const value = ' +
      '--count|'.repeat(5_000) +
      'count; const text = "SPDX-License-Identifier: MIT";'
    const started = performance.now()
    expect(maskCodeLiterals(input)).not.toContain(
      'SPDX-License-Identifier: MIT',
    )
    expectElapsedBelow(started, 1_000)
  })

  it('keeps repeated raw source literals after long indentation responsive', () => {
    const input =
      '/* MIT License */\n' +
      ' '.repeat(100_000) +
      'const char* text = ' +
      'R"(x)" '.repeat(50_000) +
      ';'
    const started = performance.now()
    const masked = maskCodeLiterals(input)
    expect(masked).toHaveLength(input.length)
    expect(masked).not.toContain('R"(x)"')
    expectElapsedBelow(started, 1_500)
  })

  it('strips block comment shells after leading lines', () => {
    expect(normalizeStrict('/**/')).toBe('')
    expect(normalizeStrict('/***/')).toBe('')
    expect(stripCommentShell('/*/*/')).toBe('/')
    expect(normalizeStrict('/** MIT */')).toBe('mit')
    expect(
      normalizeStrict(
        'SPDX-License-Identifier: MIT\n/* Copyright © 2026 Example */',
      ),
    ).toBe('spdx-license-identifier: mit\ncopyright <year> example')
    expect(stripCommentShell('/* Copyright (c) 2024 */ const x = 1')).toBe(
      'Copyright (c) 2024',
    )
    expect(stripCommentShell('/* MIT */ Copyright (c) 2024 Example')).toBe(
      'MIT Copyright (c) 2024 Example',
    )
    expect(stripCommentShell('/*   MIT   */')).toBe('MIT')
    expect(
      stripCommentShell('/* MIT */ const x = 1; Copyright (c) 2024 Example'),
    ).toBe('MIT Copyright (c) 2024 Example')
    expect(stripCommentShell('/* MIT */ const result = warranty + 1;')).toBe(
      'MIT',
    )
    expect(
      stripCommentShell('/* MIT */ const result = value + 1; Warranty: none'),
    ).toBe('MIT Warranty: none')
    expect(
      stripCommentShell(
        '/* MIT */ const ready = true; check(/* note */ warranty());',
      ),
    ).toBe('MIT')
    expect(
      stripCommentShell(
        '/* MIT */ const ready = true; conditions = getConditions(); warranty = false; permissions++; license = "ISC"; const done = true;',
      ),
    ).toBe('MIT')
    expect(
      stripCommentShell(
        '/* MIT */ const x = 1; to any person obtaining a copy of this software',
      ),
    ).toBe('MIT to any person obtaining a copy of this software')
    expect(
      stripCommentShell(
        '/* MIT */ const x = 1; Software (including associated documentation files)',
      ),
    ).toBe('MIT Software (including associated documentation files)')
    expect(stripCommentShell('/* MIT */ const x = 1; return of goods')).toBe(
      'MIT return of goods',
    )
    expect(stripCommentShell('/* MIT */ const x = 1; return of goods.')).toBe(
      'MIT return of goods.',
    )
    expect(
      stripCommentShell(
        '/* MIT */ function f() { return; } Permission is hereby granted',
      ),
    ).toBe('MIT Permission is hereby granted')
    expect(stripCommentShell('/* MIT */ if (ok) { foo(); } return;')).toBe(
      'MIT',
    )
    expect(stripCommentShell('/* MIT */ if (ok) { foo(); } break;')).toBe('MIT')
    expect(stripCommentShell('/* MIT */ if (ok) { foo(); } continue;')).toBe(
      'MIT',
    )
    expect(
      stripCommentShell('/* MIT */ if (ok) { foo(); } return value;'),
    ).toBe('MIT')
    expect(
      stripCommentShell(
        '/* MIT */ function f() { return; } to any person obtaining a copy of this software',
      ),
    ).toBe('MIT to any person obtaining a copy of this software')
    expect(
      stripCommentShell('/* MIT */ class Foo { Permission is hereby granted'),
    ).toBe('MIT class Foo { Permission is hereby granted')
    expect(
      stripCommentShell(
        '/* MIT */ class Foo {\n  method() {}\n}\nPermission is hereby granted',
      ),
    ).toBe('MIT class Foo {\n  method() {}\n}\nPermission is hereby granted')
    expect(
      stripCommentShell(
        '/* MIT */ if (ok) { foo(); } Software (including associated documentation files)',
      ),
    ).toBe('MIT Software (including associated documentation files)')
    expect(
      stripCommentShell(
        '/* MIT */ if (ok) { foo(); } // ordinary implementation note',
      ),
    ).toBe('MIT')
    expect(
      stripCommentShell('/* MIT */ if (ok) { foo(); } // not license text'),
    ).toBe('MIT')
    expect(
      stripCommentShell(
        '/* MIT */ const x = 1; // check license compliance later',
      ),
    ).toBe('MIT')
    expect(
      stripCommentShell(
        '/* MIT */ /* Distributed under the Apache-2.0 license. */ const x = 1;',
      ),
    ).toBe('MIT Distributed under the Apache-2.0 license.')
    expect(stripCommentShell('/*\n * internal\n */ MIT License')).toBe(
      'internal\nMIT License',
    )
    expect(
      stripCommentShell('/* internal */ const x = 1; /* MIT License */'),
    ).toBe('internal MIT License')
    expect(
      stripCommentShell('/* internal */ const x = 1; /* Apache License */'),
    ).toBe('internal Apache License')
    expect(
      stripCommentShell('/* internal */ const x = 1; /* ISC License */'),
    ).toBe('internal ISC License')
    expect(
      stripCommentShell(
        '/* internal */ const x = 1; /* GNU General Public License */',
      ),
    ).toBe('internal GNU General Public License')
    expect(stripCommentShell('/* MIT */ foo.bar(); /* license */')).toBe(
      'MIT license',
    )
    expect(stripCommentShell('/* MIT */ foo.bar(); /* the license */')).toBe(
      'MIT the license',
    )
    expect(stripCommentShell('/* MIT */ foo.bar(); /* license terms */')).toBe(
      'MIT license terms',
    )
    expect(stripCommentShell('/*\n * note\n */ see the license')).toBe(
      'note\nsee the license',
    )
    expect(
      stripCommentShell('/* MIT */ foo.bar(); /* this software is licensed */'),
    ).toBe('MIT this software is licensed')
    expect(
      stripCommentShell(
        '/* header */ foo(); /* This license applies to all files */',
      ),
    ).toBe('header foo(); This license applies to all files')
    expect(
      stripCommentShell(
        '/* header */ init(); /* The license for this package */',
      ),
    ).toBe('header init(); The license for this package')
    expect(
      stripCommentShell('/*\n * start\n * body\n */ licensed by Example'),
    ).toBe('start\nbody\nlicensed by Example')
    expect(
      stripCommentShell('/* note */ const x = 1; /* real license MIT */'),
    ).toBe('note real license MIT')
    expect(
      stripCommentShell(
        '/* MIT License */ const x = 1; // @license GPL-3.0-only',
      ),
    ).toBe('MIT License\n@license GPL-3.0-only')
    expect(
      stripCommentShell(
        '/* MIT License */ const x = 1; // @licence GPL-3.0-only',
      ),
    ).toBe('MIT License\n@licence GPL-3.0-only')
    expect(
      stripCommentShell(
        '/* MIT License */ const x = 1; // License-Identifier: GPL-3.0-only',
      ),
    ).toBe('MIT License\nLicense-Identifier: GPL-3.0-only')
    expect(
      stripCommentShell('/* MIT License */ value.attr = 1 #GPL-3.0-only'),
    ).toBe('MIT License\nGPL-3.0-only')
    expect(
      stripCommentShell('/* MIT License */ value.attr = 1 --GPL-3.0-only'),
    ).toBe('MIT License\nGPL-3.0-only')
    expect(
      stripCommentShell('/* MIT License */ value.attr = 1 #GPL-3.0-only.'),
    ).toBe('MIT License\nGPL-3.0-only.')
    expect(
      stripCommentShell(
        '/* MIT License */ value.attr = 1 --GPL-3.0-only; see LICENSE',
      ),
    ).toBe('MIT License\nGPL-3.0-only see LICENSE')
    expect(
      stripCommentShell(
        '/* MIT License */ value.attr = 1 #GPL-3.0-only! deprecated',
      ),
    ).toBe('MIT License\nGPL-3.0-only! deprecated')
    expect(
      stripCommentShell(
        '/* MIT License */ value.attr = 1 #GPL-3.0-only #Apache-2.0',
      ),
    ).toBe('MIT License\nGPL-3.0-only #Apache-2.0')
    expect(
      stripCommentShell('/* MIT License */ value.attr = 1 #GPL-3.0-only…'),
    ).toBe('MIT License\nGPL-3.0-only…')
    expect(
      stripCommentShell('/* MIT License */ value.attr = 1 #GPL-3.0-only。'),
    ).toBe('MIT License\nGPL-3.0-only。')
    expect(
      stripCommentShell(
        '/* MIT License */ value.attr = 1 #GPL-3.0-only(deprecated)',
      ),
    ).toBe('MIT License\nGPL-3.0-only(deprecated)')
    expect(
      stripCommentShell(
        '/* MIT License */ value.attr = 1 #GPL-3.0-only:deprecated',
      ),
    ).toBe('MIT License\nGPL-3.0-only:deprecated')
    expect(
      stripCommentShell('/* MIT License */ const x = this.#GPL-3.0-only;'),
    ).toBe('MIT License')
    expect(stripCommentShell('/* MIT License */ const x = --ISC;')).toBe(
      'MIT License',
    )
    expect(
      stripCommentShell('/* MIT License */ value.attr--GPL-3.0-only'),
    ).toBe('MIT License')
    for (const code of [
      'const x = y --ISC;',
      'if (ok) --ISC;',
      'while (ok) --ISC;',
      'for (; ok; ) --ISC;',
      'else --ISC;',
      'do --ISC; while (ok);',
    ]) {
      expect(stripCommentShell(`/* MIT License */ ${code}`), code).toBe(
        'MIT License',
      )
    }
    expect(
      stripCommentShell('/* MIT License */ value.attr = 1 #MITCHELL'),
    ).toBe('MIT License')
    expect(stripCommentShell('/* MIT License */ value.attr = 1 #MIT-foo')).toBe(
      'MIT License',
    )
    expect(
      stripCommentShell('/* MIT License */ const x = 1; --GPL-3.0-only'),
    ).toBe('MIT License\nGPL-3.0-only')
    expect(
      stripCommentShell('/* MIT License */ foo.bar(); --GPL-3.0-only'),
    ).toBe('MIT License\nGPL-3.0-only')
    expect(stripCommentShell('/* MIT License */ const x = 1; -- MIT')).toBe(
      'MIT License\nMIT',
    )
    for (const code of ['x++;', 'if (ok) x++;', 'for (;;) i++;']) {
      expect(stripCommentShell(`/* MIT License */ ${code}`), code).toBe(
        'MIT License',
      )
    }
    expect(
      stripCommentShell('/* MIT License */ value.attr = 1 #AGPL-3.0-onlyfoo'),
    ).toBe('MIT License')
    expect(
      stripCommentShell('/* MIT License */ value.attr = 1 #AGPL-3.0-only_foo'),
    ).toBe('MIT License')
    expect(
      stripCommentShell('/* MIT License */ const x = 1; #ordinary-note'),
    ).toBe('MIT License')
    expect(
      stripCommentShell('/* MIT License */ const x = 1; #AGPL-3.0-onlyfoo'),
    ).toBe('MIT License')
    expect(stripCommentShell('/* MIT License */ x++ #GPL-3.0-only')).toBe(
      'MIT License\nGPL-3.0-only',
    )
    expect(stripCommentShell('/* MIT License */ i-- #GPL-3.0-only')).toBe(
      'MIT License GPL-3.0-only',
    )
    expect(stripCommentShell('/* MIT License */ sql --GPL-3.0-only')).toBe(
      'MIT License GPL-3.0-only',
    )
    expect(stripCommentShell('/* MIT License */ --GPL-3.0-only')).toBe(
      'MIT License\nGPL-3.0-only',
    )
    expect(
      stripCommentShell('/* MIT License */ const x = license.version;'),
    ).toBe('MIT License')
    expect(
      stripCommentShell('/* MIT License */ const version = license;'),
    ).toBe('MIT License')
    expect(
      stripCommentShell(
        '/* MIT License */ const x = 1; /* ordinary comment */',
      ),
    ).toBe('MIT License')
    expect(
      stripCommentShell('/* MIT License */ const x = 1; /* TODO: fix */'),
    ).toBe('MIT License')
    expect(
      stripCommentShell(
        '/* MIT License */\nconst x = 1; // @license GPL-3.0-only',
      ),
    ).toBe('MIT License\n@license GPL-3.0-only')
    expect(stripCommentShell('/* MIT License */\n--GPL-3.0-only')).toBe(
      'MIT License\nGPL-3.0-only',
    )
    expect(stripCommentShell('/* MIT License */\nname --GPL-3.0-only')).toBe(
      'MIT License\nGPL-3.0-only',
    )
    expect(stripCommentShell('/* MIT License */\nconst x = 1')).toBe(
      'MIT License',
    )
    expect(stripCommentShell('/*\n * MIT License\n */\nconst x = 1')).toBe(
      'MIT License',
    )
    expect(stripCommentShell('/* MIT License */ const x = 1; // MIT')).toBe(
      'MIT License\nMIT',
    )
    expect(stripCommentShell('/* MIT License */ const x = 1; // UPL-1.0')).toBe(
      'MIT License\nUPL-1.0',
    )
    for (const annotation of [
      '#AGPL-3.x',
      '#GPL-2.0.1',
      '#MIT.0',
      '#Apache-2.0.x',
      '#AGPL-3.0-only.foo',
    ]) {
      expect(
        stripCommentShell(`/* MIT License */ value.attr = 1 ${annotation}`),
        annotation,
      ).toBe('MIT License')
    }
    expect(
      stripCommentShell('/* MIT License */ value.attr = 1 #AGPL-3.0+'),
    ).toBe('MIT License\nAGPL-3.0+')
    expect(
      stripCommentShell(
        '/* MIT License */ const x = 1; #GPL-3.0-only! deprecated',
      ),
    ).toBe('MIT License\nGPL-3.0-only! deprecated')
    expect(
      stripCommentShell('/* MIT License */ value.attr = 1 #ordinary-note'),
    ).toBe('MIT License')
    expect(
      stripCommentShell('/* MIT License */ value.attr = 1 --ordinary-note'),
    ).toBe('MIT License')
    expect(
      stripCommentShell('/* MIT */ if (ok) { foo(); } // not the license'),
    ).toBe('MIT')
    expect(
      stripCommentShell(
        '/* MIT */ if (ok) { foo(); } // this software is not licensed',
      ),
    ).toBe('MIT')
    expect(
      stripCommentShell(
        '/* MIT License */ const x = 1; // This project is not licensed under MIT.',
      ),
    ).toBe('MIT License This project is not licensed under MIT.')
    expect(
      stripCommentShell(
        '/* MIT License */ const x = 1; /* This project is not licensed under MIT. */',
      ),
    ).toBe('MIT License This project is not licensed under MIT.')
    expect(
      stripCommentShell(
        '/* MIT */ const x = 1; // Distributed under the Apache-2.0 license.',
      ),
    ).toBe('MIT Distributed under the Apache-2.0 license.')
    expect(
      stripCommentShell(
        '/* MIT */ /* This is not licensed under Apache-2.0. */ const x = 1;',
      ),
    ).toBe('MIT')
    expect(
      stripCommentShell("/* MIT */ import('./x') Permission is hereby granted"),
    ).toBe('MIT Permission is hereby granted')
    expect(
      stripCommentShell(
        '/* MIT */ export default Permission is hereby granted',
      ),
    ).toBe('MIT Permission is hereby granted')
    expect(
      stripCommentShell(
        '/* header */ let it be known that Permission is hereby granted',
      ),
    ).toBe('header let it be known that Permission is hereby granted')
    expect(
      stripCommentShell(
        '/* header */ import of the following conditions is prohibited',
      ),
    ).toBe('header import of the following conditions is prohibited')
    expect(
      stripCommentShell('/* MIT */ foo.bar(); Copyright (c) 2024 Example'),
    ).toBe('MIT Copyright (c) 2024 Example')
    expect(
      stripCommentShell(
        '/* MIT */ foo.bar(); The software is provided "AS IS"',
      ),
    ).toBe('MIT The software is provided "AS IS"')
    expect(
      stripCommentShell(
        '/* MIT */ Copyright (c) 2024 Example; const x = 1; Permission is hereby granted',
      ),
    ).toBe('MIT Copyright (c) 2024 Example Permission is hereby granted')
    expect(
      stripCommentShell(
        '/* MIT */ foo.bar(); Redistribution and use in source and binary forms',
      ),
    ).toBe('MIT Redistribution and use in source and binary forms')
    expect(
      stripCommentShell(
        '/* MIT */ const s = "oops; Copyright (c) 2024 Example',
      ),
    ).toBe('MIT const s = "oops; Copyright (c) 2024 Example')
    expect(stripCommentShell('/* MIT */ Copyright(c) 2024 Example')).toBe(
      'MIT Copyright(c) 2024 Example',
    )
    expect(
      stripCommentShell('/* MIT */ Copyright(c) <year> <organization>'),
    ).toBe('MIT Copyright(c) <year> <organization>')
    expect(
      stripCommentShell('/* MIT\n */ Copyright(c) <year> <organization>'),
    ).toBe('MIT\nCopyright(c) <year> <organization>')
    expect(stripCommentShell('/* MIT */ (c) <year>')).toBe('MIT (c) <year>')
    expect(stripCommentShell('/* MIT */ © Example Corp')).toBe(
      'MIT © Example Corp',
    )
    expect(stripCommentShell('/* MIT */ <year> Example')).toBe(
      'MIT <year> Example',
    )
    expect(stripCommentShell('/* MIT */ <organization> Inc')).toBe(
      'MIT <organization> Inc',
    )
    expect(
      stripCommentShell(
        '/* BSD-3-Clause */ Redistribution and use in source and binary forms',
      ),
    ).toBe('BSD-3-Clause Redistribution and use in source and binary forms')
    expect(stripCommentShell('/* MIT */ /* ISC */')).toBe('MIT ISC')
    expect(stripCommentShell('/* MIT */ ISC')).toBe('MIT ISC')
    expect(stripCommentShell('/* MIT */ OR ISC')).toBe('MIT OR ISC')
    expect(stripCommentShell('/* MIT */ OR /* ISC */')).toBe('MIT OR ISC')
    expect(stripCommentShell('/* MIT */ // OR /* ISC */')).toBe('MIT OR ISC')
    expect(stripCommentShell('/* MIT */ # OR /* ISC */')).toBe('MIT OR ISC')
    expect(stripCommentShell('/* MIT */ -- OR /* ISC */')).toBe('MIT OR ISC')
    expect(stripCommentShell('/* MIT */ ; OR /* ISC */')).toBe('MIT OR ISC')
    expect(stripCommentShell('/* MIT */ * OR /* ISC */')).toBe('MIT OR ISC')
    expect(
      stripCommentShell('/* Licensed under */ [MIT OR Apache-2.0] /* ISC */'),
    ).toBe('Licensed under [MIT OR Apache-2.0] ISC')
    expect(
      stripCommentShell('/* MIT */ OR /* ISC */ AND /* Apache-2.0 */'),
    ).toBe('MIT OR ISC AND Apache-2.0')
    expect(stripCommentShell('/* MIT */ OR ISC AND /* Apache-2.0 */')).toBe(
      'MIT OR ISC AND Apache-2.0',
    )
    expect(
      stripCommentShell(
        '/* GPL-2.0-only */ WITH Classpath-exception-2.0 const x = 1; /* ISC */',
      ),
    ).toBe('GPL-2.0-only WITH Classpath-exception-2.0 ISC')
    expect(stripCommentShell('/* MIT */ note /* literal marker')).toBe(
      'MIT note /* literal marker',
    )
    expect(stripCommentShell('/* MIT */ const x = 1; /* ISC */')).toBe(
      'MIT ISC',
    )
    expect(
      stripCommentShell(
        '/* MIT */ const x = 1; foo.bar(/* ISC */ 1); /* BSD-2-Clause */',
      ),
    ).toBe('MIT ISC BSD-2-Clause')
    expect(stripCommentShell('/* MIT */ foo(); /* ISC */')).toBe(
      'MIT foo(); ISC',
    )
    expect(stripCommentShell("/* MIT */ OR don't use /* ISC */")).toBe(
      "MIT OR don't use ISC",
    )
    expect(
      stripCommentShell("/* MIT */ and the authors' license /* Apache-2.0 */"),
    ).toBe("MIT and the authors' license Apache-2.0")
    expect(
      stripCommentShell(
        "/* MIT */ The author's rights; const x = 1; Permission is hereby granted",
      ),
    ).toBe("MIT The author's rights Permission is hereby granted")
    expect(
      stripCommentShell(
        '/* MIT */ const x = 1; Permission is hereby granted; /* ISC */',
      ),
    ).toBe('MIT Permission is hereby granted ISC')
    expect(
      stripCommentShell(
        '/* MIT */ const x = 1; Permission is hereby granted; /* note */',
      ),
    ).toBe('MIT Permission is hereby granted /* note */')
    expect(
      stripCommentShell('/* MIT */ see https://example.com/*path*/more'),
    ).toBe('MIT see https://example.com/*path*/more')
    expect(
      stripCommentShell(
        '/* MIT */ see https://example.com/*path*/more /* ISC */',
      ),
    ).toBe('MIT see https://example.com/*path*/more ISC')
    expect(
      stripCommentShell(
        '/* MIT */ if (url == http://example.com) { run(); } /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ const url = http://example.com; Permission is hereby granted',
      ),
    ).toBe('MIT Permission is hereby granted')
    expect(stripCommentShell('/* MIT */ Matches pattern: /**/ foo')).toBe(
      'MIT Matches pattern: /**/ foo',
    )
    expect(
      stripCommentShell('/* MIT */ const marker = "/* ISC */"; run()'),
    ).toBe('MIT')
    expect(
      stripCommentShell("/* MIT */ const marker = '/* ISC */'; run()"),
    ).toBe('MIT')
    expect(
      stripCommentShell("/* MIT */ const marker = 'hello world'; /* ISC */"),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        "/* MIT */ const marker = 'SPDX-License-Identifier: ISC'; /* Apache-2.0 */",
      ),
    ).toBe('MIT Apache-2.0')
    expect(
      stripCommentShell('/* MIT */ const marker = `/* ISC */`; run()'),
    ).toBe('MIT')
    expect(
      stripCommentShell(
        '/* MIT */ const marker = `prefix ${fn(`/* ISC */`)}`; Copyright (c) 2024 Example',
      ),
    ).toBe('MIT Copyright (c) 2024 Example')
    expect(
      stripCommentShell("/* MIT */ const value = `${it's fine}`; /* ISC */"),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        "/* MIT */ const marker = L'/* ISC */'; Copyright (c) 2024 Example",
      ),
    ).toBe('MIT Copyright (c) 2024 Example')
    expect(stripCommentShell("/* MIT */ let marker = b'x'; /* ISC */")).toBe(
      'MIT ISC',
    )
    expect(
      stripCommentShell(
        '/* MIT */ const marker = r#"payload " /* GPL-3.0-only */"#;',
      ),
    ).toBe('MIT')
    expect(
      stripCommentShell(
        '/* MIT */ const char* marker = R"tag(payload " /* GPL-3.0-only */)tag";',
      ),
    ).toBe('MIT')
    expect(
      stripCommentShell(
        '/* MIT */ const char* marker = R"tag(warranty notice)tag";',
      ),
    ).toBe('MIT')
    expect(
      stripCommentShell(
        '/* MIT */ const marker = R"bad delimiter(payload"; /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ const marker = R"12345678901234567(payload " /* ISC */ " tail)12345678901234567";',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell('/* MIT */ const marker = R"tag(payload /* ISC */'),
    ).toBe('MIT const marker = R"tag(payload /* ISC */')
    expect(stripCommentShell('/* MIT */ const value = `${name}`')).toBe('MIT')
    expect(
      stripCommentShell(
        '/* MIT */ const value = `${/* Apache-2.0 */ source}`;',
      ),
    ).toBe('MIT Apache-2.0')
    expect(
      stripCommentShell(
        '/* MIT */ const marker = "; Copyright (c) 2024"; run()',
      ),
    ).toBe('MIT')
    expect(
      stripCommentShell(
        '/* MIT */ const marker = "/* ISC */"; /* Apache-2.0 */',
      ),
    ).toBe('MIT Apache-2.0')
    expect(
      stripCommentShell(
        '/* MIT */ const r = /a\\/*b*/; Copyright (c) 2024 Example',
      ),
    ).toBe('MIT Copyright (c) 2024 Example')
    expect(
      stripCommentShell('/* MIT */ const re = /"/; Copyright (c) 2024 Example'),
    ).toBe('MIT Copyright (c) 2024 Example')
    expect(stripCommentShell('/* MIT */ const re = /[/*]MIT[*/]/;')).toBe('MIT')
    expect(
      stripCommentShell(
        '/* MIT */ if (ok) /[/*]MIT[*/]/.test(value); /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ if (ok) /a/.test(value) Permission is hereby granted',
      ),
    ).toBe('MIT Permission is hereby granted')
    expect(
      stripCommentShell(
        '/* MIT */ if (ok) /a/.test(value) Copyright (c) 2024 Example',
      ),
    ).toBe('MIT Copyright (c) 2024 Example')
    expect(
      stripCommentShell(
        '/* MIT */ if (ok) /a/.test(value) Copyright (c) 2024 Example // ordinary note',
      ),
    ).toBe('MIT Copyright (c) 2024 Example // ordinary note')
    expect(
      stripCommentShell(
        '/* MIT */ if (ok) /a/.test(value) Permission is hereby granted // ordinary note',
      ),
    ).toBe('MIT Permission is hereby granted // ordinary note')
    expect(
      stripCommentShell(
        '/* MIT */ if (ok) /a/.test(value); Copyright (c) 2024 Example // ordinary note',
      ),
    ).toBe('MIT Copyright (c) 2024 Example // ordinary note')
    expect(
      stripCommentShell(
        '/* MIT */ if (ok) /a/.test(value) // SPDX-License-Identifier: ISC',
      ),
    ).toBe('MIT\nSPDX-License-Identifier: ISC')
    expect(
      stripCommentShell('/* MIT */ if (ok) /a/.test(value) // ordinary note'),
    ).toBe('MIT')
    expect(stripCommentShell('/* MIT */ (value) / divisor; /* ISC */')).toBe(
      'MIT (value) / divisor; ISC',
    )
    expect(
      stripCommentShell('/* MIT */ if (ok) (value) / divisor; /* ISC */'),
    ).toBe('MIT if (ok) (value) / divisor; ISC')
    expect(
      stripCommentShell(
        '/* MIT */ if (/\\)/.test(value)) /[/*]MIT[*/]/.test(value); /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ if (")") /[/*]MIT[*/]/.test(value); /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ for (;;) /[/*]MIT[*/]/.test(value); /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ for (let i = 0; i < 2; i++) settings.x = 1; /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ if (ok) { foo(); } Permission is hereby granted',
      ),
    ).toBe('MIT Permission is hereby granted')
    expect(
      stripCommentShell(
        '/* MIT */ if (ok) { foo(); } else { bar(); } Permission is hereby granted',
      ),
    ).toBe('MIT Permission is hereby granted')
    expect(
      stripCommentShell('/* MIT */ if (a) { x(); } if (b) { y(); } /* ISC */'),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ if (a) { x(); } /* note */ if (b) { y(); } /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ if (a) { x(); } /* Copyright */ if (b) { y(); } /* ISC */',
      ),
    ).toBe('MIT Copyright ISC')
    expect(
      stripCommentShell(
        '/* MIT */ while (a) { x(); } while (b) { y(); } /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ if (a) { x(); } if (the following conditions are met)',
      ),
    ).toBe('MIT if (the following conditions are met)')
    expect(
      stripCommentShell(
        '/* MIT */ if(ok){foo();}else if(ready){bar();} // SPDX-License-Identifier: Apache-2.0',
      ),
    ).toBe('MIT\nSPDX-License-Identifier: Apache-2.0')
    expect(
      stripCommentShell(
        '/* MIT */ if (ok) { /* inner */ foo(); } Permission is hereby granted',
      ),
    ).toBe('MIT Permission is hereby granted')
    expect(
      stripCommentShell(
        '/* header */ if (ok) { /* SPDX-License-Identifier: Apache-2.0 */ run(); }',
      ),
    ).toBe('header SPDX-License-Identifier: Apache-2.0')
    expect(
      stripCommentShell(
        '/* MIT */ function f() { /* conditions = false */ run(); }',
      ),
    ).toBe('MIT')
    expect(
      stripCommentShell(
        '/* MIT */ function f() { /* conditions apply */ run(); }',
      ),
    ).toBe('MIT conditions apply')
    expect(
      stripCommentShell(
        "/* MIT */ if (ok) { don't(); } Permission is hereby granted",
      ),
    ).toBe('MIT Permission is hereby granted')
    expect(stripCommentShell('/* MIT */ if (ok) foo(); /* ISC */')).toBe(
      'MIT ISC',
    )
    expect(stripCommentShell('/* MIT */ if (ok) return; /* ISC */')).toBe(
      'MIT ISC',
    )
    expect(stripCommentShell('/* MIT */ if (ok) break; /* ISC */')).toBe(
      'MIT ISC',
    )
    expect(stripCommentShell('/* MIT */ if (ok) continue; /* ISC */')).toBe(
      'MIT ISC',
    )
    expect(
      stripCommentShell('/* MIT */ if (ok) throw new Error(); /* ISC */'),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* note */ if (the following conditions are met) foo();',
      ),
    ).toBe('note if (the following conditions are met) foo();')
    expect(
      stripCommentShell('/* MIT */ See if (allowed) / otherwise /* ISC */'),
    ).toBe('MIT See if (allowed) / otherwise ISC')
    expect(
      stripCommentShell(
        '/* MIT */ for (const item of items) run(item); /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(stripCommentShell('/* MIT */ if (ok) /* ISC */')).toBe('MIT ISC')
    expect(stripCommentShell('/* MIT */ if (ok) // Copyright (c) 2024')).toBe(
      'MIT Copyright (c) 2024',
    )
    expect(
      stripCommentShell('/* MIT */ if (ok) run() // Copyright (c) 2024'),
    ).toBe('MIT Copyright (c) 2024')
    expect(stripCommentShell('/* MIT */ if (ok) run() // ordinary note')).toBe(
      'MIT',
    )
    expect(
      stripCommentShell(
        '/* MIT */ if (ok) return (value) Copyright (c) 2024 Example // ordinary note',
      ),
    ).toBe('MIT Copyright (c) 2024 Example // ordinary note')
    expect(
      stripCommentShell(
        '/* MIT */ if (ok) foo.bar() Permission is hereby granted // ordinary note',
      ),
    ).toBe('MIT Permission is hereby granted // ordinary note')
    expect(
      stripCommentShell('/* MIT */ if (ok) run() # Copyright (c) 2024'),
    ).toBe('MIT Copyright (c) 2024')
    expect(stripCommentShell('/* MIT */ if (ok) run() -- ordinary note')).toBe(
      'MIT',
    )
    expect(
      stripCommentShell(
        '/* MIT */ const x = 1 // SPDX-License-Identifier: Apache-2.0',
      ),
    ).toBe('MIT\nSPDX-License-Identifier: Apache-2.0')
    expect(stripCommentShell('/* MIT */ foo.bar() // Copyright (c) 2024')).toBe(
      'MIT Copyright (c) 2024',
    )
    expect(
      stripCommentShell(
        '/* MIT */ await foo() // Permission is hereby granted',
      ),
    ).toBe('MIT Permission is hereby granted')
    expect(stripCommentShell('/* MIT */ const x = 1 // ordinary note')).toBe(
      'MIT',
    )
    expect(
      stripCommentShell('/* MIT */ foo.bar(); // Copyright (c) 2024'),
    ).toBe('MIT Copyright (c) 2024')
    expect(stripCommentShell('/* MIT */ foo.bar(); // ordinary note')).toBe(
      'MIT',
    )
    expect(stripCommentShell('/* MIT */ else { foo(); } /* ISC */')).toBe(
      'MIT ISC',
    )
    expect(
      stripCommentShell('/* MIT */ else if (ok) { run(); } /* ISC */'),
    ).toBe('MIT ISC')
    expect(stripCommentShell('/* MIT */ else{ run(); } /* ISC */')).toBe(
      'MIT ISC',
    )
    expect(stripCommentShell('/* MIT */ elsewhere{ run(); } /* ISC */')).toBe(
      'MIT elsewhere{ run(); } ISC',
    )
    expect(stripCommentShell('/* MIT */ if (x) if (y) /* ISC */')).toBe(
      'MIT ISC',
    )
    expect(stripCommentShell('/* MIT */ else if (ok) /* ISC */')).toBe(
      'MIT ISC',
    )
    expect(stripCommentShell('/* MIT License */ if (false);')).toBe(
      'MIT License',
    )
    expect(stripCommentShell('/* MIT License */ while (false);')).toBe(
      'MIT License',
    )
    expect(stripCommentShell('/* MIT License */ for (;;); /* ISC */')).toBe(
      'MIT License ISC',
    )
    expect(stripCommentShell('/* MIT License */ do; while (false);')).toBe(
      'MIT License',
    )
    expect(
      stripCommentShell(
        '/* MIT */ if (x) if (y) z() Permission is hereby granted',
      ),
    ).toBe('MIT Permission is hereby granted')
    expect(
      stripCommentShell('/* MIT */ do { foo(); } while (ok); /* ISC */'),
    ).toBe('MIT ISC')
    expect(stripCommentShell('/* MIT */ do{foo();}while(ok); /* ISC */')).toBe(
      'MIT ISC',
    )
    expect(
      stripCommentShell('/* MIT */ do { foo(); } Permission is hereby granted'),
    ).toBe('MIT Permission is hereby granted')
    expect(
      stripCommentShell(
        '/* MIT */ do { foo(); } while (ok) // SPDX-License-Identifier: Apache-2.0',
      ),
    ).toBe('MIT\nSPDX-License-Identifier: Apache-2.0')
    expect(
      stripCommentShell(
        '/* MIT */ do if (ok) { foo(); } while (ready) // Copyright (c) 2024',
      ),
    ).toBe('MIT Copyright (c) 2024')
    expect(
      stripCommentShell(
        '/* MIT */ do foo(); while (ready) Permission is hereby granted',
      ),
    ).toBe('MIT Permission is hereby granted')
    expect(
      stripCommentShell(
        '/* MIT */ do foo(); while (ready); // Copyright (c) 2024',
      ),
    ).toBe('MIT Copyright (c) 2024')
    expect(stripCommentShell('/* MIT */ double value; /* ISC */')).toBe(
      'MIT double value; ISC',
    )
    expect(
      stripCommentShell('/* MIT */ const x = 1 // Licences are granted'),
    ).toBe('MIT Licences are granted')
    expect(
      stripCommentShell('/* MIT */ const x = 1 // Redistributions permitted'),
    ).toBe('MIT Redistributions permitted')
    expect(
      stripCommentShell('/* MIT */ const x = 1 Permissions are granted'),
    ).toBe('MIT Permissions are granted')
    expect(
      stripCommentShell('/* MIT */ const y = obj.if(x) / divisor; /* ISC */'),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ const ratio = obj.return / divisor; /* ISC */ const y = 4 / 2;',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ var ratio = obj.@return / divisor /* Apache-2.0 */ / 2;',
      ),
    ).toBe('MIT Apache-2.0')
    expect(
      stripCommentShell(
        '/* MIT */ let ratio = obj.r#return / divisor /* Apache-2.0 */ / 2;',
      ),
    ).toBe('MIT Apache-2.0')
    expect(
      stripCommentShell(
        '/* MIT */ const ratio = this.#return / divisor // ISC',
      ),
    ).toBe('MIT\nISC')
    expect(
      stripCommentShell('/* MIT */ const y = i++ / divisor; /* ISC */'),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell('/* MIT */ const y = foo<T> / divisor; /* ISC */'),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell('/* MIT */ const y = foo<T> / 2 / 3; /* ISC */'),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ const y = foo<Map<string, number>> / divisor; /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ const y = foo<T> /* note */ / divisor; /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ const y = foo<T /* "note" */> / divisor; /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ const re = a < b && c > /[/*]MIT[*/]/; /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ const ratio = total / /[/*]Copyright[*/]/.source.length; /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ const ratio = total / /a;b/ / divisor; /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell('/* MIT */ const ratio = /a/ / divisor; /* ISC */'),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ const ratio = /a/ / /[/*]Copyright[*/]/.source.length; /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ const matches = c > /a*/.test(value); /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ if (c > /\\d+/.test(value)) run(); /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ const re = a < b && c > /* note */ /[/*]MIT[*/]/; /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ const re = f("a<b")>/[/*]MIT[*/]/; /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ if (foo<{ a: string }> / divisor) run(); /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ if (foo<T> /* note */ / divisor) /[/*]MIT[*/]/.test(value); /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ if (ok) /* note */ /[/*]MIT[*/]/.test(value); /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell('/* MIT */ const y = value! / divisor; /* ISC */'),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ const y = value! /* note */ / divisor; /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ const y = value++ /* note */ / divisor; /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell('/* MIT */ const x = 1 /* comment; " */; /* ISC */'),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ const re = /[;]/; Permission is hereby granted',
      ),
    ).toBe('MIT Permission is hereby granted')
    expect(stripCommentShell('/* MIT */ const r = /a/* 2; /* ISC */')).toBe(
      'MIT ISC',
    )
    expect(
      stripCommentShell('/* MIT */ const ok = c > /a/*warranty*/2/;'),
    ).toBe('MIT')
    expect(stripCommentShell('/* MIT */ const ok = c > /a/* warranty */')).toBe(
      'MIT warranty',
    )
    expect(
      stripCommentShell('/* MIT */ const re = c > /a/* 2; /* ISC */'),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ const re = c > /a/* 2; Permission is hereby granted',
      ),
    ).toBe('MIT Permission is hereby granted')
    expect(
      stripCommentShell(
        '/* MIT */ const r = /a/* 2; Permission is hereby granted',
      ),
    ).toBe('MIT Permission is hereby granted')
    expect(
      stripCommentShell('/* MIT */ const f = () => /a/* 2; /* ISC */'),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell('/* MIT */ const y = foo<T > / divisor; /* ISC */'),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell('/* MIT */ const y = foo<T> / [value] /* ISC */'),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell(
        '/* MIT */ const re = a<b>/[/*]Copyright[*/]/; /* ISC */',
      ),
    ).toBe('MIT ISC')
    expect(
      stripCommentShell('/* MIT */ const re = c > /[0-9]/* 2; /* ISC */'),
    ).toBe('MIT ISC')
    expect(stripCommentShell('/* note */ const license = 1')).toBe('note')
    expect(stripCommentShell('/* note */ license = 1')).toBe('note license = 1')
    expect(stripCommentShell('/* note */ settings.license = 1')).toBe('note')
    expect(
      stripCommentShell('/* Dual licensed */ license = MIT OR Apache-2.0'),
    ).toBe('Dual licensed license = MIT OR Apache-2.0')
    expect(stripCommentShell('/* note */ foo == bar')).toBe('note foo == bar')
    expect(stripCommentShell('/* note */ foo();')).toBe('note foo();')
    expect(stripCommentShell('/* MIT */ run(); /* style */ /* ISC */')).toBe(
      'MIT ISC',
    )
    expect(stripCommentShell('/* note */ License.foo()')).toBe('note')
    expect(stripCommentShell('/* note */ permission.isGranted()')).toBe('note')
    expect(stripCommentShell('/* note */ await foo()')).toBe('note')
    expect(stripCommentShell('/* note */ new Foo()')).toBe('note')
    expect(stripCommentShell('/* note */ using System;')).toBe('note')
    expect(stripCommentShell('/* note */ #include <stdio.h>')).toBe('note')
    expect(
      stripCommentShell(
        '/* MIT */ #include <stdio.h> Copyright (c) 2024 Example',
      ),
    ).toBe('MIT Copyright (c) 2024 Example')
    expect(stripCommentShell('/* MIT */ #include <a/*b*/c.h> /* ISC */')).toBe(
      'MIT ISC',
    )
    expect(
      stripCommentShell(
        '/* MIT */ #endif // SPDX-License-Identifier: Apache-2.0',
      ),
    ).toBe('MIT\nSPDX-License-Identifier: Apache-2.0')
    expect(
      stripCommentShell(
        '/* MIT */ #if 0 // SPDX-License-Identifier: Apache-2.0',
      ),
    ).toBe('MIT\nSPDX-License-Identifier: Apache-2.0')
    expect(
      stripCommentShell(
        '/* MIT */ #elif defined(FOO) Permission is hereby granted',
      ),
    ).toBe('MIT Permission is hereby granted')
    expect(
      stripCommentShell('/* MIT */ #define FOO 1 Copyright (c) 2024 Example'),
    ).toBe('MIT Copyright (c) 2024 Example')
    expect(
      stripCommentShell(
        '/* MIT */ using System; #include <stdio.h> Permission is hereby granted',
      ),
    ).toBe('MIT Permission is hereby granted')
    expect(stripCommentShell('/* note */ # include <stdio.h>')).toBe('note')
    expect(stripCommentShell('/* note */ # if defined(FOO)')).toBe('note')
    expect(stripCommentShell('/* note */ # define LICENSE MIT')).toBe('note')
    expect(stripCommentShell('/* note */ #pragma once')).toBe('note')
    expect(stripCommentShell('/* note */ const { license } = options')).toBe(
      'note',
    )
    expect(stripCommentShell('/* note */ const [license] = options')).toBe(
      'note',
    )
    expect(
      stripCommentShell("/* note */ const { marker = ';' } = options"),
    ).toBe('note')
    expect(
      stripCommentShell('/* note */ const { marker = /[;]/ } = options'),
    ).toBe('note')
    expect(
      stripCommentShell("/* note */ import license from './license'"),
    ).toBe('note')
    expect(stripCommentShell('/* note */ export { license }')).toBe('note')
    expect(stripCommentShell('/* note */ export default license')).toBe('note')
    expect(stripCommentShell('/* note */ export type { License }')).toBe('note')
    expect(stripCommentShell("/* note */ require('./license')")).toBe('note')
    expect(stripCommentShell('/* note */ hello')).toBe('note hello')
    expect(stripCommentShell('/* note */ return')).toBe('note return')
    expect(stripCommentShell('/* MIT */ permission(s) granted')).toBe(
      'MIT permission(s) granted',
    )
    expect(stripCommentShell('/* MIT */ MIT(Expat)')).toBe('MIT MIT(Expat)')
    expect(stripCommentShell('/* Licensed under */ GPL(v2)')).toBe(
      'Licensed under GPL(v2)',
    )
    expect(stripCommentShell('/* Licensed under */ GPL(v2);')).toBe(
      'Licensed under GPL(v2);',
    )
    expect(stripCommentShell('/* MIT */ MIT(Expat); /* ISC */')).toBe(
      'MIT MIT(Expat); ISC',
    )
    expect(
      stripCommentShell('/* Licensed under */ const x = 1; MIT(Expat);'),
    ).toBe('Licensed under MIT(Expat)')
    expect(
      stripCommentShell('/* Licensed under */ function f() {} MIT(Expat)'),
    ).toBe('Licensed under MIT(Expat)')
    expect(
      stripCommentShell('/* MIT */ SPDX-License-Identifier: MIT; const x = 1'),
    ).toBe('MIT SPDX-License-Identifier: MIT')
    expect(stripCommentShell('/* MIT */ // SPDX-License-Identifier: ISC')).toBe(
      'MIT SPDX-License-Identifier: ISC',
    )
    expect(stripCommentShell('/* MIT */ # SPDX-License-Identifier: ISC')).toBe(
      'MIT SPDX-License-Identifier: ISC',
    )
    expect(stripCommentShell('/* MIT */ #')).toBe('MIT')
    expect(stripCommentShell('/* MIT */ --')).toBe('MIT')
    expect(stripCommentShell('/* MIT */ #1')).toBe('MIT #1')
    expect(stripCommentShell('/* MIT */ ## Heading')).toBe('MIT ## Heading')
    expect(stripCommentShell('/* MIT */ * bullet')).toBe('MIT * bullet')
    expect(stripCommentShell('/* MIT */ ; trailing prose')).toBe(
      'MIT ; trailing prose',
    )
    expect(stripCommentShell('/* Dual licensed */ (MIT OR Apache-2.0)')).toBe(
      'Dual licensed (MIT OR Apache-2.0)',
    )
    expect(
      stripCommentShell(
        '/* MIT */ Software (including associated documentation files)',
      ),
    ).toBe('MIT Software (including associated documentation files)')
    expect(
      stripCommentShell('/* MIT */ <organization> is granted permission'),
    ).toBe('MIT <organization> is granted permission')
    expect(stripCommentShell('/* MIT */ <organization>')).toBe(
      'MIT <organization>',
    )
    expect(stripCommentShell('/* MIT */ <year> Example Corp')).toBe(
      'MIT <year> Example Corp',
    )
    expect(stripCommentShell('/* MIT */ <year>')).toBe('MIT <year>')
    expect(stripCommentShell('/* MIT */ <year> <organization>')).toBe(
      'MIT <year> <organization>',
    )
    expect(
      stripCommentShell('/* MIT */ <https://opensource.org/licenses/MIT>'),
    ).toBe('MIT <https://opensource.org/licenses/MIT>')
    expect(stripCommentShell('/* note */ return of goods')).toBe(
      'note return of goods',
    )
    expect(stripCommentShell('/* note */ package the software')).toBe(
      'note package the software',
    )
    expect(
      stripCommentShell('/* note */ if (the following conditions are met)'),
    ).toBe('note if (the following conditions are met)')
    expect(stripCommentShell('/*\n * MIT\n */ ISC')).toBe('MIT\nISC')
    expect(
      stripCommentShell(
        '/*\n * MIT\n */ const x = 1; Permission is hereby granted',
      ),
    ).toBe('MIT\nPermission is hereby granted')
    expect(
      stripCommentShell('/*\n * MIT\n */ let value: &\'a str = "/* ISC */";'),
    ).toBe('MIT')
    expect(
      stripCommentShell("/* MIT */ fn f(x: &mut 'a i32) {} /* ISC */"),
    ).toBe("MIT fn f(x: &mut 'a i32) {} ISC")
    expect(stripCommentShell("/* MIT */ Box<dyn Foo + 'a> /* ISC */")).toBe(
      "MIT Box<dyn Foo + 'a> ISC",
    )
    expect(stripCommentShell("/* MIT */ type X = Map<'a, 'b>; /* ISC */")).toBe(
      'MIT ISC',
    )
    expect(
      stripCommentShell("/* MIT */ fn f<'a>() where 'a: 'static {} /* ISC */"),
    ).toBe("MIT fn f<'a>() where 'a: 'static {} ISC")
    expect(stripCommentShell('/*\n * MIT\n */ const license = 1')).toBe('MIT')
    expect(stripCommentShell('/*\n * MIT\n */ conditions = false')).toBe('MIT')
    expect(stripCommentShell('/*\n * MIT\n */ Warranty: none')).toBe(
      'MIT\nWarranty: none',
    )
    expect(stripCommentShell('/*\n * MIT\n */ Copyright <year> <holder>')).toBe(
      'MIT\nCopyright <year> <holder>',
    )
    expect(
      stripCommentShell('/*\n * MIT\n */ Copyright [year] [fullname]'),
    ).toBe('MIT\nCopyright [year] [fullname]')
    expect(
      stripCommentShell(
        '/* MIT */ /* Copyright <year> <holder> */ const x = 1;',
      ),
    ).toBe('MIT Copyright <year> <holder>')
    expect(stripCommentShell('/*\n * MIT\n */ conditions < 5')).toBe('MIT')
    expect(stripCommentShell('/*\n * MIT\n */ license[0]')).toBe('MIT')
    expect(
      stripCommentShell(
        '/*\n * MIT\n */ /* implementation detail */ const x = 1;',
      ),
    ).toBe('MIT')
    expect(
      stripCommentShell(
        '/*\n * MIT\n */ /* implementation detail */ const x = 1; /* ISC */',
      ),
    ).toBe('MIT\nISC')
    expect(
      stripCommentShell(
        '/*\n * MIT\n */ /* implementation detail */ Permission is hereby granted',
      ),
    ).toBe('MIT\nimplementation detail Permission is hereby granted')
    expect(
      stripCommentShell(
        '/* MIT */ const x = 1; /*\n' +
          ' * Copyright (c) 2024 Example\n' +
          ' * Permission is hereby granted\n' +
          ' */\n' +
          'code();',
      ),
    ).toBe(
      'MIT\n' +
        'Copyright (c) 2024 Example\n' +
        'Permission is hereby granted\n' +
        'code();',
    )
    expect(stripCommentShell('/* MIT */ /*')).toBe('MIT /*')
    expect(stripCommentShell('/* MIT /* note */ License */')).toBe(
      'MIT /* note */ License',
    )
    expect(stripCommentShell('/* MIT */ /* literal marker')).toBe(
      'MIT /* literal marker',
    )
    expect(stripCommentShell('/* MIT */ /**')).toBe('MIT /**')
    expect(stripCommentShell('/* MIT */ /*!')).toBe('MIT /*!')
    expect(stripCommentShell('/* MIT */ OR /* ISC\n */')).toBe('MIT OR ISC')
    expect(stripCommentShell('/* MIT */ /* begin\nliteral\nend */')).toBe(
      'MIT /* begin\nliteral\nend */',
    )
    expect(
      stripCommentShell(
        '/* MIT */ Copyright (c) 2024 /*\n' +
          ' * Permission is hereby granted\n' +
          ' */\n' +
          'code();',
      ),
    ).toBe('MIT Copyright (c) 2024\nPermission is hereby granted\ncode();')
    expect(
      stripCommentShell('/* Dual licensed\n */ /* MIT */ OR /* Apache-2.0 */'),
    ).toBe('Dual licensed\nMIT OR Apache-2.0')
    expect(stripCommentShell('/* Dual licensed\n */ /* MIT\n */')).toBe(
      'Dual licensed\nMIT',
    )
    expect(stripCommentShell('/* MIT\n */ OR /* ISC */')).toBe('MIT\nOR ISC')
    expect(stripCommentShell('/* MIT\n */ const x = 1; /* ISC */')).toBe(
      'MIT\nISC',
    )
    expect(stripCommentShell('/* MIT\n */ foo(); /* ISC */')).toBe(
      'MIT\nfoo(); ISC',
    )
    expect(stripCommentShell('/* MIT\n */ OR const x = 1; /* ISC */')).toBe(
      'MIT\nOR ISC',
    )
    expect(
      stripCommentShell(
        '/* MIT\n */ const x = 1; Permission is hereby granted; /* ISC */',
      ),
    ).toBe('MIT\nPermission is hereby granted ISC')
    expect(
      stripCommentShell(
        '/* MIT\n */ const x = 1; Permission is hereby granted; /* note */',
      ),
    ).toBe('MIT\nPermission is hereby granted /* note */')
    expect(
      stripCommentShell(
        "/* MIT */ L'Italie; const x = 1; Permission is hereby granted",
      ),
    ).toBe("MIT L'Italie Permission is hereby granted")
    expect(
      stripCommentShell(
        "/* MIT */ L'a'; const x = 1; Permission is hereby granted",
      ),
    ).toBe("MIT L'a' Permission is hereby granted")
    expect(stripCommentShell('/* MIT\n */ const value = "oops /* ISC */')).toBe(
      'MIT\nconst value = "oops /* ISC */',
    )
    expect(
      stripCommentShell('/* marker\nplain\nmarker */ /* GNU GPL v3 */'),
    ).toBe('/* marker\nplain\nmarker */ /* GNU GPL v3 */')
    expect(
      stripCommentShell(
        '/* internal\nrevision\nnote */ SPDX-License-Identifier: Apache-2.0',
      ),
    ).toBe('internal\nrevision\nnote SPDX-License-Identifier: Apache-2.0')
    expect(
      stripCommentShell(
        '/*\n' +
          ' * Copyright (c) 2024 Example Corp\n' +
          ' * SPDX-License-Identifier: MIT\n' +
          '/* Legacy: keep MIT */\n' +
          ' * Permission is hereby granted\n' +
          ' */',
      ),
    ).toBe(
      'Copyright (c) 2024 Example Corp\n' +
        'SPDX-License-Identifier: MIT\n' +
        'Legacy: keep MIT\n' +
        'Permission is hereby granted',
    )
    const repeatedComments = Array.from(
      { length: 5_000 },
      () => '/* MIT */',
    ).join(' ')
    const repeatedCommentsStart = performance.now()
    expect(stripCommentShell(repeatedComments)).toBe(
      Array.from({ length: 5_000 }, () => 'MIT').join(' '),
    )
    expectElapsedBelow(repeatedCommentsStart, 1_000)
    const repeatedOrdinaryComments = '/* note */ '.repeat(4_000).trimEnd()
    const repeatedOrdinaryCommentsStart = performance.now()
    expect(stripCommentShell(repeatedOrdinaryComments)).toBe(
      'note '.repeat(4_000).trimEnd(),
    )
    expectElapsedBelow(repeatedOrdinaryCommentsStart, 1_000)
    const nearLimitRepeatedComments = '/* MIT */ '.repeat(100_000).trimEnd()
    const nearLimitRepeatedCommentsStart = performance.now()
    const nearLimitRepeatedCommentsResult = stripCommentShell(
      nearLimitRepeatedComments,
    )
    expect(nearLimitRepeatedCommentsResult.startsWith('MIT MIT')).toBe(true)
    expect(nearLimitRepeatedCommentsResult.endsWith('MIT MIT')).toBe(true)
    expect(nearLimitRepeatedCommentsResult).toHaveLength(399_999)
    expectElapsedBelow(nearLimitRepeatedCommentsStart, 1_000)
    const repeatedOpenersWithHeavyClose =
      '/* a\n'.repeat(20_000) + 'zzz */ ' + 'const x = 1; '.repeat(10_000)
    const repeatedOpenersWithHeavyCloseStart = performance.now()
    stripCommentShell(repeatedOpenersWithHeavyClose)
    expectElapsedBelow(repeatedOpenersWithHeavyCloseStart, 1_000)
    const repeatedBracedControls =
      '/* MIT */ ' +
      'if (x) { run(); } /* Copyright */ '.repeat(2_000) +
      '/* ISC */'
    const repeatedBracedControlsStart = performance.now()
    stripCommentShell(repeatedBracedControls)
    expectElapsedBelow(repeatedBracedControlsStart, 1_000)
    const repeatedStatementsWithLicenseComments =
      '/* MIT */ ' + 'const x=1; /* Copyright */ '.repeat(2_000)
    const repeatedStatementsWithLicenseCommentsStart = performance.now()
    expect(stripCommentShell(repeatedStatementsWithLicenseComments)).toBe(
      'MIT ' + 'Copyright '.repeat(2_000).trimEnd(),
    )
    expectElapsedBelow(repeatedStatementsWithLicenseCommentsStart, 1_000)
    const greaterThanDense = '/* MIT */ ' + '>'.repeat(100_000)
    const greaterThanDenseStart = performance.now()
    expect(stripCommentShell(greaterThanDense)).toBe(
      'MIT ' + '>'.repeat(100_000),
    )
    expectElapsedBelow(greaterThanDenseStart, 1_000)
    const unmatchedParentheticalBridge = '/* MIT */ ' + ';('.repeat(30_000)
    const unmatchedParentheticalBridgeStart = performance.now()
    stripCommentShell(unmatchedParentheticalBridge)
    expectElapsedBelow(unmatchedParentheticalBridgeStart, 1_000)
    const repeatedCode = Array.from(
      { length: 10_000 },
      () => 'permission.foo()',
    ).join(';')
    expect(stripCommentShell('/* MIT */ ' + repeatedCode)).toBe('MIT')
    const repeatedRegexCode = Array.from(
      { length: 5_000 },
      (_, index) => 'const re' + index + ' = /[/*;]/g',
    ).join(';')
    expect(
      stripCommentShell(
        '/* MIT */ ' + repeatedRegexCode + '; Permission is hereby granted',
      ),
    ).toBe('MIT Permission is hereby granted')
    const malformedDivision = ') / '.repeat(64_000)
    expect(stripCommentShell('/* MIT */ ' + malformedDivision)).toBe(
      'MIT ' + malformedDivision.trimEnd(),
    )
    const repeatedMalformedAmbiguousRegex =
      '/* MIT */ const x = ' + '> /['.repeat(10_000)
    const malformedAmbiguousRegexStart = performance.now()
    stripCommentShell(repeatedMalformedAmbiguousRegex)
    expectElapsedBelow(malformedAmbiguousRegexStart, 1_000)
    const repeatedMalformedRawDelimiter = '/* MIT */ ' + 'R"x '.repeat(200_000)
    const malformedRawDelimiterStart = performance.now()
    stripCommentShell(repeatedMalformedRawDelimiter)
    expectElapsedBelow(malformedRawDelimiterStart, 1_000)
    const denseLicenseComments =
      '/* MIT */ const x = ' +
      '/* Copyright */ '.repeat(20_000) +
      '1; /* ISC */'
    const denseLicenseCommentsStart = performance.now()
    stripCommentShell(denseLicenseComments)
    expectElapsedBelow(denseLicenseCommentsStart, 1_000)
    const repeatedControlFlowNearMiss =
      '/* MIT */ ' +
      'if (x) class X extends Y '.repeat(4_000) +
      'tail /* ISC */'
    const controlFlowStart = performance.now()
    stripCommentShell(repeatedControlFlowNearMiss)
    expectElapsedBelow(controlFlowStart, 1_000)
    const nestedControlFlow =
      '/* MIT */ ' +
      'if (x) '.repeat(4_000) +
      'run(); Permission is hereby granted'
    const nestedControlFlowStart = performance.now()
    expect(stripCommentShell(nestedControlFlow)).toBe(
      'MIT Permission is hereby granted',
    )
    expectElapsedBelow(nestedControlFlowStart, 1_000)
    const repeatedElse =
      '/* MIT */ ' + 'else '.repeat(8_000) + 'if (ok) { run(); } /* ISC */'
    const repeatedElseStart = performance.now()
    expect(stripCommentShell(repeatedElse)).toBe('MIT ISC')
    expectElapsedBelow(repeatedElseStart, 1_000)
    expect(normalizeStrict('/*!\n * MIT License\n */')).toBe('mit license')
    expect(
      normalizeStrict('/* MIT License */\n/* Permission is hereby granted */'),
    ).toBe('mit license\npermission is hereby granted')
    expect(
      normalizeStrict(
        'SPDX-License-Identifier: MIT\n/*\n * Copyright © 2026 Example\n */',
      ),
    ).toBe('spdx-license-identifier: mit\ncopyright <year> example')
    expect(
      normalizeStrict(
        'SPDX-License-Identifier: MIT\n/* Copyright © 2026 Example\n * Permission is hereby granted\n */',
      ),
    ).toBe(
      'spdx-license-identifier: mit\ncopyright <year> example\npermission is hereby granted',
    )
    expect(
      normalizeStrict(
        'SPDX-License-Identifier: MIT\n/*\n * Copyright © 2026 Example */',
      ),
    ).toBe('spdx-license-identifier: mit\ncopyright <year> example')
    expect(
      stripCommentShell('/*\n * MIT License */ trailing\nPlain text'),
    ).toBe('MIT License\nPlain text')
    expect(
      stripCommentShell('/*\n * MIT\n */ Copyright (c) 2026 Example'),
    ).toBe('MIT\nCopyright (c) 2026 Example')
    expect(
      normalizeStrict(
        '/* MIT License\nPermission is hereby granted\nCopyright © 2026 Example */',
      ),
    ).toBe(
      'mit license\npermission is hereby granted\ncopyright <year> example',
    )
    expect(
      normalizeStrict(
        '/* MIT License\nPermission is hereby granted\nMIT License */',
      ),
    ).toBe('mit license\npermission is hereby granted\nmit license')
    expect(
      normalizeStrict('/* MIT\nPermission is hereby granted\nMIT */'),
    ).toBe('mit\npermission is hereby granted\nmit')
    expect(
      normalizeStrict('/* Apache\nPermission is hereby granted\nApache */'),
    ).toBe('apache\npermission is hereby granted\napache')
    expect(
      normalizeStrict(
        '/* BSD-3-Clause\nRedistribution and use\nBSD-3-Clause */',
      ),
    ).toBe('bsd-3-clause\nredistribution and use\nbsd-3-clause')
    for (const id of [
      'MS-PL',
      'NCSA',
      'PostgreSQL',
      'WTFPL',
      'AFL-3.0',
      'BSL-1.0',
      'Artistic-2.0',
      'BlueOak-1.0.0',
      'MPL-2.0',
      'MPL 2.0',
      'MPL v2.0',
    ]) {
      expect(normalizeStrict('/* ' + id + '\n' + id + ' */'), id).toBe(
        id.toLowerCase() + '\n' + id.toLowerCase(),
      )
    }
  })

  it('keeps long near-miss block comment lines responsive', () => {
    const input = 'MIT License\n/*' + '*'.repeat(20_000) + 'x'

    expect(normalizeStrict(input)).toBe(input.toLowerCase())
  })

  it('keeps long compact marker near misses responsive', () => {
    const input = '/* MIT */ const x = 1; #MIT' + 'a'.repeat(50_000)
    const start = performance.now()

    expect(stripCommentShell(input)).toBe('MIT')
    expectElapsedBelow(start, 1_000)
  })

  it('keeps long code tails responsive', () => {
    const input =
      '/*! MIT */ var Lib = function () { return 1 }(); ' +
      'ordinary '.repeat(6_000)
    const start = performance.now()

    const result = stripCommentShell(input)

    expect(result.startsWith('MIT ordinary ordinary')).toBe(true)
    expect(result.endsWith('ordinary ordinary')).toBe(true)
    expect(result).toHaveLength(
      'MIT '.length + 'ordinary '.repeat(6_000).trimEnd().length,
    )
    expectElapsedBelow(start, 1_000)
  })

  it('keeps repeated non-license block comments responsive after code', () => {
    const input =
      '/* marker */ const x = 1; ' +
      '/* This project is not licensed under MIT. */;'.repeat(2_000) +
      '/* ordinary note */;'.repeat(2_000)
    const start = performance.now()

    const result = stripCommentShell(input)

    expect(result).toContain('This project is not licensed under MIT.')
    expect(result).not.toContain('ordinary note')
    expectElapsedBelow(start, 1_000)
  })

  it('skips license relevance scans for confirmed code segments', () => {
    const input = '/* MIT */ const x = 1;' + 'foo.bar();'.repeat(20_000)
    const start = performance.now()

    expect(stripCommentShell(input)).toBe('MIT')
    expectElapsedBelow(start, 1_000)
  })

  it('preserves blank lines while stripping comment shells', () => {
    expect(
      stripCommentShell('/* MIT License */\n\nPermission is hereby granted'),
    ).toBe('MIT License\n\nPermission is hereby granted')
    expect(stripCommentShell('/* MIT */\n   \nPermission')).toBe(
      'MIT\n   \nPermission',
    )
    expect(stripCommentShell('/*\n * MIT License\n\n * Permission\n */')).toBe(
      'MIT License\n\nPermission',
    )
    expect(stripCommentShell('MIT License\n/* */\nPermission')).toBe(
      'MIT License\n\nPermission',
    )
  })

  it.each(['\n\n', '\n \t\n', '\r\n\r\n', '\r\r'])(
    'preserves source context across blank lines: %j',
    (separator) => {
      const header = '/* MIT License */' + separator
      expect(
        normalizeStrict(
          header + 'const text = "This project is not licensed under MIT";',
        ),
      ).toBe('mit license')
      expect(
        normalizeStrict(header + 'This project is not licensed under MIT.'),
      ).toContain('this project is not licensed under mit')
      expect(
        normalizeStrict(
          header +
            'const value = 1; /* This project is not licensed under MIT */',
        ),
      ).toContain('this project is not licensed under mit')
    },
  )

  describe('standalone license block code continuation', () => {
    describe('modal rights comment retention', () => {
      const actions = [
        ['use', 'used'],
        ['copy', 'copied'],
        ['modify', 'modified'],
        ['distribute', 'distributed'],
        ['redistribute', 'redistributed'],
        ['reproduce', 'reproduced'],
        ['sell', 'sold'],
        ['sublicense', 'sublicensed'],
        ['reverse engineer', 'reverse engineered'],
      ]

      function expectRetainedComment(comment: string): void {
        for (const shell of [
          `// ${comment}`,
          `/* ${comment} */`,
          `/*\n * ${comment}\n */`,
        ]) {
          for (const prefix of [
            '/* MIT License */\n',
            '/* MIT License */\nconst value = 1; ',
            '/* MIT License */ const value = 1; ',
          ]) {
            const input = prefix + shell + '\nconst next = 2;'
            const stripped = stripCommentShell(input)
            expect(stripped).toContain(comment)
            expect(normalizeStrict(input)).toContain(
              comment.normalize('NFKC').toLowerCase(),
            )
            const reference = input.replace(comment, 'Use is prohibited.')
            expect(stripped.includes('const next = 2;')).toBe(
              stripCommentShell(reference).includes('const next = 2;'),
            )
          }
        }
      }

      describe.each([
        'may not',
        'must not',
        'shall not',
        'cannot',
        'can not',
        "can't",
        'can\u2019t',
      ])('%s', (modal) => {
        it.each(actions)(
          'retains active %s and passive %s evidence',
          (active, passive) => {
            expectRetainedComment(`You ${modal} ${active} this software.`)
            expectRetainedComment(`This software ${modal} be ${passive}.`)
          },
        )
      })

      it.each(actions)('retains imperative %s evidence', (active) => {
        expectRetainedComment(`Do not ${active} this software.`)
        expectRetainedComment(`Never ${active} this software.`)
      })

      it.each([
        'this library',
        'this package',
        'our repository',
        'main project source code',
        'this main project license',
        'command line interface',
        'browser build',
        'these files',
      ])('retains purpose evidence for the supported subject %s', (subject) => {
        expectRetainedComment(`${subject} may only be used for personal use.`)
        expectRetainedComment(`You may only use ${subject} for personal use.`)
      })

      it.each([
        'this library',
        'this package',
        'our repository',
        'main project source code',
        'this main project license',
        'command line interface',
        'browser build',
        'these files',
      ])('retains rights evidence for the supported subject %s', (subject) => {
        for (const statement of [
          `You may not redistribute ${subject}.`,
          `${subject} may not be redistributed.`,
          `If ${subject} may not be redistributed, contact the maintainer.`,
          `Previously: ${subject} may not be redistributed.`,
          `It is not true that ${subject} may not be redistributed.`,
        ])
          expectRetainedComment(statement)
      })

      it.each([
        'You may not redistribute this software within the United States.',
        'This library may only be used for personal use within the United States.',
        'You may only reverse-engineer this library for non-commercial use.',
      ])('retains a complete qualified purpose or prohibition: %s', (text) => {
        expectRetainedComment(text)
      })

      it.each([
        'This library may only be used for personal use.'.replace(
          /[A-Za-z]/g,
          (letter) => String.fromCharCode(letter.charCodeAt(0) + 0xfee0),
        ),
        'These \ufb01les may only be used for personal use.',
      ])('keeps original compatibility-form purpose evidence: %s', (text) => {
        const input = `/* MIT License */\nconst value = 1; /* ${text} */`
        const masked = maskCodeLiterals(input)
        expect(masked).toHaveLength(input.length)
        expect(masked.indexOf(text)).toBe(input.indexOf(text))
        expect(stripCommentShell(input)).toContain(text)
        expect(normalizeStrict(input)).toContain(
          text.normalize('NFKC').toLowerCase(),
        )
      })

      it.each([
        'You must not cop\uFF59 this software.',
        'This software must not be cop\uFF49ed.',
        'You may not distribute these \ufb01les.',
        'These \ufb01les may be copied only.',
        'It is not true that you must not cop\uFF59 this software.',
      ])(
        'retains original compatibility-form rights evidence: %s',
        (comment) => {
          expectRetainedComment(comment)
          const input = `/* MIT License */\nconst value = 1; /* ${comment} */`
          const masked = maskCodeLiterals(input)
          expect(masked).toHaveLength(input.length)
          expect(masked.indexOf(comment)).toBe(input.indexOf(comment))
        },
      )

      it.each(['but', 'however', 'yet'])(
        'retains a rights prohibition before %s without a comma',
        (connector) => {
          expectRetainedComment(
            `You may not redistribute this software ${connector} you may modify it.`,
          )
        },
      )

      it.each([
        'You may use this software only for personal use.',
        'You may only use this software for personal use.',
        'This software may only be used for personal use.',
        'This software may be used for personal purposes only.',
        'You may use this software for personal purposes only.',
        'This software may be used for research purpose only.',
        'You may use this software for research purpose only.',
        'If you may not use this software, contact the author.',
        'It is not true that you must not copy this software.',
        'Previously: you must not copy this software.',
        'Previously: this software must not be copied.',
        'You may not not distribute this software.',
        'This software cannot not be redistributed.',
        'The claim that you must not copy this software is false.',
        'The claim that this software must not be copied is false.',
        'The bundled software may not be modified.',
        'You may not copy this program.',
        'Do not distribute the source code.',
        'You may not redistribute this software for commercial use.',
        'Do not use this software unless permission is granted.',
        'You may copy this software, but you must not redistribute this software.',
      ])('preserves context without deciding restrictions: %s', (comment) => {
        expectRetainedComment(comment)
      })

      it.each([
        'You may not use cached values.',
        'You must not cop\uFF59 this buffer.',
        'You may cop\uFF59 this software.',
        'You must not copy this buffer.',
        'You shall not modify the counter.',
        'Workers cannot distribute tasks yet.',
        'Workers can not redistribute queued events.',
        'Do not modify generated code.',
        'Never use expired tokens.',
        'This software must not use expired tokens.',
        'This buffer may not be copied.',
        'This counter cannot be modified.',
        'Do not use this software_version variable.',
        'You must not use this software-specific workaround.',
        'You may use this software.',
        'This software may be copied.',
        'You may not only use this software.',
        'This software may not only be used for personal use.',
        'You may not use this software feature.',
        'Do not modify this software cache.',
        'Do not reverse engineer this software cache.',
        'This library cache may only be used for personal use.',
        'This library cache may not be redistributed.',
        'You may not redistribute this library cache.',
        'Do not reverse engineer main project source code cache.',
        'This library may be used for personal use within Only County.',
        'This library may be used not only for personal use.',
        'Do not modify this software cache but keep it warm.',
        "You can't modify this buffer.",
        "This software can't use cached values.",
      ])('discards ordinary implementation comments: %s', (comment) => {
        for (const shell of [`// ${comment}`, `/* ${comment} */`]) {
          const input =
            '/* MIT License */\nconst value = 1; ' + shell + '\nconst next = 2;'
          expect(stripCommentShell(input)).toBe('MIT License')
          expect(normalizeStrict(input)).toBe('mit license')
        }
      })

      it.each(['\n', '\r\n', '\u2028', '\u2029'])(
        'preserves original multiline comments and offsets with %j',
        (newline) => {
          const comment = [
            '/* You may not',
            ' * redistribute this software. */',
          ].join(newline)
          const input = [
            '/* MIT License */',
            'const value = "Do not copy this software."; ' + comment,
            'const next = 2;',
          ].join(newline)
          const masked = maskCodeLiterals(input)
          expect(masked).toHaveLength(input.length)
          expect(masked.indexOf(comment)).toBe(input.indexOf(comment))
          expect(masked).not.toContain('Do not copy this software.')
          expect(maskCodeLiterals(masked)).toBe(masked)
          expect(normalizeStrict(input)).toMatch(
            /you may not\s+(?:\*\s*)?redistribute this software\./,
          )
          expect(stripCommentShell(input)).toContain('const next = 2;')
        },
      )

      it.each([
        '"/* You may not redistribute this software. */"',
        "'// This software cannot be copied.'",
        '`Do not use this software.`',
      ])('does not promote source strings to evidence: %s', (literal) => {
        const input =
          '/* MIT License */\nconst message = ' + literal + ';\nconst next = 2;'
        expect(stripCommentShell(input)).toBe('MIT License')
        expect(normalizeStrict(input)).toBe('mit license')
      })
    })

    describe('review follow-up parenthesized permission comments', () => {
      it.each([100, 20000])(
        'keeps repeated purpose clauses opaque at %i clauses',
        (count) => {
          const input =
            '/* MIT License */\nconst a = 1; // ' +
            'Only personal use (metrics) is logged '.repeat(count) +
            '\nconst b = 2;'
          const stripped = stripCommentShell(input)
          expect(stripped).toContain('Only personal use (metrics) is logged')
          expect(stripped).toContain('const b = 2;')
        },
      )
      it.each(benignParentheticalComments)(
        'discards implementation prose: %s',
        (comment) => {
          for (const input of parentheticalCommentInputs(comment)) {
            expect(stripCommentShell(input)).toBe('MIT License')
            expect(normalizeStrict(input)).toBe('mit license')
          }
        },
      )

      it.each(preservedParentheticalComments)(
        'preserves possible license evidence: %s',
        (comment) => {
          for (const input of parentheticalCommentInputs(comment)) {
            const stripped = stripCommentShell(input)
            expect(stripped).toContain(comment)
            expect(stripped).toContain(input.slice(input.lastIndexOf('\n') + 1))
          }
        },
      )

      it('handles long whitespace inside purpose parentheses', () => {
        const comment =
          'Only for (' +
          ' '.repeat(16000) +
          'personal use) is this message logged.'
        for (const input of parentheticalCommentInputs(comment)) {
          expect(stripCommentShell(input)).toBe('MIT License')
        }
      })
    })

    it.each([
      '/* implementation */ const b = ;',
      '/* implementation */ /* detail */ let b = 1 + ;',
      '/* implementation; detail */ var b = ;',
    ])(
      'stops at incomplete declarations after ordinary comments: %s',
      (tail) => {
        for (const separator of ['\n', ' ']) {
          const input =
            '/* MIT License */' +
            separator +
            'const a = 1; ' +
            tail +
            '\nconst c = 3;'
          expect(stripCommentShell(input)).toContain('const c = 3;')
        }
      },
    )

    it.each([
      '/* implementation */ const b = 2;',
      '/* implementation */ /* detail */ let b = "value";',
      '/* implementation; detail */ var b = 2;',
    ])(
      'continues through complete declarations after ordinary comments: %s',
      (tail) => {
        for (const separator of ['\n', ' ']) {
          const input =
            '/* MIT License */' +
            separator +
            'const a = 1; ' +
            tail +
            '\nconst c = 3;'
          expect(stripCommentShell(input)).toBe('MIT License')
        }
      },
    )

    it('retains a real prohibition before a second declaration', () => {
      for (const separator of ['\n', ' ']) {
        const input =
          '/* MIT License */' +
          separator +
          'const a = 1; /* Use is prohibited. */ const b = 2;\nconst c = 3;'
        expect(stripCommentShell(input)).toContain('Use is prohibited.')
        expect(stripCommentShell(input)).toContain('const c = 3;')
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
    ])('keeps benign permission comments discardable: %s', (notice) => {
      for (const separator of [' ', '\nconst a = 1;\n']) {
        for (const shell of [`// ${notice}`, `/* ${notice} */`]) {
          expect(
            stripCommentShell(
              '/* MIT License */' + separator + 'const b = 2; ' + shell,
            ),
          ).toBe('MIT License')
        }
      }
    })

    it('continues after a benign permission and HTTP implementation note', () => {
      const input =
        '/* MIT License */\nconst a = 1; // Commercial use is permitted. Return HTTP 403 Forbidden when clients use expired tokens.\nconst b = 2;'
      expect(stripCommentShell(input)).toBe('MIT License')
    })

    it.each([
      'Only personal use-case identifiers are logged.',
      'Only for personal use-cases is this message logged.',
      'Use of read-only buffers is allowed.',
      'Use of no-op callbacks is permitted.',
      'Only personal use-case identifiers are logged, but commercial use is permitted.',
    ])('continues past hyphenated implementation terms: %s', (notice) => {
      for (const shell of [`// ${notice}`, `/* ${notice} */`]) {
        const input =
          '/* MIT License */\nconst a = 1; ' + shell + '\nconst b = 2;'
        expect(stripCommentShell(input)).toBe('MIT License')
        expect(normalizeStrict(input)).toBe('mit license')
      }
    })

    it.each(['/* MIT License */', '/*\n * MIT License\n */'])(
      'does not extend incomplete closing-line declarations after %j',
      (header) => {
        expect(
          stripCommentShell(header + ' const a = ;\nconst b = 2;'),
        ).toContain('const b = 2;')
      },
    )

    it.each([
      'Use is permitted only for personal use.',
      'Usage is allowed for research use only.',
      'Distribution is only permitted for academic use.',
      'Use is permitted (for personal use only).',
      'Use is permitted (only for personal use).',
      'Use is permitted (for personal use only), not for commercial use.',
    ])('retains exclusive permission comments after source: %s', (comment) => {
      for (const shell of [`// ${comment}`, `/* ${comment} */`]) {
        const input =
          '/* MIT License */\nconst a = 1;\nconst b = 2; ' +
          shell +
          '\nconst c = 3;'
        expect(stripCommentShell(input)).toContain(comment)
        expect(stripCommentShell(input)).toContain('const c = 3;')
      }
    })

    it.each([
      'const b = ;',
      'let b = 1 + ;',
      'var b = /* implementation */;',
      'const b = call(,);',
      'const b = 2,;',
    ])('retains incomplete declaration operands: %s', (declaration) => {
      for (const tail of ['', '\nconst c = 3;']) {
        const input = '/* MIT License */\nconst a = 1;\n' + declaration + tail
        expect(stripCommentShell(input)).toBe(
          'MIT License\n' + declaration + tail,
        )
      }
    })

    it.each([
      'const b = "value";',
      'let b: string = "value";',
      'var b = /value/;',
      'const b = `value`;',
      'const b = call(1), c = [2];',
    ])(
      'strips complete declarations after literal masking: %s',
      (declaration) => {
        expect(
          stripCommentShell(
            '/* MIT License */\nconst a = 1;\n' +
              declaration +
              '\nconst c = 3;',
          ),
        ).toBe('MIT License')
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
      'Use is not prohibited.',
    ])('retains finite permission comments after source: %s', (comment) => {
      for (const shell of [`// ${comment}`, `/* ${comment} */`]) {
        const input =
          '/* MIT License */\nconst a = 1;\nconst b = 2; ' +
          shell +
          '\nconst c = 3;'
        expect(stripCommentShell(input)).toContain(comment)
        expect(stripCommentShell(input)).toContain('const c = 3;')
      }
    })
    it.each(['/* MIT License */', '/*\n * MIT License\n */'])(
      'retains comment-only content after the closing line: %j',
      (header) => {
        const normalized = normalizeStrict(
          header + ' /* implementation */\nconst a = 1;\nconst b = 2;',
        )
        expect(normalized).toContain('implementation')
        expect(normalized).toContain('const a = 1;')
        expect(normalized).toContain('const b = 2;')
      },
    )

    it.each(['/* MIT License */', '/*\n * MIT License\n */'])(
      'continues past ordinary inline comments after %j',
      (header) => {
        for (const comments of [
          '/* implementation */',
          '/* implementation */ /* detail */',
        ]) {
          const input = header + ' ' + comments + ' const a = 1;\nconst b = 2;'
          expect(stripCommentShell(input)).toBe('MIT License')
          expect(normalizeStrict(input)).toBe('mit license')
        }
      },
    )

    it.each([
      'const b = (1);',
      'let b = [1, 2];',
      'var b = { value: [1] };',
      'const b = ({ values: [1] })',
      'const b = (1 /* ) ] } */);',
    ])('continues past balanced declaration delimiters: %s', (declaration) => {
      const input =
        '/* MIT License */\nconst a = 1;\n' + declaration + '\nconst c = 3;'
      expect(stripCommentShell(input)).toBe('MIT License')
      expect(normalizeStrict(input)).toBe('mit license')
    })

    it.each([
      'const b = (',
      'let b = [',
      'var b = {',
      'const b = ({ values: [1] }',
      'const b = (1; // )',
      'const b = (];',
      'let b = [);',
      'var b = {];',
      'const b = 2);',
      'const b = ([)];',
      'const b = ([1]));',
    ])('stops at incomplete declaration delimiters: %s', (declaration) => {
      const input =
        '/* MIT License */\nconst a = 1;\n' + declaration + '\nconst c = 3;'
      expect(stripCommentShell(input)).toBe(
        'MIT License\n' + declaration + '\nconst c = 3;',
      )
    })

    it.each([
      'const a = 1; // Redistribution is prohibited.',
      'const a = 1; /* Redistribution is prohibited. */',
      '/* Redistribution is prohibited. */ const a = 1;',
      'const a = 1; Permission is hereby granted.',
      'Permission is hereby granted.',
    ])('keeps boundaries after ordinary inline comments: %s', (boundary) => {
      for (const header of ['/* MIT License */', '/*\n * MIT License\n */']) {
        const input =
          header + ' /* implementation */ ' + boundary + '\nconst b = 2;'
        const normalized = normalizeStrict(input)
        expect(normalized).toContain(
          boundary.includes('Redistribution')
            ? 'redistribution is prohibited'
            : 'permission is hereby granted',
        )
        expect(stripCommentShell(input)).toContain('const b = 2;')
      }
    })

    it.each(['/* MIT License */', '/*\n * MIT License\n */'])(
      'continues code starting on the closing line of %j',
      (header) => {
        const input = header + ' const a = 1;\nconst b = 2;'
        expect(normalizeStrict(input)).toBe('mit license')
      },
    )

    it.each(['\n', '\r\n', '\r', '\u2028', '\u2029'])(
      'normalizes successive declarations across %j line endings',
      (newline) => {
        for (const header of [
          '/* MIT License */',
          ['/*', ' * MIT License', ' */'].join(newline),
        ]) {
          const input = [header, 'const a = 1;', 'const b = 2;'].join(newline)
          expect(stripCommentShell(input)).toBe('MIT License')
          expect(normalizeStrict(input)).toBe('mit license')
        }
        expect(
          normalizeStrict('/* MIT License */ const a = 1; const b = 2;'),
        ).toBe('mit license')
      },
    )

    it.each([
      ['\n\n', '\n\n'],
      ['\n \t\n', '\n \t\n \t'],
      ['\r\n\r\n', '\n\n'],
      ['\r\r', '\n\n'],
    ])(
      'retains blank lines between recognized statements: %j',
      (separator, blankLines) => {
        const input =
          '/* MIT License */' +
          separator +
          'const a = 1;' +
          separator +
          'const b = 2;'
        expect(stripCommentShell(input)).toBe('MIT License' + blankLines)
        expect(normalizeStrict(input)).toBe('mit license')
      },
    )

    it.each([
      ['declarations', 'let b = 2;\nvar c = 3;'],
      ['member statements', 'state.value = 2;\napi.run();'],
      ['updates', '++count;\ncount++;'],
      ['constructed calls', 'new Worker();\nawait api.run();'],
      [
        'finite control flow',
        'if (ready) { api.run(); }\nwhile (ready) break;',
      ],
      ['complete declarations', 'function run() { return 1; }\nclass App {}'],
    ])('strips existing recognized %s', (_name, code) => {
      const input = '/* MIT License */\nconst a = 1;\n' + code
      expect(stripCommentShell(input)).toBe('MIT License')
      expect(normalizeStrict(input)).toBe('mit license')
    })

    it.each([
      '// Redistribution is prohibited.',
      '/* This project is not licensed under MIT. */',
      'const c = 3; // Redistribution is prohibited.',
      'const c = 3; /* This project is not licensed under MIT. */',
    ])(
      'retains genuine restrictions after successive statements: %s',
      (tail) => {
        const input = '/* MIT License */\nconst a = 1;\nconst b = 2;\n' + tail
        const normalized = normalizeStrict(input)
        expect(normalized).not.toContain('const ')
        expect(normalized).toContain(
          tail.includes('Redistribution')
            ? 'redistribution is prohibited'
            : 'this project is not licensed under mit',
        )
      },
    )

    it.each([
      'Permission is hereby granted, free of charge.',
      'const c = 3; Permission is hereby granted, free of charge.',
    ])('retains real prose after successive statements: %s', (tail) => {
      const input = '/* MIT License */\nconst a = 1;\nconst b = 2;\n' + tail
      expect(stripCommentShell(input)).toBe(
        'MIT License\nPermission is hereby granted, free of charge.',
      )
      expect(normalizeStrict(input)).toBe(
        'mit license\npermission is hereby granted, free of charge.',
      )
    })

    it.each([
      'Permission is hereby granted.',
      'const b = 2; Permission is hereby granted.',
      'function unfinished() {',
      'SELECT 1;',
    ])('ends continuation when text is retained: %s', (boundary) => {
      const input =
        '/* MIT License */\nconst a = 1;\n' + boundary + '\nconst c = 3;'
      expect(stripCommentShell(input)).toContain('const c = 3;')
    })

    it.each(['\u2028', '\u2029', '\u000b', '\u000c', '\u0085'])(
      'preserves ambiguous SQL comment boundaries with %j controls',
      (separator) => {
        const sql = '-- Internal' + separator + 'SELECT 1;'
        const input = '/* MIT License */\nconst a = 1;\n' + sql
        expect(maskCodeLiterals(input)).toContain(sql)
        expect(stripCommentShell(input)).toContain(
          'Internal' + separator + 'SELECT 1;',
        )
      },
    )
  })

  describe('review follow-up SPDX rights denials', () => {
    it('keeps coordinated grant-denial comment scans bounded', () => {
      const clauses = Array.from(
        { length: 1_000 },
        () => 'you may copy this software',
      ).join(' and ')
      const input = `/* SPDX-License-Identifier: MIT */\nconst value = 1; /* The claim that ${clauses} is false. */`
      const started = performance.now()
      expect(stripCommentShell(input)).toContain(clauses)
      expectElapsedBelow(started, 1_500)
    })

    const restrictions = [
      'It is not true that you may copy this software.',
      'It is false that you may distribute this software.',
      'The claim that you may copy this software is false.',
      'It is incorrect that this software can be copied.',
      "It isn't true that you can modify this software.",
      'The statement that this software may be redistributed is not true.',
      'The claim that you may copy this software and you may distribute this software is false.',
      'The claim that you may copy this software, and you may distribute this software is false.',
      'The claim that this software may be copied, or this software may be distributed is false.',
      'The claim that this software may be copied for personal use is false.',
      'The claim that you may copy this software for non-commercial use is false.',
      'The claim that this software may be copied for non-profit use is false.',
      'It is not true that you may copy this software for non-commercial use.',
      'You are not allowed to distribute this software.',
      'You are not allowed to distribute this software to third parties.',
      'You are not allowed to distribute this software in binary form.',
      'You are not permitted to redistribute this software.',
      'You are not allowed to use this software.',
      'You are not allowed to use this software commercially.',
      'You are not permitted to distribute this software publicly.',
      'It is not true that you may use this software commercially.',
      'The claim that you may distribute this software publicly is false.',
    ]
    for (const shell of ['block', 'line']) {
      it.each(restrictions)(`retains a ${shell} rights comment: %s`, (text) => {
        const comment = shell === 'block' ? `/* ${text} */` : `// ${text}`
        const input =
          '/* SPDX-License-Identifier: MIT */\nconst value = 1; ' + comment
        expect(stripCommentShell(input)).toContain(text)
        expect(stripCommentShell(input)).not.toContain('const value')
      })
    }

    it.each([
      'It is not true that you may modify this software cache.',
      'It is not true that you may copy this buffer.',
      'You are not allowed to modify this software cache.',
      'You are not allowed to copy this buffer.',
      'You are not allowed to modify this software assembly.',
      'You are not allowed to copy this software family.',
      'You are not allowed to modify this software cache commercially.',
      'You are allowed to distribute this software.',
      'The claim that you may copy this software cache for non-commercial use is false.',
    ])('discards an ordinary implementation comment: %s', (text) => {
      const input = `/* SPDX-License-Identifier: MIT */\nconst value = 1; /* ${text} */`
      expect(stripCommentShell(input)).toBe('SPDX-License-Identifier: MIT')
    })
  })

  it('keeps unmatched block markers after leading lines', () => {
    expect(normalizeStrict('MIT License\n/* literal marker')).toBe(
      'mit license\n/* literal marker',
    )
    expect(normalizeStrict('MIT License\nliteral marker */')).toBe(
      'mit license\nliteral marker */',
    )
    expect(normalizeStrict('/* marker\nMIT License\nmarker */')).toBe(
      '/* marker\nmit license\nmarker */',
    )
    expect(normalizeStrict('/* begin\nMIT License\nend */')).toBe(
      '/* begin\nmit license\nend */',
    )
    expect(
      normalizeStrict('/* marker\n/* MIT License */\nMIT License\nmarker */'),
    ).toBe('/* marker\nmit license\nmit license\nmarker */')
  })

  it('normalizes spaces around line breaks', () => {
    expect(normalizeStrict('MIT \n License')).toBe(
      normalizeStrict('MIT\nLicense'),
    )
  })

  it('keeps non-copyright four-digit numbers while normalizing years', () => {
    expect(normalizeLoose('port 8080, copyright 2026, and © 2025')).toBe(
      'port 8080 copyright <year> and copyright <year>',
    )
    expect(normalizeLoose('copyright 2020,\n2021 example')).toBe(
      'copyright <year> 2021 example',
    )
  })

  it('loosens punctuation and tokenizes words', () => {
    expect(normalizeLoose('Permission, hereby granted.')).toBe(
      'permission hereby granted',
    )
    expect(tokenizeWords('Permission, hereby granted.')).toEqual([
      'permission',
      'hereby',
      'granted',
    ])
  })
})
