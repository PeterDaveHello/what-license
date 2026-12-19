import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'

const apache = licenses.find((entry) => entry.licenseId === 'Apache-2.0')!
const dependency = 'The module is confidential (vendored dependency).'

function rank(tail: string) {
  return rankLicenses(
    `SPDX-License-Identifier: MIT\n\n${apache.text}\n\n${tail}`,
    licenses,
    { includeDiffs: false },
  )
}

describe('complete exterior metadata', () => {
  it.each([
    'It is restricted to academic use only.',
    'Distribution requires prior written approval.',
    'Distribution of a bundled component requires prior written consent.',
  ])('preserves a scoped dependency clause: %s', (clause) => {
    const input = dependency + '\n' + clause
    expect(rank(input).results[0]).toMatchObject({
      licenseId: apache.licenseId,
      confidence: 'Exact',
      flags: { needsManualReview: false },
    })
    const extended = rank(input + '\nA separate fee is due for every copy.')
    expect(extended.results[0]?.confidence).not.toBe('Exact')
    if (extended.results[0])
      expect(extended.results[0].flags.needsManualReview).toBe(true)
  })

  it.each([
    'Distribution of this project requires prior written consent.',
    'Project license:\nDistribution requires prior written consent.',
  ])('does not carry third-party scope onto the project: %s', (clause) => {
    expect(rank(dependency + '\n' + clause).results).toEqual([])
  })

  it('checks all lines of a wrapped notice object and following grant', () => {
    const notice = 'Commercial use requires permission\nnotice retention'
    const grant = 'This project\nis licensed under Apache-2.0.'
    expect(rank(notice + '\n' + grant).results[0]?.confidence).toBe('Exact')
    expect(
      rank(notice + '\n僅限非商業用途\n' + grant).results[0]?.confidence,
    ).not.toBe('Exact')
  })

  it('does not turn a conditional grant or an extra list operand into metadata', () => {
    for (const note of [
      'If this project is not licensed under Apache-2.0, pay the maintainer.',
      'This project is licensed under Apache-2.0 or a separate paid agreement.',
    ])
      expect(rank(note).results[0]?.confidence).not.toBe('Exact')
  })

  it.each(['', 'A fee is due, '])(
    'does not certify a repeated preamble (%#)',
    (additionalClause) => {
      const id = 'GPL-2.0-only'
      const gpl = licenses.find((entry) => entry.licenseId === id)!
      const input =
        'Ordinary note, '.repeat(1_000) +
        additionalClause +
        'Ordinary note, '.repeat(1_000) +
        'this project is licensed under ' +
        id +
        '.\n\n' +
        gpl.text
      const result = rankLicenses(input, licenses, { includeDiffs: false })
        .results[0]
      expect(result).toMatchObject({
        licenseId: id,
        flags: { needsManualReview: true },
        scoreIsSynthetic: false,
      })
      expect(result.confidence).not.toBe('Exact')
      expect(result.explanation).toContain(
        'complete body is present with additional text',
      )
    },
  )

  it('rejects unexplained text in or after an otherwise valid annotation', () => {
    for (const tail of [
      'Apache License 2.0 for private use only (bundled dependency and a charge per copy).',
      'If the LICENSE file is missing, contact us and pay for every copy.',
      'Previously licensed as\nLicense: Proprietary. Distribution costs ten dollars.',
      'Liability is limited to the extent of direct damages and a fee is due.',
    ])
      expect(rank(tail).results[0]?.confidence).not.toBe('Exact')
  })
})
