import { expect, test } from '@playwright/test'
import { licenses } from '../src/data/licenses.generated'

const mit = licenses.find((entry) => entry.licenseId === 'MIT')!.text
const declaration = 'SPDX-License-Identifier: MIT'
const denial = 'The BSD-2-Clause license does not apply to this software.'
const grant = 'This project is licensed under BSD-2-Clause.'
interface Scenario {
  name: string
  input: string
  expectedId: string | null
  excludedId?: string
}
const scenarios: Scenario[] = [
  {
    name: 'project-scoped use restriction',
    input: `${declaration}\nUse of this software is restricted to internal use.`,
    expectedId: null,
  },
  {
    name: 'present-perfect use restriction beside a label',
    input:
      'License: MIT\nUse of this software has been limited to personal use.',
    expectedId: null,
  },
  {
    name: 'use subject with an article',
    input: `${declaration}\nThe use of this software is restricted to internal use.`,
    expectedId: null,
  },
  {
    name: 'negated use restriction',
    input: `${declaration}\nUse of this software is not restricted to internal use.`,
    expectedId: 'MIT',
  },
  {
    name: 'dependency use restriction',
    input: `${declaration}\nUse of the bundled dependency is restricted to internal use.`,
    expectedId: 'MIT',
  },
  {
    name: 'inherited third-party use scope',
    input: `${declaration}\nThird-party notices:\nUse of this software is restricted to internal use.`,
    expectedId: 'MIT',
  },
  {
    name: 'explicit project use after a dependency heading',
    input: `${declaration}\nThird-party notices:\nUse of our project is restricted to internal use.`,
    expectedId: null,
  },
  {
    name: 'historical use restriction',
    input: `${declaration}\nUse of this software was restricted to internal use in previous versions.`,
    expectedId: 'MIT',
  },
  {
    name: 'denied suffix candidate',
    input: `${mit}\n${denial}`,
    expectedId: 'MIT',
    excludedId: 'BSD-2-Clause',
  },
  {
    name: 'denied prefix candidate',
    input: `${denial}\n${mit}`,
    expectedId: 'MIT',
    excludedId: 'BSD-2-Clause',
  },
  {
    name: 'denial across the complete license body',
    input: `BSD-2-Clause License\n${mit}\n${denial}`,
    expectedId: 'MIT',
    excludedId: 'BSD-2-Clause',
  },
  {
    name: 'positive suffix after an excluded prefix',
    input: `${denial}\n${mit}\nThis project is licensed under Apache-2.0.`,
    expectedId: 'Apache-2.0',
    excludedId: 'BSD-2-Clause',
  },
  {
    name: 'genuine conflicting grant',
    input: `${mit}\n${grant}`,
    expectedId: 'BSD-2-Clause',
  },
  {
    name: 'explicit grant after a denial',
    input: `${mit}\n${denial}\n${grant}`,
    expectedId: 'BSD-2-Clause',
  },
  {
    name: 'denial of the actual complete license',
    input: `${mit}\nThe MIT License does not apply to this software.`,
    expectedId: null,
  },
  {
    name: 'use restriction in a source comment',
    input: `/* ${declaration} */\nconst value = 1; /* Use of this software is restricted to internal use. */`,
    expectedId: null,
  },
  {
    name: 'use restriction as source data',
    input: `/* ${declaration} */\nconst Use_of_this_software_is_restricted_to_internal_use = true;`,
    expectedId: 'MIT',
  },
  {
    name: 'negated candidate in a labeled body',
    input: `License: MIT\n${denial}`,
    expectedId: 'MIT',
    excludedId: 'BSD-2-Clause',
  },
  {
    name: 'unchanged historical purpose-prefixed label context',
    input:
      'License: MIT\nInternal use of this software was restricted to approved teams in previous versions.',
    expectedId: 'MIT',
  },
]

for (const padded of [false, true]) {
  for (const { name, input, expectedId, excludedId } of scenarios) {
    test(`keeps restriction and candidate scope: ${name} (${padded ? 'padded' : 'small'})`, async ({
      page,
    }) => {
      await page.goto('./')
      await page
        .getByLabel('License text')
        .fill(input + (padded ? '\n' + ' '.repeat(70 * 1024) : ''))
      const results = page.locator('#results')
      if (expectedId === null) {
        await expect(results).toContainText(/Unknown:|conflicts/)
        await expect(results.locator('article')).toHaveCount(0)
      } else {
        await expect(
          results
            .locator('article')
            .first()
            .locator(`[data-copy="${expectedId}"]`),
        ).toBeVisible()
      }
      if (excludedId)
        await expect(
          results.locator(`[data-copy="${excludedId}"]`),
        ).toHaveCount(0)
      await expect(results).not.toHaveAttribute('aria-busy')
      await expect(page.getByRole('alert')).toHaveCount(0)
    })
  }
}
