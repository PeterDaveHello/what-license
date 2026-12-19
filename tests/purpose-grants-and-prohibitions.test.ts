import { describe, expect, it } from 'vitest'
import { stripCommentShell } from '../src/core/normalize'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'

const mit = licenses.find((entry) => entry.licenseId === 'MIT')!
const grant = 'Permission is hereby granted for educational use'
const ban = 'You are forbidden to redistribute this software'

describe.each([
  ['SPDX declaration', 'SPDX-License-Identifier: MIT'],
  ['license label', 'License: MIT'],
  ['license header', 'Licensed under the MIT License.'],
  ['license body', mit.text],
])('%s with a qualified grant or prohibition', (_name, context) => {
  function rank(tail: string) {
    return rankLicenses(context + '\n' + tail, licenses, {
      includeDiffs: false,
    }).results
  }

  it.each([
    grant + ' only.',
    'Permission is granted only for research use.',
    'Permission is granted for internal distribution only.',
    ban + '.',
    grant + ' only? ' + ban + '.',
    ban + '? ' + grant + ' only.',
    grant + ' only. ' + ban + '?',
    grant + '. ' + ban + '.',
    'Third-party notices:\n' + ban + '.\nMain project:\n' + grant + ' only.',
  ])('rejects MIT for a project restriction: %s', (tail) => {
    expect(rank(tail)).toHaveLength(0)
  })

  it.each([
    grant + '.',
    'Permission is granted for research use.',
    'Permission is granted for internal distribution.',
    'Permission is granted not only for educational use.',
    grant + ' only?',
    ban + '?',
    'It is not true that permission is hereby granted for educational use only.',
    'You are not forbidden to redistribute this software.',
    'Third-party notices:\n' + grant + ' only.',
    'Third-party notices:\n' + ban + '.',
    grant + ' only? ' + ban + '?',
  ])('preserves MIT without a project restriction: %s', (tail) => {
    expect(rank(tail)[0]).toMatchObject({
      licenseId: 'MIT',
      flags: { needsManualReview: false },
    })
  })

  describe.each(['You are not permitted to', 'You are forbidden to'])(
    '%s',
    (predicate) => {
      it.each([
        'redistribute this software',
        'modify our project',
        'sublicense the software',
        'reverse engineer main project source code',
        'modify this software\nCopyright (c) 2026 Example Authors',
        'modify this software\nMIT',
      ])('rejects a prohibition on the project: %s', (action) => {
        expect(rank(`${predicate} ${action}.`)).toHaveLength(0)
      })

      it('keeps an explicit project object in third-party notices', () => {
        expect(
          rank(`Third-party notices:\n${predicate} modify our software.`),
        ).toHaveLength(0)
      })

      it.each([
        `${predicate} rename this software.`,
        `${predicate} redistribute this software manual.`,
        `${predicate} redistribute the bundled dependency.`,
        `If ${predicate.toLowerCase()} modify this software, contact the author.`,
        `${predicate} redistribute this software?`,
        `It is not true that ${predicate.toLowerCase()} redistribute this software.`,
        `Third-party notices:\n${predicate} redistribute this software.`,
      ])('preserves MIT: %s', (tail) => {
        expect(rank(tail)[0]).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
      })
    },
  )
})

describe('SPDX with a trailing grant comment', () => {
  it.each(['You are not permitted to', 'You are forbidden to'])(
    'retains the rights object but not an implementation object after %s',
    (predicate) => {
      const prefix = '/* SPDX-License-Identifier: MIT */\nconst value = 1; // '
      const action = predicate + ' redistribute this software'
      expect(stripCommentShell(prefix + action + '.')).toContain(action)
      expect(stripCommentShell(prefix + action + ' cache.')).not.toContain(
        action,
      )
    },
  )

  function rank(comment: string) {
    return rankLicenses(
      `/* SPDX-License-Identifier: MIT */\nconst value = 1; /* ${comment} */`,
      licenses,
      { includeDiffs: false },
    ).results
  }

  it.each([
    grant + ' only.',
    ban + '.',
    'You are not permitted to redistribute this software.',
  ])('retains restrictive evidence: %s', (tail) => {
    expect(rank(tail)).toHaveLength(0)
  })

  it.each([
    grant + '.',
    grant + ' only?',
    ban + '?',
    'You are forbidden to modify this software cache.',
    'You are not permitted to modify this software cache.',
  ])('preserves exact MIT: %s', (tail) => {
    expect(rank(tail)[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
      flags: { needsManualReview: false },
    })
  })
})
