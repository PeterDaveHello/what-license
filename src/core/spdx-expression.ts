import {
  bundledNoticeCue,
  withoutBundledSpdxFields,
} from './bundled-license-scope'
import type { PhrasingContent } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { spdxLicenseIds } from '../data/spdx-license-ids.generated'
import { spdxExceptionIds } from '../data/spdx-exceptions.generated'
import { cachedLowercaseSetFor, cachedSetSnapshotMatches } from './set-cache'
import { maskCodeLiterals } from './normalize'
import { maskSpdxSnippets } from './spdx-snippet'
import { maskShellHereDocuments } from './shell-heredoc'
import { sourceStatementLabelStarts } from './source-containers'
import {
  sourceContainerExclusions,
  sourcePrefixDecrementStarts,
} from './source-literals'

const spdxExpressionOperatorTokens = new Set(['AND', 'OR', 'WITH'])
const spdxExpressionCompoundOperatorTokens = new Set(['AND', 'OR'])
const lowercaseSpdxExpressionOperatorTokens = new Set(
  Array.from(spdxExpressionOperatorTokens, (token) => token.toLowerCase()),
)
const validSpdxExpressionCharacterPattern = /^[A-Za-z0-9.+:\-\s()]+$/
const spdxExpressionIdTokenPattern = /^[A-Za-z0-9.+:-]+$/
const spdxExpressionTokenPattern = /[A-Za-z0-9.+:-]+|[()]/g
const semicolonCommentFallbackTokenPattern =
  /^(?:AG|APPL(?:Y|IES)|AUTHORS?|BV|COPYRIGHT|CORP|GMBH|HOLDERS?|INC|LICEN[CS]ES?|LLC|LTD|NOTE|NOTICES?|NV|PLC|SAS|TERMS?|TODO|FIXME)(?:[-_].*)?$/i
const namedLicenseTitlePattern =
  /\b[a-z0-9]+(?: [a-z0-9]+){0,8} licen[cs]e(?: [a-z0-9]+){0,4}\b/g
const nonLicenseTitleAnnotationPattern =
  /\b(?:(?:see|read|check|consult|view|review|open|inspect) (?:also )?(?:the )?|refer(?:red)? to (?:the )?)(?:licen[cs]e|licen[cs]es|copying|notice|notices)(?: file| files| text| terms| information| info| details| notes?)?\b|\blicen[cs]e (?:file|files|information|info|notice|notices|metadata|terms|text|copy|copies|details|section|sections|url|link|reference|references|notes?)\b/
const cc0TitlePattern =
  /\b(?:cc0(?: 1 0)?(?: universal)?|creative commons zero(?: v?1 0)?(?: universal)?)\b/
const unlicenseTitlePattern = /\b(?:the )?unlicense\b/
const dependencyScopePhrasePattern =
  /\b(?:for|with)(?: [a-z0-9]+){0,4} dependenc(?:y|ies)\b/
const dependencyScopePhraseGlobalPattern = new RegExp(
  dependencyScopePhrasePattern.source,
  'g',
)
// Bound the detailed pass; fallback scans use cheaper checks for long tails.
const maxSecondaryLicenseTailScanSegments = 100
const maxUnscannedSecondaryLicenseTailScanSegments = 100_000
const maxConsecutiveSpdxLikeSemicolonTailSegments =
  maxSecondaryLicenseTailScanSegments +
  maxUnscannedSecondaryLicenseTailScanSegments
const secondaryLicenseModifierPattern =
  'additional|dual|multiple|multi|alternative|alternate|other|second'
const secondaryLicenseActionPattern =
  'available|offered|licen[cs]ed|released|distributed|under'
const normalizedSecondaryLicenseCuePattern = new RegExp(
  `\\b(?:(?:${secondaryLicenseModifierPattern}) licen[cs](?:e|es|ed|ing)|alternatively licen[cs](?:ed|ing)|also (?:${secondaryLicenseActionPattern}))\\b`,
)
const unscannedSecondaryLicenseCuePattern = new RegExp(
  `(?:^|;)[^;]*(?<![a-z0-9])(?:(?:${secondaryLicenseModifierPattern})[^a-z0-9;]+licen[cs](?:e|es|ed|ing)|alternatively[^a-z0-9;]+licen[cs](?:ed|ing)|also[^a-z0-9;]+(?:${secondaryLicenseActionPattern}))(?![a-z0-9])`,
  'i',
)
const unscannedAlsoSegmentPattern =
  /(?:^|;)[^a-z0-9;]*(also(?![a-z0-9])[^;]*)/gi
const projectScopeNounPattern =
  '(?:project|codebase|software|package|repository|repo|library|program|application|tool|app|cli|product|component|source code|source|code|work|source files?|files?)'
const projectScopeReferencePattern = new RegExp(
  `\\b(?:for|with|under)(?: (?:this|the|our|main|primary))? ${projectScopeNounPattern}\\b(?! dependenc)`,
)
const projectScopeAfterDependencyPattern = new RegExp(
  `\\bdependenc(?:y|ies) (?:and|or|plus|along with|as well as) (?:this |the |our |main |primary )?${projectScopeNounPattern}\\b(?! dependenc)`,
)
const projectScopeBeforeDependencyPattern = new RegExp(
  `\\b(?:for|with|under)(?: (?:this|the|our|main|primary))? ${projectScopeNounPattern} (?:and|or|plus|along with|as well as)(?: [a-z0-9]+){0,4} dependenc(?:y|ies)\\b`,
)
const shortSpdxLikeIdTokens = new Set([
  '0bsd',
  'afl-3.0',
  'artistic-2.0',
  'blueoak-1.0.0',
  'bsl-1.0',
  'isc',
  'mit',
  'ms-pl',
  'ncsa',
  'postgresql',
  'unlicense',
  'wtfpl',
  'zlib',
])
// Treat short standard/year references as prose, not unknown license IDs.
const nonLicenseVersionedTokenPattern =
  /^(?:(?:ASCII|ECMA|HTTP|ISO|RFC|UTF)-\d+(?:[.-]\d+)*|[A-Z]{2,}-\d{4}|(?:BUILD|CHANGELOG|MILESTONE|RELEASE|RELEASE-NOTES?|REVISION|VERSION)-\d+(?:[.-]\d+)*)$/i
const legacyGnuSpdxIdPattern =
  /^(?:AGPL-3\.0|GPL-[23]\.0|LGPL-(?:2\.1|3\.0))\+?$/i
const customSpdxReferenceTokenPattern =
  /^(?:DocumentRef-[A-Za-z0-9.-]+:)?LicenseRef-[A-Za-z0-9.-]+$/
const spdxLicenseIdSet = new Set(spdxLicenseIds)
const lowercaseSpdxLicenseIds = new Set(
  spdxLicenseIds.map((id) => id.toLowerCase()),
)
const lowercaseSpdxExceptionIds = new Set(
  spdxExceptionIds.map((id) => id.toLowerCase()),
)
const knownLicenseIdWordsCache = new WeakMap<
  Set<string>,
  { sourceIds: string[]; words: string[] }
>()

interface KnownIdLookup {
  knownIds: Set<string>
  lowercaseIds?: Set<string>
  licenseIdWords?: string[]
}

interface SecondaryLicenseTailScan {
  hasSecondaryLicense: boolean
  reachedTailEnd: boolean
  offset: number
  sawSecondaryLicenseCue: boolean
}

interface SemicolonTailSegment {
  index: number
  segment: string
  segmentEnd: number
  reachedTailEnd: boolean
  nextOffset: number
}

interface SemicolonTailScanBounds {
  reachedTailEnd: boolean
  offset: number
}

function knownLicenseIdWordsFor(knownIds: Set<string>): string[] {
  const cached = knownLicenseIdWordsCache.get(knownIds)
  if (cached && cachedSetSnapshotMatches(knownIds, cached.sourceIds)) {
    return cached.words
  }

  const sourceIds = Array.from(knownIds)
  const words = sourceIds
    .map((id) =>
      id
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim(),
    )
    .filter((idWords) => idWords.includes(' '))
  knownLicenseIdWordsCache.set(knownIds, { sourceIds, words })
  return words
}

function knownIdLookupFor(knownIds?: Set<string>): KnownIdLookup | undefined {
  if (!knownIds) return undefined
  return { knownIds }
}

function lookupLowercaseIds(
  knownIds: Set<string>,
  lookup?: KnownIdLookup,
): Set<string> {
  if (lookup?.knownIds === knownIds) {
    return (lookup.lowercaseIds ??= cachedLowercaseSetFor(knownIds))
  }
  return cachedLowercaseSetFor(knownIds)
}

function lookupLicenseIdWords(
  knownIds: Set<string>,
  lookup?: KnownIdLookup,
): string[] {
  if (lookup?.knownIds === knownIds) {
    return (lookup.licenseIdWords ??= knownLicenseIdWordsFor(knownIds))
  }
  return knownLicenseIdWordsFor(knownIds)
}

export function isSpdxExpressionOperator(token: string): boolean {
  return spdxExpressionOperatorTokens.has(token.toUpperCase())
}

export function isSpdxExpressionIdToken(token: string): boolean {
  return (
    /[A-Za-z0-9]/.test(token) &&
    spdxExpressionIdTokenPattern.test(token) &&
    !lowercaseSpdxExpressionOperatorTokens.has(token.toLowerCase()) &&
    (!token.includes(':') || isCustomSpdxReferenceToken(token))
  )
}

export function isSpdxExceptionIdToken(token: string): boolean {
  return (
    isSpdxExpressionIdToken(token) &&
    lowercaseSpdxExceptionIds.has(token.toLowerCase())
  )
}

export function isSpdxExceptionLikeToken(token: string): boolean {
  if (lowercaseSpdxLicenseIds.has(token.toLowerCase())) return false
  return (
    isSpdxExceptionIdToken(token) ||
    /^[A-Za-z0-9.-]*[A-Za-z0-9]-exception(?:-[A-Za-z0-9.]+)?$/i.test(token)
  )
}

export function isSpdxExpressionCompoundOperator(token: string): boolean {
  return spdxExpressionCompoundOperatorTokens.has(token.toUpperCase())
}

function hasValidSpdxExpressionGrammar(expression: string): boolean {
  const tokens = Array.from(
    expression.matchAll(spdxExpressionTokenPattern),
    (match) => match[0],
  )
  if (tokens.length === 0) return false

  let depth = 0
  let expectsOperand = true
  let expectsWithExceptionId = false
  let previousOperandWasException = false
  let previousOperandCanUseWith = false
  for (const token of tokens) {
    if (token === '(') {
      if (expectsWithExceptionId) return false
      if (!expectsOperand) return false
      depth += 1
      previousOperandCanUseWith = false
    } else if (token === ')') {
      if (expectsWithExceptionId) return false
      if (expectsOperand) return false
      depth -= 1
      if (depth < 0) return false
      expectsOperand = false
      previousOperandCanUseWith = false
    } else if (isSpdxExpressionOperator(token)) {
      const operator = token.toUpperCase()
      if (expectsOperand) return false
      if (
        operator === 'WITH' &&
        (!previousOperandCanUseWith || previousOperandWasException)
      )
        return false
      expectsOperand = true
      expectsWithExceptionId = operator === 'WITH'
      previousOperandWasException = false
      previousOperandCanUseWith = false
    } else {
      if (!expectsOperand) return false
      if (!isSpdxExpressionIdToken(token)) return false
      if (isMalformedCustomSpdxReferenceToken(token)) return false
      if (expectsWithExceptionId && !isSpdxExceptionLikeToken(token))
        return false
      if (!expectsWithExceptionId && isSpdxExceptionIdToken(token)) return false
      const operandIsException = expectsWithExceptionId
      expectsOperand = false
      expectsWithExceptionId = false
      previousOperandWasException = operandIsException
      previousOperandCanUseWith = !operandIsException
    }
  }
  return !expectsOperand && !expectsWithExceptionId && depth === 0
}

export function hasValidSpdxExpressionShape(expression: string): boolean {
  return (
    validSpdxExpressionCharacterPattern.test(expression) &&
    hasValidSpdxExpressionGrammar(expression)
  )
}

function knownIdSetHas(
  knownIds: Set<string>,
  token: string,
  lookup?: KnownIdLookup,
): boolean {
  if (knownIds.has(token)) return true
  return lookupLowercaseIds(knownIds, lookup).has(token.toLowerCase())
}

function isCustomSpdxReferenceToken(token: string): boolean {
  return customSpdxReferenceTokenPattern.test(token)
}

export function isStandaloneDocumentRefToken(token: string): boolean {
  return /^DocumentRef-[A-Za-z0-9.-]+$/i.test(token)
}

function hasCustomLicenseReferenceMarker(token: string): boolean {
  return /^LicenseRef-/i.test(token) || /:LicenseRef-/i.test(token)
}

export function isMalformedCustomSpdxReferenceToken(token: string): boolean {
  if (isCustomSpdxReferenceToken(token)) return false
  // A DocumentRef can only qualify a LicenseRef; it is not an operand by itself.
  return (
    isStandaloneDocumentRefToken(token) ||
    hasCustomLicenseReferenceMarker(token)
  )
}

function hasSpdxLikeSemicolonToken(
  token: string,
  knownIds?: Set<string>,
  lookup?: KnownIdLookup,
): boolean {
  if (!isSpdxExpressionIdToken(token)) return false
  if (semicolonCommentFallbackTokenPattern.test(token)) return false
  if (isSpdxLikeIdToken(token, knownIds, lookup)) return true
  if (!knownIds) {
    if (/^[A-Z0-9][A-Za-z0-9.+:-]*[.+][A-Za-z0-9.+:-]*$/.test(token))
      return true
  }
  return false
}

function hasSpdxLikeAnnotatedLicenseNameLeadingToken(
  expression: string,
  firstTokenMatch: RegExpMatchArray | undefined,
  knownIds?: Set<string>,
  lookup?: KnownIdLookup,
): boolean {
  const firstToken = firstTokenMatch?.[0]
  if (!firstToken) return false
  if (!hasSpdxLikeSemicolonToken(firstToken, knownIds, lookup)) return false

  const annotation = expression
    .slice((firstTokenMatch.index ?? 0) + firstToken.length)
    .trim()
  return /^\([^()]*\b(?:licen[cs]e|public domain)\b[^()]*\)$/i.test(annotation)
}

function hasLeadingLowercaseOperatorSpdxLikeTail(
  rawTokens: string[],
  knownIds?: Set<string>,
  lookup?: KnownIdLookup,
): boolean {
  if (!['and', 'or', 'with'].includes(rawTokens[0] || '')) return false

  const idTokens = rawTokens.slice(1).filter(isSpdxExpressionIdToken)
  return (
    idTokens.length > 0 &&
    idTokens.every((token) =>
      hasSpdxLikeSemicolonToken(token, knownIds, lookup),
    )
  )
}

export function isSpdxLikeIdToken(
  token: string,
  knownIds?: Set<string>,
  lookup?: KnownIdLookup,
): boolean {
  if (!isSpdxExpressionIdToken(token)) return false
  if (knownIds && knownIdSetHas(knownIds, token, lookup)) return true
  if (!knownIds && shortSpdxLikeIdTokens.has(token.toLowerCase())) return true
  if (isCustomSpdxReferenceToken(token)) return true
  if (legacyGnuSpdxIdPattern.test(token)) return true
  if (isSpdxExceptionIdToken(token)) return true
  if (
    spdxLicenseIdSet.has(token) ||
    ((!knownIds ||
      token.includes('-') ||
      token.includes('.') ||
      token.includes('+')) &&
      lowercaseSpdxLicenseIds.has(token.toLowerCase()))
  )
    return true
  if (nonLicenseVersionedTokenPattern.test(token)) return false
  return /^[A-Z][A-Za-z0-9]*(?:-[A-Z][A-Za-z0-9]*){2,}$/.test(token)
}

function isPotentialSpdxListToken(
  token: string,
  knownIds?: Set<string>,
  lookup?: KnownIdLookup,
): boolean {
  if (hasSpdxLikeSemicolonToken(token, knownIds, lookup)) return true
  return (
    isSpdxExpressionIdToken(token) &&
    /[-+.:]/.test(token) &&
    /^[A-Z][A-Za-z0-9.+:-]*$/.test(token) &&
    !semicolonCommentFallbackTokenPattern.test(token)
  )
}

function hasSpdxLikeSemicolonSegment(
  segment: string,
  knownIds?: Set<string>,
  lookup?: KnownIdLookup,
): boolean {
  const expression = segment.trim()
  const rawTokenMatches = Array.from(
    expression.matchAll(spdxExpressionTokenPattern),
  )
  const rawTokens = rawTokenMatches.map((match) => match[0])
  const firstToken = rawTokens[0]
  const idTokens = rawTokens.filter(isSpdxExpressionIdToken)
  const hasSpdxLikeToken = idTokens.some((token) =>
    hasSpdxLikeSemicolonToken(token, knownIds, lookup),
  )
  const hasFallbackCommentToken = idTokens.some((token) =>
    semicolonCommentFallbackTokenPattern.test(token),
  )
  if (rawTokens.some(hasCustomLicenseReferenceMarker)) return true
  if (
    firstToken &&
    expression
      .slice((rawTokenMatches[0]?.index ?? 0) + firstToken.length)
      .trimStart()
      .startsWith(',') &&
    idTokens.length > 0
  ) {
    return (
      !hasFallbackCommentToken &&
      (hasSpdxLikeToken ||
        idTokens.every((token) =>
          isPotentialSpdxListToken(token, knownIds, lookup),
        ))
    )
  }
  if (
    hasSpdxLikeToken &&
    // Keep this case-sensitive: lowercase operators in semicolon tails are prose.
    rawTokens.some((token) => spdxExpressionOperatorTokens.has(token))
  )
    return true
  if (
    hasSpdxLikeAnnotatedLicenseNameLeadingToken(
      expression,
      rawTokenMatches[0],
      knownIds,
      lookup,
    )
  )
    return true
  if (/^(?:and|or|with)\b/.test(expression)) {
    return hasLeadingLowercaseOperatorSpdxLikeTail(rawTokens, knownIds, lookup)
  }
  if (/\b(?:and|or|with)\b/.test(expression)) {
    const spdxLikeIds = idTokens.filter((token) =>
      hasSpdxLikeSemicolonToken(token, knownIds, lookup),
    )
    return spdxLikeIds.length > 0 && spdxLikeIds.length === idTokens.length
  }
  const spdxLikeIds = idTokens.filter((token) =>
    hasSpdxLikeSemicolonToken(token, knownIds, lookup),
  )
  if (spdxLikeIds.length > 0 && spdxLikeIds.length === idTokens.length) {
    return true
  }
  if (!expression || !hasValidSpdxExpressionShape(expression)) return false
  return hasSpdxLikeToken
}

function consecutiveSpdxLikeSemicolonTailEnd(
  tail: string,
  knownIds?: Set<string>,
  lookup?: KnownIdLookup,
): number | undefined {
  let offset = 0
  let end: number | undefined
  let scannedSegments = 0
  while (
    offset <= tail.length &&
    scannedSegments < maxConsecutiveSpdxLikeSemicolonTailSegments
  ) {
    scannedSegments += 1
    const nextSemicolon = tail.indexOf(';', offset)
    const segmentEnd = nextSemicolon >= 0 ? nextSemicolon : tail.length
    const segment = tail.slice(offset, segmentEnd)
    if (!hasSpdxLikeSemicolonSegment(segment, knownIds, lookup)) break

    end = segmentEnd
    if (nextSemicolon < 0) break
    offset = nextSemicolon + 1
  }
  return end
}

function hasSecondaryLicenseCue(segment: string): boolean {
  const loose = segment
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
  return loose === 'also' || normalizedSecondaryLicenseCuePattern.test(loose)
}

function hasKnownLicenseIdWordReference(
  loose: string,
  knownIds?: Set<string>,
  lookup?: KnownIdLookup,
): boolean {
  if (!knownIds) return false
  const paddedLoose = ' ' + loose + ' '
  for (const idWords of lookupLicenseIdWords(knownIds, lookup)) {
    if (paddedLoose.includes(' ' + idWords + ' ')) {
      return true
    }
  }
  return false
}

function hasNamedLicenseTitleReference(
  segment: string,
  knownIds?: Set<string>,
  lookup?: KnownIdLookup,
): boolean {
  const loose = segment
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
  if (unlicenseTitlePattern.test(loose) || cc0TitlePattern.test(loose)) {
    return true
  }
  if (hasKnownLicenseIdWordReference(loose, knownIds, lookup)) return true
  for (const match of loose.matchAll(namedLicenseTitlePattern)) {
    if (!nonLicenseTitleAnnotationPattern.test(match[0])) return true
  }
  return false
}

function hasDependencyScopedReference(segment: string): boolean {
  const loose = segment
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
  return (
    dependencyScopePhrasePattern.test(loose) ||
    /\b(?:runtime|optional|dev|development|peer|transitive|third party|bundled|vendored|external) dependenc(?:y|ies)\b/.test(
      loose,
    )
  )
}

function hasProjectScopedReference(segment: string): boolean {
  const loose = segment
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
  const withoutDependencyScope = loose
    .replace(dependencyScopePhraseGlobalPattern, ' ')
    .trim()
  return (
    projectScopeReferencePattern.test(withoutDependencyScope) ||
    projectScopeAfterDependencyPattern.test(loose) ||
    projectScopeBeforeDependencyPattern.test(loose)
  )
}

function hasSpdxLikeReferenceToken(
  segment: string,
  knownIds?: Set<string>,
  lookup?: KnownIdLookup,
): boolean {
  for (const match of segment.matchAll(spdxExpressionTokenPattern)) {
    if (hasSpdxLikeSemicolonToken(match[0], knownIds, lookup)) return true
  }
  return false
}

function forEachSemicolonTailSegment(
  tail: string,
  maxSegments: number,
  visit: (segment: SemicolonTailSegment) => boolean | void,
): SemicolonTailScanBounds {
  let offset = 0
  for (
    let index = 0;
    index < maxSegments && offset <= tail.length;
    index += 1
  ) {
    const nextSemicolon = tail.indexOf(';', offset)
    const segmentEnd = nextSemicolon >= 0 ? nextSemicolon : tail.length
    const reachedTailEnd = nextSemicolon < 0
    const nextOffset = reachedTailEnd ? tail.length : nextSemicolon + 1
    const shouldStop = visit({
      index,
      segment: tail.slice(offset, segmentEnd),
      segmentEnd,
      reachedTailEnd,
      nextOffset,
    })
    if (shouldStop) return { reachedTailEnd, offset: nextOffset }
    if (reachedTailEnd) return { reachedTailEnd: true, offset: tail.length }
    offset = nextOffset
  }
  return { reachedTailEnd: false, offset }
}

function hasUnscannedSecondaryLicenseTail(
  tail: string,
  sawSecondaryLicenseCue: boolean,
  knownIds?: Set<string>,
  lookup?: KnownIdLookup,
): boolean {
  const trimmed = tail.trim()
  if (!trimmed) return false
  if (
    !hasSpdxLikeReferenceToken(trimmed, knownIds, lookup) &&
    !hasNamedLicenseTitleReference(trimmed, knownIds, lookup)
  ) {
    return false
  }
  const scan = scanSecondaryLicenseSemicolonTail(
    tail,
    knownIds,
    lookup,
    sawSecondaryLicenseCue,
    false,
    maxUnscannedSecondaryLicenseTailScanSegments,
  )
  if (scan.hasSecondaryLicense) return true
  if (scan.reachedTailEnd) return false

  const unscannedTail = tail.slice(scan.offset).trim()
  if (!unscannedTail) return false
  const hasLicenseReference =
    hasSpdxLikeReferenceToken(unscannedTail, knownIds, lookup) ||
    hasNamedLicenseTitleReference(unscannedTail, knownIds, lookup)
  if (!hasLicenseReference) return false
  const hasSecondaryCue =
    scan.sawSecondaryLicenseCue ||
    hasUnscannedSecondaryLicenseCue(unscannedTail, knownIds, lookup)
  const hasProjectScope = hasProjectScopedReference(unscannedTail)
  if (!hasSecondaryCue && !hasProjectScope) return false
  if (
    hasOnlyDependencyScopedLicenseReferenceSegments(
      unscannedTail,
      knownIds,
      lookup,
    )
  ) {
    return false
  }
  return true
}

function hasUnscannedSecondaryLicenseCue(
  tail: string,
  knownIds?: Set<string>,
  lookup?: KnownIdLookup,
): boolean {
  if (unscannedSecondaryLicenseCuePattern.test(tail)) return true
  for (const match of tail.matchAll(unscannedAlsoSegmentPattern)) {
    const segment = match[1] || ''
    if (
      hasSecondaryLicenseCue(segment) ||
      hasSpdxLikeReferenceToken(segment, knownIds, lookup) ||
      hasNamedLicenseTitleReference(segment, knownIds, lookup)
    ) {
      return true
    }
  }
  return false
}

function hasOnlyDependencyScopedLicenseReferenceSegments(
  tail: string,
  knownIds?: Set<string>,
  lookup?: KnownIdLookup,
): boolean {
  let sawDependencyScopedLicenseReference = false
  let carriesDependencyScope = false
  let sawSecondaryLicenseCue = false
  let hasOnlyDependencyScopedReferences = true
  const bounds = forEachSemicolonTailSegment(
    tail,
    maxSecondaryLicenseTailScanSegments,
    ({ segment }) => {
      const hasLicenseReference =
        hasSpdxLikeReferenceToken(segment, knownIds, lookup) ||
        hasNamedLicenseTitleReference(segment, knownIds, lookup)
      const hasExplicitSecondaryLicenseCue = hasSecondaryLicenseCue(segment)
      const hasAlsoReferenceCue =
        !hasExplicitSecondaryLicenseCue &&
        /^\s*also\b/i.test(segment) &&
        hasLicenseReference
      const hasSameSegmentSecondaryLicenseCue =
        hasExplicitSecondaryLicenseCue || hasAlsoReferenceCue
      if (hasLicenseReference) {
        if (hasProjectScopedReference(segment)) {
          hasOnlyDependencyScopedReferences = false
          return true
        }
        if (hasDependencyScopedReference(segment)) {
          carriesDependencyScope = true
          sawSecondaryLicenseCue = false
        } else if (
          sawSecondaryLicenseCue ||
          hasSameSegmentSecondaryLicenseCue
        ) {
          hasOnlyDependencyScopedReferences = false
          return true
        } else if (!carriesDependencyScope) {
          hasOnlyDependencyScopedReferences = false
          return true
        }
        sawDependencyScopedLicenseReference = true
      } else if (hasSameSegmentSecondaryLicenseCue) {
        sawSecondaryLicenseCue = true
      }
    },
  )
  return (
    // Exhaustion cannot prove that every remaining reference is dependency-only.
    bounds.reachedTailEnd &&
    hasOnlyDependencyScopedReferences &&
    sawDependencyScopedLicenseReference
  )
}

function scanSecondaryLicenseSemicolonTail(
  tail: string,
  knownIds?: Set<string>,
  lookup?: KnownIdLookup,
  initialSawSecondaryLicenseCue = false,
  allowFirstSegmentBareLicenseReference = true,
  maxSegments = maxSecondaryLicenseTailScanSegments,
): SecondaryLicenseTailScan {
  let sawSecondaryLicenseCue = initialSawSecondaryLicenseCue
  let scanResult: SecondaryLicenseTailScan | undefined
  const bounds = forEachSemicolonTailSegment(
    tail,
    maxSegments,
    ({ index, segment, segmentEnd, reachedTailEnd }) => {
      let hasNamedLicenseTitle: boolean | undefined
      const getHasNamedLicenseTitle = () =>
        (hasNamedLicenseTitle ??= hasNamedLicenseTitleReference(
          segment,
          knownIds,
          lookup,
        ))
      let hasLicenseReference: boolean | undefined
      const getHasLicenseReference = () =>
        (hasLicenseReference ??=
          hasSpdxLikeReferenceToken(segment, knownIds, lookup) ||
          getHasNamedLicenseTitle())
      const hasExplicitSecondaryLicenseCue = hasSecondaryLicenseCue(segment)
      const hasAlsoReferenceCue =
        !hasExplicitSecondaryLicenseCue &&
        /^\s*also\b/i.test(segment) &&
        getHasLicenseReference()
      const hasSameSegmentSecondaryLicenseCue =
        hasExplicitSecondaryLicenseCue || hasAlsoReferenceCue

      if (
        hasDependencyScopedReference(segment) &&
        !hasProjectScopedReference(segment)
      ) {
        sawSecondaryLicenseCue = false
        if (reachedTailEnd) {
          scanResult = {
            hasSecondaryLicense: false,
            reachedTailEnd: true,
            offset: tail.length,
            sawSecondaryLicenseCue,
          }
          return true
        }
        return
      }
      if (isCorporateAttributionSemicolonComment(segment, knownIds, lookup)) {
        if (reachedTailEnd) {
          scanResult = {
            hasSecondaryLicense: false,
            reachedTailEnd: true,
            offset: tail.length,
            sawSecondaryLicenseCue,
          }
          return true
        }
        return
      }

      if (
        sawSecondaryLicenseCue &&
        (hasSpdxLikeSemicolonSegment(segment, knownIds, lookup) ||
          getHasNamedLicenseTitle())
      ) {
        scanResult = {
          hasSecondaryLicense: true,
          reachedTailEnd,
          offset: segmentEnd,
          sawSecondaryLicenseCue,
        }
        return true
      }

      // A bare license reference is only a secondary license when it is the
      // first tail segment or appears in the same segment as a cue. Later
      // cue-following references use the broader semicolon segment check above.
      if (
        getHasLicenseReference() &&
        (hasProjectScopedReference(segment) ||
          (allowFirstSegmentBareLicenseReference && index === 0) ||
          hasSameSegmentSecondaryLicenseCue)
      ) {
        scanResult = {
          hasSecondaryLicense: true,
          reachedTailEnd,
          offset: segmentEnd,
          sawSecondaryLicenseCue,
        }
        return true
      }
      if (hasSameSegmentSecondaryLicenseCue) sawSecondaryLicenseCue = true

      if (reachedTailEnd) {
        scanResult = {
          hasSecondaryLicense: false,
          reachedTailEnd: true,
          offset: tail.length,
          sawSecondaryLicenseCue,
        }
        return true
      }
    },
  )
  if (scanResult) return scanResult
  return {
    hasSecondaryLicense: false,
    reachedTailEnd: bounds.reachedTailEnd,
    offset: bounds.offset,
    sawSecondaryLicenseCue,
  }
}

function isCorporateAttributionSemicolonComment(
  segment: string,
  knownIds?: Set<string>,
  lookup?: KnownIdLookup,
): boolean {
  const tokens = Array.from(
    segment.matchAll(spdxExpressionTokenPattern),
    (match) => match[0],
  )
  const spdxLikeTokens = tokens.filter((token) =>
    hasSpdxLikeSemicolonToken(token, knownIds, lookup),
  )
  return (
    spdxLikeTokens.length === 1 &&
    /^[\sA-Za-z0-9.+:-]+,\s*(?:BV|Corp|Corporation|GmbH|Inc|LLC|Ltd|NV|PLC|SAS)\.?$/i.test(
      segment.trim(),
    )
  )
}

function hasSecondaryLicenseSemicolonTail(
  tail: string,
  knownIds?: Set<string>,
  lookup?: KnownIdLookup,
): boolean {
  const scan = scanSecondaryLicenseSemicolonTail(tail, knownIds, lookup)
  if (scan.hasSecondaryLicense) return true
  if (scan.reachedTailEnd) return false
  return hasUnscannedSecondaryLicenseTail(
    tail.slice(scan.offset),
    scan.sawSecondaryLicenseCue,
    knownIds,
    lookup,
  )
}

export function spdxLikeAnnotatedLicenseNameLeadingId(
  expression: string,
  knownIds?: Set<string>,
): string | undefined {
  const lookup = knownIdLookupFor(knownIds)
  const firstTokenMatch = /[A-Za-z0-9.+:-]+/.exec(expression)
  return hasSpdxLikeAnnotatedLicenseNameLeadingToken(
    expression,
    firstTokenMatch || undefined,
    knownIds,
    lookup,
  )
    ? firstTokenMatch?.[0]
    : undefined
}

function spdxInlineCommentTailEndIndex(expression: string): number | undefined {
  const inlineComment = /(^|\s|[A-Za-z0-9.+:)-])(#|\/\/|--(?=\s|$)).*$/u.exec(
    expression,
  )
  return inlineComment?.index === undefined
    ? undefined
    : inlineComment.index + (inlineComment[1]?.length || 0)
}

export function trimSpdxInlineCommentTail(expression: string): string {
  const endIndex = spdxInlineCommentTailEndIndex(expression)
  return endIndex === undefined
    ? expression.trim()
    : expression.slice(0, endIndex).trim()
}

function isBlockCommentMarker(markerText: string): boolean {
  const trimmed = markerText.trim()
  return /\/\*/.test(trimmed) || /^\*+!?$/.test(trimmed)
}

export function trimSpdxExpressionTail(
  expression: string,
  knownIds?: Set<string>,
  markerText = '',
  allowBareClosingMarkers = true,
  lookup = knownIdLookupFor(knownIds),
): string {
  let endIndex = expression.length
  const tailMarkers = ['/*']
  if (allowBareClosingMarkers || markerText.includes('<!--')) {
    tailMarkers.push('-->')
  }
  if (allowBareClosingMarkers || isBlockCommentMarker(markerText)) {
    tailMarkers.push('*/')
  }
  for (const marker of tailMarkers) {
    const markerIndex = expression.indexOf(marker)
    if (markerIndex >= 0 && markerIndex < endIndex) endIndex = markerIndex
  }
  const inlineCommentEndIndex = spdxInlineCommentTailEndIndex(expression)
  if (inlineCommentEndIndex !== undefined && inlineCommentEndIndex < endIndex) {
    endIndex = inlineCommentEndIndex
  }
  const semicolonComment = /(^|\s|[A-Za-z0-9.+:)-]);(.*)$/u.exec(expression)
  if (semicolonComment?.index !== undefined) {
    const semicolonIndex =
      semicolonComment.index + (semicolonComment[1]?.length || 0)
    if (semicolonIndex < endIndex) {
      const tail = semicolonComment[2] || ''
      const spdxLikeTailEnd = consecutiveSpdxLikeSemicolonTailEnd(
        tail,
        knownIds,
        lookup,
      )
      if (spdxLikeTailEnd !== undefined) {
        const trimmedTailEnd = semicolonIndex + 1 + spdxLikeTailEnd
        if (trimmedTailEnd < endIndex) endIndex = trimmedTailEnd
      } else if (!hasSecondaryLicenseSemicolonTail(tail, knownIds, lookup)) {
        endIndex = semicolonIndex
      }
    }
  }
  return expression.slice(0, endIndex).trim()
}

export function hasSpdxIdToken(
  expression: string,
  knownIds?: Set<string>,
): boolean {
  const lookup = knownIdLookupFor(knownIds)
  const trimmedExpression = trimSpdxExpressionTail(
    expression,
    knownIds,
    '',
    true,
    lookup,
  )
  const tokens = trimmedExpression.match(/[A-Za-z0-9.+:-]+/g) || []
  return (
    hasValidSpdxExpressionShape(trimmedExpression) &&
    tokens.some((token) => isSpdxLikeIdToken(token, knownIds, lookup)) &&
    tokens.every(
      (token) =>
        isSpdxExpressionOperator(token) ||
        isSpdxLikeIdToken(token, knownIds, lookup),
    )
  )
}

function sourceCommentStarts(text: string): Set<number> {
  return new Set(
    sourceContainerExclusions(text, new Set())
      .filter(
        ({ start }) =>
          text.startsWith('/*', start) || text.startsWith('//', start),
      )
      .map(({ start }) => start),
  )
}

function separateSpdxCommentDeclarations(text: string): string {
  const parts: string[] = []
  const markerPattern = /<!--|\/\*|\/\/|[#;]|--?|\*+/g
  let copiedThrough = 0
  let block: { close: string; atBoundary: boolean } | undefined
  let parsedComments: Set<number> | undefined
  let parsedDecrements: Set<number> | undefined
  let sourceAnalysisText: string | undefined
  // Neutralize only complete bare declarations, preserving offsets and shells.
  const sourceText = (): string =>
    (sourceAnalysisText ??= text.replace(
      /(?:^|[\r\n])[^\S\r\n]*SPDX-License-Identifier:[ \t]*([^\r\n]*)/gi,
      (line, expression: string) =>
        hasValidSpdxExpressionShape(expression.trim())
          ? line.replace(/[^\r\n\u2028\u2029]/g, ' ')
          : line,
    ))

  // Scan each span once. A marker inside a comment cannot open a new shell.
  for (const lineMatch of text.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
    const line = lineMatch[0]
    const lineStart = lineMatch.index
    let index = 0
    let atBoundary = true
    let lineComments: Set<number> | undefined
    let lineDecrements: Set<number> | undefined
    const isSourceComment = (start: number): boolean => {
      parsedComments ??= sourceCommentStarts(sourceText())
      if (parsedComments.has(lineStart + start)) return true
      if (line.length === text.length) return false
      // Mixed license prose can prevent parsing the whole source document.
      lineComments ??= sourceCommentStarts(line)
      return lineComments.has(start)
    }
    const isSourceDecrement = (start: number): boolean => {
      parsedDecrements ??= sourcePrefixDecrementStarts(sourceText())
      if (parsedDecrements.has(lineStart + start)) return true
      if (line.length === text.length) return false
      lineDecrements ??= sourcePrefixDecrementStarts(line)
      return lineDecrements.has(start)
    }

    while (index < line.length) {
      if (block) {
        const close = line.indexOf(block.close, index)
        if (close < 0) break
        index = close + block.close.length
        // Source punctuation after a comment still belongs to its source context.
        atBoundary = block.atBoundary
        block = undefined
      }
      markerPattern.lastIndex = index
      const marker = markerPattern.exec(line)
      if (!marker) break
      atBoundary &&= !/\S/.test(line.slice(index, marker.index))
      const shell = marker[0]
      // A possible SQL comment cannot establish JS through its own contents.
      if (
        shell === '--' &&
        (atBoundary || /[\s;]/.test(line[marker.index - 1] || ''))
      ) {
        if (isSourceDecrement(marker.index)) {
          atBoundary = false
          index = marker.index + shell.length
          continue
        }
        if (!atBoundary) break
      }
      const isBlock = shell === '/*' || shell === '<!--'
      const isSlashComment = shell === '/*' || shell === '//'
      const confirmed =
        atBoundary || (isSlashComment && isSourceComment(marker.index))
      index = marker.index + shell.length

      if (!isBlock && !isSlashComment && !confirmed) {
        atBoundary = false
        continue
      }
      if (confirmed && marker.index > 0) {
        const start = lineStart + marker.index
        parts.push(text.slice(copiedThrough, start), '\n')
        copiedThrough = start
      }
      if (!isBlock) break
      block = { close: shell === '/*' ? '*/' : '-->', atBoundary }
    }
  }
  if (parts.length === 0) return text
  parts.push(text.slice(copiedThrough))
  return parts.join('')
}

function lispBlockCommentEnd(text: string, start: number): number {
  let depth = 1
  let i = start + 2
  while (i < text.length && depth > 0) {
    if (text.startsWith('#|', i)) {
      depth++
      i += 2
    } else if (text.startsWith('|#', i)) {
      depth--
      i += 2
    } else {
      i++
    }
  }
  return depth === 0 ? i : -1
}

function maskLispBlockDeclarations(
  block: string,
  closed: boolean,
  separateContainers: boolean,
): string {
  if (
    !/SPDX-(?:License-Identifier:|Snippet(?:Begin|End)\b)|REUSE-Ignore(?:Start|End)\b/i.test(
      block,
    )
  )
    return block
  const body = block.slice(2, closed ? -2 : undefined)
  // Keep prose and delimiters intact, including restrictions beside disabled forms.
  const example = closed
    ? body.search(/(?:^|[\r\n])[ \t]*(?:examples?[ \t]*:|\([a-z][\w-]*(?=\s))/i)
    : 0
  if (example >= 0) {
    const start = 2 + example
    return (
      block.slice(0, start) +
      block
        .slice(start)
        .replace(
          /(?:SPDX-Snippet(?:Begin|End)|REUSE-Ignore(?:Start|End))\b/g,
          (tag) => ' '.repeat(tag.length),
        )
        .replace(
          /SPDX-License-Identifier:([ \tA-Za-z0-9.+:()-]*)/gi,
          (field, value: string) => {
            // A leftover ID would still count as conflicting license text.
            if (hasValidSpdxExpressionShape(value) && hasSpdxIdToken(value))
              return ' '.repeat(field.length)
            return field.replace(/SPDX-License-Identifier:/gi, (tag: string) =>
              ' '.repeat(tag.length),
            )
          },
        )
    )
  }
  if (
    separateContainers &&
    /^[ \t]*(?:;+[ \t]*)?SPDX-License-Identifier:[^\r\n]*$/i.test(body)
  )
    return '\n ' + body + ' \n'
  return block
}

function skipLispTrivia(text: string, i: number): number {
  while (i < text.length) {
    if (/\s/.test(text[i])) i++
    else if (text[i] === ';') {
      while (i < text.length && !/[\r\n]/.test(text[i])) i++
    } else if (text.startsWith('#|', i)) {
      i = lispBlockCommentEnd(text, i)
      if (i < 0) return text.length
    } else break
  }
  return i
}

// Require a recognizable first Lisp form, not parentheses or semicolons alone.
function hasLispSourceStart(text: string): boolean {
  const open = skipLispTrivia(text, 0)
  if (text[open] !== '(') return false
  const head =
    /(defvar|defconst|defparameter|defun|defmacro|setq)|(message|print|format)|require|rx/iy
  head.lastIndex = skipLispTrivia(text, open + 1)
  const match = head.exec(text)
  if (!match) return false
  const arg = skipLispTrivia(text, head.lastIndex)
  if (arg === head.lastIndex) return false
  if (match[1]) return /[\w*]/.test(text[arg] || '')
  if (match[2]) return text[arg] === '"'
  if (match[0].toLowerCase() === 'rx')
    return match[0] === 'rx' && text[arg] === '('
  const feature = /'[\w-]+/y
  feature.lastIndex = arg
  return (
    feature.test(text) && text[skipLispTrivia(text, feature.lastIndex)] === ')'
  )
}

function isRxRequire(text: string, head: number): boolean {
  if (!text.startsWith('require', head)) return false
  const arg = skipLispTrivia(text, head + 'require'.length)
  return (
    text.startsWith("'rx", arg) && text[skipLispTrivia(text, arg + 3)] === ')'
  )
}

function hasLocalRxOperands(text: string, start: number): boolean {
  const atom = /"(?:\\[\s\S]|[^"\\])*"|[\w-]+/y
  let i = skipLispTrivia(text, start)
  while (i < text.length) {
    // A nested operand starts its own form; don't rescan its contents here.
    if (text[i] === '(') return true
    atom.lastIndex = i
    if (!atom.test(text)) return false
    i = skipLispTrivia(text, atom.lastIndex)
    if (text[i] === ')') return true
  }
  return false
}

function maskLispSpdxSource(text: string, separateContainers: boolean): string {
  const parts: string[] = []
  const header = /;+[ \t]*SPDX-License-Identifier:/iy
  const tokenBoundary = (char: string | undefined) =>
    char === undefined || /[\s()[\]';]/.test(char)
  let copied = 0
  let lineHasCode = false
  let depth = 0
  let rxDepth = 0
  let rxRequired = false
  let quotedOpen = -1
  let quotedDepth = 0
  const quoteHead = /quote(?=[\s();])/iy
  let formHead = -1
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === ';') {
      header.lastIndex = i
      if (lineHasCode && header.test(text)) {
        parts.push(text.slice(copied, i), '\n')
        copied = i
      }
      while (i + 1 < text.length && !/[\r\n]/.test(text[i + 1])) i++
    } else if (text.startsWith('#|', i)) {
      const end = lispBlockCommentEnd(text, i)
      const next = end < 0 ? text.length : end
      const block = text.slice(i, next)
      const masked = maskLispBlockDeclarations(
        block,
        end >= 0,
        separateContainers,
      )
      if (masked !== block) {
        parts.push(text.slice(copied, i), masked)
        copied = next
      }
      i = next - 1
      lineHasCode = true
    } else if (
      char === '?' &&
      text[i + 1] === '|' &&
      tokenBoundary(text[i - 1]) &&
      tokenBoundary(text[i + 2])
    ) {
      // Emacs Lisp's ?| character does not open a Common Lisp escaped symbol.
      i++
      lineHasCode = true
    } else if (char === "'" || char === '`') {
      quotedOpen = skipLispTrivia(text, i + 1)
      lineHasCode = true
    } else if (char === '(') {
      depth++
      formHead = skipLispTrivia(text, i + 1)
      quoteHead.lastIndex = formHead
      if (!quotedDepth && (i === quotedOpen || quoteHead.test(text)))
        quotedDepth = depth
      if (!quotedDepth) {
        if (depth === 1 && isRxRequire(text, formHead)) rxRequired = true
        if (
          !rxDepth &&
          text.startsWith('rx', formHead) &&
          tokenBoundary(text[formHead + 2])
        )
          rxDepth = depth
      }
      lineHasCode = true
    } else if (char === ')') {
      if (depth === rxDepth) rxDepth = 0
      if (depth === quotedDepth) quotedDepth = 0
      depth = Math.max(0, depth - 1)
      lineHasCode = true
    } else if (
      char === '|' &&
      rxDepth &&
      !quotedDepth &&
      i === formHead &&
      tokenBoundary(text[i + 1]) &&
      (rxRequired || hasLocalRxOperands(text, i + 1))
    ) {
      // A second masking pass may no longer see the string operands.
      parts.push(text.slice(copied, i), ' ')
      copied = i + 1
      lineHasCode = true
    } else if (char === '"' || char === '|') {
      const start = i++
      parts.push(text.slice(copied, start))
      for (; i < text.length && text[i] !== char; i++) {
        if (text[i] === '\\') i++
      }
      copied = Math.min(i + 1, text.length)
      parts.push(text.slice(start, copied).replace(/[^\r\n]/g, ' '))
      lineHasCode = true
    } else if (char === '\\') {
      i++
      lineHasCode = true
    } else if (char === '\r' || char === '\n') {
      lineHasCode = false
    } else if (char !== ' ' && char !== '\t') {
      lineHasCode = true
    }
  }
  return parts.length ? parts.join('') + text.slice(copied) : text
}

function isExampleLabel(nodes: PhrasingContent[]): boolean {
  const pending = nodes.slice().reverse()
  let text = ''
  while (pending.length) {
    const node = pending.pop()!
    if (node.type === 'text') text += node.value
    else if (node.type === 'strong' || node.type === 'emphasis') {
      for (let i = node.children.length - 1; i >= 0; i--)
        pending.push(node.children[i])
    } else return false
  }
  return /^(?:for\s+)?(?:example|sample)s?:$/i.test(text.trim())
}

type ExampleRange = { start: number; end: number }

function maskLabeledField(input: string, code: ExampleRange[] = []): string {
  const labels =
    /^[ \t]*(?:(#+|\/\/[/!]*)[ \t]+)?(\*{1,3}|_{1,3}|)(?:for[ \t]+)?(?:example|sample)s?(?::\2|\2:)[ \t]*(?:\r\n?|\n)(?:[ \t]*(?:\r\n?|\n))*/gim
  const newline = /[\r\n]/g
  const parts: string[] = []
  let copied = 0
  let block = 0
  let sourceLabels: Set<number> | undefined
  for (const label of input.matchAll(labels)) {
    while (block < code.length && code[block].end <= label.index) block++
    if (block < code.length && code[block].start <= label.index) continue
    const start = label.index + label[0].length
    newline.lastIndex = start
    const line = input.slice(start, newline.exec(input)?.index)
    if (!readSpdxDeclaration(line)) continue
    // An executable statement label is not a documentation caption.
    if (!label[1] && !label[2] && /^[ \t]*\w+:/i.test(label[0])) {
      sourceLabels ??= sourceStatementLabelStarts(input)
      if (sourceLabels.has(label.index + label[0].search(/\S/))) continue
    }
    const colon = start + line.indexOf(':')
    parts.push(input.slice(copied, colon), ' ')
    copied = colon + 1
  }
  return parts.length ? parts.join('') + input.slice(copied) : input
}

function maskLabeledDeclarationExamples(input: string): string {
  if (!/(?:example|sample)s?[*_]*:/i.test(input)) return input
  if (
    !input.includes('~~~') &&
    !input.includes('```') &&
    !/ {4}|\t/.test(input)
  )
    return maskLabeledField(input)
  // Both fenced and indented code can contain real headers. Only a sibling
  // example label disables that block, not a later block or declaration.
  const ranges: ExampleRange[] = []
  const code: ExampleRange[] = []
  const pending = [fromMarkdown(input).children]
  while (pending.length) {
    let afterLabel = false
    for (const node of pending.pop()!) {
      if (node.type === 'code') {
        const start = node.position?.start.offset
        const end = node.position?.end.offset
        if (start !== undefined && end !== undefined) {
          const range = { start, end }
          code.push(range)
          if (afterLabel) ranges.push(range)
        }
      }
      afterLabel =
        (node.type === 'heading' || node.type === 'paragraph') &&
        isExampleLabel(node.children)
      if ('children' in node) pending.push(node.children)
    }
  }
  const text = maskLabeledField(
    input,
    code.sort((a, b) => a.start - b.start),
  )
  if (!ranges.length) return text
  const parts: string[] = []
  let copied = 0
  for (const { start, end } of ranges.sort((a, b) => a.start - b.start)) {
    // Keep an inert sibling so a second pass cannot apply the same label
    // to the next source block after the example has been blanked.
    parts.push(
      text.slice(copied, start),
      '.',
      text.slice(start + 1, end).replace(/[^\r\n]/g, ' '),
    )
    copied = end
  }
  return parts.join('') + text.slice(copied)
}

export function maskSpdxSource(
  input: string,
  separateContainers = false,
  onUncertainShellScope?: () => void,
): string {
  input = maskShellHereDocuments(input, onUncertainShellScope)
  if (
    /SPDX-License-Identifier:/i.test(input) ||
    input.includes('SPDX-SnippetBegin') ||
    input.includes('REUSE-Ignore')
  ) {
    if (hasLispSourceStart(input))
      return maskSpdxSnippets(maskLispSpdxSource(input, separateContainers))
    input = maskLabeledDeclarationExamples(input)
  }
  return maskSpdxSnippets(
    maskCodeLiterals(input, {
      separateContainers,
      normalizeSourceLineEndings: true,
    }),
  )
}

// Both projections recognize the same field. Match positions stay in the
// projection that produced them because comment separation can insert newlines.
const declarationField =
  /[^\S\r\n]*(?:(<!--|\/\/[/!]*|\/\*+!?|\*+|#+|;+|--|-)\s*)?SPDX-License-Identifier:[ \t]*([^\r\n]*)/iy

export function readSpdxDeclaration(text: string, start = 0) {
  declarationField.lastIndex = start
  const match = declarationField.exec(text)
  if (!match) return undefined
  const marker = match[1] || ''
  const value = match[2]
  const wrapper =
    marker === '<!--' ? '-->' : isBlockCommentMarker(marker) ? '*/' : undefined
  return {
    marker,
    value,
    valueStart: declarationField.lastIndex - value.length,
    wrapper,
  }
}

export function spdxLineExpressions(
  input: string,
  knownIds?: Set<string>,
): string[] {
  if (!/spdx-license-identifier:/i.test(input)) return []
  const lookup = knownIdLookupFor(knownIds)
  if (bundledNoticeCue(input)) {
    // Attribute records before separating containers (notably code fences).
    const masked = maskSpdxSource(input)
    const scoped = withoutBundledSpdxFields(masked)
    if (scoped !== masked) input = scoped
  }
  const text = separateSpdxCommentDeclarations(maskSpdxSource(input, true))
  const expressions: string[] = []
  const newline = /\r\n?|\n/g
  for (let start = 0; start < text.length; start = newline.lastIndex) {
    const field = readSpdxDeclaration(text, start)
    if (field) {
      expressions.push(
        trimSpdxExpressionTail(
          field.value.trim(),
          knownIds,
          field.marker,
          false,
          lookup,
        ),
      )
    }
    newline.lastIndex = field ? field.valueStart + field.value.length : start
    if (!newline.test(text)) break
  }
  return expressions
}
