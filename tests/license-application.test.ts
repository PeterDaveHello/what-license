import { describe, expect, it } from 'vitest'
import { licenses } from '../src/data/licenses.generated'
import { rankLicenses } from '../src/core/rank'

const mit = licenses.find((license) => license.licenseId === 'MIT')!.text
const contexts = [
  {
    name: 'SPDX',
    wrap: (tail: string) => 'SPDX-License-Identifier: MIT\n' + tail,
  },
  { name: 'body', wrap: (tail: string) => mit + '\n' + tail },
  {
    name: 'block comment',
    wrap: (tail: string) =>
      '/* SPDX-License-Identifier: MIT */\nconst value = 1; /* ' + tail + ' */',
  },
  {
    name: 'line comment',
    wrap: (tail: string) =>
      '// SPDX-License-Identifier: MIT\nconst value = 1;\n' +
      tail
        .split('\n')
        .map((line) => '// ' + line)
        .join('\n'),
  },
]

describe('license-subject application denials', () => {
  for (const { name, wrap } of contexts) {
    it.each([
      'The MIT License does not apply to this software.',
      "The MIT License doesn't apply to this software.",
      'MIT does not apply to our project.',
      'The MIT License does not apply to our source code.',
      'The MIT License does not apply to our service.',
      'The MIT License DOES NOT APPLY TO THIS SOFTWARE.',
      'The MIT License doesn\u2019t apply to this software.',
      'The MIT License does not currently apply to this software.',
      'The MIT License does not explicitly apply to our project.',
      'The MIT License does not\ncurrently apply to this software.',
      "The MIT License doesn't directly apply to this software.",
      'The MIT License does not apply to this software. You may modify this software.',
      'The MIT License does not apply to this software.\nYou may modify this software.',
      'Third-party notices:\nThe MIT License does not apply to our project.',
      'The MIT License does not\napply to this software.',
      'The MIT License\ndoes not apply to this software.',
      'The MIT License does not apply\nto this software.',
      'The MIT License does not apply to\nour project.',
      'Third-party notices:\nMIT does not apply to our project.',
      'If the MIT License does not apply to this software, contact the author.\nThe MIT License does not apply to our project.',
      'The MIT License does not apply to this software, but this software is useful.',
      'The MIT License does not apply to this software, and this software is useful.',
      'Third-party notices:\nThe MIT License does not apply to our project, but this software is useful.',
      'The MIT License does not apply to this software if approval is missing.',
      'The MIT License does not apply to this software now.',
      'It is not false that the MIT License does not apply to this software.',
      'The claim that the MIT License does not apply to this software is false, and the MIT License does not apply to this software, and the statement is false.',
    ])(`rejects a project application denial in ${name}: %s`, (tail) => {
      expect(
        rankLicenses(wrap(tail), licenses, { includeDiffs: false }).results,
      ).toEqual([])
    })

    it.each([
      'The MIT License applies to this software.',
      'The Apache License does not apply to this software.',
      'The MIT License does not apply to the bundled dependency.',
      "The MIT License does not apply to this software's documentation.",
      'The MIT License does not apply to this software cache.',
      'If the MIT License does not apply to this software, contact the author.',
      'It is not true that the MIT License does not apply to this software.',
      'The claim that the MIT License does not apply to this software is false.',
      'The MIT License did not apply to this software.',
      'The MIT License will not apply to this software.',
      'Previously, the MIT License does not apply to this software.',
      'Third-party notices:\nThe MIT License does not apply to this software.',
      'Third-party notices:\nIt is not true that the MIT License does not apply to our project.',
      'The MIT License does not apply to this software alone.',
      'The claim that the MIT License does not apply to this software and this software is useful is false.',
      'If the MIT License\ndoes not apply to this software, contact the author.',
      'It is not true that the MIT License\ndoes not apply to this software.',
      'MIT-0 does not apply to this software.',
      'The MIT License does not apply to this software license.',
    ])(
      `preserves nonconflicting application context in ${name}: %s`,
      (tail) => {
        const result = rankLicenses(wrap(tail), licenses, {
          includeDiffs: false,
        })
        expect(result.results[0]?.licenseId).toBe('MIT')
        expect(result.results[0]?.flags.needsManualReview).toBe(false)
      },
    )

    it.each(['and', 'but', 'however', 'yet'])(
      `preserves one outer false claim across %s in ${name}`,
      (boundary) => {
        const tail = `The claim that the MIT License does not apply to this software ${boundary} the MIT License does not apply to this software and this software is useful is false.`
        const result = rankLicenses(wrap(tail), licenses, {
          includeDiffs: false,
        })
        expect(result.results[0]?.licenseId).toBe('MIT')
        expect(result.results[0]?.flags.needsManualReview).toBe(false)
      },
    )

    it.each(['and', 'but', 'however', 'yet'])(
      `keeps a separate application denial across %s in ${name}`,
      (boundary) => {
        for (const tail of [
          `The claim that the MIT License does not apply to this software is false, ${boundary} the MIT License does not apply to this software and this software is useful.`,
          `The MIT License does not apply to this software, ${boundary} the claim that the MIT License does not apply to this software is false.`,
        ]) {
          expect(
            rankLicenses(wrap(tail), licenses, { includeDiffs: false }).results,
          ).toEqual([])
        }
      },
    )
  }

  it.each([
    'const note = "The MIT License does not apply to this software.";',
    'const The_MIT_License_does_not_apply_to_this_software = true;',
    'const settings = { The_MIT_License_does_not_apply_to_this_software: true };',
  ])('keeps source data out of project evidence: %s', (code) => {
    const input = '// SPDX-License-Identifier: MIT\n' + code
    const result = rankLicenses(input, licenses, { includeDiffs: false })
    expect(result.results[0]?.licenseId).toBe('MIT')
    expect(result.results[0]?.flags.needsManualReview).toBe(false)
  })
})
