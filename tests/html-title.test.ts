import { describe, expect, it } from 'vitest'
import { maskCodeLiterals } from '../src/core/normalize'
import { rankLicenses } from '../src/core/rank'
import { spdxLineExpressions } from '../src/core/spdx-expression'
import { licenses } from '../src/data/licenses.generated'

const title = '<TiTlE lang="en">\r\nSPDX-License-Identifier: MIT\r\n</TITLE>'
const apache = '<!-- SPDX-License-Identifier: Apache-2.0 -->'
const isc = '<!-- SPDX-License-Identifier: ISC -->'
const rank = (input: string) =>
  rankLicenses(input, licenses, { includeDiffs: false })

describe('HTML title text is not a license declaration', () => {
  it('does not promote a field inside a title on its own line', () => {
    expect(spdxLineExpressions(title)).toEqual([])
    expect(rank(title).results).toEqual([])
  })

  it.each([apache + '\n' + title, title + '\n' + apache])(
    'keeps only the exterior declaration (%#)',
    (head) => {
      const input = '<!doctype html><html><head>' + head + '</head></html>'
      expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
      expect(rank(input)).toMatchObject({
        inputType: 'spdx-expression',
        spdxExpression: 'Apache-2.0',
        results: [{ licenseId: 'Apache-2.0', confidence: 'Exact' }],
      })
      const masked = maskCodeLiterals(input)
      expect(masked.length).toBe(input.length)
      expect(masked.indexOf(apache)).toBe(input.indexOf(apache))
      expect(maskCodeLiterals(masked)).toBe(masked)
    },
  )

  it('preserves the order of declarations on either side of a title', () => {
    expect(spdxLineExpressions(apache + '\n' + title + '\n' + isc)).toEqual([
      'Apache-2.0',
      'ISC',
    ])
  })

  it.each([
    'const open = "<title>";\n// SPDX-License-Identifier: Apache-2.0\nconst close = "</title>";',
    "printf '<title>my page'\n# SPDX-License-Identifier: Apache-2.0\nprintf 'end</title>'",
  ])(
    'does not give quoted tag names in source an HTML extent (%#)',
    (input) => {
      expect(spdxLineExpressions(input)).toEqual(['Apache-2.0'])
    },
  )
})
