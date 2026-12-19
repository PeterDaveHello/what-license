import { readFileSync } from 'node:fs'
import { test, expect } from '@playwright/test'
import { licenses } from '../src/data/licenses.generated'

const body = (id: string) =>
  licenses.find((entry) => entry.licenseId === id)!.text
const mit = body('MIT')

test('loads page-side analysis only when opening a diff', async ({ page }) => {
  const requests: string[] = []
  await page.route(
    /\/(?:assets\/result-diff-[^/]+\.js|src\/core\/result-diff\.ts)(?:\?|$)/,
    async (route) => {
      requests.push(route.request().url())
      await route.abort()
    },
  )
  await page.goto('./')
  const input = page.getByLabel('License text')
  await input.fill('MIT')
  const results = page.locator('#results')
  await expect(results.locator('[data-copy="MIT"]')).toBeVisible()
  await input.fill(mit)
  const card = results.locator('article').first()
  await expect(card.locator('summary')).toBeVisible()
  expect(requests).toEqual([])
  await card.locator('summary').click()
  await expect(card.locator('.diff-text')).toHaveText(
    'Unable to load diff summary.',
  )
  expect(requests).toHaveLength(1)
  await expect(card.locator('[data-copy="MIT"]')).toBeVisible()
})

for (const [name, id, input] of [
  [
    'changed grant terms',
    'Apache-2.0',
    body('Apache-2.0').replace('no-charge, royalty-free', 'fee-bearing'),
  ],
  ['additional non-ASCII terms', 'MIT', mit + '\n\n僅限非商業用途。'],
]) {
  test(`does not certify a similar body with ${name}`, async ({ page }) => {
    await page.goto('./')
    await page.getByLabel('License text').fill(input)
    const card = page.locator('#results article').first()
    await expect(card.getByText(id, { exact: true })).toBeVisible()
    await expect(card.getByText('Manual review', { exact: true })).toBeVisible()
    await expect(card.getByText('Exact', { exact: true })).toHaveCount(0)
    await card.locator('summary').click()
    await expect(
      card.locator('.diff-text ins, .diff-text del').first(),
    ).toBeVisible()
    if (id === 'MIT')
      await expect(card.locator('.diff-text')).toContainText('僅限非商業用途')
  })
}

for (const [name, input, reason] of [
  [
    'operative denial',
    mit.replace('Permission is hereby granted', 'Permission is hereby denied'),
    'conflicts with restrictive license text',
  ],
  [
    'inapplicable body',
    'The following license does not apply to this project:\n\n' + mit,
    'explicitly excluded from this project',
  ],
]) {
  test(`withholds the license candidate for an ${name}`, async ({ page }) => {
    await page.goto('./')
    await page.getByLabel('License text').fill(input)
    const results = page.locator('#results')
    await expect(results).not.toHaveAttribute('aria-busy', 'true')
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(results).toContainText(reason)
    await expect(results.locator('article')).toHaveCount(0)
  })
}

test('ranks the external HTML notice, not the textarea value', async ({
  page,
}) => {
  await page.goto('./')
  await page
    .getByLabel('License text')
    .fill(
      '<!-- SPDX-License-Identifier: Apache-2.0 -->\n<textarea name="license-example">\nSPDX-License-Identifier: MIT\n</textarea>',
    )
  const results = page.locator('#results')
  await expect(results.locator('[data-copy="Apache-2.0"]')).toBeVisible()
  await expect(results.locator('[data-copy="MIT"]')).toHaveCount(0)
})

test('offers a full-text diff without selecting an LGPL-3.0 grant variant', async ({
  page,
}) => {
  const lgpl = readFileSync(
    new URL('../tests/fixtures/LGPL-3.0.txt', import.meta.url),
    'utf8',
  )
  await page.goto('./')
  await page.getByLabel('License text').fill(lgpl)
  const cards = page.locator('#results article')
  await expect(cards).toHaveCount(2)
  for (const card of await cards.all()) {
    await expect(card.getByText('Manual review', { exact: true })).toBeVisible()
    await expect(card.locator('summary')).toBeVisible()
  }
  await cards.first().locator('summary').click()
  await expect(
    cards.first().locator('.diff-text ins, .diff-text del').first(),
  ).toBeVisible()
})

test('keeps an independent license after an excluded comment body', async ({
  page,
}) => {
  const excluded = (
    'The following license does not apply to this project:\n\n' + mit
  )
    .split('\n')
    .map((line) => ' * ' + line)
    .join('\n')
  await page.goto('./')
  await page
    .getByLabel('License text')
    .fill('/*\n' + excluded + '\n */\n\n' + body('ISC'))
  const results = page.locator('#results')
  await expect(results.locator('[data-copy="ISC"]')).toBeVisible()
  await expect(results.locator('article')).toHaveCount(1)
})
