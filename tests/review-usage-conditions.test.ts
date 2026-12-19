import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'

const royalty =
  'Redistribution of this software is subject to a per-copy royalty.'
const bareRoyalty = 'Redistribution is subject to a per-copy royalty.'
const pricedRoyalty =
  'Redistribution of this software requires a per-copy royalty of $5.'
const pricedFee = pricedRoyalty.replace('royalty', 'fee')
const payableRoyalty =
  'Redistribution is subject to a per-copy royalty payable to Acme.'
const saleRoyalty = 'You must pay a royalty for each copy sold.'
const saleFee = 'You must pay a fee for each copy sold.'
const pricedSaleRoyalty =
  'You shall pay a royalty of $5 for every copy sold payable to the copyright holder.'
const licensePurchase = 'You must purchase a license to use this software.'
const licenseBuy = 'You must buy a license to use this software.'
const duration = 'This software may be used only for 30 days.'
const spdx = 'SPDX-License-Identifier: MIT'
const mitBody = licenses.find((license) => license.licenseId === 'MIT')!.text

function rank(header: string, tail: string) {
  return rankLicenses(header + '\n\n' + tail, licenses, { includeDiffs: false })
}

describe('project royalty and duration conditions', () => {
  it.each(['fee', 'royalty'])(
    'keeps a coordinated mandatory %s after optional support',
    (charge) => {
      const first = 'You must pay a fee for each copy sold'
      const support = 'for optional support'
      const due = 'and a ' + charge + ' for each copy'
      for (const nl of [' ', '\n', '\r\n']) {
        const text = [first, support, due].join(nl)
        expect(rank(spdx, text + '.').results).toEqual([])
        for (const qualifier of [support, support + ' only']) {
          const sentence = first + ' ' + qualifier + ' ' + due
          for (const variant of [
            [first, qualifier, due].join(nl),
            [first, qualifier.replaceAll(' ', nl), due].join(nl),
            sentence.replaceAll(' ', nl),
          ]) {
            expect(rank(spdx, variant + '.').results, variant).toEqual([])
            expect(
              rank(spdx, variant + '?').results[0]?.licenseId,
              variant,
            ).toBe('MIT')
          }
        }
        for (const neutral of [
          text + '?',
          text + ' for optional support.',
          [first, support, 'and maintenance.'].join(nl),
        ]) {
          expect(rank(spdx, neutral).results[0]?.licenseId, neutral).toBe('MIT')
        }
      }
    },
  )

  const permission =
    'Commercial use is allowed only with prior written permission'

  it('checks a separate payment duty after qualified support', () => {
    for (const nl of ['\n', '\r\n']) {
      const support = saleFee.slice(0, -1) + nl + 'for optional support'
      const charge = 'Users must pay a fee for each copy sold'
      for (const prefix of ['', support + nl]) {
        expect(rank(spdx, prefix + charge + '.').results).toEqual([])
        for (const suffix of ['?', ' for optional support.']) {
          expect(
            rank(spdx, prefix + charge + suffix).results[0]?.licenseId,
          ).toBe('MIT')
        }
      }
    }
    expect(
      rank(spdx, 'Users of a dependency must pay a fee for each copy sold.')
        .results[0]?.licenseId,
    ).toBe('MIT')
  })

  it.each([' ', '\n', '\r\n'])('retains the second duty across %j', (gap) => {
    const notices = [permission, 'notices'].join(gap)
    const support = [saleFee.slice(0, -1), 'for optional support'].join(gap)
    for (const [prefix, duty] of [
      [notices, 'only for research purposes'],
      [notices, 'a fee for each copy sold is required'],
      [support, 'users must pay a royalty for each copy'],
    ]) {
      const text = prefix + gap + 'and ' + duty
      expect(rank(spdx, text + '.').results, text).toEqual([])
      expect(rank(spdx, text + '?').results[0]?.licenseId, text).toBe('MIT')
    }
    const users = 'Users must pay a royalty for each copy'
    expect(rank(spdx, support + '.' + gap + users + '.').results).toEqual([])
    expect(
      rank(spdx, users + ' for optional support.').results[0]?.licenseId,
    ).toBe('MIT')
  })

  it('does not grant an exemption to a prefix of a longer condition', () => {
    const first = saleFee.slice(0, -1) + '\nfor optional support\n'
    for (const tail of [
      'and commercial use is allowed only with permission.',
      'and this software is only for research purposes.',
      'and you must pay a fee for each copy sold.',
    ])
      expect(rank(spdx, first + tail).results, tail).toEqual([])
    for (const tail of [
      'No fees apply otherwise.',
      'Documentation is available.',
      'and maintenance.',
    ]) {
      expect(rank(spdx, first + tail).results[0]?.licenseId, tail).toBe('MIT')
    }
  })

  it.each(['buy', 'purchase'])(
    'retains a separate obligation to %s a license',
    (verb) => {
      const purchase = 'and ' + verb + ' a license to use this software'
      for (const nl of [' ', '\n', '\r\n']) {
        const text = [
          saleFee.slice(0, -1),
          'for optional support',
          purchase,
        ].join(nl)
        expect(rank(spdx, text + '.').results).toEqual([])
        expect(rank(spdx, text + '?').results[0]?.licenseId).toBe('MIT')
        expect(
          rank(spdx, text.replace(purchase, 'and maintenance.')).results[0]
            ?.licenseId,
        ).toBe('MIT')
      }
    },
  )

  it.each(['plus a royalty', 'as well as a fee', 'and pay royalties'])(
    'does not finalize an exemption before another charge (%s)',
    (charge) => {
      for (const nl of [' ', '\n', '\r\n']) {
        const input = [
          saleFee.slice(0, -1),
          'for optional support',
          charge + ' for each copy.',
        ].join(nl)
        expect(rank(spdx, input).results).toEqual([])
      }
    },
  )

  it.each(['pay a royalty', 'royalties', 'pay fees', 'a per-copy fee'])(
    'does not detach a coordinated payment object: %s',
    (object) => {
      const second = object.includes('per-copy')
        ? object
        : object + ' for each copy sold'
      const sentence =
        saleFee.slice(0, -1) + ' for optional support and ' + second
      for (const text of [
        sentence,
        sentence.replace(
          ' for optional support and ',
          '\nfor optional support\nand ',
        ),
        sentence.replaceAll(' ', '\n'),
      ]) {
        expect(rank(spdx, text + '.').results, text).toEqual([])
        expect(rank(spdx, text + '?').results[0]?.licenseId, text).toBe('MIT')
        expect(
          rank(spdx, text + ' for optional support.').results[0]?.licenseId,
          text,
        ).toBe('MIT')
      }
    },
  )

  it.each(['support team', 'copyright holder'])(
    'keeps a wrapped notice distinct from permission from the %s',
    (grantor) => {
      for (const newline of ['\n', '\r\n']) {
        const from = ('from the ' + grantor).replaceAll(' ', newline)
        const prose = newline + 'Help is available.'
        const notice = [permission, 'notices', from].join(newline)
        expect(rank(spdx, notice + prose).results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
        })
        const restriction = permission + ' from the ' + grantor
        expect(rank(spdx, restriction + prose).results).toHaveLength(0)
      }
    },
  )

  it.each([
    saleFee.slice(0, -1) + ' for optional support.',
    saleRoyalty.slice(0, -1) + ' for optional support only.',
    permission + ' notice.',
    permission + ' notices.',
    'Commercial use is allowed only with permission notices from the support team.',
    'Commercial use is allowed only with permission from the support team notices.',
    permission + ' notice from the copyright holder.',
    permission + ' from the copyright holders notices.',
    'Redistribution is permitted only with written approval notices from the copyright holder.',
    'Redistribution is permitted only with written approval from the copyright holder notices.',
  ])('keeps the whole qualifier at every soft break: %s', (plain) => {
    for (const newline of ['\n', '\r\n']) {
      const variants = [plain, plain.replaceAll(' ', newline)]
      for (const space of plain.matchAll(/ /g)) {
        variants.push(
          plain.slice(0, space.index) + newline + plain.slice(space.index + 1),
        )
      }
      const duty = licensePurchase.replace('this ', 'this' + newline)
      for (const text of variants) {
        expect(rank(spdx, text).results[0], text).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
        })
        for (const adjacent of [
          text.slice(0, -1) + newline + duty,
          duty.slice(0, -1) + newline + text,
        ]) {
          expect(rank(spdx, adjacent).results, adjacent).toHaveLength(0)
        }
      }
    }
  })

  it.each([
    [
      saleFee.slice(0, -1),
      'for optional support',
      'For optional support, contact us.',
    ],
    [permission, 'notices', 'Notices are available separately.'],
  ])('keeps soft-wrapped scope and boundaries: %s', (term, tail, prose) => {
    for (const newline of ['\n', '\r\n']) {
      const results = (text: string) =>
        rankLicenses(spdx + newline + text, licenses, {
          includeDiffs: false,
        }).results
      const wrapped = term + newline + tail
      const scoped = 'Third-party notices:' + newline + term + '.'
      const duty = licensePurchase.replace('this ', 'this' + newline)
      const quoted = '"' + wrapped + '."'
      const comment = '// ' + term + newline + '// ' + tail + '.'
      for (const text of [
        term + ' ' + tail + '.',
        wrapped + '.',
        wrapped + '?',
        term + newline + tail.replaceAll(' ', newline) + '.',
        'Documentation' + newline + wrapped + '.',
        wrapped + newline + 'Documentation is available.',
        wrapped + newline + permission + newline + 'notices.',
        permission + newline + 'notices' + newline + wrapped + '.',
        quoted,
        comment,
        scoped,
      ]) {
        expect(results(text)[0], text).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
        })
      }
      for (const text of [
        term + '.',
        term + '.' + newline + tail + '.',
        term + '!' + newline + tail + '.',
        term + ';' + newline + tail + '.',
        term + newline + newline + tail + '.',
        term + newline + prose,
        wrapped + newline + licensePurchase,
        wrapped + newline + duty,
        duty.slice(0, -1) + newline + quoted,
        duty.slice(0, -1) + newline + comment,
        [scoped, 'Project terms:', term + '.'].join(newline),
      ]) {
        expect(results(text), text).toHaveLength(0)
      }
    }
  })

  it.each([
    ['You must pay a fee for each copy', 'sold.'],
    ['You must buy a license to use this', 'software.'],
    ['Commercial use is allowed only with prior written', 'permission.'],
    ['This software is for research purposes', 'only.'],
  ])(
    'keeps the license label separate from the wrapped clause: %s %s',
    (first, last) => {
      for (const newline of ['\n', '\r\n']) {
        const duty = first + newline + last
        const question = duty.slice(0, -1) + '?'
        const source = `const first = "${first}";${newline}const last = "${last}";`
        const labeledResults = (tail: string) =>
          rankLicenses('License: MIT' + newline + tail, licenses, {
            includeDiffs: false,
          }).results
        for (const tail of [duty, question + newline + duty]) {
          expect(labeledResults(tail), tail).toHaveLength(0)
        }
        for (const tail of [question, source]) {
          expect(labeledResults(tail)[0], tail).toMatchObject({
            licenseId: 'MIT',
            confidence: 'Likely',
          })
        }
      }
    },
  )

  it.each([
    [saleFee, saleFee.replace('copy sold', 'copy\nsold')],
    [saleRoyalty, saleRoyalty.replace('copy sold', 'copy\nsold')],
    [licenseBuy, licenseBuy.replace('this software', 'this\nsoftware')],
    [
      licensePurchase,
      licensePurchase.replace('this software', 'this\nsoftware'),
    ],
  ])(
    'preserves the scope and polarity of soft-wrapped duties: %s',
    (plain, wrapped) => {
      const named = 'Licensed under the MIT License.'
      for (const header of [spdx, named]) {
        for (const duty of [plain, wrapped, wrapped.replace('\n', '\r\n')]) {
          const question = duty.slice(0, -1) + '?'
          for (const tail of [
            duty,
            question + ' ' + duty,
            question + '\n' + duty,
            '"' + duty + '" ' + duty,
          ]) {
            expect(rank(header, tail).results, tail).toHaveLength(0)
          }
          for (const tail of [
            question,
            question.slice(0, -1) + ' ?',
            'Third-party notices:\n' + duty,
            'It is not true that ' + duty.toLowerCase(),
            duty.slice(0, -1) + ' for optional support.',
            '"' + duty + '"',
          ]) {
            expect(rank(header, tail).results[0], tail).toMatchObject({
              licenseId: 'MIT',
              confidence: header === spdx ? 'Exact' : 'Likely',
            })
          }
        }
      }
      // "For each copy" already imposes payment without "sold". Split
      // before "copy" to test that an incomplete duty cannot span paragraphs.
      const incomplete = wrapped.replace('each copy\nsold', 'each\ncopy sold')
      for (const boundary of ['.\n', ';\n', '\n\n']) {
        if (incomplete !== wrapped) {
          expect(rank(spdx, wrapped.replace('\n', boundary)).results).toEqual(
            [],
          )
        }
        expect(
          rank(spdx, incomplete.replace('\n', boundary)).results[0],
        ).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
        })
      }
    },
  )

  it.each(['fee', 'royalty'])('checks who owes the per-copy %s', (charge) => {
    const predicate = `requires a per-copy ${charge} of $5.`
    const support = 'Optional support for redistribution ' + predicate
    const mandatory = 'Redistribution ' + predicate
    for (const header of [
      spdx,
      'License: MIT',
      'Licensed under the MIT License.',
      mitBody,
    ]) {
      expect(rank(header, support).results[0], header).toMatchObject({
        licenseId: 'MIT',
        confidence: header === spdx ? 'Exact' : 'Likely',
      })
      for (const body of [
        mandatory,
        support + ' ' + mandatory,
        support + '\n' + mandatory,
      ]) {
        expect(rank(header, body).results, header).toHaveLength(0)
      }
      if (header === 'Licensed under the MIT License.' || header === mitBody) {
        for (const body of [
          'Under this license, redistribution of this software ' + predicate,
          support.slice(0, -1) + ', but redistribution ' + predicate,
        ]) {
          expect(rank(header, body).results, header).toHaveLength(0)
        }
      }
    }
  })

  it.each([
    royalty,
    bareRoyalty,
    'Redistribution requires a per-copy royalty.',
    pricedRoyalty,
    pricedFee,
    payableRoyalty,
    saleRoyalty,
    saleFee,
    pricedSaleRoyalty,
    'You must pay a fee of $5 for every copy sold.',
    'You must pay a per-copy royalty of USD 5 payable to Acme Labs.',
    'Redistribution requires a royalty of $5 for every copy sold.',
    'Redistribution requires a fee of $5 for every copy sold.',
    licensePurchase,
    licenseBuy,
    'You shall purchase a licence to distribute this project.',
    'Redistribution requires a per-copy royalty of $2.50 to the copyright holder.',
    'Redistribution requires a per-copy royalty of USD 5 payable to Acme Labs.',
    'Redistribution requires a per-copy royalty of 5 EUR.',
    duration,
  ])('rejects the independent restriction: %s', (tail) => {
    for (const header of [spdx, 'License: MIT', mitBody]) {
      const response = rank(header, tail)
      expect(response.results, header).toHaveLength(0)
      if (header === spdx)
        expect(response.message).toContain('restrictive license text')
    }
  })

  it.each([
    'Optional support costs a per-copy fee.\n' + pricedFee,
    'Optional support costs a per-copy fee.\n' + duration,
    'Optional support is available for 30 days.\n' + royalty,
    'Optional support is available.\n' + saleRoyalty,
    'Optional support is available.\n' + pricedSaleRoyalty,
    'Optional support is available.\n' + licensePurchase,
  ])('does not let optional support mask a licensing duty: %s', (tail) => {
    expect(rank(spdx, tail).results).toHaveLength(0)
  })

  it.each([
    pricedFee,
    pricedRoyalty,
    payableRoyalty,
    saleRoyalty,
    licensePurchase,
  ])('keeps a license label before a payment question: %s', (condition) => {
    expect(
      rank('License: MIT', condition.slice(0, -1) + '?').results[0],
    ).toMatchObject({ licenseId: 'MIT' })
  })

  it.each([
    pricedFee,
    pricedRoyalty,
    saleFee,
    saleRoyalty,
    licenseBuy,
    licensePurchase,
  ])(
    'keeps quoted payment terms separate from binding terms: %s',
    (condition) => {
      for (const header of [
        spdx,
        'License: MIT',
        'Licensed under the MIT License.',
        mitBody,
      ]) {
        const quoted = '"' + condition + '"'
        expect(rank(header, quoted).results[0], header).toMatchObject({
          licenseId: 'MIT',
          flags: { needsManualReview: false },
        })
        expect(
          rank(header, quoted + ' ' + condition).results,
          header,
        ).toHaveLength(0)
      }
    },
  )

  for (const condition of [
    bareRoyalty,
    royalty,
    pricedRoyalty,
    payableRoyalty,
    saleRoyalty,
    pricedSaleRoyalty,
    licensePurchase,
    duration,
  ]) {
    const question = condition.slice(0, -1) + '?'
    it.each([question, 'The manual asks:\n' + question])(
      'does not treat a question as a licensing duty: %s',
      (tail) => {
        expect(rank(spdx, tail).results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
        })
      },
    )

    it.each([
      question + '\n' + condition,
      condition + '\n' + question,
      question + ' ' + condition,
      condition.slice(0, -1) + '; ' + question,
      'This project is proprietary, but ' + question,
    ])('still recognizes the independent assertion: %s', (tail) => {
      expect(rank(spdx, tail).results).toHaveLength(0)
    })
  }

  it.each([
    'You must obtain a license to use this software.',
    'You must acquire a license to use this software.',
    'Must you purchase a license to use this software?',
    'It is not true that you must purchase a license to use this software.',
    'You may purchase a license to use this software.',
    'You are not required to purchase a license to use this software.',
    'You must purchase a license to use the bundled dependency.',
    'You must purchase a license to use priority support for this software.',
    'You must purchase a license.',
    'Previously, you must purchase a license to use this software.',
    'Third-party notices:\n' + licensePurchase,
    'You must buy a license to use priority support for this software.',
    'You must buy a license to use the bundled dependency.',
    'It is not true that you must buy a license to use this software.',
    'You may buy a license to use this software.',
    'Third-party notices:\n' + licenseBuy,
    'You need not pay a royalty for each copy sold.',
    'You may pay a royalty of $5 for every copy sold.',
    'You must pay a fee for each copy sold for optional support.',
    'You must pay a fee for each copy sold of the bundled dependency.',
    'You need not pay a fee for each copy sold.',
    'Third-party notices:\n' + saleFee,
    'You must pay a royalty of $5 to the copyright holder.',
    'You must pay a per-copy royalty of USD 5 for optional support only.',
    'You must pay a royalty of $5 for every copy sold to obtain optional support.',
    'Third-party notices:\n' + pricedSaleRoyalty,
    'Must you pay a royalty for each copy sold?',
    'It is not true that you must pay a royalty for each copy sold.',
    'You may pay a royalty for each copy sold.',
    'You must pay a royalty for each copy sold of the bundled dependency.',
    'You must pay a royalty for each copy sold for optional support.',
    'Previously, you must pay a royalty for each copy sold.',
    'Third-party notices:\n' + saleRoyalty,
    'Optional support is subject to a per-copy royalty.',
    'Redistribution requires a per-copy fee of $5 for optional support only.',
    'Redistribution of the bundled dependency requires a per-copy fee.',
    'Redistribution of this software does not require a per-copy fee.',
    'Redistribution requires a per-copy royalty of $5 for optional support only.',
    'Redistribution requires a per-copy royalty payable to Acme for optional support.',
    'Redistribution requires a per-copy royalty to obtain optional support.',
    'Redistribution does not require a per-copy royalty of $5.',
    'Does redistribution of this software require a per-copy royalty of USD 5?',
    'Redistribution of the bundled dependency requires a per-copy royalty payable to the author.',
    'Third-party notices:\n' + pricedRoyalty,
    'Optional support for this software is available only for 30 days.',
    'Redistribution of the bundled dependency is subject to a per-copy royalty.',
    'The bundled dependency may be used only for 30 days.',
    'Redistribution of this software was subject to a per-copy royalty.',
    'Previously, this software may be used only for 30 days.',
    'Redistribution of this software is not subject to a per-copy royalty.',
    'It is not true that this software may be used only for 30 days.',
    'This software may be used not only for 30 days.',
    'This software may be used for 30 days.',
    'Optional support for redistribution of this software is subject to a per-copy royalty.',
    'Redistribution of this software is subject to a per-copy royalty for optional support only.',
    'Third-party notices:\n' + royalty,
    'Third-party notices:\n' + bareRoyalty,
    'Third-party notices:\n' + duration,
    'Previously, redistribution of this software is subject to a per-copy royalty.',
    'It is not true that redistribution of this software is subject to a per-copy royalty.',
  ])('keeps the declared license: %s', (tail) => {
    expect(rank(spdx, tail).results[0]).toMatchObject({
      licenseId: 'MIT',
      confidence: 'Exact',
    })
  })
})
