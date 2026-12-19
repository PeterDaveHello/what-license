import { describe, expect, it } from 'vitest'
import { diffForResult, rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'
import lgpl from './fixtures/LGPL-3.0.txt?raw'

const lgplHttps = lgpl.replace('<http://fsf.org/>', '<https://fsf.org/>')

function rankBody(body: string, id = 'MIT') {
  return rankLicenses(`SPDX-License-Identifier: ${id}\n\n${body}`, licenses, {
    includeDiffs: false,
  })
}

describe('standalone LGPL-3.0 without an SPDX header', () => {
  it.each([lgpl, lgplHttps])(
    'keeps both grants and their diffs (%#)',
    (body) => {
      const eager = rankLicenses(body, licenses)
      const lazy = rankLicenses(body, licenses, { includeDiffs: false })
      for (const response of [eager, lazy]) {
        expect(response.spdxExpression).toBeUndefined()
        expect(response.results.map((result) => result.licenseId)).toEqual([
          'LGPL-3.0-only',
          'LGPL-3.0-or-later',
        ])
        expect(response.inputType).toBe('full-license-text')
        for (const result of response.results) {
          expect(result).toMatchObject({
            inputType: 'full-license-text',
            confidence: 'Possible',
            flags: { needsManualReview: true },
          })
        }
      }
      for (const [index, result] of lazy.results.entries()) {
        expect(result.diff).toBeUndefined()
        expect(eager.results[index].diff).toBeTruthy()
        expect(diffForResult(body, result, licenses)).toBe(
          eager.results[index].diff,
        )
      }
    },
  )

  it.each([
    ['a scoped body', `Third-party notices:\n\n${lgpl}`],
    [
      'an abridged copy',
      lgpl.replace(/^You may convey a covered work .*$/m, ''),
    ],
    ['an incomplete copy', lgpl.slice(0, lgpl.lastIndexOf('\nIf the Library'))],
    ['a section excerpt', lgpl.slice(lgpl.indexOf('6. Revised Versions'))],
  ])('does not recognize %s as the complete license', (_, body) => {
    const response = rankLicenses(body, licenses, { includeDiffs: false })
    expect(response.inputType).toBe('license-header')
    expect(response.results.map((result) => result.licenseId)).toEqual([
      'LGPL-3.0-only',
      'LGPL-3.0-or-later',
    ])
  })
})

describe('SPDX conflicts with standalone LGPL-3.0 supplemental terms', () => {
  it.each([lgpl, lgplHttps])('reports both ambiguous variants (%#)', (body) => {
    const response = rankBody(body)
    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('MIT')
    expect(response.message).toContain(
      'conflicts with the detected license text',
    )
    expect(response.results.map((result) => result.licenseId)).toEqual([
      'LGPL-3.0-only',
      'LGPL-3.0-or-later',
    ])
    for (const result of response.results) {
      expect(result.confidence).toBe('Possible')
      expect(result.flags.needsManualReview).toBe(true)
    }
  })

  it.each(['LGPL-3.0-only', 'LGPL-3.0-or-later'])(
    'does not contradict an explicit %s header',
    (id) => {
      for (const body of [lgpl, lgplHttps]) {
        expect(rankBody(body, id).inputType).toBe('spdx-expression')
      }
    },
  )

  it.each([
    ['a section excerpt', lgpl.slice(lgpl.indexOf('6. Revised Versions'))],
    ['an incomplete copy', lgpl.slice(0, lgpl.lastIndexOf('\nIf the Library'))],
    ['a third-party body', `Third-party notices:\n\n${lgpl}`],
    ['a third-party HTTPS copy', `Third-party notices:\n\n${lgplHttps}`],
    [
      'incomplete HTTPS terms',
      lgplHttps.slice(0, lgplHttps.lastIndexOf('\nIf the Library')),
    ],
    [
      'a different copyright URL',
      lgplHttps.replace('https://fsf.org/', 'https://example.org/'),
    ],
  ])('does not report %s as a project license', (_, body) => {
    expect(rankBody(body).inputType).toBe('spdx-expression')
  })
})

describe('SPDX conflicts with affirmative alternate license declarations', () => {
  const alternate = 'This project is licensed under Apache-2.0 OR BSD-3-Clause.'

  it.each([
    ['GPL-2.0-or-later', 'GPL-2.0+'],
    ['GPL-2.0-only', 'GPL-2.0'],
  ])('keeps %s for a compatible legacy body ID %s', (id, legacy) => {
    const response = rankBody(`This project is licensed under ${legacy}.`, id)
    expect(response.results[0]).toMatchObject({
      licenseId: id,
      confidence: 'Exact',
    })
  })

  it('does not equate a plus-form ID with an only header', () => {
    const response = rankBody('License: GPL-2.0+', 'GPL-2.0-only')
    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toEqual([])
    expect(response.message).toContain('manual review')
  })

  it.each([
    'GPL-2.0+ WITH Classpath-exception-2.0',
    'GPL-2.0+ AND Apache-2.0',
    'GPL-2.0+ OR Beerware',
  ])('does not discard the other operand of %s', (value) => {
    const response = rankBody(
      `This project is licensed under ${value}.`,
      'GPL-2.0-or-later',
    )
    expect(response.results).toEqual([])
    expect(response.message).toContain('manual review')
  })

  it.each([
    'Apache-2.0 WITH BSD-3-Clause',
    'Apache-2.0 AND',
    'Apache-2.0 AND Classpath-exception-2.0',
    'GPL-2.0+ WITH Apache-2.0',
    'GPL-2.0+ AND',
  ])('does not report malformed %s as a valid alternate grant', (value) => {
    const response = rankBody(`This project is licensed under ${value}.`)
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })

  it.each([
    'For educational purposes only.',
    'Distribution of this software requires prior written permission.',
    'Permission is hereby denied to use this software.',
    'Copyright 2024 acme\n\nFor educational purposes only.\n\nRelease notes',
  ])('preserves the restrictive preamble: %s', (intro) => {
    for (const declaration of [alternate, alternate.replace(' OR ', ' AND ')]) {
      const response = rankBody(`${intro}\n\n${declaration}`)
      expect(response.spdxExpression).toBe('MIT')
      expect(response.inputType).toBe('mixed-license-text')
      expect(response.results).toEqual([])
      expect(response.message).toContain('restrictive license text')
    }
  })

  it('keeps rankable alternatives after a standalone copyright line', () => {
    const response = rankBody(`Copyright 2024 Acme\n${alternate}`)
    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results.map((result) => result.licenseId)).toEqual([
      'Apache-2.0',
      'BSD-3-Clause',
    ])
  })

  it('withholds candidates for a conjunction after copyright metadata', () => {
    const response = rankBody(
      `Copyright 2024 Acme\n${alternate.replace(' OR ', ' AND ')}`,
    )
    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toEqual([])
    expect(response.message).toContain('manual review')
  })

  it.each([
    'Copyright 2021-2023 acme contributors\nCopyright (c) 2024 another team\n',
    'Copyright 2024 example corp.\n',
    'This repository contains a command-line calculator.\n\n',
    'This repository contains educational material.\n\n',
    'This package is a command-line tool.\n\n',
    'Release notes\n\nCopyright 2020-2024 acme\n',
  ])('recognizes an independent project declaration after %j', (intro) => {
    expect(rankBody(intro + alternate).results.map((r) => r.licenseId)).toEqual(
      ['Apache-2.0', 'BSD-3-Clause'],
    )
    const conjunction = rankBody(intro + alternate.replace(' OR ', ' AND '))
    expect(conjunction.results).toEqual([])
    expect(conjunction.message).toContain('manual review')
  })

  it.each([
    `Third-party notices:\nCopyright 2024 Acme\n${alternate}`,
    `Copyright 2024 Acme\nThird-party notices:\n${alternate}`,
    `Copyright 2024 Acme\nFor example:\n${alternate}`,
    `Copyright 2024 Acme, for example:\n${alternate}`,
    `These are historical examples.\n\n${alternate}`,
    `If this proposal is adopted.\n\n${alternate}`,
    `Copyright 2024 acme if adopted\n${alternate}`,
    `Copyright 2024 acme, formerly under review\n${alternate}`,
    `Copyright 2024 acme third-party notices\n${alternate}`,
    `This package is a bundled dependency.\n\n${alternate}`,
    `This package is a dependency.\n\n${alternate}`,
    `Hypothetical wording.\n\n${alternate}`,
    `Was this the proposed wording?\n\n${alternate}`,
    'General information.\n\nLicensed under Apache-2.0 OR BSD-3-Clause.',
    `Copyright 2024 Acme\n${alternate.slice(0, -1)}?`,
    'Copyright 2024 Acme\nThe bundled library is licensed under Apache-2.0 OR BSD-3-Clause.',
  ])('keeps metadata from erasing context (%#)', (body) => {
    expect(rankBody(body).results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })

  it('keeps a competing declaration on a copyright line', () => {
    const response = rankBody(
      `Copyright 2024 Acme. Licensed under ISC.\n${alternate}`,
    )
    expect(response.results.map((result) => result.licenseId)).toContain('ISC')
  })

  it.each([
    [
      'This project is licensed under Apache-2.0 OR BSD-3-Clause.',
      ['Apache-2.0', 'BSD-3-Clause'],
    ],
    ['This file is dual-licensed under MIT OR Apache-2.0.', ['Apache-2.0']],
    [
      'This software is licensed under the Apache License, Version 2.0 instead.',
      ['Apache-2.0'],
    ],
    ['Licensed under the Apache License Version 2.0 instead.', ['Apache-2.0']],
  ] as const)('reports the undeclared alternatives in %s', (body, ids) => {
    const response = rankBody(body)
    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('MIT')
    expect(response.results.map((result) => result.licenseId)).toEqual(ids)
    for (const result of response.results)
      expect(result.confidence).toBe('Likely')
  })

  it.each([
    'The bundled library is licensed under Apache-2.0 OR BSD-3-Clause.',
    'This project was previously licensed under Apache-2.0 OR BSD-3-Clause.',
    'This project could be licensed under Apache-2.0 OR BSD-3-Clause.',
    'This project is licensed under Apache-2.0 OR BSD-3-Clause?',
    'Example: This project is licensed under Apache-2.0 OR BSD-3-Clause.',
    'Is this software licensed under the Apache License, Version 2.0 instead?',
    'The bundled library is licensed under the Apache License, Version 2.0 instead.',
    'This software was previously licensed under the Apache License, Version 2.0 instead.',
  ])('does not treat contextual prose as a declaration: %s', (body) => {
    expect(rankBody(body).inputType).toBe('spdx-expression')
  })

  it.each([
    'This project is not licensed under Apache-2.0 OR BSD-3-Clause.',
    'This software is not licensed under the Apache License, Version 2.0 instead.',
  ])('does not promote a denied license: %s', (body) => {
    const ids = rankBody(body).results.map((result) => result.licenseId)
    expect(ids).not.toContain('Apache-2.0')
    expect(ids).not.toContain('BSD-3-Clause')
  })

  it.each([
    'Apache-2.0 OR Beerware',
    'MIT OR Beerware',
    'MIT\nOR Beerware',
    'Beerware',
    'Apache-2.0 AND BSD-3-Clause',
    'MIT AND Apache-2.0',
    '(MIT OR Apache-2.0) AND BSD-3-Clause',
    'MIT WITH Classpath-exception-2.0',
    'MIT OR LicenseRef-Internal',
    'Apache-2.0 OR BSD-3-Clause OR ISC OR Zlib OR 0BSD OR MPL-2.0',
  ])('withholds incomplete or inseparable SPDX candidates: %s', (value) => {
    const response = rankBody(`This project is licensed under ${value}.`)
    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('MIT')
    expect(response.results).toEqual([])
    expect(response.message).toContain('manual review')
  })

  it.each([
    'A dependency is licensed under Apache-2.0 OR Beerware.',
    'This project was formerly licensed under MIT AND Apache-2.0.',
    'Example: This project is licensed under MIT WITH Classpath-exception-2.0.',
    'This project is licensed under Apache-2.0 AND BSD-3-Clause?',
    'This project is licensed under Apache-2.0 OR another agreement.',
    'This project is licensed under coffee OR tea.',
    'This project is licensed under MIT OR coffee.',
    'This project is licensed under MIT OR MIT.',
  ])('retains the header without a competing assertion: %s', (body) => {
    expect(rankBody(body).results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })
})
