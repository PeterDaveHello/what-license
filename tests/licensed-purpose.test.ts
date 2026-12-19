import { describe, expect, it } from 'vitest'
import { rankLicenses } from '../src/core/rank'
import { maskCodeLiterals, stripCommentShell } from '../src/core/normalize'
import { licenses } from '../src/data/licenses.generated'

const mit = licenses.find((license) => license.licenseId === 'MIT')!.text
const declaration = 'SPDX-License-Identifier: MIT'
const restriction = 'This software is licensed for non-commercial use only.'
const contexts = [declaration, 'MIT License', 'License: MIT', mit]

function rank(text: string) {
  return rankLicenses(text, licenses, { includeDiffs: false })
}

function expectConflict(text: string) {
  const response = rank(text)
  expect(response.results).toHaveLength(0)
  expect(response.message).toMatch(/conflicts|^Unknown:/)
}

function expectMit(text: string) {
  expect(rank(text).results[0]).toMatchObject({
    licenseId: 'MIT',
    flags: { needsManualReview: false },
  })
}

describe('licensed-for purpose declarations', () => {
  it('rejects the exact SPDX licensed-for fixture', () => {
    expectConflict(`${declaration}\n${restriction}`)
  })

  describe.each(contexts.map((context, index) => ({ context, index })))(
    'route $index',
    ({ context }) => {
      it.each([
        restriction,
        'This software is LICENSED for NON-COMMERCIAL use only.',
        'This software is licensed for noncommercial use only.',
        'This software is licensed for non commercial use only.',
        'This project is licensed for personal use only.',
        'These files are licensed for research distribution only.',
        'This software is licensed only for personal use.',
      ])('rejects the same restriction as is-for: %s', (tail) => {
        expectConflict(`${context}\n${tail.replace(/licensed /i, '')}`)
        expectConflict(`${context}\n${tail}`)
      })

      it.each([
        'The bundled dependency is licensed for non-commercial use only.',
        'This software was formerly licensed for non-commercial use only.',
        'If this software is licensed for non-commercial use only, contact the author.',
        'It is not true that this software is licensed for non-commercial use only.',
        'This software is not licensed for non-commercial use only.',
        'This software is licensed for commercial use.',
        'This software is licensed not only for personal use but also for commercial use.',
        'This software is licensed for internal use cases only.',
        'This software is licensed for internal usage counters only.',
        'This software is licensed for personal use of the parser only.',
        'This software is licensed for and personal use only.',
      ])('preserves the explicitly checked base outcome: %s', (tail) => {
        if (context === 'MIT License') {
          const response = rank(`${context}\n${tail}`)
          expect(response.results).toHaveLength(0)
          expect(response.message).toMatch(/^Unknown:/)
        } else if (
          context === mit &&
          ![
            'The bundled dependency is licensed for non-commercial use only.',
            'This software is licensed for commercial use.',
            'This software is licensed for personal use of the parser only.',
          ].includes(tail)
        ) {
          // These controls already fail closed with the full body on the base.
          const response = rank(`${context}\n${tail}`)
          expect(response.results).toHaveLength(0)
          expect(response.message).toBe(
            'Detected license text conflicts with restrictive license text.',
          )
        } else {
          expectMit(`${context}\n${tail}`)
        }
      })
    },
  )

  it.each([
    'This software is licensed\nfor non-commercial use only.',
    'This software is\nlicensed for non-commercial use only.',
    'This software is licensed for\nnon-commercial use only.',
    'This software is licensed for non-commercial\nuse only.',
  ])('rejects a complete wrapped licensed-for declaration: %s', (tail) => {
    expectConflict(`${declaration}\n${tail}`)
  })

  describe.each(['//', '/*', '/**'])('source comment %s', (shell) => {
    function source(comment: string) {
      return `/* ${declaration} */\nconst value = 1; ${shell} ${comment}${shell === '//' ? '' : ' */'}\nconst next = 2;`
    }

    it.each([
      restriction,
      'This software is licensed for personal use only.',
      'This software is LICENSED for non-commercial usage only.',
    ])('retains raw restrictive evidence: %s', (comment) => {
      expect(stripCommentShell(source(comment))).toContain(comment)
      expectConflict(source(comment))
    })

    it.each([
      'If this software is licensed for personal use only, contact the author.',
      'Previously this software was licensed for personal use only.',
      'It is not true that this software is licensed for personal use only.',
      'The bundled dependency is licensed for personal use only.',
      'This software is licensed for personal use cases only.',
    ])('does not invent a restriction: %s', (comment) => {
      expectMit(source(comment))
    })
  })

  it.each([
    `const text = "${restriction}";`,
    `const text = '${restriction}';`,
    `const text = \`${restriction}\`;`,
    `const pattern = /This software is licensed for personal use only/;`,
    'const text = "This software is licensed only for personal use.";',
  ])('masks source literals: %s', (code) => {
    expectMit(`/* ${declaration} */\n${code}`)
    expect(stripCommentShell(`/* ${declaration} */\n${code}`)).not.toContain(
      restriction,
    )
  })

  describe.each([
    'This_software_is_licensed_for_non_commercial_use_only',
    'This_software_is_licensed_for_personal_use_only',
    'This_software_is_licensed_only_for_personal_use',
  ])('source name %s', (name) => {
    it.each([
      `const ${name} = true;`,
      `const options = { ${name}: true };`,
      `options.${name} = true;`,
      `const options = { ${name}() { return true; } };`,
    ])('masks the AST name in %s', (code) => {
      for (const header of [`/* ${declaration} */`, `// ${declaration}`]) {
        const input = `${header}\n${code}`
        expect(rank(input).results[0]).toMatchObject({
          licenseId: 'MIT',
          confidence: 'Exact',
          flags: { needsManualReview: false },
        })
        expect(maskCodeLiterals(input)).not.toContain(name)
        const comment = 'This software is licensed for personal use only.'
        const restricted = `${input}\n/* ${comment} */`
        expect(maskCodeLiterals(restricted)).toContain(comment)
        expectConflict(restricted)
      }
    })
  })

  it.each([
    'This software has been licensed for personal use only in the past.',
    'The claim that this software is licensed for personal use only is false.',
    'This software is licensed for personal use only (bundled dependency).',
    'If this software is\nlicensed for personal use only, contact the author.',
    'Previously this software was\nlicensed for personal use only.',
  ])('preserves qualified licensed declarations: %s', (tail) => {
    expectMit(`${declaration}\n${tail}`)
  })

  it.each(['This file', 'Our source file', 'This component', 'This service'])(
    'retains the existing purpose subject in source comments: %s',
    (subject) => {
      const comment = `${subject} is licensed for personal use only.`
      const input = `/* ${declaration} */\nconst value = 1; /* ${comment} */`
      expect(stripCommentShell(input)).toContain(comment)
      expectConflict(input)
    },
  )

  it.each([
    'This software is licensed for personal use only if approved.',
    'This software is licensed for personal use only unless approved.',
    'This software is licensed only for personal use.',
    'This software is licensed only for personal use if approved.',
    'This software is licensed only for personal use with approval.',
    'This software is licensed only for personal use provided that approval is obtained.',
    'This file is licensed for personal use only if approved.',
    'This software is LICENSED only for non-commercial use.',
    'These files are licensed only for research distribution.',
  ])('retains the existing is-for restriction: %s', (tail) => {
    for (const context of [declaration, 'License: MIT']) {
      expectConflict(`${context}\n${tail.replace(/licensed /i, '')}`)
      expectConflict(`${context}\n${tail}`)
    }
    const source = `/* ${declaration} */\nconst value = 1; /* ${tail} */`
    expect(stripCommentShell(source)).toContain(tail)
    expectConflict(source)
  })

  it('preserves the old file-subject gap without using it to waive licensed restrictions', () => {
    const tail = 'This file is licensed only for personal use if approved.'
    for (const context of [declaration, 'License: MIT']) {
      expectMit(`${context}\n${tail.replace('licensed ', '')}`)
      expectConflict(`${context}\n${tail}`)
    }
    const source = `/* ${declaration} */\nconst value = 1; /* ${tail} */`
    expect(stripCommentShell(source)).toContain(tail)
    expectConflict(source)
  })

  describe.each([
    restriction,
    'This software is licensed only for non-commercial use.',
  ])('soft wraps in %s', (statement) => {
    const words = statement.split(' ')
    it.each(words.slice(1).map((_, index) => index + 1))(
      'completes the declaration across boundary %i',
      (boundary) => {
        const wrapped =
          words.slice(0, boundary).join(' ') +
          '\n' +
          words.slice(boundary).join(' ')
        expectConflict(`${declaration}\n${wrapped}`)
        expectConflict(`License: MIT\n${wrapped}`)
        const source = `/* ${declaration} */\nconst value = 1; /* ${wrapped} */`
        expect(stripCommentShell(source)).toContain(wrapped)
        expectConflict(source)
      },
    )
    it('completes several soft wraps', () => {
      expectConflict(`${declaration}\n${words.join('\n')}`)
    })
  })

  it('leaves the unlicensed old-grammar wrap gap unchanged', () => {
    expectMit(`${declaration}\nThis software is for non-commercial\nuse only.`)
  })

  it.each([
    'This software is licensed for non-commercial.\nuse only.',
    'This software is licensed for non-commercial\n\nuse only.',
    'This software is licensed only for and personal use.',
    'This software is licensed not only for personal use.',
    'If this software is licensed only for personal use, contact the author.',
    'Previously this software was licensed only for personal use.',
    'It is not true that this software is licensed only for personal use.',
    'This software is licensed only for personal use (bundled dependency).',
    'If\nthis software is licensed for non-commercial\nuse only, contact the author.',
    'Previously\nthis software was licensed for non-commercial\nuse only.',
    'It is not true that\nthis software is licensed for non-commercial\nuse only.',
  ])('does not promote an incomplete or scoped declaration: %s', (tail) => {
    expectMit(`${declaration}\n${tail}`)
    expectMit(`/* ${declaration} */\nconst value = 1; /* ${tail} */`)
  })

  it.each([
    'This software is licensed for personal use only without bundled dependencies.',
    'This software is licensed only for personal use without bundled dependencies.',
  ])(
    'does not waive restrictions for negated third-party scope: %s',
    (tail) => {
      expectConflict(`${declaration}\n${tail}`)
    },
  )

  it.each([23, 24])(
    'keeps the 32-word join bound with %i prefix words',
    (count) => {
      const input = `${declaration}\n${'word '.repeat(count)}This software is licensed for non-commercial\nuse only.`
      if (count === 23) expectConflict(input)
      else expectMit(input)
    },
  )

  it.each([
    'This project is licensed for personal use only, unlike the bundled dependency.',
    'This project is licensed for personal use only, unlike bundled dependencies.',
    'Our project is licensed for personal use only, but the bundled dependency is licensed for commercial use.',
    'This project is licensed only for personal use, unlike the bundled dependency.',
    'Our project is licensed only for personal use, but the bundled dependency is licensed for commercial use.',
  ])('keeps project ownership despite a dependency comparison: %s', (tail) => {
    expectConflict(`${declaration}\n${tail.replaceAll('licensed ', '')}`)
    for (const context of [declaration, 'License: MIT', mit]) {
      expectConflict(`${context}\n${tail}`)
    }
    const source = `/* ${declaration} */\nconst value = 1; /* ${tail} */`
    expect(stripCommentShell(source)).toContain(tail)
    expectConflict(source)
  })

  it.each([
    'This project is only for personal use, unlike the bundled dependency.',
    'Our project is only for personal use, but the bundled dependency is for commercial use.',
  ])('leaves the base full-body is-only-for gap explicit: %s', (tail) => {
    expectMit(`${mit}\n${tail}`)
  })

  it.each([
    'The bundled dependency: This software is licensed for personal use only.',
    'For the bundled dependency, this software is licensed for personal use only.',
    'This software is licensed for personal use only (bundled dependency).',
    'This software is licensed for personal use only as a bundled dependency.',
    'This software is licensed only for personal use (the bundled dependency).',
    'This software is licensed for personal use only (bundled Example dependency).',
  ])(
    'preserves an actual third-party owner or closed qualifier: %s',
    (tail) => {
      expectMit(`${declaration}\n${tail}`)
      expectMit(`/* ${declaration} */\nconst value = 1; /* ${tail} */`)
    },
  )

  describe.each(['but', 'however', 'yet'])(
    'temporal boundary %s',
    (boundary) => {
      it.each([
        `This software is licensed for personal use only, ${boundary} it was previously licensed under MIT.`,
        `Previously it was licensed under MIT, ${boundary} this software is licensed for personal use only.`,
        `This software is licensed only for personal use, ${boundary} it was previously licensed under MIT.`,
        `Previously it was licensed under MIT, ${boundary} this software is licensed only for personal use.`,
        `This software was licensed for personal use only, ${boundary} this software is licensed for personal use only.`,
        `This software is licensed for personal use only, ${boundary} this software was licensed for personal use only.`,
      ])(
        'does not transfer neighboring history to a current limit: %s',
        (tail) => {
          for (const context of [declaration, 'License: MIT', mit]) {
            expectConflict(`${context}\n${tail}`)
          }
          const source = `/* ${declaration} */\nconst value = 1; /* ${tail} */`
          expect(stripCommentShell(source)).toContain(tail)
          expectConflict(source)
        },
      )
    },
  )

  it.each([
    'This software was licensed for personal use only.',
    'These files were licensed for personal use only.',
    'This software was licensed only for personal use.',
    'These files were licensed only for personal use.',
  ])(
    'distinguishes the licensed past copula without changing is-for: %s',
    (tail) => {
      const current = tail.replace('was', 'is').replace('were', 'are')
      for (const context of [declaration, 'License: MIT']) {
        expectMit(`${context}\n${tail}`)
        expectConflict(`${context}\n${current}`)
        expectConflict(`${context}\n${tail.replace('licensed ', '')}`)
      }
      const source = `/* ${declaration} */\nconst value = 1; /* ${tail} */`
      expect(stripCommentShell(source)).toContain(tail)
      expectMit(source)
      expectConflict(source.replace(tail, current))
    },
  )

  it.each([
    'Previously this software is licensed for personal use only.',
    'This software is licensed for personal use only in previous versions.',
  ])(
    'keeps temporal qualifiers attached to their own licensed clause: %s',
    (tail) => {
      expectMit(`${declaration}\n${tail}`)
    },
  )

  it('documents the existing full-body conflict for a past licensed limit', () => {
    const response = rank(
      `${mit}\nThis software was licensed for personal use only.`,
    )
    expect(response.results).toHaveLength(0)
    expect(response.message).toBe(
      'Detected license text conflicts with restrictive license text.',
    )
  })

  it.each([
    'This software was licensed for personal use only and this software is licensed for personal use only.',
    'This software is licensed for personal use only, and it was previously licensed under MIT.',
    'The claim that this software is licensed for personal use only is false, and this software is licensed for personal use only.',
    'The bundled dependency is licensed for commercial use and our project is licensed for personal use only.',
    'It is not false that this software is licensed for personal use only.',
    'This software is licensed only for personal use of the parser.',
    'This software is licensed only for internal use counters.',
    'This software is licensed only for internal usage cases.',
    'If the MIT License does not apply to this software, contact the author. This software is licensed for personal use only.',
    'It is not true that the MIT License does not apply to this software. This software is licensed for personal use only.',
    'The MIT License does not apply to this software. If this software is licensed for personal use only, contact the author.',
    'This software was licensed for personal use only and this software is licensed for non-commercial\nuse only.',
    'This software is licensed for personal use only and the claim that this software is licensed for research use only and\nthis software is useful is false.',
  ])(
    'retains each current restriction in combined declarations: %s',
    (tail) => {
      expectConflict(`${declaration}\n${tail}`)
      expectConflict(`/* ${declaration} */\nconst value = 1; /* ${tail} */`)
    },
  )

  it.each([
    'The claim that this software is licensed for personal use only and this software is useful is false.',
    'If this software is licensed for personal use only and this software is useful, contact the author.',
    'The MIT License applies to this software. This software is licensed for commercial use.',
    'If this software is licensed for personal use only and this software is licensed for research use only, contact the author.',
    'If this software is licensed for personal use only and\nthis software is licensed for research use only, contact the author.',
    'The claim that this software is licensed for personal use only and\nthis software is licensed for research use only is false.',
  ])(
    'does not invent a current restriction in combined context: %s',
    (tail) => {
      expectMit(`${declaration}\n${tail}`)
      expectMit(`/* ${declaration} */\nconst value = 1; /* ${tail} */`)
    },
  )

  it('keeps a closed dependency qualifier before a long independent clause', () => {
    const input = `${declaration}\nThis software is licensed for personal use only as a bundled dependency and our project is useful ${'ordinary note '.repeat(80)}.`
    expectMit(input)
  })

  it('does not stop after earlier historical declarations', () => {
    const history =
      'This software was licensed for personal use only and '.repeat(150)
    expectConflict(`${declaration}\n${history}${restriction}`)
  })

  describe.each(['but', 'however', 'yet'])(
    'closed claim with %s',
    (boundary) => {
      it.each([' ', '\n'])('retains the outer conclusion across %j', (gap) => {
        const tail = `The claim that this software is licensed for personal use only${gap}${boundary} this software is useful is false.`
        expectMit(`${declaration}\n${tail}`)
        expectMit(`/* ${declaration} */\nconst value = 1; /* ${tail} */`)
      })

      it('retains a second declaration inside the same closed claim', () => {
        const tail = `The claim that this software is licensed for personal use only ${boundary} this software is licensed for research use only is false.`
        expectMit(`${declaration}\n${tail}`)
      })

      it.each([
        `This software is licensed for personal use only ${boundary} the claim that this software is licensed for research use only is false.`,
        `The claim that this software is licensed for research use only is false ${boundary} this software is licensed for personal use only.`,
      ])('does not waive a separate real declaration: %s', (tail) => {
        expectConflict(`${declaration}\n${tail}`)
        expectConflict(`/* ${declaration} */\nconst value = 1; /* ${tail} */`)
      })
    },
  )

  it.each([
    'in previous versions.',
    'in previous\nversions.',
    'in\nearlier releases.',
    'before the current\nrelease.',
    'in the past.',
    'in the\npast.',
    'until recently.',
  ])('keeps a soft-wrapped historical suffix: %s', (suffix) => {
    const tail = `This software is licensed for personal use only\n${suffix}`
    expectMit(`${declaration}\n${tail}`)
    expectMit(`/* ${declaration} */\nconst value = 1; /* ${tail} */`)
  })

  it.each([
    'This software is licensed for personal use only.\nin previous versions.',
    'This software is licensed for personal use only\n\nin previous versions.',
    'This software is licensed for personal use only\nin previous',
    'This software is licensed for personal use only\nand the bundled dependency was licensed under MIT in previous versions.',
    'This software is licensed for personal use only\nin previous versions and our project is licensed for research use only.',
  ])(
    'does not let an unrelated or incomplete suffix waive a limit: %s',
    (tail) => {
      expectConflict(`${declaration}\n${tail}`)
    },
  )

  describe.each(['//', '/*', '/**'])('licenced spelling in %s', (shell) => {
    it.each([
      'This software is licenced for personal use only.',
      'This software is licenced only for personal use.',
      'This software is licenced for non-commercial\nuse only.',
    ])('retains the raw declaration: %s', (tail) => {
      const comment = shell === '//' ? tail.replaceAll('\n', '\n// ') : tail
      const input = `/* ${declaration} */\nconst value = 1; ${shell} ${comment}${shell === '//' ? '' : ' */'}\nconst next = 2;`
      // Wrapped line comments also reach ranking through the raw source path.
      if (shell !== '//' || !tail.includes('\n'))
        expect(stripCommentShell(input)).toContain(tail)
      expectConflict(input)
      expectConflict(`${declaration}\n${tail}`)
    })
  })

  it.each([
    'If this software is licensed for personal use only in previous versions and our project is licensed for research use only, contact the author.',
    'The claim that this software is licensed for personal use only in previous versions and our project is licensed for research use only is false.',
  ])(
    'preserves an outer qualifier around independently owned clauses: %s',
    (tail) => {
      expectMit(`${declaration}\n${tail}`)
    },
  )

  describe.each(['and', 'but', 'however', 'yet'])(
    'separate claim conclusions with %s',
    (boundary) => {
      it.each(['true', 'not false', 'not incorrect'])(
        'does not revoke an earlier claim that is %s',
        (conclusion) => {
          const tail = `The claim that this software is licensed for personal use only is ${conclusion}, ${boundary} the claim that this software is licensed for research use only is false.`
          expectConflict(`${declaration}\n${tail}`)
          expectConflict(`/* ${declaration} */\nconst value = 1; /* ${tail} */`)
        },
      )

      it('keeps two independently false claims nonrestrictive', () => {
        const tail = `The claim that this software is licensed for personal use only is false, ${boundary} the claim that this software is licensed for research use only is false.`
        expectMit(`${declaration}\n${tail}`)
      })
    },
  )
})
