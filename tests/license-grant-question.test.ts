import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'
import { deniedAnswer } from './fixtures/declaration-scope'

const mit = 'SPDX-License-Identifier: MIT'
const question = 'Is this project licensed under Apache-2.0?'
const assertion = 'This project is licensed under Apache-2.0.'

function rank(input: string) {
  return rankLicenses(input, licenses, { includeDiffs: false })
}

function expectExact(input: string, id = 'MIT') {
  const response = rank(input)
  expect(response.inputType).toBe('spdx-expression')
  expect(response.results.map((r) => [r.licenseId, r.confidence])).toEqual([
    [id, 'Exact'],
  ])
}

describe('project grant questions and declarations', () => {
  it('compares a negative reply only with the grant it answers', () => {
    const ask = 'Is this project licensed under MIT?'
    for (const input of [
      deniedAnswer,
      mit + '\n' + ask + ' No.',
      ['// ' + mit, '// ' + ask, '// No, it is not.'].join('\r\n'),
      ['/*', ' * ' + mit, ' * ' + ask, ' * No.', ' */'].join('\n'),
    ]) {
      const response = rank(input)
      expect(response.results, input).toEqual([])
      expect(response.message).toMatch(/manual review/i)
    }
    for (const line of [
      ask,
      ask + ' No?',
      ask + '\n\nNo.',
      ask + '\n* No',
      question + ' No, it is not.',
      'Third-party notices:\n' + ask + ' No.',
    ]) {
      expectExact(mit + '\n' + line)
    }
    expectExact(
      deniedAnswer +
        '\nThe MIT License does not apply to this file.\nSPDX-License-Identifier: ISC',
      'ISC',
    )
    expect(rank(ask + ' No.\n' + mit)).toEqual(rank(mit))
    expect(
      rank(mit + '\n' + question + ' No. Commercial use is prohibited.')
        .results,
    ).toEqual([])
  })

  it.each(['The MIT License', 'The above license'])(
    'retires an answer when %s is withdrawn before a fresh declaration',
    (subject) => {
      const prefix =
        deniedAnswer + '\n' + subject + ' does not apply to this file.\n\n'
      expectExact(prefix + mit)
      expect(rank(prefix + deniedAnswer).results).toEqual([])
    },
  )

  it.each([
    ' Yes.',
    '\nYes',
    '\r\nYes, it is.',
    ' YES!',
    ' Yes, it is. See LICENSE.',
  ])(
    'requires review for an affirmative answer contradicting the declaration: %j',
    (answer) => {
      for (const text of [
        mit + '\n' + question + answer,
        'SPDX-License-Identifier: ISC\nIs this project licensed under MIT?' +
          answer,
      ]) {
        const response = rank(text)
        expect(response.results).toEqual([])
        expect(response.message).toMatch(/manual review/i)
      }
    },
  )

  it('binds a short answer only to the adjacent licensing question', () => {
    for (const newline of ['\n', '\r\n']) {
      const menu = [mit, '* ' + question, '  * Yes', '  * No'].join(newline)
      expectExact(menu)
      const comment = [mit, '/* ' + question, ' * Yes.', ' */'].join(newline)
      expect(rank(comment).message).toMatch(/manual review/i)
      for (const open of ['/*', '/**']) {
        for (const prefix of ['', ' * ']) {
          const block = [
            open,
            prefix + mit,
            prefix + question,
            ' * Yes.',
            ' */',
          ]
          const response = rank(block.join(newline))
          expect(response.results).toEqual([])
          expect(response.message).toMatch(/manual review/i)
        }
      }
      expectExact(['/* ' + mit + ' */', '* ' + question, '* Yes'].join(newline))
    }
    for (const options of ['* Yes\n* No', '# Yes', '// Yes']) {
      expectExact(mit + '\n' + question + '\n' + options)
    }
    for (const shell of ['//', '#']) {
      const response = rank(
        [mit, question, 'Yes.'].map((line) => shell + ' ' + line).join('\n'),
      )
      expect(response.message).toMatch(/manual review/i)
    }
    expect(
      rank(mit + '\nProject terms:\n' + question + ' Yes.').message,
    ).toMatch(/manual review/i)
    expectExact(mit + '\nIs this project licensed under MIT? Yes.')
    const metadata = 'SPDX-FileCopyrightText: 2024 Acme'
    for (const lines of [
      [metadata, mit],
      [mit, metadata],
    ]) {
      expect(rank([...lines, question + ' Yes.'].join('\n')).results).toEqual(
        [],
      )
    }
    expect(
      rank(
        'Licensed under the MIT License.\nIs this project licensed under MIT? Yes.',
      ).results[0]?.licenseId,
    ).toBe('MIT')
    for (const answer of [' No.', ' Yes?', ' Is it stable? Yes.', '\n\nYes.']) {
      expectExact(mit + '\n' + question + answer)
    }
    const answer = '// ' + question + '\n// Yes.'
    expect(rank('// ' + mit + '\n' + answer).results).toEqual([])
    expect(
      rank(
        mit +
          '\nIs this project licensed under MIT? Yes. Commercial use is prohibited.',
      ).results,
    ).toEqual([])
    expectExact(mit + '\nThird-party notices:\n' + question + ' Yes.')
  })

  it('reconciles a reply with the surviving declaration after exclusions', () => {
    const prefix =
      [
        mit,
        'The Custom License does not apply to this file.',
        'The MIT License does not apply to this file.',
        'SPDX-License-Identifier: ISC',
      ].join('\n') + '\n'
    expectExact(prefix + question, 'ISC')
    for (const newline of ['\n', '\r\n']) {
      const grouped = (
        prefix +
        question +
        '\nThe ISC License does not apply to this file.'
      ).replaceAll('\n', newline)
      expect(rank(grouped).results).toEqual([])
      expectExact(grouped + newline + mit)
    }
    expectExact(prefix + 'Third-party notices:\n' + question + ' Yes.', 'ISC')
    for (const reply of [' Yes.', ' Yes it is.']) {
      const result = rank(prefix + question + reply)
      expect(result.results).toEqual([])
      expect(result.message).toMatch(/manual review/i)
    }
  })

  it('keeps independent full text that corroborates a short answer', () => {
    const body = licenses.find((entry) => entry.licenseId === 'MIT')!.text
    const ask = 'Is this project licensed under MIT? Yes.'
    expect(rank(ask + '\n' + body)).toEqual(rank(body))
    expect(
      rank(ask + '\r\n' + body.replaceAll('\n', '\r\n')).results[0],
    ).toMatchObject({ licenseId: 'MIT', confidence: 'Exact' })
    expect(rank(question + ' Yes.\n' + body).results).toEqual([])
    const filled = body
      .replace('<year>', '2024')
      .replace('<copyright holders>', 'Acme Inc.')
    expect(rank(ask + '\n' + filled)).toEqual(rank(filled))
  })

  it('only treats an answer outside an attribution as independent evidence', () => {
    const field = 'SPDX-FileCopyrightText: 2024 Example Authors.'
    const ask = 'Is this project licensed under MIT? Yes.'
    const prefix = 'SPDX-License-Identifier: ISC\n' + field
    expectExact(prefix + ' ' + ask, 'ISC')
    expect(rank(prefix + '\n' + ask).message).toMatch(/manual review/i)
  })

  it('checks an affirmative reply against the surviving grant', () => {
    const input = [
      mit,
      'Is this project licensed under MIT? Yes.',
      'The MIT License does not apply to this file.',
      'SPDX-License-Identifier: ISC',
    ].join('\n')
    expect(rank(input)).toMatchObject({
      results: [],
      message: expect.stringMatching(/manual review/i),
    })
  })

  it.each(['Copyright (c) 2024 Acme', 'SPDX-FileCopyrightText: 2024 Acme'])(
    'does not let attribution hide an answered question before a grant: %s',
    (notice) => {
      const input = [notice, question + ' Yes.', mit].join('\n')
      expect(rank(input).message).toMatch(/manual review/i)
      expect(rank(input).results).toEqual([])
    },
  )

  it.each([
    ['canonical body', licenses.find((r) => r.licenseId === 'MIT')!.text],
    ['named exclusion', 'The MIT License does not apply to this file.'],
    ['independent restriction', 'Commercial use is prohibited.'],
    ['explicit next grant', 'This project is licensed under ISC.'],
  ])('ranks the %s exactly as if the question were absent', (_, tail) => {
    const control = rank(mit + '\n' + tail)
    for (const gap of ['\n', ' ']) {
      expect(rank(mit + '\n' + question + gap + tail)).toEqual(control)
    }
  })

  it('preserves an exclusion in the rest of the same block comment', () => {
    const tail = '\n * The MIT License does not apply to this file.\n */'
    const control = rank(mit + '\n/*' + tail)
    expect(control.results).toEqual([])
    expect(rank(mit + '\n/* ' + question + tail)).toEqual(control)
  })

  it.each([
    [question, assertion],
    ['This project is licensed under Apache-2.0?', assertion],
    [
      'Are these files released under Apache-2.0？',
      'These files are released under Apache-2.0.',
    ],
    [
      'Is this project licensed under the Apache License, Version 2.0?',
      'This project is licensed under the Apache License, Version 2.0.',
    ],
    [
      '// Is this project licensed under\r\n// Apache-2.0?',
      '// This project is licensed under\r\n// Apache-2.0.',
    ],
    [`/* ${question} */`, `/* ${assertion} */`],
  ])('distinguishes a question from its assertion: %s', (ask, declare) => {
    expect(rank(ask).results).toEqual([])
    expectExact(mit + '\n' + ask)
    for (const prefix of ['', mit + '\n']) {
      expect(rank(prefix + declare).results.map((r) => r.licenseId)).toEqual([
        'Apache-2.0',
      ])
    }
  })

  it('distinguishes a MIT question and declaration under independent ISC', () => {
    const isc = 'SPDX-License-Identifier: ISC\n'
    const ask = 'Is this project licensed under MIT?'
    expect(rank(ask).results).toEqual([])
    expectExact(isc + ask, 'ISC')
    expectExact(ask + '\n' + isc, 'ISC')
    expect(
      rank(isc + 'This project is licensed under MIT.').results.map(
        (r) => r.licenseId,
      ),
    ).toEqual(['MIT'])
  })

  it.each([' ', '\n', '\r\n\r\n'])(
    'preserves adjacent declarations (%#)',
    (gap) => {
      for (const prefix of ['', mit + '\n']) {
        for (const text of [
          question + gap + assertion,
          assertion + gap + question,
        ])
          expect(rank(prefix + text).results.map((r) => r.licenseId)).toEqual([
            'Apache-2.0',
          ])
        const isc = 'This project is licensed under ISC.'
        expect(
          rank(prefix + question + gap + isc).results.map((r) => r.licenseId),
        ).toEqual(['ISC'])
      }
    },
  )

  it('preserves a subsequent compound alternate declaration', () => {
    const body =
      'Is this project licensed under Apache-2.0 OR ISC? ' +
      'This project is licensed under BSD-3-Clause OR Zlib.'
    expect(rank(mit + '\n' + body).results.map((r) => r.licenseId)).toEqual([
      'BSD-3-Clause',
      'Zlib',
    ])
  })

  it.each([
    question + ' Commercial use is prohibited.',
    'Commercial use is prohibited. ' + question,
    question +
      '\nThis project is licensed under ISC. Commercial use is prohibited.',
  ])('preserves an independent project restriction: %s', (body) => {
    const response = rank(mit + '\n' + body)
    expect(response.inputType).toBe('mixed-license-text')
    expect(response.results).toEqual([])
  })

  it('keeps third-party assertions and restrictions out of project scope', () => {
    expectExact(
      mit + '\n' + question + ' The bundled library is licensed under ISC.',
    )
    expectExact(
      mit + '\n' + question + ' A dependency prohibits commercial use.',
    )
  })
})
