import { readFileSync } from 'node:fs'
import { test, expect } from '@playwright/test'
import { licenses } from '../src/data/licenses.generated'
import {
  conflictingDeclarations,
  deniedAnswer,
  excludedDeclarations,
  restrictedDeclarations,
} from '../tests/fixtures/declaration-scope'

const mit = licenses.find((entry) => entry.licenseId === 'MIT')!.text
const lgpl = readFileSync(
  new URL('../tests/fixtures/LGPL-3.0.txt', import.meta.url),
  'utf8',
)

test('classifies a bare SPDX ID while main-thread corpus requests are blocked', async ({
  page,
}) => {
  const corpusRequests: string[] = []
  await page.route(
    /\/(?:assets\/licenses\.generated-[^/]+\.js|src\/data\/licenses\.generated\.ts)(?:\?|$)/,
    async (route) => {
      // In development the worker imports the corpus rather than bundling it.
      if (
        route.request().url().includes('/src/data/') &&
        !route.request().headers().referer?.includes('/src/main.ts')
      )
        return route.continue()
      corpusRequests.push(route.request().url())
      await route.abort()
    },
  )
  await page.goto('./')
  await page.getByLabel('License text').fill('MIT')
  await expect(page.locator('#results [data-copy="MIT"]')).toBeVisible()
  expect(corpusRequests).toEqual([])
  await page.getByRole('button', { name: 'MIT full text', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText(
    'Unable to load license data.',
  )
  expect(corpusRequests).toHaveLength(1)
})

for (const [name, body] of [
  [
    'a royalty separate from optional support',
    'You must pay a fee for each copy sold\nfor optional support\nand a royalty for each copy.',
  ],
  [
    'permission from an owner',
    'Commercial use is allowed only with prior written permission from the copyright holder.',
  ],
  ['leading exclusive purpose', 'This software is only for research purposes.'],
  [
    'provided exclusive purpose',
    'This software is provided for research purposes only.',
  ],
  ['matching named exclusion', 'The MIT License does not apply to this file.'],
  ['fee for each copy sold', 'You must pay a fee for each copy sold.'],
  [
    'mandatory license purchase',
    'You must buy a license to use this software.',
  ],
  [
    'exclusive written consent',
    'Commercial use is allowed only with prior written permission.',
  ],
  [
    'exclusive research purpose',
    'This software is for research purposes only.',
  ],
  [
    'express denial',
    'Permission to redistribute this software is expressly denied.',
  ],
  ['per-copy fee', 'Redistribution of this software requires a per-copy fee.'],
  ['relative expiry', 'This license expires in 30 days.'],
  [
    'commercial territory',
    'This license permits commercial use in Canada only.',
  ],
  [
    'negated MIT grant',
    mit
      .replace('<year>', '2024')
      .replace('<copyright holders>', 'Acme Inc.')
      .replace(
        'Permission is hereby granted',
        'No permission is hereby granted',
      ),
  ],
  ['standalone LGPL', lgpl],
  ['calendar expiration', 'This license expires on December 31, 2026.'],
  ['implicit commercial ban', '// Commercial exploitation is forbidden.'],
  [
    'compound place name',
    'This license permits use in Trinidad and Tobago only.',
  ],
  [
    'withheld permission',
    'Permission to redistribute this software is withheld.',
  ],
  [
    'alternative declaration',
    'This project is licensed under Apache-2.0 OR BSD-3-Clause.',
  ],
  [
    'replacement declaration',
    'This software is licensed under the Apache License, Version 2.0 instead.',
  ],
  [
    'written permission',
    'Distribution of this software requires prior written permission.',
  ],
  ['permission denied', 'Permission is hereby denied to use this software.'],
  ['exclusive purpose', 'For educational purposes only.'],
  [
    'priced royalty',
    'Redistribution of this software requires a per-copy royalty of $5.',
  ],
  ['plural prohibition', 'Commercial uses are prohibited.'],
  ['commercial ban', 'Commercial use is banned.'],
  ['license denial', 'This license does not permit redistribution.'],
  ['commercial use denial', 'This license does not permit commercial use.'],
  ['license expiration', 'This license expires after 30 days.'],
  ['territorial limit', 'This license permits use in Canada only.'],
  ['sale prohibition', 'Sale of this software is prohibited.'],
  ['sublicensing prohibition', 'Sublicensing of this software is prohibited.'],
  [
    'project grant immediately after a package field',
    '# Bundled dependencies\n## foo\nLicense: ISC\nOur project is licensed under Apache-2.0.',
  ],
  [
    'a project restriction before a bundled license',
    '# Bundled dependencies\n\nCommercial use of our project is prohibited.\n\n## example\nLicense: BSD-3-Clause',
  ],
  ['denied rights', 'No rights are granted to use this software.'],
  [
    'preceding grant denied',
    'The above license does not apply to this project.',
  ],
  ['non-free project', 'This project is not free software.'],
  [
    'exclusive declaration',
    'This project is licensed exclusively under the Apache License, Version 2.0.',
  ],
  [
    'postposed denial',
    'Permission to copy or distribute this software is denied.',
  ],
  ['quantified consent', 'All commercial use requires prior written consent.'],
  ['release under another license', 'This software is released under OFL-1.1.'],
  [
    'enumerated denial',
    'No rights are granted to use, copy, or distribute this software.',
  ],
  [
    'required license purchase',
    'You must purchase a license to use this software.',
  ],
  ['royalty for each sale', 'You must pay a royalty for each copy sold.'],
  [
    'project term inside a package list',
    '# Bundled dependencies\n## foo\nLicense: ISC\n\n- Commercial use of our project is prohibited.',
  ],
  [
    'purpose-limited permission',
    'Permission is hereby granted for educational use only.',
  ],
  [
    'forbidden redistribution',
    'You are forbidden to redistribute this software.',
  ],
]) {
  test(`does not certify MIT against ${name}`, async ({ page }) => {
    await page.goto('./')
    await page
      .getByLabel('License text')
      .fill('SPDX-License-Identifier: MIT\n' + body)
    const results = page.locator('#results')
    await expect(results).toContainText(
      /conflict|restrictive|manual review|explicitly excluded/i,
    )
    await expect(results.locator('[data-copy="MIT"]')).toHaveCount(0)
  })
}

for (const [name, text, reason] of [
  ...excludedDeclarations.map(
    ([name, text]) => [name, text, /explicitly excluded/i] as const,
  ),
  ...restrictedDeclarations.map(
    ([name, text]) => [name, text, /restrictive license text/i] as const,
  ),
  ['denied answer', deniedAnswer, /manual review/i],
] as const) {
  test('withholds the disputed ID for ' + name, async ({ page }) => {
    await page.goto('./')
    await page.getByLabel('License text').fill(text)
    const results = page.locator('#results')
    await expect(results).toContainText(reason)
    await expect(results.locator('article')).toHaveCount(0)
    await expect(results.locator('[data-copy]')).toHaveCount(0)
  })
}

test('blocks only conflicting project declarations across input changes', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const copied: string[] = []
    Object.defineProperty(window, '__copiedSpdxIds', { value: copied })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (id: string) => {
          copied.push(id)
        },
      },
    })
  })
  await page.goto('./')
  const results = page.locator('#results')
  const input = page.getByLabel('License text')
  const copies = results.locator('[data-copy]')
  const writes = () =>
    page.evaluate(
      () => (window as Window & { __copiedSpdxIds?: string[] }).__copiedSpdxIds,
    )
  for (const [index, [, text]] of conflictingDeclarations.entries()) {
    await input.fill(text)
    await expect(copies).toHaveCount(0)
    await expect(results).toContainText('SPDX expression: ISC')
    await expect(results).toContainText('conflicting project declarations')
    await expect(results.locator('article')).toContainText('MIT')
    await expect(results).not.toContainText('Exact')
    const blocked = results.getByRole('button', { name: 'Copy SPDX ID' })
    await expect(blocked).toHaveAttribute('aria-disabled', 'true')
    await blocked.press('Enter')
    await blocked.click({ force: true })
    await expect(copies).toHaveCount(0)
    expect(await writes()).toEqual(index ? ['MIT'] : [])
    if (index === 0) {
      await input.fill('SPDX-License-Identifier: MIT')
      await expect(results).toContainText('Exact')
      await expect(copies).toHaveCount(1)
      await copies.click()
      await expect(copies).toHaveText('Copied')
      expect(await writes()).toEqual(['MIT'])
    }
  }
})

test('requires review for a conflicting affirmative answer', async ({
  page,
}) => {
  await page.goto('./')
  const input = page.getByLabel('License text')
  const question =
    'SPDX-License-Identifier: ISC\nIs this project licensed under MIT?'
  const results = page.locator('#results')
  await input.fill(question)
  await expect(results.locator('[data-copy="ISC"]')).toBeVisible()
  await input.fill(question + ' Yes.')
  await expect(results).toContainText(/manual review/i)
  await expect(results.locator('[data-copy]')).toHaveCount(0)
  await input.fill(
    '/**\n * ' + question.replace('\n', '\n * ') + '\n * Yes.\n */',
  )
  await expect(results).toContainText(/manual review/i)
  await expect(results.locator('[data-copy]')).toHaveCount(0)
})

test('honors later exclusions after an unresolved license name', async ({
  page,
}) => {
  await page.goto('./')
  await page
    .getByLabel('License text')
    .fill(
      [
        'SPDX-License-Identifier: MIT',
        'The MIT License does not apply to this file.',
        'SPDX-License-Identifier: ISC',
        'The Custom License does not apply to this file.',
        'The ISC License does not apply to this file.',
      ].join('\n'),
    )
  const results = page.locator('#results')
  await expect(results).toContainText(
    'The preceding license declaration is explicitly excluded from this project.',
  )
  await expect(results.locator('[data-copy]')).toHaveCount(0)
})

test('does not certify a declared license when its project terms cannot be resolved', async ({
  page,
}) => {
  await page.goto('./')
  await page
    .getByLabel('License text')
    .fill(
      'SPDX-License-Identifier: MIT\nThis project is licensed exclusively under the terms in Schedule Z.',
    )
  const results = page.locator('#results')
  await expect(results).toContainText(/manual review/i)
  await expect(results).not.toContainText('SPDX identifier conflicts')
  await expect(results.locator('[data-copy="MIT"]')).toHaveCount(0)
})

for (const [name, file] of [
  ['Vitest', '../tests/fixtures/vitest-4.1.8-LICENSE.txt'],
  ['Vite', '../node_modules/vite/LICENSE.md'],
]) {
  test(`identifies the core package license in the ${name} distribution notice`, async ({
    page,
  }) => {
    const notice = readFileSync(new URL(file, import.meta.url), 'utf8')
    await page.goto('./')
    await page.getByLabel('License text').fill(notice)
    await expect(
      page.locator('#results article').first().locator('[data-copy="MIT"]'),
    ).toBeVisible()
  })
}

test('offers only the surviving grant after copyright metadata and two exclusions', async ({
  page,
}) => {
  await page.goto('./')
  await page
    .getByLabel('License text')
    .fill(
      [
        'SPDX-FileCopyrightText: 2025 ACME',
        'SPDX-License-Identifier: MIT',
        'The above license does not apply to this file.',
        'SPDX-License-Identifier: ISC',
        'The above license does not apply to this software.',
        'SPDX-License-Identifier: Apache-2.0',
      ].join('\n'),
    )
  const results = page.locator('#results')
  await expect(results.locator('[data-copy="Apache-2.0"]')).toBeVisible()
  await expect(results.locator('[data-copy]')).toHaveCount(1)
})

test('recognizes an attributed title as a header, not a full license', async ({
  page,
}) => {
  await page.goto('./')
  await page
    .getByLabel('License text')
    .fill('// MIT License\n// Copyright 2019 Acme')
  const card = page.locator('#results article').first()
  await expect(card.locator('[data-copy="MIT"]')).toBeVisible()
  await expect(card.getByText('license-header', { exact: true })).toBeVisible()
  await expect(card.getByText('Exact', { exact: true })).toHaveCount(0)
})

for (const [name, input, id] of [
  [
    'wrapped optional support charge',
    'SPDX-License-Identifier: MIT\nYou must pay a fee for each copy sold\nfor optional support.',
    'MIT',
  ],
  [
    'wrapped permission notices clause',
    'SPDX-License-Identifier: MIT\nCommercial use is allowed only with prior written permission\nnotices.',
    'MIT',
  ],
  [
    'license question after a grant',
    'SPDX-License-Identifier: MIT\nIs this project licensed under Apache-2.0?',
    'MIT',
  ],
  [
    'formatted third party notice',
    'SPDX-License-Identifier: ISC\n# **Third Party Notices**\n## foo\nSPDX-License-Identifier: MIT',
    'ISC',
  ],
  [
    'parenthesized title ID',
    'The MIT License (MIT)\nCopyright (c) 2024 Alice Smith',
    'MIT',
  ],
  [
    'attributed alias',
    'SPDX-FileCopyrightText: 2019 Acme\nApache License, Version 2.0',
    'Apache-2.0',
  ],
  [
    'linked name',
    'This project is licensed under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).',
    'Apache-2.0',
  ],
  [
    'quoted shell comparison',
    '#!/bin/sh\n# SPDX-License-Identifier: MIT\ntest "$response" = "This project is proprietary."',
    'MIT',
  ],
]) {
  test(`offers the intended license for a ${name}`, async ({ page }) => {
    await page.goto('./')
    await page.getByLabel('License text').fill(input)
    const copies = page.locator('#results [data-copy]')
    await expect(copies).toHaveCount(1)
    await expect(copies).toHaveAttribute('data-copy', id)
  })
}

for (const [name, input] of [
  [
    'reference destination',
    'This project is licensed under [custom terms][license].\n\n[license]: ./MIT',
  ],
  [
    'named grant with expiry',
    'Licensed under the MIT License.\nThis license expires after 30 days.',
  ],
  [
    'directly denied grant',
    readFileSync(
      new URL('../tests/fixtures/parse5-MIT.txt', import.meta.url),
      'utf8',
    ).replace('is hereby granted, free of charge, to', 'is hereby denied to'),
  ],
]) {
  test(`does not offer MIT for a ${name}`, async ({ page }) => {
    await page.goto('./')
    await page.getByLabel('License text').fill(input)
    const results = page.locator('#results')
    await expect(results).toContainText(/unknown|conflict|restrictive|denied/i)
    await expect(results.locator('[data-copy]')).toHaveCount(0)
  })
}

test('keeps a year range in an untitled MIT attribution', async ({ page }) => {
  const terms = mit.slice(mit.indexOf('Permission is hereby granted,'))
  await page.goto('./')
  await page
    .getByLabel('License text')
    .fill('Copyright (c) 2019–2024 John Smith\n\n' + terms)
  const card = page.locator('#results article').first()
  await expect(card.locator('[data-copy="MIT"]')).toBeVisible()
  await expect(
    card.getByText('full-license-text', { exact: true }),
  ).toBeVisible()
  await expect(card.getByText('Exact', { exact: true })).toHaveCount(0)
})

test('does not offer MIT for a body that never grants permission', async ({
  page,
}) => {
  await page.goto('./')
  const input = page.getByLabel('License text')
  await input.fill(mit)
  const button = page.locator('#results [data-copy="MIT"]')
  await expect(button).toBeVisible()
  await input.fill(
    mit.replace('Permission is hereby granted', 'Permission is never granted'),
  )
  await expect(page.locator('#results')).toContainText(
    /unknown|conflict|restrictive/i,
  )
  await expect(page.locator('#results')).not.toHaveAttribute(
    'aria-busy',
    'true',
  )
  await expect(button).toHaveCount(0)
})

for (const [kind, sample] of [
  [
    'plain package record',
    'SPDX-License-Identifier: Apache-2.0\nThird-party notices:\nBundled package: example-package\nSPDX-License-Identifier: MIT',
  ],
  [
    'reordered package record',
    'SPDX-License-Identifier: Apache-2.0\n# Third-party notices\n## example-package\nBy: Example Authors\nSPDX-License-Identifier: MIT',
  ],
  [
    'unindented declaration',
    'SPDX-License-Identifier: Apache-2.0\nExample:\n// SPDX-License-Identifier: MIT',
  ],
  [
    'REUSE section',
    '# REUSE-IgnoreStart\n# SPDX-License-Identifier: MIT\n# REUSE-IgnoreEnd\n# SPDX-License-Identifier: Apache-2.0',
  ],
  [
    'BusyBox ash',
    '#!/bin/busybox ash\ncat <<EOF\n# SPDX-License-Identifier: MIT\nEOF\n# SPDX-License-Identifier: Apache-2.0',
  ],
  [
    'plaintext',
    '<!doctype html>\n<!-- SPDX-License-Identifier: Apache-2.0 -->\n<plaintext>\n<!-- SPDX-License-Identifier: MIT -->',
  ],
  [
    'noscript',
    '<!doctype html>\n<noscript>\n<!-- SPDX-License-Identifier: MIT -->\n</noscript>\n<!-- SPDX-License-Identifier: Apache-2.0 -->',
  ],
  [
    'third-party notice',
    'SPDX-License-Identifier: Apache-2.0\n# Third-Party Notices\n## parse5\nSPDX-License-Identifier: MIT',
  ],
  [
    'formatted package heading',
    'SPDX-License-Identifier: Apache-2.0\n# Bundled dependencies\n## `parse5`\nSPDX-License-Identifier: MIT',
  ],
  [
    'HTML named header',
    '<!doctype html>\n<!-- SPDX-License-Identifier: Apache-2.0 -->\n<body>\n<p>Example:</p>\n<pre><code>\n// Licensed under the MIT License.\n</code></pre>\n</body>',
  ],
  [
    'HTML noembed',
    '<!doctype html>\n<!-- SPDX-License-Identifier: Apache-2.0 -->\n<noembed>\n<!-- SPDX-License-Identifier: MIT -->\n</noembed>',
  ],
  [
    'continued CSS string',
    '<!doctype html>\n<!-- SPDX-License-Identifier: Apache-2.0 -->\n<style>\n.example::after { content: "\\\n<!-- SPDX-License-Identifier: MIT -->\\\n"; }\n</style>',
  ],
  [
    'env split-string shell',
    "#!/usr/bin/env -S LANG=C bash\ncat <<'EOF'\n# SPDX-License-Identifier: MIT\nEOF\n# SPDX-License-Identifier: Apache-2.0",
  ],
  [
    'BusyBox shell',
    "#!/bin/busybox sh\ncat <<'EOF'\n# SPDX-License-Identifier: MIT\nEOF\n# SPDX-License-Identifier: Apache-2.0",
  ],
  [
    'formatted Markdown label',
    '**Example:**\n\n```js\n// SPDX-License-Identifier: MIT\n```\n\nSPDX-License-Identifier: Apache-2.0',
  ],
  [
    'Markdown inline code',
    'Here is sample ``code\nSPDX-License-Identifier: MIT\nend``.\n\nSPDX-License-Identifier: Apache-2.0',
  ],
  [
    'arithmetic command substitution',
    '#!/bin/bash\necho $((1 + $(wc -l <<EOF\n# SPDX-License-Identifier: MIT\nEOF\n)))\n# SPDX-License-Identifier: Apache-2.0',
  ],
  [
    'HTML xmp',
    '<!doctype html>\n<xmp>\nSPDX-License-Identifier: MIT\n</xmp>\n<!-- SPDX-License-Identifier: Apache-2.0 -->',
  ],
  [
    'iframe',
    '<iframe>\n<!-- SPDX-License-Identifier: MIT -->\n</iframe>\n<!-- SPDX-License-Identifier: Apache-2.0 -->',
  ],
  [
    'Bash dollar-quoted delimiter',
    "#!/bin/bash\ncat <<$'EOF'\n# SPDX-License-Identifier: MIT\nEOF\n# SPDX-License-Identifier: Apache-2.0",
  ],
  [
    'shell multiline string',
    "#!/bin/sh\nsample='\n# SPDX-License-Identifier: MIT\n'\n# SPDX-License-Identifier: Apache-2.0",
  ],
  [
    'Python call argument',
    '#!/usr/bin/env python3\nprint("""\n# SPDX-License-Identifier: MIT\n""")\n# SPDX-License-Identifier: Apache-2.0',
  ],
  [
    'preprocessor snippet',
    '#if 1 /*\n * SPDX-SnippetBegin\n * SPDX-License-Identifier: MIT\n */\nint x;\n// SPDX-SnippetEnd\n#endif\n// SPDX-License-Identifier: Apache-2.0',
  ],
  [
    'SPDX snippet',
    '// SPDX-License-Identifier: Apache-2.0\nint outside;\n// SPDX-SnippetBegin\n// SPDX-License-Identifier: MIT\nint inside;\n// SPDX-SnippetEnd',
  ],
  [
    'indented Markdown',
    'Example:\n\n    SPDX-License-Identifier: MIT\n\nSPDX-License-Identifier: Apache-2.0',
  ],
  [
    'shell here-document',
    "#!/bin/sh\ncat <<'EOF'\n# SPDX-License-Identifier: MIT\nEOF\n# SPDX-License-Identifier: Apache-2.0",
  ],
  [
    'HTML title',
    '<!-- SPDX-License-Identifier: Apache-2.0 -->\n<title>\nSPDX-License-Identifier: MIT\n</title>',
  ],
  [
    'HTML',
    '<pre><code>\n<!-- SPDX-License-Identifier: MIT -->\n</code></pre>\n<!-- SPDX-License-Identifier: Apache-2.0 -->',
  ],
  [
    'Python',
    'example = """\n# SPDX-License-Identifier: MIT\n"""\n# SPDX-License-Identifier: Apache-2.0',
  ],
]) {
  test(`keeps only the real header outside the ${kind} example`, async ({
    page,
  }) => {
    await page.goto('./')
    await page.getByLabel('License text').fill(sample)
    const results = page.locator('#results')
    await expect(results.locator('[data-copy="Apache-2.0"]')).toBeVisible()
    await expect(results.locator('[data-copy="MIT"]')).toHaveCount(0)
  })
}
