import { describe, expect, it, vi } from 'vitest'
import { licenses } from '../src/data/licenses.generated'
import randomText from './fixtures/random-text.txt?raw'
import {
  sourceCommentOperands,
  sourceDecrementConditions,
  sourceInterpolationHints,
  sourceLiteralCases,
  sourceProsePrefixes,
  sourceRestrictivePhraseExpressions,
  sourceSideEffectImports,
} from './fixtures/source-code'
import {
  explainNormalizedDiffSegments,
  formatDiffSegments,
} from '../src/core/explain'
import { inputTooLargeMessage, maxInputSize } from '../src/core/constants'
import {
  diffForResult,
  diffInputsForWorkerResponse,
  diffSegmentsForResult,
  rankLicenses,
  restoreWorkerResponseDiffInputs,
} from '../src/core/rank'
import { classifyInput } from '../src/core/classify-input'
import { scoreText, shinglesForInput } from '../src/core/score'

const byId = new Map(
  licenses.map((license) => [license.licenseId, license.text]),
)
const knownIds = new Set(licenses.map((license) => license.licenseId))
const smallInputSizeLimit = 64 * 1024

function requiredLicenseText(licenseId: string): string {
  const text = byId.get(licenseId)
  if (!text) throw new Error(`Missing license fixture: ${licenseId}`)
  return text
}

describe('review follow-up purpose-scoped permission denials', () => {
  const contexts = [
    'SPDX-License-Identifier: MIT',
    'License: MIT',
    'Licensed under the MIT License.',
    requiredLicenseText('MIT'),
  ]
  const denials = [
    'No permission is granted for commercial use.',
    'No license is hereby granted for personal use.',
    'Permission is not granted for research use.',
    'Permission is hereby not granted for commercial distribution.',
    'No license or other permission is granted for commercial use.',
    'No permission is granted for non-commercial use.',
  ]
  for (const [index, context] of contexts.entries()) {
    it.each([
      "No permission is granted for personal use\nof this software's name, and copying is not prohibited\nFor internal use only.",
      "No permission is granted for personal use of this software's name, and copying is not prohibited\nFor internal use only.",
      'No permission is granted for personal use\nof the bundled dependency, and copying is not prohibited\nThis project is for internal use only.',
      'Copyright (c) 2024 Example\nNo permission is granted for commercial use.',
      'No permission is granted for commercial use, and permission is not granted for commercial distribution.',
      'No permission is granted for commercial use. Contact the author.',
    ])(`keeps compound denial statement boundaries ${index}: %s`, (tail) => {
      expect(
        rankLicenses(context + '\n' + tail, licenses, {
          includeDiffs: false,
        }).results,
      ).toHaveLength(0)
    })
    it(`finishes the final denial predicate before later restrictions ${index}`, () => {
      const input =
        context +
        "\nNo permission is granted for personal use of this software's name, and no permission is granted for commercial use\nof this software's name"
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results[0],
      ).toMatchObject({
        licenseId: 'MIT',
        flags: { needsManualReview: false },
      })
      expect(
        rankLicenses(input + '\nFor internal use only.', licenses, {
          includeDiffs: false,
        }).results,
      ).toHaveLength(0)
    })
    it(`preserves existing results after a benign third-party compound ${index}`, () => {
      const response = rankLicenses(
        context +
          '\nNo permission is granted for personal use\nof the bundled dependency, and copying is not prohibited\nFor internal use only.',
        licenses,
        { includeDiffs: false },
      )
      if (index === 1 || index === 2) {
        expect(response.message).toMatch(/^Unknown:/)
        expect(response.results).toHaveLength(0)
      } else {
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
      }
    })
    it.each([', but ', ', however, ', ', yet ', ' but ', ', '])(
      `keeps a wrapped third-party object before a coordinator ${index}: %s`,
      (boundary) => {
        const tail =
          'No permission is granted for commercial use\nof the bundled dependency' +
          boundary +
          'redistribution is prohibited.'
        expect(
          rankLicenses(context + '\n\n' + tail, licenses, {
            includeDiffs: false,
          }).results[0],
        ).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
      },
    )
    it.each([', but ', ' but '])(
      `keeps a strong project reset after a wrapped third-party object ${index}: %s`,
      (boundary) => {
        const tail =
          'No permission is granted for commercial use\nof the bundled dependency' +
          boundary +
          'no permission is granted for commercial use of this project.'
        expect(
          rankLicenses(context + '\n\n' + tail, licenses, {
            includeDiffs: false,
          }).results,
        ).toHaveLength(0)
      },
    )
    it.each(
      ['library', 'package', 'component', 'tool'].flatMap((object) =>
        ['this', 'the', 'our'].map((determiner) => `${determiner} ${object}`),
      ),
    )(
      `keeps direct denial objects distinct from third-party scope ${index}: %s`,
      (object) => {
        const denial = `No permission is granted for commercial use of ${object}.`
        expect(
          rankLicenses(context + '\n\n' + denial, licenses, {
            includeDiffs: false,
          }).results,
        ).toHaveLength(0)
        expect(
          rankLicenses(
            context + '\n\nThird-party notices:\n' + denial,
            licenses,
            {
              includeDiffs: false,
            },
          ).results[0],
        ).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
      },
    )
    it.each([
      'No permission is granted for commercial use\nof the component.',
      'No permission is granted for commercial use of the\ncomponent.',
    ])(
      `keeps a direct component denial across word wraps ${index}: %s`,
      (tail) => {
        expect(
          rankLicenses(context + '\n' + tail, licenses, {
            includeDiffs: false,
          }).results,
        ).toHaveLength(0)
      },
    )
    it.each([
      'No permission is granted for commercial use\nof the bundled dependency\nNo permission is granted for commercial use of this project.',
      'No permission is granted for commercial use of the bundled dependency, but no permission is granted for commercial use of this project.',
      'No permission is granted for commercial use of the bundled dependency, and no permission is granted for commercial use of our repository.',
      'No permission is granted for commercial use of the project\nname\nFor internal use only.',
    ])(
      `keeps explicit project scope after a qualified denial ${index}: %s`,
      (tail) => {
        expect(
          rankLicenses(context + '\n\n' + tail, licenses, {
            includeDiffs: false,
          }).results,
        ).toHaveLength(0)
      },
    )
    it.each([
      "No permission is granted for personal use\nof this software's name, and copying is not prohibited.",
      'No permission is granted for personal use\nof the bundled dependency, and copying is not prohibited.',
      'No permission is granted for commercial use of the project\nname.',
      'No permission is granted for commercial use of this software\nname.',
      'No permission is granted for commercial use\nof our vendored library.',
      'No permission is granted for commercial use\nof this bundled dependency.',
      'No permission is granted for commercial use of the bundled dependency, but redistribution is prohibited.',
      'Third-party notices:\nNo permission is granted for commercial use of this software.',
    ])(
      `keeps completed denial qualification across boundaries ${index}: %s`,
      (tail) => {
        expect(
          rankLicenses(context + '\n\n' + tail, licenses, {
            includeDiffs: false,
          }).results[0],
        ).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
      },
    )
    for (const purpose of ['personal', 'research', 'non-commercial']) {
      it.each([
        `If no permission is granted for ${purpose} use, contact the author.`,
        `It is not true that no permission is granted for ${purpose} use.`,
        `No permission is granted for ${purpose} use of this software's name.`,
        `No permission is granted for ${purpose} use\nof the bundled dependency.`,
        `The bundled dependency: No permission is granted for ${purpose} use.`,
        `If\nno permission is granted for ${purpose}\nuse,\ncontact the author.`,
      ])(`preserves purpose denial qualifiers ${index}: %s`, (tail) => {
        expect(
          rankLicenses(context + '\n\n' + tail, licenses, {
            includeDiffs: false,
          }).results[0],
        ).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
      })
    }
    it.each([
      'No permission is granted for commercial use, and copying is not prohibited.',
      'No permission is granted for commercial use,\nand copying is not prohibited.',
      'Use is permitted for personal use, but no permission is granted for commercial use.',
      'No permission is granted for personal use, and no permission is granted for commercial use.',
      'Redistribution is prohibited, and no permission is granted for commercial use of the bundled dependency.',
      "No permission is granted for commercial use\nof this software's name\nFor internal use only.",
      "No permission is granted for personal use\nof this software's name\nFor internal use only.",
      'No permission is granted for commercial use\nof the bundled dependency\nThis project is for internal use only.',
      "No permission is granted for commercial use of this software's name.\nFor internal use only.",
      "No permission is granted for commercial use of this software's name\n\nFor internal use only.",
    ])(`keeps independent denial restrictions ${index}: %s`, (tail) => {
      expect(
        rankLicenses(context + '\n\n' + tail, licenses, {
          includeDiffs: false,
        }).results,
      ).toHaveLength(0)
    })
    it.each([
      'If no permission is granted for personal use, and copying is prohibited, contact the author.',
      'No permission is granted for personal use of the bundled dependency, and copying is not prohibited.',
      "No permission is granted for personal use of this software's name, and copying is not prohibited.",
    ])(`retains qualified compound denial context ${index}: %s`, (tail) => {
      expect(
        rankLicenses(context + '\n\n' + tail, licenses, {
          includeDiffs: false,
        }).results[0],
      ).toMatchObject({
        licenseId: 'MIT',
        flags: { needsManualReview: false },
      })
    })
    for (const [sentence, restrictive] of [
      ['No permission is granted for commercial use.', true],
      ['Permission is not granted for research use.', true],
      [
        'Permission is hereby not granted for non-commercial distribution.',
        true,
      ],
      ['No permission is granted for commercial use of this project.', true],
      ['No permission is granted for commercial use of this software.', true],
      [
        'If no permission is granted for commercial use, contact the author.',
        false,
      ],
      [
        "No permission is granted for commercial use of this software's name.",
        false,
      ],
      [
        'No permission is granted for commercial use of the bundled dependency.',
        false,
      ],
      [
        'No permission is granted for commercial use of the project name.',
        false,
      ],
      [
        'No permission is granted for personal use of our vendored library.',
        false,
      ],
    ] as const) {
      const words = sentence.split(' ')
      const wrapped = words
        .slice(1)
        .map(
          (_word, offset) =>
            words.slice(0, offset + 1).join(' ') +
            '\n' +
            words.slice(offset + 1).join(' '),
        )
      wrapped.push(words.join('\n'))
      it.each(wrapped)(
        `preserves supported denial meaning across word wraps ${index}: %s`,
        (tail) => {
          const response = rankLicenses(context + '\n\n' + tail, licenses, {
            includeDiffs: false,
          })
          if (restrictive) expect(response.results).toHaveLength(0)
          else {
            expect(response.results[0]).toMatchObject({
              licenseId: 'MIT',
              flags: { needsManualReview: false },
            })
          }
        },
      )
    }
    it.each([
      'No permission is granted\nfor commercial use of this project.',
      'No permission is granted for commercial use\nof this software.',
    ])(
      `preserves an asserted denial before a later object ${index}: %s`,
      (tail) => {
        expect(
          rankLicenses(context + '\n\n' + tail, licenses, {
            includeDiffs: false,
          }).results,
        ).toHaveLength(0)
      },
    )
    it.each(denials)(
      `rejects purpose denial in context ${index}: %s`,
      (tail) => {
        expect(
          rankLicenses(context + '\n\n' + tail, licenses, {
            includeDiffs: false,
          }).results,
        ).toHaveLength(0)
      },
    )
    it.each([
      'Permission is granted for commercial use.',
      'If no permission is granted for commercial use, contact the author.',
      'It is not true that no permission is granted for commercial use.',
      'Previously, no permission was granted for commercial use.',
      'No permission is granted for commercial use of the bundled dependency.',
      "No permission is granted for commercial use of this software's name.",
      'The bundled dependency: No permission is granted for commercial use.',
    ])(`preserves unrelated or unasserted context ${index}: %s`, (tail) => {
      const result = rankLicenses(context + '\n\n' + tail, licenses, {
        includeDiffs: false,
      }).results[0]
      expect(result).toMatchObject({
        licenseId: 'MIT',
        flags: { needsManualReview: false },
      })
    })
    it.each([
      'No permission is granted for commercial\nuse.',
      'No permission\nis granted for commercial use.',
      'Permission is not\ngranted for commercial use.',
      'If\n\nno permission is granted for commercial use.',
      'If.\nNo permission is granted for commercial use.',
    ])(`rejects wrapped or separately asserted denial ${index}: %s`, (tail) => {
      expect(
        rankLicenses(context + '\n\n' + tail, licenses, {
          includeDiffs: false,
        }).results,
      ).toHaveLength(0)
    })
    it.each([
      'If\nno permission is granted for commercial use,\ncontact the author.',
      "No permission is granted for commercial use\nof this software's name.",
      'No permission is granted for commercial use\nof the bundled dependency.',
      'Previously,\nno permission was granted for commercial use.',
      'Third-party notices:\nNo permission is granted for commercial\nuse.',
    ])(`preserves wrapped qualification ${index}: %s`, (tail) => {
      expect(
        rankLicenses(context + '\n\n' + tail, licenses, {
          includeDiffs: false,
        }).results[0],
      ).toMatchObject({
        licenseId: 'MIT',
        flags: { needsManualReview: false },
      })
    })
  }

  it('keeps an explicit SPDX denial when a wrapped object is unresolved', () => {
    expect(
      rankLicenses(
        'SPDX-License-Identifier: MIT\nNo permission is granted\nfor commercial use of WidgetKit.',
        licenses,
        { includeDiffs: false },
      ).results,
    ).toHaveLength(0)
  })

  it('rejects a direct denial immediately after a named header', () => {
    expect(
      rankLicenses(
        'Licensed under the MIT License.\nNo permission is granted for commercial use.',
        licenses,
        { includeDiffs: false },
      ).results,
    ).toHaveLength(0)
  })

  it('preserves an explicit SPDX denial before an unknown of qualifier', () => {
    expect(
      rankLicenses(
        'SPDX-License-Identifier: MIT\nNo permission is granted\nof any kind.',
        licenses,
        { includeDiffs: false },
      ).results,
    ).toHaveLength(0)
  })
})

function isGnuFamilyLicenseId(licenseId: string): boolean {
  return /^(?:AGPL|GPL|LGPL)-/.test(licenseId)
}

function first(input: string) {
  return rankLicenses(input, licenses).results[0]
}

function expectNoExactOrLikelyLicense(input: string, licenseId: string) {
  const response = rankLicenses(input, licenses, { includeDiffs: false })
  expect(
    response.results.some(
      (result) =>
        result.licenseId === licenseId &&
        (result.confidence === 'Exact' || result.confidence === 'Likely'),
    ),
    input,
  ).toBe(false)
}

function expectNoLicensePrefixes(
  response: ReturnType<typeof rankLicenses>,
  prefixes: string[],
) {
  expect(
    response.results.filter((result) =>
      prefixes.some((prefix) => result.licenseId.startsWith(prefix)),
    ),
  ).toHaveLength(0)
}

function asciiInputAtSize(prefix: string, unit: string, size: number): string {
  const available = size - prefix.length
  if (available < 0 || unit.length === 0) {
    throw new Error('Invalid maximum-size test input')
  }
  return (
    prefix +
    unit.repeat(Math.floor(available / unit.length)) +
    '.'.repeat(available % unit.length)
  )
}

function licenseSection(text: string, start: string, end: string): string {
  const startIndex = text.indexOf(start)
  const endIndex = text.indexOf(end, startIndex)
  if (startIndex < 0 || endIndex < 0) {
    throw new Error(`Missing section boundary: ${start}`)
  }
  return text.slice(startIndex, endIndex)
}

function requiredIndex(text: string, marker: string): number {
  const index = text.indexOf(marker)
  if (index < 0) throw new Error(`Missing fixture marker: ${marker}`)
  return index
}

function gplWithAgplSection13(): string {
  const gpl3 = requiredLicenseText('GPL-3.0-only')
  const agpl3 = requiredLicenseText('AGPL-3.0-only')
  return gpl3.replace(
    licenseSection(
      gpl3,
      '13. Use with the GNU Affero General Public License.',
      '14. Revised Versions of this License.',
    ),
    licenseSection(
      agpl3,
      '13. Remote Network Interaction; Use with the GNU General Public License.',
      '14. Revised Versions of this License.',
    ),
  )
}

function reflowFirstPostTermsNewline(text: string): string {
  const marker = 'END OF TERMS AND CONDITIONS'
  const markerEnd = text.indexOf(marker) + marker.length
  if (markerEnd < marker.length) throw new Error('Missing terms marker')
  return (
    text.slice(0, markerEnd) +
    text.slice(markerEnd).replace(String.fromCharCode(10), ' ')
  )
}

function gplWithSplitIdentityAnchors(): string {
  return requiredLicenseText('GPL-3.0-only')
    .replace('GNU GENERAL PUBLIC LICENSE', 'GNU AFFERO GENERAL PUBLIC LICENSE')
    .replace(
      /The Free Software Foundation may publish revised and\/or new versions of the GNU General Public License/g,
      'The Free Software Foundation may publish revised versions of this License',
    )
}

function agplWithGplSection13(): string {
  const gpl3 = requiredLicenseText('GPL-3.0-only')
  const agpl3 = requiredLicenseText('AGPL-3.0-only')
  return agpl3.replace(
    licenseSection(
      agpl3,
      '13. Remote Network Interaction; Use with the GNU General Public License.',
      '14. Revised Versions of this License.',
    ),
    licenseSection(
      gpl3,
      '13. Use with the GNU Affero General Public License.',
      '14. Revised Versions of this License.',
    ),
  )
}

function agplIdentityWithGplPreamble(): string {
  const text = gplWithAgplSection13()
    .replace(/GNU GENERAL PUBLIC LICENSE/g, 'GNU AFFERO GENERAL PUBLIC LICENSE')
    .replace(
      '“This License” refers to version 3 of the GNU General Public License.',
      '“This License” refers to version 3 of the GNU Affero General Public License.',
    )
  const section14 = text.indexOf('14. Revised Versions of this License.')
  if (section14 < 0) throw new Error('Missing GPL identity boundary')
  return (
    text.slice(0, section14) +
    text
      .slice(section14)
      .replace(
        /GNU General Public License/g,
        'GNU Affero General Public License',
      )
  )
}

function agplIdentityWithGplTerms(): string {
  const gpl3 = requiredLicenseText('GPL-3.0-only')
  const text = gpl3
    .replace(/GNU GENERAL PUBLIC LICENSE/g, 'GNU AFFERO GENERAL PUBLIC LICENSE')
    .replace(
      '“This License” refers to version 3 of the GNU General Public License.',
      '“This License” refers to version 3 of the GNU Affero General Public License.',
    )
  const section14 = text.indexOf('14. Revised Versions of this License.')
  if (!gpl3 || section14 < 0) throw new Error('Missing GPL identity boundary')
  return (
    text.slice(0, section14) +
    text
      .slice(section14)
      .replace(
        /GNU General Public License/g,
        'GNU Affero General Public License',
      )
  )
}

function agplSection13Text(): string {
  const agpl3 = byId.get('AGPL-3.0-only') || ''
  return licenseSection(
    agpl3,
    '13. Remote Network Interaction; Use with the GNU General Public License.',
    '14. Revised Versions of this License.',
  )
}

function hasUnpairedSurrogate(text: string): boolean {
  return Array.from(text).some((char) => {
    const codeUnit = char.charCodeAt(0)
    return char.length === 1 && codeUnit >= 0xd800 && codeUnit <= 0xdfff
  })
}

describe('license ranking', () => {
  it(
    'matches every supported complete license text',
    { timeout: 60000 },
    () => {
      for (const license of licenses) {
        const response = rankLicenses(license.text, licenses, {
          includeDiffs: false,
        })
        expect(response.results.length, license.licenseId).toBeGreaterThan(0)
        expect(response.inputType, license.licenseId).toBe('full-license-text')
        if (isGnuFamilyLicenseId(license.licenseId)) {
          expect(
            response.results.find(
              (result) => result.licenseId === license.licenseId,
            ),
            license.licenseId,
          ).toMatchObject({ scoreIsSynthetic: false })
        } else {
          expect(response.results[0], license.licenseId).toMatchObject({
            licenseId: license.licenseId,
            scoreIsSynthetic: false,
          })
        }
      }
    },
  )

  it('matches complete common license texts', { timeout: 10_000 }, () => {
    expect(first(byId.get('MIT') || '')?.licenseId).toBe('MIT')
    expect(first(byId.get('Apache-2.0') || '')?.licenseId).toBe('Apache-2.0')
    expect(first(byId.get('BSD-2-Clause') || '')?.licenseId).toBe(
      'BSD-2-Clause',
    )
    expect(first(byId.get('BSD-3-Clause') || '')?.licenseId).toBe(
      'BSD-3-Clause',
    )
    expect(first(byId.get('MPL-1.0') || '')?.licenseId).toBe('MPL-1.0')
    expect(first(byId.get('MPL-1.1') || '')?.licenseId).toBe('MPL-1.1')
    expect(first(byId.get('MPL-2.0') || '')?.licenseId).toBe('MPL-2.0')
  })

  it.each([
    '',
    'SPDX-License-Identifier: Apache-2.0\n\n',
    'License: Apache-2.0\n\n',
  ])(
    'rejects short interior restrictions in a high-scoring body: %s',
    (prefix) => {
      const body = requiredLicenseText('Apache-2.0')
      const marker = '2. Grant of Copyright License.'
      requiredIndex(body, marker)
      const modified = body.replace(
        marker,
        `${marker}\n\nThis project is proprietary.\n\n`,
      )
      const response = rankLicenses(prefix + modified, licenses, {
        includeDiffs: false,
      })
      expect(response.results).toHaveLength(0)
    },
  )

  it.each([
    'This project is not proprietary.',
    'The bundled library is proprietary.',
  ])(
    'keeps a high-scoring candidate under review for an interior annotation: %s',
    (notice) => {
      const body = requiredLicenseText('Apache-2.0')
      const marker = '2. Grant of Copyright License.'
      requiredIndex(body, marker)
      const response = rankLicenses(
        body.replace(marker, `${marker}\n\n${notice}\n\n`),
        licenses,
        { includeDiffs: false },
      )
      expect(response.results[0]).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Likely',
        flags: { needsManualReview: true },
      })
      expect(response.results[0]?.score.f1).toBeGreaterThan(0.98)
    },
  )

  it.each([
    '<program>',
    "<one line to give the program's name and a brief idea of what it does.>",
    '<https://www.gnu.org/philosophy/why-not-lgpl.html>',
  ])(
    'does not hide restrictions in non-copyright template fields: %s',
    (field) => {
      const body = requiredLicenseText('GPL-3.0-only')
      requiredIndex(body, field)
      const modified = body.replace(
        field,
        'Example\n\nThis project is proprietary.\n\n',
      )
      const response = rankLicenses(
        'SPDX-License-Identifier: GPL-3.0-only\n\n' + modified,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
    },
  )

  it('classifies filled BSD full texts as full license text', () => {
    const bsd2 = (byId.get('BSD-2-Clause') || '').replace(
      '<year> <owner>',
      '2026 Example Corp',
    )
    const response = rankLicenses(bsd2, licenses, { includeDiffs: false })

    expect(response.inputType).toBe('full-license-text')
    expect(response.results[0]).toMatchObject({
      licenseId: 'BSD-2-Clause',
    })
    expect(response.results[0]?.confidence).not.toBe('Unknown')
  })

  it('flags ambiguous GNU full texts instead of hard-guessing only/or-later', () => {
    const gpl2Response = rankLicenses(byId.get('GPL-2.0-only') || '', licenses)
    const gpl3Response = rankLicenses(byId.get('GPL-3.0-only') || '', licenses)
    const agpl3Response = rankLicenses(
      byId.get('AGPL-3.0-only') || '',
      licenses,
    )
    const gpl2 = gpl2Response.results[0]
    const gpl3 = gpl3Response.results[0]
    const agpl3 = agpl3Response.results[0]

    expect(gpl2?.licenseId).toMatch(/^GPL-2\.0-/)
    expect(gpl2?.flags.needsManualReview).toBe(true)
    expect(gpl2?.confidence).toBe('Possible')
    expectNoLicensePrefixes(gpl2Response, ['GPL-3.', 'LGPL-', 'AGPL-'])
    expect(gpl3?.licenseId).toMatch(/^GPL-3\.0-/)
    expect(gpl3?.flags.needsManualReview).toBe(true)
    expect(gpl3?.confidence).toBe('Possible')
    expectNoLicensePrefixes(gpl3Response, ['GPL-2.', 'LGPL-', 'AGPL-'])
    expect(agpl3?.licenseId).toMatch(/^AGPL-3\.0-/)
    expect(agpl3?.flags.needsManualReview).toBe(true)
    expect(agpl3?.confidence).toBe('Possible')
    expectNoLicensePrefixes(agpl3Response, ['GPL-', 'LGPL-'])

    const lgpl21Response = rankLicenses(
      byId.get('LGPL-2.1-only') || '',
      licenses,
    )
    const lgpl30Response = rankLicenses(
      byId.get('LGPL-3.0-only') || '',
      licenses,
    )
    const lgpl21 = lgpl21Response.results[0]
    const lgpl30 = lgpl30Response.results[0]

    expect(lgpl21?.licenseId).toMatch(/^LGPL-2\.1-/)
    expect(lgpl21?.flags.needsManualReview).toBe(true)
    expect(lgpl21?.confidence).toBe('Possible')
    expectNoLicensePrefixes(lgpl21Response, ['LGPL-3.', 'GPL-', 'AGPL-'])
    expect(lgpl30?.licenseId).toMatch(/^LGPL-3\.0-/)
    expect(lgpl30?.flags.needsManualReview).toBe(true)
    expect(lgpl30?.confidence).toBe('Possible')
    expectNoLicensePrefixes(lgpl30Response, ['LGPL-2.', 'GPL-', 'AGPL-'])
    expect(lgpl30Response.gnuIdentity).toBeUndefined()
  })

  it('keeps LGPL candidates for identity-only changes in its embedded GPL text', () => {
    const lgpl3 = requiredLicenseText('LGPL-3.0-only')
    const embeddedGpl = lgpl3.indexOf('GNU GENERAL PUBLIC LICENSE')
    if (embeddedGpl < 0) throw new Error('Missing embedded GPL document')
    const input =
      lgpl3.slice(0, embeddedGpl) +
      lgpl3
        .slice(embeddedGpl)
        .replace(
          'GNU GENERAL PUBLIC LICENSE',
          'GNU AFFERO GENERAL PUBLIC LICENSE',
        )
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.gnuIdentity).toBeUndefined()
    expect(response.conflicts).toBeUndefined()
    expect(
      response.results.slice(0, 2).map((result) => result.licenseId),
    ).toEqual(['LGPL-3.0-only', 'LGPL-3.0-or-later'])
  })

  it('surfaces AGPL conflict candidates for a GPL body with AGPL section 13', () => {
    const gpl3 = byId.get('GPL-3.0-only') || ''
    const agpl3 = byId.get('AGPL-3.0-only') || ''
    const gplSection13 = licenseSection(
      gpl3,
      '13. Use with the GNU Affero General Public License.',
      '14. Revised Versions of this License.',
    )
    const agplSection13 = licenseSection(
      agpl3,
      '13. Remote Network Interaction; Use with the GNU General Public License.',
      '14. Revised Versions of this License.',
    )
    const hybrid = gpl3.replace(gplSection13, agplSection13)
    const response = rankLicenses(hybrid, licenses, { includeDiffs: false })

    expect(response.inputType).toBe('full-license-text')
    expect(response.message).toBe(
      'Conflicting GNU license family terms detected.',
    )
    expect(response.conflicts).toEqual([
      {
        code: 'gnu-family-conflict',
        primaryFamily: 'GPL',
        relatedFamily: 'AGPL',
        version: '3.0',
        reasons: ['foreign-terms'],
        documentIdentity: {
          declaredFamily: 'GPL',
          identityAnchors: ['title', 'section-0', 'section-14'],
          closestFamily: 'GPL',
          declaredTermsAreCanonical: false,
        },
        affectedLicenseIds: [
          'GPL-3.0-only',
          'GPL-3.0-or-later',
          'AGPL-3.0-only',
          'AGPL-3.0-or-later',
        ],
        message:
          'Conflicting GPL-3.0 and AGPL-3.0 terms were detected; the input is not a standard text for either license. Manual review is required.',
      },
    ])
    expect(response.results.map((result) => result.licenseId)).toEqual([
      'GPL-3.0-only',
      'GPL-3.0-or-later',
      'AGPL-3.0-only',
      'AGPL-3.0-or-later',
    ])
    expect(
      response.results.every(
        (result) =>
          result.confidence === 'Possible' &&
          result.flags.needsManualReview &&
          result.explanation.includes('not a standard license'),
      ),
    ).toBe(true)
    expectNoLicensePrefixes(response, ['LGPL-'])
  })

  it('adds diff details to every GNU family conflict candidate', () => {
    const response = rankLicenses(gplWithAgplSection13(), licenses, {
      includeDiffs: true,
    })

    expect(response.results).toHaveLength(4)
    expect(
      response.results.every(
        (result) => result.diff && result.diffSegments?.length,
      ),
    ).toBe(true)
  })

  it('surfaces GPL conflict candidates for an AGPL body with GPL section 13', () => {
    const response = rankLicenses(agplWithGplSection13(), licenses, {
      includeDiffs: false,
    })

    expect(response.inputType).toBe('full-license-text')
    expect(response.conflicts?.[0]).toMatchObject({
      code: 'gnu-family-conflict',
      primaryFamily: 'AGPL',
      relatedFamily: 'GPL',
      affectedLicenseIds: [
        'AGPL-3.0-only',
        'AGPL-3.0-or-later',
        'GPL-3.0-only',
        'GPL-3.0-or-later',
      ],
    })
    expect(response.results.map((result) => result.licenseId)).toEqual([
      'AGPL-3.0-only',
      'AGPL-3.0-or-later',
      'GPL-3.0-only',
      'GPL-3.0-or-later',
    ])
    expect(
      response.results.every(
        (result) =>
          result.confidence === 'Possible' && result.flags.needsManualReview,
      ),
    ).toBe(true)
    expectNoLicensePrefixes(response, ['LGPL-'])
  })

  it('ranks canonical AGPL terms by their declared identity', () => {
    const response = rankLicenses(agplIdentityWithGplPreamble(), licenses, {
      includeDiffs: false,
    })

    expect(response.conflicts).toBeUndefined()
    expect(response.gnuIdentity).toEqual({
      declaredFamily: 'AGPL',
      identityAnchors: ['title', 'section-0', 'section-14'],
      closestFamily: 'GPL',
      declaredTermsAreCanonical: true,
    })
    expect(response.message).toContain('declared GNU identity')
    expect(
      response.results.slice(0, 2).map((result) => result.licenseId),
    ).toEqual(['AGPL-3.0-only', 'AGPL-3.0-or-later'])
    expect(response.results[0]?.score.f1).toBeLessThan(
      response.results.find((result) => result.licenseId === 'GPL-3.0-only')
        ?.score.f1 || 0,
    )
    expect(response.results[0]?.flags.needsManualReview).toBe(true)
  })

  it.each(['before', 'after'])(
    'retains project restrictions %s canonical GNU terms',
    (position) => {
      const body = agplIdentityWithGplPreamble()
      const restriction = 'This project is proprietary.'
      const input =
        position === 'before'
          ? `${restriction}\n\n${body}`
          : `${body}\n\n${restriction}`
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('restrictive license text')
    },
  )

  it('reports non-canonical declared GNU terms without claiming foreign evidence', () => {
    const response = rankLicenses(agplIdentityWithGplTerms(), licenses, {
      includeDiffs: false,
    })

    expect(response.conflicts?.[0]).toMatchObject({
      reasons: ['declared-identity-mismatch'],
      documentIdentity: {
        declaredFamily: 'AGPL',
        closestFamily: 'GPL',
        declaredTermsAreCanonical: false,
      },
    })
    expect(response.message).toBe(
      'GNU license identity requires manual review.',
    )
    expect(response.conflicts?.[0]?.message).toContain(
      'formal terms do not match the canonical license text',
    )
    expect(response.conflicts?.[0]?.message).not.toContain('distinctive')
    expect(
      response.results.every(
        (result) =>
          result.flags.needsManualReview &&
          !result.explanation.includes('distinctive'),
      ),
    ).toBe(true)
  })

  it('reports contradictory GNU identity anchors', () => {
    const gpl3 = requiredLicenseText('GPL-3.0-only')
    const response = rankLicenses(
      gpl3.replace(
        'GNU GENERAL PUBLIC LICENSE',
        'GNU AFFERO GENERAL PUBLIC LICENSE',
      ),
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts?.[0]).toMatchObject({
      reasons: ['conflicting-identity-anchors'],
      documentIdentity: {
        declaredFamily: 'GPL',
        conflictingAnchors: ['title'],
      },
    })
    expect(response.conflicts?.[0]?.message).toContain(
      'conflicting GPL-3.0 and AGPL-3.0 identity evidence',
    )
    expect(response.message).toBe(
      'GNU license identity requires manual review.',
    )
  })

  it('keeps a reflowed conflicting GNU identity under manual review', () => {
    const body = requiredLicenseText('GPL-3.0-only').replace(
      'GNU GENERAL PUBLIC LICENSE',
      'GNU AFFERO GENERAL PUBLIC LICENSE',
    )
    const response = rankLicenses(
      'SPDX-License-Identifier: GPL-3.0-only\n\n' + body.replace(/\s+/g, ' '),
      licenses,
      { includeDiffs: false },
    )
    expect(response.results.length).toBeGreaterThan(0)
    expect(
      response.results.every((result) => result.flags.needsManualReview),
    ).toBe(true)
    expect(
      response.results.some((result) => result.confidence === 'Exact'),
    ).toBe(false)
  })

  it('blocks an uncorroborated opening title from the opposite GNU family', () => {
    const gpl3 = requiredLicenseText('GPL-3.0-only')
    const response = rankLicenses(
      gpl3
        .replace(
          'GNU GENERAL PUBLIC LICENSE',
          'GNU AFFERO GENERAL PUBLIC LICENSE',
        )
        .replace(
          '“This License” refers to version 3 of the GNU General Public License.',
          '“This License” refers to version 3 of this License.',
        )
        .replace(
          /The Free Software Foundation may publish revised and\/or new versions of the GNU General Public License/g,
          'The Free Software Foundation may publish revised versions of this License',
        ),
      licenses,
      { includeDiffs: false },
    )

    expect(response.gnuIdentity).toBeUndefined()
    expect(response.conflicts?.[0]).toMatchObject({
      reasons: ['uncorroborated-identity-anchor'],
      identityConflict: {
        agplAnchors: ['title'],
        gplAnchors: [],
        ambiguousAnchors: [],
      },
    })
    expect(response.results.map((result) => result.licenseId)).toEqual([
      'GPL-3.0-only',
      'GPL-3.0-or-later',
      'AGPL-3.0-only',
      'AGPL-3.0-or-later',
    ])
    expect(
      response.results.every(
        (result) =>
          result.flags.needsManualReview &&
          result.explanation.includes('identity anchor'),
      ),
    ).toBe(true)
  })

  it('accepts a detached title corroborated by the formal anchors', () => {
    const gpl3 = requiredLicenseText('GPL-3.0-only')
    const copyright =
      'Copyright © 2007 Free Software Foundation, Inc. <https://fsf.org/>'
    const response = rankLicenses(
      gpl3.replace(
        copyright,
        'Project note. '.repeat(500) + '\n\n' + copyright,
      ),
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts).toBeUndefined()
    expect(response.gnuIdentity).toMatchObject({
      declaredFamily: 'GPL',
      identityAnchors: ['section-0', 'section-14'],
    })
    expect(response.results.map((result) => result.licenseId)).toEqual([
      'GPL-3.0-only',
      'GPL-3.0-or-later',
    ])
  })

  it('keeps unresolved-only identity review within the matching family', () => {
    const gpl3 = requiredLicenseText('GPL-3.0-only')
    const response = rankLicenses(
      gpl3.replace('1. Source Code.', '1. The Source Code.'),
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts?.[0]).toMatchObject({
      reasons: ['unresolved-identity-anchors'],
      affectedLicenseIds: ['GPL-3.0-only', 'GPL-3.0-or-later'],
      identityConflict: {
        agplAnchors: [],
        gplAnchors: ['title', 'section-14', 'section-0'],
        ambiguousAnchors: ['section-0'],
      },
    })
    expect(response.conflicts?.[0]?.message).toContain(
      'identity anchors could not be resolved',
    )
    expect(response.conflicts?.[0]?.message).not.toContain(
      'conflicting GPL-3.0 and AGPL-3.0 identity evidence',
    )
    expect(response.results.map((result) => result.licenseId)).toEqual([
      'GPL-3.0-only',
      'GPL-3.0-or-later',
    ])
    expect(
      response.results.every(
        (result) =>
          result.flags.needsManualReview &&
          result.explanation.includes('could not be resolved') &&
          !result.explanation.includes('conflicting GPL-3.0 and AGPL-3.0'),
      ),
    ).toBe(true)
  })

  it('blocks copyable results when GNU identity anchors are tied', () => {
    const response = rankLicenses(gplWithSplitIdentityAnchors(), licenses, {
      includeDiffs: false,
    })

    expect(response.gnuIdentity).toBeUndefined()
    expect(response.conflicts?.[0]).toMatchObject({
      reasons: ['conflicting-identity-anchors'],
      identityConflict: {
        agplAnchors: ['title'],
        gplAnchors: ['section-0'],
        ambiguousAnchors: [],
      },
    })
    expect(response.results).not.toHaveLength(0)
    expect(
      response.results.every(
        (result) =>
          result.confidence === 'Possible' && result.flags.needsManualReview,
      ),
    ).toBe(true)
  })

  it('reports identity and terms conflicts without dropping either reason', () => {
    const response = rankLicenses(
      gplWithAgplSection13().replace(
        'GNU GENERAL PUBLIC LICENSE',
        'GNU AFFERO GENERAL PUBLIC LICENSE',
      ),
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts?.[0]?.reasons).toEqual([
      'conflicting-identity-anchors',
      'foreign-terms',
    ])
    expect(response.conflicts?.[0]?.message).toContain(
      'conflicting GPL-3.0 and AGPL-3.0 identity evidence',
    )
    expect(response.conflicts?.[0]?.message).toContain('Conflicting GPL-3.0')
  })

  it('does not promote a declared-family Unknown result during reordering', () => {
    const response = rankLicenses(
      'GNU General Public License version 3.\n\n' +
        agplIdentityWithGplPreamble(),
      licenses,
      { includeDiffs: false },
    )

    expect(response.results[0]?.confidence).not.toBe('Unknown')
    expect(
      response.results.some(
        (result) =>
          result.licenseId.startsWith('AGPL-3.0-') &&
          result.confidence === 'Unknown',
      ),
    ).toBe(false)
    expect(response.gnuIdentity).toBeUndefined()
    expect(response.message).toBe(
      'License candidates ranked by shingle F1 score.',
    )
  })

  it('does not expose one GNU identity for separate license documents', () => {
    const response = rankLicenses(
      `${requiredLicenseText('GPL-3.0-only')}\n\n${requiredLicenseText('AGPL-3.0-only')}`,
      licenses,
      { includeDiffs: false },
    )

    expect(response.gnuIdentity).toBeUndefined()
  })

  it('does not expose a GNU identity absent from visible results', () => {
    const input = ['GPL-3.0-only', 'WTFPL', '0BSD', 'ISC', 'Zlib', 'MIT-0']
      .map(requiredLicenseText)
      .join('\n\n')
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.gnuIdentity).toBeUndefined()
    expect(
      response.results.some((result) =>
        result.licenseId.startsWith('GPL-3.0-'),
      ),
    ).toBe(false)
  })

  it('keeps same-family identity candidates in shingle ranking order', () => {
    const gpl = requiredLicenseText('GPL-3.0-only')
    const lgpl = requiredLicenseText('LGPL-3.0-only')
    const embeddedGpl = lgpl.indexOf('GNU GENERAL PUBLIC LICENSE')
    expect(embeddedGpl).toBeGreaterThan(0)

    const response = rankLicenses(
      `${gpl}\n\n${lgpl.slice(0, embeddedGpl)}`,
      licenses,
      { includeDiffs: false },
    )

    expect(response.gnuIdentity?.declaredFamily).toBe('GPL')
    expect(
      response.results.slice(0, 2).map((result) => result.licenseId),
    ).toEqual(['LGPL-3.0-only', 'LGPL-3.0-or-later'])
    expect(response.message).toBe(
      'License candidates ranked by shingle F1 score.',
    )
  })

  it('keeps a multi-document conflict identity scoped to that conflict', () => {
    const conflictingGpl = requiredLicenseText('GPL-3.0-only').replace(
      'GNU GENERAL PUBLIC LICENSE',
      'GNU AFFERO GENERAL PUBLIC LICENSE',
    )
    const canonicalAgpl = requiredLicenseText('AGPL-3.0-only')

    for (const input of [
      `${conflictingGpl}\n\n${canonicalAgpl}`,
      `${canonicalAgpl}\n\n${conflictingGpl}`,
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.conflicts?.[0]?.documentIdentity).toMatchObject({
        declaredFamily: 'GPL',
        conflictingAnchors: ['title'],
      })
      expect(response.conflicts?.[0]?.hasMultipleGnuDocuments).toBe(true)
      expect(response.gnuIdentity).toBeUndefined()
    }
  })

  it('keeps multi-document conflict results independent of document order', () => {
    const unresolvedGpl = requiredLicenseText('GPL-3.0-only').replace(
      '1. Source Code.',
      '1. The Source Code.',
    )
    const crossFamilyGpl = gplWithAgplSection13()

    for (const input of [
      `${unresolvedGpl}\n\n${crossFamilyGpl}`,
      `${crossFamilyGpl}\n\n${unresolvedGpl}`,
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.conflicts?.[0]).toMatchObject({
        reasons: ['foreign-terms'],
        aggregateReasons: ['unresolved-identity-anchors', 'foreign-terms'],
        affectedLicenseIds: [
          'GPL-3.0-only',
          'GPL-3.0-or-later',
          'AGPL-3.0-only',
          'AGPL-3.0-or-later',
        ],
        hasMultipleGnuDocuments: true,
        hasMultipleGnuConflicts: true,
        message:
          'At least one GNU license document contains identity anchors that ' +
          'could not be resolved. At least one GNU license document contains ' +
          'conflicting GPL-3.0 and AGPL-3.0 terms. Manual review is required.',
      })
      expect(response.message).toBe(
        'GNU license identity requires manual review.',
      )
      expect(response.results.map((result) => result.licenseId)).toEqual([
        'GPL-3.0-only',
        'GPL-3.0-or-later',
        'AGPL-3.0-only',
        'AGPL-3.0-or-later',
      ])
      expect(response.gnuIdentity).toBeUndefined()
    }
  })

  it('scopes a single conflict message to its document', () => {
    const canonicalGpl = requiredLicenseText('GPL-3.0-only')
    const crossFamilyGpl = gplWithAgplSection13()

    for (const input of [
      `${canonicalGpl}\n\n${crossFamilyGpl}`,
      `${crossFamilyGpl}\n\n${canonicalGpl}`,
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      const conflict = response.conflicts?.[0]

      expect(conflict).toMatchObject({
        reasons: ['foreign-terms'],
        hasMultipleGnuDocuments: true,
        message:
          'At least one GNU license document contains conflicting GPL-3.0 ' +
          'and AGPL-3.0 terms. Manual review is required.',
      })
      expect(conflict?.aggregateReasons).toBeUndefined()
      expect(conflict?.hasMultipleGnuConflicts).toBeUndefined()
      expect(conflict?.message).not.toContain(
        'the input is not a standard text for either license',
      )
    }
  })

  it('requires review when bounded and unbounded conflicts are combined', () => {
    const boundedConflict = gplWithAgplSection13()
    const unboundedConflict = boundedConflict.slice(
      0,
      requiredIndex(boundedConflict, 'END OF TERMS AND CONDITIONS'),
    )

    for (const input of [
      `${boundedConflict}\n\n${unboundedConflict}`,
      `${unboundedConflict}\n\n${boundedConflict}`,
      `${unboundedConflict}\n\n${boundedConflict.replace(
        'Preamble\n\n',
        'Preamble\n\nEND OF TERMS AND CONDITIONS\n\n',
      )}`,
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.results).toEqual([])
      expect(response.conflicts).toBeUndefined()
      expect(response.message).toContain('ambiguous document boundaries')
    }
  })

  it('keeps every family affected by separate unresolved documents', () => {
    const unresolvedGpl = requiredLicenseText('GPL-3.0-only').replace(
      '1. Source Code.',
      '1. The Source Code.',
    )
    const unresolvedAgpl = requiredLicenseText('AGPL-3.0-only').replace(
      '1. Source Code.',
      '1. The Source Code.',
    )

    for (const input of [
      `${unresolvedGpl}\n\n${unresolvedAgpl}`,
      `${unresolvedAgpl}\n\n${unresolvedGpl}`,
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: true })

      expect(response.conflicts?.[0]).toMatchObject({
        reasons: ['unresolved-identity-anchors'],
        aggregateReasons: ['unresolved-identity-anchors'],
        hasMultipleGnuDocuments: true,
        hasMultipleGnuConflicts: true,
      })
      expect(response.results.map((result) => result.licenseId).sort()).toEqual(
        [
          'AGPL-3.0-only',
          'AGPL-3.0-or-later',
          'GPL-3.0-only',
          'GPL-3.0-or-later',
        ],
      )
      expect(
        response.results.every((result) => result.flags.needsManualReview),
      ).toBe(true)
      for (const licenseId of ['GPL-3.0-only', 'AGPL-3.0-only']) {
        const result = response.results.find(
          (candidate) => candidate.licenseId === licenseId,
        )
        expect(result?.score.f1, licenseId).toBeGreaterThan(0.98)
      }
      const gplResult = response.results.find(
        (result) => result.licenseId === 'GPL-3.0-only',
      )
      expect(
        gplResult?.diffSegments
          ?.filter((segment) => segment.type === 'delete')
          .map((segment) => segment.text)
          .join(' '),
      ).not.toMatch(/affero/i)
    }
  })

  it('keeps equal-priority unresolved evidence independent of order', () => {
    const gpl = requiredLicenseText('GPL-3.0-only')
    const unresolvedSection0 = gpl.replace(
      '1. Source Code.',
      '1. The Source Code.',
    )
    const unresolvedSection14 = gpl.replace(
      '15. Disclaimer of Warranty.',
      '15. Warranty Disclaimer.',
    )
    const forward = rankLicenses(
      `${unresolvedSection0}\n\n${unresolvedSection14}`,
      licenses,
      { includeDiffs: false },
    )
    const reverse = rankLicenses(
      `${unresolvedSection14}\n\n${unresolvedSection0}`,
      licenses,
      { includeDiffs: false },
    )

    expect(forward.conflicts).toHaveLength(1)
    expect(reverse.conflicts).toHaveLength(1)
    expect(forward.conflicts).toEqual(reverse.conflicts)
    expect(forward.results.map((result) => result.licenseId)).toEqual(
      reverse.results.map((result) => result.licenseId),
    )
  })

  it('keeps a GNU family conflict before trailing current labels', () => {
    for (const licenseId of ['AGPL-3.0-only', 'AGPL-3.0-or-later']) {
      const response = rankLicenses(
        agplWithGplSection13() +
          String.fromCharCode(10, 10) +
          `License: ${licenseId}`,
        licenses,
        { includeDiffs: false },
      )

      expect(response.conflicts?.[0], licenseId).toMatchObject({
        code: 'gnu-family-conflict',
        primaryFamily: 'AGPL',
        relatedFamily: 'GPL',
      })
      expect(response.results.map((result) => result.licenseId)).toEqual([
        'AGPL-3.0-only',
        'AGPL-3.0-or-later',
        'GPL-3.0-only',
        'GPL-3.0-or-later',
      ])
    }
  })

  it.each([
    ['line comments', (text: string) => text.replace(/^/gm, '// ')],
    ['shell comments', (text: string) => text.replace(/^/gm, '# ')],
    [
      'block comments',
      (text: string) => '/*\n' + text.replace(/^/gm, ' * ') + '\n */',
    ],
  ])('keeps the family conflict inside %s', (_label, wrap) => {
    const response = rankLicenses(wrap(gplWithAgplSection13()), licenses, {
      includeDiffs: false,
    })

    expect(response.conflicts).toHaveLength(1)
    expect(response.results.map((result) => result.licenseId)).toEqual([
      'GPL-3.0-only',
      'GPL-3.0-or-later',
      'AGPL-3.0-only',
      'AGPL-3.0-or-later',
    ])
  })

  it('ignores an unrelated document-end phrase before the GNU document', () => {
    const response = rankLicenses(
      'The phrase END OF TERMS AND CONDITIONS appears below.\n\n' +
        gplWithAgplSection13(),
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts).toHaveLength(1)
    expect(response.results.map((result) => result.licenseId)).toEqual([
      'GPL-3.0-only',
      'GPL-3.0-or-later',
      'AGPL-3.0-only',
      'AGPL-3.0-or-later',
    ])
  })

  it('ignores an early document-end marker inside the selected GNU body', () => {
    const hybrid = gplWithAgplSection13()
    const section13 = '13. Remote Network Interaction;'
    const response = rankLicenses(
      hybrid.replace(section13, 'END OF TERMS AND CONDITIONS\n\n' + section13),
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts).toHaveLength(1)
    expect(response.results.map((result) => result.licenseId)).toEqual([
      'GPL-3.0-only',
      'GPL-3.0-or-later',
      'AGPL-3.0-only',
      'AGPL-3.0-or-later',
    ])
  })

  it('keeps restrictive text after the canonical document end outside the scope', () => {
    const response = rankLicenses(
      gplWithAgplSection13() +
        '\n\nThis project is proprietary. END OF TERMS AND CONDITIONS',
      licenses,
      { includeDiffs: false },
    )
    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toEqual([])
    expect(response.conflicts).toBeUndefined()
    expect(response.message).toContain('restrictive license text')
  })

  it('keeps restrictive text outside a real end after fifteen decoys', () => {
    const section13Marker = '13. Remote Network Interaction;'
    const endMarker = 'END OF TERMS AND CONDITIONS'
    const hybrid = gplWithAgplSection13()
    const hybridThroughEnd = hybrid.slice(
      0,
      hybrid.indexOf(endMarker) + endMarker.length,
    )
    const paddedHybrid = hybridThroughEnd.replace(
      section13Marker,
      ' '.repeat(5000) + (endMarker + '\n\n').repeat(15) + section13Marker,
    )
    const response = rankLicenses(
      'SPDX-License-Identifier: GPL-3.0-only\n\n' +
        paddedHybrid +
        '\n\nThis project is proprietary.\n\n' +
        endMarker,
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toEqual([])
    expect(response.conflicts).toBeUndefined()
    expect(response.message).toContain('restrictive license text')
  })

  it('requires review when the real end exceeds the marker budget', () => {
    const section13Marker = '13. Remote Network Interaction;'
    const endMarker = 'END OF TERMS AND CONDITIONS'
    const response = rankLicenses(
      gplWithAgplSection13().replace(
        section13Marker,
        (endMarker + '\n\n').repeat(16) + section13Marker,
      ),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toEqual([])
    expect(response.conflicts).toBeUndefined()
    expect(response.message).toContain('ambiguous document boundaries')
  })

  it('keeps a plausible ambiguous GNU document ahead of a later MIT body', () => {
    const section13Marker = '13. Remote Network Interaction;'
    const endMarker = 'END OF TERMS AND CONDITIONS'
    const response = rankLicenses(
      gplWithAgplSection13().replace(
        section13Marker,
        (endMarker + '\n\n').repeat(16) + section13Marker,
      ) +
        '\n\n' +
        (byId.get('MIT') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.results).toEqual([])
    expect(response.message).toContain('ambiguous document boundaries')
  })

  it('keeps malformed SPDX wrappers from bypassing GNU ambiguity', () => {
    const section13Marker = '13. Remote Network Interaction;'
    const endMarker = 'END OF TERMS AND CONDITIONS'
    const ambiguousHybrid = gplWithAgplSection13().replace(
      section13Marker,
      (endMarker + '\n\n').repeat(16) + section13Marker,
    )
    const response = rankLicenses(
      'SPDX-License-Identifier: GPL-3.0-only,\n\n' +
        ambiguousHybrid +
        '\n\n' +
        (byId.get('MIT') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toEqual([])
    expect(response.message).toContain('ambiguous document boundaries')
  })

  it('surfaces a family conflict when the final end marker is missing', () => {
    const response = rankLicenses(
      gplWithAgplSection13().replace('END OF TERMS AND CONDITIONS', ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts, response.message).toHaveLength(1)
    expect(response.results.map((result) => result.licenseId)).toEqual([
      'GPL-3.0-only',
      'GPL-3.0-or-later',
      'AGPL-3.0-only',
      'AGPL-3.0-or-later',
    ])
  })

  it('does not absorb external AGPL terms after a missing GNU end marker', () => {
    const response = rankLicenses(
      (byId.get('GPL-3.0-only') || '').replace(
        'END OF TERMS AND CONDITIONS',
        '',
      ) +
        '\n\n' +
        agplSection13Text(),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toEqual([])
    expect(response.conflicts).toBeUndefined()
    expect(response.message).toContain('ambiguous document boundaries')
  })

  it('keeps a missing-end family conflict before a complete license', () => {
    const response = rankLicenses(
      gplWithAgplSection13().replace('END OF TERMS AND CONDITIONS', '') +
        '\n\n' +
        (byId.get('MIT') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts, response.message).toHaveLength(1)
    expect(response.results).toHaveLength(4)
  })

  it.each([
    ['valid SPDX', 'SPDX-License-Identifier: GPL-3.0-only\n\n'],
    ['malformed SPDX', 'SPDX-License-Identifier: GPL-3.0-only,\n\n'],
    ['license label', 'License: GPL-3.0-only\n\n'],
  ])(
    'keeps a missing-end family conflict with trailing MIT behind %s',
    (_label, wrapper) => {
      const response = rankLicenses(
        wrapper +
          gplWithAgplSection13().replace('END OF TERMS AND CONDITIONS', '') +
          '\n\n' +
          (byId.get('MIT') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.conflicts, response.message).toHaveLength(1)
      expect(response.results).toHaveLength(4)
    },
  )

  it('keeps restrictive tails after a missing-end hybrid', () => {
    const section13Marker = '13. Remote Network Interaction;'
    const endMarker = 'END OF TERMS AND CONDITIONS'
    const hybrid = gplWithAgplSection13()
      .replace(endMarker, '')
      .replace(
        section13Marker,
        (endMarker + '\n\n').repeat(15) + section13Marker,
      )
    const response = rankLicenses(
      'SPDX-License-Identifier: GPL-3.0-only\n\n' +
        hybrid +
        '\n\nThis project is proprietary.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toEqual([])
    expect(response.conflicts).toBeUndefined()
    expect(response.message).toContain('restrictive license text')
  })

  it.each([
    ['valid SPDX', 'SPDX-License-Identifier: GPL-3.0-only\n\n'],
    ['malformed SPDX', 'SPDX-License-Identifier: GPL-3.0-only,\n\n'],
    ['license label', 'License: GPL-3.0-only\n\n'],
  ])(
    'keeps a canonical missing-end body under review behind %s',
    (_label, wrapper) => {
      const response = rankLicenses(
        wrapper +
          (byId.get('GPL-3.0-only') || '').replace(
            'END OF TERMS AND CONDITIONS',
            '',
          ),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType).toBe('mixed-license-text')
      expect(response.results).toEqual([])
      expect(response.conflicts).toBeUndefined()
      expect(response.message).toContain('ambiguous document boundaries')
    },
  )

  it('requires review when a canonical GNU end marker is missing', () => {
    const response = rankLicenses(
      (byId.get('GPL-3.0-only') || '').replace(
        'END OF TERMS AND CONDITIONS',
        '',
      ),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toEqual([])
    expect(response.conflicts).toBeUndefined()
    expect(response.message).toContain('ambiguous document boundaries')
  })

  it('keeps a canonical GNU result before trailing end markers', () => {
    const response = rankLicenses(
      (byId.get('GPL-3.0-only') || '') +
        '\n\n' +
        'END OF TERMS AND CONDITIONS\n'.repeat(16),
      licenses,
      { includeDiffs: false },
    )

    expect(response.message).not.toContain('ambiguous document boundaries')
    expect(
      response.results.some((result) =>
        result.licenseId.startsWith('GPL-3.0-'),
      ),
    ).toBe(true)
  })

  it('requires review for an excessively expanded GNU document', () => {
    const response = rankLicenses(
      gplWithAgplSection13().replace(
        '13. Remote Network Interaction;',
        ' '.repeat(400_000) + '13. Remote Network Interaction;',
      ),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toEqual([])
    expect(response.message).toContain('ambiguous document boundaries')
  })

  it('does not carry a decoy end ambiguity into a later clean GPL body', () => {
    const endMarker = 'END OF TERMS AND CONDITIONS'
    const decoy =
      'GNU General Public License version 3\n\n' +
      'TERMS AND CONDITIONS\n\n' +
      (endMarker + '\n\n').repeat(20)
    const response = rankLicenses(
      decoy + (byId.get('GPL-3.0-only') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.message).not.toContain('ambiguous document boundaries')
    expect(
      response.results.some((result) =>
        result.licenseId.startsWith('GPL-3.0-'),
      ),
    ).toBe(true)
  })

  it('requires review for a credible unterminated GNU document beside MIT', () => {
    const decoy =
      'GNU General Public License version 3\n\n' +
      'TERMS AND CONDITIONS\n\n' +
      'END OF TERMS AND CONDITIONS\n\n'
    const incompleteGpl = requiredLicenseText('GPL-3.0-only').replace(
      'END OF TERMS AND CONDITIONS',
      '',
    )
    const response = rankLicenses(
      `${decoy}${incompleteGpl}\n\n${requiredLicenseText('MIT')}`,
      licenses,
      { includeDiffs: false },
    )

    expect(response.results).toEqual([])
    expect(response.message).toContain('ambiguous document boundaries')
  })

  it.each(['MIT', 'Apache-2.0'])(
    'does not let an implausible GNU decoy hide a complete %s body',
    (licenseId) => {
      const endMarker = 'END OF TERMS AND CONDITIONS'
      const decoy =
        'GNU General Public License version 3\n\n' +
        'TERMS AND CONDITIONS\n\n' +
        (endMarker + '\n\n').repeat(20)
      const response = rankLicenses(
        decoy + (byId.get(licenseId) || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.message).not.toContain('ambiguous document boundaries')
      expect(
        response.results.some((result) => result.licenseId === licenseId),
      ).toBe(true)
    },
  )
  it('requires review for an incomplete nested GNU document opening', () => {
    const nestedOpening =
      'GNU GENERAL PUBLIC LICENSE\n' +
      'Version 3, 29 June 2007\n\n' +
      'Copyright © 2007 Free Software Foundation, Inc. <https://fsf.org/>\n\n' +
      'Preamble\n\n' +
      'TERMS AND CONDITIONS\n\n'
    const response = rankLicenses(
      gplWithAgplSection13().replace(
        '13. Remote Network Interaction;',
        nestedOpening + '13. Remote Network Interaction;',
      ),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toEqual([])
    expect(response.conflicts).toBeUndefined()
    expect(response.message).toContain('ambiguous document boundaries')
  })

  it.each(['repository', 'project', 'codebase'])(
    'keeps neutral %s license introductions on the conflict path',
    (subject) => {
      const response = rankLicenses(
        `This ${subject} contains the following license.\n\n` +
          gplWithAgplSection13(),
        licenses,
        { includeDiffs: false },
      )

      expect(response.conflicts, response.message).toHaveLength(1)
      expect(response.results).toHaveLength(4)
    },
  )

  it.each([
    'This project contains the following license text for third-party components.',
    'This repository includes the license terms used by third-party dependencies.',
  ])(
    'keeps same-sentence third-party introductions out of the conflict path',
    (intro) => {
      const response = rankLicenses(
        intro + '\n\n' + gplWithAgplSection13(),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType).toBe('mixed-license-text')
      expect(response.results).toEqual([])
      expect(response.conflicts).toBeUndefined()
      expect(response.message).toContain('third-party text')
    },
  )

  it('keeps GNU family conflict metadata independent from diff loading', () => {
    const gpl3 = byId.get('GPL-3.0-only') || ''
    const agpl3 = byId.get('AGPL-3.0-only') || ''
    const hybrid = gpl3.replace(
      licenseSection(
        gpl3,
        '13. Use with the GNU Affero General Public License.',
        '14. Revised Versions of this License.',
      ),
      licenseSection(
        agpl3,
        '13. Remote Network Interaction; Use with the GNU General Public License.',
        '14. Revised Versions of this License.',
      ),
    )
    const withDiffs = rankLicenses(hybrid, licenses)
    const withoutDiffs = rankLicenses(hybrid, licenses, {
      includeDiffs: false,
    })

    expect(withDiffs.conflicts).toEqual(withoutDiffs.conflicts)
    expect(
      withDiffs.results.map((result) => {
        const comparable = { ...result }
        delete comparable.diff
        delete comparable.diffSegments
        return comparable
      }),
    ).toEqual(withoutDiffs.results)
    expect(
      withDiffs.results.some((result) =>
        result.diffSegments?.some((segment) => segment.type !== 'equal'),
      ),
    ).toBe(true)
  })

  it.each(['GPL-3.0-only', 'AGPL-3.0-only'])(
    'keeps a hybrid body out of exact SPDX handling for %s',
    (declaredId) => {
      const gpl3 = byId.get('GPL-3.0-only') || ''
      const agpl3 = byId.get('AGPL-3.0-only') || ''
      const hybrid = gpl3.replace(
        licenseSection(
          gpl3,
          '13. Use with the GNU Affero General Public License.',
          '14. Revised Versions of this License.',
        ),
        licenseSection(
          agpl3,
          '13. Remote Network Interaction; Use with the GNU General Public License.',
          '14. Revised Versions of this License.',
        ),
      )
      const response = rankLicenses(
        `SPDX-License-Identifier: ${declaredId}\n\n${hybrid}`,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType).toBe('mixed-license-text')
      expect(response.spdxExpression).toBe(declaredId)
      expect(response.message).toBe(
        'Conflicting GNU license family terms detected.',
      )
      expect(response.conflicts, response.message).toHaveLength(1)
      expect(response.results.map((result) => result.licenseId)).toEqual([
        'GPL-3.0-only',
        'GPL-3.0-or-later',
        'AGPL-3.0-only',
        'AGPL-3.0-or-later',
      ])
      expect(
        response.results.every(
          (result) =>
            result.confidence === 'Possible' && result.flags.needsManualReview,
        ),
      ).toBe(true)
    },
  )

  it('keeps restrictive context ahead of GNU family conflict candidates', () => {
    const gpl3 = byId.get('GPL-3.0-only') || ''
    const agpl3 = byId.get('AGPL-3.0-only') || ''
    const hybrid = gpl3.replace(
      licenseSection(
        gpl3,
        '13. Use with the GNU Affero General Public License.',
        '14. Revised Versions of this License.',
      ),
      licenseSection(
        agpl3,
        '13. Remote Network Interaction; Use with the GNU General Public License.',
        '14. Revised Versions of this License.',
      ),
    )
    const inputs = [
      `This project is proprietary.\n\n${hybrid}`,
      `${hybrid}\n\nThis project is proprietary.`,
      `${hybrid}\n\nFor non-commercial use only.`,
      `${hybrid}\n\nNo redistribution is permitted.`,
    ]

    for (const input of inputs) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(response.inputType).toBe('mixed-license-text')
      expect(response.results).toEqual([])
      expect(response.conflicts).toBeUndefined()
      expect(response.message).toContain('restrictive license text')
    }
  })

  it.each(['MIT', 'Apache-2.0'])(
    'keeps a family conflict after a complete %s license',
    (licenseId) => {
      const response = rankLicenses(
        (byId.get(licenseId) || '') + '\n\n' + gplWithAgplSection13(),
        licenses,
        { includeDiffs: false },
      )

      expect(response.conflicts, response.message).toHaveLength(1)
      expect(response.results).toHaveLength(4)
      expect(response.message).toBe(
        'Conflicting GNU license family terms detected.',
      )
    },
  )

  it.each(['MIT', 'Apache-2.0', 'BSD-3-Clause', 'ISC'])(
    'keeps a family conflict before a complete %s license',
    (licenseId) => {
      const response = rankLicenses(
        gplWithAgplSection13() + '\n\n' + (byId.get(licenseId) || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.conflicts, response.message).toHaveLength(1)
      expect(response.results).toHaveLength(4)
      expect(response.message).toBe(
        'Conflicting GNU license family terms detected.',
      )
    },
  )

  it('keeps a family conflict before a license after a reformatted GNU appendix', () => {
    const hybrid = gplWithAgplSection13()
    const endMarker = 'END OF TERMS AND CONDITIONS'
    const markerEnd = hybrid.indexOf(endMarker) + endMarker.length
    const reformattedTail = hybrid.slice(markerEnd).replace(/\s+/g, ' ').trim()
    const response = rankLicenses(
      hybrid.slice(0, markerEnd) +
        '\n\n' +
        reformattedTail +
        '\n\n' +
        (byId.get('MIT') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts, response.message).toHaveLength(1)
    expect(response.results).toHaveLength(4)
  })

  it('requires review before a conflict after an incomplete canonical GPL document', () => {
    const incompleteGpl = (byId.get('GPL-3.0-only') || '').replace(
      'END OF TERMS AND CONDITIONS',
      '',
    )
    const response = rankLicenses(
      incompleteGpl + '\n\n' + gplWithAgplSection13(),
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts).toBeUndefined()
    expect(response.results).toEqual([])
    expect(response.message).toContain('ambiguous document boundaries')
  })

  it.each(['', 'SPDX-License-Identifier: GPL-3.0-only\n\n'])(
    'keeps restrictive prefixes ahead of a hybrid missing strong opening markers',
    (declaration) => {
      const hybrid = gplWithAgplSection13()
        .replace(/^GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n\n/, '')
        .replace(
          'Copyright © 2007 Free Software Foundation, Inc. <https://fsf.org/>\n\n',
          '',
        )
      const response = rankLicenses(
        declaration + 'This project is proprietary.\n\n' + hybrid,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType).toBe('mixed-license-text')
      expect(response.results).toEqual([])
      expect(response.conflicts).toBeUndefined()
      expect(response.message).toContain('restrictive license text')
    },
  )

  it('keeps restrictive text inside the selected pre-terms scope', () => {
    const hybrid = gplWithAgplSection13()
    const copyright =
      'Copyright © 2007 Free Software Foundation, Inc. <https://fsf.org/>'
    const restriction =
      'This project is proprietary. No redistribution is permitted.'
    const inputs = [
      'GNU General Public License version 3\n\n' +
        restriction +
        '\n\n' +
        hybrid.replace(
          /^GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n\n/,
          '',
        ),
      hybrid.replace(copyright, copyright + '\n\n' + restriction),
      hybrid.replace(
        '\nTERMS AND CONDITIONS\n',
        '\n' + restriction + '\n\nTERMS AND CONDITIONS\n',
      ),
      'GNU General Public License version 3\n\n' +
        'TERMS AND CONDITIONS\n\n' +
        restriction +
        '\n\n' +
        hybrid.replace(
          /^GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n\n/,
          '',
        ),
    ]

    for (const input of inputs) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(response.inputType).toBe('mixed-license-text')
      expect(response.results).toEqual([])
      expect(response.conflicts).toBeUndefined()
      expect(response.message).toContain('restrictive license text')
    }
  })

  it('keeps restrictive text inside selected GNU terms ahead of conflicts', () => {
    const response = rankLicenses(
      gplWithAgplSection13().replace(
        '13. Remote Network Interaction;',
        'This project is proprietary. No redistribution is permitted.\n\n' +
          '13. Remote Network Interaction;',
      ),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toEqual([])
    expect(response.conflicts).toBeUndefined()
    expect(response.message).toContain('restrictive license text')
  })

  it('reuses contained-license prefix normalization only within a scan', () => {
    const corpus = licenses.filter((entry) =>
      ['GPL-3.0-only', 'GPL-3.0-or-later'].includes(entry.licenseId),
    )
    const input =
      'SPDX-License-Identifier: GPL-3.0-only\n\n' +
      requiredLicenseText('GPL-3.0-only').replace(
        'GNU GENERAL PUBLIC LICENSE',
        'GNU AFFERO GENERAL PUBLIC LICENSE',
      )
    const capture = () => {
      const reads = vi.spyOn(Map.prototype, 'get')
      const writes = vi.spyOn(Map.prototype, 'set')
      try {
        const response = rankLicenses(input, corpus, { includeDiffs: false })
        const caches = writes.mock.calls.flatMap(([key, value], index) =>
          value === 'gnu affero general public license' &&
          typeof key === 'string' &&
          /^\d+:\d+$/.test(key)
            ? [{ key, cache: writes.mock.contexts[index] }]
            : [],
        )
        expect(caches.length).toBeGreaterThan(0)
        for (const { key, cache } of caches) {
          if (!(cache instanceof Map))
            throw new Error('Expected a prefix cache')
          expect(
            caches.filter(
              (entry) => entry.key === key && entry.cache === cache,
            ),
          ).toHaveLength(1)
          expect(
            reads.mock.calls.filter(
              ([readKey], index) =>
                readKey === key && reads.mock.contexts[index] === cache,
            ).length,
          ).toBeGreaterThan(1)
          expect(cache.size).toBeLessThanOrEqual(4_096)
          expect(
            Array.from(cache.values()).reduce<number>(
              (count, value) => count + String(value).length,
              0,
            ),
          ).toBeLessThanOrEqual(3_000_000)
        }
        return { response, caches: caches.map(({ cache }) => cache) }
      } finally {
        reads.mockRestore()
        writes.mockRestore()
      }
    }
    const first = capture()
    const second = capture()
    expect(second.response).toEqual(first.response)
    for (const cache of second.caches) expect(first.caches).not.toContain(cache)
  })

  it.each(['prefix', 'terms', 'tail'])(
    'keeps standalone all-rights text in %s scope ahead of conflicts',
    (position) => {
      const hybrid = gplWithAgplSection13()
      const input =
        position === 'prefix'
          ? 'SPDX-License-Identifier: GPL-3.0-only\n\n' +
            'All rights reserved.\n\n' +
            hybrid
          : position === 'terms'
            ? hybrid.replace(
                '13. Remote Network Interaction;',
                'All rights reserved.\n\n13. Remote Network Interaction;',
              )
            : hybrid + '\n\nAll rights reserved.'
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType).toBe('mixed-license-text')
      expect(response.results).toEqual([])
      expect(response.conflicts).toBeUndefined()
      expect(response.message).toContain('restrictive license text')
    },
  )

  it('keeps standalone all-rights text after a canonical prefix license', () => {
    const response = rankLicenses(
      (byId.get('MIT') || '') +
        '\n\nAll rights reserved.\n\n' +
        gplWithAgplSection13(),
      licenses,
      { includeDiffs: false },
    )

    expect(response.results).toEqual([])
    expect(response.conflicts).toBeUndefined()
    expect(response.message).toContain('restrictive license text')
  })

  it('keeps inserted pre-terms third-party context out of the conflict path', () => {
    const hybrid = gplWithAgplSection13()
    const copyright =
      'Copyright © 2007 Free Software Foundation, Inc. <https://fsf.org/>'
    const response = rankLicenses(
      hybrid.replace(copyright, copyright + '\n\nThird-party notices'),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toEqual([])
    expect(response.conflicts).toBeUndefined()
    expect(response.message).toContain('third-party text')
  })

  it('ignores formatting changes in standard post-terms guidance', () => {
    const hybrid = gplWithAgplSection13()
    const marker = 'END OF TERMS AND CONDITIONS'
    const markerEnd = hybrid.indexOf(marker) + marker.length
    const reformatted =
      hybrid.slice(0, markerEnd) +
      hybrid.slice(markerEnd).replace(/\s+/g, ' ').trimStart()
    const response = rankLicenses(reformatted, licenses, {
      includeDiffs: false,
    })

    expect(response.conflicts).toHaveLength(1)
    expect(response.results).toHaveLength(4)
  })

  it('keeps third-party scope after the GNU document out of conflicts', () => {
    const response = rankLicenses(
      gplWithAgplSection13() +
        '\n\nThe preceding license text applies to third-party dependencies only.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toEqual([])
    expect(response.conflicts).toBeUndefined()
    expect(response.message).toContain('third-party text')
  })

  it('uses the selected GNU document for scores and diffs', () => {
    const prefix =
      Array.from({ length: 6000 }, (_, index) => `contextword${index}`).join(
        ' ',
      ) + '\n\n'
    const baseline = rankLicenses(gplWithAgplSection13(), licenses)
    const response = rankLicenses(prefix + gplWithAgplSection13(), licenses)

    expect(response.results.map((result) => result.licenseId)).toEqual([
      'GPL-3.0-only',
      'GPL-3.0-or-later',
      'AGPL-3.0-only',
      'AGPL-3.0-or-later',
    ])
    expect(response.results.map((result) => result.score)).toEqual(
      baseline.results.map((result) => result.score),
    )
    expect(baseline.results[0]?.score.f1).toBeGreaterThan(0.98)
    expect(
      response.results.every((result) => result.confidence === 'Possible'),
    ).toBe(true)
    expect(
      response.results.every((result) => !result.diff?.includes('contextword')),
    ).toBe(true)
    const lazyResponse = rankLicenses(
      prefix + gplWithAgplSection13(),
      licenses,
      { includeDiffs: false },
    )
    const lazyDiff = diffForResult(
      prefix + gplWithAgplSection13(),
      lazyResponse.results[0]!,
      licenses,
    )
    expect(lazyDiff).not.toContain('contextword')

    const marker = 'END OF TERMS AND CONDITIONS'
    const hybrid = gplWithAgplSection13()
    const markerEnd = hybrid.indexOf(marker) + marker.length
    const trailingContext = 'externalcontextword after the selected document'
    const truncatedWithTail =
      hybrid.slice(0, markerEnd) + '\n\n' + trailingContext
    const trailingResponse = rankLicenses(truncatedWithTail, licenses, {
      includeDiffs: false,
    })
    const trailingDiff = diffForResult(
      truncatedWithTail,
      trailingResponse.results[0]!,
      licenses,
    )
    expect(trailingResponse.conflicts).toHaveLength(1)
    expect(trailingDiff).not.toContain('externalcontextword')

    const canonicalTail = hybrid.slice(markerEnd).replace(/\s+/g, ' ').trim()
    const normalizedTailInput =
      hybrid.slice(0, markerEnd) +
      '\n\n' +
      canonicalTail +
      '\n\nexternalposttermsword'
    const normalizedTailResponse = rankLicenses(normalizedTailInput, licenses, {
      includeDiffs: false,
    })
    const normalizedTailDiff = diffSegmentsForResult(
      normalizedTailInput,
      normalizedTailResponse.results[0]!,
      licenses,
    )
    expect(normalizedTailResponse.conflicts).toHaveLength(1)
    expect(normalizedTailResponse.results[0]?.score).toEqual(
      baseline.results[0]?.score,
    )
    expect(normalizedTailDiff).toEqual(baseline.results[0]?.diffSegments)
    expect(
      normalizedTailDiff?.some((segment) =>
        segment.text.includes('externalposttermsword'),
      ),
    ).toBe(false)
  })

  it('does not combine separate or third-party GNU text into one conflict', () => {
    const gpl3 = byId.get('GPL-3.0-only') || ''
    const agpl3 = byId.get('AGPL-3.0-only') || ''
    const gplSection13 = licenseSection(
      gpl3,
      '13. Use with the GNU Affero General Public License.',
      '14. Revised Versions of this License.',
    )
    const agplSection13 = licenseSection(
      agpl3,
      '13. Remote Network Interaction; Use with the GNU General Public License.',
      '14. Revised Versions of this License.',
    )
    const thirdPartyHybrid = rankLicenses(
      `Third-party notices\n\n${gpl3.replace(gplSection13, agplSection13)}`,
      licenses,
      { includeDiffs: false },
    )
    const internalThirdPartyHybrid = rankLicenses(
      `GNU General Public License version 3\n\nThird-party notices\n\n${gpl3.replace(gplSection13, agplSection13)}`,
      licenses,
      { includeDiffs: false },
    )
    const titlelessThirdPartyHybrid = rankLicenses(
      'GNU General Public License version 3\n\nThird-party notices\n\n' +
        gpl3
          .replace(gplSection13, agplSection13)
          .replace(
            /^GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n\n/,
            '',
          )
          .replace(
            'Copyright © 2007 Free Software Foundation, Inc. <https://fsf.org/>\n\n',
            '',
          ),
      licenses,
      { includeDiffs: false },
    )

    for (const input of [
      `${gpl3}\n\n${agpl3}`,
      `${gpl3}\n\nThird-party notices\n\n${agplSection13}`,
    ]) {
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).conflicts,
      ).toBeUndefined()
    }
    expect(thirdPartyHybrid.inputType).toBe('mixed-license-text')
    expect(thirdPartyHybrid.results).toEqual([])
    expect(thirdPartyHybrid.conflicts).toBeUndefined()
    expect(thirdPartyHybrid.message).toContain('third-party text')
    expect(internalThirdPartyHybrid.results).toEqual([])
    expect(internalThirdPartyHybrid.conflicts).toBeUndefined()
    expect(internalThirdPartyHybrid.message).toContain('third-party text')
    expect(titlelessThirdPartyHybrid.results).toEqual([])
    expect(titlelessThirdPartyHybrid.conflicts).toBeUndefined()
    expect(titlelessThirdPartyHybrid.message).toContain('third-party text')
  })

  it('keeps a clean project GNU document ahead of a third-party hybrid', () => {
    const separator = String.fromCharCode(10, 10)
    const input =
      requiredLicenseText('GPL-3.0-only') +
      separator +
      'Third-party notices' +
      separator +
      gplWithAgplSection13()
    const response = rankLicenses(input, licenses)

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.conflicts).toBeUndefined()
    expect(response.results[0], JSON.stringify(response)).toMatchObject({
      licenseId: 'GPL-3.0-only',
      confidence: 'Possible',
      inputType: 'mixed-license-text',
    })
    expect(response.results[0]?.diff).toBe(
      'No material differences after normalization.',
    )
    expect(response.message).toBe(
      'Project license text detected separately from third-party license text.',
    )
  })

  it('uses the first valid third-party boundary for the project body', () => {
    const separator = String.fromCharCode(10, 10)
    const input =
      requiredLicenseText('GPL-3.0-only') +
      separator +
      'Third-party notices' +
      separator +
      'Bundled helper notes.' +
      separator +
      'Third-party notices' +
      separator +
      gplWithAgplSection13()
    const response = rankLicenses(input, licenses)

    expect(response.results[0]).toMatchObject({
      licenseId: 'GPL-3.0-only',
      inputType: 'mixed-license-text',
    })
    expect(response.results[0]?.diff).toBe(
      'No material differences after normalization.',
    )
    expect(response.message).toBe(
      'Project license text detected separately from third-party license text.',
    )
  })

  it(
    'bounds repeated third-party boundaries before restrictive handling',
    { timeout: 10_000 },
    () => {
      const separator = String.fromCharCode(10, 10)
      const earlierBoundaries = Array.from(
        { length: 20_000 },
        () => 'Third-party notices',
      ).join(separator)
      const response = rankLicenses(
        earlierBoundaries +
          separator +
          'Project license' +
          separator +
          requiredLicenseText('GPL-3.0-only') +
          separator +
          'Third-party notices' +
          separator +
          gplWithAgplSection13(),
        licenses,
        { includeDiffs: false },
      )

      expect(response.results[0], JSON.stringify(response)).toMatchObject({
        licenseId: 'GPL-3.0-only',
        inputType: 'mixed-license-text',
      })
      expect(response.message).toContain('Project license text detected')
    },
  )

  it(
    'bounds third-party candidates after the final project scope',
    { timeout: 10_000 },
    () => {
      const separator = String.fromCharCode(10, 10)
      const laterBoundaries = Array.from(
        { length: 20_000 },
        () => 'Third-party notices',
      ).join(separator)
      const response = rankLicenses(
        'Project license' +
          separator +
          laterBoundaries +
          separator +
          requiredLicenseText('GPL-3.0-only') +
          separator +
          'Third-party notices' +
          separator +
          gplWithAgplSection13(),
        licenses,
        { includeDiffs: false },
      )

      expect(response.conflicts).toBeUndefined()
      expect(response.results).toEqual([])
      expect(response.message).toContain('third-party text')
    },
  )

  it('falls through when the separated project body has no ranked result', () => {
    const separator = String.fromCharCode(10, 10)
    const response = rankLicenses(
      'README notes' +
        separator +
        requiredLicenseText('GPL-3.0-only') +
        separator +
        'Third-party notices' +
        separator +
        gplWithAgplSection13(),
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts).toBeUndefined()
    expect(response.results).toEqual([])
    expect(response.message).toContain('third-party text')
  })

  it.each([
    'The bundled helper is licensed under the MIT License.',
    'A separate bundled component is proprietary.',
  ])(
    'resets earlier dependency context at an explicit project scope: %s',
    (prefix) => {
      const separator = String.fromCharCode(10, 10)
      const response = rankLicenses(
        prefix +
          separator +
          'Project license' +
          separator +
          gplWithAgplSection13(),
        licenses,
        { includeDiffs: false },
      )

      expect(response.conflicts, prefix).toHaveLength(1)
      expect(response.results, prefix).toHaveLength(4)
    },
  )

  it('keeps a canonical-colliding project scope heading', () => {
    const separator = String.fromCharCode(10, 10)
    const response = rankLicenses(
      'The bundled helper is licensed under the MIT License.' +
        separator +
        'Source code license' +
        separator +
        gplWithAgplSection13(),
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts).toHaveLength(1)
    expect(response.results).toHaveLength(4)
  })

  it.each([
    'This project is proprietary.',
    'This project and its dependencies are proprietary.',
    'This project is proprietary and its main component may not be redistributed.',
  ])(
    'retains project-restrictive context across a project scope heading: %s',
    (prefix) => {
      const separator = String.fromCharCode(10, 10)
      const response = rankLicenses(
        prefix +
          separator +
          'Project license' +
          separator +
          gplWithAgplSection13(),
        licenses,
        { includeDiffs: false },
      )

      expect(response.conflicts, prefix).toBeUndefined()
      expect(response.results, prefix).toEqual([])
      expect(response.message, prefix).toContain('restrictive license text')
    },
  )

  it('resets project bodies at each explicit project scope', () => {
    const separator = String.fromCharCode(10, 10)
    const response = rankLicenses(
      'Project license' +
        separator +
        requiredLicenseText('GPL-3.0-only') +
        separator +
        'Project license' +
        separator +
        'Third-party notices' +
        separator +
        gplWithAgplSection13(),
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts).toBeUndefined()
    expect(response.results).toEqual([])
    expect(response.message).toContain('third-party text')
  })

  it('does not reuse an earlier project body after a new project scope', () => {
    const separator = String.fromCharCode(10, 10)
    const response = rankLicenses(
      requiredLicenseText('GPL-3.0-only') +
        separator +
        'Third-party notices' +
        separator +
        'Project license' +
        separator +
        gplWithAgplSection13(),
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts).toHaveLength(1)
    expect(response.results).toHaveLength(4)
  })
  it.each([
    'This project includes third-party dependencies.',
    'This project includes third party dependencies',
    '## This project includes third-party dependencies',
  ])(
    'does not treat a dependency inventory as third-party license scope: %s',
    (prefix) => {
      const separator = String.fromCharCode(10, 10)
      const response = rankLicenses(
        prefix + separator + gplWithAgplSection13(),
        licenses,
        { includeDiffs: false },
      )

      expect(response.conflicts, prefix).toHaveLength(1)
      expect(response.results, prefix).toHaveLength(4)
    },
  )

  it('keeps an earlier body outside a later project scope', () => {
    const separator = String.fromCharCode(10, 10)
    const response = rankLicenses(
      requiredLicenseText('GPL-3.0-only') +
        separator +
        'Third-party notices' +
        separator +
        'Project license' +
        separator +
        'Third-party notices' +
        separator +
        gplWithAgplSection13(),
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts).toBeUndefined()
    expect(response.results).toEqual([])
    expect(response.message).toContain('third-party text')
  })

  it('keeps restrictive tails ahead of an earlier clean project body', () => {
    const separator = String.fromCharCode(10, 10)
    const response = rankLicenses(
      requiredLicenseText('GPL-3.0-only') +
        separator +
        'Third-party notices' +
        separator +
        gplWithAgplSection13() +
        separator +
        'This project is proprietary.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts).toBeUndefined()
    expect(response.results).toEqual([])
    expect(response.message).toContain('restrictive license text')
  })

  it.each([
    'The license text above applies to third-party dependencies only.',
    'The license immediately above applies to bundled dependencies only.',
    'The GNU GPL text above is included for the vendored dependency.',
    'The notice above applies to the bundled library.',
    'The bundled library above is licensed under the GNU GPL v3 text.',
    'The license of the vendored dependency is set out above.',
    'The bundled dependency located above uses the GPL text.',
    'This license applies to the bundled helper.',
    'The license applies to the bundled helper.',
    'The license text applies to the bundled helper.',
    'The terms cover the bundled helper.',
    'This license applies to the bundled modules listed below.',
    'This license applies to third-party dependencies following our security review.',
    'These terms apply to third-party dependencies only.',
    'The licenses above apply to third-party dependencies only.',
    'The notices above apply to bundled libraries only.',
    'The copies above apply to vendored components only.',
    'The immediately preceding terms apply to third-party dependencies.',
    'The GNU General Public License above applies to the bundled library.',
    'The terms set forth above cover the vendored copy.',
    'Such terms apply to the bundled helper.',
    'The bundled helper is not only licensed under the same terms but also distributed under them.',
    'The bundled helper is not merely licensed under the same terms but also distributed under them.',
    'The bundled helper, although licensed under the same terms, remains listed separately.',
    'Neither the README nor the examples are relevant, but the bundled helper is licensed under the same terms.',
    'Neither the README nor the examples are relevant, and the bundled helper is licensed under the same terms.',
    'Neither the README nor the examples matter, and the bundled helper is licensed under the same terms.',
    'Neither the README nor the examples should matter, and the bundled helper is licensed under the same terms.',
    'The bundled dependency uses the license text printed earlier in this file.',
  ])(
    'keeps post-positioned backward scope in third-party tails: %s',
    (tail) => {
      const separator = String.fromCharCode(10, 10)
      const response = rankLicenses(
        gplWithAgplSection13() + separator + tail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.conflicts, tail).toBeUndefined()
      expect(response.results, tail).toEqual([])
      expect(response.message, tail).toContain('third-party text')
    },
  )

  it.each([
    'The license text above applies. It is for third-party dependencies only.',
    'The license text above applies. Its terms cover the bundled helper only.',
  ])('keeps split backward scope in third-party tails: %s', (tail) => {
    const separator = String.fromCharCode(10, 10)
    const thirdPartyResponse = rankLicenses(
      gplWithAgplSection13() + separator + tail,
      licenses,
      { includeDiffs: false },
    )
    const projectResponse = rankLicenses(
      requiredLicenseText('GPL-3.0-only') +
        separator +
        gplWithAgplSection13() +
        separator +
        tail,
      licenses,
      { includeDiffs: false },
    )

    expect(thirdPartyResponse.conflicts).toBeUndefined()
    expect(thirdPartyResponse.results).toEqual([])
    expect(thirdPartyResponse.message).toContain('third-party text')
    expect(projectResponse.conflicts).toBeUndefined()
    expect(projectResponse.results[0]).toMatchObject({
      licenseId: 'GPL-3.0-only',
      inputType: 'mixed-license-text',
    })
    expect(projectResponse.message).toContain('Project license text detected')
  })

  it('preserves tail sentence boundaries after normalized appendix matching', () => {
    const separator = String.fromCharCode(10, 10)
    const response = rankLicenses(
      reflowFirstPostTermsNewline(gplWithAgplSection13()) +
        separator +
        'The license above applies to this project. Third-party dependencies are listed below.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts).toHaveLength(1)
    expect(response.results).toHaveLength(4)
  })
  it.each([
    'This project is also licensed under the same terms.',
    'This software is licensed under the same terms.',
    'This application is licensed under the same terms.',
    'This program is licensed under the same terms.',
    'This work is licensed under the same terms.',
    'The license above applies to this software.',
    'The bundled helper, although this project is licensed under the same terms, remains listed separately.',
    'This project continues to be licensed under the same terms.',
    'This project remains licensed under the license above.',
    'This project has since been governed by the preceding terms.',
    'However, this project is also licensed under the same terms.',
    'Note: This project remains licensed under the license above.',
    'For clarity, this project is governed by the preceding terms.',
    'This project is licensed under the same terms and includes a bundled helper.',
    'The license above applies to this project and the bundled helper.',
    'Such terms apply to this project.',
    'The license text above applies to this project.',
    'The license above also applies to this project.',
    'The terms set forth above govern this project.',
    'This project is governed by the license text printed earlier in this file.',
    'This project is subject to the license set out above.',
    'The license text stated above governs this project.',
  ])(
    'keeps conflicts when a third-party tail also applies to the project: %s',
    (projectTail) => {
      const separator = String.fromCharCode(10, 10)
      const response = rankLicenses(
        gplWithAgplSection13() +
          separator +
          'The license above applies to the bundled helper. ' +
          projectTail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.conflicts, projectTail).toHaveLength(1)
      expect(response.results, projectTail).toHaveLength(4)
    },
  )

  it.each([
    'The bundled helper compares the same terms for documentation.',
    'The bundled helper is not licensed under the same terms.',
    'The bundled helper is not currently licensed under the same terms.',
    'The bundled helper is neither licensed under the same terms nor distributed under them.',
    'Neither the bundled helper nor the dependency is licensed under the same terms.',
    'Neither the bundled helper nor the dependency is licensed under the same terms, but both remain listed for reference.',
    'Neither the bundled helper nor the dependency, however, is licensed under the same terms.',
    'Neither the helper nor the dependency, although both are listed, is licensed under the same terms.',
    'The dependency is included without being licensed under the same license.',
    'The dependency is included without ever being licensed under the same license.',
    'The helper was shipped without ever having been governed by such terms.',
    'The dependency was never distributed under the same license.',
    'The bundled component is no longer governed by such terms.',
    'The bundled helper has never been licensed under the same terms.',
    'The component is no longer being governed by such terms.',
    "The dependency hasn't been distributed under the same license.",
    'The helper should not be covered by the same terms.',
    'This project documents the same terms for comparison.',
    'This project documents the license above for comparison.',
    'This project compares the preceding terms for documentation.',
  ])('does not infer scope from descriptive same-terms prose: %s', (tail) => {
    const separator = String.fromCharCode(10, 10)
    const response = rankLicenses(
      gplWithAgplSection13() + separator + tail,
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts, tail).toHaveLength(1)
    expect(response.results, tail).toHaveLength(4)
  })

  it.each([
    'This project documents the same terms for comparison.',
    'This project documents the license above for comparison.',
    'This project is licensed under MIT, whose identifier appears earlier in this README.',
    "The license above also applies to this project's documentation.",
    "The license above also applies to this project's examples.",
    "The license above also applies to this project's assets.",
    'The documentation for this project is licensed under the license above.',
    "The license above applies to this project's API documentation.",
    "The license above applies to this project's bundled helper.",
    "The preceding terms govern this project's dependencies.",
    'The license above covers this project library.',
  ])(
    'keeps explicit third-party scope when project prose only discusses the terms: %s',
    (projectProse) => {
      const separator = String.fromCharCode(10, 10)
      const response = rankLicenses(
        gplWithAgplSection13() +
          separator +
          'The license above applies to the bundled helper. ' +
          projectProse,
        licenses,
        { includeDiffs: false },
      )

      expect(response.conflicts, projectProse).toBeUndefined()
      expect(response.results, projectProse).toEqual([])
      expect(response.message, projectProse).toContain('third-party text')
    },
  )

  it('keeps split backward scope after normalized appendix matching', () => {
    const separator = String.fromCharCode(10, 10)
    const response = rankLicenses(
      reflowFirstPostTermsNewline(gplWithAgplSection13()) +
        separator +
        'The license text above applies. Its terms cover the bundled helper only.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts).toBeUndefined()
    expect(response.results).toEqual([])
    expect(response.message).toContain('third-party text')
  })

  it.each([
    'The license above applies to this project. Third-party dependencies are listed below.',
    'The license above applies to this project. These bundled dependencies are listed below.',
  ])(
    'does not join unrelated backward and forward tail sentences: %s',
    (tail) => {
      const separator = String.fromCharCode(10, 10)
      const response = rankLicenses(
        gplWithAgplSection13() + separator + tail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.conflicts, tail).toHaveLength(1)
      expect(response.results, tail).toHaveLength(4)
    },
  )

  it('keeps a clean project GNU document before a tail-scoped hybrid', () => {
    const separator = String.fromCharCode(10, 10)
    const response = rankLicenses(
      requiredLicenseText('GPL-3.0-only') +
        separator +
        gplWithAgplSection13() +
        separator +
        'The license text above applies to third-party dependencies only.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts).toBeUndefined()
    expect(response.results[0], JSON.stringify(response)).toMatchObject({
      licenseId: 'GPL-3.0-only',
      inputType: 'mixed-license-text',
    })
    expect(response.message).toContain('Project license text detected')
  })

  it.each([
    'Dependency inventory follows.',
    'The following license applies to the bundled modules.',
    'The license below applies to bundled modules.',
  ])('does not apply a non-backward tail to the GNU document: %s', (tail) => {
    const separator = String.fromCharCode(10, 10)
    const response = rankLicenses(
      gplWithAgplSection13() + separator + tail,
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts, tail).toHaveLength(1)
    expect(response.results, tail).toHaveLength(4)
  })

  it.each(['GPL-3.0', 'AGPL-3.0'])(
    'keeps a hybrid body out of legacy SPDX handling for %s',
    (legacyId) => {
      const response = rankLicenses(
        `SPDX-License-Identifier: ${legacyId}\n\n${gplWithAgplSection13()}`,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType).toBe('mixed-license-text')
      expect(response.spdxExpression).toBe(legacyId)
      expect(response.legacyAlias?.legacyId).toBe(legacyId)
      expect(response.conflicts, response.message).toHaveLength(1)
      expect(response.results).toHaveLength(4)
      expect(
        response.results.every(
          (result) =>
            result.confidence === 'Possible' && result.flags.needsManualReview,
        ),
      ).toBe(true)
    },
  )

  it('preserves legacy SPDX metadata when restrictive context wins', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: GPL-3.0\n\n' +
        'This project is proprietary.\n\n' +
        gplWithAgplSection13(),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('GPL-3.0')
    expect(response.legacyAlias?.legacyId).toBe('GPL-3.0')
    expect(response.results).toEqual([])
    expect(response.conflicts).toBeUndefined()
    expect(response.message).toBe(
      'SPDX identifier conflicts with restrictive license text.',
    )
  })

  it('keeps third-party SPDX bodies out of the family conflict path', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: GPL-3.0-only\n\n' +
        'Third-party notices\n\n' +
        gplWithAgplSection13(),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('GPL-3.0-only')
    expect(response.results).toEqual([])
    expect(response.conflicts).toBeUndefined()
    expect(response.message).toContain('restrictive license text')
  })

  it.each(['MIT', 'Apache-2.0'])(
    'skips project-body extraction for a leading %s label',
    (licenseId) => {
      const separator = String.fromCharCode(10, 10)
      const response = rankLicenses(
        'License: ' +
          licenseId +
          separator +
          requiredLicenseText('GPL-3.0-only') +
          separator +
          'Third-party notices' +
          separator +
          gplWithAgplSection13(),
        licenses,
        { includeDiffs: false },
      )

      expect(response.results).toEqual([])
      expect(response.message).toContain('third-party text')
      expect(response.message).not.toContain('Project license text detected')
    },
  )

  it('skips project-body extraction for declared SPDX input', () => {
    const separator = String.fromCharCode(10, 10)
    const response = rankLicenses(
      'SPDX-License-Identifier: GPL-3.0-only' +
        separator +
        requiredLicenseText('GPL-3.0-only') +
        separator +
        'Third-party notices' +
        separator +
        gplWithAgplSection13(),
      licenses,
      { includeDiffs: false },
    )

    expect(response.spdxExpression).toBe('GPL-3.0-only')
    expect(response.message).not.toContain('Project license text detected')
  })

  it('surfaces family conflicts behind unrelated SPDX declarations', () => {
    const gpl3 = byId.get('GPL-3.0-only') || ''
    const agpl3 = byId.get('AGPL-3.0-only') || ''
    const hybrid = gpl3.replace(
      licenseSection(
        gpl3,
        '13. Use with the GNU Affero General Public License.',
        '14. Revised Versions of this License.',
      ),
      licenseSection(
        agpl3,
        '13. Remote Network Interaction; Use with the GNU General Public License.',
        '14. Revised Versions of this License.',
      ),
    )

    const response = rankLicenses(
      `SPDX-License-Identifier: MIT\n\n${hybrid}`,
      licenses,
      { includeDiffs: false },
    )

    expect(response.spdxExpression).toBe('MIT')
    expect(response.conflicts).toHaveLength(1)
    expect(response.results.map((result) => result.licenseId)).toEqual([
      'GPL-3.0-only',
      'GPL-3.0-or-later',
      'AGPL-3.0-only',
      'AGPL-3.0-or-later',
    ])
  })

  it('surfaces family conflicts behind unrelated legacy SPDX declarations', () => {
    const response = rankLicenses(
      `SPDX-License-Identifier: GPL-2.0\n\n${gplWithAgplSection13()}`,
      licenses,
      { includeDiffs: false },
    )

    expect(response.spdxExpression).toBe('GPL-2.0')
    expect(response.legacyAlias?.legacyId).toBe('GPL-2.0')
    expect(response.conflicts).toHaveLength(1)
    expect(response.results.map((result) => result.licenseId)).toEqual([
      'GPL-3.0-only',
      'GPL-3.0-or-later',
      'AGPL-3.0-only',
      'AGPL-3.0-or-later',
    ])
  })

  it('surfaces family conflicts behind malformed SPDX declarations', () => {
    const response = rankLicenses(
      `SPDX-License-Identifier: GPL-3.0-only,\n\n${gplWithAgplSection13()}`,
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts).toHaveLength(1)
    expect(response.results.map((result) => result.licenseId)).toEqual([
      'GPL-3.0-only',
      'GPL-3.0-or-later',
      'AGPL-3.0-only',
      'AGPL-3.0-or-later',
    ])
  })

  it('leaves compound SPDX declarations on existing paths', () => {
    for (const declaration of [
      'GPL-3.0-only OR MIT',
      'GPL-3.0-only WITH Classpath-exception-2.0',
    ]) {
      const response = rankLicenses(
        `SPDX-License-Identifier: ${declaration}\n\n${gplWithAgplSection13()}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.conflicts).toBeUndefined()
    }
  })

  it.each(['GPL-3.0-only OR AGPL-3.0-only', 'MIT OR Apache-2.0'])(
    'keeps conflicting GNU body identities under review on pure OR paths: %s',
    (expression) => {
      const canonical = requiredLicenseText('GPL-3.0-only')
      const prefix =
        `SPDX-License-Identifier: ${expression}\n\n` +
        'This project is licensed under GPL-3.0-only.\n\n'
      const normal = rankLicenses(prefix + canonical, licenses, {
        includeDiffs: false,
      })
      expect(normal.results[0]).toMatchObject({
        licenseId: 'GPL-3.0-only',
        confidence: 'Exact',
        flags: { needsManualReview: false },
      })
      const hybrid = canonical.replace(
        'GNU GENERAL PUBLIC LICENSE',
        'GNU AFFERO GENERAL PUBLIC LICENSE',
      )
      const response = rankLicenses(prefix + hybrid, licenses, {
        includeDiffs: false,
      })
      expect(response.results.length).toBeGreaterThan(0)
      expect(
        response.results.every((result) => result.flags.needsManualReview),
      ).toBe(true)
      expect(response.results.every((result) => !result.scoreIsSynthetic)).toBe(
        true,
      )
      for (const result of response.results) {
        expect(result.score).toEqual(
          scoreText(
            'This project is licensed under GPL-3.0-only.\n\n' + hybrid,
            requiredLicenseText(result.licenseId),
          ),
        )
      }
      expect(
        response.results.some((result) => result.confidence === 'Exact'),
      ).toBe(false)
    },
  )

  it.each(['prefix', 'terms', 'tail'])(
    'rejects added %s restrictions in foreign SPDX GNU identity conflicts',
    (position) => {
      const hybrid = requiredLicenseText('GPL-3.0-only').replace(
        'GNU GENERAL PUBLIC LICENSE',
        'GNU AFFERO GENERAL PUBLIC LICENSE',
      )
      const restriction = 'This project is proprietary.'
      const body =
        position === 'prefix'
          ? restriction + '\n\n' + hybrid
          : position === 'terms'
            ? hybrid.replace(
                '0. Definitions.',
                '0. Definitions.\n\n' + restriction,
              )
            : hybrid + '\n\n' + restriction
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT OR Apache-2.0\n\n' +
          'This project is licensed under GPL-3.0-only.\n\n' +
          body,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toEqual([])
      expect(response.conflicts).toBeUndefined()
      expect(response.message).toContain('restrictive license text')
    },
  )

  it.each([
    'MIT OR Apache-2.0',
    'GPL-3.0-only OR AGPL-3.0-only',
    'GPL-3.0-only WITH Classpath-exception-2.0',
  ])('keeps ambiguous GNU document boundaries on compound paths: %s', (id) => {
    const body = requiredLicenseText('GPL-3.0-only')
    const prefix =
      `SPDX-License-Identifier: ${id}\n\n` +
      'This project is licensed under GPL-3.0-only.\n\n'
    const normal = rankLicenses(prefix + body, licenses, {
      includeDiffs: false,
    })
    expect(normal.results.length).toBeGreaterThan(0)
    const response = rankLicenses(
      prefix + body.replace('END OF TERMS AND CONDITIONS', ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.results).toHaveLength(0)
    expect(response.spdxExpression).toBe(id)
    expect(response.message).toContain('ambiguous document boundaries')
  })

  it('does not duplicate exact results for repeated SPDX IDs', () => {
    const response = rankLicenses(
      `SPDX-License-Identifier: MIT OR MIT\n\n${byId.get('MIT')}`,
      licenses,
      { includeDiffs: false },
    )

    expect(response.results.map((result) => result.licenseId)).toEqual(['MIT'])
    expect(response.results[0]?.confidence).toBe('Exact')
  })

  it.each(['GPL-3.0-only', 'MIT'])(
    'surfaces family conflicts behind %s license labels',
    (licenseId) => {
      const response = rankLicenses(
        `License: ${licenseId}\n\n${gplWithAgplSection13()}`,
        licenses,
        { includeDiffs: false },
      )

      expect(response.conflicts, response.message).toHaveLength(1)
      expect(response.results.map((result) => result.licenseId)).toEqual([
        'GPL-3.0-only',
        'GPL-3.0-or-later',
        'AGPL-3.0-only',
        'AGPL-3.0-or-later',
      ])
    },
  )

  it('surfaces family conflicts after a prefixed license label', () => {
    const response = rankLicenses(
      'Copyright 2026 Example Corp\nLicense: MIT\n\n' + gplWithAgplSection13(),
      licenses,
      { includeDiffs: false },
    )

    expect(response.conflicts, response.message).toHaveLength(1)
    expect(response.results.map((result) => result.licenseId)).toEqual([
      'GPL-3.0-only',
      'GPL-3.0-or-later',
      'AGPL-3.0-only',
      'AGPL-3.0-or-later',
    ])
  })

  it('keeps AGPL body matches when earlier prose mentions GPL', () => {
    const response = rankLicenses(
      'See also the GNU General Public License for background.' +
        String.fromCharCode(10, 10) +
        (byId.get('AGPL-3.0-only') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('full-license-text')
    expect(response.results[0]?.licenseId).toMatch(/^AGPL-3\.0-/)
    expect(response.results[0]?.confidence).toBe('Possible')
    expectNoLicensePrefixes(response, ['GPL-', 'LGPL-'])
  })

  it('keeps high-recall AGPL body matches after opening AGPL wording is removed', () => {
    const agpl3 = byId.get('AGPL-3.0-only') || ''
    const strippedAgpl3 = agpl3
      .replace(
        /^GNU AFFERO GENERAL PUBLIC LICENSE\nVersion 3, 19 November 2007\n\n/,
        '',
      )
      .replace(
        'The GNU Affero General Public License is a free, copyleft license for software and other kinds of works, specifically designed to ensure cooperation with the community in the case of network server software.\n\n',
        '',
      )
    const response = rankLicenses(strippedAgpl3, licenses, {
      includeDiffs: false,
    })

    expect(response.inputType).toBe('full-license-text')
    expect(response.results[0]?.licenseId).toMatch(/^AGPL-3\.0-/)
    expect(response.results[0]?.confidence).toBe('Possible')
    expectNoLicensePrefixes(response, ['GPL-', 'LGPL-'])
  })

  it('keeps modified full-license matches with large non-word tails', () => {
    const mit = byId.get('MIT') || ''
    const modifiedMit = mit.replace(
      'Permission is hereby granted',
      'Permission is granted',
    )
    const response = rankLicenses(
      modifiedMit + String.fromCharCode(10, 10) + '.'.repeat(220_000),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('full-license-text')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
    })
    expect(response.results[0]?.confidence).not.toBe('Unknown')
  })

  it('rejects oversized inputs before ranking licenses', () => {
    const response = rankLicenses('x'.repeat(maxInputSize + 1), licenses)

    expect(response).toMatchObject({
      inputType: 'unknown',
      results: [],
      message: inputTooLargeMessage,
    })
  })

  it('allows size-checked inputs to be reconstructed internally', () => {
    const mitText = byId.get('MIT') || ''
    const prefix = 'License: MIT OR Apache-2.0\n\n' + mitText + '\n'
    const input = prefix + '.'.repeat(maxInputSize - new Blob([prefix]).size)
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(new Blob([input]).size).toBe(maxInputSize)
    expect(response.message).not.toBe(inputTooLargeMessage)
    expect(response.results.some((result) => result.licenseId === 'MIT')).toBe(
      true,
    )
  })

  it('keeps short GPL headers from surfacing AGPL candidates', () => {
    const response = rankLicenses(
      'Licensed under GNU General Public License version 3 only',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]?.licenseId).toMatch(/^GPL-3\.0-/)
    expectNoLicensePrefixes(response, ['AGPL-', 'LGPL-'])
  })

  it('detects SPDX identifiers exactly', () => {
    const response = rankLicenses('SPDX-License-Identifier: MIT', licenses)
    expect(response.inputType).toBe('spdx-expression')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
      scoreIsSynthetic: true,
      flags: { isLegacyId: false },
    })

    for (const input of ['MIT -->', 'MIT */']) {
      const bareCommentResponse = rankLicenses(input, licenses)
      expect(bareCommentResponse.inputType, input).toBe('spdx-expression')
      expect(bareCommentResponse.results[0], input).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }

    const markdownBulletResponse = rankLicenses(
      '- SPDX-License-Identifier: MIT',
      licenses,
    )
    expect(markdownBulletResponse.inputType).toBe('spdx-expression')
    expect(markdownBulletResponse.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })

    const bareCompoundResponse = rankLicenses('( MIT OR Apache-2.0 )', licenses)
    expect(bareCompoundResponse.inputType).toBe('spdx-expression')
    expect(bareCompoundResponse.message).toContain('future parser')
    expect(bareCompoundResponse.results).toHaveLength(0)

    const bareUnsupportedResponse = rankLicenses('BSD-4-Clause', licenses)
    expect(bareUnsupportedResponse.inputType).toBe('spdx-expression')
    expect(bareUnsupportedResponse.spdxExpression).toBe('BSD-4-Clause')
    expect(bareUnsupportedResponse.message).toContain('future parser')
    expect(bareUnsupportedResponse.results).toHaveLength(0)

    const repeatedLineResponse = rankLicenses(
      'SPDX-License-Identifier: MIT\nSPDX-License-Identifier: mit',
      licenses,
    )
    expect(repeatedLineResponse.inputType).toBe('spdx-expression')
    expect(repeatedLineResponse.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })

    for (const input of [
      '<!-- SPDX-License-Identifier: MIT --> Copyright 2026',
      '/* SPDX-License-Identifier: MIT */ Copyright 2026',
      '/*\n * SPDX-License-Identifier: MIT */ Copyright 2026',
    ]) {
      const commentResponse = rankLicenses(input, licenses)
      expect(commentResponse.inputType, input).toBe('spdx-expression')
      expect(commentResponse.results[0], input).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }

    for (const input of [
      'SPDX-License-Identifier: MIT # internal note',
      'SPDX-License-Identifier: MIT // internal note',
      'SPDX-License-Identifier: MIT ; internal note',
      'SPDX-License-Identifier: MIT -- internal note',
      'SPDX-License-Identifier: MIT; internal note',
      'SPDX-License-Identifier: MIT-- internal note',
      'SPDX-License-Identifier: MIT// internal note',
      'SPDX-License-Identifier: MIT# internal note',
      'SPDX-License-Identifier: MIT /* internal note */',
      'SPDX-License-Identifier: MIT/* internal note */',
      'SPDX-License-Identifier: MIT; Acme, Corp',
      'SPDX-License-Identifier: MIT; Copyright, Holder',
      'SPDX-License-Identifier: MIT; additional license information',
      'SPDX-License-Identifier: MIT; also see LICENSE',
      'SPDX-License-Identifier: MIT; also see license file',
      'SPDX-License-Identifier: MIT; INTERNAL, TESTING',
      'SPDX-License-Identifier: MIT; ACME-2024',
      'SPDX-License-Identifier: MIT; Apache-2.0 with runtime dependencies',
      'SPDX-License-Identifier: MIT; Apache-2.0 (runtime dependency)',
      'SPDX-License-Identifier: MIT; Apache-2.0 and ISC for dependencies',
      'SPDX-License-Identifier: MIT; Apache-2.0 for dependencies; ISC',
      'SPDX-License-Identifier: MIT; Apache-2.0 for package dependencies',
      'SPDX-License-Identifier: MIT; Apache License 2.0 for source code dependencies',
      'SPDX-License-Identifier: MIT; also Apache-2.0 for dependencies',
      'SPDX-License-Identifier: MIT; also; Apache-2.0 for dependencies',
      'SPDX-License-Identifier: MIT; also under Apache-2.0 for dependencies',
      'SPDX-License-Identifier: MIT; also licensed under Apache-2.0 for runtime dependencies',
      'SPDX-License-Identifier: MIT; also licensed under Apache License 2.0 for dependencies',
      'SPDX-License-Identifier: MIT; UTF-8',
      'SPDX-License-Identifier: MIT; RFC-2119',
      'SPDX-License-Identifier: MIT; ISO-639-1',
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10) +
        'Release-Notes-2026',
      'SPDX-License-Identifier: MIT' + String.fromCharCode(10) + 'Version-1.0',
    ]) {
      const inlineCommentResponse = rankLicenses(input, licenses)
      expect(inlineCommentResponse.inputType, input).toBe('spdx-expression')
      expect(inlineCommentResponse.results[0], input).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }

    const inlineCommentHeaderResponse = rankLicenses(
      'SPDX-License-Identifier: MIT // Licensed under Apache-2.0',
      licenses,
      { includeDiffs: false },
    )
    expect(inlineCommentHeaderResponse.inputType).toBe('spdx-expression')
    expect(inlineCommentHeaderResponse.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })

    const semicolonResponse = rankLicenses(
      'SPDX-License-Identifier: MIT; Apache-2.0',
      licenses,
    )
    expect(semicolonResponse.inputType).toBe('unknown')
    expect(semicolonResponse.message).toContain('Unknown')
    expect(semicolonResponse.results).toHaveLength(0)

    for (const input of [
      'SPDX-License-Identifier: MIT; and Apache-2.0',
      'SPDX-License-Identifier: MIT; or Apache-2.0',
      'SPDX-License-Identifier: MIT; with Classpath-exception-2.0',
    ]) {
      const malformedLowercaseTailResponse = rankLicenses(input, licenses)
      expect(malformedLowercaseTailResponse.inputType, input).toBe('unknown')
      expect(malformedLowercaseTailResponse.message, input).toContain('Unknown')
      expect(malformedLowercaseTailResponse.results, input).toHaveLength(0)
    }

    const commaListResponse = rankLicenses(
      'SPDX-License-Identifier: MIT, BSD-3-Clause',
      licenses,
    )
    expect(commaListResponse.inputType).toBe('unknown')
    expect(commaListResponse.message).toContain('Unknown')
    expect(commaListResponse.results).toHaveLength(0)

    const annotatedSemicolonResponse = rankLicenses(
      'SPDX-License-Identifier: MIT; Apache-2.0 (Apache License)',
      licenses,
    )
    expect(annotatedSemicolonResponse.inputType).toBe('unknown')
    expect(annotatedSemicolonResponse.message).toContain('Unknown')
    expect(annotatedSemicolonResponse.results).toHaveLength(0)

    const lowercaseOperatorSemicolonResponse = rankLicenses(
      'SPDX-License-Identifier: MIT; Apache-2.0 and ISC',
      licenses,
    )
    expect(lowercaseOperatorSemicolonResponse.inputType).toBe('unknown')
    expect(lowercaseOperatorSemicolonResponse.message).toContain('Unknown')
    expect(lowercaseOperatorSemicolonResponse.results).toHaveLength(0)

    for (const input of [
      'SPDX-License-Identifier: MIT; dual license; Apache-2.0',
      'SPDX-License-Identifier: MIT; dual licensed; Apache-2.0',
      'SPDX-License-Identifier: MIT; dual-licensed; Apache-2.0',
      'SPDX-License-Identifier: MIT; dual licensing; Apache-2.0',
      'SPDX-License-Identifier: MIT; internal note; also Apache-2.0',
      'SPDX-License-Identifier: MIT; additional license; Apache-2.0',
      'SPDX-License-Identifier: MIT; additional licenses; Apache-2.0',
      'SPDX-License-Identifier: MIT; additional licensing; Apache-2.0',
      'SPDX-License-Identifier: MIT; multiple licenses; Apache-2.0',
      'SPDX-License-Identifier: MIT; alternative licensing; Apache-2.0',
      'SPDX-License-Identifier: MIT; other licences; Apache-2.0',
      'SPDX-License-Identifier: MIT; alternatively licensed; Apache-2.0',
      'SPDX-License-Identifier: MIT; also available; ISC',
      'SPDX-License-Identifier: MIT; also Apache-2.0',
      'SPDX-License-Identifier: MIT; also; ISC',
      'SPDX-License-Identifier: MIT; also under Apache-2.0',
      'SPDX-License-Identifier: MIT; also under Apache 2.0',
      'SPDX-License-Identifier: MIT; also under BSD 3-Clause',
      'SPDX-License-Identifier: MIT; also licensed under Apache License 2.0',
      'SPDX-License-Identifier: MIT; also under; Apache License 2.0',
      'SPDX-License-Identifier: MIT; also licensed under Apache-2.0',
      'SPDX-License-Identifier: MIT; also released under Apache-2.0',
      'SPDX-License-Identifier: MIT; additional licenses Apache License 2.0',
      'SPDX-License-Identifier: MIT; additional licenses Creative Commons Zero v1.0 Universal',
      'SPDX-License-Identifier: MIT; dual license; Common Development and Distribution License 1.0',
      'SPDX-License-Identifier: MIT; alternatively licensed under Do What The F*ck You Want To Public License',
      'SPDX-License-Identifier: MIT; Apache-2.0 or later',
      'SPDX-License-Identifier: MIT; Apache-2.0 for dependencies and source code',
      'SPDX-License-Identifier: MIT; Apache-2.0 for dependencies and this project',
      'SPDX-License-Identifier: MIT; Apache-2.0 for dependencies and BSD-3-Clause for this project',
      'SPDX-License-Identifier: MIT; Apache License 2.0 for dependencies and BSD 3-Clause for source code',
    ]) {
      const secondaryLicenseCueResponse = rankLicenses(input, licenses)
      expect(secondaryLicenseCueResponse.inputType, input).toBe('unknown')
      expect(secondaryLicenseCueResponse.message, input).toContain('Unknown')
      expect(secondaryLicenseCueResponse.results, input).toHaveLength(0)
    }

    for (const input of [
      'SPDX-License-Identifier: MIT; internal note; Apache-2.0',
      'SPDX-License-Identifier: MIT; also internal note; Apache-2.0',
      'SPDX-License-Identifier: MIT; note; Apache License 2.0',
      'SPDX-License-Identifier: MIT; note; BSD 3-Clause',
      'SPDX-License-Identifier: MIT; see also; ISC',
    ]) {
      const semicolonNoteResponse = rankLicenses(input, licenses)
      expect(semicolonNoteResponse.inputType, input).toBe('spdx-expression')
      expect(semicolonNoteResponse.results[0], input).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }

    const malformedWithSemicolonResponse = rankLicenses(
      'SPDX-License-Identifier: MIT; Apache-2.0 WITH GPL-2.0-only',
      licenses,
    )
    expect(malformedWithSemicolonResponse.inputType).toBe('unknown')
    expect(malformedWithSemicolonResponse.message).toContain('Unknown')
    expect(malformedWithSemicolonResponse.results).toHaveLength(0)

    const uppercaseProseOperatorResponse = rankLicenses(
      'SPDX-License-Identifier: MIT; Apache-2.0 AND ISC for dependencies',
      licenses,
    )
    expect(uppercaseProseOperatorResponse.inputType).toBe('unknown')
    expect(uppercaseProseOperatorResponse.message).toContain('Unknown')
    expect(uppercaseProseOperatorResponse.results).toHaveLength(0)

    const unsupportedSemicolonResponse = rankLicenses(
      'SPDX-License-Identifier: MIT; LicenseRef-Proprietary',
      licenses,
    )
    expect(unsupportedSemicolonResponse.inputType).toBe('unknown')
    expect(unsupportedSemicolonResponse.message).toContain('Unknown')
    expect(unsupportedSemicolonResponse.results).toHaveLength(0)

    for (const tail of ['LicenseRef-', 'DocumentRef-doc:LicenseRef-']) {
      const malformedTailResponse = rankLicenses(
        `SPDX-License-Identifier: MIT; ${tail}`,
        licenses,
      )
      expect(malformedTailResponse.inputType, tail).toBe('unknown')
      expect(malformedTailResponse.message, tail).toContain('Unknown')
      expect(malformedTailResponse.results, tail).toHaveLength(0)
    }

    for (const tail of [
      'SSPL-1.0',
      'SSPL-1.0 (Server Side Public License)',
      'BUSL-1.1',
      'Elastic-2.0',
      'PolyForm-Noncommercial-1.0.0',
      'GPL-2.0+',
      'gpl-2.0+',
      'gpl-2.0+ (GNU General Public License)',
    ]) {
      const unsupportedTailResponse = rankLicenses(
        `SPDX-License-Identifier: MIT; ${tail}`,
        licenses,
      )
      expect(unsupportedTailResponse.inputType, tail).toBe('unknown')
      expect(unsupportedTailResponse.message, tail).toContain('Unknown')
      expect(unsupportedTailResponse.results, tail).toHaveLength(0)
    }

    const licenseRefBodyResponse = rankLicenses(
      'SPDX-License-Identifier: MIT\nLicenseRef-Proprietary',
      licenses,
    )
    expect(licenseRefBodyResponse.inputType).toBe('mixed-license-text')
    expect(licenseRefBodyResponse.message).toContain('conflicts')
    expect(licenseRefBodyResponse.results).toHaveLength(0)

    const lowercaseWithBodyResponse = rankLicenses(
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10) +
        'GPL-2.0-only with Classpath-exception-2.0',
      licenses,
    )
    expect(lowercaseWithBodyResponse.inputType).toBe('mixed-license-text')
    expect(lowercaseWithBodyResponse.message).toContain('conflicts')
    expect(lowercaseWithBodyResponse.results).toHaveLength(0)

    for (const bodyId of [
      'SSPL-1.0',
      'BUSL-1.1',
      'Elastic-2.0',
      'PolyForm-Noncommercial-1.0.0',
      'Not-A-License',
      'LicenseRef-',
      'DocumentRef-doc:LicenseRef-',
      'GPL-2.0+',
      'gpl-2.0+',
    ]) {
      const unsupportedBodyResponse = rankLicenses(
        `SPDX-License-Identifier: MIT\n${bodyId}`,
        licenses,
      )
      expect(unsupportedBodyResponse.inputType, bodyId).toBe(
        'mixed-license-text',
      )
      expect(unsupportedBodyResponse.message, bodyId).toContain('conflicts')
      expect(unsupportedBodyResponse.results, bodyId).toHaveLength(0)
    }

    for (const bodyLine of [
      'License: SSPL-1.0',
      'License: SSPL-1.0 (Server Side Public License)',
      'License: Apache-2.0 (Apache License)',
      'License: Apache-2.0, ISC',
      'License: CECILL-2.1',
      'License: MIT and Apache-2.0',
      'License: MIT WITH GPL-2.0-only',
      'License: MIT WITH LicenseRef-Custom',
      'License: MIT with GPL-2.0-only',
      'License: MIT with LicenseRef-Custom',
      'License: OFL-1.1',
      'License: OSL-3.0',
      'License: LicenseRef- or Apache-2.0',
      'License: W3C-20150513',
      'License: ZPL-2.1',
      'License: gpl-2.0+ (GNU General Public License)',
      'License-Identifier: BUSL-1.1',
      'License-Identifier: DocumentRef-guide',
      'Project License' + String.fromCharCode(10) + 'SSPL-1.0',
      'Project License: SSPL-1.0',
      'Source License: BUSL-1.1',
      '# License: Elastic-2.0',
      '<!-- License: SSPL-1.0 -->',
    ]) {
      const unsupportedBodyLabelResponse = rankLicenses(
        `SPDX-License-Identifier: MIT\n${bodyLine}`,
        licenses,
      )
      expect(unsupportedBodyLabelResponse.inputType, bodyLine).toBe(
        'mixed-license-text',
      )
      expect(unsupportedBodyLabelResponse.message, bodyLine).toContain(
        'conflicts',
      )
      expect(unsupportedBodyLabelResponse.results, bodyLine).toHaveLength(0)
    }

    for (const bodyLine of [
      'License: Product-1.0',
      'Project License: Product-1.0',
      'Source License: Widget-2026.1',
      'License: 3D-1.0',
      'License: AI-2.0',
      'Project License: US-1.0',
    ]) {
      const productVersionBodyLabelResponse = rankLicenses(
        `SPDX-License-Identifier: MIT\n${bodyLine}`,
        licenses,
      )
      expect(productVersionBodyLabelResponse.inputType, bodyLine).toBe(
        'spdx-expression',
      )
      expect(productVersionBodyLabelResponse.message, bodyLine).not.toContain(
        'conflicts',
      )
      expect(
        productVersionBodyLabelResponse.results[0],
        bodyLine,
      ).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }

    for (const bodyLine of ['JSON', 'Intel', 'Ruby', 'curl']) {
      const wordBodyResponse = rankLicenses(
        `SPDX-License-Identifier: MIT\n${bodyLine}`,
        licenses,
      )
      expect(wordBodyResponse.inputType, bodyLine).toBe('spdx-expression')
      expect(wordBodyResponse.message, bodyLine).not.toContain('conflicts')
      expect(wordBodyResponse.results[0], bodyLine).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }

    for (const bodyLine of [
      'License: JSON',
      'License: Intel',
      'License: Ruby',
      'License: curl',
    ]) {
      const labeledWordBodyResponse = rankLicenses(
        `SPDX-License-Identifier: MIT\n${bodyLine}`,
        licenses,
      )
      expect(labeledWordBodyResponse.inputType, bodyLine).toBe(
        'mixed-license-text',
      )
      expect(labeledWordBodyResponse.message, bodyLine).toContain('conflicts')
      expect(labeledWordBodyResponse.results, bodyLine).toHaveLength(0)
    }

    const lowercaseOperatorBodyLabelResponse = rankLicenses(
      'SPDX-License-Identifier: GPL-2.0-or-later' +
        String.fromCharCode(10) +
        'License: GPL-2.0 or later',
      licenses,
      { includeDiffs: false },
    )
    expect(lowercaseOperatorBodyLabelResponse.inputType).toBe('spdx-expression')
    expect(lowercaseOperatorBodyLabelResponse.spdxExpression).toBe(
      'GPL-2.0-or-later',
    )
    expect(lowercaseOperatorBodyLabelResponse.results[0]).toMatchObject({
      licenseId: 'GPL-2.0-or-later',
      confidence: 'Exact',
    })

    const proseTokenBodyLabelResponse = rankLicenses(
      'SPDX-License-Identifier: Apache-2.0' +
        String.fromCharCode(10) +
        'License: Apache-2.0 AND dependencies',
      licenses,
      { includeDiffs: false },
    )
    expect(proseTokenBodyLabelResponse.inputType).toBe('spdx-expression')
    expect(proseTokenBodyLabelResponse.spdxExpression).toBe('Apache-2.0')
    expect(proseTokenBodyLabelResponse.results[0]).toMatchObject({
      licenseId: 'Apache-2.0',
      confidence: 'Exact',
    })

    const lowercaseProseTokenBodyLabelResponse = rankLicenses(
      'SPDX-License-Identifier: Apache-2.0' +
        String.fromCharCode(10) +
        'License: Apache-2.0 with runtime dependencies',
      licenses,
      { includeDiffs: false },
    )
    expect(lowercaseProseTokenBodyLabelResponse.inputType).toBe(
      'spdx-expression',
    )
    expect(lowercaseProseTokenBodyLabelResponse.spdxExpression).toBe(
      'Apache-2.0',
    )
    expect(lowercaseProseTokenBodyLabelResponse.results[0]).toMatchObject({
      licenseId: 'Apache-2.0',
      confidence: 'Exact',
    })

    const dependencyListResponse = rankLicenses(
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10, 10) +
        'Third-party dependencies:' +
        String.fromCharCode(10) +
        'Apache-2.0' +
        String.fromCharCode(10) +
        'Elastic-2.0',
      licenses,
      { includeDiffs: false },
    )
    expect(dependencyListResponse.inputType).toBe('spdx-expression')
    expect(dependencyListResponse.spdxExpression).toBe('MIT')
    expect(dependencyListResponse.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })

    const dependencyLabelListResponse = rankLicenses(
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10, 10) +
        'Third-party dependencies:' +
        String.fromCharCode(10) +
        'License: Elastic-2.0',
      licenses,
      { includeDiffs: false },
    )
    expect(dependencyLabelListResponse.inputType).toBe('spdx-expression')
    expect(dependencyLabelListResponse.spdxExpression).toBe('MIT')
    expect(dependencyLabelListResponse.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })

    const dependencyParagraphResponse = rankLicenses(
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10, 10) +
        'Third-party notices:' +
        String.fromCharCode(10) +
        'Thank you for reading.' +
        String.fromCharCode(10) +
        'License: Elastic-2.0',
      licenses,
      { includeDiffs: false },
    )
    expect(dependencyParagraphResponse.inputType).toBe('spdx-expression')
    expect(dependencyParagraphResponse.spdxExpression).toBe('MIT')
    expect(dependencyParagraphResponse.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })

    const dependencyDeclaredFirstResponse = rankLicenses(
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10, 10) +
        'Third-party dependencies:' +
        String.fromCharCode(10) +
        'MIT' +
        String.fromCharCode(10) +
        'Elastic-2.0',
      licenses,
      { includeDiffs: false },
    )
    expect(dependencyDeclaredFirstResponse.inputType).toBe('spdx-expression')
    expect(dependencyDeclaredFirstResponse.spdxExpression).toBe('MIT')
    expect(dependencyDeclaredFirstResponse.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })

    const projectResetResponse = rankLicenses(
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10, 10) +
        'Third-party dependencies:' +
        String.fromCharCode(10) +
        'Apache-2.0' +
        String.fromCharCode(10) +
        'Project License: MIT' +
        String.fromCharCode(10) +
        'Elastic-2.0',
      licenses,
      { includeDiffs: false },
    )
    expect(projectResetResponse.inputType).toBe('mixed-license-text')
    expect(projectResetResponse.message).toContain('conflicts')
    expect(projectResetResponse.results).toHaveLength(0)
  })

  it('falls back to complete license text after malformed SPDX lines', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: see LICENSE file' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || ''),
      licenses,
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).toContain('Malformed SPDX identifier ignored')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
    expect(response.results[0]?.diffSegments).toBeDefined()
  })

  it('keeps stronger malformed SPDX body header matches when deduplicating', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: see LICENSE file' +
        String.fromCharCode(10, 10) +
        'Licensed under GPL-2.0.' +
        String.fromCharCode(10) +
        'Licensed under GPL-2.0-only.',
      licenses,
      { includeDiffs: false },
    )
    const gplOnly = response.results.find(
      (result) => result.licenseId === 'GPL-2.0-only',
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).toContain('Malformed SPDX identifier ignored')
    expect(gplOnly).toMatchObject({
      confidence: 'Likely',
      flags: { needsManualReview: false },
      score: { f1: 1 },
    })
    expect(
      response.results.filter((result) => result.licenseId === 'GPL-2.0-only'),
    ).toHaveLength(1)
  })

  it('adds diff details when reviewing unsupported SPDX expressions with body text', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT OR LicenseRef-Commercial' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || ''),
      licenses,
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).toContain('SPDX expression needs review')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Possible',
    })
    expect(
      response.results[0]?.diffSegments?.every(
        (segment) => segment.type === 'equal',
      ),
    ).toBe(true)
    expect(response.results[0]?.diff).not.toContain('SPDX-License-Identifier')
    expect(response.results[0]?.diff).not.toContain('LicenseRef-Commercial')
  })

  it('loads lazy diff details from body text for unsupported SPDX expressions', () => {
    const input =
      'SPDX-License-Identifier: MIT OR LicenseRef-Commercial' +
      String.fromCharCode(10, 10) +
      (byId.get('MIT') || '')
    const response = rankLicenses(input, licenses, { includeDiffs: false })
    const eagerResponse = rankLicenses(input, licenses)
    const result = response.results[0]
    if (!result) throw new Error('Expected MIT body result')
    const eagerResult = eagerResponse.results[0]
    if (!eagerResult) throw new Error('Expected eager MIT body result')

    const segments = diffSegmentsForResult(input, result, licenses)
    const diff = formatDiffSegments(segments || [])

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).toContain('SPDX expression needs review')
    expect(segments).toBeDefined()
    expect(segments).toEqual(eagerResult.diffSegments)
    expect(segments?.every((segment) => segment.type === 'equal')).toBe(true)
    expect(diff).not.toContain('SPDX-License-Identifier')
    expect(diff).not.toContain('LicenseRef-Commercial')
  })

  it('marks AND and WITH SPDX body matches for manual review', () => {
    for (const [expression, bodyLicense] of [
      ['MIT AND Apache-2.0', 'MIT'],
      ['Apache-2.0 WITH LLVM-exception', 'Apache-2.0'],
    ] as const) {
      const response = rankLicenses(
        'SPDX-License-Identifier: ' +
          expression +
          String.fromCharCode(10, 10) +
          (byId.get(bodyLicense) || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, expression).toBe('mixed-license-text')
      expect(response.spdxExpression, expression).toBe(expression)
      expect(response.message, expression).toContain(
        'SPDX expression needs review',
      )
      expect(response.results[0], expression).toMatchObject({
        licenseId: bodyLicense,
        confidence: 'Possible',
        flags: { needsManualReview: true },
      })
      expect(response.results[0]?.explanation, expression).toContain(
        'conjunctive or uses WITH exceptions',
      )
    }
  })

  it('loads lazy diff details from body text for malformed SPDX declarations', () => {
    const input =
      'SPDX-License-Identifier:' +
      String.fromCharCode(10, 10) +
      (byId.get('MIT') || '')
    const response = rankLicenses(input, licenses, { includeDiffs: false })
    const eagerResponse = rankLicenses(input, licenses)
    const result = response.results[0]
    if (!result) throw new Error('Expected MIT body result')
    const eagerResult = eagerResponse.results[0]
    if (!eagerResult) throw new Error('Expected eager MIT body result')

    const segments = diffSegmentsForResult(input, result, licenses)
    const diff = formatDiffSegments(segments || [])

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).toContain('Malformed SPDX identifier ignored')
    expect(segments).toBeDefined()
    expect(segments).toEqual(eagerResult.diffSegments)
    expect(segments?.every((segment) => segment.type === 'equal')).toBe(true)
    expect(diff).not.toContain('SPDX-License-Identifier')
  })

  it('loads lazy diff details from cleaned body text after malformed SPDX title declarations', () => {
    const input =
      '/*' +
      String.fromCharCode(10) +
      ' * SPDX-License-Identifier: The MIT License */' +
      String.fromCharCode(10, 10) +
      'Apache License 2.0'
    const response = rankLicenses(input, licenses, { includeDiffs: false })
    const eagerResponse = rankLicenses(input, licenses)
    const result = response.results[0]
    if (!result) throw new Error('Expected Apache body result')
    const eagerResult = eagerResponse.results[0]
    if (!eagerResult) throw new Error('Expected eager Apache body result')

    const segments = diffSegmentsForResult(input, result, licenses)
    const diff = formatDiffSegments(segments || [])

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).toContain('Malformed SPDX identifier ignored')
    expect(result.licenseId).toBe('Apache-2.0')
    expect(segments).toBeDefined()
    expect(segments).toEqual(eagerResult.diffSegments)
    expect(diff).not.toContain('/*')
    expect(diff).not.toContain('SPDX-License-Identifier')
    expect(diff).not.toContain('The MIT License')
  })

  it('does not load lazy diff details when SPDX declarations leave no body', () => {
    const result = rankLicenses('MIT License', licenses, {
      includeDiffs: false,
    }).results[0]
    if (!result) throw new Error('Expected MIT header result')

    expect(
      diffSegmentsForResult('SPDX-License-Identifier:', result, licenses),
    ).toBeUndefined()
  })

  it('falls back to same-line license text after malformed SPDX prefixes', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: see LICENSE file ' + (byId.get('MIT') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).toContain('Malformed SPDX identifier ignored')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })

  it('falls back to license labels after empty malformed SPDX lines', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier:' + String.fromCharCode(10) + 'License: MIT',
      licenses,
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
    expect(response.results[0]?.diffSegments).toBeDefined()
  })

  it('does not fall back to license labels after empty malformed SPDX lines with restrictive bodies', () => {
    for (const body of [
      'License: MIT' + String.fromCharCode(10) + 'For non-commercial use only',
      'License: MIT' +
        String.fromCharCode(10) +
        'This software, name, and logo may not be used.',
      'License: MIT' +
        String.fromCharCode(10) +
        'This software cannot be used.',
      'License: MIT' +
        String.fromCharCode(10) +
        'You cannot copy this software.',
      'License: MIT' +
        String.fromCharCode(10) +
        'This software cannot be used commercially except in compliance with the License.',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier:' + String.fromCharCode(10) + body,
        licenses,
      )

      expect(response.inputType, body).toBe('mixed-license-text')
      expect(response.results, body).toHaveLength(0)
      expect(response.message, body).toContain('restrictive license text')
    }
  })

  it('does not fall back to license labels after empty malformed SPDX lines with conflicting headers', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier:' +
        String.fromCharCode(10) +
        'License: MIT' +
        String.fromCharCode(10) +
        'This project is licensed under Apache-2.0',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('restrictive license text')
  })

  it('flags restrictive same-line tails after SPDX identifiers', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT; This project is proprietary.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).toContain('restrictive license text')
    expect(response.results).toHaveLength(0)
  })

  it('flags restrictive same-line tails after SPDX-like identifiers', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT; Apache-2.0; This project is proprietary.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).toContain('restrictive license text')
    expect(response.results).toHaveLength(0)
  })

  it('flags restrictive same-line tails after SPDX-like identifier lists', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT, BSD-3-Clause; This project is proprietary.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).toContain('restrictive license text')
    expect(response.results).toHaveLength(0)
  })

  it('flags no-prefixed derivative and field-of-use restrictions after SPDX identifiers', () => {
    for (const tail of [
      'No derivative works.',
      'No derivatives.',
      'No military use.',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' + String.fromCharCode(10) + tail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, tail).toBe('mixed-license-text')
      expect(response.message, tail).toContain('restrictive license text')
      expect(response.results, tail).toHaveLength(0)
    }
  })

  it('flags permission-gated and source-disclosure tails after SPDX identifiers', () => {
    for (const tail of [
      'Distribution requires prior written consent.',
      'Use requires permission.',
      'Use requires not only attribution but permission.',
      'Modifications require permission.',
      'These modifications require permission.',
      'Derivative works require permission.',
      'Source code must be disclosed.',
      'The source code must be disclosed.',
      'This source code shall be made available.',
      'Modifications must be open source.',
      'These modifications must be published.',
      'Derivative work must be disclosed.',
      'Derivative works must be open source.',
      'The derivative works must be open source.',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' + String.fromCharCode(10) + tail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, tail).toBe('mixed-license-text')
      expect(response.message, tail).toContain('restrictive license text')
      expect(response.results, tail).toHaveLength(0)
    }
  })

  it.each([
    'Commercial use requires written permission.',
    'The commercial use requires prior consent.',
    'Non-commercial redistribution requires authorization.',
    'Military use requires permission.',
    'Redistribution for commercial use requires written permission.',
    'Use for commercial purposes requires permission.',
    'Non-profit distribution requires consent.',
    'Nonprofit use requires permission.',
  ])('flags purpose-qualified permission requirements: %s', (tail) => {
    const response = rankLicenses(
      `SPDX-License-Identifier: MIT\n${tail}`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results).toEqual([])
    expect(response.message).toContain('restrictive license text')
  })

  it.each([
    'Commercial use requires no permission.',
    'Commercial use requires the permission notice to be retained.',
    'Third-party notices:\nCommercial use requires written permission.',
    'Commercial terms apply.',
    'Internal evaluation is required.',
  ])('keeps benign purpose-qualified permission prose: %s', (tail) => {
    const response = rankLicenses(
      `SPDX-License-Identifier: MIT\n${tail}`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
      flags: { needsManualReview: false },
    })
  })

  it.each([
    'GPL-2.0-only',
    'GPL-2.0-or-later',
    'GPL-3.0-only',
    'GPL-3.0-or-later',
    'AGPL-3.0-only',
    'AGPL-3.0-or-later',
  ])('accepts a distribution source summary for %s', (id) => {
    for (const tail of [
      'The source code must be made available when redistributing binaries.',
      'Source code shall be made available when distributing object code.',
    ]) {
      const response = rankLicenses(
        `SPDX-License-Identifier: ${id}\n${tail}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results[0], tail).toMatchObject({
        licenseId: id,
        confidence: 'Exact',
        flags: { needsManualReview: false },
      })
      expect(response.message, tail).not.toContain('conflicts')
    }
  })

  it.each([
    [
      'MIT',
      'The source code must be made available when redistributing binaries.',
    ],
    [
      'Apache-2.0',
      'The source code must be made available when redistributing binaries.',
    ],
    ['GPL-3.0-only', 'The source code must be made available for private use.'],
    [
      'GPL-3.0-only',
      'The source code must be published when redistributing binaries.',
    ],
    [
      'GPL-3.0-only',
      'The source code must be made available when redistributing binaries and commercial use requires permission.',
    ],
    [
      'GPL-3.0-only',
      'The source code must be made available when redistributing binaries. Commercial use requires permission.',
    ],
    [
      'GPL-3.0-only',
      'The source code must be made available when redistributing binaries. No military use.',
    ],
  ])('keeps additional obligations restrictive for %s: %s', (id, tail) => {
    const response = rankLicenses(
      `SPDX-License-Identifier: ${id}\n${tail}`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results).toEqual([])
    expect(response.message).toContain('restrictive license text')
  })

  it('does not apply a GPL summary exemption to a permissive alternative', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT OR GPL-3.0-only\n' +
        'The source code must be made available when redistributing binaries.',
      licenses,
      { includeDiffs: false },
    )
    expect(response.results).toEqual([])
    expect(response.message).toContain('restrictive license text')
  })

  it.each([
    'Bundled dependencies are included.',
    'Third-party notices.',
    'This package includes a bundled dependency.',
  ])('ends stale dependency scope after a source summary: %s', (prefix) => {
    const response = rankLicenses(
      [
        'SPDX-License-Identifier: GPL-3.0-only',
        prefix,
        'Source code shall be made available when distributing object code.',
        'No military use.',
      ].join('\n'),
      licenses,
      { includeDiffs: false },
    )
    expect(response.results).toEqual([])
    expect(response.message).toContain('restrictive license text')
  })

  it.each(['GPL-3.0-only', 'AGPL-3.0-only'])(
    'accepts a distribution source summary around a complete %s body',
    (id) => {
      const summary =
        'The source code must be made available when redistributing binaries.'
      for (const parts of [
        [requiredLicenseText(id), summary],
        [summary, requiredLicenseText(id)],
        ['Project license:', requiredLicenseText(id), summary],
      ]) {
        const input = [`SPDX-License-Identifier: ${id}`, ...parts].join('\n\n')
        const response = rankLicenses(input, licenses, { includeDiffs: false })
        expect(response.results[0], parts[0].slice(0, 80)).toMatchObject({
          licenseId: id,
          confidence: 'Exact',
        })
        expect(response.message).not.toContain('conflicts')

        for (const restriction of [
          'Commercial use requires permission.',
          'It is restricted to internal use.',
        ]) {
          const restricted = rankLicenses(
            `${input}\n${restriction}`,
            licenses,
            {
              includeDiffs: false,
            },
          )
          expect(restricted.results, restriction).toEqual([])
          expect(restricted.message, restriction).toContain(
            'restrictive license text',
          )
        }
      }
    },
  )

  it.each([false, true])(
    'accepts a project source summary before third-party text (full body: %s)',
    (includeProjectBody) => {
      const projectParts = [
        'SPDX-License-Identifier: GPL-3.0-only',
        includeProjectBody ? requiredLicenseText('GPL-3.0-only') : '',
        'The source code must be made available when redistributing binaries.',
      ]
      const thirdPartyParts = [
        'Third-party notices:',
        'The bundled helper is licensed under MIT.',
        requiredLicenseText('MIT'),
      ]
      const response = rankLicenses(
        [...projectParts, ...thirdPartyParts].join('\n\n'),
        licenses,
        { includeDiffs: false },
      )
      expect(response.results[0]).toMatchObject({
        licenseId: 'GPL-3.0-only',
        confidence: 'Exact',
      })
      expect(response.message).not.toContain('conflicts')
      for (const restriction of [
        'Commercial use requires permission.',
        'It is restricted to internal use.',
      ]) {
        const restricted = rankLicenses(
          [...projectParts, restriction, ...thirdPartyParts].join('\n\n'),
          licenses,
          { includeDiffs: false },
        )
        expect(restricted.results, restriction).toEqual([])
        expect(restricted.message, restriction).toContain(
          'restrictive license text',
        )
      }
    },
  )

  it.each([false, true])(
    'keeps source summary continuation restrictions before license bodies (body: %s)',
    (includeBody) => {
      const response = rankLicenses(
        [
          'SPDX-License-Identifier: GPL-3.0-only',
          'The source code must be made available when redistributing binaries.',
          'However, it is restricted to internal use.',
          includeBody ? requiredLicenseText('GPL-3.0-only') : '',
        ].join('\n\n'),
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toEqual([])
      expect(response.message).toContain('restrictive license text')
    },
  )

  it('keeps benign continuations after a distribution source summary', () => {
    const input = [
      'SPDX-License-Identifier: GPL-3.0-only',
      'The source code must be made available when redistributing binaries.',
      'It is not restricted to internal use.',
    ].join('\n')
    const response = rankLicenses(input, licenses, { includeDiffs: false })
    expect(response.results[0]).toMatchObject({
      licenseId: 'GPL-3.0-only',
      confidence: 'Exact',
    })
    const restricted = rankLicenses(
      `${input}\nCommercial use requires permission.`,
      licenses,
      { includeDiffs: false },
    )
    expect(restricted.results).toEqual([])
    expect(restricted.message).toContain('restrictive license text')
  })

  it.each(['GPL-3.0-only', 'AGPL-3.0-only'])(
    'preserves unlabelled %s full-text candidates with source-provision notes',
    (id) => {
      const response = rankLicenses(
        requiredLicenseText(id) +
          '\n\nCorresponding source code shall be provided when distributing object code.',
        licenses,
        { includeDiffs: false },
      )
      expect(response.results.map((result) => result.licenseId)).toContain(id)
      const result = response.results.find((result) => result.licenseId === id)
      expect(result?.scoreIsSynthetic).not.toBe(true)
      expect(result?.score.f1).toBeGreaterThan(0.95)
      expect(result?.score.f1).toBeLessThan(1)
      expect(response.message).not.toContain('restrictive license text')
    },
  )

  it.each(['\n', ' '])(
    'accepts a distribution source summary after a restrictive dependency note: %j',
    (separator) => {
      for (const summary of [
        'The source code must be made available when redistributing binaries.',
        'Source code shall be made available when distributing object code.',
      ]) {
        const input =
          'SPDX-License-Identifier: GPL-3.0-only\n' +
          ['The dependency is proprietary.', summary].join(separator)
        const response = rankLicenses(input, licenses, { includeDiffs: false })
        expect(response.results[0], summary).toMatchObject({
          licenseId: 'GPL-3.0-only',
          confidence: 'Exact',
        })
        const restricted = rankLicenses(
          input + separator + 'Commercial use requires permission.',
          licenses,
          { includeDiffs: false },
        )
        expect(restricted.results, summary).toEqual([])
        expect(restricted.message, summary).toContain(
          'restrictive license text',
        )
      }
    },
  )

  it.each(['MIT', 'GPL-3.0-only'])(
    'keeps project permission gates before third-party text for %s',
    (id) => {
      const response = rankLicenses(
        [
          `SPDX-License-Identifier: ${id}`,
          'Commercial use requires permission.',
          'Third-party notices:',
          'The bundled helper is licensed under MIT.',
          requiredLicenseText('MIT'),
        ].join('\n\n'),
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toEqual([])
      expect(response.message).toContain('restrictive license text')
    },
  )

  it('ignores restrictive prose in SPDX inline comments', () => {
    for (const marker of ['//', '#', '--']) {
      const response = rankLicenses(
        `SPDX-License-Identifier: MIT ${marker} This project is proprietary.`,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, marker).toBe('spdx-expression')
      expect(response.results[0], marker).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }
  })

  it('flags restrictive bodies after malformed SPDX input with supported body text', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT OR' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || '') +
        String.fromCharCode(10, 10) +
        'This project is proprietary.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).toContain('restrictive license text')
    expect(response.results).toHaveLength(0)
  })

  it('flags restrictive tails after malformed SPDX input with supported body text', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: see LICENSE file' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || '') +
        String.fromCharCode(10, 10) +
        'This project is proprietary.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).toContain('restrictive license text')
    expect(response.results).toHaveLength(0)
  })

  it('does not hard-guess GNU or-later headers as only', () => {
    const response = rankLicenses(
      'This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation; either version 2 of the License, or (at your option) any later version.',
      licenses,
    )
    expect(response.results[0]?.licenseId).toBe('GPL-2.0-or-later')
    expect(response.results[0]?.flags.needsManualReview).toBe(false)
    expectNoLicensePrefixes(response, ['GPL-3.', 'LGPL-', 'AGPL-'])
    expect(
      response.results.some(
        (result) =>
          result.licenseId === 'GPL-2.0-only' &&
          !result.flags.needsManualReview,
      ),
    ).toBe(false)
  })

  it('does not exact-match SPDX input when any explicit line is malformed', () => {
    for (const input of [
      'SPDX-License-Identifier: MIT AND\nSPDX-License-Identifier: Apache-2.0',
      'SPDX-License-Identifier: [MIT]\nSPDX-License-Identifier: Apache-2.0',
      'SPDX-License-Identifier:\nSPDX-License-Identifier: MIT',
      'SPDX-License-Identifier: MIT\nSPDX-License-Identifier:',
      'SPDX-License-Identifier: LicenseRef-',
      'SPDX-License-Identifier: DocumentRef-doc:LicenseRef-',
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.message, input).toContain('Unknown')
      expect(response.results, input).toHaveLength(0)
    }
  })

  it('does not exact-match SPDX input when a later body header conflicts', () => {
    for (const separator of ['.', ';']) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' +
          String.fromCharCode(10) +
          'Licensed under MIT' +
          separator +
          ' Licensed under Apache-2.0',
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, separator).toBe('mixed-license-text')
      expect(response.message, separator).toContain('conflicts')
      expect(response.results[0], separator).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Likely',
      })
    }

    const response = rankLicenses(
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10) +
        'Licensed under Apache-2.0. This project includes bundled fonts for internal use only.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType, 'third-party restrictive tail').toBe(
      'mixed-license-text',
    )
    expect(response.message, 'third-party restrictive tail').toContain(
      'conflicts',
    )
    expect(response.results[0], 'third-party restrictive tail').toMatchObject({
      licenseId: 'Apache-2.0',
      confidence: 'Likely',
    })
  })

  it('flags body conflicts after malformed SPDX input with a supported leading declaration', () => {
    for (const input of [
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10) +
        'SPDX-License-Identifier:',
      'SPDX-License-Identifier: MIT NOT Apache-2.0',
      'SPDX-License-Identifier: MIT Apache-2.0',
    ]) {
      const response = rankLicenses(
        input + String.fromCharCode(10) + (byId.get('Apache-2.0') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, input).toBe('mixed-license-text')
      expect(response.message, input).toContain('conflicts')
      expect(response.results[0], input).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Exact',
      })
    }
  })

  it('keeps block-comment continuation SPDX lines that close on the same line', () => {
    const response = rankLicenses(
      '/*' +
        String.fromCharCode(10) +
        ' * SPDX-License-Identifier: MIT */' +
        String.fromCharCode(10) +
        'Apache License 2.0',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('MIT')
    expect(response.message).toContain('conflicts')
    expect(response.results[0]?.licenseId).toBe('Apache-2.0')
  })

  it('flags body conflicts after a bare SPDX prefix', () => {
    const response = rankLicenses(
      'MIT' + String.fromCharCode(10, 10) + (byId.get('Apache-2.0') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('MIT')
    expect(response.message).toContain('conflicts')
    expect(response.results[0]).toMatchObject({
      licenseId: 'Apache-2.0',
      confidence: 'Exact',
    })
  })

  it('keeps matching full bodies after a bare SPDX prefix', () => {
    const response = rankLicenses(
      'MIT' + String.fromCharCode(10, 10) + (byId.get('MIT') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.message).not.toContain('conflicts')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
    })
  })

  it('keeps bare SPDX prefixes from being scoped into third-party prose', () => {
    const response = rankLicenses(
      'MIT' +
        String.fromCharCode(10, 10) +
        'Third-party notices: bundled dependency.' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.message).not.toBe(
      'Detected license text applies to third-party text.',
    )
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
    })
  })

  it('does not let third-party full bodies override bare SPDX prefixes', () => {
    const response = rankLicenses(
      'MIT' +
        String.fromCharCode(10, 10) +
        'This project bundles a third party program licensed under the Apache License 2.0.' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('spdx-expression')
    expect(response.spdxExpression).toBe('MIT')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })

  it('keeps project full bodies after bare SPDX and third-party prose', () => {
    const response = rankLicenses(
      'MIT' +
        String.fromCharCode(10, 10) +
        'Third-party notices: bundled dependency.' +
        String.fromCharCode(10, 10) +
        'Project license' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.message).not.toBe(
      'License label applies outside the detected third-party text.',
    )
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
    })
  })

  it('flags project restrictive tails after declared SPDX project bodies', () => {
    for (const prefix of ['MIT', 'SPDX-License-Identifier: MIT']) {
      const response = rankLicenses(
        prefix +
          String.fromCharCode(10, 10) +
          'Third-party notices: bundled dependency.' +
          String.fromCharCode(10, 10) +
          'Project license' +
          String.fromCharCode(10, 10) +
          (byId.get('MIT') || '') +
          String.fromCharCode(10, 10) +
          'This project is for internal use only.',
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, prefix).toBe('mixed-license-text')
      expect(response.spdxExpression, prefix).toBe('MIT')
      expect(response.results, prefix).toHaveLength(0)
      expect(response.message, prefix).toContain('restrictive license text')
    }
  })

  it('does not let third-party context hide project restrictions before bare SPDX bodies', () => {
    for (const restriction of [
      'Main project license is for internal use only.',
      'Main project license is proprietary.',
      'Main project license is confidential.',
      'Main project license is closed source.',
      'Main project license is under no open source license.',
      'Main project license: all rights reserved.',
    ]) {
      const response = rankLicenses(
        'MIT' +
          String.fromCharCode(10, 10) +
          'This project includes a third-party dependency. ' +
          restriction +
          String.fromCharCode(10, 10) +
          (byId.get('MIT') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, restriction).toBe('mixed-license-text')
      expect(response.spdxExpression, restriction).toBe('MIT')
      expect(response.results, restriction).toHaveLength(0)
      expect(response.message, restriction).toContain(
        'restrictive license text',
      )
    }
  })

  it('keeps legacy bare SPDX prefixes aligned with SPDX lines', () => {
    const response = rankLicenses(
      'GPL-2.0' +
        String.fromCharCode(10, 10) +
        (byId.get('GPL-2.0-only') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('spdx-expression')
    expect(response.spdxExpression).toBe('GPL-2.0')
    expect(response.message).toContain('Legacy SPDX identifier')
    expect(response.results.map((result) => result.licenseId)).toEqual([
      'GPL-2.0-only',
      'GPL-2.0-or-later',
    ])
  })

  it('flags restrictive bodies after a bare SPDX prefix', () => {
    for (const tail of [
      'For educational use only.',
      'For nonprofit use only.',
      'For non-profit use only.',
      'For non profit use only.',
      'Academic use only.',
      'Research use only.',
    ]) {
      const response = rankLicenses(
        'MIT' + String.fromCharCode(10, 10) + tail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, tail).toBe('mixed-license-text')
      expect(response.spdxExpression, tail).toBe('MIT')
      expect(response.results, tail).toHaveLength(0)
      expect(response.message, tail).toContain('conflicts')
    }
  })

  it('keeps malformed whitespace-separated SPDX tails before matching full bodies', () => {
    for (const header of [
      'SPDX-License-Identifier: MIT Apache-2.0',
      'SPDX-License-Identifier:   MIT Apache-2.0 # generated header',
    ]) {
      const response = rankLicenses(
        header + String.fromCharCode(10, 10) + (byId.get('MIT') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, header).toBe('mixed-license-text')
      expect(response.results, header).toHaveLength(0)
      expect(response.message, header).toContain('conflicts')
    }
  })

  it('ranks short named license headers', () => {
    const cases = [
      {
        text: 'MIT License',
        licenseId: 'MIT',
      },
      {
        text: 'The MIT License',
        licenseId: 'MIT',
      },
      {
        text: 'An MIT License',
        licenseId: 'MIT',
      },
      {
        text: 'Expat License',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under Expat',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under the Expat License',
        licenseId: 'MIT',
      },
      {
        text: 'Apache License 2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'The Apache License 2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Licensed under Apache Licence 2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Apache 2.0 License',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Mozilla Public License v2.0',
        licenseId: 'MPL-2.0',
      },
      {
        text: 'Mozilla Public Licence 2.0',
        licenseId: 'MPL-2.0',
      },
      {
        text: 'Mozilla Public License v1.0',
        licenseId: 'MPL-1.0',
      },
      {
        text: 'Mozilla Public License v1.1',
        licenseId: 'MPL-1.1',
      },
      {
        text: 'Licensed under the Apache License, Version 2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Licensed under Apache License, Version 2.0, January 2004',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Apache License, Version 2.0, January 2004',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Licensed under the Apache License, Version 2.0. You may not use it except in compliance with the License',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Licensed under the Apache License, Version 2.0. You may not use this except in compliance with licence',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Licensed under Apache 2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Licensed under Apache 2',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Licensed under Apache v2',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Licensed under the Apache License 2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Licensed under the Apache License 2',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Licensed under the Apache Software License 2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Licensed under the Apache Software License, Version 2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'License: MIT',
        licenseId: 'MIT',
      },
      {
        text: 'License: the MIT License',
        licenseId: 'MIT',
      },
      {
        text: 'This project is licenced under the MIT Licence',
        licenseId: 'MIT',
      },
      {
        text:
          'Copyright (c) 2026 Example' +
          String.fromCharCode(10) +
          'Licensed under the MIT License',
        licenseId: 'MIT',
      },
      {
        text: 'License: MIT\nThis project is not proprietary.',
        licenseId: 'MIT',
      },
      {
        text: 'Originally, these source files are licensed under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'This project is under active development. This project is licensed under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'Dependency: React\nLicense: MIT\n\nThis project is licensed under the Apache License 2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Dependency: React\nLicense: MIT\n\nThis project is under the Apache License 2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Dependency: React\nLicense: MIT\n\nThis main project is licensed under Apache 2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Dependency: React\nLicense: MIT\n\nMain project software is licensed under Apache 2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'License: Apache License 2.0\nLicense: Apache-2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Code in this project is licensed under the MIT License',
        licenseId: 'MIT',
      },
      {
        text: 'Code for this project is licensed under the MIT License',
        licenseId: 'MIT',
      },
      {
        text: 'Source code for this project is licensed under the MIT License',
        licenseId: 'MIT',
      },
      {
        text: 'Software in this project is licensed under the BSD-3-Clause',
        licenseId: 'BSD-3-Clause',
      },
      {
        text: 'License: MIT\nThis project is non-proprietary.',
        licenseId: 'MIT',
      },
      {
        text: 'License: MIT\nThis project is neither proprietary nor a closed source project.',
        licenseId: 'MIT',
      },
      {
        text: 'License: MIT\nThis project is not proprietary or closed source.',
        licenseId: 'MIT',
      },
      {
        text: 'License: MIT\nThis project is not confidential or proprietary.',
        licenseId: 'MIT',
      },
      {
        text: 'License: MIT\nThis project is not non disclosure or closed source.',
        licenseId: 'MIT',
      },
      {
        text: 'License: MIT\nThis project is not proprietary, closed source or confidential.',
        licenseId: 'MIT',
      },
      {
        text: 'This project is not proprietary\nLicense: MIT',
        licenseId: 'MIT',
      },
      {
        text: 'This project is non-proprietary\nLicense: MIT',
        licenseId: 'MIT',
      },
      {
        text: 'This project is not closed source\nLicense: Apache-2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'License identifier: MIT',
        licenseId: 'MIT',
      },
      {
        text: 'Project License: MIT',
        licenseId: 'MIT',
      },
      {
        text: 'Project Licence: MIT',
        licenseId: 'MIT',
      },
      {
        text: 'Licence: MIT',
        licenseId: 'MIT',
      },
      {
        text: '## License' + String.fromCharCode(10) + 'MIT',
        licenseId: 'MIT',
      },
      {
        text: 'License' + String.fromCharCode(10) + 'Apache-2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Source license: Apache-2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Package license: the ISC License',
        licenseId: 'ISC',
      },
      {
        text: 'License: Apache-2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Copyright 2026 Example\nLicense: MIT',
        licenseId: 'MIT',
      },
      {
        text: 'License: MIT\n\nDocumentation\nUsage notes',
        licenseId: 'MIT',
      },
      {
        text: 'License: MIT\n\nThird-party notices\nBundled font: All rights reserved.',
        licenseId: 'MIT',
      },
      {
        text: 'License: MIT\n\nThird-party notices\nThis project bundles a proprietary font.',
        licenseId: 'MIT',
      },
      {
        text: 'License: MIT\n\nThird-party notices\nThis product bundles a proprietary font.',
        licenseId: 'MIT',
      },
      {
        text: 'License: MIT\nThis project depends on React\nThis component is proprietary.',
        licenseId: 'MIT',
      },
      {
        text: 'Package metadata\nLicense identifier: Apache-2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Copyright 2026 Example\nPackage metadata\nLicense: MIT',
        licenseId: 'MIT',
      },
      {
        text: 'Dependency package metadata\nLicense: MIT\n\nPackage metadata\nLicense: Apache-2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text:
          'Third-party notices' +
          String.fromCharCode(10, 10) +
          'License: MIT' +
          String.fromCharCode(10, 10) +
          'Project' +
          String.fromCharCode(10) +
          'License: Apache-2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text:
          'Third-party notices' +
          String.fromCharCode(10, 10) +
          'License: MIT' +
          String.fromCharCode(10, 10) +
          'Project' +
          String.fromCharCode(10, 10) +
          'License: Apache-2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'This project is MIT licensed',
        licenseId: 'MIT',
      },
      {
        text: 'The main project is MIT licensed',
        licenseId: 'MIT',
      },
      {
        text: 'Main source code is MIT licensed',
        licenseId: 'MIT',
      },
      {
        text: 'This project is MIT licenced',
        licenseId: 'MIT',
      },
      {
        text: 'This package is Apache-2.0 licensed',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'This software is licensed under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'This software is distributed under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under the MIT Licence',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under MIT',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under the terms of the MIT License',
        licenseId: 'MIT',
      },
      {
        text: 'This project is released under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'This project is available under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'This project is provided under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'This software is offered under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'This project is covered under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'This project is governed by the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'Available under the MIT License',
        licenseId: 'MIT',
      },
      {
        text: 'Subject to the MIT License',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under MIT-0',
        licenseId: 'MIT-0',
      },
      {
        text: 'Licensed under the MIT No Attribution License',
        licenseId: 'MIT-0',
      },
      {
        text: 'Licensed under CC0-1.0',
        licenseId: 'CC0-1.0',
      },
      {
        text: 'License: CC0',
        licenseId: 'CC0-1.0',
      },
      {
        text: '// License: MIT',
        licenseId: 'MIT',
      },
      {
        text: '/* @license MIT */',
        licenseId: 'MIT',
      },
      {
        text: 'License MIT',
        licenseId: 'MIT',
      },
      {
        text: 'License' + String.fromCharCode(0xa0) + 'MIT',
        licenseId: 'MIT',
      },
      {
        text: 'Project License MIT',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under CC0 v1.0',
        licenseId: 'CC0-1.0',
      },
      {
        text: 'Licensed under CC0 1.0 Universal',
        licenseId: 'CC0-1.0',
      },
      {
        text: 'Released into the public domain under CC0',
        licenseId: 'CC0-1.0',
      },
      {
        text: 'Released to the public domain under CC0 1.0 Universal',
        licenseId: 'CC0-1.0',
      },
      {
        text: 'CC0 1.0 Universal Public Domain Dedication',
        licenseId: 'CC0-1.0',
      },
      {
        text: 'This work is dedicated to the public domain under the CC0 1.0 Universal Public Domain Dedication.',
        licenseId: 'CC0-1.0',
      },
      {
        text: 'Those files are dedicated to the public domain under the CC0 1.0 Universal Public Domain Dedication.',
        licenseId: 'CC0-1.0',
      },
      {
        text: 'This work is dedicated to the public domain under the Creative Commons Zero 1.0 Universal Public Domain Dedication.',
        licenseId: 'CC0-1.0',
      },
      {
        text: 'Creative Commons Zero v1.0 Universal Public Domain Dedication',
        licenseId: 'CC0-1.0',
      },
      {
        text: '0BSD License',
        licenseId: '0BSD',
      },
      {
        text: 'The 0BSD License',
        licenseId: '0BSD',
      },
      {
        text: '0-Clause BSD License',
        licenseId: '0BSD',
      },
      {
        text: 'BSD 0-Clause License',
        licenseId: '0BSD',
      },
      {
        text: 'Licensed under 0BSD',
        licenseId: '0BSD',
      },
      {
        text: 'Licensed under 0-Clause BSD License',
        licenseId: '0BSD',
      },
      {
        text: 'Licensed under Zero-Clause BSD License',
        licenseId: '0BSD',
      },
      {
        text: 'Licensed under EPL-2.0',
        licenseId: 'EPL-2.0',
      },
      {
        text: 'Licensed under EPL v2.0',
        licenseId: 'EPL-2.0',
      },
      {
        text: 'Licensed under EPL v2',
        licenseId: 'EPL-2.0',
      },
      {
        text: 'Licensed under MPL v2.0',
        licenseId: 'MPL-2.0',
      },
      {
        text: 'Licensed under MPL v1.0',
        licenseId: 'MPL-1.0',
      },
      {
        text: 'Licensed under MPL v1.1',
        licenseId: 'MPL-1.1',
      },
      {
        text: 'Licensed under MPLv1.0',
        licenseId: 'MPL-1.0',
      },
      {
        text: 'Licensed under MPLv1.1',
        licenseId: 'MPL-1.1',
      },
      {
        text: 'Licensed under MPL v2',
        licenseId: 'MPL-2.0',
      },
      {
        text: 'Licensed under MPLv2',
        licenseId: 'MPL-2.0',
      },
      {
        text: 'Licensed under MPL 2',
        licenseId: 'MPL-2.0',
      },
      {
        text: 'Licensed under CDDL v1.0',
        licenseId: 'CDDL-1.0',
      },
      {
        text: 'Licensed under CDDL v1',
        licenseId: 'CDDL-1.0',
      },
      {
        text: 'Licensed under EPL-2.0 (the "License")',
        licenseId: 'EPL-2.0',
      },
      {
        text: 'Licensed under MIT (this License)',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under MIT (MIT)',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under Apache-2.0 (Apache License 2.0)',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Licensed under ASL 2.0 (Apache License 2.0)',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Licensed under MIT. Third-party component is proprietary.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under GPL v2 only',
        licenseId: 'GPL-2.0-only',
      },
      {
        text: 'Licensed under GNU GPL v3 only',
        licenseId: 'GPL-3.0-only',
      },
      {
        text: 'Licensed under LGPL v2.1 only',
        licenseId: 'LGPL-2.1-only',
      },
      {
        text: 'Licensed under AGPL v3 only',
        licenseId: 'AGPL-3.0-only',
      },
      {
        text: 'Licensed under the GNU General Public License version 2 only',
        licenseId: 'GPL-2.0-only',
      },
      {
        text: 'Licensed under the GNU General Public License version 2 or later',
        licenseId: 'GPL-2.0-or-later',
      },
      {
        text: 'Licensed under GPL v2 or any later version',
        licenseId: 'GPL-2.0-or-later',
      },
      {
        text: 'Licensed under GPL v2 or at your option any later version',
        licenseId: 'GPL-2.0-or-later',
      },
      {
        text: 'Licensed under the GNU General Public License version 2.0 or later',
        licenseId: 'GPL-2.0-or-later',
      },
      {
        text: 'Licensed under GPL v2 or later',
        licenseId: 'GPL-2.0-or-later',
      },
      {
        text: 'Licensed under GPLv2 or later',
        licenseId: 'GPL-2.0-or-later',
      },
      {
        text: 'License: GPLv2 or later',
        licenseId: 'GPL-2.0-or-later',
      },
      {
        text: 'License: GPL-2.0 or later',
        licenseId: 'GPL-2.0-or-later',
      },
      {
        text: 'Licensed under GPL v2+',
        licenseId: 'GPL-2.0-or-later',
      },
      {
        text: 'Licensed under GPLv2+',
        licenseId: 'GPL-2.0-or-later',
      },
      {
        text: 'Licensed under GNU GPL v2+',
        licenseId: 'GPL-2.0-or-later',
      },
      {
        text: 'Licensed under the GNU General Public License v2+',
        licenseId: 'GPL-2.0-or-later',
      },
      {
        text: 'Licensed under the GNU General Public License version 2+',
        licenseId: 'GPL-2.0-or-later',
      },
      {
        text: 'Licensed under the terms of the GNU General Public License v2+',
        licenseId: 'GPL-2.0-or-later',
      },
      {
        text: 'Licensed under GNU GPL v2 or later',
        licenseId: 'GPL-2.0-or-later',
      },
      {
        text: 'Licensed under the GNU Lesser General Public License version 2.1 only',
        licenseId: 'LGPL-2.1-only',
      },
      {
        text: 'Licensed under the GNU Library General Public License version 2.1 only',
        licenseId: 'LGPL-2.1-only',
      },
      {
        text: 'Licensed under the GNU Library General Public License version 2.1 or later',
        licenseId: 'LGPL-2.1-or-later',
      },
      {
        text: 'Licensed under LGPL v2.1 or later',
        licenseId: 'LGPL-2.1-or-later',
      },
      {
        text: 'Licensed under LGPL v2.1+',
        licenseId: 'LGPL-2.1-or-later',
      },
      {
        text: 'Licensed under LGPL v3 or at your option any later version',
        licenseId: 'LGPL-3.0-or-later',
      },
      {
        text: 'Licensed under the GNU Affero General Public License version 3 only',
        licenseId: 'AGPL-3.0-only',
      },
      {
        text: 'Licensed under AGPLv3+',
        licenseId: 'AGPL-3.0-or-later',
      },
      {
        text: 'Licensed under ISC',
        licenseId: 'ISC',
      },
      {
        text: 'The ISC License',
        licenseId: 'ISC',
      },
      {
        text: 'Licensed under the ISC License provided that the above copyright notice and this permission notice appear in all copies.',
        licenseId: 'ISC',
      },
      {
        text: 'Licensed under the Boost Software License',
        licenseId: 'BSL-1.0',
      },
      {
        text: 'Licensed under the Boost License',
        licenseId: 'BSL-1.0',
      },
      {
        text: 'Licensed under the NCSA Open Source License',
        licenseId: 'NCSA',
      },
      {
        text: 'Licensed under the EUPL',
        licenseId: 'EUPL-1.2',
      },
      {
        text: 'Licensed under the EUPL 1.2',
        licenseId: 'EUPL-1.2',
      },
      {
        text: 'Licensed under the EUPL License 1.2',
        licenseId: 'EUPL-1.2',
      },
      {
        text: 'Licensed under the EUPL License version 1.2',
        licenseId: 'EUPL-1.2',
      },
      {
        text: 'Licensed under the EUPL Licence v 1.2',
        licenseId: 'EUPL-1.2',
      },
      {
        text: 'Licensed under the EUPL License v1.2',
        licenseId: 'EUPL-1.2',
      },
      {
        text: 'This program is made available under the terms of the Eclipse Public License 2.0',
        licenseId: 'EPL-2.0',
      },
      {
        text: 'Licensed under the Apache License, Version 2.0 (the "License"); you may not use this file except in compliance with the License',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Licensed under ASL 2.0',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Licensed under Zlib',
        licenseId: 'Zlib',
      },
      {
        text: 'Licensed under the zlib/libpng License',
        licenseId: 'Zlib',
      },
      {
        text: 'A PostgreSQL License',
        licenseId: 'PostgreSQL',
      },
      {
        text: 'Licensed under the Unlicense License',
        licenseId: 'Unlicense',
      },
      {
        text: 'Licensed under the BSD 3-Clause License.',
        licenseId: 'BSD-3-Clause',
      },
      {
        text: 'Licensed under Simplified BSD License',
        licenseId: 'BSD-2-Clause',
      },
      {
        text: 'Licensed under New BSD License',
        licenseId: 'BSD-3-Clause',
      },
      {
        text: 'Licensed under Revised BSD License',
        licenseId: 'BSD-3-Clause',
      },
      {
        text: 'Licensed under Modified BSD License',
        licenseId: 'BSD-3-Clause',
      },
      {
        text: 'Licensed under BSD 3-Clause (Modified BSD License)',
        licenseId: 'BSD-3-Clause',
      },
      {
        text: 'Licensed under Modified BSD License (BSD 3-Clause)',
        licenseId: 'BSD-3-Clause',
      },
      {
        text: 'Licensed under the 2-Clause BSD License',
        licenseId: 'BSD-2-Clause',
      },
      {
        text: 'Licensed under the 3-Clause BSD License',
        licenseId: 'BSD-3-Clause',
      },
      {
        text: 'Licensed under Academic Free License version 3.0',
        licenseId: 'AFL-3.0',
      },
      {
        text: 'Academic Free License v3.0',
        licenseId: 'AFL-3.0',
      },
      {
        text: 'Academic Free License (“AFL”) v. 3.0',
        licenseId: 'AFL-3.0',
      },
      {
        text: 'MIT No Attribution',
        licenseId: 'MIT-0',
      },
      {
        text: 'Licensed under the WTFPL',
        licenseId: 'WTFPL',
      },
      {
        text: 'Do What The F*ck You Want To Public License',
        licenseId: 'WTFPL',
      },
      {
        text: 'Licensed under Creative Commons Zero version 1.0 Universal',
        licenseId: 'CC0-1.0',
      },
      {
        text: 'Licensed under Mozilla Public License version 2.0',
        licenseId: 'MPL-2.0',
      },
      {
        text: 'This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0',
        licenseId: 'MPL-2.0',
      },
      {
        text: 'Licensed under Eclipse Public License v 2.0',
        licenseId: 'EPL-2.0',
      },
      {
        text: 'Licensed under the Eclipse Public License 2.0 (the License)',
        licenseId: 'EPL-2.0',
      },
      {
        text: 'Licensed under EPL-2.0. Copyright 2026 Example',
        licenseId: 'EPL-2.0',
      },
      {
        text: 'Licensed under ISC. © 2026 Example',
        licenseId: 'ISC',
      },
    ]

    for (const testCase of cases) {
      const response = rankLicenses(testCase.text, licenses, {
        includeDiffs: false,
      })
      expect(response.inputType, testCase.text).toBe('license-header')
      expect(response.results[0], testCase.text).toMatchObject({
        licenseId: testCase.licenseId,
        confidence: 'Likely',
        score: { precision: 1, recall: 1, f1: 1 },
        scoreIsSynthetic: true,
      })
      expect(
        response.results.filter(
          (result) => result.licenseId === testCase.licenseId,
        ),
        testCase.licenseId,
      ).toHaveLength(1)
    }
  })

  it('marks ambiguous GNU version headers for manual review', () => {
    for (const [text, expectedIds] of [
      ['Licensed under GPL v2', ['GPL-2.0-only', 'GPL-2.0-or-later']],
      ['Licensed under GPLv2', ['GPL-2.0-only', 'GPL-2.0-or-later']],
      ['License: GPL v2', ['GPL-2.0-only', 'GPL-2.0-or-later']],
      [
        'GNU General Public License Version 3',
        ['GPL-3.0-only', 'GPL-3.0-or-later'],
      ],
      [
        'Project license: GNU Affero General Public License Version 3',
        ['AGPL-3.0-only', 'AGPL-3.0-or-later'],
      ],
      [
        'GNU Affero General Public License Version 3',
        ['AGPL-3.0-only', 'AGPL-3.0-or-later'],
      ],
      [
        'GNU Lesser General Public License Version 2.1',
        ['LGPL-2.1-only', 'LGPL-2.1-or-later'],
      ],
    ] as const) {
      const response = rankLicenses(text, licenses, { includeDiffs: false })

      expect(response.inputType, text).toBe('license-header')
      expect(
        response.results.slice(0, 2).map((result) => result.licenseId),
        text,
      ).toEqual(expectedIds)
      for (const result of response.results.slice(0, 2)) {
        expect(result.confidence, result.licenseId).toBe('Possible')
        expect(result.flags.needsManualReview, result.licenseId).toBe(true)
      }
    }
  })

  it('keeps Apache headers with benign modal use clauses', () => {
    for (const text of [
      'Licensed under the Apache License, Version 2.0. You may not use this file except in compliance with the terms of the License',
      'Licensed under the Apache License, Version 2.0. Do not use except in compliance with the License',
      'Licensed under the Apache License, Version 2.0. You cannot use except in compliance with the License',
      'Licensed under the Apache License, Version 2.0. Do not use this file except in compliance with the License',
      'Licensed under the Apache License, Version 2.0. You may not use or redistribute this software except in compliance with the License',
      'Licensed under the Apache License, Version 2.0. This software may not be used or redistributed except in compliance with the License',
    ]) {
      const response = rankLicenses(text, licenses, { includeDiffs: false })

      expect(response.inputType, text).toBe('license-header')
      expect(response.results[0], text).toMatchObject({
        licenseId: 'Apache-2.0',
      })
    }
  })

  it('keeps SPDX identifiers with branding use clauses', () => {
    for (const tail of [
      "You may not use this software's name to endorse products.",
      "This software's name and logo must not be used to endorse products.",
      "This software's name cannot be used to endorse products.",
      "You may not use my software's name to endorse products.",
      "You may not use the project's trademarks to endorse products.",
      'You may not use the project name, logo, or trademarks to endorse products.',
      'You may not use the trademark, but you may copy this software.',
      "Do not use the project's trademarks to endorse products.",
      "This software's name must not be used to endorse products.",
      "The project's trademarks must not be used to endorse products.",
      'The name of this project must not be used to endorse products.',
      'The trademark of this project must not be used to endorse products.',
      'The name Acme must not be used to endorse products.',
      'The name Acme Corp must not be used to endorse products.',
      'This file may not be used except in compliance with the terms and conditions of the License.',
      'You may not use or redistribute this software except in compliance with the License.',
      'This software may not be used or redistributed except in compliance with the License.',
      'This file cannot be used except in compliance with the License.',
      'You may not use in a commercially reasonable manner.',
      'This license imposes no commercial use restrictions.',
      'No redistribution restrictions.',
      'No derivative work restrictions.',
      'No derivative works restrictions.',
      'No derivative work or redistribution restrictions.',
      'No derivative works or use restrictions.',
      'Use requires no permission.',
      'Distribution requires no prior written consent.',
      'Modifications require no permission.',
      'These modifications require no permission.',
      'Redistribution requires no authorization.',
      'Redistribution requires this permission notice.',
      'Redistribution requires retaining this permission notice.',
      'Redistribution requires retaining the permission and copyright notices.',
      'Redistribution requires retaining the permission copyright notices.',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' + String.fromCharCode(10) + tail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, tail).toBe('spdx-expression')
      expect(response.results[0], tail).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }
  })

  it('flags project restrictions after third-party full-license bodies', () => {
    for (const restriction of [
      'Main project license: proprietary.',
      'Main project license. It is proprietary.',
      'Do not reverse engineer this project.',
      'This main project is confidential.',
    ]) {
      for (const prefix of ['MIT', 'SPDX-License-Identifier: MIT']) {
        const response = rankLicenses(
          prefix +
            String.fromCharCode(10, 10) +
            'Project license' +
            String.fromCharCode(10, 10) +
            (byId.get('MIT') || '') +
            String.fromCharCode(10, 10) +
            'Third-party notices:' +
            String.fromCharCode(10, 10) +
            (byId.get('Apache-2.0') || '') +
            String.fromCharCode(10, 10) +
            restriction,
          licenses,
          { includeDiffs: false },
        )

        expect(response.inputType, `${prefix}: ${restriction}`).toBe(
          'mixed-license-text',
        )
        expect(response.spdxExpression, `${prefix}: ${restriction}`).toBe('MIT')
        expect(response.results, `${prefix}: ${restriction}`).toHaveLength(0)
        expect(response.message, `${prefix}: ${restriction}`).toContain(
          'restrictive license text',
        )
      }
    }
  }, 10_000)

  it('does not accept project-owned personal-use prefixes before license labels', () => {
    expectNoExactOrLikelyLicense(
      'This project is for personal use only' +
        String.fromCharCode(10) +
        'License: MIT',
      'MIT',
    )
  })

  it('does not accept named headers with cannot action restrictions', () => {
    for (const text of [
      'License: MIT' +
        String.fromCharCode(10) +
        'You cannot copy this software.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You can not distribute this software.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        "You can't sublicense this software.",
    ]) {
      expectNoExactOrLikelyLicense(text, 'MIT')
    }
  })

  it('does not rank short technical phrases as named license headers', () => {
    for (const [input, licenseId] of [
      ['Expat', 'MIT'],
      ['MIT License key', 'MIT'],
      ['ISC license key', 'ISC'],
      [
        'This work is dedicated to the public domain under the MIT License.',
        'MIT',
      ],
    ]) {
      expectNoExactOrLikelyLicense(input, licenseId)
    }
  })

  it('ranks short bare license aliases', () => {
    for (const [input, licenseId] of [
      ['Apache v2', 'Apache-2.0'],
      ['MPL v2', 'MPL-2.0'],
      ['CDDL v1', 'CDDL-1.0'],
      ['EPL v2', 'EPL-2.0'],
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(classifyInput(input, knownIds), input).toBe('unknown')
      expect(response.inputType, input).toBe('license-header')
      expect(response.results[0], input).toMatchObject({
        licenseId,
        confidence: 'Likely',
      })
    }
  })

  it('does not rank curated shorthand aliases as bare license titles', () => {
    const response = rankLicenses('New BSD', licenses)

    expect(response.inputType).toBe('unknown')
    expect(response.results).toHaveLength(0)
  })

  it('does not treat historical license labels as current labels', () => {
    for (const input of [
      'Previously\nLicense: MIT',
      'Formerly\nLicense: MIT',
      'This project was previously licensed as\nLicense: MIT',
      'Historically\nLicense: MIT',
      'Historical license\nLicense: MIT',
      'Original license\nLicense: MIT',
    ]) {
      expectNoExactOrLikelyLicense(input, 'MIT')
    }

    const response = rankLicenses(
      'Previously' +
        String.fromCharCode(10) +
        'License: MIT' +
        String.fromCharCode(10, 10) +
        'Project' +
        String.fromCharCode(10) +
        'License: Apache-2.0',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'Apache-2.0',
      confidence: 'Likely',
    })
    expect(
      response.results.some(
        (result) =>
          result.licenseId === 'MIT' && result.confidence === 'Likely',
      ),
    ).toBe(false)
  })

  it('resets context after unknown inline license labels', () => {
    for (const prefix of ['Previously licensed as', 'Third-party dependency']) {
      const response = rankLicenses(
        prefix +
          String.fromCharCode(10) +
          'License: see NOTICE' +
          String.fromCharCode(10) +
          'License: MIT',
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, prefix).toBe('license-header')
      expect(response.results[0], prefix).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
    }
  })

  it('does not hard-guess ambiguous MPL 1.x headers', () => {
    for (const input of ['Licensed under MPL 1', 'Licensed under MPLv1']) {
      expectNoExactOrLikelyLicense(input, 'MPL-1.0')
      expectNoExactOrLikelyLicense(input, 'MPL-1.1')
    }
  })

  it('keeps specific GNU license labels when repeated with legacy labels', () => {
    const orLater = rankLicenses(
      'License: GPL-2.0\nLicense: GPL-2.0-or-later',
      licenses,
      { includeDiffs: false },
    )
    expect(orLater.inputType).toBe('license-header')
    expect(orLater.results[0]).toMatchObject({
      licenseId: 'GPL-2.0-or-later',
      confidence: 'Likely',
      flags: { needsManualReview: false },
    })

    const only = rankLicenses(
      'License: GPL-2.0-only\nLicense: GPL-2.0',
      licenses,
      { includeDiffs: false },
    )
    expect(only.inputType).toBe('license-header')
    expect(only.results[0]).toMatchObject({
      licenseId: 'GPL-2.0-only',
      confidence: 'Likely',
      flags: { needsManualReview: false },
    })

    const orLaterFirst = rankLicenses(
      'License: GPL-2.0-or-later\nLicense: GPL-2.0',
      licenses,
      { includeDiffs: false },
    )
    expect(orLaterFirst.results[0]).toMatchObject({
      licenseId: 'GPL-2.0-or-later',
      confidence: 'Likely',
      flags: { needsManualReview: false },
    })
  })

  it('rejects conflicting or mismatched named license headers', () => {
    const cases = [
      'License: MIT\nLicense: Apache-2.0',
      'Licenses: MIT\nLicense: Apache-2.0',
      'License: MIT\nLicense: GPL-2.0 and MIT',
      'Licensed under the EUPL 1.1',
      'Licensed under the EUPL License 1.1',
      'Licensed under the EUPL Licence 1.1',
      'Licensed under the EUPL License v1.1',
      'Licensed under the EUPL Licence v1.1',
    ]

    for (const input of cases) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(response.message, input).toContain('Unknown')
      expect(response.results, input).toHaveLength(0)
    }
  })

  it('accepts plural and explicit current license labels', () => {
    for (const input of ['Licenses: MIT', 'Current license: MIT']) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('license-header')
      expect(response.results[0], input).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
    }

    const currentLabelBodyConflict = rankLicenses(
      'Current license: MIT' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || ''),
      licenses,
      { includeDiffs: false },
    )
    expect(currentLabelBodyConflict.inputType).toBe('mixed-license-text')
    expect(currentLabelBodyConflict.results).toHaveLength(0)
    expect(currentLabelBodyConflict.message).toContain('conflicts')
  })

  it('skips standalone prefixed license label values before body checks', () => {
    for (const label of [
      'Project License',
      'Source License',
      'Package License',
    ]) {
      const response = rankLicenses(
        label +
          String.fromCharCode(10) +
          'MIT' +
          String.fromCharCode(10, 10) +
          (byId.get('Apache-2.0') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, label).toBe('mixed-license-text')
      expect(response.results, label).toHaveLength(0)
      expect(response.message, label).toContain('conflicts')
    }
  })

  it('lets current project labels override dependency label context', () => {
    const response = rankLicenses(
      'Dependency license: Proprietary' +
        String.fromCharCode(10) +
        'Project license: MIT',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it('keeps current project labels after later scoped labels share the same license', () => {
    const response = rankLicenses(
      'Project license: MIT' +
        String.fromCharCode(10) +
        'Dependency license: MIT',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it('does not treat negated license headers as explicit matches', () => {
    const cases = [
      'This project is not licensed under the MIT License',
      'This project is not released under the MIT License',
      'No part of this project is licensed under the MIT License',
      'No part of this software, version 2.0, is licensed under the MIT License',
      'No part of this software, e.g. this module, is licensed under the MIT License',
      'No part of this software, provided by Example Inc., is licensed under the MIT License',
      'No part of this project is MIT licensed',
      'No part of this software is Apache-2.0 licensed',
      'No part of this tool is MIT licensed',
      'No part of this source code is MIT licensed',
      'No part of this CLI is licensed under MIT',
      'No part of this app is Apache-2.0 licensed',
      'These files were reviewed. None of them are licensed under the MIT License',
      'Neither this project nor these files are licensed under the MIT License',
      'Neither this project nor its documentation is licensed under the MIT License',
      'This project is not currently licensed under the Apache License 2.0',
      "This project isn't licensed under the MIT License",
      'This project has not been licensed under the MIT License',
      'This project has no dependency licensed under the MIT License.',
      'This project has no external dependency licensed under the MIT License.',
      'This project has no external parser component licensed under the MIT License.',
      'No dependency of this project is licensed under the MIT License.',
      'No dependencies of this project are licensed under the MIT License.',
      'No font of this project is licensed under the MIT License.',
      'This project has never been licensed under the MIT License',
      'This project is not being licensed under the MIT License',
      'This project is not itself licensed under the MIT License',
      'This project is by no means licensed under the MIT License',
      'This project is under no circumstances licensed under the MIT License',
      'This project is by no means and under no circumstances licensed under the MIT License',
      'This project was not relicensed under the Apache License 2.0',
      'This project has not been relicensed under the Apache License 2.0',
      'This project is not released or licensed under the MIT License',
      'This project is not distributed or licensed under the MIT License',
      'This project is not open source or currently licensed under the MIT License',
      'This project is not now licensed under the MIT License',
      'This project is not now nor ever licensed under the MIT License',
      'This project is not now or ever licensed under the MIT License',
      'This project is not, in any sense, licensed under the MIT License',
      'This project is by no means currently licensed under the MIT License',
      'This project is not actually currently licensed under the MIT License',
      'This code is proprietary, nor is the project licensed under the MIT License',
      'This code is proprietary, nor has this project been licensed under the MIT License',
      'These files are proprietary, nor are these files licensed under the MIT License',
      'This project is not licensed under the MIT License but a tool is licensed under the ISC License',
      'The dependency is licensed under the MIT License. This project is proprietary.',
      'The dependency is under the MIT License. This project is proprietary.',
      'A dependency of this project is licensed under the MIT License.',
      'The third party dependency used by this project is licensed under the MIT License.',
      'The bundled component used by this project is licensed under the MIT License.',
      'An external library used by this project is licensed under the MIT License.',
      'Code included in this project is licensed under the MIT License.',
      'Code included as part of this project is licensed under the MIT License.',
      'External libraries used by this project are licensed under the MIT License.',
      'Bundled components used by this project are licensed under the MIT License.',
      'Embedded plugins in this project are licensed under the MIT License.',
      'Documentation code in this project is licensed under the MIT License',
      'Test code in this project is licensed under the MIT License',
      'Sample code in this project is licensed under the MIT License',
      'The documentation code in this project is licensed under the MIT License',
      'The docs code in this project is licensed under the MIT License',
      'The test code in this project is licensed under the MIT License',
      'The sample code in this project is licensed under the MIT License',
      'A sample code in this project is licensed under the MIT License',
      'An example code in this project is licensed under the MIT License',
      'A docs code in this project is licensed under the MIT License',
      'A module of this project is licensed under the MIT License',
      'The helper for this project is licensed under the MIT License',
      'This project uses React and Vue, which are licensed under the MIT License. This project is proprietary.',
      'This project uses React and Vue. They are licensed under the MIT License. This project is proprietary.',
      'This project uses React. It is licenced under the MIT License. This project is proprietary.',
      'This project includes a dependency. The dependency we licensed under MIT.',
      'This project includes a dependency. The dependency we are licensed under MIT.',
      'This project includes the dependency we licensed under MIT.',
      'This project includes dependencies. The dependencies we licensed under MIT.',
      'This project uses React and Vue. React is licensed under the MIT License. This project is proprietary.',
      'This project uses React and Vue. Vue is licensed under the MIT License. This project is proprietary.',
      'This project depends on React. React is licensed under the MIT License. This project is proprietary.',
      'This project requires React. React is licensed under the MIT License. This project is proprietary.',
      'This project depends on React. React package metadata\nLicense: MIT\nThis project is proprietary.',
      'This project depends on React\nLicense: MIT',
      'React package metadata\nSome other line\nLicense: MIT',
      'Dependency package metadata\nMore info\nLicense: MIT',
      'Dependency package metadata\n\nLicense: MIT',
      'This project depends on React\nMore text\nLicense: MIT',
      'Dependency package metadata\nLicense: MIT\nThis project is proprietary.',
      'External dependency metadata\nLicense: MIT\nThis project is proprietary.',
      'React dependency metadata\nLicense: MIT\nThis project is proprietary.',
      'React package metadata\nLicense: MIT\nThis project is proprietary.',
      'License: MIT\nThis project is proprietary.',
      'License: MIT\nThis project depends on React\nThis project is proprietary.',
      'License: MIT\nThird-party notices\nBundled font: see font license\nThis project is proprietary.',
      'License: MIT\nThird-party notices\nThis product is proprietary.',
      'License: MIT\nThird-party notices\nThis code is proprietary.',
      'License: MIT\nThird-party notices\nDo not redistribute this project.',
      'License: MIT\nThird-party notices\nBundled font: proprietary.\nLicense terms\nProprietary. All rights reserved.',
      'License: MIT\nThird-party notices\nDocumentation only',
      'License: MIT\nThird-party notices\nFor documentation only',
      'License: MIT\nDo not redistribute',
      'License: MIT\nDo not sell',
      'License: MIT\nDo not sublicense',
      'License: MIT\nOnly for internal use',
      'License: MIT\nNot for commercial use',
      'License: MIT\nFor non-commercial use only',
      'License: MIT\nInternal use only',
      'This project is confidential\nLicense: MIT',
      'License: MIT\nConfidential.',
      'This project is licensed under MIT License. All rights reserved.',
      'This project is licensed under MIT License. This project is proprietary.',
      'License: MIT\nThis project is not proprietary but closed source.',
      'License: MIT\nDocumentation only',
      'License: MIT\nFor documentation only',
      'License: MIT\nOnly for documentation',
      'License: MIT\nFor test code only',
      'License: MIT\nTest code only',
      'License: MIT\nFor sample code only',
      'License: MIT\nFor documentation only\nMore project text',
      'License: MIT\nDocumentation only\nExtra',
      'License: MIT\nOnly for documentation purposes',
      'This project is proprietary\nLicense: MIT',
      'All rights reserved\nLicense: MIT',
      'This project is proprietary. Licensed under MIT.',
      'All rights reserved. Licensed under MIT.',
      'The dependency\nLicense: MIT',
      'The plugin is\nLicense: MIT',
      'The plugin\nLicense: MIT',
      'Dependency: react\nLicense: MIT',
      'Component metadata\nLicense: MIT',
      'Library metadata\nLicense: MIT',
      'Plugin metadata\nLicense: MIT',
      'Plugin info\nLicense: MIT',
      'Parser metadata\nLicense: MIT',
      'Parser info\nLicense: MIT',
      'Tool metadata\nLicense: MIT',
      'Tool info\nLicense: MIT',
      'Helper metadata\nLicense: MIT',
      'This project has no third-party fonts; dependency metadata\nLicense: MIT',
      'Included third party code\nLicense: MIT',
      'Third party\nLicense: MIT',
      'Third-party\nLicense: MIT',
      'Third-party notices\nLicense: MIT',
      'Third party metadata\nLicense: MIT',
      'Vendored code\nLicense: MIT',
      'Docs\nLicense: MIT',
      'Docs\nSection header\nLicense: MIT',
      'Docs\n\nLicense: MIT',
      'Copyright 2026 Example\nDocs\nLicense: MIT',
      'Tests\nLicense: MIT',
      'Examples\nLicense: MIT',
      'The docs\nLicense: MIT',
      'Our examples\nLicense: MIT',
      'This project docs\nLicense: MIT',
      'Test code\nLicense identifier: BSL-1.0',
      'Test code\nOverview\nLicense identifier: BSL-1.0',
      'Test code\n\nLicense identifier: BSL-1.0',
      'Copyright 2026\nLicense: MIT\nAll rights reserved. Proprietary.',
      'The optional dependency React is licensed under the MIT License. This project is proprietary.',
      'The optional dependency\nLicense: MIT',
      'The external parser component is licensed under the MIT License. This project is proprietary.',
      'The third-party dependency used by this project for parser integration is licensed under the MIT License. This project is proprietary.',
      'The bundled dependency is subject to the terms of the MIT License and remains licensed under the ISC License. This project is proprietary.',
      'A dependency of this project is licensed under the MIT License. This project is proprietary.',
      'This project is proprietary, nor is it licensed under the MIT License',
      'This project is proprietary, nor will it be licensed under the MIT License',
      'This project is neither licensed under the MIT License nor the Apache License 2.0',
      'This project will not be licensed under the MIT License',
      'This project will be licensed under the MIT License',
      'This project may be licensed under the MIT License',
      'This project could be licensed under the MIT License',
      'This project is going to be licensed under the MIT License',
      "This project can't be licensed under the MIT License",
      'This project cannot currently be licensed under the MIT License',
      "This project can't currently be licensed under the MIT License",
      "This project can't now be licensed under the MIT License",
      "This project can't really currently be licensed under the MIT License",
      "This project isn't currently licensed under the MIT License",
      "This project isn't now licensed under the MIT License",
      "This project isn't actually currently licensed under the MIT License",
      "This project isn't really explicitly licensed under the MIT License",
      "This project hasn't yet been licensed under the MIT License",
      "This project hasn't yet actually been licensed under the MIT License",
      "These files weren't ever licensed under the MIT License",
      "This project won't be licensed under the MIT License",
      "These files aren't licensed under the MIT License",
      "This project hasn't been licensed under the MIT License",
      "This project wasn't licensed under the MIT License",
      "These files weren't licensed under the MIT License",
      'This project will never be licensed under the MIT License',
      'This project is not going to be licensed under the MIT License',
      'This project is not, and never will be, licensed under the MIT License',
      'This project will no longer be licensed under the MIT License',
      'This project was previously licensed under the MIT License',
      'Previous releases are licensed under the MIT License',
      'Old versions are licensed under the MIT License',
      'The docs are under the MIT License but code is proprietary',
      'Our documentation is under the MIT License but code is proprietary',
      'The project docs are under the MIT License but code is proprietary',
      'This documentation is under the MIT License but code is proprietary',
      'The documentation for this project is under the MIT License but code is proprietary',
      'The docs for this project are under the MIT License but code is proprietary',
      'Tests are under the MIT License',
      'These tests are under the MIT License',
      'Examples are under the Apache License 2.0',
      'This project examples are under the Apache License 2.0',
      'Sample code is under the MIT License',
      'Test code is under the MIT License',
      'The project test code is under the MIT License',
      'Example code is under the MIT License',
      'Tests are MIT licensed',
      'Examples are Apache-2.0 licensed',
      'This project was initially licensed under the MIT License, but is now proprietary.',
      'This project was first licensed under the MIT License, but is now proprietary.',
      'This project was previously released and licensed under the MIT License. It is now proprietary.',
      'This project is now popular and was previously also licensed under the MIT License',
      'This project was licensed under the MIT License. See LICENSE for details.',
      'This project had been licensed under the MIT License.',
      'These files were licensed under the MIT License.',
      'This project used to be licensed under the MIT License',
      'This project used to be distributed as open source and licensed under the MIT License',
      'Although this codebase was originally licensed under the MIT License, it has since been relicensed and is now proprietary.',
      'Licensed under Apache License 2.0 with LLVM exception',
      'Licensed under the MIT License WITH LLVM exception',
      'Licensed under the MIT License WITH GCC-exception-3.1',
      'Licensed under the MIT License with an exception',
      'Licensed under the MIT License with custom exceptions',
      'Licensed under the MIT License with additional permissions described in a separate contributor grant for generated parser output as an exception.',
      'This project is now licensed under the MIT License with additional permissions described under the GCC runtime exception',
      'Licensed under BSD 3-Clause License OR Apache License 2.0',
      'Licensed under the MIT License and/or Apache License 2.0.',
      'Licensed under the MIT License and also the ISC License.',
      'Licensed under the MIT License or the terms of the Apache License 2.0.',
      'Licensed under the MIT License and the terms of the Apache License 2.0.',
      'Licensed under the MIT License or the terms and conditions of the Apache License 2.0.',
      'Licensed under the MIT License and the terms and conditions of the Apache License 2.0.',
      'Licensed under the BSD 3-Clause License or at your option any later version.',
      'Licensed under BSD 3-Clause License or compatible terms.',
      'Licensed under the MIT License or later.',
      'Licensed under the MIT License unless otherwise noted',
      'Licensed under the MIT License or a commercial license',
      'Licensed under MIT for non-commercial use only',
      'Licensed under the MIT License for non-commercial use except in compliance with the License',
      'Licensed under the MIT License for documentation only',
      'Licensed under the MIT License only for evaluation',
      'Licensed under the MIT License only for evaluation except in compliance with the License',
      'Licensed under the MIT License only to evaluate this package',
      'Licensed under the MIT License only to evaluate this package except in compliance with the License',
      'Licensed under the MIT License provided that you do not sell it',
      'Licensed under the MIT License and commercial use only',
      'Licensed under the MIT License. Copyright 2026 Example. Also licensed under Apache License 2.0',
      'Licensed under the MIT License or commercial terms',
      'Licensed under the MIT License or other commercial terms',
      'Licensed under BSD 3-Clause Clear License.',
      'Licensed under GPL-2.0-only WITH Classpath-exception-2.0',
      'Licensed under GPL-2.0-only WITH Linux-syscall-note',
    ]

    for (const input of cases) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(response.message, input).toContain('Unknown')
      expect(response.results, input).toHaveLength(0)
    }
  })

  it('uses the latest same-license project statement', () => {
    const affirmative = rankLicenses(
      'This project is not licensed under the MIT License. It is now licensed under the MIT License.',
      licenses,
      { includeDiffs: false },
    )
    const negated = rankLicenses(
      'This project is licensed under the MIT License. This project is not licensed under the MIT License.',
      licenses,
      { includeDiffs: false },
    )

    expect(affirmative.inputType).toBe('license-header')
    expect(affirmative.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
    expect(negated.message).toContain('Unknown')
    expect(negated.results).toHaveLength(0)
  })

  it('uses the latest same-license project statement within one sentence', () => {
    const affirmative = rankLicenses(
      'This project is not licensed under MIT and is now licensed under MIT.',
      licenses,
      { includeDiffs: false },
    )
    const negated = rankLicenses(
      'This project is licensed under MIT and is now not licensed under MIT.',
      licenses,
      { includeDiffs: false },
    )

    expect(affirmative.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
    expect(negated.message).toContain('Unknown')
    expect(negated.results).toHaveLength(0)
  })

  it.each(['not_licensed', 'ｎｏｔ licensed'])(
    'normalizes %s before filtering negated project statements',
    (negatedGrant) => {
      const response = rankLicenses(
        `MIT License. This project is ${negatedGrant} under MIT.`,
        licenses,
        { includeDiffs: false },
      )

      expect(response.message).toContain('Unknown')
      expect(response.results).toHaveLength(0)
    },
  )

  it('ends third-party carry at an explicit project license statement', () => {
    const response = rankLicenses(
      'This project is not licensed under MIT. A bundled helper is licensed under the Apache License 2.0. This project is now licensed under MIT.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it('prefers an explicit project grant after a third-party negation', () => {
    const response = rankLicenses(
      'The bundled parser is not licensed under MIT, and this project has been licensed under MIT.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it.each(['library', 'program', 'application', 'files', 'source code'])(
    'ends third-party carry at an explicit project-owned %s statement',
    (subject) => {
      const response = rankLicenses(
        `This project is not licensed under MIT. A bundled helper is licensed under Apache-2.0. Our ${subject} is now licensed under MIT.`,
        licenses,
        { includeDiffs: false },
      )

      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
    },
  )

  it.each([
    'This project has been licensed under MIT.',
    'These files have been licensed under MIT.',
    'This project has since been licensed under MIT.',
    'Our source code remains licensed under MIT.',
  ])('ends third-party carry at an explicit project header', (grant) => {
    const response = rankLicenses(
      `This project is not licensed under MIT. A bundled helper is licensed under Apache-2.0. ${grant}`,
      licenses,
      { includeDiffs: false },
    )

    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it.each([
    'This project is not licensed under MIT. A bundled helper is licensed under Apache-2.0. The library is licensed under MIT.',
    'This project is not licensed under MIT. The project bundles a third-party parser, and the parser is licensed under MIT.',
  ])('does not let third-party context clear project negation', (input) => {
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.results.map((result) => result.licenseId)).not.toContain(
      'MIT',
    )
  })

  it.each([
    'The code is now',
    'The source is now',
    'The work is now',
    'The files are now',
    'The software is now',
    'The package is now',
    'This package is now',
  ])(
    'does not treat an ambiguous third-party subject in "%s" as project-owned',
    (grantPrefix) => {
      const response = rankLicenses(
        `This project is not licensed under MIT. A bundled helper is licensed under Apache-2.0. ${grantPrefix} licensed under MIT.`,
        licenses,
        { includeDiffs: false },
      )

      expect(response.results.map((result) => result.licenseId)).not.toContain(
        'MIT',
      )
    },
  )

  it('matches affirmative headers after unrelated nor prose', () => {
    const response = rankLicenses(
      'This software comes with neither warranty nor support but is licensed under the MIT License.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it('matches affirmative headers after unrelated nor-is prose', () => {
    const cases = [
      'This project, which has no warranty nor is supported, is licensed under the MIT License.',
      'This project has no warranty, nor is it actively supported, but it is licensed under the MIT License.',
      'This project, which has neither documentation nor a code review process, is licensed under the MIT License.',
    ]

    for (const input of cases) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('license-header')
      expect(response.results[0], input).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
    }
  })

  it('matches project headers after unrelated subject-to prose', () => {
    const response = rankLicenses(
      'This project is subject to the terms of service and is licensed under the MIT License. Copyright 2026 Example Project release documentation package source files.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it('matches affirmative headers after unrelated no prose', () => {
    const cases = [
      'No part of this README is legal advice. This project is licensed under the MIT License.',
      'No code is perfect. This project is licensed under the MIT License.',
      'These tests pass. None are failing. This project is licensed under the MIT License.',
      'This project has no external dependencies. Licensed under the MIT License.',
      'This project has no dependencies. Licensed under the MIT License.',
      'These files have no dependencies. Licensed under the MIT License.',
      'These files have no tests nor are they. Licensed under the MIT License.',
      'This project has no external dependencies. Released under the MIT License.',
      'This project has no external dependencies. Distributed under the MIT License.',
      'This project has no external dependencies. Subject to the terms of the MIT License.',
      'This project has no external dependencies. We are available under the MIT License.',
    ]

    for (const input of cases) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('license-header')
      expect(response.results[0], input).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
    }
  })

  it('matches named headers followed by prose', () => {
    const cases = [
      {
        text: 'This project is licensed under the MIT License. See LICENSE for details.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under the MIT License. See LICENSE for details. Contribution restrictions are documented separately.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under MIT. See LICENSE for details.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under the MIT License. This README includes installation steps, screenshots, release notes, support policy, contribution guidelines, and other project documentation for users.',
        licenseId: 'MIT',
      },
      {
        text: 'This project is licensed under the MIT License with no warranty.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under MIT. No warranty.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under GPLv3 only. No warranty.',
        licenseId: 'GPL-3.0-only',
      },
      {
        text: 'Licensed under Apache-2.0. No warranties.',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Licensed under MIT. This software is provided without warranty.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under MIT. The software is provided as is without warranty of any kind.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under MIT. The software is provided as is without warranty of any kind, express or implied, including but not limited to the warranties of merchantability, fitness for a particular purpose and noninfringement.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under MIT License (MIT)',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under the MIT License with no restrictions.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under the MIT License. This license imposes no commercial use restrictions.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under MIT. No redistribution restrictions.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under the MIT License without restriction.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under the MIT License with no restrictive terms.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under the MIT License with all source files included.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under the MIT License with the following copyright notice.',
        licenseId: 'MIT',
      },
      {
        text: 'This project is licensed under the MIT License and is provided without warranty.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under the MIT License and the license text is included below.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under the MIT License and the license is included below.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under the MIT License and the license can be found below.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under the MIT License and the license appears below.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under the MIT License and the license follows.',
        licenseId: 'MIT',
      },
      {
        text: 'This project is licensed under the Apache License 2.0 and is provided without warranty.',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Licensed under the Apache License 2.0 and the license text is included below.',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Licensed under the Apache License 2.0 and the license is included below.',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'Licensed under the MIT License and compatible with Node 18.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under the MIT License or read this later for updates.',
        licenseId: 'MIT',
      },
      {
        text: 'This project includes bundled assets and is licensed under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'This project uses React and is licensed under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'This project includes parser dependency Foo. We are licensed under MIT.',
        licenseId: 'MIT',
      },
      {
        text: 'This project includes parser dependency Library. We are licensed under MIT.',
        licenseId: 'MIT',
      },
      {
        text: "This project includes parser dependency Foo. We're licensed under MIT.",
        licenseId: 'MIT',
      },
      {
        text: 'This project includes parser dependency Foo. We licensed under MIT.',
        licenseId: 'MIT',
      },
      {
        text: 'This project includes third-party assets and is licensed under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'These files include third-party assets and are licensed under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'This code includes third-party assets and is licensed under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'This project has no dependencies. The project is licensed under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'This dependency-free project is licensed under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'This project, which has no external dependency, is licensed under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'This widely used and battle tested networking library, which currently has no external dependencies whatsoever, is licensed under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'This project, whose only dependency is small, is now licensed under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'Originally closed source, our work is now open and licensed under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'Once released, the tool is licensed under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'This app is first licensed under the MIT License before it is published.',
        licenseId: 'MIT',
      },
      {
        text: 'This bundled project is licensed under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'This helper is licensed under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'This package has no external dependencies and is licensed under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'This project is licensed under MIT with no warranty.',
        licenseId: 'MIT',
      },
      {
        text: 'Licensed under the MIT License with no warranty or support.',
        licenseId: 'MIT',
      },
      {
        text: 'This project is licensed under the Apache License 2.0. See LICENSE for details.',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'This project is licensed under the terms of the Apache License 2.0.',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'This project is licensed under the terms and conditions of the Apache License 2.0.',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'This project is subject to the terms and conditions of the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'This project is under the MIT License.',
        licenseId: 'MIT',
      },
      {
        text: 'The main code is under GPL version 2 only.',
        licenseId: 'GPL-2.0-only',
      },
      {
        text: 'This project is licensed under the Apache License 2.0 with no warranty.',
        licenseId: 'Apache-2.0',
      },
      {
        text: 'This project is licensed under MPL 2.0. See LICENSE for details.',
        licenseId: 'MPL-2.0',
      },
      {
        text: 'This project is licensed under CC0-1.0. See LICENSE for details.',
        licenseId: 'CC0-1.0',
      },
    ]

    for (const testCase of cases) {
      const response = rankLicenses(testCase.text, licenses, {
        includeDiffs: false,
      })

      expect(response.inputType, testCase.text).toBe('license-header')
      expect(response.results[0], testCase.text).toMatchObject({
        licenseId: testCase.licenseId,
        confidence: 'Likely',
      })
    }
  })

  it('matches current headers after unrelated historical prose', () => {
    const cases = [
      'Previously proprietary, this project is now licensed under the MIT License.',
      'Previously proprietary, this project is licensed under the MIT License.',
      'This bundled note is irrelevant. This project is now licensed under the MIT License.',
      'This project was renamed and is licensed under the MIT License.',
      'The author was contacted and the project is licensed under the MIT License.',
    ]

    for (const input of cases) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('license-header')
      expect(response.results[0], input).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
    }
  })

  it('matches explicit headers after copyright preambles', () => {
    const response = rankLicenses(
      'Copyright 2026 Example Corporation. This file contains source code, generated types, API wrappers, test fixtures, release notes, screenshots, installation tips, and additional project metadata. Licensed under the MIT License.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it('does not treat carried component headers as source preamble headers', () => {
    const cases = [
      'Copyright 2026 Example. This package bundles Foo docs examples fixtures screenshots metadata release notes command line references browser snapshots parser assets generated cases and compatibility reports. Foo is licensed under the MIT License.',
      'This package bundles Foo which is third party. Foo is licensed under the MIT License.',
      'This package bundles Foo which is third party. It is licensed under the MIT License.',
    ]

    for (const input of cases) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.message, input).toContain('Unknown')
      expect(response.results, input).toHaveLength(0)
    }
  })

  it('does not treat compatible terms as explicit named headers', () => {
    const response = rankLicenses(
      'Licensed under BSD 3-Clause compatible terms',
      licenses,
      { includeDiffs: false },
    )

    expect(response.message).toContain('Unknown')
    expect(response.results).toHaveLength(0)
  })

  it('does not treat restrictive license tails as named headers', () => {
    const cases = [
      'Licensed under the MIT License but not documentation',
      'Licensed under the MIT License excluding commercial use',
      'Licensed under the MIT License but restricted to internal use',
      'Licensed under the MIT License but limited to internal use',
      'Licensed under the MIT License but restricted by a non-commercial addendum',
      'Licensed under the MIT License but limited by the field-of-use terms below',
      'Licensed under the MIT License but solely for evaluation purposes',
      'Licensed under the MIT License restricted to internal use',
      'Licensed under the MIT License limited to enterprise customers',
      'Licensed under the MIT License not for commercial use',
      'Licensed under MIT with no warranty for non-commercial use only',
      'Licensed under MIT. No warranty for non-commercial use only.',
      'Licensed under MIT see custom restrictions below',
      'Licensed under the MIT License. See LICENSE for details. For non-commercial use only.',
      'Licensed under the MIT License. See LICENSE for details. Custom restrictions below.',
      'Licensed under MIT Copyright 2026 Example for non-commercial use only',
      'Licensed under MIT Copyright 2026 Example Corporation and contributors for non-commercial use only',
      'Licensed under the MIT License and do not redistribute',
      'Licensed under the MIT License and do not use commercially',
      'This project is licensed under the MIT License and do not modify it.',
      'Licensed under the MIT License. Do not reverse engineer.',
      'Licensed under MIT. Provided without warranty for non-commercial use only.',
    ]

    for (const input of cases) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.message, input).toContain('Unknown')
      expect(response.results, input).toHaveLength(0)
    }
  })

  it('matches benign prose after restricted-tail words', () => {
    const cases = [
      'Licensed under the MIT License but limited warranty applies',
      'Licensed under the MIT License but solely maintained by volunteers',
      'Licensed under the MIT License for commercial support, contact us',
      'Licensed under the MIT License for commercial support only',
      'Licensed under the MIT License for commercial services only',
      'This project is licensed under MIT for commercial support only',
    ]

    for (const input of cases) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('license-header')
      expect(response.results[0], input).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
    }
  })

  it('does not treat repeated licensed-under operands as single named headers', () => {
    const cases = [
      'Licensed under the MIT License and licensed under the Apache License 2.0.',
      'Licensed under the MIT License. Also licensed under the Apache License 2.0.',
      'Licensed under the MIT License. It is also licensed under the Apache License 2.0.',
      'Licensed under the MIT License, Apache License 2.0.',
      'Licensed under MIT. Copyright 2026 Example. Also licensed under Apache License 2.0.',
      'This project is not only licensed under the MIT License but also under the Apache License 2.0.',
      'This project is licensed under the MIT License and is licensed under the Apache License 2.0.',
      'This project is licensed under the MIT License but is also licensed under the Apache License 2.0.',
      'This project is licensed under the MIT Licence but is also licenced under the Apache License 2.0.',
      'Licensed under the MIT License as well as the Apache License 2.0.',
      'Licensed under the MIT License plus the Apache License 2.0.',
      'Licensed under the MIT Licence plus licenced under the Apache License 2.0.',
      'Licensed under the MIT License together with the Apache License 2.0.',
      'Licensed under the MIT License along with the Apache License 2.0.',
      'Licensed under the MIT License with no warranty or the Apache License 2.0.',
      'Licensed under the MIT License with no warranty and also under the Apache License 2.0.',
      'Licensed under the MIT License with no warranties whatsoever and also under the Apache License 2.0.',
      'Licensed under BSD 3-Clause (BSD 2-Clause).',
      'Licensed under GPL v2 (GPL v3).',
    ]

    for (const input of cases) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.message, input).toContain('Unknown')
      expect(response.results, input).toHaveLength(0)
    }
  })

  it('uses current headers after past-tense headers', () => {
    const cases = [
      'This project was licensed under the MIT License, but is now licensed under the Apache License 2.0',
      'This project was licensed under the MIT License. It is now licensed under the Apache License 2.0',
      'This project was previously relicensed under the MIT License. It is now licensed under the Apache License 2.0',
      'This project was licensed under the MIT License, but has since been licensed under the Apache License 2.0',
      'This project had been licensed under the MIT License, but is now licensed under the Apache License 2.0',
      'This project was formerly also licensed under the MIT License. It is licensed under the Apache License 2.0',
      'This project is licensed under the MIT License, but it is now licensed under the Apache License 2.0.',
      'This project is licenced under the MIT Licence, but it is now licenced under the Apache License 2.0.',
    ]

    for (const input of cases) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('license-header')
      expect(response.results[0], input).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Likely',
      })
      expect(
        response.results.some(
          (result) =>
            result.licenseId === 'MIT' && result.confidence === 'Likely',
        ),
        input,
      ).toBe(false)
    }
  })

  it('uses remaining current headers after historical headers', () => {
    const cases = [
      'This project was licensed under the ISC License and remains licensed under the MIT License.',
      'This project was licensed under the ISC License and is still licensed under the MIT License.',
    ]

    for (const input of cases) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('license-header')
      expect(response.results[0], input).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
      expect(
        response.results.some(
          (result) =>
            result.licenseId === 'ISC' && result.confidence === 'Likely',
        ),
        input,
      ).toBe(false)
    }
  })

  it('uses relicensed headers as current headers', () => {
    const cases = [
      'This project was licensed under the MIT License and later relicensed under the Apache License 2.0.',
      'This project has been relicensed under the Apache License 2.0.',
      'This project was relicensed under the Apache License 2.0.',
      'These files were relicensed under the Apache License 2.0.',
      'This project had been relicensed under the Apache License 2.0.',
    ]

    for (const input of cases) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('license-header')
      expect(response.results[0], input).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Likely',
      })
      expect(
        response.results.some(
          (result) =>
            result.licenseId === 'MIT' && result.confidence === 'Likely',
        ),
        input,
      ).toBe(false)
    }
  })

  it('uses current headers after historical headers', () => {
    const response = rankLicenses(
      'Previously, this project was licensed under the MIT License. It is now licensed under the Apache License 2.0',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'Apache-2.0',
      confidence: 'Likely',
    })
    expect(
      response.results.some(
        (result) =>
          result.licenseId === 'MIT' && result.confidence === 'Likely',
      ),
    ).toBe(false)
  })

  it('does not use unrelated third-party headers after negated headers', () => {
    const response = rankLicenses(
      'This project is not licensed under the MIT License. The bundled third-party helper is now licensed under the Apache License 2.0. Our code remains proprietary.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.message).toContain('Unknown')
    expect(response.results).toHaveLength(0)
  })

  it('uses current headers after unrelated third-party headers', () => {
    const response = rankLicenses(
      'The bundled third-party helper is now licensed under the Apache License 2.0. The main project source is now licensed under the MIT License.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
    expect(
      response.results.some(
        (result) =>
          result.licenseId === 'Apache-2.0' && result.confidence === 'Likely',
      ),
    ).toBe(false)
  })

  it('uses project headers after long unrelated third-party headers', () => {
    const response = rankLicenses(
      'The bundled third-party helper source maintained by Example for optional parser integration and compatibility testing is licensed under the MIT License. The project is licensed under the Apache License 2.0.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'Apache-2.0',
      confidence: 'Likely',
    })
    expect(
      response.results.some(
        (result) =>
          result.licenseId === 'MIT' && result.confidence === 'Likely',
      ),
    ).toBe(false)
  })

  it('uses project headers after unrelated third-party headers', () => {
    const response = rankLicenses(
      'The bundled third-party helper is licensed under the MIT License. The project is licensed under the Apache License 2.0.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'Apache-2.0',
      confidence: 'Likely',
    })
    expect(
      response.results.some(
        (result) =>
          result.licenseId === 'MIT' && result.confidence === 'Likely',
      ),
    ).toBe(false)
  })

  it('uses affirmative project headers after negated headers', () => {
    const cases = [
      'This project is not licensed under the MIT License. It is licensed under the Apache License 2.0.',
      'This project is not licensed under the MIT License but is licensed under the Apache License 2.0.',
      'This project is not licensed under the MIT License. This project has been licensed under the Apache License 2.0.',
      'This project is not licensed under the MIT License. It is still licensed under the Apache License 2.0.',
      'This project is not licensed under the MIT License but is instead licensed under the Apache License 2.0.',
      'This project was not relicensed under the MIT License. It remains licensed under the Apache License 2.0.',
    ]

    for (const input of cases) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('license-header')
      expect(response.results[0], input).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Likely',
      })
      expect(
        response.results.some(
          (result) =>
            result.licenseId === 'MIT' && result.confidence === 'Likely',
        ),
        input,
      ).toBe(false)
    }
  })

  it('uses project headers after embedded third-party headers', () => {
    const cases = [
      'This project includes a third-party helper licensed under the ISC License and is licensed under the MIT License.',
      'These files include a third-party helper licensed under the ISC License and are licensed under the MIT License.',
    ]

    for (const input of cases) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('license-header')
      expect(response.results[0], input).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
      expect(
        response.results.some(
          (result) =>
            result.licenseId === 'ISC' && result.confidence === 'Likely',
        ),
        input,
      ).toBe(false)
    }
  })

  it('does not use third-party current headers', () => {
    const cases = [
      'The bundled third-party helper is now licensed under the Apache License 2.0.',
      'The vendored helper remains licensed under the MIT License.',
      'The bundled helper is still licensed under the MIT License.',
      'The bundled helper was licensed under the Foo License but is now licensed under the MIT License. Our code remains proprietary.',
      'The bundled third-party library with no dependencies is licensed under the MIT License.',
      'The bundled third-party helper has since been licensed under the Apache License 2.0.',
      'The bundled third-party helper continues to be licensed under the MIT License. Our code remains proprietary.',
      'The plugin is licensed under the MIT License. This project is proprietary.',
      'The external plugin used by our team is licensed under the MIT License. This project is proprietary.',
      'The bundled extension used by our team is licensed under the MIT License. This project is proprietary.',
      'The third-party library that our project bundles is licensed under the MIT License.',
      'This software is free. The bundled helper is licensed under the MIT License.',
      'Our project is on GitHub. The vendored helper is licensed under the MIT License.',
      'This project is popular. The bundled helper is licensed under the MIT License.',
      'This project has a dependency licensed under the MIT License. Our code remains proprietary.',
      'This project has a dependency. The dependency is licensed under the MIT License. This project is proprietary.',
      'This project has a dependency. The dependency is licensed under the MIT No Attribution License. This project is proprietary.',
      'This project uses React, which is licensed under the MIT License. This project is proprietary.',
      'This project uses React, licensed under the MIT License. This project is proprietary.',
      'This project uses React. React is licensed under the MIT License. This project is proprietary.',
      'This project uses React. It is licensed under the MIT License. This project is proprietary.',
      'This project includes React, which is licensed under the MIT License. This project is proprietary.',
      'This project bundles React, which is licensed under the MIT License. This project is proprietary.',
      'This project vendors React, which is licensed under the MIT License. This project is proprietary.',
      'This project ships with React, which is licensed under the MIT License. This project is proprietary.',
      'The React package used by this project is licensed under the MIT License. This project is proprietary.',
      'This project uses a dependency licensed under the MIT License. Our code remains proprietary.',
      'The dependency used by this project for parser integration is licensed under the MIT License. This project is proprietary.',
      'The external parser component used by this project is licensed under the MIT License. This project is proprietary.',
      'The included parser is licensed under the MIT License. This project is proprietary.',
      'The bundled third-party helper is licensed under the ISC License and is licensed under the MIT License. Our code remains proprietary.',
      'The bundled font is licensed under the Foo License. The font is now licensed under the MIT License. Our code remains proprietary.',
      'The bundled asset is licensed under the Foo License. The asset is now licensed under the MIT License. Our code remains proprietary.',
      'The bundled third-party parser is licensed under the ISC License. The parser is now licensed under the MIT License.',
      'The bundled third-party tool is licensed under the ISC License. The tool is now licensed under the MIT License.',
      'This project includes a third-party helper licensed under the ISC License. It is now licensed under the Apache License 2.0.',
      'This project includes a third-party helper licensed under the ISC License. The helper is now licensed under the Apache License 2.0.',
      'The bundled third-party helper is licensed under the ISC License. Its source is licensed under the MIT License. Our code remains proprietary.',
      'The bundled third-party helper source maintained by Example for optional parser integration and compatibility testing is now licensed under the Apache License 2.0.',
      'The bundled third-party cryptography helper library that our team integrated years ago and has maintained ever since across many releases is now licensed under the Apache License 2.0.',
      'The bundled third-party helper is licensed under the MIT License. It is now licensed under the Apache License 2.0. Our code remains proprietary.',
      'The bundled third-party helper source maintained by Example for optional parser integration and compatibility testing is licensed under the MIT License. It is now licensed under the Apache License 2.0. Our code remains proprietary.',
      'The bundled third-party helper source maintained by Example for optional parser integration and compatibility testing is licensed under the MIT License. The helper source is now licensed under the Apache License 2.0. Our code remains proprietary.',
    ]

    for (const input of cases) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.message, input).toContain('Unknown')
      expect(response.results, input).toHaveLength(0)
    }
  })

  it('uses later current headers after superseded unknown headers', () => {
    const cases = [
      'This project is licensed under the Foo License, but is now licensed under the MIT License.',
      'This project is licensed under the Foo License, but the project is now licensed under the MIT License.',
      'This project is licensed under the Foo License, with older packaging notes, migration guidance, compatibility details, distribution history, contributor notes, release policy, archive information, and support caveats, but the project is now licensed under the MIT License.',
    ]

    for (const input of cases) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('license-header')
      expect(response.results[0], input).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
    }
  })

  it('does not let later headers override affirmative unknown headers', () => {
    const cases = [
      'This project is licensed under the Foo License. The project is licensed under the Apache License 2.0.',
      'This project was relicensed under the Foo License. It is licensed under the Apache License 2.0.',
      'This project has no public issues. This project is licensed under the Foo License. It is licensed under the Apache License 2.0.',
    ]

    for (const input of cases) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.message, input).toContain('Unknown')
      expect(response.results, input).toHaveLength(0)
    }
  })

  it('does not let later affirmative unknown headers override earlier named headers', () => {
    const response = rankLicenses(
      'Licensed under the MIT License. This project is licensed under the Foo License.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.message).toContain('Unknown')
    expect(response.results).toHaveLength(0)
  })

  it('keeps earlier named headers before later third-party unknown headers', () => {
    const response = rankLicenses(
      'Licensed under the MIT License. The included parser is licensed under the Foo License.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it('uses later project headers after third-party unknown headers', () => {
    const cases = [
      'The bundled third-party helper is licensed under the Foo License. The project is licensed under the Apache License 2.0.',
      'The bundled font is licensed under the Foo License. The project is licensed under the Apache License 2.0.',
      'Bundled font licensed under the Foo License. The project is licensed under the Apache License 2.0.',
      'The bundled plugin licensed under the Foo License. The project is licensed under the Apache License 2.0.',
      'The bundled extension licensed under the Foo License. The project is licensed under the Apache License 2.0.',
      'The external asset is licensed under the Foo License. The project is licensed under the Apache License 2.0.',
      'The included parser is licensed under the Foo License. The project is licensed under the Apache License 2.0.',
      'This project includes a third-party helper licensed under the Foo License. The project is licensed under the Apache License 2.0.',
      'This project uses a dependency licensed under the Foo License. The project is licensed under the Apache License 2.0.',
    ]

    for (const input of cases) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('license-header')
      expect(response.results[0], input).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Likely',
      })
    }
  })

  it('uses later affirmative headers after nor-negated unknown headers', () => {
    const cases = [
      'This project is proprietary, nor is it licensed under the Foo License, but it is licensed under the Apache License 2.0.',
      'This project is proprietary, nor is the project licensed under the Foo License, but it is licensed under the Apache License 2.0.',
      'This project is proprietary, nor has this project been licensed under the Foo License. It is licensed under the Apache License 2.0.',
      'These files are proprietary, nor are these files licensed under the Foo License. The project is licensed under the Apache License 2.0.',
      'Neither this project nor these files are licensed under the Foo License. It is licensed under the Apache License 2.0.',
      'This project is proprietary, nor will this project be licensed under the Foo License. It is licensed under the Apache License 2.0.',
    ]

    for (const header of cases) {
      const input =
        'This README has setup notes, support policy, screenshots, and unrelated project metadata. ' +
        header
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('license-header')
      expect(response.results[0], input).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Likely',
      })
    }
  })

  it('uses later affirmative headers after negated unknown headers', () => {
    const cases = [
      'This is not licensed under the Foo License but is licensed under the Apache License 2.0.',
      'This project is not now nor ever licensed under the Foo License. It is licensed under the Apache License 2.0.',
      'This project is not now or ever licensed under the Foo License. It is licensed under the Apache License 2.0.',
      'This project will not be licensed under the Foo License. It is licensed under the Apache License 2.0.',
      'This project has no dependency licensed under the Foo License. The project is licensed under the Apache License 2.0.',
      'No dependency is licensed under the Foo License. The project is licensed under the Apache License 2.0.',
      'This project uses no plugin licensed under the Foo License. The project is licensed under the Apache License 2.0.',
      'This project is not going to be licensed under the Foo License, but it is licensed under the Apache License 2.0.',
      'This project never will be licensed under the Foo License, but it is licensed under the Apache License 2.0.',
    ]

    for (const header of cases) {
      const input =
        'This README has setup notes, support policy, screenshots, and unrelated project metadata. ' +
        header
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('license-header')
      expect(response.results[0], input).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Likely',
      })
    }
  })

  it('uses later project headers after historical unknown headers', () => {
    const cases = [
      'This project was formerly also licensed under the Foo License. It is licensed under the Apache License 2.0.',
      'This project was initially licensed under the Foo License. It is now licensed under the Apache License 2.0.',
      'This project was previously distributed and licensed under the Foo License. It is now licensed under the Apache License 2.0.',
      'This project was previously released and licensed under the Foo License. It is now licensed under the Apache License 2.0.',
      'This project was previously published and licensed under the Foo License. It is now licensed under the Apache License 2.0.',
    ]

    for (const input of cases) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('license-header')
      expect(response.results[0], input).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Likely',
      })
    }
  })

  it('uses later project headers after many third-party headers', () => {
    const input =
      'The bundled third-party helper is licensed under the ISC License. '.repeat(
        256,
      ) + 'The project is licensed under the Apache License 2.0.'

    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'Apache-2.0',
      confidence: 'Likely',
    })
  })

  it('uses later affirmative headers after negated headers', () => {
    const response = rankLicenses(
      'This project is not licensed under the MIT License. The command line interface and browser build are now explicitly licensed under the Apache License 2.0',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'Apache-2.0',
      confidence: 'Likely',
    })
    expect(
      response.results.some(
        (result) =>
          result.licenseId === 'MIT' && result.confidence === 'Likely',
      ),
    ).toBe(false)
  })

  it('does not require review for explicit GNU SPDX prose headers', () => {
    const cases = [
      { text: 'Licensed under GPL-2.0-only', licenseId: 'GPL-2.0-only' },
      {
        text: 'Licensed under LGPL-3.0-or-later',
        licenseId: 'LGPL-3.0-or-later',
      },
    ]

    for (const testCase of cases) {
      const response = rankLicenses(testCase.text, licenses, {
        includeDiffs: false,
      })

      expect(response.inputType, testCase.text).toBe('license-header')
      expect(response.results[0], testCase.text).toMatchObject({
        licenseId: testCase.licenseId,
        confidence: 'Likely',
        flags: { needsManualReview: false },
      })
      expect(
        response.results.filter(
          (result) => result.licenseId === testCase.licenseId,
        ),
        testCase.licenseId,
      ).toHaveLength(1)
    }
  })

  it('maps legacy GNU IDs in prose headers to manual-review candidates', () => {
    const cases = [
      {
        text: 'Licensed under GPL-2.0',
        licenseIds: ['GPL-2.0-only', 'GPL-2.0-or-later'],
      },
      {
        text: 'Licensed under GPL-2.0+',
        licenseIds: ['GPL-2.0-or-later'],
      },
    ]

    for (const testCase of cases) {
      const response = rankLicenses(testCase.text, licenses, {
        includeDiffs: false,
      })

      expect(response.inputType, testCase.text).toBe('license-header')
      expect(response.results.map((result) => result.licenseId)).toEqual(
        testCase.licenseIds,
      )
      expect(
        response.results.every(
          (result) =>
            result.flags.isLegacyId &&
            result.flags.needsManualReview &&
            result.confidence === 'Possible' &&
            result.score.f1 === 0 &&
            result.score.precision === 0 &&
            result.score.recall === 0,
        ),
        testCase.text,
      ).toBe(true)
    }
  })

  it('marks versionless GNU notices as ambiguous', () => {
    const notices = [
      {
        familyPrefix: 'GPL-',
        text: 'This program is free software; you can redistribute it and modify it under the terms of the GNU General Public License as published by the Free Software Foundation.',
      },
      {
        familyPrefix: 'LGPL-',
        text: 'This library is free software; you can redistribute it and modify it under the terms of the GNU Lesser General Public License as published by the Free Software Foundation.',
      },
      {
        familyPrefix: 'AGPL-',
        text: 'This network service is free software; you can redistribute it and modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation.',
      },
    ]

    for (const notice of notices) {
      const response = rankLicenses(notice.text, licenses)
      const familyResults = response.results.filter((result) =>
        result.licenseId.startsWith(notice.familyPrefix),
      )
      const gnuResults = response.results.filter((result) =>
        /^(?:AGPL|GPL|LGPL)-/.test(result.licenseId),
      )

      expect(response.inputType, notice.familyPrefix).toBe('license-header')
      expect(familyResults.length, notice.familyPrefix).toBeGreaterThan(0)
      expect(
        familyResults.every(
          (result) =>
            result.flags.needsManualReview && result.confidence === 'Possible',
        ),
        notice.familyPrefix,
      ).toBe(true)
      expect(gnuResults, notice.familyPrefix).toHaveLength(familyResults.length)
    }
  })

  it('handles common GNU version-or-later notices', () => {
    const response = rankLicenses(
      'This program is free software; you can redistribute it and/or modify it under the terms of the GNU General Public License version 2 or later.',
      licenses,
    )
    expect(response.results[0]?.licenseId).toBe('GPL-2.0-or-later')
    expect(response.results[0]?.flags.needsManualReview).toBe(false)
    expectNoLicensePrefixes(response, ['GPL-3.', 'LGPL-', 'AGPL-'])
    expect(
      response.results.some(
        (result) =>
          result.licenseId === 'GPL-2.0-only' &&
          !result.flags.needsManualReview,
      ),
    ).toBe(false)
  })

  const gnuFullBodyNoticeCases = [
    { id: 'GPL-2.0', name: 'GNU General Public License', version: '2' },
    { id: 'GPL-3.0', name: 'GNU General Public License', version: '3' },
    {
      id: 'LGPL-2.1',
      name: 'GNU Lesser General Public License',
      version: '2.1',
    },
    { id: 'LGPL-3.0', name: 'GNU Lesser General Public License', version: '3' },
    { id: 'AGPL-3.0', name: 'GNU Affero General Public License', version: '3' },
  ]

  it.each(gnuFullBodyNoticeCases)(
    'keeps $id or-later notices consistent with their canonical body',
    ({ id, name, version }) => {
      const heading = `${name} version ${version} or later`
      for (const notice of [
        heading,
        `This project is licensed under the ${heading}.`,
      ]) {
        const response = rankLicenses(
          `${notice}\n\n${requiredLicenseText(`${id}-only`)}`,
          licenses,
          { includeDiffs: false },
        )

        expect(response.message, notice).not.toContain('conflicts')
        expect(response.results[0], notice).toMatchObject({
          licenseId: `${id}-or-later`,
          scoreIsSynthetic: false,
          flags: { needsManualReview: false },
        })
        expect(
          response.results.some(
            (result) =>
              result.licenseId === `${id}-only` &&
              !result.flags.needsManualReview,
          ),
          notice,
        ).toBe(false)
      }
    },
  )

  it.each(gnuFullBodyNoticeCases)(
    'preserves explicit $id only evidence alongside its canonical body',
    ({ id, name, version }) => {
      const body = requiredLicenseText(`${id}-only`)
      const response = rankLicenses(
        `This project is licensed under the ${name} version ${version} only.\n\n${body}`,
        licenses,
        { includeDiffs: false },
      )

      expect(response.message).not.toContain('conflicts')
      expect(response.results[0]).toMatchObject({
        licenseId: `${id}-only`,
        scoreIsSynthetic: false,
        flags: { needsManualReview: false },
      })
      expect(response.results[0].confidence).not.toBe('Possible')
      expect(
        response.results.some(
          (result) =>
            result.licenseId === `${id}-or-later` &&
            !result.flags.needsManualReview,
        ),
      ).toBe(false)

      const ambiguous = rankLicenses(body, licenses, { includeDiffs: false })
      const familyResults = ambiguous.results.filter((result) =>
        result.licenseId.startsWith(id + '-'),
      )
      expect(familyResults).toHaveLength(2)
      expect(
        familyResults.every(
          (result) =>
            result.confidence === 'Possible' && result.flags.needsManualReview,
        ),
      ).toBe(true)
    },
  )

  it.each(gnuFullBodyNoticeCases)(
    'uses explicit $id grants after a complete canonical body',
    ({ id, name, version }) => {
      const body = requiredLicenseText(`${id}-only`)
      for (const kind of ['only', 'or-later']) {
        const title = `${name} version ${version} ${kind.replace('-', ' ')}`
        for (const notice of [
          title,
          `This project is licensed under the ${title}.`,
          `License: ${id}-${kind}`,
        ]) {
          const response = rankLicenses(`${body}\n\n${notice}`, licenses, {
            includeDiffs: false,
          })

          expect(response.message, notice).not.toContain('conflicts')
          expect(response.results[0], notice).toMatchObject({
            licenseId: `${id}-${kind}`,
            scoreIsSynthetic: false,
            flags: { needsManualReview: false },
          })
          expect(response.results[0].confidence, notice).not.toBe('Possible')
        }
      }
    },
  )

  it.each(gnuFullBodyNoticeCases)(
    'retains opposing $id grants on both sides of a canonical body',
    ({ id, name, version }) => {
      const body = requiredLicenseText(`${id}-only`)
      for (const kind of ['only', 'or-later']) {
        const opposite = kind === 'only' ? 'or-later' : 'only'
        for (const prefix of [
          `${name} version ${version} ${kind.replace('-', ' ')}`,
          `This project is licensed under ${id}-${kind}.`,
          `License: ${id}-${kind}`,
          `SPDX-License-Identifier: ${id}-${kind}`,
        ]) {
          const input = `${prefix}\n\n${body}\n\nThis project is licensed under ${id}-${opposite}.`
          const response = rankLicenses(input, licenses, {
            includeDiffs: false,
          })

          expect(response.message, prefix).toContain('conflict')
          expect(
            response.results.every(
              (result) =>
                result.confidence === 'Possible' &&
                result.flags.needsManualReview,
            ),
            prefix,
          ).toBe(true)
        }
      }
    },
  )

  it.each(gnuFullBodyNoticeCases)(
    'keeps project $id denials outside canonical text authoritative',
    ({ id, name, version }) => {
      const body = requiredLicenseText(`${id}-only`)
      for (const kind of ['only', 'or-later']) {
        const grant = `This project is licensed under ${id}-${kind}.`
        for (const deniedName of [
          `${id}-${kind}`,
          `${name} version ${version}`,
        ]) {
          const denial = `This project is not licensed under ${deniedName}.`
          for (const parts of [
            [grant, body, denial],
            [denial, body, grant],
          ]) {
            const response = rankLicenses(parts.join('\n\n'), licenses, {
              includeDiffs: false,
            })

            expect(response.results, parts[0]).toHaveLength(0)
            expect(response.message, parts[0]).toContain('conflict')
          }
        }
      }
    },
  )

  it.each(
    gnuFullBodyNoticeCases.flatMap((entry) =>
      ['only', 'or-later'].map((kind) => ({ ...entry, kind })),
    ),
  )(
    'collects opposing $id grants in one sentence starting with $kind',
    ({ id, name, version, kind }) => {
      const opposite = kind === 'only' ? 'or-later' : 'only'
      const body = requiredLicenseText(`${id}-only`)
      for (const [first, second] of [
        [`${id}-${kind}`, `${id}-${opposite}`],
        [
          `${name} version ${version} ${kind.replace('-', ' ')}`,
          `${name} version ${version} ${opposite.replace('-', ' ')}`,
        ],
      ]) {
        const notice =
          `This project is licensed under ${first}, but ` +
          `this project is licensed under ${second}.`
        for (const input of [`${notice}\n\n${body}`, `${body}\n\n${notice}`]) {
          const response = rankLicenses(input, licenses, {
            includeDiffs: false,
          })
          expect(response.message, notice).toContain('conflict')
          expect(response.results.length, notice).toBeGreaterThan(0)
          expect(
            response.results.every(
              (result) =>
                result.confidence === 'Possible' &&
                result.flags.needsManualReview,
            ),
            notice,
          ).toBe(true)
        }
      }
    },
  )

  it.each(gnuFullBodyNoticeCases)(
    'keeps distinct same-sentence $id grant subjects and qualifiers',
    ({ id }) => {
      const body = requiredLicenseText(`${id}-only`)
      for (const continuation of [
        `this project is licensed under ${id}-only`,
        `the bundled library is licensed under ${id}-or-later`,
        `this project is not licensed under ${id}-or-later`,
      ]) {
        const input =
          `This project is licensed under ${id}-only, but ${continuation}.` +
          `\n\n${body}`
        const response = rankLicenses(input, licenses, {
          includeDiffs: false,
        })
        expect(response.message, continuation).not.toContain('conflict')
        expect(response.results[0], continuation).toMatchObject({
          licenseId: `${id}-only`,
          flags: { needsManualReview: false },
        })
      }
    },
  )

  it.each(gnuFullBodyNoticeCases)(
    'does not treat scoped-away $id notices as opposing project grants',
    ({ id, name, version }) => {
      const body = requiredLicenseText(`${id}-only`)
      const grant = `This project is licensed under ${id}-only.`
      for (const notice of [
        `The bundled library is licensed under ${id}-or-later.`,
        `The bundled library is not licensed under ${id}-only.`,
        `This project is not licensed under ${id}-or-later.`,
        `Previously this project was licensed under ${id}-or-later.`,
        `Documentation is licensed under the ${name} version ${version} or later.`,
      ]) {
        const response = rankLicenses(
          [grant, body, notice].join('\n\n'),
          licenses,
          { includeDiffs: false },
        )

        expect(response.message, notice).not.toContain('conflicts')
        expect(response.results[0], notice).toMatchObject({
          licenseId: `${id}-only`,
          flags: { needsManualReview: false },
        })
      }
    },
  )

  it.each(gnuFullBodyNoticeCases)(
    'collects both $id grants under a shared licensing predicate',
    ({ id }) => {
      for (const kinds of [
        ['only', 'or-later'],
        ['or-later', 'only'],
      ]) {
        const response = rankLicenses(
          `This project is licensed under ${id}-${kinds[0]} and ${id}-${kinds[1]}.\n\n${requiredLicenseText(`${id}-only`)}`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.message).toContain('conflict')
        expect(response.results).toHaveLength(2)
        expect(
          response.results.every(
            (result) =>
              result.confidence === 'Possible' &&
              result.flags.needsManualReview,
          ),
        ).toBe(true)
      }
    },
  )

  it.each([
    'GPL-2.0+',
    'GNU General Public License version 2+',
    'GPL-2.0-or-later license',
  ])('collects a qualified shared GNU reference: %s', (reference) => {
    const response = rankLicenses(
      `This project is licensed under the GPL-2.0-only license and ${reference}.\n\n${requiredLicenseText('GPL-2.0-only')}`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.message).toContain('conflict')
    expect(response.results).toHaveLength(2)
    expect(
      response.results.every((result) => result.flags.needsManualReview),
    ).toBe(true)
  })

  it.each([' and ', ', ', ', and '])(
    'collects full GNU reference lists separated by %s',
    (separator) => {
      const notice =
        'This project is licensed under the GNU General Public License, version 2 only' +
        separator +
        'the GNU General Public License, version 2 or later.'
      const response = rankLicenses(
        `${notice}\n\n${requiredLicenseText('GPL-2.0-only')}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.message).toContain('conflict')
      expect(response.results).toHaveLength(2)
      expect(
        response.results.every((result) => result.flags.needsManualReview),
      ).toBe(true)
    },
  )

  it.each([
    'GPL-2.0-only\nand GPL-2.0-or-later',
    'GPL-2.0-only and\nGPL-2.0-or-later',
    'GPL-2.0-only,\nGPL-2.0-or-later',
    'GPL-2.0-only\nand the GNU General Public\nLicense version 2 or later',
    'GPL-2.0-only\nand the GNU General\nPublic\nLicense version 2 or later',
    'the GNU General Public License,\nversion 2 only and the GNU General Public License,\nversion 2 or later',
  ])('collects line-wrapped shared GNU grants: %s', (references) => {
    for (const newline of ['\n', '\r\n']) {
      const input =
        `This project is licensed under ${references}.\n\n${requiredLicenseText('GPL-2.0-only')}`.replace(
          /\n/g,
          newline,
        )
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(response.message).toContain('conflict')
      expect(response.results).toHaveLength(2)
      expect(
        response.results.every((result) => result.flags.needsManualReview),
      ).toBe(true)
    }
  })

  it.each(['and', 'or', 'nor'])(
    'keeps negation over a line-wrapped shared GNU grant list: %s',
    (connector) => {
      const response = rankLicenses(
        'This project is licensed under GPL-3.0-or-later.\n\n' +
          requiredLicenseText('GPL-3.0-only') +
          `\n\nThis project is not licensed under MIT\n${connector} GPL-3.0-or-later.`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('denial')
    },
  )

  it('keeps wrapped GNU alternatives equivalent to a single-line list', () => {
    const input =
      'This project is licensed under GPL-3.0-only or GPL-3.0-or-later.\n\n' +
      requiredLicenseText('GPL-3.0-only')
    const options = { includeDiffs: false }
    expect(
      structuredClone(
        rankLicenses(input.replace(' or GPL', '\nor GPL'), licenses, options),
      ),
    ).toEqual(structuredClone(rankLicenses(input, licenses, options)))
  })

  it('keeps an independent license label out of a preceding wrapped denial', () => {
    const input =
      'This project is licensed under GPL-3.0-only.\n\n' +
      requiredLicenseText('GPL-3.0-only') +
      '\n\nThis project is not licensed under MIT\nLicense: GPL-3.0-or-later.'
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.message).toContain('conflict')
    expect(response.results).toHaveLength(2)
    expect(
      response.results.every((result) => result.flags.needsManualReview),
    ).toBe(true)
  })

  it('keeps a separate bare GNU declaration out of a preceding denial', () => {
    const response = rankLicenses(
      'This project is licensed under GPL-3.0-only.\n\n' +
        requiredLicenseText('GPL-3.0-only') +
        '\n\nThis project is not licensed under MIT\nGPL-3.0-or-later.',
      licenses,
      { includeDiffs: false },
    )
    expect(response.message).toContain('conflict')
    expect(response.results).toHaveLength(2)
    expect(
      response.results.every((result) => result.flags.needsManualReview),
    ).toBe(true)
  })

  it('keeps independent GNU project predicates after third-party lines', () => {
    const response = rankLicenses(
      'The bundled library is licensed under GPL-3.0-only\n' +
        'This project is licensed under GPL-3.0-or-later.\n\n' +
        requiredLicenseText('GPL-3.0-only'),
      licenses,
      { includeDiffs: false },
    )
    expect(response.message).not.toContain('conflict')
    expect(response.results[0]).toMatchObject({
      licenseId: 'GPL-3.0-or-later',
      flags: { needsManualReview: false },
    })
  })

  it.each([
    'The bundled library is licensed under GPL-3.0-only\nand GPL-3.0-or-later.',
    'Previously this project was licensed under GPL-3.0-only\nand GPL-3.0-or-later.',
    'This project is not licensed under MIT\nand GPL-3.0-or-later.',
    'The bundled library is licensed under GPL-3.0-only and GPL-3.0-or-later.',
    'Previously this project was licensed under GPL-3.0-only and GPL-3.0-or-later.',
    'This project is not licensed under MIT and GPL-3.0-or-later.',
    'This project is licensed under GPL-3.0-only and GPL-3.0-only.',
    'This project is licensed under GPL-3.0-only and GPL-3.0-or-later is mentioned in the documentation.',
  ])('preserves shared GNU grant scope: %s', (notice) => {
    const response = rankLicenses(
      `This project is licensed under GPL-3.0-only.\n\n${requiredLicenseText('GPL-3.0-only')}\n\n${notice}`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.message).not.toContain('conflict')
    expect(response.results[0]).toMatchObject({
      licenseId: 'GPL-3.0-only',
      flags: { needsManualReview: false },
    })
  })

  it.each([' and ', '\nand '])(
    'keeps long shared GNU grant lists responsive and complete: %s',
    (separator) => {
      const notice =
        'This project is licensed under ' +
        Array.from({ length: 75 }, () => 'GPL-2.0-only').join(separator) +
        ' and GPL-2.0-or-later.'
      expect(notice.length).toBeGreaterThan(1_024)
      const started = performance.now()
      const response = rankLicenses(
        `${notice}\n\n${requiredLicenseText('GPL-2.0-only')}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.message).toContain('conflict')
      expect(response.results).toHaveLength(2)
      expect(
        response.results.every((result) => result.flags.needsManualReview),
      ).toBe(true)
      expect(performance.now() - started).toBeLessThan(1_500)
    },
  )

  it.each([', ', ' and ', ', but '])(
    'collects project GNU grants separated by %s',
    (separator) => {
      const response = rankLicenses(
        'This project is licensed under GPL-2.0-only' +
          separator +
          'this project is licensed under GPL-2.0-or-later.\n\n' +
          requiredLicenseText('GPL-2.0-only'),
        licenses,
        { includeDiffs: false },
      )
      expect(response.message).toContain('conflict')
      expect(response.results).toHaveLength(2)
      expect(
        response.results.every((result) => result.flags.needsManualReview),
      ).toBe(true)
    },
  )

  it.each([
    'This project is not licensed under MIT and GPL-3.0-or-later.',
    'This project is not licensed under MIT, GPL-3.0-or-later.',
    'Previously this project was licensed under GPL-3.0-or-later.',
    'Previously, this project was licensed under GPL-3.0-or-later.',
  ])('preserves the scope of a GNU clause qualifier: %s', (notice) => {
    const response = rankLicenses(
      `This project is licensed under GPL-3.0-only.\n\n${requiredLicenseText('GPL-3.0-only')}\n\n${notice}`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.message, notice).not.toContain('conflict')
    expect(response.results[0], notice).toMatchObject({
      licenseId: 'GPL-3.0-only',
      flags: { needsManualReview: false },
    })
  })

  it('keeps commas inside full GNU names attached to their versions', () => {
    const notice =
      'This project is licensed under the GNU General Public License, version 2 only, but ' +
      'this project is licensed under the GNU General Public License, version 2 or later.'
    const response = rankLicenses(
      `${notice}\n\n${requiredLicenseText('GPL-2.0-only')}`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.message).toContain('conflict')
    expect(response.results).toHaveLength(2)
    expect(
      response.results.every((result) => result.flags.needsManualReview),
    ).toBe(true)
  })

  it.each([
    'This project is licensed under GPL-2.0-only, but this project is not licensed under the GNU General Public License.',
    'This project is licensed under GPL-2.0-only, but this project is licensed under GPL-2.0-or-later, and this project is not licensed under GPL-2.0-only.',
  ])('retains same-sentence GNU project denials: %s', (notice) => {
    const response = rankLicenses(
      `${notice}\n\n${requiredLicenseText('GPL-2.0-only')}`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.message).toContain('conflict')
    expect(response.results).toHaveLength(0)
  })

  it('keeps repeated same-sentence GNU grants responsive', () => {
    const notice = Array.from(
      { length: 50 },
      () => 'This project is licensed under GPL-2.0-only',
    ).join(', but ')
    const start = performance.now()
    const response = rankLicenses(
      `${notice}.\n\n${requiredLicenseText('GPL-2.0-only')}`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results[0]).toMatchObject({
      licenseId: 'GPL-2.0-only',
      flags: { needsManualReview: false },
    })
    expect(performance.now() - start).toBeLessThan(1_500)
  })

  it('bounds comma-heavy prose before a GNU project grant', () => {
    const notice =
      'Ordinary note, '.repeat(2_000) +
      'this project is licensed under GPL-2.0-only.'
    const start = performance.now()
    const response = rankLicenses(
      `${notice}\n\n${requiredLicenseText('GPL-2.0-only')}`,
      licenses,
      { includeDiffs: false },
    )
    // The grant resolves the variant, not the contents of the long preamble.
    expect(response.results[0]).toMatchObject({
      licenseId: 'GPL-2.0-only',
      flags: { needsManualReview: true },
    })
    expect(response.results[0]?.explanation).not.toContain('only/or-later')
    expect(performance.now() - start).toBeLessThan(1_500)
  })

  it.each(gnuFullBodyNoticeCases)(
    'applies explicit versionless $name denials to its own family',
    ({ id, name }) => {
      const response = rankLicenses(
        `This project is licensed under ${id}-only, but this project is not licensed under the ${name}.\n\n${requiredLicenseText(`${id}-only`)}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.message).toContain('conflict')
      expect(response.results).toHaveLength(0)
    },
  )

  it.each([
    'The bundled library is not licensed under the GNU General Public License.',
    'Previously this project was not licensed under the GNU General Public License.',
    'Previously, this project was not licensed under the GNU General Public License.',
    'This project is not licensed under the GNU Lesser General Public License.',
    'This project is not licensed under the GNU General Public License version 3.',
  ])(
    'keeps a GNU denial scoped to its subject, time, and family: %s',
    (notice) => {
      const response = rankLicenses(
        `This project is licensed under GPL-2.0-only.\n\n${requiredLicenseText('GPL-2.0-only')}\n\n${notice}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.message).not.toContain('conflict')
      expect(response.results[0]).toMatchObject({
        licenseId: 'GPL-2.0-only',
        flags: { needsManualReview: false },
      })
    },
  )

  it.each(['GPL-3.0', 'LGPL-3.0'])(
    'uses explicit %s grants around a body with filled copyright fields',
    (id) => {
      const body = requiredLicenseText(`${id}-only`)
        .replaceAll('<year>', '2026')
        .replaceAll('<name of author>', 'Example Corporation')
      for (const kind of ['only', 'or-later']) {
        const grant = `This project is licensed under ${id}-${kind}.`
        const response = rankLicenses(`${body}\n\n${grant}`, licenses, {
          includeDiffs: false,
        })
        expect(response.results[0]).toMatchObject({
          licenseId: `${id}-${kind}`,
          scoreIsSynthetic: false,
          flags: { needsManualReview: false },
        })
        const opposite = kind === 'only' ? 'or-later' : 'only'
        const conflict = rankLicenses(
          `This project is licensed under ${id}-${opposite}.\n\n${body}\n\n${grant}`,
          licenses,
          { includeDiffs: false },
        )
        expect(conflict.message).toContain('conflict')
        expect(conflict.results).toHaveLength(2)
        expect(
          conflict.results.every((result) => result.flags.needsManualReview),
        ).toBe(true)
      }
    },
  )

  it.each(['GPL-3.0-only', 'GPL-3.0-or-later'])(
    'does not accept embedded GPL terms as evidence for a %s label',
    (id) => {
      const body = requiredLicenseText('LGPL-3.0-only')
      for (const content of [
        body,
        body.replace(/\s+/g, ' '),
        body.replaceAll('<year>', '2026'),
        `Project information follows.\n\n${body}`,
        `${body}\n\nProject information is available in a separate file.`,
      ]) {
        const response = rankLicenses(
          `License: ${id}\n\n${content}`,
          licenses,
          {
            includeDiffs: false,
          },
        )
        expect(response.message).toContain('conflict')
        expect(response.results).toHaveLength(0)
      }
    },
  )

  it('keeps a bundled LGPL body separate from the project GPL label', () => {
    const input =
      `License: GPL-3.0-only\n\nThird-party notices:\n\n` +
      requiredLicenseText('LGPL-3.0-only')
    const response = rankLicenses(input, licenses, { includeDiffs: false })
    expect(response.message).not.toContain('conflict')
    expect(response.results[0]).toMatchObject({
      licenseId: 'GPL-3.0-only',
      confidence: 'Likely',
      flags: { needsManualReview: false },
    })
  })

  it('preserves an independent declared GPL body beside LGPL text', () => {
    const response = rankLicenses(
      `License: GPL-3.0-only\n\n${requiredLicenseText('GPL-3.0-only')}\n\n${requiredLicenseText('LGPL-3.0-only')}`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.message).not.toContain('conflict')
    expect(response.results[0]).toMatchObject({
      licenseId: 'GPL-3.0-only',
      confidence: 'Likely',
      flags: { needsManualReview: false },
    })
  })

  it('keeps GNU body disambiguation local to its family and version', () => {
    for (const [id, denial] of [
      ['MIT', 'GPL-2.0-only'],
      ['GPL-2.0-only', 'GPL-3.0-only'],
      ['GPL-3.0-only', 'LGPL-3.0-only'],
    ]) {
      const response = rankLicenses(
        `${requiredLicenseText(id)}\n\nThis project is not licensed under ${denial}.`,
        licenses,
        { includeDiffs: false },
      )

      expect(response.message, id).not.toContain('conflicts')
      expect(
        response.results.some((result) => result.licenseId === id),
        id,
      ).toBe(true)
    }
  })

  it('does not infer a GNU grant from a denial outside its canonical body', () => {
    const body = requiredLicenseText('GPL-2.0-only')
    for (const input of [
      `${body}\n\nThis project is not licensed under GPL-2.0-only.`,
      `This project is not licensed under GPL-2.0-only.\n\n${body}`,
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('conflict')
    }
  })

  it('keeps scoped GNU sections from supplying a project qualifier', () => {
    const body = requiredLicenseText('GPL-2.0-only')
    for (const section of ['Third-party notices:', 'Documentation license:']) {
      const response = rankLicenses(
        `${body}\n\n${section}\nGPL-2.0-only`,
        licenses,
        { includeDiffs: false },
      )
      expect(
        response.results.every((result) => result.flags.needsManualReview),
        section,
      ).toBe(true)

      const restored = rankLicenses(
        `${section}\nGPL-2.0-only\n\nThis project is licensed under GPL-2.0-or-later.\n\n${body}`,
        licenses,
        { includeDiffs: false },
      )
      expect(restored.results[0], section).toMatchObject({
        licenseId: 'GPL-2.0-or-later',
        flags: { needsManualReview: false },
      })
    }
  })

  it('does not let GNU grant conflicts bypass external restrictions', () => {
    const body = requiredLicenseText('GPL-2.0-only')
    const grants = [
      'This project is licensed under GPL-2.0-only.',
      body,
      'This project is licensed under GPL-2.0-or-later.',
    ]
    for (const parts of [
      ['No redistribution.', ...grants],
      [...grants, 'No redistribution.'],
      ['This project is not licensed under GPL-2.0-only.', ...grants],
      [...grants, 'This project is not licensed under GPL-2.0-only.'],
    ]) {
      const response = rankLicenses(parts.join('\n\n'), licenses, {
        includeDiffs: false,
      })
      expect(response.results, parts[0]).toHaveLength(0)
      expect(response.message).toContain('conflict')
    }
  })

  it.each([
    'SPDX-License-Identifier:',
    'SPDX-License-Identifier: ???',
    'SPDX-License-Identifier: MIT AND BSD-3-Clause',
  ])('preserves conflicting GNU grants through %s', (marker) => {
    const body = requiredLicenseText('GPL-2.0-only')
    const response = rankLicenses(
      [
        marker,
        'This project is licensed under GPL-2.0-only.',
        body,
        'This project is licensed under GPL-2.0-or-later.',
      ].join('\n\n'),
      licenses,
      { includeDiffs: false },
    )
    expect(response.results.length).toBeGreaterThan(0)
    expect(
      response.results.every(
        (result) =>
          result.confidence === 'Possible' && result.flags.needsManualReview,
      ),
    ).toBe(true)
  })

  it.each(['SPDX-License-Identifier:', 'SPDX-License-Identifier: ???'])(
    'preserves explicit GNU suffix grants and denials through %s',
    (marker) => {
      const body = requiredLicenseText('GPL-2.0-only')
      const grant = 'This project is licensed under GPL-2.0-only.'
      const response = rankLicenses(
        [marker, body, grant].join('\n\n'),
        licenses,
        {
          includeDiffs: false,
        },
      )
      expect(response.results[0]).toMatchObject({
        licenseId: 'GPL-2.0-only',
        flags: { needsManualReview: false },
      })
      const denied = rankLicenses(
        [
          marker,
          grant,
          body,
          'This project is not licensed under GPL-2.0-only.',
        ].join('\n\n'),
        licenses,
        { includeDiffs: false },
      )
      expect(denied.results).toHaveLength(0)
    },
  )

  it('handles wrapped GNU version-or-later notices', () => {
    const response = rankLicenses(
      'This program is free software; you can redistribute it and/or modify it under the terms of the GNU\nGeneral Public License version 2 or later.',
      licenses,
    )
    expect(response.results[0]?.licenseId).toBe('GPL-2.0-or-later')
    expect(response.results[0]?.flags.needsManualReview).toBe(false)
    expectNoLicensePrefixes(response, ['GPL-3.', 'LGPL-', 'AGPL-'])
  })

  it('keeps GNU version-or-later notices on the requested version', () => {
    const response = rankLicenses(
      'This program is free software; you can redistribute it and/or modify it under the terms of the GNU General Public License version 3 or later.',
      licenses,
    )
    expect(response.results[0]?.licenseId).toBe('GPL-3.0-or-later')
    expect(response.results[0]?.flags.needsManualReview).toBe(false)
    expectNoLicensePrefixes(response, ['GPL-2.', 'LGPL-', 'AGPL-'])
    expect(
      response.results.some(
        (result) =>
          result.licenseId === 'GPL-2.0-or-later' &&
          !result.flags.needsManualReview,
      ),
    ).toBe(false)
  })

  it('handles common GNU version-only notices', () => {
    const response = rankLicenses(
      'This program is free software; you can redistribute it and/or modify it under the terms of the GNU General Public License version 2 only.',
      licenses,
    )
    expect(response.results[0]?.licenseId).toBe('GPL-2.0-only')
    expect(response.results[0]?.flags.needsManualReview).toBe(false)
    expectNoLicensePrefixes(response, ['GPL-3.', 'LGPL-', 'AGPL-'])
    expect(
      response.results.some(
        (result) =>
          result.licenseId === 'GPL-2.0-or-later' &&
          !result.flags.needsManualReview,
      ),
    ).toBe(false)
  })

  it('keeps standard GNU version-or-later notices on the requested version', () => {
    const response = rankLicenses(
      'This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation; either version 3 of the License, or (at your option) any later version.',
      licenses,
    )
    expect(response.results[0]?.licenseId).toBe('GPL-3.0-or-later')
    expect(response.results[0]?.flags.needsManualReview).toBe(false)
    expectNoLicensePrefixes(response, ['GPL-2.', 'LGPL-', 'AGPL-'])
    expect(
      response.results.some(
        (result) =>
          result.licenseId === 'GPL-2.0-or-later' &&
          !result.flags.needsManualReview,
      ),
    ).toBe(false)
  })

  it('parses GNU SPDX suffixes after long license names', () => {
    const cases = [
      {
        text: 'Licensed under the GNU General Public License - 2.0-or-later',
        expected: 'GPL-2.0-or-later',
      },
      {
        text: 'Licensed under the GNU Lesser General Public License - 3.0-only',
        expected: 'LGPL-3.0-only',
      },
    ]

    for (const testCase of cases) {
      const response = rankLicenses(testCase.text, licenses)
      expect(response.inputType, testCase.expected).toBe('license-header')
      expect(response.results[0], testCase.expected).toMatchObject({
        licenseId: testCase.expected,
        flags: { needsManualReview: false },
      })
    }
  })

  it('keeps LGPL minor-version notices on the requested family and version', () => {
    const response = rankLicenses(
      'This library is free software; you can redistribute it and/or modify it under the terms of the GNU Lesser General Public License version 2.1 or later.',
      licenses,
    )
    expect(response.results[0]?.licenseId).toBe('LGPL-2.1-or-later')
    expect(response.results[0]?.flags.needsManualReview).toBe(false)
    expectNoLicensePrefixes(response, ['LGPL-3.', 'GPL-', 'AGPL-'])
    expect(
      response.results.some(
        (result) =>
          result.licenseId.startsWith('GPL-') &&
          !result.flags.needsManualReview,
      ),
    ).toBe(false)
  })

  it('does not treat empty SPDX tags as SPDX expressions', () => {
    for (const input of [
      'SPDX-License-Identifier:',
      'SPDX-License-Identifier:\nMIT',
      'SPDX-License-Identifier: # MIT',
      'SPDX-License-Identifier: // MIT',
      'SPDX-License-Identifier: ; MIT',
      '/* SPDX-License-Identifier: */',
      'SPDX-License-Identifier: AND',
      'SPDX-License-Identifier: OR',
      'SPDX-License-Identifier: WITH',
      'SPDX-License-Identifier: (AND OR)',
      'SPDX-License-Identifier: <MIT>',
      'SPDX-License-Identifier: [MIT]',
      'SPDX-License-Identifier: {MIT}',
      'SPDX-License-Identifier: Copyright:',
      'SPDX-License-Identifier: DocumentRef-example:MIT',
      'SPDX-License-Identifier: MIT)',
      'SPDX-License-Identifier: (MIT',
      'SPDX-License-Identifier: (MIT OR)',
      'SPDX-License-Identifier: (OR MIT)',
      'SPDX-License-Identifier: MIT AND',
      'SPDX-License-Identifier: MIT Apache-2.0',
    ]) {
      const response = rankLicenses(input, licenses)

      expect(response.inputType, input).toBe('unknown')
      expect(response.spdxExpression, input).toBeUndefined()
      expect(response.results, input).toHaveLength(0)
    }
  })

  it('does not rank unknown SPDX identifiers as text matches', () => {
    expect(
      rankLicenses('SPDX-License-Identifier: Not-A-License', licenses),
    ).toMatchObject({
      inputType: 'spdx-expression',
      spdxExpression: 'Not-A-License',
      results: [],
      message:
        'Unknown: compound SPDX expressions, WITH exceptions, and unknown SPDX IDs need a future parser.',
    })
  })

  it('treats lowercase SPDX compound operators like uppercase operators', () => {
    expect(rankLicenses('MIT or Apache-2.0', licenses)).toMatchObject({
      inputType: 'spdx-expression',
      spdxExpression: 'MIT or Apache-2.0',
      results: [],
    })
  })

  it('does not mark modern GNU IDs as legacy results', () => {
    const response = rankLicenses(byId.get('GPL-3.0-only') || '', licenses, {
      includeDiffs: false,
    })
    expect(
      response.results.find((result) => result.licenseId === 'GPL-3.0-only')
        ?.flags.isLegacyId,
    ).toBe(false)
  })

  it('does not return Exact for conflicting repeated SPDX lines', () => {
    expect(
      rankLicenses(
        'SPDX-License-Identifier: MIT\nSPDX-License-Identifier: Apache-2.0',
        licenses,
      ),
    ).toMatchObject({
      inputType: 'spdx-expression',
      results: [],
    })
  })

  it('does not return Exact when SPDX identifiers conflict with full bodies', () => {
    for (const prefix of [
      'SPDX-License-Identifier: MIT',
      '- SPDX-License-Identifier: MIT',
    ]) {
      const response = rankLicenses(
        prefix + String.fromCharCode(10, 10) + (byId.get('Apache-2.0') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, prefix).toBe('mixed-license-text')
      expect(response.spdxExpression, prefix).toBe('MIT')
      expect(response.message, prefix).toContain('conflicts')
      expect(response.results[0], prefix).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Exact',
      })
      expect(
        response.results.some(
          (result) =>
            result.licenseId === 'MIT' && result.confidence === 'Exact',
        ),
      ).toBe(false)
    }
  })

  it('deduplicates conflicting SPDX body header matches across segments', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10, 10) +
        'This file is licensed under the Apache License 2.0.' +
        String.fromCharCode(10) +
        'Really, it is the Apache License 2.0.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('MIT')
    expect(response.message).toContain('conflicts')
    expect(
      response.results.filter((result) => result.licenseId === 'Apache-2.0'),
    ).toHaveLength(1)
  })

  it('keeps stronger conflicting SPDX body header matches when deduplicating', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10, 10) +
        'Licensed under GPL-2.0.' +
        String.fromCharCode(10) +
        'Licensed under GPL-2.0-only.',
      licenses,
      { includeDiffs: false },
    )
    const gplOnly = response.results.find(
      (result) => result.licenseId === 'GPL-2.0-only',
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).toContain('conflicts')
    expect(gplOnly).toMatchObject({
      confidence: 'Likely',
      flags: { needsManualReview: false },
      score: { f1: 1 },
    })
    expect(
      response.results.filter((result) => result.licenseId === 'GPL-2.0-only'),
    ).toHaveLength(1)
  })

  it('keeps SPDX identifiers ahead of third-party full-body notices', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10, 10) +
        'Third-party notices' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('spdx-expression')
    expect(response.spdxExpression).toBe('MIT')
    expect(response.message).toContain('SPDX license identifier detected')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })

  it('keeps SPDX identifiers with project bodies ahead of third-party full-body notices', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || '') +
        String.fromCharCode(10, 10) +
        'Third-party notices' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('spdx-expression')
    expect(response.spdxExpression).toBe('MIT')
    expect(response.message).toContain('SPDX license identifier detected')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })

  it.each([
    { kind: 'plain', header: '' },
    { kind: 'SPDX', header: 'SPDX-License-Identifier: MIT' },
    { kind: 'label', header: 'License: MIT' },
    { kind: 'bare', header: 'MIT' },
    { kind: 'compound label', header: 'License: MIT OR ISC' },
    { kind: 'compound SPDX', header: 'SPDX-License-Identifier: MIT OR ISC' },
    { kind: 'malformed', header: 'SPDX-License-Identifier: MIT Apache-2.0' },
  ])(
    'keeps independent project restrictions across third-party splits: $kind',
    ({ header }) => {
      const mit = requiredLicenseText('MIT')
      const thirdParty = 'Third-party notices:\n\n' + mit
      const currentGrant = 'This project is licensed under MIT.'
      for (const tail of [
        'Commercial use requires permission.\nNotice retention.',
        'Commercial use requires permission; Notice retention.',
        'No redistribution.\nRestrictions apply.',
        'Commercial use\nrequires prior\nwritten consent.',
      ]) {
        const project = mit + '\n\n' + tail
        for (const body of [
          [project, thirdParty].join('\n\n'),
          [thirdParty, currentGrant, project].join('\n\n'),
          [project, thirdParty, currentGrant].join('\n\n'),
        ]) {
          const input = (header ? header + '\n\n' : '') + body
          expect(
            rankLicenses(input, licenses, { includeDiffs: false }).results,
            input,
          ).toHaveLength(0)
        }
      }
    },
  )

  it.each([
    { header: '', confidence: 'Likely' },
    { header: 'SPDX-License-Identifier: MIT', confidence: 'Exact' },
    { header: 'MIT', confidence: 'Exact' },
    { header: 'License: MIT', confidence: 'Likely' },
    { header: 'License: MIT OR ISC', confidence: 'Likely' },
    { header: 'SPDX-License-Identifier: MIT OR ISC', confidence: 'Likely' },
  ])(
    'preserves genuine wrapped clauses across third-party splits: $header',
    ({ header, confidence }) => {
      const mit = requiredLicenseText('MIT')
      const thirdParty = 'Third-party notices:\n\n' + mit
      const currentGrant = 'This project is licensed under MIT.'
      const tails = ['No\nredistribution\nrestrictions apply.']
      if (header !== 'License: MIT') {
        tails.push('Commercial use\nrequires permission\nnotice retention.')
      }
      for (const tail of tails) {
        const project = mit + '\n\n' + tail
        for (const body of [
          [project, thirdParty].join('\n\n'),
          [thirdParty, currentGrant, project].join('\n\n'),
          [project, thirdParty, currentGrant].join('\n\n'),
        ]) {
          const input = (header ? header + '\n\n' : '') + body
          expect(
            rankLicenses(input, licenses, { includeDiffs: false }).results[0],
            input,
          ).toMatchObject({ licenseId: 'MIT', confidence })
        }
      }
    },
  )

  it('preserves original line-ending offsets across third-party splits', () => {
    const mit = requiredLicenseText('MIT')
    for (const newline of ['\n', '\r\n', '\r']) {
      for (const [tail, restricted] of [
        ['Commercial use requires permission.\nNotice retention.', true],
        ['Commercial use\nrequires permission\nnotice retention.', false],
      ] as const) {
        const input = [
          'SPDX-License-Identifier: MIT',
          'Third-party notices:',
          mit,
          'This project is licensed under MIT.',
          mit,
          tail,
        ]
          .join('\n\n')
          .replace(/\n/g, newline)
        const response = rankLicenses(input, licenses, {
          includeDiffs: false,
        })
        if (restricted) {
          expect(response.results, input).toHaveLength(0)
        } else {
          expect(response.results[0], input).toMatchObject({
            licenseId: 'MIT',
            confidence: 'Exact',
          })
        }
      }
    }
  })

  it.each([
    'Project license',
    'License notice',
    'Software',
    'License terms',
    'This project is licensed under MIT.',
  ])(
    'keeps resumed headings separate across third-party splits: %s',
    (heading) => {
      const mit = requiredLicenseText('MIT')
      for (const punctuation of ['', '.']) {
        for (const suffix of ['Notice retention.', 'retention.']) {
          const input = [
            'SPDX-License-Identifier: MIT',
            mit,
            'Commercial use requires permission' + punctuation,
            'Third-party notices:',
            mit,
            heading,
            suffix,
          ].join('\n\n')
          expect(
            rankLicenses(input, licenses, { includeDiffs: false }).results,
            input,
          ).toHaveLength(0)
        }
      }
    },
  )

  it.each(['\n\n', '\n \t\n', '\r\n\r\n', '\r\n \t\r\n', '\r\r'])(
    'keeps paragraph boundaries while folding wrapped clauses: %j',
    (gap) => {
      const input =
        'SPDX-License-Identifier: MIT\n\n' +
        requiredLicenseText('MIT') +
        '\n\nCommercial use requires permission' +
        gap +
        'Notice retention.'
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
        input,
      ).toHaveLength(0)
    },
  )

  it('detects later project full-body conflicts after third-party SPDX notices', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10, 10) +
        'Third-party notices' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || '') +
        String.fromCharCode(10, 10) +
        'Project license' +
        String.fromCharCode(10, 10) +
        (byId.get('BSD-2-Clause') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('MIT')
    expect(response.message).toContain('conflicts')
    expect(response.results[0]).toMatchObject({
      licenseId: 'BSD-2-Clause',
    })
  })

  it('detects project full-body conflicts after third-party SPDX notices with prose boundaries', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10, 10) +
        'Third-party notices' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || '') +
        String.fromCharCode(10, 10) +
        'The project itself is licensed under BSD-2-Clause.' +
        String.fromCharCode(10, 10) +
        (byId.get('BSD-2-Clause') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('MIT')
    expect(response.message).toContain('conflicts')
    expect(response.results[0]).toMatchObject({
      licenseId: 'BSD-2-Clause',
    })
  })

  it('keeps SPDX identifiers when third-party notices negate the declared license', () => {
    for (const body of [
      'Third-party notices' +
        String.fromCharCode(10, 10) +
        'This bundled library is not licensed under MIT.' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || ''),
      'Third-party notices' +
        String.fromCharCode(10, 10) +
        'This library is not licensed under MIT.',
      'Third-party notices' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || '') +
        String.fromCharCode(10, 10) +
        'This bundled library is not licensed under MIT.',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' + String.fromCharCode(10, 10) + body,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, body).toBe('spdx-expression')
      expect(response.spdxExpression, body).toBe('MIT')
      expect(response.message, body).toContain(
        'SPDX license identifier detected',
      )
      expect(response.results[0], body).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }
  })

  it('rejects negated SPDX identifiers after third-party full-body notices', () => {
    for (const tail of [
      'This project is not licensed under MIT.',
      'This project is not licensed under MIT; internal use only.',
      'No part of this project is MIT licensed.',
      'No part of this project is licensed under MIT.',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' +
          String.fromCharCode(10, 10) +
          'Third-party notices' +
          String.fromCharCode(10, 10) +
          (byId.get('Apache-2.0') || '') +
          String.fromCharCode(10, 10) +
          tail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, tail).toBe('mixed-license-text')
      expect(response.spdxExpression, tail).toBe('MIT')
      expect(response.results, tail).toHaveLength(0)
      expect(response.message, tail).toContain('conflicts')
    }
  })

  it('rejects project-scoped SPDX restrictions before third-party full-body notices', () => {
    for (const prefix of [
      'This project is proprietary.',
      'This source file is not licensed under any open source license.',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' +
          String.fromCharCode(10, 10) +
          prefix +
          String.fromCharCode(10, 10) +
          'Third-party notices' +
          String.fromCharCode(10, 10) +
          (byId.get('Apache-2.0') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, prefix).toBe('mixed-license-text')
      expect(response.spdxExpression, prefix).toBe('MIT')
      expect(response.results, prefix).toHaveLength(0)
      expect(response.message, prefix).toContain('conflicts')
    }
  })

  it.each(['CDDL-1.0', 'CDDL-1.1'])(
    'keeps an exact declared %s body ahead of a similar version',
    (licenseId) => {
      for (const prefix of ['SPDX-License-Identifier: ', '']) {
        const response = rankLicenses(
          `${prefix}${licenseId}\n\n${requiredLicenseText(licenseId)}`,
          licenses,
          { includeDiffs: false },
        )

        expect(response.spdxExpression, prefix).toBe(licenseId)
        expect(response.message, prefix).not.toContain('conflicts')
        expect(response.results, prefix).toHaveLength(1)
        expect(response.results[0], prefix).toMatchObject({
          licenseId,
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
      }
    },
  )

  it.each([
    ['CDDL-1.0', 'CDDL-1.1'],
    ['CDDL-1.1', 'CDDL-1.0'],
  ])(
    'keeps a declared %s conflict with an exact %s body',
    (declared, bodyId) => {
      const response = rankLicenses(
        `SPDX-License-Identifier: ${declared}\n\n${requiredLicenseText(bodyId)}`,
        licenses,
        { includeDiffs: false },
      )

      expect(response.spdxExpression).toBe(declared)
      expect(response.message).toContain(
        'conflicts with the detected license text',
      )
      expect(response.results[0]).toMatchObject({
        licenseId: bodyId,
        confidence: 'Exact',
        scoreIsSynthetic: false,
      })
    },
  )

  it.each(['CDDL-1.0', 'CDDL-1.1'])(
    'keeps a declared %s full body with unrelated surrounding prose',
    (licenseId) => {
      const body = requiredLicenseText(licenseId)
      const note = 'Project documentation is available in a separate file.'
      for (const annotatedBody of [
        `${note}\n\n${body}`,
        `${body}\n\n${note}`,
      ]) {
        const response = rankLicenses(
          `SPDX-License-Identifier: ${licenseId}\n\n${annotatedBody}`,
          licenses,
          { includeDiffs: false },
        )

        expect(response.message).not.toContain('conflicts')
        expect(response.results[0]).toMatchObject({
          licenseId,
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
      }
    },
  )

  it.each(['CDDL-1.0', 'CDDL-1.1'])(
    'checks restrictions outside an exact declared %s body',
    (licenseId) => {
      const body = requiredLicenseText(licenseId)
      const restriction = 'Distribution requires prior written consent.'
      for (const restrictedBody of [
        `${restriction}\n\n${body}`,
        `${body}\n\n${restriction}`,
      ]) {
        const response = rankLicenses(
          `SPDX-License-Identifier: ${licenseId}\n\n${restrictedBody}`,
          licenses,
          { includeDiffs: false },
        )

        expect(response.spdxExpression).toBe(licenseId)
        expect(response.message).toContain('restrictive license text')
        expect(response.results).toHaveLength(0)
      }
    },
  )

  it.each(['CDDL-1.0', 'CDDL-1.1'])(
    'does not reintroduce a similar version beside a genuine %s body conflict',
    (declared) => {
      const response = rankLicenses(
        `SPDX-License-Identifier: ${declared}\n\n` +
          `${requiredLicenseText(declared)}\n\n${requiredLicenseText('BSD-3-Clause')}`,
        licenses,
        { includeDiffs: false },
      )

      expect(response.message).toContain('conflicts')
      expect(response.results.map((result) => result.licenseId)).toEqual([
        'BSD-3-Clause',
      ])
    },
  )

  it.each([
    ['CDDL-1.0', 'CDDL-1.1'],
    ['CDDL-1.1', 'CDDL-1.0'],
  ])(
    'keeps a second %s body from hiding a declared %s conflict',
    (bodyId, declared) => {
      const response = rankLicenses(
        `SPDX-License-Identifier: ${declared}\n\n` +
          `${requiredLicenseText(declared)}\n\n${requiredLicenseText(bodyId)}`,
        licenses,
        { includeDiffs: false },
      )

      expect(response.spdxExpression).toBe(declared)
      expect(response.message).toContain('conflicts')
      expect(response.results).not.toContainEqual(
        expect.objectContaining({ licenseId: declared, confidence: 'Exact' }),
      )
    },
  )

  it('keeps declared full bodies ahead of restrictive named-body guards', () => {
    for (const expected of ['Zlib', 'PostgreSQL']) {
      const response = rankLicenses(
        'SPDX-License-Identifier: ' +
          expected +
          String.fromCharCode(10, 10) +
          (byId.get(expected) || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, expected).toBe('spdx-expression')
      expect(response.spdxExpression, expected).toBe(expected)
      expect(response.message, expected).toContain(
        'SPDX license identifier detected',
      )
      expect(response.results[0], expected).toMatchObject({
        licenseId: expected,
        confidence: 'Exact',
      })
    }
  })

  it('keeps full body conflicts ahead of restrictive named-body guards', () => {
    for (const expected of ['Zlib', 'PostgreSQL']) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' +
          String.fromCharCode(10, 10) +
          (byId.get(expected) || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, expected).toBe('mixed-license-text')
      expect(response.spdxExpression, expected).toBe('MIT')
      expect(response.message, expected).toContain('detected license text')
      expect(response.results[0], expected).toMatchObject({
        licenseId: expected,
        confidence: 'Exact',
      })
    }
  })

  it.each([
    'SPDX-License-Identifier: MIT',
    'SPDX-License-Identifier: MIT OR BSD-3-Clause',
    'SPDX-License-Identifier: GPL-2.0',
    'MIT',
    'License: MIT OR BSD-3-Clause',
  ])(
    'keeps restrictions on foreign full-body matches after %s',
    (declaration) => {
      const body = requiredLicenseText('Apache-2.0')
      const restriction = 'This project is proprietary.'
      for (const restrictedBody of [
        `${restriction}\n\n${body}`,
        `${body}\n\n${restriction}`,
        body.replace(
          '2. Grant of Copyright License.',
          `2. Grant of Copyright License.\n\n${restriction}\n\n`,
        ),
        `Licensed under Apache License 2.0.\n\n${body}\n\n${restriction}`,
      ]) {
        const response = rankLicenses(
          `${declaration}\n\n${restrictedBody}`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results, restrictedBody).toHaveLength(0)
        expect(response.message).toContain('restrictive license text')
      }

      for (const tail of [
        '',
        '\n\nThis project is not proprietary.',
        '\n\nThe bundled library is proprietary.',
      ]) {
        const response = rankLicenses(
          `${declaration}\n\n${body}${tail}`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results[0], tail).toMatchObject({
          licenseId: 'Apache-2.0',
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
      }
    },
  )

  it.each(['prefix', 'tail'])(
    'preserves historical %s states around foreign full bodies',
    (position) => {
      const canonical = requiredLicenseText('Apache-2.0')
      const grant = 'This project is licensed under Apache-2.0.\n\n'
      for (const history of [
        'Previously, this project was proprietary.',
        'Formerly, this project was closed source.',
        'This project used to be proprietary.',
        'Previously, this project was proprietary, but this project is licensed under Apache-2.0.',
        'This project used to be proprietary, and our project is licensed under Apache-2.0.',
      ]) {
        const body =
          position === 'prefix'
            ? history + '\n' + grant + canonical
            : grant + canonical + '\n\n' + history
        const input = 'SPDX-License-Identifier: MIT\n\n' + body
        const response = rankLicenses(input, licenses, { includeDiffs: false })
        expect(response.results[0], history).toMatchObject({
          licenseId: 'Apache-2.0',
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
        expect(response.results[0].score).toEqual(scoreText(body, canonical))

        for (const restricted of [
          input + '\n\nThis project is proprietary.',
          input.replace(
            history,
            history.replace(
              /\.$/,
              ', but this project is for internal use only.',
            ),
          ),
        ]) {
          expect(
            rankLicenses(restricted, licenses, { includeDiffs: false }).results,
          ).toHaveLength(0)
        }
      }
    },
  )

  it.each([
    'SPDX-License-Identifier: MIT',
    'SPDX-License-Identifier: MIT OR BSD-3-Clause',
    'SPDX-License-Identifier: GPL-2.0',
    'MIT',
  ])('preserves annotated third-party states after %s', (declaration) => {
    const canonical = requiredLicenseText('Apache-2.0')
    for (const note of [
      'The library is proprietary (bundled dependency).',
      'The library is closed source (third-party dependency).',
      'The component is confidential (vendored module).',
      'The library is for internal use only (bundled dependency).',
      'The library (bundled dependency) is proprietary.',
      'The library is proprietary (bundled dependency). It is restricted to internal use only.',
      'The library is proprietary (bundled dependency). The library is for internal use only.',
    ]) {
      const response = rankLicenses(
        declaration + '\n\n' + canonical + '\n\n' + note,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results[0], note).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Exact',
        flags: { needsManualReview: false },
      })
    }
  })

  it('retains project restrictions beside third-party state annotations', () => {
    const canonical = requiredLicenseText('Apache-2.0')
    const prefix = 'SPDX-License-Identifier: MIT\n\n' + canonical + '\n\n'
    const note = 'The library is proprietary (bundled dependency).'
    const response = rankLicenses(prefix + note, licenses, {
      includeDiffs: false,
    })
    expect(response.results[0]).toMatchObject({ licenseId: 'Apache-2.0' })
    expect(response.results[0].score).toEqual(
      scoreText(canonical + '\n\n' + note, canonical),
    )
    for (const restriction of [
      'The library is proprietary.',
      'This project is proprietary (bundled dependency).',
      'The library is proprietary (not a bundled dependency).',
      'The library is proprietary (not bundled dependency).',
      'The library is proprietary (no bundled dependency).',
      'The library is proprietary (the project is for internal use only).',
      'The library is proprietary (bundled dependency). This project is proprietary.',
      'The library is proprietary (bundled dependency), but this project is for internal use only.',
      'The library is proprietary (bundled dependency). Redistribution of this project requires prior written consent.',
      'Redistribution of this project requires prior written consent.',
      'Use of our software requires prior authorization.',
      'Distribution of these files is subject to written approval.',
      'The library is proprietary (bundled dependency). Use of our software requires prior authorization.',
      'The library is proprietary (bundled dependency). Distribution of these files is subject to written approval.',
    ]) {
      expect(
        rankLicenses(prefix + restriction, licenses, { includeDiffs: false })
          .results,
        restriction,
      ).toHaveLength(0)
    }

    for (const reference of [
      'Redistribution of this project requires no prior consent.',
      'Redistribution of this project requires permission notice retention.',
      'Redistribution of a bundled dependency requires prior written consent.',
      'The library is proprietary (bundled dependency). Use of our software requires no prior authorization.',
      'The library is proprietary (bundled dependency). Distribution of these files is subject to permission notice retention.',
    ]) {
      expect(
        rankLicenses(prefix + reference, licenses, { includeDiffs: false })
          .results[0],
        reference,
      ).toMatchObject({ licenseId: 'Apache-2.0', confidence: 'Exact' })
    }
  })

  it.each([
    'Commercial use\nrequires prior written consent.',
    'Commercial\nuse requires prior written consent.',
    'Commercial use requires\nprior written consent.',
    'Commercial use\nrequires prior\nwritten consent.',
    'Commercial\nuse\nrequires\nprior\nwritten\nconsent.',
    'Redistribution of this project\nrequires prior written consent.',
    'This project\nis proprietary.',
    'For non-commercial\nuse only.',
    'No\ncommercial use.',
    'Commercial use\n\nrequires prior written consent.',
  ])('retains wrapped restrictions after complete bodies: %s', (tail) => {
    for (const prefix of [
      requiredLicenseText('MIT'),
      'SPDX-License-Identifier: MIT\n\n' + requiredLicenseText('MIT'),
      'SPDX-License-Identifier: MIT\n\n' + requiredLicenseText('Apache-2.0'),
    ]) {
      const response = rankLicenses(prefix + '\n\n' + tail, licenses, {
        includeDiffs: false,
      })
      expect(response.results, prefix).toHaveLength(0)
    }
  })

  it.each(
    [
      { text: 'This library is proprietary.', restricted: true },
      { text: 'This package is proprietary.', restricted: true },
      {
        text: 'Redistribution of this project requires prior written consent.',
        restricted: true,
      },
      {
        text: 'Commercial use requires permission notice retention.',
        restricted: false,
      },
      {
        text: 'Commercial use requires no prior written consent.',
        restricted: false,
      },
      { text: 'This library is not proprietary.', restricted: false },
      { text: 'No redistribution restrictions apply.', restricted: false },
      { text: 'No commercial use limitations apply.', restricted: false },
      {
        text: 'No derivative work or redistribution restrictions apply.',
        restricted: false,
      },
    ].flatMap(({ text, restricted }) => {
      const words = text.split(' ')
      const wrapped = words
        .slice(1)
        .map((_, index) =>
          [
            words.slice(0, index + 1).join(' '),
            words.slice(index + 1).join(' '),
          ].join('\n'),
        )
      return [...new Set([text, ...wrapped, words.join('\n')])].map((tail) => ({
        tail,
        restricted,
      }))
    }),
  )(
    'preserves complete tail clauses across word boundaries: $tail',
    ({ tail, restricted }) => {
      for (const [prefix, licenseId] of [
        [requiredLicenseText('MIT'), 'MIT'],
        [
          'SPDX-License-Identifier: MIT\n\n' + requiredLicenseText('MIT'),
          'MIT',
        ],
        [
          'SPDX-License-Identifier: MIT\n\n' +
            requiredLicenseText('Apache-2.0'),
          'Apache-2.0',
        ],
      ]) {
        const response = rankLicenses(prefix + '\n\n' + tail, licenses, {
          includeDiffs: false,
        })
        if (restricted) {
          expect(response.results, tail).toHaveLength(0)
        } else {
          expect(response.results[0], tail).toMatchObject({
            licenseId,
            flags: { needsManualReview: false },
          })
          expect(['Exact', 'Likely']).toContain(response.results[0].confidence)
        }
      }
    },
  )

  it.each([
    {
      tail: 'Commercial use requires permission.\nNotice retention.',
      restricted: true,
    },
    {
      tail: 'Commercial use requires permission; Notice retention.',
      restricted: true,
    },
    { tail: 'No redistribution.\nRestrictions apply.', restricted: true },
    {
      tail: 'Commercial use\nrequires prior\nwritten consent.',
      restricted: true,
    },
    {
      tail: 'Commercial use\nrequires permission\nnotice retention.',
      restricted: false,
    },
    { tail: 'No\nredistribution\nrestrictions apply.', restricted: false },
  ])(
    'preserves parsed clause boundaries after consecutive full bodies: $tail',
    ({ tail, restricted }) => {
      for (const mode of ['plain', 'declared', 'foreign', 'mixed']) {
        const bodyId = mode === 'foreign' ? 'Apache-2.0' : 'MIT'
        for (const count of [2, 3]) {
          const bodies = Array.from({ length: count }, (_, index) =>
            requiredLicenseText(
              mode === 'mixed' && index === count - 1 ? 'ISC' : bodyId,
            ),
          )
          const input =
            (mode === 'plain' ? '' : 'SPDX-License-Identifier: MIT\n\n') +
            bodies.join('\n\n') +
            '\n\n' +
            tail
          const response = rankLicenses(input, licenses, {
            includeDiffs: false,
          })
          if (restricted) {
            expect(response.results, mode + count + tail).toHaveLength(0)
          } else {
            expect(response.results[0], mode + count + tail).toMatchObject({
              licenseId: mode === 'mixed' ? 'ISC' : bodyId,
              confidence:
                mode === 'plain'
                  ? 'Likely'
                  : mode === 'mixed'
                    ? 'Possible'
                    : 'Exact',
            })
          }
        }
      }
    },
  )

  it.each([
    'License: MIT\nRedistribution requires prior written consent.',
    'Commercial use requires permission.\nNotice retention is optional.',
    'Commercial use requires permission\nThe project is licensed under MIT.',
    'Commercial use requires permission\nThird-party notices:\nPermission notice retention is optional.',
    'No\nredistribution\nrestrictions apply.\nThis project is proprietary.',
    'No\nredistribution\nrestrictions apply\nProprietary',
  ])('preserves independent restrictive tail statements: %s', (tail) => {
    const response = rankLicenses(
      requiredLicenseText('MIT') + '\n\n' + tail,
      licenses,
      {
        includeDiffs: false,
      },
    )
    expect(response.results, tail).toHaveLength(0)
  })

  it.each([
    'Proprietary',
    'Closed source',
    'Confidential',
    'Source available only',
    'Unlicensed',
    'No license',
  ])(
    'retains standalone restriction markers beside ordinary prose: %s',
    (marker) => {
      for (const prefix of [
        requiredLicenseText('MIT'),
        'SPDX-License-Identifier: MIT\n\n' + requiredLicenseText('MIT'),
        'SPDX-License-Identifier: MIT\n\n' + requiredLicenseText('Apache-2.0'),
      ]) {
        for (const tail of [
          marker + '\nSee LICENSE for details.',
          'See LICENSE for details\n' + marker,
        ]) {
          expect(
            rankLicenses(prefix + '\n\n' + tail, licenses, {
              includeDiffs: false,
            }).results,
            tail,
          ).toHaveLength(0)
        }
      }
    },
  )

  it.each([
    'Notice retention is optional.',
    'Notice retention is not required.',
    'Notice retention\nis optional.',
    'Notice retention\nis\noptional.',
    'Notice retention can be skipped.',
    'Notice retention that is optional is documented.',
    'Notice retention applies to source copies.',
    'Notice retention covers binary copies.',
    'Notice retention that is optional applies to source copies.',
    'Notice retention that must remain intact is optional.',
    'Notice retention\napplies to source copies.',
  ])(
    'keeps independent notice statements outside permission requirements: %s',
    (notice) => {
      for (const permission of [
        'Commercial use requires permission',
        'Commercial use\nrequires permission',
      ]) {
        for (const prefix of [
          requiredLicenseText('MIT'),
          'SPDX-License-Identifier: MIT\n\n' + requiredLicenseText('MIT'),
          'SPDX-License-Identifier: MIT\n\n' +
            requiredLicenseText('Apache-2.0'),
        ]) {
          expect(
            rankLicenses(
              prefix + '\n\n' + permission + '\n' + notice,
              licenses,
              { includeDiffs: false },
            ).results,
            permission + '\n' + notice,
          ).toHaveLength(0)
        }
      }
    },
  )

  it.each([
    'Commercial use requires permission\nnotice retention.',
    'Commercial use requires permission\nand copyright\nnotice retention.',
    'Commercial use\nrequires permission\nnotice that must be retained.',
    'Commercial use\nrequires permission\nnotice that must remain intact.',
    'Commercial use\nrequires permission\nnotice that must have remained intact.',
    'Commercial use\nrequires permission\nnotice that has been retained.',
    'Commercial use\nrequires permission\nnotice retention that applies to all copies.',
    'Commercial use\nrequires permission\nnotice that must remain intact and must be retained.',
    'Commercial use\nrequires permission\nnotice that must remain intact and be retained.',
    'Commercial use\nrequires permission\nnotice that must be retained and included in all copies.',
    'Commercial use\nrequires permission\nnotice retention in all copies.',
    'Commercial use requires permission\nnotice retention\nThis project is licensed under LICENSE_ID.',
    'Commercial use requires permission\nnotice retention\nThis project\nis licensed under LICENSE_ID.',
  ])('retains complete wrapped permission-notice objects: %s', (tail) => {
    for (const [prefix, licenseId] of [
      [requiredLicenseText('MIT'), 'MIT'],
      ['SPDX-License-Identifier: MIT\n\n' + requiredLicenseText('MIT'), 'MIT'],
      [
        'SPDX-License-Identifier: MIT\n\n' + requiredLicenseText('Apache-2.0'),
        'Apache-2.0',
      ],
    ]) {
      const input = prefix + '\n\n' + tail.replace('LICENSE_ID', licenseId)
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(response.results[0], input).toMatchObject({
        licenseId,
        flags: { needsManualReview: false },
      })
      expect(['Exact', 'Likely']).toContain(response.results[0].confidence)
    }
  })

  it.each([
    ...[
      'The library is proprietary (bundled dependency).',
      'The library (bundled dependency) is proprietary.',
    ].flatMap((text) => {
      const words = text.split(' ')
      return [
        text,
        ...words
          .slice(1)
          .map((_, index) =>
            [
              words.slice(0, index + 1).join(' '),
              words.slice(index + 1).join(' '),
            ].join('\n'),
          ),
        words.join('\n'),
      ]
    }),
    'The library is proprietary (\nbundled dependency).',
  ])(
    'preserves wrapped third-party ownership annotations: %s',
    (annotation) => {
      const body = requiredLicenseText('Apache-2.0')
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT\n\n' + body + '\n\n' + annotation,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results[0], annotation).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Exact',
        flags: { needsManualReview: false },
      })
      expect(response.results[0].score).toEqual(
        scoreText(body + '\n\n' + annotation, body),
      )
    },
  )

  it.each([
    'The library is proprietary (\nnot a bundled dependency).',
    'The library is proprietary (bundled dependency\nbut this project is proprietary).',
    'The library is proprietary (\nbundled dependency).\nThis project is proprietary.',
    'This project is proprietary (\nbundled dependency).',
  ])(
    'retains project restrictions around wrapped ownership annotations: %s',
    (tail) => {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT\n\n' +
          requiredLicenseText('Apache-2.0') +
          '\n\n' +
          tail,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results, tail).toHaveLength(0)
    },
  )

  it.each([
    'an additional license',
    'a separate agreement',
    'additional licenses',
  ])(
    'retains wrapped notice objects for additional requirements: %s',
    (object) => {
      for (const [prefix, licenseId] of [
        [requiredLicenseText('MIT'), 'MIT'],
        [
          'SPDX-License-Identifier: MIT\n\n' + requiredLicenseText('MIT'),
          'MIT',
        ],
        [
          'SPDX-License-Identifier: MIT\n\n' +
            requiredLicenseText('Apache-2.0'),
          'Apache-2.0',
        ],
      ]) {
        const input = prefix + '\n\nCommercial use requires ' + object
        const allowed = rankLicenses(input + '\nnotice retention.', licenses, {
          includeDiffs: false,
        })
        expect(allowed.results[0], input).toMatchObject({
          licenseId,
          flags: { needsManualReview: false },
        })
        expect(['Exact', 'Likely']).toContain(allowed.results[0].confidence)
        expect(
          rankLicenses(input + '\nnotice that must remain intact.', licenses, {
            includeDiffs: false,
          }).results[0],
          input,
        ).toMatchObject({ licenseId, flags: { needsManualReview: false } })
        expect(
          rankLicenses(input + '\nNotice retention is optional.', licenses, {
            includeDiffs: false,
          }).results,
          input,
        ).toHaveLength(0)
        expect(
          rankLicenses(
            input + '\nNotice retention applies to source copies.',
            licenses,
            { includeDiffs: false },
          ).results,
          input,
        ).toHaveLength(0)
      }
    },
  )

  it('preserves nonrestrictive scope across wrapped tail clauses', () => {
    const prefix =
      'SPDX-License-Identifier: MIT\n\n' +
      requiredLicenseText('Apache-2.0') +
      '\n\n'
    for (const tail of [
      'Commercial use\nrequires no prior written consent.',
      'Commercial use\nrequires permission notice retention.',
      'Third-party notices:\nThe bundled library is proprietary.\nCommercial use\nrequires prior written consent.',
      'The library is proprietary (bundled dependency)\nThe library is for internal use only\nRedistribution requires prior written consent.',
      'Library:\nThe library is proprietary.',
    ]) {
      expect(
        rankLicenses(prefix + tail, licenses, { includeDiffs: false })
          .results[0],
        tail,
      ).toMatchObject({ licenseId: 'Apache-2.0', confidence: 'Exact' })
    }
  })

  it('carries annotated third-party states through later restrictions', () => {
    const prefix =
      'SPDX-License-Identifier: MIT\n\n' +
      requiredLicenseText('Apache-2.0') +
      '\n\nThe library is proprietary (bundled dependency). ' +
      'The library is for internal use only. '
    for (const tail of [
      'Redistribution requires prior written consent.',
      'Redistribution\nrequires prior written consent.',
    ]) {
      expect(
        rankLicenses(prefix + tail, licenses, { includeDiffs: false })
          .results[0],
        tail,
      ).toMatchObject({ licenseId: 'Apache-2.0', confidence: 'Exact' })
    }
    for (const tail of [
      'Redistribution of this project requires prior written consent.',
      'Redistribution of this project\nrequires prior written consent.',
      'This project is proprietary.',
    ]) {
      expect(
        rankLicenses(prefix + tail, licenses, { includeDiffs: false }).results,
        tail,
      ).toHaveLength(0)
    }
  })

  it('keeps historical-clause scans linear on long whitespace', () => {
    const input = 'SPDX-License-Identifier: MIT\n\nx' + ' '.repeat(60_000) + 'x'
    expect(input.length).toBeLessThan(smallInputSizeLimit)
    const started = performance.now()
    const response = rankLicenses(input, licenses, { includeDiffs: false })
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
    expect(performance.now() - started).toBeLessThan(1_000)
  })

  it('does not return Exact when declared full bodies have restrictive tails', () => {
    const mitText = byId.get('MIT') || ''
    const mitBodies = [
      mitText,
      mitText.replace('<year> <copyright holders>', '2026 Example Corporation'),
      mitText.replace('<year> <copyright holders>', '2026 Permission Labs'),
    ]

    for (const body of mitBodies) {
      for (const tail of [
        'For non-commercial use only',
        'For commercial use only',
        'For trial use only',
        'For demo use only',
        'This package is restricted to internal use',
        'See LICENSE for details. For non-commercial use only',
        'See LICENSE for details' +
          String.fromCharCode(10) +
          'For non-commercial use only',
        'No commercial use.',
        'No redistribution.',
        'Commons Clause',
        'The Commons Clause applies',
        'gap0 gap1 for non-commercial use only',
        'This project includes a bundled parser licensed under Apache License 2.0 for non-commercial use only, but this project is licensed under MIT for non-commercial use only',
        'This project includes a third party library. This library is restricted to internal use only. This project is licensed under MIT for non-commercial use only',
        'This project includes a bundled parser licensed under Apache License 2.0 for non-commercial use only, but this project is licensed under MIT for non-commercial use only as a bundled dependency',
        'This project is licensed under MIT for non-commercial use only as a bundled dependency',
        'The bundled parser is only for internal use and this package is restricted to internal use',
      ]) {
        const response = rankLicenses(
          'SPDX-License-Identifier: MIT' +
            String.fromCharCode(10, 10) +
            body +
            String.fromCharCode(10, 10) +
            tail,
          licenses,
          { includeDiffs: false },
        )

        expect(response.inputType, tail).toBe('mixed-license-text')
        expect(response.spdxExpression, tail).toBe('MIT')
        expect(response.message, tail).toContain('restrictive license text')
        expect(response.results, tail).toHaveLength(0)
      }
    }
  })

  describe('copyright fields in full-body prefixes', () => {
    const cases = [
      ['MIT', '<copyright holders>'],
      ['MIT-0', '<COPYRIGHT HOLDER>'],
      ['BSD-2-Clause', '<owner>'],
      ['BSD-3-Clause', '<owner>'],
      ['NCSA', '<Owner Organization Name>'],
    ] as const

    it.each(cases)(
      'rejects extra conditions in the %s owner field',
      (id, field) => {
        for (const separator of [' ', '\n']) {
          for (const condition of [
            'No redistribution.',
            'internal use only',
            'Distribution requires prior written consent.',
          ]) {
            const body = requiredLicenseText(id).replace(
              field,
              `Example Corporation${separator}${condition}`,
            )
            const response = rankLicenses(
              `SPDX-License-Identifier: ${id}\n\n${body}`,
              licenses,
              { includeDiffs: false },
            )
            expect(response.results, `${id}: ${condition}`).toHaveLength(0)
          }
        }
      },
    )

    it.each([false, true])(
      'validates the whole MIT field with a filtered corpus=%s',
      (filtered) => {
        for (const field of [
          '2026 Example Corporation\nNo redistribution.',
          '2026 No redistribution. Example Corporation',
          '2026 Example Corporation This project is not licensed under MIT.',
        ]) {
          const body = requiredLicenseText('MIT').replace(
            '<year> <copyright holders>',
            field,
          )
          const response = rankLicenses(
            `SPDX-License-Identifier: MIT\n\n${body}`,
            filtered
              ? licenses.filter((entry) => entry.licenseId === 'MIT')
              : licenses,
            { includeDiffs: false },
          )
          expect(response.results, field).toHaveLength(0)
        }
      },
    )

    it.each([false, true])(
      'retains an injected contrary grant with a filtered corpus=%s',
      (filtered) => {
        const body = requiredLicenseText('MIT').replace(
          '<year> <copyright holders>',
          '2026 Example Corporation This project is licensed under Apache-2.0.',
        )
        const response = rankLicenses(
          `SPDX-License-Identifier: MIT\n\n${body}`,
          filtered
            ? licenses.filter((entry) => entry.licenseId === 'MIT')
            : licenses,
          { includeDiffs: false },
        )
        expect(response.message).toContain('conflicts')
        expect(response.results).not.toContainEqual(
          expect.objectContaining({ licenseId: 'MIT' }),
        )
      },
    )

    it.each([
      ['MIT', '<copyright holders>'],
      ['GPL-3.0-only', '<name of author>'],
    ])('does not trust an unchecked long %s field', (id, field) => {
      const owner = `${'ExampleCorporation '.repeat(70)}No redistribution.`
      for (const body of [
        requiredLicenseText(id).replaceAll(field, owner),
        requiredLicenseText(id).replaceAll(field, owner).replace(/\s+/g, ' '),
      ]) {
        const response = rankLicenses(
          `SPDX-License-Identifier: ${id}\n\n${body}`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results, id).toHaveLength(0)
      }
    })

    it('keeps injected conditions visible through anchors and consecutive bodies', () => {
      const body = requiredLicenseText('MIT').replace(
        '<year> <copyright holders>',
        '2026 Example Corporation\nNo redistribution.',
      )
      for (const input of [
        `SPDX-License-Identifier: MIT\n\n${body.replace('MIT License', 'MIT  License')}`,
        `License: MIT\n\n${body}`,
        [requiredLicenseText('MIT'), body, requiredLicenseText('ISC')].join(
          '\n\n',
        ),
      ]) {
        const response = rankLicenses(input, licenses, { includeDiffs: false })
        expect(response.results, input.slice(0, 100)).toHaveLength(0)
      }
    })

    it('bounds repeated owner anchors without hiding the final restriction', () => {
      const body = requiredLicenseText('MIT').replace(
        '<copyright holders>',
        `${'Permission Labs '.repeat(256)}No redistribution.`,
      )
      const start = performance.now()
      const response = rankLicenses(
        `SPDX-License-Identifier: MIT\n\n${body}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
      expect(performance.now() - start).toBeLessThan(1_500)
    })

    it('keeps third-party copyright restrictions out of the project grant', () => {
      const body = requiredLicenseText('MIT').replace(
        '<copyright holders>',
        'Example Corporation\nNo redistribution.',
      )
      const response = rankLicenses(
        `SPDX-License-Identifier: MIT\n\nThird-party notices:\n\n${body}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
        flags: { needsManualReview: false },
      })

      const projectRestricted = body.replace(
        'No redistribution.',
        'This project is restricted to internal use.',
      )
      const rejected = rankLicenses(
        `SPDX-License-Identifier: MIT\n\nThird-party notices:\n\n${projectRestricted}`,
        licenses,
        { includeDiffs: false },
      )
      expect(rejected.results).toHaveLength(0)

      for (const notice of [
        'This project is not restricted to internal use.',
        'The bundled project is restricted to internal use.',
      ]) {
        const allowed = rankLicenses(
          'SPDX-License-Identifier: MIT\n\nThird-party notices:\n\n' +
            body.replace('No redistribution.', notice),
          licenses,
          { includeDiffs: false },
        )
        expect(allowed.results[0], notice).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
        })
      }
    })

    it.each(cases)(
      'keeps normal and literal %s copyright fields',
      (id, field) => {
        const original = requiredLicenseText(id)
        for (const body of [
          original,
          original.replace(/<year>/gi, '2026'),
          ...[
            'Example Corporation',
            'Permission Labs',
            'MIT Research Laboratory',
          ].map((owner) =>
            original.replace(/<year>/gi, '2026').replace(field, owner),
          ),
        ]) {
          const response = rankLicenses(
            `SPDX-License-Identifier: ${id}\n\n${body}`,
            licenses,
            { includeDiffs: false },
          )
          expect(response.results[0], id).toMatchObject({
            licenseId: id,
            confidence: 'Exact',
            flags: { needsManualReview: false },
          })
        }
      },
    )
  })

  it('keeps declared near-complete full bodies with restrictive license terms', () => {
    const euplText = (byId.get('EUPL-1.2') || '').replace(
      'EUROPEAN UNION PUBLIC LICENCE',
      'EUROPEAN UNION PUBLIC LICENSE',
    )

    const response = rankLicenses(
      'SPDX-License-Identifier: EUPL-1.2' +
        String.fromCharCode(10, 10) +
        euplText,
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('spdx-expression')
    expect(response.spdxExpression).toBe('EUPL-1.2')
    expect(response.message).not.toContain('restrictive license text')
    expect(response.results[0]).toMatchObject({
      licenseId: 'EUPL-1.2',
    })
  })

  it('does not return Exact when full bodies have restrictive tails without SPDX identifiers', () => {
    const mitText = byId.get('MIT') || ''
    const mitBodies = [
      mitText,
      mitText.replace('<year> <copyright holders>', '2026 Example Corporation'),
    ]

    for (const tail of [
      'This project is proprietary.',
      'This package: All rights reserved.',
      'This library: All rights reserved.',
      'This component: All rights reserved.',
      'For non-commercial use only.',
      'For testing use only.',
      'No commercial use.',
      'No redistribution.',
      'All rights reserved.',
      'Commons Clause',
      'Proprietary.',
    ]) {
      for (const body of mitBodies) {
        const response = rankLicenses(
          body + String.fromCharCode(10, 10) + tail,
          licenses,
          { includeDiffs: false },
        )

        expect(response.inputType, tail).toBe('mixed-license-text')
        expect(response.message, tail).toContain('restrictive license text')
        expect(response.results, tail).toHaveLength(0)
      }
    }
  })

  it('does not treat appended supported full bodies as restrictive tails', () => {
    for (const body of [
      [byId.get('MIT'), byId.get('MIT')].join(String.fromCharCode(10, 10)),
      [byId.get('MIT'), byId.get('Apache-2.0')].join(
        String.fromCharCode(10, 10),
      ),
      [byId.get('Apache-2.0'), byId.get('MIT')].join(
        String.fromCharCode(10, 10),
      ),
    ]) {
      const response = rankLicenses(body, licenses, { includeDiffs: false })

      expect(response.inputType, body).toBe('mixed-license-text')
      expect(response.results.length, body).toBeGreaterThan(0)
      expect(response.message, body).not.toContain('restrictive')
    }
  })

  it('rejects restrictive tails after appended supported full bodies', () => {
    const response = rankLicenses(
      [byId.get('MIT'), byId.get('Apache-2.0'), 'All rights reserved.'].join(
        String.fromCharCode(10, 10),
      ),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('restrictive')
  })

  it('does not return Exact when full bodies have restrictive prefixes without SPDX identifiers', () => {
    const mitText = byId.get('MIT') || ''
    const crlfMitText = mitText.replace(/\n/g, String.fromCharCode(13, 10))

    for (const [prefix, body] of [
      ['This project is proprietary.', mitText],
      ['Proprietary.', mitText],
      ['All rights reserved.', mitText],
      ['This project is proprietary.', crlfMitText],
      [
        'This project is proprietary.' +
          String.fromCharCode(10, 10) +
          'License information',
        mitText,
      ],
      [
        'This project is proprietary.' +
          String.fromCharCode(10, 10) +
          'License overview',
        mitText,
      ],
      [
        'This project is proprietary.' +
          String.fromCharCode(10, 10) +
          'License overviews',
        mitText,
      ],
      [
        'This project is proprietary.' +
          String.fromCharCode(10, 10) +
          'License summary',
        mitText,
      ],
      [
        'This project is proprietary.' +
          String.fromCharCode(10, 10) +
          'License summaries',
        mitText,
      ],
      ['No license is granted.', mitText],
      ['This project is under no license.', mitText],
      ['Permission is not granted.', mitText],
    ]) {
      const response = rankLicenses(
        prefix + String.fromCharCode(10, 10) + body,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, prefix).toBe('mixed-license-text')
      expect(response.message, prefix).toContain('restrictive license text')
      expect(response.results, prefix).toHaveLength(0)
    }
  })

  it('keeps explanatory permission prefaces before full bodies', () => {
    const mitText = byId.get('MIT') || ''

    for (const prefix of [
      'No license is granted by default. The following MIT License applies:',
      'Permission is not granted except as described below.',
    ]) {
      const response = rankLicenses(
        prefix + String.fromCharCode(10, 10) + mitText,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, prefix).toBe('mixed-license-text')
      expect(response.message, prefix).not.toContain('restrictive license text')
      expect(response.results[0], prefix).toMatchObject({
        licenseId: 'MIT',
      })
    }
  })

  it('does not return Likely when near-complete full bodies have restrictive context', () => {
    const mitText = (byId.get('MIT') || '').replace(
      'Permission is hereby granted',
      'Permission is hereby explicitly granted',
    )

    for (const input of [
      'This project is proprietary.' + String.fromCharCode(10, 10) + mitText,
      mitText + String.fromCharCode(10, 10) + 'This project is proprietary.',
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('mixed-license-text')
      expect(response.message, input).toContain('restrictive license text')
      expect(response.results, input).toHaveLength(0)
    }
  })

  it('does not treat third-party full-body tails as project restrictions', () => {
    const mitText = byId.get('MIT') || ''

    for (const tail of [
      'Bundled font: All rights reserved.',
      'External asset: All rights reserved.',
    ]) {
      for (const prefix of [
        '',
        'SPDX-License-Identifier: MIT' + String.fromCharCode(10, 10),
      ]) {
        const response = rankLicenses(
          prefix + mitText + String.fromCharCode(10, 10) + tail,
          licenses,
          { includeDiffs: false },
        )

        expect(response.message, tail).not.toContain('restrictive license text')
        expect(response.results[0], tail).toMatchObject({
          licenseId: 'MIT',
        })
      }
    }
  })

  it('does not ignore bare rights-reserved prose after a second supported full body', () => {
    const response = rankLicenses(
      (byId.get('MIT') || '').replace(
        '<year> <copyright holders>',
        '2026 Example Corporation',
      ) +
        String.fromCharCode(10, 10) +
        (byId.get('BSD-2-Clause') || '') +
        String.fromCharCode(10, 10) +
        'All rights reserved.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).toContain('restrictive license text')
    expect(response.results).toHaveLength(0)
  })

  it('does not return Exact when SPDX identifiers have proprietary project bodies', () => {
    for (const body of [
      'This project is proprietary. No permission is granted to use this software.',
      'This package is proprietary.',
      'This library is closed source.',
      'This product is proprietary.',
      'No permission is granted to use this software.',
      'No permission is granted to use, copy, modify, or distribute this software.',
      'No permission is granted for this project.',
      'Redistribution prohibited.',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' + String.fromCharCode(10, 10) + body,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, body).toBe('mixed-license-text')
      expect(response.spdxExpression, body).toBe('MIT')
      expect(response.message, body).toContain('restrictive license text')
      expect(response.results, body).toHaveLength(0)
    }

    const sameLineTailResponse = rankLicenses(
      'SPDX-License-Identifier: MIT; This project is proprietary.',
      licenses,
      { includeDiffs: false },
    )

    expect(sameLineTailResponse.inputType).toBe('mixed-license-text')
    expect(sameLineTailResponse.spdxExpression).toBe('MIT')
    expect(sameLineTailResponse.message).toContain('restrictive license text')
    expect(sameLineTailResponse.results).toHaveLength(0)
  })

  it('keeps prose SPDX marker mentions in body analysis', () => {
    const response = rankLicenses(
      'This project is proprietary. See SPDX-License-Identifier: MIT in examples.' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).toContain('restrictive license text')
    expect(response.results).toHaveLength(0)
  })

  it('does not return Exact when declared GNU bodies have restrictive tails', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: GPL-3.0-only' +
        String.fromCharCode(10, 10) +
        (byId.get('GPL-3.0-only') || '') +
        String.fromCharCode(10, 10) +
        'This product is proprietary.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('GPL-3.0-only')
    expect(response.message).toContain('restrictive license text')
    expect(response.results).toHaveLength(0)
  })
  it('keeps declared full bodies ahead of benign follow-up prose', () => {
    for (const tail of [
      'For commercial support, contact us',
      'Liability is limited to the extent permitted by applicable law.',
      'Liability is limited to the extent required by statute.',
      'Liability is limited to the extent of direct damages.',
      'It is limited to the extent permitted by law.',
      'This project is limited to the extent permitted by applicable law.',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' +
          String.fromCharCode(10, 10) +
          (byId.get('MIT') || '') +
          String.fromCharCode(10, 10) +
          tail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, tail).toBe('spdx-expression')
      expect(response.spdxExpression, tail).toBe('MIT')
      expect(response.message, tail).toContain(
        'SPDX license identifier detected',
      )
      expect(response.results[0], tail).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }
  })

  it('keeps declared full bodies ahead of later third-party license restrictions', () => {
    for (const tail of [
      'Apache License 2.0 for non-commercial use only (parser dependency)',
      'Licensed under Apache License 2.0 for non-commercial use only (bundled dependency)',
      'This project includes a third party library. This library is restricted to internal use only. The library is licensed under Apache License 2.0 for non-commercial use only',
      'This project bundles several third-party fonts. They are licensed under their own terms. Redistribution prohibited.',
      'This project uses several bundled fonts. See LICENSE for details. Redistribution prohibited.',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' +
          String.fromCharCode(10, 10) +
          (byId.get('MIT') || '') +
          String.fromCharCode(10, 10) +
          tail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, tail).toBe('spdx-expression')
      expect(response.spdxExpression, tail).toBe('MIT')
      expect(response.message, tail).toContain(
        'SPDX license identifier detected',
      )
      expect(response.results[0], tail).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }
  })

  it('does not return Exact when SPDX identifiers conflict with named headers', () => {
    for (const header of [
      'Licensed under Apache License 2.0',
      'Apache License 2.0',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' + String.fromCharCode(10, 10) + header,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, header).toBe('mixed-license-text')
      expect(response.spdxExpression, header).toBe('MIT')
      expect(response.message, header).toContain('conflicts')
      expect(response.results[0], header).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Likely',
      })
      expect(
        response.results.some(
          (result) =>
            result.licenseId === 'MIT' && result.confidence === 'Exact',
        ),
        header,
      ).toBe(false)
    }
  })

  it('does not let named headers hide conflicting full license bodies', () => {
    const response = rankLicenses(
      'MIT License' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).toContain('conflicts')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it('does not suppress conflicts between license labels and named body headers', () => {
    for (const testCase of [
      {
        body: 'This project is licensed under Apache License 2.0',
        licenseId: 'Apache-2.0',
      },
      {
        body: 'This project is licensed under the ISC License',
        licenseId: 'ISC',
      },
    ]) {
      const response = rankLicenses(
        'License: MIT' + String.fromCharCode(10, 10) + testCase.body,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, testCase.body).toBe('mixed-license-text')
      expect(response.message, testCase.body).toContain('conflicts')
      expect(response.results[0], testCase.body).toMatchObject({
        licenseId: testCase.licenseId,
        confidence: 'Likely',
      })
      expect(
        response.results.some(
          (result) =>
            result.licenseId === 'MIT' && result.confidence === 'Exact',
        ),
        testCase.body,
      ).toBe(false)
    }
  })

  it('does not return Exact when SPDX identifiers have restrictive labels', () => {
    for (const label of [
      'License: Non-commercial',
      'License: Personal use only',
      'License: This project has a commercial license only available upon request',
      "License: This project's license is commercial license only available upon request",
      'License:\nCommercial license only available upon request',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' + String.fromCharCode(10) + label,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, label).toBe('mixed-license-text')
      expect(response.results, label).toHaveLength(0)
      expect(response.message, label).toContain('restrictive license text')
    }
  })

  it('does not return Exact when SPDX identifiers have restrictive named bodies', () => {
    for (const body of [
      'Licensed under the MIT License for non-commercial use only',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'for non-commercial use only',
      'License: MIT for internal use only',
      'Licensed under the MIT License for educational use only',
      'Licensed under the MIT License for nonprofit use only',
      'Licensed under the MIT License for non-profit use only',
      'Licensed under the MIT License for non profit use only',
      'Licensed under the MIT License for research use only',
      'Licensed under the MIT License for academic use only',
      'Licensed under the MIT License. For non-commercial use only',
      'Licensed under the MIT License. See LICENSE for details. For non-commercial use only',
      'Licensed under the MIT License. See LICENSE for details' +
        String.fromCharCode(10) +
        'For non-commercial use only',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'Personal use only',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'This project is for personal use only',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not redistribute this software.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not redistribute this software. You may not use this file except in compliance with the License.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You must not sublicense this software.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use this software.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You must not use this file.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'This software may not be redistributed.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'This software must not be sublicensed.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'This software may not be used.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'This software cannot be used.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'This software can not be used.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'This file must not be used.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'This software cannot be redistributed.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You cannot copy this software.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You can not distribute this software.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        "You can't sublicense this software.",
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use or redistribute this software.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use the trademark or redistribute this software.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use the trademark, redistribute this software.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use the trademark or the software.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'This software and trademark may not be used.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'This software, name, and logo may not be used.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'This software, project name, and logo may not be used.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use the project name, logo, or software.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use the project name, logo, copy, or distribute the software.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use the project name, logo, or copy the software.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use it or redistribute it.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use it or reproduce it.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use it or sublicense it.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use, copy, modify, or sublicense this software.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use, reproduce, modify, or distribute the software.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use these files.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use my software.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use it.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use them.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use this tool.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use this app.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use this repo.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use this cli.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'Do not use.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'Do not use for commercial purposes.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use for documentation purposes.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use except under a commercial license.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You must not use except under a commercial license.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use commercially.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use this software commercially except in compliance with the License.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use this software for commercial purposes except in compliance with the License.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'This software cannot be used commercially except in compliance with the License.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You cannot use this software for commercial purposes except in compliance with the License.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You shall not redistribute this software.',
      'Licensed under the MIT License' +
        String.fromCharCode(10) +
        'You may not use this software except in compliance with a separate commercial license.',
      'MIT License' +
        String.fromCharCode(10) +
        'Copyright (c) 2026 Example' +
        String.fromCharCode(10) +
        'Permission is hereby granted for non-commercial use only',
      'This project is licensed under MIT. But not for commercial use',
      'This project uses MIT. But not for commercial use',
      'This project has MIT for non-commercial use only',
      'This project is licensed under MIT however for non-commercial use only',
      'This project uses MIT however for non-commercial use only',
      'This project uses MIT pad0 for non-commercial use only',
      'This project is licensed under MIT pad0 for non-commercial use only',
      'This project is licensed under MIT although for non-commercial use only',
      'This project is licensed under MIT though for non-commercial use only',
      'This project is under MIT. But not for commercial use',
      'This project is licensed under MIT. However, for non-commercial use only',
      'This project is licensed under MIT. But only for internal use',
      'This project is licensed under MIT. For internal only',
      'This project is licensed under MIT. However, for commercial distribution only',
      'This project is licensed under MIT. Use is restricted to internal use',
      'This project is licensed under MIT. The use is restricted to internal use',
      'This project is licensed under MIT. Usage is restricted to internal use',
      'This project is licensed under MIT. Distribution is restricted to internal use',
      'This project is licensed under MIT. Commercial use is restricted to internal use',
      'This project is licensed under MIT. Commercial distribution is restricted to internal use',
      'This project is licensed under MIT. It has no third-party dependencies. Commercial use is restricted to internal use',
      'This project is licensed under MIT. It ships without bundled assets. Commercial use is restricted to internal use',
      'This library is restricted to internal use. This project is licensed under MIT',
      'This package is restricted to internal use. This project is licensed under MIT',
      'The module is restricted to internal use. This project is licensed under MIT',
      'This project is licensed under MIT. The bundled parser is only for internal use. Commercial use of this project is restricted to internal use',
      'This project is licensed under MIT. Additional terms apply for non-commercial use only',
      'This project is licensed under MIT. The bundled parser which we integrated long ago and have maintained across dozens of releases spanning several years is provided for non-commercial use only and commercial use of this project is restricted to internal use',
      'This project is licensed under MIT. It is restricted to internal use',
      'This project is licensed under MIT. It has been restricted to internal use',
      'This project is licensed under MIT. They have been restricted to internal use',
      'This project is licensed under MIT. This package is restricted to internal use',
      'This project is licensed under MIT. This code is restricted to internal use',
      'This project is licensed under MIT. The main code is restricted to internal use',
      'This project is licensed under MIT. The primary library is restricted to internal use',
      'This project is licensed under MIT. The primary component is restricted to internal use',
      'This project is licensed under MIT. The main module is restricted to internal use',
      'This project is licensed under MIT. This module is restricted to internal use',
      'This project is licensed under MIT. This parser is restricted to internal use',
      'This project is licensed under MIT. This helper is restricted to internal use',
      'This project is licensed under MIT. This component is restricted to internal use',
      'This project is licensed under MIT. This plugin is restricted to internal use',
      'This project is licensed under MIT. This extension is restricted to internal use',
      'This project is licensed under MIT. The software has been restricted to internal use',
      'This project is licensed under MIT. The dependency is only for internal use. This package is restricted to internal use',
      'This project is licensed under MIT. The dependency is only for internal use. The package is restricted to internal use',
      'This project is licensed under MIT. The dependency is only for internal use. That package is restricted to internal use',
      'This project is licensed under MIT but the bundled parser is only for internal use and this package is restricted to internal use',
      'This project includes a bundled parser licensed under Apache License 2.0 for non-commercial use only, but this project is licensed under MIT for non-commercial use only',
      'This project includes a third party library. This library is restricted to internal use only. This project is licensed under MIT for non-commercial use only',
      'This project is licensed under MIT. For commercial use only',
      'This project is licensed under MIT. For testing use only',
      'This project is licensed under MIT. For trial use only',
      'This project is licensed under MIT. Demo use only',
      'This project is licensed under MIT. Commercial use only',
      'This project is licensed under MIT. Commercial license only',
      'This project is licensed under MIT. Documentation license only',
      'This project is licensed under MIT. Internal license only',
      'This project is licensed under MIT. For commercial license only',
      'This project is licensed under MIT. Non commercial license only',
      'This project has a commercial license only.',
      'This project has a commercial license only available upon request.',
      'This project has a commercial license only, contact us for terms.',
      'This project has an internal license only.',
      'This project has a documentation license only.',
      'This project is under a commercial license only.',
      'This project is licensed under a commercial license only.',
      'This project is under the terms of a commercial license only.',
      'The project license is commercial license only.',
      "This project's license is commercial license only available upon request.",
      'This component has a commercial license only.',
      'The component has a commercial license only.',
      'Notes: Commercial license only',
      'Notes: Commercial license only available upon request',
      'Project notice: Commercial license only',
      'Project notice: Commercial license only available upon request',
      'This project is licensed under MIT. No commercial use',
      'This project is licensed under MIT. No redistribution',
      'This project is licensed under MIT. Private use only',
      'This project is licensed under MIT. Educational use only',
      'This project is licensed under MIT. Nonprofit use only',
      'This project is licensed under MIT. Non-profit use only',
      'This project is licensed under MIT. Research use only',
      'This project is licensed under MIT. Academic use only',
      'Non-commercial use only',
      'Commercial license only',
      'Documentation license only',
      'Internal license only',
      'For commercial license only',
      'Non commercial license only',
      'Commercial license only available upon request, internal use only',
      'Commercial license only available upon request for internal use',
      'Commercial license only available upon request to commercial customers only',
      'Commercial license only available upon request to internal users only',
      'Commercial license only available upon request from sales to commercial customers only',
      'Commercial license only available upon request by email to internal users only',
      'Internal use only',
      'Evaluation use only',
      'Educational use only',
      'Nonprofit use only',
      'Non-profit use only',
      'Research use only',
      'Academic use only',
      'Testing use only',
      'Trial use only',
      'Demo use only',
      'No commercial use',
      'No redistribution',
      'This project includes a third party dependency. The package is licensed under Apache License 2.0 for non-commercial use only',
      'This project includes a third party dependency. This package is licensed under Apache License 2.0 for non-commercial use only',
      'This project is licensed under MIT. However, use is limited to internal use',
      'This project is licensed under MIT. Use has been restricted to internal use',
      'Licensed under Apache License 2.0 for non-commercial use only',
      'Licensed under the MIT License for non-commercial use only for this package',
      'Licensed under the MIT License for non-commercial use only for this library',
      'Licensed under the MIT License for non-commercial use only for this parser module',
      'MIT for non-commercial use only',
      'MIT with use restricted to internal use',
      'MIT is restricted to internal use',
      'MIT internal use only',
      'The MIT License for non-commercial use only',
      'The main code is under the MIT License for non-commercial use only',
      'This project uses MIT for non-commercial use only',
      'This project is under MIT for non-commercial use only as a browser extension',
      'This project is under MIT for non-commercial use only as a bundled parser',
      'This project is under MIT for non-commercial use only as a bundled dependency',
      'This project is under MIT for non-commercial use only as a third party component',
      'Licensed under the MIT License for non-commercial use only. Third-party dependencies are listed separately',
      Array.from({ length: 20 }, (_, index) => 'notice' + index).join(' ') +
        ' This project uses MIT for non-commercial use only',
      Array.from({ length: 70 }, (_, index) => 'notice' + index).join(' ') +
        ' This project uses MIT for non-commercial use only',
      'This project uses MIT ' +
        Array.from({ length: 70 }, (_, index) => 'gap' + index).join(' ') +
        ' for non-commercial use only',
      'This project uses MIT ' +
        Array.from({ length: 135 }, (_, index) => 'gap' + index).join(' ') +
        ' for non-commercial use only',
      'This project uses MIT for non-commercial use only ' +
        Array.from({ length: 55 }, (_, index) => 'context' + index).join(' '),
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' + String.fromCharCode(10, 10) + body,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, body).toBe('mixed-license-text')
      expect(response.spdxExpression, body).toBe('MIT')
      expect(response.message, body).toContain('restrictive license text')
      expect(response.results, body).toHaveLength(0)
    }
  })

  it('keeps clean SPDX header bodies ahead of later third-party restrictions', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: Apache-2.0' +
        String.fromCharCode(10, 10) +
        'This project is licensed under the Apache License 2.0. The bundled parser which we integrated long ago and have maintained across dozens of releases spanning several years is provided for non-commercial use only.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('spdx-expression')
    expect(response.spdxExpression).toBe('Apache-2.0')
    expect(response.message).toContain('SPDX license identifier detected')
    expect(response.results[0]).toMatchObject({
      licenseId: 'Apache-2.0',
      confidence: 'Exact',
    })
  })

  it('keeps third-party all-rights notices from conflicting with SPDX headers', () => {
    for (const body of [
      'This project includes a third-party font. All rights reserved.',
      'This project includes a third-party font (all rights reserved).',
      'This project includes a third-party font that is all rights reserved.',
      'This project includes a third-party font. It is all rights reserved.',
      'This project bundles a font that is all rights reserved.',
      'This project bundles libraries that have all rights reserved.',
      'This project bundles a dependency. All rights reserved.',
      'This project includes external code. All rights reserved.',
      'Dependencies are all rights reserved.',
      'Components have all rights reserved.',
      "All rights reserved by this project's dependencies.",
      'All rights reserved by this project’s dependencies.',
      "All rights reserved by these files' dependencies.",
      'All rights reserved by these files’ dependencies.',
      'This project has no third-party fonts; dependencies are all rights reserved.',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' + String.fromCharCode(10, 10) + body,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, body).toBe('spdx-expression')
      expect(response.spdxExpression, body).toBe('MIT')
      expect(response.message, body).toContain(
        'SPDX license identifier detected',
      )
      expect(response.results[0], body).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }
  })

  it('keeps third-party license-only notices from conflicting with SPDX headers', () => {
    for (const body of [
      'Third-party notices' +
        String.fromCharCode(10) +
        'Commercial license only',
      'Third-party notices Commercial license only',
      'Third-party notices' +
        String.fromCharCode(10) +
        'AcmeParser component has a commercial license only.',
      'Third-party notices' +
        String.fromCharCode(10) +
        'This component has a commercial license only.',
      'Third-party notices' +
        String.fromCharCode(10) +
        'License: Commercial license only.',
      'This project bundles a third-party parser that has a commercial license only.',
      'This project includes a parser that has a commercial license only.',
      'This project includes the library that has a commercial license only.',
      'This project includes a module which is a commercial license only.',
      'This project includes AcmeParser component that has a commercial license only.',
      'This project includes AcmeParser component which has a commercial license only.',
      'This project includes a third-party parser with a commercial license only.',
      'This project includes a third-party parser under a commercial license only.',
      'This project includes a third-party parser under the terms of a commercial license only.',
      'AcmeParser component has a commercial license only.',
      'The AcmeParser component has a commercial license only.',
      'Package: AcmeParser' +
        String.fromCharCode(10) +
        'Commercial license only',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' + String.fromCharCode(10, 10) + body,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, body).toBe('spdx-expression')
      expect(response.spdxExpression, body).toBe('MIT')
      expect(response.message, body).toContain(
        'SPDX license identifier detected',
      )
      expect(response.results[0], body).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }
  })

  it('keeps restrictive dependency notes from conflicting with SPDX headers', () => {
    for (const body of [
      'The dependency is proprietary.',
      'This project has a proprietary dependency.',
      'This project has a proprietary runtime dependency.',
      'This project includes a proprietary dependency.',
      'This project includes a closed source optional dependency.',
      'Dependencies may be proprietary.',
      'Includes a proprietary dependency.',
      'Some dependencies use proprietary licenses.',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' + String.fromCharCode(10, 10) + body,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, body).toBe('spdx-expression')
      expect(response.spdxExpression, body).toBe('MIT')
      expect(response.message, body).toContain(
        'SPDX license identifier detected',
      )
      expect(response.results[0], body).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }
  })

  it('rejects SPDX headers with project restrictions after dependency notes', () => {
    for (const body of [
      'This project has a proprietary dependency and is proprietary.',
      'This project includes a proprietary dependency but remains closed source.',
      'This project has a proprietary dependency; it remains proprietary.',
      'This project has a proprietary dependency. It remains proprietary.',
      'This project has a proprietary dependency. Private use only.',
      'This project has a proprietary dependency. This software may not be used.',
      'This project has a proprietary dependency. It is not licensed under MIT.',
      'This project has a proprietary dependency. This source is not open source.',
      'This project has a proprietary dependency and is not licensed under MIT.',
      'This project has a proprietary dependency and is not open source.',
      'This project has a proprietary dependency and is not free software.',
      'This project has a proprietary dependency and is under no open source license.',
      'Intro paragraph.' +
        String.fromCharCode(10) +
        'This project has a proprietary dependency and is proprietary.',
      'This project has a proprietary dependency and no license is granted.',
      'This project has a proprietary dependency and no license or permission is granted.',
      'This project has a proprietary dependency and no license or other permission is granted.',
      'This project has a proprietary dependency. No license is granted, nor permission is granted.',
      'This project has a proprietary dependency and permission is not granted.',
      'The dependency is proprietary.' +
        String.fromCharCode(10) +
        'Private use only.',
      'This project and its dependencies are private.',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' + String.fromCharCode(10, 10) + body,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, body).toBe('mixed-license-text')
      expect(response.spdxExpression, body).toBe('MIT')
      expect(response.message, body).toContain('restrictive license text')
      expect(response.results, body).toHaveLength(0)
    }
  })

  it('falls back to named headers in malformed SPDX lines', () => {
    for (const [input, licenseId] of [
      ['SPDX-License-Identifier: Apache License 2.0', 'Apache-2.0'],
      ['SPDX-License-Identifier: Apache License, Version 2.0', 'Apache-2.0'],
      [
        'SPDX-License-Identifier: Apache License 2.0 (Apache-2.0)',
        'Apache-2.0',
      ],
      ['SPDX-License-Identifier: The Apache License 2.0', 'Apache-2.0'],
      ['SPDX-License-Identifier: The MIT License', 'MIT'],
      ['<!-- SPDX-License-Identifier: The MIT License -->', 'MIT'],
      [
        'SPDX-License-Identifier: Apache License 2.0' +
          String.fromCharCode(10) +
          'SPDX-License-Identifier: Apache License 2.0',
        'Apache-2.0',
      ],
      ['SPDX-License-Identifier: The Unlicense', 'Unlicense'],
    ] as const) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('license-header')
      expect(response.message, input).toContain(
        'License candidates ranked by explicit header wording.',
      )
      expect(response.results[0], input).toMatchObject({
        licenseId,
        confidence: 'Likely',
      })
    }

    const conflictingMalformedHeadersResponse = rankLicenses(
      'SPDX-License-Identifier: Apache License 2.0' +
        String.fromCharCode(10) +
        'SPDX-License-Identifier: MIT License',
      licenses,
      { includeDiffs: false },
    )
    expect(conflictingMalformedHeadersResponse.inputType).toBe('unknown')
    expect(conflictingMalformedHeadersResponse.message).toContain('Unknown')
    expect(conflictingMalformedHeadersResponse.results).toHaveLength(0)
  })

  it('does not hide body headers after malformed SPDX title fallbacks', () => {
    for (const [input, licenseId] of [
      [
        'SPDX-License-Identifier: The MIT License' +
          String.fromCharCode(10) +
          'Apache License 2.0',
        'Apache-2.0',
      ],
      [
        'SPDX-License-Identifier: Apache License 2.0' +
          String.fromCharCode(10) +
          'MIT License',
        'MIT',
      ],
      [
        'SPDX-License-Identifier: The MIT License' +
          String.fromCharCode(10) +
          'BSD 2-Clause "Simplified" License',
        'BSD-2-Clause',
      ],
      [
        '<!-- SPDX-License-Identifier: The MIT License -->' +
          String.fromCharCode(10) +
          'Apache License 2.0',
        'Apache-2.0',
      ],
      [
        '<!-- SPDX-License-Identifier: The MIT License --> Apache License 2.0',
        'Apache-2.0',
      ],
      [
        '<!-- SPDX-License-Identifier: The MIT License /* note */ --> Apache License 2.0',
        'Apache-2.0',
      ],
      [
        '<!-- SPDX-License-Identifier: The MIT License --> Apache License 2.0' +
          String.fromCharCode(10) +
          'Notes',
        'Apache-2.0',
      ],
      [
        '/* SPDX-License-Identifier: The MIT License */ Apache License 2.0',
        'Apache-2.0',
      ],
      [
        '/*' +
          String.fromCharCode(10) +
          ' * SPDX-License-Identifier: The MIT License */' +
          String.fromCharCode(10) +
          'Apache License 2.0',
        'Apache-2.0',
      ],
    ] as const) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('mixed-license-text')
      expect(response.message, input).toContain(
        'Malformed SPDX identifier ignored',
      )
      expect(response.results[0]?.licenseId, input).toBe(licenseId)
    }
  })

  it('does not let body header fallbacks hide restrictive malformed SPDX bodies', () => {
    for (const input of [
      '<!-- SPDX-License-Identifier: The MIT License --> Private use only.' +
        String.fromCharCode(10) +
        'Apache License 2.0',
      'SPDX-License-Identifier: The MIT License' +
        String.fromCharCode(10) +
        'Private use only.' +
        String.fromCharCode(10) +
        'Apache License 2.0',
      'SPDX-License-Identifier: Private use only.' +
        String.fromCharCode(10) +
        'Apache License 2.0',
      'SPDX-License-Identifier: The MIT License Private use only.' +
        String.fromCharCode(10) +
        'Apache License 2.0',
      'SPDX-License-Identifier: MIT License (private use only)' +
        String.fromCharCode(10) +
        'Apache License 2.0',
      'SPDX-License-Identifier: MIT License (for internal use only)' +
        String.fromCharCode(10) +
        'Apache License 2.0',
      'SPDX-License-Identifier: MIT (private (nested) use only)' +
        String.fromCharCode(10) +
        'Apache License 2.0',
      'SPDX-License-Identifier: MIT License (Apache-2.0) (private use only)' +
        String.fromCharCode(10) +
        'Apache License 2.0',
      '<!-- SPDX-License-Identifier: MIT License (private use only) --> Apache License 2.0',
      '/* SPDX-License-Identifier: MIT License (private use only) */ Apache License 2.0',
      '<!-- SPDX-License-Identifier: MIT (license for internal use only) --> Apache License 2.0',
      '<!-- SPDX-License-Identifier: MIT; Private use only. --> Apache License 2.0',
      '/* SPDX-License-Identifier: MIT; Private use only. */ Apache License 2.0',
      '<!-- SPDX-License-Identifier: Private use only. --> Apache License 2.0',
      '/* SPDX-License-Identifier: Private use only */ Apache License 2.0',
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('mixed-license-text')
      expect(response.results, input).toHaveLength(0)
      expect(response.message, input).toContain('restrictive license text')
    }
  })

  it('does not use third-party body headers after malformed SPDX prefixes', () => {
    for (const input of [
      'SPDX-License-Identifier: see LICENSE file' +
        String.fromCharCode(10, 10) +
        'This project includes a bundled parser. It is licensed under Apache License 2.0.',
      'SPDX-License-Identifier: The MIT License' +
        String.fromCharCode(10, 10) +
        'This project includes a bundled parser. It is licensed under Apache License 2.0.',
      'SPDX-License-Identifier: Apache License 2.0' +
        String.fromCharCode(10, 10) +
        'This project includes a bundled parser. It is licensed under MIT License.',
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('unknown')
      expect(response.results, input).toHaveLength(0)
      expect(response.message, input).toContain('Unknown')
    }
  })

  it('flags restrictive malformed SPDX wrappers without a body', () => {
    for (const input of [
      '<!-- SPDX-License-Identifier: MIT (private use only) -->',
      '/* SPDX-License-Identifier: MIT (private use only) */',
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('mixed-license-text')
      expect(response.results, input).toHaveLength(0)
      expect(response.message, input).toContain('restrictive license text')
    }
  })

  it('keeps conventional copyright all-rights notices after SPDX headers', () => {
    for (const tail of [
      '',
      String.fromCharCode(10) + 'See LICENSE for details',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' +
          String.fromCharCode(10) +
          'Copyright 2026 Example' +
          String.fromCharCode(10) +
          'All rights reserved' +
          tail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, tail).toBe('spdx-expression')
      expect(response.spdxExpression, tail).toBe('MIT')
      expect(response.message, tail).toContain(
        'SPDX license identifier detected',
      )
      expect(response.results[0], tail).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }
  })

  it('rejects restrictions attached to copyright all-rights notices after SPDX headers', () => {
    for (const body of [
      'Copyright 2026 Example All rights reserved for non-commercial use only',
      'Copyright 2026 Example All rights reserved Commons Clause applies',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' + String.fromCharCode(10) + body,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, body).toBe('mixed-license-text')
      expect(response.spdxExpression, body).toBe('MIT')
      expect(response.message, body).toContain('restrictive license text')
      expect(response.results, body).toHaveLength(0)
    }
  })

  it('does not let project package wording hide later rights-reserved restrictions', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10, 10) +
        'This package is licensed under MIT.' +
        String.fromCharCode(10, 10) +
        'All rights reserved.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('MIT')
    expect(response.message).toContain('restrictive license text')
    expect(response.results).toHaveLength(0)
  })

  it('rejects project-owned all-rights notices with third-party context', () => {
    for (const body of [
      'This project includes third-party dependencies, but this project retains all rights reserved.',
      'This project includes third-party dependencies, but the project source is all rights reserved.',
      'This project includes third-party dependencies and is all rights reserved.',
      'This project documents dependencies, all rights reserved.',
      'This project is proprietary; it also bundles third-party code. All rights reserved.',
      'All rights reserved by this project and third-party dependencies.',
      'This project retains all rights reserved and the bundled font which is all rights reserved.',
      'This project source is included here. All rights reserved.',
      'This software may not be embedded elsewhere. All rights reserved.',
      'This project has no third-party dependencies. All rights reserved.',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' + String.fromCharCode(10, 10) + body,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, body).toBe('mixed-license-text')
      expect(response.spdxExpression, body).toBe('MIT')
      expect(response.message, body).toContain('restrictive license text')
      expect(response.results, body).toHaveLength(0)
    }
  })

  it('rejects project-owned all-rights label suffixes with third-party context', () => {
    for (const suffix of [
      'All rights reserved by this project and third-party dependencies.',
      "All rights reserved by this project's dependencies. This project is all rights reserved.",
      'This project has no third-party dependencies. All rights reserved.',
    ]) {
      const response = rankLicenses(
        'License: MIT' + String.fromCharCode(10) + suffix,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, suffix).toBe('unknown')
      expect(response.results, suffix).toHaveLength(0)
    }
  })

  it('keeps third-party all-rights label suffixes', () => {
    for (const suffix of [
      'This project includes a font. All rights reserved.',
      'This project includes a third-party font. It is all rights reserved.',
      'This project bundles a font that is all rights reserved.',
      'This project bundles a dependency. All rights reserved.',
      'This project includes a component. All rights reserved.',
      'This project includes a library. All rights reserved.',
      'Dependencies are all rights reserved.',
      'Components have all rights reserved.',
      "All rights reserved by this project's dependencies.",
      'All rights reserved by this project’s dependencies.',
      "All rights reserved by these files' dependencies.",
      'All rights reserved by these files’ dependencies.',
    ]) {
      const response = rankLicenses(
        'License: MIT' + String.fromCharCode(10) + suffix,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, suffix).toBe('license-header')
      expect(response.results[0], suffix).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
    }
  })

  it('keeps benign license continuation boilerplate after clean SPDX headers', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: ISC' +
        String.fromCharCode(10, 10) +
        'Licensed under the ISC License. Provided that the above copyright notice and this permission notice appear in all copies.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('spdx-expression')
    expect(response.spdxExpression).toBe('ISC')
    expect(response.message).toContain('SPDX license identifier detected')
    expect(response.results[0]).toMatchObject({
      licenseId: 'ISC',
      confidence: 'Exact',
    })
  })

  it('does not carry license restrictions onto unrelated follow-up sentences', () => {
    for (const body of [
      'This project is licensed under MIT. The dependency is only for internal use',
      'This project is licensed under MIT. The bundled parser is only for internal use',
      'This project is licensed under MIT. The bundled parser is restricted to internal use only',
      'This project is licensed under MIT however the bundled parser is for internal use only',
      'This project is licensed under MIT but the bundled parser is for internal use only',
      'This project is licensed under MIT but the bundled library is for internal use only',
      'This project is licensed under MIT but the bundled package is for internal use only',
      'This project is licensed under MIT although the bundled parser is for internal use only',
      'This project is licensed under MIT. Tests are only for internal use',
      'This project is licensed under MIT and the bundled parser is only for internal use',
      'This project is licensed under MIT, but includes third-party dependencies for non-commercial use only',
      'This project uses MIT and includes third-party components for internal use only',
      'This dependency uses MIT for non-commercial use only',
      'This component uses MIT for non-commercial use only',
      'This module uses MIT' +
        String.fromCharCode(10) +
        'for non-commercial use only',
      'This project is licensed under MIT and tests are only for internal use',
      'This project is licensed under MIT and documentation is only for internal use',
      'This project is licensed under MIT. For commercial support, contact us',
      'This project is licensed under MIT. Commercial license only available upon request',
      'This project is licensed under MIT. Commercial license only available on request from sales',
      'This project is licensed under MIT. This is not a commercial license only situation',
      'This project is licensed under MIT. This project is not commercial-license-only',
      'This project is licensed under MIT. This project has no commercial-license-only restriction',
      'This project is licensed under MIT. This project is not licensed under a commercial license only',
      'This project is licensed under MIT. See the commercial license only section of our website',
      'This project is licensed under MIT. It is not subject to a commercial license only model',
      'This project is licensed under MIT. Use without commercial license only restrictions',
      'This project is licensed under MIT. This product is clearly not marketed as a commercial license only offering',
      'This project is licensed under MIT. It is never distributed as a commercial license only product',
      'This project is licensed under MIT. This project has never been marketed as a commercial license only product',
      'This project is licensed under MIT. This project has not been distributed as a commercial license only offering',
      'This project is licensed under MIT. This project is not being marketed as a commercial license only product',
      'This project is licensed under MIT. This project is currently not being marketed as a commercial license only product',
      "This project is licensed under MIT. This product isn't marketed as a commercial license only offering",
      'This project is licensed under MIT for commercial reasons documented in the notes only',
      'This project is licensed under MIT. These fonts are restricted to internal use',
      'This project is licensed under MIT. These assets are restricted to internal use',
      'This project is licensed under MIT. These libraries are restricted to internal use',
      'Licensed under the MIT License for commercial support, contact us',
      'This project is licensed under MIT. For internal documentation, see docs/internal.md',
      'This project is licensed under MIT. For internal use cases, see README.',
      'This project is licensed under MIT. For internal usage cases, see README.',
      'This project is licensed under MIT. Only tests are for internal use',
      'This project is licensed under MIT. Only the bundled parser is for internal use',
      'This project is licensed under the MIT License. Except in compliance with the License, redistribute freely',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' + String.fromCharCode(10, 10) + body,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, body).toBe('spdx-expression')
      expect(response.spdxExpression, body).toBe('MIT')
      expect(response.message, body).toContain(
        'SPDX license identifier detected',
      )
      expect(response.results[0], body).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }
  })

  it('does not treat restrictive third-party named bodies as SPDX conflicts', () => {
    for (const body of [
      'The bundled parser is licensed under Apache License 2.0 for non-commercial use only',
      'This project includes a bundled parser. It is licensed under Apache License 2.0 for non-commercial use only',
      'The bundled parser is only for internal use. It is licensed under Apache License 2.0 for non-commercial use only',
      'This project includes a third party parser. The parser is restricted to internal use only',
      'This project includes a third party helper. The helper is restricted to internal use only',
      'This project includes a third party library. The library is restricted to internal use only',
      'This project includes a third party package. The package is restricted to internal use only',
      'This project includes a third party software. The software is restricted to internal use only',
      'This project includes a third party library. This library is restricted to internal use only',
      'This project includes a third party library. This library is restricted to internal use only. The library is licensed under Apache License 2.0 for non-commercial use only',
      'This project includes a third party package. This package is restricted to internal use only',
      'This project includes a third party software. This software is restricted to internal use only',
      'This project includes a third party library. The library is licensed under Apache License 2.0 for non-commercial use only',
      'This project includes a third party package. The package is licensed under Apache License 2.0 for non-commercial use only',
      'This project includes a third party software. The software is licensed under Apache License 2.0 for non-commercial use only',
      'This project includes a third party library. This library is licensed under Apache License 2.0 for non-commercial use only',
      'This project includes a third party package. This package is licensed under Apache License 2.0 for non-commercial use only',
      'This project includes a third party software. This software is licensed under Apache License 2.0 for non-commercial use only',
      'This project includes a bundled parser. Licensed under Apache License 2.0 for non-commercial use only',
      'This project includes a bundled parser. Apache License 2.0 for non-commercial use only',
      'This project includes a bundled parser. Licensed under MIT for non-commercial use only',
      'This project includes a bundled parser. MIT for non-commercial use only',
      'This project includes a bundled parser. It is licensed under Apache License 2.0. But not for commercial use',
      'This project includes a third party library. This is licensed under Apache-2.0.',
      'This project includes a bundled ' +
        'metadata'.repeat(700) +
        ' parser restricted to internal use only',
      'This project includes a bundled parser licensed under Apache License 2.0. But not for commercial use',
      'This project is licensed under MIT. The bundled parser is licensed under Apache License 2.0. But not for commercial use',
      'This project is licensed under MIT. The bundled parser is licensed under Apache License 2.0. This parser is restricted to internal use',
      'The bundled parser is licensed under ISC. MIT for non-commercial use only',
      'This project includes AcmeParser. AcmeParser is licensed under Apache License 2.0 for non-commercial use only',
      'This project includes AcmeParser. AcmeParser has been licensed under Apache License 2.0 for non-commercial use only',
      'This project includes a bundled parser. Its source files are licensed under Apache License 2.0 for non-commercial use only',
      'This project includes a bundled parser. Its source code is licensed under Apache License 2.0 for non-commercial use only',
      'This project includes a bundled parser. The parser source files are licensed under Apache License 2.0 for non-commercial use only',
      'This project is MIT. The bundled parser uses Apache License 2.0 for non-commercial use only',
      'This project is licensed under the Apache License 2.0. The bundled parser which we integrated long ago and have maintained across dozens of releases spanning several years is provided for non-commercial use only',
      'Apache License 2.0 for non-commercial use only continues to be the license for the bundled parser component',
      'Apache License 2.0 for non-commercial use only (parser dependency)',
      'Licensed under Apache License 2.0 for non-commercial use only (bundled dependency)',
      'This project uses AcmeParser under Apache License 2.0 for non-commercial use only as a parser dependency',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' + String.fromCharCode(10, 10) + body,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, body).toBe('spdx-expression')
      expect(response.spdxExpression, body).toBe('MIT')
      expect(response.message, body).toContain(
        'SPDX license identifier detected',
      )
      expect(response.results[0], body).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }
  })

  it('does not treat technical phrases starting with license IDs as SPDX conflicts', () => {
    for (const body of [
      'Zlib compression is restricted to internal use',
      'ISC networking code is restricted to internal use',
      'Apache License 2.0 compression is restricted to internal use',
      'Licensed under Apache License 2.0 compression is restricted to internal use',
      'This project uses Apache License 2.0 compression which is restricted to internal use',
      'This project uses Zlib compression which is restricted to internal use',
      'This project uses Zlib compression only for internal data',
      'Licensed under Zlib compression library which is restricted to internal use',
      'This project includes ISC networking code restricted to internal use',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' + String.fromCharCode(10, 10) + body,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, body).toBe('spdx-expression')
      expect(response.spdxExpression, body).toBe('MIT')
      expect(response.message, body).toContain(
        'SPDX license identifier detected',
      )
      expect(response.results[0], body).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }
  })

  it('detects SPDX conflicts in inline and diluted bodies', () => {
    const apache = byId.get('Apache-2.0') || ''
    const mit = byId.get('MIT') || ''
    const mitWithHolder = mit.replace(
      '<year> <copyright holders>',
      '2026 Example Corporation',
    )
    const separator = String.fromCharCode(10, 10)
    const cases = [
      {
        text:
          '/* SPDX-License-Identifier: MIT */ ' + apache.split(/\s+/).join(' '),
        declared: 'MIT',
        expected: 'Apache-2.0',
        confidence: 'Exact',
      },
      {
        text:
          'SPDX-License-Identifier: MIT' +
          separator +
          (byId.get('WTFPL') || ''),
        declared: 'MIT',
        expected: 'WTFPL',
        confidence: 'Exact',
      },
      {
        text: 'SPDX-License-Identifier: Apache-2.0' + separator + mitWithHolder,
        declared: 'Apache-2.0',
        expected: 'MIT',
        confidence: 'Likely',
      },
      {
        text:
          'SPDX-License-Identifier: Apache-2.0' +
          separator +
          mit +
          separator +
          Array.from({ length: 300 }, (_, index) => 'projectword' + index).join(
            ' ',
          ),
        declared: 'Apache-2.0',
        expected: 'MIT',
        confidence: 'Possible',
      },
      {
        text:
          'SPDX-License-Identifier: Apache-2.0' +
          separator +
          mit +
          separator +
          apache,
        declared: 'Apache-2.0',
        expected: 'MIT',
        confidence: 'Possible',
      },
      {
        text:
          'SPDX-License-Identifier: Apache-2.0' +
          separator +
          apache +
          separator +
          mit,
        declared: 'Apache-2.0',
        expected: 'MIT',
        confidence: 'Possible',
      },
    ]

    for (const testCase of cases) {
      const response = rankLicenses(testCase.text, licenses, {
        includeDiffs: false,
      })

      expect(response.inputType, testCase.expected).toBe('mixed-license-text')
      expect(response.spdxExpression, testCase.expected).toBe(testCase.declared)
      expect(response.message, testCase.expected).toContain('conflicts')
      expect(response.results[0], testCase.expected).toMatchObject({
        licenseId: testCase.expected,
        confidence: testCase.confidence,
      })
      expect(
        response.results.some(
          (result) =>
            result.licenseId === testCase.declared &&
            result.confidence === 'Exact',
        ),
        testCase.expected,
      ).toBe(false)
    }
  })

  it('uses body GNU context for SPDX conflicts', () => {
    const separator = String.fromCharCode(10, 10)
    const cases = [
      {
        text:
          'SPDX-License-Identifier: GPL-3.0-only' +
          separator +
          (byId.get('AGPL-3.0-only') || ''),
        expectedPrefix: 'AGPL-3.0-',
      },
      {
        text:
          'SPDX-License-Identifier: GPL-3.0-only' +
          separator +
          (byId.get('LGPL-3.0-only') || ''),
        expectedPrefix: 'LGPL-3.0-',
      },
      {
        text:
          'SPDX-License-Identifier: GPL-2.0-only' +
          separator +
          (byId.get('LGPL-2.1-only') || ''),
        expectedPrefix: 'LGPL-2.1-',
      },
      {
        text:
          'SPDX-License-Identifier: GPL-2.0-only' +
          separator +
          (byId.get('GPL-3.0-only') || ''),
        expectedPrefix: 'GPL-3.0-',
      },
    ]

    for (const testCase of cases) {
      const response = rankLicenses(testCase.text, licenses, {
        includeDiffs: false,
      })

      expect(response.inputType, testCase.expectedPrefix).toBe(
        'mixed-license-text',
      )
      expect(response.message, testCase.expectedPrefix).toContain('conflicts')
      expect(
        response.results[0]?.licenseId.startsWith(testCase.expectedPrefix),
        testCase.expectedPrefix,
      ).toBe(true)
      expect(response.results[0]?.confidence, testCase.expectedPrefix).toBe(
        'Possible',
      )
      expect(
        response.results[0]?.flags.needsManualReview,
        testCase.expectedPrefix,
      ).toBe(true)
    }
  })

  it('does not exempt explicit GNU counterpart notices from SPDX conflicts', () => {
    const separator = String.fromCharCode(10, 10)
    for (const testCase of [
      {
        declared: 'GPL-2.0-only',
        notice: 'GNU General Public License version 2 or later',
        body: byId.get('GPL-2.0-only') || '',
        expected: 'GPL-2.0-or-later',
      },
      {
        declared: 'GPL-2.0-or-later',
        notice: 'GNU General Public License version 2 only',
        body: byId.get('GPL-2.0-only') || '',
        expected: 'GPL-2.0-only',
      },
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: ' +
          testCase.declared +
          separator +
          testCase.notice +
          separator +
          testCase.body,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, testCase.expected).toBe('mixed-license-text')
      expect(response.spdxExpression, testCase.expected).toBe(testCase.declared)
      expect(response.message, testCase.expected).toContain('conflicts')
      expect(response.results[0], testCase.expected).toMatchObject({
        licenseId: testCase.expected,
      })
    }
  })

  it('does not return Exact for unsupported compound SPDX expressions', () => {
    expect(
      rankLicenses('SPDX-License-Identifier: MIT OR Not-A-License', licenses),
    ).toMatchObject({
      inputType: 'spdx-expression',
      results: [],
    })
    expect(
      rankLicenses(
        'SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception',
        licenses,
      ),
    ).toMatchObject({
      inputType: 'spdx-expression',
      results: [],
    })
    expect(
      rankLicenses(
        'SPDX-License-Identifier: GPL-2.0-only WITH SHL-2.0',
        licenses,
      ),
    ).toMatchObject({
      inputType: 'spdx-expression',
      results: [],
    })
    expect(
      rankLicenses(
        'SPDX-License-Identifier: DocumentRef-example:LicenseRef-Custom',
        licenses,
      ),
    ).toMatchObject({
      inputType: 'spdx-expression',
      spdxExpression: 'DocumentRef-example:LicenseRef-Custom',
      results: [],
    })
    expect(
      rankLicenses(
        'SPDX-License-Identifier: Classpath-exception-2.0',
        licenses,
      ),
    ).toMatchObject({
      inputType: 'unknown',
      results: [],
    })
    expect(
      rankLicenses(
        'SPDX-License-Identifier: MIT WITH LicenseRef-Custom',
        licenses,
      ),
    ).toMatchObject({
      inputType: 'unknown',
      results: [],
    })
    expect(
      rankLicenses(
        'SPDX-License-Identifier: LicenseRef-Custom+Exception',
        licenses,
      ),
    ).toMatchObject({
      inputType: 'unknown',
      results: [],
    })
    expect(
      rankLicenses(
        'SPDX-License-Identifier: MIT AND Classpath-exception-2.0',
        licenses,
      ),
    ).toMatchObject({
      inputType: 'unknown',
      results: [],
    })
    expect(
      rankLicenses('Apache-2.0 WITH LLVM-exception', licenses),
    ).toMatchObject({
      inputType: 'spdx-expression',
      results: [],
    })
    expect(rankLicenses('(MIT OR Apache-2.0)', licenses)).toMatchObject({
      inputType: 'spdx-expression',
      spdxExpression: '(MIT OR Apache-2.0)',
      results: [],
    })
    expect(
      rankLicenses('MIT AND (Apache-2.0 OR BSD-2-Clause)', licenses),
    ).toMatchObject({
      inputType: 'spdx-expression',
      spdxExpression: 'MIT AND (Apache-2.0 OR BSD-2-Clause)',
      results: [],
    })
  })

  it('parses SPDX expressions in license label values', () => {
    for (const [input, expression] of [
      ['License: MIT OR Apache-2.0', 'MIT OR Apache-2.0'],
      ['License:\nMIT OR Apache-2.0', 'MIT OR Apache-2.0'],
      ['# License: MIT OR Apache-2.0', 'MIT OR Apache-2.0'],
      ['// License: MIT OR Apache-2.0', 'MIT OR Apache-2.0'],
      ['License-Identifier: MIT OR Apache-2.0', 'MIT OR Apache-2.0'],
      ['Package: demo\nLicense: MIT OR Apache-2.0', 'MIT OR Apache-2.0'],
      ['License: MIT\nLicense: MIT OR Apache-2.0', 'MIT OR Apache-2.0'],
      ['License:\n# comment\nMIT OR Apache-2.0', 'MIT OR Apache-2.0'],
      [
        'License:\n# License: see notes\nMIT OR Apache-2.0',
        'MIT OR Apache-2.0',
      ],
      [
        '// License\n// license of the project is described below\n// MIT OR Apache-2.0',
        'MIT OR Apache-2.0',
      ],
      ['License:\n/* comment */\nMIT OR Apache-2.0', 'MIT OR Apache-2.0'],
      [
        'License:\n/* License: see notes */\nMIT OR Apache-2.0',
        'MIT OR Apache-2.0',
      ],
      ['License:\n/*\ncomment\n*/\nMIT OR Apache-2.0', 'MIT OR Apache-2.0'],
      [
        'License:\n/*\n * License: see notes\n */\nMIT OR Apache-2.0',
        'MIT OR Apache-2.0',
      ],
      ['/* License:\n * MIT OR Apache-2.0\n */', 'MIT OR Apache-2.0'],
      ['License:\n/* comment */ MIT OR Apache-2.0', 'MIT OR Apache-2.0'],
      ['License:\n/* still open\n*/ MIT OR Apache-2.0', 'MIT OR Apache-2.0'],
      [
        '#!/bin/sh\nLicense:\n# comment\nMIT OR Apache-2.0',
        'MIT OR Apache-2.0',
      ],
      ['License: MIT OR Not-A-License', 'MIT OR Not-A-License'],
      ['Project license: MIT AND Apache-2.0', 'MIT AND Apache-2.0'],
      [
        'License identifier\nApache-2.0 WITH LLVM-exception',
        'Apache-2.0 WITH LLVM-exception',
      ],
    ] as const) {
      const response = rankLicenses(input, licenses)

      expect(response.inputType, input).toBe('spdx-expression')
      expect(response.spdxExpression, input).toBe(expression)
      expect(response.results, input).toHaveLength(0)
      expect(response.message, input).toContain('SPDX expressions')
    }
  })

  it('stops outer labels at valid nested block-comment labels', () => {
    const response = rankLicenses(
      'License:\n/*\n * License: MIT\n */\nApache-2.0',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBeUndefined()
    expect(response.message).toContain('conflicts')
  })

  it('routes unsupported SPDX IDs in license label values to review', () => {
    for (const [input, expression] of [
      ['License: BSD-4-Clause', 'BSD-4-Clause'],
      ['Project license: GPL-1.0-only', 'GPL-1.0-only'],
      ['License:\nBSD-4-Clause', 'BSD-4-Clause'],
      ['License:\n# comment\nGPL-1.0-only', 'GPL-1.0-only'],
      ['/* License:\n * BSD-4-Clause\n */', 'BSD-4-Clause'],
    ] as const) {
      const response = rankLicenses(input, licenses)

      expect(response.inputType, input).toBe('spdx-expression')
      expect(response.spdxExpression, input).toBe(expression)
      expect(response.results, input).toHaveLength(0)
      expect(response.message, input).toContain('unknown SPDX IDs')
    }
  })

  it('scores supported license text after SPDX OR expressions', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT OR Apache-2.0' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('MIT OR Apache-2.0')
    expect(response.message).toContain('detected license text separately')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })

  it('checks license label SPDX expressions against body text', () => {
    const declaredBodyResponse = rankLicenses(
      'License: MIT OR Apache-2.0' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || ''),
      licenses,
      { includeDiffs: false },
    )
    expect(declaredBodyResponse.inputType).toBe('mixed-license-text')
    expect(declaredBodyResponse.spdxExpression).toBe('MIT OR Apache-2.0')
    expect(declaredBodyResponse.message).toContain(
      'detected license text separately',
    )
    expect(declaredBodyResponse.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })

    const conflictingBodyResponse = rankLicenses(
      'License: MIT OR Apache-2.0' +
        String.fromCharCode(10, 10) +
        (byId.get('BSD-3-Clause') || ''),
      licenses,
      { includeDiffs: false },
    )
    expect(conflictingBodyResponse.inputType).toBe('mixed-license-text')
    expect(conflictingBodyResponse.spdxExpression).toBe('MIT OR Apache-2.0')
    expect(conflictingBodyResponse.message).toContain('conflicts')
    expect(conflictingBodyResponse.results[0]).toMatchObject({
      licenseId: 'BSD-3-Clause',
      confidence: 'Exact',
    })

    const metadataConflictResponse = rankLicenses(
      'Package: demo' +
        String.fromCharCode(10) +
        'License-Identifier: MIT OR Apache-2.0' +
        String.fromCharCode(10, 10) +
        (byId.get('BSD-3-Clause') || ''),
      licenses,
      { includeDiffs: false },
    )
    expect(metadataConflictResponse.inputType).toBe('mixed-license-text')
    expect(metadataConflictResponse.spdxExpression).toBe('MIT OR Apache-2.0')
    expect(metadataConflictResponse.message).toContain('conflicts')
    expect(metadataConflictResponse.results[0]).toMatchObject({
      licenseId: 'BSD-3-Clause',
      confidence: 'Exact',
    })

    const thirdPartyFullBodyResponse = rankLicenses(
      'License: MIT OR Apache-2.0' +
        String.fromCharCode(10, 10) +
        'Third-party notices' +
        String.fromCharCode(10, 10) +
        (byId.get('BSD-3-Clause') || ''),
      licenses,
      { includeDiffs: false },
    )
    expect(thirdPartyFullBodyResponse.inputType).toBe('spdx-expression')
    expect(thirdPartyFullBodyResponse.spdxExpression).toBe('MIT OR Apache-2.0')
    expect(thirdPartyFullBodyResponse.message).toContain('SPDX expressions')
    expect(thirdPartyFullBodyResponse.results).toHaveLength(0)

    const thirdPartyBlankLineResponse = rankLicenses(
      'Third-party dependencies:' +
        String.fromCharCode(10, 10) +
        'License: MIT OR Apache-2.0' +
        String.fromCharCode(10, 10) +
        (byId.get('BSD-3-Clause') || ''),
      licenses,
      { includeDiffs: false },
    )
    expect(thirdPartyBlankLineResponse.inputType).toBe('mixed-license-text')
    expect(thirdPartyBlankLineResponse.spdxExpression).toBeUndefined()
    expect(thirdPartyBlankLineResponse.message).not.toContain('conflicts')
    expect(thirdPartyBlankLineResponse.results[0]).toMatchObject({
      licenseId: 'BSD-3-Clause',
      confidence: 'Likely',
    })

    const thirdPartyLabelResponse = rankLicenses(
      'Third-party dependencies:' +
        String.fromCharCode(10) +
        'License: MIT OR Apache-2.0' +
        String.fromCharCode(10, 10) +
        (byId.get('BSD-3-Clause') || ''),
      licenses,
      { includeDiffs: false },
    )
    expect(thirdPartyLabelResponse.inputType).toBe('mixed-license-text')
    expect(thirdPartyLabelResponse.spdxExpression).toBeUndefined()
    expect(thirdPartyLabelResponse.message).not.toContain('conflicts')
    expect(thirdPartyLabelResponse.results[0]).toMatchObject({
      licenseId: 'BSD-3-Clause',
      confidence: 'Likely',
    })

    const scopedAwayCompoundLabelResponse = rankLicenses(
      'License: MIT OR Apache-2.0' +
        String.fromCharCode(10) +
        'for docs only' +
        String.fromCharCode(10, 10) +
        (byId.get('BSD-3-Clause') || ''),
      licenses,
      { includeDiffs: false },
    )
    expect(scopedAwayCompoundLabelResponse.inputType).toBe('mixed-license-text')
    expect(scopedAwayCompoundLabelResponse.spdxExpression).toBeUndefined()
    expect(scopedAwayCompoundLabelResponse.message).not.toContain('conflicts')
    expect(scopedAwayCompoundLabelResponse.results[0]).toMatchObject({
      licenseId: 'BSD-3-Clause',
      confidence: 'Likely',
    })

    const scopedAwayMalformedLabelResponse = rankLicenses(
      'License: MIT, Apache-2.0' +
        String.fromCharCode(10) +
        'for docs only' +
        String.fromCharCode(10, 10) +
        (byId.get('BSD-3-Clause') || ''),
      licenses,
      { includeDiffs: false },
    )
    expect(scopedAwayMalformedLabelResponse.inputType).toBe(
      'mixed-license-text',
    )
    expect(scopedAwayMalformedLabelResponse.message).not.toContain(
      'without AND/OR',
    )
    expect(scopedAwayMalformedLabelResponse.results[0]).toMatchObject({
      licenseId: 'BSD-3-Clause',
      confidence: 'Likely',
    })

    const scopedAwayCommentGapResponse = rankLicenses(
      'License:' +
        String.fromCharCode(10) +
        '# for docs only' +
        String.fromCharCode(10) +
        'MIT OR Apache-2.0',
      licenses,
      { includeDiffs: false },
    )
    expect(scopedAwayCommentGapResponse.inputType).toBe('unknown')
    expect(scopedAwayCommentGapResponse.spdxExpression).toBeUndefined()
    expect(scopedAwayCommentGapResponse.results).toHaveLength(0)
  })

  it('rejects non-Apache license headers with official-looking date tails', () => {
    for (const input of [
      'Licensed under MIT License 1 January 2004',
      'Licensed under GPL v2 January 2004',
      'Licensed under Apache License, Version 2.0, February 2025',
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.results, input).toHaveLength(0)
      expect(response.message, input).toContain('Unknown')
    }
  })

  it('rejects malformed SPDX ID lists that include only one body license', () => {
    for (const expression of [
      'MIT, Apache-2.0',
      'MIT; Apache-2.0',
      'MIT / Apache-2.0',
      'MIT, Apache-2.0; internal note',
      'MIT; Apache-2.0; internal note',
    ]) {
      const response = rankLicenses(
        `SPDX-License-Identifier: ${expression}` +
          String.fromCharCode(10, 10) +
          (byId.get('Apache-2.0') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, expression).toBe('mixed-license-text')
      expect(response.message, expression).toContain(
        'Malformed SPDX identifier lists multiple licenses',
      )
      expect(response.results, expression).toHaveLength(0)
    }

    for (const expression of [
      'MIT, Apache-2.0',
      'MIT / Apache-2.0',
      String.fromCharCode(10) + 'MIT, Apache-2.0',
    ]) {
      const response = rankLicenses(
        `License: ${expression}` +
          String.fromCharCode(10, 10) +
          (byId.get('MIT') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, expression).toBe('mixed-license-text')
      expect(response.message, expression).toContain(
        'License label lists multiple licenses without AND/OR; detected license text separately.',
      )
      expect(
        response.results.map((result) => result.licenseId),
        expression,
      ).toContain('MIT')
    }

    const lazyDiffInput =
      'License: MIT, Apache-2.0' +
      String.fromCharCode(10, 10) +
      (byId.get('MIT') || '')
    const eagerDiffResponse = rankLicenses(lazyDiffInput, licenses)
    const lazyDiffResponse = rankLicenses(lazyDiffInput, licenses, {
      includeDiffs: false,
    })
    const eagerDiffResult = eagerDiffResponse.results[0]
    const lazyDiffResult = lazyDiffResponse.results[0]
    if (!eagerDiffResult || !lazyDiffResult) {
      throw new Error('Expected malformed-label body results')
    }

    expect(diffForResult(lazyDiffInput, lazyDiffResult, licenses)).toBe(
      eagerDiffResult.diff,
    )
    expect(
      diffSegmentsForResult(lazyDiffInput, lazyDiffResult, licenses),
    ).toEqual(eagerDiffResult.diffSegments)
    expect(eagerDiffResult.diff).not.toContain('license:')

    const allDeclaredBodyResponse = rankLicenses(
      'License: MIT, Apache-2.0' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || '') +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(allDeclaredBodyResponse.inputType).toBe('mixed-license-text')
    expect(allDeclaredBodyResponse.message).not.toContain('Unknown')
    expect(allDeclaredBodyResponse.message).not.toContain('without AND/OR')
    expect(
      allDeclaredBodyResponse.results.map((result) => result.licenseId),
    ).toEqual(expect.arrayContaining(['MIT', 'Apache-2.0']))

    const allSlashDeclaredBodyResponse = rankLicenses(
      'License: MIT / Apache-2.0' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || '') +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(allSlashDeclaredBodyResponse.inputType).toBe('mixed-license-text')
    expect(allSlashDeclaredBodyResponse.message).not.toContain('Unknown')
    expect(allSlashDeclaredBodyResponse.message).not.toContain('without AND/OR')
    expect(
      allSlashDeclaredBodyResponse.results.map((result) => result.licenseId),
    ).toEqual(expect.arrayContaining(['MIT', 'Apache-2.0']))

    const legacyAliasResponse = rankLicenses(
      'SPDX-License-Identifier: GPL-2.0, MIT' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(legacyAliasResponse.inputType).toBe('mixed-license-text')
    expect(legacyAliasResponse.message).toContain(
      'Malformed SPDX identifier lists multiple licenses',
    )
    expect(legacyAliasResponse.results).toHaveLength(0)
  })

  it('does not treat duplicate legacy aliases as malformed multi-ID SPDX lists', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: GPL-2.0, GPL-2.0' +
        String.fromCharCode(10, 10) +
        (byId.get('GPL-2.0-only') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).not.toContain(
      'Malformed SPDX identifier lists multiple licenses',
    )
    expect(
      response.results.some((result) => result.licenseId === 'GPL-2.0-only'),
    ).toBe(true)
  })

  it('does not report conflicts for malformed lowercase SPDX expressions that include the body license', () => {
    for (const expression of ['Apache-2.0 or MIT!', 'Apache-2.0 and MIT!']) {
      const response = rankLicenses(
        `SPDX-License-Identifier: ${expression}` +
          String.fromCharCode(10, 10) +
          (byId.get('MIT') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, expression).toBe('mixed-license-text')
      expect(response.message, expression).toContain('ignored')
      expect(response.message, expression).not.toContain('conflicts')
      expect(response.results[0], expression).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }
  })

  it('does not treat lowercase SPDX ID suffixes as SPDX operators', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: GPL-2.0-or-later MIT!' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).toContain('conflicts')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })

  it('keeps body matches after unknown SPDX identifiers under manual review', () => {
    for (const expression of [
      'Foo-Bar',
      'LicenseRef-Proprietary',
      'DocumentRef-example:LicenseRef-Custom',
    ]) {
      const response = rankLicenses(
        `SPDX-License-Identifier: ${expression}` +
          String.fromCharCode(10, 10) +
          (byId.get('MIT') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, expression).toBe('mixed-license-text')
      expect(response.spdxExpression, expression).toBe(expression)
      expect(response.message, expression).toContain(
        'detected license text separately',
      )
      expect(response.results[0], expression).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Possible',
        flags: { needsManualReview: true },
      })
      expect(response.results[0]?.explanation, expression).toContain(
        'unsupported IDs',
      )
    }
  })

  it('keeps supported SPDX OR alternatives when prose negates another option', () => {
    for (const [negatedLicense, bodyLicense, expectedConfidence] of [
      ['MIT', 'Apache-2.0', 'Exact'],
      ['Apache-2.0', 'MIT', 'Likely'],
    ] as const) {
      const response = rankLicenses(
        `SPDX-License-Identifier: MIT OR Apache-2.0` +
          String.fromCharCode(10, 10) +
          `This project is not licensed under ${negatedLicense}.` +
          String.fromCharCode(10, 10) +
          (byId.get(bodyLicense) || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, bodyLicense).toBe('mixed-license-text')
      expect(response.spdxExpression, bodyLicense).toBe('MIT OR Apache-2.0')
      expect(response.message, bodyLicense).toContain(
        'detected license text separately',
      )
      expect(response.results[0], bodyLicense).toMatchObject({
        licenseId: bodyLicense,
        confidence: expectedConfidence,
      })
    }
  })

  it('rejects SPDX AND expressions when prose negates one declared license', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT AND Apache-2.0' +
        String.fromCharCode(10, 10) +
        'This project is not licensed under MIT.' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('MIT AND Apache-2.0')
    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('restrictive license text')
  })

  it('does not treat GNU or-later SPDX IDs as OR alternatives when negated', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: GPL-2.0-or-later' +
        String.fromCharCode(10, 10) +
        'This project is not licensed under GPL-2.0-or-later.' +
        String.fromCharCode(10, 10) +
        (byId.get('GPL-2.0-or-later') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('GPL-2.0-or-later')
    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('restrictive license text')
  })

  it('keeps supported SPDX OR alternatives when third-party prose negates another option', () => {
    for (const [negatedLicense, bodyLicense, expectedConfidence] of [
      ['MIT', 'Apache-2.0', 'Exact'],
      ['Apache-2.0', 'MIT', 'Likely'],
    ] as const) {
      const response = rankLicenses(
        `SPDX-License-Identifier: MIT OR Apache-2.0` +
          String.fromCharCode(10, 10) +
          'Third-party notices' +
          String.fromCharCode(10) +
          `This library is not licensed under ${negatedLicense}.` +
          String.fromCharCode(10, 10) +
          (byId.get(bodyLicense) || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, bodyLicense).toBe('mixed-license-text')
      expect(response.spdxExpression, bodyLicense).toBe('MIT OR Apache-2.0')
      expect(response.message, bodyLicense).toContain(
        'detected license text separately',
      )
      expect(response.results[0], bodyLicense).toMatchObject({
        licenseId: bodyLicense,
        confidence: expectedConfidence,
      })
    }
  })

  it('keeps supported SPDX OR alternatives when third-party prose has a generic license negation', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT OR Apache-2.0' +
        String.fromCharCode(10, 10) +
        'This library is not licensed under any open source license.' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('MIT OR Apache-2.0')
    expect(response.message).toContain('detected license text separately')
    expect(response.results[0]).toMatchObject({
      licenseId: 'Apache-2.0',
      confidence: 'Exact',
    })
  })

  it('does not treat multiple supported bodies after unknown SPDX identifiers as restrictive', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: Foo-Bar' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || '') +
        String.fromCharCode(10, 10) +
        (byId.get('GPL-3.0-only') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('Foo-Bar')
    expect(response.message).toContain('detected license text separately')
    expect(response.results.length).toBeGreaterThan(0)
    expect(
      response.results.some((result) =>
        ['MIT', 'GPL-3.0-only'].includes(result.licenseId),
      ),
    ).toBe(true)
  })

  it('does not return body matches after unknown SPDX identifiers with restrictive tails', () => {
    for (const tail of [
      'All rights reserved. Redistribution prohibited.',
      'Redistribution and use in source and binary forms are prohibited.',
      'Copyright 2024. Redistribution and use in source and binary forms are prohibited. All rights reserved.',
      'This component is proprietary.',
      'No permission is granted to use, copy, modify, or distribute this software.',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: Foo-Bar' +
          String.fromCharCode(10, 10) +
          (byId.get('MIT') || '') +
          String.fromCharCode(10, 10) +
          tail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, tail).toBe('mixed-license-text')
      expect(response.spdxExpression, tail).toBe('Foo-Bar')
      expect(response.message, tail).toContain('restrictive license text')
      expect(response.results, tail).toHaveLength(0)
    }
  })

  it('keeps body matches after unknown SPDX identifiers with negated prohibitions', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: Foo-Bar' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || '') +
        String.fromCharCode(10, 10) +
        'Redistribution is not prohibited.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('Foo-Bar')
    expect(response.message).toContain('detected license text separately')
    expect(response.results.some((result) => result.licenseId === 'MIT')).toBe(
      true,
    )
  })

  it('returns conflicting body matches after unsupported SPDX expressions', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT OR Apache-2.0' +
        String.fromCharCode(10, 10) +
        (byId.get('GPL-3.0-only') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('MIT OR Apache-2.0')
    expect(response.message).toContain('detected license text')
    expect(response.results[0]?.licenseId).toBe('GPL-3.0-only')
  })
  it('does not return body matches after unsupported SPDX expressions with restrictive tails', () => {
    for (const tail of [
      'This package is proprietary.',
      'This product is proprietary.',
      'Do not redistribute',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT OR Apache-2.0' +
          String.fromCharCode(10, 10) +
          (byId.get('MIT') || '') +
          String.fromCharCode(10, 10) +
          tail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, tail).toBe('mixed-license-text')
      expect(response.spdxExpression, tail).toBe('MIT OR Apache-2.0')
      expect(response.message, tail).toContain('restrictive license text')
      expect(response.results, tail).toHaveLength(0)
    }
  })

  it('treats legacy SPDX IDs as aliases requiring review', () => {
    const response = rankLicenses('SPDX-License-Identifier: GPL-2.0', licenses)
    expect(response.legacyAlias?.legacyId).toBe('GPL-2.0')
    expect(response.results.map((result) => result.licenseId)).toEqual([
      'GPL-2.0-only',
      'GPL-2.0-or-later',
    ])
    expect(
      response.results.every((result) => result.flags.needsManualReview),
    ).toBe(true)
    expect(response.results.every((result) => result.scoreIsSynthetic)).toBe(
      true,
    )
    expect(
      response.results.every(
        (result) =>
          result.score.f1 === 0 &&
          result.score.precision === 0 &&
          result.score.recall === 0,
      ),
    ).toBe(true)
  })

  it('treats equivalent legacy body declarations as declared SPDX IDs', () => {
    for (const testCase of [
      {
        declared: 'GPL-2.0-or-later',
        bodyDeclaration: 'License: GPL-2.0+',
      },
      {
        declared: 'GPL-2.0-only',
        bodyDeclaration: 'License: GPL-2.0',
      },
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: ' +
          testCase.declared +
          String.fromCharCode(10, 10) +
          testCase.bodyDeclaration,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, testCase.declared).toBe('spdx-expression')
      expect(response.spdxExpression, testCase.declared).toBe(testCase.declared)
      expect(response.message, testCase.declared).not.toContain('conflicts')
      expect(
        response.results.some(
          (result) => result.licenseId === testCase.declared,
        ),
        testCase.declared,
      ).toBe(true)
    }
  })

  it('lets conflicting full bodies override legacy SPDX aliases', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: GPL-2.0' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.legacyAlias?.legacyId).toBe('GPL-2.0')
    expect(response.message).toContain('conflicts')
    expect(response.results[0]).toMatchObject({
      licenseId: 'Apache-2.0',
      confidence: 'Exact',
      flags: { needsManualReview: false },
    })
  })

  it('lets conflicting full bodies override malformed legacy SPDX aliases', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: GPL-2.0 Apache-2.0' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.legacyAlias).toBeUndefined()
    expect(response.message).toContain('conflicts')
    expect(response.results[0]).toMatchObject({
      licenseId: 'Apache-2.0',
      confidence: 'Exact',
      flags: { needsManualReview: false },
    })
  })

  it('adds diff details to conflicting SPDX body results', () => {
    for (const input of [
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || ''),
      'SPDX-License-Identifier: GPL-2.0' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || ''),
      'SPDX-License-Identifier: MIT Apache-2.0' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || ''),
      'MIT' + String.fromCharCode(10, 10) + (byId.get('Apache-2.0') || ''),
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: true })
      const result = response.results[0]
      const lazyResponse = rankLicenses(input, licenses, {
        includeDiffs: false,
      })
      const lazyResult = lazyResponse.results[0]

      expect(response.inputType, input).toBe('mixed-license-text')
      expect(response.message, input).toContain('conflicts')
      expect(result?.licenseId, input).toBe('Apache-2.0')
      expect(result?.diff, input).toBeTruthy()
      expect(result?.diffSegments?.length, input).toBeGreaterThan(0)
      expect(lazyResult?.licenseId, input).toBe(result?.licenseId)
      expect(diffForResult(input, lazyResult, licenses), input).toBe(
        result?.diff,
      )
      expect(diffSegmentsForResult(input, lazyResult, licenses), input).toEqual(
        result?.diffSegments,
      )
      const spreadLazyResult = lazyResult ? { ...lazyResult } : lazyResult
      expect(diffForResult(input, spreadLazyResult, licenses), input).toBe(
        result?.diff,
      )
    }
  })

  it('loads lazy diff details from project body for third-party SPDX conflicts', () => {
    const input =
      'SPDX-License-Identifier: MIT' +
      String.fromCharCode(10, 10) +
      'Third-party notices' +
      String.fromCharCode(10, 10) +
      (byId.get('Apache-2.0') || '') +
      String.fromCharCode(10, 10) +
      'Project license' +
      String.fromCharCode(10, 10) +
      (byId.get('BSD-2-Clause') || '')
    const response = rankLicenses(input, licenses, { includeDiffs: true })
    const result = response.results[0]
    const lazyResponse = rankLicenses(input, licenses, { includeDiffs: false })
    const lazyResult = lazyResponse.results[0]

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).toContain('conflicts')
    expect(result?.licenseId).toBe('BSD-2-Clause')
    expect(lazyResult?.licenseId).toBe(result?.licenseId)
    expect(diffForResult(input, lazyResult, licenses)).toBe(result?.diff)
    expect(diffSegmentsForResult(input, lazyResult, licenses)).toEqual(
      result?.diffSegments,
    )

    const transported = structuredClone({
      diffInputs: diffInputsForWorkerResponse(lazyResponse.results, input),
      response: lazyResponse,
    })
    expect(transported.diffInputs.values).toEqual([
      'Project license\n\n' + requiredLicenseText('BSD-2-Clause').trim(),
    ])
    expect(new Set(transported.diffInputs.indexes)).toEqual(new Set([0]))
    const restoredResponse = restoreWorkerResponseDiffInputs(
      transported.response,
      transported.diffInputs,
    )
    expect(diffForResult(input, restoredResponse.results[0], licenses)).toBe(
      result?.diff,
    )
  })

  it('loads lazy diff details from project body after scoped-away license labels', () => {
    const input =
      'License: MIT OR Apache-2.0' +
      String.fromCharCode(10) +
      'for docs only' +
      String.fromCharCode(10, 10) +
      (byId.get('BSD-3-Clause') || '')
    const response = rankLicenses(input, licenses, { includeDiffs: true })
    const result = response.results[0]
    const lazyResponse = rankLicenses(input, licenses, { includeDiffs: false })
    const lazyResult = lazyResponse.results[0]

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).toContain('ranked by shingle F1 score')
    expect(result?.licenseId).toBe('BSD-3-Clause')
    expect(result?.diff).toBeTruthy()
    expect(result?.diff).not.toContain('License:')
    expect(lazyResult?.licenseId).toBe(result?.licenseId)
    expect(diffForResult(input, lazyResult, licenses)).toBe(result?.diff)
    expect(diffSegmentsForResult(input, lazyResult, licenses)).toEqual(
      result?.diffSegments,
    )

    const transported = structuredClone({
      diffInputs: diffInputsForWorkerResponse(lazyResponse.results, input),
      response: lazyResponse,
    })
    expect(transported.diffInputs.values).toEqual([])
    expect(transported.diffInputs.indexes).toEqual(
      lazyResponse.results.map(() => null),
    )
    const restoredResponse = restoreWorkerResponseDiffInputs(
      transported.response,
      transported.diffInputs,
    )
    expect(diffForResult(input, restoredResponse.results[0], licenses)).toBe(
      result?.diff,
    )
  })

  it('does not transport fallback lazy diff inputs back from a worker', () => {
    const input = byId.get('MIT') || ''
    const lazyResponse = rankLicenses(input, licenses, { includeDiffs: false })
    const diffInputs = diffInputsForWorkerResponse(lazyResponse.results, input)

    expect(diffInputs.values).toEqual([])
    expect(diffInputs.indexes).toEqual(lazyResponse.results.map(() => null))

    const restoredResponse = restoreWorkerResponseDiffInputs(
      structuredClone(lazyResponse),
      structuredClone(diffInputs),
    )
    expect(diffForResult(input, restoredResponse.results[0], licenses)).toBe(
      diffForResult(input, lazyResponse.results[0], licenses),
    )
  })

  it('checks CR-only SPDX body text for conflicts', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(13) +
        (byId.get('GPL-3.0-only') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('MIT')
    expect(response.message).toContain('conflicts')
    expect(response.results[0]?.licenseId).toBe('GPL-3.0-only')
  })

  it('does not suppress embedded GNU bodies as declared SPDX noise', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || '') +
        String.fromCharCode(10, 10) +
        (byId.get('GPL-3.0-only') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('MIT')
    expect(response.message).toContain('conflicts')
    expect(response.results[0]?.licenseId).toBe('GPL-3.0-only')
  })
  const ambiguousGnuCounterpartCases = [
    { declared: 'GPL-2.0-or-later', bodyId: 'GPL-2.0-only' },
    { declared: 'GPL-3.0-or-later', bodyId: 'GPL-3.0-only' },
    { declared: 'AGPL-3.0-or-later', bodyId: 'AGPL-3.0-only' },
    { declared: 'LGPL-2.1-or-later', bodyId: 'LGPL-2.1-only' },
    { declared: 'LGPL-3.0-or-later', bodyId: 'LGPL-3.0-only' },
    { declared: 'GPL-2.0-only', bodyId: 'GPL-2.0-or-later' },
    { declared: 'GPL-3.0-only', bodyId: 'GPL-3.0-or-later' },
    { declared: 'AGPL-3.0-only', bodyId: 'AGPL-3.0-or-later' },
    { declared: 'LGPL-2.1-only', bodyId: 'LGPL-2.1-or-later' },
    { declared: 'LGPL-3.0-only', bodyId: 'LGPL-3.0-or-later' },
  ]

  for (const testCase of ambiguousGnuCounterpartCases) {
    it(`does not treat ${testCase.bodyId} body as a conflict for ${testCase.declared}`, () => {
      const separator = String.fromCharCode(10, 10)
      const response = rankLicenses(
        'SPDX-License-Identifier: ' +
          testCase.declared +
          separator +
          (byId.get(testCase.bodyId) || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, testCase.declared).toBe('spdx-expression')
      expect(response.spdxExpression, testCase.declared).toBe(testCase.declared)
      expect(response.message, testCase.declared).toContain(
        'SPDX license identifier detected',
      )
      expect(response.results[0], testCase.declared).toMatchObject({
        licenseId: testCase.declared,
        confidence: 'Exact',
      })
    })
  }

  it('maps plus-form legacy GNU IDs to or-later candidates', () => {
    const response = rankLicenses('SPDX-License-Identifier: GPL-2.0+', licenses)
    expect(response.inputType).toBe('spdx-expression')
    expect(response.legacyAlias?.legacyId).toBe('GPL-2.0+')
    expect(response.results.map((result) => result.licenseId)).toEqual([
      'GPL-2.0-or-later',
    ])
    expect(
      response.results.every(
        (result) =>
          result.flags.isLegacyId &&
          result.flags.needsManualReview &&
          result.score.f1 === 0 &&
          result.score.precision === 0 &&
          result.score.recall === 0,
      ),
    ).toBe(true)
  })

  it('keeps tiny notice overlaps at possible confidence', () => {
    const response = rankLicenses(
      'Copyright (c) 2026 Example\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software.',
      licenses,
      { includeDiffs: false },
    )
    expect(response.inputType).toBe('license-notice')
    expect(response.results.length).toBeGreaterThan(0)
    expect(
      response.results.every((result) => result.confidence !== 'Likely'),
    ).toBe(true)
    expect(response.results[0]?.confidence).toBe('Possible')
  })

  it('does not hard-guess unrelated text', () => {
    const response = rankLicenses(randomText, licenses)
    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('Unknown')
  })

  it('returns unknown for repeated unknown license headers', () => {
    const chunk = 'not licensed under foo '
    const input = chunk.repeat(Math.floor((1024 * 1024) / chunk.length))
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('Unknown')
  })

  it('keeps negated named headers bounded to recent context', () => {
    const filler = 'released or distributed '.repeat(2_000)
    const input = filler + 'This project is not licensed under MIT.'

    expectNoExactOrLikelyLicense(input, 'MIT')
  })

  it.each([
    'This project is proprietary.',
    'This project is for internal use only.',
    'This project is restricted to internal use.',
    'This project is limited to evaluation use.',
    'Redistribution is prohibited.',
    'For non-commercial use only.',
  ])(
    'rejects restrictive context beyond long named-header lookahead: %s',
    (tail) => {
      const filler = 'See the documentation for details. '.repeat(50)
      for (const header of [
        'Licensed under the MIT License. ',
        'This project is licensed under MIT. ',
        'MIT License. ',
        'SPDX-License-Identifier: BSD-3-Clause\n\nLicensed under the MIT License. ',
      ]) {
        const response = rankLicenses(header + filler + tail, licenses, {
          includeDiffs: false,
        })
        expect(response.results, header).toHaveLength(0)
      }
      const response = rankLicenses(
        `/* Licensed under the MIT License. ${filler}${tail} */`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
    },
  )

  it.each([
    '',
    'This project is not proprietary.',
    'This project was previously proprietary.',
    'Previously, this project was proprietary.',
    'Previously, this project was proprietary, but this project is licensed under MIT.',
    'This project used to be proprietary, and our project is licensed under MIT.',
    'The bundled library is proprietary.',
    'The bundled library is restricted to internal use.',
    'Third-party notices:\nThe bundled library is proprietary.',
    'This project depends on Example. That dependency is proprietary.',
    'Copyright (c) 2026 Example. All rights reserved.',
  ])('keeps benign context after long named headers: %s', (tail) => {
    const response = rankLicenses(
      'Licensed under the MIT License. ' +
        'See the documentation for details. '.repeat(50) +
        tail,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
      flags: { needsManualReview: false },
    })
  })

  it.each([
    'Previously, this project was proprietary.',
    'Formerly, this project was closed source.',
    'This project used to be proprietary.',
  ])(
    'keeps historical restrictions separate from current grants: %s',
    (history) => {
      const input =
        history +
        ' This project is licensed under MIT. ' +
        'See the documentation for details. '.repeat(50)
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
        flags: { needsManualReview: false },
      })

      for (const restriction of [
        'This project is proprietary.',
        'This project is restricted to internal use.',
      ]) {
        const restricted = rankLicenses(input + restriction, licenses, {
          includeDiffs: false,
        })
        expect(restricted.results).toHaveLength(0)
      }
    },
  )

  it('retains current restrictive clauses after historical states', () => {
    const response = rankLicenses(
      'Licensed under the MIT License. ' +
        'See the documentation for details. '.repeat(50) +
        'Previously, this project was proprietary, but this project is for internal use only.',
      licenses,
      { includeDiffs: false },
    )
    expect(response.results).toHaveLength(0)
  })

  it.each([
    ['short words', 'x. '.repeat(280)],
    ['expanded ligatures', ('\ufb03'.repeat(5) + '. ').repeat(70)],
  ])('checks bounded named-header context after %s', (_, filler) => {
    const input =
      'Licensed under the MIT License. ' +
      filler +
      'This project is proprietary.'
    expect(input.length).toBeLessThan(1_024)
    const response = rankLicenses(input, licenses, { includeDiffs: false })
    expect(response.results).toHaveLength(0)
  })

  it('keeps canonical full-body terms outside long named-header restrictions', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT\n\nLicensed under Apache License 2.0. ' +
        'See the documentation for details. '.repeat(50) +
        '\n\n' +
        requiredLicenseText('Apache-2.0'),
      licenses,
      { includeDiffs: false },
    )
    expect(response.results[0]).toMatchObject({
      licenseId: 'Apache-2.0',
      flags: { needsManualReview: false },
    })
    expect(['Exact', 'Likely']).toContain(response.results[0].confidence)
  })

  it('refreshes named-header context when inputs change', () => {
    const input =
      'SPDX-License-Identifier: MIT\n\nLicensed under the MIT License. ' +
      'See the documentation for details. '.repeat(50)
    const restricted = input + 'This project is proprietary.'
    for (const text of [input, restricted, restricted, input, input]) {
      const response = rankLicenses(text, licenses, { includeDiffs: false })
      if (text === restricted) {
        expect(response.results).toHaveLength(0)
      } else {
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
      }
    }
  })

  it('isolates named-header context by license corpus', () => {
    const input =
      'Licensed under the MIT License. ' +
      'See the documentation for details. '.repeat(50) +
      '\n\n' +
      requiredLicenseText('Apache-2.0')
    const mitOnly = licenses.filter((entry) => entry.licenseId === 'MIT')
    for (const corpus of [licenses, mitOnly, licenses, mitOnly]) {
      const response = rankLicenses(input, corpus, { includeDiffs: false })
      if (corpus === mitOnly) {
        expect(response.results).toHaveLength(0)
      } else {
        expect(response.results.length).toBeGreaterThan(0)
      }
    }
  })

  it('releases named-header context when ranking finishes', () => {
    const marker = 'Private context cache sentinel'
    const input = 'Licensed under the MIT License. ' + `${marker}. `.repeat(80)
    const writes = vi.spyOn(WeakMap.prototype, 'set')
    try {
      rankLicenses(input, licenses, { includeDiffs: false })
      const caches = writes.mock.calls.flatMap(([corpus, value], index) =>
        corpus === licenses &&
        value !== null &&
        typeof value === 'object' &&
        typeof value.input === 'string' &&
        value.input.includes(marker)
          ? [writes.mock.contexts[index]]
          : [],
      )
      expect(caches.length).toBeGreaterThan(0)
      for (const cache of caches) {
        if (!(cache instanceof WeakMap))
          throw new Error('Expected a context cache')
        expect(cache.has(licenses)).toBe(false)
      }
    } finally {
      writes.mockRestore()
    }
  })

  it('ignores quoted code text after long named headers', () => {
    const response = rankLicenses(
      '/* MIT License */ const x = `' +
        'See the documentation for details. '.repeat(50) +
        'This project is proprietary.`;',
      licenses,
      { includeDiffs: false },
    )
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
      flags: { needsManualReview: false },
    })
  })

  it.each([
    {
      tail: 'No permission to redistribute this software is granted.',
      restrictive: true,
    },
    {
      tail: 'Permission to redistribute this software is granted.',
      restrictive: false,
    },
    {
      tail: 'The claim that no permission to redistribute this software is granted is false.',
      restrictive: false,
    },
  ])(
    'keeps single-line permission scope after long named headers: $tail',
    ({ tail, restrictive }) => {
      for (const separator of [' ', '\u2028', '\u2029']) {
        const input =
          'Licensed under the MIT License. ' +
          'See the documentation for details. '.repeat(50) +
          separator +
          tail
        const response = rankLicenses(input, licenses, { includeDiffs: false })
        if (restrictive) expect(response.results).toHaveLength(0)
        else
          expect(response.results[0]).toMatchObject({
            licenseId: 'MIT',
            confidence: 'Likely',
            flags: { needsManualReview: false },
          })
      }
    },
  )

  it.each(['ordinary note ', 'See the documentation for details. '])(
    'keeps near-limit named-header context scans responsive: %s',
    (filler) => {
      const input =
        'Licensed under the MIT License. ' +
        filler.repeat(Math.floor(900_000 / filler.length)) +
        'This project is proprietary.'
      const started = performance.now()
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(response.results).toHaveLength(0)
      expect(performance.now() - started).toBeLessThan(10_000)
    },
  )

  it('keeps high-scoring short-license variants even when classification is unknown', () => {
    const zlib = byId.get('Zlib') || ''
    const variant = zlib
      .replace('zlib License\n\n', '')
      .replace('This software is provided', 'The Example package is provided')
    const response = rankLicenses(variant, licenses, { includeDiffs: false })
    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results[0]).toMatchObject({
      licenseId: 'Zlib',
      confidence: 'Likely',
    })
  })

  it('keeps precision-qualified unknown matches when the top F1 result is imprecise', () => {
    const input =
      'Copyright (c) 2026 Example\n\n' +
      'Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.\n\n' +
      'THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.'
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results.some((result) => result.licenseId === 'ISC')).toBe(
      true,
    )
  })

  it('surfaces full license texts embedded in long context', () => {
    const input =
      (byId.get('MIT') || '') +
      '\n\n' +
      Array.from({ length: 300 }, (_, index) => 'projectword' + index).join(' ')
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Possible',
    })
  })

  it('keeps GNU full licenses ambiguous when embedded in long context', () => {
    const input =
      (byId.get('GPL-3.0-only') || '') +
      String.fromCharCode(10, 10) +
      Array.from({ length: 300 }, (_, index) => 'projectword' + index).join(' ')
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results[0]?.licenseId).toMatch(/^GPL-3.0-/)
    expect(response.results[0]?.confidence).toBe('Possible')
    expect(response.results[0]?.flags.needsManualReview).toBe(true)
    expect(
      response.results.some(
        (result) =>
          result.licenseId.startsWith('GPL-3.0-') &&
          !result.flags.needsManualReview,
      ),
    ).toBe(false)
  })

  it('keeps GNU full licenses ambiguous when they conflict with SPDX headers', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10, 10) +
        (byId.get('GPL-3.0-only') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('MIT')
    expect(response.message).toContain('conflicts')
    expect(response.results[0]?.licenseId).toMatch(/^GPL-3.0-/)
    expect(response.results[0]?.confidence).toBe('Possible')
    expect(response.results[0]?.flags.needsManualReview).toBe(true)
    expect(
      response.results.some(
        (result) =>
          result.licenseId.startsWith('GPL-3.0-') &&
          !result.flags.needsManualReview,
      ),
    ).toBe(false)
  })

  it('shows diffs for near-exact full text changes', () => {
    const gpl = byId.get('GPL-3.0-only') || ''
    const changed = gpl.replace(
      'freedom to share and change',
      'freedom to share and inspect',
    )
    const response = rankLicenses(changed, licenses)
    const gplResult = response.results.find(
      (result) => result.licenseId === 'GPL-3.0-only',
    )
    if (!gplResult) throw new Error('Expected GPL-3.0-only result')
    expect(gplResult.diff).toBeTruthy()
    expect(
      gplResult.diffSegments?.some((segment) => segment.type === 'insert'),
    ).toBe(true)
    expect(
      gplResult.diffSegments?.some((segment) => segment.type === 'delete'),
    ).toBe(true)
    expect(gplResult.diff).not.toBe(
      'No material differences after normalization.',
    )
  })

  it('shows late diffs for near-exact long text changes', () => {
    const gpl = byId.get('GPL-3.0-only') || ''
    const changed = gpl.replace(
      'You should also get your employer',
      'You should also get your organization',
    )
    const response = rankLicenses(changed, licenses)
    const gplResult = response.results.find(
      (result) => result.licenseId === 'GPL-3.0-only',
    )
    if (!gplResult) throw new Error('Expected GPL-3.0-only result')
    expect(gplResult.diff).toContain('organization')
    expect(gplResult.diff).toContain('employer')
    expect(
      gplResult.diffSegments?.map((segment) => segment.text).join(' '),
    ).toContain('organization')
    expect(
      gplResult.diffSegments?.map((segment) => segment.text).join(' '),
    ).toContain('employer')
  })

  it('limits structured diff summaries to the display budget', () => {
    const mit = byId.get('MIT') || ''
    const changed = mit.replace(
      'Permission is hereby granted',
      'X'.repeat(5000) + ' Permission is hereby granted',
    )
    const response = rankLicenses(changed, licenses)
    const mitResult = response.results.find(
      (result) => result.licenseId === 'MIT',
    )
    if (!mitResult) throw new Error('Expected MIT result')

    const displayLength = (mitResult.diffSegments || []).reduce(
      (sum, segment, index) =>
        sum +
        segment.text.length +
        (segment.type === 'equal' ? 0 : 2) +
        (index === 0 ? 0 : 1),
      0,
    )
    expect(displayLength).toBeLessThanOrEqual(2000)
    expect(
      mitResult.diffSegments?.map((segment) => segment.text).join(''),
    ).not.toContain('X'.repeat(5000))
  })

  it('does not split astral characters when truncating diff summaries', () => {
    const emoji = '😀'
    const segments = explainNormalizedDiffSegments(
      'a',
      'x' + emoji.repeat(2500) + 'a',
    )
    const formatted = formatDiffSegments(segments)

    expect(hasUnpairedSurrogate(formatted)).toBe(false)
    expect(segments.some((segment) => hasUnpairedSurrogate(segment.text))).toBe(
      false,
    )
  })

  it('does not drop later edits before applying the diff summary budget', () => {
    const left =
      Array.from({ length: 90 }, (_value, index) => `s${index} a${index}`).join(
        ' ',
      ) + ' finalold'
    const right =
      Array.from({ length: 90 }, (_value, index) => `s${index} b${index}`).join(
        ' ',
      ) + ' finalnew'
    const formatted = formatDiffSegments(
      explainNormalizedDiffSegments(left, right),
    )

    expect(formatted).toMatch(/final\s+- old\s+\+ new/)
  })

  it('uses code points for the large diff summary guard', () => {
    const emojiText = '😀'.repeat(60_001)

    expect(
      explainNormalizedDiffSegments(emojiText, emojiText)[0]?.text,
    ).not.toBe('Diff summary disabled for large inputs.')
  })

  it('skips expensive diff summaries for large inputs', () => {
    const mitResult = rankLicenses(
      byId.get('MIT') || '',
      licenses,
    ).results.find((result) => result.licenseId === 'MIT')
    if (!mitResult) throw new Error('Expected MIT result')

    expect(diffForResult('x'.repeat(120_001), mitResult, licenses)).toBe(
      'Diff summary disabled for large inputs.',
    )
  })

  it('ignores unrelated later-version prose after GNU version-only notices', () => {
    const cases = [
      'This program is free software; you can redistribute it and/or modify it under the terms of the GNU General Public License version 2 only. The documentation may be updated in any later version of this package.',
      'This program is free software; you can redistribute it and/or modify it under the terms of the GNU General Public License version 2 only while documentation may be updated in any later version of this package.',
      'This program is free software; you can redistribute it and/or modify it under the terms of the GNU General Public License version 2 only, although the manual ships in this or any later version of the docs.',
    ]

    for (const input of cases) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(response.results[0]?.licenseId, input).toBe('GPL-2.0-only')
      expect(response.results[0]?.flags.needsManualReview, input).toBe(false)
      expect(
        response.results.some(
          (result) =>
            result.licenseId === 'GPL-2.0-or-later' &&
            !result.flags.needsManualReview,
        ),
        input,
      ).toBe(false)
    }
  })

  it.each([
    'The bundled dependency uses the GNU Lesser General Public License version 2.1.',
    'The bundled dependency that uses the GNU Lesser General Public License version 2.1 is documented separately.',
    'The bundled library which is licensed under the GNU Lesser General Public License version 2.1 is documented separately.',
    'The bundled library which is licenced under the GNU Lesser General Public License version 2.1 is documented separately.',
    'The bundled dependency is licensed under the terms of the GNU Lesser General Public License version 2.1.',
    'The bundled font uses the GNU Lesser General Public License version 2.1.',
    'The bundled SDK uses the GNU Lesser General Public License version 2.1.',
    'The bundled framework uses the GNU Lesser General Public License version 2.1.',
    'The bundled service uses the GNU Lesser General Public License version 2.1.',
    'The bundled dependency uses the popular GNU Lesser General Public License version 2.1.',
    'The bundled code uses the GNU Lesser General Public License version 2.1.',
    'The bundled binary uses the GNU Lesser General Public License version 2.1.',
    'The bundled file uses the GNU Lesser General Public License version 2.1.',
    'The bundled work uses the GNU Lesser General Public License version 2.1.',
    'The bundled portion uses the GNU Lesser General Public License version 2.1.',
    'The bundled artifact uses the GNU Lesser General Public License version 2.1.',
    'The dependency from our vendor compliance list included in this release artifact is licensed under the GNU Lesser General Public License version 2.1.',
    'The bundled product is licensed under the GNU Lesser General Public License version 2.1.',
    'The included application is licensed under the GNU Lesser General Public License version 2.1.',
    'The bundled dependency that utilizes the GNU Lesser General Public License version 2.1 is documented separately.',
    'The bundled dependency incorporates the GNU Lesser General Public License version 2.1.',
    'The bundled dependency is subject to the terms of the GNU Lesser General Public License version 2.1.',
    'The bundled dependency is licensed under terms of the GNU Lesser General Public License version 2.1.',
    'Bundled with the GNU Lesser General Public License version 2.1.',
    'This distribution includes the GNU Lesser General Public License version 2.1.',
    'This package is shipped with the GNU Lesser General Public License version 2.1.',
  ])(
    'does not let third-party GNU mentions suppress full license bodies: %s',
    { timeout: 30_000 },
    (mention) => {
      const response = rankLicenses(
        mention +
          String.fromCharCode(10, 10) +
          (byId.get('GPL-3.0-only') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, mention).toBe('full-license-text')
      expect(response.results[0]?.licenseId, mention).toBe('GPL-3.0-only')
      expect(response.results[0]?.confidence, mention).not.toBe('Unknown')
    },
  )

  it.each(['Third-party notices:', 'Bundled dependency license:'])(
    'keeps GNU full bodies under an explicit %s section',
    (section) => {
      for (const mention of [
        '',
        'The dependency from our vendor compliance list included in this release artifact is licensed under the GNU Lesser General Public License version 2.1.\n\n',
      ]) {
        const response = rankLicenses(
          `${section}\n\n${mention}${requiredLicenseText('GPL-3.0-only')}`,
          licenses,
          { includeDiffs: false },
        )

        expect(response.results).toHaveLength(0)
        expect(response.message).toContain('third-party text')
      }
    },
  )

  it('keeps a matching GNU dependency notice scoped to its full body', () => {
    const mention =
      'The dependency from our vendor compliance list included in this release artifact is licensed under the GNU Lesser General Public License version 2.1.'
    for (const separator of ['\n\n', '\r\n\r\n']) {
      const response = rankLicenses(
        `${mention}${separator}${requiredLicenseText('LGPL-2.1-only')}`,
        licenses,
        { includeDiffs: false },
      )

      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('third-party text')
    }
  })

  it.each([
    ['MIT', 'ISC', 'BSD-3-Clause'],
    ['MIT', 'BSD-3-Clause', 'ISC'],
    ['ISC', 'MIT', 'BSD-3-Clause'],
    ['ISC', 'BSD-3-Clause', 'MIT'],
    ['BSD-3-Clause', 'MIT', 'ISC'],
    ['BSD-3-Clause', 'ISC', 'MIT'],
  ])('keeps consecutive %s, %s, and %s full bodies', (...licenseIds) => {
    const response = rankLicenses(
      licenseIds.map(requiredLicenseText).join('\n\n'),
      licenses,
      { includeDiffs: false },
    )

    expect(response.message).not.toContain('restrictive license text')
    expect(new Set(response.results.map((result) => result.licenseId))).toEqual(
      new Set(licenseIds),
    )
    expect(response.results.every((result) => !result.scoreIsSynthetic)).toBe(
      true,
    )
  })

  it.each([
    ['MIT', 'ISC', 'BSD-3-Clause', 'Zlib'],
    ['MIT', 'ISC', 'MIT', 'BSD-3-Clause'],
  ])('keeps four consecutive full bodies starting with %s', (...licenseIds) => {
    const response = rankLicenses(
      licenseIds.map(requiredLicenseText).join('\n\n'),
      licenses,
      { includeDiffs: false },
    )

    expect(response.message).not.toContain('restrictive license text')
    expect(response.results.length).toBeGreaterThan(0)
  })

  it.each(['before', 'between', 'after'])(
    'checks restrictions %s consecutive full bodies',
    (position) => {
      const parts = ['MIT', 'ISC', 'BSD-3-Clause'].map(requiredLicenseText)
      const restriction = 'Distribution requires prior written consent.'
      const index = position === 'before' ? 0 : position === 'between' ? 1 : 3
      parts.splice(index, 0, restriction)
      const response = rankLicenses(parts.join('\n\n'), licenses, {
        includeDiffs: false,
      })

      expect(response.message).toContain('restrictive license text')
      expect(response.results).toHaveLength(0)
    },
  )

  it('checks a same-line restriction after consecutive full bodies', () => {
    const input =
      ['MIT', 'ISC', 'BSD-3-Clause']
        .map(requiredLicenseText)
        .join('\n\n')
        .trimEnd() + ' Distribution requires prior written consent.'
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.message).toContain('restrictive license text')
    expect(response.results).toHaveLength(0)
  })

  it('retains a modified body and its restriction after consecutive full bodies', () => {
    const modifiedBody = requiredLicenseText('BSD-3-Clause').replace(
      'Redistribution and use',
      'Redistribution, modification and use',
    )
    const response = rankLicenses(
      [
        requiredLicenseText('MIT'),
        requiredLicenseText('ISC'),
        modifiedBody,
        'Distribution requires prior written consent.',
      ].join('\n\n'),
      licenses,
      { includeDiffs: false },
    )

    expect(response.message).toContain('restrictive license text')
    expect(response.results).toHaveLength(0)
  })

  it('orders mixed-license text by score instead of precision-only confidence', () => {
    const mit0 = byId.get('MIT-0') || ''
    const variant = mit0.split(/\s+/).slice(20, 100).join(' ')
    const response = rankLicenses(variant, licenses, { includeDiffs: false })
    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results[0]?.licenseId).toBe('MIT-0')
    expect(response.results[0]?.confidence).not.toBe('Unknown')
  })

  describe('restrictive words in names', () => {
    it('keeps non-JavaScript restriction comments distinct from decrements', () => {
      for (const code of [
        '-- Confidential',
        '--Confidential\nSELECT(1);',
        'SELECT(1);\n--Proprietary',
        '--Internal; Confidential',
        '--Internal; {Confidential}',
        '--Internal; {Confidential!}',
        '--Internal; Confidential()',
      ]) {
        const text = '/* SPDX-License-Identifier: MIT */\n' + code
        for (const input of [text, '```sql\n' + text + '\n```']) {
          const response = rankLicenses(input, licenses, {
            includeDiffs: false,
          })
          expect(response.results, input).toHaveLength(0)
          expect(response.message, input).toContain('restrictive')
        }
      }
      for (const input of [
        '```js\n/* SPDX-License-Identifier: MIT */\n--Confidential\nSELECT(1);\n```',
        '/* SPDX-License-Identifier: MIT */\nlet confidential = 1;\n--confidential;',
        '/* SPDX-License-Identifier: MIT */\nif (ready) --confidential;',
      ]) {
        const response = rankLicenses(input, licenses, { includeDiffs: false })
        expect(response.results[0]?.licenseId).toBe('MIT')
        expect(response.results[0]?.confidence).toBe('Exact')
      }
    })

    it.each([
      '--Internal; License: Confidential',
      '--Internal; const confidential = 1;',
    ])('retains restrictions inside a raw comment: %s', (comment) => {
      const response = rankLicenses(
        '/* SPDX-License-Identifier: MIT */\n' + comment,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('restrictive')
    })

    it.each([
      'Confidential information of Acme',
      'Proprietary software for internal use',
    ])('retains qualified copyright restrictions: %s', (restriction) => {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT\nCopyright 2026 Acme - ' + restriction,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('restrictive')
    })

    it.each([
      'Confidential and proprietary information',
      'Strictly confidential source code',
      'This software: confidential and proprietary material',
      'Licensed as proprietary software',
      'Subject to nondisclosure agreements',
      'To be kept strictly confidential at all times',
      'Confidential, not for public release',
      'This file contains proprietary code',
      'Use under proprietary conditions only',
      'Proprietary software (not open source)',
      'Confidential information; MIT licensed',
      'Confidential business information',
      'Confidential to Acme',
      'Proprietary intellectual property',
    ])('retains a reviewed copyright restriction: %s', (restriction) => {
      for (const owner of [
        'Example Corporation - ' + restriction,
        'Example Corporation (' + restriction + ')',
      ]) {
        for (const input of [
          'SPDX-License-Identifier: MIT\nCopyright 2026 ' + owner,
          requiredLicenseText('MIT').replace('<copyright holders>', owner),
        ]) {
          const response = rankLicenses(input, licenses, {
            includeDiffs: false,
          })
          expect(response.results, input).toHaveLength(0)
          expect(response.message, input).toContain('restrictive')
        }
      }
    })

    it.each([
      'Acme and confidential until publication by Acme Corporation',
      'Acme Inc. and confidential until approved by Acme Corporation',
      'Confidential business information (Acme Inc.)',
    ])('retains copyright conditions before a company suffix: %s', (owner) => {
      const body = requiredLicenseText('MIT')
        .replace('<year>', '2026')
        .replace('<copyright holders>', owner)
      for (const input of [
        'SPDX-License-Identifier: MIT\nCopyright 2026 ' + owner,
        body,
        'SPDX-License-Identifier: MIT\n' + body,
      ]) {
        const response = rankLicenses(input, licenses, { includeDiffs: false })
        expect(response.results, input).toHaveLength(0)
        expect(response.message, input).toContain('restrictive')
      }
    })

    it.each(['proprietary', 'confidential'])(
      'keeps a copyright-line dependency note scoped to its %s component',
      (state) => {
        for (const separator of [' ', '\n']) {
          const body = requiredLicenseText('MIT').replace(
            '<copyright holders>',
            'Example Corp.' +
              separator +
              'The bundled dependency is ' +
              state +
              '.',
          )
          const response = rankLicenses(body, licenses, {
            includeDiffs: false,
          })
          expect(response.results[0]?.licenseId, body).toBe('MIT')
          expect(response.results[0]?.confidence, body).toBe('Likely')
        }
      },
    )

    it.each([
      'The bundled library is proprietary.',
      'The bundled dependency is documented separately. It is proprietary.',
      'The bundled library is documented separately. It is proprietary.',
    ])('preserves copyright-line third-party context: %s', (note) => {
      const body = requiredLicenseText('MIT').replace(
        '<copyright holders>',
        'Example Corp. ' + note,
      )
      const response = rankLicenses(body, licenses, { includeDiffs: false })
      expect(response.results[0]?.licenseId, body).toBe('MIT')
      expect(response.results[0]?.confidence, body).toBe('Likely')
    })

    it.each([
      'This project is proprietary.',
      'This project and its dependencies are proprietary.',
      'The bundled dependency is proprietary and this project is confidential.',
      'The bundled dependency is proprietary. This project is confidential.',
      'This project is proprietary. The bundled library is confidential.',
    ])(
      'keeps copyright-line project restrictions authoritative: %s',
      (note) => {
        const body = requiredLicenseText('MIT').replace(
          '<copyright holders>',
          'Example Corp. ' + note,
        )
        const response = rankLicenses(body, licenses, { includeDiffs: false })
        expect(response.results, body).toHaveLength(0)
        expect(response.message, body).toContain('restrictive')
      },
    )

    it.each(sourceRestrictivePhraseExpressions)(
      'retains grants beside restrictive phrase identifiers: $name',
      ({ code }) => {
        const input = '// SPDX-License-Identifier: MIT\n' + code
        const response = rankLicenses(input, licenses, { includeDiffs: false })
        expect(response.results).toHaveLength(1)
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
        for (const restriction of [
          '// All rights reserved.',
          '// Redistribution prohibited.',
        ]) {
          const restricted = rankLicenses(
            input + '\n' + restriction,
            licenses,
            {
              includeDiffs: false,
            },
          )
          expect(restricted.results).toHaveLength(0)
          expect(restricted.message).toContain('restrictive')
        }
      },
    )

    it.each([
      'const proprietary = false;',
      'const proprietary = true;',
      'const confidential = false;',
      'const options = { proprietary: false };',
      'const license = proprietary;',
      'const result = options.is.proprietary;',
      '{ let proprietary = false; proprietary; }',
    ])('retains an SPDX grant beside source identifiers: %s', (code) => {
      const input = '// SPDX-License-Identifier: MIT\n' + code
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(response.results[0]?.licenseId).toBe('MIT')
      expect(response.results[0]?.confidence).toBe('Exact')
      const restricted = rankLicenses(
        input + '\n// This project is proprietary.',
        licenses,
        { includeDiffs: false },
      )
      expect(restricted.results).toHaveLength(0)
      expect(restricted.message).toContain('restrictive')
    })

    it.each([
      'Confidential Computing Consortium',
      'Proprietary Software Inc.',
      'Proprietary Software Co., Ltd.',
      'Confidential Information Corporation',
      'Closed Source Systems',
      'Non Disclosure Foundation',
      'Center for Confidential Computing',
      'Confidential\nComputing Consortium',
      'Example Inc. and Confidential Computing Consortium',
      'Dr. Confidential Smith',
      'J. Confidential Smith',
      'The U.S. Confidential Computing Consortium',
    ])('retains the MIT grant for a copyright holder named %s', (owner) => {
      const body = requiredLicenseText('MIT').replace(
        '<copyright holders>',
        owner,
      )
      for (const prefix of ['', 'SPDX-License-Identifier: MIT\n\n']) {
        const response = rankLicenses(prefix + body, licenses, {
          includeDiffs: false,
        })
        expect(response.results[0]?.licenseId).toBe('MIT')
        expect(response.results[0]?.confidence).toBe(
          prefix ? 'Exact' : 'Likely',
        )
      }
      const restricted = rankLicenses(
        body + '\nThis project is confidential.',
        licenses,
        { includeDiffs: false },
      )
      expect(restricted.results).toHaveLength(0)
      expect(restricted.message).toContain('restrictive')
    })

    it.each([
      'Example Corp. This project is proprietary.',
      'Example Corp. This project remains confidential.',
      'Example Corp. Confidential and proprietary.',
      'Example Corp. Proprietary. Example holder.',
      'Example Corporation proprietary terms apply',
      'Example Corp. Proprietary terms apply.',
      'Example Corp. License: Proprietary.',
    ])(
      'still rejects restrictions inserted into copyright fields: %s',
      (owner) => {
        const response = rankLicenses(
          requiredLicenseText('MIT').replace('<copyright holders>', owner),
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
        expect(response.message).toContain('restrictive')
      },
    )

    it.each(['Copyright (c)', '(c)', '\u00a9'])(
      'keeps copyright restrictions distinct from names after %s',
      (marker) => {
        for (const owner of [
          'Example Corp. Proprietary. Example holder.',
          'Confidential Computing Consortium',
          'Dr. Confidential Smith',
        ]) {
          const body = requiredLicenseText('MIT').replace(
            'Copyright (c) <year> <copyright holders>',
            marker + ' 2026 ' + owner,
          )
          for (const prefix of ['', 'SPDX-License-Identifier: MIT\n']) {
            const response = rankLicenses(prefix + body, licenses, {
              includeDiffs: false,
            })
            if (owner.startsWith('Example Corp.')) {
              expect(response.results, prefix + body).toHaveLength(0)
              expect(response.message).toContain('restrictive')
            } else {
              expect(response.results[0]?.licenseId).toBe('MIT')
              expect(response.results[0]?.confidence).toBe(
                prefix ? 'Exact' : 'Likely',
              )
            }
          }
        }
      },
    )

    it('keeps a third-party copyright restriction scoped to that body', () => {
      const body = requiredLicenseText('MIT').replace(
        '<copyright holders>',
        'Example Corp. Proprietary. Example holder.',
      )
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT\n\nThird-party notices:\n\n' + body,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results[0]?.licenseId).toBe('MIT')
      expect(response.results[0]?.confidence).toBe('Exact')
    })
  })

  it.each([
    "isn't licensed under",
    'has never been licensed under',
    'is no longer licensed under',
    "hasn't been released under",
    'is never distributed under',
  ])('respects explicit SPDX license denials: %s', (predicate) => {
    const denial = `This project ${predicate} MIT.`
    for (const declaration of ['MIT', 'MIT AND ISC']) {
      const response = rankLicenses(
        `SPDX-License-Identifier: ${declaration}\n${denial}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results, declaration).toHaveLength(0)
      expect(response.message, declaration).toContain('conflicts')
    }
    const alternative = rankLicenses(
      `SPDX-License-Identifier: MIT OR ISC\n${denial}\n\n${requiredLicenseText('ISC')}`,
      licenses,
      { includeDiffs: false },
    )
    expect(alternative.results.map((result) => result.licenseId)).toEqual([
      'ISC',
    ])
  })

  it.each([
    "This project isn't licensed under MIT.",
    'This project has never been licensed under MIT.',
    'This project is no longer licensed under MIT.',
  ])(
    'keeps explicit project denials after dependency context: %s',
    (denial) => {
      const response = rankLicenses(
        `SPDX-License-Identifier: MIT\nThird-party notices:\n${denial}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('conflicts')
    },
  )

  it.each([
    "The bundled dependency isn't licensed under MIT.",
    'The bundled dependency has never been licensed under MIT.',
    'The bundled dependency is no longer licensed under MIT.',
    "The bundled dependency of this project isn't licensed under MIT.",
    "The documentation for this project isn't licensed under MIT.",
    "The third-party documentation for this project isn't licensed under MIT.",
    'The documentation of this project has never been licensed under MIT.',
    'The third-party documentation of this project is no longer licensed under MIT.',
    'The bundled dependency used by this project has never been licensed under MIT.',
    "The bundled dependency isn't licensed under MIT, but this project is licensed under MIT.",
    "This project isn't licensed under Apache-2.0, but the bundled dependency isn't licensed under MIT.",
    "This project isn't licensed under Apache-2.0, but the bundled dependency is MIT-licensed.",
    "This project isn't Apache-2.0 licensed, and the bundled dependency is MIT licensed.",
    "This project isn't Apache-2.0 licensed, but this project is MIT licensed.",
    'This project has never been licensed under Apache-2.0, and the bundled dependency has never been licensed under MIT.',
    "The bundled dependency isn't licensed under MIT, but this project isn't licensed under Apache-2.0.",
    'Next year, this project will no longer be licensed under MIT.',
    'Next year, this project will not be licensed under MIT.',
    'This project will never be licensed under MIT.',
    "This project wasn't licensed under MIT before version 2.",
    'This project had never been licensed under MIT before this release.',
    'This project has never not been licensed under MIT.',
    'This project is never not licensed under MIT.',
    'This project is not never licensed under MIT.',
    "This project isn't not licensed under MIT.",
    'This project is no longer not licensed under MIT.',
    "It is not true that this project isn't licensed under MIT.",
    "If redistribution is required and this project isn't licensed under MIT, contact the maintainers.",
    "It is not true that this project is unlicensed and isn't licensed under MIT.",
    "This project isn't licensed under Apache-2.0.",
    'This project was licensed under MIT.',
    'This project was formerly licensed under MIT.',
    'This project will be licensed under MIT.',
  ])('keeps SPDX grants outside explicit license denials: %s', (tail) => {
    const response = rankLicenses(
      `SPDX-License-Identifier: MIT\n${tail}`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results).toHaveLength(1)
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })

  it('retains an explicit denial for project-owned source code', () => {
    const response = rankLicenses(
      "SPDX-License-Identifier: MIT\nThe source code of this project isn't licensed under MIT.",
      licenses,
      { includeDiffs: false },
    )
    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('conflicts')
  })

  it.each([
    'This project is unlicensed.',
    'This project is not open source.',
    'This project is currently unlicensed.',
    'This project is presently not open source.',
    "This project isn't open source.",
    "This project isn't currently open source.",
    "This project isn't presently open source.",
    "This project isn't now open source.",
    'This project has been unlicensed.',
    'The source code of this project is unlicensed.',
    'This project has been unlicensed, but now it is distributed under its original name.',
    'This project has been unlicensed, but is now released under a new name.',
    'This project has been unlicensed, but now it is distributed under its original name alongside MIT tools.',
    'This project is unlicensed.\nIf the LICENSE file is missing, contact the maintainers.',
    'This project is unlicensed\n\nIf the LICENSE file is missing, contact the maintainers.',
    'If the LICENSE file is missing, contact the maintainers\n\nThis project is unlicensed.',
    'This project has been unlicensed, but the bundled dependency is now licensed under MIT.',
    'This project is unlicensed, although it was licensed under MIT in the past.',
    'Our repository remains unlicensed.',
    'These files are not open source.',
    'The bundled dependency is documented separately, but this project is unlicensed.',
    'Third-party notices:\nThis project is not open source.',
  ])(
    'rejects explicit project no-license states beside SPDX grants: %s',
    (tail) => {
      const response = rankLicenses(
        `SPDX-License-Identifier: MIT\n${tail}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('conflicts')
    },
  )

  it.each([
    'The bundled dependency is unlicensed.',
    'The bundled dependency is not open source.',
    'The bundled dependency of this project is unlicensed.',
    'The bundled dependency used by this project is not open source.',
    'The bundled dependency of this project has been unlicensed.',
    'The bundled dependency used by this project has been not open source.',
    'The bundled dependency of this project is still unlicensed.',
    'The documentation for this project is unlicensed.',
    'The third-party documentation for this project is unlicensed.',
    'The documentation of this project is unlicensed.',
    'The documentation for this project is not open source.',
    'Third-party notices:\nThis library is unlicensed.',
    'This project is not unlicensed.',
    'This project is open source.',
    'This project was previously unlicensed.',
    'This project has been unlicensed in the past, but is now licensed under MIT.',
    'In the past this project has been unlicensed; it is now licensed under MIT.',
    'It is not true that this project is unlicensed.',
    'It is not true that this project is not open source.',
    'If this project is unlicensed, contact the maintainers.',
    'If redistribution is required and this project is unlicensed, contact the maintainers.',
    'It is not true that this project is unlicensed and this project is not open source.',
    'This project is unlicensed if the LICENSE file is missing.',
    'This project is not open source unless a license is provided.',
    'This project is unlicensed\nif the LICENSE file is missing.',
    'This project is not open source\nunless a license is provided.',
    'If the LICENSE file is missing,\nthis project is unlicensed.',
    'This project has been unlicensed, but\nis now licensed under MIT.',
    'This project has been unlicensed,\nbut now it is licensed under MIT.',
    'This project has been unlicensed, but now it is\nlicensed under MIT.',
    'This project has been unlicensed, but now it is distributed under MIT.',
    'This project has been unlicensed, but is now released under the terms of the MIT License.',
    'This project has been unlicensed, but is now licensed under MIT.',
    'This project has been unlicensed, but now it is licensed under MIT.',
    'This project has been unlicensed, but this project is now licensed under MIT.',
  ])(
    'keeps SPDX grants outside current project no-license states: %s',
    (tail) => {
      const response = rankLicenses(
        `SPDX-License-Identifier: MIT\n${tail}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(1)
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    },
  )

  it.each([
    'This project is unlicensed\nif the LICENSE file is missing.',
    'If the LICENSE file is missing,\nthis project is unlicensed.',
    'This project has been unlicensed, but\nis now licensed under MIT.',
    'This project has been unlicensed, but now it is distributed under MIT.',
  ])('keeps wrapped no-license qualifiers after SPDX bodies: %s', (tail) => {
    const response = rankLicenses(
      `SPDX-License-Identifier: MIT\n\n${requiredLicenseText('MIT')}\n\n${tail}`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })

  it.each(licenses.map(({ licenseId, name }) => ({ licenseId, name })))(
    'recognizes current $licenseId grants after past unlicensed states',
    ({ licenseId, name }) => {
      const response = rankLicenses(
        `SPDX-License-Identifier: ${licenseId}\nThis project has been unlicensed, but now it is released under the ${name}.`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results[0]).toMatchObject({
        licenseId,
        confidence: 'Exact',
      })
    },
  )

  it.each(
    [
      "If the LICENSE file is missing,\nthis project isn't licensed under MIT.",
      "If the LICENSE file is missing, this\nproject isn't licensed under MIT.",
      "If the LICENSE file is missing, this project\nisn't licensed under MIT.",
      'If needed,\nthis project\nis unlicensed.',
      'If needed,\nthis project\nis not open source.',
      "If needed,\nthis project\nisn't licensed under MIT.",
      'If needed,\nthis project\nis not licensed under MIT.',
      "If needed,\nthis\nproject\nisn't licensed under MIT.",
      'If needed,\nthis\nproject\nis unlicensed.',
      "The documentation for this project\nisn't licensed under MIT.",
      "The documentation for\nthis project isn't licensed under MIT.",
      "The documentation\nfor this project isn't licensed under MIT.",
      "The\ndocumentation for this project isn't licensed under MIT.",
      "The documentation for this project\r\nisn't licensed under MIT.",
      'The documentation for this project\nhas never been licensed under MIT.',
      'The documentation for this project\nis no longer licensed under MIT.',
      'The documentation for\nthis project is not open source.',
      'The documentation for\nthis project is unlicensed.',
      'The documentation\nfor this project is unlicensed.',
      'The\ndocumentation for\nthis project is not open source.',
      'The documentation for this project\nis unlicensed.',
      'The third-party documentation for\nthis project is unlicensed.',
      'The bundled dependency of\nthis project is not open source.',
      'The bundled dependency\nof this project is unlicensed.',
      'The bundled dependency of\nthis project\nis unlicensed.',
      "The bundled dependency of\nthis project isn't licensed under MIT.",
      'The bundled dependency of\nthis project has never been licensed under MIT.',
      "The bundled dependency used by\nthis project isn't licensed under MIT.",
      "The bundled dependency used\nby this project isn't licensed under MIT.",
      "The bundled dependency used\nby\nthis project isn't licensed under MIT.",
      'The bundled dependency used by\nthis project is unlicensed.',
      'The bundled dependency used\nby this project is unlicensed.',
      'The bundled dependency used\nby\nthis project is unlicensed.',
      'The\nbundled dependency of\nthis project is unlicensed.',
      'The documentation for\r\nthis project is not open source.',
      "This project isn't licensed under MIT\nif the LICENSE file is missing.",
      "Isn't licensed under MIT\nif the LICENSE file is missing.",
      "This project isn't licensed under the MIT License\nif the LICENSE file is missing.",
      "It is not true that\nthis project isn't licensed under MIT.",
      "If the LICENSE file is missing\nand redistribution is required,\nthis project isn't licensed under MIT.",
      'This project has been unlicensed, but now it is licensed under MIT, and this project is open source.',
      'This project has been unlicensed, but now it is licensed under MIT, and it is open source.',
      'This project has been unlicensed, but now it is licensed under MIT, and the bundled dependency is unlicensed.',
      'This project has been unlicensed, but now it is licensed under MIT, and the manual is available under ISC.',
      'This project has been unlicensed, but now it is licensed under MIT, and its documentation will be licensed under ISC.',
      'This project has been unlicensed, but now it is licensed under MIT, and this project will be licensed under ISC.',
      'This project has been unlicensed, but is now licensed under MIT, and it will be licensed under ISC.',
      'This project has been unlicensed, but is now licensed under MIT, and it may be licensed under ISC.',
      'This project has been unlicensed, but is now licensed under MIT, and it was licensed under ISC.',
      'These files have been unlicensed, but are now licensed under MIT, and they will be licensed under ISC.',
      'This project has been unlicensed, but now it is licensed under MIT OR ISC.',
      'This project has been unlicensed, but now it is licensed under the MIT License or the ISC License.',
      'This project has been unlicensed, but now it is licensed under either MIT or ISC.',
      'This project has been unlicensed, but now it is licensed under either the MIT License or the ISC License.',
      'This project has been unlicensed, but now it is licensed under both MIT and ISC.',
      'This project has been unlicensed, but now it is distributed under its original name, but now it is licensed under MIT.',
      'This project has been unlicensed, but is now released under a new name, but is now licensed under MIT.',
    ].flatMap((tail) => [false, true].map((withBody) => ({ tail, withBody }))),
  )(
    'keeps qualified project denials and current grants ($withBody): $tail',
    ({ tail, withBody }) => {
      const body = withBody ? `\n${requiredLicenseText('MIT')}\n\n` : ''
      const response = rankLicenses(
        `SPDX-License-Identifier: MIT\n${body}${tail}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(1)
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    },
  )

  it.each(
    [
      "If the LICENSE file is missing, contact the maintainers.\nThis project isn't licensed under MIT.",
      "If the LICENSE file is missing, contact the maintainers\n\nThis project isn't licensed under MIT.",
      "This project isn't licensed under MIT.\nIf the LICENSE file is missing, contact the maintainers.",
      "This project isn't licensed under MIT\n\nIf the LICENSE file is missing, contact the maintainers.",
      "This project isn't licensed under MIT, but if the LICENSE file is missing, contact the maintainers.",
      "This project isn't licensed under MIT, but this project isn't licensed under ISC.",
      "This project isn't licensed under MIT, and this project isn't licensed under ISC.",
      "This project has never been licensed under MIT, but this project isn't licensed under ISC.",
      "This project is no longer licensed under MIT, but this project isn't licensed under ISC.",
      "This project isn't licensed under MIT, but the bundled dependency isn't licensed under ISC.",
      "This project isn't licensed under MIT, but this project will be licensed under ISC.",
      "This project isn't licensed under MIT, although the manual is available under ISC.",
      "This project isn't licensed under MIT, but its documentation is available under MIT.",
      'This project is not licensed under MIT, but this project will be licensed under ISC.',
      'This project is not licensed under MIT, although the manual is available under ISC.',
      'This project is not licensed under MIT, but its documentation is available under MIT.',
      "This project isn't licensed under MIT, but it will be licensed under ISC.",
      "This project isn't licensed under MIT, but it may be licensed under ISC.",
      "This project isn't licensed under MIT, but it was licensed under ISC.",
      "These files aren't licensed under MIT, but they will be licensed under ISC.",
      "Third-party notices:\nThis project\nisn't licensed under MIT.",
      'Third-party notices:\nThis project\nhas never been licensed under MIT.',
      'Third-party notices:\nThis project\nis no longer licensed under MIT.',
      "Third-party notices:\nThis\nproject isn't licensed under MIT.",
      "This project isn't licensed under\nMIT.",
      "This project isn't\nlicensed under MIT.",
      "This project isn't licensed\nunder MIT.",
      'This project has never\nbeen licensed under MIT.',
      "This project isn't MIT\nlicensed.",
      "The documentation for this project\n\nThis project isn't licensed under MIT.",
      "The documentation for this project.\nThis project isn't licensed under MIT.",
      'The documentation for\n\nThis project is not open source.',
      'The documentation for.\nThis project is unlicensed.',
      'The documentation for;\nThis project is not open source.',
      'The documentation for:\nThis project is unlicensed.',
      'The bundled dependency of\n\nThis project is unlicensed.',
      'The bundled dependency of.\nThis project is not open source.',
      'The bundled dependency used by\n\nThis project is unlicensed.',
      "The bundled dependency used by.\nThis project isn't licensed under MIT.",
      'The bundled dependency used by:\nThis project is unlicensed.',
      "The bundled dependency used\nby\n\nThis project isn't licensed under MIT.",
      'The bundled dependency of this project\nThis project is unlicensed.',
      'Third-party notices\nThis project is not open source.',
      'This project has been unlicensed, but now it is distributed under MIT tools, and this project is open source.',
      'This project has been unlicensed, but now it is licensed under MIT, and this project is unlicensed.',
      'This project has been unlicensed, but now it is licensed under MIT only for testing, and this project is open source.',
    ].flatMap((tail) => [false, true].map((withBody) => ({ tail, withBody }))),
  )(
    'keeps independent project denials and restrictions ($withBody): $tail',
    ({ tail, withBody }) => {
      const body = withBody ? `\n${requiredLicenseText('MIT')}\n\n` : ''
      const response = rankLicenses(
        `SPDX-License-Identifier: MIT\n${body}${tail}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('conflicts')
    },
  )

  it.each(
    ['if (ok) {}', 'class Example {}'].flatMap((code) =>
      [
        "This project isn't licensed under MIT.",
        'This project has never been licensed under MIT.',
        'This project is no longer licensed under MIT.',
        'This project is unlicensed.',
        'This project is not open source.',
      ].map((tail) => ({ code, tail })),
    ),
  )(
    'keeps project denials after source syntax: $code $tail',
    ({ code, tail }) => {
      const response = rankLicenses(
        `/* SPDX-License-Identifier: MIT */ ${code} ${tail}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('conflicts')
    },
  )

  it.each([
    "The documentation for this project\n\nisn't licensed under MIT.",
    "The documentation for this project.\nisn't licensed under MIT.",
  ])('keeps document ownership out of independent denials: %s', (tail) => {
    const response = rankLicenses(
      `SPDX-License-Identifier: MIT\n${tail}`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('conflicts')
  })

  it.each([
    'The documentation for\nthis project is not open source.',
    'The bundled dependency of\nthis project is unlicensed.',
  ])('keeps wrapped no-license ownership in source comments: %s', (tail) => {
    const response = rankLicenses(
      `/* SPDX-License-Identifier: MIT */\nif (ok) {\n/* ${tail} */\n}`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results).toHaveLength(1)
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })

  it('keeps wrapped dependency denials beside a bare license title', () => {
    const response = rankLicenses(
      "MIT License\n\nThe bundled dependency used by\nthis project isn't licensed under MIT.",
      licenses,
      { includeDiffs: false },
    )
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it.each(
    [
      'The documentation for\nthis project is unlicensed.',
      'The documentation for this project is unlicensed.',
      'The bundled dependency used by\nthis project is unlicensed.',
      "The bundled dependency used by\nthis project isn't licensed under MIT.",
    ].flatMap((tail) =>
      ['License: MIT', 'MIT License', 'Licensed under MIT.', ''].flatMap(
        (header) =>
          (header === 'License: MIT' ? [false, true] : [true]).map(
            (withBody) => ({ header, tail, withBody }),
          ),
      ),
    ),
  )(
    'keeps wrapped no-license ownership outside SPDX ($header, $withBody): $tail',
    ({ header, tail, withBody }) => {
      const body = withBody ? `${requiredLicenseText('MIT')}\n\n` : ''
      const response = rankLicenses(`${header}\n\n${body}${tail}`, licenses, {
        includeDiffs: false,
      })
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
      expect(response.message).not.toContain('conflicts')
    },
  )

  it.each([
    'The documentation for\nthis project is unlicensed.',
    'The bundled dependency used by\nthis project is unlicensed.',
  ])('keeps label ownership in wrapped source comments: %s', (tail) => {
    const response = rankLicenses(
      `/* License: MIT */\nif (ok) {\n/* ${tail} */\n}`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results[0]).toMatchObject({ licenseId: 'MIT' })
    expect(response.message).not.toContain('conflicts')
  })

  it.each([
    'The documentation for\n\nThis project is unlicensed.',
    'The documentation for.\nThis project is unlicensed.',
    'The bundled dependency used by:\nThis project is unlicensed.',
  ])('keeps independent no-license states beside plain labels: %s', (tail) => {
    const response = rankLicenses(`License: MIT\n${tail}`, licenses, {
      includeDiffs: false,
    })
    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('conflicts')
  })

  it.each([
    'if (ok) { /* This project is not licensed under MIT. */ }',
    'class Example { /* This project is unlicensed. */ }',
  ])('keeps genuine project denials in source blocks: %s', (code) => {
    const response = rankLicenses(
      `/* SPDX-License-Identifier: MIT */ ${code} The software is provided AS IS.`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('conflicts')
  })

  it.each(
    [
      'is not licensed under MIT',
      "isn't licensed under MIT",
      'is unlicensed',
    ].flatMap((predicate) =>
      ['if (ok)', 'class Example'].flatMap((code) =>
        [false, true].flatMap((block) =>
          ['\n', '\n\n', '\r\n \r\n'].map((gap) => ({
            predicate,
            code,
            block,
            gap,
          })),
        ),
      ),
    ),
  )(
    'keeps source comment denial paragraphs: $code $predicate $block $gap',
    ({ predicate, code, block, gap }) => {
      const condition = block
        ? '/* If needed, contact us */'
        : '// If needed, contact us'
      const denial = block
        ? `/* This project ${predicate}. */`
        : `// This project ${predicate}.`
      const response = rankLicenses(
        `/* SPDX-License-Identifier: MIT */\n${code} {\n${condition}${gap}${denial}\n}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('conflicts')
    },
  )

  it.each(
    [
      'is not licensed under MIT',
      "isn't licensed under MIT",
      'is unlicensed',
    ].flatMap((predicate) =>
      ['If needed,', 'If the LICENSE file is missing,'].flatMap((condition) =>
        ['plain', 'line', 'block'].map((kind) => ({
          predicate,
          condition,
          kind,
        })),
      ),
    ),
  )(
    'keeps incomplete conditional license statements: $predicate $condition $kind',
    ({ predicate, condition, kind }) => {
      const denial = `This project ${predicate}.`
      const input =
        kind === 'plain'
          ? `SPDX-License-Identifier: MIT\n${condition}\n${denial}`
          : `/* SPDX-License-Identifier: MIT */\nif (ok) {\n${
              kind === 'line'
                ? `// ${condition}\n// ${denial}`
                : `/* ${condition} */\n/* ${denial} */`
            }\n}`
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    },
  )

  it.each(
    [
      'is not licensed under MIT',
      "isn't licensed under MIT",
      'is unlicensed',
    ].flatMap((predicate) =>
      [false, true].map((withBody) => ({ predicate, withBody })),
    ),
  )(
    'keeps independent denials after complete conditional directives ($withBody): $predicate',
    ({ predicate, withBody }) => {
      const body = withBody ? `\n${requiredLicenseText('MIT')}\n\n` : ''
      const response = rankLicenses(
        `SPDX-License-Identifier: MIT\n${body}If needed, contact us\nThis project ${predicate}.`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('conflicts')
    },
  )

  it.each(
    [
      ["isn't licensed under MIT", 'is unlicensed'],
      ['is unlicensed', "isn't licensed under MIT"],
    ].flatMap(([first, second]) =>
      ['and', 'or', 'nor'].flatMap((conjunction) =>
        [` ${conjunction}\n`, `\n${conjunction} `].flatMap((separator) =>
          [false, true].map((withBody) => ({
            tail: `If the LICENSE file is missing, this project ${first}${separator}this project ${second}.`,
            withBody,
          })),
        ),
      ),
    ),
  )(
    'keeps conditional license conjunctions across lines ($withBody): $tail',
    ({ tail, withBody }) => {
      const body = withBody ? `\n${requiredLicenseText('MIT')}\n\n` : ''
      const response = rankLicenses(
        `SPDX-License-Identifier: MIT\n${body}${tail}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    },
  )

  it.each(
    ['label', 'line', 'block'].flatMap((kind) =>
      [false, true].map((withBody) => ({ kind, withBody })),
    ),
  )(
    'keeps wrapped conditional conjunctions beside labels and source comments: $kind $withBody',
    ({ kind, withBody }) => {
      const body = withBody ? `\n${requiredLicenseText('MIT')}\n\n` : ''
      const condition =
        "If the LICENSE file is missing, this project isn't licensed under MIT"
      const continuation = 'and this project is unlicensed.'
      const input =
        kind === 'label'
          ? `License: MIT\n${body}${condition}\n${continuation}`
          : `/* SPDX-License-Identifier: MIT */\n${body}if (ok) {\n${
              kind === 'line'
                ? `// ${condition}\n// ${continuation}`
                : `/* ${condition} */\n/* ${continuation} */`
            }\n}`
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(response.results[0]).toMatchObject({ licenseId: 'MIT' })
      expect(response.message).not.toContain('conflicts')
    },
  )

  it.each(
    ['\n\n', '.\n', ';\n'].flatMap((separator) =>
      [false, true].map((withBody) => ({ separator, withBody })),
    ),
  )(
    'keeps independent denials after conditional conjunction boundaries: $separator $withBody',
    ({ separator, withBody }) => {
      const body = withBody ? `\n${requiredLicenseText('MIT')}\n\n` : ''
      const response = rankLicenses(
        `SPDX-License-Identifier: MIT\n${body}If the LICENSE file is missing, this project isn't licensed under MIT${separator}and this project is unlicensed.`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('conflicts')
    },
  )

  it.each([
    "if (ok) {} If the LICENSE file is missing, this project isn't licensed under MIT.",
    "class Example {} If the LICENSE file is missing, this project isn't licensed under MIT.",
    'if (ok) {} This project is unlicensed if the LICENSE file is missing.',
    'class Example {} This project is unlicensed if the LICENSE file is missing.',
    'If {the license is absent}, this project is unlicensed.',
  ])('retains conditional prose around source syntax: %s', (tail) => {
    const response = rankLicenses(
      `/* SPDX-License-Identifier: MIT */ ${tail}`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })

  it('rejects restrictive SPDX tails', () => {
    for (const tail of [
      'Do not redistribute',
      'This source file is proprietary.',
      'This project is not licensed under MIT.',
      'No part of this project is MIT licensed.',
      'No part of this project is licensed under MIT.',
      'This source file is not licensed under any open source license.',
      'This tool is proprietary.',
      'The tool is proprietary.',
      'The parser is proprietary.',
      'This project is confidential.',
      'Confidential and proprietary.',
      'This project is for internal use only.',
      'This project is for internal use cases only.',
      'This project is for internal usage cases only.',
      'Private use only.',
      'For internal use cases only.',
      'For internal usage cases only.',
      'For nonprofit use only.',
      'For non-profit use only.',
      'For non profit use only.',
      'For educational use only.',
      'Academic use only.',
      'Research use only.',
      'This project is proprietary.' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || ''),
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' + String.fromCharCode(10, 10) + tail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, tail).toBe('mixed-license-text')
      expect(response.results, tail).toHaveLength(0)
      expect(response.message, tail).toContain('conflicts')
    }
  })

  it('rejects restrictive same-line SPDX tails', () => {
    for (const input of [
      'SPDX-License-Identifier: MIT for internal use only',
      'SPDX-License-Identifier: MIT for commercial license only',
      'SPDX-License-Identifier: MIT for documentation license only',
      'SPDX-License-Identifier: MIT for non commercial license only',
      'SPDX-License-Identifier: MIT; internal use only',
      'SPDX-License-Identifier: MIT; commercial license only',
      'SPDX-License-Identifier: MIT; documentation license only',
      'SPDX-License-Identifier: MIT; non commercial license only',
      'SPDX-License-Identifier: MIT; INTERNAL USE ONLY',
      'SPDX-License-Identifier: MIT; private use only',
      'SPDX-License-Identifier: MIT; SSPL-1.0 for internal use only',
      'SPDX-License-Identifier: MIT; Apache-2.0 SSPL-1.0 for internal use only',
      'SPDX-License-Identifier: MIT; LicenseRef-Proprietary for internal use only',
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('mixed-license-text')
      expect(response.results, input).toHaveLength(0)
      expect(response.message, input).toContain('conflicts')
    }
  })

  it('rejects restrictive same-line SPDX tails before full bodies', () => {
    for (const prefix of [
      'SPDX-License-Identifier: MIT for internal use only',
      'SPDX-License-Identifier: MIT Apache-2.0 for internal use only',
      'SPDX-License-Identifier: MIT; This project is proprietary.',
    ]) {
      const response = rankLicenses(
        prefix + String.fromCharCode(10, 10) + (byId.get('MIT') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, prefix).toBe('mixed-license-text')
      expect(response.results, prefix).toHaveLength(0)
      expect(response.message, prefix).toContain('conflicts')
    }
  })

  const spdxCommentWrappers = [
    { open: '/* ', close: ' */' },
    { open: '/*! ', close: ' */' },
    { open: '<!-- ', close: ' -->' },
  ]

  it.each(spdxCommentWrappers)(
    'keeps restrictive SPDX tails inside $open comment wrappers',
    ({ open, close }) => {
      for (const restriction of ['internal use only', 'No commercial use.']) {
        for (const body of ['', '\n\n' + requiredLicenseText('MIT')]) {
          expectNoExactOrLikelyLicense(
            `${open}SPDX-License-Identifier: MIT; ${restriction}${close}${body}`,
            'MIT',
          )
        }
      }
    },
  )

  it.each(spdxCommentWrappers)(
    'keeps ordinary SPDX declarations inside $open comment wrappers',
    ({ open, close }) => {
      for (const body of ['', '\n\n' + requiredLicenseText('MIT')]) {
        const response = rankLicenses(
          `${open}SPDX-License-Identifier: MIT${close}${body}`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
      }
    },
  )

  it('does not treat standalone SPDX exceptions as body license declarations', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10, 10) +
        'License: Classpath-exception-2.0',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('spdx-expression')
    expect(response.message).not.toContain('conflicts')
    expect(response.results[0]?.licenseId).toBe('MIT')
  })

  it('ignores benign SPDX annotation tails after known IDs', () => {
    for (const [input, licenseId] of [
      ['SPDX-License-Identifier: MIT License', 'MIT'],
      ['SPDX-License-Identifier: MIT (MIT License)', 'MIT'],
      ['SPDX-License-Identifier: MIT (The MIT License)', 'MIT'],
      ['/* SPDX-License-Identifier: MIT (MIT License) */', 'MIT'],
      ['/*\n * SPDX-License-Identifier: MIT (MIT License) */', 'MIT'],
      ['<!-- SPDX-License-Identifier: MIT (MIT License) -->', 'MIT'],
      ['SPDX-License-Identifier: Apache-2.0 (Apache License)', 'Apache-2.0'],
      [
        'SPDX-License-Identifier: Apache-2.0 (The Apache License 2.0)',
        'Apache-2.0',
      ],
      ['SPDX-License-Identifier: CC0-1.0 (public domain)', 'CC0-1.0'],
      ['SPDX-License-Identifier: ISC (The ISC License)', 'ISC'],
      ['SPDX-License-Identifier: WTFPL (WTFPL License)', 'WTFPL'],
    ] as const) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('spdx-expression')
      expect(response.message, input).toContain(
        'SPDX license identifier detected',
      )
      expect(response.results[0]?.licenseId, input).toBe(licenseId)
      expect(response.results[0]?.confidence, input).toBe('Exact')
    }
  })

  it('does not ignore restrictive SPDX annotation tails after known IDs', () => {
    for (const [input, inputType, message] of [
      [
        'SPDX-License-Identifier: MIT (commercial license only)',
        'mixed-license-text',
        'restrictive license text',
      ],
      [
        'SPDX-License-Identifier: MIT (internal license only)',
        'mixed-license-text',
        'restrictive license text',
      ],
      [
        'SPDX-License-Identifier: MIT (documentation license only)',
        'mixed-license-text',
        'restrictive license text',
      ],
      [
        'SPDX-License-Identifier: MIT (proprietary license)',
        'unknown',
        'Unknown',
      ],
      [
        'SPDX-License-Identifier: MIT (license for internal use only)',
        'unknown',
        'Unknown',
      ],
    ] as const) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe(inputType)
      expect(response.results, input).toHaveLength(0)
      expect(response.message, input).toContain(message)
    }
  })

  it('does not ignore mismatched SPDX annotation tails after known IDs', () => {
    for (const [input, declaredId] of [
      ['SPDX-License-Identifier: MIT (Apache License)', 'MIT'],
      ['SPDX-License-Identifier: Apache-2.0 (MIT License)', 'Apache-2.0'],
      ['SPDX-License-Identifier: Apache-2.0 (Apache)', 'Apache-2.0'],
      ['SPDX-License-Identifier: MIT (public domain)', 'MIT'],
      ['SPDX-License-Identifier: MIT License (public domain)', 'MIT'],
      ['SPDX-License-Identifier: MIT License (Apache License)', 'MIT'],
    ] as const) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).not.toBe('spdx-expression')
      expect(response.spdxExpression, input).toBeUndefined()
      expect(
        response.results.some(
          (result) =>
            result.licenseId === declaredId && result.confidence === 'Exact',
        ),
        input,
      ).toBe(false)
      expect(response.message, input).toMatch(/Unknown|conflicts/)
    }
  })

  it('checks conflicts after benign SPDX annotation tails', () => {
    for (const [input, licenseId] of [
      [
        'SPDX-License-Identifier: MIT (MIT License)\nApache License 2.0',
        'Apache-2.0',
      ],
      [
        'SPDX-License-Identifier: MIT License (MIT License)\nApache License 2.0',
        'Apache-2.0',
      ],
      [
        'SPDX-License-Identifier: Apache-2.0 (Apache License)\nMIT License',
        'MIT',
      ],
      ['SPDX-License-Identifier: ISC License\n0BSD License', '0BSD'],
    ] as const) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('mixed-license-text')
      expect(response.message, input).toContain('conflicts')
      expect(response.results[0]?.licenseId, input).toBe(licenseId)
    }
  })

  it('keeps duplicate declared title bodies after benign SPDX annotation tails', () => {
    for (const [input, licenseId] of [
      ['SPDX-License-Identifier: MIT (MIT License)\nMIT License', 'MIT'],
      ['SPDX-License-Identifier: MIT (MIT License)\nThe MIT License', 'MIT'],
      ['SPDX-License-Identifier: 0BSD (0BSD License)\n0BSD License', '0BSD'],
      [
        'SPDX-License-Identifier: WTFPL (WTFPL License)\nWTFPL License',
        'WTFPL',
      ],
    ] as const) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('spdx-expression')
      expect(response.spdxExpression, input).toBe(licenseId)
      expect(response.results[0]?.licenseId, input).toBe(licenseId)
      expect(response.results[0]?.confidence, input).toBe('Exact')
    }
  })

  it('does not hide unsupported SPDX declarations behind benign annotations', () => {
    for (const input of [
      'SPDX-License-Identifier: MIT (MIT License)\nSPDX-License-Identifier: LicenseRef-Commercial License',
      'SPDX-License-Identifier: MIT (MIT License)\nSPDX-License-Identifier: Foo-1.0 License',
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).not.toBe('spdx-expression')
      expect(response.spdxExpression, input).toBeUndefined()
      expect(
        response.results.some(
          (result) =>
            result.licenseId === 'MIT' && result.confidence === 'Exact',
        ),
        input,
      ).toBe(false)
    }
  })

  it('routes unknown SPDX WITH exceptions to review before body matches', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT WITH Foo-exception' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.spdxExpression).toBe('MIT WITH Foo-exception')
    expect(response.message).toContain('SPDX expression needs review')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Possible',
      flags: { needsManualReview: true },
    })
  })

  it('does not synthesize invalid SPDX expressions from annotated IDs', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT License' +
        String.fromCharCode(10) +
        'SPDX-License-Identifier: Apache-2.0 License',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('unknown')
    expect(response.spdxExpression).toBeUndefined()
    expect(response.results).toHaveLength(0)
  })

  it('does not reduce compound SPDX annotations to the first declared ID', () => {
    for (const input of [
      'SPDX-License-Identifier: MIT Apache-2.0 License',
      'SPDX-License-Identifier: MIT OR Apache-2.0 License',
      '/* SPDX-License-Identifier: MIT OR Apache-2.0 License */',
      'SPDX-License-Identifier: MIT AND Apache-2.0 License',
      'SPDX-License-Identifier: MIT WITH LLVM-exception License',
      'SPDX-License-Identifier: MIT Apache License 2.0',
      'SPDX-License-Identifier: MIT --> Apache License 2.0',
      'SPDX-License-Identifier: MIT */ Apache License 2.0',
      'SPDX-License-Identifier: MIT Apache License 2.0\nBSD 3-Clause License',
      'SPDX-License-Identifier: The MIT License\nSPDX-License-Identifier: Apache License 2.0\nBSD 3-Clause License',
      'SPDX-License-Identifier: The MIT License Apache License 2.0\nBSD 3-Clause License',
      '<!-- SPDX-License-Identifier: MIT Apache-2.0 --> Notes. BSD 3-Clause License',
      '<!-- SPDX-License-Identifier: MIT (Apache-2.0) --> Apache License 2.0',
      '<!-- SPDX-License-Identifier: MIT Apache License 2.0 --> Notes. BSD 3-Clause License',
      '/* SPDX-License-Identifier: MIT Apache-2.0 */ Notes. BSD 3-Clause License',
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).not.toBe('spdx-expression')
      expect(response.spdxExpression, input).toBeUndefined()
      expect(
        response.results.some(
          (result) =>
            result.licenseId === 'MIT' && result.confidence === 'Exact',
        ),
        input,
      ).toBe(false)
      expect(response.message, input).toContain('Unknown')
    }
  })

  it('ignores stray explicit SPDX closing markers before body fallback', () => {
    for (const input of [
      'SPDX-License-Identifier: MIT -->' +
        String.fromCharCode(10) +
        'Apache License 2.0',
      'SPDX-License-Identifier: MIT */' +
        String.fromCharCode(10) +
        'Apache License 2.0',
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('mixed-license-text')
      expect(response.results[0]?.licenseId, input).toBe('Apache-2.0')
      expect(response.message, input).toContain(
        'Malformed SPDX identifier ignored',
      )
    }
  })

  it('rejects SPDX-like tails after complete supported license text', () => {
    for (const tail of [
      'SSPL-1.0',
      'SSPL-1.0 (Server Side Public License)',
      'Apache-2.0 (Apache License)',
      'BUSL-1.1',
      'Elastic-2.0',
      'PolyForm-Noncommercial-1.0.0',
      'Not-A-License',
      'LicenseRef-',
      'DocumentRef-doc:LicenseRef-',
      'MIT WITH GPL-2.0-only',
      'MIT WITH LicenseRef-Custom',
      'MIT with GPL-2.0-only',
      'MIT with LicenseRef-Custom',
      'LicenseRef- or Apache-2.0',
      'GPL-2.0+',
    ]) {
      const response = rankLicenses(
        (byId.get('MIT') || '') + String.fromCharCode(10, 10) + tail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, tail).toBe('mixed-license-text')
      expect(response.results, tail).toHaveLength(0)
      expect(response.message, tail).toContain('conflicts')
    }
  })

  it('does not reject third-party SPDX-like tails after supported license text', () => {
    for (const tail of [
      'License: MIT',
      'License: MIT (MIT License)',
      'DocumentRef-guide',
      'Reference: DocumentRef-guide',
      'DocumentRef-doc:Section-1',
      'Third-party dependencies:' +
        String.fromCharCode(10) +
        'Apache-2.0' +
        String.fromCharCode(10) +
        'License: Elastic-2.0',
      'Third-party dependencies:' +
        String.fromCharCode(10) +
        'License: Apache-2.0 (Apache License)',
      'Third-party notices:' +
        String.fromCharCode(10) +
        'Thank you for reading.' +
        String.fromCharCode(10) +
        'License: Elastic-2.0',
    ]) {
      const response = rankLicenses(
        (byId.get('MIT') || '') + String.fromCharCode(10, 10) + tail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.message, tail).not.toContain('conflicts')
      expect(response.results[0], tail).toMatchObject({
        licenseId: 'MIT',
      })
    }
  })

  it('does not report scoped-away full license bodies as current licenses', () => {
    for (const prefix of ['Docs:', 'Sample license text:']) {
      const response = rankLicenses(
        prefix + String.fromCharCode(10, 10) + (byId.get('MIT') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, prefix).toBe('full-license-text')
      expect(response.message, prefix).toContain('Unknown')
      expect(response.results, prefix).toHaveLength(0)
    }
  })

  it(
    'keeps SPDX identifiers with restrictive third-party full-license tails',
    { timeout: 60_000 },
    () => {
      for (const tail of [
        'License: Proprietary',
        'License Identifier: Proprietary',
        'License: private',
        'License Identifier: redistribution prohibited',
        'License: Proprietary' +
          String.fromCharCode(10) +
          'License Identifier: Proprietary',
        'License' + String.fromCharCode(10) + 'Proprietary',
        'License: MIT' + String.fromCharCode(10) + 'License: Proprietary',
      ]) {
        const response = rankLicenses(
          'SPDX-License-Identifier: MIT' +
            String.fromCharCode(10, 10) +
            'Third-party notices:' +
            String.fromCharCode(10) +
            tail +
            String.fromCharCode(10, 10) +
            (byId.get('MIT') || ''),
          licenses,
          { includeDiffs: false },
        )

        expect(response.inputType, tail).toBe('spdx-expression')
        expect(response.message, tail).not.toContain('conflicts')
        expect(response.results[0], tail).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
        })
      }

      for (const body of [
        'Previously licensed as' +
          String.fromCharCode(10) +
          'License: Proprietary',
        'License: Proprietary' +
          String.fromCharCode(10) +
          'For documentation only',
        'License: Proprietary' +
          String.fromCharCode(10) +
          'For documentation only' +
          String.fromCharCode(10) +
          'For example purposes only',
        'License' +
          String.fromCharCode(10) +
          'Proprietary' +
          String.fromCharCode(10) +
          'For documentation only',
      ]) {
        const response = rankLicenses(
          'SPDX-License-Identifier: MIT' +
            String.fromCharCode(10, 10) +
            body +
            String.fromCharCode(10, 10) +
            (byId.get('MIT') || ''),
          licenses,
          { includeDiffs: false },
        )

        expect(response.inputType, body).toBe('spdx-expression')
        expect(response.message, body).not.toContain('conflicts')
        expect(response.results[0], body).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
        })
      }

      for (const tail of [
        'This library is for internal use only.',
        'See license document.' +
          String.fromCharCode(10, 10) +
          'This library is for internal use only.',
      ]) {
        const response = rankLicenses(
          'SPDX-License-Identifier: MIT' +
            String.fromCharCode(10, 10) +
            'Third-party notices:' +
            String.fromCharCode(10, 10) +
            (byId.get('Apache-2.0') || '') +
            String.fromCharCode(10, 10) +
            tail,
          licenses,
          { includeDiffs: false },
        )

        expect(response.inputType, tail).toBe('spdx-expression')
        expect(response.message, tail).not.toContain('conflicts')
        expect(response.results[0], tail).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
        })
      }

      for (const prefix of ['MIT', 'SPDX-License-Identifier: MIT']) {
        const response = rankLicenses(
          prefix +
            String.fromCharCode(10, 10) +
            'Third-party notices:' +
            String.fromCharCode(10, 10) +
            (byId.get('MIT') || '') +
            String.fromCharCode(10, 10) +
            'This library is for internal use only.',
          licenses,
          { includeDiffs: false },
        )

        expect(response.inputType, prefix).toBe('spdx-expression')
        expect(response.message, prefix).not.toContain('conflicts')
        expect(response.results[0], prefix).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
        })
      }

      for (const prefix of ['MIT', 'SPDX-License-Identifier: MIT']) {
        const response = rankLicenses(
          prefix +
            String.fromCharCode(10, 10) +
            'Project license' +
            String.fromCharCode(10, 10) +
            (byId.get('MIT') || '') +
            String.fromCharCode(10, 10) +
            'Third-party notices:' +
            String.fromCharCode(10, 10) +
            (byId.get('Apache-2.0') || '') +
            String.fromCharCode(10, 10) +
            'This library is for internal use only.',
          licenses,
          { includeDiffs: false },
        )

        expect(response.inputType, prefix).toBe('spdx-expression')
        expect(response.message, prefix).not.toContain('conflicts')
        expect(response.results[0], prefix).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
        })
      }
    },
  )

  it('rejects project-scoped restrictive labels after inactive sections', () => {
    for (const body of [
      'Third-party notices:' +
        String.fromCharCode(10) +
        'Project license: Proprietary',
      'Third-party notices:' +
        String.fromCharCode(10) +
        'Project license: private',
      'Third-party notices:' +
        String.fromCharCode(10) +
        'Project license' +
        String.fromCharCode(10) +
        'Proprietary',
      'Third-party notices:' +
        String.fromCharCode(10) +
        'Source license: Proprietary',
      'Third-party notices:' +
        String.fromCharCode(10) +
        'Package license identifier: distribution prohibited',
      'Project licensing' +
        String.fromCharCode(10) +
        'License: Proprietary' +
        String.fromCharCode(10) +
        'For documentation only',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' +
          String.fromCharCode(10, 10) +
          body +
          String.fromCharCode(10, 10) +
          (byId.get('MIT') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, body).toBe('mixed-license-text')
      expect(response.results, body).toHaveLength(0)
      expect(response.message, body).toContain('restrictive license text')
    }
  }, 10_000)

  it('keeps unsupported SPDX body matches with inactive restrictive labels', () => {
    for (const prefix of [
      'SPDX-License-Identifier: LicenseRef-Custom',
      'SPDX-License-Identifier: see LICENSE file',
    ]) {
      const response = rankLicenses(
        prefix +
          String.fromCharCode(10, 10) +
          'Third-party notices:' +
          String.fromCharCode(10) +
          'License: private' +
          String.fromCharCode(10, 10) +
          (byId.get('MIT') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, prefix).toBe('mixed-license-text')
      expect(response.message, prefix).not.toContain('conflicts')
      expect(response.results[0], prefix).toMatchObject({
        licenseId: 'MIT',
      })
    }
  }, 10_000)

  it('keeps body section boundaries after stripping SPDX declaration lines', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: MIT' +
        String.fromCharCode(10, 10) +
        'Third-party notices:' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || '') +
        String.fromCharCode(10, 10) +
        'Project license' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('spdx-expression')
    expect(response.message).not.toContain('conflicts')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })

  it('keeps SPDX identifiers when prose negates a different license', () => {
    for (const tail of [
      'This project is not licensed under Apache-2.0.',
      'No part of this project is Apache-2.0 licensed.',
      'No part of this project is licensed under Apache-2.0.',
    ]) {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT' + String.fromCharCode(10, 10) + tail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, tail).toBe('spdx-expression')
      expect(response.spdxExpression, tail).toBe('MIT')
      expect(response.results[0], tail).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }
  })

  it('rejects contradictory license label suffixes', () => {
    for (const input of [
      'License: MIT for internal use only',
      'License: MIT\nThis project is not licensed under MIT.',
      'License: MIT\nNo part of this project is MIT licensed.',
      'License: MIT\nNo part of this project is licensed under MIT.',
      'License: MIT\nThis project is not licensed under any open source license.',
      'License: MIT\nThis source file is not licensed under any open source license.',
      'License: MIT\nThis project is not made available under any open source license.',
      'License: MIT\nNo permission is granted to use this project.',
      'License: MIT\nNo license is granted.',
      'License: MIT\nPermission is not granted.',
      'License: MIT\nThis project is for internal use only.',
      'License: MIT\nCommercial license only.',
      'License: MIT\nCommercial license only, contact us for terms.',
      'License: MIT\nInternal license only.',
      'License: MIT\nFor commercial license only.',
      'License: MIT\nNon commercial license only.',
      'License: MIT\nThis project has a commercial license only.',
      'License: MIT\nThis project has a commercial license only available upon request.',
      'License: MIT\n\nThird-party notices\nThis project has a commercial license only.',
      'License: MIT\n\nThird-party notices\nThis project has a commercial license only available upon request.',
      'License: MIT\nThis project has an internal license only.',
      'License: MIT\nThe project license is commercial license only.',
      "License: MIT\nThis project's license is commercial license only available upon request.",
      'License: MIT\n\nThird-party notices\nProject notice: Commercial license only.',
      'License: MIT\nThis component has a commercial license only.',
      'License: MIT\nThe component has a commercial license only.',
      'License: MIT\nNotes: Commercial license only.',
      'License: MIT\nNotes: Commercial license only available upon request.',
      'License: MIT\nProject notice: Commercial license only.',
      'License: MIT\nLicense: Commercial license only.',
      'License: MIT\nLicense:\nCommercial license only available upon request.',
      'License: MIT\nLicense: Internal license only.',
      'License: MIT\nConfidential.',
      'License: MIT\nSource available only.',
      'License: MIT\nSource code available only.',
    ]) {
      expectNoExactOrLikelyLicense(input, 'MIT')
    }

    for (const input of [
      'License: GPLv2 or later\nSource available only.',
      'License: GPLv2 or later\nSource code available only.',
    ]) {
      expectNoExactOrLikelyLicense(input, 'GPL-2.0-or-later')
    }
  })

  it.each(['License: MIT', 'Licensed under the MIT License.'])(
    'rejects additional permission requirements after %s',
    (header) => {
      for (const tail of [
        'Distribution requires prior written consent.',
        'Commercial use requires written permission.',
        'Use requires not only attribution but permission.',
      ]) {
        expectNoExactOrLikelyLicense(`${header}\n${tail}`, 'MIT')
      }
    },
  )

  it.each(['License: MIT', 'Licensed under the MIT License.'])(
    'keeps benign permission requirements after %s',
    (header) => {
      for (const tail of [
        'Distribution requires no prior written consent.',
        'Use requires no permission.',
        'Commercial use requires the permission notice to be retained.',
        'Redistribution requires retaining the permission and copyright notices.',
        'Third-party notices:\nDistribution requires prior written consent.',
      ]) {
        const input = `${header}\n${tail}`
        const response = rankLicenses(input, licenses, { includeDiffs: false })

        expect(response.results[0], input).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Likely',
          flags: { needsManualReview: false },
        })
      }
    },
  )

  describe('additional license requirements', () => {
    const requirements = [
      'Commercial use requires a separate license.',
      'Commercial use requires an additional license.',
      'Commercial use requires a paid license.',
      'A separate commercial license is required for commercial use.',
      'You must obtain a commercial license for commercial use.',
      'You must obtain a commercial license for use of the software.',
      'Commercial use is subject to a separate agreement.',
      'A separate commercial license is required.',
      'A separate commercial license is required for your use of this software.',
      'You must obtain a separate license.',
      'A separate commercial license is required to use the software.',
      'You must purchase a commercial license to use the software.',
      'You shall acquire an additional license to distribute the software.',
    ]

    it.each(requirements)(
      'rejects the mandatory condition: %s',
      (requirement) => {
        for (const id of ['Apache-2.0', 'MIT']) {
          const body = requiredLicenseText(id)
          for (const text of [
            `${requirement}\n\n${body}`,
            `${body}\n\n${requirement}`,
          ]) {
            const response = rankLicenses(
              `License: ${id}\n\n${text}`,
              licenses,
              {
                includeDiffs: false,
              },
            )
            expect(response.results, id).toHaveLength(0)
            expect(response.message, id).toContain('restrictive license text')
          }
        }
      },
    )

    it.each([
      'Contact us to purchase a commercial license.',
      'Commercial use does not require a separate license.',
      'No separate commercial license is required for commercial use.',
      'You may obtain a commercial license for commercial use.',
      'Commercial use is not subject to a separate agreement.',
      'Distribution requires a separate license notice.',
      'You must retain a license notice for commercial use.',
      'You may purchase a commercial license to use the software.',
      'No separate commercial license is required to use the software.',
      'You must retain a license notice to distribute the software.',
      'No separate commercial license is required.',
      'A commercial license is required for priority support.',
      'You may obtain a separate license.',
    ])('preserves the nonrestrictive statement: %s', (statement) => {
      const response = rankLicenses(
        `License: Apache-2.0\n\n${requiredLicenseText('Apache-2.0')}\n\n${statement}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.message).not.toContain('conflict')
      expect(response.results[0]).toMatchObject({
        licenseId: 'Apache-2.0',
        flags: { needsManualReview: false },
      })
    })

    describe('project-owned additional license requirements', () => {
      const requirements = [
        'This project requires a paid license for commercial use.',
        'Our software needs a separate license for redistribution.',
        'The codebase requires an additional agreement to modify the code.',
        'These files require a commercial licence for use.',
        'This repository requires a separate license.',
        'Main project source code requires a paid license for use.',
      ]

      it.each([
        'This project requires a paid license to use priority support for this project and its tools.',
        'This project requires a paid license to use priority support for this project or its tools.',
        'This project requires a paid license to use priority support on weekends and holidays.',
        'This project requires a paid license to use priority support and technical support.',
        'This project requires a paid license to use priority support or technical support.',
        'This project requires a paid license to use priority support and to use technical support.',
        'This project requires a paid license to use priority support for this project and to use technical support.',
        'This project requires a paid license to use priority support and to use technical support for this project.',
        'This project requires a paid license to use priority modification support.',
        'This project requires a paid license to use priority support for this project and a commercial license to use technical support.',
        'This project requires a paid license to use priority support and a commercial license to use technical support.',
        'This project requires a paid license to use priority support or a commercial license for use of technical support.',
        'This project requires a paid license to use priority support and a commercial license for technical support.',
        'This project requires a paid license to use priority support and a commercial license to use technical support and a separate license for use of commercial support.',
        'This project requires a paid license to use priority support only and a commercial license to use technical support.',
        'This project requires a paid license for priority support only or a commercial license for technical support only.',
        'This project requires a paid license for priority support and a commercial license for technical support.',
        'This project requires a paid license for priority support and a commercial license for your technical support.',
        'This project requires a paid license for priority support for this project and a commercial license for your technical support.',
        'This project requires a paid license for priority support and a commercial license for your commercial use of customer support.',
        'This project requires a paid license for priority support and customer support.',
        'This project requires a paid license for priority support and to use customer support.',
        'This project requires a paid license for priority support and a commercial license to use customer support.',
      ])('preserves coordinated support purposes: %s', (tail) => {
        for (const input of [
          `SPDX-License-Identifier: MIT\n${tail}`,
          `License: MIT\n${tail}`,
          `SPDX-License-Identifier: MIT\n${requiredLicenseText('MIT')}\n\n${tail}`,
          `// SPDX-License-Identifier: MIT\n// ${tail}`,
        ]) {
          const response = rankLicenses(input, licenses, {
            includeDiffs: false,
          })
          expect(response.results[0], input).toMatchObject({
            licenseId: 'MIT',
            flags: { needsManualReview: false },
          })
        }
      })

      it.each(requirements)(
        'rejects an active project requirement: %s',
        (tail) => {
          for (const header of [
            'SPDX-License-Identifier: MIT',
            'License: MIT',
          ]) {
            const response = rankLicenses(`${header}\n${tail}`, licenses, {
              includeDiffs: false,
            })
            expect(response.results, header).toHaveLength(0)
            if (header.startsWith('SPDX'))
              expect(response.message).toContain('restrictive license text')
          }
        },
      )

      it.each([
        'This project does not require a paid license for commercial use.',
        'This project requires no paid license for commercial use.',
        'This project may offer a paid license for commercial use.',
        'This project requires a paid license for priority support.',
        'This project requires a paid license\nfor priority support.',
        'This project requires a paid license to use priority support.',
        'This project requires a paid license for modification support.',
        'This project requires a paid license for use of the support service.',
        'This project requires a paid license\nto use priority support.',
        'This project requires a paid license for use\nof the support service.',
        'This project requires a paid license to use priority support for this project.',
        'This project requires a paid license for use of the support service from the vendor.',
        'This project requires a paid license for modification support during business hours.',
        'This project requires a paid license to use priority support only.',
        'This project requires a paid license\nto use priority support for this project.',
        'Please contact us if\nthis project requires a paid license for commercial use.',
        'It is not true that\nthis project requires a paid license for commercial use.',
        'This project requires a separate license notice for commercial use.',
        'This project requires a separate license\nnotice for commercial use.',
        'This project requires a separate license and copyright notice.',
        'The bundled dependency requires a paid license for commercial use.',
        'Third-party notices:\nThis library requires a separate license.',
      ])('preserves a nonrestrictive project statement: %s', (tail) => {
        for (const header of ['SPDX-License-Identifier: MIT', 'License: MIT']) {
          const response = rankLicenses(`${header}\n${tail}`, licenses, {
            includeDiffs: false,
          })
          expect(response.results[0], header).toMatchObject({
            licenseId: 'MIT',
            flags: { needsManualReview: false },
          })
          expect(response.message, header).not.toContain('conflict')
        }
      })

      it.each(['MIT', 'Apache-2.0'])(
        'rejects project requirements around the full %s license body',
        (id) => {
          const body = requiredLicenseText(id)
          for (const text of [
            `${requirements[0]}\n\n${body}`,
            `${body}\n\n${requirements[0]}`,
          ]) {
            const response = rankLicenses(
              `License: ${id}\n\n${text}`,
              licenses,
              {
                includeDiffs: false,
              },
            )
            expect(response.results).toHaveLength(0)
            expect(response.message).toContain('conflict')
          }
        },
      )

      it('retains explicit project ownership after third-party notices', () => {
        const response = rankLicenses(
          'SPDX-License-Identifier: MIT\nThird-party notices:\n' +
            requirements[0],
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
        expect(response.message).toContain('restrictive license text')
      })

      it.each(['MIT', 'Apache-2.0'])(
        'keeps a wrapped support purpose beside the full %s license body',
        (id) => {
          const body = requiredLicenseText(id)
          const support =
            'This project requires a paid license\nfor priority support.'
          for (const text of [
            `${support}\n\n${body}`,
            `${body}\n\n${support}`,
          ]) {
            const response = rankLicenses(
              `License: ${id}\n\n${text}`,
              licenses,
              {
                includeDiffs: false,
              },
            )
            expect(response.results[0]).toMatchObject({
              licenseId: id,
              flags: { needsManualReview: false },
            })
          }
        },
      )

      it.each([
        'This project requires a paid license.\nFor priority support, contact us.',
        'This project requires a paid license\n\nfor priority support.',
        'This project requires a separate license\nnotice for commercial use.\nThis project is proprietary.',
        'This project requires a paid license for commercial use with support.',
        'This project requires a paid license to use priority support and redistribute this project.',
        'This project requires a paid license to use priority support for this project and redistribution of this project.',
        'This project requires a paid license to use priority support and technical support and redistribute this project.',
        'This project requires a paid license to use priority support for this project and the use of this project.',
        'This project requires a paid license to use priority support for this project and commercial use of this project.',
        'This project requires a paid license to use priority support and to redistribute this project.',
        'This project requires a paid license to use priority support for this project and to redistribute this project.',
        'This project requires a paid license to use priority support for this project and a commercial license for commercial use.',
        'This project requires a paid license for priority support and redistribution of this project.',
        'This project requires a paid license for priority support for this project and to redistribute this project.',
        'This project requires a paid license to use priority support and a commercial license to use technical support and redistribute this project.',
        'This project requires a paid license to use priority support and a commercial license to use technical support and a separate license for commercial use.',
        'This project requires a paid license to use priority support and a commercial license to use technical support.\nNo permission to redistribute this project is granted.',
        'This project requires a paid license to use priority support for this project.\nNo redistribution is permitted.',
        'Please contact us if necessary.\nThis project requires a paid license for commercial use.',
        'Please contact us if necessary\n\nThis project requires a paid license for commercial use.',
        'This project requires a paid license to use priority support.\nThis project is proprietary.',
      ])(
        'does not let a wrapped qualifier erase another restriction: %s',
        (tail) => {
          const response = rankLicenses(
            `SPDX-License-Identifier: MIT\n${tail}`,
            licenses,
            {
              includeDiffs: false,
            },
          )
          expect(response.results).toHaveLength(0)
          expect(response.message).toContain('restrictive license text')
        },
      )

      it('recognizes a wrapped active requirement inside source comments', () => {
        const response = rankLicenses(
          '// SPDX-License-Identifier: MIT\n' +
            '// This project requires a paid license\n// for commercial use.',
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
        expect(response.message).toContain('restrictive license text')
      })

      it.each([
        'This project requires a paid license to use priority support for this project and a commercial license for commercial use.',
        'This project requires a paid license to use priority support and a commercial license for commercial use.',
        'This project requires a paid license to use priority support or a commercial license for commercial use.',
        'This project requires a paid license to use priority support only and a commercial license for commercial use.',
        'This project requires a paid license for priority support and a commercial license for commercial use.',
        'This project requires a paid license for priority support or a commercial license for commercial use.',
        'This project requires a paid license for priority support and a separate license for redistribution.',
        'This project requires a paid license for priority support for this project and a commercial license for commercial use.',
        'This project requires a paid license for priority support and a separate license for technical support and a commercial license for commercial use.',
        'This project requires a paid license for priority support and a commercial license for commercial use of this software.',
        'This project requires a paid license to use priority support for this project and a commercial license for commercial use of this software.',
        'This project requires a paid license for priority support and a commercial license for your commercial use.',
        'This project requires a paid license for priority support for this project and a commercial license for your commercial use.',
      ])(
        'keeps a second required license after a support purpose on all input paths: %s',
        (tail) => {
          for (const input of [
            `SPDX-License-Identifier: MIT\n${tail}`,
            `License: MIT\n${tail}`,
            `SPDX-License-Identifier: MIT\n${requiredLicenseText('MIT')}\n\n${tail}`,
            `// SPDX-License-Identifier: MIT\n// ${tail}`,
          ]) {
            const response = rankLicenses(input, licenses, {
              includeDiffs: false,
            })
            expect(response.results, input).toHaveLength(0)
          }
        },
      )

      it('keeps real requirements after source expressions across line endings', () => {
        for (const newline of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
          for (const code of [
            'this.project[requires](a.paid.license);',
            'this.project[requires ?? "requires"](a.paid.license);',
            'this.project[requires!](a.paid.license);',
            'this_project_requires(a_paid_license);',
          ]) {
            const response = rankLicenses(
              [
                '// SPDX-License-Identifier: MIT',
                code,
                '// This project requires a paid license.',
              ].join(newline),
              licenses,
              { includeDiffs: false },
            )
            expect(response.results).toHaveLength(0)
            expect(response.message).toContain('restrictive license text')
          }
        }
      })

      it('preserves a wrapped condition inside source comments', () => {
        const response = rankLicenses(
          '// SPDX-License-Identifier: MIT\n// Please contact us if\n' +
            '// this project requires a paid license for commercial use.',
          licenses,
          { includeDiffs: false },
        )
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
      })

      it.each([
        'This project requires a paid license to use priority support.',
        'This project requires a paid license for modification support.',
        'This project requires a paid license for use of the support service.',
        'This project requires a paid license to use priority support for this project.',
        'This project requires a paid license for use of the support service from the vendor.',
      ])('preserves the full MIT body beside a support purpose: %s', (tail) => {
        const response = rankLicenses(
          `SPDX-License-Identifier: MIT\n${requiredLicenseText('MIT')}\n\n${tail}`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
      })
    })

    it.each(['use', 'distribute'])(
      'rejects a mandatory license to %s this project after an SPDX declaration',
      (action) => {
        expectNoExactOrLikelyLicense(
          'SPDX-License-Identifier: MIT\n' +
            `You must purchase a commercial license to ${action} this project.`,
          'MIT',
        )
      },
    )

    it('keeps explicit project ownership in an additional licensing requirement', () => {
      const response = rankLicenses(
        'License: MIT\n\n' +
          requiredLicenseText('MIT') +
          '\n\nThird-party notices:\n' +
          'You must purchase a commercial license to use this project.',
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('conflict')
    })

    it.each(requirements)('preserves third-party scope: %s', (requirement) => {
      const input =
        `License: Apache-2.0\n\n${requiredLicenseText('Apache-2.0')}` +
        `\n\nThird-party notices:\n${requirement}`
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(response.message).not.toContain('conflict')
      expect(response.results[0]?.licenseId).toBe('Apache-2.0')

      const project = rankLicenses(
        `${input}\nProject license:\n${requirement}`,
        licenses,
        { includeDiffs: false },
      )
      expect(project.results).toHaveLength(0)
      expect(project.message).toContain('restrictive license text')
    })
  })

  describe('hereby permission denials', () => {
    it.each([
      'No permission is hereby granted.',
      'Permission is not hereby granted.',
      'Permission is hereby not granted.',
      'No license is hereby granted.',
      'No permission is hereby granted to use this software.',
      'Permission is not hereby granted for this project.',
      'Permission is hereby not granted to redistribute this software.',
      'No permission to redistribute this software is hereby granted.',
      'No permission for our repository is hereby granted.',
      'This project has proprietary dependencies but no permission is hereby granted.',
      'For this project, no permission is hereby granted to use this software.',
      'If you need help, contact the maintainer, but no permission is hereby granted to use this software.',
      'Unlike the bundled dependency, no permission is granted to use this software.',
      'Regardless of whether you pay a fee, no permission is granted to redistribute this software.',
    ])('preserves existing permission-denial results: %s', (tail) => {
      for (const header of ['SPDX-License-Identifier: MIT', 'License: MIT']) {
        const response = rankLicenses(`${header}\n${tail}`, licenses, {
          includeDiffs: false,
        })
        const unmodifiedDenial = rankLicenses(
          `${header}\n${tail.replace('hereby ', '')}`,
          licenses,
          { includeDiffs: false },
        )

        expect(response, header).toEqual(unmodifiedDenial)
        expect(response.results, header).toHaveLength(0)
        if (header.startsWith('SPDX'))
          expect(response.message).toContain('restrictive license text')
      }
    })

    it.each([
      'Permission is hereby granted.',
      'Permission is hereby granted to use this software.',
      'Permission to redistribute this software is hereby granted.',
      'No permission is hereby required.',
      'It is not true that no permission is hereby granted.',
      'If no permission is hereby granted, contact the maintainer.',
      'The claim that no permission to redistribute this software is hereby granted is false.',
      'For the bundled dependency, no permission to redistribute this software is hereby granted.',
      'Third-party notices:\nNo permission is hereby granted.',
      'Previously, no permission was hereby granted.',
      ...[
        'no permission is hereby granted to use this software',
        'permission is not hereby granted for this project',
        'permission is hereby not granted to redistribute this software',
      ].flatMap((denial) => [
        `It is not true that ${denial}.`,
        `If ${denial}, contact the maintainer.`,
        `The claim that ${denial} is false.`,
        `For the bundled dependency, ${denial}.`,
      ]),
    ])('preserves a nonrestrictive hereby statement: %s', (tail) => {
      for (const header of ['SPDX-License-Identifier: MIT', 'License: MIT']) {
        const response = rankLicenses(`${header}\n${tail}`, licenses, {
          includeDiffs: false,
        })

        expect(response.results[0], header).toMatchObject({
          licenseId: 'MIT',
          confidence: header.startsWith('SPDX') ? 'Exact' : 'Likely',
          flags: { needsManualReview: false },
        })
      }
    })
  })

  describe('review follow-up modal purpose limits', () => {
    it.each([
      'Previous license',
      'Former license',
      'Historical license',
      'Old license',
      'Original licence',
    ])('preserves the complete historical permission label %s', (prefix) => {
      const statement = `${prefix}: use is permitted only for personal use`
      const input = `MIT License\n${statement}.`
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results[0],
      ).toMatchObject({ licenseId: 'MIT', confidence: 'Likely' })
      for (const boundary of ['.\n', ', but ']) {
        expect(
          rankLicenses(
            `MIT License\n${statement}${boundary}you must not redistribute this software.`,
            licenses,
            { includeDiffs: false },
          ).results,
        ).toEqual([])
      }
    })

    it('keeps unknown text before a historical permission label conservative', () => {
      expect(
        rankLicenses(
          'MIT License\nAn assertion before the previous license: use is permitted only for personal use.',
          licenses,
          { includeDiffs: false },
        ).results,
      ).toEqual([])
    })

    it.each([
      'this software may only be used for personal use',
      'you may only use this software for research purposes',
      'this software may only be used for personal use and you may copy this software',
      'you may copy this software and this software may only be used for personal use',
      'you may use this software for personal use within only the research department and you may only use this software for research purposes',
    ])(
      'projects a closed false claim about a complete purpose limit: %s',
      (body) => {
        for (const ending of ['is false', 'is incorrect', 'is not true']) {
          const statement = `The claim that ${body} ${ending}.`
          for (const [input, confidence] of [
            [`SPDX-License-Identifier: MIT\n${statement}`, 'Exact'],
            [`MIT License\n${statement}`, 'Likely'],
            [
              `/* MIT License */\nconst value = 1; /* ${statement} */`,
              'Likely',
            ],
          ]) {
            expect(
              rankLicenses(input, licenses, { includeDiffs: false }).results[0],
              input,
            ).toMatchObject({ licenseId: 'MIT', confidence })
          }
        }
        for (const ending of ['', 'is true', 'is not false']) {
          const input =
            '/* MIT License */\nconst value = 1; /* ' +
            `The claim that ${body} ${ending}. */`
          expect(
            rankLicenses(input, licenses, { includeDiffs: false }).results,
            input,
          ).toEqual([])
        }
      },
    )

    it.each(['. ', ', but ', ' and '])(
      'retains a current restriction after a false purpose claim with %j',
      (boundary) => {
        const statement =
          'The claim that this software may only be used for personal use is false' +
          boundary +
          'you must not redistribute this software.'
        for (const input of [
          `MIT License\n${statement}`,
          `/* MIT License */\nconst value = 1; /* ${statement} */`,
        ]) {
          expect(
            rankLicenses(input, licenses, { includeDiffs: false }).results,
            input,
          ).toEqual([])
        }
      },
    )

    it.each([
      'you may copy this software',
      'this software may be copied',
      'this software may be used for personal use',
      'this software may not only be used for personal use',
      'this software may be used not only for personal use',
      'you may not only use this software for personal use',
      'you may use this software not only for personal use',
      'this software may be used for personal use within only the research department',
      'you may copy this software and this software may be used not only for personal use',
      'this software may be used not only for personal use or you may copy this software',
    ])('does not erase a denied grant without a purpose limit: %s', (body) => {
      for (const statement of [
        `The claim that ${body} is false`,
        `The statement that ${body} is incorrect`,
        `This assertion that ${body} is not true`,
        `It is not true that ${body}`,
        `It was never true that ${body}`,
        `It is false that ${body}`,
        `It was incorrect that ${body}`,
        `It isn't true that ${body}`,
        `It wasn't true that ${body}`,
      ]) {
        expect(
          rankLicenses(`MIT License\n${statement}.`, licenses, {
            includeDiffs: false,
          }).results,
          statement,
        ).toEqual([])
      }
    })

    it.each([
      'you may not copy this software',
      'this software cannot be copied',
      "you can't copy this software for personal use",
      'this software may not be copied not only for personal use',
      'you must not copy this software not only for personal use',
    ])(
      'keeps a negated prohibition distinct from a denied grant: %s',
      (body) => {
        for (const statement of [
          `It is not true that ${body}`,
          `The claim that ${body} is false`,
        ]) {
          expect(
            rankLicenses(`MIT License\n${statement}.`, licenses, {
              includeDiffs: false,
            }).results[0],
            statement,
          ).toMatchObject({ licenseId: 'MIT', confidence: 'Likely' })
        }
      },
    )

    it.each([1, 33, 64, 1600])(
      'keeps a false purpose claim bounded after %i coordinated grants',
      (count) => {
        const group = [
          ...Array<string>(count).fill('you may copy this software'),
          'this software may only be used for personal use',
        ].join(' and ')
        const input =
          '/* MIT License */\nconst value = 1; /* ' +
          `The claim that ${group} is false. */`
        const started = performance.now()
        const response = rankLicenses(input, licenses, {
          includeDiffs: false,
        })
        expect(performance.now() - started).toBeLessThan(3000)
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Likely',
        })
      },
    )

    it.each([1, 33, 64, 1600])(
      'keeps a denied nonexclusive group bounded after %i coordinated grants',
      (count) => {
        const group = [
          ...Array<string>(count).fill('you may copy this software'),
          'this software may be used not only for personal use',
        ].join(' and ')
        for (const statement of [
          `It is not true that ${group}`,
          `The claim that ${group} is false`,
        ]) {
          const started = performance.now()
          const response = rankLicenses(
            `MIT License\n${statement}.`,
            licenses,
            { includeDiffs: false },
          )
          expect(performance.now() - started).toBeLessThan(3000)
          expect(response.results).toEqual([])
        }
      },
    )

    const modalPurposeAssertions = [
      'this software may only be used for personal use',
      'you may only use this software for personal use',
    ]

    it.each([
      'it is not true that you must not copy this software',
      'it was never true that you must not copy this software',
      'it is false that you must not copy this software',
      'previously you must not copy this software',
      'historically you must not copy this software',
      'if you must not copy this software',
      'if you must not copy this software, contact the maintainer',
      'the claim that you must not copy this software is false',
      'this assertion that you must not copy this software is incorrect',
      'it is not true that you may only use this software for research purposes',
      'it is not true that you must not copy this software for personal use',
      'it was never true that this software cannot be distributed for research purposes',
      'previously you must not copy this software for commercial use',
      'if you must not copy this software for personal use',
      'if you must not copy this software for personal use, contact the maintainer',
      'the claim that you must not copy this software for personal use is false',
      'the claim that you must not copy this software for personal use within the research department is false',
      "it is not true that you can't copy this software for personal use",
      'it is not true that you must not copy this software only for personal use',
      'the claim that this software may only be used for personal use is false',
      'the claim that this software may only be used for personal use and you may copy this software is false',
    ])(
      'keeps an independent purpose limit before the qualified clause %s',
      (qualified) => {
        for (const purpose of modalPurposeAssertions) {
          for (const exclusive of [true, false]) {
            const left = exclusive ? purpose : purpose.replace('only ', '')
            const text = `${left} and ${qualified}.`
            for (const [input, confidence] of [
              [`SPDX-License-Identifier: MIT\n${text}`, 'Exact'],
              [`/* MIT License */\nconst value = 1; /* ${text} */`, 'Likely'],
            ]) {
              const response = rankLicenses(input, licenses, {
                includeDiffs: false,
              })
              if (exclusive) expect(response.results, input).toEqual([])
              else
                expect(response.results[0], input).toMatchObject({
                  licenseId: 'MIT',
                  confidence,
                })
            }
          }
        }
      },
    )

    it('preserves conservative unless handling after a purpose clause', () => {
      for (const exclusive of [true, false]) {
        expect(
          rankLicenses(
            'SPDX-License-Identifier: MIT\nThis software may ' +
              (exclusive ? 'only ' : '') +
              'be used for personal use and unless you must not copy this software.',
            licenses,
            { includeDiffs: false },
          ).results,
        ).toEqual([])
      }
    })

    it.each(['it is not true that', 'previously', 'if'])(
      'keeps %s shared across complete purpose-tailed rights clauses',
      (qualifier) => {
        for (const text of [
          `${qualifier} this software may only be used for personal use and you must not copy this software for personal use.`,
          `This software may be used for personal use and ${qualifier} you must not copy this software for personal use and you must not modify this software for research purposes.`,
        ]) {
          for (const [input, confidence] of [
            [`SPDX-License-Identifier: MIT\n${text}`, 'Exact'],
            [`/* MIT License */\nconst value = 1; /* ${text} */`, 'Likely'],
          ]) {
            expect(
              rankLicenses(input, licenses, { includeDiffs: false }).results[0],
              input,
            ).toMatchObject({ licenseId: 'MIT', confidence })
          }
        }
      },
    )

    it.each([1, 33, 64, 1600])(
      'keeps purpose-tailed qualified groups bounded at %i clauses',
      (count) => {
        const group = Array(count)
          .fill('you must not copy this software for personal use')
          .join(' and ')
        for (const exclusive of [true, false]) {
          const input =
            'SPDX-License-Identifier: MIT\nThis software may ' +
            (exclusive ? 'only ' : '') +
            `be used for personal use and previously ${group}.`
          const started = performance.now()
          const response = rankLicenses(input, licenses, {
            includeDiffs: false,
          })
          expect(performance.now() - started).toBeLessThan(3000)
          if (exclusive) expect(response.results, input).toEqual([])
          else
            expect(response.results[0], input).toMatchObject({
              licenseId: 'MIT',
              confidence: 'Exact',
            })
        }
      },
    )

    it.each([
      'If you redistribute this software,',
      'If you redistribute this software then',
      'It is not false that',
    ])(
      'keeps a completed main restriction before an independent qualifier: %s',
      (prefix) => {
        for (const purpose of modalPurposeAssertions) {
          expect(
            rankLicenses(
              `SPDX-License-Identifier: MIT\n${prefix} ${purpose} and it is not true that you must not copy this software.`,
              licenses,
              { includeDiffs: false },
            ).results,
          ).toEqual([])
        }
      },
    )

    it.each(['it is not true that', 'previously', 'if'])(
      'keeps the independent %s qualifier on its complete right-hand group',
      (qualifier) => {
        for (const purpose of modalPurposeAssertions) {
          for (const exclusive of [true, false]) {
            const left = exclusive ? purpose : purpose.replace('only ', '')
            const input =
              `SPDX-License-Identifier: MIT\n${left} and ${qualifier} ` +
              'you must not copy this software and you must not modify this software.'
            const response = rankLicenses(input, licenses, {
              includeDiffs: false,
            })
            if (exclusive) expect(response.results, input).toEqual([])
            else
              expect(response.results[0], input).toMatchObject({
                licenseId: 'MIT',
                confidence: 'Exact',
              })
          }
        }
      },
    )

    it.each([
      'the claim that you must not copy this software is false and you must not modify this software',
      'it is not true that you must not copy this software and it is not false that you must not modify this software',
      'if you must not copy this software, you must not modify this software',
    ])(
      'keeps later assertions outside a closed qualified clause: %s',
      (tail) => {
        expect(
          rankLicenses(
            `SPDX-License-Identifier: MIT\nThis software may be used for personal use and ${tail}.`,
            licenses,
            { includeDiffs: false },
          ).results,
        ).toEqual([])
      },
    )

    it.each([1, 33, 64, 1600])(
      'keeps a qualified right-hand group bounded at %i clauses',
      (count) => {
        const group = Array(count)
          .fill('you must not copy this software')
          .join(' and ')
        for (const exclusive of [true, false]) {
          const input =
            'SPDX-License-Identifier: MIT\nThis software may ' +
            (exclusive ? 'only ' : '') +
            `be used for personal use and previously ${group}.`
          const started = performance.now()
          const response = rankLicenses(input, licenses, {
            includeDiffs: false,
          })
          expect(performance.now() - started).toBeLessThan(3000)
          if (exclusive) expect(response.results, input).toEqual([])
          else
            expect(response.results[0], input).toMatchObject({
              licenseId: 'MIT',
              confidence: 'Exact',
            })
        }
      },
    )

    it.each([' and ', ' AND ', ' \uFF41\uFF4E\uFF44 ', '_and_'])(
      'checks complete modal assertions joined by %j',
      (boundary) => {
        for (const purpose of modalPurposeAssertions) {
          for (const [left, right, restrictive] of [
            [purpose, 'you may copy this software', true],
            ['you may copy this software', purpose, true],
            [purpose, 'you must not copy this software', true],
            [purpose.replace('only ', ''), 'you may copy this software', false],
            [
              purpose.replace('only ', ''),
              'you must not copy this software',
              true,
            ],
          ] as const) {
            const text = `${left}${boundary}${right}.`
            const response = rankLicenses(
              `SPDX-License-Identifier: MIT\n${text}`,
              licenses,
              { includeDiffs: false },
            )
            if (restrictive) expect(response.results, text).toEqual([])
            else
              expect(response.results[0], text).toMatchObject({
                licenseId: 'MIT',
                confidence: 'Exact',
              })
          }
        }
      },
    )

    it.each(['If', 'Previously:', 'It is not true that'])(
      'preserves the shared %s qualifier across purpose and rights clauses',
      (prefix) => {
        for (const purpose of modalPurposeAssertions) {
          for (const rights of [
            'you may copy this software',
            'you must not copy this software',
          ]) {
            const text = `${prefix} ${purpose} and ${rights}.`
            for (const [input, confidence] of [
              [`SPDX-License-Identifier: MIT\n${text}`, 'Exact'],
              [`/* MIT License */\nconst value = 1; /* ${text} */`, 'Likely'],
            ]) {
              expect(
                rankLicenses(input, licenses, { includeDiffs: false })
                  .results[0],
                input,
              ).toMatchObject({ licenseId: 'MIT', confidence })
            }
          }
        }
      },
    )

    it.each([
      'If you redistribute this software,',
      'If you redistribute this software then',
      'If you redistribute this software and this software is copied,',
      'It is not false that',
    ])(
      'keeps the main purpose restriction before plain and after %s',
      (prefix) => {
        for (const purpose of modalPurposeAssertions) {
          expect(
            rankLicenses(
              `SPDX-License-Identifier: MIT\n${prefix} ${purpose} and you may copy this software.`,
              licenses,
              { includeDiffs: false },
            ).results,
          ).toEqual([])
        }
      },
    )

    it.each([
      'you redistribute this software',
      'this software is redistributed',
      'this software may only be used for personal use',
    ])('preserves mixed finite conditions beginning with %s', (condition) => {
      for (const text of [
        `If ${condition} and you must not copy this software, contact the maintainer.`,
        `If you must not copy this software and ${condition}, contact the maintainer.`,
      ]) {
        for (const [input, confidence] of [
          [`SPDX-License-Identifier: MIT\n${text}`, 'Exact'],
          [`/* MIT License */\nconst value = 1; /* ${text} */`, 'Likely'],
        ]) {
          expect(
            rankLicenses(input, licenses, { includeDiffs: false }).results[0],
            text,
          ).toMatchObject({ licenseId: 'MIT', confidence })
        }
        const asserted = text.replace(
          'contact the maintainer',
          'you must not redistribute this software',
        )
        expect(
          rankLicenses(`SPDX-License-Identifier: MIT\n${asserted}`, licenses, {
            includeDiffs: false,
          }).results,
        ).toEqual([])
      }
    })

    it('keeps ownership transitions local to plain-and modal clauses', () => {
      const header = 'SPDX-License-Identifier: MIT\nThird-party notices:\n'
      for (const [text, restrictive] of [
        [
          'This software may only be used for personal use and you may copy this software.',
          false,
        ],
        [
          'Our software may only be used for personal use and you may copy this software.',
          true,
        ],
        [
          'This software may only be used for personal use and you may copy our software.',
          false,
        ],
        [
          'You may copy our software and this software may only be used for personal use.',
          true,
        ],
        [
          'Our software may be used for personal use and you may copy this software.\nThis software may only be used for personal use.',
          true,
        ],
      ] as const) {
        const response = rankLicenses(header + text, licenses, {
          includeDiffs: false,
        })
        if (restrictive) expect(response.results, text).toEqual([])
        else
          expect(response.results[0], text).toMatchObject({
            licenseId: 'MIT',
            confidence: 'Exact',
          })
      }
    })

    it.each([1, 33, 64, 1600])(
      'checks a late modal purpose limit after %i plain-and grants',
      (count) => {
        const prefix =
          'SPDX-License-Identifier: MIT\n' +
          Array(count).fill('you may copy this software').join(' and ')
        const started = performance.now()
        const response = rankLicenses(
          prefix + ' and this software may only be used for personal use.',
          licenses,
          { includeDiffs: false },
        )
        expect(performance.now() - started).toBeLessThan(3000)
        expect(response.results).toEqual([])
        expect(
          rankLicenses(
            prefix + ' and this software may be used for personal use.',
            licenses,
            { includeDiffs: false },
          ).results[0],
        ).toMatchObject({ licenseId: 'MIT', confidence: 'Exact' })
      },
    )

    it.each([
      'You must not cop\uFF59 this software.',
      'This software must not be cop\uFF49ed.',
    ])(
      'does not discard a compatibility-form source prohibition: %s',
      (comment) => {
        expect(
          rankLicenses(
            `/* MIT License */\nconst value = 1; /* ${comment} */`,
            licenses,
            {
              includeDiffs: false,
            },
          ).results,
        ).toEqual([])
        expect(
          rankLicenses(
            `/* MIT License */\nconst value = 1; /* It is not true that ${comment} */`,
            licenses,
            {
              includeDiffs: false,
            },
          ).results[0],
        ).toMatchObject({ licenseId: 'MIT', confidence: 'Likely' })
      },
    )

    it.each(['our software', 'our code', 'our library', 'our package'])(
      'checks the first strong %s assertion after a third-party heading',
      (subject) => {
        const header = 'SPDX-License-Identifier: MIT\nThird-party notices:\n'
        for (const statement of [
          `${subject} may only be used for personal use.`,
          `You may only use ${subject} for personal use.`,
          `Use of ${subject} is permitted only for personal use.`,
          `If you redistribute this software, ${subject} may only be used for personal use.`,
        ]) {
          expect(
            rankLicenses(header + statement, licenses, {
              includeDiffs: false,
            }).results,
            statement,
          ).toEqual([])
        }
        for (const statement of [
          `${subject} may be used for personal use.`,
          `If ${subject} may only be used for personal use, contact the maintainer.`,
          `If you redistribute ${subject}, this software may only be used for personal use.`,
          `Previously: ${subject} may only be used for personal use.`,
          `It is not true that ${subject} may only be used for personal use.`,
        ]) {
          expect(
            rankLicenses(header + statement, licenses, {
              includeDiffs: false,
            }).results[0],
            statement,
          ).toMatchObject({ licenseId: 'MIT', confidence: 'Exact' })
        }
      },
    )

    it.each([
      'This software may only be used for personal use within our software lab.',
      'Use of this software is permitted only for personal use within our software lab.',
    ])(
      'does not infer project ownership from a bounded place: %s',
      (statement) => {
        for (const suffix of [
          '',
          '\nThis software may only be used for personal use.',
        ]) {
          expect(
            rankLicenses(
              `SPDX-License-Identifier: MIT\nThird-party notices:\n${statement}${suffix}`,
              licenses,
              { includeDiffs: false },
            ).results[0],
            statement,
          ).toMatchObject({ licenseId: 'MIT', confidence: 'Exact' })
        }
      },
    )

    it.each([
      'this library',
      'this package',
      'our repository',
      'main project source code',
      'this main project license',
      'command line interface',
      'browser build',
      'these files',
    ])('keeps rights comment scope for the supported subject %s', (subject) => {
      for (const rights of [
        `you may not redistribute ${subject}`,
        `${subject} may not be redistributed`,
      ]) {
        for (const input of [
          `SPDX-License-Identifier: MIT\n${rights}.`,
          `/* MIT License */\nconst value = 1; /* ${rights}. */`,
          `/* MIT License */\nconst value = 1; // ${rights}.`,
        ]) {
          expect(
            rankLicenses(input, licenses, { includeDiffs: false }).results,
            input,
          ).toEqual([])
        }
        for (const qualified of [
          `If ${rights}, contact the maintainer.`,
          `Previously: ${rights}.`,
          `It is not true that ${rights}.`,
          `The claim that ${rights} is false.`,
        ]) {
          for (const [input, confidence] of [
            [`SPDX-License-Identifier: MIT\n${qualified}`, 'Exact'],
            [
              `/* MIT License */\nconst value = 1; /* ${qualified} */`,
              'Likely',
            ],
          ]) {
            expect(
              rankLicenses(input, licenses, { includeDiffs: false }).results[0],
              input,
            ).toMatchObject({ licenseId: 'MIT', confidence })
          }
        }
      }
    })

    it.each([
      'you must not reverse engineer main project source code',
      'main project source code must not be reverse engineered',
    ])(
      'keeps the longest supported rights clauses nonbinding: %s',
      (rights) => {
        for (const clause of [rights, `${rights} and ${rights}`]) {
          for (const comment of [
            `It is not true that ${clause}.`,
            `The claim that ${clause} is false.`,
          ]) {
            expect(
              rankLicenses(
                `/* MIT License */\nconst value = 1; /* ${comment} */`,
                licenses,
                { includeDiffs: false },
              ).results[0],
              comment,
            ).toMatchObject({ licenseId: 'MIT', confidence: 'Likely' })
          }
        }
      },
    )

    it.each([32, 64])(
      'bounds incomplete shared-subject rights groups at %i clauses',
      (count) => {
        const group = Array(count)
          .fill('you must not copy our software')
          .join(' and ')
        for (const suffix of [' extra.', ' and extra.']) {
          const input =
            `SPDX-License-Identifier: MIT\nIt is not true that ${group}` +
            suffix
          const started = performance.now()
          const response = rankLicenses(input, licenses, {
            includeDiffs: false,
          })
          expect(performance.now() - started).toBeLessThan(2000)
          expect(response.results[0]).toMatchObject({
            licenseId: 'MIT',
            confidence: 'Exact',
          })
          expect(
            rankLicenses(
              input + '\nYou must not redistribute our software.',
              licenses,
              { includeDiffs: false },
            ).results,
          ).toEqual([])
        }
      },
    )

    it.each([
      'this library',
      'this package',
      'our repository',
      'main project source code',
      'this main project license',
      'command line interface',
      'browser build',
      'these files',
    ])(
      'preserves supported purpose subject %s across source comments',
      (subject) => {
        for (const statement of [
          `${subject} may only be used for personal use.`,
          `You may only use ${subject} for personal use.`,
        ]) {
          for (const input of [
            `SPDX-License-Identifier: MIT\n${statement}`,
            `/* MIT License */\nconst value = 1; /* ${statement} */`,
            `/* MIT License */\nconst value = 1; // ${statement}`,
          ]) {
            expect(
              rankLicenses(input, licenses, { includeDiffs: false }).results,
              statement,
            ).toEqual([])
          }
        }
        for (const prefix of ['If', 'Previously:', 'It is not true that']) {
          const text = `${prefix} ${subject} may only be used for personal use.`
          const response = rankLicenses(
            `/* MIT License */\nconst value = 1; /* ${text} */`,
            licenses,
            { includeDiffs: false },
          )
          expect(response.results[0], text).toMatchObject({
            licenseId: 'MIT',
            confidence: 'Likely',
            flags: { needsManualReview: false },
          })
        }
      },
    )

    it.each([
      'This software may only be used for personal use within the United States.',
      'You may only use this library for personal use within the United States.',
      'This library may be used for personal use only within the United States.',
      'You may not redistribute this software within the United States.',
    ])('retains a bounded within qualifier on a restriction: %s', (text) => {
      for (const input of [
        `SPDX-License-Identifier: MIT\n${text}`,
        `/* MIT License */\nconst value = 1; /* ${text} */`,
      ]) {
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toEqual([])
      }
    })

    it.each([
      'This software may be used for personal use within the United States.',
      'This library may be used for personal use within Only County.',
      'This library may be used not only for personal use within the United States.',
    ])('keeps a nonexclusive within qualifier nonrestrictive: %s', (text) => {
      expect(
        rankLicenses(`SPDX-License-Identifier: MIT\n${text}`, licenses, {
          includeDiffs: false,
        }).results[0],
      ).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
        flags: { needsManualReview: false },
      })
    })

    it.each([
      'Redistribution stays permitted unless this software may only be used for personal use.',
      'Redistribution stays permitted unless use of this software is permitted only for personal use.',
      'Note that this software may only be used for personal use.',
    ])('preserves an unknown preamble before a purpose clause: %s', (text) => {
      for (const input of [
        `MIT License\n${text}`,
        `/* MIT License */\nconst value = 1; /* ${text} */`,
      ]) {
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toEqual([])
      }
    })

    it.each([
      'this software may be reverse engineered for personal use',
      'you may reverse engineer this software for personal use',
    ])('keeps a nonexclusive reverse-engineering purpose: %s', (text) => {
      expect(
        rankLicenses(`SPDX-License-Identifier: MIT\n${text}.`, licenses, {
          includeDiffs: false,
        }).results[0],
      ).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
        flags: { needsManualReview: false },
      })
    })

    it('keeps reverse-engineering prohibitions within a third-party section', () => {
      const input =
        'SPDX-License-Identifier: MIT\nThird-party notices:\n' +
        'This software must not be reverse engineered.'
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results[0],
      ).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
        flags: { needsManualReview: false },
      })
      const source =
        '// SPDX-License-Identifier: MIT\n// Third-party notices:\n' +
        'const value = 1; /* This software must not be reverse engineered. */'
      expect(
        rankLicenses(source, licenses, { includeDiffs: false }).results,
      ).toEqual([])
    })

    it.each([
      'If you redistribute this software,',
      'If you redistribute this software then',
      'If you redistribute this software',
      'It is not false that',
      'Currently, not previously:',
    ])('preserves asserted purpose clauses across and after %s', (prefix) => {
      for (const restrictive of modalPurposeAssertions) {
        const neutral = restrictive.replace('only ', '')
        for (const [first, last, restricted] of [
          [restrictive, 'you may copy this software', true],
          [neutral, restrictive, true],
          [restrictive, restrictive, true],
          [neutral, 'you may copy this software', false],
          ['you may copy this software', restrictive, true],
          ['you may copy this software', neutral, false],
        ] as const) {
          const text = `${prefix} ${first}, and ${last}.`
          const response = rankLicenses(
            `SPDX-License-Identifier: MIT\n${text}`,
            licenses,
            { includeDiffs: false },
          )
          if (restricted) {
            expect(response.results, text).toEqual([])
            for (const input of [
              `MIT License\n${text}`,
              `/* MIT License */\nconst value = 1; /* ${text} */`,
            ]) {
              expect(
                rankLicenses(input, licenses, { includeDiffs: false }).results,
                text,
              ).toEqual([])
            }
          } else {
            expect(response.results[0], text).toMatchObject({
              licenseId: 'MIT',
              confidence: 'Exact',
              flags: { needsManualReview: false },
            })
          }
        }
      }
    })

    it.each([
      'If this software may only be used for personal use, and you may copy this software, contact the maintainer.',
      'If you may copy this software, and this software may only be used for personal use, contact the maintainer.',
      'Previously: this software may only be used for personal use, and you may copy this software.',
      'It is false that this software may only be used for personal use, and you may copy this software.',
    ])('keeps nonbinding purpose coordination intact: %s', (text) => {
      expect(
        rankLicenses(`SPDX-License-Identifier: MIT\n${text}`, licenses, {
          includeDiffs: false,
        }).results[0],
      ).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
        flags: { needsManualReview: false },
      })
    })

    it.each([1, 33, 64])(
      'checks a late purpose limit after a conditional main and %i clauses',
      (count) => {
        const prefix =
          'SPDX-License-Identifier: MIT\nIf you redistribute this software, this software may be used for personal use' +
          ', and you may copy this software'.repeat(count)
        const restricted = rankLicenses(
          prefix + ', and this software may only be used for personal use.',
          licenses,
          { includeDiffs: false },
        )
        expect(restricted.results).toEqual([])
        const benign = rankLicenses(prefix + '.', licenses, {
          includeDiffs: false,
        })
        expect(benign.results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
      },
    )

    it.each([
      'If you redistribute this software',
      'If this software is redistributed',
      'Unless you redistribute this software',
      'If you redistribute this software and this software is copied',
    ])('keeps a main purpose restriction after %s', (condition) => {
      for (const boundary of [', ', ' then ', ' ']) {
        for (const assertion of modalPurposeAssertions) {
          const text = `${condition}${boundary}${assertion}.`
          for (const input of [
            `SPDX-License-Identifier: MIT\n${text}`,
            `MIT License\n${text}`,
            `/* MIT License */\nconst value = 1; /* ${text} */`,
          ]) {
            expect(
              rankLicenses(input, licenses, { includeDiffs: false }).results,
              text,
            ).toEqual([])
          }
          const nonexclusive = rankLicenses(
            `SPDX-License-Identifier: MIT\n${condition}${boundary}${assertion.replace('only ', '')}.`,
            licenses,
            { includeDiffs: false },
          )
          if (condition.startsWith('Unless')) {
            expect(nonexclusive.results).toEqual([])
          } else {
            expect(nonexclusive.results[0]).toMatchObject({
              licenseId: 'MIT',
              confidence: 'Exact',
              flags: { needsManualReview: false },
            })
          }
        }
      }
    })

    it.each([
      'It is not false that',
      'It is not incorrect that',
      "It isn't false that",
      "It wasn't incorrect that",
      'It is never false that',
      'Currently, not previously:',
      'Currently, not formerly:',
      'Not only previously:',
    ])('keeps a purpose restriction under %s', (prefix) => {
      for (const assertion of modalPurposeAssertions) {
        const text = `${prefix} ${assertion}.`
        const response = rankLicenses(
          `SPDX-License-Identifier: MIT\n${text}`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results, text).toEqual([])
        const nonexclusive = rankLicenses(
          `SPDX-License-Identifier: MIT\n${prefix} ${assertion.replace('only ', '')}.`,
          licenses,
          { includeDiffs: false },
        )
        expect(nonexclusive.results[0], text).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
      }
    })

    it.each(['If', 'It is false that', 'It is not true that', 'Previously:'])(
      'keeps a nonbinding purpose restriction under %s',
      (prefix) => {
        for (const assertion of modalPurposeAssertions) {
          const response = rankLicenses(
            `SPDX-License-Identifier: MIT\n${prefix} ${assertion}.`,
            licenses,
            { includeDiffs: false },
          )
          expect(response.results[0]).toMatchObject({
            licenseId: 'MIT',
            confidence: 'Exact',
            flags: { needsManualReview: false },
          })
        }
      },
    )

    it('preserves conservative unless-purpose handling', () => {
      for (const assertion of modalPurposeAssertions) {
        expect(
          rankLicenses(
            `SPDX-License-Identifier: MIT\nUnless ${assertion}.`,
            licenses,
            { includeDiffs: false },
          ).results,
        ).toEqual([])
      }
    })

    it('preserves third-party scope for conditional purpose statements', () => {
      const prefix = 'SPDX-License-Identifier: MIT\nThird-party notices:\n'
      const dependency = rankLicenses(
        prefix +
          'If you redistribute this software, this software may only be used for personal use.',
        licenses,
        { includeDiffs: false },
      )
      expect(dependency.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
        flags: { needsManualReview: false },
      })
      const project = rankLicenses(
        prefix +
          'If you redistribute our project, our project may only be used for personal use.',
        licenses,
        { includeDiffs: false },
      )
      expect(project.results).toEqual([])
      for (const [conditionTarget, mainTarget, restricted] of [
        ['this software', 'this software', false],
        ['this software', 'our project', true],
        ['our project', 'this software', false],
      ] as const) {
        const response = rankLicenses(
          prefix +
            `If you redistribute ${conditionTarget}, you may copy ${mainTarget}, and this software may only be used for personal use.`,
          licenses,
          { includeDiffs: false },
        )
        if (restricted) {
          expect(response.results).toEqual([])
        } else {
          expect(response.results[0]).toMatchObject({
            licenseId: 'MIT',
            confidence: 'Exact',
            flags: { needsManualReview: false },
          })
        }
      }
    })

    it.each(['but', 'however', 'yet'])(
      'retains a rights prohibition before %s without a comma',
      (connector) => {
        const text = `You may not redistribute this software ${connector} you may modify it.`
        for (const header of [
          '/* MIT License */',
          '// SPDX-License-Identifier: MIT',
        ]) {
          for (const shell of [`/* ${text} */`, `// ${text}`]) {
            const response = rankLicenses(
              `${header}\nconst value = 1; ${shell}`,
              licenses,
              { includeDiffs: false },
            )
            expect(response.results).toEqual([])
          }
        }
      },
    )

    it.each([
      'Previously',
      'Formerly',
      'Historically',
      'Originally',
      'Initially',
      'Once',
    ])('keeps %s rights comments historical', (prefix) => {
      for (const rights of [
        'you must not copy this software',
        'this software must not be copied',
        'you must not copy this software and you must not modify this software',
      ]) {
        for (const punctuation of [':', ',', '']) {
          const text = `${prefix}${punctuation} ${rights}.`
          for (const header of [
            '/* MIT License */',
            '// SPDX-License-Identifier: MIT',
          ]) {
            const response = rankLicenses(
              `${header}\nconst value = 1; /* ${text} */`,
              licenses,
              { includeDiffs: false },
            )
            expect(response.results[0], text).toMatchObject({
              licenseId: 'MIT',
              confidence: header.startsWith('//') ? 'Exact' : 'Likely',
              flags: { needsManualReview: false },
            })
          }
        }
      }
    })

    it.each([
      'Previously: you must not copy this software but you must not redistribute this software.',
      'Previously: you must not copy this software, but this software may only be used for personal use.',
      'Previously: you must not copy this software. You must not redistribute this software.',
      'Previously: you must not copy this software. And you must not redistribute this software.',
      'Previously: you must not copy this software and currently you must not redistribute this software.',
      'You must not redistribute this software. Previously: you must not copy this software.',
      'Previously, the cache was empty and you must not redistribute this software.',
      'Currently, not previously: you must not copy this software.',
      'Currently, not formerly: this software must not be copied.',
      'Not only previously: you must not copy this software.',
      'Not only previously: you must not copy this software and you must not modify this software.',
    ])('keeps current rights restrictions outside history: %s', (text) => {
      for (const input of [
        `SPDX-License-Identifier: MIT\n${text}`,
        `/* MIT License */\nconst value = 1; /* ${text} */`,
      ]) {
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toEqual([])
      }
    })

    it.each([2, 33, 64])(
      'keeps complete historical rights groups scoped at %i clauses',
      (count) => {
        const group = Array(count)
          .fill('you must not copy this software')
          .join(' and ')
        const input = `/* MIT License */\nconst value = 1; /* Previously: ${group}. */`
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results[0],
        ).toMatchObject({ licenseId: 'MIT', confidence: 'Likely' })
        expect(
          rankLicenses(
            `${input}\n// You must not redistribute this software.`,
            licenses,
            { includeDiffs: false },
          ).results,
        ).toEqual([])
      },
    )

    it.each([
      'Our software is proprietary',
      'Our software is closed source',
      'This software is proprietary',
      'Our library is proprietary',
    ])(
      'keeps a project state before a permission tail in third-party notices: %s',
      (restriction) => {
        for (const permission of [
          'this software may be used for personal use',
          'you may copy this software',
          'this software may only be used for personal use',
          'use of this software is permitted only for personal use',
        ]) {
          const input =
            'SPDX-License-Identifier: MIT\nThird-party notices:\n' +
            `${restriction} and ${permission}.`
          expect(
            rankLicenses(input, licenses, { includeDiffs: false }).results,
            input,
          ).toEqual([])
        }
      },
    )

    it.each([
      'The bundled software is proprietary',
      'Our software is not proprietary',
    ])(
      'preserves a benign state before a permission tail in third-party notices: %s',
      (context) => {
        for (const permission of [
          'this software may be used for personal use',
          'you may copy this software',
          'use of this software is permitted only for personal use',
        ]) {
          const input =
            'SPDX-License-Identifier: MIT\nThird-party notices:\n' +
            `${context} and ${permission}.`
          expect(
            rankLicenses(input, licenses, { includeDiffs: false }).results[0],
            input,
          ).toMatchObject({ licenseId: 'MIT', confidence: 'Exact' })
        }
      },
    )

    it.each([
      'Our project may be used for personal use.',
      'This project may be used for personal use.',
      'You may copy our project.',
    ])(
      'ends third-party carry at an independent modal statement: %s',
      (neutral) => {
        for (const restriction of [
          'Use of this software is permitted only for personal use.',
          'This software may only be used for personal use.',
          'You may only use this software for personal use.',
        ]) {
          const response = rankLicenses(
            `SPDX-License-Identifier: MIT\nThird-party notices:\n${neutral}\n${restriction}`,
            licenses,
            { includeDiffs: false },
          )
          expect(response.results).toHaveLength(0)
        }
      },
    )

    it.each([
      'This software may be used for personal use.',
      'You may copy this software.',
    ])(
      'keeps weak modal subjects within a third-party section: %s',
      (neutral) => {
        for (const restriction of [
          'Use of this software is permitted only for personal use.',
          'This software may only be used for personal use.',
        ]) {
          const response = rankLicenses(
            `SPDX-License-Identifier: MIT\nThird-party notices:\n${neutral}\n${restriction}`,
            licenses,
            { includeDiffs: false },
          )
          expect(response.results[0]).toMatchObject({
            licenseId: 'MIT',
            confidence: 'Exact',
            flags: { needsManualReview: false },
          })
        }
      },
    )

    it.each([2, 3, 33, 64])(
      'keeps coordinated hypothetical rights comments nonrestrictive with %s clauses',
      (count) => {
        for (const clause of [
          'you must not copy this software',
          'this software must not be copied',
        ]) {
          const condition = `If ${Array(count).fill(clause).join(' and ')}`
          for (const body of [
            `${condition}, contact the maintainer.`,
            `${condition}, you must not modify this software.`,
            `${condition}, this software may only be used for personal use.`,
          ]) {
            for (const comment of [`/* ${body} */`, `// ${body}`]) {
              for (const header of [
                '/* MIT License */',
                '// SPDX-License-Identifier: MIT',
              ]) {
                const response = rankLicenses(
                  `${header}\nconst value = 1; ${comment}`,
                  licenses,
                  { includeDiffs: false },
                )
                if (body.endsWith('contact the maintainer.')) {
                  expect(response.results[0]).toMatchObject({
                    licenseId: 'MIT',
                    confidence: header.startsWith('//') ? 'Exact' : 'Likely',
                    flags: { needsManualReview: false },
                  })
                } else {
                  expect(response.results).toHaveLength(0)
                }
              }
            }
          }
        }
      },
    )

    it.each([
      'If you redistribute this software, you must not modify this software.',
      'If you redistribute this software, this software must not be modified.',
      'If you redistribute this software then you must not modify this software.',
      'If you redistribute this software you must not modify this software.',
      'If you do not accept the license, do not use the software.',
      'If you must not copy this software, you must not modify this software.',
      'If you must not copy this software, this software may only be used for personal use.',
      'If you must not copy this software, contact the maintainer. You must not modify this software.',
    ])('keeps the main prohibition after a condition: %s', (tail) => {
      const response = rankLicenses(
        `SPDX-License-Identifier: MIT\n${tail}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
    })

    const clauseCounts = [31, 32, 33, 64]
    const ordinaryClauses = [
      'Use is permitted for personal use',
      'This software may be used for personal use',
    ]
    it.each(
      ordinaryClauses.flatMap((clause) =>
        clauseCounts.map((count) => ({ clause, count })),
      ),
    )(
      'finds a late restriction after $count completed clauses: $clause',
      ({ clause, count }) => {
        const tail =
          `${clause}, `.repeat(count) +
          'use is permitted only for personal use.'
        const response = rankLicenses(
          `SPDX-License-Identifier: MIT\n${tail}`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
      },
    )
    it.each(
      ordinaryClauses.flatMap((clause) =>
        clauseCounts.map((count) => ({ clause, count })),
      ),
    )(
      'keeps $count completed nonrestrictive clauses benign: $clause',
      ({ clause, count }) => {
        const tail = `${clause}, `.repeat(count) + clause + '.'
        const response = rankLicenses(
          `SPDX-License-Identifier: MIT\n${tail}`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
      },
    )

    it.each([
      'It is not true that you must not copy this software.',
      'It is not true that you must not reverse engineer this software.',
      'Previously: this software must not be reverse engineered.',
      'It is not true that this software must not be copied.',
      'It is false that you may not redistribute this software.',
      'It is incorrect that this software cannot be redistributed.',
      'If you must not copy this software, contact the maintainer.',
      'If this software must not be copied, contact the maintainer.',
      'If you must not copy this software and you must not modify this software, contact the maintainer.',
      'If this software must not be copied and this software must not be modified, contact the maintainer.',
      'If you must not copy this software or you must not modify this software, contact the maintainer.',
      'If this software must not be copied or this software must not be modified, contact the maintainer.',
      "If you must not copy this software and you can't reverse engineer the source code, contact the maintainer.",
      'If this software must not be copied and our source code can not be reverse engineered, contact the maintainer.',
      "It is not true that you can't copy this software.",
      'The claim that you must not copy this software is false.',
      'The claim that this software must not be copied is false.',
      'The assertion that this software cannot be copied is incorrect.',
      'It is not true that you must not copy this software, but you may copy this software.',
    ])('keeps an unasserted rights comment nonrestrictive: %s', (comment) => {
      for (const header of [
        '/* MIT License */',
        '// SPDX-License-Identifier: MIT',
      ]) {
        const response = rankLicenses(
          `${header}\nconst value = 1; /* ${comment} */`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: header.startsWith('//') ? 'Exact' : 'Likely',
          flags: { needsManualReview: false },
        })
      }
    })

    const coordinatedRightsForms = [
      [
        'active',
        'you must not copy this software',
        'you must not modify this software',
      ],
      [
        'passive',
        'this software must not be copied',
        'this software must not be modified',
      ],
    ] as const

    it.each(coordinatedRightsForms)(
      'keeps coordinated outer negations nonrestrictive: %s',
      (_, first, second) => {
        for (const conjunction of ['and', 'or']) {
          const group = `${first} ${conjunction} ${second}`
          for (const comment of [
            `It is not true that ${group}.`,
            `It was never true that ${group}.`,
            `It is false that ${group}.`,
            `It is incorrect that ${group}.`,
            `It isn't true that ${group}.`,
            `The claim that ${group} is false.`,
            `This statement that ${group} is incorrect.`,
            `The assertion that ${group} is not true.`,
          ]) {
            for (const header of [
              '/* MIT License */',
              '// SPDX-License-Identifier: MIT',
            ]) {
              for (const shell of [`/* ${comment} */`, `// ${comment}`]) {
                const response = rankLicenses(
                  `${header}\nconst value = 1; ${shell}`,
                  licenses,
                  { includeDiffs: false },
                )
                expect(response.results[0], comment).toMatchObject({
                  licenseId: 'MIT',
                  confidence: header.startsWith('//') ? 'Exact' : 'Likely',
                  flags: { needsManualReview: false },
                })
              }
            }
          }
        }
      },
    )

    it.each(coordinatedRightsForms)(
      'keeps independent rights restrictions around coordinated negations: %s',
      (_, first, second) => {
        const group = `${first} and ${second}`
        const restriction = 'you must not redistribute this software'
        for (const comment of [
          `${group}.`,
          `The claim that ${group} is true.`,
          `The claim that ${group} is not false.`,
          `It is not false that ${group}.`,
          `It is not true that ${group}, but ${restriction}.`,
          `It is not true that ${group}. ${restriction}.`,
          `It is not true that ${group}. And ${restriction}.`,
          `${restriction}. It is not true that ${group}.`,
          `${restriction} and it is not true that ${group}.`,
          `The claim that ${group} is false, but ${restriction}.`,
          `The claim that ${group} is false. ${restriction}.`,
          `It is not true that the cache is warm and ${group}.`,
        ]) {
          for (const header of [
            '/* MIT License */',
            '// SPDX-License-Identifier: MIT',
          ]) {
            const response = rankLicenses(
              `${header}\nconst value = 1; /* ${comment} */`,
              licenses,
              { includeDiffs: false },
            )
            expect(response.results, comment).toEqual([])
          }
        }
      },
    )

    it.each([2, 3, 33, 64])(
      'keeps %i complete coordinated negations scoped to their group',
      (count) => {
        const group = Array.from({ length: count }, (_, index) =>
          index % 2 === 0
            ? 'you must not copy this software'
            : 'you can not reverse engineer our source code',
        ).join(' and ')
        for (const comment of [
          `It is not true that ${group}.`,
          `The claim that ${group} is false.`,
        ]) {
          const input = `/* MIT License */\nconst value = 1; /* ${comment} */`
          const response = rankLicenses(input, licenses, {
            includeDiffs: false,
          })
          expect(response.results[0]).toMatchObject({
            licenseId: 'MIT',
            confidence: 'Likely',
            flags: { needsManualReview: false },
          })
          const restricted = rankLicenses(
            `${input}\n// You must not redistribute this software.`,
            licenses,
            { includeDiffs: false },
          )
          expect(restricted.results).toEqual([])
        }
      },
    )

    it.each([
      'It is not false that you must not copy this software.',
      'It is not incorrect that you must not copy this software.',
      "It isn't false that this software must not be copied.",
      'It is never false that this software must not be copied.',
      "It wasn't incorrect that you cannot modify this software.",
    ])(
      'does not treat a negated falsity claim as nonbinding: %s',
      (comment) => {
        for (const input of [
          `SPDX-License-Identifier: MIT\n${comment}`,
          `MIT License\n${comment}`,
          `/* MIT License */\nconst value = 1; /* ${comment} */`,
        ]) {
          expect(
            rankLicenses(input, licenses, { includeDiffs: false }).results,
          ).toEqual([])
        }
      },
    )

    it.each([
      'It is not true that\nyou must not copy this software.',
      'It is not true that this software\nmust not be copied.',
    ])(
      'keeps unresolved multiline source continuations conservative: %s',
      (comment) => {
        const input = `/* MIT License */\nconst value = 1; /* ${comment} */`
        const response = rankLicenses(input, licenses, { includeDiffs: false })
        expect(response.results).toHaveLength(0)
        expect(response.message).toContain('Unknown:')
      },
    )

    it.each([
      'You must not copy this software.',
      'This software must not be copied.',
      'The claim that this software must not be copied is true.',
      'If you must not copy this software and you must not modify this software, contact the maintainer. You must not redistribute this software.',
      'The claim that this software must not be copied is false. You must not redistribute this software.',
      'You must not redistribute this software. The claim that this software must not be copied is false.',
      'It is not true that you must not copy this software. You must not redistribute this software.',
      'If you must not copy this software, contact the maintainer. You must not redistribute this software.',
      'It is not true that you must not copy this software, but you must not redistribute this software.',
      'You must not copy this software, but if you may use it, contact the maintainer.',
    ])('keeps an asserted rights comment restrictive: %s', (comment) => {
      for (const header of [
        '/* MIT License */',
        '// SPDX-License-Identifier: MIT',
      ]) {
        const response = rankLicenses(
          `${header}\nconst value = 1; /* ${comment} */`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
      }
    })

    it.each([
      'This software may be used for personal purposes only.',
      'You may use this software for personal purposes only.',
      'You must not sell this software.',
      'You may not sublicense this software.',
      'This software shall not be reproduced.',
      'You must not reverse engineer this software.',
      'You must not reverse-engineer this software.',
      'This software must not be reverse engineered.',
      'Never reverse engineer this software.',
      'This software may only be reverse engineered for personal use.',
      'You may only reverse engineer this software for personal use.',
      'Never sell this software.',
      "You can't redistribute this software.",
      "This software can't be redistributed.",
      'You can\u2019t redistribute this software.',
      'This software can\u2019t be redistributed.',
    ])(
      'retains the supported restriction in source comments: %s',
      (comment) => {
        for (const header of [
          '/* MIT License */',
          '// SPDX-License-Identifier: MIT',
        ]) {
          for (const shell of [`/* ${comment} */`, `// ${comment}`]) {
            const response = rankLicenses(
              `${header}\nconst value = 1; ${shell}`,
              licenses,
              { includeDiffs: false },
            )
            expect(response.results).toHaveLength(0)
          }
        }
      },
    )

    it('bounds repeated comma prefixes for an unknown modal predicate', () => {
      const input =
        'SPDX-License-Identifier: MIT\nThis software may only be logged' +
        ', x'.repeat(1600) +
        '.'
      const started = performance.now()
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(performance.now() - started).toBeLessThan(2000)
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    })

    it('keeps an earlier restriction before a long unknown comma list', () => {
      const input =
        'SPDX-License-Identifier: MIT\nThis software may only be used for personal use, and copying is not prohibited' +
        ', x'.repeat(1600) +
        '.'
      const started = performance.now()
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(performance.now() - started).toBeLessThan(2000)
      expect(response.results).toHaveLength(0)
    })

    it.each([31, 32, 33, 64, 1600])(
      'checks the assertion after %i unknown comma items',
      (count) => {
        const prefix =
          'SPDX-License-Identifier: MIT\nCopying is not prohibited' +
          ', x'.repeat(count)
        const restricted = rankLicenses(
          prefix + ', but use is permitted only for personal use.',
          licenses,
          { includeDiffs: false },
        )
        expect(restricted.results).toHaveLength(0)
        expect(restricted.message).toContain('restrictive license text')
        const benign = rankLicenses(
          prefix + ', but use is permitted for personal use.',
          licenses,
          { includeDiffs: false },
        )
        expect(benign.results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
        })
      },
    )

    const complexConditionalInput =
      'SPDX-License-Identifier: MIT\nIf copying is prohibited' +
      ', and use is permitted for personal use'.repeat(64) +
      '.'

    it.each([
      ['If copying is prohibited', ', and '],
      ['Previously copying was prohibited', ', and '],
      ['Unrelated words', ', '],
    ])('bounds unsplit prefix analysis after %s', (prefix, boundary) => {
      for (const count of [32, 33]) {
        const response = rankLicenses(
          'SPDX-License-Identifier: MIT\n' +
            prefix +
            `${boundary}use is permitted for personal use`.repeat(count) +
            '.',
          licenses,
          { includeDiffs: false },
        )
        if (count === 32) {
          expect(response.results[0]).toMatchObject({
            licenseId: 'MIT',
            confidence: 'Exact',
          })
        } else {
          expect(response.results).toEqual([])
          expect(response.message).toContain('complexity limit')
        }
      }
    })

    it('resets the prefix budget after the final allowed split', () => {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT\nIf copying is prohibited' +
          ', and use is permitted for personal use'.repeat(31) +
          ', but use is permitted for personal use' +
          ', use is permitted for personal use'.repeat(64) +
          '.',
        licenses,
        { includeDiffs: false },
      )
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    })

    it('does not reset the prefix budget for unknown comma items', () => {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT\nIf copying is prohibited' +
          ', x, and use is permitted for personal use'.repeat(33) +
          '.',
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toEqual([])
      expect(response.message).toContain('complexity limit')
    })

    it.each([false, true])(
      'reports incomplete clause analysis with includeDiffs=%s',
      (includeDiffs) => {
        const response = rankLicenses(complexConditionalInput, licenses, {
          includeDiffs,
        })
        expect(response.inputType).toBe('unknown')
        expect(response.results).toEqual([])
        expect(response.conflicts).toBeUndefined()
        expect(response.message).toContain('complexity limit')
        expect(response.message).toContain('Manual review is required')
        expect(response.message).not.toContain('restrictive license text')
      },
    )

    it('releases input shingles after incomplete clause analysis', () => {
      const marker = 'Private clause analysis cache marker'
      const before = shinglesForInput(marker)
      const response = rankLicenses(complexConditionalInput, licenses, {
        includeDiffs: false,
      })
      expect(response.message).toContain('complexity limit')
      expect(shinglesForInput(marker)).not.toBe(before)
      expect(
        rankLicenses('SPDX-License-Identifier: MIT', licenses, {
          includeDiffs: false,
        }).results[0],
      ).toMatchObject({ licenseId: 'MIT', confidence: 'Exact' })
    })

    it('does not hide unrelated ranking errors', () => {
      const error = new Error('Unexpected option access')
      expect(() =>
        rankLicenses(requiredLicenseText('MIT'), licenses, {
          get includeDiffs(): boolean {
            throw error
          },
        }),
      ).toThrow(error)
    })

    it('keeps direct diff helpers independent from clause analysis', () => {
      const response = rankLicenses(requiredLicenseText('MIT'), licenses, {
        includeDiffs: false,
      })
      const result = structuredClone(response.results[0])
      for (const input of [
        requiredLicenseText('MIT'),
        complexConditionalInput,
        complexConditionalInput.replace('MIT\n', 'MIT OR\n'),
      ]) {
        expect(diffForResult(input, result, licenses)).toBeTruthy()
        expect(
          diffSegmentsForResult(input, result, licenses)?.length,
        ).toBeGreaterThan(0)
      }
    })

    const restrictive = [
      'This software may only be used for personal use.',
      'This software may be used only for personal use.',
      'This software may be used for personal use only.',
      'This software can only be used for internal use.',
      'This software must only be used for research use.',
      'This software shall be used only for non-commercial use.',
      'This source code may only be used for personal use.',
      'You may only use our source code for personal use.',
      'You may only use this software for personal use.',
      'You may use this software only for personal use.',
      'You may use this software for personal use only.',
      ...['copied', 'modified', 'distributed', 'redistributed'].map(
        (action) => `This software may only be ${action} for personal use.`,
      ),
      ...['copy', 'modify', 'distribute', 'redistribute'].map(
        (action) => `You may only ${action} this software for personal use.`,
      ),
      'Use is permitted for personal use, but this software may only be used for personal use.',
      'This software may only be used for personal use, and copying is not prohibited.',
      'Third-party notices:\nThe bundled helper is proprietary.\nOur project may only be used for personal use.',
      'Never redistribute this software.',
      'Never copy this software.',
      'Never modify this software.',
      'Never use this software.',
    ]

    it.each(restrictive)(
      'rejects a current modal purpose limit: %s',
      (tail) => {
        for (const header of [
          'SPDX-License-Identifier: MIT',
          'License: MIT',
          'SPDX-License-Identifier: MIT\n' + requiredLicenseText('MIT'),
          requiredLicenseText('MIT'),
        ]) {
          const response = rankLicenses(`${header}\n\n${tail}`, licenses, {
            includeDiffs: false,
          })
          expect(response.results, header).toHaveLength(0)
          if (header.startsWith('SPDX'))
            expect(response.message).toContain('restrictive license text')
        }
      },
    )

    it.each([
      'This software may be used for personal use.',
      'You may use this software for personal use.',
      'This software may not only be used for personal use.',
      'This software may be used not only for personal use.',
      'This software may only be logged for personal use.',
      'Only this software may be used for personal use.',
      "You may only use this software's name for personal use.",
      "This software's name may only be used for personal use.",
      'The bundled dependency may only be used for personal use.',
      'For the bundled dependency, this software may only be used for personal use.',
      'Third-party notices:\nThis software may only be used for personal use.',
      'It is not true that this software may only be used for personal use.',
      'If this software may only be used for personal use, contact the maintainer.',
      'Previously, this software may only be used for personal use.',
      'The claim that this software may only be used for personal use is false.',
      'Copyright 2026 Never Copy Foundation',
      'Copyright 2026 Never Copy This Software LLC',
      "Never use this software's name.",
      'If you never copy this software, contact the maintainer.',
      'Third-party notices:\nNever redistribute this software.',
    ])('preserves a nonrestrictive modal context: %s', (tail) => {
      for (const header of ['SPDX-License-Identifier: MIT', 'License: MIT']) {
        const response = rankLicenses(`${header}\n${tail}`, licenses, {
          includeDiffs: false,
        })
        expect(response.results[0], header).toMatchObject({
          licenseId: 'MIT',
          confidence: header.startsWith('SPDX') ? 'Exact' : 'Likely',
          flags: { needsManualReview: false },
        })
      }
    })

    const words = 'This software may only be used for personal use.'.split(' ')
    const nonrestrictiveWrapped = [
      'This software may not only be used for personal use.',
      'This software may be used not only for personal use.',
      'It is not true that this software may only be used for personal use.',
      'For the bundled dependency, this software may only be used for personal use.',
    ].flatMap((text) => {
      const parts = text.split(' ')
      return parts
        .slice(1)
        .map((_, index) =>
          [
            parts.slice(0, index + 1).join(' '),
            parts.slice(index + 1).join(' '),
          ].join('\n'),
        )
    })
    it.each(nonrestrictiveWrapped)(
      'preserves a wrapped nonrestrictive modal context: %s',
      (tail) => {
        const response = rankLicenses(
          `SPDX-License-Identifier: MIT\n${tail}`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
      },
    )
    it.each(
      words
        .slice(1)
        .map((_, index) =>
          [
            words.slice(0, index + 1).join(' '),
            words.slice(index + 1).join(' '),
          ].join('\n'),
        ),
    )('keeps a wrapped modal limit restrictive: %s', (tail) => {
      for (const text of [tail, '// ' + tail.replaceAll('\n', '\n// ')]) {
        const response = rankLicenses(
          `SPDX-License-Identifier: MIT\n${text}`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
        expect(response.message).toContain('restrictive license text')
      }
    })
  })

  describe('exclusive permitted use restrictions', () => {
    it.each([
      'Use is permitted for personal use only.',
      'Use is permitted only for personal use.',
      'Use is only permitted for personal use.',
      'Use is allowed for personal use only.',
      'Use is allowed only for personal use.',
      'Use is only allowed for personal use.',
      'Use is limited to personal use only.',
      'For personal use only.',
    ])('preserves the existing exclusive purpose result: %s', (tail) => {
      for (const header of ['SPDX-License-Identifier: MIT', 'License: MIT']) {
        const response = rankLicenses(`${header}\n${tail}`, licenses, {
          includeDiffs: false,
        })
        const bareRestriction = rankLicenses(
          `${header}\nFor personal use only.`,
          licenses,
          { includeDiffs: false },
        )

        expect(response, header).toEqual(bareRestriction)
        expect(response.results, header).toHaveLength(0)
        if (header.startsWith('SPDX'))
          expect(response.message).toContain('restrictive license text')
      }
    })

    it.each([
      'Use is permitted for any purpose.',
      'Use is permitted for personal use.',
      'Use is allowed for personal use.',
      'Use is not only permitted for personal use.',
      'It is not true that use is permitted for personal use only.',
      'If use is permitted for personal use only, contact the maintainer.',
      'For the bundled dependency, use is permitted for personal use only.',
      'Third-party notices:\nUse is permitted for personal use only.',
      'Previously, use was permitted for personal use only.',
    ])('preserves a nonrestrictive purpose statement: %s', (tail) => {
      for (const header of ['SPDX-License-Identifier: MIT', 'License: MIT']) {
        const response = rankLicenses(`${header}\n${tail}`, licenses, {
          includeDiffs: false,
        })

        expect(response.results[0], header).toMatchObject({
          licenseId: 'MIT',
          confidence: header.startsWith('SPDX') ? 'Exact' : 'Likely',
          flags: { needsManualReview: false },
        })
      }
    })
  })

  describe('reordered project permission denials', () => {
    const denials = [
      'No permission to redistribute this software is granted.',
      'No permission to use, copy, modify, distribute, or redistribute this project is granted.',
      'No permission for our repository is granted.',
      'No permission is granted to redistribute this software.',
    ]

    it.each([
      'The claim that no permission to redistribute this software is granted\nis false.',
      'The claim that no permission to redistribute this software is granted is\nfalse.',
      'The claim that\nno permission to redistribute this software is granted is false.',
      'The claim\nthat no permission to redistribute this software is granted is false.',
      'The\nclaim that no permission to redistribute this software is granted is false.',
      'The assertion that no permission to redistribute this software is granted is\nnot true.',
      'The bundled dependency states that attribution is required and\nno permission to redistribute this software is granted.',
      'The bundled dependency states that attribution is required\nand no permission to redistribute this software is granted.',
      'The bundled dependency states that attribution is required\nand\nno permission to redistribute this software is granted.',
      'The bundled dependency states that attribution is required AND\nNO permission to redistribute this software is granted.',
      'The bundled dependency states that attribution is required and, unlike this project, no permission to redistribute this software is granted.',
      'The bundled dependency states that attribution is required and\nunlike this project,\nno permission to redistribute this software is granted.',
      'The bundled dependency states\nthat no permission to redistribute this software is granted.',
      'For the bundled dependency and its tools for this project, no permission to redistribute this software is granted.',
    ])('preserves wrapped and qualified permission claims: %s', (tail) => {
      for (const input of [
        `SPDX-License-Identifier: MIT\n${tail}`,
        `License: MIT\n${tail}`,
        `SPDX-License-Identifier: MIT\n${requiredLicenseText('MIT')}\n\n${tail}`,
        '// SPDX-License-Identifier: MIT\n// ' + tail.replaceAll('\n', '\n// '),
      ]) {
        const response = rankLicenses(input, licenses, {
          includeDiffs: false,
        })
        expect(response.results[0], input).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
      }
    })

    it.each(
      [
        'The claim that no permission to redistribute this software is granted is false.',
        'The bundled dependency states that no permission to redistribute this software is granted.',
        'The bundled dependency states that attribution is required and, unlike this project, no permission to redistribute this software is granted.',
      ].flatMap((statement) => {
        const words = statement.split(' ')
        return words
          .slice(1)
          .map((_, index) =>
            [
              words.slice(0, index + 1).join(' '),
              words.slice(index + 1).join(' '),
            ].join('\n'),
          )
      }),
    )('preserves denial qualification at each word boundary: %s', (tail) => {
      const response = rankLicenses(
        `SPDX-License-Identifier: MIT\n${tail}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
        flags: { needsManualReview: false },
      })
    })

    it.each(denials)('rejects a project permission denial: %s', (tail) => {
      for (const header of ['SPDX-License-Identifier: MIT', 'License: MIT']) {
        const response = rankLicenses(`${header}\n${tail}`, licenses, {
          includeDiffs: false,
        })
        expect(response.results, header).toHaveLength(0)
        if (header.startsWith('SPDX'))
          expect(response.message).toContain('restrictive license text')
      }
    })

    it.each([
      'Permission to redistribute this software is granted.',
      'No permission to redistribute this software is required.',
      'No permission to redistribute this software is needed.',
      'No permission to redistribute the bundled dependency is granted.',
      'The permission to redistribute this software is granted subject to retaining the copyright notice.',
      'No permission to redistribute this software is not granted.',
      'It is not true that no permission to redistribute this software is granted.',
      'It is false that no permission to redistribute this software is granted.',
      'If no permission to redistribute this software is granted, contact the maintainer.',
      'For the bundled dependency, no permission to redistribute this software is granted.',
      'The bundled dependency states that no permission to redistribute this software is granted.',
      'For the bundled dependency,\nno permission to redistribute this software is granted.',
      'For the bundled dependency,\nno permission to redistribute\nthis software is granted.',
      'The bundled dependency states that\nno permission to redistribute this software is granted.',
      'The bundled dependency states THAT\nno permission to redistribute this software is granted.',
      'The bundled dependency states that attribution is required and no permission to redistribute this software is granted.',
      'For the bundled dependency and its tools, no permission to redistribute this software is granted.',
      'For the bundled dependency,\nno\npermission to redistribute this software is granted.',
      'The bundled dependency states that\nno\npermission to redistribute this software is granted.',
      'The claim that no permission to redistribute this software is granted is false.',
      'The statement that no permission to redistribute this software is granted is incorrect.',
      'The assertion that no permission to redistribute this software is granted is not true.',
      'It is not true that no permission to redistribute\nthis software is granted.',
      'No permission to redistribute\n\nthis software is granted.',
      'No\n\npermission to redistribute this software is granted.',
      'No permission to\n\nredistribute this software is granted.',
      'No permission to redistribute.\nThis software is granted.',
    ])('keeps a nonrestrictive permission statement: %s', (tail) => {
      for (const header of ['SPDX-License-Identifier: MIT', 'License: MIT']) {
        const response = rankLicenses(`${header}\n${tail}`, licenses, {
          includeDiffs: false,
        })
        expect(response.results[0], header).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
      }
    })

    it('retains a third-party restrictive state before a conjoined denial', () => {
      const response = rankLicenses(
        'SPDX-License-Identifier: MIT\n' +
          'The bundled dependency is proprietary and no permission to redistribute this software is granted.',
        licenses,
        { includeDiffs: false },
      )
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
        flags: { needsManualReview: false },
      })
    })

    it.each(['MIT', 'Apache-2.0'])(
      'rejects reordered denials beside the full %s license body',
      (id) => {
        const body = requiredLicenseText(id)
        for (const text of [
          `${denials[0]}\n\n${body}`,
          `${body}\n\n${denials[0]}`,
        ]) {
          const response = rankLicenses(`License: ${id}\n\n${text}`, licenses, {
            includeDiffs: false,
          })
          expect(response.results).toHaveLength(0)
          expect(response.message).toContain('conflict')
        }
      },
    )

    it.each([denials[0], denials[1]])(
      'keeps project objects after third-party notices: %s',
      (tail) => {
        const response = rankLicenses(
          `SPDX-License-Identifier: MIT\nThird-party notices:\n${tail}`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
        expect(response.message).toContain('restrictive license text')
      },
    )

    it('keeps reordered denials inside source comments visible', () => {
      for (const input of [
        `// SPDX-License-Identifier: MIT\n// ${denials[0]}`,
        `/*\n * SPDX-License-Identifier: MIT\n * ${denials[0]}\n */`,
      ]) {
        const response = rankLicenses(input, licenses, { includeDiffs: false })
        expect(response.results).toHaveLength(0)
        expect(response.message).toContain('restrictive license text')
      }
    })

    it.each([
      'No permission to redistribute\nthis software is granted.',
      'No permission to redistribute this software is\ngranted.',
      'No permission\nto redistribute\nthis software\nis granted.',
      'No\npermission to redistribute this software is granted.',
      'No permission to redistribute\r\nthis software is granted.',
    ])('rejects a wrapped project permission denial: %s', (tail) => {
      for (const header of ['SPDX-License-Identifier: MIT', 'License: MIT']) {
        const response = rankLicenses(`${header}\n${tail}`, licenses, {
          includeDiffs: false,
        })
        expect(response.results, header).toHaveLength(0)
      }
    })

    it('retains wrapped denial comments and the complete license body', () => {
      const tail = 'No permission to redistribute\nthis software is granted.'
      for (const input of [
        '// SPDX-License-Identifier: MIT\n// ' + tail.replaceAll('\n', '\n// '),
        '/*\n * SPDX-License-Identifier: MIT\n * ' +
          tail.replaceAll('\n', '\n * ') +
          '\n */',
        `SPDX-License-Identifier: MIT\n${requiredLicenseText('MIT')}\n\n${tail}`,
        `License: MIT\n${tail}\n\n${requiredLicenseText('MIT')}`,
      ]) {
        const response = rankLicenses(input, licenses, { includeDiffs: false })
        expect(response.results).toHaveLength(0)
        expect(response.message).toContain('conflict')
      }
    })

    it.each([
      'It is not true that no permission to redistribute this software is granted.',
      'The claim that no permission to redistribute this software is granted is false.',
      'The bundled dependency states that attribution is required and no permission to redistribute this software is granted.',
    ])(
      'preserves the full MIT body beside a scoped permission claim: %s',
      (tail) => {
        const response = rankLicenses(
          `SPDX-License-Identifier: MIT\n${requiredLicenseText('MIT')}\n\n${tail}`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
      },
    )

    it.each([
      'It is not true that no permission to redistribute this software is granted.\nThis project is proprietary.',
      'If no permission to redistribute this software is granted, contact us.\nNo permission to redistribute this project is granted.',
      'For the bundled dependency, no permission to redistribute this software is granted.\nNo permission to redistribute this project is granted.',
      'It is not true that no permission to redistribute this software is granted, but no permission to redistribute this project is granted.',
      'For the bundled dependency, see its license.\nNo permission to redistribute this project is granted.',
      'For the bundled dependency,\n\nNo permission to redistribute this project is granted.',
      'For the bundled dependency, see its license.\nNo\npermission to redistribute this project is granted.',
      'The bundled dependency is proprietary and for this project, no permission to redistribute this software is granted.',
      'For the bundled dependency, no permission to redistribute this software is granted, but for this project, no permission to redistribute this project is granted.',
      'The claim that no permission to redistribute this software is granted is true.',
      'The claim that no permission to redistribute this software is granted\nis true.',
      'The claim\nthat no permission to redistribute this software is granted is true.',
      'The claim\n\nthat no permission to redistribute this software is granted is false.',
      'The claim.\nThat no permission to redistribute this software is granted is false.',
      'The claim\nthat no permission to redistribute this software is granted is false.\nNo permission to redistribute this project is granted.',
      'The claim that no permission to redistribute this software is granted\n\nis false.',
      'The claim that no permission to redistribute this software is granted.\nIt is false.',
      'The claim that no permission to redistribute this software is granted\nis false.\nNo permission to redistribute this project is granted.',
      'The bundled dependency states that attribution is required.\nNo permission to redistribute this project is granted.',
      'The bundled dependency states that attribution is required\nNo permission to redistribute this project is granted.',
      'The bundled dependency that this project uses is proprietary\nNo permission to redistribute this project is granted.',
      'The bundled dependency states that attribution is required and\nfor this project, no permission to redistribute this software is granted.',
      'The bundled dependency states that attribution is required and\nfor this project,\nno permission to redistribute this software is granted.',
      'The bundled dependency states that attribution is required and\nunlike this project,\n\nno permission to redistribute this software is granted.',
      'The bundled dependency states that attribution is required.\nUnlike this project,\nno permission to redistribute this software is granted.',
      'The bundled dependency states that attribution is required and\nunlike this project,\nno permission to redistribute this software is granted.\nNo permission to redistribute this project is granted.',
      'The bundled dependency states that attribution is required and\n\nno permission to redistribute this project is granted.',
      'The claim that no permission to redistribute this software is granted is false.\nNo permission to redistribute this project is granted.',
      'The claim that no permission to redistribute this software is granted is false, but no permission to redistribute this project is granted.',
    ])('retains an independent permission restriction: %s', (tail) => {
      const response = rankLicenses(
        `SPDX-License-Identifier: MIT\n${tail}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('restrictive license text')
    })
  })

  it('resumes permission checks after third-party license-label sections', () => {
    expectNoExactOrLikelyLicense(
      'License: MIT\nThird-party notices:\n' +
        'Distribution requires prior written consent.\nProject license:\n' +
        'Distribution requires prior written consent.',
      'MIT',
    )
  })

  it('keeps license labels with permissive copyright suffix notices', () => {
    const response = rankLicenses(
      'License: MIT' +
        String.fromCharCode(10, 10) +
        'Copyright 2026 Example Corp' +
        String.fromCharCode(10) +
        'all rights reserved.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it('preserves normalized copyright adjacency in shared label suffixes', () => {
    const notice = 'Copyright: 2026 Example\n\nAll rights reserved.'
    const response = rankLicenses(
      `License: MIT\nLicense: MIT\n${notice}`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
    expectNoExactOrLikelyLicense(
      `License: MIT\n${notice}\nDistribution requires prior written consent.`,
      'MIT',
    )
    expectNoExactOrLikelyLicense(
      'License: MIT\nCopyright: 2026 Example\nLicense: MIT\nAll rights reserved.',
      'MIT',
    )
  })

  it.each(['MIT', 'MIT License', 'the MIT License', 'Expat', 'Expat License'])(
    'uses equivalent denial names for the %s license label',
    (label) => {
      const labels = `License: MIT\nLicense: ${label}`
      expect(first(labels)).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
      for (const deniedName of [
        'MIT',
        'the MIT License',
        'Expat',
        'Expat License',
      ]) {
        const denial = `This project is not licensed under ${deniedName}.`
        for (const input of [`${denial}\n${labels}`, `${labels}\n${denial}`]) {
          const response = rankLicenses(input, licenses, {
            includeDiffs: false,
          })
          expect(response.results, input).toHaveLength(0)
        }
      }
    },
  )

  it.each([false, true])(
    'keeps mixed-label denials with reversed order %s',
    (reverse) => {
      const labels = ['License: MIT', 'License: MIT License']
      if (reverse) labels.reverse()
      const denial = 'This project is not licensed under MIT.'
      for (const separator of ['\n', '\n\n', '\r\n']) {
        for (const index of [0, 1, 2]) {
          const parts = [...labels]
          parts.splice(index, 0, denial)
          const input = parts.join(separator)
          const response = rankLicenses(input, licenses, {
            includeDiffs: false,
          })
          expect(response.results, input).toHaveLength(0)
        }
      }
    },
  )

  it.each([
    'License:\nMIT\nLicense:\nMIT License',
    '// License: MIT\n// License: MIT License',
    '/*\n * License: MIT\n * License: MIT License\n */',
  ])('keeps alias denials for wrapped labels: %s', (labels) => {
    const response = rankLicenses(
      `${labels}\nThis project is not licensed under MIT.`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results).toHaveLength(0)
  })

  it('does not let equivalent label denials match a different license', () => {
    for (const deniedName of ['Apache-2.0', 'ISC', 'MIT-0']) {
      const response = rankLicenses(
        `License: MIT\nLicense: Expat License\nThis project is not licensed under ${deniedName}.`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results[0], deniedName).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
        flags: { needsManualReview: false },
      })
    }
    expect(
      first('License: MIT-0\nThis project is not licensed under MIT.'),
    ).toMatchObject({
      licenseId: 'MIT-0',
      confidence: 'Likely',
    })
  })

  it.each([
    ['GPL-2.0-only', 'GPL-2.0-or-later'],
    ['GPL-2.0-or-later', 'GPL-2.0-only'],
    ['GPL-2.0-only', 'GPL-2.0+'],
    ['GPL-2.0-only', 'GNU General Public License version 2+'],
    ['GPL-2.0-only', 'GNU General Public License version 2 or later'],
    ['GPL-2.0-or-later', 'GNU General Public License version 2 only'],
  ])('keeps a %s label when the %s qualifier is denied', (declared, denied) => {
    const response = rankLicenses(
      `License: ${declared}\nThis project is not licensed under ${denied}.`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results[0]).toMatchObject({
      licenseId: declared,
      confidence: 'Likely',
      flags: { needsManualReview: false },
    })
  })

  it.each([
    ['GPL', '2.0', 'GNU General Public License version 2'],
    ['GPL', '3.0', 'GNU General Public License version 3'],
    ['LGPL', '2.1', 'GNU Lesser General Public License version 2.1'],
    ['LGPL', '3.0', 'GNU Lesser General Public License version 3'],
    ['AGPL', '3.0', 'GNU Affero General Public License version 3'],
  ])(
    'applies an unqualified %s %s denial to both explicit grant labels',
    (family, version, name) => {
      for (const grant of ['only', 'or-later']) {
        const declared = `${family}-${version}-${grant}`
        const label = `License: ${declared}`
        for (const deniedName of [`${family}-${version}`, name]) {
          const denial = `This project is not licensed under ${deniedName}.`
          for (const input of [`${denial}\n${label}`, `${label}\n${denial}`]) {
            expect(
              rankLicenses(input, licenses, { includeDiffs: false }).results,
              input,
            ).toHaveLength(0)
          }
        }
        for (const deniedName of ['GPL-1.0', 'Apache-2.0']) {
          expect(
            first(
              `${label}\nThis project is not licensed under ${deniedName}.`,
            ),
            deniedName,
          ).toMatchObject({ licenseId: declared, confidence: 'Likely' })
        }
      }
    },
  )

  it('keeps third-party alias denials separate from a project denial', () => {
    const input =
      'License: MIT\nLicense: MIT License\nThird-party notices:\n' +
      'The bundled library is not licensed under Expat.'
    expect(first(input)).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
    const project = rankLicenses(
      `${input}\nThis project is not licensed under MIT.`,
      licenses,
      { includeDiffs: false },
    )
    expect(project.results).toHaveLength(0)
  })

  it.each(['MIT', 'MIT License', 'Expat License'])(
    'keeps a %s denial tied to its own sentence subject',
    (deniedName) => {
      const statements = [
        'This project is not licensed under Apache-2.0',
        `The bundled library is not licensed under ${deniedName}`,
      ]
      for (const order of [statements, [...statements].reverse()]) {
        for (const separator of ['. ', '; ', '\n']) {
          const notice = order.join(separator) + '.'
          for (const body of ['', `\n\n${requiredLicenseText('MIT')}`]) {
            const declaration = `License: MIT\nLicense: MIT License${body}`
            for (const input of [
              `${notice}\n\n${declaration}`,
              `${declaration}\n\n${notice}`,
            ]) {
              const response = rankLicenses(input, licenses, {
                includeDiffs: false,
              })
              const result = response.results.find(
                (candidate) => candidate.licenseId === 'MIT',
              )
              expect(result, input).toMatchObject({
                licenseId: 'MIT',
                flags: { needsManualReview: false },
              })
              expect(['Exact', 'Likely'], input).toContain(result?.confidence)
            }
          }
        }
      }
    },
  )

  it.each(['MIT', 'MIT License', 'Expat License'])(
    'retains a project %s denial after an unrelated sentence',
    (deniedName) => {
      for (const subject of ['This project', 'The bundled library']) {
        for (const separator of ['. ', '; ', '\n']) {
          const notice =
            `${subject} is not licensed under Apache-2.0${separator}` +
            `This project is not licensed under ${deniedName}.`
          const declaration = 'License: MIT\nLicense: MIT License'
          for (const input of [
            `${notice}\n${declaration}`,
            `${declaration}\n${notice}`,
          ]) {
            expect(
              rankLicenses(input, licenses, { includeDiffs: false }).results,
              input,
            ).toHaveLength(0)
          }
        }
      }
    },
  )

  it.each(['Historical license:', 'Example license:'])(
    'does not carry an inactive alias denial from %s into the project label',
    (section) => {
      const response = rankLicenses(
        `${section}\nThis project is not licensed under MIT.\nLicense: MIT\n\nProject license:\nLicense: MIT License`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
    },
  )

  it('does not carry a third-party alias denial into a later project label', () => {
    const response = rankLicenses(
      'Third-party notices:\nThe bundled library is not licensed under MIT.\n' +
        'License: MIT\n\nProject license:\nLicense: MIT License',
      licenses,
      { includeDiffs: false },
    )
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it('retains a strong project alias denial across inactive labels', () => {
    const response = rankLicenses(
      'Third-party notices:\nThis project is not licensed under MIT.\n' +
        'License: MIT\n\nProject license:\nLicense: MIT License',
      licenses,
      { includeDiffs: false },
    )
    expect(response.results).toHaveLength(0)
  })

  it('does not promote a full body behind an equivalent label denial', () => {
    const response = rankLicenses(
      `License: MIT\nLicense: Expat License\n\n${requiredLicenseText('MIT')}\n\nThis project is not licensed under MIT.`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results).toHaveLength(0)
  })

  it('keeps equivalent labels with non-license negations', () => {
    const response = rankLicenses(
      'License: MIT\nLicense: Expat License\nThe MIT License is not documented here.',
      licenses,
      { includeDiffs: false },
    )
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it('keeps license labels when prose negates a different license', () => {
    for (const tail of [
      'This project is not licensed under Apache-2.0.',
      'No part of this project is Apache-2.0 licensed.',
      'No part of this project is licensed under Apache-2.0.',
      'This project is not licensed under Apache-2.0.' +
        String.fromCharCode(10, 10) +
        'Licensed under MIT.',
    ]) {
      const response = rankLicenses(
        'License: MIT' + String.fromCharCode(10, 10) + tail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, tail).toBe('license-header')
      expect(response.results[0], tail).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
    }
  })

  it('rejects contradictory license label prefixes', () => {
    for (const input of [
      'This project is not licensed under MIT.\nLicense: MIT',
      'This project is not licensed under MIT.\n\nLicense: MIT',
      'This project is not licensed under the MIT License.\n\nLicense: MIT',
      'This project is not licensed under an MIT License.\n\nLicense: MIT',
      'This project is not licensed under the terms of the MIT License.\n\nLicense: MIT',
      'This project is not licensed under the terms of an MIT License.\n\nLicense: MIT',
      'This project is not licensed under MIT.\n\nProject\nLicense: MIT',
      'This file is not licensed under MIT.\n\nLicense: MIT',
      'This project is not released under MIT.\n\nLicense: MIT',
      'This project is not distributed under MIT.\n\nLicense: MIT',
      'This project is not available under MIT.\n\nLicense: MIT',
      'This project is not made available under MIT.\n\nLicense: MIT',
      'This project is not MIT licensed.\n\nLicense: MIT',
      'This project is not MIT licensed.\n\nProject\nLicense: MIT',
      'This project is not released or distributed under MIT.\n\nLicense: MIT',
      'This project is not released, distributed, or available under MIT.\n\nLicense: MIT',
      'No part of this project is released under MIT.\n\nLicense: MIT',
      'No part of this project is released, distributed, or available under MIT.\n\nLicense: MIT',
      'No part of this project is MIT licensed.\n\nLicense: MIT',
      'No part of this project is MIT licensed.\n\nProject\nLicense: MIT',
      'No part of this project is MIT licensed.\n\nSource\nLicense: MIT',
      'No part of this project is Apache-2.0 or MIT licensed.\n\nLicense: MIT',
      'No part of this project is Apache-2.0 or the MIT License licensed.\n\nLicense: MIT',
      'No part of this project is released under the MIT License.\n\nLicense: MIT',
      'This project is not licensed under Apache-2.0 or MIT.\n\nLicense: MIT',
      'This project is not licensed under Apache-2.0 or the MIT License.\n\nLicense: MIT',
      'This project is not licensed under the Apache License 2.0 or the MIT License.\n\nLicense: MIT',
      'This project is not licensed under Apache-2.0 or GPL-3.0 or MIT.\n\nLicense: MIT',
      'This project is not licensed under Apache-2.0, GPL-3.0, or MIT.\n\nLicense: MIT',
      'This project is not licensed under Apache-2.0, GPL-3.0, MIT.\n\nLicense: MIT',
      'No license is granted.\nLicense: MIT',
      'No license is granted.\n\nProject\nLicense: MIT',
      'Permission is not granted.\nLicense: MIT',
    ]) {
      expectNoExactOrLikelyLicense(input, 'MIT')
    }
  })

  it('rejects negated license label prefixes before declared full bodies', () => {
    for (const separator of [
      String.fromCharCode(10),
      String.fromCharCode(10, 10),
    ]) {
      expectNoExactOrLikelyLicense(
        'This project is not licensed under MIT.' +
          separator +
          'License: MIT' +
          String.fromCharCode(10, 10) +
          (byId.get('MIT') || ''),
        'MIT',
      )
      expectNoExactOrLikelyLicense(
        'This project is not released or distributed under MIT.' +
          separator +
          'License: MIT' +
          String.fromCharCode(10, 10) +
          (byId.get('MIT') || ''),
        'MIT',
      )
      expectNoExactOrLikelyLicense(
        'This project is not made available under MIT.' +
          separator +
          'License: MIT' +
          String.fromCharCode(10, 10) +
          (byId.get('MIT') || ''),
        'MIT',
      )
      expectNoExactOrLikelyLicense(
        'This project is not MIT licensed.' +
          separator +
          (byId.get('MIT') || ''),
        'MIT',
      )
      expectNoExactOrLikelyLicense(
        'This project is not licensed under the terms of an MIT License.' +
          separator +
          (byId.get('MIT') || ''),
        'MIT',
      )
      expectNoExactOrLikelyLicense(
        'No part of this project is released, distributed, or available under MIT.' +
          separator +
          'License: MIT' +
          String.fromCharCode(10, 10) +
          (byId.get('MIT') || ''),
        'MIT',
      )
    }
    expectNoExactOrLikelyLicense(
      'This project is not licensed under MIT.' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || '').toLowerCase(),
      'MIT',
    )
  })

  it('keeps prefixed license labels when prose negates a different license', () => {
    for (const input of [
      'This project is not licensed under Apache-2.0.' +
        String.fromCharCode(10, 10) +
        'License: MIT',
      'This project is not licensed under the Apache License 2.0.' +
        String.fromCharCode(10, 10) +
        'License: MIT',
      'This project is not licensed under Apache-2.0.' +
        String.fromCharCode(10, 10) +
        'Project' +
        String.fromCharCode(10) +
        'License: MIT',
      'This project is not released under Apache-2.0.' +
        String.fromCharCode(10, 10) +
        'License: MIT',
      'This file is not licensed under Apache-2.0.' +
        String.fromCharCode(10, 10) +
        'License: MIT',
      'No part of this project is Apache-2.0 licensed.' +
        String.fromCharCode(10, 10) +
        'License: MIT',
      'This project is not Apache-2.0 licensed.' +
        String.fromCharCode(10, 10) +
        'License: MIT',
      'Third-party notices' +
        String.fromCharCode(10) +
        'All rights reserved.' +
        String.fromCharCode(10, 10) +
        'Project' +
        String.fromCharCode(10) +
        'License: MIT',
      'Third-party notices' +
        String.fromCharCode(10) +
        'No license is granted.' +
        String.fromCharCode(10, 10) +
        'Project' +
        String.fromCharCode(10) +
        'License: MIT',
      'No dependency of this project is licensed under the MIT License.' +
        String.fromCharCode(10, 10) +
        'License: MIT',
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('license-header')
      expect(response.results[0], input).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
    }
  })

  it('keeps prefixed license labels when prose negates a different license list', () => {
    for (const input of [
      'This project is not licensed under Apache-2.0 or MIT.' +
        String.fromCharCode(10, 10) +
        'License: ISC',
      'This project is not licensed under Apache-2.0 or the MIT License.' +
        String.fromCharCode(10, 10) +
        'License: ISC',
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('license-header')
      expect(response.results[0], input).toMatchObject({
        licenseId: 'ISC',
        confidence: 'Likely',
      })
    }
  })

  it('keeps prefixed full bodies when prose negates a different license', () => {
    const response = rankLicenses(
      'This project is not licensed under Apache-2.0.' +
        String.fromCharCode(10, 10) +
        'License: MIT' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it('rejects negated labels after declared full bodies', () => {
    for (const tail of [
      'This project is not licensed under MIT.',
      'This project is not licensed under any open source license.',
    ]) {
      const response = rankLicenses(
        'License: MIT' +
          String.fromCharCode(10, 10) +
          (byId.get('MIT') || '') +
          String.fromCharCode(10, 10) +
          tail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, tail).toBe('mixed-license-text')
      expect(response.results, tail).toHaveLength(0)
      expect(response.message, tail).toContain('conflicts')
    }
  })

  it('matches Blue Oak versionless headers', () => {
    const response = rankLicenses(
      'Licensed under the Blue Oak Model License',
      licenses,
      { includeDiffs: false },
    )
    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'BlueOak-1.0.0',
      confidence: 'Likely',
    })
  })

  it('flags conflicting label and full-body licenses', () => {
    for (const [label, body] of [
      ['Apache-2.0', byId.get('Apache-2.0') || ''],
      [
        'filled BSD-2-Clause',
        (byId.get('BSD-2-Clause') || '').replace(
          '<year> <owner>',
          '2026 Example Corp',
        ),
      ],
    ]) {
      const response = rankLicenses(
        'License: MIT' + String.fromCharCode(10, 10) + body,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, label).toBe('mixed-license-text')
      expect(response.results, label).toHaveLength(0)
      expect(response.message, label).toContain('conflicts')
    }
  })

  it('flags conflicting label and named license bodies', () => {
    for (const body of ['Apache License 2.0', 'Licensed under Apache-2.0']) {
      const response = rankLicenses(
        'License: MIT' + String.fromCharCode(10, 10) + body,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, body).toBe('mixed-license-text')
      expect(response.results[0], body).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Likely',
      })
      expect(response.message, body).toContain('conflicts')
    }
  })

  it('rejects restrictive markers after current license labels', () => {
    for (const marker of [
      'UNLICENSED',
      'No license',
      'No open source license',
      'Not open source',
      'Not licensed',
    ]) {
      const response = rankLicenses(
        'License: MIT' + String.fromCharCode(10) + marker,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, marker).toBe('mixed-license-text')
      expect(response.results, marker).toHaveLength(0)
      expect(response.message, marker).toContain('restrictive license text')
    }
  })

  it('keeps restrictive markers in third-party sections scoped away', () => {
    for (const marker of ['UNLICENSED', 'No license', 'Not open source']) {
      for (const body of [
        'Third-party notices' + String.fromCharCode(10) + marker,
        'Dependencies:' + String.fromCharCode(10) + marker,
        'Component licenses' + String.fromCharCode(10) + marker,
        'Copyright 2024' +
          String.fromCharCode(10, 10) +
          'Third-party notices' +
          String.fromCharCode(10) +
          marker,
        'Third-party notices' +
          String.fromCharCode(10) +
          'See below' +
          String.fromCharCode(10) +
          marker,
        'Third-party notices' +
          String.fromCharCode(10) +
          'See the license below' +
          String.fromCharCode(10) +
          marker,
        'Third-party notices' +
          String.fromCharCode(10) +
          'See the following license' +
          String.fromCharCode(10) +
          marker,
        'Third-party notices' +
          String.fromCharCode(10) +
          'Name: AcmeParser' +
          String.fromCharCode(10) +
          marker,
        'Third-party notices' +
          String.fromCharCode(10) +
          'Package: AcmeParser' +
          String.fromCharCode(10) +
          marker,
      ]) {
        const response = rankLicenses(
          'License: MIT' + String.fromCharCode(10, 10) + body,
          licenses,
          { includeDiffs: false },
        )

        expect(response.inputType, body).toBe('license-header')
        expect(response.results[0], body).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Likely',
        })
      }
    }
  })

  it('rejects restrictive markers after returning to project scope', () => {
    for (const projectSection of [
      'Project',
      'Copyright 2024',
      'Package includes the following',
    ]) {
      const response = rankLicenses(
        'License: MIT' +
          String.fromCharCode(10, 10) +
          'Third-party notices' +
          String.fromCharCode(10) +
          'UNLICENSED' +
          String.fromCharCode(10, 10) +
          projectSection +
          String.fromCharCode(10) +
          'Not licensed',
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, projectSection).toBe('mixed-license-text')
      expect(response.results, projectSection).toHaveLength(0)
      expect(response.message, projectSection).toContain(
        'restrictive license text',
      )
    }
  })

  it('adds diff details to conflicting label named-body results', () => {
    const input =
      'License: MIT' + String.fromCharCode(10, 10) + 'Apache License 2.0'
    const response = rankLicenses(input, licenses, { includeDiffs: true })
    const result = response.results[0]
    const lazyResponse = rankLicenses(input, licenses, { includeDiffs: false })
    const lazyResult = lazyResponse.results[0]

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.message).toContain('conflicts')
    expect(result?.licenseId).toBe('Apache-2.0')
    expect(result?.diff).toBeTruthy()
    expect(result?.diffSegments?.length).toBeGreaterThan(0)
    expect(lazyResult?.licenseId).toBe(result?.licenseId)
    expect(diffForResult(input, lazyResult, licenses)).toBe(result?.diff)
    expect(diffSegmentsForResult(input, lazyResult, licenses)).toEqual(
      result?.diffSegments,
    )
  })

  it('rejects restrictive labels before full bodies', () => {
    for (const label of [
      'License: Proprietary',
      'License: UNLICENSED',
      'License: Nondisclosure',
      "License: You can't redistribute this software",
      'License: No license',
      'License: Not open source',
    ]) {
      const response = rankLicenses(
        label + String.fromCharCode(10, 10) + (byId.get('MIT') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, label).toBe('mixed-license-text')
      expect(response.results, label).toHaveLength(0)
      expect(response.message, label).toContain('restrictive license text')
    }
  })

  it('rejects bare no-license prefixes before full bodies', () => {
    for (const prefix of ['UNLICENSED', 'No license', 'Not open source']) {
      const response = rankLicenses(
        prefix + String.fromCharCode(10, 10) + (byId.get('MIT') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, prefix).toBe('mixed-license-text')
      expect(response.results, prefix).toHaveLength(0)
      expect(response.message, prefix).toContain('restrictive license text')
    }
  })

  it('does not let conflicting labels fall back to full bodies', () => {
    const response = rankLicenses(
      'License: MIT' +
        String.fromCharCode(10) +
        'License: Apache-2.0' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('conflicts')
  })

  it('flags conflicting named headers around full bodies', () => {
    for (const input of [
      'Licensed under Apache-2.0' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || ''),
      (byId.get('MIT') || '') +
        String.fromCharCode(10, 10) +
        'Apache License 2.0',
    ]) {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('mixed-license-text')
      expect(response.results[0], input).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Likely',
      })
      expect(response.message, input).toContain('conflicts')
    }
  })

  it.each([
    '@license GPL-3.0-only',
    '@licence GPL-3.0-only',
    'License-Identifier: GPL-3.0-only',
  ])('does not discard a conflicting trailing %s annotation', (annotation) => {
    const response = rankLicenses(
      `/* MIT License */ const x = 1; // ${annotation}`,
      licenses,
      { includeDiffs: false },
    )

    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('Unknown')
  })

  it.each([
    '#GPL-3.0-only',
    '--GPL-3.0-only',
    '#GPL-3.0-only.',
    '--GPL-3.0-only; see LICENSE',
    '#GPL-3.0-only! deprecated',
    '#GPL-3.0-only #Apache-2.0',
    '#GPL-3.0-only…',
    '#GPL-3.0-only。',
    '#GPL-3.0-only(deprecated)',
    '#GPL-3.0-only:deprecated',
    '; --GPL-3.0-only',
    '; -- GPL-3.0-only',
    '; #GPL-3.0-only! deprecated',
    '#AGPL-3.0+',
  ])('does not discard a conflicting compact %s annotation', (annotation) => {
    const response = rankLicenses(
      `/* MIT License */ value.attr = 1 ${annotation}`,
      licenses,
      { includeDiffs: false },
    )

    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('Unknown')
  })

  it.each([
    '/* MIT License */ sql --GPL-3.0-only',
    '/* MIT License */ --GPL-3.0-only',
    '/* MIT License */ const x = 1; // UPL-1.0',
    '/* MIT License */ value.attr = 1 #MIT #GPL-3.0-only',
    '/* MIT License */ value.attr = 1 #MIT //GPL-3.0-only',
  ])('does not promote ambiguous compact markers to MIT', (input) => {
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.results, input).toHaveLength(0)
    expect(response.message, input).toContain('Unknown')
  })

  it('does not treat a JavaScript private field as a license annotation', () => {
    const response = rankLicenses(
      '/* MIT License */ const x = this.#GPL-3.0-only;',
      licenses,
      { includeDiffs: false },
    )

    expect(response.results).toHaveLength(1)
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it.each([
    '/* MIT License */ const x = --ISC;',
    '/* MIT License */ value.attr--GPL-3.0-only',
    '/* MIT License */ const x = y --ISC;',
    '/* MIT License */ if (ok) --ISC;',
    '/* MIT License */ while (ok) --ISC;',
    '/* MIT License */ for (; ok; ) --ISC;',
    '/* MIT License */ else --ISC;',
    '/* MIT License */ do --ISC; while (ok);',
    '/* MIT License */ x++;',
    '/* MIT License */ if (ok) x++;',
    '/* MIT License */ for (;;) i++;',
  ])('does not treat decrement expressions as license annotations', (input) => {
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.results, input).toHaveLength(1)
    expect(response.results[0], input).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it.each([
    '/* MIT License */ const x = 1; // SPDX-License-Identifier: MIT',
    '/* MIT License */ const x = 1; /* SPDX-License-Identifier: MIT */',
    '/* MIT License */ const x = 1;\n// SPDX-License-Identifier: MIT',
  ])(
    'uses a consistent trailing SPDX declaration as exact evidence',
    (input) => {
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType).toBe('spdx-expression')
      expect(response.spdxExpression).toBe('MIT')
      expect(response.results).toHaveLength(1)
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    },
  )

  it.each([
    '/* MIT License */ const x = "SPDX-License-Identifier: MIT";',
    '/* MIT License */ const x = 1; // @license MIT',
    '/* MIT License */ const x = 1; // MIT',
    '/* MIT License */ value.attr = 1 #MIT',
    '/* MIT License */ value.attr = 1 --MIT',
    '/* MIT License */ value.attr = 1; --MIT',
    '/* MIT License */ value.attr = 1 #MIT.',
    '/* MIT License */ value.attr = 1 #MIT(deprecated)',
  ])('accepts consistent trailing license annotations', (input) => {
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.results, input).toHaveLength(1)
    expect(response.results[0], input).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it.each([
    '/* MIT License */ const x = license.version;',
    '/* MIT License */ const version = license;',
    '/* MIT License */ const x = 1; /* ordinary comment */',
    '/* MIT License */ const x = 1; /* TODO: fix */',
    '/* MIT License */\nconst x = 1',
    '/*\n * MIT License\n */\nconst x = 1',
    '/* MIT License */\nconst x = 1; // @license MIT',
  ])('ignores adjacent code without conflicting license content', (input) => {
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.results, input).toHaveLength(1)
    expect(response.results[0], input).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it('keeps a next-line conflicting license annotation', () => {
    const response = rankLicenses(
      '/* MIT License */\nconst x = 1; // @license GPL-3.0-only',
      licenses,
      { includeDiffs: false },
    )

    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('Unknown')
  })

  it.each(['--GPL-3.0-only', 'name --GPL-3.0-only'])(
    'keeps a next-line conflicting compact annotation in %s',
    (annotation) => {
      const response = rankLicenses(
        `/* MIT License */\n${annotation}`,
        licenses,
        { includeDiffs: false },
      )

      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('Unknown')
    },
  )

  it('does not discard negative parenthetical header context', () => {
    const input = 'MIT License (not selected)\nMIT License (not applicable)'
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('Unknown')
  })

  it('keeps negated license grants after code headers', () => {
    const response = rankLicenses(
      '/* MIT License */ const x = 1; // This project is not licensed under MIT.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('Unknown')
  })

  it.each(['\n\n', '\n \t\n', '\r\n\r\n', '\r\r'])(
    'keeps code strings separate from license comments across blank lines: %j',
    (separator) => {
      const header = '/* MIT License */' + separator
      const response = rankLicenses(
        header + 'const text = "This project is not licensed under MIT";',
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(1)
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
        flags: { needsManualReview: false },
      })
      for (const tail of [
        'This project is not licensed under MIT.',
        'const value = 1; /* This project is not licensed under MIT */',
      ]) {
        expect(
          rankLicenses(header + tail, licenses, { includeDiffs: false })
            .results,
        ).toHaveLength(0)
      }
    },
  )

  it.each([
    'This project is proprietary.',
    'This project is closed source.',
    'This project is confidential.',
    'This project is for internal use only.',
  ])('keeps restrictive trailing comments after code headers: %s', (notice) => {
    const response = rankLicenses(
      `/* MIT License */ const x = 1; // ${notice}`,
      licenses,
      { includeDiffs: false },
    )

    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('Unknown')
  })

  it('retains project license denials in nested block comments', () => {
    const response = rankLicenses(
      '/* MIT License */ function f() { /* This project is not licensed under MIT */ }',
      licenses,
      { includeDiffs: false },
    )
    expect(response.results).toHaveLength(0)
  })

  it.each(sourceInterpolationHints)(
    'keeps license labels beside comment interpolation hints authoritative: %s',
    (hint) => {
      for (const [before, after] of [
        [hint + '\n', ''],
        ['', '\n' + hint],
      ]) {
        const grant = rankLicenses(before + 'License: "MIT"' + after, licenses)
        expect(grant.results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Likely',
        })
        const restriction = rankLicenses(
          '/* SPDX-License-Identifier: MIT */\n' +
            before +
            'License: "Proprietary"' +
            after,
          licenses,
        )
        expect(restriction.results).toHaveLength(0)
        expect(restriction.message).toContain('restrictive')
      }
    },
  )

  it.each(['License: "Proprietary `${}`"', 'License: `Proprietary \\${}`'])(
    'retains restrictions in interpolation-like label values: %s',
    (label) => {
      const response = rankLicenses(
        '/* SPDX-License-Identifier: MIT */\n' + label,
        licenses,
      )
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('restrictive')
    },
  )

  it('retains prefix-confirmed source beside comment interpolation hints', () => {
    const response = rankLicenses(
      '/* SPDX-License-Identifier: MIT */\n/* `${}` */\nconst value = `\nSPDX-License-Identifier: Apache-2.0\n`;',
      licenses,
    )
    expect(response.results).toHaveLength(1)
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })

  it.each(sourceLiteralCases)(
    'does not rank source operands as SPDX declarations: $name',
    ({ code }) => {
      expect(
        rankLicenses(code, licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
      const response = rankLicenses(
        '/* SPDX-License-Identifier: MIT */\n' + code,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(1)
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
        flags: { needsManualReview: false },
      })
    },
  )

  it('preserves genuine comments inside decorator template expressions', () => {
    const input =
      '@Component({ template: `\nSPDX-License-Identifier: Apache-2.0\n' +
      '${ /* SPDX-License-Identifier: MIT */ 1 }\n` })\nclass App {}'
    const response = rankLicenses(input, licenses, { includeDiffs: false })
    expect(response.spdxExpression).toBe('MIT')
    expect(response.results).toHaveLength(1)
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
      flags: { needsManualReview: false },
    })
    expect(
      rankLicenses(input + '\n/* This project is proprietary. */', licenses, {
        includeDiffs: false,
      }).results,
    ).toHaveLength(0)
  })

  it.each(['', '!', '0, ', 'value + '])(
    'keeps true interpolation comments after %j authoritative',
    (prefix) => {
      const input =
        prefix +
        '`${\n/* SPDX-License-Identifier: MIT */ 1}\nSPDX-License-Identifier: Apache-2.0\n`;\n<pre />'
      expect(rankLicenses(input, licenses).results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
      expect(
        rankLicenses(
          '/* MIT License */\n' +
            prefix +
            '`${ /* This project is not licensed under MIT */ 1}`;\n<pre />',
          licenses,
        ).results,
      ).toHaveLength(0)
    },
  )

  it.each([
    '"This project is proprietary. `${1}`";\n<pre>MIT License</pre>',
    '1. This project is proprietary.\n${1} `quoted`\nMIT License',
  ])(
    'retains restrictions in interpolation-like license prose: %s',
    (input) => {
      expect(rankLicenses(input, licenses).results).toHaveLength(0)
    },
  )

  it.each(sourceProsePrefixes)(
    'keeps quoted restrictions after complete source expressions: %s',
    (prefix) => {
      for (const tail of [
        'This project is "proprietary".',
        'This project is not licensed under "MIT".',
      ]) {
        const response = rankLicenses(
          `/* SPDX-License-Identifier: MIT */ ${prefix} ${tail}`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
      }
    },
  )

  it.each(sourceCommentOperands)(
    'keeps compact license conflicts after source literals: %s',
    (operand) => {
      for (const marker of ['--', '#', '//']) {
        const input = `/* MIT License */ value.attr = ${operand} ${marker}GPL-3.0-only`
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      }
    },
  )

  it.each(sourceSideEffectImports)(
    'keeps side-effect imports out of lazy and worker diffs: %s',
    (code) => {
      for (const header of [
        '/* MIT License */',
        '/*\n' + requiredLicenseText('MIT') + '\n*/',
      ]) {
        const input = header + '\n' + code
        const reference = rankLicenses(header, licenses, {
          includeDiffs: false,
        })
        const expected = diffSegmentsForResult(
          header,
          reference.results[0],
          licenses,
        )
        expect(expected).toBeDefined()
        const response = rankLicenses(input, licenses, { includeDiffs: false })
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: reference.results[0].confidence,
        })
        expect(
          diffSegmentsForResult(input, response.results[0], licenses),
        ).toEqual(expected)
        const restored = restoreWorkerResponseDiffInputs(
          JSON.parse(JSON.stringify(response)),
          JSON.parse(
            JSON.stringify(
              diffInputsForWorkerResponse(response.results, input),
            ),
          ),
        )
        expect(
          diffSegmentsForResult(input, restored.results[0], licenses),
        ).toEqual(expected)
      }
    },
  )

  it.each([
    'MIT("license")',
    'MIT("licence")',
    'MIT("License.")',
    'MIT("\uFF2C\uFF49\uFF43\uFF45\uFF4E\uFF43\uFF45")',
  ])(
    'keeps ambiguous quoted license titles outside source analysis: %s',
    (input) => {
      expect(rankLicenses(input, licenses).results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
    },
  )

  it.each([
    ['<pre>', '</pre>'],
    ['<div class="license">', '</div>'],
    ['<>', '</>'],
    ['<pre title="\nSPDX-License-Identifier: Apache-2.0\n">', '</pre>'],
  ])(
    'keeps wrapped license prose outside source analysis: %s',
    (open, close) => {
      const body = requiredLicenseText('MIT').replace(
        '<year> <copyright holders>',
        '2024 Jane Doe',
      )
      expect(body).not.toMatch(/[<>]/)
      const input = open + body + close
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
      expect(response.message).not.toBe('Paste license text to identify it.')
      expect(
        rankLicenses('const view = ' + input + ';', licenses, {
          includeDiffs: false,
        }).results,
      ).toHaveLength(0)
    },
  )

  it.each([
    ['PostgreSQL("License")', 'PostgreSQL'],
    ['MIT("No Attribution")', 'MIT-0'],
    ['Microsoft("Public License")', 'MS-PL'],
    ['Boost("Software License version 1.0")', 'BSL-1.0'],
  ])('preserves quoted official title forms: %s', (input, licenseId) => {
    expect(rankLicenses(input, licenses).results[0]).toMatchObject({
      licenseId,
      confidence: 'Likely',
    })
  })

  it.each(['"', "'", '`'])(
    'retains %s quoted restrictions around plain markup',
    (quote) => {
      const body = requiredLicenseText('MIT').replace(
        '<year> <copyright holders>',
        '2024 Jane Doe',
      )
      const restriction = quote + 'This project is proprietary.' + quote
      for (const input of [
        restriction + ';\n<pre>' + body + '</pre>',
        '<pre>' + body + '</pre>;\n' + restriction + ';',
      ]) {
        const response = rankLicenses(input, licenses, { includeDiffs: false })
        expect(response.results).toHaveLength(0)
        expect(response.message).toContain('restrictive')
      }
    },
  )

  it('preserves existing GNU candidates for a quoted plus-version alias', () => {
    const response = rankLicenses('/* Licensed under */ GPL("v2+")', licenses)
    expect(
      response.results.map(({ licenseId, confidence }) => ({
        licenseId,
        confidence,
      })),
    ).toEqual([
      { licenseId: 'GPL-2.0-or-later', confidence: 'Possible' },
      { licenseId: 'GPL-2.0-only', confidence: 'Possible' },
    ])
  })

  it('does not invent MIT-0 by masking a code call argument', () => {
    const input = '/* SPDX-License-Identifier: Apache-2.0 */ MIT("license");'
    const response = rankLicenses(input, licenses)
    expect(
      response.results.some((result) => result.licenseId === 'MIT-0'),
    ).toBe(false)
  })

  it('reports fully masked source input as unknown instead of empty', () => {
    const response = rankLicenses(
      '<>{`\nSPDX-License-Identifier: MIT\n`}</>',
      licenses,
    )
    expect(response.results).toHaveLength(0)
    expect(response.message).toMatch(/^Unknown:/)
    expect(rankLicenses(' \n\t', licenses).message).toBe(
      'Paste license text to identify it.',
    )
  })

  it.each(sourceDecrementConditions)(
    'rejects source comment denials after decrement conditions: %s',
    (condition) => {
      for (const newline of ['\n', '\r\n', '\r']) {
        const input = [
          '/* SPDX-License-Identifier: MIT */',
          `if (${condition})`,
          '/"/; /* This project is not licensed under MIT */',
          'const s = "";',
        ].join(newline)
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      }
    },
  )

  it.each(['\n', '\r\n', '\r'])(
    'keeps source literals out of lazy and worker diff inputs: %j',
    (newline) => {
      for (const header of [
        '/* MIT License */',
        '/*\n' + requiredLicenseText('MIT') + '\n*/',
      ]) {
        const input = [
          header + ' const s = `',
          'SOURCE_LITERAL_SENTINEL_9A41',
          '// SPDX-License-Identifier: Apache-2.0 // `;',
        ].join(newline)
        const reference = rankLicenses(header, licenses, {
          includeDiffs: false,
        })
        const expected = diffSegmentsForResult(
          header,
          reference.results[0],
          licenses,
        )
        if (!expected) throw new Error('Missing reference diff segments')
        for (const includeDiffs of [false, true]) {
          const response = rankLicenses(input, licenses, { includeDiffs })
          expect(response.results[0]).toMatchObject({ licenseId: 'MIT' })
          expect(
            diffSegmentsForResult(input, response.results[0], licenses),
          ).toEqual(expected)
          expect(diffForResult(input, response.results[0], licenses)).toBe(
            formatDiffSegments(expected),
          )
          if (response.results[0].diffSegments) {
            expect(response.results[0].diffSegments).toEqual(expected)
          }
          const restored = restoreWorkerResponseDiffInputs(
            JSON.parse(JSON.stringify(response)),
            JSON.parse(
              JSON.stringify(
                diffInputsForWorkerResponse(response.results, input),
              ),
            ),
          )
          expect(
            diffSegmentsForResult(input, restored.results[0], licenses),
          ).toEqual(expected)
        }
      }
    },
  )

  it.each([
    'const a = 1; f();',
    'const a = 1; f("x;y");',
    'const a = 1; f(g());',
    'const a = 1; f("hello world");',
    'const a = 1;;',
  ])(
    'does not rank quoted SPDX after same-line source statements: %s',
    (prefix) => {
      const literal =
        prefix + ' const value = `\nSPDX-License-Identifier: MIT\n`;'
      expect(
        rankLicenses(literal, licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
      const response = rankLicenses(
        '/* SPDX-License-Identifier: Apache-2.0 */ ' + literal,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(1)
      expect(response.results[0]).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Exact',
        flags: { needsManualReview: false },
      })
    },
  )

  it.each(['#', '--', '//'])(
    'rejects quoted restrictions in source comment shells: %s',
    (marker) => {
      for (const header of [
        '/* MIT License */',
        '/* SPDX-License-Identifier: MIT */',
      ]) {
        const input =
          header +
          ' obj.x = 1 ' +
          marker +
          ' "This project is not licensed under MIT"'
        expect(
          rankLicenses(input, licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      }
    },
  )

  it.each(['\n', '\r\n', '\r'])(
    'preserves source regex comments across line endings in ranking: %j',
    (newline) => {
      for (const marker of ['//', '#', '--']) {
        const prefix = [
          '/* SPDX-License-Identifier: MIT */',
          marker + ' note "',
        ]
        for (const restricted of [false, true]) {
          const comment = restricted
            ? 'This project is not licensed under MIT'
            : 'ordinary note'
          const input = [
            ...prefix,
            `if (ok) /"/; /* ${comment} */`,
            'const s = "";',
          ].join(newline)
          const response = rankLicenses(input, licenses, {
            includeDiffs: false,
          })
          if (restricted) {
            expect(response.results).toHaveLength(0)
          } else {
            expect(response.results).toHaveLength(1)
            expect(response.results[0]).toMatchObject({
              licenseId: 'MIT',
              confidence: 'Exact',
              flags: { needsManualReview: false },
            })
          }
        }
      }
    },
  )

  it.each([
    'function f() {}',
    'if (ok) {}',
    'class Example {}',
    'do {} while (ok);',
  ])('keeps quoted project restrictions after source blocks: %s', (code) => {
    for (const header of [
      '/* MIT License */',
      '/* SPDX-License-Identifier: MIT */',
    ]) {
      for (const tail of [
        'This project is not licensed under "MIT".',
        'This project is "proprietary".',
      ]) {
        expect(
          rankLicenses(`${header} ${code} ${tail}`, licenses, {
            includeDiffs: false,
          }).results,
        ).toHaveLength(0)
      }
    }
    const response = rankLicenses(
      `/* SPDX-License-Identifier: MIT */ ${code} The software is provided "AS IS".`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })

  it.each([
    'const { value } = { value: `\nSPDX-License-Identifier: MIT\n` };',
    'const value = { nested: {} }[`\nSPDX-License-Identifier: MIT\n`];',
    'const value = (() => ({}))().value || `\nSPDX-License-Identifier: MIT\n`;',
    'const value = (() => {})(); const text = `\nSPDX-License-Identifier: MIT\n`;',
  ])(
    'does not rank quoted SPDX after source expression braces: %s',
    (input) => {
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
      const response = rankLicenses(
        '/* SPDX-License-Identifier: Apache-2.0 */ ' + input,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(1)
      expect(response.results[0]).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Exact',
      })
    },
  )

  it.each([
    'const value = `\nSPDX-License-Identifier: MIT\n`;',
    'const value = `\n/* SPDX-License-Identifier: MIT */\n`;',
    'const value = `\n// SPDX-License-Identifier: MIT\n`;',
    'const value = `outer\n${`inner\nSPDX-License-Identifier: MIT\n`}\n`;',
    'const value =\n`\nSPDX-License-Identifier: MIT\n`;',
    'let value = r#"\nSPDX-License-Identifier: MIT\n"#;',
    'const char* value = R"tag(\nSPDX-License-Identifier: MIT\n)tag";',
  ])('does not rank SPDX declarations inside source literals: %s', (input) => {
    const response = rankLicenses(input, licenses, { includeDiffs: false })
    expect(response.results).toHaveLength(0)
    expect(response.spdxExpression).toBeUndefined()
    expect(classifyInput(input, knownIds)).toBe('unknown')
  })

  it.each(['\n', '\r\n', '\r'])(
    'keeps real SPDX rankings around multiline source literals: %j',
    (newline) => {
      const literal = [
        'const value = `',
        '// SPDX-License-Identifier: Apache-2.0',
        '`;',
      ].join(newline)
      const header = '/* SPDX-License-Identifier: MIT */'
      for (const input of [
        header + newline + literal,
        literal + newline + header,
      ]) {
        const response = rankLicenses(input, licenses, { includeDiffs: false })
        expect(response.results).toHaveLength(1)
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
        expect(response.spdxExpression).toBe('MIT')
      }
      expect(
        rankLicenses(
          literal +
            newline +
            header +
            newline +
            '// SPDX-License-Identifier: Apache-2.0',
          licenses,
          { includeDiffs: false },
        ).results,
      ).toHaveLength(0)
    },
  )

  it.each([' ', '\n', '\n \t\n', '\r\n\r\n', '\r\r'])(
    'keeps source string denials out of valid SPDX header bodies: %j',
    (separator) => {
      const input =
        '/* SPDX-License-Identifier: MIT */' +
        separator +
        'const text = "// This project is not licensed under MIT";'
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(response.results).toHaveLength(1)
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
        flags: { needsManualReview: false },
      })
      expect(response.spdxExpression).toBe('MIT')
      for (const tail of [
        '\n/* This project is not licensed under MIT */',
        '\n\nThis project is not licensed under MIT.',
      ]) {
        expect(
          rankLicenses(input + tail, licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      }
    },
  )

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
      const response = rankLicenses(`/* MIT License */ ${code}`, licenses, {
        includeDiffs: false,
      })
      expect(response.results).toHaveLength(0)
    },
  )

  it.each([
    'const x = `/* This project is not licensed under MIT */`;',
    'const x = `${ "/* This project is not licensed under MIT */" }`;',
    'const x = `\\${ /* This project is not licensed under MIT */ }`;',
    'const x = `${ `/* This project is not licensed under MIT */` }`;',
    'const x = `${ /* This project is licensed under MIT */ 1 }`;',
    'const x = `\n/* This project is not licensed under MIT */\n`;',
    'const x = `outer\n${`inner ${ "/* This project is not licensed under MIT */" }`}\n`;',
    'const x = `head\n// This project is not licensed under MIT\n${ 1 }\ntail`;',
    'const x =\n`\n/* This project is not licensed under MIT */\n`;',
  ])(
    'keeps benign template string contents from denying a license: %s',
    (code) => {
      const response = rankLicenses(`/* MIT License */ ${code}`, licenses, {
        includeDiffs: false,
      })
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
        flags: { needsManualReview: false },
      })
    },
  )

  it('keeps dense blank-line input responsive below 64 KiB', () => {
    const input = 'x\n' + '\n'.repeat(60_000) + 'x'
    expect(input.length).toBeLessThan(smallInputSizeLimit)
    const started = performance.now()
    const response = rankLicenses(input, licenses, { includeDiffs: false })
    expect(response.results).toHaveLength(0)
    expect(performance.now() - started).toBeLessThan(1_500)
  })

  it.each([
    'No commercial use.',
    'Commercial use is prohibited.',
    'For non-commercial use only.',
  ])('keeps usage restrictions after code headers: %s', (notice) => {
    for (const comment of [`// ${notice}`, `/* ${notice} */`]) {
      expectNoExactOrLikelyLicense(
        `/* MIT License */ const x = 1; ${comment}`,
        'MIT',
      )
    }
  })

  it.each([
    'Commercial use is permitted.',
    'No restrictions on commercial use.',
    'Ordinary application comment.',
  ])('keeps benign usage comments after code headers: %s', (notice) => {
    const response = rankLicenses(
      `/* MIT License */ const x = 1; // ${notice}`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
      flags: { needsManualReview: false },
    })
  })

  it('keeps nonrestrictive trailing comments after code headers', () => {
    const response = rankLicenses(
      '/* MIT License */ const x = 1; // This project is not proprietary.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.results).toHaveLength(1)
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it('does not promote unrelated repeated license prose', () => {
    const response = rankLicenses(
      'MIT License is widely used.\nMIT License is easy to understand.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('Unknown')
  })

  it('accepts repeated consistent named license headers', () => {
    const response = rankLicenses(
      'Released under MIT License\nReleased under MIT License',
      licenses,
      { includeDiffs: false },
    )

    expect(response.results).toHaveLength(1)
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it('does not promote repeated questions to a named license result', () => {
    const response = rankLicenses('MIT License?\nMIT License?', licenses, {
      includeDiffs: false,
    })

    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('Unknown')
  })

  it('does not promote repeated negated license headers', () => {
    const input = [
      'This project is not licensed under MIT.',
      'This project is not licensed under MIT.',
    ].join('\n')
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('Unknown')
  })

  it('caches repeated consistent named license headers', () => {
    const input = Array.from(
      { length: 5_000 },
      () => 'Released under GNU General Public License version 3 only',
    ).join('\n')
    const start = performance.now()
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.results[0]).toMatchObject({
      licenseId: 'GPL-3.0-only',
      confidence: 'Likely',
    })
    expect(performance.now() - start).toBeLessThan(1_500)
  })

  it('keeps repeated comment-heavy source responsive', () => {
    const unit = '/* note */ foo(); /* MIT */\n'
    const input = unit.repeat(Math.floor(100_000 / unit.length))
    const start = performance.now()

    rankLicenses(input, licenses, { includeDiffs: false })

    expect(performance.now() - start).toBeLessThan(1_500)
  })

  it('keeps a named header after a long prose prefix responsive', () => {
    const input =
      'ordinary prose '.repeat(20_000) +
      'This project is licensed under the MIT License.'
    const start = performance.now()
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.results[0]?.licenseId).toBe('MIT')
    expect(performance.now() - start).toBeLessThan(1_500)
  })

  it('keeps a long multiline license label responsive', () => {
    const input = asciiInputAtSize('License: MIT\n', 'ordinary note\n', 100_000)
    const start = performance.now()
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(input).toHaveLength(100_000)
    expect(response.results[0]?.licenseId).toBe('MIT')
    expect(performance.now() - start).toBeLessThan(3_000)
  })

  it('keeps repeated inline license labels responsive', () => {
    const input = 'License: MIT\n'.repeat(1_200)
    const start = performance.now()
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(input).toHaveLength(15_600)
    expect(input.length).toBeLessThan(smallInputSizeLimit)
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
    expect(performance.now() - start).toBeLessThan(1_500)
  }, 20_000)

  it.each([
    ['This project is not licensed under Apache-2.0.', true],
    ['This project is not licensed under MIT.', false],
    ['This project is not licensed under the MIT License.', false],
    ['This project is not licensed under Expat.', false],
    ['Distribution requires prior written consent.', false],
  ] as const)('shares mixed label suffix checks for %s', (tail, matches) => {
    const input = 'License: MIT\nLicense: MIT License\n'.repeat(600) + tail
    const start = performance.now()
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(input.length).toBeLessThan(smallInputSizeLimit)
    if (matches) {
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
    } else {
      expect(response.results).toHaveLength(0)
    }
    expect(performance.now() - start).toBeLessThan(1_500)
  })

  it.each([0, 600])(
    'keeps varied label aliases responsive with %i preceding negations',
    (prefixCount) => {
      const labels = [
        'BSD-2-Clause',
        'BSD-2-Clause License',
        'Simplified BSD',
        'Simplified BSD License',
        '2-Clause BSD',
        '2-Clause BSD License',
      ]
      const input =
        'This project is not licensed under Apache-2.0.\n'.repeat(prefixCount) +
        Array.from(
          { length: 1_200 },
          (_, index) => `License: ${labels[index % labels.length]}\n`,
        ).join('') +
        'This project is not licensed under MIT.'
      const start = performance.now()
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(input.length).toBeLessThan(smallInputSizeLimit)
      expect(response.results[0]).toMatchObject({
        licenseId: 'BSD-2-Clause',
        confidence: 'Likely',
      })
      expect(performance.now() - start).toBeLessThan(1_500)
    },
  )

  it('reuses alias negation checks for repeated labels in SPDX bodies', () => {
    const labels = [
      'BSD-2-Clause',
      'BSD-2-Clause License',
      'Simplified BSD',
      'Simplified BSD License',
      '2-Clause BSD',
      '2-Clause BSD License',
    ]
    const input =
      'SPDX-License-Identifier: BSD-2-Clause\n' +
      Array.from(
        { length: 1_200 },
        (_, index) => `License: ${labels[index % labels.length]}\n`,
      ).join('') +
      Array.from(
        { length: 600 },
        (_, index) =>
          `This project is not licensed under MIT. Note ${index}.\n`,
      ).join('')
    const start = performance.now()
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(input.length).toBeLessThan(smallInputSizeLimit)
    expect(response.results[0]).toMatchObject({
      licenseId: 'BSD-2-Clause',
      confidence: 'Exact',
    })
    expect(performance.now() - start).toBeLessThan(3_000)
  }, 20_000)

  it('keeps repeated standalone comment labels responsive', () => {
    const input = Array.from({ length: 800 }, () => '// License').join('\n')
    const start = performance.now()
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('Unknown')
    expect(performance.now() - start).toBeLessThan(1_500)
  })

  it(
    'keeps maximum-size descriptive standalone comment gaps responsive',
    { timeout: 15_000 },
    () => {
      const input = asciiInputAtSize(
        '// License\n',
        '// License notes\n',
        maxInputSize,
      )
      const start = performance.now()
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('Unknown')
      expect(performance.now() - start).toBeLessThan(12_000)
    },
  )

  it('finds values after repeated standalone comment labels', () => {
    const response = rankLicenses('// License\n// License\n// MIT', licenses, {
      includeDiffs: false,
    })

    expect(response.results[0]).toMatchObject({ licenseId: 'MIT' })
  })

  it('keeps a maximum-size single-line license-label suffix responsive', () => {
    const input = asciiInputAtSize(
      'License: MIT\n',
      'ordinary note ',
      maxInputSize,
    )
    const start = performance.now()
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(input).toHaveLength(maxInputSize)
    expect(response.results[0]?.licenseId).toBe('MIT')
    expect(performance.now() - start).toBeLessThan(8_000)
  })

  it('keeps a maximum-size SPDX semicolon comment responsive', () => {
    const input = asciiInputAtSize(
      'SPDX-License-Identifier: MIT; ',
      'ordinary note ',
      maxInputSize,
    )
    const start = performance.now()
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(input).toHaveLength(maxInputSize)
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
      scoreIsSynthetic: true,
    })
    expect(performance.now() - start).toBeLessThan(8_000)
  })

  it.each([
    '#AGPL-3.0-onlyfoo',
    '#AGPL-3.0-only_foo',
    '#AGPL-3.x',
    '#GPL-2.0.1',
    '#MIT.0',
    '#Apache-2.0.x',
    '#AGPL-3.0-only.foo',
  ])(
    'does not accept an AGPL false-prefix %s as an annotation',
    (annotation) => {
      const response = rankLicenses(
        `/* MIT License */ value.attr = 1 ${annotation}`,
        licenses,
        { includeDiffs: false },
      )

      expect(response.results).toHaveLength(1)
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
    },
  )

  it.each([
    '/* MIT License */ const x = 1; #ordinary-note',
    '/* MIT License */ const x = 1; #AGPL-3.0-onlyfoo',
  ])('drops irrelevant post-semicolon hash comments', (input) => {
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.results).toHaveLength(1)
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it.each([
    '/* MIT License */ x++ #GPL-3.0-only',
    '/* MIT License */ i-- #GPL-3.0-only',
  ])('keeps compact annotations after postfix updates', (input) => {
    const response = rankLicenses(input, licenses, { includeDiffs: false })

    expect(response.results, input).toHaveLength(0)
    expect(response.message, input).toContain('Unknown')
  })

  it('keeps permissive copyright notices before declared full bodies', () => {
    for (const notice of [
      'Copyright 2026 Example Corp' +
        String.fromCharCode(10) +
        'All rights reserved.',
      'Copyright 2026 Example Corp. All rights reserved.',
      'Copyright 2026 Example Advanced Research Software Engineering License ' +
        'Compliance Documentation Integration Platform International ' +
        'Distributed Systems Applied Tools Working Group Foundation. ' +
        'All rights reserved.',
      'Copyright 2026 ' +
        Array.from({ length: 40 }, (_, index) => 'holder' + index).join(' ') +
        String.fromCharCode(10) +
        'All rights reserved.',
      'Copyright 2026 Example Corp. Redistribution is not prohibited.',
      'Copyright 2026 Example Corp. Redistribution is not prohibited or forbidden.',
      'Copyright 2026 Bundled Vendor, redistribution is forbidden.',
    ]) {
      const response = rankLicenses(
        'License: BSD-3-Clause' +
          String.fromCharCode(10, 10) +
          notice +
          String.fromCharCode(10, 10) +
          (byId.get('BSD-3-Clause') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.message, notice).not.toContain('restrictive license text')
      expect(response.results[0], notice).toMatchObject({
        licenseId: 'BSD-3-Clause',
      })
      expect(response.results[0]?.confidence, notice).not.toBe('Unknown')
    }
  }, 10_000)

  it('still rejects project-owned all-rights-reserved labels before full bodies', () => {
    const response = rankLicenses(
      'License: MIT' +
        String.fromCharCode(10, 10) +
        'This project has all rights reserved.' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('conflicts')
  })

  it('rejects restrictive copyright notice prefixes before declared full bodies', () => {
    for (const [declaration, notice] of [
      [
        'License: BSD-3-Clause',
        'Copyright 2026 Example Corp. Do not distribute this software.',
      ],
      [
        'License: BSD-3-Clause',
        'Copyright 2026 This project All rights reserved.',
      ],
      [
        'License: BSD-3-Clause',
        'Copyright 2026 This project' +
          String.fromCharCode(10) +
          'All rights reserved.',
      ],
      [
        'License: BSD-3-Clause',
        'Copyright 2026 Example Corp distribution prohibited.',
      ],
      [
        'License: BSD-3-Clause',
        'Copyright 2026 Example Corp redistribution is forbidden.',
      ],
      [
        'License: BSD-3-Clause',
        'Copyright 2026 Example Corp copying is not allowed.',
      ],
      [
        'License: BSD-3-Clause',
        'Copyright 2026 Example Corp internal use only.',
      ],
      [
        'License: BSD-3-Clause',
        'Copyright 2026 Example Corp. Redistribution is not prohibited, ' +
          'but copying is not allowed.',
      ],
      [
        'License: BSD-3-Clause',
        'Copyright 2026 Example Corp. Redistribution to parties not ' +
          'expressly authorized is prohibited.',
      ],
      [
        'License: BSD-3-Clause',
        'Copyright 2026 Example Corp. Redistribution is prohibited but ' +
          'selling is not forbidden.',
      ],
      [
        'License: BSD-3-Clause',
        'Copyright 2026 Example Corp, all use prohibited.',
      ],
      [
        'License: BSD-3-Clause',
        'Copyright 2026 Example Corp, not for redistribution.',
      ],
      [
        'SPDX-License-Identifier: BSD-3-Clause',
        'Copyright 2026 Example Corp' +
          String.fromCharCode(10) +
          'No permission is granted to use this software.',
      ],
      [
        '',
        'Copyright 2026 Example Corp' +
          String.fromCharCode(10) +
          'Not for redistribution.',
      ],
      [
        'License: BSD-3-Clause',
        'Copyright 2026 Example Corp' +
          String.fromCharCode(10) +
          'Redistribution is not permitted.',
      ],
      [
        'SPDX-License-Identifier: BSD-3-Clause',
        'Copyright 2026 Example Corp' +
          String.fromCharCode(10) +
          'This project is closed source.',
      ],
      [
        'License: BSD-3-Clause',
        'Copyright 2026 Example Corp' +
          String.fromCharCode(10) +
          'Use prohibited.' +
          String.fromCharCode(10) +
          'All rights reserved.',
      ],
    ]) {
      const response = rankLicenses(
        declaration +
          String.fromCharCode(10, 10) +
          notice +
          String.fromCharCode(10, 10) +
          (byId.get('BSD-3-Clause') || ''),
        licenses,
        { includeDiffs: false },
      )

      const label = `${declaration} ${notice}`
      expect(response.inputType, label).toBe('mixed-license-text')
      expect(response.results, label).toHaveLength(0)
      expect(response.message, label).toContain('conflicts')
    }
  })

  it('rejects restrictive prefixes before full bodies with malformed license labels', () => {
    for (const label of ['License: garbage', 'License garbage']) {
      const response = rankLicenses(
        label +
          String.fromCharCode(10, 10) +
          'This project is proprietary.' +
          String.fromCharCode(10, 10) +
          (byId.get('MIT') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, label).toBe('mixed-license-text')
      expect(response.results, label).toHaveLength(0)
      expect(response.message, label).toContain('conflicts')
    }
  })

  it('rejects restrictive prefixes after scoped-away license labels', () => {
    for (const label of [
      'Dependency: React' + String.fromCharCode(10) + 'License: MIT',
      'Third-party notices' + String.fromCharCode(10) + 'License: MIT',
    ]) {
      const response = rankLicenses(
        label +
          String.fromCharCode(10, 10) +
          'This project is proprietary.' +
          String.fromCharCode(10, 10) +
          (byId.get('MIT') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, label).toBe('mixed-license-text')
      expect(response.results, label).toHaveLength(0)
      expect(response.message, label).toContain('conflicts')
    }
  })

  it('uses current labels after scoped-away labels for full-body conflicts', () => {
    const response = rankLicenses(
      'Dependency: React' +
        String.fromCharCode(10) +
        'License: MIT' +
        String.fromCharCode(10, 10) +
        'Project license' +
        String.fromCharCode(10) +
        'Apache-2.0' +
        String.fromCharCode(10, 10) +
        (byId.get('BSD-2-Clause') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('conflicts')
  })

  it('rejects restrictive custom SPDX prefixes before supported full bodies', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: LicenseRef-Proprietary' +
        String.fromCharCode(10, 10) +
        'This project is proprietary.' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('conflicts')
  })

  it('rejects restrictive custom SPDX prefixes without supported full bodies', () => {
    const response = rankLicenses(
      'SPDX-License-Identifier: LicenseRef-Proprietary' +
        String.fromCharCode(10, 10) +
        'This project is proprietary.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('conflicts')
  })

  it('rejects restrictive declared SPDX prefixes before supported full bodies', () => {
    for (const [licenseId, text] of [
      ['Apache-2.0', byId.get('Apache-2.0') || ''],
      ['GPL-2.0-only', byId.get('GPL-2.0-only') || ''],
    ]) {
      const response = rankLicenses(
        `SPDX-License-Identifier: ${licenseId}` +
          String.fromCharCode(10, 10) +
          'This project is proprietary.' +
          String.fromCharCode(10, 10) +
          text,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, licenseId).toBe('mixed-license-text')
      expect(response.results, licenseId).toHaveLength(0)
      expect(response.message, licenseId).toContain('conflicts')
    }
  })

  it('flags conflicting label and ambiguous GNU full-body licenses', () => {
    const response = rankLicenses(
      'License: MIT' +
        String.fromCharCode(10, 10) +
        (byId.get('GPL-2.0-only') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('conflicts')
  })

  it('does not flag extra full bodies when the label body is also present', () => {
    const response = rankLicenses(
      'License: MIT' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || '') +
        String.fromCharCode(10, 10) +
        (byId.get('BSD-2-Clause') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
    expect(response.message).toContain('explicit header wording')
  })

  it('keeps a matching label and complete body as an exact full-text match', () => {
    const response = rankLicenses(
      'License: MIT' + String.fromCharCode(10, 10) + (byId.get('MIT') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('full-license-text')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })

  it.each(licenses.map((entry) => entry.licenseId))(
    'keeps the canonical %s body following its license label',
    (licenseId) => {
      const response = rankLicenses(
        `License: ${licenseId}\n\n${requiredLicenseText(licenseId)}`,
        licenses,
        { includeDiffs: false },
      )

      expect(response.message).not.toContain('conflicts')
      expect(response.results[0]).toMatchObject({
        licenseId,
        confidence: 'Exact',
        scoreIsSynthetic: false,
        score: { precision: 1, recall: 1, f1: 1 },
        flags: { needsManualReview: false },
      })
    },
  )

  it.each([
    ['reflowed', (body: string) => body.replace(/\s+/g, ' ')],
    ['commented', (body: string) => body.replace(/^/gm, '// ')],
    ['CRLF', (body: string) => body.replace(/\n/g, '\r\n')],
  ] as const)(
    'keeps a %s canonical body after its label',
    (_name, transform) => {
      const response = rankLicenses(
        `License: Apache-2.0\n\n${transform(requiredLicenseText('Apache-2.0'))}`,
        licenses,
        { includeDiffs: false },
      )

      expect(response.message).not.toContain('conflicts')
      expect(response.results[0]).toMatchObject({
        licenseId: 'Apache-2.0',
        scoreIsSynthetic: false,
        score: { f1: 1 },
      })
    },
  )

  it.each(['before', 'after', 'same-line'])(
    'checks an external restriction %s a labeled canonical body',
    (position) => {
      const body = requiredLicenseText('Apache-2.0')
      const restriction = 'Distribution requires prior written consent.'
      const content =
        position === 'before'
          ? `${restriction}\n\n${body}`
          : `${body.trimEnd()}${position === 'same-line' ? ' ' : '\n\n'}${restriction}`
      const response = rankLicenses(
        `License: Apache-2.0\n\n${content}`,
        licenses,
        {
          includeDiffs: false,
        },
      )

      expect(response.message).toContain('restrictive license text')
      expect(response.results).toHaveLength(0)
    },
  )

  describe('copyright template masking', () => {
    const affectedIds = [
      'Apache-2.0',
      'GPL-3.0-only',
      'GPL-3.0-or-later',
      'LGPL-3.0-only',
      'LGPL-3.0-or-later',
    ]

    function filledBody(licenseId: string, owner = 'Example Corporation') {
      return requiredLicenseText(licenseId)
        .replaceAll('[yyyy]', '2026')
        .replaceAll('[name of copyright owner]', owner)
        .replaceAll('<year>', '2026')
        .replaceAll('<name of author>', owner)
    }

    const formats = [
      ['original', (body: string) => body],
      ['reflowed', (body: string) => body.replace(/\s+/g, ' ')],
      ['commented', (body: string) => body.replace(/^/gm, '// ')],
      [
        'block-commented',
        (body: string) => `/*\n${body.replace(/^/gm, ' * ')}\n */`,
      ],
      ['CRLF', (body: string) => body.replace(/\n/g, '\r\n')],
    ] as const

    it.each(
      affectedIds.flatMap((id) =>
        formats.map(([name, format]) => ({ id, name, format })),
      ),
    )(
      'keeps the filled $name $id body without synthetic scores',
      ({ id, format }) => {
        const body = format(filledBody(id))
        const response = rankLicenses(`License: ${id}\n\n${body}`, licenses, {
          includeDiffs: false,
        })

        expect(response.message).not.toContain('restrictive')
        expect(response.message).not.toContain('conflicts')
        expect(response.results[0]).toMatchObject({
          licenseId: id,
          scoreIsSynthetic: false,
          score: scoreText(body, requiredLicenseText(id)),
        })
      },
    )

    it.each(affectedIds)(
      'keeps original placeholders and year-only filling in %s',
      (id) => {
        for (const body of [
          requiredLicenseText(id),
          requiredLicenseText(id)
            .replaceAll('[yyyy]', '2026')
            .replaceAll('<year>', '2026'),
        ]) {
          const response = rankLicenses(`License: ${id}\n\n${body}`, licenses, {
            includeDiffs: false,
          })
          expect(response.message).not.toContain('restrictive')
          expect(response.results[0]).toMatchObject({
            licenseId: id,
            scoreIsSynthetic: false,
          })
        }
      },
    )

    it.each(
      ['LGPL-3.0-only', 'LGPL-3.0-or-later'].flatMap((id) =>
        ['before', 'after', 'same-line'].map((position) => ({ id, position })),
      ),
    )(
      'keeps a real restriction $position a reflowed filled $id body',
      ({ id, position }) => {
        const body = filledBody(id).replace(/\s+/g, ' ')
        const restriction =
          'Redistribution is prohibited, but the bundled dependency is not licensed under MIT.'
        const content =
          position === 'before'
            ? `${restriction}\n\n${body}`
            : `${body.trimEnd()}${position === 'same-line' ? ' ' : '\n\n'}${restriction}`
        const response = rankLicenses(
          `License: ${id}\n\n${content}`,
          licenses,
          {
            includeDiffs: false,
          },
        )
        expect(response.results).toHaveLength(0)
      },
    )

    it.each([
      ['redistribution', 'Example Corporation No redistribution'],
      ['internal use', 'Example Corporation internal use only'],
      [
        'additional license',
        'Example Corporation Commercial use requires a separate license',
      ],
      [
        'written consent',
        'Example Corporation Distribution requires prior written consent',
      ],
      [
        'long redistribution',
        `${'ExampleCorporation '.repeat(70)}No redistribution`,
      ],
      [
        'long internal use',
        `${'ExampleCorporation '.repeat(70)}internal use only`,
      ],
      [
        'long written consent',
        `${'ExampleCorporation '.repeat(70)}Distribution requires prior written consent`,
      ],
      ['excessive words', `${'a '.repeat(130)}No redistribution`],
      ['long benign owner', 'ExampleCorporation '.repeat(70)],
    ])('does not mask an unchecked owner field: %s', (_name, owner) => {
      for (const id of ['Apache-2.0', 'GPL-3.0-only']) {
        for (const body of [
          filledBody(id, owner),
          filledBody(id, owner).replace(/\s+/g, ' '),
        ]) {
          const response = rankLicenses(`License: ${id}\n\n${body}`, licenses, {
            includeDiffs: false,
          })
          expect(response.results, id).toHaveLength(0)
          expect(response.message, id).toContain('restrictive license text')
        }
      }
    })

    it.each([
      'No redistribution',
      'internal use only',
      'Distribution requires prior written consent',
      'Commercial use requires a separate license',
    ])('does not mask an injected year field: %s', (restriction) => {
      const body = requiredLicenseText('Apache-2.0')
        .replace('[yyyy]', `2026 ${restriction}`)
        .replace('[name of copyright owner]', 'Example Corporation')
        .replace(/\s+/g, ' ')
      const response = rankLicenses(
        `License: Apache-2.0\n\n${body}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('restrictive license text')
    })

    it.each(
      ['owner', 'year'].flatMap((field) =>
        ['same-line', 'newline', 'reflowed'].flatMap((format) =>
          [
            'This project is not licensed under Apache-2.0',
            'This project is licensed under MIT',
            'This project is licensed under Apache-2.0',
            'Not licensed under Apache-2.0',
            'Licensed under MIT',
          ].map((statement) => ({ field, format, statement })),
        ),
      ),
    )(
      'keeps a $format licensing statement in the $field field visible: $statement',
      ({ field, format, statement }) => {
        const separator = format === 'newline' ? '\n' : ' '
        const injected = statement.replaceAll(' ', separator)
        const owner =
          field === 'owner'
            ? `Example Corporation${separator}${injected}`
            : 'Example Corporation'
        let body = requiredLicenseText('Apache-2.0')
          .replace(
            '[yyyy]',
            field === 'year' ? `2026${separator}${injected}` : '2026',
          )
          .replace('[name of copyright owner]', owner)
        if (format === 'reflowed') body = body.replace(/\s+/g, ' ')
        const response = rankLicenses(
          `License: Apache-2.0\n\n${body}`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
        expect(response.message).toContain('conflicts')
      },
    )

    it.each(['owner', 'year'])(
      'keeps a contrary grant in the %s field visible with a filtered corpus',
      (field) => {
        const statement = 'This project is licensed under MIT'
        const body = requiredLicenseText('Apache-2.0')
          .replace('[yyyy]', field === 'year' ? `2026 ${statement}` : '2026')
          .replace(
            '[name of copyright owner]',
            field === 'owner'
              ? `Example Corporation ${statement}`
              : 'Example Corporation',
          )
        const response = rankLicenses(
          `License: Apache-2.0\n\n${body}`,
          licenses.filter((entry) => entry.licenseId === 'Apache-2.0'),
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
        expect(response.message).toContain('conflicts')
      },
    )

    it.each([
      'PermissionLabs',
      'License Research Group',
      'MIT Research Laboratory',
    ])(
      'keeps a legitimate owner name without licensing statements: %s',
      (owner) => {
        const body = filledBody('Apache-2.0', owner)
        const response = rankLicenses(
          `License: Apache-2.0\n\n${body}`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results[0]).toMatchObject({
          licenseId: 'Apache-2.0',
          confidence: 'Exact',
          scoreIsSynthetic: false,
          score: scoreText(body, requiredLicenseText('Apache-2.0')),
          flags: { needsManualReview: false },
        })
      },
    )

    it.each(['before', 'after', 'same-line'])(
      'retains a restriction %s the filled body',
      (position) => {
        const body = filledBody('Apache-2.0')
        const restriction = 'Distribution requires prior written consent.'
        const content =
          position === 'before'
            ? `${restriction}\n\n${body}`
            : `${body.trimEnd()}${position === 'same-line' ? ' ' : '\n\n'}${restriction}`
        const response = rankLicenses(
          `License: Apache-2.0\n\n${content}`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
        expect(response.message).toContain('restrictive license text')
      },
    )

    it.each([
      '<program>',
      "<one line to give the program's name and a brief idea of what it does.>",
      '<https://www.gnu.org/philosophy/why-not-lgpl.html>',
    ])('keeps noncopyright angle text fixed: %s', (fixed) => {
      const body = filledBody('GPL-3.0-only')
      expect(body).toContain(fixed)
      const response = rankLicenses(
        `License: GPL-3.0-only\n\n${body.replace(fixed, 'Example Corporation')}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('restrictive license text')
    })

    it('keeps the filled owner visible in the raw diff', () => {
      const response = rankLicenses(
        `License: Apache-2.0\n\n${filledBody('Apache-2.0')}`,
        licenses,
      )
      expect(response.results[0]?.diff).toContain('example corporation')
      expect(response.results[0]?.score.f1).toBeLessThan(1)
    })

    it.each([
      [
        'fixed term',
        (body: string) =>
          body.replace('perpetual, worldwide', 'temporary, worldwide'),
      ],
      [
        'truncated suffix',
        (body: string) =>
          body.slice(0, body.lastIndexOf('limitations under the License')),
      ],
      [
        'URL',
        (body: string) =>
          body.replace(
            'www.apache.org/licenses/LICENSE-2.0',
            'example.com/restricted-license',
          ),
      ],
    ] as const)(
      'does not mask a filled body with a changed %s',
      (_name, change) => {
        const response = rankLicenses(
          `License: Apache-2.0\n\n${change(filledBody('Apache-2.0'))}`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
        expect(response.message).toContain('restrictive license text')
      },
    )

    it('preserves the opaque boundary between external copyright and rights notices', () => {
      const response = rankLicenses(
        `License: Apache-2.0\nCopyright 2026 Example\n\n${filledBody('Apache-2.0')}\n\nAll rights reserved.`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('restrictive license text')
    })
  })

  it('keeps identical restriction wording distinct inside and outside a body', () => {
    const response = rankLicenses(
      `License: BSD-3-Clause\n\n${requiredLicenseText('BSD-3-Clause')}\n\nAll rights reserved.`,
      licenses,
      { includeDiffs: false },
    )

    expect(response.message).toContain('restrictive license text')
    expect(response.results).toHaveLength(0)
  })

  it('keeps a canonical body between separate copyright and rights notices', () => {
    const response = rankLicenses(
      `License: Apache-2.0\nCopyright 2026 Example\n\n${requiredLicenseText('Apache-2.0')}\n\nAll rights reserved.`,
      licenses,
      { includeDiffs: false },
    )

    expect(response.message).toContain('restrictive license text')
    expect(response.results).toHaveLength(0)
  })

  it('keeps external scope boundaries around a labeled third-party body', () => {
    const input =
      'License: MIT\n\nThird-party notices:\n\n' +
      requiredLicenseText('Apache-2.0') +
      '\n\nDistribution requires prior written consent.'
    const thirdParty = rankLicenses(input, licenses, { includeDiffs: false })
    expect(thirdParty.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })

    const project = rankLicenses(
      input +
        '\n\nProject license:\nDistribution requires prior written consent.',
      licenses,
      { includeDiffs: false },
    )
    expect(project.results).toHaveLength(0)
    expect(project.message).toContain('restrictive license text')
  })

  it('does not treat an identical SPDX variant as a competing body', () => {
    for (const [licenseId, counterpartId] of [
      ['AGPL-3.0-only', 'AGPL-3.0-or-later'],
      ['AGPL-3.0-or-later', 'AGPL-3.0-only'],
    ] as const) {
      const body = byId.get(licenseId) || ''
      expect(body, licenseId).toBe(byId.get(counterpartId))

      const response = rankLicenses(
        `License: ${licenseId}` + String.fromCharCode(10, 10) + body,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, licenseId).toBe('full-license-text')
      expect(response.results[0], licenseId).toMatchObject({
        licenseId,
        scoreIsSynthetic: false,
      })
      expect(response.results[0]?.score.f1, licenseId).toBe(1)
    }
  })

  it('does not treat a similar version as competing with an exact body', () => {
    const licenseId = 'CDDL-1.1'
    const response = rankLicenses(
      `License: ${licenseId}` +
        String.fromCharCode(10, 10) +
        (byId.get(licenseId) || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('full-license-text')
    expect(response.results[0]).toMatchObject({
      licenseId,
      confidence: 'Exact',
      scoreIsSynthetic: false,
    })
    expect(response.results[0]?.score.f1).toBe(1)
  })

  it('does not treat a similar version as a second modified body', () => {
    const licenseId = 'CDDL-1.1'
    const body =
      (byId.get(licenseId) || '') +
      String.fromCharCode(10, 10) +
      'Project documentation follows in a separate file.'
    const response = rankLicenses(
      `License: ${licenseId}` + String.fromCharCode(10, 10) + body,
      licenses,
      { includeDiffs: false },
    )

    expect(response.results[0]).toMatchObject({
      licenseId,
      scoreIsSynthetic: false,
    })
    expect(response.inputType).not.toBe('license-header')
  })

  it('keeps real scores for a matching label with a modified body', () => {
    const body = (byId.get('MIT') || '').replaceAll('Software', 'Program')
    const response = rankLicenses(
      'License: MIT' + String.fromCharCode(10, 10) + body,
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('full-license-text')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      scoreIsSynthetic: false,
    })
    expect(response.results[0]?.score.f1).toBeLessThan(1)
    expect(diffForResult(body, response.results[0], licenses)).toBeTruthy()
  })

  it('keeps real scores for a matching label with a partial body', () => {
    const text = byId.get('MIT') || ''
    const body = text.slice(0, Math.floor(text.length * 0.8))
    const response = rankLicenses(
      'License: MIT' + String.fromCharCode(10, 10) + body,
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('full-license-text')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      scoreIsSynthetic: false,
    })
    expect(response.results[0]?.score.f1).toBeLessThan(1)
  })

  it('keeps strong modified full bodies ahead of conflicting labels', () => {
    for (const [licenseId, body, labelId] of [
      [
        'BSD-3-Clause',
        (byId.get('BSD-3-Clause') || '').replace('Neither', 'Not'),
        'MIT',
      ],
      [
        'ISC',
        (byId.get('ISC') || '').replace('THE SOFTWARE', 'THE PROGRAM'),
        'MIT',
      ],
      [
        'MIT',
        (byId.get('MIT') || '').replaceAll('Software', 'Program'),
        'Apache-2.0',
      ],
    ] as const) {
      const response = rankLicenses(
        body + String.fromCharCode(10, 10) + `License: ${labelId}`,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, licenseId).toBe('mixed-license-text')
      expect(response.results[0], licenseId).toMatchObject({
        licenseId,
        scoreIsSynthetic: false,
        inputType: 'mixed-license-text',
      })
      expect(response.message, licenseId).toContain('conflicts')
    }
  })

  it('keeps explicit labels ahead of unmatched partial body text', () => {
    const text = byId.get('BSD-2-Clause') || ''
    const body = text.slice(0, Math.floor(text.length * 0.6))
    const score = scoreText(body, text)

    expect(score.precision).toBeGreaterThanOrEqual(0.82)
    expect(score.f1).toBeGreaterThanOrEqual(0.55)
    expect(score.recall).toBeLessThan(0.82)

    const response = rankLicenses(
      'License: MIT' + String.fromCharCode(10, 10) + body,
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
    expect(response.message).toContain('explicit header wording')
  })

  it('keeps high-coverage foreign bodies ahead of conflicting labels', () => {
    const text = requiredLicenseText('BSD-2-Clause')
    let body = text.slice(0, Math.floor(text.length * 0.88))
    let score = scoreText(body, text)
    for (let index = 0; score.precision > 0.88 && index < 100; index += 1) {
      body +=
        ' noise' +
        index +
        'alpha noise' +
        index +
        'beta noise' +
        index +
        'gamma'
      score = scoreText(body, text)
    }

    expect(score.precision).toBeGreaterThanOrEqual(0.82)
    expect(score.recall).toBeGreaterThanOrEqual(0.82)
    expect(score.recall).toBeLessThan(0.98)
    expect(score.f1).toBeLessThan(0.9)

    const response = rankLicenses(
      'License: MIT' + String.fromCharCode(10, 10) + body,
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results[0]).toMatchObject({
      licenseId: 'BSD-2-Clause',
      inputType: 'mixed-license-text',
    })
    expect(response.message).toContain('conflicts')
  })

  it('rejects restrictive tails after matching label bodies', () => {
    for (const tail of [
      'You may not use this software for commercial purposes.',
      'Commons Clause',
      'The Commons Clause applies.',
    ]) {
      const response = rankLicenses(
        'License: MIT' +
          String.fromCharCode(10, 10) +
          (byId.get('MIT') || '') +
          String.fromCharCode(10, 10) +
          tail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, tail).toBe('mixed-license-text')
      expect(response.results, tail).toHaveLength(0)
      expect(response.message, tail).toMatch(/conflict|restrictive/)
    }
  })

  it('keeps real scores for a matching full body with benign trailing prose', () => {
    const body =
      (byId.get('MIT') || '') +
      String.fromCharCode(10, 10) +
      'Project documentation follows in a separate file.'
    const response = rankLicenses(
      'License: MIT' + String.fromCharCode(10, 10) + body,
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      scoreIsSynthetic: false,
    })
    expect(response.results[0]?.score.precision).toBeLessThan(1)
  })

  it('recognizes matching full bodies classified as unknown', () => {
    const response = rankLicenses(
      'License: MPL-1.0' +
        String.fromCharCode(10, 10) +
        (byId.get('MPL-1.0') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('full-license-text')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MPL-1.0',
      confidence: 'Exact',
      scoreIsSynthetic: false,
    })
  })

  it('promotes a matching partial unknown body to mixed text', () => {
    const text = byId.get('MPL-1.0') || ''
    const body = text.slice(0, Math.floor(text.length * 0.55))
    const response = rankLicenses(
      'License: MPL-1.0' + String.fromCharCode(10, 10) + body,
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MPL-1.0',
      scoreIsSynthetic: false,
    })
    expect(diffForResult(body, response.results[0], licenses)).toBeTruthy()
  })

  it('keeps unknown matching bodies ahead of competing full texts', () => {
    const mplText = byId.get('MPL-1.0') || ''
    const body =
      mplText.slice(0, Math.floor(mplText.length * 0.6)) +
      String.fromCharCode(10, 10) +
      (byId.get('Unlicense') || '')
    const response = rankLicenses(
      'License: MPL-1.0' + String.fromCharCode(10, 10) + body,
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MPL-1.0',
      confidence: 'Likely',
    })
    expect(response.message).toContain('explicit header wording')
  })

  it('keeps label matches ahead of third-party full-body notices', () => {
    const response = rankLicenses(
      'License: MIT' +
        String.fromCharCode(10, 10) +
        'Third-party notices' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it('keeps label matches ahead of third-party labeled full-body notices', () => {
    const response = rankLicenses(
      'License: MIT' +
        String.fromCharCode(10, 10) +
        'Third-party notices' +
        String.fromCharCode(10, 10) +
        'License: Apache-2.0' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it('keeps label matches with project bodies ahead of third-party full-body notices', () => {
    const response = rankLicenses(
      'License: MIT' +
        String.fromCharCode(10, 10) +
        (byId.get('MIT') || '') +
        String.fromCharCode(10, 10) +
        'Third-party notices' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || ''),
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('license-header')
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it(
    'detects later project full-body conflicts after third-party label notices',
    { timeout: 30_000 },
    () => {
      const response = rankLicenses(
        'License: MIT' +
          String.fromCharCode(10, 10) +
          'Third-party notices' +
          String.fromCharCode(10, 10) +
          (byId.get('Apache-2.0') || '') +
          String.fromCharCode(10, 10) +
          'Project license' +
          String.fromCharCode(10, 10) +
          (byId.get('BSD-2-Clause') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType).toBe('mixed-license-text')
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('conflicts')
    },
  )

  it(
    'detects project full-body conflicts after third-party label notices with prose boundaries',
    { timeout: 30_000 },
    () => {
      const response = rankLicenses(
        'License: MIT' +
          String.fromCharCode(10, 10) +
          'Third-party notices' +
          String.fromCharCode(10, 10) +
          (byId.get('Apache-2.0') || '') +
          String.fromCharCode(10, 10) +
          'The project itself is licensed under BSD-2-Clause.' +
          String.fromCharCode(10, 10) +
          (byId.get('BSD-2-Clause') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType).toBe('mixed-license-text')
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('conflicts')
    },
  )

  it(
    'keeps label matches when third-party notices negate the declared license',
    { timeout: 30_000 },
    () => {
      for (const body of [
        'Third-party notices' +
          String.fromCharCode(10, 10) +
          'This bundled library is not licensed under MIT.' +
          String.fromCharCode(10, 10) +
          (byId.get('Apache-2.0') || ''),
        'Third-party notices' +
          String.fromCharCode(10, 10) +
          (byId.get('Apache-2.0') || '') +
          String.fromCharCode(10, 10) +
          'This bundled library is not licensed under MIT.',
      ]) {
        const response = rankLicenses(
          'License: MIT' + String.fromCharCode(10, 10) + body,
          licenses,
          { includeDiffs: false },
        )

        expect(response.inputType, body).toBe('license-header')
        expect(response.results[0], body).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Likely',
        })
      }
    },
  )

  it(
    'keeps label matches ahead of bare third-party restrictions before full-body notices',
    { timeout: 30_000 },
    () => {
      for (const restriction of [
        'All rights reserved.',
        'Confidential.',
        'License:' + String.fromCharCode(10) + 'Commercial license only',
      ]) {
        const response = rankLicenses(
          'License: MIT' +
            String.fromCharCode(10, 10) +
            'Third-party notices' +
            String.fromCharCode(10, 10) +
            restriction +
            String.fromCharCode(10, 10) +
            (byId.get('Apache-2.0') || ''),
          licenses,
          { includeDiffs: false },
        )

        expect(response.inputType, restriction).toBe('license-header')
        expect(response.results[0], restriction).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Likely',
        })
      }
    },
  )

  it(
    'keeps label matches ahead of bare third-party restrictions after full-body notices',
    { timeout: 30_000 },
    () => {
      for (const restriction of ['All rights reserved.', 'Confidential.']) {
        const response = rankLicenses(
          'License: MIT' +
            String.fromCharCode(10, 10) +
            'Third-party notices' +
            String.fromCharCode(10, 10) +
            (byId.get('Apache-2.0') || '') +
            String.fromCharCode(10, 10) +
            restriction,
          licenses,
          { includeDiffs: false },
        )

        expect(response.inputType, restriction).toBe('license-header')
        expect(response.results[0], restriction).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Likely',
        })
      }
    },
  )

  it(
    'keeps label matches ahead of bare restrictions after filled third-party full-body notices',
    { timeout: 30_000 },
    () => {
      const bsd2 = (byId.get('BSD-2-Clause') || '').replace(
        '<year> <owner>',
        '2026 Example Corp',
      )
      for (const restriction of ['All rights reserved.', 'Confidential.']) {
        const response = rankLicenses(
          'License: MIT' +
            String.fromCharCode(10, 10) +
            'Third-party notices' +
            String.fromCharCode(10, 10) +
            bsd2 +
            String.fromCharCode(10, 10) +
            restriction,
          licenses,
          { includeDiffs: false },
        )

        expect(response.inputType, restriction).toBe('license-header')
        expect(response.results[0], restriction).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Likely',
        })
      }
    },
  )

  it(
    'does not use scoped-away labels before third-party full-body notices',
    { timeout: 30_000 },
    () => {
      for (const label of [
        'Dependency: React' + String.fromCharCode(10) + 'License: MIT',
        'License: MIT' + String.fromCharCode(10) + 'For documentation only',
      ]) {
        const response = rankLicenses(
          label +
            String.fromCharCode(10, 10) +
            'Third-party notices' +
            String.fromCharCode(10, 10) +
            (byId.get('Apache-2.0') || ''),
          licenses,
          { includeDiffs: false },
        )

        expect(
          response.results.some(
            (result) =>
              result.licenseId === 'MIT' &&
              (result.confidence === 'Exact' || result.confidence === 'Likely'),
          ),
          label,
        ).toBe(false)
        expect(
          response.results.some(
            (result) =>
              result.licenseId === 'Apache-2.0' &&
              (result.confidence === 'Exact' || result.confidence === 'Likely'),
          ),
          label,
        ).toBe(false)
        expect(response.inputType, label).toBe('mixed-license-text')
        expect(response.message, label).toBe(
          'License label applies outside the detected third-party text.',
        )
      }
    },
  )

  it(
    'handles capitalized third-party label contexts like lowercase ones',
    { timeout: 30_000 },
    () => {
      const body = String.fromCharCode(10, 10) + (byId.get('Apache-2.0') || '')
      const lowerResponse = rankLicenses(
        'dependency metadata' + String.fromCharCode(10) + 'License: MIT' + body,
        licenses,
        { includeDiffs: false },
      )
      expect(lowerResponse.inputType).toBe('full-license-text')
      expect(lowerResponse.results[0]).toMatchObject({
        licenseId: 'Apache-2.0',
        confidence: 'Exact',
      })
      expect(
        lowerResponse.results.some(
          (result) =>
            result.licenseId === 'MIT' &&
            (result.confidence === 'Exact' || result.confidence === 'Likely'),
        ),
      ).toBe(false)
      for (const heading of [
        'Dependency Metadata',
        'Dependency Metadata:',
        'Dependency Metadata：',
      ]) {
        const capitalizedResponse = rankLicenses(
          heading + String.fromCharCode(10) + 'License: MIT' + body,
          licenses,
          { includeDiffs: false },
        )

        expect(capitalizedResponse.inputType, heading).toBe(
          lowerResponse.inputType,
        )
        expect(capitalizedResponse.message, heading).toBe(lowerResponse.message)
        expect(
          capitalizedResponse.results.map((result) => result.licenseId),
          heading,
        ).toEqual(lowerResponse.results.map((result) => result.licenseId))
      }

      for (const heading of [
        'Dependency: React',
        'dependency: react',
        'Dependency：React',
        'dependency：react',
      ]) {
        const keyValueResponse = rankLicenses(
          heading + String.fromCharCode(10) + 'License: MIT' + body,
          licenses,
          { includeDiffs: false },
        )
        expect(keyValueResponse.inputType, heading).toBe('mixed-license-text')
        expect(keyValueResponse.message, heading).toBe(
          'License label applies outside the detected third-party text.',
        )
        expect(keyValueResponse.results, heading).toEqual([])
      }
    },
  )

  it('does not treat third-party notice bodies as project licenses', () => {
    for (const prefix of [
      'This project includes third-party notices.',
      'Third-party license:',
      'Third-party notice:',
    ]) {
      const response = rankLicenses(
        prefix +
          String.fromCharCode(10, 10) +
          'MIT License' +
          String.fromCharCode(10, 10) +
          (byId.get('MIT') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(
        response.results.some(
          (result) =>
            result.licenseId === 'MIT' &&
            (result.confidence === 'Exact' || result.confidence === 'Likely'),
        ),
        prefix,
      ).toBe(false)
    }
  })

  it(
    'uses later project full-body text after scoped-away labels and third-party notices',
    { timeout: 30_000 },
    () => {
      const response = rankLicenses(
        'Dependency: React' +
          String.fromCharCode(10) +
          'License: MIT' +
          String.fromCharCode(10, 10) +
          'Third-party notices' +
          String.fromCharCode(10, 10) +
          (byId.get('Apache-2.0') || '') +
          String.fromCharCode(10, 10) +
          'The project is licensed under BSD-2-Clause.' +
          String.fromCharCode(10, 10) +
          (byId.get('BSD-2-Clause') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType).toBe('mixed-license-text')
      expect(response.message).toContain('ranked by shingle F1 score')
      expect(response.results[0]).toMatchObject({
        licenseId: 'BSD-2-Clause',
        confidence: 'Likely',
      })
    },
  )

  it(
    'keeps standalone label matches ahead of third-party full-body notices',
    { timeout: 30_000 },
    () => {
      for (const label of [
        'License',
        'Project License',
        'Source License',
        'Package License',
      ]) {
        const response = rankLicenses(
          label +
            String.fromCharCode(10) +
            'MIT' +
            String.fromCharCode(10, 10) +
            'Third-party notices' +
            String.fromCharCode(10, 10) +
            (byId.get('Apache-2.0') || ''),
          licenses,
          { includeDiffs: false },
        )

        expect(response.inputType, label).toBe('license-header')
        expect(response.results[0], label).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Likely',
        })
      }
    },
  )

  it('rejects negated labels after third-party full-body notices', () => {
    const response = rankLicenses(
      'License: MIT' +
        String.fromCharCode(10, 10) +
        'Third-party notices' +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || '') +
        String.fromCharCode(10, 10) +
        'This project is not licensed under MIT.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('conflicts')
  })

  it('rejects restrictive prefixes before third-party full-body notices', () => {
    for (const prefix of [
      'This project is proprietary.',
      'Confidential.',
      'This source file is not licensed under any open source license.',
    ]) {
      const response = rankLicenses(
        'License: MIT' +
          String.fromCharCode(10, 10) +
          prefix +
          String.fromCharCode(10, 10) +
          'Third-party notices' +
          String.fromCharCode(10, 10) +
          (byId.get('Apache-2.0') || ''),
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, prefix).toBe('mixed-license-text')
      expect(response.results, prefix).toHaveLength(0)
      expect(response.message, prefix).toContain('conflicts')
    }
  })

  it('rejects project-scoped restrictions before third-party full-body notices', () => {
    for (const prefix of [
      'This project is proprietary.',
      'This source file is not licensed under any open source license.',
    ]) {
      const input =
        'License: MIT' +
        String.fromCharCode(10, 10) +
        'Third-party notices' +
        String.fromCharCode(10, 10) +
        prefix +
        String.fromCharCode(10, 10) +
        (byId.get('Apache-2.0') || '')
      const response = rankLicenses(input, licenses, { includeDiffs: false })

      expect(response.inputType, input).toBe('mixed-license-text')
      expect(response.results, input).toHaveLength(0)
      expect(response.message, input).toContain('conflicts')
    }
  })

  it('rejects restrictive tails after third-party full-body notices', () => {
    for (const tail of [
      'This project is confidential.',
      'See license document.' +
        String.fromCharCode(10, 10) +
        'This project is confidential.',
    ]) {
      const response = rankLicenses(
        'License: MIT' +
          String.fromCharCode(10, 10) +
          'Third-party notices' +
          String.fromCharCode(10, 10) +
          (byId.get('Apache-2.0') || '') +
          String.fromCharCode(10, 10) +
          tail,
        licenses,
        { includeDiffs: false },
      )

      expect(response.inputType, tail).toBe('mixed-license-text')
      expect(response.results, tail).toHaveLength(0)
      expect(response.message, tail).toContain('conflicts')
    }
  })

  describe('review follow-up restrictions across ranking paths', () => {
    for (const licenseId of ['MIT', 'ISC']) {
      const inputs = [
        ['SPDX', `SPDX-License-Identifier: ${licenseId}`],
        ['label', `License: ${licenseId}`],
        ['named', `Licensed under the ${licenseId} License.`],
        ['body', requiredLicenseText(licenseId)],
      ]

      for (const [path, grant] of inputs) {
        describe(`${licenseId} ${path}`, () => {
          it.each([
            'Redistribution is prohibited.',
            'Use is permitted for personal use only.',
            'Use of this software is permitted for personal use only.',
            'Use of this software is allowed only for personal use.',
            'Distribution of our project is only permitted for internal use.',
          ])('rejects an asserted restriction: %s', (tail) => {
            const response = rankLicenses(`${grant}\n\n${tail}`, licenses, {
              includeDiffs: false,
            })
            expect(response.results).toHaveLength(0)
          })

          it.each([
            'Redistribution is not prohibited.',
            'It is not true that redistribution is prohibited.',
            'If redistribution is prohibited, contact the maintainer.',
            'Third-party notices:\nRedistribution is prohibited.',
            'Previously, redistribution was prohibited.',
            'Use of this software is permitted for personal use.',
            'Use of this software is not only permitted for personal use.',
            'It is not true that use of this software is permitted for personal use only.',
            'If use of this software is permitted for personal use only, contact the maintainer.',
            'Use of the bundled dependency is permitted for personal use only.',
            'Third-party notices:\nUse of this software is permitted for personal use only.',
            'Previously, use of this software was permitted for personal use only.',
          ])('preserves a nonrestrictive statement: %s', (tail) => {
            const response = rankLicenses(`${grant}\n\n${tail}`, licenses, {
              includeDiffs: false,
            })
            expect(response.results[0]).toMatchObject({
              licenseId,
              flags: { needsManualReview: false },
            })
            expect(response.results[0]?.confidence).not.toBe('Unknown')
          })

          it('preserves the unqualified grant', () => {
            const response = rankLicenses(grant, licenses, {
              includeDiffs: false,
            })
            expect(response.results[0]).toMatchObject({
              licenseId,
              flags: { needsManualReview: false },
            })
          })
        })
      }
    }
  })

  describe('review follow-up header clause normalization guard', () => {
    it.each([
      '',
      'For_the_bundled_dependency, redistribution_is_prohibited.',
      'For the bundled dependency, redistribution is FORBIDDEN.',
      'For the bundled dependency, copying is not permitted.',
      'For the bundled dependency, copying is not allowed.',
      'For the bundled dependency, redistribution is \uFF50\uFF52\uFF4F\uFF48\uFF49\uFF42\uFF49\uFF54\uFF45\uFF44.',
    ])('preserves a named grant outside a restriction: %s', (tail) => {
      const response = rankLicenses(
        `Licensed under the MIT License.\n${tail}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
        flags: { needsManualReview: false },
      })
    })

    it.each([
      'Redistribution_is_prohibited.',
      'Copying_is_not_allowed.',
      'Redistribution is \uFF50\uFF52\uFF4F\uFF48\uFF49\uFF42\uFF49\uFF54\uFF45\uFF44.',
      'Copying is not \uFF41\uFF4C\uFF4C\uFF4F\uFF57\uFF45\uFF44.',
    ])('retains a normalized project restriction: %s', (tail) => {
      const response = rankLicenses(
        `Licensed under the MIT License.\n${tail}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
    })

    it.each(['pro&#104;ibited', String.raw`pro\hibited`])(
      'does not decode an encoded or escaped restriction cue: %s',
      (predicate) => {
        const response = rankLicenses(
          'Licensed under the MIT License.\n' +
            `For the bundled dependency, redistribution is ${predicate}.`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
        expect(response.message).toContain('Unknown:')
      },
    )
  })

  describe('review follow-up present-perfect permission clauses', () => {
    for (const header of [
      'SPDX-License-Identifier: MIT',
      'License: MIT',
      'Licensed under the MIT License.',
    ]) {
      it.each([
        'Use of this software has been permitted only for personal use.',
        'Use of this software has been allowed for personal use only.',
        'Use of this software have been permitted only for personal use.',
        'Use of this software have been only allowed for personal use.',
      ])(
        `rejects ${header} with an active exclusive permission: %s`,
        (tail) => {
          const response = rankLicenses(`${header}\n\n${tail}`, licenses, {
            includeDiffs: false,
          })
          expect(response.results).toHaveLength(0)
        },
      )

      it.each([
        'Use of this software has been permitted for personal use.',
        'Use of this software have been allowed for personal use.',
        'Use of this software has been not only permitted for personal use.',
        'It is not true that use of this software has been permitted only for personal use.',
        'If use of this software have been allowed only for personal use, contact the maintainer.',
        'Previously use of this software has been permitted only for personal use.',
        'Previously, use of this software have been allowed only for personal use.',
        'For the bundled dependency, use of this software has been permitted only for personal use.',
      ])(
        `preserves ${header} outside a current exclusive grant: %s`,
        (tail) => {
          const response = rankLicenses(`${header}\n\n${tail}`, licenses, {
            includeDiffs: false,
          })
          expect(response.results[0]).toMatchObject({
            licenseId: 'MIT',
            flags: { needsManualReview: false },
          })
          expect(response.results[0]?.confidence).not.toBe('Unknown')
        },
      )

      it(`keeps an independent same-line ban after a conditional for ${header}`, () => {
        const conditional =
          'If redistribution is prohibited, contact the maintainer.'
        const control = rankLicenses(`${header}\n\n${conditional}`, licenses, {
          includeDiffs: false,
        })
        expect(control.results[0]).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
        const response = rankLicenses(
          `${header}\n\n${conditional} Copying is not allowed.`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
      })
    }

    it.each([
      'Use of this software has been permitted only for personal use.',
      'Use of this software have been allowed only for personal use.',
    ])(
      'distinguishes a source identifier from its real comment: %s',
      (tail) => {
        const identifier = tail
          .toLowerCase()
          .replaceAll(' ', '_')
          .replace('.', '')
        const source =
          `/*\n${requiredLicenseText('MIT')}\n*/\n` +
          `const ${identifier} = false;`
        const control = rankLicenses(source, licenses, { includeDiffs: false })
        expect(control.results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
        const response = rankLicenses(`${source}\n// ${tail}`, licenses, {
          includeDiffs: false,
        })
        expect(response.results).toHaveLength(0)
      },
    )
  })

  describe('review follow-up rewritten tail continuation', () => {
    for (const [name, separator] of [
      ['line break', '\n'],
      ['paragraph break', '\n\n'],
      ['whitespace line', '\n \t\n'],
    ]) {
      const input =
        requiredLicenseText('MIT') +
        '\n\nUse of this software is not only permitted for personal use.' +
        separator +
        'Third-party notices:' +
        separator +
        'Use of this software is permitted for personal use only.'

      it(`preserves third-party continuation after a rewritten clause and ${name}`, () => {
        const response = rankLicenses(input, licenses, { includeDiffs: false })
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
        expect(response.results[0]?.confidence).not.toBe('Unknown')
      })

      it(`retains a project reset after a rewritten clause and ${name}`, () => {
        const response = rankLicenses(
          input + separator + 'This project is proprietary.',
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
      })
    }
  })

  describe('review follow-up declared SPDX GNU identities', () => {
    const body = requiredLicenseText('GPL-3.0-only')
    for (const kind of ['only', 'or-later']) {
      const licenseId = `GPL-3.0-${kind}`
      const counterpart = kind === 'only' ? 'or-later' : 'only'
      const counterpartId = `GPL-3.0-${counterpart}`
      const header = `SPDX-License-Identifier: ${licenseId}`
      const inputWith = (statement: string): string =>
        `${header}\n\n${body}\n\n${statement}`

      it.each(['before', 'after'])(
        `preserves declared ${licenseId} when its counterpart is denied %s the body`,
        (position) => {
          const denial = `This project is not licensed under ${counterpartId}.`
          const response = rankLicenses(
            (position === 'before'
              ? [header, denial, body]
              : [header, body, denial]
            ).join('\n\n'),
            licenses,
            { includeDiffs: false },
          )
          expect(response.message).not.toContain('conflict')
          expect(response.results[0]).toMatchObject({
            licenseId,
            flags: { needsManualReview: false },
          })
        },
      )

      it.each([
        { name: 'reversed', entries: [...licenses].reverse() },
        {
          name: 'without counterpart',
          entries: licenses.filter(
            (entry) => entry.licenseId !== counterpartId,
          ),
        },
      ])(
        `preserves declared ${licenseId} and a qualified denial in the $name corpus`,
        ({ entries }) => {
          const response = rankLicenses(
            inputWith(
              `This project is not licensed under the GNU General Public License version 3 ${counterpart.replace('-', ' ')}.`,
            ),
            entries,
            { includeDiffs: false },
          )
          expect(response.message).not.toContain('conflict')
          expect(response.results[0]).toMatchObject({
            licenseId,
            flags: { needsManualReview: false },
          })
          expect(
            response.results.every((result) =>
              entries.some((entry) => entry.licenseId === result.licenseId),
            ),
          ).toBe(true)
        },
      )

      it.each([
        licenseId,
        'GPL-3.0',
        'GNU General Public License version 3',
        'GNU General Public License',
      ])(
        `rejects a denial of declared ${licenseId} through %s`,
        (deniedName) => {
          const response = rankLicenses(
            inputWith(`This project is not licensed under ${deniedName}.`),
            licenses,
            { includeDiffs: false },
          )
          expect(response.results).toHaveLength(0)
          expect(response.message).toContain('conflict')
        },
      )

      it.each([
        `The bundled dependency is not licensed under ${licenseId}.`,
        `Previously this project was not licensed under ${licenseId}.`,
        `If this project is not licensed under ${licenseId}, contact the maintainer.`,
      ])(
        `preserves declared ${licenseId} outside a current denial: %s`,
        (tail) => {
          const response = rankLicenses(inputWith(tail), licenses, {
            includeDiffs: false,
          })
          expect(response.message).not.toContain('conflict')
          expect(response.results[0]).toMatchObject({
            licenseId,
            flags: { needsManualReview: false },
          })
        },
      )

      it(`retains a current ${licenseId} denial after a dependency scope reset`, () => {
        const response = rankLicenses(
          inputWith(
            `Third-party notices:\nThe bundled dependency is not licensed under ${licenseId}.\n\nThis project is not licensed under ${licenseId}.`,
          ),
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
        expect(response.message).toContain('conflict')
      })

      it(`does not excuse an independent restriction on declared ${licenseId}`, () => {
        const response = rankLicenses(
          inputWith(
            `This project is not licensed under ${counterpartId}.\nCopying is not allowed.`,
          ),
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
      })
    }

    it.each([
      ['GPL-3.0', 'GPL-3.0-only'],
      ['GPL-3.0+', 'GPL-3.0-or-later'],
    ])(
      'preserves an actual denial after deprecated SPDX %s',
      (id, deniedId) => {
        const response = rankLicenses(
          `SPDX-License-Identifier: ${id}\n\n${body}\n\nThis project is not licensed under ${deniedId}.`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
        expect(response.message).toContain('conflict')
      },
    )

    it('keeps deprecated unqualified SPDX grants under manual review', () => {
      const response = rankLicenses(
        `SPDX-License-Identifier: GPL-3.0\n\n${body}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results.map((result) => result.licenseId)).toEqual([
        'GPL-3.0-only',
        'GPL-3.0-or-later',
      ])
      expect(
        response.results.every(
          (result) => result.flags.isLegacyId && result.flags.needsManualReview,
        ),
      ).toBe(true)
    })

    it.each(['OR', 'AND'])(
      'retains a version-unqualified GNU denial in an SPDX %s expression',
      (operator) => {
        const response = rankLicenses(
          `SPDX-License-Identifier: GPL-3.0-or-later ${operator} MIT\n\n` +
            'This project is not licensed under the GNU General Public License version 3.\n\n' +
            requiredLicenseText('MIT'),
          licenses,
          { includeDiffs: false },
        )
        if (operator === 'OR') {
          expect(response.results[0]?.licenseId).toBe('MIT')
          expect(response.results[0]?.confidence).not.toBe('Unknown')
        } else {
          expect(response.results).toHaveLength(0)
          expect(response.message).toContain('conflict')
        }
      },
    )
  })

  describe('review follow-up shared GNU body identities', () => {
    for (const kind of ['only', 'or-later']) {
      const opposite = kind === 'only' ? 'or-later' : 'only'
      const licenseId = `GPL-3.0-${kind}`
      const deniedId = `GPL-3.0-${opposite}`
      it(`preserves the ${licenseId} grant from a license label declaration`, () => {
        const response = rankLicenses(
          `License: ${licenseId}\n\n` +
            requiredLicenseText(licenseId) +
            `\n\nThis project is not licensed under ${deniedId}.`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.message).not.toContain('conflict')
        expect(response.results[0]).toMatchObject({
          licenseId,
          flags: { needsManualReview: false },
        })
      })
      const corpora = [
        { name: 'reversed', entries: [...licenses].reverse() },
        {
          name: 'without counterpart',
          entries: licenses.filter((entry) => entry.licenseId !== deniedId),
        },
      ]
      for (const { name, entries } of corpora) {
        it.each(['before', 'after'])(
          `preserves ${licenseId} in the ${name} corpus with a counterpart denial %s the body`,
          (position) => {
            const grant = `This project is licensed under ${licenseId}.`
            const denial = `This project is not licensed under ${deniedId}.`
            const body = requiredLicenseText(licenseId)
            const response = rankLicenses(
              (position === 'before'
                ? [grant, denial, body]
                : [grant, body, denial]
              ).join('\n\n'),
              entries,
              { includeDiffs: false },
            )
            expect(response.message).not.toContain('conflict')
            expect(response.results[0]).toMatchObject({
              licenseId,
              flags: { needsManualReview: false },
            })
            expect(
              response.results.every((result) =>
                entries.some((entry) => entry.licenseId === result.licenseId),
              ),
            ).toBe(true)
          },
        )
      }

      it(`rejects an own ${licenseId} denial in a filtered corpus`, () => {
        const response = rankLicenses(
          `This project is licensed under ${licenseId}.\n\n` +
            requiredLicenseText(licenseId) +
            `\n\nThis project is not licensed under ${licenseId}.`,
          corpora[1].entries,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
        expect(response.message).toContain('conflict')
      })

      it(`keeps an unqualified ${licenseId} body ambiguous without its counterpart entry`, () => {
        const response = rankLicenses(
          requiredLicenseText(licenseId),
          corpora[1].entries,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(1)
        expect(response.results[0]).toMatchObject({
          licenseId,
          confidence: 'Possible',
          flags: { needsManualReview: true },
        })
      })

      it(`retains a denied counterpart's shared-body identity without its corpus entry: ${deniedId}`, () => {
        const response = rankLicenses(
          requiredLicenseText(licenseId) +
            `\n\nThis project is not licensed under ${deniedId}.`,
          corpora[1].entries,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
        expect(response.message).toContain('conflict')
      })
    }

    it('retains an independent copying ban after a qualified GNU grant', () => {
      const response = rankLicenses(
        'This project is licensed under GPL-3.0-only.\n\n' +
          requiredLicenseText('GPL-3.0-only') +
          '\n\nThis project is not licensed under GPL-3.0-or-later.\nCopying is not allowed.',
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
    })

    it.each(gnuFullBodyNoticeCases)(
      'preserves an explicit $id-or-later grant when only is denied',
      ({ id }) => {
        const response = rankLicenses(
          `This project is licensed under ${id}-or-later.\n\n` +
            requiredLicenseText(`${id}-only`) +
            `\n\nThis project is not licensed under ${id}-only.`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.message).not.toContain('conflict')
        expect(response.results[0]).toMatchObject({
          licenseId: `${id}-or-later`,
          flags: { needsManualReview: false },
        })
      },
    )

    it.each(gnuFullBodyNoticeCases)(
      'rejects a project denial beside an otherwise unqualified $id body',
      ({ id }) => {
        const response = rankLicenses(
          requiredLicenseText(`${id}-only`) +
            `\n\nThis project is not licensed under ${id}-only.`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
        expect(response.message).toContain('conflict')
      },
    )

    it.each(gnuFullBodyNoticeCases)(
      'rejects a current restriction after an explicit $id-or-later grant',
      ({ id }) => {
        const response = rankLicenses(
          `This project is licensed under ${id}-or-later.\n\n` +
            requiredLicenseText(`${id}-only`) +
            '\n\nRedistribution is prohibited.',
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
      },
    )
  })

  describe('review follow-up normalized passive clause boundaries', () => {
    const fullWidthLetters = (value: string): string =>
      value.replace(/[a-z]/g, (letter) =>
        String.fromCharCode(letter.charCodeAt(0) + 0xfee0),
      )

    for (const header of [
      'License: MIT',
      'Licensed under the MIT License.',
      'SPDX-License-Identifier: MIT',
    ]) {
      it.each(['prohibited', 'forbidden', 'not permitted', 'not allowed'])(
        `retains normalized passive predicates across clauses for ${header}: %s`,
        (predicate) => {
          for (const value of [predicate, fullWidthLetters(predicate)]) {
            for (const tail of [
              `Redistribution is ${value}.`,
              `Redistribution is ${value}, but the bundled dependency is not licensed under MIT.`,
              `Redistribution is\n${value}.`,
            ]) {
              const input = `${header}\n${tail}`
              const response = rankLicenses(input, licenses, {
                includeDiffs: false,
              })
              expect(response.results, input).toHaveLength(0)
            }
          }
        },
      )

      it(`preserves qualified normalized passive clauses for ${header}`, () => {
        const predicate = fullWidthLetters('prohibited')
        for (const tail of [
          `For the bundled dependency, redistribution is ${predicate}.`,
          `Redistribution is not ${predicate}.`,
          `If redistribution is ${predicate}, contact the maintainer.`,
        ]) {
          const input = `${header}\n${tail}`
          const response = rankLicenses(input, licenses, {
            includeDiffs: false,
          })
          expect(response.results[0], input).toMatchObject({
            licenseId: 'MIT',
            flags: { needsManualReview: false },
          })
        }
      })

      it(`retains normalized exclusive permissions before a dependency for ${header}`, () => {
        for (const predicate of ['permitted', 'allowed']) {
          for (const value of [predicate, fullWidthLetters(predicate)]) {
            const input =
              `${header}\nUse of this software is ${value} for personal use only, ` +
              'but the bundled dependency is not licensed under MIT.'
            const response = rankLicenses(input, licenses, {
              includeDiffs: false,
            })
            expect(response.results, input).toHaveLength(0)
          }
        }
      })

      it(`preserves normalized nonexclusive permissions for ${header}`, () => {
        const predicate = fullWidthLetters('permitted')
        for (const tail of [
          `Use of this software is ${predicate} for personal use.`,
          `Use of this software is not only ${predicate} for personal use.`,
          `For the bundled dependency, use of this software is ${predicate} for personal use only.`,
        ]) {
          const input = `${header}\n${tail}`
          const response = rankLicenses(input, licenses, {
            includeDiffs: false,
          })
          expect(response.results[0], input).toMatchObject({
            licenseId: 'MIT',
            flags: { needsManualReview: false },
          })
        }
      })

      it(`keeps a qualifier attached to its incomplete wrapped subject for ${header}`, () => {
        for (const condition of [
          'If redistribution is prohibited, contact the maintainer.',
          'If\nredistribution\nis prohibited, contact the maintainer.',
          'If\nredistribution is\nprohibited, contact the maintainer.',
          'Previously\nredistribution\nwas prohibited.',
          'For the bundled dependency,\nredistribution\nis prohibited.',
        ]) {
          const input = `${header}\n${condition}`
          const response = rankLicenses(input, licenses, {
            includeDiffs: false,
          })
          expect(response.results[0], input).toMatchObject({
            licenseId: 'MIT',
            flags: { needsManualReview: false },
          })
        }
      })

      it.each(['\n\n', '.\n'])(
        `does not carry a detached condition across a boundary for ${header}: %j`,
        (separator) => {
          const response = rankLicenses(
            `${header}\nIf${separator}redistribution\nis prohibited.`,
            licenses,
            { includeDiffs: false },
          )
          expect(response.results).toHaveLength(0)
        },
      )

      it(`retains an independent ban after a wrapped condition for ${header}`, () => {
        const response = rankLicenses(
          `${header}\nIf\nredistribution\nis prohibited, contact the maintainer.\nCopying is not allowed.`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
      })

      it.each([
        'Redistribution and use',
        'Copying or modification',
        'Distribution, copying and use',
      ])(`preserves a shared branding object for ${header}: %s`, (actions) => {
        const response = rankLicenses(
          `${header}\n${actions} of this software's name is prohibited.`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
      })

      it(`does not exempt mixed or independent software restrictions for ${header}`, () => {
        for (const tail of [
          "Redistribution and use of this software's name and this software is prohibited.",
          'Redistribution and use of this software and its name is prohibited.',
          "Redistribution and use of this software's name is prohibited, but copying is not allowed.",
        ]) {
          const input = `${header}\n${tail}`
          const response = rankLicenses(input, licenses, {
            includeDiffs: false,
          })
          expect(response.results, input).toHaveLength(0)
        }
      })
    }
  })

  describe('review follow-up passive clause scope', () => {
    for (const header of [
      'License: MIT',
      'Licensed under the MIT License.',
      'SPDX-License-Identifier: MIT',
    ]) {
      it.each([', but ', ', however, ', ', yet ', ', '])(
        `keeps an earlier passive ban before a dependency clause for ${header}: %s`,
        (separator) => {
          const response = rankLicenses(
            `${header}\n\nRedistribution is prohibited${separator}` +
              'the bundled dependency is not licensed under MIT.',
            licenses,
            { includeDiffs: false },
          )
          expect(response.results).toHaveLength(0)
        },
      )

      it.each([
        'Redistribution is neither prohibited nor forbidden.',
        "Use of this software's name was prohibited.",
        "Copying of the project's name is not permitted.",
        "Redistribution of the project's logo is prohibited.",
        "Modification of the project's logo is forbidden.",
      ])(`preserves ${header} outside an asserted software ban: %s`, (tail) => {
        const response = rankLicenses(`${header}\n\n${tail}`, licenses, {
          includeDiffs: false,
        })
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
        expect(response.results[0]?.confidence).not.toBe('Unknown')
      })

      it.each([
        'Use of this application, including its source code, is permitted only for internal use.',
        'Use of this software is permitted for personal use only within the United States.',
      ])(`rejects ${header} with a qualified exclusive use: %s`, (tail) => {
        const response = rankLicenses(`${header}\n\n${tail}`, licenses, {
          includeDiffs: false,
        })
        expect(response.results).toHaveLength(0)
      })
    }

    it.each([
      'Redistribution is prohibited.\nThe bundled dependency is not licensed under MIT.',
      'Redistribution is prohibited\nThird-party notices:\nThe bundled dependency is not licensed under MIT.',
      'The bundled dependency is not licensed under MIT, but copying of our project is not allowed.',
      'Third-party notices:\nCopying of our project is not allowed.',
      'Previously, redistribution was prohibited, but copying is not allowed.',
      'If redistribution is prohibited, contact the maintainer, but copying is not allowed.',
      'Redistribution\nis prohibited.',
      'Redistribution is\nprohibited.',
      'Redistribution is neither prohibited nor forbidden, but copying is not allowed.',
      "Use of this software's name was prohibited, but copying is not allowed.",
      "Use of this software's name and this software was prohibited.",
      "Copying of the project's name and this software is not permitted.",
      "Copying of the project's name is not permitted. Redistribution is prohibited.",
      "Modification of this software and the project's logo is forbidden.",
      'Use of our project is permitted for personal use only, but the bundled dependency is not licensed under MIT.',
    ])('rejects an independent project restriction: %s', (tail) => {
      const response = rankLicenses(`License: MIT\n\n${tail}`, licenses, {
        includeDiffs: false,
      })
      expect(response.results).toHaveLength(0)
    })

    it.each([
      'For the bundled dependency, redistribution is prohibited.',
      'For the bundled dependency, however, use of this software is prohibited.',
      'The bundled dependency is not licensed under MIT, but use of this software is prohibited.',
      'Third-party notices:\nUse of this software is prohibited.',
      'Previously, redistribution was prohibited.',
      'In previous versions, redistribution was prohibited.',
      'Before this release, redistribution was prohibited.',
      'If needed, copying of our project is not allowed.',
      'If redistribution is prohibited, contact the maintainer.',
      'If redistribution is prohibited but copying is not allowed, contact the maintainer.',
      'It is not true that redistribution is prohibited.',
      'Redistribution is not\nprohibited.',
      'Redistribution was prohibited\nin previous versions.',
      'Redistribution is prohibited\nfor the bundled dependency.',
      'For the bundled dependency,\nredistribution is prohibited.',
      'Redistribution is neither prohibited\nnor forbidden.',
      "Use of this software's name were forbidden.",
      "Use of this software's name had been prohibited.",
      "Copying of the project's name was not permitted.",
      "Redistribution of the project's logo had been forbidden.",
      'Use of our project is permitted for personal use, but the bundled dependency is not licensed under MIT.',
    ])('preserves the scope of a qualified passive clause: %s', (tail) => {
      const response = rankLicenses(`License: MIT\n\n${tail}`, licenses, {
        includeDiffs: false,
      })
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        flags: { needsManualReview: false },
      })
      expect(response.results[0]?.confidence).not.toBe('Unknown')
    })

    it.each([
      [
        'Redistribution is prohibited.\nThe bundled dependency is not licensed under MIT.',
        false,
      ],
      ['Third-party notices:\nCopying of our project is not allowed.', false],
      ['Redistribution\nis prohibited.', false],
      ['Redistribution is not\nprohibited.', true],
      ['Redistribution was prohibited\nin previous versions.', true],
      ['Redistribution is prohibited\nfor the bundled dependency.', true],
      ['For the bundled dependency,\nredistribution is prohibited.', true],
      ['Redistribution is neither prohibited\nnor forbidden.', true],
    ] as const)('retains passive scope after a full body: %s', (tail, keep) => {
      const response = rankLicenses(
        `${requiredLicenseText('MIT')}\n\n${tail}`,
        licenses,
        { includeDiffs: false },
      )
      if (keep) {
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
        expect(response.results[0]?.confidence).not.toBe('Unknown')
      } else expect(response.results).toHaveLength(0)
    })

    it.each([
      'Use of this application, including its source code, is allowed for internal use only.',
      'Use of our project, including its source code, is only permitted for personal use.',
      'Use of this software is permitted for personal use only within Taiwan.',
      'Use of this software is permitted for personal use only within the approved region.',
      'Use of this application, including its source code, is permitted only for internal use, but the bundled dependency is not licensed under MIT.',
    ])('rejects a bounded qualification of an exclusive grant: %s', (tail) => {
      const response = rankLicenses(`License: MIT\n${tail}`, licenses, {
        includeDiffs: false,
      })
      expect(response.results).toHaveLength(0)
    })

    it.each([
      'Use of this application, including its source code, is permitted for internal use.',
      'Use of the bundled dependency, including its source code, is permitted only for internal use.',
      'For the bundled dependency, use of this application, including its source code, is permitted only for internal use.',
      'Third-party notices:\nUse of this application, including its source code, is permitted only for internal use.',
      'If use of this application, including its source code, is permitted only for internal use, contact the maintainer.',
      'It is not true that use of this application, including its source code, is permitted only for internal use.',
      "Use of this application's name, including its logo, is permitted only for internal use.",
      'Use of this software is permitted for personal use within the United States.',
      'Use of this software is not only permitted for personal use within the United States.',
      'If use of this software is permitted for personal use only within the United States, contact the maintainer.',
      'It is not true that use of this software is permitted for personal use only within the United States.',
      'Use of the bundled dependency is permitted for personal use only within the United States.',
      'Third-party notices:\nUse of this software is permitted for personal use only within the United States.',
    ])('preserves ownership and assertion of qualified grants: %s', (tail) => {
      const response = rankLicenses(`License: MIT\n${tail}`, licenses, {
        includeDiffs: false,
      })
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        flags: { needsManualReview: false },
      })
      expect(response.results[0]?.confidence).not.toBe('Unknown')
    })

    it.each(sourceRestrictivePhraseExpressions.slice(0, 3))(
      'distinguishes actual clauses from source identifiers: $name',
      ({ code }) => {
        const source = `/*\n${requiredLicenseText('MIT')}\n*/\n${code}`
        const control = rankLicenses(source, licenses, { includeDiffs: false })
        expect(control.results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
        for (const tail of [
          'Redistribution is prohibited, but the bundled dependency is not licensed under MIT.',
          'Use of this application, including its source code, is permitted only for internal use.',
        ]) {
          const response = rankLicenses(`${source}\n// ${tail}`, licenses, {
            includeDiffs: false,
          })
          expect(response.results, tail).toHaveLength(0)
        }
        const branding = rankLicenses(
          `${source}\n// Copying of the project's name was not permitted.`,
          licenses,
          { includeDiffs: false },
        )
        expect(branding.results[0]).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
      },
    )
  })

  describe('review follow-up mixed restriction clause boundaries', () => {
    for (const [path, header, body] of [
      ['named', 'Licensed under the MIT License.', ''],
      ['SPDX', 'SPDX-License-Identifier: MIT', ''],
      ['label', 'License: MIT', ''],
      [
        'body prefix',
        'SPDX-License-Identifier: MIT',
        requiredLicenseText('MIT'),
      ],
    ]) {
      const inputWith = (statement: string): string =>
        `${header}\n\n${statement}` + (body ? `\n\n${body}` : '')

      for (const subject of ['our project', 'this software']) {
        it(`rejects ${path} with an earlier restriction on ${subject}`, () => {
          const response = rankLicenses(
            inputWith(
              `Use of ${subject} is permitted for personal use only, but the bundled dependency is not licensed under MIT.`,
            ),
            licenses,
            { includeDiffs: false },
          )
          expect(response.results).toHaveLength(0)
        })

        it(`preserves ${path} with nonexclusive use of ${subject}`, () => {
          const response = rankLicenses(
            inputWith(
              `Use of ${subject} is permitted for personal use, but the bundled dependency is not licensed under MIT.`,
            ),
            licenses,
            { includeDiffs: false },
          )
          expect(response.results[0]).toMatchObject({
            licenseId: 'MIT',
            flags: { needsManualReview: false },
          })
          expect(response.results[0]?.confidence).not.toBe('Unknown')
        })
      }

      it(`preserves ${path} with a weak subject in a third-party section`, () => {
        const response = rankLicenses(
          inputWith(
            'Third-party notices:\nUse of this software is permitted for personal use only, but the bundled dependency is not licensed under MIT.',
          ),
          licenses,
          { includeDiffs: false },
        )
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
        expect(response.results[0]?.confidence).not.toBe('Unknown')
      })

      it(`rejects ${path} with an explicit project reset in a third-party section`, () => {
        const response = rankLicenses(
          inputWith(
            'Third-party notices:\nUse of our project is permitted for personal use only, but the bundled dependency is not licensed under MIT.',
          ),
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
      })
    }
  })

  describe('review follow-up historical passive clause boundaries', () => {
    for (const header of [
      'SPDX-License-Identifier: MIT',
      'License: MIT',
      'Licensed under the MIT License.',
    ]) {
      it.each([
        'Redistribution was prohibited in previous versions.',
        'Redistribution was prohibited before this release.',
      ])(`preserves ${header} with a trailing historical cue: %s`, (tail) => {
        const response = rankLicenses(`${header}\n${tail}`, licenses, {
          includeDiffs: false,
        })
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
        expect(response.results[0]?.confidence).not.toBe('Unknown')
      })

      it.each([
        'Redistribution is prohibited.',
        'Redistribution is prohibited, as it was in previous versions.',
        'Redistribution was prohibited in previous versions, but copying is not allowed.',
        'Copying is not allowed, but redistribution was prohibited in previous versions.',
        'Redistribution was prohibited before this release. Copying is not allowed.',
        'Copying is not allowed. Redistribution was prohibited before this release.',
      ])(`rejects ${header} with an independent current ban: %s`, (tail) => {
        const response = rankLicenses(`${header}\n${tail}`, licenses, {
          includeDiffs: false,
        })
        expect(response.results).toHaveLength(0)
      })
    }
  })

  describe('review follow-up passive prohibition boundaries', () => {
    for (const header of [
      'SPDX-License-Identifier: MIT',
      'License: MIT',
      'Licensed under the MIT License.',
    ]) {
      it.each([
        'Distribution has been forbidden.',
        'Copying is not allowed.',
        'Modification not permitted.',
        'Redistribution is not prohibited, but copying is not allowed.',
        "Use of this software's name and this software is prohibited.",
        'Use of this software and its name is prohibited.',
        "Use of this software's name is prohibited, but copying is not allowed.",
      ])(`rejects ${header} with an existing passive form: %s`, (tail) => {
        const response = rankLicenses(`${header}\n${tail}`, licenses, {
          includeDiffs: false,
        })
        expect(response.results).toHaveLength(0)
      })
    }

    for (const header of ['License: MIT', 'Licensed under the MIT License.']) {
      it.each([
        'Redistribution is not prohibited or forbidden.',
        'Redistribution has not been forbidden.',
        'Redistribution is never forbidden.',
        'Copying is allowed.',
        'For the bundled dependency, redistribution is prohibited.',
        "Use of this software's name is prohibited.",
        "Use of this software's logo is not permitted.",
      ])(`preserves ${header} outside a software restriction: %s`, (tail) => {
        const response = rankLicenses(`${header}\n${tail}`, licenses, {
          includeDiffs: false,
        })
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
      })
    }
  })

  describe('review follow-up exclusive-use object boundaries', () => {
    for (const header of ['SPDX-License-Identifier: MIT', 'License: MIT']) {
      it.each([
        'Use of this software is only allowed for personal use.',
        'Use of this software is permitted only for personal use.',
        'Use of this software is allowed for personal use only.',
        'Usage of our code is allowed for internal usage only.',
        'Redistribution of this project is permitted only for research use.',
      ])(
        `rejects ${header} with another exclusive object grant: %s`,
        (tail) => {
          const response = rankLicenses(`${header}\n${tail}`, licenses, {
            includeDiffs: false,
          })
          expect(response.results).toHaveLength(0)
        },
      )

      it.each([
        "Use of this software's name is permitted for personal use only.",
        "Use of this software's dependencies is allowed only for personal use.",
      ])(`preserves ${header} for a non-project object: %s`, (tail) => {
        const response = rankLicenses(`${header}\n${tail}`, licenses, {
          includeDiffs: false,
        })
        expect(response.results[0]).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
      })
    }
  })

  describe('review follow-up full-body denial boundaries', () => {
    it('rejects the project grant when a denial resets third-party body scope', () => {
      const response = rankLicenses(
        'License: ISC\n\nThird-party notices:\n\n' +
          requiredLicenseText('MIT') +
          '\n\nThis project is not licensed under ISC.',
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
    })

    it.each([
      'Redistribution is prohibited, but this project is not licensed under Apache-2.0.',
      'Use of this software is permitted for personal use only, but this project is not licensed under Apache-2.0.',
      'Redistribution is prohibited; this project is not licensed under Apache-2.0.',
      'Use of this software is permitted for personal use only; this project is not licensed under Apache-2.0.',
    ])(
      'keeps real restrictions beside an other-license denial: %s',
      (prefix) => {
        const response = rankLicenses(
          `SPDX-License-Identifier: MIT\n\n${prefix}\n\n` +
            requiredLicenseText('MIT'),
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
      },
    )

    it('keeps license-shaped source identifiers after a full-body comment inert', () => {
      const response = rankLicenses(
        `/*\n${requiredLicenseText('MIT')}\n*/\n` +
          'const this_project_is_not_licensed_under_MIT = false;',
        licenses,
        { includeDiffs: false },
      )
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
        flags: { needsManualReview: false },
      })
    })

    it('retains real denial comments after license-shaped source identifiers', () => {
      const response = rankLicenses(
        `/*\n${requiredLicenseText('MIT')}\n*/\n` +
          'const this_project_is_not_licensed_under_MIT = false;\n' +
          '// This project is not licensed under MIT.',
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
    })

    it.each(['MIT', 'Expat'])(
      'keeps an asserted denial before a comma outside the canonical body: %s',
      (deniedName) => {
        const response = rankLicenses(
          'SPDX-License-Identifier: MIT\n\n' +
            `This project is not licensed under ${deniedName}, contact the maintainer.\n\n` +
            requiredLicenseText('MIT'),
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
      },
    )

    it.each([
      ['reflowed', requiredLicenseText('MIT').replace(/\s+/g, ' ')],
      ['block comment', `/*\n${requiredLicenseText('MIT')}\n`],
    ])(
      'rejects a same-license denial after reformatted text: %s',
      (_, body) => {
        const input =
          `${body}\n\nThis project is not licensed under the MIT License.` +
          (body.startsWith('/*') ? '\n*/' : '')
        const response = rankLicenses(input, licenses, { includeDiffs: false })
        expect(response.results).toHaveLength(0)
      },
    )

    it.each([
      'This library is not licensed under MIT.',
      'The bundled dependency is not licensed under MIT.',
      'This project is not licensed under MIT.',
    ])('keeps the project grant outside a third-party body: %s', (tail) => {
      const response = rankLicenses(
        'License: ISC\n\nThird-party notices:\n\n' +
          `${requiredLicenseText('MIT')}\n\n${tail}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results[0]).toMatchObject({
        licenseId: 'ISC',
        confidence: 'Likely',
        flags: { needsManualReview: false },
      })
    })
  })

  describe('review follow-up qualified clauses do not excuse later bans', () => {
    it.each([
      'It is not true that redistribution is prohibited.',
      'If redistribution is prohibited, contact the maintainer.',
      'Previously, redistribution was prohibited.',
      'Use of this software is permitted for personal use.',
      'Use of this software is not only permitted for personal use.',
      'It is not true that use of this software is permitted for personal use only.',
      'If use of this software is permitted for personal use only, contact the maintainer.',
      'Previously, use of this software was permitted for personal use only.',
    ])(
      'still rejects an independent or contrasting ban after: %s',
      (clause) => {
        for (const separator of ['.\n\n', ', but ']) {
          const response = rankLicenses(
            'Licensed under the MIT License.\n\n' +
              clause.replace(/\.$/, '') +
              separator +
              'Copying is not allowed.',
            licenses,
            { includeDiffs: false },
          )
          expect(response.results, separator).toHaveLength(0)
        }
      },
    )

    it.each([
      'Licensed under MIT for personal use.',
      'Licensed under MIT.\nFor personal use.',
      'If use of this software is permitted for personal use only, contact the maintainer.',
    ])('does not invent an unconditional unrestricted grant: %s', (input) => {
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(response.results).toHaveLength(0)
    })

    it.each([
      'For the bundled dependency, redistribution is prohibited, but copying of this project is not allowed.',
      'Third-party notices:\nUse of our project is permitted for personal use only.',
    ])(
      'does not hide an explicit project restriction in a dependency note: %s',
      (tail) => {
        const response = rankLicenses(
          `Licensed under the MIT License.\n${tail}`,
          licenses,
          { includeDiffs: false },
        )
        expect(response.results).toHaveLength(0)
      },
    )
  })

  describe('review follow-up complete restriction clauses', () => {
    it('keeps repeated incomplete clause scans responsive', () => {
      const input =
        'License: MIT\n' + 'Use\n'.repeat(4000) + 'Copying is not allowed.'
      const started = performance.now()
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(response.results).toHaveLength(0)
      if (process.env.WHAT_LICENSE_PERF === '1')
        expect(performance.now() - started).toBeLessThan(3000)
    })

    function softLineVariants(sentence: string): string[] {
      const words = sentence.split(' ')
      const firstCut = Math.ceil(words.length / 3)
      const secondCut = Math.ceil((2 * words.length) / 3)

      // Reflow only these single sentences, never independent root clauses.
      return [
        ...new Set([
          sentence,
          ...Array.from(
            sentence.matchAll(/ /g),
            ({ index }) =>
              sentence.slice(0, index) + '\n' + sentence.slice(index + 1),
          ),
          words.join('\n'),
          [
            words.slice(0, firstCut).join(' '),
            words.slice(firstCut, secondCut).join(' '),
            words.slice(secondCut).join(' '),
          ].join('\n'),
        ]),
      ]
    }

    function expectClause(input: string, keep: boolean): void {
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      if (keep) {
        expect(response.results[0], input).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
        expect(response.results[0]?.confidence, input).not.toBe('Unknown')
      } else {
        expect(response.results, input).toHaveLength(0)
      }
    }

    const softClauses = [
      {
        name: 'asserted passive',
        keep: false,
        sentences: [
          'Redistribution is prohibited.',
          'Copying is not allowed.',
          'Modification not permitted.',
          'Distribution has been forbidden.',
        ],
      },
      {
        name: 'negated passive',
        keep: true,
        sentences: [
          'Redistribution is not prohibited.',
          'Redistribution is neither prohibited nor forbidden.',
          'It is not true that redistribution is prohibited.',
          'Redistribution has not been forbidden.',
        ],
      },
      {
        name: 'qualified passive',
        keep: true,
        sentences: [
          'If redistribution is prohibited, contact the maintainer.',
          'Previously, redistribution was prohibited.',
          'Redistribution was prohibited in previous versions.',
          'For the bundled dependency, redistribution is prohibited.',
          'Redistribution is prohibited for the bundled dependency.',
        ],
      },
      {
        name: 'shared branding objects',
        keep: true,
        sentences: [
          "Redistribution and use of this software's name is prohibited.",
          "Copying or modification of this software's name is prohibited.",
        ],
      },
      {
        name: 'mixed software and branding objects',
        keep: false,
        sentences: [
          "Redistribution and use of this software's name and this software is prohibited.",
          'Redistribution and use of this software and its name is prohibited.',
          "Redistribution of this software and use of this software's name is prohibited.",
        ],
      },
      {
        name: 'exclusive software use',
        keep: false,
        sentences: [
          'Use of this software is permitted only for personal use.',
          'Use of this software is permitted for personal use only.',
          'Use of this software is allowed for personal use only.',
          'Use of this software is only allowed for personal use.',
          'Use of this software is allowed only for personal use.',
          'Distribution of our project is only permitted for internal use.',
        ],
      },
      {
        name: 'nonexclusive software use',
        keep: true,
        sentences: [
          'Use of this software is permitted for personal use.',
          'Use of this software is not only permitted for personal use.',
          'Use of this software have been allowed for personal use.',
        ],
      },
      {
        name: 'qualified exclusive use',
        keep: true,
        sentences: [
          'If use of this software is permitted for personal use only, contact the maintainer.',
          'If use is permitted for personal use, use is permitted only for personal use.',
          'Previously, use of this software was permitted for personal use only.',
          'Use of the bundled dependency is permitted for personal use only.',
          'It is not true that use of this software is permitted for personal use only.',
        ],
      },
      {
        name: 'present-perfect exclusive use',
        keep: false,
        sentences: [
          'Use of this software has been permitted only for personal use.',
          'Use of this software has been allowed for personal use only.',
        ],
      },
      {
        name: 'third-party exclusive use',
        keep: true,
        sentences: [
          'For the bundled dependency, use of this software has been permitted only for personal use.',
        ],
      },
      {
        name: 'exclusive branding use',
        keep: true,
        sentences: [
          "Use of this software's name is permitted for personal use only.",
        ],
      },
    ]

    const boundaryCases = [
      {
        name: 'postposed permission condition cannot hide an earlier prohibition',
        tail: 'Redistribution is prohibited if use is permitted for personal use.',
        keep: false,
      },
      {
        name: 'initial passive condition still governs a permission statement',
        tail: 'If redistribution is prohibited, use is permitted for personal use.',
        keep: true,
      },
      {
        name: 'postposed permission condition keeps passive negation intact',
        tail: 'Redistribution is not prohibited if use is permitted for personal use.',
        keep: true,
      },
      {
        name: 'unfinished comma-and cannot absorb an exclusive use limit',
        tail: 'Use of this software is permitted only for personal use,\nand',
        keep: false,
      },
      {
        name: 'unfinished comma-and leaves a nonexclusive grant nonrestrictive',
        tail: 'Use is permitted for personal use,\nand',
        keep: true,
      },
      {
        name: 'pending passive condition still governs its wrapped main clause',
        tail: 'If redistribution is prohibited,\nCopying is not allowed.',
        keep: true,
      },
      {
        name: 'completed passive condition cannot absorb an independent ban',
        tail: 'If redistribution is prohibited, contact the maintainer\nCopying is not allowed.',
        keep: false,
      },
      {
        name: 'completed compound condition cannot absorb an explicit project limit',
        tail: 'If redistribution is prohibited, and copying is not allowed\nUse of our project is permitted only for personal use.',
        keep: false,
      },
      {
        name: 'completed passive main before an independent ban',
        tail: 'If use is permitted for personal use, use of this software is prohibited\nCopying is not allowed.',
        keep: false,
      },
      {
        name: 'completed passive main with sentence punctuation',
        tail: 'If use is permitted for personal use, use of this software is prohibited.\nCopying is not allowed.',
        keep: false,
      },
      {
        name: 'pure conditional passive main stays qualified',
        tail: 'If use is permitted for personal use, use of this software is prohibited',
        keep: true,
      },
      {
        name: 'completed negated passive main before an independent ban',
        tail: 'If use is permitted for personal use, use of this software is not prohibited\nCopying is not allowed.',
        keep: false,
      },
      {
        name: 'completed branding main before an independent ban',
        tail: "If use is permitted for personal use, use of this software's name is prohibited\nCopying is not allowed.",
        keep: false,
      },
      {
        name: 'pending permission condition still governs its main clause',
        tail: 'If use is permitted for personal use,\nUse is permitted only for personal use.',
        keep: true,
      },
      {
        name: 'pending permission condition still governs a passive main clause',
        tail: 'If use is permitted for personal use,\nCopying is not allowed.',
        keep: true,
      },
      {
        name: 'complete outer denial does not absorb an independent use limit',
        tail: 'It is not true that use is permitted for personal use only\nUse is permitted only for personal use.',
        keep: false,
      },
      {
        name: 'pending condition cannot absorb a later independent ban',
        tail: 'If use is permitted for personal use,\nUse is permitted only for personal use.\nCopying is not allowed.',
        keep: false,
      },
      {
        name: 'permission condition cannot cross a blank paragraph',
        tail: 'If use is permitted for personal use,\n\nUse is permitted only for personal use.',
        keep: false,
      },
      {
        name: 'nonexclusive grant does not absorb an independent use limit',
        tail: 'Use is permitted for personal use\nUse is permitted only for personal use.',
        keep: false,
      },
      {
        name: 'exclusive use limit does not absorb a nonexclusive grant',
        tail: 'Use is permitted only for personal use\nUse is permitted for personal use.',
        keep: false,
      },
      {
        name: 'object-qualified grants remain independent',
        tail: 'Use of this software is permitted for personal use\nUse of this software is permitted only for personal use.',
        keep: false,
      },
      {
        name: 'branding permission does not absorb an independent use limit',
        tail: "Use of this software's name is permitted for personal use\nUse of this software is permitted only for personal use.",
        keep: false,
      },
      {
        name: 'completed conditional permission does not absorb a use limit',
        tail: 'If use is permitted for personal use, contact the maintainer\nUse is permitted only for personal use.',
        keep: false,
      },
      {
        name: 'independent use limit remains separate after a sentence',
        tail: 'Use is permitted for personal use.\nUse is permitted only for personal use.',
        keep: false,
      },
      {
        name: 'independent use limit remains separate after a paragraph',
        tail: 'Use is permitted for personal use\n\nUse is permitted only for personal use.',
        keep: false,
      },
      {
        name: 'third-party permission does not hide an explicit project reset',
        tail: 'For the bundled dependency, use is permitted for personal use\nUse of this project is permitted only for personal use.',
        keep: false,
      },
      {
        name: 'completed condition before an independent line',
        tail: 'If needed, contact the maintainer\nCopying is not allowed.',
        keep: false,
      },
      {
        name: 'completed condition before a contrasting root clause',
        tail: 'If needed, contact the maintainer, but copying is not allowed.',
        keep: false,
      },
      {
        name: 'completed condition before an independent sentence',
        tail: 'If needed, contact the maintainer.\nCopying is not allowed.',
        keep: false,
      },
      {
        name: 'completed condition before an independent paragraph',
        tail: 'If needed, contact the maintainer\n\nCopying is not allowed.',
        keep: false,
      },
      {
        name: 'incomplete condition still governs its wrapped main clause',
        tail: 'If needed,\nCopying is not allowed.',
        keep: true,
      },
      {
        name: 'detached condition cannot cross a blank paragraph',
        tail: 'If\n\nredistribution\nis prohibited.',
        keep: false,
      },
      {
        name: 'detached condition cannot cross sentence punctuation',
        tail: 'If.\nredistribution\nis prohibited.',
        keep: false,
      },
      {
        name: 'both predicates remain inside an unfinished condition',
        tail: 'If redistribution is prohibited but copying is not allowed, contact the maintainer.',
        keep: true,
      },
      {
        name: 'independent ban after a wrapped conditional sentence',
        tail: 'If\nredistribution\nis prohibited, contact the maintainer.\nCopying is not allowed.',
        keep: false,
      },
      {
        name: 'independent ban after a wrapped historical sentence',
        tail: 'Redistribution was prohibited\nin previous versions.\nCopying is not allowed.',
        keep: false,
      },
      {
        name: 'independent ban in the paragraph after pure branding',
        tail: "Redistribution and use of this software's name is prohibited.\n\nCopying is not allowed.",
        keep: false,
      },
      {
        name: 'independent ban after wrapped neither-nor negation',
        tail: 'Redistribution is neither prohibited\nnor forbidden.\nCopying is not allowed.',
        keep: false,
      },
      {
        name: 'independent ban after a wrapped nonexclusive grant',
        tail: 'Use of this software is\npermitted for personal use.\nCopying is not allowed.',
        keep: false,
      },
      {
        name: 'explicit project ban after a third-party qualification',
        tail: 'For the bundled dependency, redistribution is prohibited, but copying of this project is not allowed.',
        keep: false,
      },
    ]

    const commaAndFormats = [
      { name: 'inline', connector: ', and ' },
      { name: 'newline before and', connector: ',\nand ' },
      { name: 'newline after and', connector: ', and\n' },
      { name: 'newlines around and', connector: ',\nand\n' },
    ]

    const commaAndCases = [
      {
        name: 'third-party denial does not hide an earlier passive prohibition',
        tail: 'Redistribution is prohibited, and the bundled dependency is not licensed under MIT.',
        keep: false,
      },
      {
        name: 'negated passive prohibition does not cancel an exclusive limit',
        tail: 'Use of this software is permitted only for personal use, and copying is not prohibited.',
        keep: false,
      },
      {
        name: 'negated passive prohibition remains nonrestrictive',
        tail: 'Redistribution is not prohibited, and the bundled dependency is not licensed under MIT.',
        keep: true,
      },
      {
        name: 'weak passive subject inherits an earlier dependency grant',
        tail: 'Use of the bundled dependency is permitted for personal use, and copying is not allowed.',
        keep: true,
      },
      {
        name: 'conditional passive clause retains its scope',
        tail: 'If redistribution is prohibited, and the bundled dependency is not licensed under MIT, contact the maintainer.',
        keep: true,
      },
      {
        name: 'historical passive clause retains its scope',
        tail: 'Previously, redistribution was prohibited, and the bundled dependency was not licensed under MIT.',
        keep: true,
      },
      {
        name: 'exclusive permission follows a nonexclusive grant',
        tail: 'Use is permitted for personal use, and use of this software is permitted only for personal use.',
        keep: false,
      },
      {
        name: 'nonexclusive grant follows an exclusive permission',
        tail: 'Use of this software is permitted only for personal use, and use is permitted for personal use.',
        keep: false,
      },
      {
        name: 'both permissions are nonexclusive',
        tail: 'Use is permitted for personal use, and use of this software is permitted for personal use.',
        keep: true,
      },
      {
        name: 'both permissions remain under a condition',
        tail: 'If use is permitted for personal use, and use of this software is permitted only for personal use, contact the maintainer.',
        keep: true,
      },
      {
        name: 'both permissions remain under an outer denial',
        tail: 'It is not true that use is permitted for personal use, and use of this software is permitted only for personal use.',
        keep: true,
      },
      {
        name: 'both permissions remain historical',
        tail: 'Previously, use was permitted for personal use, and use of this software was permitted only for personal use.',
        keep: true,
      },
      {
        name: 'both permissions remain in a third-party section',
        tail: 'Third-party notices:\nUse is permitted for personal use, and use of this software is permitted only for personal use.',
        keep: true,
      },
      {
        name: 'object-qualified permissions retain a third-party section',
        tail: 'Third-party notices:\nUse of this software is permitted for personal use, and use of this software is permitted only for personal use.',
        keep: true,
      },
      {
        name: 'branding permission retains the preceding third-party section',
        tail: "Third-party notices:\nUse of this project's name is permitted for personal use, and use is permitted only for personal use.",
        keep: true,
      },
      {
        name: 'third-party exclusive use does not restrict the project',
        tail: 'Use is permitted for personal use, and use of the bundled dependency is permitted only for personal use.',
        keep: true,
      },
      {
        name: 'third-party grant does not hide the earlier project limit',
        tail: 'Use of this software is permitted only for personal use, and use of the bundled dependency is permitted for personal use.',
        keep: false,
      },
      {
        name: 'explicit project scope resets an earlier dependency grant',
        tail: 'Use of the bundled dependency is permitted for personal use, and use of our project is permitted only for personal use.',
        keep: false,
      },
      {
        name: 'weak use subject inherits the preceding dependency',
        tail: 'Use of the bundled dependency is permitted for personal use, and use is permitted only for personal use.',
        keep: true,
      },
    ].flatMap(({ name, tail, keep }) =>
      commaAndFormats.map(({ name: variant, connector }) => ({
        name: `${variant}: ${name}`,
        tail: tail.replace(', and ', connector),
        keep,
      })),
    )

    const firstRestrictions = [
      {
        name: 'FirstRedistributionBan',
        clause: 'Redistribution is prohibited',
      },
      {
        name: 'FirstUseOnly',
        clause: 'Use of this software is permitted only for personal use',
      },
      {
        name: 'FirstCopyingBan',
        clause: 'Copying of this project is not allowed',
      },
    ]

    const benignSecondClauses = [
      {
        name: 'AfterPersonalUse',
        clause: 'use of this software is permitted for personal use.',
      },
      {
        name: 'AfterNotProhibited',
        clause: 'copying is not prohibited.',
      },
      {
        name: 'AfterIf',
        clause:
          'if use is permitted for personal use only, contact the maintainer.',
      },
      {
        name: 'AfterPreviously',
        clause: 'previously, use was permitted for personal use only.',
      },
      {
        name: 'AfterDependencyUseOnly',
        clause:
          'use of the bundled dependency is permitted only for personal use.',
      },
      {
        name: 'AfterBrandingUseOnly',
        clause:
          "use of this software's name is permitted for personal use only.",
      },
      {
        name: 'AfterOuterDenial',
        clause: 'it is not true that use is permitted for personal use only.',
      },
      {
        name: 'AfterDependencyMITDenial',
        clause: 'the bundled dependency is not licensed under MIT.',
      },
    ]

    const restrictionCompositions = firstRestrictions.flatMap(
      ({ name: firstName, clause: first }) =>
        benignSecondClauses.flatMap(({ name: secondName, clause: second }) =>
          commaAndFormats.map(({ name: format, connector }) => ({
            name: `${format}: ${firstName} + ${secondName}`,
            tail: `${first}${connector}${second}`,
          })),
        ),
    )

    const nonexclusiveCompositions = benignSecondClauses.flatMap(
      ({ name: secondName, clause: second }) =>
        commaAndFormats.map(({ name: format, connector }) => ({
          name: `${format}: FirstNonexclusive + ${secondName}`,
          tail: `Use is permitted for personal use${connector}${second}`,
        })),
    )

    const threeClauseCompositions = firstRestrictions.flatMap(
      ({ name, clause }) =>
        [0, 1, 2].flatMap((position) =>
          commaAndFormats.map(({ name: format, connector }) => ({
            name: `${format} / slot ${position + 1} / ${name}`,
            tail:
              Array.from({ length: 3 }, (_, index) =>
                index === position
                  ? clause
                  : 'Use is permitted for personal use',
              ).join(connector) + '.',
          })),
        ),
    )

    const nonexclusiveThreeClauses = commaAndFormats.map(
      ({ name, connector }) => ({
        name,
        tail:
          Array(3).fill('Use is permitted for personal use').join(connector) +
          '.',
      }),
    )

    for (const [path, header] of [
      ['label', 'License: MIT'],
      ['named', 'Licensed under the MIT License.'],
      ['SPDX', 'SPDX-License-Identifier: MIT'],
    ]) {
      describe(path, () => {
        for (const { name, sentences, keep } of softClauses) {
          describe(name, () => {
            it.each(sentences.flatMap(softLineVariants))(
              `${keep ? 'preserves' : 'rejects'} MIT for %j`,
              (tail) => {
                expectClause(`${header}\n${tail}`, keep)
              },
            )
          })
        }

        it.each(boundaryCases)('$name', ({ tail, keep }) => {
          expectClause(`${header}\n${tail}`, keep)
        })

        it.each(commaAndCases)(
          'retains comma-and permission scope: $name',
          ({ tail, keep }) => {
            expectClause(`${header}\n${tail}`, keep)
          },
        )

        it.each(restrictionCompositions)(
          '$name: retains the earlier restriction',
          ({ tail }) => {
            expectClause(`${header}\n${tail}`, false)
          },
        )

        it.each(threeClauseCompositions)(
          'retains a restriction in three clauses: $name',
          ({ tail }) => {
            expectClause(`${header}\n${tail}`, false)
          },
        )

        it.each(nonexclusiveThreeClauses)(
          'keeps three nonexclusive clauses: $name',
          ({ tail }) => {
            expectClause(`${header}\n${tail}`, true)
          },
        )

        it.each(nonexclusiveCompositions)(
          '$name: preserves MIT without an asserted restriction',
          ({ tail }) => {
            expectClause(`${header}\n${tail}`, true)
          },
        )

        it.each([
          'Use is permitted for personal use\nUse is permitted only for personal use.',
          'Use is permitted only for personal use\nUse is permitted for personal use.',
        ])(
          'retains independent permission limits after a blank line: %s',
          (tail) => {
            expectClause(`${header}\n\n${tail}`, false)
          },
        )

        it.each([
          ['only within Taiwan.', false],
          ['within Taiwan.', true],
        ] as const)('retains the soft permission suffix %s', (suffix, keep) => {
          expectClause(
            `${header}\nUse of this software is permitted for personal use\n${suffix}`,
            keep,
          )
        })

        it.each(['\uFE10', '\uFE50', '\uFF0C'])(
          'retains restriction scope across compatibility comma %j',
          (comma) => {
            for (const [before, keep] of [
              ['Redistribution is prohibited', false],
              ['Use of our project is permitted for personal use only', false],
              ['Use of our project is permitted for personal use', true],
            ] as const) {
              expectClause(
                `${header}\n${before}${comma} the bundled dependency is not licensed under MIT.`,
                keep,
              )
            }
            expectClause(
              `${header}\nIf use is permitted for personal use only${comma} contact the maintainer.`,
              true,
            )
            expectClause(
              `${header}\nIf use is permitted for personal use${comma}\nUse is permitted only for personal use.`,
              true,
            )
            expectClause(
              `${header}\nIf use is permitted for personal use${comma} contact the maintainer\nUse is permitted only for personal use.`,
              false,
            )
          },
        )
      })
    }

    it.each([
      {
        name: 'pending passive condition governs the full main clause',
        tail: 'If redistribution is prohibited,\nCopying is not allowed.',
        keep: true,
      },
      {
        name: 'completed passive condition cannot absorb a separate ban',
        tail: 'If redistribution is prohibited, contact the maintainer\nCopying is not allowed.',
        keep: false,
      },
      {
        name: 'completed condition does not absorb a later ban',
        tail: 'If needed, contact the maintainer\nCopying is not allowed.',
        keep: false,
      },
      {
        name: 'mixed software and branding actions stay restrictive',
        tail: "Redistribution of this software and\nuse of this software's name is prohibited.",
        keep: false,
      },
      {
        name: 'exclusive software use stays restrictive',
        tail: 'Use of this software is\npermitted only for personal use.',
        keep: false,
      },
      {
        name: 'shared branding object stays nonrestrictive',
        tail: "Redistribution and use of\nthis software's name is prohibited.",
        keep: true,
      },
      {
        name: 'nonexclusive software use stays nonrestrictive',
        tail: 'Use of this software is\npermitted for personal use.',
        keep: true,
      },
      {
        name: 'conditional exclusive use stays qualified',
        tail: 'If use of this software is\npermitted for personal use only, contact the maintainer.',
        keep: true,
      },
      {
        name: 'pending permission condition governs the full main clause',
        tail: 'If use is permitted for personal use,\nUse is permitted only for personal use.',
        keep: true,
      },
      {
        name: 'completed permission condition cannot absorb a separate ban',
        tail: 'If use is permitted for personal use,\nUse is permitted only for personal use.\nCopying is not allowed.',
        keep: false,
      },
      {
        name: 'conditional passive main cannot absorb a separate ban',
        tail: 'If use is permitted for personal use, use of this software is prohibited\nCopying is not allowed.',
        keep: false,
      },
      {
        name: 'complete conditional passive main remains qualified',
        tail: 'If use is permitted for personal use, use of this software is prohibited',
        keep: true,
      },
      {
        name: 'earlier prohibition remains visible before a permission condition',
        tail: 'Redistribution is prohibited if use is permitted for personal use.',
        keep: false,
      },
      {
        name: 'initial passive condition keeps the permission qualified',
        tail: 'If redistribution is prohibited, use is permitted for personal use.',
        keep: true,
      },
      {
        name: 'later conditional permission cannot erase an exclusive limit',
        tail: 'Use of this software is permitted only for personal use, and if use is permitted for personal use only, contact the maintainer.',
        keep: false,
      },
      {
        name: 'later historical permission cannot erase a passive prohibition',
        tail: 'Redistribution is prohibited, and previously, use was permitted for personal use only.',
        keep: false,
      },
      {
        name: 'nonexclusive grant and conditional permission stay nonrestrictive',
        tail: 'Use is permitted for personal use, and if use is permitted for personal use only, contact the maintainer.',
        keep: true,
      },
    ])('retains full MIT body scope: $name', ({ tail, keep }) => {
      expectClause(`${requiredLicenseText('MIT')}\n\n${tail}`, keep)
    })
  })

  describe('review follow-up same-license full-body denials', () => {
    for (const [licenseId, deniedName, otherName] of [
      ['MIT', 'MIT', 'MIT-0'],
      ['MIT', 'Expat', 'Apache-2.0'],
      ['MIT-0', 'MIT-0', 'MIT'],
      ['ISC', 'ISC', 'MIT'],
      ['Apache-2.0', 'Apache License 2.0', 'MIT'],
    ]) {
      for (const prefix of [
        '',
        `SPDX-License-Identifier: ${licenseId}\n\n`,
        `License: ${licenseId}\n\n`,
      ]) {
        describe(`${licenseId} as ${deniedName} after ${prefix || 'no header'}`, () => {
          for (const position of ['before', 'after']) {
            const inputWith = (statement: string): string =>
              prefix +
              (position === 'before'
                ? `${statement}\n\n${requiredLicenseText(licenseId)}`
                : `${requiredLicenseText(licenseId)}\n\n${statement}`)

            it(`rejects its own denial ${position} the body`, () => {
              const response = rankLicenses(
                inputWith(`This project is not licensed under ${deniedName}.`),
                licenses,
                { includeDiffs: false },
              )
              expect(response.results).toHaveLength(0)
            })

            it.each([
              `This project is not licensed under ${otherName}.`,
              `It is not true that this project is not licensed under ${deniedName}.`,
              `If this project is not licensed under ${deniedName}, contact the maintainer.`,
              `The bundled dependency is not licensed under ${deniedName}.`,
              `Previously, this project was not licensed under ${deniedName}.`,
            ])(
              `preserves a qualified denial ${position} the body: %s`,
              (tail) => {
                const response = rankLicenses(inputWith(tail), licenses, {
                  includeDiffs: false,
                })
                expect(response.results[0]).toMatchObject({ licenseId })
                expect(response.results[0]?.confidence).not.toBe('Unknown')
              },
            )
          }
        })
      }
    }
  })

  it('rejects restrictive tails after filled third-party full-body notices', () => {
    const bsd2 = (byId.get('BSD-2-Clause') || '').replace(
      '<year> <owner>',
      '2026 Example Corp',
    )
    const response = rankLicenses(
      'License: MIT' +
        String.fromCharCode(10, 10) +
        'Third-party notices' +
        String.fromCharCode(10, 10) +
        bsd2 +
        String.fromCharCode(10, 10) +
        'This project is confidential.',
      licenses,
      { includeDiffs: false },
    )

    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('conflicts')
  })
})

describe('complete canonical bodies with wrapped license label words', () => {
  function wrappedBody(licenseId: string): string {
    const text = requiredLicenseText(licenseId)
    expect(text).toContain('accept this license.')
    return text.replace('accept this license.', 'accept this\nlicense.')
  }

  for (const licenseId of ['MS-PL', 'Artistic-2.0']) {
    for (const prefix of ['', `SPDX-License-Identifier: ${licenseId}\n\n`]) {
      it(`preserves the original ${licenseId} body after ${prefix || 'no header'}`, () => {
        const response = rankLicenses(
          prefix + requiredLicenseText(licenseId),
          licenses,
          { includeDiffs: false },
        )
        expect(response.results[0]).toMatchObject({
          licenseId,
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
      })

      it(`preserves a wrapped ${licenseId} body after ${prefix || 'no header'}`, () => {
        const response = rankLicenses(
          prefix + wrappedBody(licenseId),
          licenses,
          {
            includeDiffs: false,
          },
        )
        expect(response.results[0]).toMatchObject({
          licenseId,
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
        expect(response.message).not.toContain('conflicts')
      })
    }
  }

  it('preserves the wrapped MS-PL body with CRLF line endings', () => {
    const response = rankLicenses(
      wrappedBody('MS-PL').replaceAll('\n', '\r\n'),
      licenses,
      { includeDiffs: false },
    )
    expect(response.results[0]).toMatchObject({
      licenseId: 'MS-PL',
      confidence: 'Exact',
      flags: { needsManualReview: false },
    })
  })

  for (const prefix of ['', 'SPDX-License-Identifier: MS-PL\n\n']) {
    for (const position of ['before', 'after']) {
      it.each([
        'License: proprietary',
        'License:\ninternal use only',
        'Current license: non-commercial',
      ])(
        `retains a real label ${position} the complete body after ${prefix || 'no header'}: %s`,
        (label) => {
          const body = wrappedBody('MS-PL')
          const input =
            prefix +
            (position === 'before'
              ? `${label}\n\n${body}`
              : `${body}\n\n${label}`)
          const response = rankLicenses(input, licenses, {
            includeDiffs: false,
          })
          expect(response.results).toHaveLength(0)
          expect(response.message).toContain('conflicts')
        },
      )
    }
  }

  it.each(['before', 'after'])(
    'retains a real label on the same line %s the complete body',
    (position) => {
      const body = wrappedBody('MS-PL').trim()
      const input =
        position === 'before'
          ? `License: proprietary. ${body}`
          : `${body} License: proprietary.`
      const response = rankLicenses(input, licenses, { includeDiffs: false })
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('conflicts')
    },
  )

  it.each(['incomplete', 'modified'])(
    'does not exclude a label-like line inside an %s body',
    (kind) => {
      const body = wrappedBody('MS-PL')
      const altered =
        kind === 'incomplete'
          ? body.slice(0, requiredIndex(body, '3.  Conditions and Limitations'))
          : body.replace('worldwide', 'regional')
      const response = rankLicenses(
        `SPDX-License-Identifier: MS-PL\n\n${altered}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results).toHaveLength(0)
      expect(response.message).toContain('conflicts')
    },
  )

  it('retains a restrictive label inserted inside an otherwise canonical body', () => {
    const body = wrappedBody('MS-PL').replace(
      '1.  Definitions',
      'License: proprietary\n\n1.  Definitions',
    )
    const response = rankLicenses(
      `SPDX-License-Identifier: MS-PL\n\n${body}`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results).toHaveLength(0)
    expect(response.message).toContain('conflicts')
  })
})

describe('review follow-up SPDX rights denials', () => {
  const restrictions = [
    'It is not true that you may copy this software.',
    'It is false that you may distribute this software.',
    'The claim that you may copy this software is false.',
    'You are not allowed to distribute this software.',
    'You are not permitted to redistribute this software.',
    'You are not allowed to use this software.',
    'It is incorrect that this software can be copied.',
    "It isn't true that you can modify this software.",
    'The statement that this software may be redistributed is not true.',
    'It is not true that you may copy this software and you may distribute this software.',
    'You are not permitted to reverse engineer main project source code.',
  ]
  const contexts = [
    {
      name: 'SPDX body',
      wrap: (text: string) => `SPDX-License-Identifier: MIT\n${text}`,
    },
    {
      name: 'license title',
      wrap: (text: string) => `MIT License\n${text}`,
    },
    {
      name: 'trailing source comment',
      wrap: (text: string) =>
        `/* SPDX-License-Identifier: MIT */\nconst value = 1; /* ${text} */`,
    },
    {
      name: 'complete MIT body',
      wrap: (text: string) => `${requiredLicenseText('MIT')}\n${text}`,
    },
  ]
  for (const { name, wrap } of contexts) {
    it.each(restrictions)(`rejects a restriction in ${name}: %s`, (text) => {
      const response = rankLicenses(wrap(text), licenses, {
        includeDiffs: false,
      })
      expect(response.results).toHaveLength(0)
      expect(response.message).toMatch(/conflicts|Unknown:/)
    })
  }

  it.each([
    'It is not true that you must not copy this software.',
    'The claim that you must not distribute this software is false.',
    'You are allowed to distribute this software.',
    'You are not only allowed to distribute this software.',
    'If you are not allowed to distribute this software, contact the maintainer.',
    'Previously, you were not allowed to distribute this software.',
    'The claim that you are not allowed to distribute this software is false.',
    'You are not allowed to modify this software cache.',
    'You are not allowed to copy this buffer.',
    'It is not true that you are not allowed to distribute this software.',
    'If you are not allowed to copy this software and you are not permitted to distribute this software, contact the maintainer.',
    'The claim that you are not allowed to copy this software and you are not permitted to distribute this software is false.',
    'If it is not true that you may copy this software, contact the maintainer.',
    'Previously, it was not true that you may copy this software.',
    'It is not true that you may modify this software cache.',
    'It is not true that you may copy this buffer.',
    'Third-party notices:\nIt is not true that you may copy this software.',
    'Third-party notices:\nYou are not allowed to distribute this software.',
  ])('preserves a nonrestrictive SPDX control: %s', (text) => {
    const response = rankLicenses(
      `SPDX-License-Identifier: MIT\n${text}`,
      licenses,
      {
        includeDiffs: false,
      },
    )
    expect(response.results[0]?.licenseId).toBe('MIT')
    expect(response.results[0]?.confidence).toBe('Exact')
  })

  it.each([
    'If you are not allowed to copy this software, you are not allowed to distribute this software.',
    'You are not allowed to copy this software and you are not permitted to distribute this software.',
    'It is not true that you must not copy this software. You are not allowed to distribute this software.',
  ])('retains an asserted main clause or continuation: %s', (text) => {
    expect(
      rankLicenses(`SPDX-License-Identifier: MIT\n${text}`, licenses, {
        includeDiffs: false,
      }).results,
    ).toHaveLength(0)
  })
})

describe('review follow-up SPDX rights denial boundaries', () => {
  it.each([
    'If\nyou are not allowed to distribute this software, contact the author.',
    'It is not true that\nyou are not allowed to distribute this software.',
    'You are not allowed to modify this software cache.',
  ])('preserves complete-body permission boundaries: %s', (text) => {
    const response = rankLicenses(
      requiredLicenseText('MIT') + '\n' + text,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Likely',
    })
  })

  it('retains an asserted permission denial after a wrapped condition', () => {
    const input =
      requiredLicenseText('MIT') +
      '\nIf you are not allowed to copy this software,\nyou are not allowed to distribute this software.'
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results,
    ).toHaveLength(0)
  })

  const wraps = [
    (text: string) => `SPDX-License-Identifier: MIT\n${text}`,
    (text: string) =>
      `/* ${requiredLicenseText('MIT')} */\nconst value = 1; /* ${text} */`,
  ]
  for (const [index, wrap] of wraps.entries()) {
    it.each([
      'You are not allowed to distribute this software to third parties.',
      'You are not allowed to distribute this software in binary form.',
      'You are not allowed to distribute this software, please contact the author.',
      'The claim that you may copy this software and you may distribute this software is false.',
      'The claim that this software may be copied or this software may be distributed is incorrect.',
      'The claim that this software may be copied for personal use is false.',
      'The claim that you may copy this software for non-commercial use is false.',
      'The claim that this software may be copied for non-profit use is false.',
      'It is not true that you may copy this software for non-commercial use.',
    ])(`retains a complete rights denial ${index}: %s`, (text) => {
      expect(
        rankLicenses(wrap(text), licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    })
  }

  for (const header of [
    'SPDX-License-Identifier: MIT',
    requiredLicenseText('MIT'),
  ]) {
    it.each([
      'You are not allowed to distribute this software.',
      'It is not true that you may copy this software.',
      'The claim that you may copy this software is false.',
      'Copyright (c) 2026 Example Authors\nYou are not allowed to distribute this software.',
      'Copyright (c) 2026 Example Authors\nThe claim that you may copy this software\nand you may distribute this software is false.',
    ])('preserves weak rights objects in third-party notices: %s', (text) => {
      const response = rankLicenses(
        `${header}\nThird-party notices:\n${text}`,
        licenses,
        {
          includeDiffs: false,
        },
      )
      expect(response.results[0]?.licenseId).toBe('MIT')
      expect(response.results[0]?.confidence).toBe(
        header === 'SPDX-License-Identifier: MIT' ? 'Exact' : 'Likely',
      )
    })
    it.each([
      'You are not allowed to distribute this software, please contact the author.',
      'You are not allowed to distribute this software: please contact the author.',
      'You are not allowed to distribute this software (please contact the author).',
      'You are not allowed to distribute this software to third parties, please contact the author.',
      'If you are not allowed to distribute this software, please contact the author.',
    ])('keeps a qualified third-party rights denial in scope: %s', (text) => {
      const response = rankLicenses(
        `${header}\nThird-party notices:\n${text}`,
        licenses,
        { includeDiffs: false },
      )
      expect(response.results[0]?.licenseId).toBe('MIT')
      expect(response.results[0]?.confidence).toBe(
        header === 'SPDX-License-Identifier: MIT' ? 'Exact' : 'Likely',
      )
    })
    it.each([
      'You are not allowed to distribute this project.',
      'It is not true that you may copy this project.',
      'You are not allowed to distribute this project, please contact the author.',
      'You are not allowed to distribute this project (please contact the author).',
      'You are not allowed to distribute this software, but this project is proprietary.',
      'Copyright (c) 2026 Example Authors\nYou are not allowed to distribute this project.',
      'Copyright (c) 2026 Example Authors\nThe claim that you may copy this project\nand you may distribute this project is false.',
    ])('does not hide an explicit project rights denial: %s', (text) => {
      expect(
        rankLicenses(`${header}\nThird-party notices:\n${text}`, licenses, {
          includeDiffs: false,
        }).results,
      ).toHaveLength(0)
    })
  }

  it.each([
    'If you are not allowed to distribute this software to third parties, contact the author.',
    'It is not true that you are not allowed to distribute this software to third parties.',
    'The claim that you are not allowed to distribute this software to third parties is false.',
    'You are not allowed to distribute this software cache to third parties.',
    'The claim that you may copy this software and you may distribute this buffer is false.',
  ])(
    'does not turn a qualified or non-software statement into a restriction: %s',
    (text) => {
      expect(
        rankLicenses(`SPDX-License-Identifier: MIT\n${text}`, licenses, {
          includeDiffs: false,
        }).results[0]?.confidence,
      ).toBe('Exact')
    },
  )
})

describe('review follow-up SPDX coordinated denial boundaries', () => {
  for (const context of ['spdx', 'source', 'body']) {
    const wrap = (text: string) =>
      context === 'source'
        ? `/* SPDX-License-Identifier: MIT */\nconst value = 1; /* ${text} */`
        : `${context === 'body' ? requiredLicenseText('MIT') : 'SPDX-License-Identifier: MIT'}\n${text}`
    const expectedConfidence = context === 'body' ? 'Likely' : 'Exact'

    for (const metadata of [
      'Copyright (c) 2026 Example Authors',
      'SPDX-FileCopyrightText: 2026 Example Authors',
      'MIT License',
      'You may use this software.',
      'You may use\nthis software.',
      'You\nmay\nuse\nthis\nsoftware.',
      'This software\nmay be used.',
      'This\nsoftware\nmay\nbe\nused.',
      'If you use\nthis software, contact the author.',
    ]) {
      it(`ends a denied grant before independent content (${context}): ${metadata}`, () => {
        const text =
          'The claim that you may copy this software\nand you may distribute this software is false\n' +
          metadata
        expect(
          rankLicenses(wrap(text), licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      })

      it(`ends a negated prohibition before independent content (${context}): ${metadata}`, () => {
        const text =
          'It is not true that you are not allowed to copy this software\nand you are not permitted to distribute this software\n' +
          metadata
        expect(
          rankLicenses(wrap(text), licenses, { includeDiffs: false }).results[0]
            ?.confidence,
        ).toBe(expectedConfidence)
      })
    }

    it(`keeps an open negation prefix with its rights group (${context})`, () => {
      const text =
        'It is not true that\nyou are not allowed to copy this software\nand you are not permitted to distribute this software\nYou may use this software.'
      expect(
        rankLicenses(wrap(text), licenses, { includeDiffs: false }).results[0]
          ?.confidence,
      ).toBe(expectedConfidence)
    })

    it(`keeps an open denied claim with its rights group (${context})`, () => {
      const text =
        'The claim that\nyou may copy this software\nand you may distribute this software is false\nYou may use this software.'
      expect(
        rankLicenses(wrap(text), licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    })

    it(`preserves an independent restriction after a negated group (${context})`, () => {
      const text =
        'It is not true that you are not allowed to copy this software\nand you are not permitted to distribute this software\nYou are not permitted to modify this project.'
      expect(
        rankLicenses(wrap(text), licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    })

    for (const count of [3, 40]) {
      it(`preserves ${count} independent wrapped negated groups (${context})`, () => {
        const text =
          Array.from(
            { length: count },
            () =>
              'It is not true that you are not allowed to copy this software\nand you are not permitted to distribute this software\nYou may use\nthis software',
          ).join('\n') + '.'
        expect(
          rankLicenses(wrap(text), licenses, { includeDiffs: false }).results[0]
            ?.confidence,
        ).toBe(expectedConfidence)
      })
    }

    it(`retains a later denied grant after independent wrapped groups (${context})`, () => {
      const text =
        Array.from(
          { length: 3 },
          () =>
            'It is not true that you are not allowed to copy this software\nand you are not permitted to distribute this software\nYou may use\nthis software',
        ).join('\n') +
        '\nThe claim that you may copy this software\nand you may distribute this software is false.'
      expect(
        rankLicenses(wrap(text), licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    })

    for (const conjunction of [' and ', ' and\n', '\nand ', '\nand\n']) {
      it(`preserves a negated group around a wrapped conjunction (${context}): ${JSON.stringify(conjunction)}`, () => {
        const text =
          'It is not true that you are not allowed to copy this software' +
          conjunction +
          'you are not permitted to distribute this software.'
        expect(
          rankLicenses(wrap(text), licenses, { includeDiffs: false }).results[0]
            ?.confidence,
        ).toBe(expectedConfidence)
      })

      it(`preserves a denied grant around a wrapped conjunction (${context}): ${JSON.stringify(conjunction)}`, () => {
        const text =
          'The claim that you may copy this software' +
          conjunction +
          'you may distribute this software is false.'
        expect(
          rankLicenses(wrap(text), licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      })

      it(`does not transfer a restriction to another object (${context}): ${JSON.stringify(conjunction)}`, () => {
        const text =
          'Third-party notices:\nYou are not allowed to copy this software' +
          conjunction +
          'you may distribute our software.'
        expect(
          rankLicenses(wrap(text), licenses, { includeDiffs: false }).results[0]
            ?.confidence,
        ).toBe(expectedConfidence)
      })

      it(`retains the directly restricted project object (${context}): ${JSON.stringify(conjunction)}`, () => {
        const text =
          'Third-party notices:\nYou are not allowed to copy our software' +
          conjunction +
          'you may distribute this software.'
        expect(
          rankLicenses(wrap(text), licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      })

      it(`does not transfer a later restriction to an earlier object (${context}): ${JSON.stringify(conjunction)}`, () => {
        const text =
          'Third-party notices:\nYou may distribute our software' +
          conjunction +
          'you are not allowed to copy this software.'
        expect(
          rankLicenses(wrap(text), licenses, { includeDiffs: false }).results[0]
            ?.confidence,
        ).toBe(expectedConfidence)
      })

      it(`retains a later directly restricted project object (${context}): ${JSON.stringify(conjunction)}`, () => {
        const text =
          'Third-party notices:\nYou may distribute this software' +
          conjunction +
          'you are not allowed to copy our software.'
        expect(
          rankLicenses(wrap(text), licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      })
    }
  }
})

describe('review follow-up SPDX opaque rights boundaries', () => {
  for (const context of ['spdx', 'source', 'body']) {
    const wrap = (text: string) =>
      context === 'source'
        ? `/* SPDX-License-Identifier: MIT */\nconst value = 1; /* ${text} */`
        : `${context === 'body' ? requiredLicenseText('MIT') : 'SPDX-License-Identifier: MIT'}\n${text}`
    const expectedConfidence = context === 'body' ? 'Likely' : 'Exact'

    it.each([3, 40])(
      `preserves %i independent opaque and negated groups (${context})`,
      (count) => {
        const text = Array.from(
          { length: count },
          () =>
            'You are not allowed to modify this software cache\nIt is not true that you are not allowed to copy this software\nand you are not permitted to distribute this software',
        ).join('\n')
        expect(
          rankLicenses(wrap(text + '.'), licenses, { includeDiffs: false })
            .results[0]?.confidence,
        ).toBe(expectedConfidence)
        expect(
          rankLicenses(
            wrap(
              text +
                '\nThe claim that you may copy this software\nand you may distribute this software is false.',
            ),
            licenses,
            { includeDiffs: false },
          ).results,
        ).toHaveLength(0)
      },
    )

    for (const prefix of [
      'You are not allowed to modify this software cache',
      'You are not allowed to modify this software\ncache',
      'The claim that you may modify this software cache is false',
      'It is false that you may modify this software cache',
      'You are not allowed to copy this buffer',
      'You are allowed to distribute this software',
      'The claim that you may copy this buffer is false',
      'It is false that you may copy this buffer',
      'You may copy this buffer',
      'You are not allowed to copy\nthis buffer',
      'It is false that you may\ncopy this buffer',
      'It is false that\nyou may copy this buffer',
      'The claim that\nyou may copy this buffer is false',
      'Previously you may copy this buffer',
      'Previously\nyou may copy this buffer',
      'If you may copy this buffer, contact the author',
      'If you may copy this buffer,',
      'If\nyou may copy this buffer,\ncontact the author',
    ]) {
      it(`retains a negated group after an implementation object (${context}): ${prefix}`, () => {
        const text =
          prefix +
          '\nIt is not true that you are not allowed to copy this software\nand you are not permitted to distribute this software.'
        expect(
          rankLicenses(wrap(text), licenses, { includeDiffs: false }).results[0]
            ?.confidence,
        ).toBe(expectedConfidence)
      })

      it.each([
        'The claim that you may copy this software\nand you may distribute this software is false.',
        'It is false that you may\ncopy this software.',
      ])(
        `finds a denied grant after ${JSON.stringify(prefix)} (${context}): %s`,
        (tail) => {
          expect(
            rankLicenses(wrap(prefix + '\n' + tail), licenses, {
              includeDiffs: false,
            }).results,
          ).toHaveLength(0)
        },
      )
    }

    it.each([
      'If',
      'Previously',
      'Assuming',
      'Previously\nIf',
      'If\nPreviously',
    ])(
      `preserves an open qualifier before a wrapped claim (${context}): %s`,
      (prefix) => {
        const text = prefix + '\nIt is false that you may\ncopy this software.'
        expect(
          rankLicenses(wrap(text), licenses, { includeDiffs: false }).results[0]
            ?.confidence,
        ).toBe(expectedConfidence)
      },
    )

    it.each([
      'cache and you may use this software.',
      'buffer and you may use this software.',
      'cache and this software may be used.',
      'cache and you may\nuse this software.',
      'cache and you are not allowed to copy this buffer.',
      'cache and you are not allowed to modify this software cache.',
      'cache and if you are not allowed to copy this software, contact the author.',
    ])(
      `retains an object tail before another clause (${context}): %s`,
      (tail) => {
        const text = 'You are not allowed to modify this software\n' + tail
        for (const input of [text, text.replaceAll('\n', ' ')]) {
          expect(
            rankLicenses(wrap(input), licenses, { includeDiffs: false })
              .results[0]?.confidence,
          ).toBe(expectedConfidence)
        }
      },
    )

    it.each([
      'You are not allowed to modify this software\nand you may use this software.',
      'You are not allowed to modify this software.\nCache and you may use this software.',
      'You are not allowed to modify this software\ncache and you are not allowed to copy this software.',
    ])(`preserves an actual software restriction (${context}): %s`, (text) => {
      expect(
        rankLicenses(wrap(text), licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    })
  }
})

describe('review follow-up SPDX rights adverbs', () => {
  for (const context of ['spdx', 'source', 'body']) {
    const wrap = (text: string) =>
      context === 'source'
        ? `/* SPDX-License-Identifier: MIT */\nconst value = 1; /* ${text} */`
        : `${context === 'body' ? requiredLicenseText('MIT') : 'SPDX-License-Identifier: MIT'}\n${text}`
    const expectedConfidence = context === 'body' ? 'Likely' : 'Exact'

    it.each([
      'You are not allowed to use this software commercially.',
      'You are not permitted to distribute this software publicly.',
      'It is not true that you may use this software commercially.',
      'The claim that you may distribute this software publicly is false.',
      'Third-party notices:\nYou are not allowed to use our software commercially.',
      'Third-party notices:\nIt is false that you may distribute our software publicly.',
      'You are not allowed to use this software\ncommercially.',
      'The claim that you are not allowed to use this software commercially is false. You are not allowed to distribute this software publicly.',
    ])(`retains an adverb-qualified restriction (${context}): %s`, (text) => {
      expect(
        rankLicenses(wrap(text), licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    })

    it.each([
      'It is not true that you are not allowed to use this software commercially.',
      'The claim that you are not allowed to distribute this software publicly is false.',
      'If you are not allowed to use this software commercially, contact the author.',
      'Previously you are not allowed to use this software commercially.',
      'Third-party notices:\nYou are not allowed to use this software commercially.',
      'Third-party notices:\nIt is false that you may distribute this software publicly.',
      'You are not allowed to modify this software assembly.',
      'You are not allowed to copy this software family.',
      'You are not allowed to modify this software cache commercially.',
      'It is not true that you may modify this software cache commercially.',
      'The claim that you are not allowed to use this software commercially\nand you are not allowed to distribute this software publicly is false.',
    ])(
      `preserves scope and implementation objects (${context}): %s`,
      (text) => {
        expect(
          rankLicenses(wrap(text), licenses, { includeDiffs: false }).results[0]
            ?.confidence,
        ).toBe(expectedConfidence)
      },
    )
  }
})

describe('review follow-up SPDX rights object scope', () => {
  for (const context of ['spdx', 'source', 'body']) {
    const wrap = (text: string) =>
      context === 'source'
        ? `/* SPDX-License-Identifier: MIT */\nconst value = 1; /* ${text} */`
        : `${context === 'body' ? requiredLicenseText('MIT') : 'SPDX-License-Identifier: MIT'}\n${text}`
    const expectedConfidence = context === 'body' ? 'Likely' : 'Exact'

    it.each([
      'You are not allowed to modify this software',
      'It is false that you may modify this software',
    ])(
      `does not merge copyright into a rights object (${context}): %s`,
      (text) => {
        expect(
          rankLicenses(
            wrap(text + '\nCopyright (c) 2026 Example Authors'),
            licenses,
            { includeDiffs: false },
          ).results,
        ).toHaveLength(0)
      },
    )

    it.each([
      'You are not allowed to distribute this software with our software.',
      'You are not allowed to use this software in our project.',
      'It is not true that you may use this software in our project.',
      'The claim that you may distribute this software with our software is false.',
      'You are not allowed to use this software in our project.\nYou are not permitted to copy this software.',
      'If you are not allowed to use our software with this software, contact the author.',
    ])(
      `keeps a third-party rights object distinct from its complement (${context}): %s`,
      (text) => {
        expect(
          rankLicenses(wrap('Third-party notices:\n' + text), licenses, {
            includeDiffs: false,
          }).results[0]?.confidence,
        ).toBe(expectedConfidence)
      },
    )

    it.each([
      'You are not allowed to distribute our software with this software.',
      'You are not allowed to use our project with this software.',
      'It is not true that you may use our software with this software.',
      'The claim that you may distribute our software with this software is false.',
      'You are not allowed to use this software in our project.\nThis project is proprietary.',
    ])(
      `keeps a project rights object distinct from its complement (${context}): %s`,
      (text) => {
        expect(
          rankLicenses(wrap('Third-party notices:\n' + text), licenses, {
            includeDiffs: false,
          }).results,
        ).toHaveLength(0)
      },
    )
  }
})

describe('review follow-up SPDX rights clause boundaries', () => {
  for (const context of ['spdx', 'source', 'body']) {
    const wrap = (text: string) =>
      context === 'source'
        ? `/* SPDX-License-Identifier: MIT */\nconst value = 1; /* ${text} */`
        : `${context === 'body' ? requiredLicenseText('MIT') : 'SPDX-License-Identifier: MIT'}\n${text}`
    const expectedConfidence = context === 'body' ? 'Likely' : 'Exact'

    it.each([
      'It is not true that you may copy this software in binary form only for personal use.',
      'It is not true that this software may be copied in binary form only for personal use.',
      'The claim that you may copy this software in binary form only for personal use is false.',
      'It is not true that you may copy this software in binary form for personal use only.',
      'It is not true that you may copy this software in binary form only for personal use within the organization.',
    ])(
      `keeps a denied exclusive grant nonrestrictive (${context}): %s`,
      (text) => {
        expect(
          rankLicenses(wrap(text), licenses, { includeDiffs: false }).results[0]
            ?.confidence,
        ).toBe(expectedConfidence)
      },
    )

    it.each([
      'It is not true that you may copy this software in binary form for personal use.',
      'It is not true that you may copy this software in binary form not only for personal use.',
      'It is not true that you may copy this software in binary form for personal use within only licensed environments.',
      'You are not allowed to copy this software in binary form only for personal use.',
    ])(
      `retains an asserted denial with a complement (${context}): %s`,
      (text) => {
        expect(
          rankLicenses(wrap(text), licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      },
    )

    it.each([
      'You are not allowed to modify this software\ncache.',
      'You are not allowed to modify this software\ncache entries.',
      'It is false that you may modify this software\ncache.',
      'The claim that you may modify this software\ncache is false.',
      'You are not allowed to copy this software\nbuffer.',
    ])(
      `keeps a wrapped implementation object intact (${context}): %s`,
      (text) => {
        for (const input of [text, text.replaceAll('\n', ' ')]) {
          expect(
            rankLicenses(wrap(input), licenses, { includeDiffs: false })
              .results[0]?.confidence,
          ).toBe(expectedConfidence)
        }
      },
    )

    for (const prefix of ['If', 'Assuming', 'Previously']) {
      it(`keeps a long wrapped qualifier (${context}, ${prefix})`, () => {
        const text =
          `${prefix} ` +
          Array.from(
            { length: 40 },
            () => 'you are not allowed to copy this software',
          ).join('\nand ') +
          (prefix === 'Previously' ? '.' : ', contact the author.')
        for (const input of [text, text.replaceAll('\n', ' ')]) {
          expect(
            rankLicenses(wrap(input), licenses, { includeDiffs: false })
              .results[0]?.confidence,
          ).toBe(expectedConfidence)
        }
      })
    }

    it.each([
      'You are not allowed to modify this software.\nCache updates are available.',
      'You are not allowed to modify this software\n\ncache.',
      'You are not allowed to modify this software\nThis project is proprietary.',
      'You are not allowed to modify this software\nMIT',
      'You are not allowed to modify this software\nProprietary',
      'If you are not allowed to copy this software\nand you are not permitted to distribute this software,\nyou are not permitted to modify this project.',
    ])(`preserves an independent restriction (${context}): %s`, (text) => {
      expect(
        rankLicenses(wrap(text), licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    })
  }
})

describe('review follow-up SPDX denial layout', () => {
  for (const wrap of [
    (text: string) => `SPDX-License-Identifier: MIT\n${text}`,
    (text: string) =>
      `/* SPDX-License-Identifier: MIT */\nconst value = 1; /* ${text} */`,
  ]) {
    for (const prefix of [
      'Copyright (c) 2026 Example Authors',
      'Example Software',
      'Project terms',
      'Some preparatory note',
      'It is an introductory note',
    ]) {
      it(`keeps a preamble before a wrapped negated prohibition: ${prefix}`, () => {
        const text =
          prefix +
          '\nIt is not true that you are not allowed to copy this software\nand you are not permitted to distribute this software.'
        expect(
          rankLicenses(wrap(text), licenses, { includeDiffs: false }).results[0]
            ?.confidence,
        ).toBe('Exact')
      })

      it(`keeps a preamble before a wrapped denied grant: ${prefix}`, () => {
        const text =
          prefix +
          '\nThe claim that you may copy this software\nand you may distribute this software is false.'
        expect(
          rankLicenses(wrap(text), licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      })
    }

    it.each([
      'It is false that you may\ncopy this software.',
      'It is incorrect that this software\ncan be copied.',
      'It is false\nthat you may copy this software.',
      'It is incorrect\nthat this software can be copied.',
    ])(
      'retains a false or incorrect grant split inside a clause: %s',
      (text) => {
        for (const input of [text, text.replaceAll('\n', ' ')]) {
          expect(
            rankLicenses(wrap(input), licenses, { includeDiffs: false })
              .results,
          ).toHaveLength(0)
        }
      },
    )

    it.each(['If', 'Previously', 'Assuming'])(
      'does not discard a qualifier before a wrapped claim: %s',
      (prefix) => {
        const text = prefix + '\nIt is false that you may\ncopy this software.'
        expect(
          rankLicenses(wrap(text), licenses, { includeDiffs: false }).results[0]
            ?.confidence,
        ).toBe('Exact')
      },
    )

    it('preserves a restrictive preamble before a negated prohibition', () => {
      const text =
        'This project is proprietary\nIt is not true that you are not allowed to copy this software\nand you are not permitted to distribute this software.'
      expect(
        rankLicenses(wrap(text), licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    })

    it.each(['software', 'project'])(
      'preserves third-party ownership across a preamble: %s',
      (target) => {
        const text =
          'Third-party notices:\nCopyright (c) 2026 Example Authors\n' +
          `The claim that you may copy this ${target}\nand you may distribute this ${target} is false.`
        const response = rankLicenses(wrap(text), licenses, {
          includeDiffs: false,
        })
        if (target === 'software')
          expect(response.results[0]?.confidence).toBe('Exact')
        else expect(response.results).toHaveLength(0)
      },
    )

    it('finds a complete denial after many preamble lines', () => {
      const preamble = 'Copyright (c) 2026 Example Authors\n'.repeat(40)
      const grants = Array.from(
        { length: 40 },
        () => 'you may copy this software',
      ).join('\nand ')
      const text = `${preamble}The claim that\n${grants}\nis false.`
      expect(
        rankLicenses(wrap(text), licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    })
  }

  for (const wrap of [
    (text: string) => `SPDX-License-Identifier: MIT\n${text}`,
    (text: string) =>
      `/* SPDX-License-Identifier: MIT */\nconst value = 1; /* ${text} */`,
  ]) {
    it.each([
      'It is not true that you are not allowed to copy this software\nand you are not permitted to distribute this software.',
      'It is false that you are not allowed to copy this software\nand you are not permitted to distribute this software.',
      'It is incorrect that you must not copy this software\nand you must not distribute this software.',
      "It isn't true that this software must not be copied\nand this software must not be distributed.",
      'It was not true that you are not allowed to copy this software\nand you are not permitted to distribute this software.',
      'It is not true\nthat you are not allowed to copy this software\nand you are not permitted to distribute this software.',
      'It is not true that\n' +
        Array.from(
          { length: 40 },
          () => 'you are not allowed to copy this software',
        ).join('\nand ') +
        '.',
    ])('retains outer negation across wrapped prohibitions: %s', (text) => {
      for (const input of [text, text.replaceAll('\n', ' ')]) {
        expect(
          rankLicenses(wrap(input), licenses, { includeDiffs: false })
            .results[0]?.confidence,
        ).toBe('Exact')
      }
    })

    it.each(['.\n', '\n\n', ':\n'])(
      'does not carry outer negation across a boundary: %j',
      (boundary) => {
        const text =
          'It is not true that you are not allowed to copy this software' +
          boundary +
          'You are not permitted to distribute this software.'
        expect(
          rankLicenses(wrap(text), licenses, { includeDiffs: false }).results,
        ).toHaveLength(0)
      },
    )
  }

  it('retains a complete wrapped claim beyond a fixed word window', () => {
    const grants = Array.from(
      { length: 40 },
      () => 'you may copy this software',
    ).join('\nand ')
    const input = `SPDX-License-Identifier: MIT\nThe claim that\n${grants}\nis false.`
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results,
    ).toHaveLength(0)
  })

  it('preserves a long wrapped denial of prohibitions', () => {
    const prohibitions = Array.from(
      { length: 40 },
      () => 'you must not copy this software',
    ).join('\nand ')
    const input = `SPDX-License-Identifier: MIT\nThe claim that\n${prohibitions}\nis false.`
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results[0]
        ?.confidence,
    ).toBe('Exact')
  })

  for (const wrap of [
    (text: string) => `SPDX-License-Identifier: MIT\n${text}`,
    (text: string) =>
      `/* ${requiredLicenseText('MIT')} */\nconst value = 1; /* ${text} */`,
  ]) {
    it.each([
      'The claim that you may copy this software, and you may distribute this software is false.',
      'The claim that this software may be copied, or this software may be distributed is false.',
      'The claim that you may copy this software\nand you may distribute this software is false.',
      'The \uff43\uff4c\uff41\uff49\uff4d that you may copy this software\nand you may distribute this software is false.',
      'The claim that you may copy this software,\nand you may distribute this software is false.',
      'The claim that you may copy this software\nand you may distribute\nthis software is false.',
      'The claim\nthat you may copy this software\nand you may distribute this software is false.',
      'It is not true that you may copy this software\nand you may distribute this software.',
    ])('preserves a complete denial across layout changes: %s', (text) => {
      expect(
        rankLicenses(wrap(text), licenses, { includeDiffs: false }).results,
      ).toHaveLength(0)
    })
  }

  it.each([
    'The claim that you may copy this software.\nand you may distribute this software is false.',
    'The claim that you may copy this software\n\nand you may distribute this software is false.',
    'The claim that you may copy this software\nand you may distribute this software is true.',
    'The claim that you must not copy this software\nand you must not distribute this software is false.',
    'If it is not true that you may copy this software\nand you may distribute this software, contact the author.',
  ])('preserves sentence, paragraph, and denial scope: %s', (text) => {
    expect(
      rankLicenses(`SPDX-License-Identifier: MIT\n${text}`, licenses, {
        includeDiffs: false,
      }).results[0]?.confidence,
    ).toBe('Exact')
  })
})
