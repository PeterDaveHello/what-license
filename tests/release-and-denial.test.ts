import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'

const header = 'SPDX-License-Identifier: MIT'
const rank = (body: string) =>
  rankLicenses(header + '\n' + body, licenses, { includeDiffs: false })
const exactMit = {
  inputType: 'spdx-expression',
  results: [{ licenseId: 'MIT', confidence: 'Exact' }],
}

describe('affirmative license declarations after an SPDX header', () => {
  it.each(['licensed', 'released'])(
    'preserves the license object in a "%s under" assertion',
    (verb) => {
      const grant = 'This project is ' + verb + ' under the '
      for (const title of ['OFL-1.1', 'OFL-1.1 License']) {
        const response = rank(grant + title + '.')
        expect(response).toMatchObject({
          inputType: 'mixed-license-text',
          spdxExpression: 'MIT',
          results: [],
        })
        expect(response.message).toContain('conflicts')
      }
      for (const title of [
        'Apache-2.0',
        'Apache-2.0 License',
        'Apache License, Version 2.0',
      ]) {
        expect(
          rank(grant + title + '.').results.map((r) => r.licenseId),
        ).toEqual(['Apache-2.0'])
      }
      expect(rank(grant + 'MIT License.')).toMatchObject(exactMit)
    },
  )

  it.each([
    'This project is not released under the OFL-1.1 License.',
    'This project is released under the OFL-1.1 License?',
    'The bundled library is released under the OFL-1.1 License.',
    'Third-party notices:\nThis project is released under the OFL-1.1 License.',
    'This project is released under the Apache-2.0 License?',
    'This project is released under Apache-2.0?',
    'This project is released under the Apache License, Version 2.0?',
    'The bundled dependency is released under the Apache License, Version 2.0.',
  ])('does not assert a project license for %s', (body) => {
    expect(rank(body)).toMatchObject(exactMit)
  })

  it('retains a project assertion before a question', () => {
    const body =
      'This project is released under the Apache-2.0 License. Is that correct?'
    expect(rank(body).results.map((entry) => entry.licenseId)).toEqual([
      'Apache-2.0',
    ])
  })

  it.each([
    'Released under OFL-1.1.',
    'Released under OFL-1.1. See the manual.',
    'This project is released under the terms of the SSPL-1.0.',
    'This project is released under OFL-1.1. See the manual.',
    'This project is under the terms and conditions of OFL-1.1.',
  ])('keeps the unsupported declaration in scope: %s', (body) => {
    const result = rank(body)
    expect(result.inputType).toBe('mixed-license-text')
    expect(result.results).toEqual([])
    expect(result.message).toContain('conflicts')
  })

  it.each([
    'licensed under',
    'released under',
    'distributed under',
    'provided under',
    'offered under',
    'covered under',
    'governed by',
    'under',
    'subject to the terms of',
  ])('resolves known objects of "is %s"', (predicate) => {
    const grant = 'This project is ' + predicate + ' '
    expect(rank(grant + 'MIT.')).toMatchObject(exactMit)
    expect(rank(grant + 'OFL-1.1.')).toMatchObject({
      inputType: 'mixed-license-text',
      spdxExpression: 'MIT',
      results: [],
    })
    expect(rank(grant + 'Apache-2.0.').results.map((r) => r.licenseId)).toEqual(
      ['Apache-2.0'],
    )
  })

  it.each([
    'This project is not released under OFL-1.1.',
    'This project is released under OFL-1.1?',
    'Released under OFL-1.1? See the manual.',
    'The bundled library is released under OFL-1.1.',
    'Third-party notices:\nThis project is released under OFL-1.1.',
    'This project is under active development.',
  ])('preserves the header for %s', (body) => {
    expect(rank(body)).toMatchObject(exactMit)
  })
})

describe.each(['No rights are granted to', 'Permission is denied to'])(
  'project action lists after "%s"',
  (intro) => {
    const actions = intro + ' use, copy, or distribute '
    const clause = actions + 'this software'

    it.each(['or', 'and/or'])(
      'keeps the scope of a list joined by %s',
      (join) => {
        for (const comma of ['', ',']) {
          const list =
            intro + ' use, copy' + comma + ' ' + join + ' distribute '
          const project = list + 'this software'
          expect(rank(project + '.').results).toEqual([])
          expect(rank(project + '?')).toMatchObject(exactMit)
          expect(rank('It is not true that ' + project + '.')).toMatchObject(
            exactMit,
          )
          expect(rank('Third-party notices:\n' + project + '.')).toMatchObject(
            exactMit,
          )
          expect(rank(list + 'the bundled dependency.')).toMatchObject(exactMit)
          expect(rank(project + "'s name.")).toMatchObject(exactMit)
        }
      },
    )

    it.each([
      clause + '.',
      intro + ' reproduce, sell and sublicense this software.',
      clause + '? ' + clause + '.',
      clause + '. ' + clause + '?',
    ])('rejects an independent assertion: %s', (body) => {
      expect(rank(body).results).toEqual([])
    })

    it.each([
      clause + '?',
      'It is not true that ' + clause + '.',
      'Third-party notices:\n' + clause + '.',
      actions + 'the bundled component.',
      clause + "'s name.",
      'See the manual. ' + clause + '?',
    ])('preserves the header for %s', (body) => {
      expect(rank(body)).toMatchObject(exactMit)
    })
  },
)
