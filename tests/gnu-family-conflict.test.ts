import { describe, expect, it } from 'vitest'

import {
  analyzeGnuFamilyConflict,
  detectGnuFamilyConflict,
} from '../src/core/gnu-family-conflict'
import { licenses } from '../src/data/licenses.generated'

const byId = new Map(licenses.map((entry) => [entry.licenseId, entry.text]))

function requiredLicenseText(licenseId: string): string {
  const text = byId.get(licenseId)
  if (!text) throw new Error(`Missing license fixture: ${licenseId}`)
  return text
}

function requiredIndex(text: string, marker: string): number {
  const index = text.indexOf(marker)
  if (index < 0) throw new Error(`Missing fixture marker: ${marker}`)
  return index
}

function replaceRequired(
  text: string,
  search: string | RegExp,
  replacement: string,
): string {
  const replaced = text.replace(search, replacement)
  if (replaced === text) throw new Error(`Missing fixture text: ${search}`)
  return replaced
}

const gpl = requiredLicenseText('GPL-3.0-only')
const agpl = requiredLicenseText('AGPL-3.0-only')
const lgpl = requiredLicenseText('LGPL-3.0-only')

function section(text: string, start: string, end: string): string {
  const startIndex = text.indexOf(start)
  const endIndex = text.indexOf(end, startIndex)
  if (startIndex < 0 || endIndex < 0) {
    throw new Error(`Missing section boundary: ${start}`)
  }
  return text.slice(startIndex, endIndex)
}

const gplSection13 = section(
  gpl,
  '13. Use with the GNU Affero General Public License.',
  '14. Revised Versions of this License.',
)
const agplSection13 = section(
  agpl,
  '13. Remote Network Interaction; Use with the GNU General Public License.',
  '14. Revised Versions of this License.',
)
const endMarker = 'END OF TERMS AND CONDITIONS'
const postTermsMarker = 'How to Apply These Terms to Your New Programs'

function withAgplIdentityAndGplBody(): string {
  const text = gpl
    .replace(gplSection13, agplSection13)
    .replace(/GNU GENERAL PUBLIC LICENSE/g, 'GNU AFFERO GENERAL PUBLIC LICENSE')
    .replace(
      '“This License” refers to version 3 of the GNU General Public License.',
      '“This License” refers to version 3 of the GNU Affero General Public License.',
    )
  const section14 = requiredIndex(text, '14. Revised Versions of this License.')
  return (
    text.slice(0, section14) +
    text
      .slice(section14)
      .replace(
        /GNU General Public License/g,
        'GNU Affero General Public License',
      )
  )
}

function withAgplIdentityAndGplTerms(): string {
  const text = gpl
    .replace(/GNU GENERAL PUBLIC LICENSE/g, 'GNU AFFERO GENERAL PUBLIC LICENSE')
    .replace(
      '“This License” refers to version 3 of the GNU General Public License.',
      '“This License” refers to version 3 of the GNU Affero General Public License.',
    )
  const section14 = requiredIndex(text, '14. Revised Versions of this License.')
  return (
    text.slice(0, section14) +
    text
      .slice(section14)
      .replace(
        /GNU General Public License/g,
        'GNU Affero General Public License',
      )
  )
}

function withGplIdentityAndAgplBody(): string {
  const text = agpl
    .replace(agplSection13, gplSection13)
    .replace(/GNU AFFERO GENERAL PUBLIC LICENSE/g, 'GNU GENERAL PUBLIC LICENSE')
    .replace(
      '"This License" refers to version 3 of the GNU Affero General Public License.',
      '"This License" refers to version 3 of the GNU General Public License.',
    )
  const section14 = requiredIndex(text, '14. Revised Versions of this License.')
  return (
    text.slice(0, section14) +
    text
      .slice(section14)
      .replace(
        /GNU Affero General Public License/g,
        'GNU General Public License',
      )
  )
}

function withSplitIdentityAnchors(): string {
  return gpl
    .replace('GNU GENERAL PUBLIC LICENSE', 'GNU AFFERO GENERAL PUBLIC LICENSE')
    .replace(
      /The Free Software Foundation may publish revised and\/or new versions of the GNU General Public License/g,
      'The Free Software Foundation may publish revised versions of this License',
    )
}

describe('GNU family conflict evidence', () => {
  it(
    'rejects malformed padded section headings without excessive backtracking',
    { timeout: 1_000 },
    () => {
      for (const heading of [
        'Preamble',
        'TERMS AND CONDITIONS',
        'GNU LESSER GENERAL PUBLIC LICENSE',
        'How to Apply These Terms to Your New Programs',
      ]) {
        const input = heading + ' '.repeat(100_000) + 'x'

        expect(
          analyzeGnuFamilyConflict(input, licenses).conflict,
          heading,
        ).toBeUndefined()
      }
    },
  )

  it('detects a reflowed conflicting GNU identity', () => {
    const hybrid = replaceRequired(
      gpl,
      'GNU GENERAL PUBLIC LICENSE',
      'GNU AFFERO GENERAL PUBLIC LICENSE',
    ).replace(/\s+/g, ' ')
    expect(detectGnuFamilyConflict(hybrid, licenses)).toMatchObject({
      reasons: ['conflicting-identity-anchors'],
    })
    for (const canonical of [gpl, agpl, lgpl]) {
      const analysis = analyzeGnuFamilyConflict(
        canonical.replace(/\s+/g, ' '),
        licenses,
      )
      expect(analysis.conflict).toBeUndefined()
      expect(analysis.hasAmbiguousDocumentBoundary).toBe(false)
    }
  })

  it.each(['before', 'after'])(
    'detects a reflowed identity conflict %s an independent canonical body',
    (position) => {
      const hybrid = replaceRequired(
        gpl,
        'GNU GENERAL PUBLIC LICENSE',
        'GNU AFFERO GENERAL PUBLIC LICENSE',
      )
      const bodies = position === 'before' ? [hybrid, agpl] : [agpl, hybrid]
      expect(
        detectGnuFamilyConflict(
          bodies.join('\n\n').replace(/\s+/g, ' '),
          licenses,
        ),
      ).toMatchObject({ reasons: ['conflicting-identity-anchors'] })
    },
  )

  it('keeps reflowed canonical document identities separate', () => {
    const analysis = analyzeGnuFamilyConflict(
      [gpl, agpl].join('\n\n').replace(/\s+/g, ' '),
      licenses,
    )
    expect(analysis.conflict).toBeUndefined()
    expect(analysis.documentIdentity).toBeUndefined()
    expect(analysis.documentBounds).toBeUndefined()
    expect(analysis.hasAmbiguousDocumentBoundary).toBe(false)
  })

  it.each(['\n', '\r\n'])(
    'keeps document bounds in original coordinates with %j line endings',
    (newline) => {
      const input = (
        'Project notes.\n\n' +
        withAgplIdentityAndGplBody() +
        '\n\nProject footer.'
      ).replaceAll('\n', newline)
      const analysis = analyzeGnuFamilyConflict(input, licenses)

      expect(analysis.documentIdentity).toMatchObject({
        declaredFamily: 'AGPL',
        declaredTermsAreCanonical: true,
      })
      expect(analysis.documentBounds).toEqual({
        start: requiredIndex(input, 'GNU AFFERO GENERAL PUBLIC LICENSE'),
        termsStart: requiredIndex(input, 'TERMS AND CONDITIONS'),
        end: requiredIndex(input, endMarker) + endMarker.length,
      })
    },
  )

  it('does not turn a reflowed prose title reference into a document title', () => {
    const input = gpl.replace(
      'TERMS AND CONDITIONS',
      'For comparison, see GNU Affero General Public License version 3.\n\nTERMS AND CONDITIONS',
    )
    const analysis = analyzeGnuFamilyConflict(
      input.replace(/\s+/g, ' '),
      licenses,
    )
    expect(analysis.conflict).toBeUndefined()
    expect(analysis.documentIdentity?.declaredFamily).toBe('GPL')
  })

  it('keeps reflowed comparisons before copyright out of document titles', () => {
    const input = replaceRequired(
      gpl,
      'Copyright © 2007',
      'For comparison, see GNU Affero General Public License version 3. Copyright © 2007',
    ).replace(/\s+/g, ' ')
    const analysis = analyzeGnuFamilyConflict(input, licenses)

    expect(analysis.conflict).toBeUndefined()
    expect(analysis.documentIdentity?.declaredFamily).toBe('GPL')
  })

  it('detects AGPL terms inserted into a GPL body', () => {
    const conflict = detectGnuFamilyConflict(
      gpl.replace(gplSection13, agplSection13),
      licenses,
    )

    expect(conflict).toMatchObject({
      primaryFamily: 'GPL',
      relatedFamily: 'AGPL',
      version: '3.0',
      reasons: ['foreign-terms'],
      primaryLicenseIds: ['GPL-3.0-only', 'GPL-3.0-or-later'],
      relatedLicenseIds: ['AGPL-3.0-only', 'AGPL-3.0-or-later'],
      documentStart: 0,
    })
    expect(conflict?.termsStart).toBeGreaterThan(0)
    expect(conflict?.foreignShingleHits).toBeGreaterThan(100)
    expect(conflict?.foreignShingleCoverage).toBeGreaterThan(0.9)
    expect(conflict?.longestForeignShingleRun).toBeGreaterThan(40)
  })

  it.each([
    ['line comments', (text: string) => text.replace(/^/gm, '// ')],
    ['shell comments', (text: string) => text.replace(/^/gm, '# ')],
    [
      'block comments',
      (text: string) => '/*\n' + text.replace(/^/gm, ' * ') + '\n */',
    ],
  ])('detects a hybrid inside %s', (_label, wrap) => {
    const hybrid = gpl.replace(gplSection13, agplSection13)

    expect(detectGnuFamilyConflict(wrap(hybrid), licenses)).toMatchObject({
      primaryFamily: 'GPL',
      relatedFamily: 'AGPL',
    })
  })

  it.each([
    ['line comments', (text: string) => text.replace(/^/gm, '// ')],
    ['shell comments', (text: string) => text.replace(/^/gm, '# ')],
    [
      'block comments',
      (text: string) => '/*\n' + text.replace(/^/gm, ' * ') + '\n */',
    ],
  ])(
    'uses the wrapped multiline title as an opening inside %s',
    (_label, wrap) => {
      const hybrid = gpl
        .replace(gplSection13, agplSection13)
        .replace(
          'Copyright © 2007 Free Software Foundation, Inc. <https://fsf.org/>\n\n',
          '',
        )
        .replace(/^\s*Preamble\s*$/m, '')

      expect(detectGnuFamilyConflict(wrap(hybrid), licenses)).toBeDefined()
    },
  )

  it('skips short decoys and scans every complete license for conflicts', () => {
    const hybrid = gpl.replace(gplSection13, agplSection13)
    const decoy =
      'GNU General Public License version 3\n\n' +
      'TERMS AND CONDITIONS\n\n' +
      'END OF TERMS AND CONDITIONS\n\n'

    expect(detectGnuFamilyConflict(decoy + hybrid, licenses)).toBeDefined()
    expect(
      detectGnuFamilyConflict(gpl + '\n\n' + hybrid, licenses),
    ).toBeDefined()
    expect(
      detectGnuFamilyConflict(hybrid + '\n\n' + gpl, licenses),
    ).toBeDefined()
  })

  it('ignores opening-like lines inside a complete terms document', () => {
    const hybrid = gpl.replace(gplSection13, agplSection13)

    for (const marker of [
      'Preamble',
      'GNU General Public License version 3',
      'Copyright 2007 Free Software Foundation',
    ]) {
      expect(
        detectGnuFamilyConflict(
          hybrid.replace(
            '13. Remote Network Interaction;',
            marker + '\n\n13. Remote Network Interaction;',
          ),
          licenses,
        ),
      ).toBeDefined()
    }
  })

  it('accepts blank lines between a bare title and version', () => {
    const hybrid = gpl
      .replace(gplSection13, agplSection13)
      .replace(
        'Copyright © 2007 Free Software Foundation, Inc. <https://fsf.org/>\n\n',
        '',
      )
      .replace(/^\s*Preamble\s*$/m, '')
      .replace(
        'GNU GENERAL PUBLIC LICENSE\nVersion 3',
        'GNU GENERAL PUBLIC LICENSE\n\nVersion 3',
      )

    expect(detectGnuFamilyConflict(hybrid, licenses)).toBeDefined()
  })

  it('ignores many unrelated structural markers before a valid document', () => {
    const prefix = 'TERMS AND CONDITIONS\nEND OF TERMS AND CONDITIONS\n'.repeat(
      9000,
    )
    const hybrid = gpl.replace(gplSection13, agplSection13)

    expect(detectGnuFamilyConflict(prefix + hybrid, licenses)).toBeDefined()
  })

  it('does not let a distant title replace a later document opening', () => {
    const prefix =
      'GNU Affero General Public License version 3\n\n' +
      'unrelated context '.repeat(750) +
      '\n\n'
    const titlelessHybrid = gpl
      .replace(gplSection13, agplSection13)
      .replace(/^GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n\n/, '')
    const conflict = detectGnuFamilyConflict(prefix + titlelessHybrid, licenses)

    expect(conflict).toBeDefined()
    expect(conflict?.documentStart).toBe(prefix.length)
  })

  it('keeps duplicate terms headings inside the same GNU document', () => {
    const hybrid = gpl
      .replace(gplSection13, agplSection13)
      .replace(
        'TERMS AND CONDITIONS',
        'TERMS AND CONDITIONS\n\nTERMS AND CONDITIONS',
      )

    expect(detectGnuFamilyConflict(hybrid, licenses)).toBeDefined()
  })

  it('ignores opening-like lines before a duplicate terms heading', () => {
    const hybrid = gpl
      .replace(gplSection13, agplSection13)
      .replace(
        'TERMS AND CONDITIONS',
        'TERMS AND CONDITIONS\n\nPreamble\n\nTERMS AND CONDITIONS',
      )

    expect(detectGnuFamilyConflict(hybrid, licenses)).toBeDefined()
  })

  it('uses the real end after fifteen earlier end markers', () => {
    const section13Marker = '13. Remote Network Interaction;'
    const endMarker = 'END OF TERMS AND CONDITIONS'
    const hybrid = gpl.replace(gplSection13, agplSection13)
    const hybridThroughEnd = hybrid.slice(
      0,
      hybrid.indexOf(endMarker) + endMarker.length,
    )
    const paddedHybrid = hybridThroughEnd.replace(
      section13Marker,
      ' '.repeat(5000) + (endMarker + '\n\n').repeat(15) + section13Marker,
    )
    const conflict = detectGnuFamilyConflict(
      paddedHybrid + '\n\nThis project is proprietary.\n\n' + endMarker,
      licenses,
    )

    expect(conflict).toBeDefined()
    expect(conflict?.documentEnd).toBe(paddedHybrid.length)
  })

  it('reports an ambiguous end when the real end exceeds the budget', () => {
    const section13Marker = '13. Remote Network Interaction;'
    const endMarker = 'END OF TERMS AND CONDITIONS'
    const hybrid = gpl.replace(gplSection13, agplSection13)
    const ambiguousHybrid = hybrid.replace(
      section13Marker,
      (endMarker + '\n\n').repeat(16) + section13Marker,
    )
    const analysis = analyzeGnuFamilyConflict(ambiguousHybrid, licenses)

    expect(analysis.conflict).toBeUndefined()
    expect(analysis.hasAmbiguousDocumentBoundary).toBe(true)
  })

  it('uses the canonical appendix boundary when the end marker is missing', () => {
    const hybrid = gpl
      .replace(gplSection13, agplSection13)
      .replace(endMarker, '')
    const conflict = detectGnuFamilyConflict(hybrid, licenses)
    const canonicalAnalysis = analyzeGnuFamilyConflict(
      gpl.replace(endMarker, ''),
      licenses,
    )

    expect(conflict).toBeDefined()
    expect(conflict?.documentEnd).toBe(hybrid.indexOf(postTermsMarker))
    expect(canonicalAnalysis.conflict).toBeUndefined()
    expect(canonicalAnalysis.hasAmbiguousDocumentBoundary).toBe(true)
    expect(canonicalAnalysis.hasPlausibleGnuDocument).toBe(true)
  })

  it('fails closed when only the input end can bound the GNU document', () => {
    const completeHybrid = gpl.replace(gplSection13, agplSection13)
    const hybrid = completeHybrid.slice(0, completeHybrid.indexOf(endMarker))
    const analysis = analyzeGnuFamilyConflict(hybrid, licenses)

    expect(analysis.conflict).toBeUndefined()
    expect(analysis.hasAmbiguousDocumentBoundary).toBe(true)
    expect(analysis.hasPlausibleGnuDocument).toBe(true)
  })

  it('uses the appendix boundary after earlier end-marker decoys', () => {
    const section13Marker = '13. Remote Network Interaction;'
    const hybrid = gpl
      .replace(gplSection13, agplSection13)
      .replace(endMarker, '')
      .replace(
        section13Marker,
        (endMarker + '\n\n').repeat(15) + section13Marker,
      )
    const conflict = detectGnuFamilyConflict(hybrid, licenses)

    expect(conflict).toBeDefined()
    expect(conflict?.documentEnd).toBe(hybrid.indexOf(postTermsMarker))
  })

  it('does not absorb foreign terms after a missing-end GNU appendix', () => {
    const input = gpl.replace(endMarker, '') + '\n\n' + agplSection13
    const analysis = analyzeGnuFamilyConflict(input, licenses)

    expect(analysis.conflict).toBeUndefined()
    expect(analysis.hasAmbiguousDocumentBoundary).toBe(true)
    expect(analysis.hasPlausibleGnuDocument).toBe(true)
  })

  it('ignores trailing end markers after a complete canonical document', () => {
    const analysis = analyzeGnuFamilyConflict(
      gpl + '\n\n' + 'END OF TERMS AND CONDITIONS\n'.repeat(16),
      licenses,
    )

    expect(analysis.conflict).toBeUndefined()
    expect(analysis.hasAmbiguousDocumentBoundary).toBe(false)
  })

  it('does not backtrack through blank title lines without a version', () => {
    const analysis = analyzeGnuFamilyConflict(
      'GNU GENERAL PUBLIC LICENSE\n' + ' \n'.repeat(200),
      licenses,
    )

    expect(analysis).toEqual({ hasAmbiguousDocumentBoundary: false })
  })

  it('fails closed before scoring an excessively expanded document', () => {
    const hybrid = gpl
      .replace(gplSection13, agplSection13)
      .replace(
        '13. Remote Network Interaction;',
        ' '.repeat(400_000) + '13. Remote Network Interaction;',
      )
    const analysis = analyzeGnuFamilyConflict(hybrid, licenses)

    expect(analysis.conflict).toBeUndefined()
    expect(analysis.hasAmbiguousDocumentBoundary).toBe(true)
  })

  it('does not carry ambiguity from a skipped decoy into a clean document', () => {
    const endMarker = 'END OF TERMS AND CONDITIONS'
    const decoy =
      'GNU General Public License version 3\n\n' +
      'TERMS AND CONDITIONS\n\n' +
      (endMarker + '\n\n').repeat(20)
    const analysis = analyzeGnuFamilyConflict(decoy + gpl, licenses)

    expect(analysis.conflict).toBeUndefined()
    expect(analysis.hasAmbiguousDocumentBoundary).toBe(false)
  })

  it('preserves plausible ambiguity from a credible unterminated document', () => {
    const decoy =
      'GNU General Public License version 3\n\n' +
      'TERMS AND CONDITIONS\n\n' +
      'END OF TERMS AND CONDITIONS\n\n'
    const incompleteGpl = gpl.replace(endMarker, '')
    const mit = requiredLicenseText('MIT')
    const analysis = analyzeGnuFamilyConflict(
      `${decoy}${incompleteGpl}\n\n${mit}`,
      licenses,
    )

    expect(analysis.conflict).toBeUndefined()
    expect(analysis.hasAmbiguousDocumentBoundary).toBe(true)
    expect(analysis.hasPlausibleGnuDocument).toBe(true)
  })

  it('does not let a clean GNU document clear credible later ambiguity', () => {
    const incompleteAgpl = agpl.replace(endMarker, '')
    const analysis = analyzeGnuFamilyConflict(
      `${gpl}\n\n${incompleteAgpl}`,
      licenses,
    )

    expect(analysis.conflict).toBeUndefined()
    expect(analysis.documentIdentity).toBeUndefined()
    expect(analysis.hasAmbiguousDocumentBoundary).toBe(true)
    expect(analysis.hasPlausibleGnuDocument).toBe(true)
  })

  it('reports an unterminated document before an incomplete nested opening', () => {
    const nestedOpening =
      'GNU GENERAL PUBLIC LICENSE\n' +
      'Version 3, 29 June 2007\n\n' +
      'Copyright © 2007 Free Software Foundation, Inc. <https://fsf.org/>\n\n' +
      'Preamble\n\n' +
      'TERMS AND CONDITIONS\n\n'
    const hybrid = gpl
      .replace(gplSection13, agplSection13)
      .replace(
        '13. Remote Network Interaction;',
        nestedOpening + '13. Remote Network Interaction;',
      )
    const analysis = analyzeGnuFamilyConflict(hybrid, licenses)

    expect(analysis.conflict).toBeUndefined()
    expect(analysis.hasAmbiguousDocumentBoundary).toBe(true)
  })

  it('keeps ambiguity for a titled nested opening without a preamble', () => {
    const nestedOpening =
      'GNU GENERAL PUBLIC LICENSE\n' +
      'Version 3, 29 June 2007\n\n' +
      'TERMS AND CONDITIONS\n\n'
    const hybrid = gpl
      .replace(gplSection13, agplSection13)
      .replace(
        '13. Remote Network Interaction;',
        nestedOpening + '13. Remote Network Interaction;',
      )
    const analysis = analyzeGnuFamilyConflict(hybrid, licenses)

    expect(analysis.conflict).toBeUndefined()
    expect(analysis.hasAmbiguousDocumentBoundary).toBe(true)
  })

  it('detects GPL terms inserted into an AGPL body', () => {
    const conflict = detectGnuFamilyConflict(
      agpl.replace(agplSection13, gplSection13),
      licenses,
    )

    expect(conflict).toMatchObject({
      primaryFamily: 'AGPL',
      relatedFamily: 'GPL',
      version: '3.0',
      primaryLicenseIds: ['AGPL-3.0-only', 'AGPL-3.0-or-later'],
      relatedLicenseIds: ['GPL-3.0-only', 'GPL-3.0-or-later'],
    })
    expect(conflict?.foreignShingleHits).toBeGreaterThan(30)
    expect(conflict?.foreignShingleCoverage).toBeGreaterThan(0.75)
    expect(conflict?.longestForeignShingleRun).toBeGreaterThan(17)
  })

  it('separates an AGPL identity from a GPL-closest body', () => {
    const analysis = analyzeGnuFamilyConflict(
      withAgplIdentityAndGplBody(),
      licenses,
    )

    expect(analysis.conflict).toBeUndefined()
    expect(analysis.documentIdentity).toEqual({
      declaredFamily: 'AGPL',
      identityAnchors: ['title', 'section-0', 'section-14'],
      closestFamily: 'GPL',
      declaredTermsAreCanonical: true,
    })
  })

  it('ignores short decoys when scoping a single credible identity', () => {
    const decoy =
      'GNU General Public License version 3\n\n' +
      'TERMS AND CONDITIONS\n\n' +
      'END OF TERMS AND CONDITIONS\n\n'
    const analysis = analyzeGnuFamilyConflict(
      decoy + withAgplIdentityAndGplBody(),
      licenses,
    )

    expect(analysis.conflict).toBeUndefined()
    expect(analysis.documentIdentity).toMatchObject({
      declaredFamily: 'AGPL',
      closestFamily: 'GPL',
      declaredTermsAreCanonical: true,
    })
  })

  it('separates a GPL identity from an AGPL-closest body', () => {
    const analysis = analyzeGnuFamilyConflict(
      withGplIdentityAndAgplBody(),
      licenses,
    )

    expect(analysis.conflict).toBeUndefined()
    expect(analysis.documentIdentity).toEqual({
      declaredFamily: 'GPL',
      identityAnchors: ['title', 'section-0', 'section-14'],
      closestFamily: 'AGPL',
      declaredTermsAreCanonical: true,
    })
  })

  it('preserves a safe outcome as AGPL identity anchors are added', () => {
    const section13Hybrid = gpl.replace(gplSection13, agplSection13)
    const titleHybrid = section13Hybrid.replace(
      /GNU GENERAL PUBLIC LICENSE/g,
      'GNU AFFERO GENERAL PUBLIC LICENSE',
    )
    const section0Hybrid = titleHybrid.replace(
      '“This License” refers to version 3 of the GNU General Public License.',
      '“This License” refers to version 3 of the GNU Affero General Public License.',
    )

    for (const input of [section13Hybrid, titleHybrid, section0Hybrid]) {
      expect(detectGnuFamilyConflict(input, licenses), input).toBeDefined()
    }

    const resolved = analyzeGnuFamilyConflict(
      withAgplIdentityAndGplBody(),
      licenses,
    )
    expect(resolved.conflict).toBeUndefined()
    expect(resolved).toMatchObject({
      documentIdentity: {
        declaredFamily: 'AGPL',
        closestFamily: 'GPL',
        declaredTermsAreCanonical: true,
      },
    })
  })

  it('ignores canonical GNU family texts', () => {
    expect(detectGnuFamilyConflict(gpl, licenses)).toBeUndefined()
    expect(detectGnuFamilyConflict(agpl, licenses)).toBeUndefined()
  })

  it('does not promote an embedded GPL document to LGPL identity', () => {
    for (const input of [
      lgpl,
      lgpl.replace(/\s+/g, ' '),
      replaceRequired(lgpl, 'LICENSE\nVersion 3', 'LICENSE Version 3'),
      replaceRequired(
        lgpl,
        'LICENSE\nVersion 3, 29 June 2007',
        'LICENSE Version 3,\n29 June 2007',
      ),
    ]) {
      const analysis = analyzeGnuFamilyConflict(input, licenses)

      expect(analysis.conflict).toBeUndefined()
      expect(analysis.documentIdentity).toBeUndefined()
    }
  })

  it('ignores identity-only changes inside an LGPL wrapper', () => {
    const embeddedGpl = lgpl.indexOf('GNU GENERAL PUBLIC LICENSE')
    if (embeddedGpl < 0) throw new Error('Missing embedded GPL document')
    const input =
      lgpl.slice(0, embeddedGpl) +
      lgpl
        .slice(embeddedGpl)
        .replace(
          'GNU GENERAL PUBLIC LICENSE',
          'GNU AFFERO GENERAL PUBLIC LICENSE',
        )
    for (const body of [
      input,
      input.replace(/\s+/g, ' '),
      replaceRequired(input, 'LICENSE\nVersion 3', 'LICENSE Version 3'),
      replaceRequired(
        input,
        'LICENSE\nVersion 3, 29 June 2007',
        'LICENSE Version 3,\n29 June 2007',
      ),
    ]) {
      const analysis = analyzeGnuFamilyConflict(body, licenses)

      expect(analysis.conflict).toBeUndefined()
      expect(analysis.documentIdentity).toBeUndefined()
    }
  })

  it('does not treat an LGPL prose reference as an enclosing document', () => {
    const input =
      'This package includes code under GNU Lesser General Public License version 3.\n\n' +
      gpl.replace(
        'GNU GENERAL PUBLIC LICENSE',
        'GNU AFFERO GENERAL PUBLIC LICENSE',
      )
    const conflict = detectGnuFamilyConflict(input, licenses)

    expect(conflict).toMatchObject({
      reasons: ['conflicting-identity-anchors'],
      identityConflict: {
        agplAnchors: ['title'],
        gplAnchors: ['section-0', 'section-14'],
      },
    })
  })

  it('does not treat a bare LGPL title as an enclosing document', () => {
    const input =
      'GNU LESSER GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n\n' +
      'Third-party notices\n\n' +
      gpl.replace(
        'GNU GENERAL PUBLIC LICENSE',
        'GNU AFFERO GENERAL PUBLIC LICENSE',
      )
    const conflict = detectGnuFamilyConflict(input, licenses)

    expect(conflict).toMatchObject({
      reasons: ['conflicting-identity-anchors'],
      identityConflict: {
        agplAnchors: ['title'],
        gplAnchors: ['section-0', 'section-14'],
      },
    })
  })

  it('keeps calibrated terms conflicts inside an LGPL wrapper', () => {
    const conflict = detectGnuFamilyConflict(
      lgpl.replace(gplSection13, agplSection13),
      licenses,
    )

    expect(conflict).toMatchObject({ reasons: ['foreign-terms'] })
    expect(conflict?.documentIdentity).toBeUndefined()
  })

  it('flags a dissenting title identity anchor', () => {
    const titleOnly = gpl.replace(
      'GNU GENERAL PUBLIC LICENSE',
      'GNU AFFERO GENERAL PUBLIC LICENSE',
    )
    const conflict = detectGnuFamilyConflict(titleOnly, licenses)

    expect(conflict).toMatchObject({
      primaryFamily: 'GPL',
      relatedFamily: 'AGPL',
      reasons: ['conflicting-identity-anchors'],
      documentIdentity: {
        declaredFamily: 'GPL',
        identityAnchors: ['section-0', 'section-14'],
        conflictingAnchors: ['title'],
        closestFamily: 'GPL',
        declaredTermsAreCanonical: true,
      },
      identityConflict: {
        agplAnchors: ['title'],
        gplAnchors: ['section-0', 'section-14'],
        ambiguousAnchors: [],
      },
    })
  })

  it('fails closed when a dissenting title is detached from the opening', () => {
    const titleOnly = gpl.replace(
      'GNU GENERAL PUBLIC LICENSE',
      'GNU AFFERO GENERAL PUBLIC LICENSE',
    )
    const copyright =
      'Copyright © 2007 Free Software Foundation, Inc. <https://fsf.org/>'
    const input = titleOnly.replace(
      copyright,
      'Project note. '.repeat(500) + '\n\n' + copyright,
    )
    const conflict = detectGnuFamilyConflict(input, licenses)

    expect(conflict).toMatchObject({
      reasons: ['conflicting-identity-anchors', 'unresolved-identity-anchors'],
      identityConflict: {
        agplAnchors: ['title'],
        gplAnchors: ['section-0', 'section-14'],
        ambiguousAnchors: ['title'],
      },
    })
  })

  it('accepts a detached title corroborated by the formal anchors', () => {
    const copyright =
      'Copyright © 2007 Free Software Foundation, Inc. <https://fsf.org/>'
    const input = gpl.replace(
      copyright,
      'Project note. '.repeat(500) + '\n\n' + copyright,
    )
    const analysis = analyzeGnuFamilyConflict(input, licenses)

    expect(analysis.conflict).toBeUndefined()
    expect(analysis.documentIdentity).toMatchObject({
      declaredFamily: 'GPL',
      identityAnchors: ['section-0', 'section-14'],
      closestFamily: 'GPL',
      declaredTermsAreCanonical: true,
    })
  })

  it('fails closed when GPL and AGPL identity anchors are tied', () => {
    const conflict = detectGnuFamilyConflict(
      withSplitIdentityAnchors(),
      licenses,
    )

    expect(conflict).toMatchObject({
      reasons: ['conflicting-identity-anchors'],
      identityConflict: {
        agplAnchors: ['title'],
        gplAnchors: ['section-0'],
        ambiguousAnchors: [],
      },
    })
    expect(conflict?.documentIdentity).toBeUndefined()
  })

  it.each(['and', 'or', 'and/or', ','])(
    'fails closed when one identity anchor names both families: %s',
    (connector) => {
      const conflict = detectGnuFamilyConflict(
        gpl.replace(
          'GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007',
          `GNU GENERAL PUBLIC LICENSE version 3 ${connector} GNU AFFERO GENERAL PUBLIC LICENSE version 3`,
        ),
        licenses,
      )

      expect(conflict).toMatchObject({
        reasons: ['conflicting-identity-anchors'],
        identityConflict: {
          agplAnchors: ['title'],
          gplAnchors: ['section-0', 'section-14', 'title'],
          ambiguousAnchors: [],
        },
      })
    },
  )

  it('fails closed when the only identity anchor is a dissenting title', () => {
    const titleOnly = replaceRequired(
      withSplitIdentityAnchors(),
      '“This License” refers to version 3 of the GNU General Public License.',
      '“This License” refers to version 3 of this License.',
    )

    const conflict = detectGnuFamilyConflict(titleOnly, licenses)

    expect(conflict).toMatchObject({
      primaryFamily: 'GPL',
      relatedFamily: 'AGPL',
      reasons: ['uncorroborated-identity-anchor'],
      affectedLicenseIds: [
        'GPL-3.0-only',
        'GPL-3.0-or-later',
        'AGPL-3.0-only',
        'AGPL-3.0-or-later',
      ],
      identityConflict: {
        agplAnchors: ['title'],
        gplAnchors: [],
        ambiguousAnchors: [],
      },
    })
    expect(conflict?.documentIdentity).toBeUndefined()
  })

  it('accepts an unopposed title that agrees with the formal terms', () => {
    const titleOnly = replaceRequired(
      replaceRequired(
        gpl,
        '“This License” refers to version 3 of the GNU General Public License.',
        '“This License” refers to version 3 of this License.',
      ),
      /The Free Software Foundation may publish revised and\/or new versions of the GNU General Public License/g,
      'The Free Software Foundation may publish revised versions of this License',
    )
    const analysis = analyzeGnuFamilyConflict(titleOnly, licenses)

    expect(analysis.conflict).toBeUndefined()
    expect(analysis.documentIdentity).toBeUndefined()
  })

  it('fails closed for a dissenting GPL title over AGPL terms', () => {
    const titleOnly = replaceRequired(
      replaceRequired(
        replaceRequired(
          agpl,
          'GNU AFFERO GENERAL PUBLIC LICENSE',
          'GNU GENERAL PUBLIC LICENSE',
        ),
        '"This License" refers to version 3 of the GNU Affero General Public License.',
        '"This License" refers to version 3 of this License.',
      ),
      /The Free Software Foundation may publish revised and\/or new versions of the GNU Affero General Public License/g,
      'The Free Software Foundation may publish revised versions of this License',
    )

    expect(detectGnuFamilyConflict(titleOnly, licenses)).toMatchObject({
      primaryFamily: 'AGPL',
      relatedFamily: 'GPL',
      reasons: ['uncorroborated-identity-anchor'],
      identityConflict: {
        agplAnchors: [],
        gplAnchors: ['title'],
        ambiguousAnchors: [],
      },
    })
  })

  it('fails closed when Section 0 is the only dissenting identity anchor', () => {
    const section0Only = replaceRequired(
      replaceRequired(
        replaceRequired(
          gpl,
          'Version 3, 29 June 2007',
          'Release 3, 29 June 2007',
        ),
        '“This License” refers to version 3 of the GNU General Public License.',
        '“This License” refers to version 3 of the GNU Affero General Public License.',
      ),
      /The Free Software Foundation may publish revised and\/or new versions of the GNU General Public License/g,
      'The Free Software Foundation may publish revised versions of this License',
    )

    expect(detectGnuFamilyConflict(section0Only, licenses)).toMatchObject({
      primaryFamily: 'GPL',
      relatedFamily: 'AGPL',
      reasons: ['uncorroborated-identity-anchor'],
      identityConflict: {
        agplAnchors: ['section-0'],
        gplAnchors: [],
        ambiguousAnchors: [],
      },
    })
  })

  it('does not label identity phrases outside their structural sections', () => {
    const quotedSection0 = gpl.replace(
      '14. Revised Versions of this License.',
      'For comparison: "This License" refers to version 3 of the GNU Affero General Public License.\n\n' +
        '14. Revised Versions of this License.',
    )
    const analysis = analyzeGnuFamilyConflict(quotedSection0, licenses)

    expect(analysis.conflict).toBeUndefined()
    expect(analysis.documentIdentity).toMatchObject({
      declaredFamily: 'GPL',
      identityAnchors: ['title', 'section-0', 'section-14'],
    })
  })

  it('combines identity evidence from repeated structural headings', () => {
    const input = gpl
      .replace(
        'GNU GENERAL PUBLIC LICENSE',
        'GNU AFFERO GENERAL PUBLIC LICENSE',
      )
      .replace(
        '0. Definitions.',
        '0. Definitions.\n\n1. Source Code.\n\n0. Definitions.',
      )
      .replace(
        '14. Revised Versions of this License.',
        '14. Revised Versions of this License.\n\n' +
          '15. Disclaimer of Warranty.\n\n' +
          '14. Revised Versions of this License.',
      )
    const conflict = detectGnuFamilyConflict(input, licenses)

    expect(conflict).toMatchObject({
      reasons: ['conflicting-identity-anchors'],
      documentIdentity: {
        declaredFamily: 'GPL',
        identityAnchors: ['section-0', 'section-14'],
        conflictingAnchors: ['title'],
      },
    })
  })

  it('keeps a bounded Section 14 anchor when its end heading is reworded', () => {
    const analysis = analyzeGnuFamilyConflict(
      gpl.replace('15. Disclaimer of Warranty.', '15. Warranty Disclaimer.'),
      licenses,
    )

    expect(analysis.conflict).toBeUndefined()
    expect(analysis.documentIdentity).toMatchObject({
      declaredFamily: 'GPL',
      identityAnchors: ['title', 'section-0', 'section-14'],
      declaredTermsAreCanonical: false,
    })
  })

  it('preserves identity and foreign-terms conflict reasons together', () => {
    const conflict = detectGnuFamilyConflict(
      gpl
        .replace(gplSection13, agplSection13)
        .replace(
          'GNU GENERAL PUBLIC LICENSE',
          'GNU AFFERO GENERAL PUBLIC LICENSE',
        ),
      licenses,
    )

    expect(conflict).toMatchObject({
      reasons: ['conflicting-identity-anchors', 'foreign-terms'],
      identityConflict: {
        agplAnchors: ['title'],
        gplAnchors: ['section-0', 'section-14'],
      },
    })
  })

  it('ignores preamble and section-heading substitutions', () => {
    const preambleOnly = gpl.replace(
      'The GNU General Public License is a free, copyleft license for software and other kinds of works.',
      'The GNU Affero General Public License is a free, copyleft license for software and other kinds of works, specifically designed to ensure cooperation with the community in the case of network server software.',
    )
    const headingOnly = gpl.replace(
      '13. Use with the GNU Affero General Public License.',
      '13. Remote Network Interaction; Use with the GNU General Public License.',
    )

    expect(detectGnuFamilyConflict(preambleOnly, licenses)).toBeUndefined()
    expect(detectGnuFamilyConflict(headingOnly, licenses)).toBeUndefined()
  })

  it('distinguishes non-canonical declared terms from foreign-term evidence', () => {
    const conflict = detectGnuFamilyConflict(
      withAgplIdentityAndGplTerms(),
      licenses,
    )

    expect(conflict).toMatchObject({
      primaryFamily: 'GPL',
      relatedFamily: 'AGPL',
      reasons: ['declared-identity-mismatch'],
      documentIdentity: {
        declaredFamily: 'AGPL',
        identityAnchors: ['title', 'section-0', 'section-14'],
        closestFamily: 'GPL',
        declaredTermsAreCanonical: false,
      },
    })
    expect(conflict?.foreignShingleHits).toBeLessThan(22)
    expect(conflict?.foreignShingleCoverage).toBeLessThan(0.55)
  })

  it('ignores a complete preamble substitution', () => {
    const gplPreamble = section(gpl, 'Preamble', 'TERMS AND CONDITIONS')
    const agplPreamble = section(agpl, 'Preamble', 'TERMS AND CONDITIONS')

    const analysis = analyzeGnuFamilyConflict(
      gpl.replace(gplPreamble, agplPreamble),
      licenses,
    )

    expect(analysis.conflict).toBeUndefined()
    expect(analysis.documentIdentity).toMatchObject({
      declaredFamily: 'GPL',
      closestFamily: 'AGPL',
      declaredTermsAreCanonical: true,
    })
  })

  it('marks an identity anchor with excessive section starts as ambiguous', () => {
    const repeatedSectionStarts = '0. Definitions.\n'.repeat(9)
    const analysis = analyzeGnuFamilyConflict(
      gpl.replace('0. Definitions.', repeatedSectionStarts),
      licenses,
    )

    expect(analysis.conflict).toMatchObject({
      reasons: ['unresolved-identity-anchors'],
      documentIdentity: {
        declaredFamily: 'GPL',
        identityAnchors: ['title', 'section-14'],
        conflictingAnchors: ['section-0'],
      },
      identityConflict: {
        agplAnchors: [],
        gplAnchors: ['title', 'section-14', 'section-0'],
        ambiguousAnchors: ['section-0'],
      },
    })
    expect(analysis.conflict?.affectedLicenseIds).toEqual([
      'GPL-3.0-only',
      'GPL-3.0-or-later',
    ])
  })

  it('does not let excessive section starts hide an identity conflict', () => {
    const conflict = detectGnuFamilyConflict(
      withSplitIdentityAnchors().replace(
        '0. Definitions.',
        '0. Definitions.\n'.repeat(9),
      ),
      licenses,
    )

    expect(conflict).toMatchObject({
      reasons: ['conflicting-identity-anchors', 'unresolved-identity-anchors'],
      identityConflict: {
        agplAnchors: ['title'],
        gplAnchors: ['section-0'],
        ambiguousAnchors: ['section-0'],
      },
    })
  })

  it('marks an overlong Section 0 identity range as ambiguous', () => {
    const input = gpl.replace(
      '“This License” refers to version 3 of the GNU General Public License.',
      '“This License” refers to version 3 of the GNU General Public License.\n' +
        'padding '.repeat(1_100) +
        '\n“This License” refers to version 3 of the GNU Affero General Public License.',
    )
    const conflict = detectGnuFamilyConflict(input, licenses)

    expect(conflict).toMatchObject({
      reasons: ['conflicting-identity-anchors', 'unresolved-identity-anchors'],
      documentIdentity: {
        declaredFamily: 'GPL',
        identityAnchors: ['title', 'section-14'],
        conflictingAnchors: ['section-0'],
      },
      identityConflict: {
        agplAnchors: ['section-0'],
        gplAnchors: ['title', 'section-14', 'section-0'],
        ambiguousAnchors: ['section-0'],
      },
    })
  })

  it('marks an overlong Section 14 identity range as ambiguous', () => {
    const input = gpl.replace(
      '15. Disclaimer of Warranty.',
      'padding '.repeat(1_100) +
        '\nThe Free Software Foundation may publish revised and/or new versions of the GNU Affero General Public License.\n\n' +
        '15. Disclaimer of Warranty.',
    )
    const conflict = detectGnuFamilyConflict(input, licenses)

    expect(conflict).toMatchObject({
      reasons: ['conflicting-identity-anchors', 'unresolved-identity-anchors'],
      documentIdentity: {
        declaredFamily: 'GPL',
        identityAnchors: ['title', 'section-0'],
        conflictingAnchors: ['section-14'],
      },
      identityConflict: {
        agplAnchors: ['section-14'],
        gplAnchors: ['title', 'section-0', 'section-14'],
        ambiguousAnchors: ['section-14'],
      },
    })
  })

  it('does not let renamed section headings hide an identity mismatch', () => {
    const conflict = detectGnuFamilyConflict(
      withAgplIdentityAndGplTerms()
        .replace('0. Definitions.', '0. Meanings.')
        .replace(
          '14. Revised Versions of this License.',
          '14. Updated Versions of this License.',
        ),
      licenses,
    )

    expect(conflict).toMatchObject({
      reasons: ['unresolved-identity-anchors'],
      identityConflict: {
        agplAnchors: ['title', 'section-0', 'section-14'],
        gplAnchors: [],
        ambiguousAnchors: ['section-0', 'section-14'],
      },
    })
  })

  it('ignores a complete foreign section quoted before the terms', () => {
    const input = gpl.replace(
      'TERMS AND CONDITIONS',
      agplSection13 + '\n\nTERMS AND CONDITIONS',
    )

    expect(detectGnuFamilyConflict(input, licenses)).toBeUndefined()
  })

  it('keeps prose title references from redefining the document opening', () => {
    const input = gpl
      .replace(gplSection13, agplSection13)
      .replace(
        'TERMS AND CONDITIONS',
        'For comparison, see GNU Affero General Public License version 3.\n\n' +
          'TERMS AND CONDITIONS',
      )

    expect(detectGnuFamilyConflict(input, licenses)).toBeDefined()
  })

  it('ignores one foreign-family network interaction sentence', () => {
    const sentence =
      'If the Program as you received it is intended to interact with users through a computer network, and if, in the version you received, any user interacting with the Program was given an opportunity to request transmission to that user of the Program’s complete source code, you must not remove that facility from your modified version of the Program.'
    const input = gpl.replace(
      '14. Revised Versions of this License.',
      sentence + '\n\n14. Revised Versions of this License.',
    )

    expect(input).toContain(sentence)
    expect(detectGnuFamilyConflict(input, licenses)).toBeUndefined()
  })

  it('ignores a short foreign-family terms quotation', () => {
    const quotation = agplSection13.split(/\s+/).slice(0, 18).join(' ')
    const input = gpl.replace(
      '14. Revised Versions of this License.',
      quotation + '\n\n14. Revised Versions of this License.',
    )

    expect(input).toContain(quotation)
    expect(detectGnuFamilyConflict(input, licenses)).toBeUndefined()
  })

  it('uses the last trustworthy opening before the document end', () => {
    const prefix =
      'GNU Affero General Public License version 3\n\n' +
      'Third-party notices\n\n'
    const hybrid = gpl.replace(gplSection13, agplSection13)
    const conflict = detectGnuFamilyConflict(prefix + hybrid, licenses)

    expect(conflict?.primaryFamily).toBe('GPL')
    expect(conflict?.relatedFamily).toBe('AGPL')
    expect(conflict?.documentStart).toBe(prefix.length)
  })

  it('does not merge separate GNU license documents or third-party excerpts', () => {
    const concatenated = gpl + '\n\n' + agpl
    const incompleteFirstDocument =
      gpl.replace('END OF TERMS AND CONDITIONS', '') + '\n\n' + agpl
    const thirdPartyExcerpt =
      gpl + '\n\nThird-party notices\n\n' + agplSection13

    expect(detectGnuFamilyConflict(concatenated, licenses)).toBeUndefined()
    expect(
      detectGnuFamilyConflict(incompleteFirstDocument, licenses),
    ).toBeUndefined()
    expect(detectGnuFamilyConflict(thirdPartyExcerpt, licenses)).toBeUndefined()
  })

  it('does not assign one identity to multiple GNU documents', () => {
    const analysis = analyzeGnuFamilyConflict(`${gpl}\n\n${agpl}`, licenses)

    expect(analysis.conflict).toBeUndefined()
    expect(analysis.documentIdentity).toBeUndefined()
  })

  it('keeps a multi-document conflict identity scoped to the conflict', () => {
    const conflictingGpl = gpl.replace(
      'GNU GENERAL PUBLIC LICENSE',
      'GNU AFFERO GENERAL PUBLIC LICENSE',
    )
    const analysis = analyzeGnuFamilyConflict(
      `${conflictingGpl}\n\n${agpl}`,
      licenses,
    )

    expect(analysis.conflict?.documentIdentity).toMatchObject({
      declaredFamily: 'GPL',
      conflictingAnchors: ['title'],
    })
    expect(analysis.conflict?.hasMultipleGnuDocuments).toBe(true)
    expect(analysis.documentIdentity).toBeUndefined()
  })

  it('prefers cross-family evidence across conflicting documents', () => {
    const unresolvedGpl = gpl.replace('1. Source Code.', '1. The Source Code.')
    const crossFamilyGpl = gpl.replace(gplSection13, agplSection13)

    for (const input of [
      `${unresolvedGpl}\n\n${crossFamilyGpl}`,
      `${crossFamilyGpl}\n\n${unresolvedGpl}`,
    ]) {
      const analysis = analyzeGnuFamilyConflict(input, licenses)

      expect(analysis.conflict).toMatchObject({
        reasons: ['foreign-terms'],
        aggregateReasons: ['unresolved-identity-anchors', 'foreign-terms'],
        affectedLicenseIds: [
          'GPL-3.0-only',
          'GPL-3.0-or-later',
          'AGPL-3.0-only',
          'AGPL-3.0-or-later',
        ],
        hasMultipleGnuDocuments: true,
        hasMultipleGnuConflicts: true,
      })
      expect(analysis.documentIdentity).toBeUndefined()
    }
  })

  it('fails closed when bounded and unbounded conflicts are combined', () => {
    const boundedConflict = gpl.replace(gplSection13, agplSection13)
    const unboundedConflict = boundedConflict.slice(
      0,
      requiredIndex(boundedConflict, endMarker),
    )

    for (const input of [
      `${boundedConflict}\n\n${unboundedConflict}`,
      `${unboundedConflict}\n\n${boundedConflict}`,
      `${unboundedConflict}\n\n${boundedConflict.replace(
        'Preamble\n\n',
        `Preamble\n\n${endMarker}\n\n`,
      )}`,
    ]) {
      expect(analyzeGnuFamilyConflict(input, licenses)).toEqual({
        hasAmbiguousDocumentBoundary: true,
        hasPlausibleGnuDocument: true,
      })
    }
  })

  it('aggregates affected IDs across separate unresolved documents', () => {
    const unresolvedGpl = gpl.replace('1. Source Code.', '1. The Source Code.')
    const unresolvedAgpl = agpl.replace(
      '1. Source Code.',
      '1. The Source Code.',
    )

    for (const input of [
      `${unresolvedGpl}\n\n${unresolvedAgpl}`,
      `${unresolvedAgpl}\n\n${unresolvedGpl}`,
    ]) {
      const conflict = analyzeGnuFamilyConflict(input, licenses).conflict

      expect(conflict?.reasons).toEqual(['unresolved-identity-anchors'])
      expect(conflict?.aggregateReasons).toEqual([
        'unresolved-identity-anchors',
      ])
      expect(conflict?.hasMultipleGnuDocuments).toBe(true)
      expect(conflict?.hasMultipleGnuConflicts).toBe(true)
      expect([...(conflict?.affectedLicenseIds || [])].sort()).toEqual([
        'AGPL-3.0-only',
        'AGPL-3.0-or-later',
        'GPL-3.0-only',
        'GPL-3.0-or-later',
      ])
      expect(conflict?.conflictingDocuments).toHaveLength(2)
      const documentsByFamily = new Map(
        conflict?.conflictingDocuments?.map((document) => [
          document.primaryFamily,
          document,
        ]),
      )
      expect(documentsByFamily.get('GPL')?.affectedLicenseIds).toEqual([
        'GPL-3.0-only',
        'GPL-3.0-or-later',
      ])
      expect(documentsByFamily.get('AGPL')?.affectedLicenseIds).toEqual([
        'AGPL-3.0-only',
        'AGPL-3.0-or-later',
      ])
      expect(
        input.slice(
          documentsByFamily.get('GPL')?.documentStart,
          documentsByFamily.get('GPL')?.termsStart,
        ),
      ).toContain('GNU GENERAL PUBLIC LICENSE')
      expect(
        input.slice(
          documentsByFamily.get('AGPL')?.documentStart,
          documentsByFamily.get('AGPL')?.termsStart,
        ),
      ).toContain('GNU AFFERO GENERAL PUBLIC LICENSE')
    }
  })

  it('does not let an unterminated short decoy hide a bounded conflict', () => {
    const decoy =
      'GNU General Public License version 3\n\n' + 'TERMS AND CONDITIONS\n\n'
    const boundedConflict = gpl.replace(gplSection13, agplSection13)
    const analysis = analyzeGnuFamilyConflict(decoy + boundedConflict, licenses)

    expect(analysis.conflict).toMatchObject({
      reasons: ['foreign-terms'],
      affectedLicenseIds: [
        'GPL-3.0-only',
        'GPL-3.0-or-later',
        'AGPL-3.0-only',
        'AGPL-3.0-or-later',
      ],
    })
  })

  it('selects equal-priority unresolved evidence independently of order', () => {
    const unresolvedSection0 = gpl.replace(
      '1. Source Code.',
      '1. The Source Code.',
    )
    const unresolvedSection14 = gpl.replace(
      '15. Disclaimer of Warranty.',
      '15. Warranty Disclaimer.',
    )
    const forward = analyzeGnuFamilyConflict(
      `${unresolvedSection0}\n\n${unresolvedSection14}`,
      licenses,
    )
    const reverse = analyzeGnuFamilyConflict(
      `${unresolvedSection14}\n\n${unresolvedSection0}`,
      licenses,
    )

    expect(forward.conflict).toBeDefined()
    expect(reverse.conflict).toBeDefined()
    expect(forward.conflict?.documentIdentity).toEqual(
      reverse.conflict?.documentIdentity,
    )
    expect(forward.conflict?.identityConflict).toEqual(
      reverse.conflict?.identityConflict,
    )
    expect(forward.conflict?.affectedLicenseIds).toEqual(
      reverse.conflict?.affectedLicenseIds,
    )
  })

  it('does not count a short decoy as a second conflict document', () => {
    const decoy =
      'GNU General Public License version 3\n\n' +
      'TERMS AND CONDITIONS\n\n' +
      'END OF TERMS AND CONDITIONS\n\n'
    const conflictingGpl = gpl.replace(
      'GNU GENERAL PUBLIC LICENSE',
      'GNU AFFERO GENERAL PUBLIC LICENSE',
    )
    const analysis = analyzeGnuFamilyConflict(decoy + conflictingGpl, licenses)

    expect(analysis.conflict).toBeDefined()
    expect(analysis.conflict?.hasMultipleGnuDocuments).toBeUndefined()
    expect(analysis.documentIdentity).toEqual(
      analysis.conflict?.documentIdentity,
    )
  })

  it('fails closed without a trustworthy GNU document opening', () => {
    const hybrid = gpl
      .replace(gplSection13, agplSection13)
      .replace(/^GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n\n/, '')
      .replace(
        'Copyright © 2007 Free Software Foundation, Inc. <https://fsf.org/>\n\n',
        '',
      )
      .replace('\nPreamble\n', '\n')

    expect(detectGnuFamilyConflict(hybrid, licenses)).toBeUndefined()
  })

  it('tolerates formatting and a small wording change in the foreign section', () => {
    const changedSection = agplSection13
      .replace(/\n/g, '\r\n')
      .replace(
        'interacting with it remotely through a computer network',
        'interacting with it remotely over a computer network',
      )
    const conflict = detectGnuFamilyConflict(
      gpl.replace(gplSection13, changedSection),
      licenses,
    )

    expect(conflict?.relatedFamily).toBe('AGPL')
  })

  it('does not reuse an index for a different license array', () => {
    const incompleteLicenses = licenses.filter(
      (entry) => entry.licenseId !== 'AGPL-3.0-or-later',
    )
    const hybrid = gpl.replace(gplSection13, agplSection13)

    expect(detectGnuFamilyConflict(hybrid, incompleteLicenses)).toBeUndefined()
    expect(detectGnuFamilyConflict(hybrid, licenses)).toBeDefined()
  })

  it('fails closed when -only and -or-later source texts diverge', () => {
    const divergentLicenses = licenses.map((entry) =>
      entry.licenseId === 'AGPL-3.0-or-later'
        ? { ...entry, text: entry.text + '\nVariant-specific wording.\n' }
        : entry,
    )
    const hybrid = gpl.replace(gplSection13, agplSection13)

    expect(detectGnuFamilyConflict(hybrid, divergentLicenses)).toBeUndefined()
  })
})
