import { describe, expect, it } from 'vitest'
import { diffForResult, rankLicenses } from '../src/core/rank'
import { normalizeLoose, tokenizeWords } from '../src/core/normalize'
import { explainDiff } from '../src/core/explain'
import { scoreText } from '../src/core/score'
import { licenses } from '../src/data/licenses.generated'

const apache = licenses.find((entry) => entry.licenseId === 'Apache-2.0')!
const mit = licenses.find((entry) => entry.licenseId === 'MIT')!
const extraTerms = '使用本軟體須支付授權費。'

describe('program identifier in a GNU example notice', () => {
  const gpl = licenses.find((entry) => entry.licenseId === 'GPL-3.0-only')!
  const ranked = (notice: string) =>
    rankLicenses(
      'SPDX-License-Identifier: GPL-3.0-only\n\n' +
        gpl.text.replace(/<program>\s+Copyright \(C\)\s+<year>/, notice),
      licenses,
      { includeDiffs: false },
    ).results[0]
  it.each([
    'Example Copyright (C) <year>',
    '<program> © <year>',
    'Example\nCopyright (C) 2025',
    '<program>\n© 2025',
  ])('accepts a populated notice: %j', (notice) => {
    expect(ranked(notice)).toMatchObject({
      licenseId: gpl.licenseId,
      confidence: 'Exact',
      flags: { needsManualReview: false },
    })
  })
  it.each([
    'Copyright (C) <year>',
    'Example requires payment Copyright (C) <year>',
    'Example\n\n© 2025',
  ])('does not certify an invalid notice: %j', (notice) => {
    expect(ranked(notice)?.confidence).not.toBe('Exact')
  })
})

describe('license comment body evidence', () => {
  it.each(['const price = 1;', 'const 價格 = 1;'])(
    'excludes proven source: %s',
    (code) => {
      for (const changed of [false, true]) {
        const body = changed
          ? mit.text.replace('free of charge', 'for a fee')
          : mit.text
        const input = `/*\n${body}\n*/\n${code}`
        for (const includeDiffs of [true, false]) {
          const result = rankLicenses(input, licenses, { includeDiffs })
            .results[0]
          expect(result).toMatchObject({
            licenseId: 'MIT',
            flags: { needsManualReview: changed },
          })
          const diff = includeDiffs
            ? result.diff
            : diffForResult(input, result, licenses)
          expect(result.score).toEqual(scoreText(body, mit.text))
          if (changed) {
            expect(result.confidence).not.toBe('Exact')
            expect(diff).toBe(explainDiff(body, mit.text))
          } else {
            expect(result.confidence).toBe('Exact')
            expect(diff).toBe('No material differences after normalization.')
          }
          expect(diff).not.toMatch(/const|price|價格/)
        }
      }
    },
  )

  it.each([
    '僅限非商業用途',
    'const 價格 = 1;\n僅限非商業用途',
    'const 價格 = 1; // 僅限非商業用途',
  ])('retains prose outside the comment: %s', (tail) => {
    const result = rankLicenses(`/*\n${mit.text}\n*/\n${tail}`, licenses)
      .results[0]
    expect(result.flags.needsManualReview).toBe(true)
    expect(result.diff).toContain('僅限非商業用途')
    expect(result.diff).not.toMatch(/const|價格/)
  })
})

describe('candidate body and GNU grant evidence', () => {
  const gpl = licenses.find((entry) => entry.licenseId === 'GPL-3.0-or-later')!
  const grant = 'This project is licensed under GPL-3.0-or-later.'
  it.each([
    'This project is not licensed under MIT, GPL-3.0-or-later',
    'This project is licensed under GPL-3.0-only and GPL-3.0-or-later is mentioned in the documentation',
  ])('requires closure of the external reference: %s', (reference) => {
    const only = licenses.find((entry) => entry.licenseId === 'GPL-3.0-only')!
    const input = [
      'This project is licensed under GPL-3.0-only.',
      only.text,
      reference,
    ].join('\n\n')
    expect(rankLicenses(input + '.', licenses).results[0]).toMatchObject({
      licenseId: only.licenseId,
      flags: { needsManualReview: false },
    })
    const unresolved = rankLicenses(
      input + ' provided every user pays a royalty.',
      licenses,
    )
    expect(unresolved.results[0]?.flags.needsManualReview ?? true).toBe(true)
  })
  it.each([true, false])(
    'keeps only the resolved candidate clear (prefix: %s)',
    (prefix) => {
      const text = (prefix ? [grant, gpl.text] : [gpl.text, grant]).join('\n\n')
      const results = rankLicenses(text, licenses, {
        includeDiffs: false,
      }).results
      expect(results[0]).toMatchObject({
        licenseId: gpl.licenseId,
        score: { precision: 1, recall: 1, f1: 1 },
        flags: { needsManualReview: false },
      })
      expect(diffForResult(text, results[0], licenses)).toBe(
        'No material differences after normalization.',
      )
      expect(results.find((r) => r.licenseId === 'GPL-3.0-only')).toMatchObject(
        { flags: { needsManualReview: true } },
      )
    },
  )
  it.each([extraTerms, 'A royalty is payable for every copy.'])(
    'does not let a resolved grant excuse an additional clause: %s',
    (extra) => {
      const text = [gpl.text, grant, extra].join('\n\n')
      expect(
        rankLicenses(text, licenses).results[0].flags.needsManualReview,
      ).toBe(true)
    },
  )
  it('does not certify a modified body merely because its grant resolves the variant', () => {
    const changed = gpl.text.replace(
      'freedom to share and change',
      'freedom to share and inspect',
    )
    expect(changed).not.toBe(gpl.text)
    const result = rankLicenses(grant + '\n\n' + changed, licenses).results[0]
    expect(result).toMatchObject({
      licenseId: gpl.licenseId,
      flags: { needsManualReview: true },
    })
    expect(result.confidence).not.toBe('Exact')
    expect(result.diff).toContain('inspect')
  })
})
const frenchTerms =
  'Toute utilisation commerciale de ce logiciel, y compris la vente de copies et la fourniture de services payants, est strictement interdite. ' +
  'Pour tout usage professionnel, vous devez obtenir au préalable une autorisation distincte et écrite du titulaire des droits avant de pouvoir installer, reproduire ou distribuer ce logiciel.'

describe.each(['bare', 'SPDX'])('canonical body identity (%s)', (form) => {
  function rank(id: string, body: string) {
    const input =
      form === 'bare' ? body : `SPDX-License-Identifier: ${id}\n\n${body}`
    return rankLicenses(input, licenses).results[0]
  }

  it.each([
    [
      'fee-bearing Apache grant',
      apache,
      apache.text.replace('royalty-free', 'fee-bearing'),
    ],
    ['added MIT suffix', mit, `${mit.text}\n${extraTerms}`],
    ['added MIT prefix', mit, `${extraTerms}\n${mit.text}`],
  ] as const)('requires review for %s', (_, entry, body) => {
    const score = scoreText(body, entry.text)
    expect(score.f1).toBeGreaterThan(0.98)
    expect(body).not.toBe(entry.text)
    const result = rank(entry.licenseId, body)
    expect(result).toMatchObject({
      licenseId: entry.licenseId,
      flags: { needsManualReview: true },
      scoreIsSynthetic: false,
      score,
    })
    expect(result.confidence).not.toBe('Exact')
    expect(result.explanation).toContain(
      `differs from the canonical ${entry.licenseId}`,
    )
    expect(result.explanation).not.toMatch(/GNU|only\/or-later/i)
    if (entry === mit) {
      expect(score.precision).toBeLessThan(1)
      expect(score.f1).toBeLessThan(1)
      expect(result.diffSegments).toContainEqual({
        type: 'delete',
        text: extraTerms,
      })
    }
  })

  it('accepts reflowed canonical text', () => {
    expect(rank('MIT', mit.text.replace(/\s+/g, '  \r\n'))).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
      flags: { needsManualReview: false },
    })
  })

  it.each(['before', 'after'])(
    'does not upgrade a complete body with longer unknown terms %s it',
    (where) => {
      const body =
        where === 'before'
          ? frenchTerms + '\n\n' + mit.text
          : mit.text + '\n\n' + frenchTerms
      const score = scoreText(body, mit.text)
      expect(score.recall).toBe(1)
      expect(score.f1).toBeLessThan(0.9)
      const result = rank('MIT', body)
      // An existing restrictive-prefix check may withhold the SPDX candidate entirely.
      if (form === 'SPDX' && where === 'before' && !result) {
        const response = rankLicenses(
          'SPDX-License-Identifier: MIT\n\n' + body,
          licenses,
        )
        expect(response.message).toContain('restrictive license text')
        return
      }
      expect(result).toMatchObject({
        licenseId: 'MIT',
        scoreIsSynthetic: false,
        score,
      })
      expect(result.confidence).toBe('Possible')
      if (form === 'SPDX') expect(result.flags.needsManualReview).toBe(true)
      expect(result.diff).toContain('commerciale')
    },
  )

  it('treats title capitalization alone like the displayed diff', () => {
    const upper = mit.text.replace('MIT License', 'MIT LICENSE')
    expect(rank('MIT', upper)).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
      flags: { needsManualReview: false },
    })
    if (form === 'bare')
      expect(rank('MIT', upper).diff).toBe(
        'No material differences after normalization.',
      )
    const changed = upper.replace('free of charge', 'for a fee')
    expect(rank('MIT', changed)?.confidence).not.toBe('Exact')
  })

  it('allows a holder email on the notice line, not terms following it', () => {
    const owner = '2026 Alice Smith <alice@example.com>'
    const filled = mit.text.replace('<year> <copyright holders>', owner)
    expect(rank('MIT', filled)).toMatchObject({
      licenseId: 'MIT',
      flags: { needsManualReview: false },
      ...(form === 'SPDX' ? { confidence: 'Exact' } : {}),
    })
    const extra = rank('MIT', filled.replace(owner, owner + ' 僅限非商業用途'))
    expect(extra?.confidence).not.toBe('Exact')
    if (extra) expect(extra.flags.needsManualReview).toBe(true)
  })

  it.each([
    '王小明',
    '禁止商用',
    '限於個人非營利用途',
    'Пример',
    'Jane Doe provided a fee is paid per copy',
    'jane doe provided a fee is paid per copy <jane@example.com>',
    'José García collects royalties per copy',
  ])('keeps an unverified field for manual review: %s', (owner) => {
    const filled = mit.text.replace(
      '<year> <copyright holders>',
      '2025 ' + owner,
    )
    const result = rank('MIT', filled)
    expect(result).toMatchObject({
      licenseId: 'MIT',
      score: scoreText(filled, mit.text),
      scoreIsSynthetic: false,
      flags: { needsManualReview: true },
    })
    expect(result.confidence).not.toBe('Exact')
  })

  it.each([
    'Alice 僅限非商業用途',
    'Alice僅限非商業用途',
    '僅限非商業用途',
    'Alice ' + Array.from({ length: 65 }, (_, i) => '額外條款' + i).join(' '),
  ])(
    'does not prove an opaque copyright field by dropping its words (%#)',
    (owner) => {
      const filled = mit.text.replace(
        '<year> <copyright holders>',
        '2026 ' + owner,
      )
      const result = rank('MIT', filled)
      expect(result?.confidence).not.toBe('Exact')
      if (result) expect(result.flags.needsManualReview).toBe(true)
    },
  )

  it.each([
    'Jane van Dyke',
    'Jane Doe',
    'jane doe',
    'José García',
    'josé garcía <jose@example.com>',
    'José García'.normalize('NFD'),
    'eBay Inc.',
    'janedoe',
    'janedoe <jane@example.com>',
  ])('preserves the filled holder %s regardless of capitalization', (owner) => {
    const filled = mit.text.replace(
      '<year> <copyright holders>',
      '2026 ' + owner,
    )
    expect(rank('MIT', filled)).toMatchObject({
      licenseId: 'MIT',
      confidence: form === 'SPDX' ? 'Exact' : 'Likely',
      flags: { needsManualReview: false },
    })
  })

  it('keeps conditions distinct from a lowercase holder', () => {
    const fill = (owner: string) =>
      mit.text.replace('<year> <copyright holders>', '2026 ' + owner)
    expect(rank('MIT', fill('janedoe. No redistribution.'))).toBeUndefined()
    for (const holder of ['janedoe', 'eBay Inc.']) {
      const changed = fill(
        holder.replace(/\.$/, '') +
          '. A royalty is due on every commercial copy.',
      )
      expect(rank('MIT', changed)).toMatchObject({
        licenseId: 'MIT',
        flags: { needsManualReview: true },
      })
    }
    expect(rank('MIT', fill('eBay Inc.\n僅限非商業用途'))).toMatchObject({
      flags: { needsManualReview: true },
    })
  })

  it.each([
    'Confidential\nComputing Consortium',
    'Example Research\r\n  Foundation',
  ])('accepts a soft wrap inside a complete organization name: %s', (owner) => {
    const filled = mit.text.replace('<copyright holders>', owner)
    expect(rank('MIT', filled)).toMatchObject({
      licenseId: 'MIT',
      confidence: form === 'SPDX' ? 'Exact' : 'Likely',
      flags: { needsManualReview: false },
    })
  })

  it.each([
    'Confidential\n \t\nComputing Consortium',
    'Confidential\u2029Computing Consortium',
    'Confidential\nComputing Consortium?',
    'Example\nResearch Foundation provided a fee is paid per copy',
    'Confidential\nPay Per Copy Foundation',
    'If\nResearch Foundation',
    'Which\nResearch Foundation',
    'Pay\nResearch Foundation',
    'Example\nResearch Foundation\n僅限非商業用途',
    'Example\n僅限非商業用途',
    'Jane\nDoe',
  ])('does not verify an ambiguous continuation: %s', (owner) => {
    const filled = mit.text.replace('<copyright holders>', owner)
    const result = rank('MIT', filled)
    expect(result).toMatchObject({
      licenseId: 'MIT',
      flags: { needsManualReview: true },
      scoreIsSynthetic: false,
    })
    expect(result.confidence).not.toBe('Exact')
  })

  it.each(['\n', '\n\n'])(
    'does not absorb terms after a holder line break (%#)',
    (gap) => {
      const filled = mit.text.replace(
        '<year> <copyright holders>',
        '2026 Example Corp',
      )
      const changed = filled.replace(
        'Example Corp',
        'Example Corp' + gap + '僅限非商業用途',
      )
      expect(rank('MIT', filled)).toMatchObject({
        flags: { needsManualReview: false },
      })
      const result = rank('MIT', changed)
      expect(result?.confidence).not.toBe('Exact')
      if (result) expect(result.flags.needsManualReview).toBe(true)
    },
  )

  it('separates an ownership annotation only outside a complete body', () => {
    const annotation = 'The module (vendored dependency) is confidential.'
    const marker = '2. Grant of Copyright License.'
    const interior = apache.text.replace(marker, marker + '\n\n' + annotation)
    const prefixed = 'This project is not proprietary.\n\n' + apache.text
    expect(rank('Apache-2.0', prefixed)).toMatchObject({
      confidence: 'Exact',
      flags: { needsManualReview: false },
    })
    expect(rank('Apache-2.0', apache.text + '\n\n' + annotation)).toMatchObject(
      {
        confidence: 'Exact',
        flags: { needsManualReview: false },
      },
    )
    expect(rank('Apache-2.0', interior)).toMatchObject({
      confidence: 'Likely',
      flags: { needsManualReview: true },
    })
  })
})

it('retains Unicode words and combining marks in shingles, not header grammar', () => {
  const text = '條款 १२५ कि'
  expect(tokenizeWords(text)).toEqual(['條款', '१२५', 'कि'])
  expect(normalizeLoose(text)).toBe('')
  expect(scoreText(text, text)).toEqual({ precision: 1, recall: 1, f1: 1 })
  expect(scoreText(text, '完全不同')).toEqual({
    precision: 0,
    recall: 0,
    f1: 0,
  })
})

it('keeps an identifier without a body exact', () => {
  expect(
    rankLicenses('SPDX-License-Identifier: MIT', licenses).results[0],
  ).toMatchObject({
    confidence: 'Exact',
    flags: { needsManualReview: false },
    scoreIsSynthetic: true,
  })
})

it('accepts the recognized EUPL title spelling without folding the terms', () => {
  const entry = licenses.find((license) => license.licenseId === 'EUPL-1.2')!
  const title = entry.text.replace('PUBLIC LICENCE', 'PUBLIC LICENSE')
  const terms = title.replace('terms of this Licence', 'terms of this License')
  expect(title).not.toBe(entry.text)
  expect(terms).not.toBe(title)
  const rank = (body: string) =>
    rankLicenses('SPDX-License-Identifier: EUPL-1.2\n\n' + body, licenses)
      .results[0]
  expect(rank(title)).toMatchObject({
    confidence: 'Exact',
    flags: { needsManualReview: false },
  })
  expect(rank(terms)).toMatchObject({ flags: { needsManualReview: true } })
})

it('requires the entire support note to be accounted for', () => {
  const input =
    'SPDX-License-Identifier: MIT\n\n' +
    mit.text +
    '\n\n' +
    'This project requires a paid license for priority support'
  expect(rankLicenses(input + '.', licenses).results[0]).toMatchObject({
    confidence: 'Exact',
    flags: { needsManualReview: false },
  })
  for (const tail of [
    ' on weekends and payment for every copy.',
    '. ' + extraTerms,
  ]) {
    expect(rankLicenses(input + tail, licenses).results[0]).toMatchObject({
      scoreIsSynthetic: false,
      flags: { needsManualReview: true },
    })
  }
})

it('distinguishes a declared, filled body from a separate third-party copy', () => {
  const filled = mit.text.replace(
    '<year> <copyright holders>',
    '2026 Alice Smith <alice@example.com>',
  )
  const tail = filled + '\n\n' + frenchTerms
  const header = 'SPDX-License-Identifier: MIT\n\n'
  expect(rankLicenses(header + tail, licenses).results[0]).toMatchObject({
    score: scoreText(tail, mit.text),
    scoreIsSynthetic: false,
    flags: { needsManualReview: true },
  })
  for (const body of [frenchTerms, 'Third-party notices:\n\n' + tail]) {
    expect(rankLicenses(header + body, licenses).results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
      scoreIsSynthetic: true,
      flags: { needsManualReview: false },
    })
  }
})
