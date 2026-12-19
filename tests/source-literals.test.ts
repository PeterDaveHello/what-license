import { describe, expect, it } from 'vitest'
import {
  hasLicenseHeaderSourceWord,
  hasRestrictiveSourceWord,
  maskJavaScriptLiterals,
  sourceContainerExclusions,
} from '../src/core/source-literals'
import {
  canonicalLicenseHeaderTexts,
  orLaterHeaderTexts,
} from '../src/core/license-header-texts'
import { licenses } from '../src/data/licenses.generated'
import { rankLicenses } from '../src/core/rank'
import {
  sourceDeclarationExpressions,
  sourceDecoratorExpressions,
  sourceInterpolationExpressions,
  sourceInterpolationHints,
  sourceLicenseDenialExpressions,
  sourceLicenseRequirementExpressions,
  sourceMemberExpressions,
  sourceNestedExpressions,
  sourcePassiveProhibitionExpressions,
  sourceRegexLiterals,
  sourceRestrictiveMemberExpressions,
  sourceRestrictivePhraseExpressions,
  sourceTypeAssertionExpressions,
  sourceWrappedExpressions,
} from './fixtures/source-code'

describe('JavaScript source literals', () => {
  describe('license header identifiers', () => {
    it.each([
      '(function noop() {});',
      '(class Noop {});',
      '(() => null);',
      '({ noop() {} });',
    ])('keeps unrelated bare identifiers outside %s', (expression) => {
      for (const identifier of [
        'this_project_is_not_licensed_under_MIT',
        'commercial_use_requires_permission',
      ]) {
        const input = `${expression}\n${identifier}();`
        expect(maskJavaScriptLiterals(input)).toBe(input)
        expect(maskJavaScriptLiterals(input, false, true)).toBe(input)
        const forced = maskJavaScriptLiterals(input, true)
        expect(forced).toHaveLength(input.length)
        expect(forced).not.toContain(identifier)
      }
      const denial =
        `// SPDX-License-Identifier: MIT\n${expression}\n` +
        'this_project_is_not_licensed_under_MIT();'
      expect(maskJavaScriptLiterals(denial)).toBe(denial)
      expect(
        rankLicenses(denial, licenses, { includeDiffs: false }).results,
      ).toEqual([])
      // Leading comments already authorize requirement identifiers without a declaration.
      const requirement =
        `// SPDX-License-Identifier: MIT\n${expression}\n` +
        'commercial_use_requires_permission();'
      expect(maskJavaScriptLiterals(requirement)).not.toContain(
        'commercial_use_requires_permission',
      )
    })

    it.each([
      '(function noop() {\nIDENTIFIER();\n});',
      '(() =>\nIDENTIFIER());',
      '(class Noop { method() {\nIDENTIFIER();\n} });',
      '({ noop() {\nIDENTIFIER();\n} });',
    ])('limits local source context to %s', (expression) => {
      for (const identifier of [
        'this_project_is_not_licensed_under_MIT',
        'commercial_use_requires_permission',
        'licensed_under_MIT',
      ]) {
        for (const newline of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
          const code = expression
            .replace('IDENTIFIER', identifier)
            .replaceAll('\n', newline)
          const comment = '/* All rights reserved. */'
          const input = [code, `${identifier}();`, comment].join(newline)
          const masked = maskJavaScriptLiterals(input)
          expect(masked).toHaveLength(input.length)
          expect(masked?.slice(0, code.length)).not.toContain(identifier)
          expect(masked?.slice(code.length)).toBe(input.slice(code.length))
          expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
          expect(masked?.match(/\r\n|[\r\n\u2028\u2029]/g)).toEqual(
            input.match(/\r\n|[\r\n\u2028\u2029]/g),
          )
        }
      }
    })

    it.each([
      '(function\nIDENTIFIER() {});',
      '(class\nIDENTIFIER {});',
      '((\nIDENTIFIER) => null);',
      '({ noop(\nIDENTIFIER) {} });',
      '(function outer() {\n(() => IDENTIFIER()); });',
      'const noop =\n(() => IDENTIFIER());',
    ])(
      'does not trust a source origin inside possible SQL: %s',
      (expression) => {
        for (const identifier of [
          'this_project_is_not_licensed_under_MIT',
          'commercial_use_requires_permission',
          'licensed_under_MIT',
        ]) {
          for (const newline of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
            const code = expression
              .replace('IDENTIFIER', identifier)
              .replaceAll('\n', newline)
            const input =
              '// SPDX-License-Identifier: MIT\n--description; ' +
              code +
              newline +
              'api.licensed_under_ISC();'
            expect(maskJavaScriptLiterals(input)).toBe(input)
            expect(maskJavaScriptLiterals(input, false, true)).toBe(input)
            const forced = maskJavaScriptLiterals(input, true)
            expect(forced).toHaveLength(input.length)
            expect(forced).not.toContain(identifier)
          }
        }
      },
    )

    it.each(['\n', '\r\n', '\r'])(
      'accepts expression origins after a physical SQL boundary: %j',
      (newline) => {
        const input =
          '--description;' +
          newline +
          '(function this_project_is_not_licensed_under_MIT() {});'
        const masked = maskJavaScriptLiterals(input)
        expect(masked).toHaveLength(input.length)
        expect(masked?.indexOf('--description;' + newline)).toBe(0)
        expect(masked).not.toContain('this_project_is_not_licensed_under_MIT')
      },
    )

    it.each([
      'api?.released_under_ISC;',
      'api.this_project_is_not_licensed_under_MIT();',
      'api.commercial_use_requires_permission;',
      'api[licensed_under_MIT]();',
      'api[this_project_is_not_licensed_under_MIT];',
      'api[commercial_use_requires_permission];',
    ])('retains member context after a source expression: %s', (member) => {
      const input = `(function noop() {});\n${member}`
      const masked = maskJavaScriptLiterals(input)
      expect(masked).toHaveLength(input.length)
      expect(masked).not.toMatch(
        /licensed_under_MIT|released_under_ISC|commercial_use_requires_permission/,
      )
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toEqual([])
    })

    it.each([
      'function IDENTIFIER() {}',
      'function ordinary() {}',
      'const value = 1;',
    ])('retains the existing statement context from %s', (declaration) => {
      const identifier = 'this_project_is_not_licensed_under_MIT'
      const input =
        '// SPDX-License-Identifier: MIT\n' +
        declaration.replace('IDENTIFIER', identifier) +
        `\n(function noop() {});\n${identifier}();`
      expect(maskJavaScriptLiterals(input)).not.toContain(identifier)
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results[0],
      ).toMatchObject({ licenseId: 'MIT', confidence: 'Exact' })
    })

    it.each([
      '(function noop() {});',
      '(class Noop {});',
      '(() => null);',
      '({ noop() {} });',
    ])('does not let %s erase ambiguous SQL identifiers', (expression) => {
      for (const identifier of [
        'this_project_is_not_licensed_under_MIT',
        'commercial_use_requires_permission',
      ]) {
        const input = `// SPDX-License-Identifier: MIT\n${expression}\n--${identifier};`
        expect(maskJavaScriptLiterals(input)).toBe(input)
        expect(maskJavaScriptLiterals(input, false, true)).toBe(input)
        const forced = maskJavaScriptLiterals(input, true)
        expect(forced).toHaveLength(input.length)
        expect(forced).not.toContain(identifier)
      }
      const denial =
        `// SPDX-License-Identifier: MIT\n${expression}\n` +
        '--this_project_is_not_licensed_under_MIT;'
      expect(
        rankLicenses(denial, licenses, { includeDiffs: false }).results,
      ).toEqual([])
    })

    it.each(['\u2028', '\u2029'])(
      'does not normalize a possible SQL boundary after a new expression: %j',
      (separator) => {
        const input =
          '// SPDX-License-Identifier: MIT\n(function noop() {});\n' +
          `--description${separator}this_project_is_not_licensed_under_MIT;`
        expect(maskJavaScriptLiterals(input, false, true)).toBe(input)
        expect(maskJavaScriptLiterals(input, true, true)).not.toContain(
          'this_project_is_not_licensed_under_MIT',
        )
      },
    )

    it.each([
      '(function IDENTIFIER() {});',
      '(class IDENTIFIER {});',
      '(IDENTIFIER => null);',
      '({ IDENTIFIER() {} });',
    ])('keeps identifier masking local to %s', (expression) => {
      const identifier = 'this_project_is_not_licensed_under_MIT'
      const input = expression.replace('IDENTIFIER', identifier)
      expect(maskJavaScriptLiterals(input)).not.toContain(identifier)
      for (const legacy of ['function noop() {}', 'const value = 1;']) {
        expect(
          maskJavaScriptLiterals(`${legacy}\n--${identifier};`),
        ).not.toContain(identifier)
      }
    })

    it.each([
      '(function noop() {});',
      '(class Noop {});',
      '(() => null);',
      '({ noop() {} });',
    ])(
      'preserves ordinary source evidence after %s without SQL ambiguity',
      (expression) => {
        const input = `${expression}\napi.licensed_under_MIT();`
        expect(maskJavaScriptLiterals(input)).not.toContain(
          'licensed_under_MIT',
        )
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toEqual([])
      },
    )

    it.each([
      'function IDENTIFIER() {}',
      'export function IDENTIFIER() {}',
      'export default function IDENTIFIER() {}',
      'declare function IDENTIFIER(): void;',
      'export declare function IDENTIFIER(): void;',
      'export default function IDENTIFIER(): void;',
      'function IDENTIFIER(): void;',
      'const IDENTIFIER = () => {};',
      'let IDENTIFIER = () => {};',
      'var IDENTIFIER = () => {};',
      'class IDENTIFIER {}',
      'const { IDENTIFIER } = api;',
      'const { ordinary: IDENTIFIER } = api;',
      'const { ordinary: [IDENTIFIER = () => {}] } = api;',
      'const [IDENTIFIER, ...rest] = api;',
      'import IDENTIFIER from "library";',
      'import { ordinary as IDENTIFIER } from "library";',
    ])('masks calls bound by the top-level declaration %s', (declaration) => {
      const identifier = 'licensed_under_MIT'
      for (const call of [
        'IDENTIFIER();',
        'await IDENTIFIER();',
        'IDENTIFIER?.();',
        'void IDENTIFIER();',
        'false || IDENTIFIER();',
        'new IDENTIFIER();',
        'IDENTIFIER`value`;',
        'IDENTIFIER.call(null);',
        'IDENTIFIER.apply(null, []);',
        'IDENTIFIER.bind(null)();',
        'IDENTIFIER!();',
      ]) {
        const input =
          '// SPDX-License-Identifier: Apache-2.0\n' +
          declaration.replaceAll('IDENTIFIER', identifier) +
          '\n' +
          call.replaceAll('IDENTIFIER', identifier)
        const masked = maskJavaScriptLiterals(input)
        expect(masked, input).toHaveLength(input.length)
        expect(masked, input).not.toContain(identifier)
        expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results[0],
          input,
        ).toMatchObject({ licenseId: 'Apache-2.0', confidence: 'Exact' })
      }
    })

    it('recognizes a forward call without changing comments or offsets', () => {
      const identifier = 'licensed_under_MIT'
      const comment = '/* This project is licensed under Apache-2.0. */'
      for (const newline of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
        const input = [
          '// SPDX-License-Identifier: Apache-2.0',
          `${identifier}(${comment});`,
          `function ${identifier}() {}`,
        ].join(newline)
        const masked = maskJavaScriptLiterals(input)
        expect(masked).toHaveLength(input.length)
        expect(masked).not.toContain(identifier)
        expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
        expect(masked?.match(/\r\n|[\r\n\u2028\u2029]/g)).toEqual(
          input.match(/\r\n|[\r\n\u2028\u2029]/g),
        )
      }
    })

    it.each(['\n', '\r\n', '\r', '\u2028', '\u2029'])(
      'preserves ambient function comment offsets across %j',
      (newline) => {
        const identifier = 'licensed_under_MIT'
        const comment = '/* This project is licensed under Apache-2.0. */'
        const input = [
          `${identifier}(${comment});`,
          `declare function ${identifier}(): void;`,
          `${identifier}();`,
        ].join(newline)
        const masked = maskJavaScriptLiterals(input)
        expect(masked).toHaveLength(input.length)
        expect(masked).not.toContain(identifier)
        expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
        expect(masked?.match(/\r\n|[\r\n\u2028\u2029]/g)).toEqual(
          input.match(/\r\n|[\r\n\u2028\u2029]/g),
        )
        expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
      },
    )

    it.each([
      'function ordinary() {}',
      'function outer() { function licensed_under_MIT() {} }',
      '(function licensed_under_MIT() {});',
      'const { licensed_under_MIT: ordinary } = api;',
      'import { licensed_under_MIT as ordinary } from "library";',
      'import type { licensed_under_MIT } from "types";',
      'declare namespace Library { function licensed_under_MIT(): void; }',
      'type licensed_under_MIT = () => void;',
      'const value = 1; --Internal; function licensed_under_MIT() {}',
      'const value = 1; --Internal; function\nlicensed_under_MIT() {}',
      'const value = 1; --Internal; const\nlicensed_under_MIT = () => {};',
      'const value = 1; --Internal; import\nlicensed_under_MIT from "library";',
      'const value = 1; --Internal; export\nfunction licensed_under_MIT() {}',
      'const value = 1; --Internal; declare function licensed_under_MIT(): void;',
      'const value = 1; --Internal; declare function\nlicensed_under_MIT(): void;',
      'const value = 1; --Internal; export\ndeclare function licensed_under_MIT(): void;',
    ])('does not invent a callable binding from %s', (declaration) => {
      const call = 'licensed_under_MIT();'
      const input = declaration + '\n' + call
      expect(maskJavaScriptLiterals(input)?.slice(-call.length)).toBe(call)
    })

    it.each(['License: MIT', 'License: MIT("License")'])(
      'keeps %s separate from a same-named declaration',
      (label) => {
        const input = `function MIT() {}\n${label}`
        expect(maskJavaScriptLiterals(input)).toContain('\nLicense: MIT')
      },
    )

    it.each(['License', 'object'])(
      'does not promote a bound name through ambiguous <%s> markup',
      (tag) => {
        const tail = `<${tag}>licensed_under_MIT();`
        const input = `function licensed_under_MIT() {}\n${tail}`
        expect(maskJavaScriptLiterals(input)?.slice(-tail.length)).toBe(tail)
      },
    )

    const declarations = [
      'function IDENTIFIER() {}',
      '(function IDENTIFIER() {});',
      '(class IDENTIFIER {});',
      '({ IDENTIFIER() {} });',
      '(IDENTIFIER => null);',
      'const IDENTIFIER = true;',
      'let IDENTIFIER = true;',
      'var IDENTIFIER = true;',
      'class IDENTIFIER {}',
      'class Example { IDENTIFIER() {} }',
      'class Example { IDENTIFIER = true; }',
      'const example = { IDENTIFIER() {} };',
      'const example = { IDENTIFIER: true };',
      'const { IDENTIFIER } = example;',
      'function example(IDENTIFIER: boolean) {}',
      'const example = api.IDENTIFIER;',
      '(IDENTIFIER as boolean);',
      'let IDENTIFIER',
      'var IDENTIFIER',
      'throw IDENTIFIER',
      'export default IDENTIFIER',
      'label: IDENTIFIER as boolean',
      'label: IDENTIFIER satisfies boolean',
    ]
    const identifiers = [
      'licensed_under_MIT',
      'released_under_ISC',
      'distributed_under_the_Expat_License',
      'made_available_under_the_BSD_2_Clause_License',
      'governed_by_the_Mozilla_Public_License_2_0',
      'subject_to_the_GNU_General_Public_License_version_3',
      'this_project_is_MIT',
      'this_project_is_MIT_licensed',
      'licenced_under_the_MIT_licence',
      'SPDX_License_Identifier_MIT',
      'MIT_License',
      'MIT',
      'licensed___under___MIT',
      'licensed$under$MIT',
      'licensed_under_\uFF2D\uFF29\uFF34',
      'licensed\uFF3Funder\uFF3FMIT',
      '\u2113icensed_under_MIT',
      'licensed_under_\\u004dIT',
    ]

    it.each(identifiers)(
      'masks %s only in confirmed source while preserving comment offsets',
      (identifier) => {
        for (const declaration of declarations) {
          for (const newline of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
            const comment = '// SPDX-License-Identifier: Apache-2.0'
            const grant = '/* This project is licensed under MIT. */'
            const denial = '// This project is not licensed under ISC.'
            const code = declaration.replace('IDENTIFIER', identifier)
            const input = [comment, code, grant, denial].join(newline)
            const masked = maskJavaScriptLiterals(input)
            expect(masked, code).toHaveLength(input.length)
            expect(
              masked?.slice(comment.length, input.indexOf(grant)),
              code,
            ).not.toContain(identifier)
            for (const preserved of [comment, grant, denial])
              expect(masked?.indexOf(preserved), code).toBe(
                input.indexOf(preserved),
              )
            expect(masked?.match(/\r\n|[\r\n\u2028\u2029]/g), code).toEqual(
              input.match(/\r\n|[\r\n\u2028\u2029]/g),
            )
            expect(maskJavaScriptLiterals(masked!) ?? masked, code).toBe(masked)
            expect(maskJavaScriptLiterals(input, false, true), code).toBe(
              masked!.replace(/[\u2028\u2029]/g, '\n'),
            )
          }
        }
      },
    )

    it.each(declarations)(
      'removes conflicting identifier evidence before ranking %s',
      (declaration) => {
        const code = declaration.replace('IDENTIFIER', 'licensed_under_MIT')
        const masked = maskJavaScriptLiterals(code)
        expect(masked).toHaveLength(code.length)
        expect(masked).not.toContain('licensed_under_MIT')
        const response = rankLicenses(
          '// SPDX-License-Identifier: Apache-2.0\n' + masked,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(1)
        expect(response.results[0]).toMatchObject({
          licenseId: 'Apache-2.0',
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
        expect(response.message).not.toMatch(/conflict/i)
      },
    )

    it.each([...declarations, 'api.IDENTIFIER', 'api?.IDENTIFIER'])(
      'keeps Apache SPDX exact despite a conflicting identifier in %s',
      (declaration) => {
        const input =
          '// SPDX-License-Identifier: Apache-2.0\n' +
          declaration.replace('IDENTIFIER', 'licensed_under_MIT')
        const response = rankLicenses(input, licenses, { includeDiffs: false })
        expect(response.results).toHaveLength(1)
        expect(response.results[0]).toMatchObject({
          licenseId: 'Apache-2.0',
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
        expect(response.message).not.toMatch(/conflict/i)
      },
    )

    it.each([
      '/* This project is licensed under MIT. */',
      '// This project is licensed under MIT.',
      '/* This project is not licensed under Apache-2.0. */',
      '// SPDX-License-Identifier: MIT',
    ])('retains real license evidence from %s', (comment) => {
      const prefix = '// SPDX-License-Identifier: Apache-2.0\n'
      const code = `function licensed_under_MIT() { ${comment}\n}`
      const input = prefix + code
      const masked = maskJavaScriptLiterals(input)
      expect(masked).toHaveLength(input.length)
      expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      const control = rankLicenses(
        prefix + code.replace('licensed_under_MIT', 'ordinary_name'),
        licenses,
        { includeDiffs: false },
      )
      expect(response.message).toBe(control.message)
      expect(
        response.results.map(({ licenseId, confidence, flags }) => ({
          licenseId,
          confidence,
          flags,
        })),
      ).toEqual(
        control.results.map(({ licenseId, confidence, flags }) => ({
          licenseId,
          confidence,
          flags,
        })),
      )
    })

    it('does not mask ordinary names containing partial license IDs', () => {
      const input = 'function submit() {}\nclass Emitter {}\nconst disc = true;'
      expect(hasLicenseHeaderSourceWord(input)).toBe(false)
      expect(maskJavaScriptLiterals(input)).toBe(input)
    })

    it.each([
      'function licensed_under_MIT() {}',
      'class released_under_ISC {}',
      'function licensed_under_\uFF2D\uFF29\uFF34() {}',
      'function licensed\uFF3Funder\uFF3FMIT() {}',
      'License: MIT',
      '"MIT License"',
    ])('exposes header hints without deciding source context: %s', (input) => {
      expect(hasLicenseHeaderSourceWord(input)).toBe(true)
      expect(hasRestrictiveSourceWord(input, true)).toBe(false)
    })

    it.each(['api.licensed_under_MIT();', 'api?.released_under_ISC;'])(
      'requires a leading comment before masking the member property in %s',
      (code) => {
        expect(maskJavaScriptLiterals(code) ?? code).toBe(code)
        const comment = '// SPDX-License-Identifier: Apache-2.0\n'
        const masked = maskJavaScriptLiterals(comment + code)
        expect(masked).toHaveLength(comment.length + code.length)
        expect(masked?.indexOf(comment)).toBe(0)
        expect(masked?.slice(comment.length)).not.toMatch(
          /licensed_under_MIT|released_under_ISC/,
        )
      },
    )

    it.each([
      'License: MIT',
      'License: "MIT"',
      'License: MIT("License")',
      'License: licensed_under_MIT',
      'licensed_under_MIT();',
      '(licensed_under_MIT)!;',
      'label: licensed_under_MIT!',
      'api.licensed_under_MIT',
      'api?.licensed_under_MIT',
      '({ licensed_under_MIT: true });',
      '/* SPDX-License-Identifier: Apache-2.0 */\nlicensed_under_MIT();',
      '/* SPDX-License-Identifier: Apache-2.0 */\nLicense: MIT',
      '/* SPDX-License-Identifier: Apache-2.0 */\nLicense: licensed_under_MIT',
      '/* SPDX-License-Identifier: Apache-2.0 */\nregistry[licensed_under_MIT];',
      '/* SPDX-License-Identifier: Apache-2.0 */\n--Internal; const licensed_under_MIT = true;',
      '/* SPDX-License-Identifier: Apache-2.0 */\n--Internal; (licensed_under_MIT as boolean);',
      '/* SPDX-License-Identifier: Apache-2.0 */\n--Internal; api.licensed_under_MIT();',
      '/* MIT License */ const value = 1; -- MIT',
      '/* MIT License */ const value = 1; -- licensed_under_MIT',
      '/* MIT License */ const value = 1; -- MIT; const licensed_under_ISC = true;',
      '/* Licensed under */ const value = 1; MIT(Expat);',
      '/* Licensed under */ function ordinary_name() {} MIT(Expat)',
      '<object>licensed_under_MIT',
      '<License>licensed_under_MIT',
      'This project is licensed under MIT.',
    ])(
      'preserves ambiguous license prose and source boundaries: %s',
      (input) => {
        expect(maskJavaScriptLiterals(input) ?? input).toBe(input)
        expect(maskJavaScriptLiterals(input, false, true) ?? input).toBe(input)
      },
    )

    it.each([
      '<pre>licensed_under_MIT</pre>',
      '<pre>MIT License</pre>',
      '<pre>"This project is licensed under MIT."</pre>',
    ])('retains license text in plain markup: %s', (input) => {
      const masked = maskJavaScriptLiterals(input)
      const content = input.slice(
        input.indexOf('>') + 1,
        input.lastIndexOf('<'),
      )
      expect(masked).toHaveLength(input.length)
      expect(masked?.indexOf(content)).toBe(input.indexOf(content))
      expect(sourceContainerExclusions(input, new Set())).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ includeStart: true }),
        ]),
      )
    })

    it('ends ambiguous SQL identifier evidence at the physical line boundary', () => {
      const comment = '-- MIT'
      const input =
        '/* MIT License */ const value = 1; ' +
        comment +
        '\nfunction licensed_under_ISC() {}'
      const masked = maskJavaScriptLiterals(input)
      expect(masked).toHaveLength(input.length)
      expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
      expect(masked).not.toContain('licensed_under_ISC')
    })

    it.each(['\u2028', '\u2029'])(
      'keeps possible SQL comments opaque across %j unless JavaScript is explicit',
      (separator) => {
        const input =
          '/* MIT */ const value = 1; -- description' +
          separator +
          'function licensed_under_ISC() {}'
        expect(maskJavaScriptLiterals(input)).toBe(input)
        const forced = maskJavaScriptLiterals(input, true)
        expect(forced).toHaveLength(input.length)
        expect(forced?.indexOf(separator)).toBe(input.indexOf(separator))
        expect(forced).not.toContain('licensed_under_ISC')
      },
    )
  })

  describe('review follow-up license denial identifiers', () => {
    it.each([
      'neither',
      'no',
      'nor',
      'not',
      'never',
      'isn_t',
      'aren_t',
      'wasn_t',
      'weren_t',
      'hasn_t',
      'haven_t',
      'hadn_t',
    ])('recognizes the downstream negation hint %s', (word) => {
      expect(hasRestrictiveSourceWord(`marker_${word}_value`)).toBe(true)
    })

    it.each(sourceLicenseDenialExpressions)(
      'masks confirmed source but preserves actual denials: $name',
      ({ name, code, identifier }) => {
        expect(hasRestrictiveSourceWord(code)).toBe(true)
        const newlines =
          name === 'angle-asserted denial'
            ? ['\n', '\r\n', '\r', '\u2028', '\u2029']
            : ['\n']
        for (const newline of newlines) {
          const comment = '/* MIT License */'
          const denial = '// This project is not licensed under MIT.'
          const input = [comment, code, denial]
            .join('\n')
            .replaceAll('\n', newline)
          const masked = maskJavaScriptLiterals(input)
          expect(masked).toHaveLength(input.length)
          expect(masked).not.toContain(identifier)
          expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
          expect(masked?.indexOf(denial)).toBe(input.indexOf(denial))
          expect(masked?.match(/\r\n|[\r\n\u2028\u2029]/g)).toEqual(
            input.match(/\r\n|[\r\n\u2028\u2029]/g),
          )
          expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
        }
      },
    )

    it.each([
      'License: MIT',
      'License: "MIT"',
      '/* MIT License */\nLicense: MIT',
      'This project is not licensed under MIT.',
      'this_project_is_not_licensed_under_MIT();',
      '/* MIT License */\nthis_project_is_not_licensed_under_MIT();',
      '/* MIT License */\n(this_project_is_not_licensed_under_MIT)!;',
      '<object>this_project_is_not_licensed_under_MIT',
      '<License>this_project_is_not_licensed_under_MIT',
      '/* MIT License */\n--Internal; (<boolean>this_project_is_not_licensed_under_MIT);',
      '/* MIT License */\n--Internal; const marker = true; this_project_is_not_licensed_under_MIT();',
      '/* MIT License */\n--Internal; (this_project_isn_t_licensed_under_MIT as boolean);',
    ])('preserves prose and unconfirmed source context: %s', (input) => {
      expect(maskJavaScriptLiterals(input) ?? input).toBe(input)
    })

    it('preserves denial prose inside plain markup', () => {
      const denial = 'This project is not licensed under MIT.'
      const input = `<pre>${denial}</pre>`
      const masked = maskJavaScriptLiterals(input)
      expect(masked).toHaveLength(input.length)
      expect(masked?.indexOf(denial)).toBe(input.indexOf(denial))
      expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
    })

    it.each(['License: MIT', 'licensed_under_MIT', 'released_under_ISC'])(
      'does not treat positive license words as negation hints: %s',
      (input) => {
        expect(hasRestrictiveSourceWord(input)).toBe(false)
      },
    )
  })

  describe('review follow-up source evidence', () => {
    it.each(['as boolean', 'satisfies boolean'])(
      'treats %s as explicit context for source identifiers',
      (assertion) => {
        const input = `// SPDX-License-Identifier: MIT\n(redistribution_is_prohibited ${assertion});`
        const masked = maskJavaScriptLiterals(input)
        expect(masked).toHaveLength(input.length)
        expect(masked).not.toContain('redistribution_is_prohibited')
        expect(masked).toContain('// SPDX-License-Identifier: MIT')
        expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
      },
    )

    it.each(sourceTypeAssertionExpressions)(
      'recognizes explicit type syntax without declarations: $name',
      ({ name, code }) => {
        const newlines =
          name === 'standalone const assertion'
            ? ['\n', '\r\n', '\r', '\u2028', '\u2029']
            : ['\n']
        for (const newline of newlines) {
          const comment = '/* SPDX-License-Identifier: MIT */'
          const input = (comment + '\n' + code).replaceAll('\n', newline)
          const masked = maskJavaScriptLiterals(input)
          expect(masked).toHaveLength(input.length)
          expect(masked).not.toContain('Apache-2.0')
          expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
          expect(masked?.match(/\r\n|[\r\n\u2028\u2029]/g)).toEqual(
            input.match(/\r\n|[\r\n\u2028\u2029]/g),
          )
          expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
        }
      },
    )

    it.each([
      '("MIT")',
      '("MIT")!',
      'License: ("MIT")',
      'License: `MIT as const`',
      '(<pre>MIT License</pre>)',
      '<pre>MIT License</pre>!',
      '<pre>MIT as const</pre>',
      '<pre>"MIT License"',
      '(<pre>"MIT License")',
      '<License>"MIT"',
      '<license.text>"MIT"',
      '<object>"MIT License"',
    ])('preserves ambiguous wrappers and type-like prose: %s', (input) => {
      const masked = maskJavaScriptLiterals(input) ?? input
      expect(masked).toContain('MIT')
      expect(sourceContainerExclusions(input, new Set())).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ includeStart: true }),
        ]),
      )
    })

    it.each(['as string', 'satisfies string'])(
      'preserves actual comments inside %s syntax',
      (assertion) => {
        const comment = '/* SPDX-License-Identifier: MIT */'
        const input = `("Apache-2.0" ${assertion.replace('string', comment + ' string')});`
        const masked = maskJavaScriptLiterals(input)
        expect(masked).toHaveLength(input.length)
        expect(masked).not.toContain('Apache-2.0')
        expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
      },
    )
  })

  describe('review follow-up passive prohibition identifiers', () => {
    it.each(sourcePassiveProhibitionExpressions)(
      'masks source identifiers and preserves comments: $name',
      ({ code }) => {
        expect(hasRestrictiveSourceWord(code)).toBe(true)
        const newlines =
          code === 'const redistribution_is_prohibited = false;'
            ? ['\n', '\r\n', '\r', '\u2028', '\u2029']
            : ['\n']
        for (const newline of newlines) {
          const comment = '// SPDX-License-Identifier: MIT'
          const restriction = '/* Redistribution is prohibited. */'
          const input = [comment, code, restriction].join(newline)
          const masked = maskJavaScriptLiterals(input)
          expect(masked).toHaveLength(input.length)
          expect(
            masked
              ?.slice(comment.length, input.indexOf(restriction))
              .normalize('NFKC')
              .replace(/_+/g, ' '),
          ).not.toMatch(/\b(?:prohibited|forbidden|permitted|allowed)\b/i)
          expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
          expect(masked?.indexOf(restriction)).toBe(input.indexOf(restriction))
          expect(masked?.match(/\r\n|[\r\n\u2028\u2029]/g)).toEqual(
            input.match(/\r\n|[\r\n\u2028\u2029]/g),
          )
          expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
        }
      },
    )

    it.each([
      'redistribution_is_prohibited();',
      '// SPDX-License-Identifier: MIT\n(redistribution_is_prohibited)!;',
      '/* SPDX-License-Identifier: MIT */\n--Internal; const redistribution_is_prohibited = false;',
      '/* SPDX-License-Identifier: MIT */\n--Internal; api.copying_is_not_allowed();',
      '/* SPDX-License-Identifier: MIT */\n--Internal; (redistribution_is_prohibited as boolean);',
      '/* SPDX-License-Identifier: MIT */\n--Internal; const use_of_this_software_is_permitted_for_personal_use_only = false;',
    ])('preserves ambiguous expression and SQL contexts: %s', (input) => {
      expect(maskJavaScriptLiterals(input) ?? input).toBe(input)
    })
  })

  it.each(sourceRestrictivePhraseExpressions)(
    'masks restrictive phrase identifiers but retains actual comments: $name',
    ({ code }) => {
      for (const newline of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
        const declaration = '// SPDX-License-Identifier: MIT'
        const input = declaration + newline + code.replaceAll('\n', newline)
        const masked = maskJavaScriptLiterals(input)
        expect(masked).toHaveLength(input.length)
        expect(masked).not.toMatch(
          /all_rights_reserved|redistribution_prohibited/,
        )
        expect(masked?.indexOf(declaration)).toBe(input.indexOf(declaration))
        expect(masked?.match(/\r\n|[\r\n\u2028\u2029]/g)).toEqual(
          input.match(/\r\n|[\r\n\u2028\u2029]/g),
        )
        expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
        for (const restriction of [
          '// All rights reserved.',
          '// Redistribution prohibited.',
        ]) {
          const restricted = input + newline + restriction
          const restrictedMask = maskJavaScriptLiterals(restricted)
          expect(restrictedMask).toHaveLength(restricted.length)
          expect(restrictedMask?.indexOf(restriction)).toBe(
            restricted.indexOf(restriction),
          )
        }
      }
    },
  )

  it.each([
    'api.redistribution_prohibited();',
    '// SPDX-License-Identifier: MIT\nregistry[redistribution_prohibited];',
    '/* SPDX-License-Identifier: MIT */\n--Internal; const all_rights_reserved = false;',
  ])(
    'preserves restrictive phrase identifiers in ambiguous contexts: %s',
    (input) => {
      expect(maskJavaScriptLiterals(input) ?? input).toBe(input)
    },
  )

  it.each(['License: MIT', 'License: `MIT License`', 'using the MIT License'])(
    'keeps declaration-like prose outside source masking: %s',
    (input) => {
      expect(maskJavaScriptLiterals(input)).toBeUndefined()
    },
  )

  it.each(sourceDeclarationExpressions)(
    'masks data in explicit source declarations: $name',
    ({ code }) => {
      for (const newline of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
        const comment = '/* SPDX-License-Identifier: MIT */'
        const restriction = '/* This project is proprietary. */'
        const input = [comment, code, restriction]
          .join('\n')
          .replaceAll('\n', newline)
        const masked = maskJavaScriptLiterals(input)
        expect(masked).toHaveLength(input.length)
        expect(masked).not.toContain('Apache-2.0')
        expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
        expect(masked?.indexOf(restriction)).toBe(input.indexOf(restriction))
        expect(masked?.match(/\r\n|[\r\n\u2028\u2029]/g)).toEqual(
          input.match(/\r\n|[\r\n\u2028\u2029]/g),
        )
        expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
      }
    },
  )

  it.each([
    '@license\nMIT License',
    'Contact: maintainer@example.com\nSPDX-License-Identifier: MIT',
  ])('keeps at-sign license prose outside source masking: %s', (input) => {
    expect(maskJavaScriptLiterals(input)).toBeUndefined()
  })

  it.each(sourceDecoratorExpressions)(
    'masks decorator data without changing comments: $name',
    ({ code }) => {
      for (const newline of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
        const comment = '/* SPDX-License-Identifier: MIT */'
        const restriction = '/* This project is proprietary. */'
        const input = [comment, code, restriction]
          .join('\n')
          .replaceAll('\n', newline)
        const masked = maskJavaScriptLiterals(input)
        expect(masked).toHaveLength(input.length)
        expect(masked).not.toContain('Apache-2.0')
        expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
        expect(masked?.indexOf(restriction)).toBe(input.indexOf(restriction))
        expect(masked?.match(/\r\n|[\r\n\u2028\u2029]/g)).toEqual(
          input.match(/\r\n|[\r\n\u2028\u2029]/g),
        )
        expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
      }
    },
  )

  it.each(sourceLicenseRequirementExpressions)(
    'masks requirement identifiers without changing comments: $name',
    ({ code }) => {
      for (const newline of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
        const declaration = '// SPDX-License-Identifier: MIT'
        const restriction = '/* This project is proprietary. */'
        const input = [declaration, code, restriction].join(newline)
        const masked = maskJavaScriptLiterals(input)
        expect(masked).toHaveLength(input.length)
        expect(masked?.indexOf(declaration)).toBe(input.indexOf(declaration))
        expect(masked?.indexOf(restriction)).toBe(input.indexOf(restriction))
        expect(masked?.replace(/_+/g, ' ')).not.toMatch(
          /\b(?:requires?|needs?)\b/,
        )
        expect(masked?.match(/\r\n|[\r\n\u2028\u2029]/g)).toEqual(
          input.match(/\r\n|[\r\n\u2028\u2029]/g),
        )
        expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
      }
    },
  )

  it.each(sourceRestrictiveMemberExpressions)(
    'masks restrictive member properties after leading comments: $name',
    ({ code }) => {
      for (const newline of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
        const declaration = '// SPDX-License-Identifier: MIT'
        const restriction = '/* This project is proprietary. */'
        const input = [declaration, code, restriction].join(newline)
        const masked = maskJavaScriptLiterals(input)
        expect(masked).toHaveLength(input.length)
        expect(masked?.indexOf(declaration)).toBe(input.indexOf(declaration))
        expect(masked?.indexOf(restriction)).toBe(input.indexOf(restriction))
        expect(masked).not.toContain('confidential')
        expect(masked?.match(/\r\n|[\r\n\u2028\u2029]/g)).toEqual(
          input.match(/\r\n|[\r\n\u2028\u2029]/g),
        )
        expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
        expect(maskJavaScriptLiterals(input, false, true)).toBe(
          masked!.replace(/[\u2028\u2029]/g, '\n'),
        )
      }
    },
  )

  it.each([
    'api.confidential();',
    'api.confidential(); // note',
    'Confidential() /**/',
    'Confidential() //',
    '// ordinary note\nConfidential();',
    '// ordinary note\nConfidential.value;',
    '// ordinary note\nregistry[confidential];',
    '/* SPDX-License-Identifier: MIT */\n--Internal; api.confidential();',
    '// ordinary note\nrequires(a.paid.license);',
    'registry[requires];',
    'this.project[!requires](a.paid.license);',
    'this_project_requires(a_paid_license);',
    '/* SPDX-License-Identifier: MIT */\n--Internal; this_project_requires(a_paid_license);',
    '/* SPDX-License-Identifier: MIT */\n--Internal; this.project.requires(a.paid.license);',
    '/* SPDX-License-Identifier: MIT */\n--Internal; this.project[!requires](a.paid.license);',
  ])('keeps ambiguous expression identifiers visible: %s', (input) => {
    expect(maskJavaScriptLiterals(input) ?? input).toBe(input)
    expect(maskJavaScriptLiterals(input, false, true) ?? input).toBe(input)
  })

  it.each(sourceMemberExpressions)(
    'recognizes method and property source expressions: $name',
    ({ code }) => {
      const comment = '/* SPDX-License-Identifier: MIT */'
      const input = comment + '\n' + code
      const masked = maskJavaScriptLiterals(input)
      expect(masked).toHaveLength(input.length)
      expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
      expect(masked).not.toContain('Apache-2.0')
      expect(masked?.match(/\r\n|\r|\n/g)).toEqual(input.match(/\r\n|\r|\n/g))
      expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
    },
  )

  it('retains a genuine comment inside an object method', () => {
    const comment = '/* SPDX-License-Identifier: MIT */'
    const input =
      '({ get text() { ' +
      comment +
      '\nreturn `\nSPDX-License-Identifier: Apache-2.0\n`; } });'
    const masked = maskJavaScriptLiterals(input)
    expect(masked).toHaveLength(input.length)
    expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
    expect(masked).not.toContain('Apache-2.0')
    expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
  })

  it.each(sourceNestedExpressions)(
    'recognizes source operations nested inside containers: $name',
    ({ code }) => {
      const comment = '/* SPDX-License-Identifier: MIT */'
      const input = comment + '\n' + code
      const masked = maskJavaScriptLiterals(input)
      expect(masked).toHaveLength(input.length)
      expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
      expect(masked).not.toContain('Apache-2.0')
      expect(masked?.match(/\r\n|\r|\n/g)).toEqual(input.match(/\r\n|\r|\n/g))
      expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
    },
  )

  it('keeps header-like label calls from becoming source through comment hints', () => {
    const input = '/* `${}` */\nLicense: MIT("License")'
    expect(maskJavaScriptLiterals(input)).toBeUndefined()
  })

  it.each(sourceWrappedExpressions)(
    'recognizes source calls inside expression wrappers: $name',
    ({ code }) => {
      const comment = '/* SPDX-License-Identifier: MIT */'
      const input = comment + '\n' + code
      const masked = maskJavaScriptLiterals(input)
      expect(masked).toHaveLength(input.length)
      expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
      expect(masked).not.toContain('Apache-2.0')
      expect(masked?.match(/\r\n|\r|\n/g)).toEqual(input.match(/\r\n|\r|\n/g))
      expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
    },
  )

  it.each(['\n', '\r\n', '\r'])(
    'preserves expression-only restriction context across physical %j lines',
    (newline) => {
      const comment = '--Internal; Confidential'
      const input = comment + newline + 'Confidential();'
      const masked = maskJavaScriptLiterals(input)
      expect(masked).toHaveLength(input.length)
      expect(masked?.split(newline)[0]).toBe(comment)
      expect(masked?.split(newline)[1]).toBe('Confidential();')
      expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
    },
  )

  it.each([
    'Confidential()',
    '{Confidential!}',
    '{Confidential}',
    'Confidential.value',
    'proprietary = true;',
    'proprietary++;',
    '({ confidential: false });',
  ])(
    'requires explicit source context for expression identifiers: %s',
    (code) => {
      expect(maskJavaScriptLiterals(code) ?? code).toBe(code)
      const masked = maskJavaScriptLiterals(code, true)
      expect(masked).toHaveLength(code.length)
      expect(masked).not.toMatch(/confidential|proprietary/i)
      expect(maskJavaScriptLiterals(masked!, true)).toBe(masked)
    },
  )

  it('keeps literal masking inside ambiguous decrement operands', () => {
    const input = '--Confidential["SPDX-License-Identifier: MIT"];'
    const masked = maskJavaScriptLiterals(input)
    expect(masked).toHaveLength(input.length)
    expect(masked).toContain('Confidential')
    expect(masked).not.toContain('SPDX-License-Identifier')
    expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
  })

  it.each([
    'const proprietary = false;',
    'const confidential = true;',
    'const license = proprietary;',
    'const options = { proprietary: false };',
    'const result = options.is.proprietary;',
    'const result = Confidential();',
    '{ let proprietary = false; proprietary; }',
  ])('masks identifiers without hiding real license comments: %s', (code) => {
    const comment = '// SPDX-License-Identifier: MIT'
    const restriction = '// This project is proprietary.'
    const input = comment + '\n' + code + '\n' + restriction
    const masked = maskJavaScriptLiterals(input)
    expect(masked).toHaveLength(input.length)
    expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
    expect(masked?.indexOf(restriction)).toBe(input.indexOf(restriction))
    expect(
      masked?.slice(comment.length, input.indexOf(restriction)),
    ).not.toMatch(/proprietary|confidential/)
    expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
  })

  it.each(sourceRegexLiterals)(
    'masks regex contents as source data: $name',
    ({ code }) => {
      const masked = maskJavaScriptLiterals(code)
      expect(masked).toHaveLength(code.length)
      expect(masked).not.toContain('licensed under')
      expect(masked).not.toContain('proprietary')
      expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
    },
  )

  it.each(['\n', '\r\n', '\r'])(
    'preserves license comments before a leading regex with %j lines',
    (newline) => {
      for (const comment of [
        '// SPDX-License-Identifier: MIT',
        '/* SPDX-License-Identifier: MIT */',
      ]) {
        const input = [
          '#!/usr/bin/env node',
          comment,
          '/proprietary/.test("example");',
        ].join(newline)
        const masked = maskJavaScriptLiterals(input)
        expect(masked).toHaveLength(input.length)
        expect(masked).not.toContain('proprietary')
        expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
        expect(masked?.match(/\r\n|\r|\n/g)).toEqual(input.match(/\r\n|\r|\n/g))
        expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
      }
    },
  )

  it.each(['\n', '\r\n', '\r'])(
    'preserves real comments beside regex data with %j lines',
    (newline) => {
      const comment = '/* This project is not licensed under MIT */'
      const input = ['const pattern = /"proprietary"/i;', comment].join(newline)
      const masked = maskJavaScriptLiterals(input)
      expect(masked).toHaveLength(input.length)
      expect(masked).not.toContain('proprietary')
      expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
      expect(masked?.match(/\r\n|\r|\n/g)).toEqual(input.match(/\r\n|\r|\n/g))
    },
  )

  it.each(sourceInterpolationHints)(
    'does not treat comment interpolation hints as source syntax: %s',
    (hint) => {
      for (const label of ['License: "MIT"', 'License: "Proprietary"']) {
        for (const input of [hint + '\n' + label, label + '\n' + hint]) {
          expect(maskJavaScriptLiterals(input)).toBeUndefined()
        }
      }
    },
  )

  it.each(['License: "Proprietary `${}`"', 'License: `Proprietary \\${}`'])(
    'keeps interpolation-like label values as prose: %s',
    (input) => {
      expect(maskJavaScriptLiterals(input)).toBeUndefined()
    },
  )

  it('retains prefix-confirmed source with comment interpolation hints', () => {
    const input = '/* `${}` */\nconst value = "SPDX-License-Identifier: MIT";'
    const masked = maskJavaScriptLiterals(input)
    expect(masked).toHaveLength(input.length)
    expect(masked).toContain('/* `${}` */')
    expect(masked).not.toContain('SPDX-License-Identifier: MIT')
  })

  it.each(sourceInterpolationExpressions)(
    'recognizes interpolation as source syntax: $name',
    ({ code }) => {
      const masked = maskJavaScriptLiterals(code)
      expect(masked).toBeDefined()
      expect(masked).toHaveLength(code.length)
      expect(masked).not.toContain('SPDX-License-Identifier:')
      expect(masked?.match(/\r\n|\r|\n/g)).toEqual(code.match(/\r\n|\r|\n/g))
      expect(maskJavaScriptLiterals(masked!) ?? masked).toBe(masked)
    },
  )

  it.each(['', '!', '0, ', 'value + '])(
    'retains real comments in interpolated templates after %j',
    (prefix) => {
      const comment = '/* SPDX-License-Identifier: MIT */'
      const input =
        prefix +
        '`${' +
        comment +
        ' 1}\nSPDX-License-Identifier: Apache-2.0\n`;\n<pre />'
      const masked = maskJavaScriptLiterals(input)
      expect(masked).toHaveLength(input.length)
      expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
      expect(masked).not.toContain('Apache-2.0')
    },
  )

  it.each([
    '"This project is proprietary. `${1}`";\n<pre>MIT License</pre>',
    '1. This project is proprietary.\n${1} `quoted`\nMIT License',
  ])('preserves interpolation-like license prose: %s', (input) => {
    const masked = maskJavaScriptLiterals(input) ?? input
    expect(masked).toHaveLength(input.length)
    expect(masked).toContain('This project is proprietary.')
    expect(masked).toContain('MIT License')
  })

  it.each([
    'const value: string = `SPDX-License-Identifier: MIT`;',
    'const value = <string>`SPDX-License-Identifier: MIT`;',
    'const value = <pre>SPDX-License-Identifier: MIT</pre>;',
    'const value = <pre title="SPDX-License-Identifier: MIT" />;',
    'const value = <T,>(value: T) => `SPDX-License-Identifier: MIT`;',
    'const caf\u00e9 = `SPDX-License-Identifier: MIT`;',
    'const \\u0061 = `SPDX-License-Identifier: MIT`;',
    '"prefix\\\nSPDX-License-Identifier: MIT\\\n"; const value = 1;',
    'function example() { "prefix\\\nSPDX-License-Identifier: MIT\\\n"; }',
  ])('uses parsed source boundaries: %s', (input) => {
    const masked = maskJavaScriptLiterals(input)
    expect(masked).toBeDefined()
    expect(masked).toHaveLength(input.length)
    expect(masked).not.toContain('SPDX-License-Identifier: MIT')
  })

  it.each(['\n', '\r\n', '\r'])(
    'preserves only actual nested template comments with %j lines',
    (newline) => {
      const comment = '/* This project is not licensed under MIT */'
      const input = [
        'const value: string = `',
        'SPDX-License-Identifier: MIT',
        '${ /["`]/.test(value) ? `nested ${' +
          comment +
          ' 1}` : "/* fake */" }',
        '`;',
      ].join(newline)
      const masked = maskJavaScriptLiterals(input)
      expect(masked).toHaveLength(input.length)
      expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
      expect(masked).not.toContain('SPDX-License-Identifier: MIT')
      expect(masked).not.toContain('fake')
      expect(masked?.match(/\r\n|\r|\n/g)).toEqual(input.match(/\r\n|\r|\n/g))
    },
  )

  it.each([
    'MIT',
    '"MIT"',
    'MIT("license")',
    'MIT("licence")',
    'MIT("License.")',
    'MIT("\uFF2C\uFF49\uFF43\uFF45\uFF4E\uFF43\uFF45")',
    'GPL("v2+")',
    'PostgreSQL("License")',
    'MIT License\nThe software is provided "AS IS".',
    '/* MIT License */ foo() This project is "proprietary".',
    'const value = `\nSPDX-License-Identifier: MIT',
    'let value = r#"\nSPDX-License-Identifier: MIT\n"#;',
  ])(
    'leaves unsupported or ambiguous input to existing processing: %s',
    (input) => {
      expect(maskJavaScriptLiterals(input)).toBeUndefined()
    },
  )

  it('preserves all canonical title and version forms', () => {
    const titles = licenses
      .flatMap(canonicalLicenseHeaderTexts)
      .flatMap(orLaterHeaderTexts)
    for (const title of titles) {
      const match = /^([A-Za-z_$][\w$]*)\s+(.+)$/.exec(title)
      if (!match) continue
      const input = `${match[1]}(${JSON.stringify(match[2])})`
      expect(maskJavaScriptLiterals(input), title).toBeUndefined()
    }
  })

  it.each([
    '<pre>MIT License</pre>',
    '<div class="license">MIT License</div>',
    '<>MIT License</>',
  ])('preserves visible text in plain markup: %s', (input) => {
    const masked = maskJavaScriptLiterals(input)
    expect(masked).toHaveLength(input.length)
    expect(masked).toContain('MIT License')
  })

  it('masks markup attributes without erasing visible license text', () => {
    const input =
      '<pre title="\nSPDX-License-Identifier: Apache-2.0\n">MIT License</pre>'
    const masked = maskJavaScriptLiterals(input)
    expect(masked).toHaveLength(input.length)
    expect(masked).toContain('MIT License')
    expect(masked).not.toContain('Apache-2.0')
  })

  it('masks namespaced attribute names as well as quoted values', () => {
    const input = '<pre\nSPDX-License-Identifier: MIT\n>Visible text</pre>'
    const masked = maskJavaScriptLiterals(input)
    expect(masked).toHaveLength(input.length)
    expect(masked).toContain('Visible text')
    expect(masked).not.toContain('SPDX-License-Identifier:')
  })

  it('keeps real comments inside JSX while masking expression data', () => {
    const comment = '/* SPDX-License-Identifier: MIT */'
    const input =
      '<pre>{' + comment + '`\nSPDX-License-Identifier: Apache-2.0\n`}</pre>'
    const masked = maskJavaScriptLiterals(input)
    expect(masked).toHaveLength(input.length)
    expect(masked?.indexOf(comment)).toBe(input.indexOf(comment))
    expect(masked).not.toContain('Apache-2.0')
  })

  it.each([
    '<\nSPDX-License-Identifier:MIT\n/>',
    '<\nSPDX-License-Identifier:MIT\n>Visible text</SPDX-License-Identifier:MIT>',
    '<SPDX-License-Identifier:MIT>Visible text</\nSPDX-License-Identifier:MIT\n>',
  ])(
    'masks tag names without breaking repeated source analysis: %s',
    (input) => {
      const masked = maskJavaScriptLiterals(input)
      expect(masked).toBeDefined()
      expect(masked).toHaveLength(input.length)
      expect(masked).not.toContain('SPDX-License-Identifier:')
      expect(masked?.match(/\r\n|\r|\n/g)).toEqual(input.match(/\r\n|\r|\n/g))
      expect(maskJavaScriptLiterals(masked!)).toBe(masked)
      if (input.includes('Visible text'))
        expect(masked).toContain('Visible text')
    },
  )

  it.each(['"', "'", '`'])(
    'preserves %s quoted prose outside plain markup',
    (quote) => {
      const prose = quote + 'This project is proprietary.' + quote
      for (const input of [
        prose + ';\n<pre>MIT License</pre>',
        '<pre>MIT License</pre>;\n' + prose + ';',
      ]) {
        const masked = maskJavaScriptLiterals(input)
        expect(masked).toBeDefined()
        expect(masked).toHaveLength(input.length)
        expect(masked).toContain(prose)
        expect(masked).toContain('MIT License')
        expect(maskJavaScriptLiterals(masked!)).toBe(masked)
      }
    },
  )

  it('still masks directives when markup belongs to a source declaration', () => {
    const input =
      '"This project is proprietary."; const view = <pre>MIT License</pre>;'
    const masked = maskJavaScriptLiterals(input)
    expect(masked).toHaveLength(input.length)
    expect(masked).not.toContain('proprietary')
    expect(masked).not.toContain('MIT License')
  })

  it('masks dense same-line string literals without repeated prefix scans', () => {
    const input =
      'const values = [' +
      '"SPDX-License-Identifier: MIT",'.repeat(8_000) +
      '];'
    const started = performance.now()
    const masked = maskJavaScriptLiterals(input)
    expect(masked).toHaveLength(input.length)
    expect(masked).not.toContain('SPDX-License-Identifier: MIT')
    expect(performance.now() - started).toBeLessThan(1_000)
  })

  it('does not synthesize numeric SPDX suffixes from code literals', () => {
    expect(maskJavaScriptLiterals('MIT("example");')).toBe('MIT(""       );')
  })
})
