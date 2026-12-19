import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'
import isc from './fixtures/glob-parent-ISC.txt?raw'

function first(text: string) {
  return rankLicenses(text, licenses, { includeDiffs: false }).results[0]
}

describe('ISC and 0BSD operative terms', () => {
  it.each([
    isc,
    isc.replace('and/or distribute', 'and distribute'),
    isc.replace('and/or distribute', 'or distribute'),
    isc.slice(isc.indexOf('Permission to use')),
    isc.replaceAll('THE AUTHOR', 'EXAMPLE FOUNDATION'),
  ])(
    'identifies the complete ISC grant independently of its title and holder (%#)',
    (body) => {
      expect(first(body)?.licenseId).toBe('ISC')
    },
  )

  it.each(['and/or', 'and', 'or'])(
    'requires the notice condition (%s)',
    (join) => {
      const noCondition = isc
        .replace('and/or', join)
        .replace(/, provided that the above[^.]+/, '')
      expect(first(noCondition)?.licenseId).toBe('0BSD')
    },
  )

  it('keeps the canonical unconditional grant first', () => {
    const zero = licenses.find((entry) => entry.licenseId === '0BSD')!
    expect(first(zero.text)?.licenseId).toBe('0BSD')
  })

  it('ignores a notice condition quoted separately from the grant', () => {
    const noCondition = isc.replace(/, provided that the above[^.]+/, '')
    expect(
      first(
        noCondition +
          '\nExample condition: provided that the above copyright notice and this permission notice appear in all copies.',
      )?.licenseId,
    ).toBe('0BSD')
  })
})
