import { expect, test } from '@playwright/test'

const template = '`\nSPDX-License-Identifier: MIT\n`'
const component = `@Component({ template: ${template} })\nexport class App {}`
const comment = '/* SPDX-License-Identifier: Apache-2.0 */'
const cases = [
  { input: component, expectedId: undefined, expectedText: 'Unknown' },
  {
    input: comment + '\n' + component,
    expectedId: 'Apache-2.0',
    expectedText: 'Exact',
  },
  {
    input:
      comment +
      `\n@Component({ template: ${template} })\nclass App { accessor value = 0; }`,
    expectedId: 'Apache-2.0',
    expectedText: 'Exact',
  },
  {
    input:
      comment +
      `\nclass App { constructor(@Inject(${template}) value: string) {} }`,
    expectedId: 'Apache-2.0',
    expectedText: 'Exact',
  },
  {
    input:
      comment + `\nexport @Component({ template: ${template} }) class App {}`,
    expectedId: 'Apache-2.0',
    expectedText: 'Exact',
  },
  {
    input:
      '@Component({ template: `\nSPDX-License-Identifier: MIT\n${ ' +
      comment +
      ' 1 }\n` })\nclass App {}',
    expectedId: 'Apache-2.0',
    expectedText: 'Exact',
  },
  {
    input: comment + '\n' + component + '\n/* This project is proprietary. */',
    expectedId: undefined,
    expectedText: 'conflicts',
  },
]

for (const padded of [false, true]) {
  test(`keeps decorator data separate from comments (${padded ? 'padded' : 'small'})`, async ({
    page,
  }) => {
    const results = page.locator('#results')
    const padding = padded ? '\n' + ' '.repeat(70 * 1024) : ''
    for (const { input, expectedId, expectedText } of cases) {
      await page.goto('./')
      await expect(results).toContainText('Paste license text to identify it.')
      await page.getByLabel('License text').fill(input + padding)
      await expect(results).not.toContainText(
        /Paste license text to identify it\.|Analyzing license text\.\.\./,
      )
      await expect(results).not.toHaveAttribute('aria-busy')
      await expect(results).toContainText(expectedText)
      await expect(page.getByRole('alert')).toHaveCount(0)
      await expect(results.locator('[data-copy="MIT"]')).toHaveCount(0)
      await expect(results).not.toContainText('compound SPDX expressions')
      if (expectedId) {
        await expect(results.locator('article')).toHaveCount(1)
        await expect(
          results.locator(`[data-copy="${expectedId}"]`),
        ).toBeEnabled()
        await expect(results.getByText('Exact', { exact: true })).toBeVisible()
      } else {
        await expect(results.locator('article')).toHaveCount(0)
        await expect(results.locator('[data-copy]')).toHaveCount(0)
      }
    }
  })
}
