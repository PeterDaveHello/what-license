const spdxPayload = '\nSPDX-License-Identifier: Apache-2.0\n'
const template = '`' + spdxPayload + '`'
const interpolatedTemplate = '`${1}' + spdxPayload + '`'

export const sourceDeclarationExpressions = [
  {
    name: 'labeled block declaration',
    code: `section: { const text = ${template}; }`,
  },
  {
    name: 'nested labeled block declaration',
    code: `outer: { inner: { let text = ${template}; } }`,
  },
  {
    name: 'labeled function declaration',
    code: `section: { function notice() { return ${template}; } }`,
  },
  {
    name: 'labeled class declaration',
    code: `section: { class Notice { static text = ${template}; } }`,
  },
  {
    name: 'using declaration',
    code: `using resource = makeResource(${template});\nexport {}`,
  },
  {
    name: 'using declaration with a quoted value',
    code: 'using resource = makeResource("Apache-2.0");\nexport {}',
  },
  {
    name: 'await using declaration',
    code: `await using resource = makeResource(${template});\nexport {}`,
  },
]

export const sourceDecoratorExpressions = [
  {
    name: 'class decorator',
    code: `@Component({ template: ${template} })\nclass App {}`,
  },
  {
    name: 'decorator template with markup',
    code: `@Component({ template: \`<pre>${spdxPayload}</pre>\` })\nclass App {}`,
  },
  {
    name: 'class decorator beside an auto-accessor',
    code: `@Component({ template: ${template} })\nclass App { accessor value = 0; }`,
  },
  {
    name: 'decorator before export',
    code: `@Component({ template: ${template} })\nexport class App {}`,
  },
  {
    name: 'decorator after export',
    code: `export @Component({ template: ${template} }) class App {}`,
  },
  {
    name: 'decorator before default export',
    code: `@Component({ template: ${template} })\nexport default class App {}`,
  },
  {
    name: 'method decorator',
    code: `class App { @View(${template}) render() {} }`,
  },
  {
    name: 'property decorator',
    code: `class App { @Input(${template}) value: string = ''; }`,
  },
  {
    name: 'parameter decorator',
    code: `class App { constructor(@Inject(${template}) value: string) {} }`,
  },
  {
    name: 'asserted decorator argument',
    code: `@Component({ template: <string>${template} })\nclass App {}`,
  },
  {
    name: 'JSX decorator argument',
    code: `@Component({ template: <pre>${spdxPayload}</pre> })\nclass App {}`,
  },
  {
    name: 'private method decorator',
    code: `class App { @View(${template}) #render() {} }`,
  },
]

export const sourceRestrictiveMemberExpressions = [
  { name: 'member call', code: 'api.confidential();' },
  { name: 'member read', code: 'api.confidential;' },
  { name: 'optional member call', code: 'api?.confidential();' },
  { name: 'optional call', code: 'api.confidential?.();' },
  { name: 'declaration control', code: 'const result = api.confidential();' },
]

export const sourcePassiveProhibitionExpressions = [
  ...[
    'redistribution',
    'distribution',
    'use',
    'copying',
    'modification',
  ].flatMap((subject, subjectIndex) =>
    ['prohibited', 'forbidden', 'not_permitted', 'not_allowed'].map(
      (predicate, predicateIndex) => {
        const auxiliary = ['', 'is_', 'are_', 'has_been_', 'have_been_'][
          (subjectIndex + predicateIndex + 1) % 5
        ]
        const identifier = `${subject}_${auxiliary}${predicate}`
        return {
          name: 'passive prohibition declaration: ' + identifier,
          code: `const ${identifier} = false;`,
        }
      },
    ),
  ),
  ...[
    'redistribution_and_use_in_source_and_binary_forms_are_prohibited',
    'redistribution_to_parties_not_expressly_authorized_is_prohibited',
    'use_of_this_software_is_prohibited',
    'COPYING__IS___NOT__ALLOWED',
    'copying\uFF3F\uFF49\uFF53\uFF3Fnot_allowed',
    'use_of_this_software_is_permitted_for_personal_use_only',
    'use_of_this_software_is_allowed_only_for_personal_use',
  ].map((identifier) => ({
    name: 'qualified restriction declaration: ' + identifier,
    code: `const ${identifier} = false;`,
  })),
  {
    name: 'passive prohibition object property',
    code: 'const flags = { copying_is_not_allowed: false };',
  },
  {
    name: 'passive prohibition member in a declaration',
    code: 'const result = options.copying_is_not_allowed;',
  },
  {
    name: 'passive prohibition member call',
    code: 'api.copying_is_not_allowed();',
  },
]

const licenseDenialIdentifier = 'this_project_is_not_licensed_under_MIT'

export const sourceLicenseDenialExpressions = [
  ...[
    {
      name: 'angle-asserted denial',
      code: `(<boolean>${licenseDenialIdentifier});`,
    },
    {
      name: 'denial call after a declaration',
      code: `const marker = true;\n${licenseDenialIdentifier}();`,
    },
    {
      name: 'as-asserted denial',
      code: `(${licenseDenialIdentifier} as boolean);`,
    },
    {
      name: 'satisfies denial',
      code: `(${licenseDenialIdentifier} satisfies boolean);`,
    },
    {
      name: 'denial declaration control',
      code: `const ${licenseDenialIdentifier} = false;`,
    },
    {
      name: 'denial property in a declaration',
      code: `const marker = api.${licenseDenialIdentifier};`,
    },
  ].map((entry) => ({ ...entry, identifier: licenseDenialIdentifier })),
  ...[
    'this_project_is_never_licensed_under_MIT',
    'this_project_is_no_longer_licensed_under_MIT',
    'no_part_of_this_project_is_licensed_under_MIT',
    'this_project_isn_t_licensed_under_MIT',
    'these_files_aren_t_licensed_under_MIT',
    'this_project_wasn_t_licensed_under_MIT',
    'these_files_weren_t_licensed_under_MIT',
    'this_project_hasn_t_been_licensed_under_MIT',
    'these_files_haven_t_been_licensed_under_MIT',
    'this_project_hadn_t_been_licensed_under_MIT',
    'this_project_is_not_licensed_under_ISC_or_MIT',
    'this_project_is_not_MIT_licensed',
    'this_project_is_\uFF4E\uFF4F\uFF54_licensed_under_MIT',
  ].map((identifier) => ({
    name: 'asserted denial wording: ' + identifier,
    code: `(${identifier} as boolean);`,
    identifier,
  })),
]

export const sourceRestrictivePhraseExpressions = [
  ...sourcePassiveProhibitionExpressions,
  {
    name: 'reserved-rights declaration',
    code: 'const all_rights_reserved = false;',
  },
  {
    name: 'redistribution declaration',
    code: 'const redistribution_prohibited = false;',
  },
  {
    name: 'multiple affirmative flags',
    code: 'const all_rights_reserved = true; const redistribution_prohibited = true;',
  },
  {
    name: 'object flag properties',
    code: 'const flags = { all_rights_reserved: false, redistribution_prohibited: false };',
  },
  {
    name: 'member property in a declaration',
    code: 'const result = options.redistribution_prohibited;',
  },
  {
    name: 'member call after a comment',
    code: 'api.redistribution_prohibited();',
  },
  {
    name: 'labeled flag declaration',
    code: 'section: { const all_rights_reserved = false; }',
  },
  {
    name: 'function declaration',
    code: 'function all_rights_reserved() { return false; }',
  },
]

export const sourceLicenseRequirementExpressions = [
  { name: 'requirement call', code: 'this.project.requires(a.paid.license);' },
  {
    name: 'requirement purpose call',
    code: 'this.project.requires(a.paid.license.for.commercial.use);',
  },
  {
    name: 'optional requirement',
    code: 'this.project?.needs(a.paid.license);',
  },
  { name: 'plural requirement', code: 'these.files.require(a.paid.license);' },
  { name: 'plural need', code: 'these.files.need(a.paid.license);' },
  {
    name: 'suffixed requirement',
    code: 'this.project.requires_(a.paid.license);',
  },
  { name: 'compound property', code: 'our.code.requires_paid_license;' },
  {
    name: 'computed requirement',
    code: 'this.project[requires](a.paid.license);',
  },
  {
    name: 'computed coalesced requirement',
    code: 'this.project[requires ?? "requires"](a.paid.license);',
  },
  {
    name: 'computed non-null requirement',
    code: 'this.project[requires!](a.paid.license);',
  },
  {
    name: 'computed unary requirement',
    code: 'this.project[!requires](a.paid.license);',
  },
  {
    name: 'computed checked requirement',
    code: 'this.project[requires satisfies string](a.paid.license);',
  },
  { name: 'computed read', code: 'registry[requires];' },
  { name: 'compound call', code: 'this_project_requires(a_paid_license);' },
]

export const sourceMemberExpressions = [
  { name: 'object getter', code: `({ get value() { return ${template}; } });` },
  { name: 'object method', code: `({ value() { return ${template}; } });` },
  {
    name: 'object setter',
    code: `({ set value(input) { ${template}; } });`,
  },
  {
    name: 'async object method',
    code: `({ async value() { return ${template}; } });`,
  },
  {
    name: 'generator object method',
    code: `({ *value() { yield ${template}; } });`,
  },
  {
    name: 'nested object method',
    code: `[{ value() { return ${template}; } }];`,
  },
  { name: 'computed member', code: `registry[${template}];` },
  { name: 'optional computed member', code: `registry?.[${template}];` },
  { name: 'literal member', code: `${template}.length;` },
  { name: 'nested array member', code: `[[registry[${template}]]];` },
  { name: 'object value member', code: `({ value: registry[${template}] });` },
  { name: 'computed object property', code: `({ [${template}]: 1 });` },
  { name: 'conditional member', code: `ready ? registry[${template}] : null;` },
  { name: 'asserted member', code: `(registry[${template}] as string);` },
  ...['\r\n', '\r'].map((newline) => ({
    name: 'computed member with ' + JSON.stringify(newline) + ' lines',
    code: `registry[${template.replaceAll('\n', newline)}];`,
  })),
]

export const sourceNestedExpressions = [
  { name: 'array call', code: `[console.log(${template})];` },
  { name: 'object value call', code: `({ value: console.log(${template}) });` },
  {
    name: 'nested array and object call',
    code: `[{ value: [console.log(${template})] }];`,
  },
  { name: 'array optional call', code: `[consume?.(${template})];` },
  {
    name: 'object optional call',
    code: `({ value: consume?.(${template}) });`,
  },
  { name: 'array spread call', code: `[...consume(${template})];` },
  { name: 'object spread call', code: `({ ...consume(${template}) });` },
  { name: 'computed property call', code: `({ [consume(${template})]: 1 });` },
  { name: 'array constructor call', code: `[new Example(${template})];` },
  { name: 'indexed array call', code: `[consume(${template})][0];` },
  {
    name: 'conditional object call',
    code: `ready ? { value: consume(${template}) } : null;`,
  },
  { name: 'array tagged template', code: `[String.raw${template}];` },
  { name: 'array assignment', code: `[value = ${template}];` },
  {
    name: 'object getter call',
    code: `({ get value() { return consume(${template}); } });`,
  },
  ...['\r\n', '\r'].map((newline) => ({
    name: 'array call with ' + JSON.stringify(newline) + ' lines',
    code: `[consume(${template.replaceAll('\n', newline)})];`,
  })),
]

export const sourceTypeAssertionExpressions = [
  { name: 'standalone const assertion', code: `(${template} as const);` },
  { name: 'standalone type assertion', code: `${template} as string;` },
  { name: 'named type assertion', code: `${template} as LicenseText;` },
  {
    name: 'standalone satisfies expression',
    code: `${template} satisfies string;`,
  },
  { name: 'standalone angle assertion', code: `(<string>${template});` },
  { name: 'angle const assertion', code: `(<const>${template});` },
  { name: 'generic angle assertion', code: `(<Readonly<string>>${template});` },
  { name: 'array assertion', code: `[${template} as const];` },
  {
    name: 'nested object satisfies expression',
    code: `[{ value: ${template} satisfies string }];`,
  },
  {
    name: 'conditional assertion',
    code: `ready ? ${template} as string : null;`,
  },
  { name: 'logical assertion', code: `ready && (${template} as string);` },
  { name: 'sequence assertion', code: `0, ${template} as const;` },
  { name: 'negated assertion', code: `!(${template} as string);` },
  { name: 'labeled assertion', code: `label: ${template} as const;` },
  {
    name: 'assertion beside a literal',
    code: `ready as boolean;\n${template};`,
  },
  {
    name: 'asserted JSX',
    code: `(<pre title="example">${spdxPayload}</pre> as const);`,
  },
]

export const sourceWrappedExpressions = [
  ...sourceTypeAssertionExpressions,
  { name: 'void template literal', code: `void ${template};` },
  {
    name: 'parenthesized function expression',
    code: `(function() { return ${template}; });`,
  },
  {
    name: 'parenthesized arrow function',
    code: `(() => ${template});`,
  },
  {
    name: 'void function call',
    code: `void function() { return ${template}; }();`,
  },
  {
    name: 'negated function call',
    code: `!function() { return ${template}; }();`,
  },
  {
    name: 'bitwise function call',
    code: `~function() { return ${template}; }();`,
  },
  {
    name: 'positive function call',
    code: `+function() { return ${template}; }();`,
  },
  {
    name: 'negative function call',
    code: `-function() { return ${template}; }();`,
  },
  {
    name: 'logical function call',
    code: `(true && function() { return ${template}; }());`,
  },
  {
    name: 'alternative function call',
    code: `(false || function() { return ${template}; }());`,
  },
  {
    name: 'sequence function call',
    code: `(0, function() { return ${template}; }());`,
  },
  {
    name: 'bare sequence function call',
    code: `0, function() { return ${template}; }();`,
  },
  {
    name: 'bare logical function call',
    code: `true && function() { return ${template}; }();`,
  },
  {
    name: 'bare identifier logical function call',
    code: `ready && function() { return ${template}; }();`,
  },
  {
    name: 'bare alternative function call',
    code: `false || function() { return ${template}; }();`,
  },
  {
    name: 'bare conditional function call',
    code: `true ? function() { return ${template}; }() : null;`,
  },
  {
    name: 'bare binary function call',
    code: `0 + function() { return ${template}; }();`,
  },
  {
    name: 'bare property-check function call',
    code: `ready in function() { return { notice: ${template} }; }();`,
  },
  {
    name: 'bare instance-check function call',
    code: `ready instanceof function() { return ${template}; }();`,
  },
  {
    name: 'bare asserted logical function call',
    code: `ready as boolean && function() { return ${template}; }();`,
  },
  {
    name: 'bare satisfies logical function call',
    code: `ready satisfies boolean && function() { return ${template}; }();`,
  },
  {
    name: 'bare non-null logical function call',
    code: `ready! && function() { return ${template}; }();`,
  },
  {
    name: 'nested wrapped function call',
    code: `(0, true && void function() { return ${template}; }());`,
  },
  {
    name: 'wrapped function declaration body',
    code: `void function() { const value = ${template}; }();`,
  },
  {
    name: 'conditional function call',
    code: `(true ? function() { return ${template}; }() : null);`,
  },
  {
    name: 'nested conditional function call',
    code: `void (true ? function() { return ${template}; }() : null);`,
  },
  {
    name: 'binary function call',
    code: `(function() { return ${template}; }() + 1);`,
  },
  {
    name: 'TypeScript asserted function call',
    code: `(function() { return ${template}; }() as string);`,
  },
  {
    name: 'TypeScript angle-asserted function call',
    code: `<string>(function() { return ${template}; }());`,
  },
  {
    name: 'TypeScript satisfies function call',
    code: `(function() { return ${template}; }() satisfies string);`,
  },
  {
    name: 'TypeScript non-null function call',
    code: `(function() { return ${template}; }())!;`,
  },
]

export const sourceRegexLiterals = [
  {
    name: 'leading quoted regex call',
    code: '/This project is licensed under "MIT"/.test(value);',
  },
  {
    name: 'leading unquoted regex call',
    code: '/This project is licensed under MIT/.test(value);',
  },
  {
    name: 'leading restrictive regex call',
    code: '/proprietary/.test(value);',
  },
  {
    name: 'standalone regex grant',
    code: '/This project is licensed under MIT/;',
  },
  {
    name: 'standalone regex restriction',
    code: '/proprietary/;',
  },
  {
    name: 'leading regex after a line comment',
    code: '// Pattern check\n/proprietary/.test(value);',
  },
  {
    name: 'leading regex after a block comment',
    code: '/* Pattern check */\n/proprietary/.test(value);',
  },
  {
    name: 'quoted regex grant',
    code: 'const pattern = /This project is licensed under "MIT"/;',
  },
  {
    name: 'unquoted regex grant',
    code: 'const pattern = /This project is licensed under MIT/;',
  },
  {
    name: 'quoted regex restriction',
    code: 'const pattern = /"proprietary"/i;',
  },
  {
    name: 'unquoted regex restriction',
    code: 'const pattern = /proprietary/i;',
  },
  {
    name: 'regex character class',
    code: 'const pattern = /["/]proprietary/i;',
  },
  {
    name: 'regex comment-like content',
    code: 'const pattern = /\\/\\* This project is licensed under MIT \\*\\//;',
  },
  {
    name: 'returned regex',
    code: 'function matches(value) { return /This project is licensed under MIT/.test(value) }',
  },
  {
    name: 'assigned regex',
    code: 'pattern = /This project is licensed under MIT/;',
  },
  {
    name: 'typed division before a regex',
    code: 'if (foo<T> /* note */ / divisor) /This project is licensed under "MIT"/.test(value);',
  },
]

export const sourceInterpolationHints = [
  '/* `${}` */',
  '// `${}',
  '/* ` */\n/* ${} */',
]

export const sourceInterpolationExpressions = [
  { name: 'standalone interpolation', code: interpolatedTemplate + ';' },
  {
    name: 'interpolation beside markup',
    code: interpolatedTemplate + ';\n<pre />',
  },
  {
    name: 'array interpolation beside markup',
    code: '[' + interpolatedTemplate + '];\n<pre />',
  },
  {
    name: 'sequence interpolation beside markup',
    code: '(0, ' + interpolatedTemplate + ');\n<pre />',
  },
  {
    name: 'unary interpolation beside markup',
    code: 'void ' + interpolatedTemplate + ';\n<pre />',
  },
  ...[
    ['logical negation', '!' + interpolatedTemplate],
    ['bitwise negation', '~' + interpolatedTemplate],
    ['unary plus', '+' + interpolatedTemplate],
    ['unary minus', '-' + interpolatedTemplate],
    ['numeric sequence', '0, ' + interpolatedTemplate],
    ['decimal sequence', '.5, ' + interpolatedTemplate],
    ['hexadecimal sequence', '0x1, ' + interpolatedTemplate],
    ['bigint sequence', '1n, ' + interpolatedTemplate],
    ['identifier sequence', 'value, ' + interpolatedTemplate],
    ['identifier addition', 'value + ' + interpolatedTemplate],
    ['boolean conditional', 'true ? ' + interpolatedTemplate + ' : 0'],
    ['null coalescing', 'null ?? ' + interpolatedTemplate],
    ['regexp conjunction', '/value/ && ' + interpolatedTemplate],
    ['labeled expression', 'label: ' + interpolatedTemplate],
  ].flatMap(([name, code]) => [
    { name: name + ' interpolation', code: code + ';' },
    { name: name + ' interpolation beside markup', code: code + ';\n<pre />' },
  ]),
]

export const sourceLiteralCases = [
  ...sourceDeclarationExpressions,
  ...sourceDecoratorExpressions,
  ...sourceMemberExpressions,
  ...sourceNestedExpressions,
  ...sourceWrappedExpressions,
  ...sourceRegexLiterals,
  ...sourceInterpolationExpressions,
  {
    name: 'namespaced self-closing tag',
    code: '<\nSPDX-License-Identifier:MIT\n/>',
  },
  {
    name: 'namespaced opening tag',
    code: '<\nSPDX-License-Identifier:MIT\n>Example</SPDX-License-Identifier:MIT>',
  },
  {
    name: 'namespaced closing tag',
    code: '<SPDX-License-Identifier:MIT>Example</\nSPDX-License-Identifier:MIT\n>',
  },
  {
    name: 'namespaced JSX attribute',
    code: '<pre\nSPDX-License-Identifier: MIT\n/>',
  },
  {
    name: 'namespaced HTML attribute',
    code: '<pre\nSPDX-License-Identifier:MIT\n>Example</pre>',
  },
  { name: 'bare JSX attribute', code: `<pre title={${template}} />` },
  { name: 'bare JSX expression', code: `<pre>{${template}}</pre>` },
  { name: 'bare JSX fragment', code: '<>{' + template + '}</>' },
  { name: 'bare JSX spread', code: `<pre {...{ title: ${template} }} />` },
  { name: 'bare TSX type argument', code: `<Component<${template}> />` },
  {
    name: 'plain HTML attribute',
    code: `<pre title="${spdxPayload}">Example</pre>`,
  },
  { name: 'typed header-like call', code: `(MIT<${template}>("license"))` },
  { name: 'TypeScript annotation', code: `const value: string = ${template};` },
  { name: 'TypeScript assertion', code: `const value = <string>${template};` },
  { name: 'JSX content', code: `const value = <pre>${spdxPayload}</pre>;` },
  {
    name: 'TSX component',
    code: `const value = <T,>(value: T) => <pre>${spdxPayload}</pre>;`,
  },
  {
    name: 'statements after a closing template',
    code:
      'const previous = `\ntext\n`; f(() => { if (ok) /"/.test(1) }); const value = ' +
      template +
      ';',
  },
  { name: 'plain template', code: `const value = ${template};` },
  { name: 'tagged template', code: `const value = tag${template};` },
  { name: 'member tag', code: `const value = String.raw${template};` },
  {
    name: 'returned member tag',
    code: `const value = build().tag${template};`,
  },
  { name: 'computed key', code: `const value = build()[${template}];` },
  { name: 'returned call', code: `const value = build()(${template});` },
  { name: 'returned tag', code: `const value = build()${template};` },
  {
    name: 'function expression',
    code: `const value = function named() { return ${template}; };`,
  },
  {
    name: 'arrow expression',
    code: `const value = () => { return ${template}; };`,
  },
  { name: 'destructuring', code: `const { value } = { value: ${template} };` },
  { name: 'unbraced if', code: `if (ok) obj.value = {} || ${template};` },
  { name: 'next-line if', code: `if (ok)\n${template};` },
  { name: 'line-comment body', code: `if (ok) // note\n${template};` },
  {
    name: 'block-comment body',
    code: `if (ok) /* ordinary note */\n${template};`,
  },
  { name: 'line-comment header', code: `if (ok // note\n)\n${template};` },
  {
    name: 'nested commented headers',
    code: `if (ok) // note\nif (ready) // note\n${template};`,
  },
  { name: 'unbraced while', code: `while (ok) obj.value = {} || ${template};` },
  { name: 'unbraced for', code: `for (;;) obj.value = [] || ${template};` },
  {
    name: 'C macro and raw string',
    code: `const char* value = MACRO R"tag(${spdxPayload})tag";`,
  },
  {
    name: 'adjacent C strings',
    code: `const char* value = "prefix" R"tag(${spdxPayload})tag";`,
  },
  { name: 'Rust raw string', code: `let value = r#"${spdxPayload}"#;` },
  { name: 'numeric separator', code: `const value = 1_000 + ${template};` },
  { name: 'hexadecimal bigint', code: `const value = 0xFFn + ${template};` },
  { name: 'decimal exponent', code: `const value = 1e-3 + ${template};` },
  { name: 'leading-dot number', code: `const value = .5 + ${template};` },
  {
    name: 'commented expression',
    code: `const value = source // note\n|| ${template};`,
  },
  {
    name: 'next-line member',
    code: `const value = object\n.method(${template});`,
  },
]

export const sourceProsePrefixes = [
  'foo.bar()',
  'foo.bar();',
  'f()',
  'new Thing()',
  'await foo()',
  'const x = 1',
  'const x = 1_000',
  'const x = object',
  'const x = {}',
  'const x = []',
  'const x = foo()',
  'const fn = function() {}',
  'const fn = () => {}',
  'counter++',
  '++counter',
  'counter--',
  '--counter',
  'obj.value = 1',
  'obj.value = object',
  'if (ok) {}',
]

export const sourceDecrementConditions = [
  'count-- > 0',
  '--count > 0',
  '-- count > 0',
  'count -- > 0',
]

export const sourceCommentOperands = [
  '"x"',
  "'x'",
  '`x`',
  '`\nx\n`',
  'R"tag(x)tag"',
  'r#"x"#',
]

export const sourceSideEffectImports = ['import "x";', "import 'x';"]
