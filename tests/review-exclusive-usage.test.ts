import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'
import { exclusivePurpose } from './fixtures/declaration-scope'

const spdx = 'SPDX-License-Identifier: MIT'
const mit = licenses.find((entry) => entry.licenseId === 'MIT')!.text
const permission =
  'Commercial use is allowed only with prior written permission.'
const research = 'This software is for research purposes only.'

describe('line-wrapped exclusive SPDX conditions', () => {
  it('preserves nonbinding purpose statements after a license label', () => {
    for (const text of [
      exclusivePurpose.replace('.', '?'),
      exclusivePurpose.replace(' only', ''),
      'Example:\n' + exclusivePurpose,
    ]) {
      const result = rankLicenses('License: MIT\n' + text, licenses, {
        includeDiffs: false,
      })
      expect(result.results[0], text).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Likely',
      })
    }
  })

  const rank = (statement: string) =>
    rankLicenses(spdx + '\n\n' + statement, licenses, { includeDiffs: false })

  it.each([
    permission.replace('written ', 'written\n'),
    research.replace('purposes ', 'purposes\n'),
  ])('keeps the assertion and its boundaries: %s', (term) => {
    for (const statement of [
      term,
      term.replace('\n', '\r\n'),
      'Is this permitted?\n' + term,
      'Third-party notices:\n' + term + '\nProject terms:\n' + term,
    ]) {
      const response = rank(statement)
      expect(response.results, statement).toHaveLength(0)
      expect(response.message, statement).toContain('restrictive license text')
    }

    for (const statement of [
      term.replace('.', '?'),
      term.replace('\n', '.\n'),
      term.replace('\n', ';\n'),
      term.replace('\n', '\n\n'),
      term.replace('\n', '\nWe reviewed the '),
      'Example: ' + term,
      '"' + term + '"',
      'Third-party notices:\n' + term,
    ]) {
      expect(rank(statement).results[0], statement).toMatchObject({
        licenseId: 'MIT',
        confidence: 'Exact',
      })
    }
  })

  it.each([
    'Commercial use of the third-party library is allowed only with prior written\npermission.',
    'The third-party library is for research purposes\nonly.',
    'Commercial use is allowed with prior written\npermission.',
    'This software is for research purposes\nas well as commercial use.',
  ])('does not infer an exclusive project condition: %s', (statement) => {
    expect(rank(statement).results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })
})

const holderPermission =
  'Commercial use is allowed only with prior written permission from the copyright holder.'
const teamPermission =
  'Commercial use is allowed only with permission from the support team.'
const researchOnly = 'This software is only for research purposes.'
const providedForResearch =
  'This software is provided for research purposes only.'
const exclusiveTerms = [
  permission,
  research,
  holderPermission,
  teamPermission,
  researchOnly,
  providedForResearch,
]

describe.each([
  ['bare header', 'MIT'],
  ['SPDX', spdx],
  ['license label', 'License: MIT'],
  ['MIT body', mit],
])('exclusive usage after %s', (_name, header) => {
  function rank(statement: string) {
    const separator = header === 'MIT' ? '\n' : '\n\n'
    return rankLicenses(header + separator + statement, licenses, {
      includeDiffs: false,
    }).results
  }

  it.each([
    ...exclusiveTerms,
    'Commercial use of this software is permitted only with written consent.',
    'Redistribution is permitted only with consent from the copyright holders.',
    'Redistribution is permitted only with written approval from the support team.',
    'These files are only for educational purposes.',
    'Our project is provided for evaluation purposes only.',
    research.replace('.', '?') + ' ' + permission,
    permission + ' ' + research.replace('.', '?'),
  ])('rejects an asserted restriction: %s', (statement) => {
    expect(rank(statement)).toHaveLength(0)
  })

  it.each([
    ...exclusiveTerms.map((term) => term.replace('.', '?')),
    'Is commercial use allowed only with prior written permission?',
    'Is commercial use allowed only with prior written permission from the copyright holder?',
    'Is this software for research purposes only?',
    'Is this software only for research purposes?',
    'Is this software provided for research purposes only?',
    'Commercial use is allowed with prior written permission.',
    'Commercial use is allowed without prior written permission.',
    'Commercial use is allowed only with permission notices.',
    'Commercial use is allowed with prior written permission from the copyright holder.',
    'Commercial use is allowed with permission from the support team.',
    'Commercial use is allowed only with permission notices from the support team.',
    'Support for commercial use is allowed only with permission from the support team.',
    'Commercial use is allowed only with permission from the copyright holder for support.',
    'Support for commercial use is allowed only with permission from the copyright holder.',
    'Commercial use of the third-party library is allowed only with permission from the copyright holder.',
    'This software is for research purposes.',
    'This software is provided for research purposes.',
    'This software is not only for research purposes.',
    'This software is only for support purposes.',
    'Support is only for research purposes.',
    'Support for this software is only for research purposes.',
    'Support is provided for research purposes only.',
    'The manual asks whether this software is only for research purposes.',
    'The third-party library is only for research purposes.',
    'The manual asks whether this software is for research purposes only.',
    'Commercial use of the third-party library is allowed only with prior written permission.',
    'The third-party library is for research purposes only.',
  ])('keeps the project license: %s', (statement) => {
    expect(rank(statement)[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: header === spdx || header === 'MIT' ? 'Exact' : 'Likely',
    })
  })

  it.each(exclusiveTerms)('respects the section owner: %s', (term) => {
    const notice = 'Third-party notices:\n' + term
    expect(rank(notice)[0]?.licenseId).toBe('MIT')
    expect(rank(notice + '\nProject terms:\n' + term)).toHaveLength(0)
  })

  it.each(exclusiveTerms)('separates quotations from terms: %s', (term) => {
    const quote = '"' + term + '"'
    expect(rank(quote)[0]?.licenseId).toBe('MIT')
    expect(rank(quote + '\n' + term)).toHaveLength(0)
  })

  it.each(exclusiveTerms)('limits the example to one statement: %s', (term) => {
    for (const caption of ['Example: ', 'Example:\n']) {
      const example = caption + term
      expect(rank(example)[0]?.licenseId, example).toBe('MIT')
      expect(rank(example + '\n' + term), example).toHaveLength(0)
      expect(rank(example + ' ' + permission), example).toHaveLength(0)
    }
    expect(rank('Project:\nSample:\r\n' + term)[0]?.licenseId).toBe('MIT')
    expect(
      rank('Example:\n' + term + '\nProject terms:\n' + term),
    ).toHaveLength(0)
    expect(rank('Example\n' + term)).toHaveLength(0)
    expect(rank('Example:\n\n' + term)).toHaveLength(0)
  })

  it.each([
    researchOnly.replace('research ', 'research\n'),
    providedForResearch.replace('research ', 'research\n'),
    holderPermission.replace('written ', 'written\n'),
    holderPermission
      .replace('prior ', 'prior\n')
      .replace('copyright ', 'copyright\n'),
  ])('limits a wrapped example to its own statement: %s', (wrapped) => {
    for (const newline of ['\n', '\r\n']) {
      const term = wrapped.replaceAll('\n', newline)
      const example = 'Example:' + newline + term
      expect(rank(example)[0]?.licenseId, example).toBe('MIT')
      expect(rank('Sample: ' + term)[0]?.licenseId, term).toBe('MIT')
      expect(rank(example + newline + permission), example).toHaveLength(0)
      expect(rank(example + ' ' + researchOnly), example).toHaveLength(0)
      expect(rank(example.slice(0, -1) + newline + permission)).toHaveLength(0)
      expect(rank('Example:' + newline + newline + term)).toHaveLength(0)
    }
  })

  it.each([holderPermission, researchOnly, providedForResearch])(
    'keeps an independent restriction next to a question: %s',
    (term) => {
      expect(rank('Is this permitted? ' + term)).toHaveLength(0)
      expect(rank(term.replace('.', '?') + ' ' + permission)).toHaveLength(0)
    },
  )

  it.each([
    'Commercial use is allowed with prior written permission from the copyright holder.',
    'Support for commercial use is allowed only with permission from the copyright holder.',
    'Support is only for research purposes.',
    'This software is not only for research purposes.',
  ])('preserves adjacent project terms: %s', (statement) => {
    expect(rank(statement + ' ' + researchOnly)).toHaveLength(0)
    expect(rank(holderPermission + ' ' + statement)).toHaveLength(0)
  })
})
