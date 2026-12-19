import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'

const rank = (input: string) =>
  rankLicenses(input, licenses, { includeDiffs: false })

describe('short license titles with attribution', () => {
  it.each([
    'MIT License',
    'The MIT License',
    'The MIT License (MIT)',
    'ISC License',
    'Apache License 2.0',
    'Apache License, Version 2.0',
    'Apache License, Version 2.0, January 2004',
    'Apache License (Version 2.0)',
    'Apache v2.0 License',
    'BSD 3-Clause License',
    'A BSD 3-Clause License.',
    'Creative Commons Zero 1.0 Universal Public Domain Dedication',
    'GNU General Public License version 2',
  ])(
    'keeps %s a header in either order with or without comment shells',
    (title) => {
      const expected = rank(title)
      expect(expected.inputType).toBe('license-header')
      expect(expected.results.length).toBeGreaterThan(0)
      for (const prefix of ['', '// ']) {
        for (const lines of [
          [title, 'Copyright 2019 Acme'],
          ['Copyright 2019 Acme', title],
          [title, 'SPDX-FileCopyrightText: 2026 Acme'],
          ['SPDX-FileCopyrightText: 2026 Acme', title],
          ['Copyright (c) 2019-2024 Acme', title, 'Copyright 2025 John Smith'],
        ]) {
          expect(rank(lines.map((line) => prefix + line).join('\r\n'))).toEqual(
            expected,
          )
        }
      }
    },
  )

  it.each(['', 'Copyright ', '(c) ', '\u00a9 ', 'Copyright (c) '])(
    'validates the dated SPDX owner with prefix %j',
    (mark) => {
      const title = 'Apache License, Version 2.0'
      const expected = rank(title)
      for (const prefix of ['', '// ']) {
        for (const titleFirst of [false, true]) {
          const withOwner = (value: string) => {
            const field = 'SPDX-FileCopyrightText: ' + mark + value
            const lines = titleFirst ? [title, field] : [field, title]
            return rank(lines.map((line) => prefix + line).join('\n'))
          }
          expect(withOwner('2019 Acme')).toEqual(expected)
          expect(withOwner('2019').results).toEqual([])
          expect(
            withOwner('2019 Acme. Commercial use is prohibited.').results,
          ).toEqual([])
        }
      }
    },
  )

  it.each([
    ['The MIT License', 'MIT'],
    ['Apache License, Version 2.0', 'Apache-2.0'],
    ['BSD 3-Clause "New" or "Revised" License', 'BSD-3-Clause'],
    ['University of Illinois/NCSA Open Source License', 'NCSA'],
    ['GNU General Public License version 2+', 'GPL-2.0-or-later'],
  ])('keeps %s a header when its SPDX ID agrees', (title, id) => {
    const expected = rank(title)
    expect(expected.inputType).toBe('license-header')
    expect(expected.results).toHaveLength(1)
    expect(expected.results[0]).toMatchObject({
      licenseId: id,
      confidence: 'Likely',
    })
    const annotated = title + ' (' + id + ')'
    expect(rank(annotated)).toEqual(expected)
    expect(rank('Copyright 2019 Acme\n' + annotated)).toEqual(expected)
    expect(rank(annotated + '\nCopyright 2019 Acme')).toEqual(expected)
  })

  it('keeps the GNU variant qualifier distinct from an ID annotation', () => {
    const title = 'GNU General Public License version 2'
    const ambiguous = rank(title).results
    expect(ambiguous).toHaveLength(2)
    expect(ambiguous.every((result) => result.flags.needsManualReview)).toBe(
      true,
    )
    expect(rank(title + ' (or later)')).toEqual(rank(title + ' or later'))
  })

  it.each(['MIT', 'Apache-2.0', 'BSD-3-Clause'])(
    'keeps complete %s terms distinct',
    (id) => {
      const entry = licenses.find((license) => license.licenseId === id)!
      const response = rank(entry.text)
      expect(response.inputType).toBe('full-license-text')
      expect(response.results[0].licenseId).toBe(id)
    },
  )

  it.each([
    'The MIT License (ISC)',
    'The MIT License ()',
    'The MIT License \uff08\uff09',
    'The MIT License / (MIT)',
    'The MIT License ((MIT))',
    'The MIT License (MIT',
    'The MIT License (MIT!)',
    'The MIT License (MIT OR ISC)',
    'The MIT License (MIT) (MIT)',
    'BSD License (BSD-3-Clause)',
    'BSD 3-Clause "New" or "Revised" License (BSD-2-Clause)',
    'BSD 3-Clause "New" or "Special" License (BSD-3-Clause)',
    'BSD 3-Clause /New/ or "Revised" License (BSD-3-Clause)',
    'GNU General Public License version 2 (GPL-2.0-only)',
    'Apache License, Version 2.0 (Apache-2_0)',
  ])('rejects an unconfirmed ID with or without attribution: %s', (title) => {
    expect(rank(title).results).toEqual([])
    expect(rank('Copyright 2019 Acme\n' + title).results).toEqual([])
  })

  it.each([
    'Copyright 2019 Acme',
    'The MIT License (MIT)\nCopyright 2019 Acme. Commercial use is prohibited.',
    'The MIT License (MIT)\nCopyright 2019 Acme\nThis license does not apply.',
    'The MIT License (MIT)\nSPDX-FileCopyrightText: 2019',
    'MIT License\nCopyright 2019 Acme. Commercial use is prohibited.',
    'MIT License\nCopyright 2019 Acme\nThis license does not apply.',
    'MIT License\nCopyright 2019 Acme\nApache License 2.0',
    'MIT License?\nCopyright 2019 Acme',
    'BSD License\nSPDX-FileCopyrightText: 2026 Acme',
    'Apache 2.0\nSPDX-FileCopyrightText: 2026 Acme',
    'BSD\nSPDX-FileCopyrightText: 2026 Acme',
    'BSD 3-Clause License 禁止商用\nSPDX-FileCopyrightText: 2026 Acme',
    'BSD 3-Clause License?\nSPDX-FileCopyrightText: 2026 Acme',
    'For reference: BSD 3-Clause License\nSPDX-FileCopyrightText: 2026 Acme',
    'SPDX-FileCopyrightText: 2026 Acme\nApache v2.0 License reportedly applies',
    'BSD 3-Clause License\nSPDX-FileCopyrightText: 2026 Acme. Commercial use is prohibited.',
    'Apache License, Version 2.0\nSPDX-FileCopyrightText: 2026',
    'Apache License, Version 2.0\nSPDX-FileCopyrightText: 2026-Acme',
    'BSD 3-Clause License\nSPDX-FileCopyrightText: 2026 Acme\nCommercial use is prohibited.',
    'BSD 3-Clause License\nSPDX-FileCopyrightText: 2026 Acme\nApache License, Version 2.0',
  ])('does not certify extra or ambiguous wording: %s', (input) => {
    expect(rank(input).results).toEqual([])
    const commented = input
      .split('\n')
      .map((line) => '// ' + line)
      .join('\n')
    expect(rank(commented).results).toEqual([])
  })

  it.each(['Apache-2.0', 'BSD-3-Clause', 'GPL-3.0'])(
    'does not reinterpret the bare SPDX identifier %s as a title',
    (id) => {
      const expected = rank(id)
      expect(expected.inputType).toBe('spdx-expression')
      const field = 'SPDX-FileCopyrightText: 2026 Acme'
      expect(rank(id + '\n' + field)).toEqual(expected)
      expect(rank(field + '\n' + id).results).toEqual([])
      expect(rank('// ' + id + '\n// ' + field).results).toEqual([])
      expect(rank('// ' + field + '\n// ' + id).results).toEqual([])
    },
  )
})
