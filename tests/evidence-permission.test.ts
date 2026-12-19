import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'

function rank(body: string) {
  return rankLicenses('SPDX-License-Identifier: MIT\n' + body, licenses, {
    includeDiffs: false,
  })
}

describe('project permission restrictions after an SPDX declaration', () => {
  describe.each([
    'Permission to redistribute this software is denied',
    'Permission to redistribute this software is expressly denied',
    'Permission to redistribute this software is withheld',
    'Permission is denied to redistribute this software',
    'Permission is withheld to redistribute this software',
    'Commercial exploitation is forbidden',
  ])('%s', (statement) => {
    const ban = statement + '.'
    it.each([
      ban,
      `"${ban}" ${ban}`,
      `“${ban}”\n\n${ban}`,
      `"${statement}\n\n${ban}\n"`,
    ])('rejects the declaration for an independent ban: %s', (body) => {
      const response = rank(body)
      expect(response.results).toEqual([])
      expect(response.message).toContain('restrictive license text')
    })
    it.each([
      statement.replace(' is ', ' is not ') + '.',
      statement + '?',
      'It is not true that\n' + ban,
      'Third-party notices:\n' + ban + '\n' + ban,
      'Example:\n' + ban,
      '> ' + ban,
      `"${ban}"`,
    ])('preserves the confirmed declaration: %s', (body) => {
      expect(rank(body).results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
        flags: { needsManualReview: false },
      })
    })
  })

  it.each([
    'Permission is denied to sell this software.',
    'Permission is expressly denied to sell this software.',
    'Permission is denied to copy or distribute this software.',
    'Permission to copy or distribute this software is denied.',
    'Permission to sell this software is denied.',
    'Third-party notices:\nPermission to redistribute our project is withheld.',
    "Permission to reproduce or reverse engineer our library is hereby denied without the author's consent.",
    'Permission to use or distribute this software\nis denied.',
    'Permission to copy or distribute\nthis software\nis denied.',
    '/* Permission to sell\n * this software is denied. */',
    'Commercial use requires prior written consent.',
    'All commercial use requires prior written consent.',
    'All commercial use\nrequires prior written consent.',
    'All commercial use\nrequires prior\nwritten consent.',
    '/* All commercial use\n * requires prior written consent. */',
    'Permission to sell this software is denied? All commercial use requires prior written consent.',
    'Permission to sell this software is denied. All commercial use is welcome.',
    'All commercial use requires prior written consent? Permission to sell this software is denied.',
    'Permission to sell this software is denied. All commercial use requires prior written consent?',
    'Example:\nPermission to sell this software is denied. All commercial use requires prior written consent.',
  ])('reports conflicting restrictive text: %s', (body) => {
    const response = rank(body)
    expect(response.results.map((result) => result.licenseId)).toEqual([])
    expect(response.message).toContain('restrictive license text')
  })

  it.each([
    'Permission to sell this software is denied?',
    '/* Permission to sell this software\n * is denied? */',
    'Permission to sell this software is not denied.',
    'It is not true that permission to sell this software is denied.',
    'It is not true that\npermission to sell this software is denied.',
    'If permission to sell this software is denied, contact the author.',
    'Permission to sell this software manual is denied.',
    'Permission to redistribute the bundled dependency is expressly denied.',
    'Third-party notices:\nPermission to sell this software is denied.',
    'Example: Permission to sell this software is denied.',
    'Example:\nPermission to sell this software is denied.',
    'All commercial use is welcome.',
    'All commercial use does not require prior written consent.',
    'Does all commercial use require prior written consent?',
    'All commercial use requires prior written consent?',
    'All commercial use\nrequires prior written consent?',
    '/* All commercial use\n * requires prior written consent? */',
    'All commercial use requires no prior written consent.',
    'If all commercial use requires prior written consent, contact the author.',
    'Third-party notices:\nAll commercial use requires prior written consent.',
    'Third-party notices:\nAll commercial use\nrequires prior written consent.',
    'It is not true that\nall commercial use requires prior written consent.',
    'Example: All commercial use requires prior written consent.',
    'Example:\nAll commercial use requires prior written consent.',
    'All commercial use of the bundled dependency requires prior written consent.',
  ])('preserves the confirmed declaration: %s', (body) => {
    expect(rank(body).results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
      flags: { needsManualReview: false },
    })
  })
})

describe('line comment permission scope boundaries', () => {
  it.each([
    '// Example:\n# All commercial use requires prior written consent.',
    '# Example:\n// Permission to sell this software is denied.',
    '// Example:\n//\n// All commercial use requires prior written consent.',
    '// Example:\nconst example = true\n// Permission to sell this software is denied.',
    '// Example:\n// Permission to sell this software is denied. All commercial use requires prior written consent.',
  ])('does not qualify an independent restriction: %s', (body) => {
    const response = rankLicenses(
      '// SPDX-License-Identifier: MIT\n' + body,
      licenses,
      {
        includeDiffs: false,
      },
    )
    expect(response.results.map((result) => result.licenseId)).toEqual([])
    expect(response.message).toContain('restrictive license text')
  })
})

describe.each(['', '// ', '# '])(
  'permission statements with shell %j',
  (shell) => {
    function rankLines(body: string) {
      const input = ('SPDX-License-Identifier: MIT\n' + body)
        .split('\n')
        .map((line) => shell + line)
        .join('\n')
      return rankLicenses(input, licenses, { includeDiffs: false })
    }

    const denial = 'Permission to redistribute this software is withheld.'
    it.each([
      `"${denial}"`,
      `"${denial} ${denial}"`,
      `"${denial}" "${denial}"`,
    ])('keeps quoted denials separate from live terms: %s', (quoted) => {
      expect(rankLines(quoted).results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
        flags: { needsManualReview: false },
      })
      const response = rankLines(`${quoted} ${denial}`)
      expect(response.results).toEqual([])
      expect(response.message).toContain('restrictive license text')
    })

    describe.each([
      ['All commercial use', 'requires prior written consent'],
      ['Permission to copy or distribute this software', 'is denied'],
    ])('%s %s', (subject, predicate) => {
      const wrapped = subject + '\n' + predicate
      const independent = 'Do not redistribute this software.'
      it.each([
        `Example:\n${subject} ${predicate}.`,
        `Example:\n${wrapped}.`,
        `Third-party notices:\n${wrapped}.`,
        `${wrapped}?`,
        `It is not true that\n${wrapped}.`,
      ])('preserves MIT: %s', (body) => {
        expect(rankLines(body).results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
      })

      it.each([
        wrapped + '.',
        `Example:\n${wrapped}.\n${independent}`,
        `${wrapped}?\n${independent}`,
        `${independent}\n${wrapped}?`,
      ])('rejects MIT: %s', (body) => {
        const response = rankLines(body)
        expect(response.results.map((result) => result.licenseId)).toEqual([])
        expect(response.message).toContain('restrictive license text')
      })
    })

    it.each([
      'Permission to sell this software manual\nis denied.',
      'All commercial use of the bundled dependency\nrequires prior written consent.',
    ])('keeps the scope of the complete subject: %s', (body) => {
      expect(rankLines(body).results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    })
  },
)
