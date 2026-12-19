import { describe, expect, it } from 'vitest'
import {
  diffForResult,
  diffInputsForWorkerResponse,
  restoreWorkerResponseDiffInputs,
  rankLicenses,
} from '../src/core/rank'
import { conflictingDeclarations } from './fixtures/declaration-scope'
import { scoreText } from '../src/core/score'
import { licenses } from '../src/data/licenses.generated'

const rank = (input: string) =>
  rankLicenses(input, licenses, { includeDiffs: false })
const label = 'Apache License 2.0'
const grant = 'This project is licensed under the ' + label + '.'
const link = (url: string) => '[' + label + '](' + url + ')'

describe('license names in Markdown links', () => {
  it.each(conflictingDeclarations)(
    'retains a non-copyable %s project conflict across worker transfer',
    (_, input) => {
      const response = rank(input)
      expect(response).toMatchObject({
        inputType: 'mixed-license-text',
        spdxExpression: 'ISC',
        results: [
          {
            licenseId: 'MIT',
            confidence: 'Likely',
            flags: {
              needsManualReview: true,
              copyBlockReason: 'conflicting-project-declarations',
            },
          },
        ],
      })
      expect(response.message).toMatch(/conflict/i)
      const packet = structuredClone({
        response,
        inputs: diffInputsForWorkerResponse(response.results, input),
      })
      const restored = restoreWorkerResponseDiffInputs(
        packet.response,
        packet.inputs,
      )
      const eager = rankLicenses(input, licenses, { includeDiffs: true })
      expect(restored.results[0].flags).toEqual(response.results[0].flags)
      expect(eager.results[0].flags).toEqual(response.results[0].flags)
      expect(diffForResult(input, restored.results[0], licenses)).toEqual(
        eager.results[0].diff,
      )
    },
  )

  it('keeps visible project names separate from reading lists and other scopes', () => {
    const header = 'SPDX-License-Identifier: ISC'
    const grant = 'This project is licensed under [MIT](./Apache-2.0).'
    for (const item of [
      '- Read [MIT](./Apache-2.0).',
      '- [MIT](./Apache-2.0)',
      '- This project is licensed under [custom terms](./MIT).',
      '- The bundled library is licensed under [MIT](./Apache-2.0).',
      'Example:\n- ' + grant,
      'Third-party notices:\n- ' + grant,
    ]) {
      expect(rank(header + '\n\n' + item).results[0], item).toMatchObject({
        licenseId: 'ISC',
        confidence: 'Exact',
      })
    }
    const plain = structuredClone(rank(conflictingDeclarations[1][1]))
    for (const marker of ['- ', '* ', '+ ', '1. ']) {
      expect(
        structuredClone(rank(header + '\n\n' + marker + grant)),
        marker,
      ).toEqual(plain)
    }
    const resolved = rank(
      header + '\nThe ISC License does not apply to this file.\n' + grant,
    )
    expect(resolved.results[0]?.licenseId).toBe('MIT')
    expect(resolved.results[0].flags.copyBlockReason).toBeUndefined()
    const body = licenses.find((entry) => entry.licenseId === 'ISC')!.text
    expect(
      rank(header + '\n\n' + body).results[0].flags.copyBlockReason,
    ).toBeUndefined()
  })

  it.each(['ISC AND ISC', 'ISC OR ISC'])(
    'does not treat %s as a single project declaration',
    (expression) => {
      const input = conflictingDeclarations[1][1].replace('ISC', expression)
      const response = rank(input)
      expect(response.spdxExpression).toBe(expression)
      expect(response.results[0]?.licenseId).toBe('MIT')
      expect(response.results[0].flags.copyBlockReason).toBeUndefined()
    },
  )

  it.each(['custom terms', 'Apache License 2.0'])(
    'treats a resolved reference to %s like the same inline label',
    (visible) => {
      const declaration = 'This project is licensed under [' + visible + ']'
      const inline = declaration + '(./MIT).'
      const referenced = declaration + '[license].'
      for (const prefix of ['', 'SPDX-License-Identifier: ISC\n\n']) {
        for (const text of [
          referenced + '\n\n[license]: ./MIT',
          '[license]: ./MIT\n\n' + referenced,
        ]) {
          expect(structuredClone(rank(prefix + text))).toEqual(
            structuredClone(rank(prefix + inline)),
          )
        }
      }
    },
  )

  it.each([
    ['full references', '[custom terms][LiCeNsE]'],
    ['collapsed references', '[custom terms][]'],
    ['shortcut references', '[custom terms]'],
  ])('does not promote a destination outside a grant in %s', (_, ref) => {
    const id = ref.includes('LiCeNsE') ? 'license' : 'custom terms'
    const doc = 'See ' + ref + '.\n\n[' + id + ']: ./MIT'
    expect(rank(doc).results).toEqual([])
    expect(
      rank(doc + '\n\nSPDX-License-Identifier: ISC').results,
    ).toMatchObject([{ licenseId: 'ISC', confidence: 'Exact' }])
  })

  it('preserves restrictions outside paired definitions', () => {
    const reference = grant.replace(label, '[**' + label + '**][LiC]')
    const input = reference + '\r\n\r\n[lic]: ./MIT\r\n  "ISC License"\r\n\r\n'
    expect(
      structuredClone(rank(input + 'Commercial use is prohibited.')),
    ).toEqual(
      structuredClone(rank(grant + '\n\nCommercial use is prohibited.')),
    )
    expect(rank(input).results).toMatchObject([{ licenseId: 'Apache-2.0' }])
  })

  it('does not join an example caption across a removed definition', () => {
    const text = [
      'See the [guide][doc].',
      'Example:',
      '[doc]: ./MIT',
      'SPDX-License-Identifier: ISC',
    ].join('\n\n')
    expect(rank(text).results).toMatchObject([
      { licenseId: 'ISC', confidence: 'Exact' },
    ])
  })

  it.each(['', 'License: MIT\n'])(
    'compares linked full text using the supplied source (%j)',
    (prefix) => {
      const canonical = licenses.find(
        (entry) => entry.licenseId === 'MIT',
      )!.text
      const input =
        prefix +
        canonical.replace('free of charge', '[fee-bearing][price]') +
        '\n\n[price]: ./paid-terms'
      const eager = rankLicenses(input, licenses).results[0]
      expect(eager.licenseId).toBe('MIT')
      expect(eager.confidence).not.toBe('Exact')
      expect(eager.score).toEqual(
        scoreText(input.slice(prefix.length), canonical),
      )
      expect(eager.diff).toContain('fee')
      expect(eager.diff).toContain('[price]')
      expect(eager.diff).toContain('./paid-terms')
      expect(eager.diff).not.toContain('#reference')
      expect(diffForResult(input, rank(input).results[0], licenses)).toEqual(
        eager.diff,
      )
    },
  )

  it('resolves the project grant before excluding its bundled appendix', () => {
    const text = grant.replace(label, '[' + label + '][doc]')
    const appendix =
      '# Third Party Notices\n## dep\nSPDX-License-Identifier: MIT'
    const definition = '[doc]: ./MIT'
    for (const input of [
      [text, appendix, definition].join('\n\n'),
      [definition, text, appendix].join('\n\n'),
    ]) {
      expect(structuredClone(rank(input))).toEqual(structuredClone(rank(grant)))
    }
  })

  it('does not turn a reading-list entry into a license header', () => {
    const reference = '- [' + label + '][doc]\n\n[doc]: ./guides/apache'
    expect(structuredClone(rank(reference))).toEqual(
      structuredClone(rank('- [' + label + '](./guides/apache)')),
    )
    expect(rank(reference).results).toEqual([])
  })

  it.each([
    'https://www.apache.org/licenses/LICENSE-2.0',
    'https://example.org/licenses/MIT',
    './notices/license_(archived).txt "BSD License"',
  ])('uses the label, not the destination or title: %s', (url) => {
    const expected = rank(grant)
    expect(expected.results[0]?.licenseId).toBe('Apache-2.0')
    expect(rank(grant.replace(label, link(url)))).toEqual(expected)
  })

  it.each([
    'SPDX-License-Identifier: MIT\n' + grant,
    grant + '\nCommercial use of this software is prohibited.',
    'This project is not licensed under the ' + label + '.',
    'The documentation mentions the ' + label + '.',
  ])('retains the context around the linked name: %s', (input) => {
    expect(
      structuredClone(rank(input.replace(label, link('./licenses/MIT')))),
    ).toEqual(structuredClone(rank(input)))
  })

  it('ignores formatting inside the label without consuming a following condition', () => {
    const text = grant.replace(label, '[Apache **License** 2.0](./MIT)')
    expect(rank(text)).toEqual(rank(grant))
    expect(rank(text + '\nCommercial use is forbidden.').results).toEqual([])
  })

  it.each(['**', '*', '***'])(
    'preserves a conflicting grant when %s surrounds the link',
    (format) => {
      const prefix = 'SPDX-License-Identifier: MIT\nLicensed under the '
      const plain = rank(prefix + format + label + format + '.')
      expect(plain.results[0]?.licenseId).toBe('Apache-2.0')
      const linked = rank(prefix + format + link('./MIT') + format + '.')
      expect(structuredClone(linked)).toEqual(structuredClone(plain))
    },
  )

  it('does not identify a license by a URL hidden behind unrelated wording', () => {
    expect(
      rank(
        'This project is licensed under [custom terms](./Apache-License-2.0).',
      ).results,
    ).toEqual([])
  })
})
