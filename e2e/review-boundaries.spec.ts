import { expect, test } from '@playwright/test'

const spdx = 'SPDX-License-Identifier: MIT'
const comment = '// ' + spdx + '\n'
const template = '`\nSPDX-License-Identifier: Apache-2.0\n`'
const labeled = `section: { const text = ${template}; }`
const using = `using resource = makeResource(${template}); export {}`
const cases: {
  name: string
  input: string
  expectedText: string
  confidence?: 'Exact' | 'Likely'
}[] = [
  ...[spdx, 'License: MIT'].flatMap((header) =>
    [
      'No permission is hereby granted.',
      'Use is permitted for personal use only.',
      'Unlike the bundled dependency, no permission is granted to use this software.',
      'Regardless of whether you pay a fee, no permission is granted to redistribute this software.',
    ].map((restriction) => ({
      name: `${header} with ${restriction}`,
      input: header + '\n' + restriction,
      expectedText: header === spdx ? 'conflicts' : 'Unknown',
    })),
  ),
  ...[
    'Permission is hereby granted.',
    'Use is permitted for personal use.',
  ].map((permission) => ({
    name: permission,
    input: spdx + '\n' + permission,
    expectedText: 'Exact',
    confidence: 'Exact' as const,
  })),
  ...[spdx, 'License: MIT'].flatMap((header) =>
    [
      'It is not true that no permission is hereby granted to use this software.',
      'If no permission is hereby granted to use this software, contact the maintainer.',
      'The claim that no permission is hereby granted to use this software is false.',
      'For the bundled dependency, no permission is hereby granted to use this software.',
    ].map((statement) => ({
      name: `${header} with ${statement}`,
      input: header + '\n' + statement,
      expectedText: header === spdx ? 'Exact' : 'Likely',
      confidence: header === spdx ? ('Exact' as const) : ('Likely' as const),
    })),
  ),
  ...[
    ['labeled declaration', labeled],
    ['using declaration', using],
  ].flatMap(([name, input]) => [
    { name, input, expectedText: 'Unknown' },
    {
      name: `${name} with a genuine SPDX comment`,
      input: comment + input,
      expectedText: 'Exact',
      confidence: 'Exact' as const,
    },
  ]),
  ...[
    ['all_rights_reserved', 'All rights reserved.'],
    ['redistribution_prohibited', 'Redistribution prohibited.'],
  ].flatMap(([identifier, restriction]) => [
    {
      name: `${identifier} identifier`,
      input: comment + `const ${identifier} = false;`,
      expectedText: 'Exact',
      confidence: 'Exact' as const,
    },
    {
      name: `${identifier} with a genuine restriction comment`,
      input: comment + `const ${identifier} = false;\n// ${restriction}`,
      expectedText: 'conflicts',
    },
  ]),
  {
    name: 'labeled declaration with a restrictive-looking identifier',
    input: comment + 'section: { const all_rights_reserved = false; }',
    expectedText: 'Exact',
    confidence: 'Exact',
  },
  {
    name: 'plain license label',
    input: 'License: MIT',
    expectedText: 'Likely',
    confidence: 'Likely',
  },
]

for (const padded of [false, true]) {
  for (const { name, input, expectedText, confidence } of cases) {
    test(`keeps review boundaries for ${name} (${padded ? 'padded' : 'small'})`, async ({
      page,
    }) => {
      await page.goto('./')
      const results = page.locator('#results')
      await expect(results).toContainText('Paste license text to identify it.')
      await page
        .getByLabel('License text')
        .fill(input + (padded ? '\n' + ' '.repeat(70 * 1024) : ''))
      await expect(results).not.toContainText(
        /Paste license text to identify it\.|Analyzing license text\.\.\./,
      )
      await expect(results).not.toHaveAttribute('aria-busy')
      await expect(results).toContainText(expectedText)
      await expect(page.getByRole('alert')).toHaveCount(0)
      await expect(results.locator('[data-copy="Apache-2.0"]')).toHaveCount(0)
      await expect(results).not.toContainText('compound SPDX expressions')
      if (confidence) {
        await expect(results.locator('article')).toHaveCount(1)
        await expect(results.locator('[data-copy="MIT"]')).toBeEnabled()
        await expect(
          results.getByText(confidence, { exact: true }),
        ).toBeVisible()
      } else {
        await expect(results.locator('article')).toHaveCount(0)
        await expect(results.locator('[data-copy]')).toHaveCount(0)
      }
    })
  }
}
