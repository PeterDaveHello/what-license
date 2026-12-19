import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'
import {
  boundaryClauses,
  closedClaimBeforeExamples,
  completedClaimSequence,
  longClauses,
  longPrefacedClaim,
  pendingSecondClaim,
  readabilityClaim,
} from './fixtures/compound-use'

const mit = licenses.find((entry) => entry.licenseId === 'MIT')!.text
const contexts = [
  { name: 'SPDX', wrap: (s: string) => `SPDX-License-Identifier: MIT\n${s}` },
  { name: 'label', wrap: (s: string) => `License: MIT\n${s}` },
  {
    name: 'source',
    wrap: (s: string) =>
      `/* SPDX-License-Identifier: MIT */\nconst value = 1; /* ${s} */`,
  },
]
const current = 'use of our project is limited to personal use'
const history =
  'Use of this software was restricted to internal use in previous versions'
const negative = 'Use of this software is not restricted to internal use'

describe('compound use restrictions', () => {
  const ownershipSection =
    'Third-party notices:\nUse is not restricted to internal use.'
  for (const { name, wrap } of [contexts[0], contexts[2]]) {
    it(`requires review before certifying unexamined use ownership in ${name}`, () => {
      const tail = boundaryClauses.unexaminedUseOwnership
      const result = rankLicenses(wrap(tail), licenses, { includeDiffs: false })
      expect(result.results).toEqual([])
      expect(result.message).toContain('Manual review is required')
    })
    it.each([
      'The claim that use of our software is not restricted to internal use is true.',
      'The claim that use of our software is unrestricted is true.',
      'The claim that use of our software is not restricted to internal use is never false.',
      'The claim that use of our software has not been restricted to internal use is true.',
    ])(
      `preserves affirmed nonrestrictive ownership in ${name}: %s`,
      (claim) => {
        const result = rankLicenses(
          wrap(
            `${ownershipSection}\n${claim}\nThis software is restricted to internal use.`,
          ),
          licenses,
          { includeDiffs: false },
        )
        expect(result.results).toEqual([])
        expect(result.message).toContain('conflict')
      },
    )
    it.each([
      [
        'The claim that use of our software is not restricted to internal use is false.',
        'This software',
      ],
      [
        'The claim that use of this software is not restricted to internal use is true.',
        'This software',
      ],
      [
        'The claim that use of the dependency is not restricted to internal use is true.',
        'This dependency',
      ],
      [
        'The claim that use of our software was not restricted to internal use is true.',
        'This software',
      ],
      [
        'The claim that use of our software is not restricted to internal use is true only if the feature is enabled.',
        'This software',
      ],
    ])(
      `keeps inactive and foreign claim ownership scoped in ${name}: %s`,
      (claim, subject) => {
        expect(
          rankLicenses(
            wrap(
              `${ownershipSection}\n${claim}\n${subject} is restricted to internal use.`,
            ),
            licenses,
            { includeDiffs: false },
          ).results[0]?.licenseId,
        ).toBe('MIT')
      },
    )
    it(`does not make affirmed ownership itself restrictive in ${name}`, () => {
      expect(
        rankLicenses(
          wrap(
            `${ownershipSection}\nThe claim that use of our software is not restricted to internal use is true.`,
          ),
          licenses,
          { includeDiffs: false },
        ).results[0]?.licenseId,
      ).toBe('MIT')
    })
    it(`keeps earlier weak restrictions separate from affirmed ownership in ${name}`, () => {
      const claim = longClauses.affirmedMixedOwnership
      expect(
        rankLicenses(wrap(claim), licenses, { includeDiffs: false }).results,
      ).toEqual([])
      expect(
        rankLicenses(wrap(`${ownershipSection}\n${claim}`), licenses, {
          includeDiffs: false,
        }).results[0]?.licenseId,
      ).toBe('MIT')
      expect(
        rankLicenses(
          wrap(
            `${ownershipSection}\n${claim}\nThis software is restricted to internal use.`,
          ),
          licenses,
          { includeDiffs: false },
        ).results,
      ).toEqual([])
    })
  }
  it('keeps direct and affirmed ownership equivalent beside a declared body', () => {
    const prefix = `SPDX-License-Identifier: MIT\n${mit}\n\n${ownershipSection}\n`
    const suffix = '\nThis software is restricted to internal use.'
    const direct = rankLicenses(
      prefix +
        'Use of our software is not restricted to internal use.' +
        suffix,
      licenses,
      { includeDiffs: false },
    )
    const affirmed = rankLicenses(
      prefix +
        'The claim that use of our software is not restricted to internal use is true.' +
        suffix,
      licenses,
      { includeDiffs: false },
    )
    expect(affirmed.results.map((entry) => entry.licenseId)).toEqual(
      direct.results.map((entry) => entry.licenseId),
    )
  })
  for (const { name, wrap } of [
    contexts[1],
    { name: 'body', wrap: (tail: string) => `${mit}\n\n${tail}` },
  ]) {
    it(`preserves the existing non-SPDX affirmed ownership policy in ${name}`, () => {
      expect(
        rankLicenses(
          wrap(
            `${ownershipSection}\nThe claim that use of our software is not restricted to internal use is true.\nThis software is restricted to internal use.`,
          ),
          licenses,
          { includeDiffs: false },
        ).results[0]?.licenseId,
      ).toBe('MIT')
    })
  }
  const weakPurpose = 'This software is licensed only for personal use'
  const ownedState = 'our software is confidential'
  const secondConditionPrefix = `${weakPurpose}, but if needed, read terms, but our software is not confidential`
  const completedInstruction = `${weakPurpose}, but if you have questions, contact the author, but ${ownedState}.`
  const missingInstructionComma = `${weakPurpose}, but if you have questions contact the author, but ${ownedState}.`
  const completedShortInstruction = `${weakPurpose}, but if needed, read terms`
  for (const { name, wrap } of [
    {
      name: 'plain label',
      wrap: (tail: string) => `License: MIT\nThird-party notices:\n${tail}`,
    },
    {
      name: 'commented label',
      wrap: (tail: string) =>
        `/* License: MIT\nThird-party notices:\n${tail}\n*/\nconst value = 1;`,
    },
  ]) {
    // Preserve the legacy public project fallback outside the claim consumer.
    const historicalClaimContents = ['our project', 'our software'].flatMap(
      (subject) =>
        ['was', 'has been'].flatMap((auxiliary) =>
          [
            'previously',
            'formerly',
            'historically',
            'originally',
            'initially',
            'once',
            'in previous versions',
            'in the past',
            'until now',
            'until recently',
          ].map((marker) => ({
            content: `${subject} ${auxiliary} confidential ${marker}`,
            expectedLicense: subject === 'our project' ? undefined : 'MIT',
          })),
        ),
    )
    it.each(
      historicalClaimContents.flatMap(({ content, expectedLicense }) => [
        {
          tail: `${completedShortInstruction}, but the claim that ${content} is true.`,
          expectedLicense,
        },
        {
          tail: `${completedShortInstruction}, but the claim that ${content} is true, but our software is unrestricted.`,
          expectedLicense,
        },
      ]),
    )(
      `preserves existing affirmed historical label content in ${name}: $tail`,
      ({ tail, expectedLicense }) => {
        const result = rankLicenses(wrap(tail), licenses, {
          includeDiffs: false,
        })
        expect(result.results[0]?.licenseId).toBe(expectedLicense)
        expect(result.message).not.toContain('Manual review is required')
      },
    )
    it.each([
      `${completedShortInstruction}, but the claim that our project is confidential is true.`,
      `${completedShortInstruction}, but the claim that our project was confidential previously is true, but our software is proprietary.`,
      `${completedShortInstruction}, but the claim that our project was confidential previously and our software is proprietary is true.`,
      `${completedShortInstruction}, but the claim that our software is proprietary and our project was confidential previously is true.`,
    ])(
      `keeps independent current assertions beside affirmed historical label content in ${name}: %s`,
      (tail) => {
        const result = rankLicenses(wrap(tail), licenses, {
          includeDiffs: false,
        })
        expect(result.results).toEqual([])
        expect(result.message).not.toContain('Manual review is required')
      },
    )
    it.each(['our project', 'our software'])(
      `preserves unmarked bare-past affirmed label content in ${name}: %s`,
      (subject) => {
        const tail = `${completedShortInstruction}, but the claim that ${subject} was confidential is true.`
        const result = rankLicenses(wrap(tail), licenses, {
          includeDiffs: false,
        })
        if (subject === 'our project') expect(result.results).toEqual([])
        else expect(result.results[0]?.licenseId).toBe('MIT')
      },
    )
    for (const prefix of [
      'if',
      'unless',
      'whether',
      'suppose',
      'assuming',
      'only if',
      'even if',
    ]) {
      it(`recognizes completed conditional label ownership in ${name}: ${prefix}`, () => {
        const tail = `${weakPurpose}, but ${prefix} you have questions, contact the author, but our software is confidential.`
        const result = rankLicenses(wrap(tail), licenses, {
          includeDiffs: false,
        })
        expect(result.results).toEqual([])
        expect(result.message).not.toContain('Manual review is required')
      })
      it.each([
        `${weakPurpose}, but ${prefix} you have questions contact the author, but our software is confidential.`,
        `${weakPurpose}, but ${prefix} you have questions, contact the author.`,
      ])(
        `preserves unresolved or benign conditional label ownership in ${name} (${prefix}): %s`,
        (tail) => {
          expect(
            rankLicenses(wrap(tail), licenses, { includeDiffs: false })
              .results[0]?.licenseId,
          ).toBe('MIT')
        },
      )
    }
    it(`resets completed conditional label ownership at a later unless clause in ${name}`, () => {
      const tail = `${completedShortInstruction}, but the claim that it is confidential is false, but unless needed, read terms, but our software is proprietary.`
      const result = rankLicenses(wrap(tail), licenses, { includeDiffs: false })
      expect(result.results).toEqual([])
      expect(result.message).not.toContain('Manual review is required')
    })
    it(`preserves unresolved conditional label ownership at a later unless clause in ${name}`, () => {
      const tail = `${completedShortInstruction}, but the claim that it is confidential is false, but unless needed read terms, but our software is proprietary.`
      expect(
        rankLicenses(wrap(tail), licenses, { includeDiffs: false }).results[0]
          ?.licenseId,
      ).toBe('MIT')
    })
    it.each([
      `${completedShortInstruction}, but the claim that our software is confidential is false, but our software is proprietary.`,
      `${completedShortInstruction}, but the claim that our software is confidential is incorrect, but our software is proprietary.`,
      `${completedShortInstruction}, but the claim that our software is confidential is not true, but our software is proprietary.`,
      `${completedShortInstruction}, but the claim that our software is confidential is false and our software is proprietary.`,
      `${completedShortInstruction}, but the claim that our software is not confidential is true, but our software is proprietary.`,
      `${completedShortInstruction}, but the claim that our software is confidential is false, however our software is proprietary.`,
      `${completedShortInstruction}, but the claim that our software is confidential is true.`,
      `${completedShortInstruction}, but the claim that it is confidential is false, but if needed, read terms, but our software is proprietary.`,
    ])(
      `finds restrictions after an independent closed label claim in ${name}: %s`,
      (tail) => {
        const result = rankLicenses(wrap(tail), licenses, {
          includeDiffs: false,
        })
        expect(result.results).toEqual([])
        expect(result.message).not.toContain('Manual review is required')
      },
    )
    it.each([
      `${completedShortInstruction}, but the claim that our software is confidential is false.`,
      `${completedShortInstruction}, but the claim that our software is confidential, but our software is proprietary.`,
      `${weakPurpose}, but if needed read terms, but the claim that our software is confidential is false, but our software is proprietary.`,
      `${completedShortInstruction}, but the claim that our software is confidential is false only if our software is proprietary.`,
      `${completedShortInstruction}, but the claim that our software is confidential but our software is proprietary is false.`,
      `${completedShortInstruction}, but the claim that the claim that it is confidential is false is false.`,
      `${completedShortInstruction}, but the claim that it is confidential is false, but if needed read terms, but our software is proprietary.`,
    ])(
      `keeps unresolved independent label claim scope in ${name}: %s`,
      (tail) => {
        expect(
          rankLicenses(wrap(tail), licenses, { includeDiffs: false }).results[0]
            ?.licenseId,
        ).toBe('MIT')
      },
    )
    it(`requires review for nested independent label claims in ${name}`, () => {
      const result = rankLicenses(
        wrap(
          `${completedShortInstruction}, but the claim that the claim that our software is confidential is false, but our software is proprietary, is false.`,
        ),
        licenses,
        { includeDiffs: false },
      )
      expect(result.results).toEqual([])
      expect(result.message).toContain('Manual review is required')
    })
    it.each([
      completedInstruction,
      `${secondConditionPrefix} and if needed, read terms, but our software is proprietary.`,
      `${secondConditionPrefix}, but if needed, read terms, but our software is proprietary.`,
      `${secondConditionPrefix} and if needed, read the documentation, but our software is proprietary.`,
      `${secondConditionPrefix} _and_ if needed, read terms, but our software is proprietary.`,
      `${secondConditionPrefix} ａｎｄ if needed, read terms, but our software is proprietary.`,
      `${weakPurpose}, ｂｕｔ if you have questions, contact the author, ｂｕｔ ${ownedState}.`,
      `${weakPurpose}， ＢＵＴ if you have questions， contact the author， ＢＵＴ ${ownedState}.`,
      `${weakPurpose}， ｈｏｗｅｖｅｒ if you have questions， contact the author， ｙｅｔ ${ownedState}.`,
      `${weakPurpose}, but if you have questions, read the documentation, but ${ownedState}.`,
      `${weakPurpose}, however if you have questions, contact the author, yet ${ownedState}.`,
      `${weakPurpose}, but if you have questions, the terms are clear, but ${ownedState}.`,
      `${weakPurpose}, but if you have questions, contact the author, but our software is not confidential and our software is proprietary.`,
      `${weakPurpose}, but if you have questions, contact the author, but our software is not confidential, and our software is proprietary.`,
      `${weakPurpose}, but if you have questions, contact the author, but our software is not confidential but our software is proprietary.`,
      `${weakPurpose}, but if you have questions, the terms are available in print, but ${ownedState}.`,
      `${weakPurpose}, but if you have questions, the terms are licensed for personal use, but ${ownedState}.`,
      `${weakPurpose}, but if you have questions but ${ownedState}, contact the author, but our project is proprietary.`,
      `${completedInstruction}\n${missingInstructionComma}`,
      `${missingInstructionComma}\n${completedInstruction}`,
    ])(
      `finds independent label restrictions after a completed instruction in ${name}: %s`,
      (tail) => {
        const result = rankLicenses(wrap(tail), licenses, {
          includeDiffs: false,
        })
        expect(result.results).toEqual([])
        expect(result.message).not.toContain('Manual review is required')
      },
    )
    it.each([
      `${weakPurpose}, but if you have questions, contact the author.`,
      `${weakPurpose}, but if you have questions, contact the author, but our software is not confidential.`,
      `${weakPurpose}, but if you have questions, contact the author, but this software is confidential.`,
      `${weakPurpose}, but if you have questions, contact the author, but the dependency is confidential.`,
      `${weakPurpose}, but if ${ownedState}, contact the author.`,
      `${weakPurpose}, but the claim that ${ownedState} is false.`,
      `${weakPurpose}, but if you have questions but ${ownedState}, contact the author.`,
      `${weakPurpose}, but if you have questions, contact the, but ${ownedState}.`,
      `${weakPurpose}, but if you have questions, and the terms are clear, but ${ownedState}, contact the author.`,
      `${weakPurpose}, but if you have questions, the terms which are clear and are binding, but ${ownedState}, contact the author.`,
      missingInstructionComma,
      `${secondConditionPrefix} and if needed, read terms, but our software is not proprietary.`,
      `${secondConditionPrefix} and if needed read terms, but our software is proprietary.`,
      `${secondConditionPrefix} and if needed, read the, but our software is proprietary.`,
      `${secondConditionPrefix} and if needed but our software is proprietary, read terms.`,
      `${secondConditionPrefix} and only if needed read terms, but our software is proprietary.`,
      `${secondConditionPrefix} _and_ if needed read terms, but our software is proprietary.`,
      `${secondConditionPrefix} ａｎｄ if needed read terms, but our software is proprietary.`,
      `${weakPurpose}, but if needed, read terms and our software is proprietary.`,
      `${secondConditionPrefix} and the claim that our software is proprietary is false.`,
      `${weakPurpose}, but if you have questions, contact the author, but our software is not confidential and our software is not proprietary.`,
      `${weakPurpose}, but if you have questions contact the author, but our software is not confidential and our software is proprietary.`,
      `${weakPurpose}, ｂｕｔ if you have questions contact the author, ｂｕｔ ${ownedState}.`,
      `${weakPurpose}, but if you have questions, contact the author, but the claim that our software is confidential is false.`,
      `${weakPurpose}, but if you have questions, contact the author, but only if our software is confidential, contact the author.`,
    ])(
      `preserves label instruction scope and raw punctuation in ${name}: %s`,
      (tail) => {
        expect(
          rankLicenses(wrap(tail), licenses, { includeDiffs: false }).results[0]
            ?.licenseId,
        ).toBe('MIT')
      },
    )
    it.each([
      boundaryClauses.longLabelInstruction,
      `${weakPurpose}, but if you have ${'x'.repeat(1025)} questions, contact the author, but ${ownedState}.`,
      `${weakPurpose}, but if you have questions, the terms are available in, but ${ownedState}.`,
      `${weakPurpose}, but if you have questions, the terms are licensed for, but ${ownedState}.`,
    ])(
      `requires review for an unexamined label instruction in ${name}: %s`,
      (tail) => {
        const result = rankLicenses(wrap(tail), licenses, {
          includeDiffs: false,
        })
        expect(result.results).toEqual([])
        expect(result.message).toContain('Manual review is required')
      },
    )
  }
  it.each([
    JSON.stringify(`Third-party notices:\n${completedInstruction}`),
    '`' + `Third-party notices:\n${completedInstruction}` + '`',
  ])('keeps raw instruction evidence out of source literals: %s', (literal) => {
    expect(
      rankLicenses(`/* License: MIT */\nconst value = ${literal};`, licenses, {
        includeDiffs: false,
      }).results[0]?.licenseId,
    ).toBe('MIT')
  })
  it('preserves current nonrestrictive ownership before a weak restriction', () => {
    const input =
      'SPDX-License-Identifier: MIT\nThird-party notices:\nUse is not restricted to internal use.\nUse of our software is not restricted to internal use.\nThis software is restricted to internal use.'
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results,
    ).toEqual([])
  })
  it('preserves the existing bare-past use result without a historical qualifier', () => {
    const input =
      'SPDX-License-Identifier: MIT\nThird-party notices:\nUse of our software was restricted to internal use.'
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results,
    ).toEqual([])
  })
  it.each([
    'Our software is licensed under MIT, but if you have questions, contact the author.',
    'Our software is licensed under MIT, however if you have questions, read the documentation.',
    'Our software is licensed under MIT, yet if the feature is enabled, retain the notices.',
    'Our software is licensed under MIT, but if the feature was previously enabled, contact the author.',
    'Our software is licensed under MIT, but if the feature was enabled in previous versions, contact the author.',
  ])(
    'preserves an explicit grant before an independent instruction: %s',
    (grant) => {
      const input = `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\n${grant}\nThis software is restricted to internal use.`
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toEqual([])
    },
  )
  it.each(['if', 'unless', 'whether', 'suppose', 'assuming'])(
    'preserves a completed conditional grant boundary: %s',
    (prefix) => {
      const input = `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\nOur software is licensed under MIT, but ${prefix} you have questions, contact the author.\nThis software is restricted to internal use.`
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toEqual([])
    },
  )
  it.each(['only if', 'even if'])(
    'preserves a qualified conditional grant boundary: %s',
    (prefix) => {
      const input = `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\nOur software is licensed under MIT, but ${prefix} you have questions, contact the author.\nThis software is restricted to internal use.`
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results[0]
          ?.licenseId,
      ).toBe('MIT')
    },
  )
  it.each([
    'Our software is licensed under MIT, but only if the feature is enabled.',
    'Our software is licensed under MIT, but only if the feature is enabled, contact the author.',
    'If our software is licensed under MIT, contact the author, but if you have questions, read the documentation.',
    'Our software was licensed under MIT, but if you have questions, contact the author.',
    'This software is licensed under MIT, but if you have questions, contact the author.',
  ])(
    'does not clear grant qualification at an instruction boundary: %s',
    (grant) => {
      const input = `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\n${grant}\nThis software is restricted to internal use.`
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results[0]
          ?.licenseId,
      ).toBe('MIT')
    },
  )
  it.each([
    boundaryClauses.longDependencyPrefix,
    `Our software is distributed with ${'x'.repeat(1025)} dependency`,
  ])(
    'requires review for an unexamined project dependency statement: %s',
    (prefix) => {
      const result = rankLicenses(
        `SPDX-License-Identifier: MIT\nThird-party notices:\n${prefix} and use of our project is limited to personal use.`,
        licenses,
        { includeDiffs: false },
      )
      expect(result.results).toEqual([])
      expect(result.message).toContain('Manual review is required')
    },
  )
  describe.each([
    ...contexts,
    { name: 'body', wrap: (s: string) => `${mit}\n\n${s}` },
  ])('$name independent project clauses', ({ name, wrap }) => {
    it.each(
      [
        'previously',
        'formerly',
        'historically',
        'originally',
        'initially',
        'once',
      ].flatMap((marker) => [
        `${marker} use of our software has been unrestricted.`,
        `Use of our software has been unrestricted ${marker}.`,
        `Use of our software has been\nunrestricted ${marker}.`,
        `The claim that use of our software has been unrestricted ${marker} is true.`,
      ]),
    )('keeps historical adverb ownership inside inherited scope: %s', (use) => {
      const tail = `Third-party notices:\n${use}\nThis software is restricted to internal use.`
      expect(
        rankLicenses(wrap(tail), licenses, { includeDiffs: false }).results[0]
          ?.licenseId,
      ).toBe('MIT')
      expect(
        rankLicenses(wrap(`Third-party notices:\n${use}`), licenses, {
          includeDiffs: false,
        }).results[0]?.licenseId,
      ).toBe('MIT')
    })
    it.each(
      [
        'previously',
        'formerly',
        'historically',
        'originally',
        'initially',
        'once',
      ].flatMap((marker) => [
        `Use of our software has been unrestricted ${marker}, but use of our project is limited to personal use.`,
        `Use of our project is limited to personal use, but use of our software has been unrestricted ${marker}.`,
      ]),
    )(
      'keeps historical adverbs separate from independent current restrictions: %s',
      (use) => {
        expect(
          rankLicenses(wrap(`Third-party notices:\n${use}`), licenses, {
            includeDiffs: false,
          }).results,
        ).toEqual([])
      },
    )
    it.each([
      'Use of our software was unrestricted.',
      'Use of our software was not restricted to internal use.',
      'Use of our software had been unrestricted.',
      'Use of our software was limited to the extent permitted by applicable law.',
      'Use of our software has been unrestricted in the past.',
      'Use of our software has been unrestricted until recently.',
      'Use of our software has not been restricted to internal use until now.',
    ])('keeps historical use ownership inside inherited scope: %s', (use) => {
      const tail = `Third-party notices:\n${use}\nThis software is restricted to internal use.`
      expect(
        rankLicenses(wrap(tail), licenses, { includeDiffs: false }).results[0]
          ?.licenseId,
      ).toBe('MIT')
      expect(
        rankLicenses(wrap(`Third-party notices:\n${use}`), licenses, {
          includeDiffs: false,
        }).results[0]?.licenseId,
      ).toBe('MIT')
    })
    it.each([
      'Use of our software is unrestricted.',
      'Use of our software is not restricted to internal use.',
      'Use of our software has been unrestricted.',
    ])('retains current use ownership outside inherited scope: %s', (use) => {
      const result = rankLicenses(
        wrap(
          `Third-party notices:\n${use}\nThis software is restricted to internal use.`,
        ),
        licenses,
        { includeDiffs: false },
      )
      if (name === 'label') expect(result.results[0]?.licenseId).toBe('MIT')
      else expect(result.results).toEqual([])
      expect(result.message).not.toContain('Manual review is required')
    })
    describe.each([
      'modifications must be disclosed',
      'distribution requires authorization',
      'distribution requires a separate agreement',
      'no copying',
      'personal use only',
      'only for personal use',
      'for personal use',
      'distribution requires separate licenses',
      'distribution requires separate licences',
      'for personal only',
      'documentation use only',
      'for documentation use',
      'except copying',
      'not for resale',
      'only for registered users',
      'provided that registration is completed',
      'noncommercial',
      'private',
    ])('%s oversized claim', (obligation) => {
      describe.each([10, 40])('claim with %i filler repeats', (repeats) => {
        it.each([
          [false, 'true'],
          [false, 'false'],
          [true, 'true'],
          [true, 'false'],
        ] as const)(
          'retains manual review with early use %s and conclusion %s',
          (early, conclusion) => {
            const tail = readabilityClaim(
              repeats,
              early ? 'after use' : 'before use',
              `and ${obligation}`,
              conclusion,
            )
            const result = rankLicenses(wrap(tail), licenses, {
              includeDiffs: false,
            })
            expect(result.results).toEqual([])
            expect(result.message).toContain('Manual review is required')
          },
        )
      })
    })
    it.each([
      'approval',
      'approvals',
      'authorisation',
      'authorisations',
      'authorization',
      'authorizations',
      'consent',
      'permission',
      'permissions',
    ])('retains requirement vocabulary relevance for %s', (permission) => {
      for (const conclusion of ['true', 'false']) {
        const tail = readabilityClaim(
          10,
          'after use',
          `and distribution requires ${permission}`,
          conclusion,
        )
        const result = rankLicenses(wrap(tail), licenses, {
          includeDiffs: false,
        })
        expect(result.results).toEqual([])
        expect(result.message).toContain('Manual review is required')
      }
    })
    it.each([
      'for personal use case',
      'for personal use cases',
      'for personal usage cases',
      'for documentation use case',
      'for documentation use cases',
      'for documentation usage cases',
    ])('preserves benign scope-use examples: %s', (scope) => {
      for (const repeats of [10, 40]) {
        for (const early of [false, true]) {
          for (const conclusion of ['true', 'false']) {
            const tail = readabilityClaim(
              repeats,
              early ? 'after use' : 'before use',
              scope,
              conclusion,
            )
            const result = rankLicenses(wrap(tail), licenses, {
              includeDiffs: false,
            })
            expect(result.results[0]?.licenseId).toBe('MIT')
            expect(result.message).not.toContain('Manual review is required')
          }
        }
      }
    })
    it('retains a restriction after a scope-use example with only', () => {
      for (const repeats of [10, 40]) {
        for (const conclusion of ['true', 'false']) {
          const tail = readabilityClaim(
            repeats,
            'after use',
            'for personal use cases only',
            conclusion,
          )
          const result = rankLicenses(wrap(tail), licenses, {
            includeDiffs: false,
          })
          expect(result.results).toEqual([])
          expect(result.message).toContain('Manual review is required')
        }
      }
    })
    it.each([
      'academic',
      'demo',
      'documentation',
      'educational',
      'evaluation',
      'internal',
      'private',
      'nonprofit',
      'personal',
      'research',
      'test',
      'testing',
      'trial',
    ])('retains the existing for-purpose grammar for %s', (purpose) => {
      for (const ending of ['only', 'use', 'usage']) {
        for (const conclusion of ['true', 'false']) {
          const tail = readabilityClaim(
            10,
            'after use',
            `and for ${purpose} ${ending}`,
            conclusion,
          )
          const result = rankLicenses(wrap(tail), licenses, {
            includeDiffs: false,
          })
          expect(result.results).toEqual([])
          expect(result.message).toContain('Manual review is required')
        }
      }
    })
    it.each([
      readabilityClaim(40, 'before use', '', 'true'),
      readabilityClaim(10, 'before use', '', 'true'),
      readabilityClaim(10, 'after use', '', 'true'),
      readabilityClaim(40, 'after use', '', 'true'),
    ])('preserves unrelated oversized nominal use prose: %s', (tail) => {
      const result = rankLicenses(wrap(tail), licenses, { includeDiffs: false })
      expect(result.results[0]?.licenseId).toBe('MIT')
      expect(result.message).not.toContain('Manual review is required')
    })
    it.each([
      'use of our project is limited to personal use',
      'use of the color palette improves readability and our software is confidential',
      'use of the color palette improves readability and you must not distribute our software',
      'use of the color palette improves readability and our software is licensed only for personal use',
    ])('retains review for an oversized relevant claim: %s', (clause) => {
      for (const conclusion of ['true', 'false']) {
        const tail = longPrefacedClaim(clause, conclusion)
        const result = rankLicenses(wrap(tail), licenses, {
          includeDiffs: false,
        })
        expect(result.results).toEqual([])
        expect(result.message).toContain('Manual review is required')
      }
    })
    describe.each(['Please note that', 'Note that'])(
      '%s transparent note clauses',
      (prefix) => {
        it.each(['', 'Third-party notices:\n'])(
          'retains an independent project restriction after %s',
          (heading) => {
            const result = rankLicenses(
              wrap(
                `${heading}${prefix} our software is available and ${current}.`,
              ),
              licenses,
              { includeDiffs: false },
            )
            expect(result.results).toEqual([])
            expect(result.message).not.toContain('Manual review is required')
          },
        )
        it('preserves a nonrestrictive continuation', () => {
          const result = rankLicenses(
            wrap(
              `${prefix} our software is available and use of our project is not limited to personal use.`,
            ),
            licenses,
            { includeDiffs: false },
          )
          expect(result.results[0]?.licenseId).toBe('MIT')
        })
        it('does not complete a historical main clause', () => {
          const result = rankLicenses(
            wrap(
              `Third-party notices:\n${prefix} our software was available and ${current}.`,
            ),
            licenses,
            { includeDiffs: false },
          )
          expect(result.results[0]?.licenseId).toBe('MIT')
        })
        it.each([
          `if our software is available and ${current}, contact the author.`,
          `the claim that our software is available and ${current} is false.`,
        ])('preserves enclosing qualification: %s', (clause) => {
          const result = rankLicenses(
            wrap(`Third-party notices:\n${prefix} ${clause}`),
            licenses,
            { includeDiffs: false },
          )
          expect(result.results[0]?.licenseId).toBe('MIT')
        })
        it.each([
          `our software is available in and ${current}.`,
          `our software is available ${'with examples '.repeat(20)}and ${current}.`,
          `our software is available and ${current} ${'with examples '.repeat(20)}only if the feature is enabled.`,
        ])('does not certify unexamined clause scope: %s', (clause) => {
          const result = rankLicenses(wrap(`${prefix} ${clause}`), licenses, {
            includeDiffs: false,
          })
          expect(result.results).toEqual([])
          expect(result.message).toContain('Manual review is required')
        })
      },
    )
    it.each([
      boundaryClauses.availableBeforeLateCondition,
      `Our software is available and use of our project is unrestricted ${'with examples '.repeat(20)}only if the feature is enabled.\nThis software is restricted to internal use.`,
    ])(
      'requires review for pending use qualification after a complete main clause: %s',
      (tail) => {
        const result = rankLicenses(wrap(tail), licenses, {
          includeDiffs: false,
        })
        expect(result.results).toEqual([])
        expect(result.message).toContain('Manual review is required')
      },
    )
    it.each([
      boundaryClauses.lateUseCondition,
      `Use of our software is restricted to internal use ${'x'.repeat(1025)} only if the feature is enabled.`,
    ])(
      'requires review before certifying an unexamined use qualification: %s',
      (tail) => {
        const result = rankLicenses(wrap(tail), licenses, {
          includeDiffs: false,
        })
        expect(result.results).toEqual([])
        expect(result.message).toContain('Manual review is required')
      },
    )
    it.each([
      boundaryClauses.longIndependentUse,
      `Use of our software is restricted to internal use but our software is not confidential ${'with examples '.repeat(20)}.`,
    ])(
      'retains a proved use boundary before a long independent clause: %s',
      (tail) => {
        const result = rankLicenses(wrap(tail), licenses, {
          includeDiffs: false,
        })
        expect(result.results).toEqual([])
        expect(result.message).not.toContain('Manual review is required')
      },
    )
    it('preserves long weak nonrestrictive use without certifying ownership', () => {
      expect(
        rankLicenses(
          wrap(
            `Use is not restricted to internal use ${'with examples '.repeat(20)}.`,
          ),
          licenses,
          { includeDiffs: false },
        ).results[0]?.licenseId,
      ).toBe('MIT')
    })
    it.each([
      'Use of our software is restricted to internal use only if the feature is enabled.',
      'Use of our software is restricted to internal use and only if the feature is enabled.',
    ])(
      'preserves examined use qualifications inside third-party scope: %s',
      (tail) => {
        expect(
          rankLicenses(wrap(`Third-party notices:\n${tail}`), licenses, {
            includeDiffs: false,
          }).results[0]?.licenseId,
        ).toBe('MIT')
      },
    )
    it.each([
      'Use of our software was restricted to internal use in previous versions.',
      'Use of our software was restricted to internal use in earlier releases.',
      'Use of our software is restricted to internal use in previous versions.',
      'Use of our software was restricted to internal use before this version.',
      'In previous versions use of our software was restricted to internal use.',
      'In earlier releases use of our software was restricted to internal use.',
      'Before this version use of our software was restricted to internal use.',
      'Previously use of our software was restricted to internal use.',
    ])(
      'retains third-party ownership after an explicitly historical use: %s',
      (historical) => {
        const tail = `Third-party notices:\nUse is not restricted to internal use.\n${historical}\nThis software is restricted to internal use.`
        expect(
          rankLicenses(wrap(tail), licenses, { includeDiffs: false }).results[0]
            ?.licenseId,
        ).toBe('MIT')
      },
    )
    it.each([
      'Use of our software is restricted to internal use.',
      'Use of our software was restricted to internal use in previous versions.\nUse of our project is limited to personal use.',
      'In previous versions use of our software was restricted to internal use.\nUse of our project is limited to personal use.',
    ])(
      'retains current assertions beside explicit historical use: %s',
      (tail) => {
        expect(
          rankLicenses(
            wrap(
              `Third-party notices:\nUse is not restricted to internal use.\n${tail}`,
            ),
            licenses,
            { includeDiffs: false },
          ).results,
        ).toEqual([])
      },
    )
    it.each([
      longClauses.deniedUseThenProhibitionAndUnrestrictedUse,
      'The claim that use of this software is limited to personal use is false and you cannot distribute our software and use of our project is not restricted to internal use.',
      longClauses.negativeStateThenPersonalUse,
      'Use is not restricted to internal use.\nOur software is not proprietary and use of our project is limited to personal use.',
      'Use is not restricted to internal use.\nOur software is open source and use of our project is limited to personal use.',
      'Use is not restricted to internal use.\nOur software is available and use of our project is limited to personal use.',
      'Use is not restricted to internal use.\nOur software is not distributed with a dependency and use of our project is limited to personal use.',
    ])('keeps restrictions across a mixed continuation: %s', (tail) => {
      const result = rankLicenses(
        wrap(`Third-party notices:\n${tail}`),
        licenses,
        { includeDiffs: false },
      )
      expect(result.results).toEqual([])
      expect(result.message).toContain('conflict')
    })
    it.each([
      longClauses.deniedUseThenPermissionAndUnrestrictedUse,
      'The claim that use of this software is limited to personal use is false and you may not copy the dependency and use of our project is not restricted to internal use.',
      longClauses.deniedMixedProhibition,
      'If use of this software is limited to personal use and you may not copy our software and use of our project is not restricted to internal use, contact the author.',
      longClauses.conditionalNegativeState,
      'Use is not restricted to internal use.\nThe claim that our software is not confidential and use of our project is limited to personal use is false.',
    ])(
      'preserves qualification and ownership across a mixed continuation: %s',
      (tail) => {
        expect(
          rankLicenses(wrap(`Third-party notices:\n${tail}`), licenses, {
            includeDiffs: false,
          }).results[0]?.licenseId,
        ).toBe('MIT')
      },
    )
    it.each(['Our software is licensed for', 'Our software is available in'])(
      'requires review for an incomplete state before a mixed continuation: %s',
      (prefix) => {
        const result = rankLicenses(
          wrap(
            `Third-party notices:\nUse is not restricted to internal use.\n${prefix} and use of our project is limited to personal use.`,
          ),
          licenses,
          { includeDiffs: false },
        )
        expect(result.results).toEqual([])
        expect(result.message).toContain('Manual review is required')
      },
    )
    it.each([
      'The claim that use of this software is limited to personal use is false and you may not copy our software.',
      'The claim that use of this software is limited to personal use is false and you cannot distribute our software.',
      'Our software is distributed with a dependency and use of our project is limited to personal use.',
      'Our software includes a dependency and use of our project is limited to personal use.',
      'Our software ships with a dependency and use of our project is limited to personal use.',
    ])('keeps a later independent project restriction: %s', (tail) => {
      const result = rankLicenses(
        wrap(`Third-party notices:\n${tail}`),
        licenses,
        { includeDiffs: false },
      )
      expect(result.results).toEqual([])
      expect(result.message).toContain('conflict')
    })
    it.each([
      'If the claim that use of this software is limited to personal use is false and you may not copy our software, contact the author.',
      'The claim that use of this software is limited to personal use and you may not copy our software is false.',
      'The claim that use of this software is limited to personal use is false and you may not copy the dependency.',
      'The claim that use of this software is limited to personal use is false and you may copy our software.',
      'If our software is distributed with a dependency and use of our project is limited to personal use, contact the author.',
      'The claim that our software is distributed with a dependency and use of our project is limited to personal use is false.',
      'Our software is distributed with a dependency and use is limited to personal use.',
      'Our software includes a dependency and use of the dependency is limited to personal use.',
    ])(
      'preserves qualified and third-party project clause controls: %s',
      (tail) => {
        expect(
          rankLicenses(wrap(`Third-party notices:\n${tail}`), licenses, {
            includeDiffs: false,
          }).results[0]?.licenseId,
        ).toBe('MIT')
      },
    )
  })
  it.each([
    boundaryClauses.longMitGrant,
    `Our software is licensed under MIT ${'x'.repeat(1025)}`,
  ])(
    'requires review for an unexamined project grant boundary: %s',
    (grant) => {
      const input = `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\n${grant}\nThis software is restricted to internal use.`
      const result = rankLicenses(input, licenses, { includeDiffs: false })
      expect(result.results).toEqual([])
      expect(result.message).toContain('Manual review is required')
    },
  )
  it.each([
    'Our software is licensed under MIT.',
    'This project is licensed under MIT.',
    'Our software is under the MIT License.',
    'Our software has been licensed under MIT.',
    'Our software is now licensed under MIT.',
    'Please note that our software is licensed under MIT.',
  ])(
    'lets an explicit project grant end inherited weak-use scope: %s',
    (grant) => {
      const input = `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\n${grant}\nThis software is restricted to internal use.`
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results,
      ).toEqual([])
    },
  )
  it.each([
    'This software is licensed under MIT.',
    'The dependency is licensed under MIT.',
    'Our software includes a dependency licensed under MIT.',
    'If our software is licensed under MIT, contact the author.',
    'Our software was licensed under MIT.',
    'Our software has been licensed under MIT in the past.',
    'Our software has been licensed under MIT until now.',
    'Our software has been licensed under MIT until recently.',
    'Our software is licensed under MIT only if the feature is enabled.',
    'The claim that our software is licensed under MIT is false.',
  ])(
    'keeps weak, embedded or qualified grants in inherited scope: %s',
    (grant) => {
      const subject = grant.startsWith('The dependency ')
        ? 'This dependency'
        : 'This software'
      const input = `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\n${grant}\n${subject} is restricted to internal use.`
      expect(
        rankLicenses(input, licenses, { includeDiffs: false }).results[0]
          ?.licenseId,
      ).toBe('MIT')
    },
  )
  it.each([
    boundaryClauses.lateStateCondition,
    `Our software is restricted to internal use ${'x'.repeat(1025)} only if the feature is enabled.`,
  ])(
    'requires review for an incomplete explicit state continuation: %s',
    (tail) => {
      const result = rankLicenses(
        `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\n${tail}`,
        licenses,
        { includeDiffs: false },
      )
      expect(result.results).toEqual([])
      expect(result.message).toContain('Manual review is required')
    },
  )
  it.each([
    'Our software is restricted to internal use.',
    'Our software is limited to personal use.',
    'Our software has been restricted to internal use.',
    'Our source code is restricted to internal use.',
    'But our software is restricted to internal use.',
    'Our software is restricted to internal use, but if use is limited to personal use, contact the author.',
  ])(
    'retains explicit project state continuations after weak use: %s',
    (tail) => {
      expect(
        rankLicenses(
          `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\n${tail}`,
          licenses,
          { includeDiffs: false },
        ).results,
      ).toEqual([])
    },
  )
  it.each([
    'This software is restricted to internal use.',
    'Our software is not restricted to internal use.',
    'Our software was restricted to internal use in previous versions.',
    'Our software was restricted to internal use.',
    'Our software had been restricted to internal use.',
    'Our software is restricted to internal use only if the feature is enabled.',
    'If our software is restricted to internal use, contact the author.',
    'Our software includes a dependency that is restricted to internal use.',
  ])(
    'preserves inactive and third-party state continuations after weak use: %s',
    (tail) => {
      expect(
        rankLicenses(
          `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\n${tail}`,
          licenses,
          { includeDiffs: false },
        ).results[0]?.licenseId,
      ).toBe('MIT')
    },
  )
  it.each([
    'Please note that our software is confidential.',
    'Note that our software is confidential.',
    'Do not use our software.',
    'Never use our software.',
    'You may not copy our software.',
    'You cannot distribute our software.',
  ])('retains active owned body restrictions after weak use: %s', (tail) => {
    const result = rankLicenses(
      `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\n${tail}`,
      licenses,
      { includeDiffs: false },
    )
    expect(result.results).toEqual([])
    expect(result.message).toContain('conflict')
  })
  it.each([
    'Please note that our software is not confidential.',
    'If you may not copy our software, contact the author.',
    'Do not use the bundled dependency.',
    'Never use the bundled dependency.',
    'You may use our software.',
  ])(
    'preserves nonrestrictive owned body controls after weak use: %s',
    (tail) => {
      expect(
        rankLicenses(
          `${mit}\n\nThird-party notices:\nUse is not restricted to internal use.\n${tail}`,
          licenses,
          { includeDiffs: false },
        ).results[0]?.licenseId,
      ).toBe('MIT')
    },
  )
  it.each([
    'Our software is licensed under ' +
      Array.from({ length: 75 }, () => 'GPL-2.0-only').join(' and '),
    Array.from(
      { length: 50 },
      () => 'Our software is licensed under GPL-2.0-only',
    ).join(', but '),
  ])(
    'preserves long standard grants without restrictive predicates: %s',
    (notice) => {
      const body = licenses.find(
        (entry) => entry.licenseId === 'GPL-2.0-only',
      )!.text
      const result = rankLicenses(`${notice}.\n\n${body}`, licenses, {
        includeDiffs: false,
      })
      expect(result.results[0]?.licenseId).toBe('GPL-2.0-only')
      expect(result.message).not.toContain('Manual review is required')
    },
  )
  it.each([
    longClauses.longWeakPurpose,
    `This software is licensed only for personal use ${'with examples '.repeat(90)}, but our software is confidential.`,
  ])('does not discard an unexamined weak-purpose label suffix: %s', (s) => {
    const result = rankLicenses(
      `License: MIT\nThird-party notices:\n${s}`,
      licenses,
      { includeDiffs: false },
    )
    expect(result.results).toEqual([])
    expect(result.message).toContain('Manual review is required')
  })
  it.each([
    'This software is licensed only for personal use, but our software is confidential.',
    'This software is licensed only for personal use, but our project may not be used for commercial use.',
  ])('keeps independent label restrictions after a weak purpose: %s', (s) => {
    expect(
      rankLicenses(`License: MIT\nThird-party notices:\n${s}`, licenses, {
        includeDiffs: false,
      }).results,
    ).toEqual([])
  })
  it.each([
    'This software is licensed only for personal use.',
    'This software is licensed only for personal use, but this software is confidential.',
    'This software is licensed only for personal use, but our software is not confidential.',
    'This software is licensed only for personal use, but our software was confidential in previous versions.',
    'This software is licensed only for personal use, but if our software is confidential, contact the author.',
    'This software is licensed only for personal use, but the claim that our software is confidential is false.',
  ])(
    'retains third-party label ownership without a current assertion: %s',
    (s) => {
      expect(
        rankLicenses(`License: MIT\nThird-party notices:\n${s}`, licenses, {
          includeDiffs: false,
        }).results[0]?.licenseId,
      ).toBe('MIT')
    },
  )
  for (const { name, wrap } of contexts) {
    it(`requires review before an overlong postcondition can borrow a grant in ${name}`, () => {
      const input = boundaryClauses.wrappedConditionBeforeGrant
      const result = rankLicenses(wrap(input), licenses, {
        includeDiffs: false,
      })
      expect(result.results).toEqual([])
      expect(result.message).toContain('Manual review is required')
    })
    it(`keeps a hard-ended postcondition separate from ordinary prose in ${name}`, () => {
      const input = boundaryClauses.postconditionBeforeLongProse
      expect(
        rankLicenses(wrap(input), licenses, { includeDiffs: false }).results[0]
          ?.licenseId,
      ).toBe('MIT')
    })
    it.each([
      'Use of our software is restricted to internal use only if the feature is enabled.',
      'Use of our software is limited to personal use if the feature is enabled.',
      'Use of our software is restricted to internal use unless the feature is disabled.',
      'Use of our software is restricted to internal use only if the feature is enabled and use of our project is limited to personal use.',
    ])(`preserves postposed use conditions in ${name}: %s`, (tail) => {
      expect(
        rankLicenses(wrap(`Third-party notices:\n${tail}`), licenses, {
          includeDiffs: false,
        }).results[0]?.licenseId,
      ).toBe('MIT')
    })
    it.each([
      'Use of our software is restricted to internal use, but if use of our software is limited to personal use, contact the author.',
      'Use of our software is restricted to internal use only if the feature is enabled.\nUse of our project is limited to personal use.',
      longClauses.conditionalUseThenContrast,
    ])(
      `retains independent restrictions around postposed conditions in ${name}: %s`,
      (tail) => {
        const result = rankLicenses(
          wrap(`Third-party notices:\n${tail}`),
          licenses,
          { includeDiffs: false },
        )
        expect(result.results).toEqual([])
        if (tail.includes(', but use of our project'))
          expect(result.message).toContain('Manual review is required')
      },
    )
    if (name !== 'label') {
      it(`does not inspect an inactive license-reference predicate in ${name}`, () => {
        const input =
          'Third-party notices:\nThe claim that use of the external component is unrestricted and our software was licensed under LicenseRef-Proprietary-component is true.'
        expect(
          rankLicenses(wrap(input), licenses, { includeDiffs: false })
            .results[0]?.licenseId,
        ).toBe('MIT')
      })
    }
    it.each([
      'LicenseRef-Proprietary-component',
      'LicenseRef-Proprietary component',
    ])(
      `requires review when a claim cannot preserve license-reference identity in ${name}: %s`,
      (reference) => {
        const input = `Third-party notices:\nThe claim that use of the external component is unrestricted and our software uses ${reference} is true.`
        const result = rankLicenses(wrap(input), licenses, {
          includeDiffs: false,
        })
        expect(result.results).toEqual([])
        expect(result.message).toContain('Manual review is required')
      },
    )
    it.each([5, 100])(
      `requires review for a pending claim after an earlier closed claim in ${name}: %i`,
      (count) => {
        const input = pendingSecondClaim(count)
        const result = rankLicenses(wrap(input), licenses, {
          includeDiffs: false,
        })
        expect(result.results).toEqual([])
        expect(result.message).toContain('Manual review is required')
      },
    )
    it.each(['false', 'true'])(
      `preserves a complete claim sequence before ordinary long text in ${name}: %s`,
      (conclusion) => {
        const input = completedClaimSequence(conclusion)
        const result = rankLicenses(wrap(input), licenses, {
          includeDiffs: false,
        })
        if (conclusion === 'false')
          expect(result.results[0]?.licenseId).toBe('MIT')
        else expect(result.results).toEqual([])
        expect(result.message).not.toContain('Manual review is required')
      },
    )
    if (name !== 'label') {
      it.each([
        'Our software was confidential.',
        'Our software had been confidential.',
        'Our library was confidential.',
        'Our software was confidential, but our software is not confidential.',
      ])(
        `preserves past predicates after a transparent notice in ${name}: %s`,
        (tail) => {
          expect(
            rankLicenses(
              wrap(`Third-party notices:\nSee the license text.\n${tail}`),
              licenses,
              {
                includeDiffs: false,
              },
            ).results[0]?.licenseId,
          ).toBe('MIT')
        },
      )
    }
    it.each([
      'Our software is confidential.',
      'Our software has been confidential.',
      'Our software was confidential, but our software is confidential.',
    ])(
      `retains current predicates after a transparent notice in ${name}: %s`,
      (tail) => {
        expect(
          rankLicenses(
            wrap(`Third-party notices:\nSee the license text.\n${tail}`),
            licenses,
            {
              includeDiffs: false,
            },
          ).results,
        ).toEqual([])
      },
    )
    it.each([
      'Our software includes a Commons Clause dependency.',
      'Our software uses a LicenseRef-Proprietary component.',
      'Our software uses a LicenseRef-Proprietary-component dependency.',
      'Our software uses a Commons Clause-licensed dependency.',
      'Our software uses a Commons Clause-licensed external component.',
      'Our software contains a Commons Clause dependency for testing.',
    ])(
      `keeps named dependency objects out of project license scope in ${name}: %s`,
      (tail) => {
        expect(
          rankLicenses(wrap(`Third-party notices:\n${tail}`), licenses, {
            includeDiffs: false,
          }).results[0]?.licenseId,
        ).toBe('MIT')
      },
    )
    it.each([
      'Our software uses the Commons Clause.',
      'Our software is licensed under LicenseRef-Proprietary.',
      'Our software uses LicenseRef-Proprietary-component.',
      'Our software uses the Commons Clause with a dependency.',
      'Our software uses the Commons Clause. Dependency notices follow.',
      'Our software uses LicenseRef-Proprietary. Dependency notices follow.',
    ])(`retains actual project license selections in ${name}: %s`, (tail) => {
      expect(
        rankLicenses(wrap(`Third-party notices:\n${tail}`), licenses, {
          includeDiffs: false,
        }).results,
      ).toEqual([])
    })
    it.each([25, 100])(
      `keeps a closed denied use claim separate from long ordinary text in ${name}: %i`,
      (count) => {
        const input = closedClaimBeforeExamples('false', count)
        expect(
          rankLicenses(wrap(input), licenses, { includeDiffs: false })
            .results[0]?.licenseId,
        ).toBe('MIT')
      },
    )
    it(`keeps a closed affirmed use claim before long ordinary text in ${name}`, () => {
      const input = closedClaimBeforeExamples('true', 25)
      const result = rankLicenses(wrap(input), licenses, {
        includeDiffs: false,
      })
      expect(result.results).toEqual([])
      expect(result.message).not.toContain('Manual review is required')
    })
    it(`preserves a completed legacy rights denial before long ordinary text in ${name}`, () => {
      const input = `The claim that this software may only be used for personal use is false\nThese examples ${'are useful '.repeat(100)}`
      expect(
        rankLicenses(wrap(input), licenses, { includeDiffs: false }).results[0]
          ?.licenseId,
      ).toBe('MIT')
    })
    it.each(['true', 'false'])(
      `requires review for a long continued claim condition in ${name}: %s`,
      (conclusion) => {
        const input = `The claim that use of our project is limited to personal use is ${conclusion}\nonly if ${'the examples are useful and '.repeat(10)}the feature is enabled`
        const result = rankLicenses(wrap(input), licenses, {
          includeDiffs: false,
        })
        expect(result.results).toEqual([])
        expect(result.message).toContain('Manual review is required')
      },
    )
    it(`requires review for an unexamined coordinated use tail after a denied claim in ${name}`, () => {
      const input = boundaryClauses.deniedClaimThenLongUse
      const result = rankLicenses(wrap(input), licenses, {
        includeDiffs: false,
      })
      expect(result.results).toEqual([])
      expect(result.message).toContain('Manual review is required')
    })
    it.each([
      'The claim that use of our software is not restricted to internal use and our software is confidential is true.',
      'The claim that use of our software is not restricted to internal use and our software is confidential is not false.',
      'The claim that use of our software is not restricted to internal use and our software is confidential is false.\nOur software is confidential.',
    ])(
      `retains asserted ownership after a closed claim in ${name}: %s`,
      (tail) => {
        expect(
          rankLicenses(wrap(`Third-party notices:\n${tail}`), licenses, {
            includeDiffs: false,
          }).results,
        ).toEqual([])
      },
    )
    if (name !== 'label') {
      it.each([
        'The claim that use of our software is not restricted to internal use and our software is confidential is false.',
        'The claim that use of our software is not restricted to internal use and our software is confidential is incorrect.',
        'The claim that use of our software is not restricted to internal use and our software is confidential is not true.',
        'The claim that use of our software is unrestricted and our software is confidential is false.',
        'The claim that use of our software is limited to internal use and our software is confidential is false.',
        'The claim that use of our software is not restricted to internal use and our software is confidential is false.\nUse of this software is limited to personal use.',
      ])(
        `retains third-party scope after a denied owned claim in ${name}: %s`,
        (tail) => {
          expect(
            rankLicenses(wrap(`Third-party notices:\n${tail}`), licenses, {
              includeDiffs: false,
            }).results[0]?.licenseId,
          ).toBe('MIT')
        },
      )
    }
    it.each([
      `Third-party notices:\nThe claim that ${'according to the documentation '.repeat(40)}use of our project is limited to personal use is true.`,
      boundaryClauses.wrappedUseAfterDocumentation,
      `Third-party notices:\nThe claim that ${'x'.repeat(1025)} use of our project is limited to personal use is true.`,
      `Third-party notices:\nThe claim that ${'according to the documentation '.repeat(40)}use of the dependency is unrestricted and use of our project is limited to personal use is true.`,
    ])(
      `requires review when a nominal use cue exceeds the character window in ${name}: %s`,
      (tail) => {
        const result = rankLicenses(wrap(tail), licenses, {
          includeDiffs: false,
        })
        expect(result.results).toEqual([])
        expect(result.message).toContain('Manual review is required')
      },
    )
    it(`preserves an unrelated oversized claim without a nominal use cue in ${name}`, () => {
      const tail = `Third-party notices:\nThe claim that ${'according to the documentation '.repeat(40)}the examples are clear is true.`
      expect(
        rankLicenses(wrap(tail), licenses, { includeDiffs: false }).results[0]
          ?.licenseId,
      ).toBe('MIT')
    })
    it.each([
      'Use of our project is unrestricted and use of our project is limited to personal use.',
      'Use of our project is unrestricted, but use of our project is limited to personal use.',
      'Use of our project is unrestricted, and use of our project is limited to personal use.',
      'Use of our project is unrestricted, however, use of our project is limited to personal use.',
      'Use of our project is unrestricted\nand use of our project is limited to personal use.',
      'Use of our project was unrestricted, but use of our project is limited to personal use.',
      'Use of the external component is unrestricted and use of our project is limited to personal use.',
      'The claim that use of our project is unrestricted and use of our project is limited to personal use is true.',
    ])(
      `retains independent restrictions after unrestricted use in ${name}: %s`,
      (tail) => {
        expect(
          rankLicenses(wrap(tail), licenses, { includeDiffs: false }).results,
        ).toEqual([])
      },
    )
    it.each([
      'Use of our project is unrestricted.',
      'Use of our project is not unrestricted.',
      'Use of our project is unrestricted and use of our project is unrestricted.',
      'If use of our project is unrestricted and use of our project is limited to personal use, contact the author.',
      'If use of our project is unrestricted\nand use of our project is limited to personal use, contact the author.',
      'The claim that use of our project is unrestricted and use of our project is limited to personal use is false.',
      'Third-party notices:\nUse of this software is unrestricted, but use of this software is limited to personal use.',
      'Use of the external component is unrestricted and use of the external component is limited to personal use.',
      'Use of our project is unrestricted, but if use of our project is limited to personal use, contact the author.',
    ])(
      `preserves unrestricted-use qualification and ownership in ${name}: %s`,
      (tail) => {
        expect(
          rankLicenses(wrap(tail), licenses, { includeDiffs: false }).results[0]
            ?.licenseId,
        ).toBe('MIT')
      },
    )
    it.each(
      ['Our software', 'Our project', 'Our repository'].flatMap((subject) =>
        ['use', 'use of our project'].flatMap((use) =>
          [false, true].map((restricted) => ({
            tail: `${subject} is ${restricted ? '' : 'not '}confidential, but if ${use} is limited to internal use, contact the author.`,
            restricted,
          })),
        ),
      ),
    )(
      `keeps independent own states before later conditions in ${name}: $tail`,
      ({ tail, restricted }) => {
        const result = rankLicenses(
          wrap(
            `Third-party notices:\nUse is not restricted to internal use.\n${tail}`,
          ),
          licenses,
          { includeDiffs: false },
        )
        if (restricted) expect(result.results).toEqual([])
        else expect(result.results[0]?.licenseId).toBe('MIT')
      },
    )
    it.each([
      'Please note that our software is confidential.',
      'Note that our software is confidential.',
    ])(`retains introductory project assertions in ${name}: %s`, (tail) => {
      expect(
        rankLicenses(
          wrap(
            `Third-party notices:\nUse is not restricted to internal use.\n${tail}`,
          ),
          licenses,
          { includeDiffs: false },
        ).results,
      ).toEqual([])
    })
    it.each([
      'Please note that our software is not confidential.',
      'Please note that our software includes a dependency that may not be used for commercial use.',
      'Please note that our software is licensed under MIT.',
      'Please note that the dependency is confidential.',
      ...(name === 'label'
        ? []
        : [
            'Please note that if our software is confidential, contact the author.',
            'Please note that the claim that our software is confidential is false.',
            'Please note that our software was confidential in previous versions.',
          ]),
    ])(
      `preserves introductory ownership and qualification in ${name}: %s`,
      (tail) => {
        expect(
          rankLicenses(
            wrap(
              `Third-party notices:\nUse is not restricted to internal use.\n${tail}`,
            ),
            licenses,
            { includeDiffs: false },
          ).results[0]?.licenseId,
        ).toBe('MIT')
      },
    )
    it.each([
      boundaryClauses.confidentialAfterRepeatedDenials,
      `Our software includes a dependency ${'with examples '.repeat(20)}and our software is confidential.`,
      `Our software includes ${'x'.repeat(1025)} and our software is confidential.`,
      `${'Our software is not confidential and '.repeat(5)}if our software is confidential, contact the author.`,
      `${'Our software is not confidential and '.repeat(5)}our software includes a dependency that may not be used for commercial use.`,
    ])(
      `does not trust an incomplete own-statement scan in ${name}: %s`,
      (tail) => {
        const result = rankLicenses(
          wrap(
            `Third-party notices:\nUse is not restricted to internal use.\n${tail}`,
          ),
          licenses,
          { includeDiffs: false },
        )
        expect(result.results).toEqual([])
        if (name !== 'label')
          expect(result.message).toContain('Manual review is required')
      },
    )
    it.each([
      boundaryClauses.longConditionMain,
      boundaryClauses.wrappedLongConditionMain,
      `If use is limited to internal use, ${'and use is limited, '.repeat(33)}contact the author, but use of our project is limited to personal use.`,
    ])(
      `requires review for incomplete condition-main analysis in ${name}: %s`,
      (tail) => {
        const result = rankLicenses(wrap(tail), licenses, {
          includeDiffs: false,
        })
        expect(result.results).toEqual([])
        expect(result.message).toContain('Manual review is required')
      },
    )
    it.each([
      `${'Our software is not confidential and '.repeat(4)}our software is not confidential.`,
      `${'Our software is not confidential and '.repeat(5)}our software is not confidential.`,
      ...(name === 'label'
        ? []
        : [
            `${'Our software is not confidential and '.repeat(3)}if our software is confidential, contact the author.`,
          ]),
      `${'Our software is not confidential and '.repeat(3)}our software includes a dependency that may not be used for commercial use.`,
    ])(
      `preserves complete nonrestrictive own-statement scans in ${name}: %s`,
      (tail) => {
        expect(
          rankLicenses(
            wrap(
              `Third-party notices:\nUse is not restricted to internal use.\n${tail}`,
            ),
            licenses,
            { includeDiffs: false },
          ).results[0]?.licenseId,
        ).toBe('MIT')
      },
    )
    it.each([
      'Our software includes a dependency that may not be used for commercial use.',
      'Our software is distributed with a dependency that may not be used for commercial use.',
      'Our software uses a dependency that may not be used for commercial use.',
      'Our library contains a module that cannot be used for commercial use.',
      'Our software includes a component licensed under the Commons Clause.',
      'Our software includes a component that is subject to the Commons Clause.',
      'Our software includes a component made available under the Commons Clause.',
      'Our software includes a component governed by the Commons Clause.',
      'Our software includes a dependency and our software is not confidential.',
      'Use is not restricted to internal use.\nOur software includes a dependency that may not be used for commercial use.',
      'Use is not restricted to internal use.\nOur software includes a component that may not be used for commercial use.',
    ])(
      `keeps embedded dependency predicates outside the leading project in ${name}: %s`,
      (tail) => {
        expect(
          rankLicenses(wrap(`Third-party notices:\n${tail}`), licenses, {
            includeDiffs: false,
          }).results[0]?.licenseId,
        ).toBe('MIT')
      },
    )
    it.each([
      'Our software is confidential.',
      'Our software is proprietary.',
      'Our software is closed source.',
      'Our software is under no license.',
      'Our software is unlicensed.',
      'Our software is not open source.',
      'Our software is licensed only for personal use.',
      'Our software is for personal use only.',
      'Our software is under a personal license only.',
      'Our source code is under a personal license only.',
      'Our software is licensed under LicenseRef-Proprietary.',
      'Our software is licensed under the Commons Clause.',
      'Our software uses the Commons Clause.',
      'Our software is subject to the Commons Clause.',
      'Our software is made available under the Commons Clause.',
      'Our software is governed by the Commons Clause.',
      'Our software has all rights reserved.',
      'Our source code must be disclosed.',
      'Our software requires a separate commercial license.',
      'Our software may not be used for commercial use with a dependency.',
      'Our software cannot be used for commercial use with a dependency.',
      'Our software includes a dependency and our software is confidential.',
      'Our software is not confidential and our software is confidential.',
      'Our software includes a dependency and use of this software is not limited to internal use and our software is confidential.',
      'Our software was confidential in previous versions and our software is confidential.',
    ])(
      `keeps supported direct project predicates after weak use in ${name}: %s`,
      (tail) => {
        expect(
          rankLicenses(
            wrap(
              `Third-party notices:\nUse is not restricted to internal use.\n${tail}`,
            ),
            licenses,
            { includeDiffs: false },
          ).results,
        ).toEqual([])
      },
    )
    it.each([
      `The claim that ${'our software is not confidential and '.repeat(5)}use of our project is limited to personal use is true.`,
      `The claim that ${'our software is not confidential and '.repeat(5)}use of our project is limited to personal use is false.`,
      `The claim that ${'our software is not confidential and '.repeat(5)}use of our project is limited to personal use`,
      `The claim that\n${'our software is not confidential and '.repeat(5)}use of our project is limited to personal use is true.`,
      boundaryClauses.wrappedUseAfterRepeatedDenials,
    ])(
      `requires review when the nominal subject lies beyond the word window in ${name}: %s`,
      (tail) => {
        const result = rankLicenses(
          wrap(`Third-party notices:\n${tail}`),
          licenses,
          { includeDiffs: false },
        )
        expect(result.results).toEqual([])
        expect(result.message).toContain('Manual review is required')
      },
    )
    it.each([
      'Third-party notices:\nOur software includes an external component that may not be used for commercial use.',
      'Third-party notices:\nOur software is distributed with an external component that may not be used for commercial use.',
      'Third-party notices:\nUse is not restricted to internal use.\nOur library includes an external component that may not be used for commercial use.',
      'Third-party notices:\nThe claim that use of the external component is unrestricted and our software is not confidential is true.',
      'Third-party notices:\nThe claim that use of the external component is unrestricted and the external component is confidential is true.',
      'Third-party notices:\nThe claim that use of the external component is unrestricted is true.',
      'If use is limited to internal use, you must retain the, but use of our project is limited to personal use, contact the author.',
    ])(
      `preserves embedded ownership and incomplete notice predicates in ${name}: %s`,
      (s) => {
        expect(
          rankLicenses(wrap(s), licenses, { includeDiffs: false }).results[0]
            ?.licenseId,
        ).toBe('MIT')
      },
    )
    it.each([
      'Third-party notices:\nOur software is confidential despite including an external component.',
      'Third-party notices:\nOur software may not be used for commercial use with an external component.',
      'Third-party notices:\nThe claim that use of the external component is unrestricted and our software is confidential is true.',
      longClauses.wrappedAffirmedState,
      'Third-party notices:\nThe claim that use of the external component is unrestricted and our software is licensed only for personal use is true.',
      'Third-party notices:\nThe claim that use of the external component is unrestricted and our software may not be used for commercial use is true.',
      longClauses.copyrightNoticeThenRestriction,
      'If use is limited to internal use, retain the copyright notice, but use of our project is limited to personal use.',
      'If use is limited to internal use, you should preserve the license notice, but use of our project is limited to personal use.',
    ])(
      `retains direct ownership and completed notice predicates in ${name}: %s`,
      (s) => {
        expect(
          rankLicenses(wrap(s), licenses, { includeDiffs: false }).results,
        ).toEqual([])
      },
    )
    it.each([
      longClauses.longPersonalUseClaim,
      'The claim that use of our project is limited to personal use in small private projects with simple examples and short exercises intended solely for individual learning and practical experimentation using the accompanying documentation is false.',
      `The claim that use of our project is limited to personal use ${'with examples '.repeat(90)} is true.`,
      `The claim that use of our project is limited to personal use ${'x'.repeat(1100)} is true.`,
      'The claim that use of our project is limited to personal use in small private projects with simple examples and short exercises intended solely for practical individual learning is true, but only if use of this software is restricted to internal use.',
    ])(
      `requires review when the use claim exceeds its bounded analysis in ${name}: %s`,
      (s) => {
        const result = rankLicenses(wrap(s), licenses, { includeDiffs: false })
        expect(result.results).toEqual([])
        expect(result.message).toContain('Manual review is required')
      },
    )
    it.each([
      'The claim that use of the external component is unrestricted and use of our project is limited to personal use is true.',
      'The claim that use of this software is unrestricted and use of our project is limited to personal use is true.',
      'Third-party notices:\nThe claim that use of the external component is unrestricted and use of our project is limited to personal use is true.',
      'If use is limited to internal use, you must comply with the terms, but use of our project is limited to personal use.',
      'If use is limited to internal use, comply with the terms, but use of our project is limited to personal use.',
      'If use is limited to internal use, you must not comply with the terms, but use of our project is limited to personal use.',
      longClauses.completeRelativeSubject,
      'If use is limited to internal use, the terms that you read are clear, but use of our project is limited to personal use.',
      'If use is limited to internal use, the terms whose meaning is clear are binding, but use of our project is limited to personal use.',
      'If use is limited to internal use, the author who is available is clear, but use of our project is limited to personal use.',
      longClauses.stateThenConditionalUse,
      'Third-party notices:\nUse is not restricted to internal use.\nOur software is confidential, and if use is limited to internal use, contact the author.',
    ])(
      `retains complete assertions around reviewed qualifications in ${name}: %s`,
      (s) => {
        expect(
          rankLicenses(wrap(s), licenses, { includeDiffs: false }).results,
        ).toEqual([])
      },
    )
    it.each([
      'The claim that use of the external component is unrestricted and use of our project is limited to personal use is false.',
      'The claim that use of the external component is unrestricted and use of our project is not limited to personal use is true.',
      'Third-party notices:\nThe claim that use of the external component is unrestricted and use of this software is limited to personal use is true.',
      'If the claim that use of the external component is unrestricted and use of our project is limited to personal use is true, contact the author.',
      'If use is limited to internal use, you must comply with, but use of our project is limited to personal use, contact the author.',
      longClauses.incompleteRelativeSubject,
      'If use is limited to internal use, the terms that are clear, but use of our project is limited to personal use, contact the author.',
      'If use is limited to internal use, the terms whose meaning is clear, but use of our project is limited to personal use, contact the author.',
      'If use is limited to internal use, the author who is available, but use of our project is limited to personal use, contact the author.',
      'If use is limited to internal use, the terms which are clear and which are binding, but use of our project is limited to personal use, contact the author.',
      'The claim that use of our project is limited to personal use is true, but only if use of this software is restricted to internal use.',
      'The claim that use of our project is limited to personal use is true, and only if use of this software is restricted to internal use.',
      'The claim that use of our project is limited to personal use is true, but\nonly if use of this software is restricted to internal use.',
      'The claim that use of our project is limited to personal use is true\nbut only if use of this software is restricted to internal use.',
      'The claim that use of our project is limited to personal use is true, but only\nif use of this software is restricted to internal use.',
      longClauses.wrappedCoordinatedCondition,
      'The claim that use of our project is limited to personal use is true, however only if use of this software is restricted to internal use.',
      'Third-party notices:\nUse is not restricted to internal use.\nOur software is not confidential, but if use is limited to internal use, contact the author.',
    ])(
      `keeps reviewed fragments and conditions unasserted in ${name}: %s`,
      (s) => {
        expect(
          rankLicenses(wrap(s), licenses, { includeDiffs: false }).results[0]
            ?.licenseId,
        ).toBe('MIT')
      },
    )
    it.each([
      longClauses.completedConditionThenLicensedPurpose,
      'Third-party notices:\nIf use is limited to internal use, contact the author, but our software is confidential.',
      'Third-party notices:\nIf use is limited to internal use, contact the author, but our project may not be used for commercial use.',
      'If use is limited to internal use, you should now contact the author, but use of our project is limited to personal use.',
      'If use is limited to internal use, you should not contact the author, but use of our project is limited to personal use.',
      'The claim that use of our project is limited to personal use is never false.',
      'The claim that use of our project is limited to personal use is never incorrect.',
      'The claim that use of our project is limited to personal use\nis never false.',
    ])(
      `keeps completed assertions and affirmed conclusions in ${name}: %s`,
      (s) => {
        expect(
          rankLicenses(wrap(s), licenses, { includeDiffs: false }).results,
        ).toEqual([])
      },
    )
    it.each([
      longClauses.incompleteModalMain,
      'If use is limited to internal use, you should currently, but use of our project is limited to personal use, contact the author.',
      'If use is limited to internal use, you should probably, but use of our project is limited to personal use, contact the author.',
      'If use is limited to internal use, the terms are currently, but use of our project is limited to personal use, contact the author.',
      'The claim that use of our project is limited to personal use is never true.',
      'The claim that use of our project is limited to personal use is never false if this statement is true.',
      'Third-party notices:\nThe claim that use of this software is limited to personal use is never false.',
      'Third-party notices:\nIf use is limited to internal use, contact the author, but use of our project is not limited to personal use.',
    ])(
      `keeps incomplete predicates and unasserted conclusions in ${name}: %s`,
      (s) => {
        expect(
          rankLicenses(wrap(s), licenses, { includeDiffs: false }).results[0]
            ?.licenseId,
        ).toBe('MIT')
      },
    )
    it.each([
      longClauses.affirmedThirdPartyStateThenUse,
      'Third-party notices:\nThe claim that use of our project is limited to personal use and the external component is not confidential is true.',
      'Third-party notices:\nThe claim that the external component is confidential and use of our project is limited to personal use is not false.',
      'If use is limited to internal use, you should contact the author, but use of our project is limited to personal use.',
      'If use is limited to internal use, please consult the documentation, but use of our project is limited to personal use.',
      'If use is limited to internal use, the terms are clear, but use of our project is limited to personal use.',
    ])(`preserves independent bounded main clauses in ${name}: %s`, (s) => {
      expect(
        rankLicenses(wrap(s), licenses, { includeDiffs: false }).results,
      ).toEqual([])
    })
    it.each([
      longClauses.geographicComma,
      'If use is limited to internal use, personal research, but use of our project is limited to personal use, contact the author.',
      'If use is limited to internal, personal, or research use, but use of our project is limited to personal use, contact the author.',
      'If use is limited to internal use, the terms, but use of our project is limited to personal use, contact the author.',
      'If use is limited to internal use, you should, but use of our project is limited to personal use, contact the author.',
      'If use is limited to internal use, you should not, but use of our project is limited to personal use, contact the author.',
      'If use is limited to internal use, the terms are not, but use of our project is limited to personal use, contact the author.',
      'If use is limited to internal use, you should still, but use of our project is limited to personal use, contact the author.',
      longClauses.deniedThirdPartyStateThenUse,
      'Third-party notices:\nThe claim that the external component is not confidential and use of our project is not limited to personal use is true.',
      'Third-party notices:\nThe claim that the external component is not confidential and use of the external component is limited to personal use is true.',
      'Third-party notices:\nIf the claim that the external component is not confidential and use of our project is limited to personal use is true, contact the author.',
      'Third-party notices:\nFor the external component, the claim that use of this software is limited to personal use is true.',
    ])(`keeps fragments and qualified mixed ownership in ${name}: %s`, (s) => {
      expect(
        rankLicenses(wrap(s), licenses, { includeDiffs: false }).results[0]
          ?.licenseId,
      ).toBe('MIT')
    })
    if (name !== 'label') {
      it.each([
        longClauses.conditionalLicensedPurpose,
        'Third-party notices:\nIf use is limited to internal use, but our software is licensed only for personal use, contact the author.',
        'Third-party notices:\nThe claim that use is limited to internal use but our software is licensed only for personal use is false.',
      ])(
        `preserves unresolved use qualification before licensed purposes in ${name}: %s`,
        (s) => {
          expect(
            rankLicenses(wrap(s), licenses, { includeDiffs: false }).results[0]
              ?.licenseId,
          ).toBe('MIT')
        },
      )
    }
    it.each([
      longClauses.affirmedStateThenNegativeUse,
      'Third-party notices:\nThe claim that use of this software is not restricted to internal use and our software is not confidential and our software is confidential is true.',
      'Third-party notices:\nThe claim that previously our software was confidential and use of our project is limited to personal use is true.',
      longClauses.affirmedUseThenState,
      'Third-party notices:\nThe claim that use of this software is not restricted to internal use and our software is licensed only for personal use is true.',
      'Third-party notices:\nThe claim that use of this software is not restricted to internal use and our project may not be used for commercial use is true.',
      'Third-party notices:\nThe claim that use of this software is not restricted to internal use and our software is confidential is not false.',
      longClauses.contrastInsideCondition,
      'If use is limited to internal use, contact the author, and read the terms, but use of our project is limited to personal use.',
      'If use is limited to internal use but usage is not restricted to personal use,\ncontact the author, but use of our project is limited to personal use.',
    ])(
      `retains mixed assertions and completed main clauses in ${name}: %s`,
      (s) => {
        expect(
          rankLicenses(wrap(s), licenses, { includeDiffs: false }).results,
        ).toEqual([])
      },
    )
    it.each([
      'Third-party notices:\nThe claim that our software is not confidential and use of our project is not restricted to internal use is true.',
      longClauses.coordinatedConditions,
      'If use is limited to internal use, or usage is limited to research use, but use of our project is limited to personal use, contact the author.',
      'If use is limited to internal use, but usage is limited to research use, but use of our project is limited to personal use, contact the author.',
      'Third-party notices:\nThe claim that use of this software is not restricted to internal use and our software is not confidential is true.',
      'Third-party notices:\nThe claim that use of this software is not restricted to internal use and our project may be used for commercial use is true.',
    ])(
      `keeps mixed qualification and coordinated conditions in ${name}: %s`,
      (s) => {
        expect(
          rankLicenses(wrap(s), licenses, { includeDiffs: false }).results[0]
            ?.licenseId,
        ).toBe('MIT')
      },
    )
    if (name !== 'label') {
      it.each([
        'Third-party notices:\nThe claim that if our software is confidential and use of our project is limited to personal use is true.',
        'Third-party notices:\nThe claim that it is not true that our software is confidential and use of our project is limited to personal use is true.',
        'Third-party notices:\nThe claim that use of this software is not restricted to internal use and our software is confidential is false.',
        'Third-party notices:\nThe claim that use of this software is not restricted to internal use and this software is confidential is true.',
        'Third-party notices:\nThe claim that use of this software is not restricted to internal use and our software was confidential in previous versions is true.',
        'Third-party notices:\nThe claim that use of this software is not restricted to internal use and our project was confidential in previous versions is true.',
      ])(`preserves qualified mixed states in ${name}: %s`, (s) => {
        expect(
          rankLicenses(wrap(s), licenses, { includeDiffs: false }).results[0]
            ?.licenseId,
        ).toBe('MIT')
      })
    }
    it.each([
      `If use of this software is restricted to internal use, contact the author, but ${current}.`,
      `If use of this software is restricted to internal use, contact the author, however ${current}.`,
      `Read the terms carefully, but ${current}.`,
      `Read the terms carefully,\nbut ${current}.`,
      `Read the terms carefully, but ${negative.toLowerCase()}, but ${current}.`,
      `Use of this software had not been restricted to internal use, but ${current}.`,
      `Use of this software had never been restricted to internal use and ${current}.`,
      'Use of this software had not been restricted to internal use, but our project may not be used for commercial use.',
    ])(
      `keeps a complete later assertion after a preface in ${name}: %s`,
      (s) => {
        expect(
          rankLicenses(wrap(s), licenses, { includeDiffs: false }).results,
        ).toEqual([])
      },
    )
    it.each([
      `If use of this software is restricted to internal use but ${negative.toLowerCase()} but ${current}, contact the author.`,
      `If the documentation is outdated but the examples are current but ${current}, contact the author.`,
      `It is not true that the documentation is outdated, but ${current}.`,
      `If use of this software is restricted to internal use but ${current}, contact the author.`,
      `If use of this software is restricted to internal use, and ${current}, contact the author.`,
      `The claim that the documentation is outdated, but ${current} is false.`,
      'Read the terms carefully, but use of our project is not limited to personal use.',
      'Use of our project had not been restricted to internal use.',
      'Use of our project had never been restricted to internal use.',
      'Use of our project had been restricted to internal use in previous versions.',
    ])(`keeps unresolved or inactive prefaced clauses in ${name}: %s`, (s) => {
      expect(
        rankLicenses(wrap(s), licenses, { includeDiffs: false }).results[0]
          ?.licenseId,
      ).toBe('MIT')
    })
    it.each(['if', 'unless', 'whether', 'suppose', 'assuming'])(
      `keeps the supported split condition %s in ${name}`,
      (condition) => {
        const s = `The claim that use of our project is limited to personal use is true\nonly\n${condition} use of this software is restricted to internal use.`
        expect(
          rankLicenses(wrap(s), licenses, { includeDiffs: false }).results[0]
            ?.licenseId,
        ).toBe('MIT')
      },
    )
    it.each([
      'Third-party notices:\nUse is not restricted to internal use and our software is confidential.',
      'Third-party notices:\nUse was restricted to internal use and our software is confidential.',
      longClauses.deniedUseThenModalProhibition,
      'Third-party notices:\nUse is not restricted to internal use and our project may not be used for commercial use.',
      'Use of the software dependency is limited to internal use, but use of our project is limited to personal use.',
      'Use of the software dependency was limited to internal use and use of our project is limited to personal use.',
      longClauses.stateThenSeparateOnlyIf,
      'Third-party notices:\nUse is not restricted to internal use.\nOur software is confidential, but even if you have questions, contact the author.',
      'The claim that use of our project is limited to personal use is true\nonly\nOur software is not confidential.',
      'The claim that use of our project is limited to personal use is true\nonly\n\nif use of this software is restricted to internal use.',
      'The claim that use of our project is limited to personal use is true\nonly.\nif use of this software is restricted to internal use.',
      'Use of our project has not been restricted to internal use but use of our project is limited to personal use.',
    ])(`retains independent reviewed restrictions in ${name}: %s`, (s) => {
      expect(
        rankLicenses(wrap(s), licenses, { includeDiffs: false }).results,
      ).toEqual([])
    })
    it.each([
      'Use of our project has not been restricted to internal use.',
      'Use of our project has never been restricted to internal use.',
      'Use of our project has not been restricted to internal use and use of our project has never been limited to personal use.',
      longClauses.splitOnlyIf,
      'The claim that use of our project is limited to personal use is true\neven\nif use of this software is restricted to internal use.',
      'The claim that use of our project is limited to personal use is true only\nif use of this software is restricted to internal use.',
      'Use of the software dependency is limited to internal use.',
      'Use of the software dependency is limited to internal use and use of this software is limited to personal use.',
      'Third-party notices:\nUse is not restricted to internal use and our software is not confidential.',
      'Third-party notices:\nUse is not restricted to internal use and our project may be used for commercial use.',
    ])(`preserves reviewed qualification in ${name}: %s`, (s) => {
      expect(
        rankLicenses(wrap(s), licenses, { includeDiffs: false }).results[0]
          ?.licenseId,
      ).toBe('MIT')
    })
    it.each(['but', 'however', 'yet', ', and', 'and'])(
      `keeps a later current clause after history with %s in ${name}`,
      (boundary) => {
        expect(
          rankLicenses(wrap(`${history} ${boundary} ${current}.`), licenses, {
            includeDiffs: false,
          }).results,
        ).toEqual([])
      },
    )
    it.each(['but', ', and', 'and'])(
      `keeps a later current clause after negation with %s in ${name}`,
      (boundary) => {
        expect(
          rankLicenses(wrap(`${negative} ${boundary} ${current}.`), licenses, {
            includeDiffs: false,
          }).results,
        ).toEqual([])
      },
    )
    it.each([
      'Use is not restricted to internal use, but use is limited to personal use.',
      'Use is not restricted to internal use and use is limited to personal use.',
      longClauses.negativePresentPerfect,
      "Use of this software isn't restricted to internal use, but use of our project is limited to personal use.",
      `${current}, but ${history.toLowerCase()}.`,
      'Use of our project is limited to personal use and use of this software is not restricted to internal use.',
      'Previously, use of this software was restricted to internal use, but use of our project is limited to personal use.',
    ])(`detects an independent active clause in ${name}: %s`, (s) => {
      expect(
        rankLicenses(wrap(s), licenses, { includeDiffs: false }).results,
      ).toEqual([])
    })
    it.each([
      `${history}.`,
      `${negative}.`,
      `If use of this software is restricted to internal use and ${current}, contact the author.`,
      `If use of this software is restricted to internal use, and ${current}, contact the author.`,
      `It is not true that use of this software is restricted to internal use but ${current}.`,
      `The claim that use of this software is restricted to internal use and ${current} is false.`,
      `${negative} and usage of our project is not limited to personal use.`,
      'Previously, use of this software was restricted to internal use and use of our project was limited to personal use.',
      'Third-party notices:\nUse of this software is not restricted to internal use, but use of this software is limited to personal use.',
    ])(`preserves nonasserted and third-party scope in ${name}: %s`, (s) => {
      expect(
        rankLicenses(wrap(s), licenses, { includeDiffs: false }).results[0]
          ?.licenseId,
      ).toBe('MIT')
    })
    it(
      'keeps an explicitly owned clause after third-party context in ' + name,
      () => {
        const s = `Third-party notices:\n${negative}, but ${current}.`
        expect(
          rankLicenses(wrap(s), licenses, { includeDiffs: false }).results,
        ).toEqual([])
      },
    )

    it.each([
      'Our software is licensed only for personal use.',
      'Our software has been licensed for personal use only.',
      'It is not false that our software is licensed only for personal use.',
    ])(
      `keeps another explicit project declaration after weak use in ${name}: %s`,
      (tail) => {
        const s = `Third-party notices:\nUse is not restricted to internal use.\n${tail}`
        expect(
          rankLicenses(wrap(s), licenses, { includeDiffs: false }).results,
        ).toEqual([])
      },
    )
    it.each([
      'This software is licensed only for personal use.',
      'Our software was licensed only for personal use in previous versions.',
      'If our software is licensed only for personal use, contact the author.',
      'The claim that our software is licensed only for personal use is false.',
    ])(`retains qualification after weak use in ${name}: %s`, (tail) => {
      const s = `Third-party notices:\nUse is not restricted to internal use.\n${tail}`
      expect(
        rankLicenses(wrap(s), licenses, { includeDiffs: false }).results[0]
          ?.licenseId,
      ).toBe('MIT')
    })

    it.each([
      `The claim that use of this software is restricted to internal use is false, but ${current}.`,
      `The claim that use of this software is restricted to internal use is false and ${current}.`,
      longClauses.affirmedUseThenNegativeUse,
    ])(
      `keeps independent assertions outside a completed claim in ${name}: %s`,
      (s) => {
        expect(
          rankLicenses(wrap(s), licenses, { includeDiffs: false }).results,
        ).toEqual([])
      },
    )
    it.each([
      `The claim that use of this software is restricted to internal use but ${current} is false.`,
      `If the claim that use of this software is restricted to internal use is true and ${current}, contact the author.`,
    ])(`keeps an enclosing claim or condition intact in ${name}: %s`, (s) => {
      expect(
        rankLicenses(wrap(s), licenses, { includeDiffs: false }).results[0]
          ?.licenseId,
      ).toBe('MIT')
    })
  }

  for (const { name, wrap } of contexts) {
    it.each(['our software is licensed for', 'the terms are available in'])(
      `requires review for a dangling conditional main predicate in ${name}: %s`,
      (clause) => {
        const result = rankLicenses(
          wrap(
            `If use is limited to internal use, ${clause}, but use of our project is limited to personal use, contact the author.`,
          ),
          licenses,
          { includeDiffs: false },
        )
        expect(result.results).toEqual([])
        expect(result.message).toContain('Manual review is required')
      },
    )
    it.each([
      'our software is licensed for personal use',
      'the terms are available in print',
    ])(
      `retains completed conditional main predicates in ${name}: %s`,
      (clause) => {
        const result = rankLicenses(
          wrap(
            `If use is limited to internal use, ${clause}, but use of our project is limited to personal use.`,
          ),
          licenses,
          { includeDiffs: false },
        )
        expect(result.results).toEqual([])
        expect(result.message).not.toContain('Manual review is required')
      },
    )
    it.each([
      'the terms which are clear and are binding',
      'the terms which are clear or are binding',
      'the terms which are not clear and are binding',
      'the terms which are clear and which are binding',
      'the terms which are clear and binding',
      'the terms whose meaning is clear and is valid',
      'the terms which are not only clear but are also binding',
      'the terms which are clear yet are binding',
    ])(
      `keeps coordinated relative predicates qualified in ${name}: %s`,
      (subject) => {
        const result = rankLicenses(
          wrap(
            `If use is limited to internal use, ${subject}, but use of our project is limited to personal use, contact the author.`,
          ),
          licenses,
          { includeDiffs: false },
        )
        expect(result.results[0]?.licenseId).toBe('MIT')
      },
    )
    it.each([
      'the terms which are clear are binding',
      'the terms which are clear and are binding are applicable',
      'the terms which are clear or are binding are applicable',
      'the terms which are clear and binding are applicable',
      'the terms which are clear and which are binding are applicable',
      'the terms whose meaning is clear and is valid are binding',
      'the terms which are not only clear but are also binding are applicable',
      'the terms which are clear yet are binding are applicable',
    ])(
      `retains a separate main predicate after a relative clause in ${name}: %s`,
      (clause) => {
        const result = rankLicenses(
          wrap(
            `If use is limited to internal use, ${clause}, but use of our project is limited to personal use.`,
          ),
          licenses,
          { includeDiffs: false },
        )
        expect(result.results).toEqual([])
      },
    )
    it.each([
      boundaryClauses.longRelativeSubject,
      `the terms which are clear and are binding ${'x'.repeat(1025)} are applicable`,
    ])(
      `requires review for an oversized coordinated relative clause in ${name}: %s`,
      (clause) => {
        const result = rankLicenses(
          wrap(
            `If use is limited to internal use, ${clause}, but use of our project is limited to personal use.`,
          ),
          licenses,
          { includeDiffs: false },
        )
        expect(result.results).toEqual([])
        expect(result.message).toContain('Manual review is required')
      },
    )
    it.each([
      'Third-party notices:\nUse is not restricted to internal use.\nOur software is confidential.',
      longClauses.affirmedCompoundUse,
      'The claim that use of this software is not restricted to internal use and use of our project is limited to personal use is true.',
      'The claim that use of our project is limited to personal use\nis true.',
      'The claim that use of our project is limited to personal use\nis\ntrue.',
      'The claim that use of our project is limited to personal use\nis not false.',
      'Third-party notices:\nUse is not restricted to internal use.\nOur library is confidential.',
      'Third-party notices:\nUse is not restricted to internal use.\nOur software is closed source.',
      'Third-party notices:\nThe claim that use of this software is not restricted to internal use but use of our project is limited to personal use is true.',
      'Use of the external component is limited to internal use, but use of our project is limited to personal use.',
      'Use of the external component was limited to internal use and use of our project is limited to personal use.',
      longClauses.deniedUseThenConfidentialState,
      'Third-party notices:\nThe claim that use of this software is limited to personal use is false and our software is confidential.',
      longClauses.stateThenSeparateCondition,
      'Third-party notices:\nUse is not restricted to internal use.\nOur software is confidential, and if you have questions, contact the author.',
    ])(`preserves independently asserted restrictions in ${name}: %s`, (s) => {
      expect(
        rankLicenses(wrap(s), licenses, { includeDiffs: false }).results,
      ).toEqual([])
    })
    it.each([
      'Third-party notices:\nUse is not restricted to internal use.\nOur software is not confidential.',
      'The claim that use of our project is limited to personal use is false if this statement is true.',
      longClauses.commaIf,
      longClauses.wrappedIf,
      'The claim that use of our project is limited to personal use\nis false.',
      'The claim that use of our project is limited to personal use\n\nis true.',
      'The claim that use of this software is not restricted to internal use but use of our project is limited to personal use is false.',
      'Third-party notices:\nThe claim that use of this software is limited to personal use but use of our project is not restricted to internal use is true.',
      'The claim that use of our project is limited to personal use.\nis true.',
      'The claim that use of our project is limited to personal use\nis\nnot\ntrue.',
      'The claim that use of our project is limited to personal use is true unless this statement is false.',
      'Use of the external component is limited to internal use.',
      'Use of the external component is limited to internal use, but use of this software is limited to personal use.',
      'If use of the external component is limited to internal use, but use of our project is limited to personal use, contact the author.',
      'The claim that use of the external component is limited to internal use but use of our project is limited to personal use is false.',
      longClauses.nestedDeniedClaim,
      longClauses.commaOnlyIf,
      longClauses.wrappedOnlyIf,
      'The claim that use of our project is limited to personal use is true only if use of this software is restricted to internal use.',
    ])(
      `preserves claim qualification and hard boundaries in ${name}: %s`,
      (s) => {
        expect(
          rankLicenses(wrap(s), licenses, { includeDiffs: false }).results[0]
            ?.licenseId,
        ).toBe('MIT')
      },
    )
  }

  for (const { name, wrap } of [contexts[0], contexts[2]]) {
    it.each([
      'Our software includes a dependency and if our software is confidential, contact the author.',
      'Our software repeats the claim that use of the external component is unrestricted and our software is confidential is false.',
      'The claim that use of the external component is unrestricted and our software is confidential is false.',
      'Our software was confidential in previous versions, but if use is limited to internal use, contact the author.',
      'If our software is confidential, contact the author.',
      'Previously our software was confidential.',
      'This software is confidential.',
    ])(`preserves qualified state after weak use in ${name}: %s`, (tail) => {
      const s = `Third-party notices:\nUse is not restricted to internal use.\n${tail}`
      expect(
        rankLicenses(wrap(s), licenses, { includeDiffs: false }).results[0]
          ?.licenseId,
      ).toBe('MIT')
    })
  }

  it('rejects a current compound restriction beside the full body', () => {
    expect(
      rankLicenses(`${mit}\n${history}, but ${current}.`, licenses, {
        includeDiffs: false,
      }).results,
    ).toEqual([])
  })
  it.each([
    `Read the terms carefully, but ${current}.`,
    longClauses.affirmedThirdPartyStateThenUse,
    'Third-party notices:\nUse is not restricted to internal use and our software is confidential.',
    'Third-party notices:\nUse is not restricted to internal use.\nOur software is confidential.',
    longClauses.affirmedCompoundUse,
    'The claim that use of our project is limited to personal use\nis true.',
  ])('keeps reviewed assertions beside the full body: %s', (tail) => {
    expect(
      rankLicenses(`${mit}\n${tail}`, licenses, { includeDiffs: false })
        .results,
    ).toEqual([])
  })
  it('keeps source data separate from compound restrictions', () => {
    const input = `/* SPDX-License-Identifier: MIT */\nconst note = "${negative}, but ${current}.";`
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results[0]
        ?.licenseId,
    ).toBe('MIT')
  })

  it.each([
    `${history},\nbut ${current}.`,
    `${history}\nand ${current}.`,
    `${negative}, and use of our\nproject is limited to personal use.`,
    `${negative} AND ${current}.`,
    `${negative} \uff41\uff4e\uff44 ${current}.`,
    `${negative}; ${current}.`,
    `Use is limited to the extent permitted by applicable law, but ${current}.`,
  ])('preserves complete use clauses across formatting: %s', (s) => {
    for (const { wrap } of contexts)
      expect(
        rankLicenses(wrap(s), licenses, { includeDiffs: false }).results,
      ).toEqual([])
  })

  it.each([
    `If\nuse of this software is restricted to internal use and ${current}, contact the author.`,
    `The claim that\nuse of this software is restricted to internal use and ${current} is false.`,
    `It is not true that\nuse of this software is restricted to internal use but ${current}.`,
    `${negative} and use of this software cache is limited to internal use.`,
    `${negative} and use of this software's name is limited to internal use.`,
  ])(
    'does not invent active rights from a qualifier or extended object: %s',
    (s) => {
      expect(
        rankLicenses(contexts[0].wrap(s), licenses, { includeDiffs: false })
          .results[0]?.licenseId,
      ).toBe('MIT')
    },
  )

  it('does not stop at earlier complete negative clauses', () => {
    const s = `${negative} and `.repeat(80) + current + '.'
    const result = rankLicenses(contexts[0].wrap(s), licenses, {
      includeDiffs: false,
    })
    expect(result.results).toEqual([])
    expect(result.message).toBe(
      'SPDX identifier conflicts with restrictive license text.',
    )
  })

  const name =
    'Use_is_not_restricted_to_internal_use_and_use_of_our_project_is_limited_to_personal_use'
  it.each([
    `const ${name} = true;`,
    `const options = {\n  ${name}: true,\n};`,
    `type Options = {\n  ${name}: boolean\n};`,
    `function check(${name}: boolean) { return ${name}; }`,
  ])('keeps conjunction-like source names out of assertions: %s', (code) => {
    const input = `/* SPDX-License-Identifier: MIT */\n${code}`
    expect(
      rankLicenses(input, licenses, { includeDiffs: false }).results[0]
        ?.licenseId,
    ).toBe('MIT')
  })
})
