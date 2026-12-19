import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'

const expiry = 'This license expires after 30 days.'
const relativeExpiry = 'This license expires in 30 days.'
const location = 'This license permits use in Canada only.'
const commercialLocation = 'This license allows commercial use in Canada only.'
const datedExpiry = 'This license expires on December 31, 2026.'
const quebec = 'This license permits use in Québec only.'
const trinidad = 'This license permits use in Trinidad and Tobago only.'
const isoExpiry = 'This license expires on 2026-12-31.'
const dayFirstExpiry = 'This license expires on 31 December 2026.'
const markedPlaces =
  'This license permits use in Que\u0301bec and Montre\u0301al only.'
const terms = [
  expiry,
  relativeExpiry,
  location,
  commercialLocation,
  datedExpiry,
  isoExpiry,
  dayFirstExpiry,
  quebec,
  trinidad,
  markedPlaces,
]

function rank(notice: string, declaration = 'SPDX-License-Identifier: MIT') {
  return rankLicenses(declaration + '\n' + notice, licenses, {
    includeDiffs: false,
  })
}

describe('expiry and location restrictions on the declared license', () => {
  it.each([
    ['SPDX-License-Identifier: MIT', 'Exact'],
    ['License: MIT', 'Likely'],
    ['Licensed under the MIT License.', 'Likely'],
  ])(
    'limits the example under %s to the illustrated term',
    (header, confidence) => {
      for (const use of ['use', 'commercial use']) {
        const term = 'This license permits ' + use + ' in Canada only.'
        const example = 'Example:\n' + term
        expect(rank(example, header).results[0], use).toMatchObject({
          licenseId: 'MIT',
          confidence,
        })
        const live = rank(example + '\n' + term, header)
        expect(live.results, use).toEqual([])
        expect(live.message, use).toContain('restrictive license text')
      }
    },
  )

  describe.each([
    ['SPDX-License-Identifier: MIT', 'Exact'],
    ['License: MIT', 'Likely'],
    ['Licensed under the MIT License', 'Likely'],
  ])('%s', (declaration, confidence) => {
    it.each([
      [expiry, 'Support for this package expires after 30 days.'],
      [relativeExpiry, 'This license expires in 0 days.'],
      ...['allows', 'permits'].map((verb) => {
        const use = 'This license ' + verb + ' commercial use in Canada'
        return [use + ' only.', use + '.']
      }),
      [
        'The license for this package permits commercial use only within Québec.',
        'The license for the bundled package permits commercial use only within Québec.',
      ],
      [
        commercialLocation,
        'This license allows commercial use in Canada and offers support in France only.',
      ],
    ])('distinguishes %s from %s', (restricted, unrestricted) => {
      expect(rank(unrestricted, declaration).results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence,
      })
      const result = rank(restricted, declaration)
      expect(result.results).toEqual([])
      expect(result.message).toContain('restrictive license text')
    })

    it.each([
      '"' + commercialLocation + '"',
      'Third-party notices:\n' + commercialLocation,
      'This license permits commercial use in Canada.',
    ])('keeps a later project restriction independent of %s', (notice) => {
      expect(rank(notice, declaration).results[0]).toMatchObject({
        licenseId: 'MIT',
        confidence,
      })
      const live = 'Our project license permits commercial use in Canada only.'
      const result = rank(notice + '\n' + live, declaration)
      expect(result.results).toEqual([])
      expect(result.message).toContain('restrictive license text')
    })

    it.each([
      'Canada and the United States',
      'Baden-Württemberg',
      'Baden\u2011Württemberg',
    ])('distinguishes exclusive use in %s from unrestricted use', (place) => {
      const use = 'This license permits use in ' + place
      const result = rank(use + ' only.', declaration)
      expect(result.results).toEqual([])
      expect(result.message).toContain('restrictive license text')
      for (const suffix of [
        ' only?',
        '.',
        ' and offers support in France only.',
      ]) {
        const match = rank(use + suffix, declaration).results[0]
        expect(match, suffix).toMatchObject({
          licenseId: 'MIT',
          confidence,
        })
      }
    })
  })

  it.each([
    ...terms,
    'This license allows use only within 日本.',
    'This license expires on 2028-02-29.',
    "This package's license expires after 2 weeks.",
    'The license for this package permits use only in New Zealand.',
    'Third-party notices:\nOur project license expires after 30 days.',
    'Support is available in Canada only. ' + location,
    'This license expires after 30 days? ' + expiry,
    ...terms.flatMap((term) => [
      term.replaceAll(' ', '\n'),
      '// ' + term.replaceAll(' ', '\n// '),
      term.slice(0, -1) + '?\n' + term,
      'It is not true that ' + term + '\n' + term,
    ]),
  ])('reports the project restriction: %s', (notice) => {
    const result = rank(notice)
    expect(result.results).toEqual([])
    expect(result.message).toContain('restrictive license text')
  })

  it.each([
    'This license does not expire after 30 days.',
    'This license previously expired after 30 days.',
    'This license permits use in Canada.',
    'This license permits use not only in Canada.',
    'This license permits use in Canada and offers support in France only.',
    'This license permits use in Canada with priority support only.',
    'This license permits use in Canada, technical assistance only.',
    'This license offers support for 30 days.',
    'Support for this package expires after 30 days.',
    'This license provides support in Canada only.',
    'The bundled package license expires after 30 days.',
    'The license for the bundled package permits use in Canada only.',
    'Third-party notices:\n' + expiry + '\n' + location,
    'This package expires after 30 days.',
    'The package is available in Canada only.',
    'This license expires on December 31, 2026 for support only.',
    'This license permits use in Québec and offers support in France only.',
    'This license permits use in Québec and Technical Support only.',
    'This license permits use in only.',
    ...[
      '12345678',
      '2026 12 31',
      '2026/12/31',
      '2026-1-03',
      '2026-13-01',
      '2026-02-29',
      '31 April 2026',
      'December/31/2026',
      'December 31 garbage 2026',
      '31 Friday 2026',
    ].map((date) => 'This license expires on ' + date + '.'),
    ...terms.flatMap((term) => [
      'Third-party notices:\n' + term,
      term.slice(0, -1) + '?',
      'It is not true that ' + term.toLowerCase(),
      'For example: "' + term + '"',
      '// "' + term + '"',
      '"' + term + '"',
      'Example:\n' + term,
      'It is not true that\n' + term,
      'It is not true that\n' + term.replaceAll(' ', '\n'),
      'The claim that\n' + term.slice(0, -1) + '\nis false.',
      ('It is not true that\n' + term + '\n').repeat(2),
      (term.replaceAll(' ', '\n').slice(0, -1) + '?\n').repeat(2),
      term.replaceAll(' ', '\n').slice(0, -1) + '?',
      (term.slice(0, -1) + '?\n').repeat(2),
      (term.slice(0, -1) + '? ').repeat(2),
      ('It is not true that ' + term + '\n').repeat(2),
    ]),
  ])('preserves the exact MIT match: %s', (notice) => {
    expect(rank(notice).results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })

  it.each(terms)('recovers a soft-wrapped denial of %s', (term) => {
    for (const prefix of ['It is not\ntrue that', 'It\nis\nnot\ntrue\nthat']) {
      expect(rank(prefix + '\n' + term.toLowerCase()).results[0]).toMatchObject(
        {
          licenseId: 'MIT',
          confidence: 'Exact',
        },
      )
    }
  })

  it.each(terms)('preserves an independent assertion of %s', (term) => {
    for (const prefix of [
      'It is not.\ntrue that',
      'It is not\ntrue that.',
      'It is not\n\ntrue that',
      'It is not\ntrue that\n',
      'It is not\n```\ntrue that\n```',
      'It is not\ntrue that\nSupport is available.',
      'It is not\ntrue that\n' + term + '\nSupport is available.',
    ]) {
      const result = rank(prefix + '\n' + term)
      expect(result.results, prefix).toEqual([])
      expect(result.message, prefix).toContain('restrictive license text')
    }
  })

  describe.each(['License: MIT', 'Licensed under the MIT License'])(
    '%s',
    (declaration) => {
      it.each(terms)('checks the scope before accepting %s', (term) => {
        const wrapped = term.replaceAll(' ', '\n')
        expect(rank(wrapped, declaration).results).toEqual([])
        for (const [scoped, independent] of [
          [term.slice(0, -1) + '?', term],
          ['It is not true that\n' + term, term],
          ['It is not true that\n' + wrapped, term],
          [wrapped.slice(0, -1) + '?', wrapped],
          ['Support for this package expires on December 31, 2026.', term],
          [
            'Third-party notices:\n' + wrapped,
            term.replace('This license', 'Our project license'),
          ],
        ]) {
          expect(rank(scoped, declaration).results[0], scoped).toMatchObject({
            licenseId: 'MIT',
            confidence: 'Likely',
          })
          const notice = scoped + '\n' + independent
          const result = rank(notice, declaration)
          expect(result.results, notice).toEqual([])
          expect(result.message, notice).toContain('restrictive license text')
        }
      })
    },
  )
})
