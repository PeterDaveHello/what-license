import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'

const declaration = 'SPDX-License-Identifier: MIT'
const mit = licenses.find((entry) => entry.licenseId === 'MIT')!.text
const contexts = [
  { name: 'SPDX', wrap: (tail: string) => `${declaration}\n${tail}` },
  { name: 'license label', wrap: (tail: string) => `License: MIT\n${tail}` },
  {
    name: 'source comment',
    wrap: (tail: string) =>
      `/* ${declaration} */\nconst value = 1; /* ${tail} */`,
  },
]

describe('project-scoped use restrictions', () => {
  for (const { name, wrap } of contexts) {
    it.each([
      'Use of this software is restricted to internal use.',
      'Usage of this software is limited to personal use.',
      'Distribution of our project is restricted to approved recipients.',
      'Redistribution of the source code is limited to internal use.',
      'The use of this software is restricted to internal use.',
      'Use of our primary project has been restricted to internal use.',
      'Use of this source file is restricted to internal use.',
      'Use of this software has been limited to personal use.',
      'Use of this software restricted to internal use.',
      'Use is restricted to internal use.',
      'Third-party notices:\nUse of our project is restricted to internal use.',
      'Use of this software is restricted to internal use, but it was unrestricted in previous versions.',
      'Use of this software is restricted to internal use, but the bundled dependency is unrestricted.',
      'If use of this software is restricted to internal use, contact the author. Use of our project is restricted to internal use.',
    ])(`rejects the current restriction in ${name}: %s`, (tail) => {
      expect(
        rankLicenses(wrap(tail), licenses, { includeDiffs: false }).results,
      ).toEqual([])
    })

    it.each([
      'Use of this software is not restricted to internal use.',
      'Use of this software has not been restricted to internal use.',
      'Use of the bundled dependency is restricted to internal use.',
      'Use of this software cache is restricted to internal use.',
      "Use of this software's name is restricted to internal use.",
      'If use of this software is restricted to internal use, contact the author.',
      'It is not true that use of this software is restricted to internal use.',
      'Use of this software is limited to the extent permitted by applicable law.',
      'Use of this software is unrestricted.',
      'Third-party notices:\nUse of this software is restricted to internal use.',
      'For the bundled dependency, use of this software is restricted to internal use.',
      'Previously, use of this software was restricted to internal use.',
      'Use of this software was restricted to internal use in previous versions.',
    ])(`preserves nonrestrictive project context in ${name}: %s`, (tail) => {
      expect(
        rankLicenses(wrap(tail), licenses, { includeDiffs: false }).results[0],
      ).toMatchObject({ licenseId: 'MIT', flags: { needsManualReview: false } })
    })
  }

  it.each([mit, 'License: MIT'])(
    'rejects an explicit use restriction beside supported license evidence',
    (header) => {
      expect(
        rankLicenses(
          `${header}\nUse of this software is restricted to internal use.`,
          licenses,
          { includeDiffs: false },
        ).results,
      ).toEqual([])
    },
  )

  it('retains existing purpose-prefixed restrictions in SPDX and source input', () => {
    const tail =
      'Internal use of this software is restricted to approved teams.'
    for (const input of [
      `${declaration}\n${tail}`,
      `/* ${declaration} */\nconst value = 1; /* ${tail} */`,
    ]) {
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toEqual([])
    }
  })

  it('does not widen the label path to historical purpose-prefixed notes', () => {
    const input =
      'License: MIT\nInternal use of this software was restricted to approved teams in previous versions.'
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results[0]
        ?.licenseId,
    ).toBe('MIT')
  })

  it.each([
    'const text = "Use of this software is restricted to internal use.";',
    'const Use_of_this_software_is_restricted_to_internal_use = true;',
  ])('does not promote source data into a restriction: %s', (code) => {
    expect(
      rankLicenses(`/* ${declaration} */\n${code}`, licenses, {
        includeDiffs: false,
      }).results[0],
    ).toMatchObject({ licenseId: 'MIT', flags: { needsManualReview: false } })
  })
})
