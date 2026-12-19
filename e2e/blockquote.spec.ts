import { expect, test } from '@playwright/test'
import { licenses } from '../src/data/licenses.generated'

const mit = licenses.find((entry) => entry.licenseId === 'MIT')!.text

for (const padded of [false, true]) {
  for (const prefix of ['> ', '> > ']) {
    test(`recognizes complete MIT blockquote ${prefix} (${padded ? 'padded' : 'small'})`, async ({
      page,
    }) => {
      await page.goto('./')
      const input = mit
        .split('\n')
        .map((line) => prefix + line)
        .join('\n')
      await page
        .getByLabel('License text')
        .fill(input + (padded ? '\n' + ' '.repeat(70 * 1024) : ''))
      const results = page.locator('#results')
      await expect(results.locator('[data-copy="MIT"]')).toBeVisible()
      await expect(results.locator('article').first()).toContainText('Exact')
      await expect(results).not.toHaveAttribute('aria-busy')
      await expect(page.getByRole('alert')).toHaveCount(0)
    })
  }
  test(`rejects a restriction inside a MIT blockquote (${padded ? 'padded' : 'small'})`, async ({
    page,
  }) => {
    await page.goto('./')
    const input = `${mit}\nYou must not distribute this software.`
      .split('\n')
      .map((line) => '> ' + line)
      .join('\n')
    await page
      .getByLabel('License text')
      .fill(input + (padded ? '\n' + ' '.repeat(70 * 1024) : ''))
    const results = page.locator('#results')
    await expect(results).toContainText(/Unknown:|conflicts/)
    await expect(results.locator('article')).toHaveCount(0)
    await expect(results).not.toHaveAttribute('aria-busy')
    await expect(page.getByRole('alert')).toHaveCount(0)
  })
}
