import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'
import parse5 from './fixtures/parse5-MIT.txt?raw'

const mit = licenses.find((entry) => entry.licenseId === 'MIT')!.text
const filled = mit
  .replace('<year>', '2024')
  .replace('<copyright holders>', 'Acme Inc.')
const denied = filled.replace(
  'Permission is hereby granted',
  'No permission is hereby granted',
)
const rank = (input: string) =>
  rankLicenses(input, licenses, { includeDiffs: false }).results

describe('copyright holder and grant boundaries', () => {
  it.each(['granted', 'denied', 'not denied'])(
    'checks the abbreviated parse5 grant with %s',
    (verb) => {
      const body = parse5.replace('granted, free of charge,', verb)
      expect(body).not.toBe(parse5)
      if (verb === 'denied') expect(rank(body)).toEqual([])
      else expect(rank(body)[0]?.licenseId).toBe('MIT')
    },
  )
  it.each([
    'It is not true that\n',
    'Third-party notices:\n',
    'Example:\n',
    '> ',
  ])('keeps an abbreviated MIT denial scoped to %j', (prefix) => {
    const opening =
      'Permission is hereby denied to any person obtaining a copy.'
    expect(
      rank('SPDX-License-Identifier: MIT\n' + prefix + opening)[0],
    ).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
      flags: { needsManualReview: false },
    })
  })
  describe.each(['denied', 'withheld'])('a grant using %s', (verb) => {
    const modified = filled.replace('hereby granted', 'hereby ' + verb)
    it.each(['', 'SPDX-License-Identifier: MIT\n', 'License: MIT\n'])(
      'rejects the modified grant after %j',
      (header) => expect(rank(header + modified)).toEqual([]),
    )
    it('keeps a third-party denial out of the project grant', () => {
      const excerpt = `Permission is hereby ${verb}, free of charge, to any person obtaining a copy of this software.`
      expect(
        rank(
          'SPDX-License-Identifier: MIT\nThird-party notices:\n' + excerpt,
        )[0]?.licenseId,
      ).toBe('MIT')
    })
    it('does not use an example as an operative grant', () => {
      expect(
        rank(
          `SPDX-License-Identifier: MIT\nExample: Permission is hereby ${verb}, free of charge, to any person obtaining a copy of this software.`,
        )[0]?.licenseId,
      ).toBe('MIT')
    })
    it('keeps an example label with the denial on the next line', () => {
      const opening = `Permission is hereby ${verb}, free of charge, to any person obtaining a copy of this software.`
      expect(
        rank('SPDX-License-Identifier: ISC\nExample:\n' + opening)[0]
          ?.licenseId,
      ).toBe('ISC')
      expect(
        rank(
          'SPDX-License-Identifier: MIT\nExample:\n' +
            opening +
            '\nProject license:\n' +
            opening,
        ),
      ).toEqual([])
    })
  })
  it('does not apply an example of denied permission to the project', () => {
    expect(
      rank(
        'SPDX-License-Identifier: MIT\nExample: No permission is hereby granted, free of charge, to any person obtaining a copy of this software.',
      )[0]?.licenseId,
    ).toBe('MIT')
  })
  it.each(['SPDX-License-Identifier: MIT\n', 'License: MIT\n', ''])(
    'does not treat a denied MIT grant as canonical after %j',
    (header) => {
      expect(denied).not.toBe(filled)
      expect(rank(header + denied)).toEqual([])
    },
  )
  it('preserves a holder name ending in No before a real grant', () => {
    expect(
      rank(
        'SPDX-License-Identifier: MIT\n' +
          filled.replace('Acme Inc.', 'Akira No'),
      )[0]?.licenseId,
    ).toBe('MIT')
  })
  it('does not require a punctuated company name in reflowed text', () => {
    expect(
      rank(
        'SPDX-License-Identifier: MIT\n' +
          denied.replace('Acme Inc.\n\nNo', 'Acme Foundation No'),
      ),
    ).toEqual([])
  })
  it('keeps a wrapped denial with the grant, not with the holder', () => {
    expect(
      rank(
        'SPDX-License-Identifier: MIT\n' +
          denied.replace(
            'No permission is hereby granted',
            'No\npermission is hereby\ngranted',
          ),
      ),
    ).toEqual([])
  })
  it('recognizes the denial after a multi-line holder', () => {
    expect(
      rank(
        'SPDX-License-Identifier: MIT\n' +
          denied.replace('Acme Inc.', 'Acme\nResearch Foundation'),
      ),
    ).toEqual([])
  })
  it('keeps a wrapped company suffix separate from an inline grant', () => {
    expect(
      rank(
        'SPDX-License-Identifier: MIT\n' +
          denied.replace(
            'Acme Inc.\n\nNo',
            'Acme Research\nFoundation Inc. No',
          ),
      ),
    ).toEqual([])
  })
  it.each([
    denied.replace('Inc.\n\nNo', 'Inc. No'),
    denied.replace(/\s+/g, ' '),
  ])('preserves the sentence boundary in a reflowed grant (%#)', (body) => {
    expect(rank('SPDX-License-Identifier: MIT\n' + body)).toEqual([])
  })
  it('keeps a wrapped surname out of the next paragraph', () => {
    expect(
      rank(
        'SPDX-License-Identifier: MIT\n' +
          filled.replace('Acme Inc.', 'Akira\nNo'),
      )[0]?.licenseId,
    ).toBe('MIT')
  })
  it('allows punctuation within the holder before a denied grant', () => {
    expect(
      rank(
        'SPDX-License-Identifier: MIT\n' +
          denied.replace('Acme Inc.\n\nNo', 'Yahoo! Inc. No'),
      ),
    ).toEqual([])
  })
  it('does not attribute an embedded third-party grant to the project', () => {
    expect(
      rank('SPDX-License-Identifier: MIT\nThird-party notices:\n' + denied)[0]
        ?.licenseId,
    ).toBe('MIT')
  })
  it('does not attribute a third-party grant excerpt to the project', () => {
    expect(
      rank(
        'SPDX-License-Identifier: MIT\nThird-party notices:\nCopyright (c) 2024 Example\n\nNo permission is hereby granted, free of charge, to any person obtaining a copy of this software.',
      )[0]?.licenseId,
    ).toBe('MIT')
  })
})
