import { expect, test } from '@playwright/test'
import { licenses } from '../src/data/licenses.generated'

const mit = licenses.find((entry) => entry.licenseId === 'MIT')!.text
const declaration = 'SPDX-License-Identifier: MIT'
const cases = [
  {
    name: 'license-subject denial',
    input: declaration + '\nThe MIT License does not apply to this software.',
    restricted: true,
    message:
      'The preceding license declaration is explicitly excluded from this project.',
  },
  {
    name: 'contracted license-subject denial',
    input: declaration + "\nThe MIT License doesn't apply to this software.",
    restricted: true,
  },
  {
    name: 'wrapped project object',
    input: declaration + '\nThe MIT License does not apply to\nour project.',
    restricted: true,
  },
  {
    name: 'project denial after dependency heading',
    input:
      declaration +
      '\nThird-party notices:\nThe MIT License does not apply to our project.',
    restricted: true,
  },
  {
    name: 'body application denial',
    input: mit + '\nThe MIT License does not apply to this software.',
    restricted: true,
  },
  {
    name: 'application denial before neutral clause',
    input:
      declaration +
      '\nThe MIT License does not apply to this software, but this software is useful.',
    restricted: true,
  },
  {
    name: 'other-license denial',
    input:
      declaration + '\nThe Apache License does not apply to this software.',
    restricted: false,
  },
  {
    name: 'hypothetical application denial',
    input:
      declaration +
      '\nIf the MIT License does not apply to this software, contact the author.',
    restricted: false,
  },
  {
    name: 'licensed-for purpose limit',
    input:
      declaration + '\nThis software is licensed for non-commercial use only.',
    restricted: true,
  },
  {
    name: 'wrapped licensed-for purpose',
    input:
      declaration + '\nThis software is\nlicensed for non-commercial use only.',
    restricted: true,
  },
  {
    name: 'licensed-for source comment',
    input:
      '/* ' +
      declaration +
      ' */\nconst value = 1; /* This software is licensed for non-commercial use only. */',
    restricted: true,
  },
  {
    name: 'conditional licensed-for restriction',
    input:
      declaration +
      '\nThis software is licensed for personal use only if approved.',
    restricted: true,
  },
  {
    name: 'dependency purpose limit',
    input:
      declaration +
      '\nThe bundled dependency is licensed for non-commercial use only.',
    restricted: false,
  },
  {
    name: 'unrestricted licensed-for use',
    input: declaration + '\nThis software is licensed for commercial use.',
    restricted: false,
  },
  {
    name: 'hypothetical licensed-for restriction',
    input:
      declaration +
      '\nIf this software is licensed for non-commercial use only, contact the author.',
    restricted: false,
  },
  {
    name: 'literal licensing evidence',
    input:
      '/* ' +
      declaration +
      ' */\nconst text = "This software is licensed for non-commercial use only.";',
    restricted: false,
  },
  {
    name: 'licensed-only-for limit',
    input: declaration + '\nThis software is licensed only for personal use.',
    restricted: true,
  },
  {
    name: 'current limit after a past declaration',
    input:
      declaration +
      '\nThis software was licensed for personal use only and this software is licensed for personal use only.',
    restricted: true,
  },
  {
    name: 'current limit before a history note',
    input:
      declaration +
      '\nThis software is licensed for personal use only, and it was previously licensed under MIT.',
    restricted: true,
  },
  {
    name: 'affirmed licensed-purpose limit',
    input:
      declaration +
      '\nIt is not false that this software is licensed for personal use only.',
    restricted: true,
  },
  {
    name: 'closed coordinated purpose claim',
    input:
      declaration +
      '\nThe claim that this software is licensed for personal use only and\nthis software is licensed for research use only is false.',
    restricted: false,
  },
  {
    name: 'licensing identifier',
    input:
      '/* ' +
      declaration +
      ' */\nconst This_software_is_licensed_for_non_commercial_use_only = true;',
    restricted: false,
  },
  {
    name: 'limit after a nonbinding application claim',
    input:
      declaration +
      '\nIt is not true that the MIT License does not apply to this software. This software is licensed for personal use only.',
    restricted: true,
  },
  {
    name: 'project limit beside a dependency comparison',
    input:
      declaration +
      '\nThis project is licensed for personal use only, unlike the bundled dependency.',
    restricted: true,
  },
  {
    name: 'closed purpose claim with a contrast',
    input:
      declaration +
      '\nThe claim that this software is licensed for personal use only but this software is useful is false.',
    restricted: false,
  },
  {
    name: 'soft-wrapped historical purpose limit',
    input:
      declaration +
      '\nThis software is licensed for personal use only\nin previous versions.',
    restricted: false,
  },
  {
    name: 'wrapped licenced spelling',
    input:
      declaration + '\nThis software is licenced for non-commercial\nuse only.',
    restricted: true,
  },
  {
    name: 'licenced spelling in a source comment',
    input:
      '/* ' +
      declaration +
      ' */\nconst value = 1; /* This software is licenced only for personal use. */\nconst next = 2;',
    restricted: true,
  },
  {
    name: 'closed application claim with a contrast',
    input:
      declaration +
      '\nThe claim that the MIT License does not apply to this software but the MIT License does not apply to this software and this software is useful is false.',
    restricted: false,
  },
  {
    name: 'affirmed restriction before a separately false claim',
    input:
      declaration +
      '\nThe claim that this software is licensed for personal use only is true, but the claim that this software is licensed for research use only is false.',
    restricted: true,
  },
]

for (const padded of [false, true]) {
  for (const { name, input, restricted, message } of cases) {
    test(`checks project licensing declarations: ${name} (${padded ? 'padded' : 'small'})`, async ({
      page,
    }) => {
      await page.goto('./')
      await page
        .getByLabel('License text')
        .fill(input + (padded ? '\n' + ' '.repeat(70 * 1024) : ''))
      const results = page.locator('#results')
      if (restricted) {
        await expect(results).toContainText(message ?? /Unknown:|conflicts/)
        await expect(results.locator('article')).toHaveCount(0)
      } else {
        await expect(results.locator('[data-copy="MIT"]')).toBeVisible()
        await expect(results.locator('article').first()).toContainText('Exact')
      }
      await expect(results).not.toHaveAttribute('aria-busy')
      await expect(page.getByRole('alert')).toHaveCount(0)
    })
  }
}
