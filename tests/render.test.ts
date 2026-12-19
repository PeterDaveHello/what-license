import { describe, expect, it, vi } from 'vitest'
import { renderResponse } from '../src/ui/render'
import { rankLicenses } from '../src/core/rank'
import { licenses } from '../src/data/licenses.generated'
import { conflictingDeclarations } from './fixtures/declaration-scope'
import type { LicenseConflict, MatchResult } from '../src/core/types'
import {
  bindFileDrop,
  droppedFileEmptyMessage,
  inputNotTextMessage,
  multipleFilesDroppedMessage,
  unableToReadDroppedFileMessage,
} from '../src/ui/file-drop'

function textFile(text: string): File {
  return new File([text], 'LICENSE', { type: 'text/plain' })
}

function arrayBufferFromBytes(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return buffer
}

function bytesFile(bytes: Uint8Array): File {
  return new File([arrayBufferFromBytes(bytes)], 'LICENSE')
}

function delayedTextFile(text: Promise<string>): {
  size: number
  arrayBuffer: () => Promise<ArrayBuffer>
} {
  return {
    size: 1,
    arrayBuffer: async () =>
      arrayBufferFromBytes(new TextEncoder().encode(await text)),
  }
}

describe('response rendering', () => {
  it('blocks disputed declarations, not manual review itself', () => {
    const root = document.createElement('div')
    const response = rankLicenses(conflictingDeclarations[1][1], licenses, {
      includeDiffs: false,
    })
    renderResponse(root, response)
    expect(root.querySelector('[data-copy]')).toBeNull()
    const button = root.querySelector('button[aria-disabled="true"]')
    expect(button?.textContent).toBe('Copy SPDX ID')
    expect(
      root.querySelector('#' + button?.getAttribute('aria-describedby'))
        ?.textContent,
    ).toMatch(/conflicting project declarations/i)
    const legacy = rankLicenses('GPL-2.0', licenses, { includeDiffs: false })
    expect(legacy.results[0].flags.needsManualReview).toBe(true)
    renderResponse(root, legacy)
    expect(root.querySelector('[data-copy="GPL-2.0-only"]')).not.toBeNull()
  })

  it('renders unsupported SPDX-like input without injecting expression HTML', () => {
    const root = document.createElement('div')
    renderResponse(root, {
      inputType: 'spdx-expression',
      spdxExpression: 'MIT <script>alert(1)</script>',
      legacyAlias: {
        legacyId: 'GPL-2.0',
        candidates: ['GPL-2.0-only', 'GPL-2.0-or-later'],
        message: 'GPL-2.0 is a legacy SPDX ID.',
      },
      results: [],
      message: 'Unknown: unsupported SPDX expression.',
    })
    expect(root.querySelector('script')).toBeNull()
    expect(root.textContent).toContain('MIT <script>alert(1)</script>')
    expect(root.textContent).toContain('GPL-2.0 is a legacy SPDX ID.')
  })

  it('renders result details and diffs without injecting HTML', () => {
    const root = document.createElement('div')
    renderResponse(root, {
      inputType: 'license-notice',
      results: [
        {
          licenseId: 'MIT" data-x="<script>alert(1)</script>',
          name: 'MIT <img src=x onerror=alert(1)>',
          confidence: 'Likely',
          inputType: 'license-notice',
          score: { f1: 0.9, precision: 0.9, recall: 0.9 },
          scoreIsSynthetic: false,
          flags: {
            isDeprecated: false,
            isOsiApproved: false,
            isFsfLibre: true,
            needsManualReview: false,
            isLegacyId: false,
          },
          explanation: '<script>alert(2)</script>',
          seeAlso: [],
          diff: '<img src=x onerror=alert(3)>',
        },
      ],
      message: 'Ranked <script>alert(4)</script>',
    })

    expect(root.querySelector('script')).toBeNull()
    expect(root.querySelector('img')).toBeNull()
    expect(root.querySelector('[onerror]')).toBeNull()
    expect(root.textContent).toContain('license-notice')
    expect(root.textContent).toContain('FSF libre')
    expect(root.textContent).toContain('<img src=x onerror=alert(3)>')
  })

  it('does not display scores below one as 100%', () => {
    const root = document.createElement('div')
    renderResponse(root, {
      inputType: 'full-license-text',
      results: [
        {
          licenseId: 'MIT',
          name: 'MIT License',
          confidence: 'Likely',
          inputType: 'full-license-text',
          score: { f1: 0.9995, precision: 0.8999, recall: 1 },
          scoreIsSynthetic: false,
          flags: {
            isDeprecated: false,
            isOsiApproved: true,
            needsManualReview: false,
          },
          explanation: 'Most distinctive license shingles match this license.',
          seeAlso: [],
        },
      ],
      message: 'License candidates ranked by shingle F1 score.',
    })

    const scoreValues = Array.from(
      root.querySelectorAll('article > .mt-4.grid > div > .truncate'),
    ).map((node) => node.textContent)
    expect(scoreValues).toEqual(['99.9%', '89.9%', '100%'])
  })

  it('links license details without showing synthetic similarity scores', () => {
    const root = document.createElement('div')
    renderResponse(root, {
      inputType: 'spdx-expression',
      results: [
        {
          licenseId: 'MIT',
          name: 'MIT License',
          confidence: 'Exact',
          inputType: 'spdx-expression',
          score: { f1: 1, precision: 1, recall: 1 },
          scoreIsSynthetic: true,
          flags: {
            isDeprecated: false,
            isOsiApproved: true,
            needsManualReview: false,
          },
          explanation: 'The input contains a matching SPDX license identifier.',
          seeAlso: [
            'javascript:alert(1)',
            'http://opensource.org/licenses/MIT',
            'https://opensource.org/license/mit/',
          ],
        },
        {
          licenseId: 'WTFPL',
          name: 'Do What The F*ck You Want To Public License',
          confidence: 'Likely',
          inputType: 'license-header',
          score: { f1: 1, precision: 1, recall: 1 },
          scoreIsSynthetic: true,
          flags: {
            isDeprecated: false,
            isOsiApproved: false,
            needsManualReview: false,
          },
          explanation:
            'The wording matches a license notice or header, not a complete license text.',
          seeAlso: ['http://www.wtfpl.net/about/'],
        },
      ],
      message: 'SPDX license identifier detected.',
    })

    const links = Array.from(root.querySelectorAll('article h3 a'))
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      'https://opensource.org/license/mit/',
      'https://spdx.org/licenses/WTFPL.html',
    ])
    expect(
      links.every(
        (link) =>
          link.getAttribute('target') === '_blank' &&
          link.getAttribute('rel') === 'noopener noreferrer',
      ),
    ).toBe(true)
    expect(links.map((link) => link.getAttribute('aria-label'))).toEqual([
      'MIT License (opens in a new tab)',
      'Do What The F*ck You Want To Public License (opens in a new tab)',
    ])
    expect(links.every((link) => link.classList.contains('underline'))).toBe(
      true,
    )
    expect(root.textContent).not.toContain('Text similarity (F1)')
    expect(root.textContent).not.toContain('Precision')
    expect(root.textContent).not.toContain('Recall')
  })

  it('shows measured similarity scores regardless of the input classification', () => {
    const root = document.createElement('div')
    renderResponse(root, {
      inputType: 'license-header',
      results: [
        {
          licenseId: 'MIT',
          name: 'MIT License',
          confidence: 'Possible',
          inputType: 'license-header',
          score: { f1: 0.75, precision: 0.6, recall: 1 },
          scoreIsSynthetic: false,
          flags: {
            isDeprecated: false,
            isOsiApproved: true,
            needsManualReview: false,
          },
          explanation:
            'Some license shingles match, but confidence is limited.',
          seeAlso: [],
        },
      ],
      message: 'License candidates ranked by shingle F1 score.',
    })

    expect(root.textContent).toContain('Text similarity (F1)')
    expect(root.textContent).toContain('75%')
    expect(root.textContent).toContain('Precision')
    expect(root.textContent).toContain('60%')
    expect(root.textContent).toContain('Recall')
    expect(root.textContent).toContain('100%')
  })

  it('renders diff segments with semantic insertions and deletions', () => {
    const root = document.createElement('div')
    renderResponse(root, {
      inputType: 'full-license-text',
      results: [
        {
          licenseId: 'MIT',
          name: 'MIT License',
          confidence: 'Likely',
          inputType: 'full-license-text',
          score: { f1: 0.99, precision: 0.99, recall: 0.99 },
          scoreIsSynthetic: false,
          flags: {
            isDeprecated: false,
            isOsiApproved: true,
            needsManualReview: false,
            isLegacyId: false,
          },
          explanation: 'Most distinctive license shingles match this license.',
          seeAlso: [],
          diff: '+ employer - organization',
          diffSegments: [
            { type: 'equal', text: 'You should also get your' },
            { type: 'insert', text: 'employer' },
            { type: 'delete', text: 'organization' },
          ],
        },
      ],
      message: 'License candidates ranked by shingle F1 score.',
    })

    expect(root.querySelector('ins')?.textContent).toBe('+ employer')
    expect(root.querySelector('del')?.textContent).toBe('- organization')
    expect(root.querySelector('ins')?.className).toContain('emerald')
    expect(root.querySelector('del')?.className).toContain('red')
    expect(root.textContent).toContain(
      'Green text is in the matched license; red text is extra in the input.',
    )
  })

  it('renders GNU family conflicts and disables only affected copy buttons', () => {
    const root = document.createElement('div')
    renderResponse(root, {
      inputType: 'full-license-text',
      gnuIdentity: {
        declaredFamily: 'GPL',
        identityAnchors: ['title', 'section-0', 'section-14'],
        closestFamily: 'GPL',
        declaredTermsAreCanonical: false,
      },
      conflicts: [
        {
          code: 'gnu-family-conflict',
          primaryFamily: 'GPL',
          relatedFamily: 'AGPL',
          version: '3.0',
          reasons: ['foreign-terms'],
          affectedLicenseIds: ['GPL-3.0-only', 'AGPL-3.0-only'],
          message:
            'Conflicting GPL-3.0 and AGPL-3.0 terms were detected; the input is not a standard text for either license.',
        },
      ],
      results: [
        {
          licenseId: 'GPL-3.0-only',
          name: 'GNU General Public License v3.0 only',
          confidence: 'Possible',
          inputType: 'full-license-text',
          score: { f1: 0.98, precision: 0.98, recall: 0.98 },
          scoreIsSynthetic: false,
          flags: {
            isDeprecated: false,
            isOsiApproved: true,
            isFsfLibre: true,
            needsManualReview: true,
          },
          explanation: 'The text contains conflicting GNU family terms.',
          seeAlso: [],
        },
        {
          licenseId: 'MIT',
          name: 'MIT License',
          confidence: 'Possible',
          inputType: 'full-license-text',
          score: { f1: 0.7, precision: 0.7, recall: 0.7 },
          scoreIsSynthetic: false,
          flags: {
            isDeprecated: false,
            isOsiApproved: true,
            needsManualReview: true,
          },
          explanation: 'Manual confirmation is required.',
          seeAlso: [],
        },
      ],
      message: 'Conflicting GNU license family terms detected.',
    })

    expect(root.textContent).toContain('GNU family conflict')
    expect(root.textContent).toContain('Manual review required')
    expect(root.textContent).not.toContain('Declared identity')
    expect(root.textContent).not.toContain('Closest full license text')
    expect(root.textContent).toContain(
      'Unavailable until the GNU family conflict is resolved.',
    )
    expect(root.textContent).toContain(
      'the input is not a standard text for either license',
    )
    const buttons = root.querySelectorAll<HTMLButtonElement>('button')
    expect(buttons[0]?.disabled).toBe(false)
    expect(buttons[0]?.getAttribute('aria-disabled')).toBe('true')
    expect(buttons[0]?.dataset.copy).toBeUndefined()
    const reasonId = buttons[0]?.getAttribute('aria-describedby')
    expect(reasonId).toBeTruthy()
    expect(root.querySelector(`#${reasonId}`)?.textContent).toContain(
      'GNU family conflict',
    )
    expect(buttons[0]?.hasAttribute('title')).toBe(false)
    document.body.append(root)
    buttons[0]?.focus()
    expect(document.activeElement).toBe(buttons[0])
    root.remove()
    expect(buttons[1]?.disabled).toBe(false)
    expect(buttons[1]?.dataset.copy).toBe('MIT')
  })

  it('does not offer Copy for an Unknown candidate', () => {
    const root = document.createElement('div')
    renderResponse(root, {
      inputType: 'mixed-license-text',
      results: [
        {
          licenseId: 'AGPL-3.0-only',
          name: 'GNU Affero General Public License v3.0 only',
          confidence: 'Unknown',
          inputType: 'mixed-license-text',
          score: { f1: 0.84, precision: 0.82, recall: 0.86 },
          scoreIsSynthetic: false,
          flags: {
            isDeprecated: false,
            isOsiApproved: true,
            isFsfLibre: true,
            needsManualReview: false,
          },
          explanation: 'This candidate is below the confidence threshold.',
          seeAlso: [],
        },
      ],
      message: 'License candidates ranked by shingle F1 score.',
    })

    const button = root.querySelector<HTMLButtonElement>('button')
    expect(button?.disabled).toBe(false)
    expect(button?.getAttribute('aria-disabled')).toBe('true')
    expect(button?.dataset.copy).toBeUndefined()
    expect(root.textContent).toContain(
      'Unavailable because this candidate is below the confidence threshold.',
    )
  })

  it('separates GNU document identity from full-text similarity', () => {
    const root = document.createElement('div')
    const results: MatchResult[] = [
      {
        licenseId: 'AGPL-3.0-only',
        name: 'GNU Affero General Public License v3.0 only',
        confidence: 'Possible',
        inputType: 'full-license-text',
        score: { f1: 0.915, precision: 0.9, recall: 0.93 },
        scoreIsSynthetic: false,
        flags: {
          isDeprecated: false,
          isOsiApproved: true,
          isFsfLibre: true,
          needsManualReview: true,
        },
        explanation: 'Manual confirmation is required.',
        seeAlso: [],
      },
      {
        licenseId: 'GPL-3.0-only',
        name: 'GNU General Public License v3.0 only',
        confidence: 'Possible',
        inputType: 'full-license-text',
        score: { f1: 0.984, precision: 0.98, recall: 0.99 },
        scoreIsSynthetic: false,
        flags: {
          isDeprecated: false,
          isOsiApproved: true,
          isFsfLibre: true,
          needsManualReview: true,
        },
        explanation: 'Manual confirmation is required.',
        seeAlso: [],
      },
    ]

    renderResponse(root, {
      inputType: 'full-license-text',
      gnuIdentity: {
        declaredFamily: 'AGPL',
        identityAnchors: ['title', 'section-0', 'section-14'],
        closestFamily: 'GPL',
        declaredTermsAreCanonical: true,
      },
      results,
      message:
        'License candidates ranked by declared GNU identity and shingle F1 score.',
    })

    expect(root.textContent).toContain('GNU license identity detected')
    expect(root.textContent).toContain('Document identity: AGPL-3.0')
    expect(root.textContent).toContain('Closest full license text: GPL-3.0')
    expect(root.textContent).not.toContain('98.4% text similarity')
    expect(root.textContent).toContain(
      'The formal terms match AGPL-3.0; candidate order follows the document identity.',
    )
    expect(root.textContent).toContain('Text similarity (F1)')
    expect(root.querySelector<HTMLButtonElement>('button')?.dataset.copy).toBe(
      'AGPL-3.0-only',
    )
    const buttons = root.querySelectorAll<HTMLButtonElement>('button')
    expect(buttons[1]?.disabled).toBe(false)
    expect(buttons[1]?.getAttribute('aria-disabled')).toBe('true')
    expect(buttons[1]?.dataset.copy).toBeUndefined()
    expect(root.textContent).toContain(
      'Unavailable because the formal terms identify AGPL-3.0.',
    )
    expect(root.textContent).not.toContain('GNU family conflict')
  })

  it('hides redundant GNU identity metadata for a canonical same-family match', () => {
    const root = document.createElement('div')
    renderResponse(root, {
      inputType: 'full-license-text',
      gnuIdentity: {
        declaredFamily: 'GPL',
        identityAnchors: ['title', 'section-0', 'section-14'],
        closestFamily: 'GPL',
        declaredTermsAreCanonical: true,
      },
      results: [],
      message: 'License candidates ranked by shingle F1 score.',
    })

    expect(root.textContent).not.toContain('Document identity')
    expect(root.textContent).not.toContain('Closest full license text')
  })

  it('qualifies unresolved GNU identity evidence', () => {
    const root = document.createElement('div')
    renderResponse(root, {
      inputType: 'full-license-text',
      gnuIdentity: {
        declaredFamily: 'AGPL',
        identityAnchors: ['title', 'section-0', 'section-14'],
        closestFamily: 'GPL',
        declaredTermsAreCanonical: false,
      },
      conflicts: [
        {
          code: 'gnu-family-conflict',
          primaryFamily: 'GPL',
          relatedFamily: 'AGPL',
          version: '3.0',
          reasons: ['declared-identity-mismatch'],
          affectedLicenseIds: ['GPL-3.0-only', 'AGPL-3.0-only'],
          message:
            'The document declares AGPL-3.0, but its formal terms do not match the canonical license text; manual review is required.',
        },
      ],
      results: [],
      message: 'GNU license identity requires manual review.',
    })

    expect(root.textContent).toContain(
      'Declared identity (unverified): AGPL-3.0',
    )
    expect(root.textContent).toContain('formal terms do not match')
    expect(root.textContent).not.toContain('distinctive')
  })

  it('qualifies a conflict-scoped declared identity as unverified', () => {
    const root = document.createElement('div')
    renderResponse(root, {
      inputType: 'full-license-text',
      conflicts: [
        {
          code: 'gnu-family-conflict',
          primaryFamily: 'GPL',
          relatedFamily: 'AGPL',
          version: '3.0',
          reasons: ['declared-identity-mismatch'],
          affectedLicenseIds: ['GPL-3.0-only', 'AGPL-3.0-only'],
          documentIdentity: {
            declaredFamily: 'AGPL',
            identityAnchors: ['title', 'section-0', 'section-14'],
            closestFamily: 'GPL',
            declaredTermsAreCanonical: false,
          },
          hasMultipleGnuDocuments: true,
          message:
            'The document declares AGPL-3.0, but its formal terms do not match the canonical license text. Manual review is required.',
        },
      ],
      results: [],
      message: 'GNU license identity requires manual review.',
    })

    expect(root.textContent).toContain(
      'Conflicting document declared identity (unverified): AGPL-3.0',
    )
    expect(root.textContent).toContain(
      'Multiple GNU license documents were detected; this identity evidence applies only to the conflicting document.',
    )
    expect(root.textContent).not.toContain(
      'Conflicting document identity: AGPL-3.0',
    )
  })

  it('explains aggregate candidates from multiple conflicting documents', () => {
    const root = document.createElement('div')
    renderResponse(root, {
      inputType: 'mixed-license-text',
      conflicts: [
        {
          code: 'gnu-family-conflict',
          primaryFamily: 'AGPL',
          relatedFamily: 'GPL',
          version: '3.0',
          reasons: ['foreign-terms'],
          aggregateReasons: ['unresolved-identity-anchors', 'foreign-terms'],
          affectedLicenseIds: [
            'AGPL-3.0-only',
            'AGPL-3.0-or-later',
            'GPL-3.0-only',
            'GPL-3.0-or-later',
          ],
          hasMultipleGnuDocuments: true,
          hasMultipleGnuConflicts: true,
          message:
            'At least one GNU license document contains identity anchors that ' +
            'could not be resolved. At least one GNU license document contains ' +
            'conflicting GPL-3.0 and AGPL-3.0 terms. Manual review is required.',
        },
      ],
      results: [
        {
          licenseId: 'GPL-3.0-only',
          name: 'GNU General Public License v3.0 only',
          confidence: 'Possible',
          inputType: 'mixed-license-text',
          score: { f1: 0.99, precision: 0.99, recall: 0.99 },
          scoreIsSynthetic: false,
          flags: {
            isDeprecated: false,
            isOsiApproved: true,
            isFsfLibre: true,
            needsManualReview: true,
          },
          explanation:
            'One or more GNU license identity anchors could not be resolved.',
          seeAlso: [],
        },
      ],
      message: 'GNU license identity requires manual review.',
    })

    expect(root.textContent).toContain(
      'Multiple GNU license documents require review. The selected conflict is representative; all affected candidates remain blocked.',
    )
    expect(root.textContent).toContain(
      'At least one GNU license document contains identity anchors that could not be resolved.',
    )
    expect(root.textContent).toContain(
      'At least one GNU license document contains conflicting GPL-3.0 and AGPL-3.0 terms.',
    )
    expect(root.textContent).toContain('GNU review required')
    expect(root.textContent).toContain(
      'Unavailable until all GNU license conflicts are reviewed.',
    )
    expect(root.textContent).not.toContain(
      'Unavailable until the GNU family conflict is resolved.',
    )
  })

  it('labels the winning side when GNU identity anchors disagree', () => {
    const root = document.createElement('div')
    renderResponse(root, {
      inputType: 'full-license-text',
      gnuIdentity: {
        declaredFamily: 'GPL',
        identityAnchors: ['section-0', 'section-14'],
        conflictingAnchors: ['title'],
        closestFamily: 'AGPL',
        declaredTermsAreCanonical: true,
      },
      conflicts: [
        {
          code: 'gnu-family-conflict',
          primaryFamily: 'GPL',
          relatedFamily: 'AGPL',
          version: '3.0',
          reasons: ['conflicting-identity-anchors'],
          affectedLicenseIds: ['GPL-3.0-only', 'AGPL-3.0-only'],
          identityConflict: {
            agplAnchors: ['title'],
            gplAnchors: ['section-0', 'section-14'],
            ambiguousAnchors: [],
          },
          message:
            'The document contains conflicting GPL-3.0 and AGPL-3.0 identity evidence. Manual review is required.',
        },
      ],
      results: [],
      message: 'GNU license identity requires manual review.',
    })

    expect(root.textContent).toContain(
      'Majority identity anchors: GPL-3.0 (Section 0, Section 14)',
    )
    expect(root.textContent).toContain(
      'Dissenting identity evidence - AGPL-3.0: Title',
    )
    expect(root.textContent).toContain(
      'conflicting GPL-3.0 and AGPL-3.0 identity evidence',
    )
    expect(root.textContent).not.toContain(
      'candidate order follows the document identity',
    )
  })

  it('does not label unresolved GNU identity anchors as dissenting', () => {
    const root = document.createElement('div')
    renderResponse(root, {
      inputType: 'full-license-text',
      gnuIdentity: {
        declaredFamily: 'GPL',
        identityAnchors: ['title', 'section-14'],
        conflictingAnchors: ['section-0'],
        closestFamily: 'GPL',
        declaredTermsAreCanonical: false,
      },
      conflicts: [
        {
          code: 'gnu-family-conflict',
          primaryFamily: 'GPL',
          relatedFamily: 'AGPL',
          version: '3.0',
          reasons: ['unresolved-identity-anchors'],
          affectedLicenseIds: ['GPL-3.0-only'],
          identityConflict: {
            agplAnchors: [],
            gplAnchors: ['title', 'section-14'],
            ambiguousAnchors: ['section-0'],
          },
          message:
            'One or more GNU license identity anchors could not be resolved. Manual review is required.',
        },
      ],
      results: [],
      message: 'GNU license identity requires manual review.',
    })

    expect(root.textContent).toContain(
      'Resolved identity anchors: GPL-3.0 (Title, Section 14)',
    )
    expect(root.textContent).toContain('Unresolved identity anchors: Section 0')
    expect(root.textContent).not.toContain('Dissenting identity evidence')
    expect(root.textContent).not.toContain(
      'conflicting GPL-3.0 and AGPL-3.0 identity evidence',
    )
  })

  it('blocks copying when an uncorroborated opening title names another family', () => {
    const root = document.createElement('div')
    renderResponse(root, {
      inputType: 'full-license-text',
      conflicts: [
        {
          code: 'gnu-family-conflict',
          primaryFamily: 'GPL',
          relatedFamily: 'AGPL',
          version: '3.0',
          reasons: ['uncorroborated-identity-anchor'],
          affectedLicenseIds: ['GPL-3.0-only', 'AGPL-3.0-only'],
          identityConflict: {
            agplAnchors: ['title'],
            gplAnchors: [],
            ambiguousAnchors: [],
          },
          message:
            'One identity anchor names AGPL-3.0, but the formal terms are closest to GPL-3.0 and do not corroborate that identity. Manual review is required.',
        },
      ],
      results: [
        {
          licenseId: 'GPL-3.0-only',
          name: 'GNU General Public License v3.0 only',
          confidence: 'Possible',
          inputType: 'full-license-text',
          score: { f1: 0.99, precision: 0.99, recall: 0.99 },
          scoreIsSynthetic: false,
          flags: {
            isDeprecated: false,
            isOsiApproved: true,
            isFsfLibre: true,
            needsManualReview: true,
          },
          explanation:
            'The formal terms are closest to GPL-3.0, but the only identity anchor names AGPL-3.0 without corroborating evidence.',
          seeAlso: [],
        },
      ],
      message: 'GNU license identity requires manual review.',
    })

    expect(root.textContent).toContain('GPL-3.0 identity evidence: None')
    expect(root.textContent).toContain('AGPL-3.0 identity evidence: Title')
    expect(root.textContent).toContain('GNU family conflict')
    expect(root.textContent).toContain(
      'Unavailable until the GNU family conflict is resolved.',
    )
    const button = root.querySelector<HTMLButtonElement>('button')
    expect(button?.getAttribute('aria-disabled')).toBe('true')
    expect(button?.dataset.copy).toBeUndefined()
  })

  it('scopes a known identity majority to its conflicting document', () => {
    const root = document.createElement('div')
    renderResponse(root, {
      inputType: 'full-license-text',
      conflicts: [
        {
          code: 'gnu-family-conflict',
          primaryFamily: 'GPL',
          relatedFamily: 'AGPL',
          version: '3.0',
          reasons: ['conflicting-identity-anchors'],
          affectedLicenseIds: ['GPL-3.0-only', 'AGPL-3.0-only'],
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
          hasMultipleGnuDocuments: true,
          message:
            'The document contains conflicting GPL-3.0 and AGPL-3.0 identity evidence. Manual review is required.',
        },
      ],
      results: [],
      message: 'GNU license identity requires manual review.',
    })

    expect(root.textContent).toContain(
      'Conflicting document majority: GPL-3.0 (Section 0, Section 14)',
    )
    expect(root.textContent).toContain(
      'Conflicting document closest full license text: GPL-3.0',
    )
    expect(root.textContent).toContain(
      'Dissenting identity evidence - AGPL-3.0: Title',
    )
    expect(root.textContent).toContain(
      'Multiple GNU license documents were detected; this identity evidence applies only to the conflicting document.',
    )
    expect(root.textContent).not.toContain('GPL-3.0 identity evidence:')
  })

  it('shows both sides of tied GNU identity evidence', () => {
    const root = document.createElement('div')
    const conflict = {
      code: 'gnu-family-conflict',
      primaryFamily: 'GPL',
      relatedFamily: 'AGPL',
      version: '3.0',
      reasons: ['conflicting-identity-anchors'],
      affectedLicenseIds: ['GPL-3.0-only', 'AGPL-3.0-only'],
      identityConflict: {
        agplAnchors: ['title'],
        gplAnchors: ['section-0'],
        ambiguousAnchors: ['section-14'],
      },
      message:
        'The document contains conflicting GPL-3.0 and AGPL-3.0 identity evidence. Manual review is required.',
    } satisfies LicenseConflict
    renderResponse(root, {
      inputType: 'full-license-text',
      conflicts: [conflict],
      results: [],
      message: 'GNU license identity requires manual review.',
    })

    expect(root.textContent).toContain('GPL-3.0 identity evidence: Section 0')
    expect(root.textContent).toContain('AGPL-3.0 identity evidence: Title')
    expect(root.textContent).toContain(
      'Unresolved identity anchors: Section 14',
    )
    expect(root.textContent).not.toContain(
      'evidence applies only to the conflicting document',
    )

    const multiDocumentRoot = document.createElement('div')
    renderResponse(multiDocumentRoot, {
      inputType: 'full-license-text',
      conflicts: [{ ...conflict, hasMultipleGnuDocuments: true }],
      results: [],
      message: 'GNU license identity requires manual review.',
    })

    expect(multiDocumentRoot.textContent).toContain(
      'Multiple GNU license documents were detected; this identity evidence applies only to the conflicting document.',
    )
  })

  it('offers lazy diffs for every GNU family conflict candidate', () => {
    const root = document.createElement('div')
    const affectedLicenseIds = [
      'GPL-3.0-only',
      'GPL-3.0-or-later',
      'AGPL-3.0-only',
      'AGPL-3.0-or-later',
    ]
    const results: MatchResult[] = affectedLicenseIds.map((licenseId) => ({
      licenseId,
      name: licenseId,
      confidence: 'Possible',
      inputType: 'full-license-text',
      score: { f1: 0.9, precision: 0.9, recall: 0.9 },
      scoreIsSynthetic: false,
      flags: {
        isDeprecated: false,
        isOsiApproved: true,
        needsManualReview: true,
      },
      explanation: 'The text contains conflicting GNU family terms.',
      seeAlso: [],
    }))
    const loadDiffSegments = vi.fn(() => [
      { type: 'insert' as const, text: 'canonical text' },
      { type: 'delete' as const, text: 'input text' },
    ])

    renderResponse(
      root,
      {
        inputType: 'full-license-text',
        conflicts: [
          {
            code: 'gnu-family-conflict',
            primaryFamily: 'GPL',
            relatedFamily: 'AGPL',
            version: '3.0',
            reasons: ['foreign-terms'],
            affectedLicenseIds,
            message: 'Conflicting GNU family terms were detected.',
          },
        ],
        results,
        message: 'Conflicting GNU license family terms detected.',
      },
      { loadDiffSegments },
    )

    const details = root.querySelectorAll('details')
    expect(details).toHaveLength(4)
    details[3]!.open = true
    details[3]!.dispatchEvent(new Event('toggle'))
    expect(loadDiffSegments).toHaveBeenCalledWith(results[3], 3)
  })

  it('hides the color legend when there are no visible differences', () => {
    const root = document.createElement('div')
    renderResponse(root, {
      inputType: 'full-license-text',
      results: [
        {
          licenseId: 'MIT',
          name: 'MIT License',
          confidence: 'Exact',
          inputType: 'full-license-text',
          score: { f1: 1, precision: 1, recall: 1 },
          scoreIsSynthetic: false,
          flags: {
            isDeprecated: false,
            isOsiApproved: true,
            needsManualReview: false,
            isLegacyId: false,
          },
          explanation: 'The normalized text is an almost exact match.',
          seeAlso: [],
          diff: 'No material differences after normalization.',
          diffSegments: [
            {
              type: 'equal',
              text: 'No material differences after normalization.',
            },
          ],
        },
      ],
      message: 'License candidates ranked by shingle F1 score.',
    })

    const legend = Array.from(root.querySelectorAll('p')).find(
      (node) =>
        node.textContent ===
        'Green text is in the matched license; red text is extra in the input.',
    )
    expect(legend?.hidden).toBe(true)
  })

  it('loads lazy diffs only when details expand', () => {
    const root = document.createElement('div')
    const loadDiff = vi.fn(() => '<script>alert(5)</script>')
    const loadDiffSegments = vi.fn(() => [
      { type: 'insert' as const, text: '<script>alert(5)</script>' },
      { type: 'delete' as const, text: 'removed text' },
    ])
    renderResponse(
      root,
      {
        inputType: 'full-license-text',
        results: [
          {
            licenseId: 'MIT',
            name: 'MIT License',
            confidence: 'Likely',
            inputType: 'full-license-text',
            score: { f1: 0.99, precision: 0.99, recall: 0.99 },
            scoreIsSynthetic: false,
            flags: {
              isDeprecated: false,
              isOsiApproved: true,
              needsManualReview: false,
              isLegacyId: false,
            },
            explanation:
              'Most distinctive license shingles match this license.',
            seeAlso: [],
          },
        ],
        message: 'License candidates ranked by shingle F1 score.',
      },
      { loadDiff, loadDiffSegments },
    )

    expect(loadDiff).not.toHaveBeenCalled()
    expect(loadDiffSegments).not.toHaveBeenCalled()
    const details = root.querySelector('details')
    expect(details).not.toBeNull()
    details!.open = true
    details!.dispatchEvent(new Event('toggle'))
    details!.dispatchEvent(new Event('toggle'))

    expect(loadDiff).not.toHaveBeenCalled()
    expect(loadDiffSegments).toHaveBeenCalledTimes(1)
    expect(root.querySelector('script')).toBeNull()
    expect(root.querySelector('ins')?.textContent).toBe(
      '+ <script>alert(5)</script>',
    )
    expect(root.querySelector('del')?.textContent).toBe('- removed text')
  })

  it('uses lazy diff text when lazy diff segments are empty', () => {
    const root = document.createElement('div')
    const loadDiff = vi.fn(() => '<script>alert(5)</script>')
    const loadDiffSegments = vi.fn(() => [])
    renderResponse(
      root,
      {
        inputType: 'full-license-text',
        results: [
          {
            licenseId: 'MIT',
            name: 'MIT License',
            confidence: 'Likely',
            inputType: 'full-license-text',
            score: { f1: 0.99, precision: 0.99, recall: 0.99 },
            scoreIsSynthetic: false,
            flags: {
              isDeprecated: false,
              isOsiApproved: true,
              needsManualReview: false,
              isLegacyId: false,
            },
            explanation:
              'Most distinctive license shingles match this license.',
            seeAlso: [],
          },
        ],
        message: 'License candidates ranked by shingle F1 score.',
      },
      { loadDiff, loadDiffSegments },
    )

    const details = root.querySelector('details')
    expect(details).not.toBeNull()
    details!.open = true
    details!.dispatchEvent(new Event('toggle'))

    expect(loadDiffSegments).toHaveBeenCalledTimes(1)
    expect(loadDiff).toHaveBeenCalledTimes(1)
    expect(root.querySelector('script')).toBeNull()
    expect(root.textContent).toContain('<script>alert(5)</script>')
  })

  it('shows a fallback when lazy diff loaders return no content', () => {
    const root = document.createElement('div')
    const loadDiff = vi.fn(() => undefined)
    const loadDiffSegments = vi.fn(() => undefined)
    renderResponse(
      root,
      {
        inputType: 'full-license-text',
        results: [
          {
            licenseId: 'MIT',
            name: 'MIT License',
            confidence: 'Likely',
            inputType: 'full-license-text',
            score: { f1: 0.99, precision: 0.99, recall: 0.99 },
            scoreIsSynthetic: false,
            flags: {
              isDeprecated: false,
              isOsiApproved: true,
              needsManualReview: false,
              isLegacyId: false,
            },
            explanation:
              'Most distinctive license shingles match this license.',
            seeAlso: [],
          },
        ],
        message: 'License candidates ranked by shingle F1 score.',
      },
      { loadDiff, loadDiffSegments },
    )

    const details = root.querySelector('details')
    expect(details).not.toBeNull()
    details!.open = true
    details!.dispatchEvent(new Event('toggle'))
    details!.dispatchEvent(new Event('toggle'))

    expect(loadDiffSegments).toHaveBeenCalledTimes(1)
    expect(loadDiff).toHaveBeenCalledTimes(1)
    expect(root.querySelector('.diff-text')?.getAttribute('aria-live')).toBe(
      'off',
    )
    expect(root.textContent).toContain('No diff summary available.')
    expect(
      Array.from(root.querySelectorAll('p')).find((node) =>
        node.textContent?.startsWith('Green text'),
      )?.hidden,
    ).toBe(true)
  })

  it('does not render lazy diff details when eager diff segments are empty', () => {
    const root = document.createElement('div')
    const loadDiff = vi.fn(() => 'fallback diff')
    renderResponse(
      root,
      {
        inputType: 'full-license-text',
        results: [
          {
            licenseId: 'MIT',
            name: 'MIT License',
            confidence: 'Likely',
            inputType: 'full-license-text',
            score: { f1: 0.99, precision: 0.99, recall: 0.99 },
            scoreIsSynthetic: false,
            flags: {
              isDeprecated: false,
              isOsiApproved: true,
              needsManualReview: false,
              isLegacyId: false,
            },
            explanation:
              'Most distinctive license shingles match this license.',
            diffSegments: [],
            seeAlso: [],
          },
        ],
        message: 'License candidates ranked by shingle F1 score.',
      },
      { loadDiff },
    )

    expect(root.querySelector('details')).toBeNull()
    expect(loadDiff).not.toHaveBeenCalled()
    expect(root.textContent).not.toContain('fallback diff')
  })

  it('does not render diff details for empty eager diff segments without lazy loaders', () => {
    const root = document.createElement('div')
    renderResponse(root, {
      inputType: 'full-license-text',
      results: [
        {
          licenseId: 'MIT',
          name: 'MIT License',
          confidence: 'Likely',
          inputType: 'full-license-text',
          score: { f1: 0.99, precision: 0.99, recall: 0.99 },
          scoreIsSynthetic: false,
          flags: {
            isDeprecated: false,
            isOsiApproved: true,
            needsManualReview: false,
            isLegacyId: false,
          },
          explanation: 'Most distinctive license shingles match this license.',
          diffSegments: [],
          seeAlso: [],
        },
      ],
      message: 'License candidates ranked by shingle F1 score.',
    })

    expect(root.querySelector('details')).toBeNull()
  })

  it('does not retry lazy diff loading after a failure', () => {
    const root = document.createElement('div')
    const loadDiff = vi.fn(() => {
      throw new Error('Diff failed')
    })

    renderResponse(
      root,
      {
        inputType: 'full-license-text',
        results: [
          {
            licenseId: 'MIT',
            name: 'MIT License',
            confidence: 'Likely',
            inputType: 'full-license-text',
            score: { f1: 0.99, precision: 0.99, recall: 0.99 },
            scoreIsSynthetic: false,
            flags: {
              isDeprecated: false,
              isOsiApproved: true,
              needsManualReview: false,
              isLegacyId: false,
            },
            explanation:
              'Most distinctive license shingles match this license.',
            seeAlso: [],
          },
        ],
        message: 'License candidates ranked by shingle F1 score.',
      },
      { loadDiff },
    )

    const details = root.querySelector('details')
    expect(details).not.toBeNull()
    details!.open = true
    details!.dispatchEvent(new Event('toggle'))
    details!.open = false
    details!.dispatchEvent(new Event('toggle'))
    details!.open = true
    details!.dispatchEvent(new Event('toggle'))

    expect(loadDiff).toHaveBeenCalledTimes(1)
    expect(root.textContent).toContain('Unable to load diff summary.')
  })
})

describe('file drop handling', () => {
  it('clears drag highlighting after a file is dropped outside the target', () => {
    const target = document.createElement('div')
    const cleanup = bindFileDrop(
      target,
      () => undefined,
      () => undefined,
    )
    const dataTransfer = {
      types: ['Files'],
      files: [textFile('MIT text')],
    }
    const dragover = new Event('dragover', {
      bubbles: true,
      cancelable: true,
    })
    Object.defineProperty(dragover, 'dataTransfer', { value: dataTransfer })
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', { value: dataTransfer })

    target.dispatchEvent(dragover)
    expect(target.classList.contains('border-blue-500')).toBe(true)

    window.dispatchEvent(drop)
    expect(target.classList.contains('border-blue-500')).toBe(false)
    expect(target.classList.contains('bg-blue-50')).toBe(false)

    cleanup()
  })

  it('invalidates pending input before rejecting oversized drops', () => {
    const target = document.createElement('div')
    const calls: string[] = []
    const cleanup = bindFileDrop(
      target,
      () => calls.push('text'),
      () => calls.push('error'),
      () => calls.push('start'),
    )

    const event = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', {
      value: {
        types: ['Files'],
        files: [{ size: 1024 * 1024 + 1 }],
      },
    })

    target.dispatchEvent(event)

    expect(calls).toEqual(['start', 'error'])

    cleanup()
    const ignoredEvent = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(ignoredEvent, 'dataTransfer', {
      value: {
        types: ['Files'],
        files: [{ size: 1024 * 1024 + 1 }],
      },
    })

    target.dispatchEvent(ignoredEvent)

    expect(calls).toEqual(['start', 'error'])
  })

  it('does not invalidate pending input when a Files drop has no file', () => {
    const target = document.createElement('div')
    const calls: string[] = []
    const cleanup = bindFileDrop(
      target,
      () => calls.push('text'),
      () => calls.push('error'),
      () => calls.push('start'),
    )

    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', {
      value: {
        types: ['Files'],
        files: [],
      },
    })

    expect(target.dispatchEvent(drop)).toBe(false)
    expect(calls).toEqual([])

    cleanup()
  })

  it('handles drops with files even when the Files type is missing', async () => {
    const target = document.createElement('div')
    const calls: string[] = []
    const cleanup = bindFileDrop(
      target,
      (text) => calls.push('text:' + text),
      () => calls.push('error'),
      () => calls.push('start'),
    )

    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', {
      value: {
        types: [],
        files: [textFile('MIT text')],
      },
    })

    expect(target.dispatchEvent(drop)).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls).toEqual(['start', 'text:MIT text'])

    cleanup()
  })

  it('rejects drops with multiple files', () => {
    const target = document.createElement('div')
    const calls: string[] = []
    const cleanup = bindFileDrop(
      target,
      (text) => calls.push('text:' + text),
      (message) => calls.push('error:' + message),
      () => calls.push('start'),
    )

    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', {
      value: {
        types: ['Files'],
        files: [textFile('MIT'), textFile('Apache')],
      },
    })

    expect(target.dispatchEvent(drop)).toBe(false)
    expect(calls).toEqual(['start', 'error:' + multipleFilesDroppedMessage])

    cleanup()
  })

  it('uses a stable message for dropped-file read errors', async () => {
    const target = document.createElement('div')
    const calls: string[] = []
    const cleanup = bindFileDrop(
      target,
      (text) => calls.push('text:' + text),
      (message) => calls.push('error:' + message),
      () => calls.push('start'),
    )

    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', {
      value: {
        types: ['Files'],
        files: [
          {
            size: 1,
            arrayBuffer: () => Promise.reject(new Error('Read failed')),
          },
        ],
      },
    })

    expect(target.dispatchEvent(drop)).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls).toEqual(['start', 'error:' + unableToReadDroppedFileMessage])

    cleanup()
  })

  it('rejects empty dropped text files', async () => {
    const target = document.createElement('div')
    const calls: string[] = []
    const cleanup = bindFileDrop(
      target,
      (text) => calls.push('text:' + text),
      (message) => calls.push('error:' + message),
      () => calls.push('start'),
    )

    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', {
      value: {
        types: ['Files'],
        files: [textFile('')],
      },
    })

    expect(target.dispatchEvent(drop)).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls).toEqual(['start', 'error:' + droppedFileEmptyMessage])

    cleanup()
  })

  it('accepts common whitespace controls in dropped text files', async () => {
    const target = document.createElement('div')
    const calls: string[] = []
    const cleanup = bindFileDrop(
      target,
      (text) => calls.push('text:' + text),
      (message) => calls.push('error:' + message),
      () => calls.push('start'),
    )

    const text = 'MIT\fLicense\vText'
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', {
      value: {
        types: ['Files'],
        files: [textFile(text)],
      },
    })

    expect(target.dispatchEvent(drop)).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls).toEqual(['start', 'text:' + text])

    cleanup()
  })

  it('rejects dropped files that do not look like text', async () => {
    const target = document.createElement('div')
    const calls: string[] = []
    const cleanup = bindFileDrop(
      target,
      (text) => calls.push('text:' + text),
      (message) => calls.push('error:' + message),
      () => calls.push('start'),
    )

    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', {
      value: {
        types: ['Files'],
        files: [bytesFile(new Uint8Array([0, 1, 2, 3]))],
      },
    })

    expect(target.dispatchEvent(drop)).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls).toEqual(['start', 'error:' + inputNotTextMessage])

    cleanup()
  })

  it('rejects decoded UTF-16 control-character drops', async () => {
    const target = document.createElement('div')
    const calls: string[] = []
    const cleanup = bindFileDrop(
      target,
      (text) => calls.push('text:' + text),
      (message) => calls.push('error:' + message),
      () => calls.push('start'),
    )

    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', {
      value: {
        types: ['Files'],
        files: [bytesFile(new Uint8Array([1, 0, 2, 0, 3, 0, 4, 0]))],
      },
    })

    expect(target.dispatchEvent(drop)).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls).toEqual(['start', 'error:' + inputNotTextMessage])

    cleanup()
  })

  it('allows text drops with rare replacement characters', async () => {
    const target = document.createElement('div')
    const calls: string[] = []
    const cleanup = bindFileDrop(
      target,
      (text) => calls.push('text:' + text),
      (message) => calls.push('error:' + message),
      () => calls.push('start'),
    )

    const text =
      'Copyright 2026 Example ' + 'a'.repeat(200) + String.fromCharCode(65533)
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', {
      value: {
        types: ['Files'],
        files: [textFile(text)],
      },
    })

    expect(target.dispatchEvent(drop)).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls).toEqual(['start', 'text:' + text])

    cleanup()
  })

  it('rejects replacement-character-heavy drops by character count', async () => {
    const target = document.createElement('div')
    const calls: string[] = []
    const cleanup = bindFileDrop(
      target,
      (text) => calls.push('text:' + text),
      (message) => calls.push('error:' + message),
      () => calls.push('start'),
    )

    const text =
      String.fromCodePoint(0x1f600).repeat(100) +
      String.fromCharCode(65533) +
      String.fromCharCode(65533)
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', {
      value: {
        types: ['Files'],
        files: [textFile(text)],
      },
    })

    expect(target.dispatchEvent(drop)).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls).toEqual(['start', 'error:' + inputNotTextMessage])

    cleanup()
  })

  it('decodes BOM and inferred Unicode text drops before binary heuristics', async () => {
    const cases = [
      {
        label: 'UTF-16LE BOM',
        bytes: [
          0xff, 0xfe, 0x4d, 0, 0x49, 0, 0x54, 0, 0x20, 0, 0x74, 0, 0x65, 0,
          0x78, 0, 0x74, 0,
        ],
        expected: 'MIT text',
      },
      {
        label: 'UTF-16BE BOM',
        bytes: [
          0xfe, 0xff, 0, 0x4d, 0, 0x49, 0, 0x54, 0, 0x20, 0, 0x74, 0, 0x65, 0,
          0x78, 0, 0x74,
        ],
        expected: 'MIT text',
      },
      {
        label: 'BOM-less UTF-16LE',
        bytes: [0xff, 0, 0x4d, 0, 0x49, 0, 0x54, 0],
        expected: String.fromCharCode(0xff) + 'MIT',
      },
      {
        label: 'BOM-less UTF-16BE',
        bytes: [0, 0x4d, 0, 0x49, 0, 0x54],
        expected: 'MIT',
      },
      {
        label: 'UTF-8 BOM',
        bytes: [
          0xef, 0xbb, 0xbf, 0x4d, 0x49, 0x54, 0x20, 0x74, 0x65, 0x78, 0x74,
        ],
        expected: 'MIT text',
      },
    ]

    for (const testCase of cases) {
      const target = document.createElement('div')
      const calls: string[] = []
      const cleanup = bindFileDrop(
        target,
        (text) => calls.push('text:' + text),
        (message) => calls.push('error:' + message),
        () => calls.push('start'),
      )

      const drop = new Event('drop', { bubbles: true, cancelable: true })
      Object.defineProperty(drop, 'dataTransfer', {
        value: {
          types: ['Files'],
          files: [bytesFile(new Uint8Array(testCase.bytes))],
        },
      })

      expect(target.dispatchEvent(drop), testCase.label).toBe(false)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(calls, testCase.label).toEqual([
        'start',
        'text:' + testCase.expected,
      ])

      cleanup()
    }
  })

  it('ignores stale dropped-file reads', async () => {
    const target = document.createElement('div')
    const calls: string[] = []
    let activeRequestId = 0
    let resolveFirst: (text: string) => void = () => {}
    const firstText = new Promise<string>((resolve) => {
      resolveFirst = resolve
    })
    const cleanup = bindFileDrop(
      target,
      (text) => calls.push('text:' + text),
      (message) => calls.push('error:' + message),
      () => {
        activeRequestId += 1
        return activeRequestId
      },
      (requestId) => requestId === activeRequestId,
    )

    const firstDrop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(firstDrop, 'dataTransfer', {
      value: {
        types: ['Files'],
        files: [delayedTextFile(firstText)],
      },
    })
    const secondDrop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(secondDrop, 'dataTransfer', {
      value: {
        types: ['Files'],
        files: [textFile('new text')],
      },
    })

    target.dispatchEvent(firstDrop)
    target.dispatchEvent(secondDrop)
    await new Promise((resolve) => setTimeout(resolve, 0))
    resolveFirst('old text')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(calls).toEqual(['text:new text'])

    cleanup()
  })

  it('ignores pending dropped-file reads after cleanup', async () => {
    const target = document.createElement('div')
    const calls: string[] = []
    let resolveText: (text: string) => void = () => {}
    const pendingText = new Promise<string>((resolve) => {
      resolveText = resolve
    })
    const cleanup = bindFileDrop(
      target,
      (text) => calls.push('text:' + text),
      (message) => calls.push('error:' + message),
      () => {
        calls.push('start')
        return 1
      },
      () => true,
    )
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', {
      value: {
        types: ['Files'],
        files: [delayedTextFile(pendingText)],
      },
    })

    target.dispatchEvent(drop)
    cleanup()
    resolveText('late text')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(calls).toEqual(['start'])
  })

  it('allows non-file drags to use native browser behavior', () => {
    const target = document.createElement('div')
    const calls: string[] = []
    const cleanup = bindFileDrop(
      target,
      () => calls.push('text'),
      () => calls.push('error'),
      () => calls.push('start'),
    )

    const dragover = new Event('dragover', { bubbles: true, cancelable: true })
    Object.defineProperty(dragover, 'dataTransfer', {
      value: {
        types: ['text/plain'],
        files: [],
      },
    })
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', {
      value: {
        types: ['text/plain'],
        files: [],
      },
    })

    expect(target.dispatchEvent(dragover)).toBe(true)
    expect(target.classList.contains('border-blue-500')).toBe(false)
    expect(target.dispatchEvent(drop)).toBe(true)
    expect(calls).toEqual([])

    cleanup()
  })
})
