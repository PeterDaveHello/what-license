import { expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'

const mit = licenses.find((entry) => entry.licenseId === 'MIT')!.text

function rankSupportPurpose(purpose: string) {
  return rankLicenses(
    `SPDX-License-Identifier: MIT\n${mit}\n\nThis project requires a paid license ${purpose}.`,
    licenses,
    { includeDiffs: false },
  )
}

it('recognizes a bounded third-party support object', () => {
  const response = rankSupportPurpose(
    'for customer support from the bundled component',
  )
  expect(response.results[0]).toMatchObject({
    licenseId: 'MIT',
    flags: { needsManualReview: false },
  })
})

it.each([
  'for customer support and a commercial license for commercial use',
  'for priority support for this project and its tools and redistribution of this project',
])('rejects a project restriction coordinated with support: %s', (purpose) => {
  const response = rankSupportPurpose(purpose)
  expect(response.results).toEqual([])
  expect(response.message).toContain('restrictive license text')
})

it.each([
  'for customer support and a monthly fee',
  'for support on weekends and holidays subject to royalties',
  'for support from the vendor plus a per-copy charge',
  'for support from the royalty fee component',
  'for support for this project or its tools with unrelated terms',
  'for support for this project and a commercial license for technical support 附加條款另計費用',
])('does not certify an incomplete support purpose: %s', (purpose) => {
  const response = rankSupportPurpose(purpose)
  expect(
    response.results.some((result) => !result.flags.needsManualReview),
  ).toBe(false)
})
