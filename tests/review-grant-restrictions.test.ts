import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'
import {
  deniedUse,
  exclusivePurpose,
  restrictedDeclarations,
} from './fixtures/declaration-scope'

const mit = licenses.find((entry) => entry.licenseId === 'MIT')!

describe('scope of direct purpose conditions', () => {
  const rank = (text: string) =>
    rankLicenses(text, licenses, { includeDiffs: false })
  it.each(restrictedDeclarations)('blocks %s', (_, text) => {
    const response = rank(text)
    expect(response.results).toEqual([])
    expect(response.message).toMatch(/restrict|conflict/i)
  })

  it.each(['SPDX-License-Identifier: MIT', 'License: MIT'])(
    'checks purpose conditions after %s',
    (header) => {
      const result = (line: string) => rank(header + '\n' + line).results
      for (const line of [
        deniedUse,
        exclusivePurpose,
        exclusivePurpose.replace('purposes', 'use'),
      ])
        expect(result(line), line).toEqual([])
      for (const line of [
        deniedUse.replace('.', '?'),
        deniedUse.replace('this software', 'the bundled dependency'),
        deniedUse.replace('is hereby denied', 'is not denied'),
        'Third-party notices:\n' + deniedUse,
        'Example:\n' + deniedUse,
        'Third-party notices:\n' + exclusivePurpose,
        'For educational purposes?',
      ])
        expect(result(line), line).toEqual(rank(header).results)
    },
  )
})

describe.each([
  ['This project is', 'not free software'],
  ['Commercial uses', 'are prohibited'],
  ['No rights are granted', 'to use this software'],
  ['Permission is denied', 'to sell this software'],
  ['Commercial exploitation of this software', 'is prohibited'],
  ['Redistribution of this software', 'requires a per-copy royalty of $5'],
])('SPDX block comment: %s %s', (start, end) => {
  function rankComment(comment: string) {
    return rankLicenses(
      '// SPDX-License-Identifier: MIT\n' + comment,
      licenses,
      {
        includeDiffs: false,
      },
    )
  }

  for (const separator of [' ', '\n', '\n * ']) {
    const sentence = start + separator + end
    it(`preserves the question with separator ${JSON.stringify(separator)}`, () => {
      expect(rankComment(`/* ${sentence}? */`).results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
        flags: { needsManualReview: false },
      })
    })
    it(`rejects the assertion with separator ${JSON.stringify(separator)}`, () => {
      expect(rankComment(`/* ${sentence}. */`).results).toHaveLength(0)
    })
  }

  it.each([' ', '\n * ', ' */ /* ', ' */\n/* '])(
    'retains an independent assertion after the question: %j',
    (boundary) => {
      expect(
        rankComment(`/* ${start} ${end}?${boundary}${start} ${end}. */`)
          .results,
      ).toHaveLength(0)
    },
  )

  it('keeps the earlier assertion when the last sentence is a question', () => {
    expect(
      rankComment(`/*\n * ${start} ${end}.\n * Is that correct?\n */`).results,
    ).toHaveLength(0)
  })

  it('distinguishes a neutral sentence from an independent restriction before a question', () => {
    for (const gap of [' ', '\n']) {
      expect(
        rankComment(`See the manual.${gap}${start} ${end}?`).results[0],
      ).toMatchObject({ licenseId: 'MIT', confidence: 'Exact' })
      expect(
        rankComment(`Do not redistribute this software.${gap}${start} ${end}?`)
          .results,
      ).toHaveLength(0)
      expect(
        rankComment(`See the manual.${gap}${start} ${end}.`).results,
      ).toHaveLength(0)
    }
  })

  it('keeps adjacent questions separate inside a multiline block', () => {
    expect(
      rankComment(`/*\n * Is that correct?\n * ${start} ${end}?\n */`)
        .results[0],
    ).toMatchObject({ licenseId: 'MIT', confidence: 'Exact' })
  })
})

describe.each([
  ['SPDX declaration', 'SPDX-License-Identifier: MIT'],
  ['license label', 'License: MIT'],
  ['license header', 'Licensed under the MIT License.'],
  ['license body', mit.text],
])('%s with a grant restriction', (_name, context) => {
  function rank(tail: string) {
    return rankLicenses(context + '\n' + tail, licenses, {
      includeDiffs: false,
    })
  }

  describe.each([' ', '\n'])('explicit grant sentence with gap %j', (gap) => {
    const commentGap = gap === '\n' ? '\n * ' : gap
    it.each(['sell', 'sublicense'])(
      'distinguishes consent questions from assertions for %s',
      (action) => {
        for (const author of ["author's", 'author\u2019s']) {
          const sentence = `Permission is denied to ${action} this software${gap}without the ${author} consent`
          expect(rank(sentence + '?').results[0]).toMatchObject({
            licenseId: 'MIT',
            flags: { needsManualReview: false },
          })
          expect(rank(sentence + '.').results).toHaveLength(0)
        }
      },
    )

    it.each([
      `/* It is not true that${commentGap}permission is denied to sell this software. */`,
      `Permission is denied to sell this software${gap}manual.`,
      `Permission is denied to sell this software${gap}without the author's consent?`,
      `Permission is denied to sell${gap}this software?`,
      `Commercial exploitation of this software${gap}is prohibited?`,
      `Third-party notices:\nPermission is denied to sell${gap}this software.`,
      `/* It is not true that${commentGap}commercial exploitation of this software is prohibited. */`,
    ])('preserves MIT for the complete sentence: %s', (tail) => {
      expect(rank(tail).results[0]).toMatchObject({
        licenseId: 'MIT',
        flags: { needsManualReview: false },
      })
    })

    it.each([
      `Permission is denied to sell${gap}this software.`,
      `Commercial exploitation of this software${gap}is prohibited.`,
      `Permission is denied to sell this software${gap}without the author's consent?\nCommercial exploitation of this software is prohibited.`,
      `Permission is denied to sell this software${gap}manual. Commercial exploitation of this software is prohibited.`,
      `/* It is not true that${commentGap}permission is denied to sell this software. Permission is denied to sublicense this software. */`,
    ])('rejects MIT for an independent assertion: %s', (tail) => {
      expect(rank(tail).results).toHaveLength(0)
    })
  })

  it.each([
    'Commercial uses are prohibited.',
    'Research uses of this software are forbidden.',
    'Commercial uses of this project are not permitted.',
    'Research uses forbidden.',
    'Permission is denied to sell this software.',
    'Permission is denied to sublicense this software.',
    'Permission is hereby denied to reproduce or reverse engineer this software.',
    'Commercial exploitation of this software is prohibited.',
    'No rights are granted to use this software.',
    'No rights are granted.',
    'No rights are granted. Commercial uses are prohibited?',
    'Commercial uses are prohibited? No rights are granted.',
  ])('rejects an asserted project restriction: %s', (tail) => {
    expect(rank(tail).results).toHaveLength(0)
  })

  it.each([
    'Commercial uses are prohibited?',
    'Are commercial uses prohibited?',
    'Permission is denied to sell this software?',
    'Permission is not denied to sublicense this software.',
    'Third-party notices:\nPermission is denied to sell this software.',
    'Permission is denied to sublicense the bundled dependency.',
    "Permission is denied to sell this software's name.",
    'Commercial exploitation of this software is prohibited?',
    'Commercial exploitation of this software is not prohibited.',
    'If commercial exploitation of this software is prohibited, contact the author.',
    'Third-party notices:\nCommercial exploitation of this software is prohibited.',
    'Commercial exploitation of the bundled dependency is prohibited.',
    "Commercial exploitation of this software's name is prohibited.",
    'Commercial uses are not prohibited.',
    'The claim that commercial uses are prohibited is false.',
    'The project uses forbidden APIs.',
    'The project uses a service that is prohibited.',
    'If commercial uses are prohibited, contact the author.',
    'Third-party notices:\nCommercial uses are prohibited.',
    'Commercial uses of the bundled dependency are prohibited.',
    'For the bundled dependency, commercial uses are prohibited.',
    'Commercial uses were prohibited in previous releases.',
    "Commercial uses of this software's name are prohibited.",
    'No rights are granted to use this software?',
    'No rights are granted?',
    'Third-party notices:\nNo rights are granted.',
    'Are no rights granted to use this software?',
    'It is not true that no rights are granted to use this software.',
    'No rights are granted to use the bundled dependency.',
    'No rights are granted to use the component.',
    'Rights are granted to use this software.',
    'Third-party notices:\nNo rights are granted to use this software.',
    "No rights are granted to use this software's name.",
  ])('preserves the MIT match: %s', (tail) => {
    expect(rank(tail).results[0]).toMatchObject({
      licenseId: 'MIT',
      flags: { needsManualReview: false },
    })
  })

  it('preserves the existing scope of a dependency introduction', () => {
    const response = rank(
      'For the bundled dependency, no rights are granted to use this software.',
    )
    if (context === 'Licensed under the MIT License.') {
      expect(response.message).toMatch(/^Unknown:/)
      expect(response.results).toHaveLength(0)
    } else {
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        flags: { needsManualReview: false },
      })
    }
  })
})
