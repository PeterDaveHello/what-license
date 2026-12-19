import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'

const declaration = '// SPDX-License-Identifier: BSD-3-Clause'

describe.each(['Copyright', 'SPDX-FileCopyrightText:'])(
  '%s notice',
  (label) => {
    const owner = '// ' + label + ' 2024 Example Corporation.'
    const notice = owner + ' All rights reserved.'

    it.each([
      [notice, declaration],
      [declaration, notice],
    ])('recognizes BSD-3-Clause: %s followed by %s', (first, second) => {
      expect(rankLicenses(first + '\n' + second, licenses)).toMatchObject({
        inputType: 'spdx-expression',
        results: [
          {
            licenseId: 'BSD-3-Clause',
            confidence: 'Exact',
            flags: { needsManualReview: false },
          },
        ],
      })
    })

    it.each([
      '// ' +
        label +
        ' 2024 Example Corporation internal use only. All rights reserved.',
      owner + ' Internal use only. All rights reserved.',
      notice + ' Do not redistribute this software.',
      notice + '\n// Do not redistribute this software.',
    ])('retains the restriction: %s', (restricted) => {
      expect(
        rankLicenses(declaration + '\n' + restricted, licenses),
      ).toMatchObject({
        inputType: 'mixed-license-text',
        results: [],
      })
    })
  },
)
