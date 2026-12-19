import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'
import { renderResponse } from '../src/ui/render'

describe.each(['SPDX-License-Identifier: MIT', 'MIT'])(
  'project license declarations after %s',
  (header) => {
    const rank = (body: string) =>
      rankLicenses(header + '\n' + body, licenses, { includeDiffs: false })

    it.each([
      ['the Apache License, Version 2.0', ['Apache-2.0']],
      ['Apache-2.0 OR BSD-3-Clause', ['Apache-2.0', 'BSD-3-Clause']],
    ] as const)('preserves all alternate candidates for %s', (value, ids) => {
      const body = 'This project is licensed under ' + value + '.'
      const control = rank(body)
      expect(control.inputType).toBe('mixed-license-text')
      expect(control.spdxExpression).toBe('MIT')
      expect(control.results.map((result) => result.licenseId)).toEqual(ids)
      for (const declaration of [
        body.replace('under', 'exclusively under'),
        body.replace('under', 'solely under'),
        '// ' + body.replace('under', 'solely\n// under'),
      ]) {
        const response = rank(declaration)
        expect(response.results.map((result) => result.licenseId)).toEqual(ids)
        expect(response.results.map((r) => [r.confidence, r.flags])).toEqual(
          control.results.map((r) => [r.confidence, r.flags]),
        )
        expect(response.inputType).toBe(control.inputType)
        expect(response.message).toBe(control.message)
        expect(response.spdxExpression).toBe(control.spdxExpression)
      }
    })

    it.each([
      ['\nSee the README for details.', 'solely'],
      [' The package includes a command-line tool.', 'exclusively'],
    ])('keeps the declaration independent of %j', (tail, qualifier) => {
      const grant =
        'This project is licensed under the Apache License, Version 2.0.'
      const control = rank(grant)
      for (const verb of ['licensed', 'licensed ' + qualifier]) {
        const response = rank(grant.replace('licensed', verb) + tail)
        expect(response.inputType).toBe('mixed-license-text')
        expect(response.spdxExpression).toBe('MIT')
        expect(response.message).toBe(control.message)
        expect(
          response.results.map((r) => [r.licenseId, r.confidence]),
        ).toEqual([['Apache-2.0', 'Likely']])
      }
    })

    it.each([
      'This project is licensed exclusively under the terms in Schedule Z.',
      'This project is licensed solely under the terms in Schedule Z.\nSee the README for details.',
      'This project is licensed under an internal agreement. The package includes a command-line tool.',
      'This project is licensed solely under AcmeTerms OR OtherTerms.',
      'This project is licensed solely under AcmeTerms or OtherTerms.',
      'This project is licensed solely under Apache-2.0 OR OtherTerms.',
      'This project is licensed solely under OtherTerms or MIT.',
      'This project is licensed solely under MIT or OtherTerms.',
      'This project is licensed solely under MIT Inspired Custom Terms.',
      'This project is licensed solely under MIT-For-Teams.',
      'This project is licensed under an internal agreement.',
      'This project is licensed solely under AcmeTerms.',
      '// This project is licensed solely\n// under the terms in Schedule Z.',
    ])('requires manual review for %s', (body) => {
      const response = rank(body)
      expect(response).toMatchObject({
        spdxExpression: 'MIT',
        inputType: 'mixed-license-text',
        results: [],
      })
      expect(response.message).toContain('manual review')
      expect(response.message).not.toContain('conflicts')
      const container = document.createElement('div')
      renderResponse(container, response)
      expect(container.querySelector('[data-copy]')).toBeNull()
    })

    it.each([
      'This project is licensed solely under the MIT License.',
      'This project is licensed exclusively under Expat.',
      'This project is solely responsible for maintaining the license index.',
      'The bundled library is licensed exclusively under the terms in Schedule Z.',
      'Is this project licensed exclusively under the terms in Schedule Z?',
      'This project is licensed exclusively under the terms in Schedule Z?',
      'This project is licensed exclusively under the Apache License, Version 2.0?',
      'Is this project licensed solely under the Apache License, Version 2.0?',
      'Example: This project is licensed solely under the Apache License, Version 2.0.',
      'The manual for this software is licensed solely under the Apache License, Version 2.0.',
      'The bundled library is licensed exclusively under the Apache License, Version 2.0.',
      'This project is not licensed exclusively under the Apache License, Version 2.0.',
      'Example: This project is licensed solely under an internal agreement.',
      'Third-party notices:\nThis project is licensed exclusively under the terms in Schedule Z.',
      'This project is licensed exclusively under the terms in Schedule Z if the proposal is approved.',
      'This project is not licensed exclusively under Apache-2.0.',
      'This project is licensed not exclusively under Apache-2.0.',
      'This project is licensed solely under AcmeTerms OR OtherTerms? See the README for details.',
      'The bundled tool is licensed solely under AcmeTerms or OtherTerms. See the README for details.',
      'This project is not licensed solely under AcmeTerms OR OtherTerms. See the README for details.',
    ])('retains the header for %s', (body) => {
      expect(rank(body)).toMatchObject({
        inputType: 'spdx-expression',
        spdxExpression: 'MIT',
        results: [{ licenseId: 'MIT', confidence: 'Exact' }],
      })
    })

    it('reports a known conflicting license even without a rankable candidate', () => {
      const response = rank('License: SSPL-1.0')
      expect(response).toMatchObject({
        inputType: 'mixed-license-text',
        spdxExpression: 'MIT',
        results: [],
      })
      expect(response.message).toContain('conflicts')
    })

    it.each(['licensed', 'licensed solely'])(
      'keeps the scope after a known %s object',
      (verb) => {
        const grant = 'This project is ' + verb + ' under the MIT License'
        const restrictive = rank(grant + ' however for non-commercial use only')
        expect(restrictive.message).toContain('restrictive license text')
        expect(restrictive.results).toEqual([])
        expect(
          rank(grant + ' and the bundled parser is only for internal use'),
        ).toMatchObject({
          inputType: 'spdx-expression',
          results: [{ licenseId: 'MIT', confidence: 'Exact' }],
        })
        const foreign = rank(
          grant.replace('the MIT License', 'Apache-2.0') +
            ' and the bundled parser is only for internal use',
        )
        expect(foreign.inputType).toBe('mixed-license-text')
        expect(foreign.results.map((r) => r.licenseId)).not.toContain('MIT')
      },
    )

    it('keeps an independent restriction on either side of a grant', () => {
      const grant = 'This project is licensed solely under Apache-2.0.'
      const restriction = 'For educational purposes only.'
      for (const body of [
        grant + '\n' + restriction,
        restriction + '\n' + grant,
        grant + '\nSee the README for details.\n' + restriction,
        restriction + '\nSee the README for details.\n' + grant,
      ]) {
        const response = rank(body)
        expect(response.inputType).toBe('mixed-license-text')
        expect(response.results).toEqual([])
        expect(response.message).toContain('restrictive license text')
      }
    })
  },
)
