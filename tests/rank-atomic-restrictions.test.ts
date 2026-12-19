import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'

const mit = licenses.find((license) => license.licenseId === 'MIT')!
const restrictions = [
  'Distribution of this software requires prior written permission.',
  'Distribution of the software requires prior written permission.',
  'Permission is hereby denied to use this software.',
  'Permission is hereby denied to use the software.',
  'Permission is hereby denied to use or distribute this software.',
  'For educational purposes only.',
]

describe.each([
  ['SPDX declaration', 'SPDX-License-Identifier: MIT', 'Exact'],
  ['complete MIT body', mit.text, 'Likely'],
])('atomic restrictions after %s', (_, prefix, confidence) => {
  function rankTail(tail: string) {
    return rankLicenses(`${prefix}\n\n${tail}`, licenses, {
      includeDiffs: false,
    })
  }

  it.each([
    ...restrictions,
    'For educational purposes only? No. Distribution of this software requires prior written permission.',
    'Distribution of this software requires prior written permission. For educational purposes only?',
    'Distribution of this software requires prior written permission from the copyright holder.',
    'Distribution of this software requires obtaining a signed permission statement from the copyright holder.',
    'Distribution of this software requires obtaining a signed permission notice from the copyright holder.',
    'Distribution of this software requires obtaining a permission statement to be included with each copy.',
    'Commercial use requires written permission?',
  ])('rejects an unqualified match: %s', (tail) => {
    const response = rankTail(tail)
    expect(response.results).toEqual([])
    expect(response.message).toContain('restrictive license text')
  })

  it.each([
    ...restrictions.map((tail) => `Third-party notices:\n${tail}`),
    ...restrictions.map((tail) => tail.slice(0, -1) + '?'),
    'For educational purposes only? No.',
    'Distribution of this software requires retaining a signed permission statement from the copyright holder.',
    'Distribution of this software requires preserving all permission notices.',
    'Distribution of this software requires preserving copyright and permission notices.',
    'Distribution of this software requires inclusion of all original permission statements.',
    'Distribution of this software requires including a signed permission notice from the copyright holder.',
    'Distribution of this software requires the original permission statement to be included.',
    'Distribution of the software requires retaining the original permission statement.',
    'Permission is hereby denied to use or distribute the bundled dependency.',
    'Permission is hereby denied to use the component.',
    'Permission is hereby denied to use the software of a third party.',
    'Distribution of the software of a third party requires prior written permission.',
    'Distribution of the bundled dependency requires prior written permission.',
    'Distribution of this software does not require prior written permission.',
    'Distribution of this software previously required prior written permission.',
    'Distribution of this software requires retaining the permission notice.',
    'Permission is hereby granted to use this software.',
    'Permission is hereby denied to use the bundled dependency.',
    'It is not true that permission is hereby denied to use this software.',
    'The claim that permission is hereby denied to use this software is false.',
    'Previously, permission was denied to use this software.',
    'The examples are for educational purposes only.',
    'Use is not limited to educational purposes.',
    'This software was formerly for educational purposes only.',
    'For educational purposes, see the examples.',
    'For educational purposes only the examples need to be installed.',
  ])('preserves the MIT match: %s', (tail) => {
    expect(rankTail(tail).results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence,
      flags: { needsManualReview: false },
    })
  })
})
