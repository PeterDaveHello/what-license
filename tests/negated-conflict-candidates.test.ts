import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'

const text = (id: string) =>
  licenses.find((entry) => entry.licenseId === id)!.text
const mit = text('MIT')
const denied = 'The BSD-2-Clause license does not apply to this software.'
const grant = 'This project is licensed under BSD-2-Clause.'

function expectBody(input: string, bodyId = 'MIT', deniedId = 'BSD-2-Clause') {
  const response = rankLicenses(input, licenses, { includeDiffs: false })
  expect(response.results[0]?.licenseId).toBe(bodyId)
  expect(response.results.some((result) => result.licenseId === deniedId)).toBe(
    false,
  )
}

describe('negated surrounding conflict candidates', () => {
  for (const [bodyId, deniedId] of [
    ['MIT', 'BSD-2-Clause'],
    ['Apache-2.0', 'MIT'],
    ['ISC', 'BSD-3-Clause'],
  ]) {
    it.each(['before', 'after'])(
      `excludes denied ${deniedId} %s the complete ${bodyId} body`,
      (position) => {
        const denial = `The ${deniedId} license does not apply to this software.`
        const input =
          position === 'before'
            ? `${denial}\n${text(bodyId)}`
            : `${text(bodyId)}\n${denial}`
        expectBody(input, bodyId, deniedId)
      },
    )
  }

  it.each([
    denied,
    "The BSD-2-Clause license doesn't apply to this software.",
    'This project is not licensed under BSD-2-Clause.',
    'The BSD-2-Clause license does not\napply to this software.',
  ])('filters each already-supported project denial: %s', (denial) => {
    expectBody(`${mit}\n${denial}`)
  })

  it('uses the full context when the rejected header precedes the body', () => {
    expectBody(`BSD-2-Clause License\n${mit}\n${denied}`)
  })

  it('retains a different positive suffix after filtering the prefix', () => {
    const response = rankLicenses(
      `${denied}\n${mit}\nThis project is licensed under Apache-2.0.`,
      licenses,
      { includeDiffs: false },
    )
    expect(response.results[0]?.licenseId).toBe('Apache-2.0')
    expect(response.message).toContain('conflicts')
    expect(
      response.results.some((entry) => entry.licenseId === 'BSD-2-Clause'),
    ).toBe(false)
  })

  it('applies the same exclusion to license-label body conflicts', () => {
    expectBody(`License: MIT\n${denied}`)
  })

  it.each([
    grant,
    'BSD-2-Clause License',
    `${denied}\n${grant}`,
    `The BSD-2-Clause license does not apply to the bundled dependency.\n${grant}`,
    `If the BSD-2-Clause license does not apply to this software, contact the author.\n${grant}`,
    `It is not true that the BSD-2-Clause license does not apply to this software.\n${grant}`,
    `const note = "The BSD-2-Clause license does not apply to this software.";\n${grant}`,
  ])('preserves a real conflicting header: %s', (tail) => {
    const response = rankLicenses(`${mit}\n${tail}`, licenses, {
      includeDiffs: false,
    })
    expect(response.results[0]?.licenseId).toBe('BSD-2-Clause')
    expect(response.message).toContain('conflicts')
  })

  it('honors a later project denial after a positive surrounding header', () => {
    expectBody(`${mit}\n${grant}\n${denied}`)
  })

  it('still rejects a denial of the actual complete license', () => {
    expect(
      rankLicenses(
        `${mit}\nThe MIT License does not apply to this software.`,
        licenses,
        {
          includeDiffs: false,
        },
      ).results,
    ).toEqual([])
  })
})
