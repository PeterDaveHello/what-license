import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'
import parse5 from './fixtures/parse5-MIT.txt?raw'

const [copyright, grant, notice, disclaimer] = parse5.trim().split('\n\n')
const terms = [grant, notice, disclaimer].join('\n\n')
const isc = licenses.find((entry) => entry.licenseId === 'ISC')!.text

describe('untitled MIT operative text', () => {
  it.each([
    ['parse5', parse5],
    ['reflowed paragraphs', copyright + '\r\n' + terms.replace(/\s+/g, ' ')],
    ['no copyright prefix', terms],
    ...['2019-2024', '2019–2024', '2019 and 2024'].map((years) => [
      years,
      'Copyright (c) ' + years + ' John Smith\n' + terms,
    ]),
    ['two copyright holders', 'Copyright 2020 Ada Smith\n' + parse5],
    [
      'template copyright',
      'Copyright (c) <year> <copyright holders>\n' + terms,
    ],
  ])(
    'identifies the complete %s text without certifying identity',
    (_, text) => {
      const response = rankLicenses(text, licenses)
      expect(response.inputType).toBe('full-license-text')
      expect(response.results[0]).toMatchObject({
        licenseId: 'MIT',
        inputType: 'full-license-text',
        scoreIsSynthetic: false,
        flags: { needsManualReview: true },
      })
      expect(response.results[0].confidence).not.toBe('Exact')
      expect(response.results[0].diff).toContain('+ mit license')
      if (text.includes(copyright))
        expect(response.results[0].diff).toContain(
          'ivan nikulin (ifaaan@gmail.com, https://github.com/inikulin)',
        )
    },
  )

  it.each([
    ['extra preface', 'Release notes\n' + parse5],
    [
      'prose in the copyright line',
      copyright + '. See release notes.\n' + terms,
    ],
    ['extra tail', parse5 + '\nRelease notes'],
    ['duplicated grant', parse5.replace(grant, grant + '\n' + grant)],
    ['another license before MIT', isc + '\n' + parse5],
    ['another license after MIT', parse5 + '\n' + isc],
    ['ISC body alone', isc],
    ['missing notice', parse5.replace(notice, '')],
    ['missing liability sentence', parse5.split(' IN NO EVENT')[0]],
    ['reversed grant', parse5.replace('hereby granted', 'hereby denied')],
  ])('does not identify %s as complete MIT', (_, text) => {
    const response = rankLicenses(text, licenses, { includeDiffs: false })
    expect(response.results).not.toContainEqual(
      expect.objectContaining({
        licenseId: 'MIT',
        inputType: 'full-license-text',
      }),
    )
  })
})
