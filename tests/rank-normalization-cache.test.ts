import { afterEach, expect, it, vi } from 'vitest'
import { maxInputSize } from '../src/core/constants'
import {
  maskCodeLiterals,
  normalizeLoose,
  normalizeStrict,
  withNormalizationCache,
} from '../src/core/normalize'
import { rankLicenses } from '../src/core/rank'
import * as containers from '../src/core/source-containers'
import { licenses } from '../src/data/licenses.generated'

afterEach(() => vi.restoreAllMocks())

it('reuses exact source text without conflating masking modes', () => {
  const text = '<script>const a = "MIT";\u2028const b = "ISC";</script>'
  const modes = [
    {},
    { separateContainers: true },
    { normalizeSourceLineEndings: true },
    { separateContainers: true, normalizeSourceLineEndings: true },
  ]
  const expected = modes.map((mode) => maskCodeLiterals(text, mode))
  expect(new Set(expected).size).toBe(4)
  const mask = vi.spyOn(containers, 'maskDocumentCode')
  withNormalizationCache(() => {
    for (const mode of modes) maskCodeLiterals(text, mode)
    expect(modes.map((mode) => maskCodeLiterals(text, mode))).toEqual(expected)
  })
  expect(mask).toHaveBeenCalledTimes(4)
})

it('isolates equal-length keys and restores the outer cache after a throw', () => {
  const mask = vi.spyOn(containers, 'maskDocumentCode')
  withNormalizationCache(() => {
    expect(normalizeStrict('// SPDX: MIT')).toBe('spdx: mit')
    expect(normalizeLoose('// SPDX: ISC')).toBe('spdx isc')
    expect(() =>
      withNormalizationCache(() => {
        normalizeStrict('// SPDX: MIT')
        throw Error('interrupted')
      }),
    ).toThrow('interrupted')
    mask.mockClear()
    expect(normalizeLoose('// SPDX: MIT')).toBe('spdx mit')
    expect(normalizeStrict('// SPDX: ISC')).toBe('spdx: isc')
    expect(mask).not.toHaveBeenCalled()
  })
  normalizeStrict('// SPDX: MIT')
  expect(mask).toHaveBeenCalledOnce()
})

it('releases normalization results on every rank exit', () => {
  const input = '// SPDX-License-Identifier: MIT\nconst id = "ISC";'
  const mask = vi.spyOn(containers, 'maskDocumentCode')
  const verifyReleased = () => {
    mask.mockClear()
    maskCodeLiterals(input)
    maskCodeLiterals(input)
    expect(mask).toHaveBeenCalledTimes(2)
  }
  expect(rankLicenses(input, licenses).spdxExpression).toBe('MIT')
  verifyReleased()
  expect(
    rankLicenses(input.replace('// SPDX', '// example SPDX'), licenses).results,
  ).toEqual([])
  verifyReleased()
  expect(rankLicenses(' '.repeat(maxInputSize + 1), licenses).results).toEqual(
    [],
  )
  verifyReleased()
  const broken = new Proxy(licenses, {
    get() {
      throw Error('fixture failure')
    },
  })
  expect(() => rankLicenses(input, broken)).toThrow('fixture failure')
  verifyReleased()
})
