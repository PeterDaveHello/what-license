import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'

const declaration = 'SPDX-License-Identifier: MIT'
const mit = licenses.find((entry) => entry.licenseId === 'MIT')!.text
const rank = (input: string) =>
  rankLicenses(input, licenses, { includeDiffs: false }).results

function expectMit(input: string) {
  expect(rank(input)[0]).toMatchObject({
    licenseId: 'MIT',
    flags: { needsManualReview: false },
  })
}

describe.each([
  ['SPDX declaration', declaration],
  ['named header', 'Licensed under the MIT License.'],
  ['MIT body', mit],
])('%s with a redistribution clause', (_name, context) => {
  const withClause = (clause: string) => context + '\n' + clause

  it.each(['forbidden', 'banned'])('checks the scope of %s', (word) => {
    const clause = 'Redistribution is ' + word
    expect(rank(withClause(clause + '.'))).toEqual([])
    expectMit(withClause('Redistribution is not ' + word + '.'))
    expectMit(withClause(clause + '?'))
    expectMit(withClause('Is redistribution ' + word + '?'))
    expectMit(withClause('Commercial use is ' + word + '?'))
    expectMit(withClause('Third-party notices:\n' + clause + '.'))
    expectMit(
      withClause('Redistribution of the bundled dependency is ' + word + '.'),
    )
    expect(rank(withClause(clause + '? ' + clause + '.'))).toEqual([])
  })

  it.each(['permit', 'allow'])('checks the scope of does not %s', (verb) => {
    const clause = 'This license does not ' + verb + ' redistribution'
    expect(rank(withClause(clause + '.'))).toEqual([])
    expect(rank(withClause(clause + ' of this software.'))).toEqual([])
    expectMit(withClause('This license does ' + verb + ' redistribution.'))
    expectMit(withClause(clause + '?'))
    expectMit(withClause('Third-party notices:\n' + clause + '.'))
    expectMit(withClause(clause + ' of the bundled dependency.'))
    expect(rank(withClause(clause + '? ' + clause + '.'))).toEqual([])
    expect(
      rank(withClause('Third-party notices:\n' + clause + ' of our project.')),
    ).toEqual([])
  })
})

describe('SPDX declaration with a project rights clause', () => {
  const response = (clause: string) =>
    rankLicenses(declaration + '\n' + clause, licenses, { includeDiffs: false })

  function expectConflict(clause: string) {
    expect(response(clause), clause).toEqual({
      inputType: 'mixed-license-text',
      spdxExpression: 'MIT',
      results: [],
      message: 'SPDX identifier conflicts with restrictive license text.',
    })
  }

  function checkScope(clause: string, controls: string[]) {
    expectConflict(clause + '.')
    expectConflict(clause + '? ' + clause + '.')
    expectConflict('Example:\n' + clause + '.\n' + clause + '.')
    const accepted = response('')
    for (const neutral of [
      'It is not true that ' + clause + '.',
      'The claim that ' + clause + ' is false.',
      clause + '?',
      'Example: "' + clause + '."',
      'Example:\n' + clause + '.',
      'Third-party notices:\n' + clause + '.',
      ...controls,
    ])
      expect(response(neutral), neutral).toEqual(accepted)
  }

  it.each([
    'Sale of this software\nis prohibited?',
    'Sublicensing of this software\nis prohibited?',
    'Sale of this software is not\nprohibited.',
    'It is not true that\nSublicensing of this software is prohibited.',
    'This license does not permit commercial use\nof the bundled dependency.',
    'We removed the following restriction:\nThis license does not permit commercial use.',
    'We removed the following restriction:\nSale of this software is prohibited.',
    'The maintainers retracted this term:\nSale of this software is prohibited.',
  ])('preserves the full MIT response across a soft wrap: %s', (wrapped) => {
    const accepted = response('')
    for (const clause of [wrapped.replace('\n', ' '), wrapped]) {
      expect(response(clause), clause).toEqual(accepted)
      expectConflict(clause + '\nRedistribution of our project is prohibited.')
    }
  })

  it.each([
    'Sale of this software\nis prohibited.',
    'Sublicensing of this software\nis prohibited.',
    'This license does not permit commercial use\nof our project.',
  ])(
    'keeps an asserted project restriction across a soft wrap: %s',
    (clause) => {
      expectConflict(clause.replace('\n', ' '))
      expectConflict(clause)
    },
  )

  it.each([
    'We did not remove the following restriction:',
    'The maintainers enforce this term:',
  ])('keeps the live restriction after %s', (prefix) => {
    expectConflict(prefix + '\nSale of this software is prohibited.')
  })

  it.each([
    ['Sale', 'sell'],
    ['Sublicensing', 'sublicense'],
  ])('treats %s like the active prohibition', (noun, verb) => {
    expectConflict('Do not ' + verb + ' this software.')
    const subject = noun + ' of this software'
    for (const predicate of ['prohibited', 'not permitted', 'not allowed']) {
      expectConflict(
        'Third-party notices:\n' +
          noun +
          ' of our project is ' +
          predicate +
          '.',
      )
      checkScope(subject + ' is ' + predicate, [
        subject + ' is permitted.',
        subject + ' is not prohibited.',
        noun + ' of the bundled dependency is ' + predicate + '.',
      ])
    }
  })

  it.each(['permit', 'allow'])(
    'checks what this license does not %s',
    (verb) => {
      const denial = 'This license does not ' + verb + ' '
      expectConflict(denial + 'redistribution.')
      expectConflict(
        'Third-party notices:\n' + denial + 'commercial use of our project.',
      )
      checkScope(denial + 'commercial use', [
        'This license does ' + verb + ' commercial use.',
        'The dependency license does not ' + verb + ' commercial use.',
        denial + 'commercial use of the bundled dependency.',
      ])
    },
  )
})

it.each([
  'Redistribution is forbidden',
  'Redistribution is banned',
  'This license does not permit redistribution',
  'This license does not allow redistribution',
])('checks a standalone source comment: %s', (clause) => {
  const source = '/* SPDX-License-Identifier: MIT */\nconst value = 1;\n// '
  expect(rank(source + clause + '.')).toEqual([])
  expectMit(source + clause + '?')
})

describe.each(['not', 'never'])('MIT grant negated by %s', (word) => {
  it.each([word + ' hereby', 'hereby ' + word, word])(
    'rejects the modified body with %s before granted',
    (modifier) => {
      const denied = mit.replace('hereby granted', modifier + ' granted')
      expect(denied).not.toBe(mit)
      expect(rank(denied)).toEqual([])
    },
  )

  it('does not attribute a third-party grant to the project', () => {
    expectMit(
      declaration +
        '\nThird-party notices:\n' +
        `Permission is ${word} hereby granted, free of charge, to any person obtaining a copy of this software.`,
    )
  })
})
