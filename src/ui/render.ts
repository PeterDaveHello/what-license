import { maxDiffResults } from '../core/constants'
import type {
  DiffSegment,
  GnuIdentityAnchor,
  MatchResponse,
  MatchResult,
} from '../core/types'

interface DiffLoaders {
  loadDiff?: (result: MatchResult, index: number) => string | undefined
  loadDiffSegments?: (
    result: MatchResult,
    index: number,
  ) => DiffSegment[] | undefined
}

export type RenderOptions = DiffLoaders | (() => Promise<DiffLoaders>)

function element<K extends keyof HTMLElementTagNameMap>(
  tagName: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tagName)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function formatScore(value: number): string {
  return Math.floor(value * 1000) / 10 + '%'
}

function formatIdentityAnchors(anchors: GnuIdentityAnchor[]): string {
  const labels: Record<GnuIdentityAnchor, string> = {
    title: 'Title',
    'section-0': 'Section 0',
    'section-14': 'Section 14',
  }
  return anchors.map((anchor) => labels[anchor]).join(', ')
}

function licenseDetailsUrl(result: MatchResult): string | undefined {
  for (const candidate of result.seeAlso || []) {
    try {
      const url = new URL(candidate)
      if (url.protocol === 'https:') return url.href
    } catch {
      // Ignore malformed generated metadata and use the SPDX fallback below.
    }
  }
  if (!/^[A-Za-z0-9.+-]+$/.test(result.licenseId)) return undefined
  return `https://spdx.org/licenses/${encodeURIComponent(result.licenseId)}.html`
}

function hasTextSimilarityScore(result: MatchResult): boolean {
  return result.scoreIsSynthetic === false
}

function confidenceClass(confidence: MatchResult['confidence']): string {
  if (confidence === 'Exact')
    return 'bg-emerald-100 text-emerald-900 border-emerald-300'
  if (confidence === 'Likely') return 'bg-sky-100 text-sky-900 border-sky-300'
  if (confidence === 'Possible')
    return 'bg-amber-100 text-amber-900 border-amber-300'
  return 'bg-stone-100 text-stone-800 border-stone-300'
}

function pill(
  text: string,
  className = 'bg-white text-stone-700 border-stone-300',
): HTMLElement {
  return element(
    'span',
    'inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-semibold ' +
      className,
    text,
  )
}

function metadata(label: string, value: string, wrap = false): HTMLElement {
  const wrapper = element('div', 'min-w-0')
  wrapper.append(
    element(
      'div',
      'text-xs font-semibold uppercase tracking-wide text-stone-500',
      label,
    ),
    element('span', 'sr-only', ': '),
    element(
      'div',
      `${wrap ? 'break-words' : 'truncate'} text-sm font-medium text-stone-900`,
      value,
    ),
  )
  return wrapper
}

function diffSegmentNode(segment: DiffSegment): HTMLElement | Text {
  if (segment.type === 'equal') {
    return document.createTextNode(segment.text)
  }

  const node = document.createElement(segment.type === 'insert' ? 'ins' : 'del')
  node.className =
    segment.type === 'insert'
      ? 'rounded bg-emerald-100 px-1 font-medium text-emerald-900 no-underline'
      : 'rounded bg-red-100 px-1 font-medium text-red-900 line-through'
  node.textContent = (segment.type === 'insert' ? '+ ' : '- ') + segment.text
  return node
}

function renderDiffSummary(
  container: HTMLElement,
  segments?: DiffSegment[],
  fallbackText = '',
): boolean {
  container.replaceChildren()
  if (segments && segments.length > 0) {
    for (const [index, segment] of segments.entries()) {
      if (index > 0) container.append(document.createTextNode(' '))
      container.append(diffSegmentNode(segment))
    }
    return segments.some((segment) => segment.type !== 'equal')
  }
  container.textContent = fallbackText
  return false
}

function resultCard(
  result: MatchResult,
  index: number,
  options: RenderOptions,
  gnuReviewLabel?: string,
  copyBlockedReason?: string,
): HTMLElement {
  const card = element(
    'article',
    'rounded-lg border border-stone-200 bg-white p-4 shadow-sm',
  )
  const header = element(
    'div',
    'flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between',
  )
  const titleGroup = element('div', 'min-w-0')
  const title = element('h3', 'text-lg font-semibold text-stone-950')
  const detailsUrl = licenseDetailsUrl(result)
  if (detailsUrl) {
    const link = element(
      'a',
      'break-words underline decoration-dotted underline-offset-2 hover:decoration-solid',
      result.name,
    )
    link.href = detailsUrl
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.setAttribute('aria-label', `${result.name} (opens in a new tab)`)
    title.append(link)
  } else {
    title.classList.add('break-words')
    title.textContent = result.name
  }
  titleGroup.append(
    title,
    element('p', 'mt-1 text-sm text-stone-600', result.explanation),
  )

  const copyButton = element(
    'button',
    'inline-flex w-full shrink-0 items-center justify-center rounded-md border border-stone-300 bg-white px-3 py-2 text-sm font-semibold text-stone-800 hover:bg-stone-50 aria-disabled:cursor-not-allowed aria-disabled:bg-stone-100 aria-disabled:text-stone-500 aria-disabled:hover:bg-stone-100 disabled:cursor-not-allowed disabled:bg-stone-100 disabled:text-stone-500 sm:w-auto',
    'Copy SPDX ID',
  )
  copyButton.type = 'button'
  const copyControls = element('div', 'w-full shrink-0 sm:w-auto sm:text-right')
  copyControls.append(copyButton)
  if (copyBlockedReason) {
    const reasonId = `copy-unavailable-${index}`
    copyButton.setAttribute('aria-disabled', 'true')
    copyButton.setAttribute('aria-describedby', reasonId)
    const reason = element(
      'p',
      'mt-1 max-w-48 text-xs font-medium text-red-700',
      copyBlockedReason,
    )
    reason.id = reasonId
    copyControls.append(reason)
  } else {
    copyButton.dataset.copy = result.licenseId
  }
  header.append(titleGroup, copyControls)

  const pills = element('div', 'mt-4 flex flex-wrap gap-2')
  pills.append(
    pill(result.licenseId, 'bg-stone-950 text-white border-stone-950'),
    pill(result.confidence, confidenceClass(result.confidence)),
    pill(result.inputType),
  )
  if (result.flags.isOsiApproved)
    pills.append(
      pill('OSI approved', 'bg-emerald-50 text-emerald-900 border-emerald-200'),
    )
  if (result.flags.isFsfLibre)
    pills.append(
      pill('FSF libre', 'bg-indigo-50 text-indigo-900 border-indigo-200'),
    )
  if (result.flags.needsManualReview)
    pills.append(
      pill('Manual review', 'bg-amber-50 text-amber-900 border-amber-200'),
    )
  if (gnuReviewLabel)
    pills.append(pill(gnuReviewLabel, 'bg-red-50 text-red-900 border-red-200'))
  if (result.flags.isDeprecated || result.flags.isLegacyId)
    pills.append(
      pill('Legacy warning', 'bg-red-50 text-red-900 border-red-200'),
    )

  card.append(header, pills)
  if (hasTextSimilarityScore(result)) {
    const scores = element('div', 'mt-4 grid gap-3 sm:grid-cols-3')
    scores.append(
      metadata('Text similarity (F1)', formatScore(result.score.f1)),
      metadata('Precision', formatScore(result.score.precision)),
      metadata('Recall', formatScore(result.score.recall)),
    )
    card.append(scores)
  }

  const hasEagerDiff =
    result.diff !== undefined || result.diffSegments !== undefined
  const hasVisibleEagerDiff = Boolean(
    result.diff || (result.diffSegments && result.diffSegments.length > 0),
  )
  const canLoadLazyDiff =
    !hasEagerDiff &&
    (typeof options === 'function' ||
      Boolean(options.loadDiff || options.loadDiffSegments)) &&
    (index < maxDiffResults || Boolean(gnuReviewLabel))
  if (hasVisibleEagerDiff || canLoadLazyDiff) {
    const details = element(
      'details',
      'mt-4 rounded-md border border-stone-200 bg-stone-50 p-3',
    )
    const diffText = element(
      'div',
      'diff-text mt-2 text-sm leading-7 text-stone-700',
    )
    diffText.setAttribute('aria-live', 'off')
    const diffLegend = element(
      'p',
      'mt-2 text-xs text-stone-600',
      'Green text is in the matched license; red text is extra in the input.',
    )
    diffLegend.hidden = !renderDiffSummary(
      diffText,
      result.diffSegments,
      result.diff || '',
    )
    let loadStarted = false
    function abandonInactiveLoad(): boolean {
      if (
        typeof options !== 'function' ||
        (details.isConnected && details.open)
      )
        return false
      loadStarted = false
      return true
    }
    details.addEventListener('toggle', async () => {
      if (!details.open || !canLoadLazyDiff || loadStarted) return
      loadStarted = true
      try {
        const loaders =
          typeof options === 'function' ? await options() : options
        if (abandonInactiveLoad()) return
        const segments = loaders.loadDiffSegments?.(result, index)
        diffLegend.hidden = !renderDiffSummary(
          diffText,
          segments,
          segments && segments.length > 0
            ? ''
            : loaders.loadDiff?.(result, index) || 'No diff summary available.',
        )
      } catch {
        if (abandonInactiveLoad()) return
        diffText.textContent = 'Unable to load diff summary.'
      }
    })
    details.append(
      element(
        'summary',
        'cursor-pointer text-sm font-semibold text-stone-800',
        'Diff summary',
      ),
      diffLegend,
      diffText,
    )
    card.append(details)
  }

  return card
}

export function renderResponse(
  container: HTMLElement,
  response: MatchResponse,
  options: RenderOptions = {},
): void {
  container.replaceChildren()
  const gnuFamilyConflicts = (response.conflicts || []).filter(
    (conflict) => conflict.code === 'gnu-family-conflict',
  )
  const hasGnuFamilyConflict = gnuFamilyConflicts.length > 0
  const hasGnuIdentityMismatch = Boolean(
    response.gnuIdentity &&
    response.gnuIdentity.declaredFamily !== response.gnuIdentity.closestFamily,
  )
  const gnuFamilyConflict = gnuFamilyConflicts[0]
  const hasGnuIdentityAnchorConflict = Boolean(
    gnuFamilyConflict?.reasons.includes('conflicting-identity-anchors'),
  )
  const hasUnresolvedGnuIdentityAnchors = Boolean(
    gnuFamilyConflict?.reasons.includes('unresolved-identity-anchors'),
  )
  const hasUncorroboratedGnuIdentityAnchor = Boolean(
    gnuFamilyConflict?.reasons.includes('uncorroborated-identity-anchor'),
  )
  const hasGnuIdentityEvidenceIssue =
    hasGnuIdentityAnchorConflict ||
    hasUnresolvedGnuIdentityAnchors ||
    hasUncorroboratedGnuIdentityAnchor
  const hasDeclaredIdentityMismatch = Boolean(
    gnuFamilyConflict?.reasons.includes('declared-identity-mismatch'),
  )
  const hasForeignGnuFamilyTerms = Boolean(
    gnuFamilyConflict?.reasons.includes('foreign-terms'),
  )
  const hasCrossFamilyGnuIssue =
    hasGnuIdentityAnchorConflict ||
    hasDeclaredIdentityMismatch ||
    hasUncorroboratedGnuIdentityAnchor ||
    hasForeignGnuFamilyTerms
  const hasAggregateGnuReview = Boolean(
    gnuFamilyConflict?.hasMultipleGnuConflicts,
  )
  const conflictScopedGnuIdentity = gnuFamilyConflict?.hasMultipleGnuDocuments
    ? gnuFamilyConflict.documentIdentity
    : undefined
  const displayedGnuIdentity = response.gnuIdentity || conflictScopedGnuIdentity
  const hasConflictScopedGnuIdentity = Boolean(
    !response.gnuIdentity && conflictScopedGnuIdentity,
  )
  const showGnuIdentity = Boolean(
    displayedGnuIdentity &&
    (hasGnuIdentityMismatch ||
      hasGnuIdentityEvidenceIssue ||
      hasDeclaredIdentityMismatch),
  )
  const status = element(
    'div',
    hasGnuFamilyConflict
      ? 'rounded-lg border border-red-300 bg-red-50 p-4'
      : hasGnuIdentityMismatch
        ? 'rounded-lg border border-amber-300 bg-amber-50 p-4'
        : 'rounded-lg border border-stone-200 bg-white p-4 shadow-sm',
  )
  status.append(
    element(
      'p',
      'text-sm font-semibold text-stone-950',
      hasGnuFamilyConflict
        ? 'Manual review required'
        : hasGnuIdentityMismatch
          ? 'GNU license identity detected'
          : response.message,
    ),
    element(
      'p',
      'mt-1 text-sm text-stone-600',
      'Input type: ' + response.inputType,
    ),
  )
  if (displayedGnuIdentity && showGnuIdentity) {
    const identity = displayedGnuIdentity
    const identitySummary = element(
      'div',
      'mt-3 grid gap-3 border-y border-stone-200 py-3 sm:grid-cols-2',
    )
    identitySummary.append(
      metadata(
        hasConflictScopedGnuIdentity
          ? hasGnuIdentityAnchorConflict
            ? 'Conflicting document majority'
            : hasUnresolvedGnuIdentityAnchors
              ? 'Conflicting document resolved identity anchors'
              : identity.declaredTermsAreCanonical
                ? 'Conflicting document identity'
                : 'Conflicting document declared identity (unverified)'
          : hasGnuIdentityAnchorConflict
            ? 'Majority identity anchors'
            : hasUnresolvedGnuIdentityAnchors
              ? 'Resolved identity anchors'
              : identity.declaredTermsAreCanonical
                ? 'Document identity'
                : 'Declared identity (unverified)',
        identity.declaredFamily +
          '-3.0' +
          (hasGnuIdentityEvidenceIssue
            ? ` (${formatIdentityAnchors(identity.identityAnchors)})`
            : ''),
        true,
      ),
      metadata(
        hasConflictScopedGnuIdentity
          ? 'Conflicting document closest full license text'
          : 'Closest full license text',
        identity.closestFamily + '-3.0',
        true,
      ),
    )
    status.append(identitySummary)
    if (hasGnuIdentityEvidenceIssue && gnuFamilyConflict?.identityConflict) {
      const evidence = gnuFamilyConflict.identityConflict
      const dissentingFamily =
        identity.declaredFamily === 'AGPL' ? 'GPL' : 'AGPL'
      const dissentingAnchors =
        dissentingFamily === 'AGPL' ? evidence.agplAnchors : evidence.gplAnchors
      if (hasGnuIdentityAnchorConflict && dissentingAnchors.length > 0) {
        status.append(
          element(
            'p',
            'mt-3 text-sm font-medium text-red-900',
            'Dissenting identity evidence - ' +
              `${dissentingFamily}-3.0: ${formatIdentityAnchors(dissentingAnchors)}`,
          ),
        )
      }
      if (evidence.ambiguousAnchors.length > 0) {
        status.append(
          element(
            'p',
            'mt-3 text-sm font-medium text-red-900',
            'Unresolved identity anchors: ' +
              formatIdentityAnchors(evidence.ambiguousAnchors),
          ),
        )
      }
    }
    if (
      hasGnuIdentityMismatch &&
      identity.declaredTermsAreCanonical &&
      !hasGnuIdentityEvidenceIssue
    ) {
      status.append(
        element(
          'p',
          'mt-3 text-sm font-medium text-amber-900',
          `The formal terms match ${identity.declaredFamily}-3.0; ` +
            'candidate order follows the document identity.',
        ),
      )
    }
  }
  if (
    !displayedGnuIdentity &&
    hasGnuIdentityEvidenceIssue &&
    gnuFamilyConflict?.identityConflict
  ) {
    const evidence = gnuFamilyConflict.identityConflict
    const identitySummary = element(
      'div',
      'mt-3 grid gap-3 border-y border-stone-200 py-3 sm:grid-cols-2',
    )
    identitySummary.append(
      metadata(
        'GPL-3.0 identity evidence',
        formatIdentityAnchors(evidence.gplAnchors) || 'None',
        true,
      ),
      metadata(
        'AGPL-3.0 identity evidence',
        formatIdentityAnchors(evidence.agplAnchors) || 'None',
        true,
      ),
    )
    status.append(identitySummary)
    if (evidence.ambiguousAnchors.length > 0) {
      status.append(
        element(
          'p',
          'mt-3 text-sm font-medium text-red-900',
          'Unresolved identity anchors: ' +
            formatIdentityAnchors(evidence.ambiguousAnchors),
        ),
      )
    }
  }
  if (
    gnuFamilyConflict?.hasMultipleGnuDocuments &&
    (gnuFamilyConflict.hasMultipleGnuConflicts ||
      showGnuIdentity ||
      (hasGnuIdentityEvidenceIssue && gnuFamilyConflict.identityConflict))
  ) {
    status.append(
      element(
        'p',
        'mt-3 text-sm font-medium text-red-900',
        gnuFamilyConflict.hasMultipleGnuConflicts
          ? 'Multiple GNU license documents require review. The selected ' +
              'conflict is representative; all affected candidates remain ' +
              'blocked.'
          : 'Multiple GNU license documents were detected; this identity ' +
              'evidence applies only to the conflicting document.',
      ),
    )
  }
  if (response.spdxExpression) {
    // Avoid costly ligature shaping for long SPDX punctuation runs.
    status.append(
      element(
        'p',
        'mt-2 break-words text-sm text-stone-700 [font-variant-ligatures:none]',
        'SPDX expression: ' + response.spdxExpression,
      ),
    )
  }
  if (response.legacyAlias) {
    status.append(
      element(
        'p',
        'mt-2 text-sm font-medium text-amber-800',
        response.legacyAlias.message,
      ),
    )
  }
  for (const conflict of response.conflicts || []) {
    status.append(
      element('p', 'mt-2 text-sm font-medium text-red-800', conflict.message),
    )
  }
  container.append(status)

  if (response.results.length === 0) return

  const gnuFamilyConflictIds = new Set(
    gnuFamilyConflicts.flatMap((conflict) => conflict.affectedLicenseIds),
  )
  const list = element('div', 'mt-4 grid gap-4')
  response.results.forEach((result, index) => {
    const hasResultFamilyConflict = gnuFamilyConflictIds.has(result.licenseId)
    const gnuReviewLabel = hasResultFamilyConflict
      ? hasAggregateGnuReview
        ? 'GNU review required'
        : hasCrossFamilyGnuIssue
          ? 'GNU family conflict'
          : 'GNU identity unresolved'
      : undefined
    const isOppositeCanonicalGnuFamily = Boolean(
      response.gnuIdentity?.declaredTermsAreCanonical &&
      hasGnuIdentityMismatch &&
      result.licenseId.startsWith(response.gnuIdentity.closestFamily + '-3.0-'),
    )
    const copyBlockedReason = hasResultFamilyConflict
      ? hasAggregateGnuReview
        ? 'Unavailable until all GNU license conflicts are reviewed.'
        : hasCrossFamilyGnuIssue
          ? 'Unavailable until the GNU family conflict is resolved.'
          : 'Unavailable until the GNU license identity is resolved.'
      : result.flags.copyBlockReason === 'conflicting-project-declarations'
        ? 'Unavailable until the conflicting project declarations are resolved.'
        : result.confidence === 'Unknown'
          ? 'Unavailable because this candidate is below the confidence threshold.'
          : isOppositeCanonicalGnuFamily && response.gnuIdentity
            ? `Unavailable because the formal terms identify ${response.gnuIdentity.declaredFamily}-3.0.`
            : undefined
    list.append(
      resultCard(result, index, options, gnuReviewLabel, copyBlockedReason),
    )
  })
  container.append(list)
}
