import type { LicenseEntry } from '../data/types'
import { tokenizeWords } from './normalize'
import { createShingles, scoreText, shinglesForInput } from './score'
import type {
  GnuConflictFamily,
  GnuDocumentIdentity,
  GnuFamilyConflictReason,
  GnuIdentityConflictEvidence,
  GnuIdentityAnchor,
  ScoreBreakdown,
} from './types'

export interface GnuFamilyConflictDetection {
  primaryFamily: GnuConflictFamily
  relatedFamily: GnuConflictFamily
  version: '3.0'
  reasons: [GnuFamilyConflictReason, ...GnuFamilyConflictReason[]]
  aggregateReasons?: [GnuFamilyConflictReason, ...GnuFamilyConflictReason[]]
  primaryLicenseIds: string[]
  relatedLicenseIds: string[]
  affectedLicenseIds: string[]
  primaryScore: ScoreBreakdown
  relatedScore: ScoreBreakdown
  foreignShingleHits: number
  foreignShingleCoverage: number
  longestForeignShingleRun: number
  documentIdentity?: GnuDocumentIdentity
  identityConflict?: GnuIdentityConflictEvidence
  hasMultipleGnuDocuments?: boolean
  hasMultipleGnuConflicts?: boolean
  conflictingDocuments?: GnuFamilyConflictDetection[]
  documentStart: number
  termsStart: number
  documentEnd: number
}

export interface GnuFamilyConflictAnalysis {
  conflict?: GnuFamilyConflictDetection
  documentIdentity?: GnuDocumentIdentity
  documentBounds?: { start: number; termsStart: number; end: number }
  hasAmbiguousDocumentBoundary: boolean
  hasPlausibleGnuDocument?: boolean
}

interface FamilyProfile {
  family: GnuConflictFamily
  representative: LicenseEntry
  documentText: string
  termsWords: string[]
  variantIds: string[]
  shingleCount: number
  orderedDistinctiveShingles: Array<string | undefined>
  distinctiveShingles: Set<string>
}

interface EvidenceIndex {
  agpl: FamilyProfile
  gpl: FamilyProfile
}

const gplVariantIds = ['GPL-3.0-only', 'GPL-3.0-or-later']
const agplVariantIds = ['AGPL-3.0-only', 'AGPL-3.0-or-later']
const conflictReasonRank = {
  'conflicting-identity-anchors': 0,
  'unresolved-identity-anchors': 1,
  'declared-identity-mismatch': 2,
  'uncorroborated-identity-anchor': 3,
  'foreign-terms': 4,
} satisfies Record<GnuFamilyConflictReason, number>
const conflictReasonOrder = (
  Object.keys(conflictReasonRank) as GnuFamilyConflictReason[]
).sort((left, right) => conflictReasonRank[left] - conflictReasonRank[right])
const termsStartMarker = 'TERMS AND CONDITIONS'
const termsEndMarker = 'END OF TERMS AND CONDITIONS'
const minimumHostF1 = 0.9
const minimumHostShingleHits = 5
const minimumForeignShingleHits = 22
const minimumForeignShingleCoverage = 0.55
const minimumForeignShingleRun = 8
const maximumDocumentExpansionFactor = 8
const maximumOpeningChainGap = 2_048
const evidenceIndexCache = new WeakMap<LicenseEntry[], EvidenceIndex>()
const commentShellPrefix = String.raw`[ \t]*(?:(?:\/\*+!?|\*+|\/\/+|#+|--+|;+)[ \t]*)?`
const commentShellSuffix = String.raw`[ \t]*(?:\*+\/[ \t]*)?`
const titleVersionGap = String.raw`(?:[ \t]+|[ \t]*(?:\r?\n${commentShellPrefix})+)`
const copyrightOpeningPattern =
  /copyright\s+(?:(?:©|\(c\))\s*)?2007\s+free\s+software\s+foundation/gi
// Reflowed titles need nearby copyright evidence to establish a document opening.
const reflowedTitleVersion =
  String.raw`[ \t]+version[ \t]+3(?:\.0)?\b(?:[ \t]*,[ \t]*[0-9]{1,2}[ \t]+[A-Za-z]+[ \t]+[0-9]{4})?[ \t]+` +
  `(?=${copyrightOpeningPattern.source})`
const titleOpeningPattern = new RegExp(
  `^${commentShellPrefix}gnu\\s+(?:affero\\s+)?general\\s+public\\s+license` +
    `${titleVersionGap}version\\s+3\\b|` +
    String.raw`\bgnu[ \t]+(?:affero[ \t]+)?general[ \t]+public[ \t]+license` +
    reflowedTitleVersion,
  'gim',
)
const lgplTitleLinePattern = new RegExp(
  String.raw`^${commentShellPrefix}gnu[ \t]+lesser[ \t]+general[ \t]+public[ \t]+license(?:[ \t]+version[ \t]+3(?:\.0)?\b(?:[ \t]*,[ \t]*(?:\r?\n${commentShellPrefix})?[0-9]{1,2}${titleVersionGap}[A-Za-z]+${titleVersionGap}[0-9]{4})?)?${commentShellSuffix}$|` +
    String.raw`\bgnu[ \t]+lesser[ \t]+general[ \t]+public[ \t]+license` +
    reflowedTitleVersion,
  'im',
)
const preambleOpeningPattern = new RegExp(
  `^${commentShellPrefix}preamble${commentShellSuffix}$`,
  'gim',
)
const termsOpeningPattern = new RegExp(
  `^${commentShellPrefix}terms\\s+and\\s+conditions${commentShellSuffix}$|` +
    String.raw`\bterms[ \t]+and[ \t]+conditions(?=[ \t]+0\.[ \t]+definitions\b)`,
  'gim',
)
const documentEndPattern = /end\s+of\s+terms\s+and\s+conditions/gi
const postTermsOpeningPattern = new RegExp(
  `^${commentShellPrefix}how\\s+to\\s+apply\\s+these\\s+terms\\s+to\\s+your\\s+new\\s+programs${commentShellSuffix}$`,
  'gim',
)
const maximumEndCandidates = 16

function termsText(text: string): string | undefined {
  const start = text.indexOf(termsStartMarker)
  if (start < 0) return undefined
  const end = text.indexOf(termsEndMarker, start + termsStartMarker.length)
  if (end < 0) return undefined
  return text.slice(start, end)
}

function documentText(text: string): string | undefined {
  const end = text.indexOf(termsEndMarker)
  if (end < 0) return undefined
  return text.slice(0, end + termsEndMarker.length)
}

function entriesForIds(
  licenses: LicenseEntry[],
  ids: string[],
): LicenseEntry[] | undefined {
  const byId = new Map(licenses.map((entry) => [entry.licenseId, entry]))
  const entries = ids.map((id) => byId.get(id))
  return entries.every((entry): entry is LicenseEntry => Boolean(entry))
    ? entries
    : undefined
}

function familyProfile(
  family: GnuConflictFamily,
  variants: LicenseEntry[],
  sibling: LicenseEntry,
): FamilyProfile | undefined {
  const representative = variants[0]
  const representativeTokens = tokenizeWords(representative.text)
  const variantsShareText = variants.every(
    (entry) =>
      tokenizeWords(entry.text).join(' ') === representativeTokens.join(' '),
  )
  if (!variantsShareText) return undefined

  const terms = termsText(representative.text)
  const canonicalDocument = documentText(representative.text)
  if (!terms || !canonicalDocument) return undefined

  const termsTokens = tokenizeWords(terms)
  const siblingShingles = createShingles(tokenizeWords(sibling.text))
  const orderedDistinctiveShingles: Array<string | undefined> = []
  const distinctiveShingles = new Set<string>()
  for (let index = 0; index <= termsTokens.length - 5; index += 1) {
    const shingle = termsTokens.slice(index, index + 5).join(' ')
    if (siblingShingles.has(shingle)) {
      orderedDistinctiveShingles.push(undefined)
      continue
    }
    orderedDistinctiveShingles.push(shingle)
    distinctiveShingles.add(shingle)
  }
  if (distinctiveShingles.size === 0) return undefined

  return {
    family,
    representative,
    documentText: canonicalDocument,
    termsWords: termsTokens,
    variantIds: variants.map((entry) => entry.licenseId),
    shingleCount: createShingles(tokenizeWords(canonicalDocument)).size,
    orderedDistinctiveShingles,
    distinctiveShingles,
  }
}

function evidenceIndexFor(licenses: LicenseEntry[]): EvidenceIndex | undefined {
  const cached = evidenceIndexCache.get(licenses)
  if (cached) return cached

  const gplVariants = entriesForIds(licenses, gplVariantIds)
  const agplVariants = entriesForIds(licenses, agplVariantIds)
  if (!gplVariants || !agplVariants) return undefined

  const gpl = familyProfile('GPL', gplVariants, agplVariants[0])
  const agpl = familyProfile('AGPL', agplVariants, gplVariants[0])
  if (!gpl || !agpl) return undefined

  const index = { agpl, gpl }
  evidenceIndexCache.set(licenses, index)
  return index
}

function foreignEvidence(
  inputShingles: Set<string>,
  profile: FamilyProfile,
): {
  hits: number
  coverage: number
  longestRun: number
} {
  const matched = new Set<string>()
  let currentRun = 0
  let longestRun = 0
  for (const shingle of profile.orderedDistinctiveShingles) {
    if (shingle && inputShingles.has(shingle)) {
      matched.add(shingle)
      currentRun += 1
      longestRun = Math.max(longestRun, currentRun)
    } else {
      currentRun = 0
    }
  }
  return {
    hits: matched.size,
    coverage: matched.size / profile.distinctiveShingles.size,
    longestRun,
  }
}

const identityPhrases = {
  title: {
    AGPL: 'gnu affero general public license version 3',
    GPL: 'gnu general public license version 3',
  },
  'section-0': {
    AGPL: 'this license refers to version 3 of the gnu affero general public license',
    GPL: 'this license refers to version 3 of the gnu general public license',
  },
  'section-14': {
    AGPL: 'the free software foundation may publish revised and or new versions of the gnu affero general public license',
    GPL: 'the free software foundation may publish revised and or new versions of the gnu general public license',
  },
} as const satisfies Record<
  GnuIdentityAnchor,
  Record<GnuConflictFamily, string>
>

const maximumIdentitySectionWords = 1_024
const maximumIdentitySectionRanges = 8

function containsWordSequence(words: string[], phrase: string): boolean {
  return wordSequenceStarts(words, phrase).length > 0
}

function wordSequenceStarts(words: string[], phrase: string): number[] {
  const expected = phrase.split(' ')
  if (expected.length > words.length) return []
  const starts: number[] = []
  for (let start = 0; start <= words.length - expected.length; start += 1) {
    if (expected.every((word, offset) => words[start + offset] === word)) {
      starts.push(start)
    }
  }
  return starts
}

function wordRangesBetweenPhrases(
  words: string[],
  startPhrase: string,
  endPhrase: string,
): string[][] | undefined {
  const starts = wordSequenceStarts(words, startPhrase)
  if (starts.length > maximumIdentitySectionRanges) return undefined
  const ends = wordSequenceStarts(words, endPhrase)
  let endIndex = 0
  const ranges: string[][] = []
  for (const start of starts) {
    while (ends[endIndex] !== undefined && ends[endIndex] <= start) {
      endIndex += 1
    }
    const rangeEnd = ends[endIndex] ?? words.length
    if (rangeEnd - start > maximumIdentitySectionWords) return undefined
    ranges.push(words.slice(start, rangeEnd))
  }
  return ranges
}

function identityFamilyForAnchor(
  words: string[],
  anchor: GnuIdentityAnchor,
): GnuConflictFamily | 'both' | undefined {
  const hasAgpl = containsWordSequence(words, identityPhrases[anchor].AGPL)
  const hasGpl = containsWordSequence(words, identityPhrases[anchor].GPL)
  if (hasAgpl && hasGpl) return 'both'
  if (!hasAgpl && !hasGpl) return undefined
  return hasAgpl ? 'AGPL' : 'GPL'
}

function identityFamilyForAnchorRanges(
  ranges: string[][],
  anchor: GnuIdentityAnchor,
): GnuConflictFamily | 'both' | undefined {
  let detected: GnuConflictFamily | undefined
  for (const words of ranges) {
    const family = identityFamilyForAnchor(words, anchor)
    if (family === 'both') return 'both'
    if (family && detected && family !== detected) return 'both'
    detected ||= family
  }
  return detected
}

interface DocumentIdentityEvidence extends GnuIdentityConflictEvidence {
  dualFamilyAnchors: GnuIdentityAnchor[]
  termsWords: string[]
  unresolvedAgplAnchors: GnuIdentityAnchor[]
  unresolvedGplAnchors: GnuIdentityAnchor[]
}

function titleIdentityWords(text: string): string[] {
  const words = tokenizeWords(text).slice(0, 40)
  // A title can name both families, but nearby prose is not title evidence.
  const title = words
    .join(' ')
    .match(
      /^gnu (?:affero )?general public license version 3(?: 0)?(?: (?:(?:and(?: or)?|or) )?gnu (?:affero )?general public license version 3(?: 0)?)*\b/,
    )
  return title ? title[0].split(' ') : []
}

function identityEvidenceForDocument(
  input: string,
  document: {
    start: number
    titleStart?: number
    termsStart: number
    end: number
  },
): DocumentIdentityEvidence {
  const titleWords = titleIdentityWords(
    input.slice(document.titleStart ?? document.start, document.termsStart),
  )
  const preTermsTitleWords = titleIdentityWords(
    input.slice(document.start, document.termsStart),
  )
  const termsWords = tokenizeWords(
    input.slice(document.termsStart, document.end),
  )
  const section0Ranges = wordRangesBetweenPhrases(
    termsWords,
    '0 definitions',
    '1 source code',
  )
  const section14Ranges = wordRangesBetweenPhrases(
    termsWords,
    '14 revised versions of this license',
    '15 disclaimer of warranty',
  )
  const agplAnchors: GnuIdentityAnchor[] = []
  const gplAnchors: GnuIdentityAnchor[] = []
  const ambiguousAnchors: GnuIdentityAnchor[] = []
  const dualFamilyAnchors: GnuIdentityAnchor[] = []
  const unresolvedAgplAnchors: GnuIdentityAnchor[] = []
  const unresolvedGplAnchors: GnuIdentityAnchor[] = []
  let detachedTitleFamily: GnuConflictFamily | 'both' | undefined
  const scopes: Array<[GnuIdentityAnchor, string[][] | undefined, string[]]> = [
    [
      'title',
      document.titleStart !== undefined &&
      document.titleStart !== document.start
        ? undefined
        : [preTermsTitleWords],
      titleWords,
    ],
    ['section-0', section0Ranges, termsWords],
    ['section-14', section14Ranges, termsWords],
  ]
  for (const [anchor, ranges, unresolvedScope] of scopes) {
    if (!ranges) {
      const unresolvedFamily = identityFamilyForAnchor(unresolvedScope, anchor)
      if (anchor === 'title') {
        detachedTitleFamily = unresolvedFamily
        continue
      }
      ambiguousAnchors.push(anchor)
      if (unresolvedFamily === 'AGPL' || unresolvedFamily === 'both') {
        unresolvedAgplAnchors.push(anchor)
      }
      if (unresolvedFamily === 'GPL' || unresolvedFamily === 'both') {
        unresolvedGplAnchors.push(anchor)
      }
      continue
    }
    const family = identityFamilyForAnchorRanges(ranges, anchor)
    if (family === 'AGPL') agplAnchors.push(anchor)
    if (family === 'GPL') gplAnchors.push(anchor)
    if (family === 'both') dualFamilyAnchors.push(anchor)
    const unresolvedFamily =
      anchor === 'title' || family
        ? undefined
        : identityFamilyForAnchor(termsWords, anchor)
    if (unresolvedFamily) {
      ambiguousAnchors.push(anchor)
      if (unresolvedFamily === 'AGPL' || unresolvedFamily === 'both') {
        unresolvedAgplAnchors.push(anchor)
      }
      if (unresolvedFamily === 'GPL' || unresolvedFamily === 'both') {
        unresolvedGplAnchors.push(anchor)
      }
    }
  }

  const detachedTitleIsCorroborated =
    (detachedTitleFamily === 'AGPL' &&
      agplAnchors.length > 0 &&
      gplAnchors.length === 0 &&
      dualFamilyAnchors.length === 0) ||
    (detachedTitleFamily === 'GPL' &&
      gplAnchors.length > 0 &&
      agplAnchors.length === 0 &&
      dualFamilyAnchors.length === 0)
  if (detachedTitleFamily && !detachedTitleIsCorroborated) {
    ambiguousAnchors.push('title')
    if (detachedTitleFamily === 'AGPL' || detachedTitleFamily === 'both') {
      unresolvedAgplAnchors.push('title')
    }
    if (detachedTitleFamily === 'GPL' || detachedTitleFamily === 'both') {
      unresolvedGplAnchors.push('title')
    }
  }

  return {
    agplAnchors,
    gplAnchors,
    ambiguousAnchors,
    dualFamilyAnchors,
    termsWords,
    unresolvedAgplAnchors,
    unresolvedGplAnchors,
  }
}

function isNestedInLgpl3Document(
  input: string,
  documentStart: number,
): boolean {
  const prefix = input.slice(0, documentStart)
  let openDocumentStart = 0
  for (const match of prefix.matchAll(
    /end\s+of\s+terms\s+and\s+conditions/gi,
  )) {
    openDocumentStart = (match.index ?? 0) + match[0].length
  }
  const openDocument = prefix.slice(openDocumentStart)
  const title = lgplTitleLinePattern.exec(openDocument)
  if (!title) return false
  const openDocumentWords = tokenizeWords(openDocument.slice(title.index))
  return (
    containsWordSequence(
      openDocumentWords.slice(0, 24),
      'gnu lesser general public license version 3',
    ) &&
    containsWordSequence(
      openDocumentWords,
      'this version of the gnu lesser general public license incorporates the terms and conditions of version 3 of the gnu general public license',
    ) &&
    containsWordSequence(openDocumentWords, '0 additional definitions')
  )
}

interface DeclaredIdentityEvidence {
  declaredFamily: GnuConflictFamily
  identityAnchors: GnuIdentityAnchor[]
  conflictingAnchors: GnuIdentityAnchor[]
}

function declaredIdentityFromEvidence(
  evidence: DocumentIdentityEvidence,
): DeclaredIdentityEvidence | undefined {
  const { agplAnchors, gplAnchors, ambiguousAnchors, dualFamilyAnchors } =
    evidence
  const winner =
    agplAnchors.length > gplAnchors.length ? agplAnchors : gplAnchors
  if (winner.length < 2 || agplAnchors.length === gplAnchors.length) {
    return undefined
  }
  const declaredFamily = winner === agplAnchors ? 'AGPL' : 'GPL'
  const dissentingAnchors = declaredFamily === 'AGPL' ? gplAnchors : agplAnchors
  return {
    declaredFamily,
    identityAnchors: winner,
    conflictingAnchors: Array.from(
      new Set([
        ...dissentingAnchors,
        ...ambiguousAnchors,
        ...dualFamilyAnchors,
      ]),
    ),
  }
}

function hasCanonicalFamilyTerms(
  words: string[],
  profile: FamilyProfile,
): boolean {
  const canonicalWords = profile.termsWords
  if (words.length !== canonicalWords.length + 5) return false
  return (
    canonicalWords.every((word, index) => words[index] === word) &&
    words.slice(canonicalWords.length).join(' ') ===
      'end of terms and conditions'
  )
}

interface GnuDocumentGroup {
  start: number
  titleStart?: number
  termsStart: number
  ends: Array<{
    end: number
    source: 'appendix' | 'input' | 'marker' | 'next-document'
  }>
  hasOmittedEnds: boolean
  hasUnterminatedPredecessor: boolean
}

function insertionIndex(values: number[], target: number): number {
  let low = 0
  let high = values.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if ((values[middle] ?? 0) < target) low = middle + 1
    else high = middle
  }
  return low
}

function lastBetween(
  values: number[],
  lowerExclusive: number,
  upperExclusive: number,
): number | undefined {
  const value = values[insertionIndex(values, upperExclusive) - 1]
  return value !== undefined && value > lowerExclusive ? value : undefined
}

function selectedEndStarts(endStarts: number[]): number[] {
  return endStarts.slice(0, maximumEndCandidates)
}

function gnuDocumentGroups(input: string): GnuDocumentGroup[] {
  const positions = (pattern: RegExp): number[] => {
    const matches: number[] = []
    for (const match of input.matchAll(pattern)) {
      matches.push(match.index ?? 0)
    }
    return matches
  }
  const titleStarts = positions(titleOpeningPattern)
  const copyrightStarts = positions(copyrightOpeningPattern)
  const preambleStarts = positions(preambleOpeningPattern)
  const termsStarts = positions(termsOpeningPattern)
  const postTermsStarts = positions(postTermsOpeningPattern)
  const endMatches = Array.from(input.matchAll(documentEndPattern))
  const endStarts = endMatches.map((match) => match.index ?? 0)
  const endLengths = new Map(
    endMatches.map((match) => [match.index ?? 0, match[0].length]),
  )
  const openingStarts = [
    ...titleStarts,
    ...copyrightStarts,
    ...preambleStarts,
  ].sort((left, right) => left - right)
  const documents: Array<
    Pick<
      GnuDocumentGroup,
      'start' | 'titleStart' | 'termsStart' | 'hasUnterminatedPredecessor'
    >
  > = []
  const groups: GnuDocumentGroup[] = []
  let previousDocumentTermsStart = -1

  for (const termsStart of termsStarts) {
    let hasUnterminatedPredecessor = false
    if (previousDocumentTermsStart >= 0) {
      const precedingEnd =
        endStarts[insertionIndex(endStarts, previousDocumentTermsStart + 1)]
      if (precedingEnd === undefined || precedingEnd >= termsStart) {
        const titleStart = lastBetween(
          titleStarts,
          previousDocumentTermsStart,
          termsStart,
        )
        if (titleStart === undefined) continue
        hasUnterminatedPredecessor = true
      }
    }

    const openingAnchor = lastBetween(
      openingStarts,
      previousDocumentTermsStart,
      termsStart,
    )
    if (openingAnchor === undefined) continue

    const titleStart = lastBetween(
      titleStarts,
      previousDocumentTermsStart,
      termsStart,
    )
    const copyrightStart = lastBetween(
      copyrightStarts,
      previousDocumentTermsStart,
      termsStart,
    )
    const preambleStart = lastBetween(
      preambleStarts,
      previousDocumentTermsStart,
      termsStart,
    )
    const nextAfterTitle = [copyrightStart, preambleStart]
      .filter(
        (candidate): candidate is number =>
          candidate !== undefined &&
          titleStart !== undefined &&
          candidate > titleStart,
      )
      .sort((left, right) => left - right)[0]
    const start =
      titleStart !== undefined &&
      (nextAfterTitle === undefined ||
        nextAfterTitle - titleStart <= maximumOpeningChainGap)
        ? titleStart
        : copyrightStart !== undefined &&
            (preambleStart === undefined ||
              preambleStart < copyrightStart ||
              preambleStart - copyrightStart <= maximumOpeningChainGap)
          ? copyrightStart
          : openingAnchor

    documents.push({
      start,
      ...(titleStart !== undefined ? { titleStart } : {}),
      termsStart,
      hasUnterminatedPredecessor,
    })
    previousDocumentTermsStart = termsStart
  }

  for (const [index, document] of documents.entries()) {
    const nextDocument = documents[index + 1]
    const nextDocumentStart = nextDocument?.start ?? input.length
    const candidateStarts = endStarts.slice(
      insertionIndex(endStarts, document.termsStart + 1),
      insertionIndex(endStarts, nextDocumentStart),
    )
    const selectedStarts = selectedEndStarts(candidateStarts)
    const ends: GnuDocumentGroup['ends'] = selectedStarts.map((endStart) => ({
      end: endStart + (endLengths.get(endStart) ?? termsEndMarker.length),
      source: 'marker',
    }))
    if (ends.length === 0 && nextDocument) {
      ends.push({ end: nextDocument.start, source: 'next-document' })
    }
    if (!nextDocument) {
      const postTermsStart = postTermsStarts.find(
        (candidate) => candidate > document.termsStart,
      )
      ends.push(
        postTermsStart === undefined
          ? { end: input.length, source: 'input' }
          : { end: postTermsStart, source: 'appendix' },
      )
    }
    groups.push({
      ...document,
      ends,
      hasOmittedEnds: candidateStarts.length > selectedStarts.length,
    })
  }
  return groups
}

function canReachMinimumF1(
  inputShingleCount: number,
  referenceShingleCount: number,
): boolean {
  if (inputShingleCount === 0 || referenceShingleCount === 0) return false
  const maximumF1 =
    (2 * Math.min(inputShingleCount, referenceShingleCount)) /
    (inputShingleCount + referenceShingleCount)
  return maximumF1 >= minimumHostF1
}

function conflictPreference(conflict: GnuFamilyConflictDetection): number[] {
  const crossFamilyReasons = conflict.reasons.filter(
    (reason) => reason !== 'unresolved-identity-anchors',
  ).length
  const affectedFamilies = new Set(
    conflict.affectedLicenseIds.map((licenseId) => licenseId.split('-')[0]),
  ).size
  const identityEvidence = conflict.identityConflict
    ? conflict.identityConflict.agplAnchors.length +
      conflict.identityConflict.gplAnchors.length +
      conflict.identityConflict.ambiguousAnchors.length
    : 0
  return [
    crossFamilyReasons > 0 ? 1 : 0,
    affectedFamilies,
    conflict.reasons.length,
    identityEvidence,
  ]
}

function sortedAnchorKey(anchors: GnuIdentityAnchor[] | undefined): string {
  return [...(anchors || [])].sort().join(',')
}

interface ConflictTieBreaker {
  metadataKey: string
  documentText: string
}

function conflictTieBreaker(
  conflict: GnuFamilyConflictDetection,
  documentText: string,
): ConflictTieBreaker {
  return {
    metadataKey:
      [
        conflict.reasons.join(','),
        conflict.primaryFamily,
        conflict.relatedFamily,
        conflict.documentIdentity?.declaredFamily || '',
        sortedAnchorKey(conflict.documentIdentity?.identityAnchors),
        sortedAnchorKey(conflict.documentIdentity?.conflictingAnchors),
        sortedAnchorKey(conflict.identityConflict?.agplAnchors),
        sortedAnchorKey(conflict.identityConflict?.gplAnchors),
        sortedAnchorKey(conflict.identityConflict?.ambiguousAnchors),
      ].join('|') + '|',
    documentText,
  }
}

function shouldPreferConflict(
  candidate: GnuFamilyConflictDetection,
  candidateTieBreaker: ConflictTieBreaker,
  current: GnuFamilyConflictDetection | undefined,
  currentTieBreaker: ConflictTieBreaker | undefined,
): boolean {
  if (!current) return true
  const candidatePreference = conflictPreference(candidate)
  const currentPreference = conflictPreference(current)
  for (const [index, value] of candidatePreference.entries()) {
    const difference = value - (currentPreference[index] ?? 0)
    if (difference !== 0) return difference > 0
  }
  if (!currentTieBreaker) return true
  if (candidateTieBreaker.metadataKey !== currentTieBreaker.metadataKey) {
    return candidateTieBreaker.metadataKey < currentTieBreaker.metadataKey
  }
  return candidateTieBreaker.documentText < currentTieBreaker.documentText
}

export function analyzeGnuFamilyConflict(
  input: string,
  licenses: LicenseEntry[],
): GnuFamilyConflictAnalysis {
  const index = evidenceIndexFor(licenses)
  if (!index) return { hasAmbiguousDocumentBoundary: false }
  let hasUnscoredAmbiguousBoundary = false
  let hasPlausibleGnuDocument = false
  let credibleDocumentCount = 0
  let conflictDocumentCount = 0
  let pendingConflict: GnuFamilyConflictDetection | undefined
  let pendingConflictTieBreaker: ConflictTieBreaker | undefined
  const pendingConflicts: GnuFamilyConflictDetection[] = []
  const pendingAffectedLicenseIds = new Set<string>()
  let pendingConflictBoundary = false
  let pendingDocumentIdentity: GnuDocumentIdentity | undefined
  let pendingDocumentBounds: GnuFamilyConflictAnalysis['documentBounds']
  const maximumDocumentLength =
    Math.max(index.gpl.documentText.length, index.agpl.documentText.length) *
    maximumDocumentExpansionFactor

  const groups = gnuDocumentGroups(input)
  for (const group of groups) {
    let hasAmbiguousDocumentBoundary =
      group.hasOmittedEnds || group.hasUnterminatedPredecessor
    let best:
      | {
          document: {
            text: string
            start: number
            titleStart?: number
            termsStart: number
            end: number
          }
          selectionF1: number
          source: 'appendix' | 'input' | 'marker' | 'next-document'
        }
      | undefined

    for (const candidate of group.ends) {
      const { end } = candidate
      if (end - group.start > maximumDocumentLength) {
        hasAmbiguousDocumentBoundary = true
        continue
      }
      const document = {
        text: input.slice(group.start, end),
        start: group.start,
        ...(group.titleStart !== undefined
          ? { titleStart: group.titleStart }
          : {}),
        termsStart: group.termsStart,
        end,
      }
      const inputShingles = shinglesForInput(document.text)
      if (
        !canReachMinimumF1(inputShingles.size, index.gpl.shingleCount) &&
        !canReachMinimumF1(inputShingles.size, index.agpl.shingleCount)
      ) {
        continue
      }

      const selectionF1 = Math.max(
        scoreText(document.text, index.gpl.documentText).f1,
        scoreText(document.text, index.agpl.documentText).f1,
      )
      if (selectionF1 > (best?.selectionF1 ?? -1)) {
        best = { document, selectionF1, source: candidate.source }
      }
    }
    if (!best) {
      hasUnscoredAmbiguousBoundary ||= hasAmbiguousDocumentBoundary
      continue
    }

    const { document, selectionF1, source } = best
    const gplScore = scoreText(document.text, index.gpl.representative.text)
    const agplScore = scoreText(document.text, index.agpl.representative.text)
    const primary = gplScore.f1 >= agplScore.f1 ? index.gpl : index.agpl
    const related = primary === index.gpl ? index.agpl : index.gpl
    const primaryScore = primary === index.gpl ? gplScore : agplScore
    const relatedScore = related === index.gpl ? gplScore : agplScore
    if (primaryScore.f1 < minimumHostF1) {
      hasUnscoredAmbiguousBoundary ||= hasAmbiguousDocumentBoundary
      continue
    }
    credibleDocumentCount += 1

    const termsShingles = shinglesForInput(
      input.slice(document.termsStart, document.end),
    )
    const primaryEvidence = foreignEvidence(termsShingles, primary)
    const evidence = foreignEvidence(termsShingles, related)
    const identityEvidence = identityEvidenceForDocument(input, document)
    const hasTopLevelIdentity = !isNestedInLgpl3Document(input, document.start)
    const declaredIdentity = hasTopLevelIdentity
      ? declaredIdentityFromEvidence(identityEvidence)
      : undefined
    const hasCanonicalDeclaredTerms = declaredIdentity
      ? hasCanonicalFamilyTerms(
          identityEvidence.termsWords,
          declaredIdentity.declaredFamily === 'AGPL' ? index.agpl : index.gpl,
        )
      : false
    const documentIdentity = declaredIdentity
      ? {
          declaredFamily: declaredIdentity.declaredFamily,
          identityAnchors: declaredIdentity.identityAnchors,
          ...(declaredIdentity.conflictingAnchors.length > 0
            ? { conflictingAnchors: declaredIdentity.conflictingAnchors }
            : {}),
          closestFamily: primary.family,
          declaredTermsAreCanonical: hasCanonicalDeclaredTerms,
        }
      : undefined
    const hasDeclaredFamilyMismatch =
      declaredIdentity?.declaredFamily === related.family &&
      !hasCanonicalDeclaredTerms
    const agplIdentityEvidence = Array.from(
      new Set([
        ...identityEvidence.agplAnchors,
        ...identityEvidence.unresolvedAgplAnchors,
        ...identityEvidence.dualFamilyAnchors,
      ]),
    )
    const gplIdentityEvidence = Array.from(
      new Set([
        ...identityEvidence.gplAnchors,
        ...identityEvidence.unresolvedGplAnchors,
        ...identityEvidence.dualFamilyAnchors,
      ]),
    )
    const hasConflictingIdentityAnchors =
      hasTopLevelIdentity &&
      agplIdentityEvidence.length > 0 &&
      gplIdentityEvidence.length > 0
    const hasUnresolvedIdentityAnchors =
      hasTopLevelIdentity && identityEvidence.ambiguousAnchors.length > 0
    const soleAnchorFamily =
      identityEvidence.agplAnchors.length === 1 &&
      identityEvidence.gplAnchors.length === 0
        ? 'AGPL'
        : identityEvidence.gplAnchors.length === 1 &&
            identityEvidence.agplAnchors.length === 0
          ? 'GPL'
          : undefined
    const hasUncorroboratedIdentityAnchor = Boolean(
      hasTopLevelIdentity &&
      soleAnchorFamily === related.family &&
      identityEvidence.ambiguousAnchors.length === 0 &&
      identityEvidence.dualFamilyAnchors.length === 0 &&
      identityEvidence.unresolvedAgplAnchors.length === 0 &&
      identityEvidence.unresolvedGplAnchors.length === 0,
    )
    const identityConflict =
      hasConflictingIdentityAnchors ||
      hasUnresolvedIdentityAnchors ||
      hasUncorroboratedIdentityAnchor
        ? {
            agplAnchors: agplIdentityEvidence,
            gplAnchors: gplIdentityEvidence,
            ambiguousAnchors: identityEvidence.ambiguousAnchors,
          }
        : undefined
    const hasForeignTermsConflict =
      primaryEvidence.hits >= minimumHostShingleHits &&
      evidence.hits >= minimumForeignShingleHits &&
      evidence.coverage >= minimumForeignShingleCoverage &&
      evidence.longestRun >= minimumForeignShingleRun
    const reasons: GnuFamilyConflictReason[] = []
    if (hasConflictingIdentityAnchors) {
      reasons.push('conflicting-identity-anchors')
    }
    if (hasUnresolvedIdentityAnchors) {
      reasons.push('unresolved-identity-anchors')
    }
    if (hasDeclaredFamilyMismatch) {
      reasons.push('declared-identity-mismatch')
    }
    if (hasUncorroboratedIdentityAnchor) {
      reasons.push('uncorroborated-identity-anchor')
    }
    if (hasForeignTermsConflict) reasons.push('foreign-terms')
    if (reasons.length > 0) {
      if (
        source === 'input' ||
        source === 'next-document' ||
        (source === 'appendix' && group.hasOmittedEnds)
      ) {
        hasPlausibleGnuDocument = true
        continue
      }
      const relatedIdentityEvidence =
        related.family === 'AGPL' ? agplIdentityEvidence : gplIdentityEvidence
      const affectsRelatedFamily =
        hasConflictingIdentityAnchors ||
        hasDeclaredFamilyMismatch ||
        hasUncorroboratedIdentityAnchor ||
        hasForeignTermsConflict ||
        relatedIdentityEvidence.length > 0
      const candidateConflict: GnuFamilyConflictDetection = {
        primaryFamily: primary.family,
        relatedFamily: related.family,
        version: '3.0',
        reasons: reasons as [
          GnuFamilyConflictReason,
          ...GnuFamilyConflictReason[],
        ],
        primaryLicenseIds: primary.variantIds,
        relatedLicenseIds: related.variantIds,
        affectedLicenseIds: affectsRelatedFamily
          ? [...primary.variantIds, ...related.variantIds]
          : primary.variantIds,
        primaryScore,
        relatedScore,
        foreignShingleHits: evidence.hits,
        foreignShingleCoverage: evidence.coverage,
        longestForeignShingleRun: evidence.longestRun,
        ...(documentIdentity ? { documentIdentity } : {}),
        ...(identityConflict ? { identityConflict } : {}),
        documentStart: document.start,
        termsStart: document.termsStart,
        documentEnd: document.end,
      }
      conflictDocumentCount += 1
      pendingConflicts.push(candidateConflict)
      for (const licenseId of candidateConflict.affectedLicenseIds) {
        pendingAffectedLicenseIds.add(licenseId)
      }
      const candidateTieBreaker = conflictTieBreaker(
        candidateConflict,
        document.text,
      )
      if (
        shouldPreferConflict(
          candidateConflict,
          candidateTieBreaker,
          pendingConflict,
          pendingConflictTieBreaker,
        )
      ) {
        pendingConflict = candidateConflict
        pendingConflictTieBreaker = candidateTieBreaker
      }
      pendingConflictBoundary ||=
        hasAmbiguousDocumentBoundary || source === 'appendix'
      continue
    }

    const isCompleteCanonicalHost = selectionF1 === 1
    const resolvedAmbiguousDocumentBoundary =
      source !== 'marker' ||
      group.hasUnterminatedPredecessor ||
      (group.hasOmittedEnds && !isCompleteCanonicalHost)
    if (documentIdentity && !pendingDocumentIdentity) {
      pendingDocumentIdentity = documentIdentity
      pendingDocumentBounds = {
        start: document.start,
        termsStart: document.termsStart,
        end: document.end,
      }
    }
    hasPlausibleGnuDocument ||= resolvedAmbiguousDocumentBoundary
  }

  const hasMultipleGnuDocuments = credibleDocumentCount > 1
  const hasMultipleGnuConflicts = conflictDocumentCount > 1
  if (hasPlausibleGnuDocument) {
    return {
      hasAmbiguousDocumentBoundary: true,
      hasPlausibleGnuDocument: true,
    }
  }
  if (pendingConflict) {
    const affectedLicenseIds = [
      ...pendingConflict.primaryLicenseIds,
      ...pendingConflict.relatedLicenseIds,
    ].filter((licenseId) => pendingAffectedLicenseIds.has(licenseId))
    const aggregateReasons = conflictReasonOrder.filter((reason) =>
      pendingConflicts.some((conflict) => conflict.reasons.includes(reason)),
    ) as [GnuFamilyConflictReason, ...GnuFamilyConflictReason[]]
    const conflict = {
      ...pendingConflict,
      affectedLicenseIds,
      ...(hasMultipleGnuDocuments ? { hasMultipleGnuDocuments: true } : {}),
      ...(hasMultipleGnuConflicts ? { hasMultipleGnuConflicts: true } : {}),
      ...(hasMultipleGnuConflicts
        ? { aggregateReasons, conflictingDocuments: pendingConflicts }
        : {}),
    }
    return {
      conflict,
      hasAmbiguousDocumentBoundary: pendingConflictBoundary,
      ...(!hasMultipleGnuDocuments && conflict.documentIdentity
        ? {
            documentIdentity: conflict.documentIdentity,
            documentBounds: {
              start: conflict.documentStart,
              termsStart: conflict.termsStart,
              end: conflict.documentEnd,
            },
          }
        : {}),
    }
  }

  const hasAmbiguousDocumentBoundary =
    credibleDocumentCount === 0 && hasUnscoredAmbiguousBoundary
  return {
    hasAmbiguousDocumentBoundary,
    ...(!hasMultipleGnuDocuments && pendingDocumentIdentity
      ? {
          documentIdentity: pendingDocumentIdentity,
          ...(pendingDocumentBounds
            ? { documentBounds: pendingDocumentBounds }
            : {}),
        }
      : {}),
  }
}

export function detectGnuFamilyConflict(
  input: string,
  licenses: LicenseEntry[],
): GnuFamilyConflictDetection | undefined {
  return analyzeGnuFamilyConflict(input, licenses).conflict
}
