import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  bundledNoticeCue,
  withoutBundledLicenseSections,
} from '../src/core/bundled-license-scope'
import { spdxLineExpressions } from '../src/core/spdx-expression'
import {
  diffForResult,
  diffInputsForWorkerResponse,
  diffSegmentsForResult,
  rankLicenses,
  restoreWorkerResponseDiffInputs,
} from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'
import vitestLicense from './fixtures/vitest-4.1.8-LICENSE.txt?raw'

const rank = (text: string) =>
  rankLicenses(text, licenses, { includeDiffs: false })

const bundle = '# Licenses of bundled dependencies'
const dependency = '## @sinonjs/commons\nLicense: BSD-3-Clause'
const project = 'SPDX-License-Identifier: MIT'
const projectRestriction = 'Commercial use of our project is prohibited.'

const plainNotice = 'Third-party notices:\nBundled package: example-package'
const markdownNotice = '# Third-party notices\n## example-package'
const packageSpdx = 'SPDX-License-Identifier: Apache-2.0'

describe.each([plainNotice, plainNotice.replace('-', ' '), markdownNotice])(
  'package fields in %s',
  (notice) => {
    it('attributes only the contiguous package fields, in either order', () => {
      const by = 'By: Example'
      for (const fields of [
        [by, packageSpdx],
        [packageSpdx, by],
        ['Repository: local', by, packageSpdx],
        [packageSpdx],
      ]) {
        const record = [notice, ...fields].join('\n')
        expect(spdxLineExpressions(record)).toEqual([])
        expect(rank(record).results).toEqual([])
        for (const tail of [
          '',
          'Our project is licensed under ISC.',
          projectRestriction,
          'Project license: MIT',
        ]) {
          const input = [project, record, tail].join('\n')
          expect(spdxLineExpressions(input)).toEqual(['MIT'])
          expect(structuredClone(rank(input))).toEqual(
            structuredClone(rank(project + '\n' + tail)),
          )
        }
      }
    })

    it('does not turn unrelated metadata, comments or examples into a record', () => {
      for (const input of [
        notice + '\nBy: Ada\nTicket: 123\n' + packageSpdx,
        notice.split('\n')[0] + '\n' + packageSpdx,
        notice + '\n// ' + packageSpdx,
        '/*\n' + notice + '\n' + packageSpdx + '\n*/',
        'const x = /*\n' + notice + '\n' + packageSpdx + '\n*/ 1;',
        'int x = /*\n' + notice + '\n' + packageSpdx + '\n*/ 1;',
        '```text\n' + notice + '\n' + packageSpdx + '\n```',
      ]) {
        expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
        expect(rank(input).spdxExpression).toBe('Apache-2.0')
      }
      const example =
        'Example:\n\n```text\n' + notice + '\n' + packageSpdx + '\n```'
      const input = [example, notice, packageSpdx, '# ' + project].join('\n')
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
      expect(rank(input).spdxExpression).toBe('MIT')
    })
  },
)

it('keeps independent SPDX declarations around successive plaintext records', () => {
  const first = plainNotice + '\n' + packageSpdx
  const next =
    'Bundled package: second\nBy: Someone\nSPDX-License-Identifier: ISC'
  for (const gap of ['\n', '\n\n', '\r\n']) {
    const records = [first, next].join(gap)
    expect(spdxLineExpressions(records)).toEqual([])
    expect(rank(records).results).toEqual([])
    for (const [input, id] of [
      [packageSpdx + '\n' + records, 'Apache-2.0'],
      [records + '\n\n' + packageSpdx, 'Apache-2.0'],
      [records + '\nProject license:\n' + project, 'MIT'],
    ]) {
      expect(spdxLineExpressions(input)).toEqual([id])
      expect(rank(input).spdxExpression).toBe(id)
    }
  }
})

it('keeps a Markdown package owner across description paragraphs', () => {
  for (const prose of [
    'Use `/*` to open a comment.',
    'The token /* opens a comment.',
  ]) {
    const record = [
      prose,
      markdownNotice,
      'Package description.',
      'By: Ada\n' + packageSpdx,
    ].join('\n\n')
    expect(spdxLineExpressions(record)).toEqual([])
    expect(rank(record).results).toEqual([])
    const input = record + '\nOur project is licensed under ISC.'
    expect(rank(input).results[0]?.licenseId).toBe('ISC')
  }
})

it('keeps the following Markdown package prose with its speaker', () => {
  for (const fields of [
    [packageSpdx, 'By: Example'],
    ['By: Example', packageSpdx],
  ]) {
    const record = [project, markdownNotice, ...fields].join('\n')
    const note = 'Used by our project.\nExample-package is licensed under ISC.'
    expect(rank(record + '\n' + note).spdxExpression).toBe('MIT')
    expect(rank(record + '\n' + note).results[0]?.licenseId).toBe('MIT')
  }
})

it('keeps explicit project labels after prose in the package paragraph', () => {
  const isc = 'SPDX-License-Identifier: ISC'
  const terms = 'Commercial use is prohibited.'
  const record = [
    project,
    '# Third-party notices',
    '## dep',
    'By: Ada',
    packageSpdx,
    'Package description.',
  ].join('\n')
  for (const [label, value] of [
    ['Project license:', isc],
    ['Project terms:', terms],
  ]) {
    const control = [project, label, value].join('\n')
    const input = [record, label, value].join('\n')
    expect(spdxLineExpressions(input)).toEqual(
      value === isc ? ['MIT', 'ISC'] : ['MIT'],
    )
    expect(structuredClone(rank(input))).toEqual(structuredClone(rank(control)))
  }
  const quote =
    'The package notice reads: "Its conditions follow.\nProject terms:\n' +
    terms +
    '"'
  expect(rank(record + '\n' + quote).results[0]?.licenseId).toBe('MIT')
  const prefix = [record, projectRestriction, 'Project license:', isc].join(
    '\n',
  )
  expect(rank(prefix)).toEqual(
    rank([project, projectRestriction, 'Project license:', isc].join('\n')),
  )
})

describe.each([
  ['plaintext', 'Third-party notices:\nBundled package: dep'],
  ['Markdown', '# Third-party notices\n## dep'],
])('removing a %s package record', (_, heading) => {
  const record = [heading, 'By: Ada', packageSpdx].join('\n')

  it('does not attach an earlier example label to real terms', () => {
    const declaration = '// ' + project
    for (const tail of [
      declaration,
      declaration + '\nCommercial use is prohibited.',
    ]) {
      const input = ['Example:', record, tail].join('\n')
      const scoped = withoutBundledLicenseSections(
        input,
        new Set(),
        () => false,
      )
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
      expect(spdxLineExpressions(scoped)).toEqual(['MIT'])
      expect(structuredClone(rank(input))).toEqual(structuredClone(rank(tail)))
    }
    expect(spdxLineExpressions('Example:\n' + declaration)).toEqual([])
  })

  it('keeps the copyright attribution with its license header', () => {
    const copyright = 'Copyright 2019 Acme'
    const title = '# BSD 3-Clause License'
    const input = [copyright, record, title].join('\n')
    const expected = rank([copyright, title].join('\n'))
    expect(expected.results[0]?.licenseId).toBe('BSD-3-Clause')
    expect(spdxLineExpressions(input)).toEqual([])
    expect(structuredClone(rank(input))).toEqual(structuredClone(expected))
  })
})

describe('bundled dependency license scope', () => {
  it('ranks the installed Vite distribution notice like its core MIT license', () => {
    const notice = readFileSync('node_modules/vite/LICENSE.md', 'utf8')
    expect(notice).toContain(bundle)
    const core = rank(notice.split(bundle)[0])
    expect(core.results[0]?.licenseId).toBe('MIT')
    expect(rank(notice)).toEqual(core)
  })

  it.each([
    'foo@1.0.0',
    '@scope/foo@1.0.0-rc.1+build.2',
    '@scope/foo, @other/bar',
    'foo, bar@2.0.0, @scope/baz',
  ])('keeps the BSD declaration with its package heading: %s', (heading) => {
    const appendix = [bundle, '## ' + heading, 'License: BSD-3-Clause'].join(
      '\n',
    )
    expect(rank(appendix).results).toEqual([])
    expect(structuredClone(rank(project + '\n\n' + appendix))).toEqual(
      structuredClone(rank(project)),
    )
  })

  it.each([
    [bundle, '`@scope/foo@1.0.0`'],
    ['# Third-Party Notices', '@scope/foo@1.0.0'],
    ['# Third-Party Notices', '[**foo**](./README.md), `@scope/bar`'],
  ])('attributes the package declaration under %s / %s', (section, name) => {
    const appendix = [section, '## ' + name, 'License: BSD-3-Clause'].join('\n')
    const grant = 'Our project is licensed under Apache-2.0.'
    expect(rank(appendix).results).toEqual([])
    expect(structuredClone(rank(project + '\n\n' + appendix))).toEqual(
      structuredClone(rank(project)),
    )
    const direct = rank(grant)
    expect(direct.results[0]?.licenseId).toBe('Apache-2.0')
    expect(structuredClone(rank(appendix + '\n\n' + grant))).toEqual(
      structuredClone(direct),
    )
  })

  it('requires structural evidence before removing a third-party notice', () => {
    const section = '# Third-Party Notices'
    const ids = new Set(['MIT', 'ISC'])
    const scoped = (input: string) =>
      withoutBundledLicenseSections(input, ids, () => false)
    const inventory = [section, 'MIT, ISC', '#SPDX-License-Identifier: ISC']
    expect(scoped([project, ...inventory].join('\n\n')).trim()).toBe(project)
    for (const input of [
      [section, project],
      [section, '## `foo`, project terms', project],
      [section, '## foo![badge](icon.png)', project],
      ['# See Third-Party Notices', dependency],
      ['See the Third-Party Notices.', dependency],
      ['Third-Party Notices', dependency],
    ]) {
      const original = input.join('\n\n')
      expect(scoped(original)).toBe(original)
    }
  })

  it.each([
    '# Third-Party Notices',
    '# Third Party Notices',
    '# **Third-Party Notices**',
    '# **Third** Party *Notices*',
    '# Third [Party](./policy) Notices',
    '# Th**ird** Party Notices',
    '**Bundled** `dependencies`\n--------------------------',
  ])('uses the visible section title and package evidence: %s', (title) => {
    const record = [title, '### dep', packageSpdx].join('\n')
    expect(spdxLineExpressions(record)).toEqual([])
    expect(rank(record).results).toEqual([])
    for (const tail of ['', projectRestriction]) {
      const input = [project, record, tail].join('\n\n')
      expect(spdxLineExpressions(input)).toEqual(['MIT'])
      expect(structuredClone(rank(input))).toEqual(
        structuredClone(rank([project, tail].join('\n\n'))),
      )
    }
    const noPackage = [title, packageSpdx].join('\n\n')
    expect(spdxLineExpressions(noPackage)).toEqual(['Apache-2.0'])
    expect(rank(noPackage).spdxExpression).toBe('Apache-2.0')
  })

  it('skips Markdown parsing for a mention in ordinary prose', () => {
    expect(
      bundledNoticeCue('See the third party notices.\n## dep\n' + packageSpdx),
    ).toBe(false)
  })

  it.each([
    'See the **Third Party Notices**.',
    '**Third Party Notices**',
    '# See the **Third Party Notices**',
    '# Third [policy](Third-Party-Notices) Notices',
  ])('keeps declarations after non-section text: %s', (text) => {
    const input = [text, '## dep', packageSpdx].join('\n')
    expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    expect(rank(input).spdxExpression).toBe('Apache-2.0')
  })

  it('distinguishes the project source code from its bundled source', () => {
    const prefix =
      project + '\n# Third-Party Notices\n## `parse5`\nLicense: MIT\n\n'
    const restriction = (owner: string) =>
      'Commercial use of ' + owner + ' is prohibited.'
    for (const owner of ["our project's code", "our project's source code"]) {
      const direct = rank(project + '\n' + restriction(owner))
      expect(direct.results).toEqual([])
      expect(rank(prefix + restriction(owner))).toEqual(direct)
    }
    for (const owner of ["parse5's source code", "our project's dependency"]) {
      expect(structuredClone(rank(prefix + restriction(owner)))).toEqual(
        structuredClone(rank(project)),
      )
    }
  })

  it('keeps nested project terms without adopting a quoted list item', () => {
    const note = '- Package terms:\n  - > ' + projectRestriction
    const scoped = (list: string) =>
      rank([project, bundle, dependency, list].join('\n\n'))
    expect(scoped(note).results[0]?.licenseId).toBe('MIT')
    expect(scoped(note + '\n  - ' + projectRestriction)).toMatchObject({
      inputType: 'mixed-license-text',
      results: [],
    })
  })

  it('ranks a project declaration in a list just like a standalone paragraph', () => {
    const grant = 'This project is licensed under the ISC License.'
    const inNotice = (prose: string) =>
      rank([bundle, dependency, prose].join('\n\n'))
    const paragraph = inNotice(grant)
    expect(paragraph.results[0]?.licenseId).toBe('ISC')
    expect(inNotice('- ' + grant)).toEqual(paragraph)
    const citation = '- The package notice reads: "' + grant + '"'
    expect(inNotice(citation).results).toEqual([])
    expect(inNotice(citation + '\n- ' + grant)).toEqual(paragraph)
  })

  it('attributes a quoted grant to the speaker, with or without a core license', () => {
    const grant = '"This project is licensed under the Apache-2.0 License."'
    const appendix = [bundle, '## foo\nLicense: ISC'].join('\n\n')
    const citation =
      appendix + '\n\n- Our project bundles foo, whose notice reads: ' + grant
    expect(rank(citation).results).toEqual([])
    expect(rank(project + '\n\n' + citation)).toMatchObject({
      spdxExpression: 'MIT',
      results: [{ licenseId: 'MIT' }],
    })
    const adoption = 'Our project adopts this notice: ' + grant
    const direct = rank(adoption)
    expect(direct.results[0]?.licenseId).toBe('Apache-2.0')
    expect(structuredClone(rank(appendix + '\n\n- ' + adoption))).toEqual(
      structuredClone(direct),
    )
  })

  it.each(['\n', '\n\n'])(
    'switches to a package label before its license field (%j)',
    (gap) => {
      const item =
        '- Our project:\n\n  Package foo:' + gap + '  License: Apache-2.0'
      expect(
        rank([project, bundle, '## foo\nLicense: ISC', item].join('\n\n')),
      ).toMatchObject({
        spdxExpression: 'MIT',
        results: [{ licenseId: 'MIT', confidence: 'Exact' }],
      })
    },
  )

  it.each([
    ['Our project adopts this notice:', true],
    ['Our project adopts this notice.', true],
    ['Our project adopts these terms.', true],
    ['Our project bundles foo, whose license states:', false],
    ['Our project bundles foo. Its notice reads:', false],
    ['Our project bundles foo. Foo adopts this notice.', false],
    ['Our project mentions this notice.', false],
  ])(
    'uses only the immediate introduction to a quoted grant: %s',
    (intro, own) => {
      const quote = '"This project is licensed under the Apache-2.0 License."'
      const grant = intro + ' ' + quote
      const appendix = [bundle, '## foo\nLicense: ISC', '- ' + grant].join(
        '\n\n',
      )
      const result = rank(project + '\n\n' + appendix)
      if (own) {
        expect(rank(appendix).results[0]?.licenseId).toBe('Apache-2.0')
        expect(result.results[0]?.licenseId).toBe('Apache-2.0')
        expect(structuredClone(result)).toEqual(
          structuredClone(rank(project + '\n\n' + grant)),
        )
      } else {
        expect(rank(appendix).results).toEqual([])
        expect(result).toMatchObject({
          spdxExpression: 'MIT',
          results: [{ licenseId: 'MIT', confidence: 'Exact' }],
        })
      }
    },
  )

  it.each([
    ['- Our project:\n\n  Commercial use is prohibited.', true],
    ['- Our project:\n\n  "Commercial use is prohibited."', true],
    ["- Commercial use of this project's code is prohibited.", true],
    ["- Commercial use of this project's dependencies is prohibited.", false],
    ['- Our project:\n- Commercial use is prohibited.', false],
    ['- Our project:\n  - Commercial use is prohibited.', false],
    ['- Our project bundles foo:\n\n  Commercial use is prohibited.', false],
    [
      '- Our project:\n\n  Package foo:\n\n  Commercial use is prohibited.',
      false,
    ],
    [
      '- Our project:\n\n  Its dependency states: "Commercial use is prohibited."',
      false,
    ],
  ])('bounds the project owner within a list item: %s', (list, restricted) => {
    const result = rank([project, bundle, dependency, list].join('\n\n'))
    if (restricted) {
      expect(result).toMatchObject({
        inputType: 'mixed-license-text',
        results: [],
      })
    } else {
      expect(result).toMatchObject({
        spdxExpression: 'MIT',
        results: [{ licenseId: 'MIT' }],
      })
    }
  })

  it('does not extend a package group to a prose heading', () => {
    const group = '## foo@1.0.0, @scope/bar\nLicense: BSD-3-Clause'
    const terms = '## foo, project terms\nCommercial use is prohibited.'
    expect(rank([project, bundle, group, terms].join('\n\n'))).toMatchObject({
      inputType: 'mixed-license-text',
      results: [],
    })
  })

  it.each(['-', '1.'])('checks the speaker of each %s list item', (marker) => {
    const quote = '"Commercial use is prohibited."'
    const foreign =
      'Our project bundles example, whose license states: ' + quote
    const own = 'Our project, whose license states: ' + quote
    const inList = (...items: string[]) =>
      rank(
        [
          project,
          bundle,
          dependency,
          items.map((item) => marker + ' ' + item).join('\n'),
        ].join('\n\n'),
      )
    expect(inList(foreign)).toMatchObject({
      spdxExpression: 'MIT',
      results: [{ licenseId: 'MIT' }],
    })
    for (const restriction of [projectRestriction, own]) {
      expect(inList(foreign, restriction)).toMatchObject({
        inputType: 'mixed-license-text',
        results: [],
      })
    }
  })

  it('keeps a package license field with its owner despite a project usage note', () => {
    const record = '## example\nLicense: BSD-3-Clause\nUsed by our project.'
    const appendix = [bundle, record].join('\n\n')
    expect(rank(appendix).results).toEqual([])
    expect(structuredClone(rank(project + '\n\n' + appendix))).toEqual(
      structuredClone(rank(project)),
    )
    expect(
      rank([project, bundle, record + '\n' + projectRestriction].join('\n\n')),
    ).toMatchObject({
      inputType: 'mixed-license-text',
      results: [],
    })
  })

  it.each(['\n', '\n\n'])(
    'attributes prose after package metadata independently of the gap (%j)',
    (gap) => {
      const grant = 'Our project is licensed under Apache-2.0.'
      const record = project + '\n# Bundled dependencies\n## foo\nLicense: ISC'
      const afterFields = (prose: string) =>
        structuredClone(rank(record + gap + prose))
      const standalone = (prose: string) =>
        structuredClone(rank(project + '\n' + prose))
      const direct = standalone(grant)
      expect(direct).toMatchObject({
        inputType: 'mixed-license-text',
        spdxExpression: 'MIT',
        results: [{ licenseId: 'Apache-2.0' }],
      })
      expect(afterFields(grant)).toEqual(direct)
      const packageGrant = 'Foo is licensed under Apache-2.0.'
      expect(afterFields('By: Foo\nRepository: foo\n' + grant)).toEqual(direct)
      for (const assertion of [
        'Our project bundles foo and is licensed under Apache-2.0.',
        'Our project bundles foo and\nis licensed under Apache-2.0.',
        'Our project adopts this notice. "' + grant + '"',
      ]) {
        const expected = standalone(assertion)
        expect(expected.results[0]?.licenseId).toBe('Apache-2.0')
        expect(afterFields(assertion)).toEqual(expected)
      }
      const restriction = 'Commercial use by our project is prohibited.'
      expect(afterFields(restriction)).toEqual(standalone(restriction))
      expect(afterFields(packageGrant + '\n' + restriction)).toEqual(
        standalone(restriction),
      )

      for (const note of [
        packageGrant + '\nOur project uses foo.',
        'Our project uses foo.\n' + packageGrant,
        packageGrant + ' This repository documents the dependency.',
        '- Our project uses foo. ' + packageGrant,
        'Foo is licensed under Apache-2.0 for use in our project.',
        'Used by our project.\nFoo is licensed under Apache-2.0.',
        'Our project bundles foo, whose notice reads: "' + grant + '"',
        'By: ' + grant + '\nRepository: foo',
      ]) {
        expect(afterFields(note)).toEqual(structuredClone(rank(project)))
      }
    },
  )

  it.each([
    ['"', '"'],
    ['“', '”'],
  ])(
    'uses the speaker introducing a restriction in %s%s quotes',
    (open, close) => {
      const quote = open + 'Commercial use is prohibited.' + close
      const own = 'Our project has this restriction: ' + quote
      const external = 'Our project bundles example. Its notice reads: ' + quote
      const direct = rank(project + '\n\n' + own)
      expect(direct).toMatchObject({
        inputType: 'mixed-license-text',
        results: [],
      })
      expect(rank([project, bundle, own, dependency].join('\n\n'))).toEqual(
        direct,
      )
      expect(
        rank([project, bundle, external, dependency].join('\n\n')),
      ).toMatchObject({
        spdxExpression: 'MIT',
        results: [{ licenseId: 'MIT', confidence: 'Exact' }],
      })
    },
  )

  it.each([
    '"Commercial use is prohibited."',
    '“Commercial use is prohibited.”',
  ])('keeps a quoted license with the introduced package: %s', (quote) => {
    const foreign =
      'Our project bundles example, whose license states: ' + quote
    const own = 'Our project, whose license states: ' + quote
    const inNotice = (paragraph: string) =>
      rank([project, bundle, paragraph, dependency].join('\n\n'))
    expect(inNotice(foreign)).toMatchObject({
      spdxExpression: 'MIT',
      results: [{ licenseId: 'MIT', confidence: 'Exact' }],
    })
    expect(inNotice(own).results).toEqual([])
    expect(inNotice(foreign + ' ' + projectRestriction).results).toEqual([])
  })

  it.each([projectRestriction, 'Our project is for non-commercial use only.'])(
    'keeps an independent project term before a package: %s',
    (term) => {
      const expected = rank(project + '\n\n' + term)
      expect(expected.results).toEqual([])
      expect(expected.inputType).toBe('mixed-license-text')
      expect(
        rank(
          [project, '# Bundled dependencies', term, dependency].join('\n\n'),
        ),
      ).toEqual(expected)
    },
  )

  it('keeps an unquoted project term after the last real Vitest package', () => {
    const core = vitestLicense.split(bundle)[0]
    const expected = rank(core + '\n\n' + projectRestriction)
    expect(expected.inputType).toBe('mixed-license-text')
    expect(expected.results).toEqual([])
    expect(rank(vitestLicense + '\n\n' + projectRestriction)).toEqual(expected)
  })

  it.each([
    '> ' + projectRestriction,
    'The dependency notice reads: "' + projectRestriction + '"',
    'The dependency notice reads: “' + projectRestriction + '”',
    'Our project bundles example. Its notice reads: “' +
      projectRestriction +
      '”',
  ])('does not adopt a package quotation: %s', (quotation) => {
    expect(
      rank([project, bundle, dependency, quotation].join('\n\n')),
    ).toMatchObject({
      spdxExpression: 'MIT',
      results: [{ licenseId: 'MIT', confidence: 'Exact' }],
    })
  })

  it('does not attribute an ownerless restriction to a later package', () => {
    const core = vitestLicense.split(bundle)[0]
    const unknownOwner = 'Commercial use is prohibited.'
    expect(
      rank([core, bundle, unknownOwner, dependency].join('\n\n')).results,
    ).toEqual([])
  })

  it('does not assign a new ownerless paragraph to a completed package quotation', () => {
    const input = [vitestLicense, 'Commercial use is prohibited.'].join('\n\n')
    expect(rank(input).results).toEqual([])
  })
  it('ranks the complete Vitest distribution notice like its core license', () => {
    const core = rank(vitestLicense.split(bundle)[0])
    expect(core.results[0]?.licenseId).toBe('MIT')
    expect(rank(vitestLicense)).toEqual(core)
  })

  it('does not pair a package declaration with a different owner', () => {
    expect(
      structuredClone(rank([project, bundle, dependency].join('\n'))),
    ).toEqual(structuredClone(rank(project)))
  })

  it('does not promote a dependency-only declaration', () => {
    expect(rank([bundle, dependency].join('\n')).results).toEqual([])
    expect(rank('License: BSD-3-Clause').results[0]?.licenseId).toBe(
      'BSD-3-Clause',
    )
  })

  it('keeps competing project terms after a bundled section', () => {
    const later = '# Project license\nSPDX-License-Identifier: BSD-3-Clause'
    const competing = rank([project, later].join('\n'))
    expect(competing.spdxExpression).toBe('MIT AND BSD-3-Clause')
    expect(rank([project, bundle, dependency, later].join('\n'))).toEqual(
      competing,
    )
  })

  it('applies a restriction only when its section belongs to the project', () => {
    const core = vitestLicense.split(bundle)[0]
    const restriction = 'Commercial use is prohibited.'
    const appendix = '## Bundled dependencies:\n### example\n'
    const later = '# Project terms\n' + restriction
    expect(rank(core + appendix + restriction)).toEqual(rank(core))
    const restricted = rank(core + later)
    expect(restricted.inputType).toBe('mixed-license-text')
    expect(restricted.results).toEqual([])
    expect(rank(core + appendix + restriction + '\n' + later)).toEqual(
      restricted,
    )
  })

  it('does not open a section for a mention in prose', () => {
    expect(
      rank('See also the bundled dependencies.\n' + project),
    ).toMatchObject({ spdxExpression: 'MIT', results: [{ licenseId: 'MIT' }] })
  })

  it.each(['#!/bin/sh', '#!/usr/bin/env python3', ''])(
    'keeps a real SPDX comment after heading-like comments (%s)',
    (preamble) => {
      for (const heading of ['# Build notes', '# Bundled dependencies']) {
        const input = [
          preamble,
          heading,
          '## helper',
          '#SPDX-License-Identifier: MIT',
        ].join('\n')
        expect(rank(input)).toMatchObject({
          spdxExpression: 'MIT',
          results: [{ licenseId: 'MIT' }],
        })
      }
    },
  )

  it('keeps a project restriction after a heading-like shell comment', () => {
    for (const heading of ['# Build notes', '# Bundled dependencies']) {
      const input = [
        '#!/bin/sh',
        '# ' + project,
        heading,
        '## helper',
        '    # This project is for non-commercial use only.',
      ].join('\n')
      expect(rank(input)).toMatchObject({
        inputType: 'mixed-license-text',
        results: [],
      })
    }
  })

  it('does not treat a Python tuple as a Markdown license inventory', () => {
    const section =
      '# Bundled dependencies\nMIT, ISC\n\n#SPDX-License-Identifier: MIT'
    expect(rank(section).results).toEqual([])
    expect(
      rank('#!/usr/bin/env python3\nMIT, ISC = 1, 2\n' + section),
    ).toMatchObject({
      spdxExpression: 'MIT',
    })
  })

  it('preserves both source comments around a tuple of bound names', () => {
    const header = '# SPDX-License-Identifier: ISC'
    const tail = 'MIT, ISC\n\n#SPDX-License-Identifier: MIT'
    for (const bindings of ['MIT, ISC = 1, 2', 'MIT = 1\n\nISC = 2']) {
      const source = (heading: string) =>
        [header, bindings, heading, tail].join('\n')
      const baseline = rank(source('# Build notes'))
      expect(baseline.spdxExpression).toBe('ISC AND MIT')
      for (const title of ['# Third Party Notices', '# Third-Party Notices']) {
        expect(spdxLineExpressions(source(title))).toEqual(['ISC', 'MIT'])
        expect(rank(source(title))).toEqual(baseline)
      }
    }
  })

  it('retains independent evidence for a real notice inventory or package', () => {
    const header = '# SPDX-License-Identifier: ISC'
    const title = '# **Third Party Notices**'
    const inventory = 'MIT, ISC\n\n#SPDX-License-Identifier: MIT'
    const bindings = 'MIT, ISC = 1, 2'
    for (const [prefix, record] of [
      ['left, right = 1, 2', inventory],
      ['```python\n' + bindings + '\n```', inventory],
      [bindings, 'Bundled licenses:\n' + inventory],
    ]) {
      const input = [header, prefix, title, record].join('\n')
      expect(spdxLineExpressions(input)).toEqual(['ISC', 'MIT'])
      expect(rank(input).spdxExpression).toBe('ISC')
    }
    const explicit = [header, bindings, title, '## **dep**', packageSpdx].join(
      '\n',
    )
    expect(spdxLineExpressions(explicit)).toEqual(['ISC'])
    expect(rank(explicit).spdxExpression).toBe('ISC')
  })

  it('uses the later core body for eager and transported lazy diffs', () => {
    const core = vitestLicense.split(bundle)[0]
    const input = [bundle, dependency, core].join('\n')
    const expected = rankLicenses(core, licenses).results[0]
    expect(expected.licenseId).toBe('MIT')
    expect(expected.diffSegments?.length).toBeGreaterThan(0)
    const eager = rankLicenses(input, licenses).results[0]
    expect(eager.diffSegments).toEqual(expected.diffSegments)
    const lazy = rank(input)
    const transported = structuredClone({
      response: lazy,
      diffInputs: diffInputsForWorkerResponse(lazy.results, input),
    })
    const restored = restoreWorkerResponseDiffInputs(
      transported.response,
      transported.diffInputs,
    )
    for (const result of [eager, lazy.results[0], restored.results[0]]) {
      expect(diffForResult(input, result, licenses)).toBe(expected.diff)
      expect(diffSegmentsForResult(input, result, licenses)).toEqual(
        expected.diffSegments,
      )
    }
  })
})
