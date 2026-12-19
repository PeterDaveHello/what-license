import { legacyAliases } from '../data/legacy-aliases'
import { namedHeaderAliases } from '../data/license-header-aliases'
import { licenseHeaders } from '../data/license-headers.generated'
import { gnuFamilyIds } from '../data/license-meta'
import { spdxLicenseIds } from '../data/spdx-license-ids.generated'
import { inputTooLargeMessage, maxDiffResults, maxInputSize } from './constants'
import { detectSpdxIdentifier, type SpdxDetection } from './detect-spdx'
import {
  buildExplanation,
  buildGnuFamilyConflictExplanation,
  explainNormalizedDiffSegments,
  formatDiffSegments,
} from './explain'
import {
  analyzeGnuFamilyConflict,
  type GnuFamilyConflictAnalysis,
  type GnuFamilyConflictDetection,
} from './gnu-family-conflict'
import {
  canonicalLicenseHeaderTexts,
  orLaterHeaderTexts,
} from './license-header-texts'
import { markdownHeaderText, withoutListMarker } from './markdown-header-links'
import {
  copyrightYearTailPatternSource,
  licensedPurposeDeclarationExpression,
  lineCommentShellPattern,
  maskCodeLiterals,
  maskCompleteMarkdownQuote,
  modalPassiveRestrictionActionWords,
  modalPermissionDenialExpression,
  modalPurposeExpressions,
  modalPurposeTailExpression,
  modalRestrictionActionWords,
  modalRightsActionExpression,
  modalRightsAdverbExpression,
  modalRightsComplementExpression,
  modalRightsObjectPattern,
  normalizeLoose,
  normalizeStrict,
  permittedUsePlaceSuffixPattern,
  permittedUsePurposePattern,
  projectOwnedLicenseLabelSubjectPattern,
  projectPurposeDeclarationSubjectPattern,
  stripCommentShell,
  withNormalizationCache,
} from './normalize'
import { confidenceFromScore, resetInputShingleCache, scoreText } from './score'
import {
  attachDiffInput,
  attachDiffInputToResult,
  diffInputForResult,
} from './worker-transfer'
import {
  hasValidSpdxExpressionShape,
  hasSpdxIdToken,
  isMalformedCustomSpdxReferenceToken,
  isSpdxExceptionIdToken,
  isSpdxExpressionIdToken,
  isSpdxLikeIdToken,
  isStandaloneDocumentRefToken,
  maskSpdxSource,
  readSpdxDeclaration,
  spdxLikeAnnotatedLicenseNameLeadingId,
  spdxLineExpressions,
  trimSpdxExpressionTail,
  trimSpdxInlineCommentTail,
} from './spdx-expression'
import { cachedLowercaseSetFor, cachedSetSnapshotMatches } from './set-cache'
import {
  maskJavaScriptLiterals,
  proseAfterLicenseComment,
  sourceContainerExclusions,
} from './source-literals'
import type {
  Confidence,
  GnuDocumentIdentity,
  LegacyAlias,
  LicenseEntry,
  LicenseConflict,
  MatchResponse,
  MatchResult,
} from './types'
import {
  classifyInput,
  passiveLicenseDeclarationPredicate,
} from './classify-input'
import { withoutBundledLicenseSections } from './bundled-license-scope'

const legacyIds = new Set(legacyAliases.map((alias) => alias.legacyId))
const officialSpdxLicenseIds = new Set(spdxLicenseIds)
const lowercaseOfficialSpdxLicenseIds = new Set(
  spdxLicenseIds.map((id) => id.toLowerCase()),
)
const lowercaseLegacyIds = new Set(
  legacyAliases.map((alias) => alias.legacyId.toLowerCase()),
)
const legacyAliasCandidatesByLowercase = new Map(
  legacyAliases.map((alias) => [
    alias.legacyId.toLowerCase(),
    alias.candidates,
  ]),
)
const gnuCounterparts = new Map([
  ['GPL-2.0-only', 'GPL-2.0-or-later'],
  ['GPL-2.0-or-later', 'GPL-2.0-only'],
  ['GPL-3.0-only', 'GPL-3.0-or-later'],
  ['GPL-3.0-or-later', 'GPL-3.0-only'],
  ['AGPL-3.0-only', 'AGPL-3.0-or-later'],
  ['AGPL-3.0-or-later', 'AGPL-3.0-only'],
  ['LGPL-2.1-only', 'LGPL-2.1-or-later'],
  ['LGPL-2.1-or-later', 'LGPL-2.1-only'],
  ['LGPL-3.0-only', 'LGPL-3.0-or-later'],
  ['LGPL-3.0-or-later', 'LGPL-3.0-only'],
])
const confidenceOrder: Record<Confidence, number> = {
  Exact: 4,
  Likely: 3,
  Possible: 2,
  Unknown: 1,
}
const licenseLabelSubjectPrefixPattern =
  'current|main|primary|project|source|package'
const normalizedLicenseLabelPattern = `(?:(?:${licenseLabelSubjectPrefixPattern}) )?licen[cs]es?(?: identifiers?)?`
const normalizedPrefixedLicenseLabelPattern = `(?:${licenseLabelSubjectPrefixPattern}) licen[cs]es?(?: identifiers?)?`
const normalizedLicenseLabelDeclarationPattern = new RegExp(
  `^${normalizedLicenseLabelPattern}(?:$| (?!information\\b|details\\b|notice\\b|notices\\b|overviews?\\b|summar(?:y|ies)\\b|text\\b|terms\\b)\\S)`,
)
const normalizedStandaloneLicenseLabelPattern = new RegExp(
  `^${normalizedLicenseLabelPattern}$`,
)
const normalizedStandaloneLicenseLabelWithPrefixPattern = new RegExp(
  `^(?:(${licenseLabelSubjectPrefixPattern}) )?licen[cs]es?(?: identifiers?)?$`,
)
const normalizedInlineLicenseLabelPattern = new RegExp(
  `^${normalizedLicenseLabelPattern} `,
)
const normalizedPrefixedInlineLicenseLabelPattern = new RegExp(
  `^${normalizedPrefixedLicenseLabelPattern} $`,
)
const rawSpdxLikeBodyDeclarationLabelPattern = new RegExp(
  `^(?:(?:${normalizedLicenseLabelPattern})|license-identifier):\\s*`,
  'i',
)
const modalBrandingUseWords = new Set([
  'brand',
  'brands',
  'logo',
  'logos',
  'mark',
  'marks',
  'name',
  'names',
  'trademark',
  'trademarks',
])
const modalBrandingDescriptorStopWords = new Set([
  'and',
  'but',
  'by',
  'for',
  'in',
  'or',
  'the',
  'this',
  'to',
  'under',
  'with',
])
const modalUseObjectWords = new Set([
  'application',
  'app',
  'apps',
  'cli',
  'code',
  'codebase',
  'component',
  'file',
  'files',
  'library',
  'package',
  'product',
  'program',
  'project',
  'repo',
  'repos',
  'repository',
  'service',
  'software',
  'source',
  'tool',
  'tools',
  'work',
])
const modalUseScopeAdverbs = new Set([
  'commercially',
  'internally',
  'noncommercially',
  'personally',
])
const modalObjectDeterminers = new Set([
  'my',
  'our',
  'the',
  'these',
  'this',
  'those',
])
const noPrefixedRestrictionActionWords = new Set([
  'copying',
  'derivative',
  'derivatives',
  'distribution',
  'modification',
  'redistribution',
  'sublicensing',
])
const noPrefixedRestrictionScopedActionWords = new Set([
  ...noPrefixedRestrictionActionWords,
  'use',
  'usage',
])
const noPrefixedRestrictionNegationWords = new Set([
  'limitation',
  'limitations',
  'restriction',
  'restrictions',
])
const noPrefixedRestrictionScopeWords = new Set([
  'academic',
  'commercial',
  'demo',
  'documentation',
  'educational',
  'evaluation',
  'internal',
  'military',
  'noncommercial',
  'nonprofit',
  'personal',
  'private',
  'research',
  'test',
  'testing',
  'trial',
])
const knownIdsCache = new WeakMap<LicenseEntry[], Set<string>>()
const canonicalKnownIdByLowercaseCache = new WeakMap<
  Set<string>,
  { ids: string[]; map: Map<string, string> }
>()
const permissionRequiredRightWords = new Set([
  'changes',
  'copying',
  'derivative',
  'derivatives',
  'distribution',
  'modification',
  'modifications',
  'redistribution',
  'sublicensing',
  'use',
  'usage',
])
const permissionRequirementWords = new Set([
  'approval',
  'approvals',
  'authorisation',
  'authorisations',
  'authorization',
  'authorizations',
  'consent',
  'permission',
  'permissions',
])
const additionalLicenseRequirementModifiers = new Set([
  'additional',
  'commercial',
  'paid',
  'separate',
])
const permissionRequirementNegationWords = new Set(['no', 'not', 'without'])
const permissionNoticeWords = new Set(['notice', 'notices'])
const noticeDescriptorWords = new Set(['copyright', 'licence', 'license'])
const restrictiveTailSubjectDeterminers = new Set([
  'our',
  'that',
  'the',
  'these',
  'this',
  'those',
])
const sourceDisclosureSubjectWords = new Set([
  'changes',
  'derivative',
  'derivatives',
  'modification',
  'modifications',
])
const noPrefixedDerivativeWorkWords = new Set(['work', 'works'])
const warrantyWords = new Set(['warranty', 'warranties'])

function knownIdsFor(licenses: LicenseEntry[]): Set<string> {
  let knownIds = knownIdsCache.get(licenses)
  if (!knownIds) {
    knownIds = new Set(licenses.map((license) => license.licenseId))
    knownIdsCache.set(licenses, knownIds)
  }
  return knownIds
}

function canonicalKnownIdByLowercaseFor(
  knownIds: Set<string>,
): Map<string, string> {
  const cached = canonicalKnownIdByLowercaseCache.get(knownIds)
  if (cached && cachedSetSnapshotMatches(knownIds, cached.ids)) {
    return cached.map
  }

  const ids = Array.from(knownIds)
  const map = new Map(ids.map((id) => [id.toLowerCase(), id]))
  canonicalKnownIdByLowercaseCache.set(knownIds, { ids, map })
  return map
}

const licenseLineCache = new WeakMap<LicenseEntry, string[]>()
const licenseWordCache = new WeakMap<LicenseEntry, string[]>()
const minLicenseWordCountCache = new WeakMap<LicenseEntry[], number>()
const normalizedLicenseTextCache = new WeakMap<LicenseEntry[], string[]>()
const projectAllRightsReservedSubjectSource =
  '(?:(?:this|the|our) (?:project|project source|source code|codebase|software|package|repository|repo|library|program|application|component|product|service|code|source|work|file|source file)|(?:these|those) files|(?:main|primary) (?:project )?(?:source|code|software|package|library|program|application|repository|repo|files|file|source file))'
const projectAllRightsReservedSubjectBoundary =
  projectAllRightsReservedSubjectSource + '\\b(?! s\\b)'
const projectAllRightsReservedStrictGapWordSource =
  '(?:all|rights|has|have|retains|retain|reserves|reserve|is|are|was|were|remains|remain|uses?|includes?|bundles?|vendors?|contains?|depends|requires?|ships|third|party|dependenc(?:y|ies)|components?|modules?|libraries?|packages?|parsers?|helpers?|tools?|assets?|fonts?|plugins?|extensions?|addons?|that|which|it|they|these|those)'
const directProjectAllRightsReservedPattern = new RegExp(
  '\\b' +
    projectAllRightsReservedSubjectBoundary +
    '(?: (?!all\\b|rights\\b)[a-z0-9<>]+){0,16} (?:has|have|retains|retain|reserves|reserve|is|are|was|were|remains|remain) all rights reserved\\b',
)
const strictDirectProjectAllRightsReservedPattern = new RegExp(
  '\\b' +
    projectAllRightsReservedSubjectBoundary +
    `(?: (?!${projectAllRightsReservedStrictGapWordSource}\\b)[a-z0-9<>]+){0,3} (?:has|have|retains|retain|reserves|reserve|is|are|was|were|remains|remain) all rights reserved\\b`,
)
const allRightsReservedByProjectPattern = new RegExp(
  '\\ball rights reserved by ' + projectAllRightsReservedSubjectBoundary,
)
const thirdPartyAllRightsReservedSubjectNounSource =
  '(?:dependenc(?:y|ies)|components?|modules?|libraries?|packages?|parsers?|helpers?|tools?|assets?|fonts?|plugins?|extensions?|add ons?|addons?)'
// These patterns run on loose-normalized text where apostrophes become spaces.
const allRightsReservedByProjectDependencyPattern = new RegExp(
  `\\ball rights reserved by (?:(?:this|the|our) project(?: s|s)?|(?:these|those) files(?: s)?) ${thirdPartyAllRightsReservedSubjectNounSource}\\b`,
)
const explicitThirdPartyAllRightsReservedSubjectPattern = new RegExp(
  `\\b(?:third party|bundled|vendored|external|included|embedded) (?:${thirdPartyAllRightsReservedSubjectNounSource}|code|source|software)(?: (?!and\\b|or\\b|but\\b)[a-z0-9<>]+){0,8} (?:that|which) (?:has|have|retains|retain|reserves|reserve|is|are|was|were|remains|remain) all rights reserved\\b`,
)
const bareThirdPartyAllRightsReservedSubjectPattern = new RegExp(
  `\\b${thirdPartyAllRightsReservedSubjectNounSource} (?:has|have|retains|retain|reserves|reserve|is|are|was|were|remains|remain) all rights reserved\\b`,
)
const projectDependencyAllRightsReservedSubjectPattern = new RegExp(
  `\\b(?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|our (?:project|code|source|software|library|package|repository|repo|files|program|application)) (?:has|have|uses|use|includes|include|bundles|bundle|vendors|vendor|ships with|contains|contain|depends on|depend on|depends upon|depend upon|requires|require)(?: (?!and\\b|or\\b|but\\b|no\\b)[a-z0-9<>]+){0,8} ${thirdPartyAllRightsReservedSubjectNounSource}(?: (?!and\\b|or\\b|but\\b)[a-z0-9<>]+){0,8} (?:that|which) (?:has|have|retains|retain|reserves|reserve|is|are|was|were|remains|remain) all rights reserved\\b`,
)
const projectDependencyPronounAllRightsReservedSubjectPattern = new RegExp(
  `\\b(?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|our (?:project|code|source|software|library|package|repository|repo|files|program|application)) (?:has|have|uses|use|includes|include|bundles|bundle|vendors|vendor|ships with|contains|contain|depends on|depend on|depends upon|depend upon|requires|require)(?: (?!and\\b|or\\b|but\\b|no\\b)[a-z0-9<>]+){0,8} ${thirdPartyAllRightsReservedSubjectNounSource}(?: (?!and\\b|or\\b|but\\b)[a-z0-9<>]+){0,4} (?:it|they|this|that|these|those) (?:has|have|retains|retain|reserves|reserve|is|are|was|were|remains|remain) all rights reserved\\b`,
)
const explicitThirdPartyBodyContextPattern =
  /\b(?:third party|bundled|vendored|(?:external|included|embedded) (?:asset|assets|font|fonts|component|components|module|modules|library|libraries|package|packages|parser|parsers|helper|helpers|tool|tools|plugin|plugins|extension|extensions|add on|add ons|addon|addons|code|source|software|dependency|dependencies))\b/
const negatedThirdPartyBodyContextPattern =
  /\b(?:no|without(?: any)?) (?:(?:third party|bundled|vendored|external|included|embedded) )?(?:asset|assets|font|fonts|component|components|module|modules|library|libraries|package|packages|parser|parsers|helper|helpers|tool|tools|plugin|plugins|extension|extensions|add on|add ons|addon|addons|code|source|software|dependency|dependencies)\b|\b(?:no|without(?: any)?) third party\b/g
const maxFullLicensePrefixBodyWords = 20_000
// This caps the prefix matching window, not the tail scanned after a match.
const maxFullLicensePrefixBodyCharacters = 200_000
const maxFullLicensePrefixAnchorChecks = 100_000
const maxFullLicensePrefixAnchorOccurrences = 256
const maxTotalFullLicensePrefixAnchorChecks = 1_000_000
const maxFullLicensePrefixCacheInputCharacters = 200_000
const maxFullLicensePrefixCacheEntries = 4_096
const maxFullLicensePrefixCacheCharacters = 3_000_000
const maxSpdxDeclarationPrefixTokens = 64
const maxThirdPartyRestrictiveScopeSkippedTokens = 48
const minGnuBodyRecall = 0.98
const minGnuBodyPrecision = 0.95
const minGnuNoticeFamilyBodyRecall = 0.95
const minHeaderF1ForLikely = 0.002
const minHeaderF1ForPossible = 0.001
const thirdPartyRestrictiveScopeAnchorSource = String.raw`\b(?:third party|bundled|vendored|external|included|embedded)\b`
const thirdPartyRestrictiveScopeAnchorPattern = new RegExp(
  thirdPartyRestrictiveScopeAnchorSource,
  'g',
)
const thirdPartyRestrictiveScopePhrasePattern =
  /^(?:for|only for|not for|restricted to|limited to) (?:commercial|noncommercial|non commercial|internal|private|evaluation|academic|educational|nonprofit|non profit|personal|research|test|testing|trial|demo)\b/
type FullLicensePrefixTextCache = {
  input: string
  texts: Map<string, string>
  characterCount: number
}
type FullLicensePrefixTotalBudget = {
  anchorChecks: number
  prefixTexts?: FullLicensePrefixTextCache
}
type FullLicensePrefixBudget = {
  anchorChecks: number
  aliases: HeaderAlias[]
  allowCopyrightRestrictions: boolean
  totalBudget?: FullLicensePrefixTotalBudget
}
const licenseByIdCache = new WeakMap<
  LicenseEntry[],
  Map<string, LicenseEntry>
>()
const headerAliasCache = new WeakMap<LicenseEntry[], HeaderAlias[]>()
const headerAliasesByFirstWordCache = new WeakMap<
  HeaderAlias[],
  Map<string, HeaderAlias[]>
>()
const aliasWordsByFirstWordCache = new WeakMap<
  string[][],
  Map<string, string[][]>
>()
const restrictiveNamedHeaderContextCache = new WeakMap<
  LicenseEntry[],
  { input: string; restrictive: boolean }
>()
const negatedHeaderPrefixWordLimit = 32

interface HeaderAlias {
  licenseId: string
  words: string[]
  sameLicenseWords?: string[][]
  allowBareTitle?: boolean
  legacyAlias?: LegacyAlias
}

type GnuFamily = 'AGPL' | 'LGPL' | 'GPL'

interface GnuNotice {
  family: GnuFamily
  version?: string
  wording: string
}

interface GnuReviewContext {
  notice?: GnuNotice
  inputOrLater: boolean
  familyConflict?: GnuFamilyConflictDetection
  projectEvidence?: GnuBodyProjectEvidence
}

type LicenseLabelSpdxDetection =
  | {
      detection: SpdxDetection
      malformedDeclaredIds?: never
      body: string
    }
  | {
      detection?: never
      malformedDeclaredIds: Set<string>
      body: string
    }

const blockCommentOpenShellPattern = /^\s*\/\*/
const blockCommentCloseShellPattern = /\*+\/\s*$/
const blockCommentCloseTailPattern = /\*+\//

const thirdPartyGnuNoticeNouns = new Set([
  'dependency',
  'dependencies',
  'component',
  'components',
  'module',
  'modules',
  'library',
  'libraries',
  'package',
  'packages',
  'parser',
  'parsers',
  'helper',
  'helpers',
  'tool',
  'tools',
  'font',
  'fonts',
  'sdk',
  'sdks',
  'framework',
  'frameworks',
  'service',
  'services',
  'product',
  'products',
  'application',
  'applications',
  'program',
  'programs',
  'software',
  'code',
  'binary',
  'binaries',
  'file',
  'files',
  'work',
  'works',
  'portion',
  'portions',
  'artifact',
  'artifacts',
  'bundle',
  'bundles',
  'bundled',
  'distribution',
  'distributions',
  'plugin',
  'plugins',
  'extension',
  'extensions',
])
const thirdPartyGnuNoticeModifiers = new Set([
  'popular',
  'modified',
  'common',
  'standard',
])
const thirdPartyGnuNoticeStates = [
  ['uses'],
  ['uses', 'the'],
  ['utilizes'],
  ['utilizes', 'the'],
  ['utilize'],
  ['utilize', 'the'],
  ['incorporates'],
  ['incorporates', 'the'],
  ['incorporate'],
  ['incorporate', 'the'],
  ['include'],
  ['include', 'the'],
  ['includes'],
  ['includes', 'the'],
  ['with'],
  ['with', 'the'],
  ['is', 'shipped', 'with'],
  ['is', 'shipped', 'with', 'the'],
  ['are', 'shipped', 'with'],
  ['are', 'shipped', 'with', 'the'],
  ['use'],
  ['use', 'the'],
  ['is', 'under'],
  ['is', 'under', 'the'],
  ['are', 'under'],
  ['are', 'under', 'the'],
  ['is', 'licensed', 'under'],
  ['is', 'licenced', 'under'],
  ['is', 'licensed', 'under', 'the'],
  ['is', 'licenced', 'under', 'the'],
  ['is', 'licensed', 'under', 'terms', 'of'],
  ['is', 'licenced', 'under', 'terms', 'of'],
  ['is', 'licensed', 'under', 'terms', 'of', 'the'],
  ['is', 'licenced', 'under', 'terms', 'of', 'the'],
  ['is', 'licensed', 'under', 'the', 'terms', 'of'],
  ['is', 'licenced', 'under', 'the', 'terms', 'of'],
  ['is', 'licensed', 'under', 'the', 'terms', 'of', 'the'],
  ['is', 'licenced', 'under', 'the', 'terms', 'of', 'the'],
  ['are', 'licensed', 'under'],
  ['are', 'licenced', 'under'],
  ['are', 'licensed', 'under', 'the'],
  ['are', 'licenced', 'under', 'the'],
  ['are', 'licensed', 'under', 'terms', 'of'],
  ['are', 'licenced', 'under', 'terms', 'of'],
  ['are', 'licensed', 'under', 'terms', 'of', 'the'],
  ['are', 'licenced', 'under', 'terms', 'of', 'the'],
  ['are', 'licensed', 'under', 'the', 'terms', 'of'],
  ['are', 'licenced', 'under', 'the', 'terms', 'of'],
  ['are', 'licensed', 'under', 'the', 'terms', 'of', 'the'],
  ['are', 'licenced', 'under', 'the', 'terms', 'of', 'the'],
  ['subject', 'to', 'terms', 'of'],
  ['subject', 'to', 'terms', 'of', 'the'],
  ['subject', 'to', 'the', 'terms', 'of'],
  ['subject', 'to', 'the', 'terms', 'of', 'the'],
]
const gnuFamilyPattern =
  /\b(?:gnu\s+(?:(affero)\s+|((?:lesser|library))\s+)?general\s+public\s+license|(agpl|lgpl|gpl)(?=\b|v\s*[0-9]))/
const gnuAdjacentSpdxPattern =
  /^\s*-\s*([0-9]+(?:\.[0-9]+)?)\s*-\s*(only|or-later)\b/
const gnuAdjacentLegacyPlusPattern =
  /^(?:-|\s*(?:version\s+|v)?)([0-9]+(?:\.[0-9]+)?)\+/
const gnuVersionPattern =
  /\b(?:either\s+)?version\s+([0-9]+(?:\.[0-9]+)?)\b|\bv\s*([0-9]+(?:\.[0-9]+)?)\b/

function normalizeGnuVersion(version: string): string {
  return version.includes('.') ? version : version + '.0'
}

function detectGnuNotice(text: string): GnuNotice | undefined {
  const strict = normalizeStrict(text)
  const familyMatch = gnuFamilyPattern.exec(strict)
  if (!familyMatch) return undefined

  let family: GnuFamily = 'GPL'
  if (familyMatch[1] || familyMatch[3] === 'agpl') {
    family = 'AGPL'
  } else if (familyMatch[2] || familyMatch[3] === 'lgpl') {
    family = 'LGPL'
  }

  const noticeStart = familyMatch.index
  const nearbyStart = familyMatch.index + familyMatch[0].length
  const nearbyText = strict.slice(nearbyStart, nearbyStart + 240)
  const paragraphEnd = nearbyText.search(/\n\s*\n/)
  const nearbyParagraph =
    paragraphEnd === -1 ? nearbyText : nearbyText.slice(0, paragraphEnd)
  const adjacentSpdxMatch = gnuAdjacentSpdxPattern.exec(nearbyText)
  if (adjacentSpdxMatch) {
    const parsed = parseGnuLicenseId(
      `${family}-${normalizeGnuVersion(adjacentSpdxMatch[1])}-${adjacentSpdxMatch[2]}`,
    )
    if (parsed) {
      const versionEnd = nearbyStart + adjacentSpdxMatch[0].length
      return {
        family: parsed.family,
        version: parsed.version,
        wording: strict.slice(noticeStart, versionEnd),
      }
    }
  }

  const adjacentLegacyPlusMatch = gnuAdjacentLegacyPlusPattern.exec(nearbyText)
  if (adjacentLegacyPlusMatch) {
    const parsed = parseGnuLicenseId(
      `${family}-${normalizeGnuVersion(adjacentLegacyPlusMatch[1])}-or-later`,
    )
    if (parsed) {
      const versionEnd = nearbyStart + adjacentLegacyPlusMatch[0].length
      return {
        family: parsed.family,
        version: parsed.version,
        wording: strict.slice(noticeStart, versionEnd),
      }
    }
  }

  const versionMatch = gnuVersionPattern.exec(nearbyParagraph)
  if (!versionMatch) {
    const wordingTail = strict.slice(nearbyStart, nearbyStart + 120)
    const sentenceEnd = wordingTail.search(/[.!?](?:\s|$)/)
    const noticeEnd =
      sentenceEnd === -1 ? nearbyStart + 120 : nearbyStart + sentenceEnd + 1
    return { family, wording: strict.slice(noticeStart, noticeEnd) }
  }

  const version = normalizeGnuVersion(versionMatch[1] || versionMatch[2])
  const versionEnd = nearbyStart + versionMatch.index + versionMatch[0].length
  const wordingTail = strict.slice(versionEnd, versionEnd + 160)
  const onlyMatch = /^\s*only\b/.exec(wordingTail)
  if (onlyMatch) {
    return {
      family,
      version,
      wording: strict.slice(noticeStart, versionEnd + onlyMatch[0].length),
    }
  }
  const sentenceEnd = wordingTail.search(/[.!?](?:\s|$)/)
  const noticeEnd =
    sentenceEnd === -1 ? versionEnd + 160 : versionEnd + sentenceEnd + 1

  return {
    family,
    version,
    wording: strict.slice(noticeStart, noticeEnd),
  }
}

function parseGnuLicenseId(
  licenseId: string,
): { family: GnuFamily; version: string } | undefined {
  const match = /^(AGPL|LGPL|GPL)-([0-9]+\.[0-9]+)-(?:only|or-later)$/.exec(
    licenseId,
  )
  if (!match) return undefined
  return { family: match[1] as GnuFamily, version: match[2] }
}

function isRelevantGnuCandidate(
  context: GnuReviewContext,
  licenseId: string,
): boolean {
  const parsed = parseGnuLicenseId(licenseId)
  if (!parsed || !context.notice) return true
  if (parsed.family !== context.notice.family) return false
  return !context.notice.version || parsed.version === context.notice.version
}

function hasStrongGnuBodyMatch(
  inputType: MatchResult['inputType'],
  score: MatchResult['score'],
): boolean {
  return (
    inputType === 'full-license-text' ||
    (inputType === 'mixed-license-text' && score.recall >= minGnuBodyRecall)
  )
}

function isRelevantGnuResult(
  context: GnuReviewContext,
  licenseId: string,
  input: string,
  inputType: MatchResult['inputType'],
  score: MatchResult['score'],
): boolean {
  const parsed = parseGnuLicenseId(licenseId)
  if (!parsed) return true
  if (context.familyConflict?.affectedLicenseIds.includes(licenseId)) {
    return true
  }
  const fullOrContainedBody = hasStrongGnuBodyMatch(inputType, score)
  if (!fullOrContainedBody) return isRelevantGnuCandidate(context, licenseId)
  if (
    isRelevantGnuCandidate(context, licenseId) &&
    score.recall >= minGnuNoticeFamilyBodyRecall
  ) {
    return true
  }
  if (
    score.recall >= minGnuBodyRecall &&
    score.precision >= minGnuBodyPrecision
  ) {
    return true
  }
  return hasThirdPartyGnuNoticeContext(input, context.notice)
}

function hasOrLaterWording(notice?: GnuNotice): boolean {
  if (!notice) return false
  if (
    /\b(?:a?gpl|lgpl)\s*-?\s*v?\s*[0-9]+(?:\.[0-9]+)?\+/.test(notice.wording) ||
    /\bgnu\s+(?:affero\s+|lesser\s+)?gpl\s*-?\s*v?\s*[0-9]+(?:\.[0-9]+)?\+/.test(
      notice.wording,
    ) ||
    /\bgnu\s+(?:affero\s+|(?:lesser|library)\s+)?general\s+public\s+license\s+(?:version\s+|v)?[0-9]+(?:\.[0-9]+)?\+/.test(
      notice.wording,
    )
  )
    return true

  const loose = normalizeLoose(notice.wording)
  return /\bor(?: at your option)? any later version\b|\beither version [0-9]+(?: [0-9]+)? of the license or\b|\b(?:gnu (?:affero )?(?:(?:lesser|library) )?general public license|(?:a?gpl|lgpl))(?: (?:version |v)?|v)[0-9]+(?: [0-9]+)? or (?:any )?later(?: version)?\b/.test(
    loose,
  )
}

function explicitGnuGrantKind(
  context: GnuReviewContext,
): 'only' | 'or-later' | undefined {
  if (!context.notice?.version) return undefined
  if (context.inputOrLater) return 'or-later'
  return /\bonly\b/.test(context.notice.wording) ? 'only' : undefined
}

interface GnuBodyProjectEvidence {
  bodyIds: Set<string>
  grants: Map<string, GnuNotice>
  deniedIds: Set<string>
  grantClauses: Map<string, Set<string>>
}

const scoringEvidence = Symbol('scoringEvidence')
interface CandidateBodyEvidence {
  body?: string
  grants?: Set<string>
}
type ScopedMatchResult = MatchResult & {
  [scoringEvidence]?: CandidateBodyEvidence
}

function gnuProjectEvidenceClauses(segment: string): string[] {
  const boundaries = Array.from(
    segment.matchAll(
      /,\s*(?:(?:and|but|however|yet|although|though)\b\s*)?|\s+(?:and|but|however|yet|although|though)\s+/gi,
    ),
  )
  const clauses: string[] = []
  let start = 0
  for (const [index, boundary] of boundaries.entries()) {
    const nextStart = boundary.index + boundary[0].length
    const nextEnd = boundaries[index + 1]?.index ?? segment.length
    const after = normalizeHeaderLoose(segment.slice(nextStart, nextEnd))
    // Lists share their predicate; ordinary punctuation needs no prefix scan.
    if (
      !gnuFamilyPattern.test(after) ||
      (!cloneLicenseHeaderPattern().test(after) &&
        !normalizedInlineLicenseLabelPattern.test(after))
    )
      continue
    const before = normalizeHeaderLoose(segment.slice(start, boundary.index))
    if (
      !gnuFamilyPattern.test(before) &&
      !cloneLicenseHeaderPattern().test(before) &&
      !normalizedInlineLicenseLabelPattern.test(before)
    )
      continue
    const clause = segment.slice(start, boundary.index).trim()
    if (clause) clauses.push(clause)
    start = nextStart
  }
  const last = segment.slice(start).trim()
  if (last) clauses.push(last)
  return clauses
}

function gnuProjectEvidenceClausesAcrossLines(
  input: string,
  ranges: BodyTextSegmentRange[],
  canonicalMatches: boolean[],
  aliases: HeaderAlias[],
): string[] {
  const lastHeader = (text: string): RegExpExecArray | undefined => {
    const pattern = cloneLicenseHeaderPattern()
    let last: RegExpExecArray | undefined
    let match: RegExpExecArray | null
    while ((match = pattern.exec(text))) last = match
    return last
  }
  const clauses: string[] = []
  let vocabulary: Set<string> | undefined
  for (let index = 0; index < ranges.length; index += 1) {
    if (canonicalMatches[index]) continue
    const first = ranges[index]
    const firstLoose = normalizeHeaderLoose(first.text)
    const header = lastHeader(firstLoose + ' ')
    let tailWords = firstLoose.split(' ').slice(-6)
    let end = index + 1
    while (header && end < ranges.length && !canonicalMatches[end]) {
      const previous = ranges[end - 1]
      const next = ranges[end]
      const gap = input.slice(previous.start + previous.text.length, next.start)
      if (!/^[ \t\r\n]+$/.test(gap) || !/[\r\n]/.test(gap)) break
      const previousLoose = normalizeHeaderLoose(previous.text)
      const nextLoose = normalizeHeaderLoose(next.text)
      const continuesGnuName =
        /(?:^| )gnu (?:(?:affero|lesser|library) )?general public$/.test(
          tailWords.join(' '),
        ) &&
        /^license(?: |$)/.test(nextLoose) &&
        !/^license[ \t]*:/i.test(next.text)
      const continuation =
        /^(?:and|or|nor)(?: |$)/.test(nextLoose) ||
        /(?:^| )(?:and|or|nor)$/.test(previousLoose) ||
        previous.text.endsWith(',') ||
        /^(?:version\b|v[0-9]|[0-9]|(?:general|public|license|affero|lesser|library|only|or|plus)\b)/.test(
          nextLoose,
        ) ||
        (end === index + 1 &&
          header.index + header[0].length >= firstLoose.length)
      if (
        !continuation ||
        cloneLicenseHeaderPattern().test(nextLoose) ||
        (normalizedInlineLicenseLabelPattern.test(nextLoose) &&
          !continuesGnuName) ||
        hasHistoricalLicenseLabelContext(nextLoose) ||
        isScopedAwayStickyLicenseLabelContextLine(nextLoose) ||
        hasThirdPartyBodyContextSegment(next.text)
      )
        break
      const knownWords = (vocabulary ??= new Set([
        'and',
        'or',
        'nor',
        ...aliases.flatMap((alias) => alias.words),
      ]))
      const nextWords = nextLoose.split(' ')
      if (nextWords.some((word) => !knownWords.has(word))) break
      tailWords = [...tailWords, ...nextWords.slice(-6)].slice(-6)
      end += 1
    }
    if (end > index + 1) {
      const joined = ranges
        .slice(index, end)
        .map((range) => range.text)
        .join('\n')
      const loose = normalizeHeaderLoose(joined)
      const joinedHeader = lastHeader(loose)
      // A validated list keeps its shared negation across physical line breaks.
      if (
        joinedHeader &&
        parseGnuGrantAliasList(
          loose,
          joinedHeader.index + joinedHeader[0].length,
          aliases,
        )?.aliases.some((alias) => gnuFamilyIds.has(alias.licenseId))
      ) {
        clauses.push(...gnuProjectEvidenceClauses(joined.replaceAll('\n', ' ')))
        index = end - 1
        continue
      }
    }
    clauses.push(...gnuProjectEvidenceClauses(first.text))
  }
  return clauses
}

function gnuBodyProjectEvidence(
  input: string,
  licenses: LicenseEntry[],
): GnuBodyProjectEvidence | undefined {
  if (!gnuFamilyPattern.test(normalizeStrict(input))) return undefined
  const ranges = bodyTextSegmentRanges(input)
  const segments = ranges.map((range) => range.text)
  const matchedLicenseIds = new Set<string>()
  const canonicalMatches = canonicalLicenseSegmentMatches(segments, licenses, {
    completeOnly: true,
    matchedLicenseIds,
  })
  const bodyIds = new Set(
    Array.from(matchedLicenseIds).filter((id) => parseGnuLicenseId(id)),
  )
  if (bodyIds.size === 0) return undefined
  // Corpus filtering does not distinguish the qualifiers of a shared body.
  for (const id of bodyIds) {
    const counterpart = gnuCounterparts.get(id)
    if (counterpart) bodyIds.add(counterpart)
  }

  const aliases = getHeaderAliases(licenses)
  const licenseAliasWords = aliases.map((alias) => alias.words)
  const targetsById = new Map<string, string[][]>()
  const grants = new Map<string, GnuNotice>()
  const grantClauses = new Map<string, Set<string>>()
  const deniedIds = new Set<string>()
  let scopedAway = false
  // Application examples inside complete license documents are not grants.
  const projectClauses = gnuProjectEvidenceClausesAcrossLines(
    input,
    ranges,
    canonicalMatches,
    aliases,
  )
  for (const segment of projectClauses) {
    const loose = normalizeHeaderLoose(segment)
    const matches = currentProjectNamedHeaderMatches(
      segment,
      aliases,
      licenseAliasWords,
      true,
    )
    const explicitProject = matches.some(
      (match) => match.hasExplicitProjectSubject,
    )
    const historical = hasHistoricalLicenseLabelContext(loose)
    const scopedSegment =
      isScopedAwayStickyLicenseLabelContextLine(loose) ||
      hasThirdPartyBodyContextSegment(segment)
    if (historical || scopedSegment) {
      scopedAway = true
      continue
    }
    if (
      explicitProject ||
      hasStrongProjectNegationSubject(segment) ||
      isCurrentLicenseLabelSuffixBoundary(loose)
    ) {
      scopedAway = false
    }
    if (scopedAway) continue

    for (const match of matches) {
      if (match.gnuNotice) grants.set(match.licenseId, match.gnuNotice)
    }
    const notice = detectGnuNotice(segment)
    if (!notice) continue
    const kind = explicitGnuGrantKind({
      notice,
      inputOrLater: hasOrLaterWording(notice),
    })
    const baseId = `${notice.family}-${notice.version}`
    const familyName = gnuFamilyPattern.exec(loose)?.[0] || ''
    // All candidate aliases inspect the same normalized negation context.
    const negatedLines = Array.from(negatedLicenseWordLines(segment))
    const deniesUnversionedFamily =
      !notice.version &&
      familyName.startsWith('gnu ') &&
      normalizeHeaderLoose(notice.wording) === familyName &&
      hasStrongProjectNegationSubject(segment) &&
      hasNegatedLicenseWordsInLines(
        negatedLines,
        aliasWords(familyName),
        licenseAliasWords,
      )
    let negatedNotice = false
    for (const licenseId of gnuFamilyIds) {
      const targets = licenseLabelNegationTargets(
        [],
        [licenseId],
        aliases,
        targetsById,
      )
      if (
        (deniesUnversionedFamily &&
          licenseId.startsWith(`${notice.family}-`)) ||
        targets.some(
          (words) =>
            words.length > 0 &&
            hasNegatedLicenseWordsInLines(
              negatedLines,
              words,
              licenseAliasWords,
            ),
        )
      ) {
        deniedIds.add(licenseId)
        if (licenseId === `${baseId}-${kind}`) negatedNotice = true
      }
    }
    if (!notice.version || !kind || negatedNotice) continue
    const licenseId = `${baseId}-${kind}`
    const bareWords = aliasWords(segment)
    const label = normalizedInlineLicenseLabelPattern.exec(loose)
    const labelWords = label
      ? wordsAfterHeaderMatch(loose, label[0].length)
      : undefined
    const declaredIds = new Set(matches.map((match) => match.licenseId))
    for (const words of [bareWords, labelWords]) {
      if (!words) continue
      for (const id of licenseIdsForHeaderWords(
        words,
        aliases,
        licenseAliasWords,
      )) {
        declaredIds.add(id)
      }
    }
    const spdx = detectSpdxIdentifier(segment, knownIdsFor(licenses))
    if (spdx && !spdx.hasCompoundExpression && spdx.ids.length === 1) {
      declaredIds.add(spdx.ids[0])
    }
    if (declaredIds.has(licenseId)) {
      grants.set(licenseId, notice)
      // A grant found inside a sentence resolves the variant, but is not
      // evidence for discarding the rest of that sentence from the comparison.
      const value = segment.trim().replace(affirmativeSpdxBodyPrefix, '')
      const valueWords = aliasWords(value)
      if (
        /^[a-z\d., +\s-]+$/i.test(value) &&
        aliases.some(
          (alias) =>
            alias.licenseId === licenseId &&
            sameLicenseLabelWords(valueWords, alias.words),
        )
      ) {
        let clauses = grantClauses.get(licenseId)
        if (!clauses) grantClauses.set(licenseId, (clauses = new Set()))
        clauses.add(segment.trim().replace(/\s+/g, ' '))
      }
    }
  }
  return { bodyIds, grants, deniedIds, grantClauses }
}

function hasDeniedGnuBodyGrant(evidence?: GnuBodyProjectEvidence): boolean {
  return Boolean(
    evidence &&
    Array.from(evidence.deniedIds).some(
      (id) =>
        evidence.grants.has(id) ||
        (evidence.grants.size === 0 && evidence.bodyIds.has(id)),
    ),
  )
}

function gnuReviewContextForBody(
  input: string,
  licenses: LicenseEntry[],
  declaredContext?: GnuReviewContext,
): GnuReviewContext {
  const projectEvidence =
    declaredContext?.projectEvidence ?? gnuBodyProjectEvidence(input, licenses)
  const notice =
    projectEvidence?.grants.size === 1
      ? projectEvidence.grants.values().next().value
      : detectGnuNotice(input)
  const detectedContext: GnuReviewContext = {
    ...declaredContext,
    notice,
    inputOrLater: hasOrLaterWording(notice),
    projectEvidence,
  }
  if (
    !declaredContext &&
    classifyInput(input, knownIdsFor(licenses)) === 'full-license-text'
  ) {
    const conflict = analyzeGnuFamilyConflict(input, licenses).conflict
    if (
      conflict &&
      gnuFamilyConflictContext(input, conflict, licenses).context === undefined
    ) {
      detectedContext.familyConflict = conflict
    }
  }
  return declaredContext && !explicitGnuGrantKind(detectedContext)
    ? { ...declaredContext, projectEvidence }
    : detectedContext
}

function gnuManualReview(
  context: GnuReviewContext,
  licenseId: string,
): boolean {
  if (context.familyConflict?.affectedLicenseIds.includes(licenseId)) {
    return true
  }
  if (!gnuFamilyIds.has(licenseId)) return false
  const evidence = context.projectEvidence
  const counterpart = gnuCounterparts.get(licenseId)
  if (
    evidence?.deniedIds.has(licenseId) ||
    (evidence?.grants.has(licenseId) &&
      counterpart &&
      evidence.grants.has(counterpart))
  )
    return true
  if (!isRelevantGnuCandidate(context, licenseId)) return false
  if (context.notice && !context.notice.version) return true
  if (context.notice?.version && !explicitGnuGrantKind(context)) return true
  const wantsOrLater = licenseId.endsWith('-or-later')
  return wantsOrLater ? !context.inputOrLater : context.inputOrLater
}

function capConfidenceForInputType(
  confidence: Confidence,
  inputType: MatchResult['inputType'],
  score: MatchResult['score'],
): Confidence {
  if (
    inputType === 'mixed-license-text' &&
    (score.precision >= 0.82 || (score.recall >= 0.98 && score.precision > 0))
  ) {
    return confidence === 'Unknown' ? 'Possible' : confidence
  }

  if (inputType === 'license-notice') {
    if (score.precision >= 0.82 && score.recall >= 0.25)
      return confidence === 'Unknown'
        ? 'Likely'
        : confidence === 'Exact'
          ? 'Likely'
          : confidence
    return score.precision >= 0.55 ? 'Possible' : 'Unknown'
  }

  if (inputType === 'license-header') {
    if (score.precision >= 0.82 && score.f1 >= minHeaderF1ForLikely)
      return confidence === 'Unknown'
        ? 'Likely'
        : confidence === 'Exact'
          ? 'Likely'
          : confidence
    return score.precision >= 0.55 && score.f1 >= minHeaderF1ForPossible
      ? 'Possible'
      : 'Unknown'
  }
  return confidence
}

function hasThirdPartyGnuNoticeContext(
  input: string,
  notice: GnuNotice | undefined,
): boolean {
  if (!notice) return false

  const strict = normalizeStrict(input)
  const noticeIndex = strict.indexOf(notice.wording)
  if (noticeIndex < 0) return false

  const words = aliasWords(
    strict.slice(Math.max(0, noticeIndex - 240), noticeIndex),
  )

  for (let index = 0; index < words.length; index += 1) {
    if (!thirdPartyGnuNoticeNouns.has(words[index])) continue

    const stateSearchEnd = Math.min(words.length, index + 16)
    for (
      let stateStart = index + 1;
      stateStart < stateSearchEnd;
      stateStart += 1
    ) {
      if (
        thirdPartyGnuNoticeStates.some((state) => {
          if (!matchesWordsAt(words, stateStart, state)) return false

          const stateEnd = stateStart + state.length
          return (
            stateEnd === words.length ||
            words
              .slice(stateEnd)
              .every((word) => thirdPartyGnuNoticeModifiers.has(word))
          )
        })
      ) {
        return true
      }
    }
  }
  return false
}

function resultFromEntry(
  entry: LicenseEntry,
  input: string,
  inputType: MatchResult['inputType'],
  gnuContext: GnuReviewContext,
): MatchResult {
  const initial = scoreText(input, entry.text)
  const project = gnuContext.projectEvidence
  const grants =
    project?.grants.size === 1 &&
    !project.deniedIds.has(entry.licenseId) &&
    !gnuContext.familyConflict
      ? project.grantClauses.get(entry.licenseId)
      : undefined
  const comment =
    initial.recall >= 0.9 ? scoringCommentBody(input, entry.text) : undefined
  const scopedBody = grants?.size
    ? (bodyOutsideVerifiedGrants(comment ?? input, grants) ?? comment)
    : comment
  const score =
    scopedBody !== undefined && scopedBody !== input
      ? scoreText(scopedBody, entry.text)
      : initial
  const isRelevant = isRelevantGnuResult(
    gnuContext,
    entry.licenseId,
    input,
    inputType,
    score,
  )
  const needsManualReview = gnuManualReview(gnuContext, entry.licenseId)
  const familyConflict = gnuContext.familyConflict?.affectedLicenseIds.includes(
    entry.licenseId,
  )
  const cappedConfidence = capConfidenceForInputType(
    confidenceFromScore(score),
    inputType,
    score,
  )
  const confidence = !isRelevant
    ? 'Unknown'
    : needsManualReview && cappedConfidence !== 'Unknown'
      ? 'Possible'
      : cappedConfidence
  return {
    ...(scopedBody !== undefined || grants
      ? { [scoringEvidence]: { body: scopedBody, grants } }
      : {}),
    licenseId: entry.licenseId,
    name: entry.name,
    confidence,
    inputType,
    score,
    scoreIsSynthetic: false,
    flags: {
      isDeprecated: entry.isDeprecated,
      isOsiApproved: entry.isOsiApproved,
      isFsfLibre: entry.isFsfLibre,
      needsManualReview,
      isLegacyId: legacyIds.has(entry.licenseId),
    },
    explanation:
      familyConflict && gnuContext.familyConflict
        ? buildGnuFamilyConflictExplanation(
            entry.licenseId,
            gnuContext.familyConflict.primaryFamily,
            gnuContext.familyConflict.relatedFamily,
            gnuContext.familyConflict.reasons,
            gnuContext.familyConflict.documentIdentity?.declaredFamily,
          )
        : buildExplanation(
            entry.licenseId,
            inputType,
            score.f1,
            needsManualReview,
          ),
    seeAlso: entry.seeAlso,
  }
}

function resultFromNamedHeader(
  entry: LicenseEntry,
  gnuContext: GnuReviewContext,
  legacyAlias?: LegacyAlias,
): MatchResult {
  const score = legacyAlias
    ? { precision: 0, recall: 0, f1: 0 }
    : { precision: 1, recall: 1, f1: 1 }
  const needsManualReview = legacyAlias
    ? true
    : gnuManualReview(gnuContext, entry.licenseId)
  return {
    licenseId: entry.licenseId,
    name: entry.name,
    inputType: 'license-header',
    confidence: needsManualReview ? 'Possible' : 'Likely',
    score,
    scoreIsSynthetic: true,
    flags: {
      isDeprecated: entry.isDeprecated,
      isOsiApproved: entry.isOsiApproved,
      isFsfLibre: entry.isFsfLibre,
      isLegacyId: legacyAlias ? true : legacyIds.has(entry.licenseId),
      needsManualReview,
    },
    explanation:
      legacyAlias?.message ||
      buildExplanation(
        entry.licenseId,
        'license-header',
        score.f1,
        needsManualReview,
      ),
    seeAlso: entry.seeAlso,
  }
}

function legacySpdxCandidateResults(
  legacyAlias: LegacyAlias,
  inputType: MatchResult['inputType'],
  licenseById: Map<string, LicenseEntry>,
): MatchResult[] {
  return legacyAlias.candidates
    .map((id) => licenseById.get(id))
    .filter((entry): entry is LicenseEntry => Boolean(entry))
    .map((entry) => ({
      licenseId: entry.licenseId,
      name: entry.name,
      confidence: 'Possible' as const,
      inputType,
      score: { precision: 0, recall: 0, f1: 0 },
      scoreIsSynthetic: true,
      flags: {
        isDeprecated: entry.isDeprecated,
        isOsiApproved: entry.isOsiApproved,
        isFsfLibre: entry.isFsfLibre,
        isLegacyId: true,
        needsManualReview: true,
      },
      explanation: legacyAlias.message || 'Legacy SPDX ID detected.',
      seeAlso: entry.seeAlso,
    }))
}

function exactSpdxResults(
  ids: string[],
  inputType: MatchResult['inputType'],
  licenseById: Map<string, LicenseEntry>,
): MatchResult[] {
  return ids
    .map((id) => licenseById.get(id))
    .filter((entry): entry is LicenseEntry => Boolean(entry))
    .map((entry) => ({
      licenseId: entry.licenseId,
      name: entry.name,
      confidence: 'Exact' as const,
      inputType,
      score: { precision: 1, recall: 1, f1: 1 },
      scoreIsSynthetic: true,
      flags: {
        isDeprecated: entry.isDeprecated,
        isOsiApproved: entry.isOsiApproved,
        isFsfLibre: entry.isFsfLibre,
        needsManualReview: false,
        isLegacyId: false,
      },
      explanation: buildExplanation(entry.licenseId, inputType, 1, false),
      seeAlso: entry.seeAlso,
    }))
}

function markGnuAmbiguity(
  results: MatchResult[],
  context: GnuReviewContext,
): MatchResult[] {
  const grantKind = explicitGnuGrantKind(context)
  return results.map((result) => {
    if (result.confidence === 'Unknown') return result
    if (context.familyConflict?.affectedLicenseIds.includes(result.licenseId)) {
      return result
    }
    if (
      grantKind &&
      !gnuManualReview(context, result.licenseId) &&
      parseGnuLicenseId(result.licenseId) &&
      isRelevantGnuCandidate(context, result.licenseId) &&
      result.licenseId.endsWith('-' + grantKind)
    ) {
      return result
    }

    const counterpart = gnuCounterparts.get(result.licenseId)
    const paired = counterpart
      ? results.find((candidate) => candidate.licenseId === counterpart)
      : undefined
    const fullOrContainedLicense =
      result.inputType === 'full-license-text' ||
      (result.inputType === 'mixed-license-text' &&
        result.score.recall >= minGnuBodyRecall)
    const ambiguous =
      fullOrContainedLicense &&
      paired &&
      (result.score.f1 >= 0.9 || result.score.precision >= 0.55) &&
      Math.abs(result.score.precision - paired.score.precision) < 0.02
    if (!ambiguous) return result
    return {
      ...result,
      confidence: 'Possible',
      flags: { ...result.flags, needsManualReview: true },
      explanation: buildExplanation(
        result.licenseId,
        result.inputType,
        result.score.f1,
        true,
      ),
    }
  })
}

function sortResults(results: MatchResult[]): MatchResult[] {
  return [...results].sort((a, b) => {
    if (a.confidence !== b.confidence) {
      return confidenceOrder[b.confidence] - confidenceOrder[a.confidence]
    }
    if (a.flags.needsManualReview !== b.flags.needsManualReview) {
      return a.flags.needsManualReview ? 1 : -1
    }
    if (b.score.f1 !== a.score.f1) return b.score.f1 - a.score.f1
    return b.score.precision - a.score.precision
  })
}

function hasIscNoticeCondition(normalized: string): boolean {
  const flat = normalized.replace(/\s+/g, ' ')
  const opening = 'permission to use, copy, modify'
  const grant = flat.indexOf(opening)
  // Do not discard the unconditional candidate for a document with two grants.
  if (grant < 0 || grant !== flat.lastIndexOf(opening)) return false
  // Compare the condition attached to this grant, not the disclaimer or
  // the precise conjunction joining the permissions.
  const end = flat.indexOf('.', grant)
  return (
    end !== -1 &&
    flat
      .slice(grant, end)
      .endsWith(
        ' is hereby granted, provided that the above copyright notice and this permission notice appear in all copies',
      )
  )
}

function prioritizeDeclaredGnuFamily(
  results: MatchResult[],
  identity?: GnuDocumentIdentity,
): MatchResult[] {
  if (
    !identity?.declaredTermsAreCanonical ||
    identity.declaredFamily === identity.closestFamily
  ) {
    return results
  }
  const prefix = identity.declaredFamily + '-3.0-'
  return [
    ...results.filter((result) => result.licenseId.startsWith(prefix)),
    ...results.filter((result) => !result.licenseId.startsWith(prefix)),
  ]
}

function deduplicateBestResultsByLicenseId(
  results: MatchResult[],
): MatchResult[] {
  const resultsByLicenseId = new Map<string, MatchResult>()
  for (const result of results) {
    const existing = resultsByLicenseId.get(result.licenseId)
    resultsByLicenseId.set(
      result.licenseId,
      existing ? sortResults([existing, result])[0] : result,
    )
  }
  return Array.from(resultsByLicenseId.values())
}

function normalizeHeaderLoose(text: string): string {
  return normalizeLoose(text.replace(/\+/g, ' plus '))
    .replace(/\blicence\b/g, 'license')
    .replace(/\blicences\b/g, 'licenses')
    .replace(/\blicenced\b/g, 'licensed')
    .replace(/\blicencing\b/g, 'licensing')
}

function aliasWords(text: string): string[] {
  return normalizeHeaderLoose(text).split(' ').filter(Boolean)
}

function hasOpeningLicenseTitle(text: string): boolean {
  const firstLine = text.match(/^[^\r\n]{1,120}/)?.[0] || ''
  const loose = normalizeHeaderLoose(firstLine)
  const words = loose.split(' ').filter(Boolean)
  return (
    words.length <= 8 &&
    /\blicen[cs]e\b/.test(loose) &&
    !/\blicen[cs]ed\b/.test(loose)
  )
}

function hasFullLicenseTermsMarker(text: string): boolean {
  return /terms and conditions|redistribution and use|copying distribution and modification/.test(
    normalizeHeaderLoose(text),
  )
}

function getHeaderAliases(licenses: LicenseEntry[]): HeaderAlias[] {
  const cached = headerAliasCache.get(licenses)
  if (cached) return cached

  const byKey = new Map<string, HeaderAlias>()
  const addAliasText = (
    licenseId: string,
    text: string,
    legacyAlias?: LegacyAlias,
    allowBareTitle = true,
  ): void => {
    const words = aliasWords(text)
    if (words.length === 0) return
    byKey.set(licenseId + ':' + words.join(' '), {
      licenseId,
      words,
      allowBareTitle,
      legacyAlias,
    })
  }

  const addAlias = (
    licenseId: string,
    text: string,
    legacyAlias?: LegacyAlias,
    allowBareTitle = true,
  ): void => {
    for (const variant of orLaterHeaderTexts(text))
      addAliasText(licenseId, variant, legacyAlias, allowBareTitle)
  }

  for (const entry of licenses) {
    for (const text of canonicalLicenseHeaderTexts(entry))
      addAlias(entry.licenseId, text)
  }
  for (const alias of namedHeaderAliases) {
    for (const text of alias.aliases)
      addAlias(alias.licenseId, text, undefined, false)
  }
  for (const alias of legacyAliases) {
    for (const licenseId of alias.candidates)
      addAlias(licenseId, alias.legacyId, alias)
  }

  const aliases = Array.from(byKey.values()).sort(
    (a, b) => b.words.length - a.words.length,
  )
  const aliasesByLicenseId = new Map<string, string[][]>()
  for (const alias of aliases) {
    const sameLicenseWords = aliasesByLicenseId.get(alias.licenseId) || []
    sameLicenseWords.push(alias.words)
    aliasesByLicenseId.set(alias.licenseId, sameLicenseWords)
  }
  for (const alias of aliases) {
    alias.sameLicenseWords = aliasesByLicenseId.get(alias.licenseId)
  }
  headerAliasCache.set(licenses, aliases)
  return aliases
}

const projectHeaderContextPattern =
  /\b(?:this|it|they|these|those|project|codebase|software|package|repository|repo|files|library|program|application|source|code|our|main|primary|command|line|interface|browser|build|tool|app|cli)\b/
const strongProjectHeaderContextPattern =
  /\b(?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application|tool|app|cli)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application)|(?:main|primary) (?:project )?(?:source code|source|code|software|package|library|program|application|repository|repo|files|tool|app|cli)|command line interface|browser build)\b/
const thirdPartyHeaderContextPattern =
  /\b(?:third party|bundled|vendored)\b.{0,240}\b(?:continues to be|continue to be|is still|are still|has since been|is|are|was|were|has|have|remains|remain)(?: now| currently| presently)?$/
const reducedThirdPartyHeaderContextPattern =
  /\b(?:(?:the|a|an|this|that) )?(?:third party|bundled|vendored|external|included|embedded)(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,4} (?:helper|dependency|component|module|library|package|parser|tool|asset|assets|font|fonts|plugin|extension|add on|addon|application|program|product|service)(?: source| code| software| library| component| module| package)?$/
const externalComponentHeaderContextPattern =
  /\bexternal(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,4} (?:component|module|library|package|parser|helper|tool|asset|assets|font|fonts|plugin|extension|add on|addon)(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,10} (?:continues to be|continue to be|is still|are still|has since been|is|are|was|were|has|have|remains|remain)(?: now| currently| presently)?$/
const dependencyHeaderContextPattern =
  /\b(?:(?:the|a|an|this|that|these|those|each|every|any) )?(?:external )?(?:dependency|dependencies)(?! (?:free|less)\b)(?: (?!and\b|or\b|but\b|is\b|are\b|was\b|were\b|has\b|have\b|had\b|be\b|been\b|being\b)[a-z0-9<>]+){0,10} (?:continues to be|continue to be|is still|are still|has since been|is|are|was|were|has|have|remains|remain)(?: now| currently| presently)?$/
const projectDependencyHeaderContextPattern =
  /\b(?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|our (?:project|code|source|software|library|package|repository|repo|files|program|application)) (?:has|have|uses|use|includes|include|bundles|bundle|vendors|vendor|ships with|contains|contain|depends on|depend on|depends upon|depend upon|requires|require)(?: (?!and\b|or\b|but\b|no\b)[a-z0-9<>]+){0,6} (?:dependency|dependencies|component|module|library|package|parser|helper|tool|asset|assets|font|fonts|plugin|extension|add on|addon)(?: (?!and\b|or\b|but\b|the\b|this\b|these\b|those\b|our\b|project\b|codebase\b|software\b|package\b|repository\b|repo\b|library\b|program\b|application\b|code\b|source\b|files\b|is\b|are\b|was\b|were\b|has\b|have\b)[a-z0-9<>]+){0,6}$/
const namedDependencyHeaderContextPattern =
  /\b(?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|our (?:project|code|source|software|library|package|repository|repo|files|program|application)) (?:has|have|uses|use|includes|include|bundles|bundle|vendors|vendor|ships with|ship with|contains|contain|depends on|depend on|depends upon|depend upon|requires|require)(?: (?!and\b|or\b|but\b|no\b|which\b|that\b|is\b|are\b|was\b|were\b|has\b|have\b)[a-z0-9<>]+){1,8} (?:which|that) (?:continues to be|continue to be|is still|are still|has since been|is|are|was|were|has|have|remains|remain)(?: now| currently| presently)?$/
const coordinatedNamedDependencyHeaderContextPattern =
  /\b(?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|our (?:project|code|source|software|library|package|repository|repo|files|program|application)) (?:has|have|uses|use|includes|include|bundles|bundle|vendors|vendor|ships with|ship with|contains|contain|depends on|depend on|depends upon|depend upon|requires|require)(?: (?!and\b|or\b|but\b|no\b|which\b|that\b|is\b|are\b|was\b|were\b|has\b|have\b)[a-z0-9<>]+){1,8} (?:and|or)(?: (?!and\b|or\b|but\b|no\b|which\b|that\b|is\b|are\b|was\b|were\b|has\b|have\b)[a-z0-9<>]+){1,8}(?: (?:(?:which|that)|they) (?:continues to be|continue to be|is still|are still|has since been|is|are|was|were|has|have|remains|remain)(?: now| currently| presently)?)?$/
const projectUsedPackageHeaderContextPattern =
  /\b(?:(?:the|a|an) )?(?:[a-z0-9<>]+ ){1,6}(?:dependency|component|module|library|package|parser|helper|tool|asset|assets|font|fonts|plugin|extension|add on|addon)(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,6} (?:used by|used in|bundled by|included by|vendored by|included in|shipped with) (?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|our (?:project|code|source|software|library|package|repository|repo|files|program|application)) (?:continues to be|continue to be|is still|are still|has since been|is|are|was|were|has|have|remains|remain)(?: now| currently| presently)?$/
const namedDependencyIntroPattern =
  /\b(?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|our (?:project|code|source|software|library|package|repository|repo|files|program|application)) (?:has|have|uses|use|includes|include|bundles|bundle|vendors|vendor|ships with|ship with|contains|contain|depends on|depend on|depends upon|depend upon|requires|require)(?: (?!and\b|or\b|but\b|no\b|which\b|that\b|is\b|are\b|was\b|were\b|has\b|have\b)[a-z0-9<>]+){1,8}$/
const bundledNamedSubjectIntroPattern =
  /\b(?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|our (?:project|code|source|software|library|package|repository|repo|files|program|application)) (?:has|have|uses|use|includes|include|bundles|bundle|vendors|vendor|ships with|ship with|contains|contain|depends on|depend on|depends upon|depend upon|requires|require)(?: (?!which\b|that\b|is\b|are\b|was\b|were\b|has\b|have\b)[a-z0-9<>]+){1,24}(?![\s\S])/
const namedDependencyAppositiveIntroPattern =
  /\b(?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|our (?:project|code|source|software|library|package|repository|repo|files|program|application)) (?:uses|use|includes|include|bundles|bundle|vendors|vendor|ships with|ship with|contains|contain|depends on|depend on|depends upon|depend upon|requires|require)(?: (?!and\b|or\b|but\b|no\b|which\b|that\b|is\b|are\b|was\b|were\b|has\b|have\b)[a-z0-9<>]+){1,8}$/
const namedDependencyCarrySubjectStopWords = new Set([
  'a',
  'an',
  'and',
  'are',
  'be',
  'been',
  'being',
  'browser',
  'build',
  'bundle',
  'bundles',
  'but',
  'cli',
  'code',
  'codebase',
  'command',
  'contain',
  'contains',
  'currently',
  'files',
  'has',
  'have',
  'include',
  'includes',
  'interface',
  'is',
  'library',
  'line',
  'main',
  'no',
  'now',
  'or',
  'our',
  'package',
  'primary',
  'program',
  'project',
  'repo',
  'repository',
  'ship',
  'ships',
  'software',
  'source',
  'that',
  'the',
  'these',
  'this',
  'those',
  'tool',
  'use',
  'uses',
  'vendor',
  'vendors',
  'was',
  'we',
  'were',
  'which',
  'with',
])
const namedDependencyCarryTrailingAdverbs = new Set([
  'currently',
  'now',
  'presently',
])
const namedDependencyCarryStatePhrases = [
  ['continues', 'to', 'be'],
  ['continue', 'to', 'be'],
  ['is', 'still'],
  ['are', 'still'],
  ['has', 'since', 'been'],
  ['has', 'been'],
  ['have', 'been'],
  ['had', 'been'],
  ['is'],
  ['are'],
  ['was'],
  ['were'],
  ['has'],
  ['have'],
  ['remains'],
  ['remain'],
]
const includedThirdPartyHeaderContextPattern =
  /\b(?:includes|include|included|uses|use|bundles|bundle|vendors|vendor|ships with|ship with|contains|contain|depends on|depend on|depends upon|depend upon|requires|require)(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,8} (?:third party|bundled|vendored|external|included|embedded)(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,8}$/

const headerContextCharacterLimit = 1024
const licenseHeaderPatternExpression =
  /\b(?:(?:(?:re)?licen[cs]ed|released|distributed|provided|offered|covered|made available|available|(?:is|are) available) under (?:the )?(?:terms (?:and conditions )?of (?:the )?)?|released (?:into|to) (?:the )?public domain under (?:the )?(?=cc0\b|creative commons zero\b)|dedicated to (?:the )?public domain under (?:the )?(?=cc0\b|creative commons zero\b)|governed by (?:the )?|(?:is|are) under (?:the )?|subject to (?:(?:the )?terms (?:and conditions )?of (?:the )?|the )|(?:(?:this|the) (?:(?:main|primary) )?(?:project|codebase|software|package|repository|repo|library|program|application|tool|app|cli|source code|code|source|work)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application|work)|(?:main|primary) (?:project )?(?:source code|source|code|software|package|library|program|application|repository|repo|files|tool|app|cli)|command line interface|browser build) (?:is|are) (?!under\b|available\b|(?:re)?licen[cs]ed\b|released\b|distributed\b|provided\b|offered\b|covered\b|governed\b|made\b|subject\b))/g

function cloneLicenseHeaderPattern(): RegExp {
  return new RegExp(
    licenseHeaderPatternExpression.source,
    licenseHeaderPatternExpression.flags,
  )
}

function resetLicenseHeaderPattern(pattern: RegExp): RegExp {
  pattern.lastIndex = 0
  return pattern
}

const licenseHeaderContextPattern = cloneLicenseHeaderPattern()
const previousLicenseHeaderPrefixPattern = cloneLicenseHeaderPattern()
const explicitLicenseHeaderCuePattern = cloneLicenseHeaderPattern()
const currentLicenseSegmentBoundaryPattern = cloneLicenseHeaderPattern()
const wordsAfterLicenseHeaderPattern = cloneLicenseHeaderPattern()
const currentProjectNamedHeaderPattern = cloneLicenseHeaderPattern()
const projectLicenseHeaderContextPattern = cloneLicenseHeaderPattern()
const restrictiveProjectLicenseHeaderBodyPattern = cloneLicenseHeaderPattern()
const thirdPartyLicenseBodySegmentPattern = cloneLicenseHeaderPattern()

function isRelicenseHeaderText(text: string): boolean {
  return /^relicen[cs]ed under\b/.test(text)
}

function isAdjectiveLicenseHeaderPrefix(matchText: string): boolean {
  return /(?:^| )(?:is|are) $/.test(matchText)
}

function isGenericUnderLicenseHeaderPrefix(matchText: string): boolean {
  return /(?:^| )(?:is|are) under $/.test(matchText)
}

function isLicenseHeaderBoundary(
  text: string,
  match: RegExpExecArray,
  licenseAliasWords: string[][],
): boolean {
  if (
    !match[0].startsWith('subject to ') &&
    !isAdjectiveLicenseHeaderPrefix(match[0])
  )
    return true
  return hasPotentialHeaderAlias(
    wordsAfterHeaderMatch(text, match.index + match[0].length),
    licenseAliasWords,
  )
}

function boundedHeaderPrefix(loose: string, headerIndex: number): string {
  const startIndex = Math.max(0, headerIndex - headerContextCharacterLimit)
  let prefix = loose.slice(startIndex, headerIndex).trim()
  if (startIndex > 0) prefix = prefix.replace(/^\S+\s*/, '').trim()
  return prefix
}

function licenseHeaderPrefix(
  loose: string,
  headerIndex: number,
  wordCount: number,
): string {
  return boundedHeaderPrefix(loose, headerIndex)
    .split(' ')
    .slice(-wordCount)
    .join(' ')
}

function licenseHeaderContext(
  loose: string,
  headerIndex: number,
  licenseAliasWords: string[][],
): string {
  const prefix = boundedHeaderPrefix(loose, headerIndex)
  const headerPattern = resetLicenseHeaderPattern(licenseHeaderContextPattern)
  let previousHeader: RegExpExecArray | undefined
  let match: RegExpExecArray | null
  while ((match = headerPattern.exec(prefix))) {
    if (isLicenseHeaderBoundary(prefix, match, licenseAliasWords)) {
      previousHeader = match
    }
  }
  if (!previousHeader || previousHeader.index === undefined) return prefix
  return prefix.slice(previousHeader.index + previousHeader[0].length).trim()
}

function previousLicenseHeaderPrefix(
  loose: string,
  headerIndex: number,
  licenseAliasWords: string[][],
): string {
  const prefix = boundedHeaderPrefix(loose, headerIndex)
  const headerPattern = resetLicenseHeaderPattern(
    previousLicenseHeaderPrefixPattern,
  )
  let previousHeader: RegExpExecArray | undefined
  let match: RegExpExecArray | null
  while ((match = headerPattern.exec(prefix))) {
    if (isLicenseHeaderBoundary(prefix, match, licenseAliasWords)) {
      previousHeader = match
    }
  }
  if (!previousHeader || previousHeader.index === undefined) return ''
  return prefix
    .slice(0, previousHeader.index)
    .trim()
    .split(' ')
    .slice(-16)
    .join(' ')
}

function endsWithWords(
  words: string[],
  endIndex: number,
  phrase: string[],
): boolean {
  if (endIndex < phrase.length) return false
  return phrase.every(
    (word, offset) => words[endIndex - phrase.length + offset] === word,
  )
}

function namedDependencyStateVerbStart(words: string[]): number | undefined {
  let endIndex = words.length
  if (namedDependencyCarryTrailingAdverbs.has(words[endIndex - 1])) {
    endIndex -= 1
  }

  for (const phrase of namedDependencyCarryStatePhrases) {
    if (endsWithWords(words, endIndex, phrase)) {
      return endIndex - phrase.length
    }
  }
  return undefined
}

function isNamedDependencyCarrySubject(words: string[]): boolean {
  if (words.length === 0) return false
  if (words.length === 1 && (words[0] === 'it' || words[0] === 'they')) {
    return true
  }
  return words.every((word) => !namedDependencyCarrySubjectStopWords.has(word))
}

function hasNamedDependencyCarryHeaderContext(prefix: string): boolean {
  const words = prefix.split(' ').filter(Boolean)
  const verbStart = namedDependencyStateVerbStart(words)
  if (verbStart === undefined) return false

  for (let wordCount = 1; wordCount <= 3; wordCount += 1) {
    const subjectStart = verbStart - wordCount
    if (subjectStart < 0) break

    const subjectWords = words.slice(subjectStart, verbStart)
    if (!isNamedDependencyCarrySubject(subjectWords)) continue
    if (
      namedDependencyIntroPattern.test(
        words.slice(0, subjectStart).join(' '),
      ) ||
      coordinatedNamedDependencyHeaderContextPattern.test(
        words.slice(0, subjectStart).join(' '),
      )
    ) {
      return true
    }
  }

  return false
}

function hasBundledNamedSubjectHeaderContext(prefix: string): boolean {
  const words = prefix.split(' ').filter(Boolean)
  const verbStart = namedDependencyStateVerbStart(words)
  if (verbStart === undefined) return false

  for (let wordCount = 1; wordCount <= 3; wordCount += 1) {
    const subjectStart = verbStart - wordCount
    if (subjectStart < 0) break

    const subjectWords = words.slice(subjectStart, verbStart)
    if (!isNamedDependencyCarrySubject(subjectWords)) continue
    if (
      bundledNamedSubjectIntroPattern.test(
        words.slice(0, subjectStart).join(' '),
      )
    ) {
      return true
    }
  }

  return false
}

function hasThirdPartyPredicateNamedSubjectHeaderContext(
  prefix: string,
): boolean {
  const words = prefix.split(' ').filter(Boolean)
  const verbStart = namedDependencyStateVerbStart(words)
  if (verbStart === undefined) return false

  for (let wordCount = 1; wordCount <= 3; wordCount += 1) {
    const subjectStart = verbStart - wordCount
    if (subjectStart < 0) break

    const subjectWords = words.slice(subjectStart, verbStart)
    if (!isNamedDependencyCarrySubject(subjectWords)) continue
    if (
      /\b(?:which|that) (?:continues to be|continue to be|is still|are still|has since been|is|are|was|were|has|have|remains|remain)(?: now| currently| presently)? (?:third party|bundled|vendored|external|included|embedded)$/.test(
        words.slice(0, subjectStart).join(' '),
      )
    ) {
      return true
    }
  }

  return false
}

function hasThirdPartyHeaderContext(prefix: string): boolean {
  return (
    thirdPartyHeaderContextPattern.test(prefix) ||
    reducedThirdPartyHeaderContextPattern.test(prefix) ||
    externalComponentHeaderContextPattern.test(prefix) ||
    dependencyHeaderContextPattern.test(prefix) ||
    projectDependencyHeaderContextPattern.test(prefix) ||
    namedDependencyHeaderContextPattern.test(prefix) ||
    coordinatedNamedDependencyHeaderContextPattern.test(prefix) ||
    (namedDependencyAppositiveIntroPattern.test(prefix) &&
      !isStandalonePerCopyPayment(prefix)) ||
    projectUsedPackageHeaderContextPattern.test(prefix) ||
    hasNamedDependencyCarryHeaderContext(prefix) ||
    hasThirdPartyPredicateNamedSubjectHeaderContext(prefix) ||
    includedThirdPartyHeaderContextPattern.test(prefix)
  )
}

function hasProjectSubjectHeaderContext(prefix: string): boolean {
  return /\b(?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application|code|source|work)|(?:these|those) files|(?:this|the) source files|our (?:project|code|source|software|library|package|repository|repo|program|application|files|work)|(?:main|primary) (?:project )?(?:source|code|software|package|library|program|application|repository|repo|files))\b(?: (?!but\b)[a-z0-9<>]+){0,12} (?:continues to be|continue to be|is still|are still|is|are|was|were|has|have)(?: now| currently| presently)?$/.test(
    prefix,
  )
}

const strongProjectSubjectExpression =
  '(?:(?:this|the) (?:project|codebase|repository|repo)|our (?:project|codebase|software|package|repository|repo|source files?|source code|source|code|work|files?|library|program|application)|(?:these|those) files|(?:main|primary) (?:project )?(?:source code|source|code|software|package|repository|repo|files|file|source file))'
const strongProjectSubjectPattern = new RegExp(
  `\\b${strongProjectSubjectExpression}\\b`,
)
const strongProjectSubjectHeaderContextPattern = new RegExp(
  `\\b${strongProjectSubjectExpression} (?:continues to be|continue to be|is still|are still|has since been|have since been|has been|have been|had been|is|are|was|were|has|have|remains|remain)(?: now| currently| presently)?$`,
)

function hasStrongProjectSubjectHeaderContext(prefix: string): boolean {
  const localPrefix = prefix.split(' ').slice(-16).join(' ')
  return strongProjectSubjectHeaderContextPattern.test(localPrefix)
}

function hasEmbeddedProjectSubjectHeaderContext(prefix: string): boolean {
  if (
    /^(?:(?:the|this|that|our) )?source code (?:of|for) (?:(?:this|the|our) )?(?:project|codebase|software|package|repository|repo|library|program|application)(?: (?:continues to be|continue to be|is still|are still|has since been|is|are|was|were|has|have|remains|remain)(?: now| currently| presently)?)?$/.test(
      prefix,
    )
  )
    return false
  return /\b(?:(?:the|a|an|this|that) )?(?:(?:(?:third party|bundled|vendored|external|included|embedded) )?(?:dependenc(?:y|ies)|components?|modules?|librar(?:y|ies)|packages?|code|source|software|helpers?|parsers?|tools?|assets?|plugins?|extensions?|add ons?|addons?)(?: (?!and\b|or\b|but\b|by\b|for\b|from\b|of\b|in\b|inside\b|into\b|onto\b|through\b|throughout\b|to\b|with\b|within\b|as\b)[a-z0-9<>]+){1,8}|(?:third party|bundled|vendored|external|included|embedded) (?:dependenc(?:y|ies)|components?|modules?|librar(?:y|ies)|packages?|code|source|software|helpers?|parsers?|tools?|assets?|plugins?|extensions?|add ons?|addons?)(?: (?!and\b|or\b|but\b|by\b|for\b|from\b|of\b|in\b|inside\b|into\b|onto\b|through\b|throughout\b|to\b|with\b|within\b|as\b)[a-z0-9<>]+){0,8}|(?:dependenc(?:y|ies)|components?|modules?|librar(?:y|ies)|packages?|helpers?|parsers?|tools?|assets?|plugins?|extensions?|add ons?|addons?) (?:of|for|in|inside|within)) (?:by|for|from|of|in|inside|into|onto|through|throughout|to|with|within|as part of)? ?(?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application))(?: (?:continues to be|continue to be|is still|are still|has since been|is|are|was|were|has|have|remains|remain)(?: now| currently| presently)?)?$/.test(
    prefix,
  )
}

function hasTrailingThirdPartySubjectContext(prefix: string): boolean {
  return /\b(?:(?:the|a|an|this|that) )?(?:third party|bundled|vendored|external|included|embedded)(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,4} (?:helper|dependency|component|module|library|package|parser|tool|asset|assets|font|fonts|plugin|extension|add on|addon|application|program|product|service)(?: source| code| software| library| component| module| package)?(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,10} (?:continues to be|continue to be|is still|are still|has since been|is|are|was|were|has|have|remains|remain)(?: now| currently| presently)?$/.test(
    prefix,
  )
}

function hasNoDependencyProjectHeaderContext(prefix: string): boolean {
  return /\bno (?:external )?dependenc(?:y|ies)(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,4} (?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application)) (?:is|are|was|were|has|have)(?: now| currently| presently)?$/.test(
    prefix,
  )
}

function hasNoDependencyAsideContext(prefix: string): boolean {
  return (
    hasProjectHeaderContext(prefix) &&
    /\bno (?:external )?dependenc(?:y|ies)(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,4} (?:continues to be|continue to be|is still|are still|has since been|is|are|was|were|has|have|remains|remain)(?: now| currently| presently)?$/.test(
      prefix,
    )
  )
}

function startsWithDependencySubject(prefix: string): boolean {
  return /^\s*(?:(?:the|a|an|this|that|these|those|each|every|any) )?(?:external )?(?:dependency|dependencies)(?! (?:free|less)\b)\b/.test(
    prefix,
  )
}

function hasGenericComponentHeaderContext(prefix: string): boolean {
  return /\b(?:the|a|an) (?:plugin|extension|add on|addon)(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,4} (?:continues to be|continue to be|is still|are still|has since been|is|are|was|were|has|have|remains|remain)(?: now| currently| presently)?$/.test(
    prefix,
  )
}

function isThirdPartyOwnedHeaderContext(prefix: string): boolean {
  if (
    hasNoDependencyProjectHeaderContext(prefix) ||
    (hasNoDependencyAsideContext(prefix) &&
      hasProjectSubjectHeaderContext(prefix))
  )
    return false
  if (
    projectDependencyHeaderContextPattern.test(prefix) ||
    namedDependencyHeaderContextPattern.test(prefix) ||
    coordinatedNamedDependencyHeaderContextPattern.test(prefix) ||
    projectUsedPackageHeaderContextPattern.test(prefix) ||
    hasNamedDependencyCarryHeaderContext(prefix) ||
    externalComponentHeaderContextPattern.test(prefix) ||
    hasTrailingThirdPartySubjectContext(prefix) ||
    hasThirdPartyPredicateNamedSubjectHeaderContext(prefix) ||
    hasEmbeddedProjectSubjectHeaderContext(prefix) ||
    hasGenericComponentHeaderContext(prefix)
  )
    return true
  if (hasNoDependencyAsideContext(prefix)) return false
  if (/\bthis bundled project\b/.test(prefix)) return false
  if (startsWithDependencySubject(prefix)) return true
  if (dependencyHeaderContextPattern.test(prefix)) return true
  if (
    hasProjectSubjectHeaderContext(prefix) &&
    !startsWithDependencySubject(prefix)
  )
    return false
  return hasThirdPartyHeaderContext(prefix)
}

function isScopedAwayLicenseHeaderContext(prefix: string): boolean {
  if (/^copyright(?: [a-z0-9<>]+){0,12}$/.test(prefix)) return false
  if (
    /^(?:(?:the|this|that|our|a|an) )?(?:documentation|docs|test|tests|sample|samples|example|examples|fixture|fixtures) code (?:in|within|inside|for|of) (?:(?:this|the|our) )?(?:project|codebase|software|package|repository|repo|library|program|application|tool|app|cli|code|source|work)(?: (?:is|are|was|were|has|have|remains|remain))?$/.test(
      prefix,
    )
  )
    return true
  if (
    /^(?:(?:the|this|that|these|those|our) )?(?:docs|documentation|manual|manuals|guide|guides|example|examples|sample|samples|test|tests|fixture|fixtures|asset|assets|image|images|font|fonts|readme|website|site) for (?:(?:this|the|our) )?(?:project|codebase|software|package|repository|repo|library|program|application|tool|app|cli|code|source|work)(?: (?:is|are|was|were|has|have|remains|remain))?$/.test(
      prefix,
    )
  )
    return true
  if (
    /^(?:(?:the|this|that|these|those|our) )?(?:(?!no\b|not\b|neither\b|nor\b|which\b|has\b|have\b|had\b|without\b|part\b)[a-z0-9<>]+ ){0,5}(?:sample|samples|test|tests|example|examples) code(?: (?:is|are|was|were|has|have|remains|remain))?$/.test(
      prefix,
    )
  )
    return true
  return /^(?:(?:the|this|that|these|those|our) )?(?:(?!no\b|not\b|neither\b|nor\b|which\b|has\b|have\b|had\b|without\b|part\b)[a-z0-9<>]+ ){0,5}(?:docs|documentation|manual|manuals|guide|guides|example|examples|sample|samples|test|tests|fixture|fixtures|asset|assets|image|images|font|fonts|readme|website|site)(?: (?!and\b|or\b|but\b|no\b|not\b|neither\b|nor\b|which\b|has\b|have\b|had\b|without\b|part\b|project\b|code\b|source\b|software\b|package\b|library\b|program\b|application\b|repo\b|repository\b)[a-z0-9<>]+){0,8}(?: (?:is|are|was|were|has|have|remains|remain))?$/.test(
    prefix,
  )
}

function hasProjectHeaderContext(prefix: string): boolean {
  return projectHeaderContextPattern.test(prefix)
}

function hasStrongProjectHeaderContext(prefix: string): boolean {
  return strongProjectHeaderContextPattern.test(prefix)
}

function hasExplicitThirdPartyReferenceContext(prefix: string): boolean {
  return (
    /\b(?:it|they) (?:continues to be|continue to be|is still|are still|is|are|remains|remain)(?: now| currently| presently)?$/.test(
      prefix,
    ) ||
    /\bits(?: (?:source|code|software|library|component|module|package))? (?:continues to be|continue to be|is still|are still|is|are|remains|remain)(?: now| currently| presently)?$/.test(
      prefix,
    ) ||
    /\b(?:the|this|that) (?:helper|dependency|component|module|library|package|parser|tool|asset|assets|font|fonts|plugin|extension|add on|addon)(?: source| code| software| library| component| module| package)? (?:continues to be|continue to be|is still|are still|is|are|remains|remain)(?: now| currently| presently)?$/.test(
      prefix,
    )
  )
}

function hasWeakThirdPartyReferenceContext(prefix: string): boolean {
  return (
    /\band (?:continues to be|continue to be|is still|are still|is|are|remains|remain)(?: now| currently| presently)?$/.test(
      prefix,
    ) || hasExplicitThirdPartyReferenceContext(prefix)
  )
}

function hasCarriedThirdPartyHeaderContext(
  loose: string,
  headerIndex: number,
  licenseAliasWords: string[][],
): boolean {
  const previousPrefix = previousLicenseHeaderPrefix(
    loose,
    headerIndex,
    licenseAliasWords,
  )
  const contextPrefix = licenseHeaderContext(
    loose,
    headerIndex,
    licenseAliasWords,
  )
    .split(' ')
    .slice(-16)
    .join(' ')
  const previousHasProject = hasProjectHeaderContext(previousPrefix)
  const hasExplicitThirdPartyReference =
    hasExplicitThirdPartyReferenceContext(contextPrefix)
  return (
    hasThirdPartyHeaderContext(previousPrefix) &&
    (previousHasProject
      ? hasExplicitThirdPartyReference
      : !hasStrongProjectHeaderContext(contextPrefix) &&
        hasWeakThirdPartyReferenceContext(contextPrefix))
  )
}

function hasHistoricalRelicenseContext(contextPrefix: string): boolean {
  return /\b(?:(?:was|were|had been)(?: [a-z0-9]+){0,3} )?(?:previously|formerly|originally|initially|first|once)(?: [a-z0-9]+){0,2}$/.test(
    contextPrefix,
  )
}

const noPartHeaderSubjectPattern =
  '(?:(?:this|the) (?:(?:main|primary) )?(?:project|codebase|software|package|repository|repo|library|program|application|source code|source|code|work|tool|app|cli|browser build|command line interface)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application|work|tool|app|cli)|(?:main|primary) (?:project )?(?:source code|source|code|software|package|library|program|application|repository|repo|files|tool|app|cli)|(?:file|files|code|source|software|component|module|project|work|tool|app|cli))'
const noPartHeaderStatePattern =
  '(?:is|are|was|were|has|have|had|can|will|be|been|being|now|currently|presently|yet|ever|actually|explicitly|itself|directly)'
const noPartHeaderQualifierPattern =
  '(?: (?!is\\b|are\\b|was\\b|were\\b|has\\b|have\\b|had\\b|can\\b|will\\b|be\\b|been\\b|being\\b|now\\b|currently\\b|presently\\b|yet\\b|ever\\b|actually\\b|explicitly\\b|itself\\b|directly\\b)[a-z0-9<>]+){0,8}'
const noPartHeaderNegationPattern = new RegExp(
  '(?:^| )no (?:part|portion) of ' +
    noPartHeaderSubjectPattern +
    noPartHeaderQualifierPattern +
    '(?: ' +
    noPartHeaderStatePattern +
    '){1,8}$',
)
const noPartAdjectiveHeaderNegationPattern = new RegExp(
  '^' + noPartHeaderSubjectPattern + ' (?:is|are)(?: |$)',
)
const noThirdPartyHeaderSubjectNegationPattern =
  /^no (?:external )?(?:dependency|dependencies|component|components|module|modules|library|libraries|package|packages|parser|parsers|helper|helpers|tool|tools|asset|assets|font|fonts|plugin|plugins|extension|extensions|add on|add ons|addon|addons)(?: of (?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|our (?:project|code|source|software|library|package|repository|repo|files|program|application)))?(?: (?:is|are|was|were|has|have|had|can|will|be|been|being|now|currently|presently|yet|ever|actually|explicitly|itself|directly)){1,8}$/

function hasNegatedLicenseHeaderContext(
  loose: string,
  headerIndex: number,
  licenseAliasWords: string[][],
  rawInput = loose,
  precomputedHeaderContext?: string,
): boolean {
  const localPrefix = licenseHeaderPrefix(loose, headerIndex, 16)
  const headerContext =
    precomputedHeaderContext ??
    licenseHeaderContext(loose, headerIndex, licenseAliasWords)
  const unboundedContextPrefix = headerContext.split(' ').slice(-16).join(' ')
  const contextPrefix =
    /\b(?:no|none|nor|neither|not|never|without|previously|formerly|originally|initially|once|used|had|was|were)\b/.test(
      unboundedContextPrefix,
    )
      ? (rawSentencePrefixBeforeLooseHeader(rawInput, loose, headerIndex) ??
        unboundedContextPrefix)
      : unboundedContextPrefix
  const isRelicenseHeader = isRelicenseHeaderText(loose.slice(headerIndex))
  const hasNegatedRelicenseCue =
    isRelicenseHeader &&
    /\b(?:not|never|no longer|(?:isn|aren|wasn|weren|hasn|haven|hadn|cannot|can not|can t|won t|wouldn|couldn|shouldn|mustn) t?)\b/.test(
      contextPrefix,
    )
  if (
    isRelicenseHeader &&
    !hasNegatedRelicenseCue &&
    !hasHistoricalRelicenseContext(contextPrefix) &&
    hasProjectHeaderContext(localPrefix) &&
    !hasThirdPartyHeaderContext(localPrefix)
  )
    return false

  const hasCurrentCue =
    (/\b(?:now|currently|presently)$/.test(contextPrefix) ||
      (isRelicenseHeader && hasProjectHeaderContext(localPrefix))) &&
    !hasThirdPartyHeaderContext(localPrefix)
  const hasNoProjectNegation =
    /\bno (?:(?:part|portion) of )?(?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application|source|code|work)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application)|(?:file|files|code|source|software|component|module|project|work))(?: (?:is|are|was|were|has|have|had|can|will|be|been|being|now|currently|presently|yet|ever|actually|explicitly|itself|directly)){1,8}$/.test(
      contextPrefix,
    )
  const hasNoPartHeaderNegation =
    noPartHeaderNegationPattern.test(contextPrefix)
  const hasNoPartAdjectiveNegation =
    /(?:^| )no (?:part|portion) of$/.test(contextPrefix) &&
    noPartAdjectiveHeaderNegationPattern.test(loose.slice(headerIndex))
  const hasNoThirdPartySubjectNegation =
    noThirdPartyHeaderSubjectNegationPattern.test(contextPrefix)
  const hasNoDependencyLicenseHeader =
    /\b(?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application)) (?:has|have|uses|use|includes|include|bundles|bundle|vendors|vendor|contains|contain)?(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,4} no (?:external )?(?:(?:parser|helper|plugin|extension|add on|addon) )?(?:dependency|dependencies|component|module|library|package|parser|helper|tool|asset|assets|font|fonts|plugin|extension|add on|addon)(?: (?!and\b|or\b|but\b|the\b|this\b|these\b|those\b|our\b|project\b|codebase\b|software\b|package\b|repository\b|repo\b|library\b|program\b|application\b|code\b|source\b|files\b|is\b|are\b|was\b|were\b|has\b|have\b)[a-z0-9<>]+){0,4}$/.test(
      contextPrefix,
    )
  const hasNoneProjectNegation =
    /\bnone (?:of them )?(?:is|are|was|were|has|have|had|can|will|be|been|being)(?: (?:now|currently|presently|yet|ever|actually|explicitly)){0,4}$/.test(
      contextPrefix,
    ) && hasProjectHeaderContext(headerContext)
  const hasNorProjectNegation =
    /\bnor (?:(?:is|are)(?: the)? (?:(?:it|they)|(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application)|(?:main|primary) (?:project )?(?:source|code|software|package|library|program|application|repository|repo|files))|(?:has|have) (?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application)) been|(?:can|will) (?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application)) be)$/.test(
      contextPrefix,
    )
  const hasNeitherNorProjectNegation =
    /\bneither (?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application))(?: [a-z0-9]+){0,8} nor (?:its [a-z0-9]+|(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application))(?: [a-z0-9]+){0,8} (?:is|are)$/.test(
      contextPrefix,
    )
  const hasFutureNegation =
    /\b(?:not going to be|not(?: [a-z0-9]+){0,3} never will be|never will be)$/.test(
      contextPrefix,
    )
  const hasNotNorNegation =
    /\bnot(?: (?:now|currently|presently|yet|ever|really|actually|explicitly|itself|directly)){0,4} nor(?: ever)?$/.test(
      contextPrefix,
    )
  const hasNotOrNegation =
    /\bnot(?: (?:now|currently|presently|yet|ever|really|actually|explicitly|itself|directly|in|any|sense)){0,6} or(?: (?:now|currently|presently|yet|ever|really|actually|explicitly)){0,2}$/.test(
      contextPrefix,
    ) || /\bnot in any sense$/.test(contextPrefix)
  const hasNoMeansNegation =
    /\bby no means(?: now| currently| presently| yet| ever| really| actually| explicitly)?$/.test(
      contextPrefix,
    )
  const hasNoCircumstancesNegation = /\bunder no circumstances$/.test(
    contextPrefix,
  )
  const hasNorFuturePronounNegation =
    /\bnor (?:can|will|should|would|could) (?:it|they) be$/.test(contextPrefix)
  const hasHistoricalCue =
    (/\b(?:was|were|had been)(?: (?:previously|formerly|originally|initially|first|once|also)){0,4}$/.test(
      contextPrefix,
    ) ||
      /\b(?:previous|old|older|prior|past|historical|earlier) (?:release|releases|version|versions) (?:is|are|was|were|had been)(?: (?:previously|formerly|originally|initially|first|once|also)){0,4}$/.test(
        contextPrefix,
      ) ||
      /\b(?:previously|formerly|originally|once)(?: been| also)?$/.test(
        contextPrefix,
      ) ||
      /\b(?:was|were|had been)(?: (?:previously|formerly|originally|initially|first|once|also)){1,4} (?:released|distributed|published)(?: [a-z0-9]+){0,4} and$/.test(
        contextPrefix,
      ) ||
      (/\bused to be(?: [a-z0-9]+){0,6}$/.test(contextPrefix) &&
        !/\b(?:is|are)$/.test(contextPrefix))) &&
    !hasCurrentCue
  const hasFutureCue =
    /\b(?:can|could|may|might|should|will|would)(?: (?:also|eventually|later|soon|still|then|therefore|be|become)){0,5}$/.test(
      contextPrefix,
    ) ||
    /\b(?:expect(?:s|ed)?|intend(?:s|ed)?|plan(?:s|ned)?|schedule(?:s|d)?)(?: (?:also|eventually|later|soon|still|then|therefore|to|be)){0,5}$/.test(
      contextPrefix,
    ) ||
    /\bgoing to be$/.test(contextPrefix)
  return (
    hasNegatedLicenseHeaderPrefix(localPrefix) ||
    hasNoProjectNegation ||
    hasNoPartHeaderNegation ||
    hasNoPartAdjectiveNegation ||
    hasNoThirdPartySubjectNegation ||
    hasNoDependencyLicenseHeader ||
    hasNoneProjectNegation ||
    hasNorProjectNegation ||
    hasNeitherNorProjectNegation ||
    hasFutureNegation ||
    hasNotNorNegation ||
    hasNotOrNegation ||
    hasNoMeansNegation ||
    hasNoCircumstancesNegation ||
    hasNorFuturePronounNegation ||
    hasHistoricalCue ||
    hasFutureCue ||
    /\b(?:not(?: (?:now|currently|presently|yet|ever|really|actually|explicitly|itself|directly)){0,4}(?: be| been| being)?|not(?: [a-z0-9]+){1,4} or(?: currently| presently| yet| really| actually| explicitly)?|(?:isn|aren|wasn|weren|hasn|haven|hadn|shouldn|wouldn|couldn|mustn) t(?: (?:now|currently|presently|yet|ever|really|actually|explicitly|itself|directly)){0,4}(?: be| been| being)?|(?:cannot|can not|can t|won t)(?: (?:now|currently|presently|yet|ever|really|actually|explicitly)){0,4} be|never(?: be| been| being)?|never(?: [a-z0-9]+){1,4} or|neither|no longer(?: be| been| being)?|no longer(?: [a-z0-9]+){1,4} or|nor(?: is it| are they)?|previously(?: been)?|formerly(?: been)?|originally(?: been)?|once(?: been)?|used to be|without being|had been|(?:was|were))$/.test(
      contextPrefix,
    ) ||
    (/^(?:previously|formerly|originally|initially|first|once)\b/.test(
      headerContext,
    ) &&
      !/\b(?:(?:re)?licen[cs]ed|released|distributed) under\b/.test(
        headerContext,
      ) &&
      !hasCurrentCue &&
      !hasAffirmativeProjectHeaderContext(
        loose,
        headerIndex,
        licenseAliasWords,
      ))
  )
}

function hasImmediateProjectHeaderSubject(
  loose: string,
  headerIndex: number,
  matchText = '',
  rawInput = loose,
): boolean {
  const words = licenseHeaderPrefix(loose, headerIndex, 16)
    .split(' ')
    .filter(Boolean)
  const matchState = matchText.split(' ')[0]
  const subjectWords =
    matchState === 'is' || matchState === 'are'
      ? words
      : words[words.length - 1] === 're' && words[words.length - 2] === 'we'
        ? words.slice(0, -1)
        : words[words.length - 1] === 'is' || words[words.length - 1] === 'are'
          ? words.slice(0, -1)
          : matchState === 'licensed' || matchState === 'licenced'
            ? words
            : undefined
  if (!subjectWords) return false

  const subjects = [
    ['we'],
    ['this', 'project'],
    ['the', 'project'],
    ['this', 'main', 'project'],
    ['the', 'main', 'project'],
    ['this', 'primary', 'project'],
    ['the', 'primary', 'project'],
    ['this', 'codebase'],
    ['the', 'codebase'],
    ['this', 'software'],
    ['the', 'software'],
    ['this', 'package'],
    ['the', 'package'],
    ['this', 'repository'],
    ['the', 'repository'],
    ['this', 'repo'],
    ['the', 'repo'],
    ['this', 'library'],
    ['the', 'library'],
    ['this', 'program'],
    ['the', 'program'],
    ['this', 'application'],
    ['the', 'application'],
    ['this', 'tool'],
    ['the', 'tool'],
    ['this', 'app'],
    ['the', 'app'],
    ['this', 'cli'],
    ['the', 'cli'],
    ['this', 'source', 'code'],
    ['the', 'source', 'code'],
    ['this', 'code'],
    ['the', 'code'],
    ['this', 'source'],
    ['the', 'source'],
    ['this', 'work'],
    ['the', 'work'],
    ['these', 'files'],
    ['those', 'files'],
    ['our', 'project'],
    ['our', 'code'],
    ['our', 'source'],
    ['our', 'software'],
    ['our', 'library'],
    ['our', 'package'],
    ['our', 'repository'],
    ['our', 'repo'],
    ['our', 'files'],
    ['our', 'program'],
    ['our', 'application'],
    ['our', 'work'],
    ['main', 'project'],
    ['primary', 'project'],
    ['main', 'project', 'software'],
    ['primary', 'project', 'software'],
    ['main', 'source', 'code'],
    ['primary', 'source', 'code'],
    ['main', 'source'],
    ['primary', 'source'],
    ['main', 'code'],
    ['primary', 'code'],
    ['main', 'tool'],
    ['primary', 'tool'],
    ['command', 'line', 'interface'],
    ['browser', 'build'],
  ]

  if (hasProjectOwnedBareHeaderSubject(subjectWords)) return true

  return subjects.some((subject) => {
    if (!endsWithWords(subjectWords, subjectWords.length, subject)) return false
    const beforeSubject = subjectWords.slice(
      0,
      subjectWords.length - subject.length,
    )
    if (subject.length === 1 && subject[0] === 'we') {
      if (!hasSentenceInitialWeHeader(rawInput, loose, headerIndex))
        return false
    }
    return !isEmbeddedProjectHeaderSubjectPrefix(
      beforeSubject[beforeSubject.length - 1],
    )
  })
}

function rawPrefixBeforeLooseHeader(
  rawInput: string,
  loose: string,
  headerIndex: number,
): string | undefined {
  const loosePrefix = loose.slice(0, headerIndex).trim()
  if (loosePrefix.length > headerContextCharacterLimit) return undefined

  const headerPattern =
    /\b(?:(?:re)?licen[cs]ed|released|distributed|made\s+available)\s+under\b|\b(?:is|are)(?:\s+available)?\s+under\b|\bsubject\s+to\s+(?:the\s+)?terms(?:\s+(?:and\s+conditions\s+)?of(?:\s+the)?)?\b/gi

  for (const match of rawInput.matchAll(headerPattern)) {
    if (match.index === undefined) continue
    const rawPrefix = rawInput.slice(0, match.index)
    const looseRawPrefix = normalizeHeaderLoose(rawPrefix)
    if (looseRawPrefix === loosePrefix) return rawPrefix
    if (looseRawPrefix.length > loosePrefix.length) break
  }

  return undefined
}

function isAbbreviationSentenceBoundary(text: string, index: number): boolean {
  return /\b(?:e\.g|i\.e|inc|ltd|corp|co|llc|u\.s|u\.k|vs|v)$/i.test(
    text.slice(0, index),
  )
}

function lastRawSentenceBoundaryIndex(rawPrefix: string): number {
  const sentenceBoundary = /[.!?;](?=\s|$)|[\n\r]/g
  let sentenceStart = -1
  let match: RegExpExecArray | null
  while ((match = sentenceBoundary.exec(rawPrefix))) {
    if (
      rawPrefix[match.index] === '.' &&
      isAbbreviationSentenceBoundary(rawPrefix, match.index)
    )
      continue
    sentenceStart = match.index
  }
  return sentenceStart
}

function rawSentencePrefixBeforeLooseHeader(
  rawInput: string,
  loose: string,
  headerIndex: number,
): string | undefined {
  const rawPrefix = rawPrefixBeforeLooseHeader(rawInput, loose, headerIndex)
  if (rawPrefix === undefined) return undefined

  const sentenceStart = lastRawSentenceBoundaryIndex(rawPrefix)
  return normalizeHeaderLoose(rawPrefix.slice(sentenceStart + 1))
}

function hasSentenceInitialWePrefix(rawPrefix: string): boolean {
  const sentenceStart = lastRawSentenceBoundaryIndex(rawPrefix)
  const sentencePrefix = rawPrefix.slice(sentenceStart + 1).trim()
  return /^(?:we|we\s+are|we['’]re)$/i.test(sentencePrefix)
}

function hasSentenceInitialWeHeader(
  rawInput: string,
  loose: string,
  headerIndex: number,
): boolean {
  const rawPrefix = rawPrefixBeforeLooseHeader(rawInput, loose, headerIndex)
  return rawPrefix !== undefined && hasSentenceInitialWePrefix(rawPrefix)
}

function hasProjectOwnedBareHeaderSubject(subjectWords: string[]): boolean {
  const bareSubjects = [['code'], ['source'], ['source', 'code'], ['software']]
  const projectRefs = [
    ['this', 'project'],
    ['the', 'project'],
    ['our', 'project'],
    ['this', 'codebase'],
    ['the', 'codebase'],
    ['our', 'codebase'],
    ['this', 'repository'],
    ['the', 'repository'],
    ['our', 'repository'],
    ['this', 'repo'],
    ['the', 'repo'],
    ['our', 'repo'],
  ]
  for (const bareSubject of bareSubjects) {
    for (const connector of ['for', 'of']) {
      for (const projectRef of projectRefs) {
        const subject = [...bareSubject, connector, ...projectRef]
        if (!endsWithWords(subjectWords, subjectWords.length, subject)) {
          continue
        }
        const prefix = subjectWords.slice(
          0,
          subjectWords.length - subject.length,
        )
        return (
          prefix.length === 0 ||
          (prefix.length === 1 &&
            (prefix[0] === 'the' ||
              prefix[0] === 'this' ||
              prefix[0] === 'that' ||
              prefix[0] === 'our'))
        )
      }
    }
  }
  return false
}

function isEmbeddedProjectHeaderSubjectPrefix(word: string | undefined) {
  return (
    word === 'of' ||
    word === 'part' ||
    word === 'by' ||
    word === 'for' ||
    word === 'from' ||
    word === 'in' ||
    word === 'inside' ||
    word === 'into' ||
    word === 'onto' ||
    word === 'through' ||
    word === 'throughout' ||
    word === 'to' ||
    word === 'with' ||
    word === 'within'
  )
}

function hasCurrentLicenseHeaderContext(
  loose: string,
  headerIndex: number,
  licenseAliasWords: string[][],
  matchText = '',
  rawInput = loose,
  precomputedHeaderContext?: string,
): boolean {
  const localPrefix = licenseHeaderPrefix(loose, headerIndex, 16)
  const hasImmediateProjectSubject = hasImmediateProjectHeaderSubject(
    loose,
    headerIndex,
    matchText,
    rawInput,
  )
  const headerContext =
    precomputedHeaderContext ??
    licenseHeaderContext(loose, headerIndex, licenseAliasWords)
  const contextPrefix = headerContext.split(' ').slice(-16).join(' ')
  const contextHasProject = hasProjectHeaderContext(contextPrefix)
  const contextHasStrongProject = hasStrongProjectHeaderContext(contextPrefix)
  if (hasNegatedLicenseHeaderPrefix(localPrefix)) return false
  if (
    !hasImmediateProjectSubject &&
    (isThirdPartyOwnedHeaderContext(headerContext) ||
      hasCarriedThirdPartyHeaderContext(
        loose,
        headerIndex,
        licenseAliasWords,
      ) ||
      (hasThirdPartyHeaderContext(localPrefix) && !contextHasStrongProject))
  )
    return false

  const immediatePrefix = licenseHeaderPrefix(loose, headerIndex, 10)
  const isRelicenseHeader = isRelicenseHeaderText(loose.slice(headerIndex))
  const hasCurrentCue =
    /\b(?:now|currently|presently|remains|remain|is still|are still|continues to be|continue to be)\b/.test(
      immediatePrefix,
    ) || /\bhas since been\b/.test(immediatePrefix)
  return (
    (contextHasProject ||
      hasProjectHeaderContext(localPrefix) ||
      hasImmediateProjectSubject) &&
    (hasCurrentCue ||
      isRelicenseHeader ||
      contextHasStrongProject ||
      hasImmediateProjectSubject)
  )
}

function hasNegatedLicenseHeaderPrefix(prefix: string): boolean {
  const contextPrefix = prefix
    .split(' ')
    .filter(Boolean)
    .slice(-negatedHeaderPrefixWordLimit)
    .join(' ')

  return (
    /\b(?:not|never|no longer|(?:isn|aren|wasn|weren|hasn|haven|hadn) t)(?: (?:currently|presently|actually|explicitly|itself|directly|ever|be|been|being)){0,6} (?:(?:licen[cs]ed|released|distributed|made available|available) (?:(?:or|and|nor) )?)*(?:licen[cs]ed|released|distributed|made available|available) under(?: (?:(?:the|a|an) )?terms (?:and conditions )?of(?: (?:the|a|an))?| (?:the|a|an))?$/.test(
      contextPrefix,
    ) ||
    /\bno part of (?:this|the|our) (?:project|codebase|software|package|repository|repo|library|program|application|tool|app|cli|product|code|source|work|file|source file) (?:is|are|was|were|has been|have been) (?:(?:licen[cs]ed|released|distributed|made available|available) (?:(?:or|and|nor) )?)*(?:licen[cs]ed|released|distributed|made available|available) under(?: (?:(?:the|a|an) )?terms (?:and conditions )?of(?: (?:the|a|an))?| (?:the|a|an))?$/.test(
      contextPrefix,
    )
  )
}

function hasAffirmativeProjectHeaderContext(
  loose: string,
  headerIndex: number,
  licenseAliasWords: string[][],
): boolean {
  const contextPrefix = licenseHeaderContext(
    loose,
    headerIndex,
    licenseAliasWords,
  )
    .split(' ')
    .slice(-10)
    .join(' ')
  if (isThirdPartyOwnedHeaderContext(contextPrefix)) return false
  if (/\bbut (?:is|are)(?: instead)?$/.test(contextPrefix)) return true
  if (
    /\bour (?:project|code|source|software|library|package|repository|repo|files|program|application|work) (?:is|are) now(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,6} and$/.test(
      contextPrefix,
    )
  )
    return true
  return /\b(?:(?:it|they) (?:is|are|is still|are still|remains|remain|has been|have been)|(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application|tool|app|cli) (?:is|are|is still|are still|remains|remain|has been)|(?:these|those) (?:source )?files (?:are|have been)|our (?:project|code|source|software|library|package|repository|repo|files|program|application|work) (?:is|are|has been|have been)|(?:main|primary) (?:project )?(?:source code|source|code|software|package|library|program|application|repository|repo|files|tool|app|cli) (?:is|are|has been|have been)|(?:command line interface|browser build) (?:is|are|has been))$/.test(
    contextPrefix,
  )
}

function hasLaterProjectHeaderContext(inputWords: string[]): boolean {
  return /\b(?:and|but) (?:is|are|has been|have been|remains|remain|is still|are still|was|were) (?:instead )?$/.test(
    inputWords.slice(0, 16).join(' '),
  )
}

function hasLaterSupersedingCurrentLicenseHeader(
  inputWords: string[],
  licenseAliasWords?: string[][],
): boolean {
  const text = inputWords.slice(0, 64).join(' ')
  return [
    /\bbut (?:(?:(?:it|they)|(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application|tool|app|cli)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application|work)) )?(?:(?:is|are) )?(?:now|currently|presently) (?:(?:re)?licen[cs]ed|released|distributed) under\b/g,
    /\bbut (?:now|currently|presently) (?:(?:it|they)|(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application|tool|app|cli)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application|work)) (?:is|are) (?:(?:re)?licen[cs]ed|released|distributed) under\b/g,
  ].some((pattern) =>
    Array.from(text.matchAll(pattern)).some(
      (match) =>
        !licenseAliasWords ||
        hasSupersedingLicenseGrantAlias(
          licenseWordsBeforeIndependentClause(
            trimLicenseTermsPrefix(
              wordsAfterHeaderMatch(text, match.index + match[0].length),
            ),
          ),
          licenseAliasWords,
        ),
    ),
  )
}

function hasLaterCurrentLicenseHeader(inputWords: string[]): boolean {
  const text = inputWords.slice(0, 64).join(' ')
  return (
    hasLaterSupersedingCurrentLicenseHeader(inputWords) ||
    /\b(?:(?:it|they)|(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application|tool|app|cli)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application|work)|(?:main|primary) (?:project )?(?:source code|source|code|software|package|library|program|application|repository|repo|files|tool|app|cli)) (?:(?:is|are|has been|have been|was|were) )?(?:(?:re)?licen[cs]ed|released|distributed|provided|offered|covered|made available|available) under\b/.test(
      text,
    )
  )
}

function hasSourceHeaderPreamble(loose: string, headerIndex: number): boolean {
  const prefix = boundedHeaderPrefix(loose, headerIndex)
  if (
    !/\b(?:copyright|author|authors|contributor|contributors|all rights reserved)\b/.test(
      prefix,
    )
  )
    return false
  const words = prefix.split(' ').filter(Boolean)
  return (
    words.length <= 96 &&
    !hasBundledNamedSubjectHeaderContext(prefix) &&
    !hasThirdPartyHeaderContext(prefix) &&
    !isThirdPartyOwnedHeaderContext(prefix)
  )
}

function hasRestrictiveLicenseHeaderPrefix(
  loose: string,
  headerIndex: number,
): boolean {
  const prefix = boundedHeaderPrefix(loose, headerIndex)
  if (!prefix) return false
  if (
    /\b(?:previously|formerly|originally|initially|first|used to)\b.{0,120}\b(?:proprietary|closed source|all rights reserved)\b/.test(
      prefix,
    )
  ) {
    return false
  }
  return hasRestrictiveLicenseLabelLine(prefix)
}

function trimLeadingLicenseArticle(inputWords: string[]): string[] {
  return ['the', 'a', 'an'].includes(inputWords[0])
    ? inputWords.slice(1)
    : inputWords
}

function trimLicenseTermsPrefix(inputWords: string[]): string[] {
  if (inputWords[0] !== 'terms') return trimLeadingLicenseArticle(inputWords)
  const ofIndex =
    inputWords[1] === 'of'
      ? 1
      : inputWords[1] === 'and' &&
          inputWords[2] === 'conditions' &&
          inputWords[3] === 'of'
        ? 3
        : -1
  if (ofIndex < 0) return inputWords
  const startIndex =
    inputWords[ofIndex + 1] === 'the' ? ofIndex + 2 : ofIndex + 1
  return trimLeadingLicenseArticle(inputWords.slice(startIndex))
}

function wordsAfterHeaderMatch(loose: string, startIndex: number): string[] {
  const suffix = loose.slice(
    startIndex,
    Math.min(loose.length, startIndex + headerContextCharacterLimit),
  )
  return trimLicenseTermsPrefix(suffix.split(' ').filter(Boolean))
}

function boundedHeaderContext(text: string): string {
  return text.slice(0, headerContextCharacterLimit).trim()
}

function hasPotentialHeaderAlias(
  inputWords: string[],
  licenseAliasWords: string[][],
): boolean {
  return Boolean(
    aliasWordsByFirstWord(licenseAliasWords)
      .get(inputWords[0] || '')
      ?.some((words) => matchesWordsAt(inputWords, 0, words)),
  )
}

function hasCleanHeaderAlias(
  inputWords: string[],
  licenseAliasWords: string[][],
): boolean {
  return Boolean(
    aliasWordsByFirstWord(licenseAliasWords)
      .get(inputWords[0] || '')
      ?.some((words) =>
        matchesHeaderAlias(inputWords, words, licenseAliasWords),
      ),
  )
}

function licenseWordsBeforeIndependentClause(words: string[]): string[] {
  const boundary = words.findIndex((word, index) => {
    if (
      index === 0 ||
      !['and', 'but', 'however', 'yet', 'although', 'though'].includes(word)
    )
      return false
    const clause = words
      .slice(index + 1)
      .join(' ')
      .replace(/\b(is|are|was|were|has|have|had)n t\b/g, '$1 not')
    const predicate =
      /\b(?:is|are|was|were|has|have|had|remains|remain|will|shall|would|could|should|may|might)\b/.exec(
        clause,
      )
    const subject = predicate ? clause.slice(0, predicate.index).trim() : ''
    return (
      projectBodyStatementBoundaryPattern.test(clause) ||
      (Boolean(subject) &&
        (/^(?:it|they)$/.test(subject) ||
          projectOwnedLicenseSubjectSuffixPattern.test(subject) ||
          isScopedAwayLicenseHeaderContext(subject) ||
          isThirdPartyOwnedHeaderContext(subject))) ||
      hasRestrictionSubjectBoundary(clause.split(' '), 0) ||
      immediateRestrictionConditionPattern.test(clause)
    )
  })
  return boundary < 0 ? words : words.slice(0, boundary)
}

function hasSupersedingLicenseGrantAlias(
  words: string[],
  licenseAliasWords: string[][],
): boolean {
  const pending = new Set([
    ['either', 'both'].includes(words[0])
      ? licenseOperandStartIndex(words, 1)
      : 0,
  ])
  for (const start of pending) {
    if (hasCleanHeaderAlias(words.slice(start), licenseAliasWords)) return true
    for (const alias of aliasWordsByFirstWord(licenseAliasWords).get(
      words[start],
    ) || []) {
      const end = start + alias.length
      if (
        matchesWordsAt(words, start, alias) &&
        ['and', 'or'].includes(words[end])
      )
        pending.add(licenseOperandStartIndex(words, end + 1))
    }
  }
  return false
}

function aliasWordsByFirstWord(
  licenseAliasWords: string[][],
): Map<string, string[][]> {
  const cached = aliasWordsByFirstWordCache.get(licenseAliasWords)
  if (cached) return cached

  const byFirstWord = new Map<string, string[][]>()
  for (const words of licenseAliasWords) {
    const firstWord = words[0]
    if (!firstWord) continue
    const matches = byFirstWord.get(firstWord) || []
    matches.push(words)
    byFirstWord.set(firstWord, matches)
  }
  aliasWordsByFirstWordCache.set(licenseAliasWords, byFirstWord)
  return byFirstWord
}

function hasLicenseLabelDeclarationLine(input: string): boolean {
  return input
    .split(/\r\n?|\n/)
    .some((line) =>
      normalizedLicenseLabelDeclarationPattern.test(normalizeHeaderLoose(line)),
    )
}

function hasRestrictiveLicenseLabelValueDeclaration(
  input: string,
  licenses: LicenseEntry[],
): boolean {
  const lines = input.split(/\r\n?|\n/)
  const inputLooseLines = lines.map(normalizeHeaderLoose)
  if (
    !inputLooseLines.some(
      (line) =>
        normalizedStandaloneLicenseLabelPattern.test(line) ||
        normalizedInlineLicenseLabelPattern.test(line),
    )
  )
    return false
  const analysis = licenseLabelAnalysisLines(
    lines.join('\n'),
    inputLooseLines,
    licenses,
    lines,
  )
  const looseLines = inputLooseLines.flatMap((line, index) => {
    const parts = analysis?.parts[index]
    // Exclude complete bodies without changing unrelated label boundaries.
    return parts?.includes(canonicalBodyContextBoundary) ? parts : [line]
  })
  const hasScopedAwaySuffixFromIndex =
    scopedAwayLicenseLabelSuffixLookup(looseLines)
  const prefixLines: string[] = []
  const stickyContextLines: string[] = []
  for (let index = 0; index < looseLines.length; index += 1) {
    const looseLine = looseLines[index] || ''
    if (!looseLine) {
      if (hasCurrentLicenseLabelSectionContext(prefixLines)) {
        stickyContextLines.length = 0
      } else {
        for (const prefixLine of prefixLines) {
          if (isStickyLicenseLabelContextLine(prefixLine)) {
            stickyContextLines.push(prefixLine)
          }
        }
      }
      prefixLines.length = 0
      continue
    }

    let labelLine = looseLine
    let labelValueIndex = index
    const standaloneLabelMatch =
      normalizedStandaloneLicenseLabelPattern.exec(looseLine)
    if (standaloneLabelMatch) {
      const nextValueIndex = nextNonEmptyLooseLineIndex(looseLines, index)
      const nextValueLine =
        nextValueIndex > index ? looseLines[nextValueIndex] || '' : ''
      if (
        nextValueIndex > index &&
        hasRestrictiveLicenseLabelValue(nextValueLine)
      ) {
        labelLine = looseLine + ' ' + nextValueLine
        labelValueIndex = nextValueIndex
      }
    }

    const labelMatch = normalizedInlineLicenseLabelPattern.exec(labelLine)
    if (labelMatch) {
      const context = licenseLabelContextLinesForMatch(
        stickyContextLines,
        prefixLines,
      ).join('\n')
      const hasInactiveContext =
        !hasCurrentLicenseLabelPrefix(labelMatch[0]) &&
        hasInactiveRestrictiveLicenseLabelValueContext(context)
      const hasRestrictiveValue = hasRestrictiveLicenseLabelConflictValue(
        wordsAfterHeaderMatch(labelLine, labelMatch[0].length).join(' '),
      )
      const hasCurrentContext =
        hasCurrentLicenseLabelPrefix(labelMatch[0]) ||
        hasCurrentLicenseLabelSectionContext(licenseLabelContextLines(context))
      if (
        hasRestrictiveValue &&
        !hasInactiveContext &&
        (hasCurrentContext ||
          !hasScopedAwaySuffixFromIndex[labelValueIndex + 1])
      )
        return true
      if (!hasInactiveContext) prefixLines.length = 0
      index = labelValueIndex
      continue
    }

    prefixLines.push(looseLine)
  }
  return false
}

function hasInactiveRestrictiveLicenseLabelValueContext(
  context: string,
): boolean {
  return (
    hasHistoricalLicenseLabelContext(context) ||
    hasThirdPartyLicenseLabelContext(context) ||
    hasScopedAwayLicenseLabelContext(context)
  )
}

function hasRestrictiveLicenseLabelValue(value: string): boolean {
  const valueWords = aliasWords(value)
  return (
    hasRestrictiveLicenseLabelConflictValue(value) ||
    hasProjectRestrictiveBodySegment(value, true) ||
    hasRestrictiveLicenseTail(valueWords, 0)
  )
}

const restrictiveLicenseLabelConflictValueExpression =
  'proprietary|closed source|source available only|source code available only|confidential|private|all rights reserved|unlicensed|no license|no open source license|not open source|not licensed|non commercial|noncommercial|personal use only|internal use only|private use only|commercial use prohibited|redistribution prohibited|distribution prohibited'
const restrictiveLicenseLabelConflictValuePattern = new RegExp(
  `^(?:${restrictiveLicenseLabelConflictValueExpression})$`,
)

function hasRestrictiveLicenseLabelConflictValue(value: string): boolean {
  const looseValue = normalizeHeaderLoose(value)
  if (/^(?:description|details?|information|notes?)$/.test(looseValue)) {
    return false
  }
  return (
    restrictiveLicenseLabelConflictValuePattern.test(looseValue) ||
    hasProjectScopedRestrictiveLicenseOnlySegment(value) ||
    hasStandaloneRestrictiveLicenseOnlySegment(value, false) ||
    hasRestrictiveLicenseLabelLine(value)
  )
}

function bodyWithoutInactiveRestrictiveLicenseLabelValueDeclarations(
  input: string,
): string {
  const bodyLines: string[] = []
  const lines = input.split(/\r\n?|\n/)
  const looseLines = lines.map(normalizeHeaderLoose)
  const hasScopedAwaySuffixFromIndex =
    scopedAwayLicenseLabelSuffixLookup(looseLines)
  const prefixLines: string[] = []
  const stickyContextLines: string[] = []
  let skipScopedAwayLabelSuffix = false

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const looseLine = looseLines[index] || ''
    if (!looseLine) {
      if (hasCurrentLicenseLabelSectionContext(prefixLines)) {
        stickyContextLines.length = 0
      } else {
        for (const prefixLine of prefixLines) {
          if (isStickyLicenseLabelContextLine(prefixLine)) {
            stickyContextLines.push(prefixLine)
          }
        }
      }
      prefixLines.length = 0
      bodyLines.push(line)
      continue
    }
    if (skipScopedAwayLabelSuffix) {
      if (scopedAwayLicenseLabelSuffixPattern.test(looseLine)) continue
      skipScopedAwayLabelSuffix = false
    }

    let labelLine = looseLine
    let labelValueIndex = index
    const standaloneLabelMatch =
      normalizedStandaloneLicenseLabelPattern.exec(looseLine)
    if (standaloneLabelMatch) {
      const nextValueIndex = nextNonEmptyLooseLineIndex(looseLines, index)
      const nextValueLine =
        nextValueIndex > index ? looseLines[nextValueIndex] || '' : ''
      if (
        nextValueIndex > index &&
        hasRestrictiveLicenseLabelValue(nextValueLine)
      ) {
        labelLine = looseLine + ' ' + nextValueLine
        labelValueIndex = nextValueIndex
      }
    }

    const labelMatch = normalizedInlineLicenseLabelPattern.exec(labelLine)
    if (labelMatch) {
      const context = licenseLabelContextLinesForMatch(
        stickyContextLines,
        prefixLines,
      ).join('\n')
      const hasInactiveContext =
        !hasCurrentLicenseLabelPrefix(labelMatch[0]) &&
        hasInactiveRestrictiveLicenseLabelValueContext(context)
      const hasRestrictiveValue = hasRestrictiveLicenseLabelValue(
        wordsAfterHeaderMatch(labelLine, labelMatch[0].length).join(' '),
      )
      const hasCurrentContext =
        hasCurrentLicenseLabelPrefix(labelMatch[0]) ||
        hasCurrentLicenseLabelSectionContext(licenseLabelContextLines(context))
      const hasScopedAwaySuffix =
        hasRestrictiveValue &&
        !hasInactiveContext &&
        !hasCurrentContext &&
        hasScopedAwaySuffixFromIndex[labelValueIndex + 1]
      if (hasRestrictiveValue && (hasInactiveContext || hasScopedAwaySuffix)) {
        if (!hasInactiveContext) prefixLines.length = 0
        skipScopedAwayLabelSuffix = hasScopedAwaySuffix
        index = labelValueIndex
        continue
      }
      if (!hasInactiveContext) prefixLines.length = 0
      bodyLines.push(line)
      if (labelValueIndex !== index) {
        bodyLines.push(lines[labelValueIndex])
        index = labelValueIndex
      }
      continue
    }

    bodyLines.push(line)
    prefixLines.push(looseLine)
  }

  return bodyLines.join('\n').trim()
}

function nextNonEmptyLineIndex(lines: string[], index: number): number {
  for (
    let candidateIndex = index + 1;
    candidateIndex < lines.length;
    candidateIndex += 1
  ) {
    if (normalizeHeaderLoose(lines[candidateIndex])) return candidateIndex
  }
  return -1
}

function nextNonEmptyLooseLineIndex(
  looseLines: string[],
  index: number,
): number {
  for (
    let candidateIndex = index + 1;
    candidateIndex < looseLines.length;
    candidateIndex += 1
  ) {
    if (looseLines[candidateIndex]) return candidateIndex
  }
  return -1
}

function scopedAwayLicenseLabelSuffixLookup(looseLines: string[]): boolean[] {
  const lookup = new Array<boolean>(looseLines.length + 1)
  lookup[looseLines.length] = false
  for (let index = looseLines.length - 1; index >= 0; index -= 1) {
    lookup[index] =
      lookup[index + 1] ||
      scopedAwayLicenseLabelSuffixPattern.test(looseLines[index] || '')
  }
  return lookup
}

function standaloneLicenseLabelSpdxDetection(
  input: string,
  knownIds: Set<string>,
  aliases: HeaderAlias[],
): LicenseLabelSpdxDetection | undefined {
  const rawLines = input.split(/\r\n?|\n/)
  const lines = stripCommentShellPreservingLineCount(rawLines)
  const labelWithValue =
    /^(?:(?:project|source|package)[-\s]+)?licen[cs]e(?:[-\s]+identifier)?(?::|\s+)\s*(.+)$/i
  const standaloneLabel =
    /^(?:(?:project|source|package)[-\s]+)?licen[cs]e(?:[-\s]+identifier)?\s*:?\s*$/i
  const licenseAliasWords = aliases.map((alias) => alias.words)
  const knownIdsByLowercase = canonicalKnownIdByLowercaseFor(knownIds)
  const prefixLines: string[] = []
  const stickyContextLines: string[] = []
  const isCandidateLabelBoundary = (
    candidateValue: string,
    isCommentGapLine: boolean,
  ): boolean => {
    if (standaloneLabel.test(candidateValue)) return true

    const candidateLabelMatch = labelWithValue.exec(candidateValue)
    const candidateLabelValue = candidateLabelMatch?.[1]?.trim()
    if (!candidateLabelValue) return false
    if (!isCommentGapLine) return true

    const candidateLabelDetection = hasPotentialSpdxExpressionValue(
      candidateLabelValue,
      knownIdsByLowercase,
    )
      ? detectSpdxIdentifier(
          'SPDX-License-Identifier: ' + candidateLabelValue,
          knownIds,
        )
      : undefined
    return Boolean(
      (candidateLabelDetection &&
        isStandaloneLicenseLabelSpdxDetection(candidateLabelDetection)) ||
      supportedPunctuatedSpdxIdListIds(candidateLabelValue, knownIds) ||
      hasKnownHeaderAlias(candidateLabelValue, aliases, licenseAliasWords),
    )
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const trimmedLine = line.trim()
    const looseLine = normalizeHeaderLoose(line)
    if (!trimmedLine) {
      if (hasCurrentLicenseLabelSectionContext(prefixLines)) {
        stickyContextLines.length = 0
      } else {
        for (const prefixLine of prefixLines) {
          if (
            isStickyLicenseLabelContextLine(prefixLine) ||
            /\b(?:third party|third-party|dependenc(?:y|ies))\b/.test(
              prefixLine,
            )
          )
            stickyContextLines.push(prefixLine)
        }
      }
      prefixLines.length = 0
      continue
    }

    const isStandaloneLabel = standaloneLabel.test(trimmedLine)
    const inlineMatch = isStandaloneLabel
      ? undefined
      : labelWithValue.exec(trimmedLine)
    let value = inlineMatch?.[1]
    let bodyStartIndex = index + 1
    const gapContextLines: string[] = []
    if (!value && isStandaloneLabel) {
      let inBlockCommentGap = false
      for (
        let candidateIndex = index + 1;
        candidateIndex < lines.length;
        candidateIndex += 1
      ) {
        const rawCandidateLine = rawLines[candidateIndex] || ''
        if (inBlockCommentGap) {
          const nestedCandidateValue = lines[candidateIndex]?.trim()
          if (
            nestedCandidateValue &&
            isCandidateLabelBoundary(nestedCandidateValue, true)
          ) {
            break
          }
          const closeTail = blockCommentTailAfterClose(rawCandidateLine)
          if (closeTail !== undefined) {
            inBlockCommentGap = false
            if (!closeTail) continue
            const closeTailDetection = detectSpdxIdentifier(
              'SPDX-License-Identifier: ' + closeTail,
              knownIds,
            )
            if (
              closeTailDetection &&
              isStandaloneLicenseLabelSpdxDetection(closeTailDetection)
            ) {
              value = closeTail
              bodyStartIndex = candidateIndex + 1
              break
            }
            if (supportedPunctuatedSpdxIdListIds(closeTail, knownIds)) {
              value = closeTail
              bodyStartIndex = candidateIndex + 1
              break
            }
            const looseCloseTail = normalizeHeaderLoose(closeTail)
            if (looseCloseTail) gapContextLines.push(looseCloseTail)
            break
          }
          const looseGapLine = normalizeHeaderLoose(lines[candidateIndex] || '')
          if (looseGapLine) gapContextLines.push(looseGapLine)
          continue
        }
        const candidateValue = lines[candidateIndex]?.trim()
        if (!candidateValue) {
          if (blockCommentOpenShellPattern.test(rawCandidateLine)) {
            inBlockCommentGap =
              !blockCommentCloseShellPattern.test(rawCandidateLine)
          }
          continue
        }
        const isCommentGapLine =
          lineCommentShellPattern.test(rawCandidateLine) ||
          blockCommentOpenShellPattern.test(rawCandidateLine)
        if (isCandidateLabelBoundary(candidateValue, isCommentGapLine)) {
          break
        }
        const candidateDetection = hasPotentialSpdxExpressionValue(
          candidateValue,
          knownIdsByLowercase,
        )
          ? detectSpdxIdentifier(
              'SPDX-License-Identifier: ' + candidateValue,
              knownIds,
            )
          : undefined
        if (
          candidateDetection &&
          isStandaloneLicenseLabelSpdxDetection(candidateDetection)
        ) {
          value = candidateValue
          bodyStartIndex = candidateIndex + 1
          break
        }
        if (supportedPunctuatedSpdxIdListIds(candidateValue, knownIds)) {
          value = candidateValue
          bodyStartIndex = candidateIndex + 1
          break
        }
        const looseCandidateValue = normalizeHeaderLoose(candidateValue)
        if (lineCommentShellPattern.test(rawCandidateLine)) {
          if (looseCandidateValue) gapContextLines.push(looseCandidateValue)
          continue
        }
        if (blockCommentOpenShellPattern.test(rawCandidateLine)) {
          inBlockCommentGap =
            !blockCommentCloseShellPattern.test(rawCandidateLine)
          if (looseCandidateValue) gapContextLines.push(looseCandidateValue)
          continue
        }
        break
      }
    }
    if (!value) {
      prefixLines.push(looseLine)
      continue
    }
    if (hasKnownHeaderAlias(value, aliases, licenseAliasWords)) {
      prefixLines.push(looseLine)
      continue
    }
    if (
      inlineMatch &&
      (lineCommentShellPattern.test(rawLines[index] || '') ||
        blockCommentOpenShellPattern.test(rawLines[index] || '')) &&
      !hasPotentialSpdxExpressionValue(value, knownIdsByLowercase)
    ) {
      prefixLines.push(looseLine)
      continue
    }
    const context = licenseLabelContextLinesForMatch(
      stickyContextLines,
      prefixLines,
    ).join('\n')
    if (
      hasHistoricalLicenseLabelContext(context) ||
      hasThirdPartyLicenseLabelContext(context) ||
      /\b(?:third party|third-party|dependenc(?:y|ies))\b/.test(context) ||
      licenseLabelContextLines(context).some((contextLine) =>
        hasThirdPartyLicenseLabelLineContext(contextLine.trim()),
      ) ||
      hasScopedAwayLicenseLabelContext(context) ||
      hasRestrictiveLicenseLabelSuffix(context)
    ) {
      prefixLines.push(looseLine)
      continue
    }

    const malformedDeclaredIds = supportedPunctuatedSpdxIdListIds(
      value,
      knownIds,
    )
    if (malformedDeclaredIds) {
      const suffix = [
        ...gapContextLines,
        ...licenseLabelSuffixLines(lines.slice(bodyStartIndex)),
      ].join('\n')
      if (
        hasDisqualifiedLicenseLabelSpdxIdsSuffix(
          suffix,
          malformedDeclaredIds,
          aliases,
        )
      ) {
        prefixLines.push(looseLine)
        continue
      }
      return {
        malformedDeclaredIds,
        body: lines.slice(bodyStartIndex).join('\n').trim(),
      }
    }

    const detection = detectSpdxIdentifier(
      'SPDX-License-Identifier: ' + value,
      knownIds,
    )
    if (!detection || !isStandaloneLicenseLabelSpdxDetection(detection)) {
      prefixLines.push(looseLine)
      continue
    }
    const suffix = [
      ...gapContextLines,
      ...licenseLabelSuffixLines(lines.slice(bodyStartIndex)),
    ].join('\n')
    if (hasDisqualifiedLicenseLabelSpdxSuffix(suffix, detection, aliases)) {
      prefixLines.push(looseLine)
      continue
    }
    return {
      detection,
      body: lines.slice(bodyStartIndex).join('\n').trim(),
    }
  }
  return undefined
}

function isStandaloneLicenseLabelSpdxDetection(
  detection: SpdxDetection,
): boolean {
  return (
    detection.hasCompoundExpression ||
    detection.hasWithException ||
    detection.unsupportedIds.some((id) => officialSpdxLicenseIds.has(id))
  )
}

function stripCommentShellPreservingLineCount(lines: string[]): string[] {
  let inBlockComment = false

  return lines.map((line) => {
    if (inBlockComment) {
      const closeIndex = line.indexOf('*/')
      const commentBody =
        closeIndex === -1 ? line : line.slice(0, closeIndex).trimEnd()
      if (closeIndex !== -1) inBlockComment = false
      return commentBody.replace(lineCommentShellPattern, '')
    }

    if (/^\s*#!.*$/.test(line)) return ''

    const blockCommentOpen = blockCommentOpenShellPattern.exec(line)
    if (blockCommentOpen) {
      const closeIndex = line.indexOf('*/', blockCommentOpen[0].length)
      if (closeIndex !== -1) {
        const body = line.slice(blockCommentOpen[0].length, closeIndex).trim()
        const tail = line.slice(closeIndex + 2).trim()
        return tail || body
      }
      inBlockComment = true
      return line.slice(blockCommentOpen[0].length)
    }

    return line.replace(lineCommentShellPattern, '')
  })
}

function blockCommentTailAfterClose(line: string): string | undefined {
  const match = blockCommentCloseTailPattern.exec(line)
  if (!match) return undefined
  return line.slice(match.index + match[0].length).trim()
}

function hasKnownHeaderAlias(
  value: string,
  aliases: HeaderAlias[],
  licenseAliasWords = aliases.map((alias) => alias.words),
): boolean {
  const valueWords = aliasWords(value)
  if (valueWords.length === 0) return false
  const aliasesForFirstWord = headerAliasesByFirstWord(aliases).get(
    valueWords[0] || '',
  )
  return Boolean(
    aliasesForFirstWord?.some((alias) =>
      matchesHeaderAlias(
        valueWords,
        alias.words,
        licenseAliasWords,
        alias.sameLicenseWords,
      ),
    ),
  )
}

function hasPotentialSpdxExpressionValue(
  value: string,
  knownIdsByLowercase: Map<string, string>,
): boolean {
  for (const match of value.matchAll(/[A-Za-z0-9.+:-]+/g)) {
    const token = match[0]
    const lowercaseToken = token.toLowerCase()
    if (
      lowercaseToken === 'and' ||
      lowercaseToken === 'or' ||
      lowercaseToken === 'with' ||
      /[-.+:]/.test(token) ||
      knownIdsByLowercase.has(lowercaseToken) ||
      lowercaseOfficialSpdxLicenseIds.has(lowercaseToken) ||
      lowercaseLegacyIds.has(lowercaseToken)
    ) {
      return true
    }
  }
  return false
}

function hasDisqualifiedLicenseLabelSpdxSuffix(
  suffix: string,
  detection: SpdxDetection,
  aliases: HeaderAlias[],
): boolean {
  return hasDisqualifiedLicenseLabelSpdxIdsSuffix(
    suffix,
    new Set(detection.ids),
    aliases,
  )
}

function hasDisqualifiedLicenseLabelSpdxIdsSuffix(
  suffix: string,
  licenseIds: Set<string>,
  aliases: HeaderAlias[],
): boolean {
  if (
    hasScopedAwayLicenseLabelSuffix(suffix) ||
    hasRestrictiveLicenseLabelSuffix(suffix) ||
    hasNegatedProjectLicenseLabelSuffix(suffix)
  ) {
    return true
  }

  const licenseAliasWords = aliases.map((alias) => alias.words)
  let negationSegments: string[] | undefined
  return aliases
    .filter((alias) => licenseIds.has(alias.licenseId))
    .some((alias) =>
      [alias.words, ...(alias.sameLicenseWords || [])].some((words) =>
        hasNegatedLicenseLabelSuffix(
          suffix,
          words,
          licenseAliasWords,
          (negationSegments ??= projectNegationContextSegments(suffix)),
        ),
      ),
    )
}

function unsupportedSpdxExpressionResponse(expression: string): MatchResponse {
  return {
    inputType: 'spdx-expression',
    spdxExpression: expression,
    results: [],
    message:
      'Unknown: compound SPDX expressions, WITH exceptions, and unknown SPDX IDs need a future parser.',
  }
}

function projectBodyForLicenseLabelSpdxExpression(
  body: string,
  licenses: LicenseEntry[],
): string {
  const thirdPartySplit = splitBeforeThirdPartyFullLicenseBody(body, licenses)
  const projectBody = thirdPartySplit?.projectBody.trim()
  if (projectBody) return projectBody
  return hasLeadingThirdPartyLicenseLabelBodyContext(body) ? '' : body
}

function hasCurrentLicenseLabelPrefix(labelPrefix: string): boolean {
  return normalizedPrefixedInlineLicenseLabelPattern.test(labelPrefix)
}

const canonicalBodyContextBoundary = 'canonical body boundary'

function licenseLabelAnalysisLines(
  input: string,
  looseLines: string[],
  licenses: LicenseEntry[],
  rawLines: string[],
):
  | { lines: string[]; rawLines: string[]; starts: number[]; parts: string[][] }
  | undefined {
  const ranges = bodyTextSegmentRanges(input)
  const canonicalMatches = canonicalLicenseSegmentMatches(
    ranges.map((range) => range.text),
    licenses,
    { completeOnly: true },
  )
  const starts = lineStartIndexes(input)
  const rangesByLine: Array<Array<{ text: string; canonical: boolean }>> =
    looseLines.map(() => [])
  let lineIndex = 0
  for (const [index, range] of ranges.entries()) {
    while (
      lineIndex + 1 < starts.length &&
      starts[lineIndex + 1] <= range.start
    ) {
      lineIndex += 1
    }
    const canonical = canonicalMatches[index]
    const parts = canonical
      ? [range.text]
      : licenseRestrictionScopeSegments([range.text])
    for (const text of parts) {
      rangesByLine[lineIndex].push({ text, canonical })
    }
  }
  if (
    !canonicalMatches.some(Boolean) &&
    !rangesByLine.some((lineRanges) => lineRanges.length > 1)
  )
    return undefined

  const parts = rangesByLine.map((lineRanges, index) => {
    const fallback = { text: looseLines[index], raw: rawLines[index] }
    if (lineRanges.length === 0) return [fallback]
    const contextParts: Array<{ text: string; raw: string }> = []
    for (const range of lineRanges) {
      if (!range.canonical) {
        // Keep each sentence's subject and negation target in the same context.
        const text = normalizeHeaderLoose(range.text)
        if (text) contextParts.push({ text, raw: range.text })
        continue
      }
      if (contextParts.at(-1)?.text !== canonicalBodyContextBoundary) {
        // Keep an opaque line so removing a body cannot join copyright notices.
        contextParts.push({
          text: canonicalBodyContextBoundary,
          raw: canonicalBodyContextBoundary,
        })
      }
    }
    return contextParts.length > 0 ? contextParts : [fallback]
  })
  const analysisLines: string[] = []
  const analysisRawLines: string[] = []
  const analysisParts: string[][] = []
  const analysisStarts: number[] = []
  for (const lineParts of parts) {
    analysisStarts.push(analysisLines.length)
    const texts = lineParts.map((part) => part.text)
    analysisParts.push(texts)
    analysisLines.push(...texts)
    analysisRawLines.push(...lineParts.map((part) => part.raw))
  }
  analysisStarts.push(analysisLines.length)
  return {
    lines: analysisLines,
    rawLines: analysisRawLines,
    starts: analysisStarts,
    parts: analysisParts,
  }
}

function licenseLabelNegationTargets(
  labelWords: string[],
  licenseIds: string[] | undefined,
  aliases: HeaderAlias[] | undefined,
  targetsById = new Map<string, string[][]>(),
): string[][] {
  if (!aliases || licenseIds?.length !== 1) return [labelWords]
  const licenseId = licenseIds[0]
  let sameLicenseWords = targetsById.get(licenseId)
  if (!sameLicenseWords) {
    const gnu = parseGnuLicenseId(licenseId)
    sameLicenseWords = aliases
      .filter((alias) => {
        if (
          alias.licenseId !== licenseId &&
          (!gnu || alias.licenseId !== gnuCounterparts.get(licenseId))
        )
          return false
        if (!gnu) return !alias.legacyAlias
        if (alias.legacyAlias)
          return alias.legacyAlias.candidates.includes(licenseId)
        const notice = { ...gnu, wording: alias.words.join(' ') }
        const grantKind = alias.words.includes('plus')
          ? 'or-later'
          : explicitGnuGrantKind({
              notice,
              inputOrLater: hasOrLaterWording(notice),
            })
        return grantKind === undefined || licenseId.endsWith('-' + grantKind)
      })
      .map((alias) => alias.words)
    targetsById.set(licenseId, sameLicenseWords)
  }
  return [
    labelWords,
    ...sameLicenseWords.filter(
      (words) => !sameLicenseLabelWords(words, labelWords),
    ),
  ]
}

interface LicenseLabelSuffixChecks {
  scopedAway: boolean
  restrictive: boolean
  negated: boolean
  negatedProject: boolean
}

function licenseLabelLineMatch(
  input: string,
  licenseAliasWords: string[][],
  aliases?: HeaderAlias[],
  options: {
    detectConflicts?: boolean
    ignoreDisqualification?: boolean
    licenses?: LicenseEntry[]
  } = {},
):
  | {
      context: string
      contextNegated: boolean
      conflicting?: boolean
      current: boolean
      disqualified?: boolean
      licenseIds?: string[]
      suffix: string
      suffixChecks: LicenseLabelSuffixChecks
      words: string[]
    }
  | undefined {
  const inputLines = licenseRestrictionLabelLines(
    withoutQuotedRightsRestrictions(input),
  )
  const inputLooseLines = inputLines.map(normalizeHeaderLoose)
  const canAnalyzeCanonicalBodies =
    options.licenses &&
    inputLooseLines.some((line) =>
      normalizedLicenseLabelDeclarationPattern.test(line),
    )
  // Mask complete bodies before splitting their surrounding restriction clauses.
  const lines = canAnalyzeCanonicalBodies
    ? inputLines
    : licenseRestrictionScopeSegments(inputLines)
  const looseLines =
    lines === inputLines ? inputLooseLines : lines.map(normalizeHeaderLoose)
  const analysis =
    options.licenses && canAnalyzeCanonicalBodies
      ? licenseLabelAnalysisLines(
          lines.join('\n'),
          looseLines,
          options.licenses,
          lines,
        )
      : undefined
  const aliasesByFirstWord = aliases
    ? headerAliasesByFirstWord(aliases)
    : undefined
  let suffixLookup:
    | ReturnType<typeof createLicenseLabelSuffixLookup>
    | undefined
  const getSuffixLookup = () =>
    (suffixLookup ??= createLicenseLabelSuffixLookup(
      analysis?.lines || looseLines,
      licenseAliasWords,
      analysis?.rawLines || lines,
    ))
  const negationTargetsById = new Map<string, string[][]>()
  const getNegationTargets = (words: string[], ids: string[] | undefined) =>
    licenseLabelNegationTargets(words, ids, aliases, negationTargetsById)
  const getSuffixChecks = (
    suffix: LicenseLabelSuffix | undefined,
    words: string[],
    ids: string[] | undefined,
  ): LicenseLabelSuffixChecks => ({
    scopedAway: Boolean(suffix?.scopedAway),
    restrictive: Boolean(suffix?.restrictive),
    negated:
      Boolean(suffix?.negation) &&
      getNegationTargets(words, ids).some((target) =>
        getSuffixLookup().hasNegatedLicense(suffix, target),
      ),
    negatedProject: Boolean(suffix?.negation?.projectNegation[0]),
  })
  const negatedLabelIds = new Set<string>()
  const prefixLines: string[] = []
  const stickyContextLines: string[] = []
  let candidate:
    | {
        context: string
        contextNegated: boolean
        current: boolean
        disqualified?: boolean
        licenseIds?: string[]
        suffix: LicenseLabelSuffix | undefined
        suffixStart: number
        words: string[]
      }
    | undefined

  for (let index = 0; index < lines.length; index += 1) {
    const looseLine = looseLines[index]
    if (!looseLine) {
      if (hasCurrentLicenseLabelSectionContext(prefixLines)) {
        stickyContextLines.length = 0
      } else {
        for (const prefixLine of prefixLines) {
          if (isStickyLicenseLabelContextLine(prefixLine))
            stickyContextLines.push(prefixLine)
        }
      }
      prefixLines.length = 0
      continue
    }
    if (
      analysis?.parts[index].every(
        (part) => part === canonicalBodyContextBoundary,
      )
    ) {
      prefixLines.push(canonicalBodyContextBoundary)
      continue
    }

    let labelLine = looseLine
    let labelValueIndex = index
    const standaloneLabelMatch =
      normalizedStandaloneLicenseLabelPattern.exec(looseLine)
    if (standaloneLabelMatch) {
      const nextValueIndex = nextNonEmptyLooseLineIndex(looseLines, index)
      if (nextValueIndex > index) {
        labelLine = looseLine + ' ' + looseLines[nextValueIndex]
        labelValueIndex = nextValueIndex
      }
    }
    const labelMatch = normalizedInlineLicenseLabelPattern.exec(labelLine)
    if (labelMatch) {
      const hasCurrentLabel = hasCurrentLicenseLabelPrefix(labelMatch[0])
      const labelWords = wordsAfterHeaderMatch(labelLine, labelMatch[0].length)
      const candidateAliases = aliasesByFirstWord?.get(labelWords[0] || '')
      const labelLicenseIds = aliases
        ? licenseIdsForHeaderWords(
            labelWords,
            candidateAliases || [],
            licenseAliasWords,
          )
        : undefined
      const hasLabelAlias =
        (labelLicenseIds && labelLicenseIds.length > 0) ||
        (candidateAliases
          ? candidateAliases.some((alias) =>
              matchesWordsAt(labelWords, 0, alias.words),
            )
          : !aliases && hasPotentialHeaderAlias(labelWords, licenseAliasWords))
      if (!hasLabelAlias) {
        if (labelValueIndex !== index) {
          prefixLines.push(...(analysis?.parts[index] || [looseLine]))
        } else prefixLines.length = 0
        continue
      }
      const contextLines = licenseLabelContextLinesForMatch(
        stickyContextLines,
        prefixLines,
      )
      const context = contextLines.join('\n')
      const suffix =
        getSuffixLookup().roots[
          analysis?.starts[labelValueIndex + 1] ?? labelValueIndex + 1
        ]
      const hasDisqualifiedLabelMatch = isDisqualifiedLicenseLabelMatch(
        hasCurrentLabel ? '' : context,
        suffix,
      )
      const contextHasNegation = /\b(?:neither|no|nor|not)\b/.test(context)
      const contextNegated =
        (labelLicenseIds?.length === 1 &&
          negatedLabelIds.has(labelLicenseIds[0])) ||
        (contextHasNegation &&
          (getNegationTargets(labelWords, labelLicenseIds).some((target) =>
            hasNegatedLicenseLabelSuffix(context, target, licenseAliasWords),
          ) ||
            hasNegatedProjectLicenseLabelSuffix(context)))
      if (
        contextNegated &&
        labelLicenseIds?.length === 1 &&
        (!hasDisqualifiedLabelMatch ||
          (hasStrongProjectNegationSubject(context) &&
            !hasHistoricalLicenseLabelContext(context) &&
            !hasScopedAwayLicenseLabelContext(context)))
      ) {
        // Equivalent later declarations do not undo a project-level denial.
        negatedLabelIds.add(labelLicenseIds[0])
      }
      const hasLabelContradiction =
        !options.ignoreDisqualification &&
        (contextNegated ||
          getSuffixChecks(suffix, labelWords, labelLicenseIds).negated ||
          suffix?.negation?.projectNegation[0])
      if (
        hasLabelAlias &&
        (options.ignoreDisqualification ||
          (!hasDisqualifiedLabelMatch && !hasLabelContradiction))
      ) {
        if (
          candidate &&
          options.ignoreDisqualification &&
          hasDisqualifiedLabelMatch
        ) {
          prefixLines.length = 0
          index = labelValueIndex
          continue
        }
        if (candidate) {
          if (
            options.ignoreDisqualification &&
            candidate.disqualified &&
            !hasDisqualifiedLabelMatch
          ) {
            candidate = {
              context,
              contextNegated,
              current: hasCurrentLabel,
              licenseIds: labelLicenseIds,
              suffix,
              suffixStart: labelValueIndex + 1,
              words: labelWords,
            }
            prefixLines.length = 0
            index = labelValueIndex
            continue
          }
          if (candidate.licenseIds && labelLicenseIds) {
            const sharedLicenseIds = candidate.licenseIds.filter((licenseId) =>
              labelLicenseIds.includes(licenseId),
            )
            if (sharedLicenseIds.length === 0) {
              if (!options.detectConflicts) return undefined
              const suffixText = licenseLabelSuffixText(suffix)
              return {
                ...candidate,
                conflicting: true,
                current: candidate.current || hasCurrentLabel,
                suffix: analysis
                  ? licenseLabelSuffixLines(
                      lines.slice(labelValueIndex + 1),
                    ).join('\n')
                  : suffixText,
                suffixChecks: getSuffixChecks(
                  suffix,
                  candidate.words,
                  candidate.licenseIds,
                ),
              }
            }
            if (labelLicenseIds.length <= candidate.licenseIds.length) {
              candidate = {
                context,
                contextNegated,
                current: candidate.current || hasCurrentLabel,
                licenseIds: sharedLicenseIds,
                suffix,
                suffixStart: labelValueIndex + 1,
                words: labelWords,
              }
            } else {
              candidate = {
                ...candidate,
                current: candidate.current || hasCurrentLabel,
                licenseIds: sharedLicenseIds,
              }
            }
            prefixLines.length = 0
            index = labelValueIndex
            continue
          }
          if (!sameLicenseLabelWords(candidate.words, labelWords)) {
            return undefined
          }
        }
        candidate = {
          context,
          contextNegated,
          current: hasCurrentLabel,
          disqualified: hasDisqualifiedLabelMatch,
          licenseIds: labelLicenseIds,
          suffix,
          suffixStart: labelValueIndex + 1,
          words: labelWords,
        }
      }
      prefixLines.length = 0
      index = labelValueIndex
      continue
    }

    prefixLines.push(...(analysis?.parts[index] || [looseLine]))
  }

  if (!candidate) return undefined
  const suffix = licenseLabelSuffixText(candidate.suffix)
  return {
    ...candidate,
    suffix: analysis
      ? licenseLabelSuffixLines(lines.slice(candidate.suffixStart)).join('\n')
      : suffix,
    suffixChecks: getSuffixChecks(
      candidate.suffix,
      candidate.words,
      candidate.licenseIds,
    ),
  }
}

function hasCurrentLicenseLabelSectionContext(lines: string[]): boolean {
  return lines.some((line) =>
    /^(?:(?:this|the|our) )?(?:main |primary )?(?:project|codebase|software|package|repository|repo|library|program|application|tool|app|cli|source code|source|code|work)(?: (?:metadata|license|licensing|notice|notices|section|details|information))?$/.test(
      line,
    ),
  )
}

function licenseLabelContextLinesForMatch(
  stickyContextLines: string[],
  prefixLines: string[],
): string[] {
  if (!hasCurrentLicenseLabelSectionContext(prefixLines)) {
    return [...stickyContextLines, ...prefixLines]
  }
  return [
    ...stickyProjectLicenseLabelContextLinesForCurrentSection(
      stickyContextLines,
    ),
    ...prefixLines,
  ]
}

function stickyProjectLicenseLabelContextLinesForCurrentSection(
  stickyContextLines: string[],
): string[] {
  const contextLines: string[] = []
  let carriesScopedAwayContext = false
  for (const line of stickyContextLines) {
    if (isScopedAwayStickyLicenseLabelContextLine(line)) {
      carriesScopedAwayContext = true
      continue
    }
    if (
      hasLicenseSpecificProjectNegationLine(line) ||
      hasProjectOwnedRestrictiveLicenseLabelContext(line)
    ) {
      contextLines.push(line)
      carriesScopedAwayContext = false
      continue
    }
    if (!carriesScopedAwayContext && hasRestrictiveLicenseLabelSuffix(line)) {
      contextLines.push(line)
    }
  }
  return contextLines
}

function sameLicenseLabelWords(left: string[], right: string[]): boolean {
  return (
    left.length === right.length &&
    left.every((word, index) => word === right[index])
  )
}

function licenseIdsForHeaderWords(
  inputWords: string[],
  aliases: HeaderAlias[],
  licenseAliasWords: string[][],
): string[] {
  const licenseIds = new Set<string>()
  for (const alias of aliases) {
    if (
      matchesHeaderAlias(
        inputWords,
        alias.words,
        licenseAliasWords,
        alias.sameLicenseWords,
      )
    ) {
      licenseIds.add(alias.licenseId)
    }
  }
  return Array.from(licenseIds)
}

function explicitLicenseHeaderCueIds(
  input: string,
  licenses: LicenseEntry[],
): Set<string> {
  const aliases = getHeaderAliases(licenses)
  const licenseAliasWords = aliases.map((alias) => alias.words)
  const ids = new Set<string>()

  for (const line of input.split(/\r\n?|\n/)) {
    const loose = normalizeHeaderLoose(line)
    if (!loose) continue

    const labelMatch = normalizedInlineLicenseLabelPattern.exec(loose)
    if (labelMatch) {
      for (const id of licenseIdsForHeaderWords(
        wordsAfterHeaderMatch(loose, labelMatch[0].length),
        aliases,
        licenseAliasWords,
      )) {
        ids.add(id)
      }
    }

    const headerPattern = resetLicenseHeaderPattern(
      explicitLicenseHeaderCuePattern,
    )
    let match: RegExpExecArray | null
    while ((match = headerPattern.exec(loose))) {
      for (const id of licenseIdsForHeaderWords(
        wordsAfterHeaderMatch(loose, match.index + match[0].length),
        aliases,
        licenseAliasWords,
      )) {
        ids.add(id)
      }
    }
  }

  return ids
}

function licenseLabelContextLines(context: string): string[] {
  return context.split('\n').filter(Boolean)
}

function hasHistoricalLicenseLabelContext(context: string): boolean {
  return licenseLabelContextLines(context).some((line) =>
    /\b(?:previously|formerly|historically|originally|initially|once)\b|\b(?:previous|former|historical|old|original) licen[cs]e\b/.test(
      line,
    ),
  )
}

function licenseLabelSuffixLines(lines: string[]): string[] {
  const suffixLines: string[] = []
  let inThirdPartySection = false
  for (const line of lines) {
    const looseLine = normalizeHeaderLoose(line)
    if (!looseLine) continue
    if (isThirdPartyLicenseLabelSuffixBoundary(looseLine)) {
      inThirdPartySection = true
      continue
    }
    if (inThirdPartySection && isCurrentLicenseLabelSuffixBoundary(looseLine)) {
      inThirdPartySection = false
      suffixLines.push(looseLine)
      continue
    }
    if (
      inThirdPartySection &&
      hasRestrictiveLicenseLabelLine(looseLine) &&
      !hasProjectOwnedRestrictiveLicenseLabelLine(looseLine, line)
    )
      continue
    suffixLines.push(looseLine)
  }
  return suffixLines
}

interface LicenseLabelSuffixLine {
  index: number
  text: string
  normalized: string
  restrictive: boolean
  scopedAway: boolean
  thirdParty: boolean
  strongProjectNegation: boolean
  keepsThirdParty: boolean
  hasNegationWords: boolean
}

interface LicenseLabelNegationSuffix {
  index: number
  line: LicenseLabelSuffixLine
  next: LicenseLabelNegationSuffix | undefined
  projectNegation: [boolean, boolean]
}

interface LicenseLabelSuffix {
  line: LicenseLabelSuffixLine
  next: LicenseLabelSuffix | undefined
  scopedAway: boolean
  restrictive: boolean
  restRestrictive: boolean
  negation: LicenseLabelNegationSuffix | undefined
}

function licenseLabelSuffixText(
  suffix: LicenseLabelSuffix | undefined,
): string {
  const lines: string[] = []
  for (let node = suffix; node; node = node.next) lines.push(node.line.text)
  return lines.join('\n')
}

function createLicenseLabelSuffixLookup(
  looseLines: string[],
  licenseAliasWords: string[][],
  rawLines: string[] = looseLines,
) {
  const roots = new Array<LicenseLabelSuffix | undefined>(looseLines.length + 1)
  let negationCount = 0
  const lineCache = new Map<string, LicenseLabelSuffixLine>()
  const negationCache = new Map<
    string,
    {
      results: Uint8Array
      matchesByLine: Uint8Array
    }
  >()
  const lineAnalysis = (text: string): LicenseLabelSuffixLine => {
    const cached = lineCache.get(text)
    if (cached) return cached
    // Suffix filtering uses the first normalization; restriction checks use two.
    const normalized = normalizeHeaderLoose(text)
    const line = {
      index: lineCache.size,
      text,
      normalized,
      restrictive:
        (hasRestrictiveLicenseLabelLine(normalized) ||
          hasRestrictiveMixedPassiveModalUseSubject(text)) &&
        !isThirdPartyAllRightsReservedLabelLine(normalized) &&
        !isPermissiveCopyrightNoticeSegment(normalized),
      scopedAway: scopedAwayLicenseLabelSuffixPattern.test(text),
      thirdParty: hasThirdPartyBodyContextSegment(text),
      strongProjectNegation: hasStrongProjectNegationSubject(text),
      keepsThirdParty:
        isTransparentLicenseDocumentSegment(text) ||
        isStandaloneLicenseLabelSegment(text),
      hasNegationWords: /\b(?:neither|no|nor|not)\b/.test(normalized),
    }
    lineCache.set(text, line)
    return line
  }
  const prepend = (
    text: string,
    next: LicenseLabelSuffix | undefined,
  ): LicenseLabelSuffix => {
    const line = lineAnalysis(text)
    const restRestrictive = Boolean(
      next &&
      (next.restRestrictive ||
        (next.line.restrictive &&
          !isPermissiveAllRightsReservedNotice(
            [line.normalized, next.line.normalized],
            1,
          ))),
    )
    let negation = next?.negation
    // Other lines cannot change the negation scanner's third-party state.
    if (line.thirdParty || line.hasNegationWords) {
      const genericNegation = hasGenericNegatedProjectLicenseLabelLine(
        line.normalized,
      )
      const thirdPartyNegation =
        (line.strongProjectNegation && genericNegation) ||
        Boolean(negation?.projectNegation[1])
      negation = {
        index: negationCount++,
        line,
        next: negation,
        projectNegation: [
          line.thirdParty
            ? thirdPartyNegation
            : genericNegation || Boolean(negation?.projectNegation[0]),
          thirdPartyNegation,
        ],
      }
    }
    return {
      line,
      next,
      scopedAway: line.scopedAway || Boolean(next?.scopedAway),
      restrictive: line.restrictive || restRestrictive,
      restRestrictive,
      negation,
    }
  }

  // Share tails for both filtering states instead of rebuilding each suffix.
  let thirdPartySuffix: LicenseLabelSuffix | undefined
  for (let index = looseLines.length - 1; index >= 0; index -= 1) {
    const line = looseLines[index]
    const next = roots[index + 1]
    if (
      !line ||
      isGrantRestrictionQuestion(rawLines[index], line) ||
      (isRestrictionQuestion(rawLines[index]) &&
        (isStandalonePaymentCondition(line) || isExclusiveUsageCondition(line)))
    ) {
      roots[index] = next
    } else if (isThirdPartyLicenseLabelSuffixBoundary(line)) {
      roots[index] = thirdPartySuffix
    } else {
      roots[index] = prepend(line, next)
      if (isCurrentLicenseLabelSuffixBoundary(line)) {
        thirdPartySuffix = roots[index]
      } else if (
        !hasRestrictiveLicenseLabelLine(line) ||
        hasProjectOwnedRestrictiveLicenseLabelLine(line, rawLines[index])
      ) {
        thirdPartySuffix =
          next === thirdPartySuffix
            ? roots[index]
            : prepend(line, thirdPartySuffix)
      }
    }
  }

  // Bound retained summary buffers by bytes and by the number of targets.
  const maxCachedTargets = Math.min(
    64,
    Math.max(
      1,
      Math.floor(
        (8 * 1024 * 1024) / Math.max(1, negationCount + lineCache.size),
      ),
    ),
  )
  const readyMask = 4
  const hasNegatedLicense = (
    suffix: LicenseLabelSuffix | undefined,
    labelWords: string[],
  ): boolean => {
    if (!suffix?.negation) return false
    const key = labelWords.join(' ')
    let lookup = negationCache.get(key)
    if (lookup) {
      negationCache.delete(key)
    } else {
      if (negationCache.size >= maxCachedTargets) {
        const oldest = negationCache.keys().next().value
        if (oldest !== undefined) negationCache.delete(oldest)
      }
      lookup = {
        results: new Uint8Array(negationCount),
        matchesByLine: new Uint8Array(lineCache.size),
      }
    }
    negationCache.set(key, lookup)
    const pending: LicenseLabelNegationSuffix[] = []
    for (
      let node: LicenseLabelNegationSuffix | undefined = suffix.negation;
      node && !(lookup.results[node.index] & readyMask);
      node = node.next
    ) {
      pending.push(node)
    }
    // Compute only reachable events; each mask covers both incoming states.
    for (let index = pending.length - 1; index >= 0; index -= 1) {
      const node = pending[index]
      const { line, next } = node
      let matches = lookup.matchesByLine[line.index]
      if (matches === 0) {
        matches =
          line.hasNegationWords &&
          hasNegatedLicenseWordsInText(line.text, labelWords, licenseAliasWords)
            ? 2
            : 1
        lookup.matchesByLine[line.index] = matches
      }
      const nextMask = next ? lookup.results[next.index] : 0
      let mask = readyMask
      for (let state = 0; state < 2; state += 1) {
        const carriesThirdParty = state === 1 || line.thirdParty
        const skipped = carriesThirdParty && !line.strongProjectNegation
        const nextState =
          skipped || line.thirdParty || (state === 1 && line.keepsThirdParty)
            ? 1
            : 0
        if ((!skipped && matches === 2) || nextMask & (1 << nextState)) {
          mask |= 1 << state
        }
      }
      lookup.results[node.index] = mask
    }
    return Boolean(lookup.results[suffix.negation.index] & 1)
  }

  return { roots, hasNegatedLicense }
}

function isThirdPartyLicenseLabelSuffixBoundary(line: string): boolean {
  return hasThirdPartyLicenseLabelLineContext(line)
}

function isCurrentLicenseLabelSuffixBoundary(line: string): boolean {
  return (
    /^(?:(?:main|primary) )?(?:project|source|source code|code|software|package|repository|repo|library|program|application|tool|app|cli|product)(?: license| licensing| notice| notices| terms| details| information| section)?$/.test(
      line,
    ) ||
    /^(?:license|licensing) (?:terms|notice|notices|details|information|section)$/.test(
      line,
    )
  )
}

function isCurrentLicenseSegmentBoundary(
  segment: string,
  licenseAliasWords: string[][],
): boolean {
  const loose = normalizeHeaderLoose(segment)
  if (isCurrentLicenseLabelSuffixBoundary(loose)) return true

  const headerPattern = resetLicenseHeaderPattern(
    currentLicenseSegmentBoundaryPattern,
  )
  let match: RegExpExecArray | null
  while ((match = headerPattern.exec(loose))) {
    const inputWords = wordsAfterHeaderMatch(
      loose,
      match.index + match[0].length,
    )
    if (
      hasPotentialHeaderAlias(inputWords, licenseAliasWords) &&
      hasCurrentLicenseHeaderContext(
        loose,
        match.index,
        licenseAliasWords,
        match[0],
        segment,
      )
    )
      return true
  }

  return false
}

function completedLicenseLabelClaim(
  statement: string,
): { content: string; affirmed: boolean } | undefined {
  const claim = licenseDeclarationClaimPrefixPattern.exec(statement)
  if (claim?.index !== 0) return undefined
  if (
    statement.split(' ', negatedHeaderPrefixWordLimit + 1).length >
    negatedHeaderPrefixWordLimit
  )
    throw new ClauseAnalysisLimitError()
  const conclusion = /\bis ((?:(?:not|never) )?(?:true|false|incorrect))$/.exec(
    statement,
  )
  if (!conclusion) return undefined
  const content = statement.slice(claim[0].length, conclusion.index).trim()
  if (
    !content ||
    licenseDeclarationClaimPrefixPattern.test(content) ||
    /\b(?:if|unless|whether|suppose|assuming)\b/.test(content)
  )
    return undefined
  return {
    content,
    affirmed: [
      'true',
      'not false',
      'not incorrect',
      'never false',
      'never incorrect',
    ].includes(conclusion[1]),
  }
}

function hasAffirmedLabelContentRestriction(content: string): boolean {
  if (
    content.length > headerContextCharacterLimit ||
    content.split(' ', negatedHeaderPrefixWordLimit + 1).length >
      negatedHeaderPrefixWordLimit
  )
    throw new ClauseAnalysisLimitError()
  const parts = licenseRestrictionClauseParts(content)
  for (let index = 0; index < parts.length; index += 2) {
    let remaining = normalizeHeaderLoose(parts[index])
      .split(' ')
      .filter(Boolean)
    while (remaining.length > 0) {
      const ownWords = licenseWordsBeforeIndependentClause(remaining)
      const statement = ownWords.join(' ')
      const unasserted =
        hasUnassertedLicenseStatementContext(
          statement.replace(/\b(?:but|however|yet)\b/g, ' '),
        ) || licenseDeclarationClaimPrefixPattern.test(statement)
      if (unasserted) break
      const historical =
        hasHistoricalLicenseLabelContext(statement) ||
        historicalPassiveRestrictionContextPattern.test(statement) ||
        /\b(?:in the past|until now|until recently)\b/.test(statement)
      if (
        !historical &&
        hasExplicitProjectRestrictiveCarryBoundary(statement) &&
        hasProjectRestrictiveBodySegment(statement)
      )
        return true
      if (ownWords.length === remaining.length) break
      remaining = remaining.slice(ownWords.length + 1)
    }
  }
  return false
}

function hasProjectRestrictionAfterCompletedLabelCondition(
  rawLine: string,
): boolean {
  const rawContext = rawLine.normalize('NFKC')
  if (
    rawLine.length > headerContextCharacterLimit ||
    rawContext.length > headerContextCharacterLimit
  )
    throw new ClauseAnalysisLimitError()
  const normalizeOwnership = (text: string) =>
    normalizeHeaderLoose(normalizeHeaderLoose(text))
  let conditionStart: number | undefined
  let claimStart: number | undefined
  let prefixStart = 0
  let independent = false
  let scanned = 0
  for (const boundary of rawContext.matchAll(
    licenseLabelConditionBoundaryPattern,
  )) {
    if (scanned++ >= licenseRestrictionClauseScanLimit)
      throw new ClauseAnalysisLimitError()
    const connector = normalizeHeaderLoose(boundary[0])
    if (!/^(?:and|but|however|yet)$/.test(connector)) continue
    const afterStart = boundary.index + boundary[0].length
    const after = normalizeOwnership(rawContext.slice(afterStart))
    if (claimStart !== undefined) {
      const claim = completedLicenseLabelClaim(
        normalizeOwnership(rawContext.slice(claimStart, boundary.index)),
      )
      if (!claim) continue
      if (
        !immediateRestrictionConditionPattern.test(after) &&
        claim.affirmed &&
        hasAffirmedLabelContentRestriction(claim.content)
      )
        return true
      claimStart = undefined
      prefixStart = boundary.index
      independent = true
    }
    const ownStatement = licenseWordsBeforeIndependentClause(
      after.split(' ', negatedHeaderPrefixWordLimit + 1),
    ).join(' ')
    const prefix = normalizeOwnership(
      rawContext.slice(prefixStart, boundary.index),
    )
    if (licenseDeclarationClaimPrefixPattern.test(prefix)) return false
    const before =
      conditionStart === undefined
        ? undefined
        : rawContext.slice(conditionStart, boundary.index)
    const completed =
      before !== undefined &&
      hasCompletedUseConditionMainClause(before, normalizeHeaderLoose(before))
    if (immediateRestrictionConditionPattern.test(ownStatement)) {
      if (conditionStart === undefined) {
        if (
          hasUnassertedLicenseStatementContext(
            prefix.replace(/\b(?:but|however|yet)\b/g, ' '),
          )
        )
          return false
        conditionStart = afterStart
      } else if (completed || connector === 'and' || independent)
        conditionStart = afterStart
      independent = false
      continue
    }
    if (hasUnassertedLicenseStatementContext(ownStatement)) return false
    // Only a main clause completed before this candidate can end its condition.
    if (completed && connector !== 'and') independent = true
    if (licenseDeclarationClaimPrefixPattern.exec(after)?.index === 0) {
      if (!independent) return false
      claimStart = afterStart
      continue
    }
    if (connector === 'and' && !independent) continue
    if (independent) {
      let remaining = after.split(' ', negatedHeaderPrefixWordLimit + 1)
      while (remaining.length > 0) {
        const ownWords = licenseWordsBeforeIndependentClause(remaining)
        const statement = ownWords.join(' ')
        if (immediateRestrictionConditionPattern.test(statement)) break
        if (licenseDeclarationClaimPrefixPattern.exec(statement)?.index === 0)
          break
        if (hasUnassertedLicenseStatementContext(statement)) return false
        if (
          hasExplicitProjectRestrictiveCarryBoundary(statement) &&
          hasProjectRestrictiveBodySegment(statement)
        )
          return true
        if (remaining[ownWords.length] !== 'and') break
        remaining = remaining.slice(ownWords.length + 1)
      }
    }
  }
  if (claimStart !== undefined) {
    const claim = completedLicenseLabelClaim(
      normalizeOwnership(rawContext.slice(claimStart)),
    )
    return Boolean(
      claim?.affirmed && hasAffirmedLabelContentRestriction(claim.content),
    )
  }
  return false
}

function hasProjectOwnedRestrictiveLicenseLabelLine(
  line: string,
  rawLine?: string,
): boolean {
  if (hasLicensedPurposeRestriction(line)) {
    if (hasLicensedPurposeRestriction(line, true)) return true
    if (line.length > headerContextCharacterLimit)
      throw new ClauseAnalysisLimitError()
    let words = normalizeHeaderLoose(line).split(
      ' ',
      negatedHeaderPrefixWordLimit + 1,
    )
    if (words.length > negatedHeaderPrefixWordLimit)
      throw new ClauseAnalysisLimitError()
    while (words.length > 0) {
      const ownWords = licenseWordsBeforeIndependentClause(words)
      const ownStatement = ownWords.join(' ')
      if (hasUnassertedLicenseStatementContext(ownStatement))
        return (
          immediateRestrictionConditionPattern.test(ownStatement) &&
          rawLine !== undefined &&
          hasProjectRestrictionAfterCompletedLabelCondition(rawLine)
        )
      if (
        hasExplicitProjectRestrictiveCarryBoundary(ownStatement) &&
        hasProjectRestrictiveBodySegment(ownStatement)
      )
        return true
      if (ownWords.length === words.length) return false
      words = words.slice(ownWords.length + 1)
    }
    return false
  }
  if (
    hasExclusivePermittedUseRestriction(line) ||
    hasRestrictiveRightsReservedPhrase(line) ||
    noGrantRestrictiveTailPattern.test(line)
  )
    return hasExplicitProjectRestrictiveCarryBoundary(line)
  return (
    hasProjectOwnedRestrictiveLicenseLabelContext(line) &&
    !hasThirdPartyHeaderContext(line) &&
    !isThirdPartyOwnedHeaderContext(line) &&
    hasRestrictiveLicenseLabelLine(line)
  )
}

const projectOwnedLicenseSubjectSuffixPattern = new RegExp(
  `\\b${projectOwnedLicenseLabelSubjectPattern}$`,
)
const projectOwnedRestrictiveStatePattern = new RegExp(
  `\\b${projectOwnedLicenseLabelSubjectPattern} (?:is|are|was|were|remains|remain|has been|have been|is still|are still) (?:proprietary|closed source|confidential|nondisclosure|non disclosure)\\b`,
)
const projectOwnedRestrictiveActionPattern = new RegExp(
  `\\bdo not (?:copy|distribute|modify|redistribute|sell|sublicense|use|reverse engineer)\\b.{0,120}\\b${projectOwnedLicenseLabelSubjectPattern}\\b`,
)
const projectOwnedRestrictiveUseLimitPattern = new RegExp(
  `\\b${projectOwnedLicenseLabelSubjectPattern} (?:is|are|was|were|has been|have been) (?:for |only for )?(?:commercial|noncommercial|non commercial|internal|private|evaluation|academic|educational|nonprofit|non profit|personal|research|test|testing|trial|demo) (?:use|usage|distribution|redistribution)(?: only)?\\b`,
)
const projectOwnedNoLicensePattern = new RegExp(
  `\\b${projectOwnedLicenseLabelSubjectPattern} (?:is|are|was|were|remains|remain|has been|have been) under no (?:open source |free software |standard )?licen[cs]e\\b`,
)
const dependencyNoteProjectFollowupSubjectPattern = `(?:it|they|${projectOwnedLicenseLabelSubjectPattern})`
const dependencyNoteNegatedLicensePattern = new RegExp(
  `\\b${dependencyNoteProjectFollowupSubjectPattern} (?:is|are|was|were|has been|have been|is still|are still|remains|remain) not (?:currently |presently |actually |explicitly |itself |directly )?(?:licen[cs]ed|released|distributed|made available|available) under\\b`,
)
const dependencyNoteNotOpenSourcePattern = new RegExp(
  `\\b${dependencyNoteProjectFollowupSubjectPattern} (?:is|are|was|were|has been|have been|is still|are still|remains|remain) not (?:open source|free software)\\b`,
)
const dependencyNoteConjunctionNegatedLicensePattern =
  /\b(?:and|but|however|though|although) (?:is|are|was|were|has been|have been|is still|are still|remains|remain) not (?:currently |presently |actually |explicitly |itself |directly )?(?:licen[cs]ed|released|distributed|made available|available) under\b/
const dependencyNoteConjunctionNotOpenSourcePattern =
  /\b(?:and|but|however|though|although) (?:is|are|was|were|has been|have been|is still|are still|remains|remain) not (?:open source|free software)\b/
const dependencyNoteConjunctionNoLicensePattern =
  /\b(?:and|but|however|though|although) (?:is|are|was|were|has been|have been|is still|are still|remains|remain) under no (?:open source |free software |standard )?licen[cs]e\b/
const dependencyNoteConjunctionNoGrantPattern =
  /\b(?:and|but|however|though|although) (?:no (?:licen[cs]e|permission)(?: or (?:other )?permission)? is (?:hereby )?granted|permission is (?:not (?:hereby )?|hereby not )granted)(?:,? nor permission is (?:hereby )?granted)?\b/
const permissionDenialObjectNounExpression =
  '(?:project|codebase|software|package|repository|repo|library|program|application|component|tool|app|cli|product|service|code|source|work)'
const permissionDenialAction = '(?:use|copy|modify|distribute|redistribute)'
const permissionDenialObject = `(?:(?:this|our) ${permissionDenialObjectNounExpression}|the software)`
// Loose normalization removes commas and splits "and/or" into two words.
const denialActionList = `${modalRightsActionExpression}(?: (?:(?:and(?: or)?|or) )?${modalRightsActionExpression})*`
const explicitDenialTarget = `(?:to ${denialActionList}|for ${permittedUsePurposePattern} use of) ${permissionDenialObject}`
const noRightsGrantExpression = `no rights are (?:hereby )?granted(?: ${explicitDenialTarget})?`
const noGrantRestrictiveTailExpression = `(?:${noRightsGrantExpression}|no (?:licen[cs]e|permission)(?: or (?:other )?permission)? is (?:hereby )?granted|permission is (?:not (?:hereby )?|hereby not )granted)(?:,? nor permission is (?:hereby )?granted)?(?: for ${permittedUsePurposePattern} (?:use|usage|distribution|redistribution))?`
const noGrantRestrictiveTailPattern = new RegExp(
  `^${noGrantRestrictiveTailExpression}(?: of (?:this|the|our) ${permissionDenialObjectNounExpression})?$`,
)
const noGrantClausePattern = new RegExp(
  `\\b${noGrantRestrictiveTailExpression}(?= |$)`,
)
const incompleteNoGrantPurposePattern = new RegExp(
  `^for(?: (?:${permittedUsePurposePattern}|non))?$`,
)
const permissionDenialActionExpression = `(?:${permissionDenialAction},?|and|or)`
const explicitDenialVerb = '(?:denied|withheld)'
const explicitDenialPredicate = `is (?:(?:hereby|expressly) )?${explicitDenialVerb}`
const modalPermissionDenialCue = new RegExp(
  `\\b${modalPermissionDenialExpression} `,
)
const purposeGrantIntro = 'permission is (?:hereby )?granted'
const purposeGrantPattern = new RegExp(
  `\\b${purposeGrantIntro} (not only |only )?for ${permittedUsePurposePattern} (?:use|usage|distribution|redistribution)( only)?$`,
)
const wrappedQuantifiedRequirementCue =
  /\ball\s+(?:[a-z-]+\s+){1,8}(?:needs?|requires?|requiring)\b/i
const licenseActionDenial =
  'this licen[cs]e does not (?:permit|allow) (?:redistribution|commercial use)'
const licenseActionDenialPattern = new RegExp(
  `^${licenseActionDenial}(?: of (${projectOwnedLicenseLabelSubjectPattern}))?$`,
)
const explicitGrantRestrictionCue = new RegExp(
  `\\b(?:permission (?:${explicitDenialPredicate}|${explicitDenialTarget} ${explicitDenialPredicate})|${purposeGrantIntro} (?:(?:not )?only )?for|${modalPermissionDenialExpression}|${licenseActionDenial}|commercial exploitation)\\b`,
)
const explicitPermissionDenialPattern = new RegExp(
  `^permission (?:${explicitDenialPredicate} ${explicitDenialTarget}|${explicitDenialTarget} ${explicitDenialPredicate})(?: without the author s consent)?$`,
)
const passiveProhibitionWord = '(?:prohibited|forbidden|banned)'
const passiveRestrictionPredicate = `(?:${passiveProhibitionWord}|not allowed|not permitted)`
const permissionRestrictionCue = new RegExp(
  `\\b(?:permitted|allowed|${passiveProhibitionWord}|${explicitDenialVerb})\\b`,
  'i',
)
const commercialExploitationDenialPattern = new RegExp(
  `^commercial exploitation(?: of ${permissionDenialObject})? is ${passiveRestrictionPredicate}$`,
)
const exclusivePurposeFragmentPattern = new RegExp(
  `^(?:(?:but|however|though|although) )*for (?:${permittedUsePurposePattern}|${[...noPrefixedRestrictionScopeWords].join('|')}) purposes only$`,
)
const projectPermissionDenialIntroExpression = `no permission (?:to ${permissionDenialActionExpression}(?: ${permissionDenialActionExpression})*|for)`
const projectPermissionPurposeDenialPattern = new RegExp(
  `\\b${projectPermissionDenialIntroExpression} (?:this|the|our) ${permissionDenialObjectNounExpression} is (?:hereby )?granted\\b`,
)
const incompleteProjectPermissionDenialPattern = new RegExp(
  `\\b(?:no(?: permission(?: to)?)?|${projectPermissionDenialIntroExpression}(?: (?:this|the|our)(?: ${permissionDenialObjectNounExpression}(?: is(?: hereby)?)?)?)?)$`,
)
const projectOwnedAllRightsReservedAfterPattern = new RegExp(
  `\\ball rights reserved\\b.{0,120}\\b${projectOwnedLicenseLabelSubjectPattern}\\b`,
)
const projectOwnedAllRightsReservedBeforePattern = new RegExp(
  `\\b${projectOwnedLicenseLabelSubjectPattern}\\b.{0,120}\\ball rights reserved\\b`,
)
const strongProjectLicenseSubjectPattern =
  '(?:(?:this|the|our) (?:main |primary )?project|(?:(?:this|the|our) )?(?:main |primary )?project licen[cs]e|(?:main|primary) project)'
const strongProjectRestrictiveStatePattern = new RegExp(
  `\\b${strongProjectLicenseSubjectPattern} (?:is|are|was|were|remains|remain|has been|have been|is still|are still) (?:proprietary|closed source|confidential|nondisclosure|non disclosure)\\b`,
)
const strongProjectRestrictiveActionPattern = new RegExp(
  `\\bdo not (?:copy|distribute|modify|redistribute|sell|sublicense|use|reverse engineer)\\b.{0,120}\\b${strongProjectLicenseSubjectPattern}\\b`,
)
const strongProjectRestrictiveUseLimitPattern = new RegExp(
  `\\b${strongProjectLicenseSubjectPattern} (?:is|are|was|were|has been|have been) (?:for |only for |restricted to )?(?:commercial|noncommercial|non commercial|internal|private|evaluation|academic|educational|nonprofit|non profit|personal|research|test|testing|trial|demo) (?:use|usage|distribution|redistribution)(?: only)?\\b`,
)
const strongProjectNoLicensePattern = new RegExp(
  `\\b${strongProjectLicenseSubjectPattern} (?:is|are|was|were|remains|remain|has been|have been) under no (?:open source |free software |standard )?licen[cs]e\\b`,
)
const strongProjectAllRightsReservedAfterPattern = new RegExp(
  `\\ball rights reserved\\b.{0,120}\\b${strongProjectLicenseSubjectPattern}\\b`,
)
const strongProjectAllRightsReservedBeforePattern = new RegExp(
  `\\b${strongProjectLicenseSubjectPattern}\\b.{0,120}\\ball rights reserved\\b`,
)

function hasProjectOwnedRestrictiveStatement(segment: string): boolean {
  const loose = normalizeHeaderLoose(segment)
  return (
    projectOwnedRestrictiveStatePattern.test(loose) ||
    projectOwnedRestrictiveActionPattern.test(loose) ||
    projectOwnedRestrictiveUseLimitPattern.test(loose) ||
    hasLicensedPurposeRestriction(loose) ||
    projectOwnedNoLicensePattern.test(loose) ||
    projectOwnedAllRightsReservedAfterPattern.test(loose) ||
    projectOwnedAllRightsReservedBeforePattern.test(loose)
  )
}

function hasStrongProjectOwnedRestrictiveStatement(segment: string): boolean {
  const loose = normalizeHeaderLoose(segment)
  const labelMatch =
    /^(?:(?:this|the|our) )?(?:main |primary )?project licen[cs]e(?: identifier)? (.+)$/.exec(
      loose,
    )
  return (
    strongProjectRestrictiveStatePattern.test(loose) ||
    strongProjectRestrictiveActionPattern.test(loose) ||
    strongProjectRestrictiveUseLimitPattern.test(loose) ||
    strongProjectNoLicensePattern.test(loose) ||
    strongProjectAllRightsReservedAfterPattern.test(loose) ||
    strongProjectAllRightsReservedBeforePattern.test(loose) ||
    Boolean(
      labelMatch &&
      (hasRestrictiveLicenseLabelLine(labelMatch[1]) ||
        hasStrongProjectRestrictiveContinuation(labelMatch[1])),
    )
  )
}

function hasStrongProjectLicenseContinuationCue(segment: string): boolean {
  return /^(?:(?:this|the|our) )?(?:main |primary )?project licen[cs]e(?: identifier)?$/.test(
    normalizeHeaderLoose(segment),
  )
}

function hasStrongProjectRestrictiveContinuation(segment: string): boolean {
  return /^(?:it|this|that) (?:is|was|were|remains|remain|has been|have been|is still|are still) (?:(?:for |only for )?(?:commercial|noncommercial|non commercial|internal|private|evaluation|academic|educational|nonprofit|non profit|personal|research|test|testing|trial|demo) (?:use|usage|distribution|redistribution)(?: only)?|proprietary|closed source|confidential|nondisclosure|non disclosure|under no (?:open source |free software |standard )?licen[cs]e)\b/.test(
    normalizeHeaderLoose(segment),
  )
}

function hasStrongProjectOwnedRestrictiveBodySegments(
  segments: string[],
): boolean {
  return segments.some(
    (segment, index) =>
      hasStrongProjectOwnedRestrictiveStatement(segment) ||
      (index > 0 &&
        hasStrongProjectLicenseContinuationCue(segments[index - 1]) &&
        hasStrongProjectRestrictiveContinuation(segment)),
  )
}

function hasProjectOwnedRestrictiveLicenseLabelContext(line: string): boolean {
  const context = boundedHeaderContext(line)
  return (
    projectOwnedRestrictiveStatePattern.test(context) ||
    projectOwnedRestrictiveActionPattern.test(context) ||
    projectOwnedRestrictiveUseLimitPattern.test(context) ||
    hasLicensedPurposeRestriction(context) ||
    projectOwnedNoLicensePattern.test(context) ||
    projectOwnedAllRightsReservedAfterPattern.test(context) ||
    projectOwnedAllRightsReservedBeforePattern.test(context)
  )
}

function isStickyLicenseLabelContextLine(line: string): boolean {
  return (
    isScopedAwayStickyLicenseLabelContextLine(line) ||
    isStickyProjectLicenseLabelContextLine(line)
  )
}

function isScopedAwayStickyLicenseLabelContextLine(line: string): boolean {
  return (
    hasThirdPartyLicenseLabelLineContext(line) ||
    (!/\bcopyright\b/.test(line) && isScopedAwayLicenseHeaderContext(line))
  )
}

function isStickyProjectLicenseLabelContextLine(line: string): boolean {
  return (
    hasLicenseSpecificProjectNegationLine(line) ||
    hasRestrictiveLicenseLabelSuffix(line)
  )
}

function hasLicenseSpecificProjectNegationLine(line: string): boolean {
  return (
    hasStrongProjectNegationSubject(line) &&
    (/\b(?:licen[cs]ed|released|distributed|made available|available) under\b/.test(
      line,
    ) ||
      /\blicen[cs]ed\b/.test(line))
  )
}

function hasThirdPartyLicenseLabelContext(context: string): boolean {
  return licenseLabelContextLines(context).some((line) => {
    if (/[:：]\s*\S/.test(line)) return false
    const lowerLine = line.toLowerCase()
    return hasThirdPartyLicenseLabelLineContext(
      lowerLine.replace(/[:：]\s*$/, ''),
    )
  })
}

function hasThirdPartyLicenseLabelLineContext(labelContext: string): boolean {
  // A redistribution payment is not a dependency that the software requires.
  if (isStandalonePerCopyPayment(labelContext)) return false
  // Present-perfect use clauses are not dependencies introduced by "has".
  if (
    /\b(?:has|have) been\b/.test(labelContext) &&
    (permittedUseRestriction(labelContext) !== undefined ||
      hasBareProjectUseRestriction(aliasWords(labelContext)))
  )
    return false
  if (hasOnlyNegatedThirdPartyBodyContext(labelContext)) return false
  return hasAffirmativeThirdPartyLicenseLabelLineContext(labelContext)
}

function hasAffirmativeThirdPartyLicenseLabelLineContext(
  labelContext: string,
): boolean {
  return (
    isThirdPartyOwnedHeaderContext(labelContext) ||
    reducedThirdPartyHeaderContextPattern.test(
      labelContext.replace(/ (?:licen[cs]es?|notices?|metadata)$/, ''),
    ) ||
    namedDependencyIntroPattern.test(labelContext) ||
    bundledNamedSubjectIntroPattern.test(labelContext) ||
    /\b(?:dependency|dependencies|component|components|library|libraries|module|modules|plugin|plugins|parser|parsers|tool|tools|helper|helpers) metadata$/.test(
      labelContext,
    ) ||
    /^(?:(?:the|a|an) )?(?:component|components|library|libraries|module|modules|plugin|plugins|parser|parsers|tool|tools|helper|helpers)(?: info| information| details| notices)?$/.test(
      labelContext,
    ) ||
    /\b(?:third party|third-party|vendored(?: code)?|bundled(?: code)?|embedded(?: code)?|included third party(?: code)?)(?: licen[cs]es?| notices?| metadata)?$/.test(
      labelContext,
    ) ||
    /^(?:(?:the|a|an|this|that|these|those) )?(?:(?:optional|dev|development|peer|runtime|transitive) )?dependenc(?:y|ies)(?: [a-z0-9<>]+){0,6}$/.test(
      labelContext,
    ) ||
    /\b(?!project\b|this\b|our\b)[a-z0-9<>]+ package metadata$/.test(
      labelContext,
    )
  )
}

function isDisqualifiedLicenseLabelMatch(
  context: string,
  suffix: LicenseLabelSuffix | undefined,
): boolean {
  return (
    hasHistoricalLicenseLabelContext(context) ||
    hasThirdPartyLicenseLabelContext(context) ||
    hasScopedAwayLicenseLabelContext(context) ||
    suffix?.scopedAway === true ||
    hasRestrictiveLicenseLabelSuffix(context) ||
    suffix?.restrictive === true
  )
}

function hasScopedAwayLicenseLabelContext(context: string): boolean {
  return licenseLabelContextLines(context).some(
    (line) =>
      !/\bcopyright\b/.test(line) && isScopedAwayLicenseHeaderContext(line),
  )
}

const scopedAwayLicenseLabelSuffixPattern =
  /^(?:(?:for|only for) (?:docs|documentation|manual|manuals|guide|guides|example|examples|sample|samples|test|tests|fixture|fixtures|asset|assets|image|images|font|fonts|readme|website|site|test code|sample code|example code)(?: (?:only|purposes(?: only)?))?|(?:docs|documentation|manual|manuals|guide|guides|example|examples|sample|samples|test|tests|fixture|fixtures|asset|assets|image|images|font|fonts|readme|website|site|test code|sample code|example code) (?:only|purposes(?: only)?))$/

function hasScopedAwayLicenseLabelSuffix(suffix: string): boolean {
  return licenseLabelContextLines(suffix).some((line) =>
    scopedAwayLicenseLabelSuffixPattern.test(line),
  )
}

function hasRestrictiveLicenseLabelSuffix(suffix: string): boolean {
  const rawLines: string[] = []
  const lines: string[] = []
  for (const rawLine of licenseLabelContextLines(suffix)) {
    const line = normalizeHeaderLoose(rawLine)
    if (!line) continue
    rawLines.push(rawLine)
    lines.push(line)
  }
  return lines.some(
    (line, index) =>
      !isStandaloneUsageQuestion(rawLines[index], line) &&
      (hasRestrictiveLicenseLabelLine(line) ||
        hasRestrictiveMixedPassiveModalUseSubject(rawLines[index])) &&
      !isThirdPartyAllRightsReservedLabelLine(line) &&
      !isPermissiveCopyrightNoticeSegment(line) &&
      !isPermissiveAllRightsReservedNotice(lines, index),
  )
}

function isThirdPartyAllRightsReservedLabelLine(line: string): boolean {
  if (hasOnlyNegatedThirdPartyBodyContext(line)) return false
  return (
    /\ball rights reserved\b/.test(line) &&
    (hasThirdPartySubjectAllRightsReserved(line) ||
      isThirdPartyOwnedHeaderContext(line) ||
      hasExplicitThirdPartyBodyContextSegment(line)) &&
    !hasDirectProjectAllRightsReserved(line)
  )
}

function hasDirectProjectAllRightsReserved(line: string): boolean {
  if (strictDirectProjectAllRightsReservedPattern.test(line)) return true
  if (
    allRightsReservedByProjectPattern.test(line) &&
    !allRightsReservedByProjectDependencyPattern.test(line)
  )
    return true
  if (hasThirdPartySubjectAllRightsReserved(line)) return false
  return directProjectAllRightsReservedPattern.test(line)
}

function hasThirdPartySubjectAllRightsReserved(line: string): boolean {
  return (
    allRightsReservedByProjectDependencyPattern.test(line) ||
    explicitThirdPartyAllRightsReservedSubjectPattern.test(line) ||
    bareThirdPartyAllRightsReservedSubjectPattern.test(line) ||
    projectDependencyAllRightsReservedSubjectPattern.test(line) ||
    projectDependencyPronounAllRightsReservedSubjectPattern.test(line)
  )
}

function hasOnlyNegatedThirdPartyBodyContext(loose: string): boolean {
  const withoutNegatedContext = loose.replace(
    negatedThirdPartyBodyContextPattern,
    ' ',
  )
  return (
    withoutNegatedContext !== loose &&
    !hasRemainingThirdPartyBodyContext(withoutNegatedContext)
  )
}

function hasRemainingThirdPartyBodyContext(loose: string): boolean {
  return (
    explicitThirdPartyBodyContextPattern.test(loose) ||
    namedDependencyIntroPattern.test(loose) ||
    bundledNamedSubjectIntroPattern.test(loose) ||
    hasAffirmativeThirdPartyLicenseLabelLineContext(loose) ||
    hasThirdPartySubjectAllRightsReserved(loose)
  )
}

function isPermissiveAllRightsReservedNotice(
  lines: string[],
  index: number,
): boolean {
  const previousLine = lines[index - 1] || ''
  const line = lines[index] || ''
  return (
    /^all rights reserved\.?$/.test(line) &&
    index > 0 &&
    isPermissiveCopyrightNoticeSegment(previousLine) &&
    !hasRestrictiveCopyrightNoticeSegment(`${previousLine} ${line}`)
  )
}

function hasRestrictiveLicenseLabelLine(line: string): boolean {
  if (isExplicitProjectGrantRestriction(line)) return true
  if (noGrantRestrictiveTailPattern.test(line)) return true
  if (/^source(?: code)? available only\.?$/.test(line)) return true
  if (projectOwnedRestrictiveUseLimitPattern.test(line)) return true
  if (
    /\b(?:restricted|limited)\b/.test(line) &&
    hasBareProjectUseRestriction(aliasWords(line))
  )
    return true
  if (isExclusiveUsageCondition(line) || hasLicensedPurposeRestriction(line))
    return true
  if (hasExclusivePermittedUseRestriction(line)) return true
  if (
    hasRestrictiveRightsReservedPhrase(line) &&
    hasRightsReservedRestrictionTail(line)
  )
    return true
  if (
    hasProjectPermissionDenial(
      line,
      /\b(?:no permission is (?:hereby )?granted|permission is (?:not (?:hereby )?|hereby not )granted) (?:to (?:(?:(?:use|copy|modify|distribute|redistribute),?|and|or) )+|for )(?:this|the|our) (?:project|codebase|software|package|repository|repo|library|program|application|tool|app|cli|product|code|source|work)\b/,
      true,
    )
  )
    return true
  if (/\ball rights reserved\b/.test(line)) return true
  if (hasRestrictiveModalProhibition(line)) return true
  if (hasPermissionRequiredRestrictionAt(aliasWords(line), 0)) return true
  if (hasNoPrefixedRestrictionTail(aliasWords(line), 0)) return true
  if (
    /\bnot for (?:redistribution|distribution|use|copying|modification)\b/.test(
      line,
    )
  ) {
    return true
  }
  if (
    /^(?:for )?(?:commercial|noncommercial|non commercial|internal|private|evaluation|academic|educational|nonprofit|non profit|personal|research|test|testing|trial|demo) (?:use|usage|distribution|redistribution)(?: only)?\.?$/.test(
      line,
    )
  ) {
    return true
  }
  if (
    /^(?:commercial|noncommercial|non commercial|internal|private|evaluation|academic|educational|nonprofit|non profit|personal|research|test|testing|trial|demo)(?: only)?$/.test(
      line,
    )
  ) {
    return true
  }
  if (
    /^(?:for )?(?:commercial|noncommercial|non commercial|internal|private|evaluation|academic|educational|nonprofit|non profit|personal|research|test|testing|trial|demo) only\b/.test(
      line,
    )
  ) {
    return true
  }
  if (
    /^(?:only|not) for (?:commercial|noncommercial|non commercial|internal|private|evaluation|academic|educational|nonprofit|non profit|personal|research|test|testing|trial|demo) (?:use|usage|distribution|redistribution)\b/.test(
      line,
    )
  ) {
    return true
  }
  if (
    /^(?:use|usage|distribution|redistribution) (?:is |are |has been |have been )?(?:restricted|limited) (?:to|for|by)\b/.test(
      line,
    )
  ) {
    return true
  }
  if (hasProjectAndDependencyRestrictiveState(line)) return true
  return hasRestrictiveLicenseStateTerm(line)
}

const licenseRestrictionClauseScanLimit = 32
const permittedUsePredicatePattern = `(is|are|was|were|has been|have been) (not only |only )?(?:permitted|allowed) (only )?for ${permittedUsePurposePattern} (?:use|usage|distribution|redistribution)( only)?${permittedUsePlaceSuffixPattern}$`
const permittedUseRestrictionPattern = new RegExp(
  `\\b(?:use|usage|distribution|redistribution)(?: of ${projectOwnedLicenseLabelSubjectPattern}(?: including its (?:source code|source|code))?)? ${permittedUsePredicatePattern}`,
)
const permittedUseClausePattern = new RegExp(
  `\\b(?:use|usage|distribution|redistribution)(?: of(?: [a-z0-9]+){1,12})? ${permittedUsePredicatePattern}`,
)
const incompletePermittedUseClausePattern = new RegExp(
  `^(?:use|usage|distribution|redistribution)(?: of(?: [a-z0-9]+){1,12})?(?: (?:is|are|was|were|has(?: been)?|have(?: been)?)(?: (?:not(?: only)?|only))?(?: (?:permitted|allowed)(?: only)?(?: for(?: ${permittedUsePurposePattern}| non)?)?)?)?$`,
)
const passiveModalPurposePattern = new RegExp(
  `${modalPurposeExpressions.passive}$`,
)
const activeModalPurposePattern = new RegExp(
  `${modalPurposeExpressions.active}$`,
)
const modalRightsPurposeTailPattern = new RegExp(
  `^${modalPurposeTailExpression}$`,
)
const modalPurposeClauseCuePattern = new RegExp(
  `(?:${modalPurposeExpressions.active}|${modalPurposeExpressions.passive})(?= |$)`,
)
const unassertedUsePlaceContextPattern =
  /\b(?:and|or|but|however|yet|if|unless|whether|suppose|assuming|not|never)\b/
const neverProjectRightsPattern = new RegExp(
  `^never (?:use|${[...modalRestrictionActionWords].join('|')}|reverse engineer) (?:this|the|our) (?:software|source code|code|program|project|work)(?: for ${permittedUsePurposePattern} (?:use|usage|purposes?))?$`,
)
const modalRightsPredicatePattern =
  '(?:(?:may|can)(?: not)?|(?:must|shall|do) not|cannot|can t)'
const activeModalRightsClauseExpression = `(?:(?:you )?${modalRightsPredicatePattern}|${modalPermissionDenialExpression}) ${modalRightsActionExpression} ${modalRightsObjectPattern}(?: ${modalRightsAdverbExpression})?`
const passiveModalRightsClauseExpression = `${modalRightsObjectPattern} ${modalRightsPredicatePattern} be (?:used|${[...modalPassiveRestrictionActionWords].join('|')}|reverse engineered)(?: ${modalRightsAdverbExpression})?`
const activeModalRightsClausePattern = new RegExp(
  `\\b${activeModalRightsClauseExpression}$`,
)
const passiveModalRightsClausePattern = new RegExp(
  `\\b${passiveModalRightsClauseExpression}$`,
)
const modalRightsClauseExpression = `(?:${activeModalRightsClauseExpression}|${passiveModalRightsClauseExpression})`
const completeModalRightsClausePattern = new RegExp(
  `^${modalRightsClauseExpression}$`,
)
const modalRightsComplementPattern = new RegExp(
  `^${modalRightsComplementExpression}`,
)
const historicalModalRightsPrefixExpression =
  '(?:previously|formerly|historically|originally|initially|once)'
const unassertedModalRightsPrefixExpression = `(?:(?:if|unless|whether|suppose|assuming)|${historicalModalRightsPrefixExpression}|it (?:(?:is|was) (?:(?:not|never) true|false|incorrect)|(?:isn|wasn) t true) that)`
const unassertedModalRightsPrefixPattern = new RegExp(
  `^${unassertedModalRightsPrefixExpression}$`,
)
const unassertedModalRightsStartPattern = new RegExp(
  `^${unassertedModalRightsPrefixExpression}(?: |$)`,
)
const unassertedModalRightsSuffixPattern = new RegExp(
  `(?:^| )${unassertedModalRightsPrefixExpression}$`,
)
const negatedHistoricalModalRightsPrefixPattern = new RegExp(
  `\\b(?:not|never)(?: only)? ${historicalModalRightsPrefixExpression}$`,
)
const modalRightsConditionClauseExpression = `(?:${modalRightsClauseExpression}|you (?:use|${[...modalRestrictionActionWords].join('|')}|reverse engineer) ${modalRightsObjectPattern}|${modalRightsObjectPattern} (?:is|are)(?: not)? (?:used|${[...modalPassiveRestrictionActionWords].join('|')}|reverse engineered))`
const completeModalRightsConditionClausePattern = new RegExp(
  `^${modalRightsConditionClauseExpression}$`,
)
const affirmedModalPurposePrefixPattern = new RegExp(
  `^(?:it (?:(?:is|was) (?:not|never)|(?:isn|wasn) t) (?:false|incorrect) that|(?:currently )?(?:not|never)(?: only)? ${historicalModalRightsPrefixExpression})$`,
)

function modalRightsClauseMatch(line: string): RegExpExecArray | undefined {
  return (
    activeModalRightsClausePattern.exec(line) ??
    passiveModalRightsClausePattern.exec(line) ??
    undefined
  )
}

interface ModalRightsClauseMatch extends RegExpExecArray {
  objectClause: string
}

function modalRightsClauseAt(
  words: string[],
  start: number,
  pattern = completeModalRightsClausePattern,
  includePurpose = false,
): ModalRightsClauseMatch | undefined {
  let basic: ModalRightsClauseMatch | undefined
  // Include the permission predicate, four-word subjects, and a rights adverb.
  for (let end = Math.min(words.length, start + 12); end > start; end -= 1) {
    const match = pattern.exec(words.slice(start, end).join(' '))
    if (match) {
      basic = Object.assign(match, { objectClause: match[0] })
      break
    }
  }
  if (basic && includePurpose) {
    const end = start + basic[0].split(' ').length
    const complement = modalRightsComplementPattern.exec(
      words.slice(end, end + 9).join(' '),
    )
    if (complement) {
      basic[0] += ` ${complement[0]}`
      basic.input = basic[0]
    }
  }
  if (
    !includePurpose ||
    (basic &&
      !/^(?:for|only|not)$/.test(
        words[start + basic[0].split(' ').length] ?? '',
      ))
  )
    return basic
  const basicEnd = start + (basic?.[0].split(' ').length ?? 0)
  // Purpose clauses add fixed qualifiers and at most eight place words.
  for (
    let end = Math.min(words.length, Math.max(start + 28, basicEnd + 17));
    end > start;
    end -= 1
  ) {
    const clause = words.slice(start, end).join(' ')
    const match = modalPurposeClauseMatch(clause)
    if (match?.index === 0)
      return Object.assign(match, {
        objectClause:
          basic?.objectClause ??
          (match[1] ? match[0].slice(0, -match[1].length) : match[0]),
      })
    if (!basic || end <= basicEnd) continue
    const tail = modalRightsPurposeTailPattern.exec(
      words.slice(basicEnd, end).join(' '),
    )
    if (!tail || (tail[1] && unassertedUsePlaceContextPattern.test(tail[1])))
      continue
    basic[0] = clause
    basic.input = clause
    return basic
  }
  return basic
}

interface ModalRightsGroupMatch extends RegExpExecArray {
  hasRestriction: boolean
  hasProjectObject: boolean
  hasProjectRestriction: boolean
  endWord: number
}

function modalRightsGroupAt(
  words: string[],
  start: number,
  pattern = completeModalRightsClausePattern,
  allowTrailingWords = false,
  failedStarts?: Set<number>,
): ModalRightsGroupMatch | undefined {
  let cursor = start
  const attemptedStarts: number[] | undefined = failedStarts ? [] : undefined
  let firstMatch: RegExpExecArray | undefined
  let hasRestriction = false
  let hasProjectObject = false
  let hasProjectRestriction = false
  // Shared subject alternatives overlap; never repeat them in one regex.
  while (cursor < words.length) {
    attemptedStarts?.push(cursor)
    const match = failedStarts?.has(cursor)
      ? undefined
      : modalRightsClauseAt(words, cursor, pattern, true)
    if (!match) {
      if (failedStarts)
        for (const attempted of attemptedStarts!) failedStarts.add(attempted)
      return undefined
    }
    firstMatch ??= match
    const restrictsRights = hasModalRightsClauseRestriction(match[0])
    hasRestriction ||= restrictsRights
    // Ownership comes from the rights object, never a recipient or place.
    const projectObject = strongProjectSubjectPattern.test(match.objectClause)
    hasProjectObject ||= projectObject
    hasProjectRestriction ||= restrictsRights && projectObject
    cursor += match[0].split(' ').length
    if (
      cursor === words.length ||
      (allowTrailingWords && !['and', 'or'].includes(words[cursor]))
    ) {
      firstMatch[0] = words.slice(start, cursor).join(' ')
      firstMatch.index = 0
      firstMatch.input = firstMatch[0]
      return Object.assign(firstMatch, {
        hasRestriction,
        hasProjectObject,
        hasProjectRestriction,
        endWord: cursor,
      })
    }
    if (!['and', 'or'].includes(words[cursor])) return undefined
    cursor += 1
  }
  if (failedStarts)
    for (const attempted of attemptedStarts!) failedStarts.add(attempted)
  return undefined
}

function coordinatedModalRightsClauseMatch(
  line: string,
  pattern = completeModalRightsClausePattern,
): ModalRightsGroupMatch | undefined {
  const group = modalRightsGroupAt(line.split(' '), 0, pattern)
  if (group) group.input = line
  return group
}

function unassertedModalRightsClauseMatch(
  line: string,
): RegExpExecArray | undefined {
  const qualifier = unassertedModalRightsStartPattern.exec(line)
  if (!qualifier) return undefined
  const match = coordinatedModalRightsClauseMatch(
    line.slice(qualifier[0].length),
    /^(?:if|unless|whether|suppose|assuming)(?: |$)/.test(qualifier[0])
      ? completeModalRightsConditionClausePattern
      : completeModalRightsClausePattern,
  )
  if (
    !match ||
    !isUnassertedModalRightsPrefix(qualifier[0].trim(), match.hasRestriction)
  )
    return undefined
  match.index = qualifier[0].length
  match.input = line
  return match
}

function hasCompleteQualifiedRightsClausePrefix(
  text: string,
  loose: string,
): boolean {
  const comma = text.search(/[,\uFE10\uFE50\uFF0C]/)
  const condition =
    comma < 0 ? loose : normalizeHeaderLoose(text.slice(0, comma))
  const rights = modalPurposeClauseMatch(loose) ?? modalRightsClauseMatch(loose)
  const prefix = rights ? loose.slice(0, rights.index).trim() : ''
  return (
    unassertedModalRightsClauseMatch(condition) !== undefined ||
    isNegatedModalRightsClaim(loose) ||
    (rights !== undefined &&
      (isUnassertedModalRightsPrefix(
        prefix,
        hasModalRightsClauseRestriction(rights[0]),
      ) ||
        hasAssertedRightsClausePrefix(prefix))) ||
    modalAndClauseParts(text).length > 1
  )
}

function isUnassertedModalRightsPrefix(
  prefix: string,
  hasRestriction: boolean,
): boolean {
  // Do not erase an unknown assertion before a recognized outer qualifier.
  // Outer negation can cancel a restriction, not a positive grant.
  return (
    unassertedModalRightsPrefixPattern.test(prefix) &&
    (!prefix.startsWith('it ') || hasRestriction)
  )
}

function hasUnassertedPermissionPrefix(prefix: string): boolean {
  return (
    /^(?:previous|former|historical|old|original) licen[cs]e$/.test(prefix) ||
    unassertedModalRightsStartPattern.test(prefix) ||
    /^(?:(?:it )?(?:is|was) )?(?:(?:not|never) true|false|incorrect) that(?: |$)/.test(
      prefix,
    ) ||
    /^(?:it )?(?:isn|wasn) t true that(?: |$)/.test(prefix) ||
    postposedUnassertedPermissionPrefixPattern.test(prefix)
  )
}

function isNegatedModalRightsClaim(line: string): boolean {
  const claim =
    /^(?:the|a|an|this|that) (?:claim|statement|assertion) that (.+) is (?:false|incorrect|not true)$/.exec(
      line,
    )
  if (!claim) return false
  const group = coordinatedModalRightsClauseMatch(claim[1])
  return group?.hasRestriction ?? false
}

function deniedPositiveRightsClauseMatch(
  line: string,
): ModalRightsGroupMatch | undefined {
  const denial =
    /^it (?:is (?:(?:not|never) true|false|incorrect)|isn t true) that (.+)$/.exec(
      line,
    ) ??
    /^(?:the|a|an|this|that) (?:claim|statement|assertion) that (.+) is (?:false|incorrect|not true)$/.exec(
      line,
    )
  if (!denial) return undefined
  const group = coordinatedModalRightsClauseMatch(denial[1])
  return group && !group.hasRestriction ? group : undefined
}

function hasDeniedPositiveRightsClause(line: string): boolean {
  return deniedPositiveRightsClauseMatch(line) !== undefined
}

function rightsDenialProjectScope(line: string): boolean | undefined {
  if (explicitPermissionDenialPattern.test(line))
    return strongProjectSubjectPattern.test(line)
  if (
    commercialExploitationDenialPattern.test(line) &&
    !strongProjectSubjectPattern.test(line)
  )
    return false
  const denial = deniedPositiveRightsClauseMatch(line)
  if (denial) return denial.hasProjectObject
  const action = licenseActionDenialPattern.exec(line)
  if (action) return strongProjectSubjectPattern.test(action[1] ?? '')
  if (!modalPermissionDenialCue.test(line)) return undefined
  return coordinatedModalRightsClauseMatch(line)?.hasProjectRestriction
}

function modalPurposeClauseMatch(line: string): RegExpExecArray | undefined {
  const match =
    passiveModalPurposePattern.exec(line) ??
    activeModalPurposePattern.exec(line)
  if (!match || (match[1] && unassertedUsePlaceContextPattern.test(match[1])))
    return undefined
  return match
}

function hasExclusiveModalPurpose(match: RegExpExecArray): boolean {
  const statement = match[1] ? match[0].slice(0, -match[1].length) : match[0]
  return /\bonly\b/.test(statement) && !/\bnot only\b/.test(statement)
}

function hasModalRightsClauseRestriction(line: string): boolean {
  if (
    /\b(?:not(?! only\b)|cannot)\b|\bcan t\b/.test(line) ||
    modalPermissionDenialCue.test(line)
  )
    return true
  if (!line.includes('only')) return false
  const purpose = modalPurposeClauseMatch(line)
  if (purpose) return hasExclusiveModalPurpose(purpose)
  const words = line.split(' ')
  const basic = modalRightsClauseAt(words, 0)
  if (!basic) return false
  const basicEnd = basic[0].split(' ').length
  const complement = modalRightsComplementPattern.exec(
    words.slice(basicEnd, basicEnd + 9).join(' '),
  )
  if (!complement) return false
  const tail = modalRightsPurposeTailPattern.exec(
    words.slice(basicEnd + complement[0].split(' ').length).join(' '),
  )
  return (
    tail !== null &&
    !(tail[1] && unassertedUsePlaceContextPattern.test(tail[1])) &&
    hasExclusiveModalPurpose(tail)
  )
}

function hasAssertedRightsClausePrefix(prefix: string): boolean {
  const condition = /^(?:if|unless|whether|suppose|assuming) /.exec(prefix)
  return (
    Boolean(
      condition &&
      coordinatedModalRightsClauseMatch(
        prefix.slice(condition[0].length).replace(/ then$/, ''),
        completeModalRightsConditionClausePattern,
      ),
    ) || affirmedModalPurposePrefixPattern.test(prefix)
  )
}

function assertedModalRightsClauseMatch(
  line: string,
): RegExpExecArray | undefined {
  const match = modalPurposeClauseMatch(line) ?? modalRightsClauseMatch(line)
  if (!match) return undefined
  const prefix = line.slice(0, match.index).trim()
  return !prefix || hasAssertedRightsClausePrefix(prefix) ? match : undefined
}

function permittedUseClauseMatch(
  line: string,
  pattern = permittedUseRestrictionPattern,
): RegExpExecArray | undefined {
  const match = pattern.exec(line)
  if (!match) return undefined
  if (match[5] && unassertedUsePlaceContextPattern.test(match[5]))
    return undefined
  return match
}

function permittedUseRestriction(line: string): boolean | undefined {
  const grant = purposeGrantRestriction(line)
  if (grant !== undefined) return grant
  if (unassertedModalRightsClauseMatch(line)) return false
  if (isNegatedModalRightsClaim(line)) return false
  const rights = modalRightsClauseMatch(line)
  if (rights) {
    const prefix = line.slice(0, rights.index).trim()
    if (
      isUnassertedModalRightsPrefix(
        prefix,
        hasModalRightsClauseRestriction(rights[0]),
      )
    )
      return false
    if (!prefix && !hasModalRightsClauseRestriction(rights[0])) return false
  }
  const modalPurpose = modalPurposeClauseMatch(line)
  if (modalPurpose) {
    const prefix = line.slice(0, modalPurpose.index).trim()
    const hasAssertedPrefix = hasAssertedRightsClausePrefix(prefix)
    if (
      !hasAssertedPrefix &&
      (hasUnassertedLicenseStatementContext(prefix) ||
        hasHistoricalLicenseLabelContext(prefix))
    )
      return isUnassertedModalRightsPrefix(
        prefix,
        hasModalRightsClauseRestriction(modalPurpose[0]),
      )
        ? false
        : undefined
    if (prefix && !hasAssertedPrefix) return undefined
    return hasExclusiveModalPurpose(modalPurpose)
  }
  const match = permittedUseClauseMatch(line)
  if (!match) {
    const words = line.split(' ')
    const objectEnd =
      words[1] === 'of' ? modalBrandingUseEndIndex(words, 2) : undefined
    if (objectEnd !== undefined) {
      const reduced = [words[0], ...words.slice(objectEnd)].join(' ')
      const brandingMatch = permittedUseClauseMatch(reduced)
      if (
        brandingMatch?.index === 0 &&
        reduced.startsWith(`${words[0]} ${brandingMatch[1]} `)
      )
        return false
    }
    return undefined
  }
  const prefix = line.slice(0, match.index).trim()
  if (
    hasUnassertedLicenseStatementContext(prefix) ||
    hasHistoricalLicenseLabelContext(prefix)
  )
    return hasUnassertedPermissionPrefix(prefix) ? false : undefined
  if (prefix) return undefined
  return (
    /^(?:is|are|has been|have been)$/.test(match[1]) &&
    match[2] !== 'not only ' &&
    Boolean(match[2] || match[3] || match[4])
  )
}

function permittedUseSyntaxMatch(
  text: string,
  loose = normalizeHeaderLoose(text),
): RegExpExecArray | undefined {
  const direct =
    permittedUseClauseMatch(loose, permittedUseClausePattern) ??
    unassertedModalRightsClauseMatch(loose) ??
    modalPurposeClauseMatch(loose) ??
    modalRightsClauseMatch(loose)
  if (direct) return direct
  if (!hasUnassertedLicenseStatementContext(loose)) return undefined
  let scanned = 0
  for (const comma of text.matchAll(/[,\uFE10\uFE50\uFF0C]/g)) {
    if (scanned++ >= licenseRestrictionClauseScanLimit) break
    const prefix = normalizeHeaderLoose(text.slice(0, comma.index))
    if (!hasUnassertedLicenseStatementContext(prefix)) continue
    const match =
      permittedUseClauseMatch(prefix, permittedUseClausePattern) ??
      unassertedModalRightsClauseMatch(prefix) ??
      modalPurposeClauseMatch(prefix) ??
      modalRightsClauseMatch(prefix)
    if (match) return match
  }
  return undefined
}

function hasExclusivePermittedUseRestriction(line: string): boolean {
  return permittedUseRestriction(line) === true
}

function hasPermissionRestrictionClauseCue(text: string): boolean {
  const normalized = /[^\t\n\r\x20-\x7e]|_/.test(text)
    ? text.normalize('NFKC').replace(/_+/g, ' ')
    : text
  return (
    permissionRestrictionCue.test(normalized) ||
    /\bdoes\s+not\s+(?:permit|allow)\b/i.test(normalized) ||
    // A wrapped comment shell may separate the modal from its action.
    (/\b(?:may|can|must|shall|do|cannot)\b/i.test(normalized) &&
      /\b(?:only|not|cannot|can['\u2019]t)\b/i.test(normalized)) ||
    (/\b(?:may|can)\b/i.test(normalized) &&
      /\b(?:false|incorrect)\b/i.test(normalized)) ||
    (/\bgranted\b/i.test(normalized) &&
      (noGrantClausePattern.test(normalizeHeaderLoose(normalized)) ||
        purposeGrantPattern.test(normalizeHeaderLoose(normalized))))
  )
}

function hasRestrictionClauseCue(text: string): boolean {
  return (
    hasPermissionRestrictionClauseCue(text) || hasUseRestrictionClauseCue(text)
  )
}

const useRestrictionSubjectCuePattern =
  /\b(?:use|usage|distribution|redistribution)\s+(?:of|is|are|was|were|has|have|had)\b/i
const useClaimRestrictionEvidencePattern = new RegExp(
  `\\b(?:${modalRightsObjectPattern}|restricted|limited|unrestricted|${restrictiveLicenseLabelConflictValueExpression}|nondisclosure|non disclosure|commons clause|licen[cs]e[ds]?|agreements?|${[...permissionRequirementWords].join('|')}|${permittedUsePurposePattern} (?:use|usage|distribution|redistribution) only|(?:only|solely) (?:for|to) ${permittedUsePurposePattern})\\b`,
)

function hasUseRestrictionClauseCue(text: string): boolean {
  const normalized = /[^\t\n\r\x20-\x7e]|_/.test(text)
    ? text.normalize('NFKC').replace(/_+/g, ' ')
    : text
  return (
    /\b(?:restricted|limited|unrestricted)\b/i.test(normalized) ||
    (/\b(?:claim|statement|assertion)\s+that\b/i.test(normalized) &&
      useRestrictionSubjectCuePattern.test(normalized))
  )
}

function hasScopedDenialObject(
  loose: string,
  denial = noGrantClausePattern.exec(loose),
): boolean {
  if (!denial || noGrantRestrictiveTailPattern.test(loose)) return false
  const suffix = loose.slice(denial.index + denial[0].length).trim()
  if (!suffix.startsWith('of ')) return false
  const object = suffix.slice(3)
  const words = object.split(' ')
  return (
    modalBrandingUseEndIndex(words, 0) === words.length ||
    completeThirdPartyTailObjectPattern.test(object) ||
    completeOwnedThirdPartyTailObjectPattern.test(object)
  )
}

const licenseRestrictionClauseBoundaryPattern =
  /[,\uFE10\uFE50\uFF0C]\s*(?:(?:and|but|however|yet)\b\s*[,\uFE10\uFE50\uFF0C]?\s*)?|\s+\b(?:but|however|yet)\b\s*[,\uFE10\uFE50\uFF0C]?\s*/gi
const licenseLabelConditionBoundaryPattern = new RegExp(
  `${licenseRestrictionClauseBoundaryPattern.source}|(?:^|[^a-z0-9<>])and(?=$|[^a-z0-9<>])`,
  'gi',
)

class ClauseAnalysisLimitError extends Error {}

function modalAndClauseParts(segment: string): string[] {
  if (!/and|[\u0080-\uffff]/i.test(segment)) return [segment]
  const loose = normalizeHeaderLoose(segment)
  if (!modalPurposeClauseCuePattern.test(loose)) return [segment]
  const boundaries: Array<{ start: number; end: number }> = []
  for (const match of segment.matchAll(/[\p{L}\p{N}<>]+/gu)) {
    if (match[0].normalize('NFKC').toLowerCase() === 'and')
      boundaries.push({
        start: match.index,
        end: match.index + match[0].length,
      })
  }
  const reversed: string[] = []
  let end = segment.length
  let hasPurpose = false
  let qualifiedAttempts = 0
  let unqualifiedTailCount = 0
  let unqualifiedTailEnd = segment.length
  // Keep a leading qualifier on the complete group it governs to its right.
  for (let index = boundaries.length - 1; index >= 0; index -= 1) {
    const boundary = boundaries[index]
    let after = segment.slice(boundary.end, end)
    const window: string[] = []
    for (const word of after.matchAll(/[\p{L}\p{N}<>]+/gu)) {
      for (const normalized of word[0]
        .normalize('NFKC')
        .toLowerCase()
        .matchAll(/[a-z0-9<>]+/g)) {
        window.push(normalized[0])
        if (window.length > 26) break
      }
      if (window.length > 26) break
    }
    const prefix = normalizeHeaderLoose(window.slice(0, 7).join(' '))
    const qualified =
      /^(?:if|unless|whether|suppose|assuming|it|currently|not|never)\b/.test(
        prefix,
      ) ||
      unassertedModalRightsStartPattern.test(prefix) ||
      modalRightsClaimPrefixPattern.test(window.slice(0, 3).join(' '))
    if (window.length > 26 && !qualified) continue
    if (qualified && qualifiedAttempts++ >= licenseRestrictionClauseScanLimit)
      throw new ClauseAnalysisLimitError()
    const looseAfter = normalizeHeaderLoose(after)
    const asserted = assertedModalRightsClauseMatch(looseAfter)
    const unasserted = unassertedModalRightsClauseMatch(looseAfter)
    const comma = after.search(/[,\uFE10\uFE50\uFF0C]/)
    const condition =
      comma >= 0 &&
      /^(?:if|unless|whether|suppose|assuming)\b/.test(looseAfter) &&
      unassertedModalRightsClauseMatch(
        normalizeHeaderLoose(after.slice(0, comma)),
      ) !== undefined
    if (
      !asserted &&
      !unasserted &&
      !condition &&
      !isNegatedModalRightsClaim(looseAfter)
    )
      continue
    if (unasserted && unqualifiedTailCount > 0) {
      after = segment.slice(boundary.end, unqualifiedTailEnd)
      reversed.length -= unqualifiedTailCount * 2
    }
    hasPurpose ||= modalPurposeClauseMatch(looseAfter) !== undefined
    reversed.push(after, segment.slice(boundary.start, boundary.end))
    end = boundary.start
    if (asserted?.index === 0) unqualifiedTailCount += 1
    else {
      unqualifiedTailCount = 0
      unqualifiedTailEnd = boundary.start
    }
    qualifiedAttempts = 0
  }
  if (reversed.length === 0) return [segment]
  const before = segment.slice(0, end)
  const looseBefore = normalizeHeaderLoose(before)
  if (
    !assertedModalRightsClauseMatch(looseBefore) ||
    !(hasPurpose || modalPurposeClauseMatch(looseBefore))
  )
    return [segment]
  return [before, ...reversed.reverse()]
}

interface RestrictionClauseBoundary {
  index: number
  text: string
  useOnly: boolean
}

function hasLeadingProjectRightsRestriction(loose: string): boolean {
  if (!hasPermissionRestrictionClauseCue(loose)) return false
  const group = coordinatedModalRightsClauseMatch(loose)
  if (group) return group.hasProjectRestriction
  const words = loose
    .slice(0, headerContextCharacterLimit)
    .split(' ', negatedHeaderPrefixWordLimit + 1)
  // A later clause with different grammar cannot erase a complete rights group.
  for (let index = 1; index < words.length; index += 1) {
    if (!['and', 'but', 'however', 'yet'].includes(words[index])) continue
    const after = words.slice(index + 1).join(' ')
    const use = useRestrictionClauseSyntax(after)
    if (
      !(
        (use && (use.subjectStart === 0 || use.closedClaim)) ||
        projectBodyStatementBoundaryPattern.test(after)
      )
    )
      continue
    if (
      coordinatedModalRightsClauseMatch(words.slice(0, index).join(' '))
        ?.hasProjectRestriction
    )
      return true
  }
  return false
}

function* restrictionClauseBoundaries(
  segment: string,
): Generator<RestrictionClauseBoundary> {
  const standard = segment.matchAll(licenseRestrictionClauseBoundaryPattern)
  const words = segment.matchAll(/[\p{L}\p{N}<>]+/gu)
  const nextUseAnd = (): RegExpExecArray | undefined => {
    for (const word of words) {
      if (word[0].normalize('NFKC').toLowerCase() !== 'and') continue
      const after = normalizeHeaderLoose(
        segment.slice(
          word.index + word[0].length,
          word.index + word[0].length + headerContextCharacterLimit,
        ),
      )
      const use = useRestrictionClauseSyntax(after, true)
      if (
        (use && (use.subjectStart === 0 || use.closedClaim)) ||
        projectBodyStatementBoundaryPattern.test(after) ||
        hasLeadingProjectRightsRestriction(after) ||
        (strongProjectSubjectPattern.exec(after)?.index === 0 &&
          hasRestrictiveModalProhibition(after))
      )
        return word
    }
    return undefined
  }
  let regular = standard.next()
  let conjunction = hasUseRestrictionClauseCue(segment)
    ? nextUseAnd()
    : undefined
  while (!regular.done || conjunction) {
    if (
      !regular.done &&
      (!conjunction || regular.value.index <= conjunction.index)
    ) {
      const match = regular.value
      yield { index: match.index, text: match[0], useOnly: false }
      const end = match.index + match[0].length
      while (conjunction && conjunction.index < end) conjunction = nextUseAnd()
      regular = standard.next()
    } else if (conjunction) {
      yield { index: conjunction.index, text: conjunction[0], useOnly: true }
      conjunction = nextUseAnd()
    }
  }
}

function licenseRestrictionClauseParts(segment: string): string[] {
  const boundaryPattern = licenseRestrictionClauseBoundaryPattern
  const boundaries = restrictionClauseBoundaries(segment)
  const lookahead: RestrictionClauseBoundary[] = []
  const parts: string[] = []
  let start = 0
  let finished = false
  let prefixAttempts = 0
  while (true) {
    // Bound each suffix inspection, while allowing arbitrarily many valid clauses.
    while (!finished && lookahead.length <= licenseRestrictionClauseScanLimit) {
      const next = boundaries.next()
      if (next.done) finished = true
      else lookahead.push(next.value)
    }
    const boundary = lookahead.shift()
    if (!boundary) break
    const lastBoundary = lookahead.at(-1)
    const inspectedEnd =
      finished || !lastBoundary
        ? segment.length
        : lastBoundary.index + lastBoundary.text.length
    const after = segment.slice(
      boundary.index + boundary.text.length,
      inspectedEnd,
    )
    const looseAfter = normalizeHeaderLoose(after)
    let useAfter = useRestrictionClauseSyntax(looseAfter, true)
    let scopedAfterAssertion =
      [
        passiveRestrictionPhrasePattern.exec(looseAfter),
        permittedUseSyntaxMatch(after, looseAfter),
        noGrantClausePattern.exec(looseAfter),
      ].some((predicate) => {
        if (!predicate) return false
        if (predicate.index === 0) return true
        const prefix = looseAfter.slice(0, predicate.index)
        return (
          hasUnassertedLicenseStatementContext(prefix) ||
          hasHistoricalLicenseLabelContext(prefix) ||
          hasThirdPartyBodyContextSegment(prefix)
        )
      }) ||
      projectBodyStatementBoundaryPattern.test(looseAfter) ||
      hasLeadingProjectRightsRestriction(looseAfter) ||
      (strongProjectSubjectPattern.exec(looseAfter)?.index === 0 &&
        hasRestrictiveModalProhibition(looseAfter)) ||
      (hasThirdPartyBodyContextSegment(after) &&
        /^(?:(?:the|this|that|these|those|a|an|our) )?(?:[a-z0-9]+ ){1,6}(?:is|are|was|were|has been|have been|had been)\b/.test(
          looseAfter,
        ))
    if (
      !scopedAfterAssertion &&
      /\b(?:permitted|allowed|may|can|must|shall|do|cannot)\b/.test(looseAfter)
    ) {
      let scanned = 0
      // Later clauses cannot hide the first complete permission assertion.
      for (const nextBoundary of after.matchAll(boundaryPattern)) {
        if (scanned++ >= licenseRestrictionClauseScanLimit) break
        const prefix = normalizeHeaderLoose(after.slice(0, nextBoundary.index))
        if (
          (
            permittedUseClauseMatch(prefix, permittedUseClausePattern) ??
            modalPurposeClauseMatch(prefix) ??
            modalRightsClauseMatch(prefix)
          )?.index === 0
        ) {
          scopedAfterAssertion = true
          break
        }
      }
    }
    const onlyUseAfter = !scopedAfterAssertion && useAfter !== undefined
    if (!scopedAfterAssertion && !useAfter) continue
    // Never infer a grant from an unfinished scan of an unsplit prefix.
    if (prefixAttempts++ >= licenseRestrictionClauseScanLimit)
      throw new ClauseAnalysisLimitError()
    const before = segment.slice(start, boundary.index)
    const looseBefore = normalizeHeaderLoose(before)
    const useBefore = useRestrictionClauseSyntax(looseBefore)
    const hasCompleteRightsMainClause =
      assertedModalRightsClauseMatch(looseBefore) !== undefined
    if (
      !useBefore &&
      !hasCompleteRightsMainClause &&
      useAfter?.qualificationPending &&
      hasCompleteProjectMainStatement(looseBefore)
    )
      useAfter = useRestrictionClauseSyntax(looseAfter)
    const hasCompleteProjectMainClause =
      !useBefore &&
      !hasCompleteRightsMainClause &&
      useAfter?.current &&
      useAfter.strongSubject &&
      hasCompleteProjectMainStatement(looseBefore)
    const independentRestrictionAfterContrast =
      ((useAfter?.subjectStart === 0 && useAfter.current) ||
        (useBefore?.qualified &&
          strongProjectSubjectPattern.exec(looseAfter)?.index === 0 &&
          hasExplicitProjectRestrictiveCarryBoundary(after, looseAfter))) &&
      /^(?:but|however|yet)$/.test(normalizeHeaderLoose(boundary.text)) &&
      !licenseDeclarationClaimPrefixPattern.test(looseBefore) &&
      ((!useBefore?.qualified &&
        !hasUnassertedLicenseStatementContext(
          looseBefore.replace(/\b(?:but|however|yet)\b/g, ' '),
        )) ||
        hasCompletedUseConditionMainClause(before, looseBefore))
    if (
      useBefore?.closedClaim &&
      immediateRestrictionConditionPattern.test(looseAfter)
    )
      continue
    if (
      useBefore?.qualified &&
      useBefore.subjectStart === 0 &&
      !independentRestrictionAfterContrast &&
      /^(?:but|however|yet)$/.test(normalizeHeaderLoose(boundary.text)) &&
      ((useAfter?.current && useAfter.strongSubject) ||
        (strongProjectSubjectPattern.exec(looseAfter)?.index === 0 &&
          hasExplicitProjectRestrictiveCarryBoundary(after, looseAfter)))
    )
      throw new ClauseAnalysisLimitError()
    if (
      useBefore?.qualified &&
      !hasCompleteRightsMainClause &&
      !independentRestrictionAfterContrast
    )
      continue
    if (
      onlyUseAfter &&
      !useBefore &&
      !hasCompleteRightsMainClause &&
      !hasCompleteProjectMainClause &&
      !independentRestrictionAfterContrast
    )
      continue
    if (
      boundary.useOnly &&
      !useBefore &&
      !hasCompleteRightsMainClause &&
      !hasCompleteProjectMainClause
    )
      continue
    if (
      !independentRestrictionAfterContrast &&
      !useBefore &&
      !hasCompleteProjectMainClause &&
      !passiveRestrictionPhrasePattern.test(looseBefore) &&
      permittedUseRestriction(looseBefore) === undefined &&
      modalRightsClauseMatch(looseBefore) === undefined &&
      !noGrantClausePattern.test(looseBefore) &&
      !(
        hasUnassertedLicenseStatementContext(looseBefore) &&
        !hasWrappedUnassertedLicenseStatementContext(before)
      ) &&
      !(
        hasThirdPartyBodyContextSegment(before) &&
        /\b(?:is|are|was|were|has been|have been|had been)\b/.test(looseBefore)
      )
    )
      continue
    if (
      !hasCompleteRightsMainClause &&
      normalizeHeaderLoose(boundary.text) === 'and' &&
      ((hasUnassertedLicenseStatementContext(looseBefore) &&
        !useBefore?.closedClaim) ||
        ((hasHistoricalLicenseLabelContext(looseBefore) ||
          historicalPassiveRestrictionContextPattern.test(looseBefore)) &&
          !(
            (useBefore?.subjectStart === 0 || useBefore?.closedClaim) &&
            (useAfter?.current ||
              hasExplicitProjectRestrictiveCarryBoundary(after, looseAfter))
          )))
    )
      continue
    // Keep unresolved conditions together; complete rights clauses have a boundary.
    if (
      !hasCompleteRightsMainClause &&
      !useBefore?.closedClaim &&
      /\b(?:if|unless|whether|suppose|assuming)\b/.test(looseBefore) &&
      unassertedModalRightsClauseMatch(looseBefore) === undefined &&
      (!/[,\uFE10\uFE50\uFF0C]/.test(before) ||
        hasWrappedUnassertedLicenseStatementContext(before))
    )
      continue
    if (/\bnot$/.test(looseBefore) && /\byet\b/i.test(boundary.text)) continue
    // A contrasting weak subject still belongs to the preceding dependency.
    if (
      hasThirdPartyBodyContextSegment(before) &&
      !hasExplicitProjectRestrictiveCarryBoundary(after, looseAfter)
    )
      continue
    parts.push(before, boundary.text)
    start = boundary.index + boundary.text.length
    prefixAttempts = 0
  }
  parts.push(segment.slice(start))
  return parts.flatMap((part, index) =>
    index % 2 === 0 ? modalAndClauseParts(part) : [part],
  )
}

function licenseRestrictionScopeSegments(segments: string[]): string[] {
  if (!segments.some(hasRestrictionClauseCue)) return segments
  return segments.flatMap((segment) => {
    if (
      !hasRestrictionClauseCue(segment) &&
      !modalPurposeClauseCuePattern.test(normalizeHeaderLoose(segment))
    )
      return [segment]
    return licenseRestrictionClauseParts(segment).filter(
      (clause, index) => index % 2 === 0 && clause.trim().length > 0,
    )
  })
}

function licenseRestrictionClauseContext(
  input: string,
  identifyHeader = false,
): string {
  const hasClauseCue =
    hasRestrictionClauseCue(input) ||
    (input.includes('?') && hasJoinedUsageCue(input)) ||
    (/\b(?:may|can)\b|[^\t\n\r\x20-\x7e]|_/i.test(input) &&
      modalPurposeClauseCuePattern.test(normalizeHeaderLoose(input)))
  // Only plain ASCII without restriction cues can skip normalization.
  if (
    identifyHeader &&
    !hasClauseCue &&
    !/[&\\]/.test(input) &&
    !/[^\t\n\r\x20-\x7e]/.test(input)
  )
    return input
  if (
    !hasClauseCue &&
    !(
      identifyHeader &&
      hasRestrictiveRightsReservedPhrase(normalizeHeaderLoose(input))
    )
  )
    return input

  const parts: string[] = []
  let cursor = 0
  // Header identity is checked separately from the original clause's scope.
  for (const range of licenseRestrictionTextSegmentRanges(input)) {
    const clauseParts = licenseRestrictionClauseParts(range.text)
    const projected = clauseParts.map((clause, index) => {
      if (index % 2 !== 0) return clause
      const loose = normalizeHeaderLoose(clause)
      if (
        (isRestrictionQuestion(clause) && isJoinedUsageCondition(loose)) ||
        ((identifyHeader || purposeGrantPattern.test(loose)) &&
          isGrantRestrictionQuestion(clause, loose))
      )
        return ' '.repeat(clause.length)
      if (hasRightsReservedRestrictionTail(clause)) return clause
      const denial = noGrantClausePattern.exec(loose)
      if (denial?.[0].includes(' for ')) {
        const prefix = loose.slice(0, denial.index)
        const thirdPartyDenial =
          hasThirdPartyBodyContextSegment(clause) &&
          !noGrantRestrictiveTailPattern.test(loose) &&
          !hasExplicitProjectRestrictiveCarryBoundary(clause, loose)
        if (thirdPartyDenial && !identifyHeader) return clause
        if (
          hasUnassertedLicenseStatementContext(prefix) ||
          hasHistoricalLicenseLabelContext(prefix) ||
          hasScopedDenialObject(loose, denial) ||
          thirdPartyDenial
        )
          return ' '.repeat(clause.length)
      }
      const restriction = permittedUseRestriction(loose)
      if (
        restriction === undefined &&
        /\b(?:permitted|allowed|may|can|must|shall)\b/.test(loose)
      ) {
        const permission = permittedUseSyntaxMatch(clause, loose)
        if (
          permission !== undefined &&
          hasUnassertedLicenseStatementContext(
            loose.slice(0, permission.index),
          ) &&
          (modalRightsClauseMatch(permission[0]) !== undefined ||
          modalPurposeClauseMatch(permission[0]) !== undefined
            ? isUnassertedModalRightsPrefix(
                loose.slice(0, permission.index).trim(),
                hasModalRightsClauseRestriction(permission[0]),
              )
            : hasUnassertedPermissionPrefix(
                loose.slice(0, permission.index).trim(),
              ))
        )
          return ' '.repeat(clause.length)
        let commasScanned = 0
        for (const comma of clause.matchAll(/[,\uFE10\uFE50\uFF0C]/g)) {
          if (commasScanned++ >= licenseRestrictionClauseScanLimit) break
          if (
            permittedUseRestriction(
              normalizeHeaderLoose(clause.slice(0, comma.index)),
            ) === false
          )
            return ' '.repeat(comma.index) + clause.slice(comma.index)
        }
      }
      const thirdPartyRestriction =
        identifyHeader &&
        hasThirdPartyBodyContextSegment(clause) &&
        !hasExplicitProjectRestrictiveCarryBoundary(clause, loose) &&
        (hasRestrictiveRightsReservedPhrase(loose) ||
          permittedUseRestrictionPattern.test(loose) ||
          modalPurposeClauseMatch(loose) !== undefined)
      return restriction === false ||
        (identifyHeader &&
          (restriction === true || isCompleteModalPermissionDenial(loose))) ||
        thirdPartyRestriction
        ? ' '.repeat(clause.length)
        : clause
    })
    // Collapse erased runs before testing whether only clause separators remain.
    const replacement = projected.some(
      (clause, index) =>
        index % 2 === 0 &&
        clause
          .replace(/\s+/g, ' ')
          .replace(licenseRestrictionClauseBoundaryPattern, ' ')
          .trim(),
    )
      ? projected.join('')
      : range.text.replace(/[^\r\n\u2028\u2029]/g, ' ')
    if (replacement === range.text) continue
    parts.push(input.slice(cursor, range.start), replacement)
    cursor = range.start + range.text.length
  }
  if (cursor === 0) return input
  parts.push(input.slice(cursor))
  return parts.join('')
}

function hasRestrictiveLicenseStateTerm(line: string): boolean {
  for (const match of line.matchAll(
    /\b(?:proprietary|closed source|confidential|nondisclosure|non disclosure)\b/g,
  )) {
    const index = match.index || 0
    if (
      !isCopyrightOwnerNameTerm(line, index, match[0].length) &&
      !isNegatedRestrictiveLicenseTerm(line, index)
    )
      return true
  }

  return false
}

function isCopyrightOwnerNameTerm(
  line: string,
  index: number,
  termLength: number,
): boolean {
  if (
    line.length > headerContextCharacterLimit ||
    !/^(?:copyright|(?:c )?(?:<year>|yyyy)) /.test(line)
  )
    return false
  if (
    /^ (?:license|licensing|terms|notice)\b/.test(
      line.slice(index + termLength),
    )
  )
    return false
  const suffix = line.slice(index + termLength).trim()
  const restrictionObject =
    /\b(?:(?:source )?code|software|information|materials?|data|agreements?)(?: |$)/.exec(
      suffix,
    )
  if (
    (restrictionObject &&
      !/^(?:co |company )?(?:inc|incorporated|ltd|limited|llc|llp|plc|corp|corporation|co|company)$/.test(
        suffix.slice(restrictionObject.index + restrictionObject[0].length),
      )) ||
    /^(?:conditions?|not|only|at all times)\b/.test(suffix)
  )
    return false
  const prefix = line.slice(0, index).trim()
  // Copyright names are not restrictions, but labels and predicates still are.
  if (
    /\b(?:licen[cs]ed|released|distributed|provided|available) (?:as|under|with)\b|\bsubject to\b/.test(
      prefix,
    ) ||
    /\b(?:is|are|was|were|be|been|being|remains?|contains?|kept|strictly|license|licensing|terms|licenseref)(?: (?:a|an|the|still|now|currently|presently|strictly|entirely|kept|considered|marked|classified|proprietary|closed source|confidential|nondisclosure|non disclosure|and|or|nor|but|not|never|neither|no longer))*$/.test(
      prefix,
    )
  )
    return false
  const ownerPrefix = prefix
    .replace(
      /^(?:copyright(?: c)?(?: <year>| yyyy)?|(?:c )?(?:<year>|yyyy))(?: |$)/,
      '',
    )
    .trim()
  if (
    /\b(?:to|of|for|in|under|with|not|only|unless|without|by|from|if|when|while|until|before|after|upon|pending|awaiting|during)\b/.test(
      suffix,
    )
  )
    return false
  // Require a recognizable name shape instead of accepting any remaining prose.
  const startsOwnerName =
    /^(?:the(?: u s)?|[a-z])?$/.test(ownerPrefix) || /\band$/.test(ownerPrefix)
  return (
    (startsOwnerName &&
      /\b(?:consortium|foundation|systems|inc|incorporated|ltd|limited|llc|llp|plc|corp|corporation|co|company)$/.test(
        suffix,
      )) ||
    (/(?:^| and )(?:dr|[a-z])$/.test(ownerPrefix) && /^[a-z]+$/.test(suffix)) ||
    (/(?:^| and )center for$/.test(ownerPrefix) && suffix === 'computing')
  )
}

function withoutGeneratedFileMaintenanceNotice(text: string): string {
  if (!/\bgenerated\./i.test(text)) return text
  const notice =
    /^this file (?:is|was) (?:automatically )?generated\.(?:[ \t]+|[ \t]*\r?\n[ \t]*(?:\*[ \t]*)?)do not (?:edit|modify)(?: it| this file)? (?:manually|by hand)[.!](?=[ \t\r\n]|$)/i
  return text.replace(
    /^[ \t]*(?:\/\/(.*)|\/\*([\s\S]*?)(\*\/|(?![\s\S])))/gm,
    (comment: string, line: string | undefined, block: string, close) => {
      if (line === undefined && !close) return comment
      const content =
        line === undefined
          ? block.replace(/^[ \t]*(?:\r?\n[ \t]*\*?[ \t]*)?/, '')
          : line.replace(/^[ \t]*/, '')
      const match = notice.exec(content)
      if (!match) return comment
      // Preserve the comment shell and any prose following the notice.
      return content.slice(match[0].length).trim()
        ? comment.replace(match[0], '')
        : ''
    },
  )
}

function hasRestrictiveModalProhibition(line: string): boolean {
  if (hasRestrictiveMixedPassiveModalUseSubject(line)) return true
  const words = aliasWords(line)
  if (hasDeniedPositiveRightsClause(words.join(' '))) return true
  if (words[0] === 'never' && neverProjectRightsPattern.test(words.join(' ')))
    return true
  return words.some(
    (_, index) =>
      (isRestrictiveModalProhibitionAt(words, index) ||
        isRestrictiveCannotProhibitionAt(words, index) ||
        isRestrictivePermissionDenialAt(words, index, line)) &&
      !hasUnassertedModalProhibitionContext(words, index),
  )
}

const modalRightsSubjectSuffixPattern = new RegExp(
  `(?:^| )${modalRightsObjectPattern}$`,
)

const modalRightsClaimPrefixPattern = new RegExp(
  `(?:^| )((?:the|a|an|this|that) (?:claim|statement|assertion) that(?: you| ${modalRightsObjectPattern})?)$`,
)

const unassertedModalProhibitionCache = new WeakMap<
  string[],
  ReadonlySet<number>
>()
const modalRightsQualifierStartWordPattern = new RegExp(
  `^(?:if|unless|whether|suppose|assuming|${historicalModalRightsPrefixExpression}|it|the|a|an|this|that)$`,
)

function unassertedModalProhibitions(words: string[]): ReadonlySet<number> {
  const cached = unassertedModalProhibitionCache.get(words)
  if (cached) return cached
  const predicates = new Set<number>()
  for (let index = 0; index < words.length; index += 1) {
    if (!modalRightsQualifierStartWordPattern.test(words[index])) continue
    const qualifier = unassertedModalRightsStartPattern.exec(
      words.slice(index, index + 6).join(' '),
    )
    if (
      qualifier &&
      negatedHistoricalModalRightsPrefixPattern.test(
        words.slice(Math.max(0, index - 2), index + 1).join(' '),
      )
    )
      continue
    const claim =
      !qualifier &&
      modalRightsClaimPrefixPattern.test(
        words.slice(index, index + 3).join(' '),
      )
    if (!qualifier && !claim) continue
    const coordinated: number[] = []
    let clauseCount = 0
    const condition =
      qualifier &&
      /^(?:if|unless|whether|suppose|assuming)(?: |$)/.test(qualifier[0])
    let cursor = index + (qualifier ? qualifier[0].trim().split(' ').length : 3)
    while (cursor < words.length) {
      const match = modalRightsClauseAt(
        words,
        cursor,
        condition
          ? completeModalRightsConditionClausePattern
          : completeModalRightsClausePattern,
        true,
      )
      if (!match) break
      clauseCount += 1
      const clauseWords = match[0].split(' ')
      const predicate = clauseWords.findIndex((word) =>
        /^(?:may|can|must|shall|do|cannot|are)$/.test(word),
      )
      if (predicate >= 0) coordinated.push(cursor + predicate)
      cursor += clauseWords.length
      if (!['and', 'or'].includes(words[cursor])) break
      cursor += 1
    }
    if (
      clauseCount > 1 &&
      (!claim ||
        /^is (?:false|incorrect|not true)(?: |$)/.test(
          words.slice(cursor, cursor + 3).join(' '),
        ))
    ) {
      for (const predicate of coordinated) predicates.add(predicate)
    }
    index = Math.max(index, cursor - 1)
  }
  // Word arrays are immutable during analysis; avoid rescanning each predicate.
  unassertedModalProhibitionCache.set(words, predicates)
  return predicates
}

function hasUnassertedModalProhibitionContext(
  words: string[],
  index: number,
): boolean {
  // Only the adjacent qualifier and known subject govern this predicate.
  const verbIndex =
    index + (words[index] === 'cannot' ? 1 : words[index] === 'are' ? 4 : 2)
  const prefix = words.slice(Math.max(0, index - 9), index).join(' ')
  const qualifier = prefix.replace(
    words[verbIndex] === 'be' ? modalRightsSubjectSuffixPattern : /(?:^| )you$/,
    '',
  )
  if (
    unassertedModalRightsSuffixPattern.test(qualifier) &&
    !negatedHistoricalModalRightsPrefixPattern.test(qualifier)
  )
    return true
  if (unassertedModalProhibitions(words).has(index)) return true
  const claim = modalRightsClaimPrefixPattern.exec(prefix)
  if (!claim) return false
  // A complete rights clause and its denial fit within this fixed suffix window.
  const suffix = /^.+? is (?:false|incorrect|not true)(?: |$)/.exec(
    words.slice(index, index + 40).join(' '),
  )
  return (
    suffix !== null &&
    isNegatedModalRightsClaim(`${claim[1]} ${suffix[0].trim()}`)
  )
}

function hasRestrictiveMixedPassiveModalUseSubject(line: string): boolean {
  const normalized = line
    .toLowerCase()
    .replace(/[^a-z0-9,\s]+/g, ' ')
    .replace(/\s+/g, ' ')
  return /\b(?:(?:this|the|our|these|those) )?(?:app|application|cli|code|codebase|component|file|files|library|package|product|program|project|repo|repository|service|software|source|tool|work)\s*,\s*(?:(?:(?:project|product|software) )?(?:brand|brands|logo|logos|mark|marks|name|names|trademark|trademarks)\s*,\s*)*(?:(?:and|or) )?(?:(?:project|product|software) )?(?:brand|brands|logo|logos|mark|marks|name|names|trademark|trademarks)\s+(?:may|must|shall) not be used\b/.test(
    normalized,
  )
}

function hasGenericNegatedProjectLicenseLabelLine(line: string): boolean {
  return /\b(?:(?:this|the|our) (?:project|codebase|software|package|repository|repo|library|program|application|tool|app|cli|product|code|source|work|file|source file)|(?:these|those) files|(?:main|primary) (?:project )?(?:source code|source|code|software|package|library|program|application|repository|repo|files|tool|app|cli|product|file|source file)) (?:is|are|was|were|has been|have been) not (?:currently |presently |actually |explicitly |itself |directly )?(?:licen[cs]ed|released|distributed|made available|available) under (?:any|an?) (?:open source |free software |standard )?licen[cs]e\b/.test(
    line,
  )
}

function hasStrongProjectNegationSubject(segment: string): boolean {
  const loose = normalizeHeaderLoose(segment)
  if (
    loose.includes('apply') &&
    licenseApplicationPredicatePattern.test(loose)
  ) {
    const words = loose.split(' ')
    for (
      let predicateIndex = 0;
      predicateIndex < words.length;
      predicateIndex += 1
    ) {
      if (!['does', 'doesn'].includes(words[predicateIndex])) continue
      const object = licenseApplicationObjectAt(words, predicateIndex)
      if (
        object &&
        strongProjectSubjectPattern.test(object) &&
        hasActiveLicenseApplicationContext(
          words,
          predicateIndex,
          predicateIndex,
        )
      )
        return true
    }
  }
  for (const match of loose.matchAll(
    /\b((?:this|the|our) (?:project|codebase|software|package|repository|repo|source file|source|code|work|file)|(?:these|those) files|(?:main|primary) (?:project )?(?:source code|source|code|software|package|repository|repo|files|file|source file)) (?:(?:is|are|was|were|has been|have been) (?:not|never|no longer)|(?:isn|aren|wasn|weren|hasn|haven|hadn) t|(?:has|have|had) (?:never|not))\b/g,
  )) {
    const prefix = loose.slice(0, match.index + match[1].length)
    if (!hasEmbeddedProjectSubjectHeaderContext(prefix)) return true
  }
  return /\bno part of (?:this|the|our) (?:project|codebase|software|package|repository|repo|source file|source|code|work|file) (?:is|are|was|were|has been|have been)\b/.test(
    loose,
  )
}

function hasNegatedLicenseLabelSuffix(
  suffix: string,
  labelWords: string[],
  licenseAliasWords: string[][],
  segments?: string[],
): boolean {
  return hasNegatedLicenseWordsInProjectText(
    suffix,
    labelWords,
    licenseAliasWords,
    segments,
  )
}

function hasNegatedProjectLicenseLabelSuffix(suffix: string): boolean {
  let previousSegmentCarriesThirdParty = false

  return bodyTextSegments(suffix).some((segment) => {
    const segmentCarriesThirdParty = hasThirdPartyBodyContextSegment(segment)
    const carriesThirdParty =
      previousSegmentCarriesThirdParty || segmentCarriesThirdParty
    if (carriesThirdParty && !hasStrongProjectNegationSubject(segment)) {
      previousSegmentCarriesThirdParty = true
      return false
    }
    if (segmentCarriesThirdParty) previousSegmentCarriesThirdParty = true
    return hasGenericNegatedProjectLicenseLabelLine(
      normalizeHeaderLoose(segment),
    )
  })
}

function hasNegatedLicenseListPrefix(
  prefix: string,
  licenseAliasWords: string[][],
): boolean {
  const words = prefix.split(' ').filter(Boolean)
  let end = words.length

  while (end > 0) {
    end = licenseListAliasEnd(words, end)
    let matchedAlias = false
    for (const aliasWords of licenseAliasWords) {
      const aliasStart = end - aliasWords.length
      if (aliasStart < 0) continue
      if (!matchesWordsAt(words, aliasStart, aliasWords)) continue
      if (hasNegatedLicenseHeaderPrefix(words.slice(0, aliasStart).join(' ')))
        return true

      matchedAlias = true
      end = aliasStart
      break
    }
    if (!matchedAlias) return false
  }
  return false
}

function licenseListAliasEnd(words: string[], end: number): number {
  let aliasEnd = end
  if (isLicenseArticle(words[aliasEnd - 1])) aliasEnd -= 1
  if (isLicenseListConnector(words[aliasEnd - 1])) aliasEnd -= 1
  if (isLicenseArticle(words[aliasEnd - 1])) aliasEnd -= 1
  return aliasEnd
}

function isLicenseArticle(word: string | undefined): boolean {
  return word === 'the' || word === 'a' || word === 'an'
}

function isLicenseListConnector(word: string | undefined): boolean {
  return word === 'or' || word === 'and' || word === 'nor'
}

function hasNegatedLicenseAdjective(
  words: string[],
  index: number,
  targetWordsLength: number,
): boolean {
  const nextWordIndex =
    words[index + targetWordsLength] === 'license'
      ? index + targetWordsLength + 1
      : index + targetWordsLength
  const nextWord = words[nextWordIndex]
  if (nextWord !== 'licensed' && nextWord !== 'licenced') return false
  const prefix = words.slice(0, index).join(' ')
  const clausePrefix = prefix
    .split(/\b(?:and|but|however|yet|although|though)\b/)
    .at(-1)!
    .trim()
  return hasStrongProjectNegationSubject(
    namedDependencyStateVerbStart(clausePrefix.split(' ')) !== undefined
      ? clausePrefix
      : prefix,
  )
}

function hasUnassertedLicenseStatementContext(prefix: string): boolean {
  // An "and" clause can remain inside a condition or an outer denial.
  const context = prefix.split(/\b(?:but|however|yet)\b/).at(-1)!
  return /\b(?:if|unless|whether|suppose|assuming)\b|\b(?:(?:not|never) true|(?:isn|wasn) t true|false|incorrect) that\b/.test(
    context,
  )
}

const immediateRestrictionConditionPattern =
  /^(?:(?:only|even) )?(?:if|unless|whether|suppose|assuming)\b/

const permissionDenialClaimPrefixPattern =
  /\b(?:the|a|an|this|that) (?:claim|statement|assertion) that$/
const incompletePermissionDenialClaimPrefixPattern =
  /\b(?:the|a|an|this|that)(?: (?:claim|statement|assertion)(?: that)?)?$/

function hasProjectPermissionPurposeDenial(loose: string): boolean {
  if (!loose.includes('no permission')) return false
  return hasProjectPermissionDenial(
    loose,
    projectPermissionPurposeDenialPattern,
  )
}

function hasProjectPermissionDenial(
  loose: string,
  pattern: RegExp,
  preserveUnmodifiedDenials = false,
): boolean {
  for (const match of loose.matchAll(new RegExp(pattern, 'g'))) {
    // Guard the newly supported modifier without changing existing denials.
    if (preserveUnmodifiedDenials && !match[0].includes('hereby')) return true
    const prefix = loose.slice(0, match.index)
    if (hasUnassertedLicenseStatementContext(prefix)) continue
    if (
      permissionDenialClaimPrefixPattern.test(prefix.trim()) &&
      /^ is (?:false|incorrect|not true)\b/.test(
        loose.slice(match.index + match[0].length),
      )
    )
      continue
    let owner = prefix
      .split(/\b(?:but|however|yet|although|though)\b/)
      .at(-1)!
      .trim()
    const conjunctionOwner = owner
      .split(/\band\b/)
      .at(-1)!
      .trim()
    if (
      strongProjectSubjectPattern.exec(conjunctionOwner.replace(/^for /, ''))
        ?.index === 0
    )
      owner = conjunctionOwner
    if (
      !isThirdPartyOwnedHeaderContext(owner) &&
      !isScopedAwayLicenseHeaderContext(owner) &&
      !hasExplicitThirdPartyBodyContextSegment(owner)
    )
      return true
  }
  return false
}

function hasWrappedUnassertedLicenseStatementContext(
  segment: string,
  continuation = '',
): boolean {
  if (!hasUnassertedLicenseStatementContext(normalizeHeaderLoose(segment)))
    return false
  const comma = segment.replace(/[\uFE10\uFE50\uFF0C]/g, ',').lastIndexOf(',')
  if (comma < 0) return true
  // A completed main clause must not qualify a separate following statement.
  const clause = normalizeHeaderLoose(segment.slice(comma + 1))
  return hasIncompleteRestrictionMainClause(
    clause,
    normalizeHeaderLoose(continuation),
  )
}

const restrictionExampleHeading = /^(?:examples?|samples?):$/i

function qualifiesFollowingGrantRestriction(
  prefix: string,
  clause: string,
): boolean {
  if (restrictionExampleHeading.test(prefix)) return true
  if (
    prefix.endsWith(':') &&
    /^(?:we|the (?:authors?|maintainers?)) (?:removed|retracted) (?:this|the following) (?:restriction|term)$/.test(
      normalizeHeaderLoose(prefix),
    )
  )
    return true
  return hasWrappedUnassertedLicenseStatementContext(prefix, clause)
}

function hasIncompleteRestrictionMainClause(
  clause: string,
  continuation = '',
): boolean {
  return (
    !clause ||
    /\b(?:and|or|nor)$/.test(clause) ||
    /^(?:and|or|nor)\b/.test(continuation) ||
    restrictiveTailSubjectDeterminers.has(clause) ||
    projectOwnedLicenseSubjectSuffixPattern.test(clause) ||
    hasStrongProjectSubjectHeaderContext(clause) ||
    hasUnassertedLicenseStatementContext(clause)
  )
}

const completeRestrictionInstructionPattern =
  /^(?:please )?(?:(?:contact|ask|notify) (?:the |our |an? )?(?:author|authors|maintainer|maintainers|developer|developers|owner|owners)|(?:read|consult|check|review|follow|see) (?:the |our |these )?(?:terms|documentation|instructions|licen[cs]e|notice)|(?:retain|preserve|include|keep) (?:the |this |our |all )?(?:(?:copyright|permission|licen[cs]e) )?notices?|comply with (?:the |our |these )?(?:terms|instructions|licen[cs]e)|refer to (?:the |our )?(?:terms|documentation|instructions|licen[cs]e|notice)|(?:obtain|request|seek) (?:the |our )?(?:permission|approval|authorization))\b/
const completeRestrictionStatePattern =
  /^(?:clear|valid|binding|available|applicable|required|optional|allowed|permitted|prohibited|confidential|proprietary|restricted|limited|licen[cs]ed|open source|closed source)\b/
const incompleteRestrictionPredicateTailPattern =
  /\b(?:for|under|with|to|of|in|on|at|as|only|not|never)$/
const restrictionPredicateModifierPattern =
  /^(?:(?:not|never|only|also|still|yet|now|currently|presently|already|actually|explicitly|directly|really|immediately|soon|later|probably|maybe) ){0,6}/

function completeCoordinatedRelativeMainPredicate(
  statement: string,
): boolean | undefined {
  if (!/\b(?:and|or|nor|but|yet)\b/.test(statement)) return undefined
  const relative =
    /^(?:the|this|our) [a-z]+(?: [a-z]+){0,5}? (which|that|who|whom|whose|where|when) (.+)$/.exec(
      statement,
    )
  if (!relative) return undefined
  const words = relative[2].split(' ', negatedHeaderPrefixWordLimit + 1)
  const stateVerbs = ['is', 'are', 'was', 'were']
  let cursor = stateVerbs.includes(words[0])
    ? 0
    : relative[1] === 'whose' && stateVerbs.includes(words[1])
      ? 1
      : -1
  if (cursor < 0) return undefined
  const complete =
    statement.length <= headerContextCharacterLimit &&
    statement.split(' ', negatedHeaderPrefixWordLimit + 1).length <=
      negatedHeaderPrefixWordLimit
  let coordinated = false
  let sharedVerb = false
  // Coordinated predicates still belong to the relative clause, not the main one.
  while (cursor < words.length) {
    if (stateVerbs.includes(words[cursor])) {
      cursor += 1
      sharedVerb = true
    } else if (!sharedVerb) return coordinated ? false : undefined
    const tail = words.slice(cursor).join(' ')
    const modifiers = restrictionPredicateModifierPattern.exec(tail)![0]
    const state = completeRestrictionStatePattern.exec(
      tail.slice(modifiers.length),
    )
    if (!state) return coordinated ? false : undefined
    cursor +=
      (modifiers ? modifiers.trim().split(' ').length : 0) +
      state[0].split(' ').length
    if (['and', 'or', 'nor', 'but', 'yet'].includes(words[cursor])) {
      if (!complete) throw new ClauseAnalysisLimitError()
      coordinated = true
      cursor += 1
      if (
        ['which', 'that', 'who', 'whom', 'whose', 'where', 'when'].includes(
          words[cursor],
        )
      ) {
        cursor += 1
        sharedVerb = false
      }
      continue
    }
    if (!coordinated) return undefined
    if (!complete) throw new ClauseAnalysisLimitError()
    const mainVerb = words[cursor]
    return (
      [...stateVerbs, 'must', 'should', 'can', 'may', 'will', 'shall'].includes(
        mainVerb,
      ) &&
      hasCompleteRestrictionFinitePredicate(
        mainVerb,
        words.slice(cursor + 1).join(' '),
      )
    )
  }
  return coordinated ? false : undefined
}

function hasCompleteRestrictionMainPredicate(clause: string): boolean {
  const statement = clause.replace(/^then /, '')
  if (completeRestrictionInstructionPattern.test(statement)) return true
  if (assertedModalRightsClauseMatch(statement) !== undefined) return true
  const coordinatedRelative =
    completeCoordinatedRelativeMainPredicate(statement)
  if (coordinatedRelative !== undefined) return coordinatedRelative
  const finite =
    /^(you|we|they|it|(?:the|this|our) [a-z]+(?: [a-z]+){0,5}) (is|are|was|were|must|should|can|may|will|shall) (.+)$/.exec(
      statement,
    )
  if (!finite) return false
  const relative = finite[1].split(
    /\b(?:which|that|who|whom|whose|where|when)\b/,
  )
  if (relative.length > 1) {
    const tail = relative.at(-1)!.trim()
    const relativeState = /\b(is|are|was|were) (.+)$/.exec(tail)
    // A relative clause in the subject still needs its own completed predicate.
    if (
      !(
        relativeState &&
        !hasIncompleteRestrictionMainClause(relativeState[2]) &&
        !/\b(?:but|yet)$/.test(relativeState[2]) &&
        hasCompleteRestrictionFinitePredicate(
          relativeState[1],
          relativeState[2],
        )
      ) &&
      !/^(?:you|we|they) (?:read|review|follow|consult|check|contact)$/.test(
        tail,
      )
    )
      return false
  }
  return hasCompleteRestrictionFinitePredicate(finite[2], finite[3])
}

function hasCompleteRestrictionFinitePredicate(
  verb: string,
  tail: string,
): boolean {
  const predicate = tail.replace(restrictionPredicateModifierPattern, '')
  if (['is', 'are', 'was', 'were'].includes(verb))
    return completeRestrictionStatePattern.test(predicate)
  return (
    completeRestrictionInstructionPattern.test(predicate) ||
    (predicate.startsWith('be ') &&
      completeRestrictionStatePattern.test(predicate.slice(3)))
  )
}

function hasCompletedUseConditionMainClause(
  segment: string,
  loose: string,
): boolean {
  if (!immediateRestrictionConditionPattern.test(loose)) return false
  if (segment.length > headerContextCharacterLimit)
    throw new ClauseAnalysisLimitError()
  const clauses = segment.split(
    /[,\uFE10\uFE50\uFF0C]/,
    licenseRestrictionClauseScanLimit + 1,
  )
  if (clauses.length > licenseRestrictionClauseScanLimit)
    throw new ClauseAnalysisLimitError()
  // Coordinators keep extending the condition until a main clause is complete.
  return clauses.slice(1).some((part) => {
    const clause = normalizeHeaderLoose(part)
    if (
      /^(?:and|or|nor|but|however|yet|although|though)\b/.test(clause) ||
      hasIncompleteRestrictionMainClause(clause)
    )
      return false
    const complete = hasCompleteRestrictionMainPredicate(clause)
    if (complete && incompleteRestrictionPredicateTailPattern.test(clause))
      throw new ClauseAnalysisLimitError()
    return complete
  })
}

function hasWrappedRestrictionConditionContext(
  segment: string,
  continuation: string,
  loose = normalizeHeaderLoose(segment),
  predicate?: RegExpExecArray,
): boolean {
  const condition = /\b(?:if|unless|whether|suppose|assuming)\b/.exec(loose)
  if (!condition) return false
  const candidate = predicate ?? permittedUseSyntaxMatch(segment, loose)
  const passive = passiveRestrictionPhrasePattern.exec(loose)
  const match =
    passive && (!candidate || passive.index < candidate.index)
      ? passive
      : candidate
  if (match === undefined || condition.index >= match.index) return false
  if (hasWrappedUnassertedLicenseStatementContext(segment, continuation))
    return true
  const comma = segment.replace(/[\uFE10\uFE50\uFF0C]/g, ',').lastIndexOf(',')
  const mainClause = normalizeHeaderLoose(segment.slice(comma + 1))
  // A complete main clause cannot carry its condition into another statement.
  return (
    comma >= 0 &&
    !passiveRestrictionPhrasePattern.test(mainClause) &&
    permittedUseClauseMatch(mainClause, permittedUseClausePattern) ===
      undefined &&
    incompletePermittedUseClausePattern.test(mainClause)
  )
}

function hasActiveProjectNegationContext(prefix: string): boolean {
  const boundedPrefix = prefix
    .split(' ')
    .slice(-negatedHeaderPrefixWordLimit)
    .join(' ')
  const negation = Array.from(
    boundedPrefix.matchAll(
      /\b(?:not|never|no longer|(?:isn|aren|wasn|weren|hasn|haven|hadn) t)\b/g,
    ),
  ).at(-1)
  if (!negation) return true
  const context = boundedPrefix
    .slice(0, negation.index)
    .split(/\b(?:and|but|however|yet|although|though)\b/)
    .at(-1)!
    .trim()
  if (
    /^(?:wasn|weren|hadn) t$/.test(negation[0]) ||
    /\b(?:was|were|had)(?: been)?$/.test(context) ||
    /\b(?:will|shall|would|could|should|may|might)(?: (?:also|eventually|later|soon|still|then|therefore)){0,4}$/.test(
      context,
    ) ||
    /\b(?:going to|(?:plans?|intends?|expects?) to)$/.test(context) ||
    /\b(?:not|never|no longer|(?:isn|aren|wasn|weren|hasn|haven|hadn) t)(?: (?:be|been|being|ever|now|currently|presently)){0,4}$/.test(
      context,
    ) ||
    hasUnassertedLicenseStatementContext(boundedPrefix)
  )
    return false
  const words = context.split(' ').filter(Boolean)
  const stateStart = namedDependencyStateVerbStart(words)
  const subject =
    stateStart === undefined ? context : words.slice(0, stateStart).join(' ')
  const ownerPrefix = subject
    .replace(projectOwnedLicenseSubjectSuffixPattern, '')
    .trim()
  return (
    !isThirdPartyOwnedHeaderContext(subject) &&
    !isScopedAwayLicenseHeaderContext(subject) &&
    !isScopedAwayLicenseHeaderContext(ownerPrefix)
  )
}

function projectNegationContextText(input: string): string {
  const end = input.lastIndexOf('}') + 1
  if (end === 0) return input
  const prefix = input.slice(0, end)
  if (maskJavaScriptLiterals(prefix) === undefined) return input
  // Source predicates and names do not qualify subsequent license prose.
  const comments = sourceContainerExclusions(prefix, new Set<number>())
    .filter(
      ({ start }) =>
        prefix.startsWith('/*', start) || prefix.startsWith('//', start),
    )
    .sort((left, right) => left.start - right.start)
  const parts: string[] = []
  let copiedThrough = 0
  for (const comment of comments) {
    parts.push(
      prefix.slice(copiedThrough, comment.start).replace(/[^\r\n]/g, ' '),
      prefix.slice(comment.start, comment.end),
    )
    copiedThrough = comment.end
  }
  parts.push(
    prefix.slice(copiedThrough).replace(/[^\r\n]/g, ' '),
    input.slice(end),
  )
  return parts.join('')
}

const licenseApplicationProjectObjectPattern = new RegExp(
  `^(?:${strongProjectSubjectExpression}|(?:this|the|our) (?:source code|source file|${permissionDenialObjectNounExpression}))$`,
)
const licenseApplicationModifiers = [
  'currently',
  'presently',
  'actually',
  'explicitly',
  'itself',
  'directly',
  'ever',
]
const licenseApplicationModifierWords = new Set(licenseApplicationModifiers)
const licenseApplicationPredicateExpression = `(?:does not|doesn t)(?: (?:${licenseApplicationModifiers.join('|')})){0,6} apply to`
const licenseApplicationPredicatePattern = new RegExp(
  `\\b${licenseApplicationPredicateExpression}\\b`,
)
const licenseApplicationPredicateEndPattern = new RegExp(
  `\\b${licenseApplicationPredicateExpression}$`,
)
const affirmedLicenseDeclarationPrefixPattern = new RegExp(
  `\\b${affirmedModalPurposePrefixPattern.source.replace(/^\^/, '').replace(/\$$/, '')}(?= |$)`,
  'g',
)
const licenseDeclarationClaimPrefixPattern = new RegExp(
  `${permissionDenialClaimPrefixPattern.source.replace(/\$$/, '')}(?= |$)`,
)

function licenseApplicationObjectStart(
  words: string[],
  predicateIndex: number,
): number | undefined {
  if (predicateIndex < 0) return undefined
  if (
    !(
      matchesWordsAt(words, predicateIndex, ['does', 'not']) ||
      matchesWordsAt(words, predicateIndex, ['doesn', 't'])
    )
  )
    return undefined
  let verbIndex = predicateIndex + 2
  for (
    let count = 0;
    count < 6 && licenseApplicationModifierWords.has(words[verbIndex]);
    count += 1
  )
    verbIndex += 1
  return matchesWordsAt(words, verbIndex, ['apply', 'to'])
    ? verbIndex + 2
    : undefined
}

function licenseApplicationObjectAt(
  words: string[],
  predicateIndex: number,
): string | undefined {
  const objectStart = licenseApplicationObjectStart(words, predicateIndex)
  if (objectStart === undefined) return undefined
  // The existing project-object grammar has at most four words.
  for (let length = 4; length >= 2; length -= 1) {
    const end = objectStart + length
    if (end > words.length) continue
    const object = words.slice(objectStart, end).join(' ')
    if (!licenseApplicationProjectObjectPattern.test(object)) continue
    let tail = end
    if (['now', 'currently', 'presently'].includes(words[tail])) tail += 1
    else if (matchesWordsAt(words, tail, ['at', 'all'])) tail += 2
    if (
      tail === words.length ||
      ['if', 'unless', 'and', 'but', 'however', 'yet'].includes(words[tail])
    )
      return object
  }
  return undefined
}

function licenseDeclarationPrefixContext(prefix: string): string {
  return prefix
    .split(/\b(?:but|however|yet)\b/)
    .at(-1)!
    .replace(affirmedLicenseDeclarationPrefixPattern, '')
    .replace(/ +/g, ' ')
    .trim()
}

function licenseApplicationContext(words: string[], end: number): string {
  return licenseDeclarationPrefixContext(
    words.slice(Math.max(0, end - negatedHeaderPrefixWordLimit), end).join(' '),
  )
}

function hasNegatedLicenseDeclarationClaim(
  prefix: string,
  suffix: string,
  completeSuffix = true,
): boolean {
  const claim = Array.from(
    prefix.matchAll(new RegExp(licenseDeclarationClaimPrefixPattern, 'g')),
  ).at(-1)
  if (
    !claim ||
    /\bis (?:(?:not|never) )?(?:true|false|incorrect)\b/.test(
      prefix.slice(claim.index + claim[0].length),
    ) ||
    /\b(?:if|unless|whether|suppose|assuming)\b/.test(suffix)
  )
    return false
  const conclusion =
    /\bis ((?:(?:not|never) )?(?:true|false|incorrect))(?= (?:and|but|however|yet)\b|$)/.exec(
      suffix,
    )
  return (
    conclusion !== null &&
    ['false', 'incorrect', 'not true'].includes(conclusion[1]) &&
    (completeSuffix || conclusion.index + conclusion[0].length < suffix.length)
  )
}

function hasActiveLicenseApplicationContext(
  words: string[],
  aliasIndex: number,
  predicateIndex: number,
): boolean {
  const prefix = licenseApplicationContext(words, aliasIndex)
  const claimPrefix = words
    .slice(
      Math.max(0, predicateIndex - negatedHeaderPrefixWordLimit),
      predicateIndex,
    )
    .join(' ')
  const objectStart = licenseApplicationObjectStart(words, predicateIndex)
  if (objectStart === undefined) return false
  const suffix = words
    .slice(objectStart, objectStart + negatedHeaderPrefixWordLimit)
    .join(' ')
  if (
    hasNegatedLicenseDeclarationClaim(
      claimPrefix,
      suffix,
      objectStart + negatedHeaderPrefixWordLimit >= words.length,
    )
  )
    return false
  return (
    !hasUnassertedLicenseStatementContext(prefix) &&
    !hasHistoricalLicenseLabelContext(prefix) &&
    !isScopedAwayLicenseHeaderContext(prefix) &&
    !isThirdPartyOwnedHeaderContext(prefix) &&
    hasActiveProjectNegationContext(
      licenseApplicationContext(words, predicateIndex + 2),
    )
  )
}

function hasNegatedLicenseApplication(
  words: string[],
  aliasIndex: number,
  aliasLength: number,
  activeOnly: boolean,
): boolean {
  let predicateIndex = aliasIndex + aliasLength
  if (['license', 'licence'].includes(words[predicateIndex]))
    predicateIndex += 1
  return (
    licenseApplicationObjectAt(words, predicateIndex) !== undefined &&
    (!activeOnly ||
      hasActiveLicenseApplicationContext(words, aliasIndex, predicateIndex))
  )
}

function* negatedLicenseWordLines(input: string): Generator<string[]> {
  const lines = licenseLabelContextLines(projectNegationContextText(input))
  for (const line of lines) {
    const words = aliasWords(line)
    if (
      words.some((word) =>
        /^(?:neither|no|nor|not|never|isn|aren|wasn|weren|hasn|haven|hadn|doesn)$/.test(
          word,
        ),
      )
    )
      yield words
  }
}

function hasNegatedLicenseWordsInLines(
  lines: Iterable<string[]>,
  targetWords: string[],
  licenseAliasWords: string[][],
  activeOnly = true,
): boolean {
  for (const words of lines) {
    for (let index = 0; index < words.length; index += 1) {
      if (!matchesWordsAt(words, index, targetWords)) continue
      if (
        hasNegatedLicenseApplication(
          words,
          index,
          targetWords.length,
          activeOnly,
        )
      )
        return true
      const targetAndSuffix = licenseWordsBeforeIndependentClause(
        words.slice(index),
      )
      if (
        !matchesHeaderAlias(targetAndSuffix, targetWords, licenseAliasWords) ||
        (activeOnly &&
          hasUnassertedLicenseStatementContext(
            targetAndSuffix.slice(targetWords.length).join(' '),
          ))
      )
        continue
      const prefix = words.slice(0, index).join(' ')
      if (
        (hasNegatedLicenseHeaderPrefix(prefix) ||
          hasNegatedLicenseListPrefix(prefix, licenseAliasWords) ||
          hasNegatedLicenseAdjective(words, index, targetWords.length)) &&
        (!activeOnly || hasActiveProjectNegationContext(prefix))
      )
        return true
    }
  }
  return false
}

function hasNegatedLicenseWordsInText(
  input: string,
  targetWords: string[],
  licenseAliasWords: string[][],
  activeOnly = true,
): boolean {
  return hasNegatedLicenseWordsInLines(
    negatedLicenseWordLines(input),
    targetWords,
    licenseAliasWords,
    activeOnly,
  )
}

function projectNegationContextSegments(input: string): string[] {
  const context = projectNegationContextText(input)
  const ranges = bodyTextSegmentRanges(context)
  const segments = ranges.map((range) => range.text)
  if (segments.length < 2) return segments
  if (
    /\bapply\b/i.test(context) &&
    /\b(?:does|doesn['\u2019]t)\b/i.test(context) &&
    licenseApplicationPredicatePattern.test(normalizeHeaderLoose(context))
  )
    return wrappedRestrictionTailSegments(context, true)
  return ranges.some((range, index) => {
    const next = ranges[index + 1]
    if (!next) return false
    const gap = context
      .slice(range.start + range.text.length, next.start)
      .replace(/\r\n?/g, '\n')
    if (!/^[\t ]*\n[\t ]*$/.test(gap)) return false
    const loose = normalizeHeaderLoose(range.text)
    const nextLoose = normalizeHeaderLoose(next.text)
    return (
      hasWrappedUnassertedLicenseStatementContext(range.text, next.text) ||
      hasWrappedUnassertedLicenseStatementContext(next.text) ||
      projectOwnedLicenseSubjectSuffixPattern.test(loose) ||
      isScopedAwayLicenseHeaderContext(loose) ||
      hasWrappedScopedLicenseSubject(range.text, next.text) ||
      restrictiveTailSubjectDeterminers.has(loose) ||
      hasNegatedLicenseHeaderPrefix(loose) ||
      (hasStrongProjectNegationSubject(range.text) &&
        /^(?:be|been|being|licen[cs]ed|released|distributed|made available|available|under)\b/.test(
          nextLoose,
        ))
    )
  })
    ? wrappedRestrictionTailSegments(context, true)
    : segments
}

function hasNegatedLicenseWordsInProjectText(
  input: string,
  targetWords: string[],
  licenseAliasWords: string[][],
  segments = projectNegationContextSegments(input),
): boolean {
  let previousSegmentCarriesThirdParty = false

  for (const segment of segments) {
    const carriesThirdParty =
      previousSegmentCarriesThirdParty ||
      hasThirdPartyBodyContextSegment(segment)
    if (carriesThirdParty && !hasStrongProjectNegationSubject(segment)) {
      previousSegmentCarriesThirdParty = true
      continue
    }

    if (hasNegatedLicenseWordsInText(segment, targetWords, licenseAliasWords)) {
      return true
    }

    if (hasThirdPartyBodyContextSegment(segment)) {
      previousSegmentCarriesThirdParty = true
    } else if (
      !isTransparentLicenseDocumentSegment(segment) &&
      !(
        previousSegmentCarriesThirdParty &&
        isStandaloneLicenseLabelSegment(segment)
      )
    ) {
      previousSegmentCarriesThirdParty = false
    }
  }

  return false
}

function hasUnresolvedProjectLicenseNegation(
  input: string,
  licenseId: string,
  targetWords: string[],
  aliases: HeaderAlias[],
  licenseAliasWords: string[][],
): boolean {
  const segments = projectNegationContextSegments(input)
  let previousSegmentCarriesThirdParty = false
  let isNegated = false

  for (const segment of segments) {
    let projectHeaderMatches: CurrentProjectNamedHeaderMatch[] | undefined
    const getProjectHeaderMatches = (): CurrentProjectNamedHeaderMatch[] =>
      (projectHeaderMatches ??= currentProjectNamedHeaderMatches(
        segment,
        aliases,
        licenseAliasWords,
      ).filter((match) => match.licenseId === licenseId))
    const carriesThirdParty =
      previousSegmentCarriesThirdParty ||
      hasThirdPartyBodyContextSegment(segment)
    let hasExplicitProjectHeader = false
    if (carriesThirdParty && !hasStrongProjectNegationSubject(segment)) {
      hasExplicitProjectHeader = getProjectHeaderMatches().some(
        (match) => match.hasExplicitProjectSubject,
      )
      if (!hasExplicitProjectHeader) {
        previousSegmentCarriesThirdParty = true
        continue
      }
    }

    if (hasNegatedLicenseWordsInText(segment, targetWords, licenseAliasWords)) {
      isNegated = true
    } else if (isNegated) {
      isNegated = getProjectHeaderMatches().length === 0
    }

    if (hasExplicitProjectHeader) {
      previousSegmentCarriesThirdParty = false
    } else if (hasThirdPartyBodyContextSegment(segment)) {
      previousSegmentCarriesThirdParty = true
    } else if (
      !isTransparentLicenseDocumentSegment(segment) &&
      !(
        previousSegmentCarriesThirdParty &&
        isStandaloneLicenseLabelSegment(segment)
      )
    ) {
      previousSegmentCarriesThirdParty = false
    }
  }

  return isNegated
}

function withoutProjectNegatedNamedResults(
  input: string,
  results: MatchResult[],
  licenses: LicenseEntry[],
): MatchResult[] {
  if (results.length === 0) return results
  const normalizedInput = normalizeStrict(input)
  const aliases = getHeaderAliases(licenses)
  const licenseAliasWords = aliases.map((alias) => alias.words)
  const negatedIds = new Set(
    aliases
      .filter(
        (alias) =>
          results.some((result) => result.licenseId === alias.licenseId) &&
          hasUnresolvedProjectLicenseNegation(
            normalizedInput,
            alias.licenseId,
            alias.words,
            aliases,
            licenseAliasWords,
          ),
      )
      .map((alias) => alias.licenseId),
  )
  return results.filter((result) => !negatedIds.has(result.licenseId))
}

function isNegatedRestrictiveLicenseTerm(line: string, index: number): boolean {
  const prefixWords = line
    .slice(Math.max(0, index - 80), index)
    .trim()
    .split(' ')
    .filter(Boolean)

  return (
    hasDirectRestrictiveNegator(prefixWords) ||
    hasCoordinatedRestrictiveNegator(prefixWords) ||
    hasEnumeratedRestrictiveNegator(prefixWords)
  )
}

function hasDirectRestrictiveNegator(words: string[]): boolean {
  const directEnd = skipOptionalArticleBefore(words.length, words)
  const beforeTerm = words.slice(0, directEnd)
  return endsWithRestrictiveNegator(beforeTerm) || endsWithNor(beforeTerm)
}

function hasCoordinatedRestrictiveNegator(words: string[]): boolean {
  const connectorIndex = skipOptionalArticleBefore(words.length, words) - 1
  if (connectorIndex < 1) return false

  const connector = words[connectorIndex]
  if (connector !== 'or' && connector !== 'nor') return false

  const firstTermStart = previousTermStart(connectorIndex, words)
  if (firstTermStart < 0) return false

  return endsWithRestrictiveNegator(words.slice(0, firstTermStart))
}

function hasEnumeratedRestrictiveNegator(words: string[]): boolean {
  const negatorEnd = lastRestrictiveNegatorEnd(words)
  return (
    negatorEnd >= 0 &&
    containsOnlyRestrictiveTermsAndConnectors(words.slice(negatorEnd))
  )
}

function lastRestrictiveNegatorEnd(words: string[]): number {
  for (let endIndex = words.length; endIndex > 0; endIndex -= 1) {
    const beforeTerm = words.slice(0, endIndex)
    if (endsWithRestrictiveNegator(beforeTerm) || endsWithNor(beforeTerm)) {
      return endIndex
    }
  }
  return -1
}

function containsOnlyRestrictiveTermsAndConnectors(words: string[]): boolean {
  let index = 0
  let hasTerm = false
  while (index < words.length) {
    const connector = words[index]
    if (connector === 'and' || connector === 'or' || connector === 'nor') {
      index += 1
      continue
    }

    const termLength = restrictiveTermLengthAt(words, index)
    if (termLength === 0) return false
    hasTerm = true
    index += termLength
  }
  return hasTerm
}

function previousTermStart(endIndex: number, words: string[]): number {
  const lastIndex = skipOptionalArticleBefore(endIndex, words) - 1
  if (lastIndex < 0) return -1
  for (
    let startIndex = Math.max(0, lastIndex - 1);
    startIndex <= lastIndex;
    startIndex += 1
  ) {
    const termLength = restrictiveTermLengthAt(words, startIndex)
    if (termLength > 0 && startIndex + termLength - 1 === lastIndex) {
      return startIndex
    }
  }
  return -1
}

function restrictiveTermLengthAt(words: string[], index: number): number {
  const firstWord = words[index]?.replace(/[,;:]+$/, '')
  const secondWord = words[index + 1]?.replace(/[,;:]+$/, '')
  if (
    firstWord === 'proprietary' ||
    firstWord === 'confidential' ||
    firstWord === 'nondisclosure'
  )
    return 1
  if (firstWord === 'closed' && secondWord === 'source') return 2
  if (firstWord === 'non' && secondWord === 'disclosure') return 2
  return 0
}

function skipOptionalArticleBefore(endIndex: number, words: string[]): number {
  const previous = words[endIndex - 1]
  return previous === 'a' || previous === 'an' || previous === 'the'
    ? endIndex - 1
    : endIndex
}

function endsWithRestrictiveNegator(words: string[]): boolean {
  const last = words[words.length - 1]
  if (
    last === 'not' ||
    last === 'never' ||
    last === 'neither' ||
    last === 'non'
  )
    return true
  return words[words.length - 2] === 'no' && last === 'longer'
}

function endsWithNor(words: string[]): boolean {
  return words[words.length - 1] === 'nor'
}

function hasSkippedUnknownHeaderContext(
  loose: string,
  headerIndex: number,
): boolean {
  const contextPrefix = loose
    .slice(Math.max(0, headerIndex - 240), headerIndex)
    .trim()
  const isRelicenseHeader = isRelicenseHeaderText(loose.slice(headerIndex))
  return (
    /\bnot(?: (?:now|currently|presently|yet|ever|really|actually|explicitly|itself|directly|in|any|sense)){0,6}$/.test(
      contextPrefix,
    ) ||
    /\bno (?:(?:part|portion) of )?(?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application|source|code|work)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application)|(?:file|files|code|source|software|component|module|project|work)|(?:external )?(?:dependency|dependencies|component|module|library|package|parser|helper|tool|asset|assets|font|fonts|plugin|extension|add on|addon))(?: (?:is|are|was|were|has|have|had|can|will|be|been|being|now|currently|presently|yet|ever|actually|explicitly|itself|directly)){1,8}$/.test(
      contextPrefix,
    ) ||
    noThirdPartyHeaderSubjectNegationPattern.test(contextPrefix) ||
    /\b(?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application)) (?:has|have|uses|use|includes|include|bundles|bundle|vendors|vendor|contains|contain)?(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,4} no (?:external )?(?:(?:parser|helper|plugin|extension|add on|addon) )?(?:dependency|dependencies|component|module|library|package|parser|helper|tool|asset|assets|font|fonts|plugin|extension|add on|addon)(?: (?!and\b|or\b|but\b|the\b|this\b|these\b|those\b|our\b|project\b|codebase\b|software\b|package\b|repository\b|repo\b|library\b|program\b|application\b|code\b|source\b|files\b|is\b|are\b|was\b|were\b|has\b|have\b)[a-z0-9<>]+){0,4}$/.test(
      contextPrefix,
    ) ||
    /\bnone(?: (?:of them|now|currently|presently|yet|ever|actually|explicitly)){0,4} (?:is|are|was|were|has|have|had|can|will|be|been|being)$/.test(
      contextPrefix,
    ) ||
    /\bnor (?:(?:is|are)(?: it| they)?|(?:can|will|should|would|could) (?:it|they) be)$/.test(
      contextPrefix,
    ) ||
    /\bnor (?:(?:is|are)(?: the)? (?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application)|(?:main|primary) (?:project )?(?:source|code|software|package|library|program|application|repository|repo|files))|(?:has|have) (?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application)) been|(?:can|will) (?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application)) be)$/.test(
      contextPrefix,
    ) ||
    /\bnot(?: (?:now|currently|presently|yet|ever|really|actually|explicitly|itself|directly)){0,4} nor(?: ever)?$/.test(
      contextPrefix,
    ) ||
    /\bnot(?: (?:now|currently|presently|yet|ever|really|actually|explicitly|itself|directly|in|any|sense)){0,6} or(?: (?:now|currently|presently|yet|ever|really|actually|explicitly)){0,2}$/.test(
      contextPrefix,
    ) ||
    /\b(?:not going to be|not(?: [a-z0-9]+){0,3} never will be|never will be)$/.test(
      contextPrefix,
    ) ||
    /\bnot(?: (?:now|currently|presently|yet|ever|really|actually|explicitly|itself|directly)){0,4} be$/.test(
      contextPrefix,
    ) ||
    /\bneither (?:(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application))(?: [a-z0-9]+){0,8} nor (?:its [a-z0-9]+|(?:this|the) (?:project|codebase|software|package|repository|repo|library|program|application)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application))(?: [a-z0-9]+){0,8} (?:is|are)$/.test(
      contextPrefix,
    ) ||
    /\b(?:was|were|had been)(?: (?:previously|formerly|originally|initially|first|once|also)){1,4}$/.test(
      contextPrefix,
    ) ||
    /\b(?:was|were|had been)(?: (?:previously|formerly|originally|initially|first|once|also)){1,4} (?:released|distributed|published)(?: [a-z0-9]+){0,4} and$/.test(
      contextPrefix,
    ) ||
    /\b(?:never(?: be| been| being)?|neither|no longer(?: be| been| being)?|without being|by no means(?: now| currently| presently| yet| ever| really| actually| explicitly)?|under no circumstances|previously(?: been)?|formerly(?: been)?|originally(?: been)?|initially(?: been)?|first(?: been)?|once(?: been)?|used to be(?: [a-z0-9]+){0,6})$/.test(
      contextPrefix,
    ) ||
    (!isRelicenseHeader && /\b(?:had been|was|were)$/.test(contextPrefix)) ||
    /\b(?:isn|aren|wasn|weren|hasn|haven|hadn|shouldn|wouldn|couldn|mustn) t(?: (?:now|currently|presently|yet|ever|really|actually|explicitly|itself|directly)){0,4}(?: be| been| being)?$/.test(
      contextPrefix,
    ) ||
    /\b(?:cannot|can not|can t|won t)(?: (?:now|currently|presently|yet|ever|really|actually|explicitly)){0,4} be$/.test(
      contextPrefix,
    )
  )
}

function hasThirdPartyUnknownHeaderContext(
  loose: string,
  headerIndex: number,
  licenseAliasWords: string[][],
): boolean {
  const contextPrefix = loose
    .slice(Math.max(0, headerIndex - 240), headerIndex)
    .trim()
  return (
    isThirdPartyOwnedHeaderContext(
      licenseHeaderContext(loose, headerIndex, licenseAliasWords),
    ) ||
    hasCarriedThirdPartyHeaderContext(loose, headerIndex, licenseAliasWords) ||
    /\b(?:third party|bundled|vendored|external|included|embedded)(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,8} (?:helper|dependency|component|module|library|package|parser|tool|asset|assets|font|fonts|plugin|extension|add on|addon)(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,10} (?:continues to be|continue to be|is still|are still|has since been|is|are|was|were|has|have|remains|remain)$/.test(
      contextPrefix,
    ) ||
    /\b(?:the|a|an|this|that|these|those|each|every|any)? ?(?:external )?(?:dependency|dependencies)(?! (?:free|less)\b)(?: (?!and\b|or\b|but\b|is\b|are\b|was\b|were\b|has\b|have\b|had\b|be\b|been\b|being\b)[a-z0-9<>]+){0,10} (?:continues to be|continue to be|is still|are still|has since been|is|are|was|were|has|have|remains|remain)$/.test(
      contextPrefix,
    )
  )
}

function wordsAfterLicenseHeader(
  input: string,
  licenseAliasWords: string[][],
  aliases?: HeaderAlias[],
  licenses?: LicenseEntry[],
): string[] | undefined {
  const loose = normalizeHeaderLoose(input)
  const words = loose.split(' ').filter(Boolean).length
  const headerPattern = resetLicenseHeaderPattern(
    wordsAfterLicenseHeaderPattern,
  )
  let fallbackWords: string[] | undefined
  let labelMatch: ReturnType<typeof licenseLabelLineMatch> | undefined
  if (aliases && hasLicenseLabelDeclarationLine(input)) {
    labelMatch = licenseLabelLineMatch(input, licenseAliasWords, aliases, {
      licenses,
    })
    if (
      labelMatch &&
      hasThirdPartyLicenseLabelFullBodyContextForAliases(
        labelMatch.suffix,
        aliases,
      )
    ) {
      return labelMatch.words
    }
  }
  let skippedNegatedHeader = false
  let skippedThirdPartyHeader = false
  let match: RegExpExecArray | null

  while ((match = headerPattern.exec(loose))) {
    const inputWords = wordsAfterHeaderMatch(
      loose,
      match.index + match[0].length,
    )
    if (!hasPotentialHeaderAlias(inputWords, licenseAliasWords)) {
      if (isAdjectiveLicenseHeaderPrefix(match[0])) continue
      if (match[0].startsWith('subject to ')) continue
      if (hasSkippedUnknownHeaderContext(loose, match.index)) {
        skippedNegatedHeader = true
        continue
      }
      if (
        hasThirdPartyUnknownHeaderContext(loose, match.index, licenseAliasWords)
      ) {
        skippedThirdPartyHeader = true
        continue
      }
      if (
        hasLaterSupersedingCurrentLicenseHeader(inputWords) ||
        (isGenericUnderLicenseHeaderPrefix(match[0]) &&
          hasLaterCurrentLicenseHeader(inputWords))
      )
        continue
      return undefined
    }

    if (
      hasNegatedLicenseHeaderContext(
        loose,
        match.index,
        licenseAliasWords,
        input,
      )
    ) {
      skippedNegatedHeader = true
      continue
    }
    if (
      hasRestrictiveLicenseHeaderPrefix(loose, match.index) &&
      !hasAffirmativeProjectHeaderContext(loose, match.index, licenseAliasWords)
    ) {
      skippedNegatedHeader = true
      continue
    }
    const headerContext = licenseHeaderContext(
      loose,
      match.index,
      licenseAliasWords,
    )
    if (isScopedAwayLicenseHeaderContext(headerContext)) {
      skippedThirdPartyHeader = true
      continue
    }
    const hasImmediateProjectSubject = hasImmediateProjectHeaderSubject(
      loose,
      match.index,
      match[0],
      input,
    )
    const isThirdPartyOwnedHeader =
      !hasImmediateProjectSubject &&
      isThirdPartyOwnedHeaderContext(headerContext)
    const isLeadingHeader = match.index === 0
    if (
      isThirdPartyOwnedHeader &&
      hasProjectHeaderContext(headerContext) &&
      hasLaterProjectHeaderContext(inputWords)
    )
      continue
    if (!isThirdPartyOwnedHeader && hasLaterCurrentLicenseHeader(inputWords))
      continue
    if (
      hasCurrentLicenseHeaderContext(
        loose,
        match.index,
        licenseAliasWords,
        match[0],
        input,
        headerContext,
      )
    )
      return inputWords
    if (
      skippedNegatedHeader &&
      hasAffirmativeProjectHeaderContext(loose, match.index, licenseAliasWords)
    )
      return inputWords
    if (
      (words <= 24 ||
        isLeadingHeader ||
        hasSourceHeaderPreamble(loose, match.index)) &&
      !skippedNegatedHeader &&
      !skippedThirdPartyHeader &&
      !fallbackWords &&
      !isThirdPartyOwnedHeader &&
      (hasImmediateProjectSubject ||
        !hasCarriedThirdPartyHeaderContext(
          loose,
          match.index,
          licenseAliasWords,
        ))
    )
      fallbackWords = inputWords
  }

  if (labelMatch && !fallbackWords) fallbackWords = labelMatch.words

  return fallbackWords
}

function matchesWordsAt(
  inputWords: string[],
  index: number,
  words: string[],
): boolean {
  return words.every((word, offset) => inputWords[index + offset] === word)
}

function licenseOperandStartIndex(inputWords: string[], index: number): number {
  let operandIndex = index
  if (inputWords[operandIndex] === 'it' || inputWords[operandIndex] === 'they')
    operandIndex += 1
  if (inputWords[operandIndex] === 'also') operandIndex += 1
  if (
    (inputWords[operandIndex] === 'is' ||
      inputWords[operandIndex] === 'are' ||
      inputWords[operandIndex] === 'was' ||
      inputWords[operandIndex] === 'were') &&
    inputWords[operandIndex + 1] === 'also'
  ) {
    operandIndex += 2
  } else if (
    inputWords[operandIndex] === 'is' ||
    inputWords[operandIndex] === 'are' ||
    inputWords[operandIndex] === 'was' ||
    inputWords[operandIndex] === 'were'
  ) {
    operandIndex += 1
  } else if (
    (inputWords[operandIndex] === 'has' ||
      inputWords[operandIndex] === 'have' ||
      inputWords[operandIndex] === 'had') &&
    inputWords[operandIndex + 1] === 'been'
  ) {
    operandIndex += 2
  }
  if (inputWords[operandIndex] === 'also') operandIndex += 1
  if (
    (inputWords[operandIndex] === 'licensed' ||
      inputWords[operandIndex] === 'licenced' ||
      inputWords[operandIndex] === 'relicensed' ||
      inputWords[operandIndex] === 'relicenced' ||
      inputWords[operandIndex] === 'released' ||
      inputWords[operandIndex] === 'distributed') &&
    inputWords[operandIndex + 1] === 'under'
  )
    operandIndex += 2
  else if (inputWords[operandIndex] === 'under') operandIndex += 1
  if (inputWords[operandIndex] === 'the') operandIndex += 1
  if (inputWords[operandIndex] === 'terms') {
    if (inputWords[operandIndex + 1] === 'of') {
      operandIndex += 2
    } else if (
      inputWords[operandIndex + 1] === 'and' &&
      inputWords[operandIndex + 2] === 'conditions' &&
      inputWords[operandIndex + 3] === 'of'
    ) {
      operandIndex += 4
    }
    if (inputWords[operandIndex] === 'the') operandIndex += 1
  }
  return operandIndex
}

function hasLicenseOperandAt(
  inputWords: string[],
  index: number,
  licenseAliasWords: string[][],
): boolean {
  const operandIndex = licenseOperandStartIndex(inputWords, index)
  return licenseAliasWords.some((words) =>
    matchesWordsAt(inputWords, operandIndex, words),
  )
}

function hasLicenseOperand(
  inputWords: string[],
  index: number,
  licenseAliasWords: string[][],
): boolean {
  const operator = inputWords[index]
  const lookahead = inputWords.slice(index + 1, index + 8)
  if (operator === 'and' && lookahead[0] === 'or') return true
  if (
    operator === 'or' &&
    lookahead.includes('later') &&
    (lookahead.includes('version') || lookahead[0] === 'later')
  )
    return true
  if (
    (operator === 'and' || operator === 'or') &&
    lookahead.includes('compatible') &&
    (lookahead.includes('terms') || lookahead.includes('license'))
  )
    return true

  if (
    (operator === 'and' || operator === 'or') &&
    inputWords[index + 1] === 'is' &&
    inputWords[index + 2] === 'instead'
  )
    return false
  return hasLicenseOperandAt(inputWords, index + 1, licenseAliasWords)
}

function hasAdditionalLicenseHeader(
  inputWords: string[],
  index: number,
  licenseAliasWords: string[][],
): boolean {
  const operandIndex = licenseOperandStartIndex(inputWords, index)
  return (
    operandIndex !== index &&
    licenseAliasWords.some((words) =>
      matchesWordsAt(inputWords, operandIndex, words),
    )
  )
}

function hasCompoundLicenseConnector(
  inputWords: string[],
  index: number,
  licenseAliasWords: string[][],
): boolean {
  const word = inputWords[index]
  if (word === 'but') {
    let operandIndex = index + 1
    if (
      inputWords[operandIndex] === 'is' ||
      inputWords[operandIndex] === 'are' ||
      inputWords[operandIndex] === 'was' ||
      inputWords[operandIndex] === 'were'
    )
      operandIndex += 1
    if (inputWords[operandIndex] === 'also') operandIndex += 1
    return (
      hasAdditionalLicenseHeader(inputWords, operandIndex, licenseAliasWords) ||
      hasLicenseOperandAt(inputWords, operandIndex, licenseAliasWords)
    )
  }
  if (
    word === 'as' &&
    inputWords[index + 1] === 'well' &&
    inputWords[index + 2] === 'as'
  ) {
    return (
      hasAdditionalLicenseHeader(inputWords, index + 3, licenseAliasWords) ||
      hasLicenseOperandAt(inputWords, index + 3, licenseAliasWords)
    )
  }
  if (word === 'plus') {
    return (
      hasAdditionalLicenseHeader(inputWords, index + 1, licenseAliasWords) ||
      hasLicenseOperandAt(inputWords, index + 1, licenseAliasWords)
    )
  }
  if (
    (word === 'together' || word === 'along') &&
    inputWords[index + 1] === 'with'
  ) {
    return (
      hasAdditionalLicenseHeader(inputWords, index + 2, licenseAliasWords) ||
      hasLicenseOperandAt(inputWords, index + 2, licenseAliasWords)
    )
  }
  return false
}

function isBenignLicenseDocumentReference(words: string[]): boolean {
  if (
    ['text', 'file', 'notice', 'copy', 'document', 'documents'].includes(
      words[0],
    )
  )
    return true
  if (words[0] === 'is' && words[1] === 'included' && words[2] === 'below')
    return true
  if (
    words[0] === 'can' &&
    words[1] === 'be' &&
    words[2] === 'found' &&
    words[3] === 'below'
  )
    return true
  if (words[0] === 'appears' && words[1] === 'below') return true
  return words[0] === 'follows'
}

function hasLicenseLikeOperand(inputWords: string[], index: number): boolean {
  const word = inputWords[index]
  if (word !== 'and' && word !== 'or') return false
  if (inputWords[index + 1] === 'is' && inputWords[index + 2] === 'instead')
    return false

  const lookahead = inputWords.slice(index + 1, index + 8)
  const licenseWordIndex = lookahead.findIndex((word) =>
    ['license', 'licenses', 'licence', 'licences'].includes(word),
  )
  if (lookahead.includes('commercial') && lookahead.includes('terms'))
    return true
  if (licenseWordIndex < 0) return false
  if (
    word === 'and' &&
    isBenignLicenseDocumentReference(lookahead.slice(licenseWordIndex + 1))
  )
    return false
  return true
}

function isBlockedHeaderOperator(
  inputWords: string[],
  index: number,
  licenseAliasWords: string[][],
): boolean {
  const word = inputWords[index]
  if (word === 'except' && isBenignComplianceTail(inputWords, index)) {
    return false
  }
  return (
    ((word === 'and' || word === 'or') &&
      (hasLicenseOperand(inputWords, index, licenseAliasWords) ||
        hasLicenseLikeOperand(inputWords, index))) ||
    hasCompoundLicenseConnector(inputWords, index, licenseAliasWords) ||
    word === 'exception' ||
    word === 'exceptions' ||
    word === 'except' ||
    word === 'unless' ||
    word === 'classpath' ||
    word === 'llvm' ||
    word === 'compatible' ||
    word === 'compatibility'
  )
}

function benignWithQualifierTailStart(
  inputWords: string[],
  index: number,
): number | undefined {
  if (inputWords[index] !== 'with') return undefined
  if (
    inputWords[index + 1] === 'no' &&
    (inputWords[index + 2] === 'warranty' ||
      inputWords[index + 2] === 'warranties')
  )
    return index + 3
  if (
    inputWords[index + 1] === 'no' &&
    (inputWords[index + 2] === 'restriction' ||
      inputWords[index + 2] === 'restrictions')
  )
    return index + 3
  if (
    inputWords[index + 1] === 'no' &&
    inputWords[index + 2] === 'restrictive' &&
    (inputWords[index + 3] === 'term' || inputWords[index + 3] === 'terms')
  )
    return index + 4
  if (
    inputWords[index + 1] === 'all' &&
    inputWords[index + 2] === 'source' &&
    inputWords[index + 3] === 'files' &&
    inputWords[index + 4] === 'included'
  )
    return index + 5
  if (
    inputWords[index + 1] === 'the' &&
    inputWords[index + 2] === 'following' &&
    inputWords[index + 3] === 'copyright' &&
    inputWords[index + 4] === 'notice'
  )
    return index + 5
  return undefined
}

function isBenignWithQualifier(inputWords: string[], index: number): boolean {
  return benignWithQualifierTailStart(inputWords, index) !== undefined
}

function isBlockedWithQualifier(inputWords: string[], index: number): boolean {
  return (
    inputWords[index] === 'with' && !isBenignWithQualifier(inputWords, index)
  )
}

function hasBlockedBenignWithTail(
  inputWords: string[],
  index: number,
  licenseAliasWords: string[][],
): boolean {
  const tailStart = benignWithQualifierTailStart(inputWords, index)
  if (tailStart === undefined) return false
  if (hasRestrictiveLicenseTail(inputWords, tailStart)) return true
  const tailEnd = Math.min(inputWords.length, tailStart + 8)
  for (let tailIndex = tailStart; tailIndex < tailEnd; tailIndex += 1) {
    if (
      isRestrictiveLicenseTail(inputWords, tailIndex) ||
      hasAdditionalLicenseHeader(inputWords, tailIndex, licenseAliasWords) ||
      hasCompoundLicenseConnector(inputWords, tailIndex, licenseAliasWords) ||
      isBlockedHeaderOperator(inputWords, tailIndex, licenseAliasWords)
    )
      return true
  }
  return false
}

function isBenignLicenseDocumentTail(
  inputWords: string[],
  index: number,
): boolean {
  let licenseIndex = index
  if (inputWords[licenseIndex] === 'the') licenseIndex += 1
  if (
    !['license', 'licenses', 'licence', 'licences'].includes(
      inputWords[licenseIndex],
    )
  )
    return false
  return isBenignLicenseDocumentReference(inputWords.slice(licenseIndex + 1))
}

function isBenignCommercialSupportTail(
  inputWords: string[],
  index: number,
): boolean {
  return (
    inputWords[index] === 'commercial' &&
    ['support', 'services'].includes(inputWords[index + 1])
  )
}

function isBenignForTail(inputWords: string[], index: number): boolean {
  const nextWord = inputWords[index + 1]
  if (nextWord === 'details' || nextWord === 'detail') return true
  if (
    nextWord === 'more' &&
    (inputWords[index + 2] === 'details' ||
      inputWords[index + 2] === 'information')
  )
    return true
  if (
    nextWord === 'the' &&
    inputWords[index + 2] === 'license' &&
    ['text', 'file', 'notice'].includes(inputWords[index + 3])
  )
    return true
  if (isBenignCommercialSupportTail(inputWords, index + 1)) return true
  return (
    nextWord === 'license' &&
    ['text', 'file', 'notice'].includes(inputWords[index + 2])
  )
}

function hasLaterLicenseReference(
  inputWords: string[],
  index: number,
  licenseAliasWords: string[][],
): boolean {
  const tailEnd = Math.min(
    inputWords.length,
    index + restrictiveTailWindowWords,
  )
  for (let tailIndex = index; tailIndex < tailEnd; tailIndex += 1) {
    if (
      hasAdditionalLicenseHeader(inputWords, tailIndex, licenseAliasWords) ||
      hasLicenseOperandAt(inputWords, tailIndex, licenseAliasWords)
    )
      return true
  }
  return false
}

function isBenignCopyrightTail(
  inputWords: string[],
  index: number,
  licenseAliasWords: string[][],
): boolean {
  return (
    inputWords[index] === 'copyright' &&
    (inputWords[index + 1] === '<year>' || !inputWords[index + 1]) &&
    !hasRestrictiveLicenseTail(inputWords, index + 2) &&
    !hasLaterLicenseReference(inputWords, index + 2, licenseAliasWords)
  )
}

function isBenignProvidedThatTail(
  inputWords: string[],
  index: number,
): boolean {
  if (inputWords[index] !== 'provided' || inputWords[index + 1] !== 'that') {
    return false
  }
  const tail = inputWords.slice(index + 2, index + 16)
  return (
    tail.includes('copyright') &&
    tail.includes('notice') &&
    (tail.includes('permission') ||
      tail.includes('license') ||
      tail.includes('licence')) &&
    (tail.includes('appear') ||
      tail.includes('appears') ||
      tail.includes('include') ||
      tail.includes('included') ||
      tail.includes('retain') ||
      tail.includes('retained') ||
      tail.includes('preserve') ||
      tail.includes('preserved'))
  )
}

function isBenignLicenseDocumentBoundary(
  inputWords: string[],
  index: number,
): boolean {
  let licenseIndex = index
  if (inputWords[licenseIndex] === 'the') licenseIndex += 1
  if (
    !['license', 'licenses', 'licence', 'licences'].includes(
      inputWords[licenseIndex],
    )
  )
    return false
  return (
    isBenignLicenseDocumentReference(inputWords.slice(licenseIndex + 1)) ||
    (inputWords[licenseIndex + 1] === 'for' &&
      isBenignForTail(inputWords, licenseIndex + 1))
  )
}

function isRestrictiveTailScanBoundary(
  inputWords: string[],
  index: number,
): boolean {
  if (inputWords[index] === 'see') {
    return isBenignLicenseDocumentBoundary(inputWords, index + 1)
  }
  return (
    isBenignLicenseDocumentBoundary(inputWords, index) ||
    (inputWords[index] === 'for' && isBenignForTail(inputWords, index))
  )
}

function isBenignComplianceTail(inputWords: string[], index: number): boolean {
  const tail = inputWords.slice(index, index + 8)
  if (
    tail[0] !== 'except' ||
    tail[1] !== 'in' ||
    tail[2] !== 'compliance' ||
    tail[3] !== 'with'
  )
    return false
  const licenseIndex = 4
  if (['the', 'this'].includes(tail[licenseIndex])) {
    return ['license', 'licence'].includes(tail[licenseIndex + 1])
  }
  return ['license', 'licence'].includes(tail[licenseIndex])
}

function hasBenignComplianceTail(inputWords: string[], index: number): boolean {
  const tailEnd = Math.min(
    inputWords.length,
    index + restrictiveTailWindowWords,
  )
  for (let tailIndex = index; tailIndex < tailEnd; tailIndex += 1) {
    if (isBenignComplianceTail(inputWords, tailIndex)) return true
  }
  return false
}

const restrictiveTailWindowWords = 256
const restrictionSubjectConnectorPattern =
  '(?:(?:and|but|however|though|although)\\s+)*'
const restrictionSubjectArticlePattern = '(?:(?:a|an|the|this|that)\\s+)?'
const unqualifiedRestrictionSubjectArticlePattern = '(?:(?:a|an|the|that)\\s+)?'
const restrictionSubjectStatePattern =
  '(?:continues to be|continue to be|is|are|was|were|has|have|had|remains|remain|provided|restricted|limited)\\b'
const thirdPartyRestrictionSubjectNouns = [
  'dependency',
  'dependencies',
  'component',
  'components',
  'module',
  'modules',
  'library',
  'libraries',
  'package',
  'packages',
  'software',
  'parser',
  'parsers',
  'helper',
  'helpers',
  'tool',
  'tools',
  'asset',
  'assets',
  'font',
  'fonts',
  'plugin',
  'plugins',
  'extension',
  'extensions',
  'add on',
  'add ons',
  'addon',
  'addons',
]
const thirdPartyRestrictionSubjectNounPattern =
  '(?:' + thirdPartyRestrictionSubjectNouns.join('|') + ')'
const carriedThisThirdPartyRestrictionSubjectNouns = [
  'component',
  'components',
  'dependency',
  'dependencies',
  'extension',
  'extensions',
  'helper',
  'helpers',
  'module',
  'modules',
  'parser',
  'parsers',
  'plugin',
  'plugins',
]
const thirdPartyRestrictionSubjectNounFamilies: Record<string, string> = {
  dependencies: 'dependency',
  components: 'component',
  modules: 'module',
  libraries: 'library',
  packages: 'package',
  parsers: 'parser',
  helpers: 'helper',
  tools: 'tool',
  assets: 'asset',
  fonts: 'font',
  plugins: 'plugin',
  extensions: 'extension',
  'add on': 'addon',
  'add ons': 'addon',
  addons: 'addon',
}

function canonicalThirdPartyRestrictionSubjectNoun(noun: string): string {
  return thirdPartyRestrictionSubjectNounFamilies[noun] || noun
}

const carriedThisThirdPartyRestrictionSubjectFamilies = new Set(
  carriedThisThirdPartyRestrictionSubjectNouns.map(
    canonicalThirdPartyRestrictionSubjectNoun,
  ),
)
const qualifiedThirdPartyRestrictionSubjectPattern = new RegExp(
  '^' +
    restrictionSubjectConnectorPattern +
    restrictionSubjectArticlePattern +
    '(?:third party|bundled|vendored|external|included|embedded)\\s+(?:(?!and\\b|or\\b|but\\b)[a-z0-9<>]+\\s+){0,3}' +
    thirdPartyRestrictionSubjectNounPattern +
    '(?:\\s+(?:source|code|software|library|component|module|package))?\\s+' +
    restrictionSubjectStatePattern,
)
const unqualifiedThirdPartyRestrictionSubjectPattern = new RegExp(
  '^' +
    restrictionSubjectConnectorPattern +
    unqualifiedRestrictionSubjectArticlePattern +
    '(?:dependency|dependencies|parser|helper)(?:\\s+(?:source|code|software|library|component|module|package))?\\s+' +
    restrictionSubjectStatePattern,
)
const thirdPartyRestrictionObjectPattern = new RegExp(
  '^' +
    restrictionSubjectConnectorPattern +
    '(?:includes|include|uses|use|bundles|bundle|vendors|vendor|ships with|ship with|contains|contain|depends on|depend on|depends upon|depend upon|requires|require)\\s+' +
    '(?:(?:a|an|the)\\s+)?(?:third party|bundled|vendored|external|included|embedded)\\s+(?:(?!and\\b|or\\b|but\\b)[a-z0-9<>]+\\s+){0,3}' +
    thirdPartyRestrictionSubjectNounPattern +
    '(?:\\s+(?:source|code|software|library|component|module|package))?\\s+' +
    '(?:for|only\\s+for|not\\s+for|restricted\\s+to|restricted\\s+for|limited\\s+to|limited\\s+for)\\b',
)
const unrelatedRestrictionSubjectPattern = new RegExp(
  '^' +
    restrictionSubjectConnectorPattern +
    '(?:(?:the|this|that|these|those)\\s+)?(?:test|tests|documentation|docs|example|examples|sample|samples)\\s+' +
    restrictionSubjectStatePattern,
)

function hasThirdPartyRestrictionSubject(
  inputWords: string[],
  index: number,
): boolean {
  const subject = inputWords.slice(index, index + 16).join(' ')
  return (
    qualifiedThirdPartyRestrictionSubjectPattern.test(subject) ||
    unqualifiedThirdPartyRestrictionSubjectPattern.test(subject) ||
    thirdPartyRestrictionObjectPattern.test(subject)
  )
}

function hasNonLicenseRestrictionSubject(
  inputWords: string[],
  index: number,
): boolean {
  return unrelatedRestrictionSubjectPattern.test(
    inputWords.slice(index, index + 12).join(' '),
  )
}

function hasRestrictionSubjectBoundary(
  inputWords: string[],
  index: number,
): boolean {
  return (
    hasThirdPartyRestrictionSubject(inputWords, index) ||
    hasNonLicenseRestrictionSubject(inputWords, index)
  )
}

function thirdPartyRestrictionSubjectNounFamilyAt(
  inputWords: string[],
  index: number,
): string | undefined {
  const noun = thirdPartyRestrictionSubjectNouns.find((candidate) =>
    matchesWordsAt(inputWords, index, candidate.split(' ')),
  )
  return noun ? canonicalThirdPartyRestrictionSubjectNoun(noun) : undefined
}

function hasPreviousThirdPartyRestrictionSubjectNoun(
  segment: string | undefined,
  family: string,
): boolean {
  if (!segment) return false

  const words = aliasWords(segment)
  return words.some(
    (_word, index) =>
      thirdPartyRestrictionSubjectNounFamilyAt(words, index) === family,
  )
}

function canCarryThirdPartyRestrictionSubjectNoun(
  inputWords: string[],
  index: number,
  previousSegment: string | undefined,
): boolean {
  const family = thirdPartyRestrictionSubjectNounFamilyAt(inputWords, index)
  return Boolean(
    family &&
    (carriedThisThirdPartyRestrictionSubjectFamilies.has(family) ||
      hasPreviousThirdPartyRestrictionSubjectNoun(previousSegment, family)),
  )
}

function isBenignLegalLimitationTail(
  inputWords: string[],
  index: number,
): boolean {
  if (!['limited', 'restricted'].includes(inputWords[index])) return false
  if (inputWords[index + 1] !== 'to') return false

  const extentIndex = inputWords[index + 2] === 'the' ? index + 3 : index + 2
  if (inputWords[extentIndex] !== 'extent') return false

  const tail = inputWords.slice(index, index + 12)
  return (
    tail.includes('permitted') ||
    tail.includes('allowed') ||
    tail.includes('applicable') ||
    tail.includes('required') ||
    tail.includes('law') ||
    tail.includes('laws') ||
    tail.includes('statute') ||
    tail.includes('statutes') ||
    tail.includes('regulation') ||
    tail.includes('regulations') ||
    tail.includes('damage') ||
    tail.includes('damages')
  )
}

function hasCommercialOnlyScopeTail(words: string[]): boolean {
  const commercialIndex = words.indexOf('commercial')
  if (commercialIndex < 0) return false

  const scopeWord = words[commercialIndex + 1]
  if (['support', 'services'].includes(scopeWord)) return false
  if (
    scopeWord !== 'only' &&
    ![
      'development',
      'distribution',
      'purpose',
      'purposes',
      'redistribution',
      'use',
      'usage',
    ].includes(scopeWord)
  ) {
    return false
  }

  return words.slice(commercialIndex, commercialIndex + 5).includes('only')
}

const restrictiveScopeLicenseOnlyWords = new Set([
  'academic',
  'commercial',
  'demo',
  'documentation',
  'educational',
  'evaluation',
  'internal',
  'noncommercial',
  'nonprofit',
  'personal',
  'private',
  'research',
  'test',
  'testing',
  'trial',
])

function isBenignForScopeUseCaseTail(words: string[]): boolean {
  return (
    words[0] === 'for' &&
    restrictiveScopeLicenseOnlyWords.has(words[1]) &&
    (words[2] === 'use' || words[2] === 'usage') &&
    ['case', 'cases'].includes(words[3]) &&
    words[4] !== 'only'
  )
}

function hasBenignLicenseOnlyAvailabilityTail(
  words: string[],
  index: number,
): boolean {
  return (
    words[index] === 'available' &&
    ['on', 'upon'].includes(words[index + 1]) &&
    words[index + 2] === 'request' &&
    !hasRestrictiveAvailabilityRequestTail(words, index + 3)
  )
}

function hasRestrictiveAvailabilityRequestTail(
  words: string[],
  index: number,
): boolean {
  return availabilityRequestScopeIndexes(words, index).some((scopeIndex) =>
    hasRestrictiveAvailabilityRequestScopeTail(words, scopeIndex),
  )
}

function availabilityRequestScopeIndexes(
  words: string[],
  index: number,
): number[] {
  const indexes = new Set([index])
  for (
    let relationIndex = index;
    relationIndex < Math.min(words.length, index + 8);
    relationIndex += 1
  ) {
    if (['for', 'to'].includes(words[relationIndex]))
      indexes.add(relationIndex + 1)
  }
  return Array.from(indexes)
}

function hasRestrictiveAvailabilityRequestScopeTail(
  words: string[],
  scopeIndex: number,
): boolean {
  const tail = words.slice(scopeIndex, scopeIndex + 8)

  return (
    hasRestrictiveScopeLicenseOnlyTail(words, scopeIndex, false) ||
    hasCommercialOnlyScopeTail(tail) ||
    words[scopeIndex] === 'noncommercial' ||
    (words[scopeIndex] === 'non' &&
      ['commercial', 'profit'].includes(words[scopeIndex + 1])) ||
    (restrictiveScopeLicenseOnlyWords.has(words[scopeIndex]) &&
      (words[scopeIndex + 1] === 'only' ||
        ['use', 'usage', 'distribution', 'redistribution'].includes(
          words[scopeIndex + 1],
        ) ||
        hasRestrictiveAudienceOnlyTail(words, scopeIndex + 1)))
  )
}

const restrictiveAudienceOnlyWords = new Set([
  'client',
  'clients',
  'customer',
  'customers',
  'employee',
  'employees',
  'member',
  'members',
  'partner',
  'partners',
  'subscriber',
  'subscribers',
  'user',
  'users',
])

function hasRestrictiveAudienceOnlyTail(
  words: string[],
  index: number,
): boolean {
  return (
    restrictiveAudienceOnlyWords.has(words[index]) &&
    words.slice(index + 1, index + 4).includes('only')
  )
}

function hasNegatedLicenseOnlyScopePrefix(
  words: string[],
  index: number,
): boolean {
  const prefixWords = words.slice(Math.max(0, index - 8), index)
  const afterOnlyIndex = scopeLicenseOnlyAfterIndex(words, index)
  return (
    prefixWords
      .slice(-3)
      .some((word) => ['never', 'neither', 'no', 'not'].includes(word)) ||
    hasNegatedLicenseOnlyReferencePrefix(
      prefixWords,
      words[afterOnlyIndex ?? -1],
    )
  )
}

function hasRestrictiveScopeLicenseOnlyTail(
  words: string[],
  index: number,
  allowAvailabilityException = true,
): boolean {
  if (hasNegatedLicenseOnlyScopePrefix(words, index)) return false

  let licenseIndex = index + 1
  if (
    words[index] === 'non' &&
    ['commercial', 'profit'].includes(words[index + 1])
  ) {
    licenseIndex = index + 2
  } else if (!restrictiveScopeLicenseOnlyWords.has(words[index])) {
    return false
  }
  return (
    ['license', 'licence'].includes(words[licenseIndex]) &&
    words[licenseIndex + 1] === 'only' &&
    (!allowAvailabilityException ||
      !hasBenignLicenseOnlyAvailabilityTail(words, licenseIndex + 2))
  )
}

function isRestrictiveModalProhibitionAt(
  inputWords: string[],
  index: number,
): boolean {
  if (
    !['do', 'may', 'must', 'shall'].includes(inputWords[index]) ||
    inputWords[index + 1] !== 'not'
  )
    return false
  const modal = inputWords[index]
  if (
    ['may', 'must', 'shall'].includes(modal) &&
    inputWords[index + 2] === 'be' &&
    ([
      'copied',
      'distributed',
      'modified',
      'reproduced',
      'redistributed',
      'sold',
      'sublicensed',
      'used',
    ].includes(inputWords[index + 3]) ||
      (inputWords[index + 3] === 'reverse' &&
        inputWords[index + 4] === 'engineered'))
  ) {
    if (
      inputWords[index + 3] === 'used' &&
      isBenignModalComplianceTail(inputWords, index, index + 4)
    ) {
      return false
    }
    if (
      inputWords[index + 3] === 'used' &&
      hasRestrictivePassiveModalActionList(inputWords, index + 4)
    ) {
      return true
    }
    if (
      inputWords[index + 3] === 'used' &&
      isPassiveModalBrandingUse(inputWords, index)
    ) {
      return false
    }
    return true
  }
  if (inputWords[index + 2] === 'use') {
    if (isBenignModalComplianceTail(inputWords, index, index + 3)) return false
    if (hasRestrictiveModalActionList(inputWords, index + 3)) return true
    if (hasRestrictiveModalBrandingActionList(inputWords, index + 3))
      return true
    if (hasRestrictiveModalUseObjectActionList(inputWords, index + 3))
      return true
    if (isActiveModalBrandingUse(inputWords, index + 3)) {
      return false
    }
    return (
      hasRestrictiveModalUseObject(inputWords, index + 3) ||
      hasRestrictiveModalUseScopeTail(inputWords, index + 3) ||
      hasRestrictiveBareModalUseTail(inputWords, index + 3) ||
      modal === 'do'
    )
  }
  return (
    modalRestrictionActionWords.has(inputWords[index + 2]) ||
    (inputWords[index + 2] === 'reverse' &&
      inputWords[index + 3] === 'engineer')
  )
}

const modalRightsPunctuationCache = new WeakMap<string[], ReadonlySet<number>>()

function modalRightsPunctuationBoundaries(
  line: string,
  words: string[],
): ReadonlySet<number> {
  const cached = modalRightsPunctuationCache.get(words)
  if (cached) return cached
  // Keep the same token counts as aliasWords, without discarding punctuation.
  const strict = normalizeStrict(line.replace(/\+/g, ' plus ')).replace(
    /<year>(?:\s*[-,]\s*<year>)*/g,
    '<year>',
  )
  const matches = [...strict.matchAll(/[a-z0-9<>]+/g)]
  const boundaries = new Set<number>()
  if (matches.length === words.length) {
    for (let index = 1; index < matches.length; index += 1) {
      const previous = matches[index - 1]
      if (
        /[.!?,;:()]/.test(
          strict.slice(
            previous.index + previous[0].length,
            matches[index].index,
          ),
        )
      )
        boundaries.add(index)
    }
  }
  modalRightsPunctuationCache.set(words, boundaries)
  return boundaries
}

function isRestrictivePermissionDenialAt(
  words: string[],
  index: number,
  line: string,
): boolean {
  if (words[index - 1] !== 'you' || words[index] !== 'are') return false
  const clause = modalRightsClauseAt(words, index - 1)
  if (!clause) return false
  const clauseEnd = index - 1 + clause[0].split(' ').length
  const nextWord = words[clauseEnd]
  // Do not treat a software-named implementation object as the software itself.
  return (
    nextWord === undefined ||
    /^(?:only|for|within|without|unless|if|under|except|and|or|but|however|yet|is|was|to|in|on|by|from|with|as|at)$/.test(
      nextWord,
    ) ||
    modalRightsPunctuationBoundaries(line, words).has(clauseEnd)
  )
}

function isRestrictiveCannotProhibitionAt(
  inputWords: string[],
  index: number,
): boolean {
  const isCannot = inputWords[index] === 'cannot'
  const isCanNot =
    inputWords[index] === 'can' && ['not', 't'].includes(inputWords[index + 1])
  if (!isCannot && !isCanNot) return false

  const verbIndex = index + (isCannot ? 1 : 2)
  if (inputWords[verbIndex] === 'be') {
    const actionIndex = verbIndex + 1
    if (
      [
        'copied',
        'distributed',
        'modified',
        'reproduced',
        'redistributed',
        'sold',
        'sublicensed',
        'used',
      ].includes(inputWords[actionIndex]) ||
      (inputWords[actionIndex] === 'reverse' &&
        inputWords[actionIndex + 1] === 'engineered')
    ) {
      if (
        inputWords[actionIndex] === 'used' &&
        isBenignModalComplianceTail(inputWords, index, actionIndex + 1)
      ) {
        return false
      }
      if (
        inputWords[actionIndex] === 'used' &&
        hasRestrictivePassiveModalActionList(inputWords, actionIndex + 1)
      ) {
        return true
      }
      if (
        inputWords[actionIndex] === 'used' &&
        isPassiveModalBrandingUse(inputWords, index)
      ) {
        return false
      }
      return true
    }
  }

  if (
    modalRestrictionActionWords.has(inputWords[verbIndex]) ||
    (inputWords[verbIndex] === 'reverse' &&
      inputWords[verbIndex + 1] === 'engineer')
  ) {
    return true
  }

  if (inputWords[verbIndex] !== 'use') return false
  if (isBenignModalComplianceTail(inputWords, index, verbIndex + 1))
    return false
  if (hasRestrictiveModalActionList(inputWords, verbIndex + 1)) return true
  if (hasRestrictiveModalBrandingActionList(inputWords, verbIndex + 1))
    return true
  if (hasRestrictiveModalUseObjectActionList(inputWords, verbIndex + 1))
    return true
  if (isActiveModalBrandingUse(inputWords, verbIndex + 1)) return false
  return (
    hasRestrictiveModalUseObject(inputWords, verbIndex + 1) ||
    hasRestrictiveModalUseScopeTail(inputWords, verbIndex + 1) ||
    hasRestrictiveBareModalUseTail(inputWords, verbIndex + 1)
  )
}

function hasRestrictiveModalActionList(
  inputWords: string[],
  startIndex: number,
): boolean {
  const endIndex = Math.min(inputWords.length, startIndex + 10)
  for (let index = startIndex; index < endIndex; index += 1) {
    if (['and', 'or'].includes(inputWords[index])) continue
    if (
      modalRestrictionActionWords.has(inputWords[index]) ||
      (inputWords[index] === 'reverse' && inputWords[index + 1] === 'engineer')
    ) {
      return true
    }
    return false
  }
  return false
}

function hasRestrictivePassiveModalActionList(
  inputWords: string[],
  startIndex: number,
): boolean {
  const endIndex = Math.min(inputWords.length, startIndex + 10)
  for (let index = startIndex; index < endIndex; index += 1) {
    if (['and', 'or'].includes(inputWords[index])) continue
    if (
      modalPassiveRestrictionActionWords.has(inputWords[index]) ||
      (inputWords[index] === 'reverse' &&
        inputWords[index + 1] === 'engineered')
    ) {
      return true
    }
    return false
  }
  return false
}

function modalBrandingUseEndIndex(
  inputWords: string[],
  objectIndex: number,
): number | undefined {
  let endIndex = singleModalBrandingUseEndIndex(inputWords, objectIndex)
  if (endIndex === undefined) return undefined

  while (endIndex < inputWords.length) {
    const directBrandingEnd = singleModalBrandingUseEndIndex(
      inputWords,
      endIndex,
    )
    if (directBrandingEnd !== undefined) {
      endIndex = directBrandingEnd
      continue
    }

    if (!['and', 'or'].includes(inputWords[endIndex])) break
    const connectedBrandingEnd = singleModalBrandingUseEndIndex(
      inputWords,
      endIndex + 1,
    )
    if (connectedBrandingEnd === undefined) break
    endIndex = connectedBrandingEnd
  }

  return endIndex
}

function singleModalBrandingUseEndIndex(
  inputWords: string[],
  objectIndex: number,
): number | undefined {
  const targetIndex = modalObjectDeterminers.has(inputWords[objectIndex])
    ? objectIndex + 1
    : objectIndex
  if (modalBrandingUseWords.has(inputWords[targetIndex])) {
    return targetIndex + 1
  }
  if (inputWords[targetIndex + 1] === 's') {
    return modalBrandingUseWords.has(inputWords[targetIndex + 2])
      ? targetIndex + 3
      : undefined
  }
  return modalBrandingUseWords.has(inputWords[targetIndex + 1])
    ? targetIndex + 2
    : undefined
}

function hasRestrictiveModalBrandingActionList(
  inputWords: string[],
  objectIndex: number,
): boolean {
  const brandingEndIndex = modalBrandingUseEndIndex(inputWords, objectIndex)
  if (brandingEndIndex === undefined) return false
  if (modalRestrictionActionWords.has(inputWords[brandingEndIndex])) return true
  if (hasRestrictiveModalUseObject(inputWords, brandingEndIndex)) return true
  if (!['and', 'or'].includes(inputWords[brandingEndIndex])) return false
  return (
    hasRestrictiveModalActionList(inputWords, brandingEndIndex) ||
    hasRestrictiveModalUseObject(inputWords, brandingEndIndex + 1)
  )
}

function isActiveModalBrandingUse(
  inputWords: string[],
  objectIndex: number,
): boolean {
  return modalBrandingUseEndIndex(inputWords, objectIndex) !== undefined
}

function hasRestrictiveModalUseObject(
  inputWords: string[],
  objectIndex: number,
): boolean {
  if (['it', 'them'].includes(inputWords[objectIndex])) return true
  const targetIndex = modalObjectDeterminers.has(inputWords[objectIndex])
    ? objectIndex + 1
    : objectIndex
  if (isModalBrandingUseTail(inputWords, targetIndex)) return false
  return modalUseObjectWords.has(inputWords[targetIndex])
}

function modalUseObjectEndIndex(
  inputWords: string[],
  objectIndex: number,
): number | undefined {
  if (['it', 'them'].includes(inputWords[objectIndex])) return objectIndex + 1
  const targetIndex = modalObjectDeterminers.has(inputWords[objectIndex])
    ? objectIndex + 1
    : objectIndex
  if (isModalBrandingUseTail(inputWords, targetIndex)) return undefined
  if (modalUseObjectWords.has(inputWords[targetIndex])) return targetIndex + 1
  return undefined
}

function hasRestrictiveModalUseObjectActionList(
  inputWords: string[],
  objectIndex: number,
): boolean {
  const objectEndIndex = modalUseObjectEndIndex(inputWords, objectIndex)
  if (objectEndIndex === undefined) return false
  if (modalRestrictionActionWords.has(inputWords[objectEndIndex])) return true
  if (!['and', 'or'].includes(inputWords[objectEndIndex])) return false
  return hasRestrictiveModalActionList(inputWords, objectEndIndex)
}

function hasRestrictiveModalUseScopeTail(
  inputWords: string[],
  startIndex: number,
): boolean {
  const tail = inputWords.slice(startIndex, startIndex + 5)
  return (
    modalUseScopeAdverbs.has(tail[0]) ||
    hasCommercialOnlyScopeTail(tail) ||
    hasRestrictiveScopeLicenseOnlyTail(inputWords, startIndex) ||
    tail.some((word, index) =>
      [
        'academic',
        'commercial',
        'demo',
        'documentation',
        'educational',
        'internal',
        'evaluation',
        'nonprofit',
        'personal',
        'research',
        'test',
        'testing',
        'trial',
      ].includes(word)
        ? ['purpose', 'purposes', 'use', 'usage', 'only'].includes(
            tail[index + 1],
          ) &&
          !(
            tail[index + 1] === 'use' &&
            ['case', 'cases'].includes(tail[index + 2])
          )
        : false,
    ) ||
    tail.some((word, index) =>
      word === 'non' && tail[index + 1] === 'commercial'
        ? ['purpose', 'purposes', 'use', 'usage', 'only'].includes(
            tail[index + 2],
          )
        : false,
    ) ||
    tail.some((word, index) =>
      word === 'non' && tail[index + 1] === 'profit'
        ? ['purpose', 'purposes', 'use', 'usage', 'only'].includes(
            tail[index + 2],
          )
        : false,
    ) ||
    tail.some((word, index) =>
      word === 'noncommercial'
        ? ['purpose', 'purposes', 'use', 'usage', 'only'].includes(
            tail[index + 1],
          )
        : false,
    )
  )
}

function hasRestrictiveBareModalUseTail(
  inputWords: string[],
  startIndex: number,
): boolean {
  const lead = inputWords[startIndex]
  if (!lead) return true
  return ['except', 'unless', 'under'].includes(lead)
}

function isModalBrandingUseTail(
  inputWords: string[],
  targetIndex: number,
): boolean {
  const nextIndex =
    inputWords[targetIndex + 1] === 's' ? targetIndex + 2 : targetIndex + 1
  return modalBrandingUseWords.has(inputWords[nextIndex])
}

function isModalBrandingUseWord(word: string): boolean {
  return modalBrandingUseWords.has(word)
}

function hasRestrictivePassiveModalSubject(
  inputWords: string[],
  subjectStart: number,
  brandingIndex: number,
): boolean {
  for (let index = subjectStart; index < brandingIndex; index += 1) {
    if (hasRestrictiveModalUseObject(inputWords, index)) return true
  }
  return false
}

function isPassiveModalBrandingUse(
  inputWords: string[],
  modalIndex: number,
): boolean {
  const subjectStart = Math.max(0, modalIndex - 8)
  for (let index = modalIndex - 1; index >= subjectStart; index -= 1) {
    if (!isModalBrandingUseWord(inputWords[index])) continue
    if (hasRestrictivePassiveModalSubject(inputWords, subjectStart, index))
      return false
    if (
      ['and', 'or'].includes(inputWords[index - 1]) &&
      hasRestrictiveModalUseObject(inputWords, index - 2)
    ) {
      return false
    }
    return (
      index === modalIndex - 1 ||
      inputWords[index + 1] === 'of' ||
      inputWords[index + 1] === 's' ||
      (modalIndex - index <= 4 &&
        inputWords
          .slice(index + 1, modalIndex)
          .every((word) => !modalBrandingDescriptorStopWords.has(word)))
    )
  }
  return false
}

function isBenignModalComplianceTail(
  inputWords: string[],
  index: number,
  useTailStart = index + 3,
): boolean {
  const tailEnd = Math.min(inputWords.length, index + 24)
  for (let tailIndex = useTailStart; tailIndex + 4 < tailEnd; tailIndex += 1) {
    if (
      inputWords[tailIndex] !== 'except' ||
      inputWords[tailIndex + 1] !== 'in' ||
      inputWords[tailIndex + 2] !== 'compliance' ||
      inputWords[tailIndex + 3] !== 'with'
    ) {
      continue
    }
    if (
      isBenignModalComplianceLicenseReference(inputWords, tailIndex + 4) &&
      !hasRestrictiveModalUseScopeBefore(inputWords, useTailStart, tailIndex)
    ) {
      return true
    }
  }
  return false
}

function hasRestrictiveModalUseScopeBefore(
  inputWords: string[],
  startIndex: number,
  endIndex: number,
): boolean {
  const boundedWords = inputWords.slice(0, endIndex)
  for (let index = startIndex; index < endIndex; index += 1) {
    if (hasRestrictiveModalUseScopeTail(boundedWords, index)) return true
  }
  return false
}

function isBenignModalComplianceLicenseReference(
  inputWords: string[],
  index: number,
): boolean {
  let cursor = index
  if (['the', 'this'].includes(inputWords[cursor])) cursor += 1
  if (['license', 'licence'].includes(inputWords[cursor])) return true
  if (inputWords[cursor] !== 'terms') return false
  cursor += 1
  if (inputWords[cursor] === 'and' && inputWords[cursor + 1] === 'conditions') {
    cursor += 2
  }
  if (inputWords[cursor] !== 'of') return false
  cursor += 1
  if (['the', 'this'].includes(inputWords[cursor])) cursor += 1
  return ['license', 'licence'].includes(inputWords[cursor])
}

function isRestrictiveLicenseTail(
  inputWords: string[],
  index: number,
  afterDocumentBoundary = false,
): boolean {
  if (isRestrictiveTailScanBoundary(inputWords, index)) return false
  const tail = inputWords.slice(index, index + 8)
  if (tail[0] === 'except' && isBenignComplianceTail(inputWords, index)) {
    return false
  }
  if (isBenignCommercialSupportTail(inputWords, index)) return false
  const restrictiveProvidedThat =
    tail[0] === 'provided' &&
    tail[1] === 'that' &&
    !isBenignProvidedThatTail(inputWords, index)
  const restrictiveTailLead = [
    'excluding',
    'except',
    'excepting',
    'unless',
  ].includes(tail[0])
  const restrictiveScopeLead =
    (!isBenignLegalLimitationTail(inputWords, index) &&
      ['restricted', 'limited'].includes(tail[0]) &&
      ['to', 'for', 'by'].includes(tail[1])) ||
    (tail[0] === 'not' && ['for', 'to'].includes(tail[1])) ||
    (tail[0] === 'only' && ['for', 'to'].includes(tail[1])) ||
    hasNoPrefixedRestrictionTail(inputWords, index)
  const restrictiveForScope =
    tail[0] === 'for' &&
    !isBenignForScopeUseCaseTail(tail) &&
    ([
      'academic',
      'demo',
      'documentation',
      'educational',
      'evaluation',
      'internal',
      'private',
      'nonprofit',
      'personal',
      'research',
      'test',
      'testing',
      'trial',
    ].includes(tail[1]) ||
      hasCommercialOnlyScopeTail(tail) ||
      tail[1] === 'noncommercial' ||
      (tail[1] === 'non' && tail[2] === 'commercial') ||
      (tail[1] === 'non' && tail[2] === 'profit') ||
      hasRestrictiveScopeLicenseOnlyTail(inputWords, index + 1))
  const restrictiveModalNot =
    isRestrictiveModalProhibitionAt(inputWords, index) &&
    !hasUnassertedModalProhibitionContext(inputWords, index)
  const restrictionIndex = tail.findIndex((word) =>
    ['restriction', 'restrictions', 'restrictive'].includes(word),
  )
  const restrictionWordIndex = index + restrictionIndex
  const hasRestrictiveRestriction =
    restrictionIndex >= 0 &&
    !['no', 'without'].includes(inputWords[restrictionWordIndex - 1]) &&
    !['no', 'without'].includes(inputWords[restrictionWordIndex - 2]) &&
    !['no', 'without'].includes(inputWords[restrictionWordIndex - 3]) &&
    !['no', 'without'].includes(inputWords[restrictionWordIndex - 4]) &&
    (!afterDocumentBoundary ||
      [
        'additional',
        'academic',
        'commercial',
        'custom',
        'demo',
        'documentation',
        'educational',
        'extra',
        'field',
        'internal',
        'private',
        'licence',
        'license',
        'nonprofit',
        'profit',
        'noncommercial',
        'research',
        'test',
        'testing',
        'trial',
        'usage',
        'use',
      ].includes(inputWords[restrictionWordIndex - 1]) ||
      ['applies', 'apply', 'below'].includes(
        inputWords[restrictionWordIndex + 1],
      ))
  return (
    restrictiveProvidedThat ||
    restrictiveTailLead ||
    hasRestrictiveScopeLicenseOnlyTail(inputWords, index) ||
    restrictiveScopeLead ||
    restrictiveForScope ||
    restrictiveModalNot ||
    hasRestrictiveRestriction ||
    (tail[0] === 'but' &&
      (['not', 'excluding', 'except', 'excepting'].includes(tail[1]) ||
        (['restricted', 'limited'].includes(tail[1]) &&
          ['to', 'for', 'by'].includes(tail[2])) ||
        (tail[1] === 'solely' && ['to', 'for'].includes(tail[2])))) ||
    (tail.includes('only') &&
      (hasCommercialOnlyScopeTail(tail) ||
        tail.includes('non') ||
        tail.includes('noncommercial') ||
        tail.includes('academic') ||
        tail.includes('demo') ||
        tail.includes('educational') ||
        tail.includes('documentation') ||
        tail.includes('internal') ||
        tail.includes('private') ||
        tail.includes('nonprofit') ||
        tail.includes('profit') ||
        tail.includes('personal') ||
        tail.includes('research') ||
        tail.includes('test') ||
        tail.includes('testing') ||
        tail.includes('trial')))
  )
}

function hasNoPrefixedRestrictionTail(
  inputWords: string[],
  index: number,
): boolean {
  if (inputWords[index] !== 'no') return false
  if (hasNoPrefixedRestrictionNegationTail(inputWords, index)) return false

  const next = inputWords[index + 1]
  if (!next) return false
  if (noPrefixedRestrictionActionWords.has(next)) {
    return true
  }

  const action = inputWords[index + 2]
  if (
    action &&
    noPrefixedRestrictionScopeWords.has(next) &&
    noPrefixedRestrictionScopedActionWords.has(action)
  ) {
    return true
  }

  const splitScope = inputWords[index + 2]
  const splitAction = inputWords[index + 3]
  return (
    next === 'non' &&
    ['commercial', 'profit'].includes(splitScope) &&
    Boolean(
      splitAction && noPrefixedRestrictionScopedActionWords.has(splitAction),
    )
  )
}

function hasNoPrefixedRestrictionNegationTail(
  inputWords: string[],
  index: number,
): boolean {
  if (inputWords[index] !== 'no') return false

  const next = inputWords[index + 1]
  if (!next) return false
  if (noPrefixedRestrictionActionWords.has(next)) {
    if (
      (next === 'derivative' || next === 'derivatives') &&
      noPrefixedDerivativeWorkWords.has(inputWords[index + 2])
    )
      return hasDerivativeWorkRestrictionNegationTail(inputWords, index + 3)
    return noPrefixedRestrictionNegationWords.has(inputWords[index + 2])
  }

  const action = inputWords[index + 2]
  if (
    action &&
    noPrefixedRestrictionScopeWords.has(next) &&
    noPrefixedRestrictionScopedActionWords.has(action)
  ) {
    return noPrefixedRestrictionNegationWords.has(inputWords[index + 3])
  }

  const splitScope = inputWords[index + 2]
  const splitAction = inputWords[index + 3]
  return (
    next === 'non' &&
    ['commercial', 'profit'].includes(splitScope) &&
    Boolean(
      splitAction && noPrefixedRestrictionScopedActionWords.has(splitAction),
    ) &&
    noPrefixedRestrictionNegationWords.has(inputWords[index + 4])
  )
}

function hasDerivativeWorkRestrictionNegationTail(
  inputWords: string[],
  index: number,
): boolean {
  if (noPrefixedRestrictionNegationWords.has(inputWords[index])) return true
  if (!['and', 'or'].includes(inputWords[index])) return false

  const actionIndex = index + 1
  if (!noPrefixedRestrictionScopedActionWords.has(inputWords[actionIndex]))
    return false
  return noPrefixedRestrictionNegationWords.has(inputWords[actionIndex + 1])
}

function hasRestrictiveLicenseTail(
  inputWords: string[],
  index: number,
): boolean {
  const tailEnd = Math.min(
    inputWords.length,
    index + restrictiveTailWindowWords,
  )
  if (
    hasRestrictiveLicenseLabelSuffix(
      inputWords.slice(index, tailEnd).join(' '),
    ) &&
    !hasRestrictionSubjectBoundary(inputWords, index)
  ) {
    return true
  }
  if (hasRestrictionSubjectBoundary(inputWords, index)) {
    return hasExplicitProjectRestrictiveTail(inputWords, index + 1, tailEnd)
  }

  let afterDocumentBoundary = false
  for (let tailIndex = index; tailIndex < tailEnd; tailIndex += 1) {
    if (hasRestrictionSubjectBoundary(inputWords, tailIndex)) {
      return hasExplicitProjectRestrictiveTail(
        inputWords,
        tailIndex + 1,
        tailEnd,
      )
    }
    if (isRestrictiveTailScanBoundary(inputWords, tailIndex)) {
      afterDocumentBoundary = true
      continue
    }
    if (isBenignLicenseOnlyReferenceTail(inputWords, index, tailIndex)) {
      continue
    }
    if (
      isRestrictiveLicenseTail(inputWords, tailIndex, afterDocumentBoundary)
    ) {
      return true
    }
  }
  return false
}

const licenseOnlyReferenceNouns = new Set([
  'model',
  'models',
  'offering',
  'offerings',
  'product',
  'products',
  'restriction',
  'restrictions',
  'section',
  'sections',
])

function isBenignLicenseOnlyReferenceTail(
  inputWords: string[],
  scanStart: number,
  scopeIndex: number,
): boolean {
  const afterOnlyIndex = scopeLicenseOnlyAfterIndex(inputWords, scopeIndex)
  if (afterOnlyIndex === undefined) return false

  const prefixWords = inputWords.slice(
    Math.max(scanStart, scopeIndex - 8),
    scopeIndex,
  )
  const prefix = prefixWords.join(' ')
  if (
    /(?:^| )(?:no|not|never|neither)(?: a| an| the)?$/.test(prefix) ||
    /(?:^| )not subject to(?: a| an| the)?$/.test(prefix) ||
    /(?:^| )not (?:licensed|released|distributed) (?:under|with)(?: (?:the )?terms of)?(?: a| an| the)?$/.test(
      prefix,
    ) ||
    /(?:^| )without(?: a| an| the)?$/.test(prefix) ||
    hasNegatedLicenseOnlyReferencePrefix(
      prefixWords,
      inputWords[afterOnlyIndex],
    )
  )
    return true

  return (
    licenseOnlyReferenceNouns.has(inputWords[afterOnlyIndex]) &&
    prefixWords.some((word) => ['check', 'read', 'refer', 'see'].includes(word))
  )
}

function hasNegatedLicenseOnlyReferencePrefix(
  prefixWords: string[],
  afterOnlyWord: string | undefined,
): boolean {
  if (!afterOnlyWord || !licenseOnlyReferenceNouns.has(afterOnlyWord))
    return false
  return /(?:^| )(?:(?:not|never) (?:(?:currently|ever|generally|normally|publicly|typically|usually) )?|(?:has|have|had|is|are|was|were) (?:(?:currently|ever|generally|normally|publicly|typically|usually) )?(?:not|never) (?:(?:currently|ever|generally|normally|publicly|typically|usually) )?(?:been|being) |(?:isn|aren|wasn|weren) t (?:(?:currently|ever|generally|normally|publicly|typically|usually) )?(?:being )?|(?:hasn|haven|hadn) t (?:(?:currently|ever|generally|normally|publicly|typically|usually) )?been )(?:advertised|described|distributed|marketed|offered|provided|released|sold) as(?: a| an| the)?$/.test(
    prefixWords.join(' '),
  )
}

function scopeLicenseOnlyAfterIndex(
  words: string[],
  index: number,
): number | undefined {
  let licenseIndex = index + 1
  if (
    words[index] === 'non' &&
    ['commercial', 'profit'].includes(words[index + 1])
  ) {
    licenseIndex = index + 2
  } else if (!restrictiveScopeLicenseOnlyWords.has(words[index])) {
    return undefined
  }

  return ['license', 'licence'].includes(words[licenseIndex]) &&
    words[licenseIndex + 1] === 'only'
    ? licenseIndex + 2
    : undefined
}

function hasExplicitProjectRestrictiveTail(
  inputWords: string[],
  startIndex: number,
  endIndex: number,
): boolean {
  for (let index = startIndex; index < endIndex; index += 1) {
    if (hasRestrictionSubjectBoundary(inputWords, index)) continue
    if (
      (selfReferenceContinuationStateIndex(inputWords, index) !== undefined ||
        projectScopedUseRestrictionStateIndex(inputWords, index, true) !==
          undefined) &&
      isRestrictiveContinuationAt(inputWords, index)
    ) {
      return true
    }
  }
  return false
}

function isVersionHeaderTail(inputWords: string[], index: number): boolean {
  const word = inputWords[index]
  if (!word) return false
  if (isVersionNumberWord(word)) return true
  return (
    (word === 'v' || word === 'version') &&
    isVersionNumberWord(inputWords[index + 1] || '')
  )
}

function isVersionNumberWord(word: string): boolean {
  const versionWord = word.startsWith('v') ? word.slice(1) : word
  if (versionWord.length === 0) return false
  for (const char of versionWord) {
    if (char < '0' || char > '9') return false
  }
  return true
}

function isBenignLicenseDefinitionTail(
  inputWords: string[],
  index: number,
): boolean {
  return (
    ['the', 'this'].includes(inputWords[index]) &&
    ['license', 'licence'].includes(inputWords[index + 1]) &&
    !inputWords[index + 2]
  )
}

function warrantyDisclaimerTailEnd(
  inputWords: string[],
  index: number,
): number | undefined {
  const skipWarrantyQualifier = (tailIndex: number) => {
    let nextIndex = tailIndex
    if (
      inputWords[nextIndex] === 'of' &&
      inputWords[nextIndex + 1] === 'any' &&
      ['kind', 'kinds'].includes(inputWords[nextIndex + 2])
    ) {
      nextIndex += 3
    }
    if (
      inputWords[nextIndex] === 'express' &&
      inputWords[nextIndex + 1] === 'or' &&
      inputWords[nextIndex + 2] === 'implied'
    ) {
      nextIndex += 3
    }
    if (
      inputWords[nextIndex] === 'including' &&
      inputWords[nextIndex + 1] === 'but' &&
      inputWords[nextIndex + 2] === 'not' &&
      inputWords[nextIndex + 3] === 'limited' &&
      inputWords[nextIndex + 4] === 'to'
    ) {
      nextIndex += 5
      while (
        [
          'a',
          'and',
          'any',
          'fitness',
          'for',
          'merchantability',
          'noninfringement',
          'of',
          'or',
          'particular',
          'purpose',
          'the',
          'warranties',
          'warranty',
        ].includes(inputWords[nextIndex])
      ) {
        nextIndex += 1
      }
    }
    return nextIndex
  }

  if (
    ['provided', 'supplied'].includes(inputWords[index]) &&
    ['without', 'no'].includes(inputWords[index + 1]) &&
    warrantyWords.has(inputWords[index + 2])
  ) {
    return skipWarrantyQualifier(index + 3)
  }

  if (
    inputWords[index] === 'without' &&
    warrantyWords.has(inputWords[index + 1])
  ) {
    return skipWarrantyQualifier(index + 2)
  }

  if (inputWords[index] === 'no' && warrantyWords.has(inputWords[index + 1])) {
    return skipWarrantyQualifier(index + 2)
  }

  let subjectIndex = index
  if (['the', 'this', 'that'].includes(inputWords[subjectIndex])) {
    subjectIndex += 1
  }
  if (
    !['code', 'package', 'project', 'software', 'source', 'work'].includes(
      inputWords[subjectIndex],
    ) ||
    !['is', 'are'].includes(inputWords[subjectIndex + 1]) ||
    !['provided', 'supplied'].includes(inputWords[subjectIndex + 2])
  ) {
    return undefined
  }

  let warrantyIndex = subjectIndex + 3
  if (
    inputWords[warrantyIndex] === 'as' &&
    inputWords[warrantyIndex + 1] === 'is'
  ) {
    warrantyIndex += 2
  }
  if (
    ['without', 'no'].includes(inputWords[warrantyIndex]) &&
    warrantyWords.has(inputWords[warrantyIndex + 1])
  ) {
    return skipWarrantyQualifier(warrantyIndex + 2)
  }
  return undefined
}

function isBenignWarrantyDisclaimerTail(
  inputWords: string[],
  index: number,
  licenseAliasWords: string[][],
): boolean {
  const tailEnd = warrantyDisclaimerTailEnd(inputWords, index)
  return (
    tailEnd !== undefined &&
    !hasRestrictiveLicenseTail(inputWords, tailEnd) &&
    !hasLaterLicenseReference(inputWords, tailEnd, licenseAliasWords)
  )
}

function isDuplicateAliasTail(
  inputWords: string[],
  index: number,
  duplicateAliasWords: string[][],
): boolean {
  return duplicateAliasWords.some(
    (candidateWords) =>
      matchesWordsAt(inputWords, index, candidateWords) &&
      !inputWords[index + candidateWords.length],
  )
}

function isBenignTrailingProse(
  inputWords: string[],
  index: number,
  licenseAliasWords: string[][],
): boolean {
  const word = inputWords[index]
  if (isBenignWarrantyDisclaimerTail(inputWords, index, licenseAliasWords))
    return true
  if (hasNoPrefixedRestrictionNegationTail(inputWords, index)) return true
  if (hasRestrictiveLicenseTail(inputWords, index)) return false
  if (hasRestrictionSubjectBoundary(inputWords, index)) return true
  return (
    hasBenignComplianceTail(inputWords, index) ||
    word === 'see' ||
    (word === 'for' && isBenignForTail(inputWords, index)) ||
    word === 'details' ||
    word === 'detail' ||
    isBenignCopyrightTail(inputWords, index, licenseAliasWords) ||
    isBenignLicenseDefinitionTail(inputWords, index) ||
    (word === 'and' &&
      ((inputWords[index + 1] === 'is' &&
        inputWords[index + 2] === 'provided') ||
        (inputWords[index + 1] === 'are' &&
          inputWords[index + 2] === 'provided') ||
        (inputWords[index + 1] === 'compatible' &&
          inputWords[index + 2] === 'with') ||
        isBenignLicenseDocumentTail(inputWords, index + 1)))
  )
}

function isApache20OfficialTitleDateTail(
  inputWords: string[],
  index: number,
): boolean {
  return (
    inputWords[index] === 'january' &&
    inputWords[index + 1] === '2004' &&
    !inputWords[index + 2]
  )
}

function isApache20AliasWords(aliasWords: string[]): boolean {
  return aliasWords[0] === 'apache' && hasWords(aliasWords, ['2', '0'])
}

function matchesHeaderAlias(
  inputWords: string[],
  aliasWords: string[],
  licenseAliasWords: string[][],
  duplicateAliasWords: string[][] = [aliasWords],
): boolean {
  if (aliasWords.length > inputWords.length) return false
  for (const [index, word] of aliasWords.entries()) {
    if (inputWords[index] !== word) return false
  }
  const nextWord = inputWords[aliasWords.length]
  if (!nextWord) return true
  if (
    isApache20AliasWords(aliasWords) &&
    isApache20OfficialTitleDateTail(inputWords, aliasWords.length)
  )
    return true
  if (
    hasAdditionalLicenseHeader(
      inputWords,
      aliasWords.length,
      licenseAliasWords,
    ) ||
    hasCompoundLicenseConnector(
      inputWords,
      aliasWords.length,
      licenseAliasWords,
    )
  )
    return false
  if (
    isBlockedHeaderOperator(inputWords, aliasWords.length, licenseAliasWords) ||
    isBlockedWithQualifier(inputWords, aliasWords.length) ||
    isRestrictiveLicenseTail(inputWords, aliasWords.length)
  )
    return false
  if (nextWord === 'with') {
    return !hasBlockedBenignWithTail(
      inputWords,
      aliasWords.length,
      licenseAliasWords,
    )
  }
  if (nextWord === 'licensed' || nextWord === 'licenced') {
    const afterLicensedIndex = aliasWords.length + 1
    if (!inputWords[afterLicensedIndex]) return true
    if (isRestrictiveLicenseTail(inputWords, afterLicensedIndex)) return false
    return isBenignTrailingProse(
      inputWords,
      afterLicensedIndex,
      licenseAliasWords,
    )
  }
  if (nextWord === 'license' || nextWord === 'licence') {
    const afterLicenseIndex = aliasWords.length + 1
    if (
      isApache20AliasWords(aliasWords) &&
      isApache20OfficialTitleDateTail(inputWords, afterLicenseIndex)
    )
      return true
    if (isVersionHeaderTail(inputWords, afterLicenseIndex)) return false
    if (
      isDuplicateAliasTail(inputWords, afterLicenseIndex, duplicateAliasWords)
    )
      return true
    if (isRestrictiveLicenseTail(inputWords, afterLicenseIndex)) return false
    if (
      inputWords[afterLicenseIndex] === 'copyright' &&
      !isBenignCopyrightTail(inputWords, afterLicenseIndex, licenseAliasWords)
    )
      return false
    if (
      inputWords[afterLicenseIndex] === 'for' &&
      !isBenignForTail(inputWords, afterLicenseIndex)
    )
      return false
    return !(
      hasAdditionalLicenseHeader(
        inputWords,
        afterLicenseIndex,
        licenseAliasWords,
      ) ||
      hasLicenseOperandAt(inputWords, afterLicenseIndex, licenseAliasWords) ||
      hasBlockedBenignWithTail(
        inputWords,
        afterLicenseIndex,
        licenseAliasWords,
      ) ||
      hasRestrictiveLicenseTail(inputWords, afterLicenseIndex) ||
      isBlockedHeaderOperator(
        inputWords,
        afterLicenseIndex,
        licenseAliasWords,
      ) ||
      isBlockedWithQualifier(inputWords, afterLicenseIndex)
    )
  }
  if (isVersionHeaderTail(inputWords, aliasWords.length)) return false
  if (isDuplicateAliasTail(inputWords, aliasWords.length, duplicateAliasWords))
    return true
  return isBenignTrailingProse(inputWords, aliasWords.length, licenseAliasWords)
}

const bareTitleLeadingArticles = new Set(['a', 'an', 'the'])

function exactBareLicenseTitleWordMatch(
  inputWords: string[],
  licenses: LicenseEntry[],
): boolean {
  return licenses.some((entry) => {
    const titleWords = aliasWords(entry.name)
    return (
      titleWords.length === inputWords.length &&
      matchesWordsAt(inputWords, 0, titleWords)
    )
  })
}

function exactBareLicenseTitleWords(
  input: string,
  licenses: LicenseEntry[],
): string[] | undefined {
  const inputWords = aliasWords(input)
  if (inputWords.length < 2 || inputWords.length > 16) return undefined
  return exactBareLicenseTitleWordMatch(inputWords, licenses)
    ? inputWords
    : undefined
}

function bareLicenseAliasWordMatch(
  inputWords: string[],
  aliases: HeaderAlias[],
  licenseAliasWords?: string[][],
): boolean {
  return aliases.some(
    (alias) =>
      alias.allowBareTitle &&
      !alias.legacyAlias &&
      ((alias.words.length === inputWords.length &&
        matchesWordsAt(inputWords, 0, alias.words)) ||
        (licenseAliasWords &&
          matchesHeaderAlias(
            inputWords,
            alias.words,
            licenseAliasWords,
            alias.sameLicenseWords,
          ))),
  )
}

function bareLicenseAliasWords(
  input: string,
  aliases: HeaderAlias[],
  licenseAliasWords?: string[][],
): string[] | undefined {
  const inputWords = aliasWords(input)
  if (inputWords.length < 2 || inputWords.length > 16) return undefined
  return bareLicenseAliasWordMatch(inputWords, aliases, licenseAliasWords)
    ? inputWords
    : undefined
}

function articleStrippedBareLicenseTitleWords(
  input: string,
  aliases: HeaderAlias[],
  licenses: LicenseEntry[],
  licenseAliasWords?: string[][],
): string[] | undefined {
  const inputWords = aliasWords(input)
  if (!bareTitleLeadingArticles.has(inputWords[0] || '')) return undefined
  const candidateWords = inputWords.slice(1)
  if (candidateWords.length < 2 || candidateWords.length > 16) return undefined
  return bareLicenseAliasWordMatch(
    candidateWords,
    aliases,
    licenseAliasWords,
  ) || exactBareLicenseTitleWordMatch(candidateWords, licenses)
    ? candidateWords
    : undefined
}

function articleStrippedHeaderWords(
  inputWords: string[],
  aliases: HeaderAlias[],
  licenses: LicenseEntry[],
  licenseAliasWords: string[][],
): string[] | undefined {
  if (!bareTitleLeadingArticles.has(inputWords[0] || '')) return undefined
  const candidateWords = inputWords.slice(1)
  if (candidateWords.length < 2 || candidateWords.length > 16) return undefined
  if (
    aliases.some((alias) =>
      matchesHeaderAlias(
        candidateWords,
        alias.words,
        licenseAliasWords,
        alias.sameLicenseWords,
      ),
    ) ||
    exactBareLicenseTitleWordMatch(candidateWords, licenses)
  ) {
    return candidateWords
  }
  return undefined
}

function withGnuManualReviewCounterparts(
  results: MatchResult[],
  gnuContext: GnuReviewContext,
  licenseById: Map<string, LicenseEntry>,
): MatchResult[] {
  const seenLicenseIds = new Set(results.map((result) => result.licenseId))
  const expanded = [...results]
  for (const result of results) {
    if (!result.flags.needsManualReview) continue
    if (result.flags.isLegacyId) continue
    const counterpart = gnuCounterparts.get(result.licenseId)
    if (!counterpart || seenLicenseIds.has(counterpart)) continue
    const counterpartEntry = licenseById.get(counterpart)
    if (!counterpartEntry || !gnuManualReview(gnuContext, counterpart)) continue
    expanded.push(resultFromNamedHeader(counterpartEntry, gnuContext))
    seenLicenseIds.add(counterpart)
  }
  return expanded
}

function hasRestrictiveNamedHeaderContext(
  input: string,
  licenses: LicenseEntry[],
  inputWords?: string[],
  forceScopeCheck = false,
): boolean {
  const cached = restrictiveNamedHeaderContextCache.get(licenses)
  if (cached?.input === input) return cached.restrictive
  const words = inputWords ?? aliasWords(input)
  const loose = words.join(' ')
  if (
    !forceScopeCheck &&
    words.length <= restrictiveTailWindowWords &&
    loose.length <= headerContextCharacterLimit &&
    !passiveRestrictionPhrasePattern.test(loose) &&
    !mandatoryPaymentCue.test(loose) &&
    !explicitGrantRestrictionCue.test(loose) &&
    !noGrantClausePattern.test(loose) &&
    !hasUnassertedLicenseStatementContext(loose) &&
    !hasHistoricalLicenseLabelContext(loose)
  )
    return false

  // Keep the alias lookup bounded, but validate all noncanonical context.
  const segments = wrappedRestrictionTailSegments(
    projectRestrictionContext(normalizeStrict(input)),
  )
  const aliases = getHeaderAliases(licenses)
  const aliasesByFirstWord = headerAliasesByFirstWord(aliases)
  const licenseAliasWords = aliases.map((alias) => alias.words)
  const hasRestrictions = (context: string[]): boolean =>
    hasRestrictiveFullBodyTailSegments(
      context,
      aliases,
      aliasesByFirstWord,
      licenseAliasWords,
      true,
    )
  let restrictive = hasRestrictions(segments)
  if (restrictive) {
    const canonicalMatches = canonicalLicenseSegmentMatches(
      segments,
      licenses,
      { completeOnly: true },
    )
    restrictive =
      !canonicalMatches.some(Boolean) ||
      hasRestrictions(
        nonCanonicalLicenseSegments(segments, licenses, canonicalMatches),
      )
  }
  // Reuse the latest long context only within this synchronous ranking call.
  restrictiveNamedHeaderContextCache.set(licenses, { input, restrictive })
  return restrictive
}

function namedHeaderResults(
  input: string,
  licenses: LicenseEntry[],
  licenseById: Map<string, LicenseEntry>,
  inputType: MatchResult['inputType'],
  gnuContext: GnuReviewContext,
  options: { allowExactBareTitle?: boolean } = {},
): MatchResult[] {
  if (inputType !== 'license-header' && inputType !== 'unknown') return []

  input = withoutQuotedRightsRestrictions(
    markdownHeaderText(input, affirmativeSpdxBodyPrefix),
  )
  input = withoutKnownLicenseGrantQuestions(input, licenses)
  const aliases = getHeaderAliases(licenses)
  const licenseAliasWords = aliases.map((alias) => alias.words)
  let headerInput = licenseRestrictionClauseContext(input, true)
  if (headerInput !== input && /\/[/*]/.test(input)) {
    // Project plain comment content so ignored clauses cannot leave orphan shells.
    headerInput = licenseRestrictionClauseContext(
      stripCommentShell(input),
      true,
    )
  }
  const rawInputWords = aliasWords(headerInput)
  const inputWords =
    wordsAfterLicenseHeader(
      headerInput,
      licenseAliasWords,
      aliases,
      licenses,
    ) ??
    (inputType === 'license-header'
      ? (articleStrippedHeaderWords(
          rawInputWords,
          aliases,
          licenses,
          licenseAliasWords,
        ) ?? rawInputWords)
      : inputType === 'unknown' && options.allowExactBareTitle
        ? (bareLicenseAliasWords(headerInput, aliases, licenseAliasWords) ??
          exactBareLicenseTitleWords(headerInput, licenses) ??
          articleStrippedBareLicenseTitleWords(
            headerInput,
            aliases,
            licenses,
            licenseAliasWords,
          ))
        : undefined)
  if (!inputWords) return []
  const seenLicenseIds = new Set<string>()
  const results = aliases
    .filter(
      (alias) =>
        matchesHeaderAlias(
          inputWords,
          alias.words,
          licenseAliasWords,
          alias.sameLicenseWords,
        ) && !hasBareAliasTechnicalSubjectTail(inputWords, alias.words.length),
    )
    .filter((alias) => {
      if (seenLicenseIds.has(alias.licenseId)) return false
      seenLicenseIds.add(alias.licenseId)
      return true
    })
    .map((alias) => ({ alias, entry: licenseById.get(alias.licenseId) }))
    .filter((match): match is { alias: HeaderAlias; entry: LicenseEntry } =>
      Boolean(match.entry),
    )
    .map(({ alias, entry }) =>
      resultFromNamedHeader(
        entry,
        disambiguatedGnuHeaderContext(inputWords, alias, gnuContext),
        alias.legacyAlias,
      ),
    )
  if (
    results.length > 0 &&
    hasRestrictiveNamedHeaderContext(
      input,
      licenses,
      headerInput === input ? rawInputWords : undefined,
      headerInput !== input,
    )
  )
    return []
  return withGnuManualReviewCounterparts(results, gnuContext, licenseById)
}

function consistentNormalizedHeaderLineResults(
  input: string,
  licenses: LicenseEntry[],
  licenseById: Map<string, LicenseEntry>,
  knownIds: Set<string>,
  gnuContext: GnuReviewContext,
): MatchResult[] {
  const lines = input.split(/\r\n?|\n/).filter((line) => line.trim())
  if (lines.length < 2) return []

  let licenseId: string | undefined
  const lineIdsByCandidate = new Map<string, string[]>()
  for (const line of lines) {
    const suffixNormalizedLine = line
      .replace(/\(\s*(?:deprecated|legacy|obsolete)\s*\)\s*$/i, '')
      .trim()
    if (/[?？]\s*$/u.test(suffixNormalizedLine)) return []
    const candidateLine = suffixNormalizedLine
      .replace(/[.,;:!…。！：；，]\s*$/u, '')
      .trim()
    let lineIds = lineIdsByCandidate.get(candidateLine)
    if (lineIds === undefined) {
      const distinctSpdxIds = new Set(
        (candidateLine.match(/[A-Za-z0-9.+:-]+/g) || [])
          .map((token) => token.toLowerCase())
          .filter((token) => lowercaseOfficialSpdxLicenseIds.has(token)),
      )
      if (distinctSpdxIds.size > 1) return []
      const spdx = detectSpdxIdentifier(candidateLine, knownIds)
      const lineInputType = classifyInput(candidateLine, knownIds)
      const hasExplicitAnnotation =
        /^\s*(?:@licen[cs]e\b|licen[cs]e-identifier\s*:)/i.test(candidateLine)
      if (!spdx && lineInputType !== 'license-header' && !hasExplicitAnnotation)
        return []
      lineIds =
        spdx &&
        !spdx.hasCompoundExpression &&
        spdx.unsupportedIds.length === 0 &&
        spdx.ids.length === 1
          ? spdx.ids
          : namedHeaderResults(
              candidateLine,
              licenses,
              licenseById,
              'license-header',
              gnuContext,
              { allowExactBareTitle: true },
            ).map((result) => result.licenseId)
      lineIdsByCandidate.set(candidateLine, lineIds)
    }
    if (lineIds.length !== 1) return []
    if (licenseId && lineIds[0] !== licenseId) return []
    licenseId = lineIds[0]
  }

  const entry = licenseId ? licenseById.get(licenseId) : undefined
  return entry ? [resultFromNamedHeader(entry, gnuContext)] : []
}

function repeatedNonEmptyLine(input: string): string | undefined {
  let repeatedLine: string | undefined
  let lineCount = 0
  for (const line of input.split(/\r\n?|\n/)) {
    const trimmedLine = line.trim()
    if (!trimmedLine) continue
    if (repeatedLine === undefined) repeatedLine = trimmedLine
    else if (trimmedLine !== repeatedLine) return undefined
    lineCount += 1
  }
  return lineCount >= 2 ? repeatedLine : undefined
}

function namedHeaderConflictResults(
  input: string,
  excludedIds: Set<string>,
  licenses: LicenseEntry[],
  licenseById: Map<string, LicenseEntry>,
  knownIds?: Set<string>,
  negationInput = input,
): MatchResult[] {
  const trimmed = input.trim()
  if (!trimmed) return []
  if (knownIds && hasSpdxIdToken(trimmed, knownIds)) return []
  const notice = detectGnuNotice(trimmed)
  const context: GnuReviewContext = {
    notice,
    inputOrLater: hasOrLaterWording(notice),
  }
  return withoutProjectNegatedNamedResults(
    negationInput,
    namedHeaderResults(
      trimmed,
      licenses,
      licenseById,
      'license-header',
      context,
    ).filter((result) => !excludedIds.has(result.licenseId)),
    licenses,
  )
}

interface CurrentProjectNamedHeaderMatch {
  licenseId: string
  hasExplicitProjectSubject: boolean
  gnuNotice?: GnuNotice
}

function parseGnuGrantAliasList(
  loose: string,
  start: number,
  aliases: HeaderAlias[],
): { aliases: HeaderAlias[]; hasAlternatives: boolean } | undefined {
  const byFirstWord = headerAliasesByFirstWord(aliases)
  const matchedAliases = new Set<HeaderAlias>()
  let hasAlternatives = false
  const wordAt = (index: number): string => {
    const end = loose.indexOf(' ', index)
    return loose.slice(index, end < 0 ? loose.length : end)
  }
  let index = start
  let operands = 0
  while (index < loose.length) {
    let word = wordAt(index)
    if (isLicenseArticle(word)) {
      index += word.length + 1
      word = wordAt(index)
    }
    let aliasText = ''
    const alias = byFirstWord.get(word)?.find((candidate) => {
      const text = candidate.words.join(' ')
      const end = index + text.length
      if (
        !loose.startsWith(text, index) ||
        (end < loose.length && loose[end] !== ' ')
      )
        return false
      aliasText = text
      return true
    })
    if (!alias) return undefined
    index += aliasText.length
    operands += 1
    matchedAliases.add(alias)
    if (loose[index] === ' ' && wordAt(index + 1) === 'license') index += 8
    if (index === loose.length) break
    index += 1
    const connector = wordAt(index)
    if (isLicenseListConnector(connector)) {
      hasAlternatives ||= connector !== 'and'
      index += connector.length + 1
      if (index >= loose.length) return undefined
    }
  }
  return operands > 1
    ? { aliases: Array.from(matchedAliases), hasAlternatives }
    : undefined
}

function currentProjectNamedHeaderMatches(
  input: string,
  aliases: HeaderAlias[],
  licenseAliasWords = aliases.map((alias) => alias.words),
  includeGnuGrantLists = false,
): CurrentProjectNamedHeaderMatch[] {
  const matches: CurrentProjectNamedHeaderMatch[] = []
  const loose = normalizeHeaderLoose(input)
  const headerPattern = resetLicenseHeaderPattern(
    currentProjectNamedHeaderPattern,
  )
  let match: RegExpExecArray | null
  while ((match = headerPattern.exec(loose))) {
    const inputWords = wordsAfterHeaderMatch(
      loose,
      match.index + match[0].length,
    )
    if (!hasPotentialHeaderAlias(inputWords, licenseAliasWords)) continue
    const headerContext = licenseHeaderContext(
      loose,
      match.index,
      licenseAliasWords,
    )
    if (
      hasNegatedLicenseHeaderContext(
        loose,
        match.index,
        licenseAliasWords,
        input,
        headerContext,
      ) ||
      isScopedAwayLicenseHeaderContext(headerContext)
    )
      continue
    if (
      !hasCurrentLicenseHeaderContext(
        loose,
        match.index,
        licenseAliasWords,
        match[0],
        input,
        headerContext,
      )
    )
      continue
    const hasExplicitProjectSubject =
      hasStrongProjectSubjectHeaderContext(headerContext)
    if (includeGnuGrantLists) {
      // Keep a complete alias list under its already-validated shared context.
      const list = parseGnuGrantAliasList(
        loose,
        match.index + match[0].length,
        aliases,
      )
      for (const alias of list && !list.hasAlternatives ? list.aliases : []) {
        const hasExplicitGnuQualifier =
          gnuFamilyIds.has(alias.licenseId) &&
          ((alias.licenseId.endsWith('-only') &&
            alias.words.includes('only')) ||
            (alias.licenseId.endsWith('-or-later') &&
              (alias.words.includes('later') || alias.words.includes('plus'))))
        if (!hasExplicitGnuQualifier) continue
        const gnuNotice = detectGnuNotice(alias.licenseId)
        if (gnuNotice) {
          matches.push({
            licenseId: alias.licenseId,
            hasExplicitProjectSubject,
            gnuNotice,
          })
        }
      }
    }
    for (const alias of aliases) {
      if (
        matchesHeaderAlias(
          inputWords,
          alias.words,
          licenseAliasWords,
          alias.sameLicenseWords,
        ) &&
        !hasBareAliasTechnicalSubjectTail(inputWords, alias.words.length)
      ) {
        matches.push({
          licenseId: alias.licenseId,
          hasExplicitProjectSubject,
        })
      }
    }
  }
  return matches
}

function currentProjectNamedHeaderIds(
  input: string,
  aliases: HeaderAlias[],
): Set<string> {
  return new Set(
    currentProjectNamedHeaderMatches(input, aliases).map(
      (match) => match.licenseId,
    ),
  )
}

function conflictingLicenseLabelNamedBodyResults(
  input: string,
  licenses: LicenseEntry[],
  licenseById: Map<string, LicenseEntry>,
  labelIds = declaredLicenseLabelIds(input, licenses),
): MatchResult[] {
  if (labelIds.size === 0) return []
  const aliases = getHeaderAliases(licenses)
  const licenseAliasWords = aliases.map((alias) => alias.words)
  const body = bodyWithoutLicenseLabelLines(input, licenseAliasWords, {
    skipPrefixedStandaloneLabelValues: true,
  })
  const bodyHeaderIds = currentProjectNamedHeaderIds(body, aliases)
  if (
    bodyHeaderIds.size > 0 &&
    Array.from(bodyHeaderIds).every((id) => labelIds.has(id))
  )
    return []
  return namedHeaderConflictResults(
    body,
    labelIds,
    licenses,
    licenseById,
    undefined,
    input,
  )
}

function licenseLabelConflictResultsWithDiffDetails(
  input: string,
  results: MatchResult[],
  licenses: LicenseEntry[],
  includeDiffs: boolean,
): MatchResult[] {
  const aliases = getHeaderAliases(licenses)
  const body =
    bodyWithoutLicenseLabelLines(
      input,
      aliases.map((alias) => alias.words),
      { skipPrefixedStandaloneLabelValues: true },
    ) || input
  const resultsWithDiffInput = attachDiffInput(results, body)
  return resultsWithDiffDetails(
    body,
    resultsWithDiffInput,
    licenses,
    includeDiffs,
  )
}

function conflictingNamedHeadersAroundExactFullLicenseBody(
  input: string,
  licenses: LicenseEntry[],
  licenseById: Map<string, LicenseEntry>,
  knownIds: Set<string>,
): MatchResult[] {
  const bounds = containedSupportedFullLicenseBounds(input, licenses)
  if (!bounds) return []

  const normalizedInput = normalizeStrict(input)
  const excludedIds = new Set([bounds.entry.licenseId])
  const counterpartId = gnuCounterparts.get(bounds.entry.licenseId)
  const counterpartEntry = counterpartId
    ? licenseById.get(counterpartId)
    : undefined
  if (
    counterpartEntry &&
    normalizeStrict(counterpartEntry.text) ===
      normalizedInput.slice(bounds.start, bounds.end)
  ) {
    excludedIds.add(counterpartEntry.licenseId)
  }
  const prefix = normalizedInput.slice(0, bounds.start)
  const suffix = normalizedInput.slice(bounds.end)
  // Canonical license terms do not establish the scope of surrounding notes.
  const surroundingInput = prefix + '\n\n' + suffix
  const prefixResults = namedHeaderConflictResults(
    prefix,
    excludedIds,
    licenses,
    licenseById,
    knownIds,
    surroundingInput,
  )
  if (prefixResults.length > 0) return prefixResults

  return namedHeaderConflictResults(
    suffix,
    excludedIds,
    licenses,
    licenseById,
    knownIds,
    surroundingInput,
  )
}

function disambiguatedGnuHeaderContext(
  inputWords: string[],
  alias: HeaderAlias,
  fallback: GnuReviewContext,
): GnuReviewContext {
  if (alias.legacyAlias) return fallback
  const parsed = parseGnuLicenseId(alias.licenseId)
  if (!parsed) return fallback
  const wordsDisambiguate = alias.licenseId.endsWith('-or-later')
    ? hasWords(inputWords, ['or', 'later'])
    : alias.words.includes('only')
  if (!wordsDisambiguate) return fallback
  return {
    ...fallback,
    notice: {
      family: parsed.family,
      version: parsed.version,
      wording: inputWords.join(' '),
    },
    inputOrLater: alias.licenseId.endsWith('-or-later'),
  }
}

function hasWords(inputWords: string[], words: string[]): boolean {
  return inputWords.some((_, index) => matchesWordsAt(inputWords, index, words))
}

function spdxDeclarationPrefixEnd(
  expression: string,
  knownIds: Set<string>,
): number {
  let end = 0
  let tokenCount = 0
  for (const match of expression.matchAll(/[A-Za-z0-9.+:-]+|[()]/g)) {
    tokenCount += 1
    if (tokenCount > maxSpdxDeclarationPrefixTokens) break
    const matchEnd = (match.index ?? 0) + match[0].length
    const prefix = expression.slice(0, matchEnd).trim()
    const detected = detectSpdxIdentifier(
      'SPDX-License-Identifier: ' + prefix,
      knownIds,
    )
    if (detected?.expression === prefix) end = matchEnd
  }
  return end
}

function stripSpdxIdentifierFromLine(
  line: string,
  knownIds?: Set<string>,
): string {
  const field = readSpdxDeclaration(line)
  if (!field) return line
  const expression = field.value
  const wrapperTerminator = spdxCommentWrapperTerminator(
    expression,
    field.wrapper,
  )
  if (wrapperTerminator) {
    const wrappedLine = line.slice(
      0,
      field.valueStart + wrapperTerminator.index,
    )
    const wrappedTail = stripSpdxIdentifierFromLine(wrappedLine, knownIds)
    return [
      wrappedTail && hasRestrictiveTailSegment(wrappedTail) ? wrappedTail : '',
      expression.slice(wrapperTerminator.end).trimStart(),
    ]
      .filter(Boolean)
      .join('\n')
  }
  if (!knownIds) {
    const trimmedExpression = trimSpdxExpressionTail(expression)
    const expressionTail = expression
      .slice(trimmedExpression.length)
      .trimStart()
    let tail = ''
    if (expressionTail.startsWith(';')) {
      tail = expressionTail.slice(1).trimStart()
    } else if (!expressionTail) {
      const strippedTail = stripLeadingSpdxLikeTailTokens(trimmedExpression)
      if (strippedTail !== trimmedExpression) {
        tail = strippedTail
      }
      const semicolonIndex = tail ? -1 : expression.indexOf(';')
      if (semicolonIndex >= 0) {
        tail = stripLeadingSpdxLikeTailTokens(
          expression.slice(semicolonIndex + 1).trimStart(),
        )
      }
    }
    return tail && hasRestrictiveTailSegment(tail) ? tail : ''
  }
  const declarationEnd = spdxDeclarationPrefixEnd(expression, knownIds)
  if (declarationEnd === 0) return expression.trimStart()
  let tail = stripLeadingSpdxLikeTailTokens(
    expression.slice(declarationEnd).trimStart(),
    knownIds,
    { allowBareLeadingToken: false },
  )
  if (/^(?:-->|\*\/)\s*$/.test(tail)) return ''
  const expressionWithoutInlineComment = trimSpdxInlineCommentTail(expression)
  if (expressionWithoutInlineComment.length < expression.trimEnd().length) {
    const inlineDeclarationEnd = spdxDeclarationPrefixEnd(
      expressionWithoutInlineComment,
      knownIds,
    )
    tail = stripLeadingSpdxLikeTailTokens(
      expressionWithoutInlineComment.slice(inlineDeclarationEnd).trimStart(),
      knownIds,
      { allowBareLeadingToken: false },
    )
  }
  if (!tail.startsWith(';')) return tail
  const semicolonTail = tail.slice(1).trimStart()
  const restrictiveTail = stripLeadingSpdxLikeTailTokens(
    semicolonTail,
    knownIds,
  )
  return restrictiveTail && hasRestrictiveTailSegment(restrictiveTail)
    ? restrictiveTail
    : ''
}

function spdxDetectionForExpression(
  expression: string,
  declarationEnd: number,
  knownIds: Set<string>,
): SpdxDetection | undefined {
  const declaration = expression.slice(0, declarationEnd).trim()
  return detectSpdxIdentifier(
    'SPDX-License-Identifier: ' + declaration,
    knownIds,
  )
}

function isSimpleSpdxIdDeclaration(declaration: SpdxDetection): boolean {
  return (
    declaration.ids.length === 1 &&
    declaration.unsupportedIds.length === 0 &&
    !declaration.hasCompoundExpression &&
    !declaration.hasWithException
  )
}

function isBenignSpdxAnnotationTail(
  tail: string,
  declaration: SpdxDetection,
  aliases: HeaderAlias[] = [],
): boolean {
  const trimmed = tail.trim()
  if (!isSimpleSpdxIdDeclaration(declaration)) return false
  if (/^licen[cs]e$/i.test(trimmed)) return true

  const parenthesized = /^\(([^()]*)\)$/.exec(trimmed)
  if (!parenthesized) return false

  const annotation = parenthesized[1].trim()
  if (hasRestrictiveTailSegment(annotation)) return false
  return annotationMatchesDeclaredSpdxId(annotation, declaration.ids, aliases)
}

function trailingBalancedParenthesizedAnnotation(
  value: string,
): { header: string; annotation: string } | undefined {
  const trimmed = value.trim()
  if (!trimmed.endsWith(')')) return undefined
  let depth = 0
  for (let index = trimmed.length - 1; index >= 0; index -= 1) {
    const char = trimmed[index]
    if (char === ')') {
      depth += 1
    } else if (char === '(') {
      depth -= 1
      if (depth === 0) {
        if (index === 0 || !/\s/.test(trimmed[index - 1] || '')) {
          return undefined
        }
        const header = trimmed.slice(0, index).trim()
        const annotation = trimmed.slice(index + 1, -1).trim()
        return header && annotation ? { header, annotation } : undefined
      }
      if (depth < 0) return undefined
    }
  }
  return undefined
}

function annotationMatchesDeclaredSpdxId(
  annotation: string,
  declaredIds: string[],
  aliases: HeaderAlias[],
): boolean {
  const words = aliasWords(annotation)
  if (words.length === 0) return false
  const annotationWordVariants =
    words[0] === 'the' ? [words, words.slice(1)] : [words]

  return declaredIds.some((licenseId) =>
    aliases.some(
      (alias) =>
        alias.licenseId === licenseId &&
        annotationWordVariants.some((annotationWords) =>
          annotationMatchesHeaderAliasWords(annotationWords, alias.words),
        ),
    ),
  )
}

function annotationMatchesHeaderAliasWords(
  annotationWords: string[],
  aliasWords: string[],
): boolean {
  if (
    annotationWords.length === aliasWords.length &&
    matchesWordsAt(annotationWords, 0, aliasWords)
  )
    return true

  if (
    annotationWords.join(' ') === 'public domain' &&
    hasWords(aliasWords, annotationWords)
  )
    return true

  if (!matchesWordsAt(aliasWords, 0, annotationWords)) return false
  if (!annotationWords.includes('license')) return false
  return aliasWords
    .slice(annotationWords.length)
    .every((word) => /^(?:v|version|[0-9]+)$/.test(word))
}

function spdxCommentWrapperTerminator(
  expression: string,
  wrapper?: string,
): { index: number; end: number } | undefined {
  if (!wrapper) return undefined
  const index = expression.indexOf(wrapper)
  return index < 0 ? undefined : { index, end: index + wrapper.length }
}

function trimSpdxAnnotationCommentWrapperTail(
  expression: string,
  wrapper?: string,
): string {
  const expressionWithoutInlineComment = trimSpdxInlineCommentTail(expression)
  const wrapperTerminator = spdxCommentWrapperTerminator(
    expressionWithoutInlineComment,
    wrapper,
  )
  if (!wrapperTerminator) return expressionWithoutInlineComment

  const bodyAfterTerminator = expressionWithoutInlineComment
    .slice(wrapperTerminator.end)
    .trim()
  if (bodyAfterTerminator) return expressionWithoutInlineComment
  return expressionWithoutInlineComment.slice(0, wrapperTerminator.index).trim()
}

function spdxDeclarationLineHasCommentWrapperBody(line: string): boolean {
  const field = readSpdxDeclaration(line)
  if (!field) return false
  const expression = field.value
  const wrapperTerminator = spdxCommentWrapperTerminator(
    expression,
    field.wrapper,
  )
  if (!wrapperTerminator) return false
  return expression.slice(wrapperTerminator.end).trim() !== ''
}

function isBenignMalformedSpdxAnnotationLine(
  line: string,
  knownIds: Set<string>,
  aliases: HeaderAlias[] = [],
): boolean {
  const field = readSpdxDeclaration(line)
  if (!field) return false
  const expressionWithoutInlineComment = trimSpdxAnnotationCommentWrapperTail(
    field.value,
    field.wrapper,
  )
  const declarationEnd = spdxDeclarationPrefixEnd(
    expressionWithoutInlineComment,
    knownIds,
  )
  if (declarationEnd === 0) return false
  const declaration = spdxDetectionForExpression(
    expressionWithoutInlineComment,
    declarationEnd,
    knownIds,
  )
  if (!declaration) return false
  const tail = expressionWithoutInlineComment.slice(declarationEnd).trimStart()
  return isBenignSpdxAnnotationTail(tail, declaration, aliases)
}

function hasRestrictiveTailSegment(tail: string): boolean {
  return (
    hasRestrictiveLicenseLabelSuffix(tail) ||
    hasProjectRestrictiveBodySegment(tail, true)
  )
}

function stripParenthesizedText(text: string): string {
  let depth = 0
  let stripped = ''
  for (const char of text) {
    if (char === '(') {
      depth += 1
      if (depth === 1) stripped += ' '
    } else if (char === ')' && depth > 0) {
      depth -= 1
      if (depth === 0) stripped += ' '
    } else if (depth === 0) {
      stripped += char
    }
  }
  return stripped
}

function hasRestrictiveAnnotationText(text: string): boolean {
  const stripped = stripParenthesizedText(text)
  const candidates = stripped === text ? [text] : [text, stripped]
  return candidates.some((candidate) => {
    const words = aliasWords(candidate)
    return (
      hasRestrictiveTailSegment(candidate) ||
      hasRestrictiveLicenseTail(words, 0)
    )
  })
}

function stripLeadingSpdxLikeTailTokens(
  tail: string,
  knownIds?: Set<string>,
  options: { allowBareLeadingToken?: boolean } = {},
): string {
  const allowBareLeadingToken = options.allowBareLeadingToken ?? true
  if (!allowBareLeadingToken) {
    if (!/^\s*(?:[,;]|\band\b|\bor\b)\s*/i.test(tail)) {
      const strippedTail = stripLeadingSpdxLikeTailTokens(tail, knownIds)
      return strippedTail !== tail.trimStart() &&
        hasRestrictiveTailSegment(strippedTail)
        ? strippedTail
        : tail.trimStart()
    }
  }
  let offset = 0
  let stripped = false
  while (offset < tail.length) {
    const separator = /^\s*(?:(?:[,;]|\band\b|\bor\b)\s*)?/i.exec(
      tail.slice(offset),
    )!
    const tokenStart = offset + separator[0].length
    const token = /^[A-Za-z0-9.+:-]+/.exec(tail.slice(tokenStart))
    if (!token || !isSpdxLikeIdToken(token[0], knownIds)) break
    stripped = true
    offset = tokenStart + token[0].length
  }
  return stripped ? tail.slice(offset).trimStart() : tail.trimStart()
}

function isOnlySpdxLikeLicenseHeaderTail(
  body: string,
  knownIds: Set<string>,
): boolean {
  if (body.includes('\n') || body.includes('\r')) return false
  const strippedTail = stripLeadingSpdxLikeTailTokens(body, knownIds)
  return (
    strippedTail !== body.trimStart() &&
    /^(?:licen[cs]e)?$/i.test(strippedTail.trim())
  )
}

function hasSpdxIdentifierDeclarationLine(input: string): boolean {
  return input.split(/\r\n?|\n/).some((line) => readSpdxDeclaration(line))
}

function isStandaloneSpdxCommentWrapperLine(line: string): boolean {
  return /^(?:\/\*+!?|\*+\/?|\*+!?\s*\/|<!--|-->)$/.test(line.trim())
}

function bodyWithoutSpdxLines(input: string, knownIds?: Set<string>): string {
  const hasSpdxDeclaration = hasSpdxIdentifierDeclarationLine(input)
  return input
    .split(/\r\n?|\n/)
    .map((line) =>
      hasSpdxDeclaration && isStandaloneSpdxCommentWrapperLine(line)
        ? ''
        : stripSpdxIdentifierFromLine(line, knownIds),
    )
    .join('\n')
    .trim()
}

function spdxDeclarationLineValue(line: string): string {
  const field = readSpdxDeclaration(line)
  if (!field) return ''
  return trimSpdxAnnotationCommentWrapperTail(field.value, field.wrapper).trim()
}

function spdxDeclarationLineDeclaredValue(line: string): string {
  const field = readSpdxDeclaration(line)
  if (!field) return ''
  const expression = trimSpdxInlineCommentTail(field.value)
  const wrapperTerminator = spdxCommentWrapperTerminator(
    expression,
    field.wrapper,
  )
  return (
    wrapperTerminator
      ? expression.slice(0, wrapperTerminator.index)
      : expression
  ).trim()
}

function spdxDeclarationLineValues(input: string): string[] {
  return input
    .split(/\r\n?|\n/)
    .filter((line) => !spdxDeclarationLineHasCommentWrapperBody(line))
    .map(spdxDeclarationLineValue)
    .filter(Boolean)
}

function trailingParenthesizedAnnotation(
  value: string,
): { header: string; annotation: string } | undefined {
  const parenthesized = trailingBalancedParenthesizedAnnotation(value)
  if (!parenthesized) return undefined
  const { header, annotation } = parenthesized
  if (!header || !annotation || /[()]/.test(header)) return undefined
  return { header, annotation }
}

function isSafeMalformedSpdxHeaderValue(value: string): boolean {
  if (/;/.test(value) || /\b(?:AND|OR|WITH)\b/.test(value)) return false
  if (!/[()]/.test(value)) return true
  return Boolean(trailingParenthesizedAnnotation(value))
}

function parenthesizedAnnotationMatchesHeader(
  header: string,
  annotation: string,
  aliases: HeaderAlias[],
): boolean {
  const headerWords = aliasWords(header)
  const headerStart = bareTitleLeadingArticles.has(headerWords[0] || '') ? 1 : 0
  const annotationWords = aliasWords(annotation)
  const annotationWordVariants =
    annotationWords[0] === 'the'
      ? [annotationWords, annotationWords.slice(1)]
      : [annotationWords]
  const headerIds = new Set(
    aliases
      .filter((alias) => matchesWordsAt(headerWords, headerStart, alias.words))
      .map((alias) => alias.licenseId),
  )
  return aliases.some(
    (alias) =>
      headerIds.has(alias.licenseId) &&
      annotationWordVariants.some((words) =>
        annotationMatchesHeaderAliasWords(words, alias.words),
      ),
  )
}

function malformedSpdxHeaderValueVariants(
  value: string,
  aliases: HeaderAlias[],
): string[] {
  const variants = [value, value.replace(/,\s*/g, ' ')]
  const parenthesized = trailingParenthesizedAnnotation(value)
  if (
    parenthesized &&
    /\b(?:licen[cs]e|unlicense|public domain|cc0|creative commons zero)\b/.test(
      normalizeHeaderLoose(parenthesized.header),
    ) &&
    parenthesizedAnnotationMatchesHeader(
      parenthesized.header,
      parenthesized.annotation,
      aliases,
    )
  ) {
    variants.push(parenthesized.header)
  }
  for (const variant of [...variants]) {
    variants.push(variant.replace(/^(?:the|a|an)\s+/i, ''))
  }
  return Array.from(new Set(variants))
}

function isMalformedSpdxHeaderFallbackValue(
  value: string,
  aliases: HeaderAlias[],
): boolean {
  if (!isSafeMalformedSpdxHeaderValue(value)) return false
  const parenthesized = trailingParenthesizedAnnotation(value)
  return parenthesized
    ? parenthesizedAnnotationMatchesHeader(
        parenthesized.header,
        parenthesized.annotation,
        aliases,
      )
    : true
}

function isMalformedSpdxNamedHeaderValue(
  value: string,
  knownIds: Set<string>,
): boolean {
  const loose = normalizeHeaderLoose(value)
  if (
    !/\b(?:licen[cs]e|unlicense|public domain|cc0|creative commons zero)\b/.test(
      loose,
    )
  )
    return false
  const spdxLikeTokens = new Set(
    (value.match(/[A-Za-z0-9.+:-]+/g) || [])
      .filter((token) => isSpdxLikeIdToken(token, knownIds))
      .map((token) => token.toLowerCase()),
  )
  return spdxLikeTokens.size <= 1
}

type DeclarationHeaderAliasMatch = {
  licenseId: string
  end: number
}

function declarationHeaderAliasMatches(
  value: string,
  aliasesByFirstWord: Map<string, HeaderAlias[]>,
): { words: string[]; matches: DeclarationHeaderAliasMatch[] } {
  const words = aliasWords(value)
  const matches: DeclarationHeaderAliasMatch[] = []
  for (let index = 0; index < words.length; index += 1) {
    const aliases = aliasesByFirstWord.get(words[index])
    if (!aliases) continue
    const remainingWords = words.slice(index)
    const alias = aliases.find((candidate) => {
      if (!matchesWordsAt(words, index, candidate.words)) return false
      const tail = remainingWords.slice(candidate.words.length).join(' ')
      const hasRestrictiveTail =
        hasRestrictiveTailSegment(tail) ||
        hasRestrictiveLicenseTail(remainingWords, candidate.words.length)
      return (
        !hasBareAliasTechnicalSubjectTail(
          remainingWords,
          candidate.words.length,
        ) || hasRestrictiveTail
      )
    })
    if (!alias) continue
    matches.push({
      licenseId: alias.licenseId,
      end: index + alias.words.length,
    })
    index += alias.words.length - 1
  }
  return { words, matches }
}

function spdxLikeDeclarationReferenceKey(
  token: string,
  knownIds: Set<string>,
): string {
  const lowercaseToken = token.toLowerCase()
  for (const knownId of knownIds) {
    if (knownId.toLowerCase() === lowercaseToken) return knownId
  }
  return lowercaseToken
}

function hasMultipleSpdxLikeDeclarationReferences(
  input: string,
  knownIds: Set<string>,
  aliases: HeaderAlias[],
): boolean {
  const referenceKeys = new Set<string>()
  const aliasesByFirstWord = headerAliasesByFirstWord(aliases)
  for (const line of input.split(/\r\n?|\n/)) {
    // Accumulate across declaration lines; any mixed references disable fallback.
    const value = spdxDeclarationLineDeclaredValue(line)
    if (!value) continue
    for (const token of value.match(/[A-Za-z0-9.+:-]+/g) || []) {
      if (isSpdxLikeIdToken(token, knownIds)) {
        referenceKeys.add(spdxLikeDeclarationReferenceKey(token, knownIds))
      }
    }
    for (const match of declarationHeaderAliasMatches(value, aliasesByFirstWord)
      .matches) {
      referenceKeys.add(match.licenseId)
    }
    if (referenceKeys.size > 1) return true
  }
  return false
}

function restrictiveMalformedSpdxDeclarationTail(
  value: string,
): string | undefined {
  const semicolonIndex = value.indexOf(';')
  if (semicolonIndex < 0) return undefined
  const tail = value.slice(semicolonIndex + 1).trim()
  if (
    /^licenseref (?:proprietary|closed source|confidential)$/.test(
      normalizeHeaderLoose(tail),
    )
  )
    return undefined
  if (tail && hasRestrictiveAnnotationText(tail)) return tail
  return undefined
}

function trailingRestrictiveParenthesizedAnnotation(
  value: string,
  aliases: HeaderAlias[],
  options: { allowShortHeaderAlias?: boolean } = {},
): string | undefined {
  const parenthesized = trailingBalancedParenthesizedAnnotation(value)
  if (!parenthesized) return undefined
  const { header, annotation } = parenthesized
  if (!header || !annotation || !hasRestrictiveAnnotationText(annotation))
    return undefined

  const words = aliasWords(header)
  const aliasStart = bareTitleLeadingArticles.has(words[0] || '') ? 1 : 0
  return aliases.some(
    (alias) =>
      alias.words.some((word) => word === 'license' || word === 'licence') &&
      matchesWordsAt(words, aliasStart, alias.words),
  ) ||
    (options.allowShortHeaderAlias &&
      aliases.some((alias) => matchesWordsAt(words, aliasStart, alias.words)))
    ? annotation
    : undefined
}

function malformedSpdxNamedHeaderRestrictiveTail(
  line: string,
  aliases: HeaderAlias[],
  options: { allowShortHeaderAlias?: boolean } = {},
): string | undefined {
  const hasWrapperBody = spdxDeclarationLineHasCommentWrapperBody(line)
  const hasWrapperDeclaration = Boolean(readSpdxDeclaration(line)?.wrapper)
  const value = hasWrapperBody
    ? spdxDeclarationLineDeclaredValue(line)
    : spdxDeclarationLineValue(line)
  if (!value) return undefined
  const semicolonTail = restrictiveMalformedSpdxDeclarationTail(value)
  if (semicolonTail) return semicolonTail
  const parenthesizedTail = trailingRestrictiveParenthesizedAnnotation(
    value,
    aliases,
    {
      allowShortHeaderAlias:
        options.allowShortHeaderAlias || hasWrapperDeclaration,
    },
  )
  if (parenthesizedTail) return parenthesizedTail
  if (!isSafeMalformedSpdxHeaderValue(value)) return undefined

  const parenthesized = trailingParenthesizedAnnotation(value)
  const words = aliasWords(parenthesized?.header ?? value)
  const aliasStart = bareTitleLeadingArticles.has(words[0] || '') ? 1 : 0
  for (const alias of aliases) {
    if (!alias.words.some((word) => word === 'license' || word === 'licence'))
      continue
    if (!matchesWordsAt(words, aliasStart, alias.words)) continue
    const tailStart = aliasStart + alias.words.length
    const tail = parenthesized
      ? parenthesized.annotation
      : words.slice(tailStart).join(' ')
    const tailWords = parenthesized ? aliasWords(tail) : words
    const tailIndex = parenthesized ? 0 : tailStart
    if (
      tail &&
      (hasRestrictiveAnnotationText(tail) ||
        hasRestrictiveLicenseTail(tailWords, tailIndex))
    )
      return tail
  }
  if (hasWrapperBody) {
    const wrapperTail = parenthesized?.annotation ?? value
    if (hasRestrictiveAnnotationText(wrapperTail)) return wrapperTail
  }
  if (!parenthesized && hasRestrictiveTailSegment(value)) return value
  return undefined
}

function hasMalformedSpdxNamedHeaderRestrictiveTail(
  input: string,
  aliases: HeaderAlias[],
): boolean {
  const lines = input.split(/\r\n?|\n/)
  const hasBodyOutsideSpdxDeclarations = lines.some(
    (line) =>
      line.trim() !== '' &&
      !isStandaloneSpdxCommentWrapperLine(line) &&
      !readSpdxDeclaration(line),
  )
  return lines.some((line) =>
    Boolean(
      malformedSpdxNamedHeaderRestrictiveTail(line, aliases, {
        allowShortHeaderAlias: hasBodyOutsideSpdxDeclarations,
      }),
    ),
  )
}

function isMalformedSpdxNamedHeaderLine(
  line: string,
  knownIds: Set<string>,
): boolean {
  if (spdxDeclarationLineHasCommentWrapperBody(line)) return false
  const value = spdxDeclarationLineValue(line)
  if (!value) return false
  return (
    isSafeMalformedSpdxHeaderValue(value) &&
    isMalformedSpdxNamedHeaderValue(value, knownIds)
  )
}

type MalformedSpdxNamedHeaderInput = {
  text: string
  allowHeaderFallback: boolean
}

function malformedSpdxNamedHeaderInputs(
  input: string,
  knownIds: Set<string>,
  aliases: HeaderAlias[],
): MalformedSpdxNamedHeaderInput[] {
  const safeDeclarationValues = Array.from(
    new Set(
      spdxDeclarationLineValues(input).filter((value) =>
        isMalformedSpdxHeaderFallbackValue(value, aliases),
      ),
    ),
  )
  const safeDeclarationValueInputs =
    safeDeclarationValues.length === 1
      ? malformedSpdxHeaderValueVariants(
          safeDeclarationValues[0] || '',
          aliases,
        )
      : []
  const inputs = new Map<string, boolean>()
  const addInput = (text: string, allowHeaderFallback: boolean): void => {
    const trimmed = text.trim()
    if (!trimmed) return
    inputs.set(trimmed, (inputs.get(trimmed) ?? false) || allowHeaderFallback)
  }
  const strippedBody = bodyWithoutSpdxLines(input, knownIds)
  if (!/^\([^()]*\)$/.test(strippedBody)) addInput(strippedBody, false)
  for (const value of safeDeclarationValueInputs) {
    addInput(value, isMalformedSpdxNamedHeaderValue(value, knownIds))
  }
  return Array.from(inputs, ([text, allowHeaderFallback]) => ({
    text,
    allowHeaderFallback,
  }))
}

function bodyWithoutBenignMalformedSpdxAnnotationLines(
  input: string,
  knownIds: Set<string>,
  aliases: HeaderAlias[],
): string {
  const lines = input.split(/\r\n?|\n/)
  const hasBodyOutsideSpdxDeclarations = lines.some(
    (line) =>
      line.trim() !== '' &&
      !isStandaloneSpdxCommentWrapperLine(line) &&
      !readSpdxDeclaration(line),
  )
  return lines
    .map((line) => {
      const restrictiveTail = malformedSpdxNamedHeaderRestrictiveTail(
        line,
        aliases,
        { allowShortHeaderAlias: hasBodyOutsideSpdxDeclarations },
      )
      if (restrictiveTail) return restrictiveTail
      if (isStandaloneSpdxCommentWrapperLine(line)) return ''
      return isBenignMalformedSpdxAnnotationLine(line, knownIds, aliases) ||
        isMalformedSpdxNamedHeaderLine(line, knownIds)
        ? ''
        : stripSpdxIdentifierFromLine(line, knownIds)
    })
    .join('\n')
    .trim()
}

function hasNonSpdxBodyLine(input: string): boolean {
  return input
    .split(/\r\n?|\n/)
    .some(
      (line) =>
        line.trim() !== '' &&
        !isStandaloneSpdxCommentWrapperLine(line) &&
        !readSpdxDeclaration(line),
    )
}

function hasOnlyEmptySpdxDeclarationLines(input: string): boolean {
  const lines = input.split(/\r\n?|\n/)
  let foundSpdxLine = false
  for (const line of lines) {
    if (!readSpdxDeclaration(line)) continue
    foundSpdxLine = true
    if (spdxDeclarationLineValue(line)) return false
  }
  return foundSpdxLine
}

function hasOnlyBenignMalformedSpdxAnnotationLines(
  input: string,
  knownIds: Set<string>,
  aliases: HeaderAlias[],
): boolean {
  let foundSpdxLine = false
  for (const line of input.split(/\r\n?|\n/)) {
    if (!readSpdxDeclaration(line)) continue
    foundSpdxLine = true
    if (!isBenignMalformedSpdxAnnotationLine(line, knownIds, aliases))
      return false
  }
  return foundSpdxLine
}

function supportedSpdxLineIds(
  input: string,
  knownIds: Set<string>,
): Set<string> {
  const canonicalIdByLowercase = canonicalKnownIdByLowercaseFor(knownIds)
  const ids = new Set<string>()
  for (const expression of spdxLineExpressions(input, knownIds)) {
    if (/(?:^|\s)(?:-->|\*\/)(?:\s|$)/.test(expression)) continue
    const tokenMatches = Array.from(expression.matchAll(/[A-Za-z0-9.+:-]+/g))
    const punctuatedListIds = supportedPunctuatedSpdxIdListIds(
      expression,
      knownIds,
    )
    const lowercaseOperatorIds = spdxLikeLowercaseOperatorBodyIds(
      expression,
      knownIds,
    )
    const tokens = hasValidSpdxExpressionShape(expression)
      ? tokenMatches.map((match) => match[0])
      : punctuatedListIds
        ? Array.from(punctuatedListIds)
        : lowercaseOperatorIds.length > 0
          ? lowercaseOperatorIds
          : tokenMatches[0]?.index === 0
            ? [tokenMatches[0][0]]
            : []
    for (const token of tokens) {
      if (!isSpdxExpressionIdToken(token)) continue
      const id = canonicalIdByLowercase.get(token.toLowerCase())
      if (id) {
        ids.add(id)
        continue
      }
      const legacyCandidates = legacyAliasCandidatesByLowercase.get(
        token.toLowerCase(),
      )
      if (legacyCandidates) {
        for (const candidate of legacyCandidates) {
          if (knownIds.has(candidate)) ids.add(candidate)
        }
      }
    }
  }
  return ids
}

function hasMalformedSpdxPunctuationIdList(
  input: string,
  knownIds: Set<string>,
): boolean {
  for (const expression of spdxLineExpressions(input, knownIds)) {
    const ids = supportedPunctuatedSpdxIdListIds(expression, knownIds)
    if (ids && ids.size > 1) return true
  }
  return false
}

function supportedPunctuatedSpdxIdListIds(
  expression: string,
  knownIds: Set<string>,
): Set<string> | undefined {
  if (
    !/^[A-Za-z0-9.+:-]+(?:\s*[,;/]\s*[A-Za-z0-9.+:-]+)+$/.test(
      expression.trim(),
    )
  )
    return undefined
  const canonicalIdByLowercase = canonicalKnownIdByLowercaseFor(knownIds)
  const ids = new Set<string>()
  const rawIds = new Set<string>()
  for (const match of expression.matchAll(/[A-Za-z0-9.+:-]+/g)) {
    const token = match[0].toLowerCase()
    const id = canonicalIdByLowercase.get(token)
    if (id) {
      ids.add(id)
      rawIds.add(id.toLowerCase())
      continue
    }
    const legacyCandidates = legacyAliasCandidatesByLowercase.get(token)
    if (legacyCandidates) {
      rawIds.add(token)
      for (const candidate of legacyCandidates) {
        if (knownIds.has(candidate)) ids.add(candidate)
      }
    }
  }
  return rawIds.size > 1 && ids.size > 1 ? ids : undefined
}

function hasThirdPartyRestrictiveScopeBody(input: string): boolean {
  const loose = normalizeHeaderLoose(input)
  for (const match of loose.matchAll(thirdPartyRestrictiveScopeAnchorPattern)) {
    let index = (match.index ?? 0) + match[0].length
    for (
      let skippedTokens = 0;
      skippedTokens <= maxThirdPartyRestrictiveScopeSkippedTokens;
      skippedTokens += 1
    ) {
      if (thirdPartyRestrictiveScopePhraseFollows(loose, index)) return true
      if (skippedTokens === maxThirdPartyRestrictiveScopeSkippedTokens) break
      const nextIndex = thirdPartyScopeTokenEnd(loose, index)
      if (nextIndex === undefined) break
      index = nextIndex
    }
  }
  return false
}

function thirdPartyRestrictiveScopePhraseFollows(
  loose: string,
  index: number,
): boolean {
  if (loose[index] !== ' ') return false
  return thirdPartyRestrictiveScopePhrasePattern.test(
    loose.slice(index + 1, index + 80),
  )
}

function thirdPartyScopeTokenEnd(
  loose: string,
  index: number,
): number | undefined {
  if (loose[index] !== ' ') return undefined
  const start = index + 1
  if (
    thirdPartyScopeTokenStartsWith(loose, start, 'this') ||
    thirdPartyScopeTokenStartsWith(loose, start, 'the') ||
    thirdPartyScopeTokenStartsWith(loose, start, 'our')
  )
    return undefined
  let end = start
  while (
    end < loose.length &&
    isThirdPartyScopeTokenChar(loose.charCodeAt(end))
  )
    end += 1
  return end > start ? end : undefined
}

function thirdPartyScopeTokenStartsWith(
  loose: string,
  start: number,
  token: string,
): boolean {
  return (
    loose.startsWith(token, start) &&
    !isThirdPartyScopeTokenChar(loose.charCodeAt(start + token.length))
  )
}

function isThirdPartyScopeTokenChar(codeUnit: number): boolean {
  return (
    (codeUnit >= 48 && codeUnit <= 57) ||
    (codeUnit >= 97 && codeUnit <= 122) ||
    codeUnit === 60 ||
    codeUnit === 62
  )
}

const historicalRestrictiveStateSegmentPattern = new RegExp(
  `^(?:(?:previously|formerly|originally|initially|first|once) ${noPartHeaderSubjectPattern} (?:was|were|had been)|${noPartHeaderSubjectPattern} (?:(?:was|were|had been) (?:previously|formerly|originally|initially|first|once)|used to be)) (?:proprietary|closed source|all rights reserved)$`,
)
const currentProjectClauseStartPattern = new RegExp(
  `^${strongProjectSubjectExpression} (?:is|are|has been|have been|remains|remain|uses|use|requires|require|must|shall)(?: |$)`,
)

function projectRestrictionContext(input: string): string {
  const parts: string[] = []
  const ranges = bodyTextSegmentRanges(input)
  let cursor = 0
  for (let index = 0; index < ranges.length; index += 1) {
    const start = ranges[index].start
    let text = ranges[index].text
    let replacement = historicalRestrictiveStateSegmentPattern.test(
      normalizeHeaderLoose(text),
    )
      ? ''
      : annotatedThirdPartyRestrictiveSubject(text)
    if (
      replacement === undefined &&
      thirdPartyRestrictiveSubjectStartPattern.test(normalizeHeaderLoose(text))
    ) {
      const end = Math.min(ranges.length, index + 32)
      for (let nextIndex = index + 1; nextIndex < end; nextIndex += 1) {
        const previous = ranges[nextIndex - 1]
        const next = ranges[nextIndex]
        if (
          !/^[\t \r\n]+$/.test(
            input.slice(previous.start + previous.text.length, next.start),
          )
        )
          break
        const joined = input.slice(start, next.start + next.text.length)
        if (aliasWords(joined).length > 32) break
        const annotation = annotatedThirdPartyRestrictiveSubject(joined)
        if (annotation === undefined) continue
        replacement = annotation
        text = joined
        index = nextIndex
        break
      }
    }
    if (replacement === undefined) {
      const conjunction = /\b(?:but|and|however|though|although)(?=\s)/i.exec(
        text,
      )
      const boundary = conjunction?.index ?? 0
      const prefix = text.slice(0, boundary).trimEnd()
      const history = prefix.endsWith(',') ? prefix.slice(0, -1) : prefix
      if (
        conjunction &&
        /[\s,]/.test(text[boundary - 1] || '') &&
        historicalRestrictiveStateSegmentPattern.test(
          normalizeHeaderLoose(history),
        ) &&
        currentProjectClauseStartPattern.test(
          normalizeHeaderLoose(text.slice(boundary + conjunction[0].length)),
        )
      ) {
        replacement = ' '.repeat(history.length) + text.slice(history.length)
      }
    }
    if (replacement === undefined || replacement.length > text.length) continue
    // Preserve body boundaries and third-party scope in restriction-only text.
    parts.push(input.slice(cursor, start), replacement.padEnd(text.length))
    cursor = start + text.length
  }
  if (cursor === 0) return input
  parts.push(input.slice(cursor))
  return parts.join('')
}

const projectPossessiveLicensePrefix =
  "(?:this|the|our) project['\u2019]s licen[cs]e is "
const licensedUnderPredicate =
  'licen[cs]ed(?: (?<exclusive>exclusively|solely))? under'
const projectDeclarationPrefix = `(?:(?<subject>${projectPurposeDeclarationSubjectPattern}) (?:is|are) )?`
const stateUnderPredicate = `(?:${projectPurposeDeclarationSubjectPattern} )?(?:is|are) under`
const affirmativePredicate = `${projectDeclarationPrefix}(?:(?:dual[- ])?(?<grant>${licensedUnderPredicate})|${passiveLicenseDeclarationPredicate})|${stateUnderPredicate}`
const affirmativeSpdxBodyPrefix = new RegExp(
  `^(?:(?<predicate>${affirmativePredicate}) (?:(?:the )?terms (?:and conditions )?of )?|${projectPossessiveLicensePrefix}|licen[cs]e: *)`,
  'i',
)

const explicitSpdxBodySubject = new RegExp(
  `^(?:${projectPurposeDeclarationSubjectPattern} (?:is|are) |${projectPossessiveLicensePrefix})`,
  'i',
)

function hasSpdxBodyLicenseCue(
  loose: string,
  aliases: Map<string, HeaderAlias[]>,
): boolean {
  for (const match of loose.matchAll(cloneLicenseHeaderPattern())) {
    if (!isAdjectiveLicenseHeaderPrefix(match[0])) return true
  }
  return hasLicenseAliasInWords(loose.split(' '), aliases)
}

function standaloneSpdxBodyDeclaration(
  input: string,
  licenses: LicenseEntry[],
  declaredIds: Set<string>,
): string {
  const lines = input.split(/\r\n?|\n/)
  const start = lines.findIndex((line) =>
    affirmativeSpdxBodyPrefix.test(line.trim() + ' '),
  )
  if (start <= 0) return input
  const explicitProject = explicitSpdxBodySubject.test(lines[start].trim())
  const aliases = headerAliasesByFirstWord(getHeaderAliases(licenses))
  // Keep contextual or competing statements intact for the other matchers.
  for (let index = 0; index < start; index += 1) {
    const line = lines[index].trim()
    if (!line) continue
    const loose = normalizeHeaderLoose(line)
    if (
      /[?:;]/.test(line) ||
      /\b(?:for example|quotes?|quoted|questions?|historical|history|hypothetical|dependenc(?:y|ies)|not|never|might|could|would)\b/.test(
        loose,
      ) ||
      hasHistoricalLicenseLabelContext(loose) ||
      hasUnassertedLicenseStatementContext(loose) ||
      hasExplicitThirdPartyBodyContextSegment(line) ||
      (hasThirdPartyBodyContextSegment(line) &&
        !explicitSpdxBodySubject.test(loose)) ||
      isScopedAwayLicenseHeaderContext(loose) ||
      hasSpdxBodyLicenseCue(loose, aliases)
    )
      return input
    if (loose.startsWith('copyright ')) {
      if (!isPermissiveCopyrightNoticeSegment(loose)) return input
    } else if (
      !explicitProject ||
      /\b(?:examples?|samples?)\b/.test(loose) ||
      (index === start - 1 && !/[.!]$/.test(line)) ||
      hasRestrictiveLicenseLabelLine(loose)
    )
      return input
  }
  const preamble = lines.slice(0, start).join('\n')
  if (hasProjectRestrictiveSpdxBody(preamble, licenses, { declaredIds }))
    return input
  return lines.slice(start).join('\n')
}

function projectGrantSentenceEnd(text: string): number {
  let start = 0
  for (const separator of text.matchAll(
    new RegExp(restrictionSentenceBoundary, 'g'),
  )) {
    const part = text.slice(start, separator.index)
    if (
      !part.endsWith('.') ||
      !isAbbreviationSentenceBoundary(part, part.length - 1)
    )
      return separator.index
    start = separator.index + separator[0].length
  }
  return text.length
}

type UnrankableGrantReason = 'conflicting-declaration' | 'unresolved-grant'

function hasScopedDeclaredGrantTail(
  value: string,
  declaredIds: Set<string>,
  licenses: LicenseEntry[],
): boolean {
  const words = trimLicenseTermsPrefix(aliasWords(value))
  const aliases = headerAliasesByFirstWord(getHeaderAliases(licenses)).get(
    words[0],
  )
  const alias = aliases?.find(({ words: name }) =>
    matchesWordsAt(words, 0, name),
  )
  if (!alias || !declaredIds.has(alias.licenseId)) return false
  const end = alias.words.length
  if (end === words.length) return false
  return (
    words[end] === 'for' ||
    hasRestrictionSubjectBoundary(words, end) ||
    hasRestrictiveLicenseTail(words, end)
  )
}

function spdxGrantObjectValue(value: string, knownIds: Set<string>): string {
  const object = value.replace(/^the /i, '')
  const id = /^(\S+) licen[cs]e$/i.exec(object)?.[1]
  return id &&
    (knownIdsHas(knownIds, id) ||
      lowercaseOfficialSpdxLicenseIds.has(id.toLowerCase()))
    ? id
    : object
}

const invertedGrantSubject = new RegExp(
  `^(is|are) (${projectPurposeDeclarationSubjectPattern}) `,
  'i',
)

function licenseGrantQuestionIds(
  wording: string,
  licenses: LicenseEntry[],
): string[] | undefined {
  const sentence = wording
    .replace(/^[ \t]*(?:\/\/|\/\*|\*|#)[ \t]?/gm, '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(invertedGrantSubject, '$2 $1 ')
  const prefix = affirmativeSpdxBodyPrefix.exec(sentence)
  if (
    !prefix?.groups?.predicate ||
    /[.!;]$/.test(sentence) ||
    projectGrantSentenceEnd(sentence) !== sentence.length
  )
    return undefined
  const knownIds = knownIdsFor(licenses)
  const object = spdxGrantObjectValue(
    sentence.slice(prefix[0].length).replace(/ instead$/i, ''),
    knownIds,
  )
  if (
    /\b(?:AND|OR|WITH)\b/.test(object) &&
    hasValidSpdxExpressionShape(object)
  ) {
    const parsed = spdxDetectionForExpression(object, object.length, knownIds)
    return parsed?.ids.every((id) => knownIds.has(id)) ? parsed.ids : undefined
  }
  const words = aliasWords(object)
  return headerAliasesByFirstWord(getHeaderAliases(licenses))
    .get(words[0])
    ?.filter((alias) => sameLicenseLabelWords(words, alias.words))
    .map((alias) => alias.licenseId)
}

// An answer can resolve the immediately preceding question, not one in an
// earlier paragraph. Do not treat "Yes?" or "Yes, but ..." as confirmation.
const grantAnswer =
  /^[ \t]*(?:(?:\r\n?|\n)[ \t]*(?:(\/\/|#|\*)[ \t]*)?)?(?:yes(?:,?[ \t]+(?:it is|they are))?|(no)(?:,?[ \t]+(?:it is|they are) not)?)[ \t]*(?:[.!](?=\s|\*\/|$)|(?=\r|\n|\*\/|$))/i

function withoutKnownLicenseGrantQuestions(
  input: string,
  licenses: LicenseEntry[],
  answers?: { affirmed: Set<string>; denied: Map<string, number> },
): string {
  if (!/[?？]/u.test(input)) return input
  let projected = ''
  const lineGap = /[ \t]*(?:\r\n|[\r\n])?/y
  let cursor = 0
  let previousEnd = 0
  questions: for (const mark of input.matchAll(/[?？]+/gu)) {
    const end = mark.index
    const start = Math.max(previousEnd, end - headerContextCharacterLimit)
    const window = input.slice(start, end)
    // A wrapped question can start on an earlier line. Only consume a
    // complete known grant; preceding assertions and later terms stay intact.
    const starts = /(?:^|(?<=[.!;])(?=\s))[ \t]*(?=\/\/|\/\*|\*|#|[a-z])/gim
    for (const boundary of window.matchAll(starts)) {
      const at = start + boundary.index
      if (at === start && start !== previousEnd) continue
      const ids = licenseGrantQuestionIds(input.slice(at, end), licenses)
      if (!ids?.length) continue
      // The whole-document path may remove questions from the header, not
      // from license prose or third-party sections used for full-text scoring.
      let answerLength = 0
      if (answers) {
        const prefix = input.slice(cursor, at)
        // A withdrawal between replies still refers to the earlier header.
        const before = (
          answers.denied.size &&
          /\bdoes\b/i.test(prefix) &&
          projected.length + prefix.length <= headerContextCharacterLimit
            ? projected + prefix
            : prefix
        ).trim()
        if (before.length > headerContextCharacterLimit) break questions
        // A question inside a block splits the comment before its closing
        // delimiter. Complete only the local prefix for shell stripping.
        const inBlock = before.lastIndexOf('/*') > before.lastIndexOf('*/')
        // Resolve only the bounded prefix before this question.
        // Leave the original declarations intact for the final exclusion pass.
        const retained =
          before &&
          withoutDeniedAboveLicense(
            inBlock ? before + '\n*/' : before,
            licenses,
          )
        if (retained === undefined) break questions
        let header = stripCommentShell(retained).trim()
        const boundary = header.lastIndexOf('\n') + 1
        const caption = header.slice(boundary)
        if (
          caption.endsWith(':') &&
          isCurrentLicenseLabelSuffixBoundary(normalizeHeaderLoose(caption))
        )
          header = header.slice(0, boundary).trimEnd()
        const separateLine = !at || /[\r\n]/.test(input[at - 1])
        const declared =
          header && precedingHeaderId(header, licenses, separateLine)
        if (
          header &&
          !declared &&
          (!separateLine ||
            !header
              .split('\n')
              .every(
                (line) =>
                  !line.trim() ||
                  isDatedAttribution(line, licenses) ||
                  isAboveLicenseAttribution(line, licenses),
              ))
        )
          break questions
        const answer = grantAnswer.exec(input.slice(end + mark[0].length))
        // A list item or heading in plain Markdown is not a comment reply.
        const shell = /^[ \t]*(\/\/|#|\/\*)/.exec(input.slice(at, end))?.[1]
        const blockReply = shell === '/*' || inBlock
        if (
          answer &&
          (!answer[1] || (answer[1] === '*' ? blockReply : answer[1] === shell))
        ) {
          answerLength = answer[0].length
          if (answer[2]) {
            // A negative answer can contradict an existing grant, never
            // a different license or an unrelated declaration later on.
            if (declared && ids.every((id) => id === declared))
              answers.denied.set(declared, projected.length + at - cursor)
          } else {
            for (const id of ids) answers.affirmed.add(id)
          }
        }
      }
      projected += input.slice(cursor, at)
      cursor = end + mark[0].length + answerLength
      if (input.slice(at, end).trimStart().startsWith('/*')) {
        const close = /^\s*\*\//.exec(input.slice(cursor))
        if (!close) {
          // The next statement still belongs to this comment.
          projected += '/*'
          break
        }
        cursor += close[0].length
      }
      if (!at || /[\r\n]/.test(input[at - 1])) {
        // Remove the question line, not a paragraph break on either side.
        lineGap.lastIndex = cursor
        lineGap.exec(input)
        cursor = lineGap.lastIndex
      } else {
        projected += '\n'
      }
      break
    }
    previousEnd = Math.max(cursor, end + mark[0].length)
  }
  if (!cursor) return input
  const result = projected + input.slice(cursor)
  if (answers?.denied.size) {
    const leading = result.length - result.trimStart().length
    for (const [id, at] of answers.denied) answers.denied.set(id, at - leading)
  }
  return result.trim()
}

function alternateSpdxBodyResults(
  body: string,
  spdxIds: Set<string>,
  licenses: LicenseEntry[],
  licenseById: Map<string, LicenseEntry>,
  knownIds: Set<string>,
  gnuContext: GnuReviewContext,
  singleDeclaration: boolean,
): MatchResult[] | UnrankableGrantReason {
  // Match the whole assertion so a dependency, question or example cannot
  // supply the subject for an otherwise affirmative license clause.
  // Only the intact body retains any captions that own a list. Individual
  // segments used by fallback header matching no longer have that context.
  body = markdownHeaderText(body, affirmativeSpdxBodyPrefix, {
    allowLeadingListItem: true,
  })
  body = withoutKnownLicenseGrantQuestions(body, licenses)
  const statement = standaloneSpdxBodyDeclaration(
    stripCommentShell(body).trim(),
    licenses,
    spdxIds,
  )
  const item = withoutListMarker(statement)
  const source = explicitSpdxBodySubject.test(item) ? item : statement
  let declaration = source.replace(/\s+/g, ' ').replace(/\.$/, '')
  const prefix = affirmativeSpdxBodyPrefix.exec(declaration)
  if (!prefix) return []
  const directGrant = prefix.groups?.subject && prefix.groups.grant
  // Keep the competing candidate for comparison without treating a
  // declaration as proof that it overrides the project's SPDX header.
  function projectGrantResults(results: MatchResult[]): MatchResult[] {
    if (
      !directGrant ||
      !singleDeclaration ||
      results.length !== 1 ||
      spdxIds.has(results[0].licenseId)
    )
      return results
    const [result] = results
    return [
      {
        ...result,
        flags: {
          ...result.flags,
          needsManualReview: true,
          copyBlockReason: 'conflicting-project-declarations',
        },
      },
    ]
  }
  const end = prefix.groups?.predicate
    ? projectGrantSentenceEnd(source)
    : source.length
  if (end < source.length) {
    const tail = source.slice(end).trim()
    // A sentence boundary closes the grant, not the search for restrictions.
    if (
      hasExplicitThirdPartyBodyContextSegment(tail) ||
      hasSpdxBodyLicenseCue(
        normalizeHeaderLoose(tail),
        headerAliasesByFirstWord(getHeaderAliases(licenses)),
      ) ||
      hasProjectRestrictiveSpdxBody(tail, licenses, {
        declaredIds: spdxIds,
        knownIds,
      })
    )
      return []
    declaration = source.slice(0, end).replace(/\s+/g, ' ').replace(/\.$/, '')
  }
  const value = declaration.slice(prefix[0].length).replace(/ instead$/i, '')
  const spdxValue = prefix.groups?.predicate
    ? spdxGrantObjectValue(value, knownIds)
    : value
  const spdxShaped = hasValidSpdxExpressionShape(spdxValue)
  const expression = spdxShaped
    ? spdxDetectionForExpression(spdxValue, spdxValue.length, knownIds)
    : undefined
  if (expression?.ids.every((id) => spdxIds.has(id))) return []
  if (
    expression?.legacyAlias &&
    isSimpleSpdxIdDeclaration(expression) &&
    isDeclaredSpdxLikeBodyId(
      expression.legacyAlias.legacyId,
      cachedLowercaseSetFor(spdxIds),
    )
  )
    return []
  // The grammar alone also accepts ordinary words as operands.
  if (
    expression?.ids.every(
      (id) =>
        knownIds.has(id) ||
        officialSpdxLicenseIds.has(id) ||
        isSpdxExceptionIdToken(id) ||
        /(?:^|:)LicenseRef-/i.test(id),
    )
  ) {
    if (
      expression.hasConjunctiveExpression ||
      expression.hasWithException ||
      expression.ids.some((id) => !licenseById.has(id)) ||
      expression.ids.length > 5
    )
      return 'conflicting-declaration'
    const results = expression.ids.flatMap((id) => {
      const entry = licenseById.get(id)
      return entry ? [resultFromNamedHeader(entry, gnuContext)] : []
    })
    return isSimpleSpdxIdDeclaration(expression)
      ? projectGrantResults(results)
      : results
  }
  if (directGrant) {
    // A direct project grant need not name an SPDX ID. Resolve its object
    // as a license title before withholding the unverified header candidate.
    if (
      /[?？;]/u.test(value) ||
      hasUnassertedLicenseStatementContext(normalizeHeaderLoose(value))
    )
      return []
    // An explicit exclusive grant with unresolved operands does not confirm
    // the header. Unqualified malformed SPDX syntax keeps its old fallback.
    if (!prefix.groups?.exclusive && /\b(?:AND|OR|WITH)\b/.test(value))
      return []
    const named = namedHeaderResults(
      'Licensed under ' + value,
      licenses,
      licenseById,
      'license-header',
      gnuContext,
    )
    if (named.length) return projectGrantResults(named)
    if (source !== statement) return []
    // A recognized grant of the declared license is not an unknown object.
    // Leave its qualifications and their ownership to the full-body checks.
    if (
      (!spdxShaped && hasScopedDeclaredGrantTail(value, spdxIds, licenses)) ||
      hasProjectScopedRestrictiveLicenseOnlySegment(declaration)
    )
      return []
    return 'unresolved-grant'
  }
  if (!/ instead$/i.test(declaration)) return []
  return namedHeaderResults(
    declaration.slice(0, -' instead'.length),
    licenses,
    licenseById,
    'license-header',
    gnuContext,
  )
}

function standaloneLgpl3BodyEnd(
  input: string,
  start: number,
  id: string,
  canonical: string,
): number | undefined {
  if (id !== 'LGPL-3.0-only' && id !== 'LGPL-3.0-or-later') return
  // SPDX appends the GPL after the complete standalone publication.
  const boundary = /\nGNU GENERAL PUBLIC LICENSE\n/i.exec(canonical)
  if (!boundary) return
  const words = canonical.slice(0, boundary.index).trim().split(/\s+/)
  const gap = /\s+/y
  const token = /\S+/y
  const foldWord = (word: string) =>
    word
      .replace('<https://fsf.org/>', '<http://fsf.org/>')
      .replace(/[\u201c\u201d]/g, '"')
  let end = start
  for (const word of words) {
    if (end !== start) {
      gap.lastIndex = end
      if (!gap.test(input)) return
      end = gap.lastIndex
    }
    if (input.startsWith(word, end)) {
      end += word.length
    } else {
      token.lastIndex = end
      const actual = token.exec(input)
      if (!actual || foldWord(actual[0]) !== foldWord(word)) return
      end = token.lastIndex
    }
  }
  return end
}

function standaloneLgpl3BodyResults(
  input: string,
  normalizedBody: string,
  licenses: LicenseEntry[],
  gnuContext: GnuReviewContext,
): MatchResult[] {
  if (!normalizedBody.startsWith('gnu lesser general public license')) return []
  const normalizedCorpus = normalizedLicenseTexts(licenses)
  return licenses.flatMap((entry, index) => {
    const id = entry.licenseId
    const end = standaloneLgpl3BodyEnd(
      normalizedBody,
      0,
      id,
      normalizedCorpus[index],
    )
    if (end !== normalizedBody.length) return []
    const result = resultFromEntry(
      entry,
      input,
      'full-license-text',
      gnuContext,
    )
    result.confidence = 'Possible'
    result.flags.needsManualReview = true
    result.explanation = buildExplanation(
      id,
      result.inputType,
      result.score.f1,
      true,
    )
    return [result]
  })
}

function conflictingSpdxBodyResults(
  input: string,
  spdxIds: Set<string>,
  licenses: LicenseEntry[],
  licenseById: Map<string, LicenseEntry>,
  knownIds: Set<string>,
  options: { body?: string; singleDeclaration?: boolean } = {},
): MatchResult[] | UnrankableGrantReason {
  const fullBody = options.body ?? bodyWithoutSpdxLines(input, knownIds)
  if (!fullBody) return []
  const normalizedBody = normalizeStrict(fullBody)
  const normalizedCorpus = normalizedLicenseTexts(licenses)
  if (
    licenses.some(
      (entry, index) =>
        spdxIds.has(entry.licenseId) &&
        normalizedCorpus[index] === normalizedBody,
    )
  )
    return []
  const thirdPartySplit = splitBeforeThirdPartyFullLicenseBody(
    fullBody,
    licenses,
  )
  const body = thirdPartySplit ? thirdPartySplit.projectBody : fullBody
  const hasRestrictiveThirdPartyBody = thirdPartySplit
    ? hasRestrictiveThirdPartyFullLicenseBody(
        thirdPartySplit.thirdPartyBody,
        licenses,
      )
    : false
  if (!body && !hasRestrictiveThirdPartyBody) return []

  const restrictionContext = projectRestrictionContext(body)
  const bodyGnuContext = gnuReviewContextForBody(body || fullBody, licenses)
  if (
    hasRestrictiveThirdPartyBody ||
    hasProjectRestrictivePrefixBeforeContainedSupportedFullLicenseBody(
      restrictionContext,
      licenses,
      spdxIds,
    ) ||
    hasSupportedBodyTextWithRestrictiveTail(restrictionContext, licenses) ||
    hasSupportedNormalizedBodyWithRestrictiveTail(
      restrictionContext,
      licenses,
    ) ||
    hasRestrictiveTailAfterContainedSupportedFullLicenseBody(
      restrictionContext,
      licenses,
    ) ||
    (!bodyGnuContext.familyConflict &&
      hasRestrictiveNamedHeaderContext(body, licenses))
  )
    return []

  const isDeclaredAmbiguousGnuCounterpart = (result: MatchResult): boolean => {
    const counterpart = gnuCounterparts.get(result.licenseId)
    const parsed = parseGnuLicenseId(result.licenseId)
    const explicitGrantKind = explicitGnuGrantKind(bodyGnuContext)
    if (
      parsed &&
      explicitGrantKind &&
      result.licenseId.endsWith('-' + explicitGrantKind)
    ) {
      return false
    }
    return Boolean(counterpart && spdxIds.has(counterpart) && parsed)
  }
  const conflictsWithDeclaredSpdx = (result: MatchResult): boolean =>
    !spdxIds.has(result.licenseId) && !isDeclaredAmbiguousGnuCounterpart(result)
  const variants = standaloneLgpl3BodyResults(
    fullBody,
    normalizedBody,
    licenses,
    bodyGnuContext,
  )
  if (variants.length > 0) return variants.filter(conflictsWithDeclaredSpdx)
  const alternateResults = alternateSpdxBodyResults(
    body,
    spdxIds,
    licenses,
    licenseById,
    knownIds,
    bodyGnuContext,
    options.singleDeclaration ?? false,
  )
  if (typeof alternateResults === 'string') return alternateResults
  const alternateMatches = alternateResults.filter(conflictsWithDeclaredSpdx)
  if (alternateMatches.length > 0) return alternateMatches.slice(0, 5)
  const namedConflictingMatches =
    bodyGnuContext.familyConflict || hasSpdxIdToken(body.trim(), knownIds)
      ? []
      : namedHeaderResults(
          body,
          licenses,
          licenseById,
          'license-header',
          bodyGnuContext,
        ).filter(conflictsWithDeclaredSpdx)
  if (namedConflictingMatches.length > 0) {
    return namedConflictingMatches.slice(0, 5)
  }

  const hasRestrictiveThirdPartyScope = hasThirdPartyRestrictiveScopeBody(body)
  const ranked = sortResults(
    markGnuAmbiguity(
      licenses.map((entry) =>
        resultFromEntry(entry, body, 'mixed-license-text', bodyGnuContext),
      ),
      bodyGnuContext,
    ),
  )

  let conflictingMatches = ranked.filter(
    (result) =>
      result.confidence !== 'Unknown' &&
      (result.score.recall >= 0.98 || result.score.f1 >= 0.9) &&
      conflictsWithDeclaredSpdx(result),
  )
  let independentBodyConflicts: MatchResult[] | undefined
  if (conflictingMatches.length > 0) {
    const declaredEntries = licenses.filter((entry) =>
      spdxIds.has(entry.licenseId),
    )
    const segments = bodyTextSegments(body)
    const declaredBodySegments = canonicalLicenseSegmentMatches(
      segments,
      declaredEntries,
      { completeOnly: true },
    )
    if (declaredBodySegments.some(Boolean)) {
      // Similarity to the declared body is not evidence of a separate license.
      const outsideDeclaredBody = nonCanonicalLicenseSegments(
        segments,
        declaredEntries,
        declaredBodySegments,
      ).join('\n\n')
      conflictingMatches = conflictingMatches.filter((result) => {
        const counterpart = gnuCounterparts.get(result.licenseId)
        if (
          counterpart &&
          spdxIds.has(counterpart) &&
          !isDeclaredAmbiguousGnuCounterpart(result)
        )
          return true
        const entry = licenseById.get(result.licenseId)
        if (!entry) return false
        const score = scoreText(outsideDeclaredBody, entry.text)
        return score.recall >= 0.98 || score.f1 >= 0.9
      })
      independentBodyConflicts = conflictingMatches
    }
  }

  const rankedConflictResults = (matches: MatchResult[]): MatchResult[] => {
    const conflictingIds = new Set(matches.map((result) => result.licenseId))
    return [
      ...matches,
      ...(independentBodyConflicts ?? ranked).filter(
        (result) =>
          !conflictingIds.has(result.licenseId) &&
          result.confidence !== 'Unknown' &&
          !spdxIds.has(result.licenseId) &&
          !isDeclaredAmbiguousGnuCounterpart(result),
      ),
    ].slice(0, 5)
  }

  const exactConflictingMatches = conflictingMatches.filter(
    (result) => result.confidence === 'Exact',
  )
  if (exactConflictingMatches.length > 0) {
    return rankedConflictResults(exactConflictingMatches)
  }

  const carriedSubjectStarts = [
    ['it', 'is'],
    ['it', 'was'],
    ['it', 'has'],
    ['this', 'is'],
    ['this', 'was'],
    ['this', 'has'],
    ['that', 'is'],
    ['that', 'was'],
    ['that', 'has'],
    ['they', 'are'],
    ['they', 'were'],
    ['they', 'have'],
  ]
  const currentProjectSegmentStarts = [
    ['this', 'project'],
    ['the', 'project'],
    ['this', 'software'],
    ['the', 'software'],
    ['this', 'package'],
    ['the', 'package'],
    ['this', 'code'],
    ['the', 'code'],
    ['this', 'repository'],
    ['the', 'repository'],
  ]
  const namedSegmentConflictingMatches = bodyGnuContext.familyConflict
    ? []
    : deduplicateBestResultsByLicenseId(
        splitBodySegments(body)
          .flatMap((segment) => {
            const segmentWords = aliasWords(segment)
            if (
              carriedSubjectStarts.some((startWords) =>
                matchesWordsAt(segmentWords, 0, startWords),
              ) ||
              (hasRestrictiveThirdPartyScope &&
                currentProjectSegmentStarts.some((startWords) =>
                  matchesWordsAt(segmentWords, 0, startWords),
                ))
            ) {
              return []
            }
            return namedHeaderResults(
              segment,
              licenses,
              licenseById,
              'unknown',
              bodyGnuContext,
            )
          })
          .filter(conflictsWithDeclaredSpdx),
      )
  if (namedSegmentConflictingMatches.length > 0) {
    return namedSegmentConflictingMatches.slice(0, 5)
  }

  if (hasRestrictiveThirdPartyScope || conflictingMatches.length === 0)
    return []

  return rankedConflictResults(conflictingMatches)
}

function unrankableSpdxBodyResponse(
  reason: UnrankableGrantReason,
  spdxExpression?: string,
  legacyAlias?: LegacyAlias,
): MatchResponse {
  return {
    inputType: 'mixed-license-text',
    spdxExpression,
    legacyAlias,
    results: [],
    message:
      reason === 'conflicting-declaration'
        ? 'SPDX identifier conflicts with a license declaration that cannot be ranked; manual review is required.'
        : 'The project license declaration cannot be reconciled with the SPDX identifier; manual review is required.',
  }
}

function spdxConflictDiffBody(
  input: string,
  licenses: LicenseEntry[],
  knownIds: Set<string>,
  options: { body?: string } = {},
): string {
  const fullBody = options.body ?? bodyWithoutSpdxLines(input, knownIds)
  const thirdPartySplit = splitBeforeThirdPartyFullLicenseBody(
    fullBody,
    licenses,
  )
  return thirdPartySplit?.projectBody || fullBody || input
}

function spdxConflictResultsWithDiffDetails(
  input: string,
  results: MatchResult[],
  licenses: LicenseEntry[],
  knownIds: Set<string>,
  includeDiffs: boolean,
  options: { body?: string } = {},
): MatchResult[] {
  const diffInput = scopedSpdxRecoveryBody(
    input,
    spdxConflictDiffBody(input, licenses, knownIds, options),
    knownIds,
    results,
    licenses,
  )
  const resultsWithDiffInput = attachDiffInput(results, diffInput)
  return resultsWithDiffDetails(
    diffInput,
    resultsWithDiffInput,
    licenses,
    includeDiffs,
  )
}

function scopedSpdxRecoveryBody(
  input: string,
  recovered: string,
  knownIds: Set<string>,
  candidates: MatchResult[],
  licenses: LicenseEntry[],
): string {
  // Recovery can leave extra operands from a malformed SPDX line in the
  // score. They are not part of a license starting on the following line.
  const newline = input.search(/[\r\n]/)
  if (newline >= 0) {
    const first = input.slice(0, newline)
    const field = readSpdxDeclaration(first)
    if (field) {
      const value = field.value.trim()
      const tokens = value.split(/\s+/)
      const rest = input.slice(newline).trim()
      if (
        rest &&
        recovered !== rest &&
        recovered.endsWith(rest) &&
        value.endsWith(
          recovered.slice(0, recovered.length - rest.length).trim(),
        ) &&
        (/^\?+$/.test(value) ||
          tokens.every(
            (word) =>
              /^(?:AND|OR|NOT|WITH)$/i.test(word) ||
              knownIds.has(word.replace(/!$/, '')) ||
              officialSpdxLicenseIds.has(word.replace(/!$/, '')),
          ))
      )
        return rest
      if (rest && recovered === rest) {
        const reference = /^(?:see|consult) (?:the )?licen[cs]e file\s+/i.exec(
          value,
        )
        if (reference) {
          const joined = value.slice(reference[0].length) + '\n' + rest
          if (
            candidates.some((result) => {
              const entry = licenses.find(
                (item) => item.licenseId === result.licenseId,
              )
              return entry && hasCanonicalScoringBody(joined, entry, licenses)
            })
          )
            return joined
        }
      }
    }
  }
  return recovered
}

function leadingBareSpdxDeclaration(
  input: string,
  knownIds: Set<string>,
):
  | {
      body: string
      expression: string
      ids: Set<string>
      legacyAlias?: LegacyAlias
    }
  | undefined {
  const lines = input.split(/\r\n?|\n/)
  const firstContentIndex = lines.findIndex((line) => line.trim())
  if (firstContentIndex < 0) return undefined

  const firstLine = lines[firstContentIndex].trim()
  if (readSpdxDeclaration(firstLine)) return undefined

  const detection = detectSpdxIdentifier(firstLine, knownIds)
  if (
    !detection ||
    detection.expression !== firstLine ||
    detection.unsupportedIds.length > 0 ||
    detection.hasCompoundExpression ||
    detection.hasWithException
  ) {
    return undefined
  }

  const body = lines
    .slice(firstContentIndex + 1)
    .join('\n')
    .trim()
  if (!body) return undefined

  return {
    body,
    expression: detection.expression,
    ids: new Set(detection.ids),
    legacyAlias: detection.legacyAlias,
  }
}

function bodyWithoutLicenseLabelLines(
  input: string,
  licenseAliasWords?: string[][],
  options: {
    skipPrefixedStandaloneLabelValues?: boolean
  } = {},
): string {
  const bodyLines: string[] = []
  let skipStandaloneLabelValue = false
  const lines = input.split(/\r\n?|\n/)

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const loose = normalizeHeaderLoose(line)
    if (skipStandaloneLabelValue) {
      if (loose) skipStandaloneLabelValue = false
      continue
    }
    const standaloneLabelMatch =
      normalizedStandaloneLicenseLabelWithPrefixPattern.exec(loose)
    if (
      standaloneLabelMatch &&
      (!standaloneLabelMatch[1] || options.skipPrefixedStandaloneLabelValues)
    ) {
      const nextValueIndex = nextNonEmptyLineIndex(lines, index)
      const nextValueWords =
        nextValueIndex > index ? aliasWords(lines[nextValueIndex]) : []
      if (
        !licenseAliasWords ||
        hasCleanHeaderAlias(nextValueWords, licenseAliasWords)
      ) {
        skipStandaloneLabelValue = true
        continue
      }
    }
    const inlineLabelMatch = normalizedInlineLicenseLabelPattern.exec(loose)
    if (inlineLabelMatch) {
      const labelWords = wordsAfterHeaderMatch(
        loose,
        inlineLabelMatch[0].length,
      )
      if (
        !licenseAliasWords ||
        hasCleanHeaderAlias(labelWords, licenseAliasWords)
      )
        continue
    }
    bodyLines.push(line)
  }

  return bodyLines.join('\n').trim()
}

function bodyAfterLeadingLicenseLabel(
  input: string,
  licenseAliasWords: string[][],
): string | undefined {
  const lines = input.split(/\r\n?|\n/)
  const firstContentIndex = lines.findIndex((line) => line.trim())
  if (firstContentIndex < 0) return undefined

  const loose = normalizeHeaderLoose(lines[firstContentIndex])
  const standaloneLabelMatch =
    normalizedStandaloneLicenseLabelWithPrefixPattern.exec(loose)
  if (standaloneLabelMatch) {
    const valueIndex = nextNonEmptyLineIndex(lines, firstContentIndex)
    if (
      valueIndex > firstContentIndex &&
      hasCleanHeaderAlias(aliasWords(lines[valueIndex]), licenseAliasWords)
    ) {
      return lines
        .slice(valueIndex + 1)
        .join('\n')
        .trim()
    }
    return undefined
  }

  const inlineLabelMatch = normalizedInlineLicenseLabelPattern.exec(loose)
  if (!inlineLabelMatch) return undefined
  const labelWords = wordsAfterHeaderMatch(loose, inlineLabelMatch[0].length)
  if (!hasCleanHeaderAlias(labelWords, licenseAliasWords)) return undefined
  return lines
    .slice(firstContentIndex + 1)
    .join('\n')
    .trim()
}

type LicenseLabelMatch = NonNullable<ReturnType<typeof licenseLabelLineMatch>>

interface LicenseLabelInputAnalysis {
  aliases: HeaderAlias[]
  licenseAliasWords: string[][]
  labelMatch?: LicenseLabelMatch
  declaredLicenseIds: Set<string>
  active: boolean
  historicalContext: boolean
  thirdPartyContext: boolean
  scopedAwayContext: boolean
  scopedAwaySuffix: boolean
  restrictiveContext: boolean
  restrictiveSuffix: boolean
  negatedContext: boolean
  negatedProjectContext: boolean
  negatedSuffix: boolean
  negatedProjectSuffix: boolean
  restrictiveNamedLabel: boolean
}

function analyzeLicenseLabelInput(
  input: string,
  licenses: LicenseEntry[],
): LicenseLabelInputAnalysis {
  const aliases = getHeaderAliases(licenses)
  const licenseAliasWords = aliases.map((alias) => alias.words)
  const labelMatch = licenseLabelLineMatch(input, licenseAliasWords, aliases, {
    ignoreDisqualification: true,
    licenses,
  })
  const historicalContext = Boolean(
    labelMatch && hasHistoricalLicenseLabelContext(labelMatch.context),
  )
  const thirdPartyContext = Boolean(
    labelMatch && hasThirdPartyLicenseLabelContext(labelMatch.context),
  )
  const scopedAwayContext = Boolean(
    labelMatch && hasScopedAwayLicenseLabelContext(labelMatch.context),
  )
  const scopedAwaySuffix = labelMatch?.suffixChecks.scopedAway ?? false
  const restrictiveContext = Boolean(
    labelMatch && hasRestrictiveLicenseLabelSuffix(labelMatch.context),
  )
  const restrictiveSuffix = labelMatch?.suffixChecks.restrictive ?? false
  const negatedContext = labelMatch?.contextNegated ?? false
  const negatedProjectContext = Boolean(
    labelMatch && hasNegatedProjectLicenseLabelSuffix(labelMatch.context),
  )
  const negatedSuffix = labelMatch?.suffixChecks.negated ?? false
  const negatedProjectSuffix = labelMatch?.suffixChecks.negatedProject ?? false
  const restrictiveNamedLabel = Boolean(
    labelMatch &&
    matchesRestrictiveNamedBody(
      labelMatch.words,
      aliases,
      licenseAliasWords,
      true,
    ),
  )
  const active = Boolean(
    labelMatch?.licenseIds?.length &&
    (labelMatch.current ||
      (!historicalContext && !thirdPartyContext && !scopedAwayContext)) &&
    !scopedAwaySuffix &&
    !restrictiveContext &&
    !restrictiveSuffix &&
    !negatedContext &&
    !negatedProjectContext &&
    !negatedSuffix &&
    !negatedProjectSuffix,
  )
  return {
    aliases,
    licenseAliasWords,
    labelMatch,
    declaredLicenseIds: active
      ? new Set(labelMatch?.licenseIds || [])
      : new Set(),
    active,
    historicalContext,
    thirdPartyContext,
    scopedAwayContext,
    scopedAwaySuffix,
    restrictiveContext,
    restrictiveSuffix,
    negatedContext,
    negatedProjectContext,
    negatedSuffix,
    negatedProjectSuffix,
    restrictiveNamedLabel,
  }
}

function hasCurrentLicenseLabelDeclaration(
  input: string,
  licenses: LicenseEntry[],
  analysis = analyzeLicenseLabelInput(input, licenses),
): boolean {
  return analysis.active
}

function declaredLicenseLabelIds(
  input: string,
  licenses: LicenseEntry[],
  analysis = analyzeLicenseLabelInput(input, licenses),
): Set<string> {
  return analysis.declaredLicenseIds
}

function hasConflictingLicenseLabelDeclarations(
  input: string,
  licenses: LicenseEntry[],
): boolean {
  const aliases = getHeaderAliases(licenses)
  const licenseAliasWords = aliases.map((alias) => alias.words)
  return Boolean(
    licenseLabelLineMatch(input, licenseAliasWords, aliases, {
      detectConflicts: true,
      ignoreDisqualification: true,
      licenses,
    })?.conflicting,
  )
}

function hasScopedAwayLicenseLabelDeclaration(
  input: string,
  licenses: LicenseEntry[],
  analysis = analyzeLicenseLabelInput(input, licenses),
): boolean {
  return Boolean(
    analysis.labelMatch?.licenseIds?.length &&
    (analysis.thirdPartyContext ||
      analysis.scopedAwayContext ||
      analysis.scopedAwaySuffix),
  )
}

function hasNegatedLicenseLabelDeclaration(
  input: string,
  licenses: LicenseEntry[],
  analysis = analyzeLicenseLabelInput(input, licenses),
): boolean {
  return Boolean(
    analysis.labelMatch?.licenseIds?.length &&
    (analysis.negatedContext ||
      analysis.negatedProjectContext ||
      analysis.negatedSuffix ||
      analysis.negatedProjectSuffix),
  )
}

function hasRestrictiveLicenseLabelDeclaration(
  input: string,
  licenses: LicenseEntry[],
  analysis = analyzeLicenseLabelInput(input, licenses),
): boolean {
  return Boolean(
    analysis.labelMatch &&
    !analysis.historicalContext &&
    !analysis.thirdPartyContext &&
    !analysis.scopedAwayContext &&
    !analysis.scopedAwaySuffix &&
    (analysis.restrictiveNamedLabel ||
      (analysis.labelMatch.licenseIds?.length &&
        (analysis.restrictiveContext || analysis.restrictiveSuffix))),
  )
}

function hasRestrictiveLicenseLabelBodyConflict(
  input: string,
  licenses: LicenseEntry[],
): boolean {
  const body = bodyWithoutLicenseLabelLines(
    input,
    getHeaderAliases(licenses).map((alias) => alias.words),
  )
  return Boolean(
    body &&
    (exclusivePurposeFragmentPattern.test(normalizeHeaderLoose(body)) ||
      hasContainedSupportedFullLicenseBody(body, licenses)),
  )
}

function hasThirdPartyLicenseLabelFullBodyContext(
  body: string,
  licenses: LicenseEntry[],
): boolean {
  return hasThirdPartyLicenseLabelFullBodyContextForAliases(
    body,
    getHeaderAliases(licenses),
  )
}

function hasThirdPartyLicenseLabelFullBodyContextForAliases(
  body: string,
  aliases: HeaderAlias[],
): boolean {
  const licenseAliasWords = aliases.map((alias) => alias.words)
  const aliasesByFirstWord = headerAliasesByFirstWord(aliases)
  const segments = bodyTextSegments(body)
  let hasLeadingThirdPartyContext = false

  for (const segment of segments) {
    const loose = normalizeHeaderLoose(segment)
    const segmentHasThirdPartyContext =
      hasThirdPartyLicenseLabelContext(segment) ||
      hasThirdPartyHeaderContext(loose) ||
      hasThirdPartyBodyContextSegment(segment) ||
      isThirdPartyOwnedHeaderContext(loose)
    const hasLicenseAlias = hasLicenseAliasInWords(
      aliasWords(segment),
      aliasesByFirstWord,
    )
    if (hasLicenseAlias) {
      if (hasProjectLicenseHeaderContext(segment, licenseAliasWords)) {
        return false
      }
      return hasLeadingThirdPartyContext || segmentHasThirdPartyContext
    }

    if (
      !hasLeadingThirdPartyContext &&
      !segmentHasThirdPartyContext &&
      hasProjectHeaderContext(loose)
    )
      return false
    hasLeadingThirdPartyContext =
      hasLeadingThirdPartyContext || segmentHasThirdPartyContext
  }

  return false
}

function hasThirdPartyLicenseLabelSentenceContext(
  body: string,
  aliases: HeaderAlias[],
): boolean {
  const licenseAliasWords = aliases.map((alias) => alias.words)
  const aliasesByFirstWord = headerAliasesByFirstWord(aliases)
  let hasLeadingThirdPartyContext = false

  for (const segment of splitBodySegments(body)) {
    const loose = normalizeHeaderLoose(segment)
    const segmentHasThirdPartyContext =
      hasThirdPartyLicenseLabelContext(segment) ||
      hasThirdPartyHeaderContext(loose) ||
      isThirdPartyOwnedHeaderContext(loose)
    const hasLicenseAlias = hasLicenseAliasInWords(
      aliasWords(segment),
      aliasesByFirstWord,
    )

    if (hasLicenseAlias) {
      const carriesThirdPartyContext =
        segmentHasThirdPartyContext ||
        (hasLeadingThirdPartyContext &&
          (hasExplicitThirdPartyReferenceContext(loose) ||
            /^(?:it|they|this|that|these|those|the (?:dependency|component|module|library|package|parser|tool|helper|plugin|extension|asset|font)) (?:continues to be|continue to be|is still|are still|is|are|was|were|has been|have been|remains|remain)(?: now| currently| presently)? (?:licensed|released|distributed|provided) under\b/.test(
              loose,
            )))
      if (carriesThirdPartyContext) return true
      if (hasProjectLicenseHeaderContext(segment, licenseAliasWords)) {
        return false
      }
      return false
    }

    if (
      !hasLeadingThirdPartyContext &&
      !segmentHasThirdPartyContext &&
      hasProjectHeaderContext(loose)
    )
      return false
    hasLeadingThirdPartyContext =
      hasLeadingThirdPartyContext || segmentHasThirdPartyContext
  }

  return false
}

function hasLeadingThirdPartyLicenseLabelBodyContext(body: string): boolean {
  const loose = normalizeHeaderLoose(body)
  if (
    /^(?:third party|third-party|vendored(?: code)?|bundled(?: code)?|embedded(?: code)?|included third party(?: code)?)(?: licen[cs]es?| notices?| metadata)?(?: |$)/.test(
      loose,
    )
  )
    return true
  const firstSegment = bodyTextSegments(body)[0]
  return firstSegment ? hasThirdPartyLicenseLabelContext(firstSegment) : false
}

function hasThirdPartyFullLicenseBodyAfterContext(
  body: string,
  licenses: LicenseEntry[],
): boolean {
  const segments = bodyTextSegments(body)
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]
    const loose = normalizeHeaderLoose(segment)
    if (
      !hasThirdPartyLicenseLabelContext(loose) &&
      !hasThirdPartyHeaderContext(loose) &&
      !isThirdPartyOwnedHeaderContext(loose)
    )
      continue

    const tail = segments.slice(index + 1).join('\n\n')
    return Boolean(tail) && hasContainedSupportedFullLicenseBody(tail, licenses)
  }
  return false
}

function splitBeforeThirdPartyFullLicenseBody(
  body: string,
  licenses: LicenseEntry[],
): { projectBody: string; thirdPartyBody: string } | undefined {
  const ranges = bodyTextSegmentRanges(body)
  const segments = ranges.map((range) => range.text)
  const canonicalMatches = canonicalLicenseSegmentMatches(segments, licenses, {
    completeOnly: true,
  })
  const licenseAliasWords = getHeaderAliases(licenses).map(
    (alias) => alias.words,
  )
  for (let index = 0; index < segments.length; index += 1) {
    if (canonicalMatches[index]) continue
    const segment = segments[index]
    const loose = normalizeHeaderLoose(segment)
    if (
      !hasThirdPartyLicenseLabelContext(loose) &&
      !hasThirdPartyHeaderContext(loose) &&
      !isThirdPartyOwnedHeaderContext(loose)
    )
      continue

    const nextProjectBoundaryIndex = segments.findIndex(
      (candidate, candidateIndex) =>
        candidateIndex > index &&
        !canonicalMatches[candidateIndex] &&
        isCurrentLicenseSegmentBoundary(candidate, licenseAliasWords),
    )
    const thirdPartyEndIndex =
      nextProjectBoundaryIndex > index ? nextProjectBoundaryIndex : undefined
    const thirdPartyStart = ranges[index].start
    const thirdPartyEnd =
      ranges[thirdPartyEndIndex ?? ranges.length]?.start ?? body.length
    const thirdPartyBody = body.slice(thirdPartyStart, thirdPartyEnd).trim()
    // A dependency boundary does not certify its modified copyright terms.
    if (!hasContainedSupportedFullLicenseBody(thirdPartyBody, licenses, true))
      continue

    const notice = detectGnuNotice(segment)
    if (notice && hasThirdPartyGnuNoticeContext(segment, notice)) {
      const bounds = containedSupportedFullLicenseBounds(
        thirdPartyBody,
        licenses,
      )
      if (
        bounds &&
        !isRelevantGnuCandidate(
          { notice, inputOrLater: false },
          bounds.entry.licenseId,
        )
      ) {
        // A dependency notice for another GNU version does not scope this body.
        continue
      }
    }

    return {
      // Retain clause punctuation and wrapping for subsequent restriction checks.
      projectBody: [
        body.slice(0, thirdPartyStart).trim(),
        body.slice(thirdPartyEnd).trim(),
      ]
        .filter(Boolean)
        .join('\n\n'),
      thirdPartyBody,
    }
  }
  return undefined
}

function hasRestrictiveThirdPartyFullLicenseBody(
  body: string,
  licenses: LicenseEntry[],
): boolean {
  return (
    hasStrongProjectOwnedRestrictiveBodySegments(bodyTextSegments(body)) ||
    hasProjectRestrictivePrefixBeforeContainedSupportedFullLicenseBody(
      body,
      licenses,
      undefined,
      true,
    ) ||
    hasRestrictiveTailAfterContainedSupportedFullLicenseBody(
      body,
      licenses,
      true,
    )
  )
}

function hasContainedSupportedFullLicenseBody(
  input: string,
  licenses: LicenseEntry[],
  allowCopyrightRestrictions = false,
): boolean {
  const inputWordCount = aliasWords(input).length
  if (!mayContainSupportedFullLicenseBody(input, licenses, inputWordCount))
    return false
  if (licenses.some((entry) => input.includes(entry.text))) return true
  const totalBudget: FullLicensePrefixTotalBudget = { anchorChecks: 0 }
  return licenses.some((entry) =>
    hasSupportedFullLicenseBodyMatch(
      input,
      entry,
      fullLicensePrefixBudget(
        licenses,
        totalBudget,
        allowCopyrightRestrictions,
      ),
      inputWordCount,
    ),
  )
}

function licenseEntryWords(entry: LicenseEntry): string[] {
  let words = licenseWordCache.get(entry)
  if (!words) {
    words = aliasWords(entry.text)
    licenseWordCache.set(entry, words)
  }
  return words
}

function fullLicensePrefixBudget(
  licenses: LicenseEntry[],
  totalBudget?: FullLicensePrefixTotalBudget,
  allowCopyrightRestrictions = false,
): FullLicensePrefixBudget {
  return {
    anchorChecks: 0,
    aliases: getHeaderAliases(licenses),
    allowCopyrightRestrictions,
    totalBudget,
  }
}

function licenseLines(entry: LicenseEntry): string[] {
  let lines = licenseLineCache.get(entry)
  if (!lines) {
    lines = entry.text.split(/\r\n?|\n/).filter((line) => line.trim())
    licenseLineCache.set(entry, lines)
  }
  return lines
}

function lineStartIndexes(input: string): number[] {
  const starts = [0]
  for (const match of input.matchAll(/\r\n?|\n/g)) {
    const index = match.index
    if (index !== undefined) starts.push(index + match[0].length)
  }
  return starts
}

function minLicenseWordCount(licenses: LicenseEntry[]): number {
  const cached = minLicenseWordCountCache.get(licenses)
  if (cached !== undefined) return cached

  const minCount = licenses.reduce(
    (min, entry) => Math.min(min, licenseEntryWords(entry).length),
    Number.POSITIVE_INFINITY,
  )
  const count = Number.isFinite(minCount) ? minCount : 0
  minLicenseWordCountCache.set(licenses, count)
  return count
}

function normalizedLicenseTexts(licenses: LicenseEntry[]): string[] {
  let texts = normalizedLicenseTextCache.get(licenses)
  if (!texts) {
    texts = licenses.map((entry) => normalizeStrict(entry.text))
    normalizedLicenseTextCache.set(licenses, texts)
  }
  return texts
}

function mayContainSupportedFullLicenseBody(
  input: string,
  licenses: LicenseEntry[],
  inputWordCount = aliasWords(input).length,
): boolean {
  return inputWordCount >= minLicenseWordCount(licenses)
}

function containedSupportedFullLicenseBounds(
  input: string,
  licenses: LicenseEntry[],
): { end: number; entry: LicenseEntry; start: number } | undefined {
  const normalizedInput = normalizeStrict(input)
  const normalizedLicenses = normalizedLicenseTexts(licenses)
  let earliestBounds:
    | { end: number; entry: LicenseEntry; start: number }
    | undefined

  for (const [index, normalizedLicenseText] of normalizedLicenses.entries()) {
    const start = normalizedInput.indexOf(normalizedLicenseText)
    if (start < 0) continue
    const bounds = {
      start,
      end: start + normalizedLicenseText.length,
      entry: licenses[index],
    }
    if (
      !earliestBounds ||
      start < earliestBounds.start ||
      (start === earliestBounds.start && bounds.end > earliestBounds.end)
    ) {
      earliestBounds = bounds
    }
  }

  return earliestBounds
}

function licenseAnchorWordIndex(
  licenseWords: string[],
  anchorWords: string[],
): number | undefined {
  for (
    let index = 0;
    index <= licenseWords.length - anchorWords.length;
    index += 1
  ) {
    if (matchesWordsAt(licenseWords, index, anchorWords)) return index
  }
  return undefined
}

function fullLicensePrefixWords(
  input: string,
  start: number,
  end: number,
  totalBudget?: FullLicensePrefixTotalBudget,
): string[] {
  if (!totalBudget || input.length > maxFullLicensePrefixCacheInputCharacters) {
    if (totalBudget) totalBudget.prefixTexts = undefined
    return aliasWords(input.slice(start, end))
  }

  let cache = totalBudget.prefixTexts
  if (!cache || cache.input !== input) {
    cache = {
      input,
      texts: new Map(),
      characterCount: 0,
    }
    totalBudget.prefixTexts = cache
  }
  const key = `${start}:${end}`
  let normalized = cache.texts.get(key)
  if (normalized === undefined) {
    normalized = normalizeHeaderLoose(input.slice(start, end))
    if (
      cache.texts.size < maxFullLicensePrefixCacheEntries &&
      cache.characterCount + normalized.length <=
        maxFullLicensePrefixCacheCharacters
    ) {
      cache.texts.set(key, normalized)
      cache.characterCount += normalized.length
    }
  }
  return normalized.split(' ').filter(Boolean)
}

function containedFullLicenseCandidateStart(
  input: string,
  anchorStart: number,
  lineStarts: number[],
  licenseWords: string[],
  licenseIndex: number,
  budget: FullLicensePrefixBudget,
): number | undefined {
  if (licenseIndex === 0) return anchorStart

  const maxPrefixWords = licenseIndex + 256
  const maxCandidateStarts = 16
  let checkedStarts = 0
  for (let index = lineStarts.length - 1; index >= 0; index -= 1) {
    const start = lineStarts[index]
    if (start > anchorStart) continue
    if (start === anchorStart) continue
    const prefixWords = fullLicensePrefixWords(
      input,
      start,
      anchorStart,
      budget.totalBudget,
    )
    if (prefixWords.length > maxPrefixWords) break
    const matchedLength = matchFullLicensePrefixWords(
      prefixWords,
      licenseWords,
      0,
      0,
      budget,
      licenseIndex,
    )
    if (matchedLength === prefixWords.length) return start
    checkedStarts += 1
    if (checkedStarts >= maxCandidateStarts) break
  }
  return undefined
}

function containedSupportedFullLicenseAnchor(
  input: string,
  entry: LicenseEntry,
  budget: FullLicensePrefixBudget,
  lineStarts = lineStartIndexes(input),
): { start: number; tailSegments: string[] } | undefined {
  const exactStart = input.indexOf(entry.text)
  if (exactStart >= 0) {
    const exactEnd = exactStart + entry.text.length
    return {
      start: exactStart,
      tailSegments: wrappedRestrictionTailSegments(input.slice(exactEnd)),
    }
  }

  const lines = licenseLines(entry)
  for (const line of lines) {
    let anchorStart = input.indexOf(line)
    if (anchorStart < 0) continue

    const licenseWords = licenseEntryWords(entry)
    const anchorWords = aliasWords(line)
    const licenseIndex = licenseAnchorWordIndex(licenseWords, anchorWords)
    if (licenseIndex === undefined) continue

    let anchorOccurrences = 0
    while (
      anchorStart >= 0 &&
      anchorOccurrences < maxFullLicensePrefixAnchorOccurrences
    ) {
      anchorOccurrences += 1
      const candidateStart = containedFullLicenseCandidateStart(
        input,
        anchorStart,
        lineStarts,
        licenseWords,
        licenseIndex,
        budget,
      )
      if (candidateStart !== undefined) {
        const body = input.slice(anchorStart)
        const bodyForMatch = body.slice(0, maxFullLicensePrefixBodyCharacters)
        const bodyWords = aliasWords(bodyForMatch)
        if (bodyWords.length > maxFullLicensePrefixBodyWords) {
          anchorStart = input.indexOf(line, anchorStart + line.length)
          continue
        }
        const prefixLength = matchFullLicensePrefixWords(
          bodyWords,
          licenseWords,
          0,
          licenseIndex,
          budget,
        )
        if (prefixLength !== undefined) {
          return {
            start: candidateStart,
            tailSegments:
              body.length === bodyForMatch.length &&
              prefixLength >= bodyWords.length
                ? []
                : bodyTextSegmentsAfterWordPrefix(body, prefixLength),
          }
        }
      }

      anchorStart = input.indexOf(line, anchorStart + line.length)
    }
  }

  return undefined
}

function hasSupportedFullLicenseBodyMatch(
  input: string,
  entry: LicenseEntry,
  budget: FullLicensePrefixBudget,
  inputWordCount = aliasWords(input).length,
): boolean {
  if (input.includes(entry.text)) return true
  if (inputWordCount < licenseEntryWords(entry).length * 0.9) return false

  const score = scoreText(input, entry.text)
  return (
    (score.recall >= 0.98 && score.precision > 0) ||
    Boolean(containedSupportedFullLicenseAnchor(input, entry, budget))
  )
}

function hasHighScoringSupportedFullLicenseRestrictiveContext(
  input: string,
  licenses: LicenseEntry[],
  declaredIds?: Set<string>,
): boolean {
  const gnuAnalysis = gnuFamilyPattern.test(normalizeStrict(input))
    ? analyzeGnuFamilyConflict(input, licenses)
    : undefined
  const identity = gnuAnalysis?.documentIdentity
  const documentBounds = identity?.declaredTermsAreCanonical
    ? gnuAnalysis?.documentBounds
    : undefined
  const referenceFamily = documentBounds ? identity?.declaredFamily : undefined
  const preambles = documentBounds
    ? Array.from(
        new Set(
          licenses.flatMap((entry) => {
            if (!/^(?:A?GPL)-3\.0-/.test(entry.licenseId)) return []
            const terms = entry.text.indexOf('TERMS AND CONDITIONS')
            return terms < 0 ? [] : [normalizeLoose(entry.text.slice(0, terms))]
          }),
        ),
      )
    : []
  const ranges = bodyTextSegmentRanges(input)
  const normalizedCorpus = normalizedLicenseTexts(licenses)
  const seenTexts = new Set<string>()
  return licenses.some((entry, index) => {
    // Validated formal terms take precedence over a closer sibling-family text.
    if (
      referenceFamily &&
      !entry.licenseId.startsWith(`${referenceFamily}-3.0-`)
    )
      return false
    const normalizedLicenseText = normalizedCorpus[index] || ''
    if (!normalizedLicenseText || seenTexts.has(normalizedLicenseText))
      return false
    seenTexts.add(normalizedLicenseText)
    const score = scoreText(input, entry.text)
    if (score.f1 < 0.9 || score.precision < 0.82 || score.recall < 0.9) {
      return false
    }

    const comparisonText = normalizeLoose(normalizedLicenseText)
    const contextSegments = ranges
      .filter((range) => {
        const normalizedSegment = normalizeLoose(range.text)
        return (
          normalizedSegment !== '' &&
          !comparisonText.includes(normalizedSegment) &&
          !(
            documentBounds &&
            range.start >= documentBounds.start &&
            range.start < documentBounds.termsStart &&
            preambles.some((preamble) => preamble.includes(normalizedSegment))
          )
        )
      })
      .map((range) => range.text)
    return hasProjectRestrictiveBodySegments(
      contextSegments,
      licenses,
      false,
      declaredIds,
      true,
    )
  })
}

function hasRestrictiveTailAfterContainedSupportedFullLicenseBody(
  input: string,
  licenses: LicenseEntry[],
  initialThirdPartyContext = false,
  declaredIds?: Set<string>,
  gnuEvidence?: GnuBodyProjectEvidence,
): boolean {
  if (!mayContainSupportedFullLicenseBody(input, licenses)) return false

  const aliases = getHeaderAliases(licenses)
  const licenseAliasWords = aliases.map((alias) => alias.words)
  const aliasesByFirstWord = headerAliasesByFirstWord(aliases)
  const bodyIdentity = fullBodyLicenseIdentityResolver(
    input,
    licenses,
    gnuEvidence,
  )
  const bounds = containedSupportedFullLicenseBounds(input, licenses)
  if (bounds) {
    const tail = normalizeStrict(input).slice(bounds.end).trim()
    const rawTailSegments = tail ? wrappedRestrictionTailSegments(tail) : []
    const tailSegments = tail
      ? (supportedLicenseBodyTailSegments(rawTailSegments, licenses, {
          anchorChecks: 0,
        }) ?? rawTailSegments)
      : []
    if (
      tailSegments.length > 0 &&
      (hasProjectRestrictiveBodySegments(
        tailSegments,
        licenses,
        initialThirdPartyContext,
        declaredIds,
      ) ||
        hasRestrictiveFullBodyTailSegments(
          tailSegments,
          aliases,
          aliasesByFirstWord,
          licenseAliasWords,
          true,
          initialThirdPartyContext,
          declaredIds,
          bodyIdentity(bounds.entry),
        ))
    )
      return true
  }

  const totalBudget: FullLicensePrefixTotalBudget = { anchorChecks: 0 }
  const lineStarts = lineStartIndexes(input)
  for (const entry of licenses) {
    const containedBody = containedSupportedFullLicenseAnchor(
      input,
      entry,
      fullLicensePrefixBudget(licenses, totalBudget, initialThirdPartyContext),
      lineStarts,
    )
    if (!containedBody) continue

    const tailSegments =
      supportedLicenseBodyTailSegments(
        containedBody.tailSegments,
        licenses,
        totalBudget,
      ) ?? containedBody.tailSegments

    if (
      hasProjectRestrictiveBodySegments(
        tailSegments,
        licenses,
        initialThirdPartyContext,
        declaredIds,
      )
    )
      return true
    if (
      hasRestrictiveFullBodyTailSegments(
        tailSegments,
        aliases,
        aliasesByFirstWord,
        licenseAliasWords,
        true,
        initialThirdPartyContext,
        declaredIds,
        bodyIdentity(entry),
      )
    )
      return true
  }

  return false
}

function isPermissiveCopyrightNoticePrefix(prefix: string): boolean {
  const segments = bodyTextSegments(prefix)
    .map(normalizeHeaderLoose)
    .filter(Boolean)
  let previousCopyrightSegment: string | undefined
  for (const segment of segments) {
    if (isPermissiveCopyrightNoticeSegment(segment)) {
      previousCopyrightSegment = segment
      continue
    }
    if (
      /^all rights reserved\.?$/.test(segment) &&
      previousCopyrightSegment !== undefined &&
      !hasRestrictiveCopyrightNoticeSegment(
        `${previousCopyrightSegment} ${segment}`,
      )
    ) {
      continue
    }
    return false
  }
  return previousCopyrightSegment !== undefined
}

function isPermissiveRightsReservedCopyrightSegment(
  segments: string[],
  index: number,
): boolean {
  const segment = normalizeHeaderLoose(segments[index])
  if (!/^all rights reserved\.?$/.test(segment)) return false

  const previousSegment = segments[index - 1]
  if (previousSegment === undefined) return false

  const previous = normalizeHeaderLoose(previousSegment)
  return (
    isPermissiveCopyrightNoticeSegment(previous) &&
    !hasRestrictiveCopyrightNoticeSegment(previous + ' ' + segment)
  )
}

function hasRestrictiveCopyrightNoticePrefix(prefix: string): boolean {
  const segments = bodyTextSegments(prefix)
    .map(normalizeHeaderLoose)
    .filter(Boolean)
  let previousCopyrightSegment: string | undefined
  for (const [index, segment] of segments.entries()) {
    if (hasThirdPartyRestrictiveCopyrightNoticeContext(segments, index)) {
      previousCopyrightSegment = undefined
      continue
    }
    if (
      /\bcopyright\b/.test(segment) &&
      hasRestrictiveCopyrightNoticeSegment(segment)
    )
      return true
    if (
      /^all rights reserved\.?$/.test(segment) &&
      previousCopyrightSegment !== undefined &&
      hasRestrictiveCopyrightNoticeSegment(
        `${previousCopyrightSegment} ${segment}`,
      )
    ) {
      return true
    }
    previousCopyrightSegment = isPermissiveCopyrightNoticeSegment(segment)
      ? segment
      : undefined
  }
  return false
}

function isPermissiveCopyrightNoticeSegment(segment: string): boolean {
  segment = segment.replace(/^spdx filecopyrighttext\b/, 'copyright')
  if (hasRestrictiveCopyrightNoticeSegment(segment)) return false
  const withoutTrailingRights = segment
    .replace(/\ball rights reserved\.?$/, '')
    .trim()
  return /^copyright(?: <year>)?(?: [a-z0-9<>]+){0,128}$/.test(
    withoutTrailingRights,
  )
}

function hasRestrictiveCopyrightNoticeSegment(segment: string): boolean {
  const context = boundedHeaderContext(segment)
  const withoutTrailingRights = context
    .replace(/\ball rights reserved\.?$/, '')
    .trim()
  const restrictiveRightsReserved =
    hasRestrictiveRightsReservedPhrase(context) ||
    /\bnot for (?:redistribution|distribution|use|copying|modification)\b/.test(
      context,
    )
  const restrictiveScope =
    /\b(?:internal|private|evaluation|academic|educational|nonprofit|non profit|personal|research|commercial|noncommercial|non commercial|documentation|test|testing|trial|demo) (?:use|usage|distribution|redistribution) only\b/.test(
      context,
    ) ||
    /\b(?:use|usage|distribution|redistribution) (?:is |are |has been |have been )?(?:restricted|limited) (?:to|for|by)\b/.test(
      context,
    ) ||
    /\b(?:only|not) for (?:commercial|noncommercial|non commercial|internal|private|evaluation|academic|educational|nonprofit|non profit|personal|research|test|testing|trial|demo) (?:use|usage|distribution|redistribution)\b/.test(
      context,
    )
  return (
    hasProjectOwnedRestrictiveLicenseLabelContext(context) ||
    hasRestrictiveLicenseLabelLine(withoutTrailingRights) ||
    hasCopyrightFieldRestriction(segment) ||
    hasProjectRestrictiveBodySegment(withoutTrailingRights, false) ||
    restrictiveRightsReserved ||
    restrictiveScope ||
    /\b(?:do not (?:copy|distribute|modify|redistribute|sell|sublicense|use|reverse engineer)|not permitted|all use prohibited)\b/.test(
      context,
    )
  )
}

function hasThirdPartyRestrictiveCopyrightNoticeContext(
  segments: string[],
  index: number,
): boolean {
  const context = normalizeHeaderLoose(
    segments.slice(Math.max(0, index - 1), index + 2).join(' '),
  )
  return (
    hasThirdPartyBodyContextSegment(context) ||
    /\b(?:bundled|vendored|external|included|third party|third-party)\b/.test(
      context,
    )
  )
}

// Keep the noun "uses" distinct from a verb introducing another object.
const pluralUseAction = `uses(?=$| (?:of|for|and|or|are|were|have|had)\\b| ${passiveRestrictionPredicate}$)`
const embeddedPassiveAction = `(?:redistribution|distribution|use|${pluralUseAction}|copying|modification)`
const passiveRestrictionActionPattern = `(?:${embeddedPassiveAction}|sale|sublicensing)`
const passiveProhibitionSubject = `(?:${permittedUsePurposePattern} )?${passiveRestrictionActionPattern}(?: of ${projectOwnedLicenseLabelSubjectPattern})?`
const assertedPassiveProhibition = `${passiveProhibitionSubject} (?:is|are) ${passiveRestrictionPredicate}`
const standalonePassiveProhibitionPattern = new RegExp(
  `^(?:${assertedPassiveProhibition}|(?:is|are) ${passiveProhibitionSubject} ${passiveRestrictionPredicate})$`,
)
const pluralUseModifierTailPattern = new RegExp(
  `\\b(?:(?:all|any|other)(?: ${permittedUsePurposePattern})?|${permittedUsePurposePattern})$`,
)
const postposedUnassertedPermissionPrefixPattern = new RegExp(
  `^${passiveRestrictionActionPattern}(?: of ${projectOwnedLicenseLabelSubjectPattern})? (?:is|are|was|were|has been|have been) not ${passiveProhibitionWord} (?:if|unless|whether|suppose|assuming)$`,
)
// Match sale and sublicensing as complete clauses, not fragments of a quotation.
const passiveRestrictionPhrasePattern = new RegExp(
  `\\b${embeddedPassiveAction}\\b(?: [a-z0-9]+){0,12}? (?:is |are |has been |have been )?${passiveRestrictionPredicate}\\b|^${assertedPassiveProhibition}$`,
)
const incompletePassiveRestrictionSubjectPattern = new RegExp(
  `\\b${passiveRestrictionActionPattern}(?: of ${projectOwnedLicenseLabelSubjectPattern})?(?: (?:is|are|was|were|has|have|had|been|not|never|neither))*$`,
)
const passiveBrandingActionListPattern = new RegExp(
  `^${passiveRestrictionActionPattern}(?: (?:(?:and|or) )?${passiveRestrictionActionPattern})*$`,
)
const historicalPassiveRestrictionContextPattern =
  /\b(?:in (?:previous|earlier) (?:versions?|releases?)|before (?:this|the current) (?:version|release))\b/
const brandingRestrictionPredicate = new RegExp(
  `^(?:(?:is|are|was|were|has been|have been|had been) )?${passiveRestrictionPredicate}$`,
)
const pastRestrictionPredicate = new RegExp(
  `\\b(?:was|were|had been) ${passiveRestrictionPredicate}$`,
)
const neitherProhibition = new RegExp(`\\bneither ${passiveProhibitionWord}$`)
const norProhibitionPrefix = new RegExp(`^\\s+nor ${passiveProhibitionWord}\\b`)
const norProhibitionClause = new RegExp(`^nor ${passiveProhibitionWord}$`)
const negatedPassiveProhibition = new RegExp(
  `\\b(?:not(?: been)?|never) ${passiveProhibitionWord}(?: or ${passiveProhibitionWord})*$`,
)

function isPassiveBrandingRestriction(phrase: string): boolean {
  const words = phrase.split(' ')
  const objectStart = words.indexOf('of') + 1
  if (
    objectStart <= 1 ||
    !passiveBrandingActionListPattern.test(
      words.slice(0, objectStart - 1).join(' '),
    )
  )
    return false
  const end = modalBrandingUseEndIndex(words, objectStart)
  return (
    end !== undefined &&
    brandingRestrictionPredicate.test(words.slice(end).join(' '))
  )
}

function hasRestrictiveRightsReservedPhrase(text: string): boolean {
  // A complete negated rights claim cannot supply a passive prohibition.
  if (isNegatedModalRightsClaim(text)) return false
  const matches = text.matchAll(
    new RegExp(passiveRestrictionPhrasePattern, 'g'),
  )
  for (const match of matches) {
    const phrase = match[0]
    const prefix = boundedHeaderPrefix(text, match.index)
    const suffix = text
      .slice(
        match.index + phrase.length,
        match.index + phrase.length + headerContextCharacterLimit,
      )
      .split(/[,;.!?\r\n]|\b(?:and|but|however|yet)\b/)[0]
    const historicalContext = prefix + ' ' + suffix
    if (
      phrase.startsWith('uses ') &&
      /^ is (?:false|incorrect|not true)\b/.test(suffix) &&
      permissionDenialClaimPrefixPattern.test(
        prefix.replace(pluralUseModifierTailPattern, '').trim(),
      )
    )
      continue
    if (
      hasUnassertedLicenseStatementContext(
        prefix.replace(/\b(?:but|however|yet)\b/g, ' '),
      ) ||
      (pastRestrictionPredicate.test(phrase) &&
        (hasHistoricalLicenseLabelContext(historicalContext) ||
          historicalPassiveRestrictionContextPattern.test(historicalContext)))
    )
      continue
    if (isPassiveBrandingRestriction(phrase)) continue
    if (neitherProhibition.test(phrase) && norProhibitionPrefix.test(suffix))
      continue
    if (/\b(?:not permitted|not allowed)\b$/.test(phrase)) return true
    if (negatedPassiveProhibition.test(phrase)) continue
    return true
  }
  return false
}

function hasProjectRestrictivePrefixBeforeContainedSupportedFullLicenseBody(
  input: string,
  licenses: LicenseEntry[],
  declaredIds?: Set<string>,
  allowCopyrightRestrictions = false,
  gnuEvidence?: GnuBodyProjectEvidence,
): boolean {
  const body = bodyWithoutSpdxLines(input)
  if (!mayContainSupportedFullLicenseBody(body, licenses)) return false
  const bodyIdentity = fullBodyLicenseIdentityResolver(
    input,
    licenses,
    gnuEvidence,
  )
  // A flattened owner field must not absorb a separate restrictive sentence.
  if (
    !allowCopyrightRestrictions &&
    /proprietary|confidential|closed|disclosure/i.test(body.normalize('NFKC'))
  ) {
    for (const line of normalizeStrict(body).matchAll(/^copyright\b[^\n]*/gm)) {
      const segments = bodyTextSegments(line[0])
      if (segments.some(hasThirdPartyBodyContextSegment)) {
        if (
          hasProjectRestrictiveBodySegments(
            segments,
            licenses,
            false,
            declaredIds,
            true,
          )
        )
          return true
        continue
      }
      if (
        segments.slice(1).some((segment, index) => {
          const abbreviation = /\b(?:dr|[a-z])$/.exec(
            normalizeHeaderLoose(segments[index]),
          )?.[0]
          return hasRestrictiveLicenseStateTerm(
            'copyright ' +
              (abbreviation ? abbreviation + ' ' : '') +
              normalizeHeaderLoose(segment),
          )
        })
      )
        return true
    }
  }

  let earliestStart: number | undefined
  let earliestEntry: LicenseEntry | undefined
  const totalBudget: FullLicensePrefixTotalBudget = { anchorChecks: 0 }
  const lineStarts = lineStartIndexes(body)
  for (const entry of licenses) {
    const containedBody = containedSupportedFullLicenseAnchor(
      body,
      entry,
      fullLicensePrefixBudget(
        licenses,
        totalBudget,
        allowCopyrightRestrictions,
      ),
      lineStarts,
    )
    if (!containedBody) continue
    const { start } = containedBody
    if (earliestStart === undefined || start < earliestStart) {
      earliestStart = start
      earliestEntry = entry
    }
  }
  if (earliestStart !== undefined) {
    const prefix = body.slice(0, earliestStart)
    const loosePrefix = normalizeHeaderLoose(prefix)
    return (
      (earliestEntry !== undefined &&
        hasNegatedProjectBodyLicenseContext(
          prefix,
          bodyIdentity(earliestEntry),
          getHeaderAliases(licenses),
        )) ||
      hasRestrictiveCopyrightNoticePrefix(prefix) ||
      (declaredIds !== undefined &&
        hasRestrictiveNamedSpdxBody(prefix, licenses, declaredIds)) ||
      (!isPermissiveCopyrightNoticePrefix(prefix) &&
        hasProjectRestrictiveBodySegments(
          projectAdditionalLicenseRequirementPattern.test(loosePrefix) ||
            projectPermissionPurposeDenialPattern.test(loosePrefix)
            ? wrappedRestrictionTailSegments(prefix)
            : licenseRestrictionTextSegments(prefix),
          licenses,
          false,
          declaredIds,
        ))
    )
  }

  if (
    hasHighScoringSupportedFullLicenseRestrictiveContext(
      body,
      licenses,
      declaredIds,
    )
  ) {
    return true
  }

  const bounds = containedSupportedFullLicenseBounds(body, licenses)
  if (!bounds) return false

  const prefix = normalizeStrict(body).slice(0, bounds.start).trim()
  return (
    Boolean(prefix) &&
    (hasNegatedProjectBodyLicenseContext(
      prefix,
      bodyIdentity(bounds.entry),
      getHeaderAliases(licenses),
    ) ||
      hasRestrictiveCopyrightNoticePrefix(prefix) ||
      (declaredIds !== undefined &&
        hasRestrictiveNamedSpdxBody(prefix, licenses, declaredIds)) ||
      (!isPermissiveCopyrightNoticePrefix(prefix) &&
        hasProjectRestrictiveBodySegments(
          licenseRestrictionTextSegments(prefix),
          licenses,
          false,
          declaredIds,
        )))
  )
}

function hasProjectRestrictivePrefixBeforeExactSupportedFullLicenseBody(
  input: string,
  licenses: LicenseEntry[],
  gnuEvidence?: GnuBodyProjectEvidence,
): boolean {
  const body = hasSpdxIdentifierDeclarationLine(input)
    ? bodyWithoutSpdxLines(input)
    : input.trim()
  if (!mayContainSupportedFullLicenseBody(body, licenses)) return false

  const bounds = containedSupportedFullLicenseBounds(body, licenses)
  if (!bounds || bounds.start === 0) return false

  const prefix = normalizeStrict(body).slice(0, bounds.start).trim()
  return (
    Boolean(prefix) &&
    (hasNegatedProjectBodyLicenseContext(
      prefix,
      fullBodyLicenseIdentityResolver(
        input,
        licenses,
        gnuEvidence,
      )(bounds.entry),
      getHeaderAliases(licenses),
    ) ||
      hasRestrictiveCopyrightNoticePrefix(prefix) ||
      (!isPermissiveCopyrightNoticePrefix(prefix) &&
        hasProjectRestrictiveBodySegments(
          licenseRestrictionTextSegments(prefix),
          licenses,
        )))
  )
}

function hasScopedAwayPrefixBeforeContainedSupportedFullLicenseBody(
  input: string,
  licenses: LicenseEntry[],
): boolean {
  const body = bodyWithoutSpdxLines(input)
  if (!mayContainSupportedFullLicenseBody(body, licenses)) return false

  const bounds = containedSupportedFullLicenseBounds(body, licenses)
  if (!bounds || bounds.start === 0) return false

  const prefix = normalizeHeaderLoose(
    normalizeStrict(body).slice(0, bounds.start),
  )
  return Boolean(prefix) && isScopedAwayLicenseHeaderContext(prefix)
}

function hasNegatedProjectLicenseContext(
  context: string,
  licenseId: string,
  aliases: HeaderAlias[],
  licenseAliasWords = aliases.map((alias) => alias.words),
): boolean {
  return aliases.some(
    (alias) =>
      alias.licenseId === licenseId &&
      hasNegatedLicenseWordsInProjectText(
        context,
        alias.words,
        licenseAliasWords,
      ),
  )
}

interface FullBodyLicenseIdentity {
  licenseIds: string[]
  gnuEvidence?: GnuBodyProjectEvidence
}

function fullBodyLicenseIdentityResolver(
  input: string,
  licenses: LicenseEntry[],
  gnuEvidence?: GnuBodyProjectEvidence,
): (entry: LicenseEntry) => FullBodyLicenseIdentity {
  let hasGnuEvidence = gnuEvidence !== undefined
  return (entry) => {
    const licenseIds = getCanonicalLicenseTextIndex(
      licenses,
    ).idsByLicenseId.get(entry.licenseId) ?? [entry.licenseId]
    if (!hasGnuEvidence && licenseIds.some((id) => gnuCounterparts.has(id))) {
      gnuEvidence = gnuBodyProjectEvidence(input, licenses)
      hasGnuEvidence = true
    }
    return { licenseIds, gnuEvidence }
  }
}

function hasNegatedProjectBodyLicenseContext(
  context: string,
  identity: FullBodyLicenseIdentity,
  aliases: HeaderAlias[],
  licenseAliasWords = aliases.map((alias) => alias.words),
): boolean {
  // Wrapped tail segments cannot reconstruct GNU declaration boundaries.
  if (identity.licenseIds.some((id) => gnuCounterparts.has(id)))
    return hasDeniedGnuBodyGrant(identity.gnuEvidence)
  return identity.licenseIds.every((id) =>
    hasNegatedProjectLicenseContext(context, id, aliases, licenseAliasWords),
  )
}

function hasNonrestrictiveLicenseDenialPrefix(
  input: string,
  licenseId: string,
  aliases: HeaderAlias[],
  licenseAliasWords: string[][],
): boolean {
  // Syntax recognition and active denial checks must share clause boundaries.
  const context = input.replaceAll(',', '\n')
  return (
    aliases.some((alias) =>
      hasNegatedLicenseWordsInText(
        context,
        alias.words,
        licenseAliasWords,
        false,
      ),
    ) &&
    !hasNegatedProjectLicenseContext(
      context,
      licenseId,
      aliases,
      licenseAliasWords,
    )
  )
}

function hasConflictingLicenseLabelFullBody(
  input: string,
  licenses: LicenseEntry[],
  analysis = analyzeLicenseLabelInput(input, licenses),
  gnuEvidence?: GnuBodyProjectEvidence,
): boolean {
  const hasConflictingLabels = hasConflictingLicenseLabelDeclarations(
    input,
    licenses,
  )
  const labelIds = analysis.declaredLicenseIds
  if (labelIds.size === 0 && !hasConflictingLabels) return false

  const body = bodyWithoutLicenseLabelLines(input, analysis.licenseAliasWords)
  if (!body) return false
  const thirdPartySplit = splitBeforeThirdPartyFullLicenseBody(body, licenses)
  const projectBody = thirdPartySplit ? thirdPartySplit.projectBody : body
  const hasRestrictiveThirdPartyBody = thirdPartySplit
    ? hasRestrictiveThirdPartyFullLicenseBody(
        thirdPartySplit.thirdPartyBody,
        licenses,
      )
    : false
  const hasLeadingThirdPartyBody =
    hasLeadingThirdPartyLicenseLabelBodyContext(body)
  gnuEvidence ??= gnuBodyProjectEvidence(input, licenses)
  const hasRestrictiveContainedBody =
    hasRestrictiveThirdPartyBody ||
    hasProjectRestrictivePrefixBeforeContainedSupportedFullLicenseBody(
      projectBody,
      licenses,
      undefined,
      false,
      gnuEvidence,
    ) ||
    hasRestrictiveTailAfterContainedSupportedFullLicenseBody(
      projectBody,
      licenses,
      hasLeadingThirdPartyBody,
      undefined,
      gnuEvidence,
    )
  const declaredBodyMatchBudget: FullLicensePrefixTotalBudget = {
    anchorChecks: 0,
  }
  const projectBodyWordCount = aliasWords(projectBody).length
  const hasDeclaredBodyMatch = licenses.some(
    (entry) =>
      labelIds.has(entry.licenseId) &&
      hasSupportedFullLicenseBodyMatch(
        projectBody,
        entry,
        fullLicensePrefixBudget(licenses, declaredBodyMatchBudget),
        projectBodyWordCount,
      ),
  )
  const conflictingProjectBodyBudget: FullLicensePrefixTotalBudget = {
    anchorChecks: 0,
  }
  const hasConflictingProjectBody = licenses.some(
    (entry) =>
      !labelIds.has(entry.licenseId) &&
      hasSupportedFullLicenseBodyMatch(
        projectBody,
        entry,
        fullLicensePrefixBudget(licenses, conflictingProjectBodyBudget),
        projectBodyWordCount,
      ),
  )
  if (
    (hasLeadingThirdPartyBody &&
      hasContainedSupportedFullLicenseBody(body, licenses) &&
      !hasRestrictiveContainedBody &&
      !hasConflictingProjectBody) ||
    (hasThirdPartyLicenseLabelFullBodyContext(body, licenses) &&
      !hasRestrictiveContainedBody &&
      !hasConflictingProjectBody)
  )
    return false
  if (hasRestrictiveContainedBody) return true

  if (
    hasConflictingLabels &&
    hasContainedSupportedFullLicenseBody(body, licenses)
  )
    return true

  if (hasDeclaredBodyMatch && hasConflictingProjectBody) {
    const completeBodyIds = new Set<string>()
    canonicalLicenseSegmentMatches(bodyTextSegments(projectBody), licenses, {
      completeOnly: true,
      matchedLicenseIds: completeBodyIds,
    })
    const declaredTexts = new Set(
      licenses
        .filter((entry) => labelIds.has(entry.licenseId))
        .map((entry) => normalizeLoose(entry.text)),
    )
    if (
      completeBodyIds.size > 0 &&
      !licenses.some(
        (entry) =>
          completeBodyIds.has(entry.licenseId) &&
          declaredTexts.has(normalizeLoose(entry.text)),
      )
    )
      return true
  }
  if (hasDeclaredBodyMatch) return false

  return hasConflictingProjectBody
}

function currentLicenseLabelResults(
  input: string,
  licenses: LicenseEntry[],
  licenseById: Map<string, LicenseEntry>,
  gnuContext: GnuReviewContext,
  analysis = analyzeLicenseLabelInput(input, licenses),
): MatchResult[] {
  const { aliases, labelMatch, licenseAliasWords } = analysis
  if (
    !labelMatch ||
    (!labelMatch.current &&
      (analysis.historicalContext ||
        analysis.thirdPartyContext ||
        analysis.scopedAwayContext)) ||
    analysis.scopedAwaySuffix ||
    analysis.restrictiveContext ||
    analysis.restrictiveSuffix ||
    analysis.negatedSuffix ||
    analysis.negatedProjectSuffix
  ) {
    return []
  }

  const labelGnuNotice = detectGnuNotice(labelMatch.words.join(' '))
  const labelGnuContext = labelGnuNotice
    ? {
        ...gnuContext,
        notice: labelGnuNotice,
        inputOrLater: hasOrLaterWording(labelGnuNotice),
      }
    : gnuContext
  const seenLicenseIds = new Set<string>()
  const results = aliases
    .filter(
      (alias) =>
        matchesHeaderAlias(
          labelMatch.words,
          alias.words,
          licenseAliasWords,
          alias.sameLicenseWords,
        ) &&
        !hasBareAliasTechnicalSubjectTail(labelMatch.words, alias.words.length),
    )
    .filter((alias) => {
      if (seenLicenseIds.has(alias.licenseId)) return false
      seenLicenseIds.add(alias.licenseId)
      return true
    })
    .map((alias) => ({ alias, entry: licenseById.get(alias.licenseId) }))
    .filter((match): match is { alias: HeaderAlias; entry: LicenseEntry } =>
      Boolean(match.entry),
    )
    .map(({ alias, entry }) =>
      resultFromNamedHeader(
        entry,
        disambiguatedGnuHeaderContext(labelMatch.words, alias, labelGnuContext),
        alias.legacyAlias,
      ),
    )
  return withGnuManualReviewCounterparts(results, labelGnuContext, licenseById)
}

function splitBodySegments(body: string): string[] {
  const segments: string[] = []
  // Keep punctuation with the previous sentence without relying on RegExp lookbehind.
  const separators = /[.!?;]\s+|\r\n?|\n/g
  let startIndex = 0
  for (const separator of body.matchAll(separators)) {
    const separatorIndex = separator.index
    if (separatorIndex === undefined) continue
    const separatorText = separator[0]
    const keepsPunctuation = /[.!?;]/.test(separatorText[0] || '')
    const segmentEnd = keepsPunctuation ? separatorIndex + 1 : separatorIndex
    const segment = body.slice(startIndex, segmentEnd).trim()
    if (segment) segments.push(segment)
    startIndex = separatorIndex + separatorText.length
  }
  const tail = body.slice(startIndex).trim()
  if (tail) segments.push(tail)
  return segments
}

interface SupportedSpdxBodyAnalysis {
  results: MatchResult[]
  scoredResults: MatchResult[]
}

function analyzeSupportedSpdxBody(
  input: string,
  licenses: LicenseEntry[],
  licenseById: Map<string, LicenseEntry>,
  knownIds: Set<string>,
  aliases?: HeaderAlias[],
  allowNamedMatches = true,
  allowUnknownPromotion = false,
  declaredGnuContext?: GnuReviewContext,
): SupportedSpdxBodyAnalysis {
  const recovered = aliases
    ? bodyWithoutBenignMalformedSpdxAnnotationLines(input, knownIds, aliases)
    : bodyWithoutSpdxLines(input, knownIds)
  const body =
    aliases && recovered.startsWith('?')
      ? scopedSpdxRecoveryBody(input, recovered, knownIds, [], licenses)
      : recovered
  if (!body) return { results: [], scoredResults: [] }
  if (
    (!aliases || !hasNonSpdxBodyLine(input)) &&
    isOnlySpdxLikeLicenseHeaderTail(body, knownIds)
  )
    return { results: [], scoredResults: [] }

  const bodyInputType = classifyInput(body, knownIds)
  const bodyGnuContext = gnuReviewContextForBody(
    body,
    licenses,
    declaredGnuContext,
  )
  if (hasDeniedGnuBodyGrant(bodyGnuContext.projectEvidence))
    return { results: [], scoredResults: [] }
  if (allowNamedMatches && !bodyGnuContext.familyConflict) {
    const namedMatches = namedHeaderResults(
      body,
      licenses,
      licenseById,
      bodyInputType,
      bodyGnuContext,
    )
    if (namedMatches.length > 0)
      return { results: namedMatches.slice(0, 5), scoredResults: [] }
  }

  const ranked = sortResults(
    markGnuAmbiguity(
      licenses.map((entry) =>
        resultFromEntry(entry, body, bodyInputType, bodyGnuContext),
      ),
      bodyGnuContext,
    ),
  )
  const exactFullText = ranked.some(
    (result) =>
      result.score.f1 >= 0.98 &&
      result.score.precision >= 0.98 &&
      result.score.recall >= 0.98,
  )
  const hasContainedFullLicense = ranked.some(
    (result) => result.score.recall >= 0.98 && result.score.precision > 0,
  )
  const hasHighScoringUnknownCandidate =
    allowUnknownPromotion &&
    bodyInputType === 'unknown' &&
    ranked.some(
      (result) => result.score.precision >= 0.82 && result.score.f1 >= 0.55,
    )
  const effectiveInputType = exactFullText
    ? 'full-license-text'
    : hasContainedFullLicense || hasHighScoringUnknownCandidate
      ? 'mixed-license-text'
      : bodyInputType
  const effectiveRanked =
    effectiveInputType === bodyInputType
      ? ranked
      : sortResults(
          markGnuAmbiguity(
            licenses.map((entry) =>
              resultFromEntry(entry, body, effectiveInputType, bodyGnuContext),
            ),
            bodyGnuContext,
          ),
        )

  const supportedResults = effectiveRanked
    .filter(
      (result) =>
        result.confidence !== 'Unknown' &&
        (result.score.recall >= 0.98 ||
          result.score.f1 >= 0.9 ||
          (result.score.precision >= 0.82 && result.score.f1 >= 0.55)),
    )
    .slice(0, 5)
  return { results: supportedResults, scoredResults: effectiveRanked }
}

function supportedSpdxBodyResults(
  input: string,
  licenses: LicenseEntry[],
  licenseById: Map<string, LicenseEntry>,
  knownIds: Set<string>,
  aliases?: HeaderAlias[],
  allowNamedMatches = true,
): MatchResult[] {
  return analyzeSupportedSpdxBody(
    input,
    licenses,
    licenseById,
    knownIds,
    aliases,
    allowNamedMatches,
  ).results
}

function supportedSpdxBodySegmentHeaderResults(
  body: string,
  licenses: LicenseEntry[],
  licenseById: Map<string, LicenseEntry>,
  knownIds: Set<string>,
): MatchResult[] {
  if (
    hasThirdPartyLicenseLabelFullBodyContextForAliases(
      body,
      getHeaderAliases(licenses),
    ) ||
    hasThirdPartyLicenseLabelSentenceContext(body, getHeaderAliases(licenses))
  )
    return []

  const namedSegmentMatches = deduplicateBestResultsByLicenseId(
    splitBodySegments(body).flatMap((segment) => {
      const segmentInputType = classifyInput(segment, knownIds)
      const segmentGnuNotice = detectGnuNotice(segment)
      const segmentGnuContext: GnuReviewContext = {
        notice: segmentGnuNotice,
        inputOrLater: hasOrLaterWording(segmentGnuNotice),
      }
      return namedHeaderResults(
        segment,
        licenses,
        licenseById,
        segmentInputType,
        segmentGnuContext,
        { allowExactBareTitle: true },
      )
    }),
  )

  return namedSegmentMatches.slice(0, 5)
}

function declaredSpdxHeaderBodyIds(
  body: string,
  spdxIds: Set<string>,
  licenses: LicenseEntry[],
  licenseById: Map<string, LicenseEntry>,
  knownIds: Set<string>,
): Set<string> {
  const bodyGnuNotice = detectGnuNotice(body)
  const bodyGnuContext: GnuReviewContext = {
    notice: bodyGnuNotice,
    inputOrLater: hasOrLaterWording(bodyGnuNotice),
  }
  const bodyVariants = [body]
  const bodyWithoutLeadingArticle = body.replace(/^\s*(?:the|a|an)\s+/i, '')
  if (bodyWithoutLeadingArticle !== body) {
    bodyVariants.push(bodyWithoutLeadingArticle)
  }

  const ids = new Set<string>()
  for (const bodyVariant of bodyVariants) {
    const bodyInputType = classifyInput(bodyVariant, knownIds)
    const headerInputType =
      bodyInputType === 'license-header' ? 'license-header' : 'unknown'
    for (const result of namedHeaderResults(
      bodyVariant,
      licenses,
      licenseById,
      headerInputType,
      bodyGnuContext,
      { allowExactBareTitle: true },
    )) {
      if (spdxIds.has(result.licenseId)) ids.add(result.licenseId)
    }
  }
  return ids
}

function markSpdxBodyResultsForReview(
  results: MatchResult[],
  reason: string,
): MatchResult[] {
  return results.map((result) =>
    result.confidence === 'Unknown'
      ? result
      : {
          ...result,
          confidence: 'Possible',
          flags: { ...result.flags, needsManualReview: true },
          explanation: `${reason}; ${result.licenseId} text was detected separately for manual review. ${result.explanation}`,
        },
  )
}

function markUnsupportedSpdxBodyResultsForReview(
  results: MatchResult[],
): MatchResult[] {
  return markSpdxBodyResultsForReview(
    results,
    'SPDX expression contains unsupported IDs',
  )
}

function markAmbiguousSpdxBodyResultsForReview(
  results: MatchResult[],
): MatchResult[] {
  return markSpdxBodyResultsForReview(
    results,
    'SPDX expression is conjunctive or uses WITH exceptions',
  )
}

function hasPartialDeclaredSpdxBodyMatch(
  declaredIds: Set<string>,
  results: MatchResult[],
): boolean {
  if (declaredIds.size <= 1) return false
  const resultIds = new Set(results.map((result) => result.licenseId))
  return Array.from(declaredIds).some((id) => !resultIds.has(id))
}

function hasProjectLicenseHeaderContext(
  segment: string,
  licenseAliasWords: string[][],
): boolean {
  const loose = normalizeHeaderLoose(segment)
  const headerPattern = resetLicenseHeaderPattern(
    projectLicenseHeaderContextPattern,
  )
  let match: RegExpExecArray | null

  while ((match = headerPattern.exec(loose))) {
    const inputWords = wordsAfterHeaderMatch(
      loose,
      match.index + match[0].length,
    )
    if (!hasPotentialHeaderAlias(inputWords, licenseAliasWords)) continue

    const headerContext = licenseHeaderContext(
      loose,
      match.index,
      licenseAliasWords,
    )
    if (
      hasProjectHeaderContext(headerContext) &&
      !isThirdPartyOwnedHeaderContext(headerContext)
    ) {
      return true
    }
  }

  return false
}

function hasRestrictiveProjectLicenseHeaderBody(
  segment: string,
  aliases: HeaderAlias[],
  licenseAliasWords: string[][],
): boolean {
  const loose = normalizeHeaderLoose(segment)
  const headerPattern = resetLicenseHeaderPattern(
    restrictiveProjectLicenseHeaderBodyPattern,
  )
  let match: RegExpExecArray | null

  while ((match = headerPattern.exec(loose))) {
    const inputWords = wordsAfterHeaderMatch(
      loose,
      match.index + match[0].length,
    )
    if (!hasPotentialHeaderAlias(inputWords, licenseAliasWords)) continue

    const headerContext = licenseHeaderContext(
      loose,
      match.index,
      licenseAliasWords,
    )
    if (
      !hasProjectHeaderContext(headerContext) ||
      isThirdPartyOwnedHeaderContext(headerContext)
    ) {
      continue
    }

    if (
      matchesRestrictiveNamedBody(inputWords, aliases, licenseAliasWords, true)
    ) {
      return true
    }
  }

  return false
}

function matchesRestrictiveNamedBody(
  inputWords: string[],
  aliases: HeaderAlias[],
  licenseAliasWords: string[][],
  projectScoped = false,
): boolean {
  return aliases.some(
    (alias) =>
      matchesWordsAt(inputWords, 0, alias.words) &&
      !matchesHeaderAlias(
        inputWords,
        alias.words,
        licenseAliasWords,
        alias.sameLicenseWords,
      ) &&
      (projectScoped ||
        !hasBareLicenseThirdPartyTail(inputWords, alias.words.length)) &&
      !hasBareAliasTechnicalSubjectTail(inputWords, alias.words.length) &&
      hasRestrictiveLicenseTail(inputWords, alias.words.length),
  )
}

function hasThirdPartyBareLicenseSubjectContext(prefix: string): boolean {
  return /\b(?:(?:the|a|an|this|that) )?(?:dependency|dependencies|component|components|module|modules|parser|parsers|helper|helpers|library|libraries|package|packages|tool|tools|asset|assets|font|fonts|plugin|plugins|extension|extensions|add on|add ons|addon|addons) (?:uses|use|is under|are under)(?: |$)/.test(
    prefix,
  )
}

function hasProjectUsedPackageBareLicenseContext(prefix: string): boolean {
  const words = prefix.split(' ').filter(Boolean)
  const finalWord = words[words.length - 1]
  if (!['under', 'with'].includes(finalWord)) return false

  const headerVerbIndex = words.length - 2
  const headerSubject = words.slice(0, headerVerbIndex).join(' ')
  if (
    [
      'licensed',
      'licenced',
      'released',
      'distributed',
      'relicensed',
      'relicenced',
    ].includes(words[headerVerbIndex]) &&
    hasProjectHeaderContext(headerSubject) &&
    !isThirdPartyOwnedHeaderContext(headerSubject)
  ) {
    return false
  }

  const actionIndex = words.findIndex((word) =>
    [
      'bundles',
      'bundle',
      'contains',
      'contain',
      'includes',
      'include',
      'ships',
      'use',
      'uses',
      'vendors',
      'vendor',
    ].includes(word),
  )
  if (actionIndex < 0 || actionIndex >= words.length - 2) return false

  return hasProjectHeaderContext(words.slice(0, actionIndex).join(' '))
}

function hasBareLicenseProjectContext(prefix: string): boolean {
  if (!prefix || prefix === 'the') return true
  if (
    hasThirdPartyBareLicenseSubjectContext(prefix) ||
    hasProjectUsedPackageBareLicenseContext(prefix)
  )
    return false
  if (
    hasThirdPartyHeaderContext(prefix) ||
    isThirdPartyOwnedHeaderContext(prefix)
  ) {
    return false
  }
  return (
    hasProjectHeaderContext(prefix) &&
    /\b(?:is|are|has|have|had|uses|use|under|licensed|released|distributed)\b/.test(
      prefix,
    )
  )
}

const thirdPartyTailCoreNounPattern =
  '(?:dependency|dependencies|component|components|parser|parsers|helper|helpers)'
const thirdPartyTailQualifiedNounPattern =
  '(?:dependency|dependencies|component|components|module|modules|parser|parsers|helper|helpers|library|libraries|package|packages|tool|tools|asset|assets|font|fonts|plugin|plugins|extension|extensions|add on|add ons|addon|addons)'
const bareLicensePrefixWindowWords = 32
const bareLicenseTailWindowWords = 24
const thirdPartyTailQualifierPattern =
  '(?:third party|bundled|vendored|external|included|embedded)'
const thirdPartyTailBoundaryPattern =
  '(?!\\s+(?:is|are|was|were|has|have|listed|documented|separate|separately)\\b)'
const selfReferenceTailPattern = '(?:this|our|current|project|main|primary)'
const thirdPartyTailObjectPattern =
  '(?!' +
  selfReferenceTailPattern +
  '\\b)(?:' +
  '(?:' +
  thirdPartyTailQualifierPattern +
  '\\s+)(?:(?!' +
  selfReferenceTailPattern +
  '\\b)[a-z0-9<>]+\\s+){0,2}' +
  thirdPartyTailQualifiedNounPattern +
  '|(?:(?!' +
  selfReferenceTailPattern +
  '\\b)[a-z0-9<>]+\\s+){0,2}' +
  thirdPartyTailCoreNounPattern +
  ')' +
  thirdPartyTailBoundaryPattern
const thirdPartyTailPattern = new RegExp(
  '\\b(?:(?:as|for)\\s+|license\\s+for\\s+|only\\s+)(?:(?:a|an|the)\\s+)?' +
    thirdPartyTailObjectPattern +
    '\\b',
)

const thirdPartyRestrictiveSubjectStartPattern = new RegExp(
  `^(?:(?:the|this|that)(?: |$)|${thirdPartyTailQualifiedNounPattern}(?: |$))`,
)
const thirdPartyRestrictiveStateSegmentPattern = new RegExp(
  `^(?:(?:the|this|that) )?(${thirdPartyTailQualifiedNounPattern}) (?:is|are|was|were|remains|remain|has been|have been) (?:proprietary|closed source|confidential|nondisclosure|non disclosure|all rights reserved|for (?:${Array.from(noPrefixedRestrictionScopeWords).join('|')}|non commercial|non profit) (?:use|usage|distribution|redistribution) only)$`,
)
const completeThirdPartyTailObjectPattern = new RegExp(
  `^(?:(?:a|an|the) )?${thirdPartyTailObjectPattern}$`,
)
const scopedLicenseActionDenialPattern = new RegExp(
  `^${licenseActionDenial} of (?:(?:a|an|the) )?${thirdPartyTailObjectPattern}$`,
)
const completeOwnedThirdPartyTailObjectPattern = new RegExp(
  `^(?:this|our) ${thirdPartyTailQualifierPattern} ${thirdPartyTailQualifiedNounPattern}$`,
)

function annotatedThirdPartyRestrictiveSubject(
  segment: string,
): string | undefined {
  const annotation = /^([^()]*)\(([^()]*)\)([^()]*)$/.exec(segment)
  if (!annotation) return undefined
  const owner = normalizeHeaderLoose(annotation[2])
  if (
    /\b(?:no|not|neither|nor|without|except|excluding)\b/.test(owner) ||
    !completeThirdPartyTailObjectPattern.test(owner)
  )
    return undefined
  const subject = thirdPartyRestrictiveStateSegmentPattern.exec(
    normalizeHeaderLoose(annotation[1] + ' ' + annotation[3]),
  )
  return subject ? 'third party ' + subject[1] : undefined
}

const thirdPartyPurposeTailPattern =
  /\b(?:as|for) (?:a |an |the )?(?:parser|parsers|helper|helpers|component|components|module|modules|plugin|plugins|extension|extensions|add on|add ons|addon|addons) (?:dependency|dependencies|component|components|module|modules|plugin|plugins|extension|extensions|add on|add ons|addon|addons)\b/

function hasBareLicenseThirdPartyTail(
  inputWords: string[],
  aliasLength: number,
): boolean {
  const tail = inputWords
    .slice(aliasLength, aliasLength + bareLicenseTailWindowWords)
    .join(' ')
  return (
    thirdPartyTailPattern.test(tail) || thirdPartyPurposeTailPattern.test(tail)
  )
}

const technicalSubjectTailPattern =
  /^(?:(?:(?:version|v)\s+)?[0-9]+(?:\s+[0-9]+)?\s+)?(?:compression(?: (?:code|library|module))?|networking(?: (?:code|library|module))?)\b/

function hasBareAliasTechnicalSubjectTail(
  inputWords: string[],
  aliasLength: number,
): boolean {
  const nextWord = inputWords[aliasLength]
  if (
    !nextWord ||
    [
      'but',
      'except',
      'excepting',
      'excluding',
      'are',
      'be',
      'been',
      'being',
      'continues',
      'continue',
      'distributed',
      'academic',
      'commercial',
      'educational',
      'evaluation',
      'for',
      'however',
      'internal',
      'private',
      'grant',
      'grants',
      'had',
      'has',
      'have',
      'is',
      'licence',
      'licences',
      'license',
      'licensed',
      'licenses',
      'limited',
      'non',
      'nonprofit',
      'noncommercial',
      'not',
      'only',
      'permissions',
      'provided',
      'restricted',
      'released',
      'remain',
      'remains',
      'relicensed',
      'rights',
      'terms',
      'research',
      'although',
      'though',
      'unless',
      'was',
      'were',
      'with',
    ].includes(nextWord)
  ) {
    return false
  }
  return (
    technicalSubjectTailPattern.test(
      inputWords.slice(aliasLength, aliasLength + 6).join(' '),
    ) && hasRestrictiveLicenseTail(inputWords, aliasLength)
  )
}

function headerAliasesByFirstWord(
  aliases: HeaderAlias[],
): Map<string, HeaderAlias[]> {
  const cached = headerAliasesByFirstWordCache.get(aliases)
  if (cached) return cached

  const byFirstWord = new Map<string, HeaderAlias[]>()
  for (const alias of aliases) {
    const firstWord = alias.words[0]
    if (!firstWord) continue
    const matches = byFirstWord.get(firstWord) || []
    matches.push(alias)
    byFirstWord.set(firstWord, matches)
  }
  headerAliasesByFirstWordCache.set(aliases, byFirstWord)
  return byFirstWord
}

function hasRestrictiveBareLicenseBody(
  body: string,
  aliasesByFirstWord: Map<string, HeaderAlias[]>,
  licenseAliasWords: string[][],
): boolean {
  const words = aliasWords(body)
  if (words.length === 0) return false

  for (let startIndex = 0; startIndex < words.length; startIndex += 1) {
    const aliases = aliasesByFirstWord.get(words[startIndex])
    if (!aliases) continue

    const prefix = words
      .slice(Math.max(0, startIndex - bareLicensePrefixWindowWords), startIndex)
      .join(' ')
    const directProjectContext = hasDirectProjectBareLicensePrefix(prefix)
    if (!hasBareLicenseProjectContext(prefix) && !directProjectContext) {
      continue
    }

    const inputWords = words.slice(startIndex)
    for (const alias of aliases) {
      if (!matchesWordsAt(inputWords, 0, alias.words)) continue
      if (
        !directProjectContext &&
        hasBareLicenseThirdPartyTail(inputWords, alias.words.length)
      ) {
        continue
      }
      if (hasBareAliasTechnicalSubjectTail(inputWords, alias.words.length)) {
        continue
      }
      if (
        !matchesHeaderAlias(
          inputWords,
          alias.words,
          licenseAliasWords,
          alias.sameLicenseWords,
        ) &&
        hasRestrictiveLicenseTail(inputWords, alias.words.length)
      ) {
        return true
      }
    }
  }

  return false
}

function declaredSpdxBodyEntries(
  spdxIds: Set<string>,
  licenseById: Map<string, LicenseEntry>,
): LicenseEntry[] {
  const entries: LicenseEntry[] = []
  const seenIds = new Set<string>()

  for (const id of spdxIds) {
    for (const candidateId of [id, gnuCounterparts.get(id)]) {
      if (!candidateId || seenIds.has(candidateId)) continue
      const entry = licenseById.get(candidateId)
      if (!entry) continue
      seenIds.add(candidateId)
      entries.push(entry)
    }
  }

  return entries
}

function hasDeclaredSpdxBodyPrefix(
  input: string,
  spdxIds: Set<string>,
  licenses: LicenseEntry[],
  licenseById: Map<string, LicenseEntry>,
): boolean {
  const body = bodyWithoutSpdxLines(input)
  if (!body) return false

  const bodyWords = aliasWords(body)
  const totalBudget: FullLicensePrefixTotalBudget = { anchorChecks: 0 }
  for (const entry of declaredSpdxBodyEntries(spdxIds, licenseById)) {
    if (
      fullLicensePrefixWordLength(
        bodyWords,
        licenseEntryWords(entry),
        fullLicensePrefixBudget(licenses, totalBudget),
      ) !== undefined ||
      (/[^\t\n\r\x20-\x7e]/.test(body) &&
        hasCanonicalScoringBody(body, entry, licenses, true))
    ) {
      return true
    }
  }
  return false
}

interface BodyTextSegmentRange {
  text: string
  start: number
  completeRightsClaim?: boolean
}

function bodyTextSegmentRanges(text: string): BodyTextSegmentRange[] {
  const normalizedText = text.replaceAll(
    String.fromCharCode(13),
    String.fromCharCode(10),
  )
  const segments: BodyTextSegmentRange[] = []
  let startIndex = 0

  const pushSegment = (endIndex: number): void => {
    const rawSegment = normalizedText.slice(startIndex, endIndex)
    const segment = rawSegment.trim()
    const leadingWhitespace = rawSegment.search(/\S/)
    if (segment && leadingWhitespace >= 0) {
      // These standalone restrictions need the terminator to distinguish a question.
      const question =
        normalizedText[endIndex] === '?' ? normalizeHeaderLoose(segment) : ''
      const atomicQuestion =
        question &&
        (hasAtomicBodyRestriction(question) ||
          isStandaloneUsageCondition(question) ||
          currentLicenseTermPattern.test(question) ||
          projectUnlicensedPredicate.test(question))
      segments.push({
        text: atomicQuestion ? rawSegment.trimStart() + '?' : segment,
        start: startIndex + leadingWhitespace,
      })
    }
    startIndex = endIndex + 1
  }

  for (let index = 0; index < normalizedText.length; index += 1) {
    const character = normalizedText[index]
    if (character === String.fromCharCode(10)) {
      pushSegment(index)
      continue
    }
    if (
      character !== '.' &&
      character !== '!' &&
      character !== '?' &&
      character !== ';'
    )
      continue
    if (
      character === '.' &&
      /[0-9]/.test(normalizedText[index - 1] || '') &&
      /[0-9]/.test(normalizedText[index + 1] || '')
    ) {
      continue
    }
    if (
      index === normalizedText.length - 1 ||
      /\s/.test(normalizedText[index + 1] || '')
    ) {
      pushSegment(index)
    }
  }

  pushSegment(normalizedText.length)
  return joinWrappedUsageConditions(text, segments)
}

function isJoinedUsageCondition(loose: string): boolean {
  return isStandalonePaymentCondition(loose) || isExclusiveUsageCondition(loose)
}

function hasJoinedUsageCue(text: string): boolean {
  return mandatoryPaymentCue.test(text) || /\bonly\b/i.test(text)
}

const optionalSupport = ' for optional support(?: and maintenance)?(?: only)?'
const optionalSupportTail = new RegExp(optionalSupport + '$')

function isQualifiedUsageCondition(loose: string): boolean {
  const support = optionalSupportTail.exec(loose)
  if (support)
    return isStandalonePaymentCondition(loose.slice(0, support.index))
  if (!loose.includes(' only with ')) return false
  // The notice noun can follow the object or its grantor. Validate the
  // remaining permission clause with the same grammar as an actual duty.
  const words = loose.split(' ')
  const noun = words.findIndex((word) => permissionNoticeWords.has(word))
  if (noun < 0 || (noun + 1 < words.length && words[noun + 1] !== 'from'))
    return false
  words.splice(noun, 1)
  return hasExclusivePermissionCondition(words.join(' '))
}

function startsUsageSubject(line: string): boolean {
  const word = /[a-z0-9]+/i.exec(line)?.[0].toLowerCase()
  return (
    word !== undefined &&
    (paymentSubjects.includes(word) ||
      word === 'all' ||
      restrictiveTailSubjectDeterminers.has(word) ||
      noPrefixedRestrictionScopeWords.has(word) ||
      permissionRequiredRightWords.has(word))
  )
}

function joinWrappedUsageConditions(
  text: string,
  ranges: BodyTextSegmentRange[],
): BodyTextSegmentRange[] {
  if (ranges.length < 2 || !/[\r\n]/.test(text) || !hasJoinedUsageCue(text))
    return ranges
  const joined: BodyTextSegmentRange[] = []
  let first = 0
  let noticeLine = -1
  for (let last = 0; last < ranges.length; last += 1) {
    const current = ranges[last]
    const next = ranges[last + 1]
    const end = current.start + current.text.length
    const soft =
      next !== undefined &&
      !/[:?]$/.test(current.text) &&
      !rawSpdxLikeBodyDeclarationLabelPattern.test(current.text) &&
      !next.text.endsWith(':') &&
      singleSoftLineBreak.test(text.slice(end, next.start))

    if (!soft && first === last) {
      joined.push(current)
      first += 1
      continue
    }

    // Keep an independently recognizable line separate from preceding prose.
    if (
      soft &&
      first < last &&
      current.text.length <= headerContextCharacterLimit &&
      hasJoinedUsageCue(current.text)
    ) {
      const line = normalizeHeaderLoose(current.text)
      if (isJoinedUsageCondition(line) || isQualifiedUsageCondition(line)) {
        for (; first < last; first += 1) joined.push(ranges[first])
      }
    }

    // A complete obligation can precede another subject without punctuation.
    // A qualifier instead belongs to the current clause, even across lines.
    const boundary = !soft || startsUsageSubject(next.text)
    const start = ranges[first].start
    // A grantor such as "from the copyright holder" can span four more lines.
    if (/\bnotices?\b/i.test(current.text)) noticeLine = last
    if (
      end - start <= headerContextCharacterLimit &&
      (boundary ||
        /\b(?:support|only)\b/i.test(current.text) ||
        (noticeLine >= first && last - noticeLine <= 4))
    ) {
      const sentence = text.slice(start, end)
      const loose = normalizeHeaderLoose(sentence)
      // Do not exempt a prefix of a coordinated sentence. An unpunctuated
      // continuation needs a fresh subject or an independent sentence start.
      if (
        soft &&
        !boundary &&
        optionalSupportTail.test(loose) &&
        (!/^[A-Z]/.test(next.text) ||
          /^(?:and|or|plus|as|only|but)\b/i.test(next.text))
      )
        continue
      if (
        soft &&
        / notices?$/.test(loose) &&
        /^(?:from|and)\b/i.test(next.text)
      )
        continue
      if (
        isQualifiedUsageCondition(loose) ||
        (boundary && /^[a-z]/i.test(sentence) && isJoinedUsageCondition(loose))
      ) {
        let terminator = end
        while (text[terminator] === ' ' || text[terminator] === '\t')
          terminator += 1
        joined.push({
          start,
          text:
            text[terminator] === '?'
              ? text.slice(start, terminator + 1)
              : sentence,
        })
        first = last + 1
        continue
      }
    }
    if (!soft) {
      for (; first <= last; first += 1) joined.push(ranges[first])
    }
  }
  return joined
}

function bodyTextSegments(text: string): string[] {
  return bodyTextSegmentRanges(text).map((segment) => segment.text)
}

const wrappedModalRightsGroupFailures = new WeakMap<
  string[],
  Map<RegExp, Set<number>>
>()

function wrappedModalRightsClaimSpan(
  words: string[],
  start: number,
): { endWord: number; complete: boolean } | undefined {
  const line = words.slice(start, start + 9).join(' ') + ' '
  const claim =
    /^(?:the|a|an|this|that) (?:claim|statement|assertion) that /.exec(line)
  const qualifier = claim ?? unassertedModalRightsStartPattern.exec(line)
  const bodyStart = start + (qualifier?.[0].trim().split(' ').length ?? 0)
  const pattern =
    qualifier && /^(?:if|unless|whether|suppose|assuming) /.test(qualifier[0])
      ? completeModalRightsConditionClausePattern
      : completeModalRightsClausePattern
  // Paragraph words are immutable; failed suffixes need only one parse.
  let failuresByPattern = wrappedModalRightsGroupFailures.get(words)
  if (!failuresByPattern) {
    failuresByPattern = new Map()
    wrappedModalRightsGroupFailures.set(words, failuresByPattern)
  }
  let failedStarts = failuresByPattern.get(pattern)
  if (!failedStarts) {
    failedStarts = new Set()
    failuresByPattern.set(pattern, failedStarts)
  }
  const group = modalRightsGroupAt(
    words,
    bodyStart,
    pattern,
    true,
    failedStarts,
  )
  if (!group) return undefined
  let end = group.endWord
  const closing = claim
    ? /^is (?:false|incorrect|not true)(?= |$)/.exec(
        words.slice(end, end + 3).join(' '),
      )
    : undefined
  if (claim && !closing) return { endWord: end, complete: false }
  end += closing?.[0].split(' ').length ?? 0
  let complete = true
  if (end < words.length) {
    const tail = words.slice(end, end + 9).join(' ') + ' '
    const nextQualifier =
      /^(?:the|a|an|this|that) (?:claim|statement|assertion) that /.exec(
        tail,
      ) ?? unassertedModalRightsStartPattern.exec(tail)
    const nextStart = end + (nextQualifier?.[0].trim().split(' ').length ?? 0)
    complete =
      modalRightsClauseAt(
        words,
        nextStart,
        nextQualifier &&
          /^(?:if|unless|whether|suppose|assuming) /.test(nextQualifier[0])
          ? completeModalRightsConditionClausePattern
          : completeModalRightsClausePattern,
      ) !== undefined
  }
  const prefix = words.slice(start, end).join(' ')
  return !qualifier ||
    hasDeniedPositiveRightsClause(prefix) ||
    isNegatedModalRightsClaim(prefix) ||
    rightsDenialProjectScope(prefix) !== undefined ||
    unassertedModalRightsClauseMatch(prefix) !== undefined
    ? { endWord: end, complete }
    : undefined
}

function joinWrappedModalRightsClaims(
  text: string,
  ranges: BodyTextSegmentRange[],
): BodyTextSegmentRange[] {
  const joinedRanges: BodyTextSegmentRange[] = []
  const normalizedRanges = new Map<number, string>()
  const normalizeRange = (index: number): string => {
    const cached = normalizedRanges.get(index)
    if (cached !== undefined) return cached
    const loose = normalizeHeaderLoose(ranges[index].text)
    normalizedRanges.set(index, loose)
    return loose
  }
  let paragraph:
    | {
        end: number
        words: string[]
        starts: Map<number, number>
        ends: Map<number, number>
      }
    | undefined
  for (let start = 0; start < ranges.length; ) {
    if (!paragraph || start > paragraph.end) {
      let end = start
      while (end + 1 < ranges.length) {
        const previous = ranges[end]
        const next = ranges[end + 1]
        const gap = text
          .slice(previous.start + previous.text.length, next.start)
          .replace(/\r\n?/g, '\n')
        if (
          !/^[\t \n]+$/.test(gap) ||
          /\n[\t ]*\n/.test(gap) ||
          previous.text.includes(':') ||
          next.text.includes(':') ||
          isTransparentLicenseBodySegment(next.text) ||
          isStandaloneLicenseLabelSegment(next.text) ||
          hasCleanHeaderAlias(
            aliasWords(next.text),
            projectUnlicensedGrantAliasWords,
          )
        )
          break
        end += 1
      }
      const words: string[] = []
      const starts = new Map<number, number>()
      const ends = new Map<number, number>()
      for (let index = start; index <= end; index += 1) {
        starts.set(index, words.length)
        for (const word of normalizeRange(index).split(' ')) {
          if (word) words.push(word)
        }
        ends.set(words.length, index)
      }
      paragraph = { end, words, starts, ends }
    }
    let end = paragraph.end
    // Keep preambles separate without dropping a preceding outer qualifier.
    let claimStart = start
    while (claimStart < end) {
      const prefix = normalizeRange(claimStart)
      if (
        /^(?:the|a|an|this|that)(?:$| (?:claim|statement|assertion)(?: |$))/.test(
          prefix,
        ) ||
        /^it(?: (?:is|was|isn|wasn)(?: (?:not|never|t|false|incorrect)(?: true)?)?)?$/.test(
          prefix,
        ) ||
        /^you(?: |$)/.test(prefix) ||
        modalRightsClauseAt(
          paragraph.words,
          paragraph.starts.get(claimStart)!,
        ) !== undefined ||
        hasUnassertedLicenseStatementContext(prefix) ||
        hasHistoricalLicenseLabelContext(prefix)
      )
        break
      claimStart += 1
    }
    if (end > claimStart) {
      const first = ranges[claimStart]
      let completeRightsClaim = false
      // Reuse paragraph tokens as each independent statement is consumed.
      const firstWord = paragraph.starts.get(claimStart)!
      let claim = wrappedModalRightsClaimSpan(paragraph.words, firstWord)
      let unparsedEnd = claimStart
      let prefixStart = firstWord
      // Keep standalone qualifiers attached while advancing past unknown text.
      while (!claim) {
        const qualifier = unassertedModalRightsStartPattern.exec(
          paragraph.words.slice(prefixStart, prefixStart + 9).join(' ') + ' ',
        )
        if (!qualifier) break
        const prefixEnd = prefixStart + qualifier[0].trim().split(' ').length
        const prefixRange = paragraph.ends.get(prefixEnd)
        if (prefixRange === undefined || prefixRange >= paragraph.end) break
        unparsedEnd = prefixRange + 1
        prefixStart = paragraph.starts.get(unparsedEnd)!
        claim = wrappedModalRightsClaimSpan(paragraph.words, prefixStart)
      }
      const claimEnd = claim?.complete ? claim.endWord : undefined
      const rangeEnd =
        claimEnd === undefined ? undefined : paragraph.ends.get(claimEnd)
      if (
        claimEnd !== undefined &&
        rangeEnd !== undefined &&
        rangeEnd >= claimStart
      ) {
        const last = ranges[rangeEnd]
        const candidate = text.slice(first.start, last.start + last.text.length)
        if (
          normalizeHeaderLoose(candidate) ===
          paragraph.words.slice(firstWord, claimEnd).join(' ')
        ) {
          end = rangeEnd
          completeRightsClaim = true
        }
      }
      // Resume after an opaque suffix without rescanning the parsed group.
      if (!claim) {
        end = unparsedEnd
      } else if (!claim.complete) {
        end = claimStart
        while (
          end < paragraph.end &&
          paragraph.starts.get(end + 1)! < claim.endWord
        )
          end += 1
      }
      const last = ranges[end]
      const joined = text.slice(first.start, last.start + last.text.length)
      const loose = normalizeHeaderLoose(joined)
      const comma = joined.search(/[,\uFE10\uFE50\uFF0C]/)
      const condition =
        comma < 0 ? loose : normalizeHeaderLoose(joined.slice(0, comma))
      if (
        completeRightsClaim ||
        hasDeniedPositiveRightsClause(loose) ||
        isNegatedModalRightsClaim(loose) ||
        rightsDenialProjectScope(loose) !== undefined ||
        unassertedModalRightsClauseMatch(condition) !== undefined
      ) {
        for (let index = start; index < claimStart; index += 1)
          joinedRanges.push(ranges[index])
        joinedRanges.push({
          text: joined,
          start: first.start,
          completeRightsClaim,
        })
        start = end + 1
        continue
      }
    }
    for (let index = start; index <= end; index += 1)
      joinedRanges.push(ranges[index])
    start = end + 1
  }
  return joinedRanges
}

const singleSoftLineBreak = /^[\t ]*\r?\n[\t ]*$/

function wrappedTermDenialStart(
  text: string,
  segments: BodyTextSegmentRange[],
): number | undefined {
  const last = segments.at(-1)!
  if (!/\bthat$/i.test(last.text)) return
  // The complete denial prefix has at most five words. Keep raw punctuation
  // and require a soft break at every step so unrelated scopes cannot join.
  const earliest = Math.max(0, segments.length - 5)
  const end = last.start + last.text.length
  let prefix = last.text
  for (let i = segments.length - 2; i >= earliest; i--) {
    const part = segments[i]
    if (
      end - part.start > headerContextCharacterLimit ||
      !singleSoftLineBreak.test(
        text.slice(part.start + part.text.length, segments[i + 1].start),
      )
    )
      break
    prefix = part.text + ' ' + prefix
    if (
      unassertedModalRightsPrefixPattern.test(
        prefix.toLowerCase().replace(/[\t ]+/g, ' '),
      )
    )
      return i
  }
}

function licenseRestrictionTextSegmentRanges(
  text: string,
  joinLicenseTerms = false,
): BodyTextSegmentRange[] {
  let ranges = bodyTextSegmentRanges(text)
  if (!/[\r\n]/.test(text)) return ranges
  const hasQuantifiedRequirement = wrappedQuantifiedRequirementCue.test(text)
  const hasLicenseTerm =
    joinLicenseTerms &&
    /\blicen[cs]e\b/i.test(text) &&
    licenseTermVerb.test(text)
  if (
    !hasRestrictionClauseCue(text) &&
    !hasQuantifiedRequirement &&
    !hasLicenseTerm &&
    !/\blicen[cs]ed(?:\s+only)?\s+for\b/i.test(text)
  )
    return ranges
  // Parse each complete claim paragraph once, without a total clause-count cap.
  if (
    /\b(?:claim|statement|assertion|it|if|unless|whether|suppose|assuming|previously|formerly|historically|originally|initially|once|allowed|permitted)\b|[^\t\n\r\x20-\x7e]|_/i.test(
      text,
    )
  )
    ranges = joinWrappedModalRightsClaims(text, ranges)
  type ClauseAnalysis = {
    text: string
    loose: string
    wordCount: number
    boundaries?: RestrictionClauseBoundary[]
    syntax?: {
      passive: RegExpExecArray | null
      permission: RegExpExecArray | undefined
      denial: RegExpExecArray | null
      use: UseRestrictionClauseSyntax | undefined
    }
  }
  const analyses = new Map<string, ClauseAnalysis>()
  const analyze = (value: string): ClauseAnalysis => {
    const cached = analyses.get(value)
    if (cached) return cached
    const loose = normalizeHeaderLoose(value)
    const analysis = {
      text: value,
      loose,
      wordCount: loose.split(' ').filter(Boolean).length,
    }
    if (
      value.length <= headerContextCharacterLimit &&
      loose.length <= headerContextCharacterLimit
    ) {
      if (analyses.size >= 128) {
        const oldest = analyses.keys().next().value
        if (oldest !== undefined) analyses.delete(oldest)
      }
      analyses.set(value, analysis)
    }
    return analysis
  }
  // Cache raw syntax within the word limit, never range ownership.
  const syntax = (analysis: ClauseAnalysis) =>
    (analysis.syntax ??= {
      passive: passiveRestrictionPhrasePattern.exec(analysis.loose),
      permission: permittedUseSyntaxMatch(analysis.text, analysis.loose),
      use: useRestrictionClauseSyntax(analysis.loose),
      denial:
        Array.from(
          analysis.loose.matchAll(new RegExp(noGrantClausePattern, 'g')),
        ).at(-1) ?? null,
    })
  const completeClaim = (analysis: ClauseAnalysis): boolean =>
    syntax(analysis).use?.closedClaimAtEnd === true ||
    isNegatedModalRightsClaim(analysis.loose)
  const knownClause = (
    value: string,
    allowPermissionPrefix = false,
  ): boolean => {
    const analysis = analyze(value)
    const parsed = syntax(analysis)
    if (
      parsed.passive !== null ||
      parsed.permission !== undefined ||
      parsed.denial !== null ||
      parsed.use !== undefined
    )
      return true
    if (allowPermissionPrefix) {
      let scanned = 0
      for (const comma of value.matchAll(/[,\uFE10\uFE50\uFF0C]/g)) {
        if (scanned++ >= 32) break
        if (
          permittedUseClauseMatch(
            analyze(value.slice(0, comma.index)).loose,
            permittedUseClausePattern,
          )?.index === 0
        )
          return true
      }
    }
    return (
      hasThirdPartyBodyContextSegment(value) &&
      /\b(?:is|are|was|were|has been|have been|had been)\b/.test(analysis.loose)
    )
  }
  const coordinatedContinuation = (
    current: string,
    joined: string,
    pending: boolean,
  ): 'complete' | 'scoped' | 'pending' | 'stop' | undefined => {
    const joinedAnalysis = analyze(joined)
    const hasUseClause = hasUseRestrictionClauseCue(joined)
    const boundary = (joinedAnalysis.boundaries ??= Array.from(
      restrictionClauseBoundaries(joined),
    ))
      .filter(
        (match) =>
          normalizeHeaderLoose(match.text) === 'and' ||
          (hasUseClause &&
            ['but', 'however', 'yet'].includes(
              normalizeHeaderLoose(match.text),
            )) ||
          hasScopedDenialObject(analyze(joined.slice(0, match.index)).loose),
      )
      .at(-1)
    if (!boundary) return undefined
    const before = joined.slice(0, boundary.index)
    if (!knownClause(before)) {
      const after = joined.slice(boundary.index + boundary.text.length)
      const useAfter = syntax(analyze(after)).use
      if (
        ['but', 'however', 'yet'].includes(
          normalizeHeaderLoose(boundary.text),
        ) &&
        useAfter?.subjectStart === 0 &&
        useAfter.current &&
        licenseRestrictionClauseParts(joined).length > 1
      )
        return 'complete'
      return pending ? 'stop' : undefined
    }
    const looseBefore = analyze(before).loose
    const useBefore = useRestrictionClauseSyntax(looseBefore)
    const end = boundary.index + boundary.text.length
    const after = joined.slice(end)
    if (useBefore?.closedClaim) {
      const condition = analyze(after).loose
      if (immediateRestrictionConditionPattern.test(condition))
        return 'complete'
      if (/^(?:only|even)$/.test(condition)) return 'pending'
    }
    const qualified =
      useBefore?.qualified ||
      hasUnassertedLicenseStatementContext(looseBefore) ||
      hasHistoricalLicenseLabelContext(looseBefore) ||
      (hasThirdPartyBodyContextSegment(before) &&
        !hasExplicitProjectRestrictiveCarryBoundary(before, looseBefore))
    const currentAfter = current.slice(Math.min(end, current.length))
    if (!pending && currentAfter.trim() && knownClause(currentAfter, qualified))
      return undefined
    if (after.trim() && knownClause(after, qualified)) {
      if (licenseRestrictionClauseParts(joined).length > 1 || qualified) {
        return hasScopedDenialObject(looseBefore) ? 'scoped' : 'complete'
      }
      return 'stop'
    }
    return after.trim() ? (pending ? 'stop' : undefined) : 'pending'
  }
  const segments: BodyTextSegmentRange[] = []
  for (let index = 0; index < ranges.length; index += 1) {
    const first = ranges[index]
    let segment = first.text
    let acceptedSegment = segment
    let acceptedIndex = index
    let pendingCoordination = false
    const firstLoose = analyze(segment).loose
    const canStartClause =
      (hasQuantifiedRequirement && /^all(?: |$)/.test(firstLoose)) ||
      /^(?:redistribution|distribution|use|usage|copying|modification|it|for|before|in|no|permission|this|the|our|these|those|you)\b/.test(
        firstLoose,
      ) ||
      hasWrappedUnassertedLicenseStatementContext(segment) ||
      hasHistoricalLicenseLabelContext(firstLoose)
    while (index + 1 < ranges.length) {
      const previous = ranges[index]
      const next = ranges[index + 1]
      const gap = text
        .slice(previous.start + previous.text.length, next.start)
        .replace(/\r\n?/g, '\n')
      // Sentence punctuation and blank lines cannot supply a passive qualifier.
      if (
        previous.completeRightsClaim ||
        next.completeRightsClaim ||
        previous.text.endsWith('?') ||
        !/^[\t \n]+$/.test(gap) ||
        /\n[\t ]*\n/.test(gap) ||
        segment.includes(':') ||
        next.text.includes(':')
      )
        break
      const currentAnalysis = analyze(segment)
      const nextAnalysis = analyze(next.text)
      const joinedAnalysis = analyze(segment + ' ' + next.text)
      const loose = currentAnalysis.loose
      const nextLoose = nextAnalysis.loose
      const joined = joinedAnalysis.loose
      if (joinedAnalysis.wordCount > 32) {
        const bounded = joined.slice(0, headerContextCharacterLimit)
        const currentUse = syntax(currentAnalysis).use
        // Soft breaks cannot bypass a recognized use statement's analysis budget.
        if (
          (immediateRestrictionConditionPattern.test(bounded) &&
            useRestrictionSubjectCuePattern.test(bounded) &&
            useRestrictionClauseSyntax(joined)?.qualified) ||
          (currentUse?.subjectStart === 0 && currentUse.qualified)
        )
          throw new ClauseAnalysisLimitError()
        if (licenseDeclarationClaimPrefixPattern.exec(bounded)?.index === 0) {
          let currentClaimsComplete = completeClaim(currentAnalysis)
          if (
            currentUse?.closedClaim &&
            !currentClaimsComplete &&
            currentAnalysis.wordCount <= negatedHeaderPrefixWordLimit &&
            segment.length <= headerContextCharacterLimit &&
            loose.length <= headerContextCharacterLimit
          ) {
            const parts = licenseRestrictionClauseParts(segment)
              .map(analyze)
              .filter((part) => part.loose.length > 0)
            currentClaimsComplete =
              parts.length > 1 &&
              completeClaim(parts.at(-1)!) &&
              parts.every(
                (part) =>
                  /^(?:and|but|however|yet)$/.test(part.loose) ||
                  completeClaim(part),
              )
          }
          const continuesClaim =
            /^(?:and|but|however|yet|only|even)\b/.test(nextLoose) ||
            immediateRestrictionConditionPattern.test(nextLoose)
          if (
            currentUse?.closedClaim &&
            !currentUse.current &&
            continuesClaim &&
            hasRestrictionClauseCue(nextLoose)
          )
            throw new ClauseAnalysisLimitError()
          if (continuesClaim || !currentClaimsComplete) {
            const joinedUse = useRestrictionClauseSyntax(joined)
            if (joinedUse && !joinedUse.closedClaimAtEnd)
              throw new ClauseAnalysisLimitError()
          }
        }
        break
      }
      const rawJoined = text.slice(first.start, next.start + next.text.length)
      const coordination = coordinatedContinuation(
        segment,
        rawJoined,
        pendingCoordination,
      )
      if (coordination === 'stop') break
      const {
        passive: passiveMatch,
        permission,
        denial,
      } = syntax(currentAnalysis)
      const complete =
        passiveMatch !== null ||
        permission !== undefined ||
        denial !== null ||
        syntax(currentAnalysis).use !== undefined
      const nextSyntax = syntax(nextAnalysis)
      const nextComplete =
        nextSyntax.passive !== null ||
        nextSyntax.permission !== undefined ||
        nextSyntax.denial !== null ||
        nextSyntax.use !== undefined
      const joinsExplicitGrant =
        (hasLicenseTerm && currentLicenseTermPattern.test(joined)) ||
        isExplicitProjectGrantRestriction(joined) ||
        scopedLicenseActionDenialPattern.test(joined) ||
        (isExplicitProjectGrantRestriction(nextLoose) &&
          hasWrappedUnassertedLicenseStatementContext(segment, next.text)) ||
        // Modal denials already check whether the next line extends the object.
        (isExplicitProjectGrantRestriction(loose) &&
          !isCompleteModalPermissionDenial(loose) &&
          !nextComplete &&
          !hasProjectRestrictiveBodySegment(next.text, true) &&
          !projectBodyStatementBoundaryPattern.test(nextLoose) &&
          !hasThirdPartyBodyContextSegment(next.text))
      const {
        passive: joinedPassive,
        permission: joinedPermission,
        denial: joinedDenial,
      } = syntax(joinedAnalysis)
      const joinedUse = syntax(joinedAnalysis).use
      const currentUse = syntax(currentAnalysis).use
      const pendingUseCondition =
        currentUse?.closedClaim && /^(?:only|even)$/.test(nextLoose)
      const completesUseClaim =
        currentUse !== undefined &&
        licenseDeclarationClaimPrefixPattern.exec(loose)?.index === 0 &&
        ((!currentUse.closedClaim &&
          (joinedUse?.closedClaim ||
            / is(?: (?:not|never))?$/.test(joined) ||
            (/ is (?:(?:not|never) )?(?:true|false|incorrect) (?:only|even)$/.test(
              loose,
            ) &&
              immediateRestrictionConditionPattern.test(
                loose.slice(loose.lastIndexOf(' ') + 1) + ' ' + nextLoose,
              )))) ||
          (currentUse.closedClaim &&
            immediateRestrictionConditionPattern.test(nextLoose)))
      const completesUseQualification =
        joinedUse?.qualified &&
        !syntax(currentAnalysis).use &&
        (hasWrappedUnassertedLicenseStatementContext(segment, next.text) ||
          licenseDeclarationClaimPrefixPattern.test(loose))
      const joinedPurposes = joined.includes(' licensed ')
        ? Array.from(joined.matchAll(allLicensedPurposeDeclarationsPattern))
        : []
      const completesLicensedPurpose = joinedPurposes.some(
        (purpose) =>
          purpose.index < loose.length &&
          purpose.index + purpose[0].length > loose.length,
      )
      const completesLicensedClaim =
        (/(?:^| )(?:and|or|but|however|yet)$/.test(loose) ||
          /^(?:and|or|but|however|yet|is false|is incorrect|is not true)(?: |$)/.test(
            nextLoose,
          )) &&
        joinedPurposes.some(
          (purpose) =>
            purpose.index < loose.length &&
            hasNegatedLicenseDeclarationClaim(
              joined.slice(0, purpose.index),
              joined.slice(purpose.index + purpose[0].length),
            ),
        )
      const licensedSuffixes = joinedPurposes
        .filter((purpose) => purpose.index + purpose[0].length <= loose.length)
        .map((purpose) =>
          joined.slice(purpose.index + purpose[0].length).trim(),
        )
      const continuesLicensedScope = licensedSuffixes.some(
        (suffix) =>
          historicalPassiveRestrictionContextPattern.exec(suffix)?.index ===
            0 || /^(?:in the past|until now|until recently)\b/.test(suffix),
      )
      const pendingLicensedScope = licensedSuffixes.some((suffix) =>
        /^(?:in(?: (?:previous|earlier|the))?|before(?: (?:this|the(?: current)?))?|until)$/.test(
          suffix,
        ),
      )
      const joinedComplete =
        joinedPassive !== null ||
        joinedPermission !== undefined ||
        joinedDenial !== null ||
        joinedPurposes.length > 0 ||
        joinedUse !== undefined
      // A soft line break cannot terminate a newly recognized rights object.
      const nextObjectPrefix = nextLoose.split(/ (?:and|or) /, 1)[0]
      const continuesRightsObject =
        nextSyntax.passive?.index !== 0 &&
        nextSyntax.permission?.index !== 0 &&
        nextSyntax.denial?.index !== 0 &&
        activeModalRightsClausePattern.test(loose) &&
        (hasDeniedPositiveRightsClause(loose) ||
          isRestrictivePermissionDenialAt(loose.split(' '), 1, segment)) &&
        !hasRestrictionClauseCue(nextObjectPrefix) &&
        !projectBodyStatementBoundaryPattern.test(nextLoose) &&
        !hasGenericRestrictiveBodySubject(nextLoose) &&
        !isStandaloneLicenseLabelSegment(next.text) &&
        !isTransparentLicenseBodySegment(next.text) &&
        !hasPotentialHeaderAlias(
          nextLoose.split(' '),
          projectUnlicensedGrantAliasWords,
        ) &&
        !hasProjectRestrictiveBodySegment(nextObjectPrefix, true) &&
        !hasRestrictiveSegmentContinuationTail(next.text) &&
        !/^(?:only|for|within|without|unless|if|under|except|and|or|but|however|yet|is|was|to|in|on|by|from|with|as|at)\b/.test(
          nextLoose,
        )
      const completesPredicate =
        !complete &&
        joined.startsWith(loose + ' ') &&
        ((joinedPassive !== null && joinedPassive.index < loose.length) ||
          (joinedPermission !== undefined &&
            joinedPermission.index < loose.length) ||
          (joinedDenial !== null && joinedDenial.index < loose.length) ||
          completesLicensedPurpose ||
          (joinedUse !== undefined &&
            joinedUse.subjectStart < currentAnalysis.wordCount))
      const continuesRestrictionCondition =
        complete &&
        hasWrappedRestrictionConditionContext(
          segment,
          next.text,
          loose,
          permission ?? passiveMatch ?? denial ?? undefined,
        )
      const completesQualifiedClause =
        (!complete || continuesRestrictionCondition) &&
        joinedComplete &&
        (continuesRestrictionCondition ||
          hasWrappedUnassertedLicenseStatementContext(segment, next.text) ||
          (!hasUnassertedLicenseStatementContext(loose) &&
            !hasUnassertedLicenseStatementContext(nextLoose) &&
            hasUnassertedLicenseStatementContext(joined)) ||
          hasHistoricalLicenseLabelContext(loose) ||
          historicalPassiveRestrictionContextPattern.test(loose) ||
          (/^for\b/.test(loose) &&
            (hasThirdPartyBodyContextSegment(segment) ||
              (/^for(?: (?:the|a|an))?$/.test(loose) &&
                hasThirdPartyBodyContextSegment(joined) &&
                !hasExplicitProjectRestrictiveCarryBoundary(
                  next.text,
                  nextLoose,
                )))))
      const completesCoordinatedObject =
        !complete &&
        joinedComplete &&
        nextComplete &&
        /\b(?:and|or)$/.test(loose) &&
        incompletePassiveRestrictionSubjectPattern.test(
          loose.replace(/ (?:and|or)$/, ''),
        )
      const continuesSubject =
        !complete &&
        !joinedComplete &&
        !nextComplete &&
        canStartClause &&
        (!hasUnassertedLicenseStatementContext(loose) ||
          hasWrappedUnassertedLicenseStatementContext(segment, next.text))
      const passiveSuffix = passiveMatch
        ? loose.slice(passiveMatch.index + passiveMatch[0].length).trim()
        : ''
      const joinedSuffix = (passiveSuffix + ' ' + nextLoose).trim()
      const denialSuffix = denial
        ? loose.slice(denial.index + denial[0].length).trim()
        : ''
      const pendingScope =
        pendingUseCondition ||
        pendingLicensedScope ||
        (passiveMatch !== null &&
          !nextComplete &&
          /^(?:for(?: (?:the|a|an|bundled|vendored|external|included|third|party)){0,4}|in(?: (?:previous|earlier))?|before(?: (?:this|the|current)){0,2}|nor)$/.test(
            joinedSuffix,
          )) ||
        (denial !== null &&
          !nextComplete &&
          incompleteNoGrantPurposePattern.test(
            (denialSuffix + ' ' + nextLoose).trim(),
          ))
      const continuesPredicate =
        complete &&
        ((permission !== undefined &&
          !nextComplete &&
          joinedPermission !== undefined &&
          joinedPermission.index === permission.index &&
          joinedPermission.index + joinedPermission[0].length > loose.length) ||
          (denial !== null &&
            !nextComplete &&
            !passiveRestrictionPhrasePattern.test(denialSuffix) &&
            (permission === undefined || permission.index < denial.index) &&
            joinedDenial !== null &&
            joinedDenial.index === denial.index &&
            !hasExplicitProjectRestrictiveCarryBoundary(next.text, nextLoose) &&
            (joinedDenial.index + joinedDenial[0].length > loose.length ||
              (/^of\b/.test((denialSuffix + ' ' + nextLoose).trim()) &&
                (hasScopedDenialObject(joined, joinedDenial) ||
                  (!hasScopedDenialObject(loose, denial) &&
                    !(
                      denialSuffix && noGrantRestrictiveTailPattern.test(loose)
                    )))))) ||
          (passiveMatch !== null &&
            !nextComplete &&
            !hasExplicitProjectRestrictiveCarryBoundary(next.text, nextLoose) &&
            ((/^for\b/.test(joinedSuffix) &&
              hasThirdPartyBodyContextSegment(joinedSuffix)) ||
              historicalPassiveRestrictionContextPattern.exec(joinedSuffix)
                ?.index === 0 ||
              (neitherProhibition.test(passiveMatch[0]) &&
                norProhibitionClause.test(joinedSuffix)))))
      if (
        coordination === undefined &&
        !joinsExplicitGrant &&
        !completesPredicate &&
        !completesUseClaim &&
        !completesUseQualification &&
        !completesLicensedClaim &&
        !continuesLicensedScope &&
        !completesQualifiedClause &&
        !completesCoordinatedObject &&
        !continuesRightsObject &&
        !continuesSubject &&
        !pendingScope &&
        !continuesPredicate
      )
        break
      segment = text.slice(first.start, next.start + next.text.length)
      index += 1
      // A dangling coordinator must not replace an already accepted restriction.
      pendingCoordination = coordination === 'pending'
      // Only a recognized scoped object can qualify an already asserted denial.
      const losesCompletedDenial =
        noGrantRestrictiveTailPattern.test(analyze(acceptedSegment).loose) &&
        !noGrantRestrictiveTailPattern.test(joined) &&
        !hasScopedDenialObject(joined, joinedDenial) &&
        coordination !== 'scoped'
      if (
        !losesCompletedDenial &&
        (coordination === 'complete' ||
          coordination === 'scoped' ||
          joinsExplicitGrant ||
          continuesRightsObject ||
          (!pendingCoordination &&
            !continuesSubject &&
            (!pendingScope || continuesPredicate)))
      ) {
        acceptedSegment = segment
        acceptedIndex = index
      }
    }
    index = acceptedIndex
    const acceptedTerm = () =>
      hasLicenseTerm &&
      currentLicenseTermPattern.test(analyze(acceptedSegment).loose)
    const acceptedRestriction = () =>
      acceptedTerm() ||
      isExplicitOrPassiveGrantRestriction(analyze(acceptedSegment).loose)
    // The last physical line alone may not have retained the question mark.
    if (
      acceptedSegment.includes('\n') &&
      text[first.start + acceptedSegment.length] === '?' &&
      acceptedRestriction()
    )
      acceptedSegment += '?'
    // A wrapped qualifier belongs only to its immediately following clause.
    const qualifier = segments.at(-1)
    if (
      qualifier &&
      singleSoftLineBreak.test(
        text.slice(qualifier.start + qualifier.text.length, first.start),
      ) &&
      acceptedRestriction()
    ) {
      const isTerm = acceptedTerm()
      let qualifierIndex: number | undefined
      if (
        qualifiesFollowingGrantRestriction(qualifier.text, acceptedSegment) ||
        (isTerm &&
          permissionDenialClaimPrefixPattern.test(
            analyze(qualifier.text).loose,
          ))
      )
        qualifierIndex = segments.length - 1
      else if (isTerm) qualifierIndex = wrappedTermDenialStart(text, segments)
      if (qualifierIndex !== undefined) {
        const start = segments[qualifierIndex].start
        segments.length = qualifierIndex + 1
        segments[qualifierIndex].text = text.slice(
          start,
          first.start + acceptedSegment.length,
        )
        continue
      }
    }
    segments.push({
      text: acceptedSegment,
      start: first.start,
      completeRightsClaim: first.completeRightsClaim,
    })
  }
  return segments
}

function licenseRestrictionTextSegments(
  text: string,
  joinLicenseTerms = false,
): string[] {
  return licenseRestrictionTextSegmentRanges(text, joinLicenseTerms).map(
    (range) => range.text,
  )
}

function licenseRestrictionLabelLines(text: string): string[] {
  const parts: string[] = []
  let cursor = 0
  const joinTerms = commercialLicenseUse.test(text)
  for (const range of licenseRestrictionTextSegmentRanges(text, joinTerms)) {
    if (!/[\r\n]/.test(range.text)) continue
    parts.push(
      text.slice(cursor, range.start),
      range.text.replace(/[\r\n]/g, ' '),
    )
    cursor = range.start + range.text.length
  }
  parts.push(text.slice(cursor))
  return parts.join('').split(/\r\n?|\n/)
}

function cleanSpdxLikeBodyDeclarationComment(segment: string): string {
  return segment
    .trim()
    .replace(/^(?:<!--|\/\/[/!]?|\/\*+!?|\*+|#|;|--|[-*])\s*/, '')
    .replace(/\*\/$/, '')
    .replace(/-->$/, '')
}

function hasSpdxLikeBodyDeclarationLabel(segment: string): boolean {
  return rawSpdxLikeBodyDeclarationLabelPattern.test(
    cleanSpdxLikeBodyDeclarationComment(segment),
  )
}

function cleanSpdxLikeBodyDeclarationSegment(segment: string): string {
  return cleanSpdxLikeBodyDeclarationComment(segment)
    .replace(rawSpdxLikeBodyDeclarationLabelPattern, '')
    .trim()
}

function legacyAnnotatedLicenseNameLeadingId(
  expression: string,
): string | undefined {
  const firstTokenMatch = /[A-Za-z0-9.+:-]+/.exec(expression)
  const firstToken = firstTokenMatch?.[0]
  if (!firstToken || !lowercaseLegacyIds.has(firstToken.toLowerCase())) {
    return undefined
  }

  const annotation = expression
    .slice((firstTokenMatch.index ?? 0) + firstToken.length)
    .trim()
  return /^\([^()]*\b(?:licen[cs]e|public domain)\b[^()]*\)$/i.test(annotation)
    ? firstToken
    : undefined
}

function isSpdxLikeBodyDeclarationId(
  id: string,
  knownIds: Set<string>,
): boolean {
  return (
    !isSpdxExceptionIdToken(id) &&
    (isSpdxLikeIdToken(id, knownIds) ||
      lowercaseLegacyIds.has(id.toLowerCase()))
  )
}

function knownIdsHas(knownIds: Set<string>, id: string): boolean {
  if (knownIds.has(id)) return true
  return cachedLowercaseSetFor(knownIds).has(id.toLowerCase())
}

function isBareUnsupportedWordSpdxLikeBodyDeclaration(
  rawTokens: string[],
  hasDeclarationLabel: boolean,
  knownIds: Set<string>,
): boolean {
  if (hasDeclarationLabel || rawTokens.length !== 1) return false
  const [id] = rawTokens
  return (
    /^[A-Za-z]+$/.test(id) &&
    !knownIdsHas(knownIds, id) &&
    isSpdxLikeBodyDeclarationId(id, knownIds)
  )
}

function spdxLikeBodyCommaListIds(
  expression: string,
  knownIds: Set<string>,
): string[] {
  const firstTokenMatch = /[A-Za-z0-9.+:-]+/.exec(expression)
  const firstToken = firstTokenMatch?.[0]
  if (!firstToken) return []
  if (
    !expression
      .slice((firstTokenMatch.index ?? 0) + firstToken.length)
      .trimStart()
      .startsWith(',')
  ) {
    return []
  }

  const ids = Array.from(
    expression.matchAll(/[A-Za-z0-9.+:-]+/g),
    (match) => match[0],
  ).filter(isSpdxExpressionIdToken)
  const spdxLikeIds = ids.filter((id) =>
    isSpdxLikeBodyDeclarationId(id, knownIds),
  )
  return spdxLikeIds.length === ids.length ? spdxLikeIds : []
}

function spdxLikeLowercaseOperatorBodyIds(
  expression: string,
  knownIds: Set<string>,
): string[] {
  const rawTokens = Array.from(
    expression.matchAll(/[A-Za-z0-9.+:-]+/g),
    (match) => match[0],
  )
  if (!rawTokens.some((token) => ['and', 'or', 'with'].includes(token))) {
    return []
  }

  const normalizedTokens = rawTokens.map((token) =>
    ['and', 'or', 'with'].includes(token) ? token.toUpperCase() : token,
  )
  const ids = normalizedTokens.filter(isSpdxExpressionIdToken)
  const spdxLikeIds = ids.filter((id) =>
    isSpdxLikeBodyDeclarationId(id, knownIds),
  )
  if (
    !ids.every(
      (id) =>
        isSpdxExceptionIdToken(id) || isSpdxLikeBodyDeclarationId(id, knownIds),
    )
  )
    return []
  return spdxLikeIds
}

function spdxLikeBodyDeclarationIds(
  segment: string,
  knownIds: Set<string>,
): string[] {
  const hasDeclarationLabel = hasSpdxLikeBodyDeclarationLabel(segment)
  const expression = cleanSpdxLikeBodyDeclarationSegment(segment)
  if (!expression) return []
  // Keep prose-shaped shortcuts ahead of the stricter SPDX grammar fallback.
  const annotatedLeadingId =
    spdxLikeAnnotatedLicenseNameLeadingId(expression, knownIds) ||
    legacyAnnotatedLicenseNameLeadingId(expression)
  if (annotatedLeadingId) return [annotatedLeadingId]
  const rawTokens = Array.from(
    expression.matchAll(/[A-Za-z0-9.+:-]+/g),
    (match) => match[0],
  )
  const malformedCustomReferenceIds = rawTokens.filter(
    (token) =>
      isMalformedCustomSpdxReferenceToken(token) &&
      (hasDeclarationLabel || !isStandaloneDocumentRefToken(token)),
  )
  if (malformedCustomReferenceIds.length > 0) return malformedCustomReferenceIds
  if (
    isBareUnsupportedWordSpdxLikeBodyDeclaration(
      rawTokens,
      hasDeclarationLabel,
      knownIds,
    )
  )
    return []
  const lowercaseOperatorIds = spdxLikeLowercaseOperatorBodyIds(
    expression,
    knownIds,
  )
  if (lowercaseOperatorIds.length > 0) return lowercaseOperatorIds
  if (/\b(?:and|or|with)\b/.test(expression)) return []
  const commaListIds = spdxLikeBodyCommaListIds(expression, knownIds)
  if (commaListIds.length > 0) return commaListIds
  if (rawTokens.some((token) => ['AND', 'OR', 'WITH'].includes(token))) {
    const ids = rawTokens.filter(isSpdxExpressionIdToken)
    const spdxLikeIds = ids.filter((id) =>
      isSpdxLikeBodyDeclarationId(id, knownIds),
    )
    if (spdxLikeIds.length === ids.length) return spdxLikeIds
  }
  if (!hasValidSpdxExpressionShape(expression)) return []

  const ids = rawTokens.filter(isSpdxExpressionIdToken)
  const spdxLikeIds = ids.filter((id) =>
    isSpdxLikeBodyDeclarationId(id, knownIds),
  )
  if (spdxLikeIds.length === 0) return []

  return spdxLikeIds
}

function hasUndeclaredSpdxLikeBodyDeclaration(
  body: string,
  declaredIds: Set<string>,
  knownIds: Set<string>,
): boolean {
  const declaredLowercaseIds = new Set(
    Array.from(declaredIds, (id) => id.toLowerCase()),
  )
  let previousSegmentCarriesThirdParty = false

  for (const segment of bodyTextSegments(body)) {
    const declarationIds = spdxLikeBodyDeclarationIds(segment, knownIds)
    const segmentLoose = normalizeHeaderLoose(segment)
    const segmentHasThirdPartyContext = hasThirdPartyBodyContextSegment(segment)
    const segmentHasProjectContext = hasProjectHeaderContext(segmentLoose)
    const scopedToThirdParty =
      !segmentHasProjectContext &&
      (previousSegmentCarriesThirdParty || segmentHasThirdPartyContext)

    const hasUndeclaredId = declarationIds.some(
      (id) => !isDeclaredSpdxLikeBodyId(id, declaredLowercaseIds),
    )
    if (hasUndeclaredId && !scopedToThirdParty) return true

    if (scopedToThirdParty) {
      previousSegmentCarriesThirdParty = true
      continue
    }
    previousSegmentCarriesThirdParty =
      !segmentHasProjectContext && segmentHasThirdPartyContext
  }

  return false
}

function isDeclaredSpdxLikeBodyId(
  id: string,
  declaredLowercaseIds: Set<string>,
): boolean {
  const lowercaseId = id.toLowerCase()
  if (declaredLowercaseIds.has(lowercaseId)) return true
  const legacyCandidates = legacyAliasCandidatesByLowercase.get(lowercaseId)
  return (
    legacyCandidates?.some((candidate) =>
      declaredLowercaseIds.has(candidate.toLowerCase()),
    ) || false
  )
}

function hasCarriedNamedDependencyBodySubject(segment: string): boolean {
  const headerMatch =
    /(?:(?:re)?licen[cs]ed|released|distributed) under(?: |$)/.exec(segment)
  if (!headerMatch || headerMatch.index === undefined) return false

  const prefixWords = aliasWords(segment.slice(0, headerMatch.index))
  const verbStart = namedDependencyStateVerbStart(prefixWords)
  const subjectEnd = verbStart ?? prefixWords.length
  let effectiveSubjectEnd = subjectEnd
  while (
    effectiveSubjectEnd > 0 &&
    ['code', 'file', 'files', 'source', 'sources'].includes(
      prefixWords[effectiveSubjectEnd - 1],
    )
  ) {
    effectiveSubjectEnd -= 1
  }

  for (let wordCount = 1; wordCount <= 3; wordCount += 1) {
    const subjectStart = effectiveSubjectEnd - wordCount
    if (subjectStart < 0) break
    if (
      isNamedDependencyCarrySubject(
        prefixWords.slice(subjectStart, effectiveSubjectEnd),
      )
    ) {
      return true
    }
  }

  return false
}

function hasCarriedOmittedThirdPartyLicenseSubject(
  segment: string,
  aliasesByFirstWord: Map<string, HeaderAlias[]>,
): boolean {
  const words = aliasWords(segment)
  const operandIndex = licenseOperandStartIndex(words, 0)
  const matchingAliases = (
    aliasesByFirstWord.get(words[operandIndex]) || []
  ).filter((alias) => matchesWordsAt(words, operandIndex, alias.words))
  return matchingAliases.length > 0
}

function carriedLicenseHeaderIndex(inputWords: string[]): number | undefined {
  for (let index = 0; index < inputWords.length - 1; index += 1) {
    if (
      [
        'distributed',
        'licensed',
        'licenced',
        'released',
        'relicensed',
        'relicenced',
      ].includes(inputWords[index]) &&
      inputWords[index + 1] === 'under'
    ) {
      return index
    }
  }
  return undefined
}

function hasCarriedThirdPartyLicenseSubject(
  segment: string,
  previousSegment: string | undefined,
): boolean {
  const words = aliasWords(segment)
  const headerIndex = carriedLicenseHeaderIndex(words)
  if (headerIndex === undefined) return false

  const prefixWords = words.slice(0, headerIndex)
  const verbStart = namedDependencyStateVerbStart(prefixWords)
  const subjectWords = prefixWords.slice(0, verbStart ?? prefixWords.length)
  if (subjectWords.length === 1 && ['it', 'they'].includes(subjectWords[0])) {
    return true
  }
  if (!['the', 'this', 'that'].includes(subjectWords[0])) return false

  const nounFamily = thirdPartyRestrictionSubjectNounFamilyAt(subjectWords, 1)
  if (!nounFamily) return false
  return (
    carriedThisThirdPartyRestrictionSubjectFamilies.has(nounFamily) ||
    hasPreviousThirdPartyRestrictionSubjectNoun(previousSegment, nounFamily)
  )
}

function hasCarriedThirdPartyBodyContext(
  segment: string,
  previousSegment: string | undefined,
  aliasesByFirstWord: Map<string, HeaderAlias[]>,
): boolean {
  if (!previousSegment) return false
  const previousLoose = normalizeHeaderLoose(previousSegment)
  if (
    !hasThirdPartyHeaderContext(previousLoose) &&
    !isThirdPartyOwnedHeaderContext(previousLoose) &&
    !hasThirdPartyLicenseBodySegment(previousSegment, aliasesByFirstWord)
  ) {
    return false
  }

  const segmentLoose = normalizeHeaderLoose(segment)
  return (
    hasCarriedNamedDependencyBodySubject(segmentLoose) ||
    hasCarriedOmittedThirdPartyLicenseSubject(
      segmentLoose,
      aliasesByFirstWord,
    ) ||
    hasCarriedThirdPartyLicenseSubject(segmentLoose, previousSegment)
  )
}

function hasLicenseAliasInWords(
  inputWords: string[],
  aliasesByFirstWord: Map<string, HeaderAlias[]>,
): boolean {
  for (let startIndex = 0; startIndex < inputWords.length; startIndex += 1) {
    const aliases = aliasesByFirstWord.get(inputWords[startIndex])
    if (
      aliases?.some((alias) =>
        matchesWordsAt(inputWords, startIndex, alias.words),
      )
    ) {
      return true
    }
  }
  return false
}

function hasProjectUsedPackageLicenseBodySegment(
  inputWords: string[],
  aliasesByFirstWord: Map<string, HeaderAlias[]>,
): boolean {
  for (let startIndex = 0; startIndex < inputWords.length; startIndex += 1) {
    const aliases = aliasesByFirstWord.get(inputWords[startIndex])
    if (
      !aliases?.some((alias) =>
        matchesWordsAt(inputWords, startIndex, alias.words),
      )
    ) {
      continue
    }

    if (
      hasProjectUsedPackageBareLicenseContext(
        inputWords.slice(0, startIndex).join(' '),
      )
    ) {
      return true
    }
  }
  return false
}

function hasThirdPartyBodyContextSegment(segment: string): boolean {
  const loose = normalizeHeaderLoose(segment)
  if (hasOnlyNegatedThirdPartyBodyContext(loose)) return false
  if (
    hasGenericRestrictiveBodySubject(loose) &&
    !hasExplicitThirdPartyBodyContextSegment(loose)
  )
    return false
  return /\b(?:third party|bundled|vendored|external|included|embedded|dependency|dependencies|component|components|module|modules|parser|parsers|helper|helpers|library|libraries|package|packages|tool|tools|asset|assets|font|fonts|plugin|plugins|extension|extensions|add on|add ons|addon|addons)\b/.test(
    loose,
  )
}

function hasRestrictiveDependencyNote(
  segment: string,
  declaredIds?: Set<string>,
): boolean {
  const looseText = normalizeHeaderLoose(segment)
  if (
    hasProjectAndDependencyRestrictiveState(looseText) ||
    hasRestrictiveProjectStateAfterDependencyNote(looseText)
  ) {
    return false
  }

  let foundDependencyNote = false
  for (const bodySegment of bodyTextSegments(segment)) {
    const looseSegment = normalizeHeaderLoose(bodySegment)
    if (!looseSegment) continue
    if (isRestrictiveDependencyNoteSegment(looseSegment)) {
      foundDependencyNote = true
      continue
    }
    if (isDeclaredSourceDistributionSummary(bodySegment, declaredIds)) continue
    if (
      hasRestrictiveLicenseLabelLine(looseSegment) ||
      hasProjectRestrictiveBodySegment(bodySegment, true)
    ) {
      return false
    }
  }
  return foundDependencyNote
}

function hasRestrictiveDependencyNoteConflict(
  segment: string,
  declaredIds?: Set<string>,
): boolean {
  let foundDependencyNote = false
  for (const bodySegment of bodyTextSegments(segment)) {
    const looseSegment = normalizeHeaderLoose(bodySegment)
    if (!looseSegment) continue
    if (isRestrictiveDependencyNoteSegment(looseSegment)) {
      if (
        hasProjectAndDependencyRestrictiveState(looseSegment) ||
        hasRestrictiveProjectStateAfterDependencyNote(looseSegment)
      ) {
        return true
      }
      foundDependencyNote = true
      continue
    }
    if (isDeclaredSourceDistributionSummary(bodySegment, declaredIds)) continue
    if (
      foundDependencyNote &&
      (hasRestrictiveLicenseLabelLine(looseSegment) ||
        hasProjectRestrictiveBodySegment(bodySegment, true))
    ) {
      return true
    }
  }
  return false
}

function isRestrictiveDependencyNoteSegment(loose: string): boolean {
  return (
    /\bdependenc(?:y|ies)(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,4} (?:is|are|was|were|has been|have been|remains|remain) (?:proprietary|closed source|confidential|private|all rights reserved)\b/.test(
      loose,
    ) ||
    /\b(?:has|have|uses|use|includes|include|bundles|bundle|vendors|vendor|contains|contain|ships with|ship with|depends on|depend on|depends upon|depend upon|requires|require)(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,6} (?:proprietary|closed source|confidential|private|all rights reserved)(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,4} dependenc(?:y|ies)\b/.test(
      loose,
    ) ||
    /\bdependenc(?:y|ies)(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,4} (?:may|might|can|could) (?:be |include |have |use )?(?:proprietary|closed source|confidential|private|all rights reserved)\b/.test(
      loose,
    ) ||
    /\bdependenc(?:y|ies)(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,4} (?:use|uses|are under|are covered by|have|include)(?: (?!and\b|or\b|but\b)[a-z0-9<>]+){0,4} (?:proprietary|closed source|confidential|private) licen[cs]es?\b/.test(
      loose,
    )
  )
}

function hasProjectAndDependencyRestrictiveState(loose: string): boolean {
  return /\b(?:(?:this|the|our) (?:project|codebase|software|package|repository|repo|library|program|application)|(?:these|those) files) (?:and|or) (?:(?:its|their|the|our) )?dependenc(?:y|ies) (?:is|are|was|were|has been|have been|is still|are still|remains|remain) (?:proprietary|closed source|confidential|private|all rights reserved)\b/.test(
    loose,
  )
}

function hasRestrictiveProjectStateAfterDependencyNote(loose: string): boolean {
  return (
    /\b(?:and|but|however|though|although) (?:(?:it|they|this|that|these|those|(?:this|the|our) (?:project|codebase|software|package|repository|repo|library|program|application)|(?:these|those) files) )?(?:is|are|was|were|has been|have been|is still|are still|remains|remain) (?:proprietary|closed source|confidential|private|all rights reserved)\b/.test(
      loose,
    ) ||
    /\b(?:(?:this|the|our) (?:project|codebase|software|package|repository|repo|library|program|application)|(?:these|those) files)\b.{0,160}\b(?:it|they|this|that|these|those) (?:is|are|was|were|has been|have been|is still|are still|remains|remain) (?:proprietary|closed source|confidential|private|all rights reserved)\b/.test(
      loose,
    ) ||
    dependencyNoteNegatedLicensePattern.test(loose) ||
    dependencyNoteNotOpenSourcePattern.test(loose) ||
    dependencyNoteConjunctionNegatedLicensePattern.test(loose) ||
    dependencyNoteConjunctionNotOpenSourcePattern.test(loose) ||
    dependencyNoteConjunctionNoLicensePattern.test(loose) ||
    dependencyNoteConjunctionNoGrantPattern.test(loose)
  )
}

function hasGenericRestrictiveBodySubject(loose: string): boolean {
  return /\b(?:(?:this|the|our) (?:asset|assets|component|components|extension|extensions|font|fonts|helper|helpers|library|libraries|module|modules|package|packages|parser|parsers|plugin|plugins|software|tool|tools)|(?:asset|component|extension|font|helper|library|module|package|parser|plugin|software|tool)) (?:is|are|was|were|has been|have been|remains|remain) (?:(?:for |only for )?(?:commercial|noncommercial|non commercial|internal|private|evaluation|academic|educational|nonprofit|non profit|personal|research|test|testing|trial|demo) (?:use|usage|distribution|redistribution)(?: only)?|(?:restricted|limited) (?:to|for|by)|proprietary|closed source|confidential|nondisclosure|non disclosure)\b/.test(
    loose,
  )
}

function hasExplicitThirdPartyBodyContextSegment(segment: string): boolean {
  const loose = normalizeHeaderLoose(segment)
  if (!explicitThirdPartyBodyContextPattern.test(loose)) return false
  return !hasOnlyNegatedThirdPartyBodyContext(loose)
}

function hasThirdPartyLicenseBodySegment(
  segment: string,
  aliasesByFirstWord: Map<string, HeaderAlias[]>,
): boolean {
  const segmentLoose = normalizeHeaderLoose(segment)
  const segmentWords = aliasWords(segment)
  if (!hasLicenseAliasInWords(segmentWords, aliasesByFirstWord)) {
    return false
  }
  if (
    hasThirdPartyBareLicenseSubjectContext(segmentLoose) ||
    hasProjectUsedPackageLicenseBodySegment(segmentWords, aliasesByFirstWord)
  )
    return true
  if (
    !/\b(?:third party|bundled|vendored|external|included|embedded|dependency|dependencies)\b/.test(
      segmentLoose,
    )
  ) {
    return false
  }

  const headerPattern = resetLicenseHeaderPattern(
    thirdPartyLicenseBodySegmentPattern,
  )
  let headerMatch: RegExpExecArray | null
  while ((headerMatch = headerPattern.exec(segmentLoose))) {
    if (headerMatch.index === undefined) continue
    const prefix = segmentLoose.slice(0, headerMatch.index).trim()
    if (isThirdPartyOwnedHeaderContext(prefix)) return true
    if (hasProjectHeaderContext(prefix)) return false
  }

  if (hasProjectHeaderContext(segmentLoose)) return false
  if (isThirdPartyOwnedHeaderContext(segmentLoose)) return true
  return true
}

function hasDirectProjectBareLicensePrefix(prefix: string): boolean {
  return /\b(?:(?:this|the) (?:project|package|software|code|source|library)|our (?:project|package|software|code|source|library)|(?:main|primary) (?:code|source|package|software|library)) (?:uses|use|is under|are under)$/.test(
    prefix,
  )
}

function hasCleanBareLicenseSegment(
  segment: string,
  aliasesByFirstWord: Map<string, HeaderAlias[]>,
  licenseAliasWords: string[][],
): boolean {
  const words = aliasWords(segment)
  for (let startIndex = 0; startIndex < words.length; startIndex += 1) {
    const aliases = aliasesByFirstWord.get(words[startIndex])
    if (!aliases) continue

    const prefix = words
      .slice(Math.max(0, startIndex - bareLicensePrefixWindowWords), startIndex)
      .join(' ')
    const directProjectContext = hasDirectProjectBareLicensePrefix(prefix)
    if (!hasBareLicenseProjectContext(prefix) && !directProjectContext) {
      continue
    }

    const inputWords = words.slice(startIndex)
    for (const alias of aliases) {
      if (
        matchesHeaderAlias(
          inputWords,
          alias.words,
          licenseAliasWords,
          alias.sameLicenseWords,
        ) &&
        (directProjectContext ||
          !hasBareLicenseThirdPartyTail(inputWords, alias.words.length)) &&
        !hasBareAliasTechnicalSubjectTail(inputWords, alias.words.length)
      ) {
        return true
      }
    }
  }
  return false
}

function hasCleanNamedLicenseSegment(
  segment: string,
  aliases: HeaderAlias[],
  aliasesByFirstWord: Map<string, HeaderAlias[]>,
  licenseAliasWords: string[][],
): boolean {
  const headerWords = wordsAfterLicenseHeader(segment, licenseAliasWords)
  if (!headerWords) {
    return hasCleanBareLicenseSegment(
      segment,
      aliasesByFirstWord,
      licenseAliasWords,
    )
  }

  const segmentLoose = normalizeHeaderLoose(segment)
  if (
    hasThirdPartyHeaderContext(segmentLoose) ||
    isThirdPartyOwnedHeaderContext(segmentLoose)
  ) {
    return false
  }

  return aliases.some((alias) =>
    matchesHeaderAlias(
      headerWords,
      alias.words,
      licenseAliasWords,
      alias.sameLicenseWords,
    ),
  )
}

function isTransparentLicenseDocumentSegment(segment: string): boolean {
  const words = aliasWords(segment)
  if (words.length === 0) return false
  if (words[0] === 'see') {
    return isBenignLicenseDocumentBoundary(words, 1)
  }
  return isBenignLicenseDocumentBoundary(words, 0)
}

function isTransparentLicenseBodySegment(segment: string): boolean {
  const words = aliasWords(segment)
  return (
    isTransparentLicenseDocumentSegment(segment) ||
    (words[0] === 'copyright' &&
      words[1] === '<year>' &&
      !words.includes('reserved') &&
      !hasRestrictiveLicenseTail(words, 0))
  )
}

function restrictiveContinuationStart(words: string[]): number | undefined {
  let index = 0
  while (['but', 'however', 'though', 'although'].includes(words[index])) {
    index += 1
  }
  return index < words.length ? index : undefined
}

function selfReferenceContinuationStateIndex(
  words: string[],
  index: number,
): number | undefined {
  let nounIndex = index
  if (['this', 'that', 'the', 'our'].includes(words[index])) {
    nounIndex = index + 1
  }

  let stateStart: number | undefined
  if (
    words[nounIndex] === 'source' &&
    ['code', 'file', 'files'].includes(words[nounIndex + 1])
  ) {
    stateStart = nounIndex + 2
  } else if (
    [
      'project',
      'package',
      'software',
      'code',
      'source',
      'library',
      'component',
      'module',
      'plugin',
      'extension',
      'parser',
      'helper',
    ].includes(words[nounIndex])
  ) {
    stateStart = nounIndex + 1
  } else if (
    ['main', 'primary'].includes(words[nounIndex]) &&
    [
      'project',
      'package',
      'software',
      'code',
      'source',
      'library',
      'component',
      'module',
      'plugin',
      'extension',
      'parser',
      'helper',
    ].includes(words[nounIndex + 1])
  ) {
    stateStart = nounIndex + 2
  }

  if (stateStart === undefined) return undefined
  if (
    ['has', 'have', 'had'].includes(words[stateStart]) &&
    words[stateStart + 1] === 'been'
  ) {
    return stateStart + 2
  }
  if (['is', 'are', 'was', 'were', 'has', 'have'].includes(words[stateStart])) {
    return stateStart + 1
  }
  return stateStart
}

function projectScopedUseRestrictionSubject(
  words: string[],
  index: number,
):
  | { stateStart: number; useIndex: number; hasUsageSubject: boolean }
  | undefined {
  const subjectIndex = words[index] === 'the' ? index + 1 : index
  const hasUsageSubject = [
    'use',
    'usage',
    'distribution',
    'redistribution',
  ].includes(words[subjectIndex])
  const useIndex = hasUsageSubject
    ? subjectIndex
    : words[index] === 'non' &&
        ['commercial', 'profit'].includes(words[index + 1])
      ? index + 2
      : index + 1
  if (
    (!hasUsageSubject &&
      ![
        'commercial',
        'noncommercial',
        'non',
        'internal',
        'private',
        'demo',
        'documentation',
        'evaluation',
        'academic',
        'educational',
        'nonprofit',
        'personal',
        'research',
        'test',
        'testing',
        'trial',
      ].includes(words[index])) ||
    !['use', 'usage', 'distribution', 'redistribution'].includes(
      words[useIndex],
    ) ||
    words[useIndex + 1] !== 'of'
  ) {
    return undefined
  }

  let nounIndex = useIndex + 2
  if (['this', 'that', 'the', 'our'].includes(words[nounIndex])) {
    nounIndex += 1
  }

  let stateStart: number | undefined
  if (
    words[nounIndex] === 'source' &&
    ['code', 'file', 'files'].includes(words[nounIndex + 1])
  ) {
    stateStart = nounIndex + 2
  } else if (
    ['project', 'package', 'software', 'code', 'source', 'library'].includes(
      words[nounIndex],
    )
  ) {
    stateStart = nounIndex + 1
  } else if (
    ['main', 'primary'].includes(words[nounIndex]) &&
    ['project', 'package', 'software', 'code', 'source', 'library'].includes(
      words[nounIndex + 1],
    )
  ) {
    stateStart = nounIndex + 2
  }

  if (stateStart === undefined) return undefined
  return { stateStart, useIndex, hasUsageSubject }
}

function projectScopedUseRestrictionStateIndex(
  words: string[],
  index: number,
  requireStrongBareSubject = false,
): number | undefined {
  const subject = projectScopedUseRestrictionSubject(words, index)
  if (!subject) return undefined
  const { stateStart, useIndex, hasUsageSubject } = subject
  if (hasUsageSubject) {
    if (
      requireStrongBareSubject &&
      !strongProjectSubjectPattern.test(
        words.slice(useIndex + 2, stateStart).join(' '),
      )
    )
      return undefined
    const ownClause = licenseWordsBeforeIndependentClause(
      words.slice(index, index + negatedHeaderPrefixWordLimit),
    ).join(' ')
    if (historicalPassiveRestrictionContextPattern.test(ownClause))
      return undefined
  }
  return useRestrictionStateIndex(words, stateStart)
}

function useRestrictionStateIndex(words: string[], stateStart: number): number {
  if (
    ['has', 'have', 'had'].includes(words[stateStart]) &&
    words[stateStart + 1] === 'been'
  ) {
    return stateStart + 2
  }
  if (
    ['is', 'are', 'was', 'were', 'has', 'have', 'had'].includes(
      words[stateStart],
    )
  ) {
    return stateStart + 1
  }
  return stateStart
}

interface UseRestrictionClauseSyntax {
  subjectStart: number
  current: boolean
  strongSubject: boolean
  assertedUseOwnership: boolean
  qualified: boolean
  qualificationPending?: boolean
  closedClaim: boolean
  closedClaimAtEnd: boolean
}

function useRestrictionClauseSyntax(
  loose: string,
  allowIncompleteBoundary = false,
): UseRestrictionClauseSyntax | undefined {
  const bounded = loose.slice(0, headerContextCharacterLimit)
  const startsClaim =
    licenseDeclarationClaimPrefixPattern.exec(bounded)?.index === 0
  // Unrelated prose cannot become a restriction merely by exceeding a window.
  if (
    startsClaim &&
    (loose.length > headerContextCharacterLimit ||
      bounded.split(' ', negatedHeaderPrefixWordLimit + 1).length >
        negatedHeaderPrefixWordLimit) &&
    !useClaimRestrictionEvidencePattern.test(loose) &&
    !hasPermissionRestrictionClauseCue(loose)
  ) {
    const claimWords = loose.split(' ')
    if (
      !claimWords.some((word, index) => {
        // Only non-claim leads may enter the existing continuation grammar.
        const continuation =
          [
            'for',
            'only',
            'not',
            'except',
            'excepting',
            'excluding',
            'unless',
            'provided',
          ].includes(word) ||
          (noPrefixedRestrictionScopeWords.has(word) &&
            ['use', 'usage', 'distribution', 'redistribution'].includes(
              claimWords[index + 1],
            )) ||
          (word === 'non' &&
            ['commercial', 'profit'].includes(claimWords[index + 1]))
        return (
          hasSourceDisclosureRequirementAt(claimWords, index) ||
          hasNoPrefixedRestrictionTail(claimWords, index) ||
          (continuation &&
            isRestrictiveContinuationAt(claimWords.slice(index, index + 16), 0))
        )
      })
    )
      return undefined
  }
  // A raw cue can require review, but cannot supply syntax beyond the window.
  if (
    loose.length > headerContextCharacterLimit &&
    startsClaim &&
    useRestrictionSubjectCuePattern.test(loose) &&
    !isNegatedModalRightsClaim(loose)
  )
    throw new ClauseAnalysisLimitError()
  if (
    !/\b(?:restricted|limited|unrestricted)\b/.test(bounded) &&
    !(startsClaim && useRestrictionSubjectCuePattern.test(bounded))
  )
    return undefined
  const window = bounded
    .replace(/\b(is|are|was|were|has|have|had)n t\b/g, '$1 not')
    .split(' ', negatedHeaderPrefixWordLimit + 1)
  const complete =
    bounded.length === loose.length &&
    window.length <= negatedHeaderPrefixWordLimit
  const words = window.slice(0, negatedHeaderPrefixWordLimit)
  const isUseSubject = (index: number): boolean =>
    ['use', 'usage', 'distribution', 'redistribution'].includes(
      words[words[index] === 'the' ? index + 1 : index],
    )
  let subjectStart = 0
  let qualified = false
  let prefix = ''
  if (!isUseSubject(0)) {
    subjectStart = words.findIndex((_, index) => isUseSubject(index))
    if (subjectStart < 0) {
      if (
        !complete &&
        startsClaim &&
        useRestrictionSubjectCuePattern.test(bounded)
      )
        throw new ClauseAnalysisLimitError()
      return undefined
    }
    prefix = words.slice(0, subjectStart).join(' ')
    qualified =
      hasUnassertedLicenseStatementContext(prefix) ||
      licenseDeclarationClaimPrefixPattern.test(prefix)
    if (
      (!qualified &&
        !hasHistoricalLicenseLabelContext(prefix) &&
        !historicalPassiveRestrictionContextPattern.test(prefix)) ||
      (hasThirdPartyBodyContextSegment(prefix) &&
        licenseDeclarationClaimPrefixPattern.exec(prefix)?.index !== 0)
    )
      return undefined
  }
  const claim = licenseDeclarationClaimPrefixPattern.exec(prefix)
  const suffix = words.slice(subjectStart).join(' ')
  const conclusion =
    claim?.index === 0
      ? /\bis ((?:(?:not|never) )?(?:true|false|incorrect))\b/.exec(suffix)
      : null
  const closedClaim =
    conclusion !== null &&
    !licenseDeclarationClaimPrefixPattern.test(
      prefix.slice(claim![0].length) + ' ' + suffix.slice(0, conclusion.index),
    ) &&
    !/\b(?:if|unless|whether|suppose|assuming)\b/.test(
      suffix.slice(0, conclusion.index),
    ) &&
    /^(?: (?:and|but|however|yet)\b|$)/.test(
      suffix.slice(conclusion.index + conclusion[0].length),
    ) &&
    !immediateRestrictionConditionPattern.test(
      suffix
        .slice(conclusion.index + conclusion[0].length)
        .trim()
        .replace(/^(?:and|but|however|yet) /, ''),
    ) &&
    (complete ||
      !/^(?:and|but|however|yet)(?: (?:only|even))?$/.test(
        suffix.slice(conclusion.index + conclusion[0].length).trim(),
      )) &&
    (complete || conclusion.index + conclusion[0].length < suffix.length)
  if (claim?.index === 0 && !complete && !closedClaim)
    throw new ClauseAnalysisLimitError()
  const closedClaimAtEnd =
    closedClaim &&
    complete &&
    conclusion !== null &&
    conclusion.index + conclusion[0].length === suffix.length
  const affirmedClaim =
    closedClaim &&
    conclusion !== null &&
    [
      'true',
      'not false',
      'not incorrect',
      'never false',
      'never incorrect',
    ].includes(conclusion[1])
  if (hasThirdPartyBodyContextSegment(prefix) && !affirmedClaim)
    return undefined
  if (closedClaim) qualified = false
  // Evaluate only the bounded content affirmed by this claim's own conclusion.
  if (affirmedClaim) {
    const content =
      words.slice(claim![0].split(' ').length, subjectStart).join(' ') +
      ' ' +
      suffix.slice(0, conclusion!.index)
    let current = false
    let strongSubject = false
    let assertedUseOwnership = false
    for (const part of licenseRestrictionClauseParts(content.trim())) {
      let remaining = normalizeHeaderLoose(part).split(
        ' ',
        negatedHeaderPrefixWordLimit,
      )
      while (remaining.length > 0) {
        const clauseWords = licenseWordsBeforeIndependentClause(remaining)
        const ownStatement = clauseWords.join(' ')
        const use = useRestrictionClauseSyntax(ownStatement)
        const unasserted =
          hasUnassertedLicenseStatementContext(
            ownStatement.replace(/\b(?:but|however|yet)\b/g, ' '),
          ) || licenseDeclarationClaimPrefixPattern.test(ownStatement)
        const strongRestriction =
          !unasserted &&
          (use
            ? use.current && use.strongSubject
            : !historicalPassiveRestrictionContextPattern.test(ownStatement) &&
              !hasHistoricalLicenseLabelContext(ownStatement) &&
              hasExplicitProjectRestrictiveCarryBoundary(ownStatement))
        current ||= !unasserted && (use?.current ?? strongRestriction)
        strongSubject ||= strongRestriction
        assertedUseOwnership ||=
          !unasserted && Boolean(use?.assertedUseOwnership)
        if (unasserted || clauseWords.length === remaining.length) break
        remaining = remaining.slice(clauseWords.length + 1)
      }
    }
    return {
      subjectStart,
      qualified,
      closedClaim,
      closedClaimAtEnd,
      current,
      strongSubject,
      assertedUseOwnership,
    }
  }
  const useIndex =
    words[subjectStart] === 'the' ? subjectStart + 1 : subjectStart
  let subject =
    words[useIndex + 1] === 'of'
      ? projectScopedUseRestrictionSubject(words, subjectStart)
      : { stateStart: useIndex + 1 }
  const projectStateIndex = subject
    ? useRestrictionStateIndex(words, subject.stateStart)
    : undefined
  const thirdPartySubject =
    projectStateIndex === undefined ||
    !['not', 'never', 'restricted', 'limited', 'unrestricted'].includes(
      words[projectStateIndex],
    )
  if (thirdPartySubject) subject = undefined
  if (thirdPartySubject && words[useIndex + 1] === 'of') {
    for (let length = 1; length <= 8; length += 1) {
      const stateStart = useIndex + 2 + length
      const object = words.slice(useIndex + 2, stateStart).join(' ')
      if (
        hasThirdPartyBodyContextSegment(object) &&
        (completeThirdPartyTailObjectPattern.test(object) ||
          completeOwnedThirdPartyTailObjectPattern.test(object)) &&
        ['is', 'are', 'was', 'were', 'has', 'have', 'had'].includes(
          words[stateStart],
        )
      ) {
        subject = { stateStart }
        break
      }
    }
  }
  if (!subject) return undefined
  let stateIndex = useRestrictionStateIndex(words, subject.stateStart)
  const negated = ['not', 'never'].includes(words[stateIndex])
  if (negated) {
    stateIndex += 1
    if (
      ['has', 'have', 'had'].includes(words[subject.stateStart]) &&
      words[stateIndex] === 'been'
    )
      stateIndex += 1
  }
  const unrestricted = words[stateIndex] === 'unrestricted'
  if (
    !unrestricted &&
    (!['restricted', 'limited'].includes(words[stateIndex]) ||
      !['to', 'for', 'by'].includes(words[stateIndex + 1]) ||
      !words[stateIndex + 2])
  )
    return undefined
  const ownWords = licenseWordsBeforeIndependentClause(
    words.slice(subjectStart),
  )
  const ownClause = ownWords.join(' ')
  const afterOwnClause = words
    .slice(subjectStart + ownWords.length + 1)
    .join(' ')
  qualified ||=
    hasUnassertedLicenseStatementContext(
      ownClause.replace(/\b(?:but|however|yet)\b/g, ' '),
    ) ||
    (immediateRestrictionConditionPattern.test(afterOwnClause) &&
      !/^if\b/.test(afterOwnClause))
  const historicalContext =
    hasHistoricalLicenseLabelContext(prefix) ||
    hasHistoricalLicenseLabelContext(ownClause) ||
    historicalPassiveRestrictionContextPattern.test(prefix) ||
    historicalPassiveRestrictionContextPattern.test(ownClause) ||
    /\b(?:in the past|until now|until recently)\b/.test(ownClause)
  const restrictiveState = isRestrictiveStateAt(words, stateIndex)
  const strongSubject =
    !qualified &&
    !historicalContext &&
    // Preserve bare-past restrictions, but never infer past benign ownership.
    (!['was', 'were', 'had'].includes(words[subject.stateStart]) ||
      restrictiveState) &&
    !closedClaim &&
    !thirdPartySubject &&
    words[useIndex + 1] === 'of' &&
    strongProjectSubjectPattern.test(
      words.slice(useIndex + 2, subject.stateStart).join(' '),
    )
  const current =
    !qualified &&
    !thirdPartySubject &&
    !unrestricted &&
    !negated &&
    subjectStart === 0 &&
    !['was', 'were', 'had'].includes(words[subject.stateStart]) &&
    !historicalContext &&
    restrictiveState
  if (!complete && (current || strongSubject)) {
    // A proved independent next clause closes this clause's qualification.
    const parts = licenseRestrictionClauseParts(
      words.slice(subjectStart).join(' '),
    )
    const following = parts[2]?.trim()
    const nextUse = following
      ? useRestrictionClauseSyntax(following)
      : undefined
    const independent =
      following &&
      ((nextUse &&
        (nextUse.subjectStart === 0 ||
          nextUse.closedClaimAtEnd ||
          (!nextUse.closedClaim && !nextUse.qualified))) ||
        (!immediateRestrictionConditionPattern.test(following) &&
          hasCompleteRestrictionMainPredicate(following)))
    if (!independent) {
      if (!allowIncompleteBoundary) throw new ClauseAnalysisLimitError()
      // A recognized subject can delimit a clause, but cannot certify its scope.
      return {
        subjectStart,
        qualified: true,
        qualificationPending: true,
        closedClaim,
        closedClaimAtEnd,
        current: false,
        strongSubject: false,
        assertedUseOwnership: false,
      }
    }
  }
  return {
    subjectStart,
    qualified,
    closedClaim,
    closedClaimAtEnd,
    strongSubject,
    assertedUseOwnership:
      strongSubject &&
      subjectStart === 0 &&
      !['was', 'were', 'had'].includes(words[subject.stateStart]),
    current,
  }
}

function hasAssertedUseOwnershipBoundary(
  useClause: UseRestrictionClauseSyntax | undefined,
): boolean {
  return Boolean(
    useClause?.closedClaimAtEnd &&
    useClause.assertedUseOwnership &&
    !(useClause.current && useClause.strongSubject),
  )
}

function hasBareProjectUseRestriction(words: string[]): boolean {
  const subjectIndex = words[0] === 'the' ? 1 : 0
  if (
    !['use', 'usage', 'distribution', 'redistribution'].includes(
      words[subjectIndex],
    )
  ) {
    const prefix = words.slice(0, 5).join(' ')
    if (licenseDeclarationClaimPrefixPattern.exec(prefix)?.index !== 0)
      return false
    return useRestrictionClauseSyntax(words.join(' '))?.current === true
  }
  const stateIndex = projectScopedUseRestrictionStateIndex(words, 0)
  return stateIndex !== undefined && isRestrictiveStateAt(words, stateIndex)
}

function isRestrictiveStateAt(words: string[], index: number): boolean {
  return (
    !isBenignLegalLimitationTail(words, index) &&
    ['restricted', 'limited'].includes(words[index]) &&
    ['to', 'for', 'by'].includes(words[index + 1]) &&
    !hasDirectRestrictiveNegator(words.slice(Math.max(0, index - 4), index))
  )
}

function isRestrictiveContinuationAt(words: string[], index: number): boolean {
  const lead = words[index]
  if (hasPermissionRequiredRestrictionAt(words, index)) return true
  if (hasSourceDisclosureRequirementAt(words, index)) return true
  const selfReferenceStateIndex = selfReferenceContinuationStateIndex(
    words,
    index,
  )
  if (selfReferenceStateIndex !== undefined) {
    return isRestrictiveStateAt(words, selfReferenceStateIndex)
  }
  if (['except', 'excepting', 'excluding', 'unless'].includes(lead)) {
    return !isBenignComplianceTail(words, index)
  }
  if (['it', 'they', 'this', 'that', 'these', 'those'].includes(lead)) {
    const stateIndex =
      ['has', 'have', 'had'].includes(words[index + 1]) &&
      words[index + 2] === 'been'
        ? index + 3
        : ['is', 'are', 'was', 'were', 'has', 'have'].includes(words[index + 1])
          ? index + 2
          : index + 1
    return isRestrictiveStateAt(words, stateIndex)
  }
  if (['limited', 'restricted'].includes(lead)) {
    return isRestrictiveStateAt(words, index)
  }
  if (lead === 'provided' && words[index + 1] === 'that') {
    return !isBenignProvidedThatTail(words, index)
  }
  if (lead === 'not') return ['for', 'to'].includes(words[index + 1])
  if (lead === 'only') return ['for', 'to'].includes(words[index + 1])
  if (hasNoPrefixedRestrictionTail(words, index)) return true
  if (lead === 'for') {
    const tail = words.slice(index, index + 8)
    return (
      (!isBenignForScopeUseCaseTail(tail) &&
        [
          'academic',
          'demo',
          'documentation',
          'educational',
          'evaluation',
          'internal',
          'private',
          'nonprofit',
          'personal',
          'research',
          'test',
          'testing',
          'trial',
        ].includes(words[index + 1]) &&
        (words[index + 2] === 'only' ||
          ['use', 'usage'].includes(words[index + 2]))) ||
      hasRestrictiveScopeLicenseOnlyTail(words, index + 1) ||
      hasCommercialOnlyScopeTail(tail) ||
      words[index + 1] === 'noncommercial' ||
      (words[index + 1] === 'non' &&
        ['commercial', 'profit'].includes(words[index + 2]))
    )
  }
  if (hasRestrictiveScopeLicenseOnlyTail(words, index)) return true
  if (
    [
      'commercial',
      'noncommercial',
      'internal',
      'private',
      'demo',
      'documentation',
      'evaluation',
      'academic',
      'educational',
      'nonprofit',
      'personal',
      'research',
      'test',
      'testing',
      'trial',
    ].includes(lead) &&
    ['use', 'usage', 'distribution', 'redistribution'].includes(
      words[index + 1],
    )
  ) {
    if (words[index + 2] === 'only') return true

    const projectScopedStateIndex = projectScopedUseRestrictionStateIndex(
      words,
      index,
    )
    const stateIndex =
      projectScopedStateIndex ??
      (['has', 'have', 'had'].includes(words[index + 2]) &&
      words[index + 3] === 'been'
        ? index + 4
        : ['is', 'are', 'was', 'were', 'has', 'have'].includes(words[index + 2])
          ? index + 3
          : index + 2)
    return isRestrictiveStateAt(words, stateIndex)
  }
  if (
    ([
      'academic',
      'demo',
      'educational',
      'evaluation',
      'internal',
      'private',
      'nonprofit',
      'personal',
      'research',
      'test',
      'testing',
      'trial',
    ].includes(lead) &&
      ['use', 'usage'].includes(words[index + 1]) &&
      !['case', 'cases'].includes(words[index + 2])) ||
    lead === 'noncommercial' ||
    (lead === 'non' && ['commercial', 'profit'].includes(words[index + 1]))
  ) {
    return hasRestrictiveLicenseTail(words, index)
  }
  const usageSubjectIndex = ['the', 'this', 'that'].includes(lead)
    ? index + 1
    : index
  if (
    ['use', 'usage', 'distribution', 'redistribution'].includes(
      words[usageSubjectIndex],
    )
  ) {
    const stateIndex =
      projectScopedUseRestrictionStateIndex(words, usageSubjectIndex) ??
      (['has', 'have', 'had'].includes(words[usageSubjectIndex + 1]) &&
      words[usageSubjectIndex + 2] === 'been'
        ? usageSubjectIndex + 3
        : ['is', 'are', 'was', 'were', 'has', 'have'].includes(
              words[usageSubjectIndex + 1],
            )
          ? usageSubjectIndex + 2
          : usageSubjectIndex + 1)
    return isRestrictiveStateAt(words, stateIndex)
  }
  if (lead !== 'use') return false
  if (['restricted', 'limited'].includes(words[index + 1])) {
    return ['to', 'for', 'by'].includes(words[index + 2])
  }
  return (
    (['has', 'have', 'had'].includes(words[index + 1]) &&
      words[index + 2] === 'been' &&
      ['restricted', 'limited'].includes(words[index + 3]) &&
      ['to', 'for', 'by'].includes(words[index + 4])) ||
    (['is', 'are', 'was', 'were'].includes(words[index + 1]) &&
      ['restricted', 'limited'].includes(words[index + 2]) &&
      ['to', 'for', 'by'].includes(words[index + 3]))
  )
}

function hasCarriedThirdPartyRestrictiveContinuationSegment(
  segment: string,
  previousSegment: string | undefined,
): boolean {
  const words = aliasWords(segment)
  const loose = words.join(' ')
  const rightsProjectScope = rightsDenialProjectScope(loose)
  if (rightsProjectScope !== undefined) return !rightsProjectScope
  const useClause = useRestrictionClauseSyntax(loose)
  if (useClause) return !useClause.strongSubject
  if (
    !strongProjectSubjectPattern.test(loose) &&
    (hasDeniedPositiveRightsClause(loose) ||
      isRestrictivePermissionDenialAt(words, 1, segment))
  )
    return true
  const start = restrictiveContinuationStart(words)
  if (start === undefined) return false

  const nounIndex = ['that', 'the', 'this'].includes(words[start])
    ? start + 1
    : start
  if (
    !canCarryThirdPartyRestrictionSubjectNoun(words, nounIndex, previousSegment)
  ) {
    return false
  }
  return (
    isRestrictiveContinuationAt(words, start) ||
    thirdPartyRestrictiveStateSegmentPattern.test(normalizeHeaderLoose(segment))
  )
}

function hasRestrictiveContinuationSegment(segment: string): boolean {
  const words = aliasWords(segment)
  const start = restrictiveContinuationStart(words)
  return start !== undefined && isRestrictiveContinuationAt(words, start)
}

function hasRestrictiveContinuationTail(
  inputWords: string[],
  index: number,
): boolean {
  const tailEnd = Math.min(
    inputWords.length,
    index + restrictiveTailWindowWords,
  )
  for (let tailIndex = index; tailIndex < tailEnd; tailIndex += 1) {
    if (hasRestrictionSubjectBoundary(inputWords, tailIndex)) {
      return hasExplicitProjectRestrictiveTail(
        inputWords,
        tailIndex + 1,
        tailEnd,
      )
    }
    if (isBenignLicenseOnlyReferenceTail(inputWords, index, tailIndex)) {
      continue
    }
    if (isRestrictiveContinuationAt(inputWords, tailIndex)) return true
  }
  return false
}

function permissionRequiredPurposeEnd(words: string[], index: number): number {
  if (
    words[index] === 'non' &&
    ['commercial', 'profit'].includes(words[index + 1])
  )
    return index + 2
  return noPrefixedRestrictionScopeWords.has(words[index]) ? index + 1 : index
}

function permissionRequiredSubjectEnd(
  words: string[],
  index: number,
  allowAll = false,
): number | undefined {
  let subjectIndex =
    (allowAll && words[index] === 'all') ||
    restrictiveTailSubjectDeterminers.has(words[index])
      ? index + 1
      : index
  subjectIndex = permissionRequiredPurposeEnd(words, subjectIndex)
  let subjectEnd =
    words[subjectIndex] === 'derivative' &&
    noPrefixedDerivativeWorkWords.has(words[subjectIndex + 1])
      ? subjectIndex + 2
      : permissionRequiredRightWords.has(words[subjectIndex])
        ? subjectIndex + 1
        : undefined
  if (subjectEnd === undefined) return undefined
  if (words[subjectEnd] === 'for') {
    const purposeEnd = permissionRequiredPurposeEnd(words, subjectEnd + 1)
    if (
      purposeEnd > subjectEnd + 1 &&
      ['use', 'usage', 'purpose', 'purposes'].includes(words[purposeEnd])
    )
      subjectEnd = purposeEnd + 1
  }
  return subjectEnd
}

function additionalLicenseRequirementObjectEnd(
  words: string[],
  index: number,
): number | undefined {
  let objectIndex = ['a', 'an', 'the', 'any'].includes(words[index])
    ? index + 1
    : index
  const modifierStart = objectIndex
  while (additionalLicenseRequirementModifiers.has(words[objectIndex])) {
    objectIndex += 1
  }
  if (
    objectIndex === modifierStart ||
    !/^(?:licen[cs]es?|agreements?)$/.test(words[objectIndex] || '') ||
    isPermissionNoticeReferenceAt(words, objectIndex)
  )
    return undefined
  return objectIndex + 1
}

function hasAdditionalLicenseRequirementPurposeAt(
  words: string[],
  index: number,
): boolean {
  if (index === words.length) return true
  if (words[index] === 'for') {
    const subjectIndex = words[index + 1] === 'your' ? index + 2 : index + 1
    return permissionRequiredSubjectEnd(words, subjectIndex) !== undefined
  }
  return (
    words[index] === 'to' &&
    (words[index + 1] === 'use' ||
      modalRestrictionActionWords.has(words[index + 1]))
  )
}

const projectAdditionalLicenseRequirementPattern = new RegExp(
  `\\b${strongProjectSubjectExpression} (?:requires|require|needs|need)(?= |$)`,
)
const projectLicenseRequirementVerbs = new Set([
  'requires',
  'require',
  'needs',
  'need',
])

const projectAdditionalLicensePurposeObjectPattern = new RegExp(
  `^${projectOwnedLicenseLabelSubjectPattern}(?= |$)`,
)

function additionalLicenseSupportObjectEnd(
  words: string[],
  index: number,
): number | undefined {
  let objectIndex = matchesWordsAt(words, index, ['to', 'use'])
    ? index + 2
    : index
  objectIndex = permissionRequiredSubjectEnd(words, objectIndex) ?? objectIndex
  if (words[objectIndex] === 'of') objectIndex += 1
  if (['a', 'an', 'the', 'our', 'your'].includes(words[objectIndex]))
    objectIndex += 1
  if (
    ['priority', 'technical', 'commercial', 'customer'].includes(
      words[objectIndex],
    )
  )
    objectIndex += 1
  objectIndex = permissionRequiredSubjectEnd(words, objectIndex) ?? objectIndex
  if (words[objectIndex] !== 'support') return undefined
  objectIndex += 1
  if (['service', 'services'].includes(words[objectIndex])) objectIndex += 1
  if (words[objectIndex] === 'only') objectIndex += 1
  return objectIndex
}

function additionalLicenseSupportPurposeEnd(
  words: string[],
  index: number,
): number | undefined {
  const subjectIndex = words[index + 1] === 'your' ? index + 2 : index + 1
  let objectIndex =
    words[index] === 'for'
      ? (permissionRequiredSubjectEnd(words, subjectIndex) ?? subjectIndex)
      : words[index] === 'to' && words[index + 1] === 'use'
        ? index + 2
        : undefined
  if (objectIndex === undefined) return undefined
  if (words[objectIndex] === 'of') objectIndex += 1
  return additionalLicenseSupportObjectEnd(words, objectIndex)
}

function hasProjectRightAfterSupportAt(
  words: string[],
  index: number,
): boolean {
  const rightIndex = words[index] === 'to' ? index + 1 : index
  let rightEnd =
    permissionRequiredSubjectEnd(words, rightIndex) ??
    (modalRestrictionActionWords.has(words[rightIndex])
      ? rightIndex + 1
      : undefined)
  if (rightEnd === undefined) return false
  if (words[rightEnd] === 'only') rightEnd += 1
  if (
    rightEnd === words.length ||
    ['and', 'or', 'for', 'from', 'during', 'with', 'by', 'on', 'at'].includes(
      words[rightEnd],
    )
  )
    return true
  const objectIndex = words[rightEnd] === 'of' ? rightEnd + 1 : rightEnd
  return projectAdditionalLicensePurposeObjectPattern.test(
    words.slice(objectIndex, objectIndex + 5).join(' '),
  )
}

// Unlike a scope hint, a complete support object cannot contain arbitrary
// modifiers before a recognizable third-party noun.
const completeSupportThirdPartyObject = new RegExp(
  `^(?:(?:a|an|the) )?(?:${thirdPartyTailCoreNounPattern}|${thirdPartyTailQualifierPattern} ${thirdPartyTailQualifiedNounPattern})$`,
)

function classifyAdditionalLicenseSupportPurpose(
  words: string[],
  index: number,
  requireComplete = false,
): 'support' | 'requirement' | undefined {
  let objectIndex = additionalLicenseSupportPurposeEnd(words, index)
  if (objectIndex === undefined) return undefined
  while (objectIndex < words.length) {
    // Consume only the support qualifier; a following coordinated purpose
    // must pass the same object/requirement checks as the first one.
    const prep = words[objectIndex]
    if (requireComplete && ['for', 'of', 'from', 'by', 'on'].includes(prep)) {
      let end = objectIndex + 1
      while (end < words.length && !['and', 'or'].includes(words[end])) end += 1
      const object = words.slice(objectIndex + 1, end).join(' ')
      const project = licenseApplicationProjectObjectPattern.test(object)
      if (prep === 'on') {
        if (object !== 'weekends' && object !== 'holidays') return undefined
      } else if (
        !project &&
        !completeSupportThirdPartyObject.test(object) &&
        !(prep === 'from' && object === 'the vendor')
      )
        return undefined
      if (['and', 'or'].includes(words[end])) {
        if (project && matchesWordsAt(words, end + 1, ['its', 'tools']))
          end += 3
        else if (
          prep === 'on' &&
          ['weekends', 'holidays'].includes(words[end + 1])
        )
          end += 2
      }
      objectIndex = end
    }
    if (!['and', 'or'].includes(words[objectIndex])) break
    const nextIndex: number = objectIndex + 1
    const licenseEnd = additionalLicenseRequirementObjectEnd(words, nextIndex)
    objectIndex =
      licenseEnd === undefined
        ? additionalLicenseSupportObjectEnd(words, nextIndex)
        : additionalLicenseSupportPurposeEnd(words, licenseEnd)
    if (objectIndex === undefined) {
      const purposeIndex =
        licenseEnd !== undefined && words[licenseEnd] === 'for'
          ? licenseEnd + (words[licenseEnd + 1] === 'your' ? 2 : 1)
          : (licenseEnd ?? nextIndex)
      return (licenseEnd === undefined ||
        hasAdditionalLicenseRequirementPurposeAt(words, licenseEnd)) &&
        (licenseEnd === words.length ||
          hasProjectRightAfterSupportAt(words, purposeIndex))
        ? 'requirement'
        : undefined
    }
  }
  if (objectIndex === words.length) return 'support'
  // Restriction detection may tolerate an unknown modifier. Proving the
  // entire exterior text is metadata requires an identified object instead.
  if (requireComplete) return undefined
  if (
    !['for', 'from', 'during', 'with', 'by', 'on', 'at'].includes(
      words[objectIndex],
    )
  )
    return undefined
  const modifier = words.slice(objectIndex + 1)
  if (modifier.length === 0 || modifier.length > 16) return undefined
  let hasRequirement = false
  const hasUnsupportedModifier = modifier.some((word, index) => {
    if (
      /^(?:but|however|yet|if|unless|is|are|must|shall|requires?|needs?|no|not)$/.test(
        word,
      )
    )
      return true
    if (word !== 'and' && word !== 'or') return false
    let subjectIndex = index + 1
    if (
      ['a', 'an', 'your', 'its', 'their', 'to'].includes(modifier[subjectIndex])
    )
      subjectIndex += 1
    const licenseEnd = additionalLicenseRequirementObjectEnd(
      modifier,
      subjectIndex,
    )
    if (licenseEnd !== undefined) {
      const purpose = classifyAdditionalLicenseSupportPurpose(
        modifier,
        licenseEnd,
      )
      const purposeIndex =
        modifier[licenseEnd] === 'for'
          ? licenseEnd + (modifier[licenseEnd + 1] === 'your' ? 2 : 1)
          : licenseEnd
      if (
        purpose === 'requirement' ||
        (purpose !== 'support' &&
          hasAdditionalLicenseRequirementPurposeAt(modifier, licenseEnd))
      ) {
        hasRequirement =
          purpose === 'requirement' ||
          licenseEnd === modifier.length ||
          hasProjectRightAfterSupportAt(modifier, purposeIndex)
        return true
      }
    }
    const hasOtherRight =
      additionalLicenseSupportObjectEnd(modifier, subjectIndex) === undefined &&
      (permissionRequiredSubjectEnd(modifier, subjectIndex) !== undefined ||
        modalRestrictionActionWords.has(modifier[subjectIndex]))
    if (hasOtherRight)
      hasRequirement = hasProjectRightAfterSupportAt(modifier, subjectIndex)
    return hasOtherRight
  })
  return hasRequirement
    ? 'requirement'
    : hasUnsupportedModifier
      ? undefined
      : 'support'
}

function hasMandatoryAdditionalLicenseRequirementAt(
  words: string[],
  index: number,
): boolean {
  if (
    ['no', 'not'].includes(words[index - 1]) ||
    additionalLicenseRequirementModifiers.has(words[index - 1])
  )
    return false
  const objectEnd = additionalLicenseRequirementObjectEnd(words, index)
  if (
    objectEnd !== undefined &&
    matchesWordsAt(words, objectEnd, ['is', 'required']) &&
    hasAdditionalLicenseRequirementPurposeAt(words, objectEnd + 2)
  )
    return true
  if (
    /^(?:this|the|our|these|those|main|primary)$/.test(words[index] || '') &&
    (projectLicenseRequirementVerbs.has(words[index + 2]) ||
      projectLicenseRequirementVerbs.has(words[index + 3]) ||
      projectLicenseRequirementVerbs.has(words[index + 4]))
  ) {
    const subject = projectAdditionalLicenseRequirementPattern.exec(
      words.slice(index, index + 10).join(' '),
    )
    if (subject?.index === 0) {
      const projectObjectEnd = additionalLicenseRequirementObjectEnd(
        words,
        index + subject[0].split(' ').length,
      )
      if (projectObjectEnd === undefined) return false
      const purpose = classifyAdditionalLicenseSupportPurpose(
        words,
        projectObjectEnd,
      )
      return (
        purpose === 'requirement' ||
        (purpose !== 'support' &&
          hasAdditionalLicenseRequirementPurposeAt(words, projectObjectEnd))
      )
    }
  }
  const modalIndex = words[index] === 'you' ? index + 1 : index
  if (
    !['must', 'shall'].includes(words[modalIndex]) ||
    (!['obtain', 'acquire'].includes(words[modalIndex + 1]) &&
      !licensePurchaseVerbs.includes(words[modalIndex + 1]))
  )
    return false
  if (index === 0 && isMandatoryProjectLicensePurchase(words)) return true
  const requiredObjectEnd = additionalLicenseRequirementObjectEnd(
    words,
    modalIndex + 2,
  )
  return (
    requiredObjectEnd !== undefined &&
    hasAdditionalLicenseRequirementPurposeAt(words, requiredObjectEnd)
  )
}

function isMandatoryProjectLicensePurchase(words: string[]): boolean {
  return (
    paymentSubjects.includes(words[0]) &&
    ['must', 'shall'].includes(words[1]) &&
    licensePurchaseVerbs.includes(words[2]) &&
    words[3] === 'a' &&
    /^licen[cs]e$/.test(words[4]) &&
    words[5] === 'to' &&
    hasCompleteLicensePurpose(words, 5)
  )
}

const permissionRequiredProjectObjectPattern = new RegExp(
  `^of ${strongProjectSubjectExpression}(?= (?:need|needs|require|requires|requiring|is|are)(?: |$))`,
)
// Loose normalization removes currency symbols and splits decimal amounts.
const paymentAmount =
  '(?: of (?:(?:usd|eur) )?\\d+(?: \\d{1,2})?(?: (?:usd|eur|dollars?|euros?))?)?'
const paymentPayee =
  '(?: (?:payable |paid )?to (?:the )?(?:copyright holders?|[a-z]+(?: (?:inc|llc|ltd|corp|labs|foundation))?))?'
const perCopyPaymentWords = ['fee', 'royalty']
const paymentSubjects = ['you', 'users']
const modalPayment = `(?:${paymentSubjects.join('|')}) (must|shall) pay`
const licensePurchaseVerbs = ['purchase', 'buy']
const perCopyPaymentNoun = `(?:${perCopyPaymentWords.join('|')})`
const perCopyPaymentCue = new RegExp(`\\b${perCopyPaymentNoun}\\b`)
const mandatoryPaymentCue = new RegExp(
  `\\b(?:${perCopyPaymentNoun}|${licensePurchaseVerbs.join('|')})\\b`,
  'i',
)
const perCopyCharge = `per copy ${perCopyPaymentNoun}${paymentAmount}`
const copyUnit = 'for (?:each|every) copy(?: sold)?'
const perCopyPaymentObject = `a (?:${perCopyCharge}|${perCopyPaymentNoun}${paymentAmount} ${copyUnit})${paymentPayee}`
// The qualifier belongs to the first charge, not to the next object of "pay".
const additionalPayment = `(?:${perCopyPaymentObject}|(?:fees|royalties)${paymentAmount} ${copyUnit}${paymentPayee})`
const nextObligation = `${optionalSupport} (?:and|plus|as well as) `
const coordinatedPayment = `(?:${nextObligation}(?:(?:${modalPayment}|pay) )?${additionalPayment})?`
const purchaseAfterSupport = new RegExp(
  `^${modalPayment} ${perCopyPaymentObject}${nextObligation}`,
)
const perCopyRequirementPattern = new RegExp(
  `^(?:of ${projectOwnedLicenseLabelSubjectPattern} )?(?:is subject to|requires) ${perCopyPaymentObject}$`,
)
const modalPerCopyPaymentPattern = new RegExp(
  `^${modalPayment} ${perCopyPaymentObject}${coordinatedPayment}$`,
)

function hasPerCopyPaymentPredicate(
  words: string[],
  start: number,
  pattern = perCopyRequirementPattern,
): boolean {
  return (
    words.length - start <= restrictiveTailWindowWords &&
    perCopyPaymentWords.some((word) => words.includes(word, start)) &&
    pattern.test(words.slice(start).join(' '))
  )
}

function isMandatoryPerCopyPayment(words: string[]): boolean {
  if (
    !paymentSubjects.includes(words[0]) ||
    words.length > restrictiveTailWindowWords
  )
    return false
  if (hasPerCopyPaymentPredicate(words, 0, modalPerCopyPaymentPattern))
    return true
  if (!words.includes('support')) return false
  const clause = words.join(' ')
  const first = purchaseAfterSupport.exec(clause)
  return (
    !!first &&
    isMandatoryProjectLicensePurchase([
      words[0],
      first[1],
      ...clause.slice(first[0].length).split(' '),
    ])
  )
}

function isStandalonePerCopyPayment(loose: string): boolean {
  if (!perCopyPaymentCue.test(loose)) return false
  const words = loose.split(' ')
  const end = permissionRequiredSubjectEnd(words, 0)
  return end !== undefined && hasPerCopyPaymentPredicate(words, end)
}

function isStandalonePaymentCondition(loose: string): boolean {
  if (!paymentSubjects.some((subject) => loose.startsWith(subject + ' ')))
    return isStandalonePerCopyPayment(loose)
  const words = loose.split(' ')
  return (
    isMandatoryProjectLicensePurchase(words) || isMandatoryPerCopyPayment(words)
  )
}

function isStandaloneUsageCondition(loose: string): boolean {
  if (isGrantRestrictionCondition(loose)) return true
  if (isStandalonePaymentCondition(loose)) return true
  if (isExclusiveUsageCondition(loose)) return true
  return (
    /\bfor \d+ days?(?: only)?$/.test(loose) &&
    modalPurposeClauseMatch(loose)?.index === 0
  )
}

function purposeGrantRestriction(loose: string): boolean | undefined {
  const grant = purposeGrantPattern.exec(loose)
  if (!grant) return undefined
  if (!grant.index)
    return grant[1] !== 'not only ' && Boolean(grant[1] || grant[2])
  if (hasUnassertedPermissionPrefix(loose.slice(0, grant.index).trim()))
    return false
  return undefined
}

function isCompleteModalPermissionDenial(loose: string): boolean {
  return (
    loose.startsWith('you are ') && completeModalRightsClausePattern.test(loose)
  )
}

function isExplicitProjectGrantRestriction(loose: string): boolean {
  if (loose.startsWith('all ')) {
    const words = loose.split(' ')
    return (
      permissionRequirementWords.has(words.at(-1)!) &&
      hasPermissionRequiredRestrictionAt(words, 0)
    )
  }
  return (
    explicitPermissionDenialPattern.test(loose) ||
    licenseActionDenialPattern.test(loose) ||
    isCompleteModalPermissionDenial(loose) ||
    purposeGrantRestriction(loose) === true ||
    commercialExploitationDenialPattern.test(loose)
  )
}

function isExplicitOrPassiveGrantRestriction(loose: string): boolean {
  return (
    isExplicitProjectGrantRestriction(loose) ||
    standalonePassiveProhibitionPattern.test(loose)
  )
}

function isGrantRestrictionCondition(loose: string): boolean {
  if (isExplicitOrPassiveGrantRestriction(loose)) return true
  if (loose.startsWith('no rights '))
    return noGrantRestrictiveTailPattern.test(loose)
  if (!loose.includes('uses')) return false
  const passive = passiveRestrictionPhrasePattern.exec(loose)
  return Boolean(
    passive &&
    passive[0].startsWith('uses ') &&
    passive.index + passive[0].length === loose.length,
  )
}

function isGrantRestrictionQuestion(raw: string, loose: string): boolean {
  return isRestrictionQuestion(raw) && isGrantRestrictionCondition(loose)
}

function isStandaloneUsageQuestion(raw: string, loose: string): boolean {
  return isRestrictionQuestion(raw) && isStandaloneUsageCondition(loose)
}

const restrictionSentenceBoundary = /(?<=[.!?;])\s+/

function isRestrictionQuestion(raw: string): boolean {
  if (!raw.includes('?')) return false
  const trimmed = raw.trimEnd()
  const sentence = trimmed.endsWith('*/')
    ? trimmed.slice(0, -2).trimEnd()
    : trimmed
  return sentence.endsWith('?') && !restrictionSentenceBoundary.test(sentence)
}

function isCompleteRestrictionStatement(loose: string): boolean {
  if (loose.match(projectUnlicensedStatePattern)?.[0] === loose) return true
  if (isStandalonePaymentCondition(loose)) return true
  if (isExplicitProjectGrantRestriction(loose)) return true
  if (!isGrantRestrictionCondition(loose)) return false
  if (standalonePassiveProhibitionPattern.test(loose)) return true
  if (loose.startsWith('no rights ')) return true
  const prefix = loose.slice(0, loose.indexOf('uses')).trim()
  return !prefix.replace(pluralUseModifierTailPattern, '').trim()
}

function separateRestrictionQuestions(body: string): string {
  if (!body.includes('?')) return body
  return body.replace(/[^\r\n]+/g, (line) => {
    if (!line.includes('?')) return line
    const parts = line.split(/(?<=[.!?;])([ \t]+)/)
    if (parts.length === 1) return line
    for (let i = 0; i < parts.length; i += 2) {
      if (
        !parts[i].endsWith('?') ||
        !isCompleteRestrictionStatement(normalizeHeaderLoose(parts[i]))
      )
        continue
      // Isolate only the question; its neighbors can contain binding terms.
      if (i > 0) parts[i - 1] = '\n'
      if (i + 1 < parts.length) parts[i + 1] = '\n'
    }
    return parts.join('')
  })
}

function restrictionCommentStatements(input: string): string {
  if (!input.includes('/*')) return input
  return input.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, (comment) => {
    if (!comment.endsWith('*/')) return comment
    const content = comment.slice(2, -2)
    if (!/[?\r\n]/.test(content)) return comment
    const sentences = content.split(restrictionSentenceBoundary)
    let recognized = false
    const statements = sentences.map((sentence) => {
      const wording = sentence.replace(/^[\t ]*\*[\t ]?/gm, '').trim()
      if (!isCompleteRestrictionStatement(normalizeHeaderLoose(wording)))
        return sentence
      recognized = true
      return wording.replace(/\s+/g, ' ')
    })
    // Boundaries belong to the statements, not to the comment delimiters.
    return recognized ? '\n' + statements.join('\n') + '\n' : comment
  })
}

function withoutQuotedRightsRestrictions(
  body: string,
  paymentOnly = false,
): string {
  // An explicit caption illustrates just the first adjacent statement.
  // Mask it before the header and body paths split on line boundaries.
  if (body.includes(':') && /\bonly\b/i.test(body)) {
    body = body.replace(
      /^[\t ]*([a-z]+:)[\t ]*(?:\r?\n[\t ]*)?([a-z][^\r\n:.!?;]*(?:\r?\n[\t ]*[a-z][^\r\n:.!?;]*)*)(?:[.!?;](?=\s|$)|$)/gim,
      (example, heading, statement: string) => {
        if (!restrictionExampleHeading.test(heading)) return example
        // Prefer the complete condition, including a wrapped grantor. A
        // separate statement can follow an unpunctuated example on a new line.
        let end =
          statement.length <= headerContextCharacterLimit
            ? statement.length
            : statement.lastIndexOf('\n', headerContextCharacterLimit)
        while (end > 0) {
          const loose = normalizeHeaderLoose(statement.slice(0, end))
          if (isExclusiveUsageCondition(loose)) {
            const maskEnd =
              end === statement.length
                ? example.length
                : example.indexOf(statement) + end
            return (
              example.slice(0, maskEnd).replace(/[^\r\n]/g, ' ') +
              example.slice(maskEnd)
            )
          }
          end = statement.lastIndexOf('\n', end - 1)
        }
        return example
      },
    )
  }
  // Keep a quoted sentence from turning into an assertion when loose
  // normalization drops its delimiters. Leave adjoining statements intact.
  return body.replace(
    /(?<!\S)(?=["'“‘][a-z])(?:"[^"]+"|“[^“”]+”|'[^']+'|‘[^‘’]+’)(?=[\s.!?;]|$)/gi,
    (quote) => {
      if (/[\r\n]/.test(quote)) {
        if (
          quote.length > headerContextCharacterLimit ||
          /\r?\n[\t ]*\r?\n/.test(quote) ||
          restrictionSentenceBoundary.test(quote)
        )
          return quote
        return isJoinedUsageCondition(normalizeHeaderLoose(quote))
          ? 'Quoted notice.'
          : quote
      }
      const sentences = quote
        .slice(1, -1)
        .trim()
        .split(restrictionSentenceBoundary)
      return sentences.every((sentence) => {
        const loose = normalizeHeaderLoose(sentence)
        if (isExclusiveUsageCondition(loose)) return true
        return (
          (!paymentOnly &&
            (explicitPermissionDenialPattern.test(loose) ||
              commercialExploitationDenialPattern.test(loose))) ||
          (mandatoryPaymentCue.test(loose) &&
            isStandalonePaymentCondition(loose))
        )
      })
        ? 'Quoted notice.'
        : quote
    },
  )
}

function joinLineCommentRestrictionStatements(body: string): string {
  // Only adjacent lines with the same comment shell can wrap one statement.
  return body.replace(
    /^[\t ]*(\/\/|#)(?![/#!])[^\n]*(?:\n[\t ]*\1(?![/#!])[^\n]*)+/gm,
    (run) => {
      if (!/\b(?:denied|withheld|all)\b/i.test(run)) return run
      // Preserve offsets so only the interiors of joined sentences are changed.
      const prose = run.replace(/^[\t ]*(?:\/\/|#)/gm, (shell) =>
        ' '.repeat(shell.length),
      )
      if (
        !/\b(?:denied|withheld)\b/i.test(prose) &&
        !wrappedQuantifiedRequirementCue.test(prose)
      )
        return run
      const parts: string[] = []
      let cursor = 0
      for (const range of licenseRestrictionTextSegmentRanges(prose)) {
        if (!range.text.includes('\n')) continue
        if (
          !explicitGrantRestrictionCue.test(normalizeHeaderLoose(range.text)) &&
          !wrappedQuantifiedRequirementCue.test(range.text)
        )
          continue
        parts.push(
          run.slice(cursor, range.start),
          range.text.replace(/\s+/g, ' '),
        )
        cursor = range.start + range.text.length
      }
      return parts.length ? parts.join('') + run.slice(cursor) : run
    },
  )
}

function hasPermissionRequiredRestrictionAt(
  words: string[],
  index: number,
): boolean {
  if (index === 0 && isMandatoryPerCopyPayment(words)) return true
  if (hasMandatoryAdditionalLicenseRequirementAt(words, index)) return true
  let subjectEnd = permissionRequiredSubjectEnd(words, index, true)
  if (subjectEnd === undefined) return false
  if (hasPerCopyPaymentPredicate(words, subjectEnd)) {
    // In "support for redistribution", support owns the charge. Do not
    // discount a later subject merely because support was mentioned earlier.
    const support = words.lastIndexOf('support', index)
    return (
      support < 0 ||
      words[support + 1] !== 'for' ||
      permissionRequiredSubjectEnd(words, support + 2, true) !== subjectEnd
    )
  }
  if (words[subjectEnd] === 'of') {
    const object = permissionRequiredProjectObjectPattern.exec(
      words.slice(subjectEnd, subjectEnd + 10).join(' '),
    )
    if (object) subjectEnd += object[0].split(' ').length
  }
  return hasPermissionRequirementPredicate(words, subjectEnd)
}

function hasAtomicBodyRestriction(loose: string): boolean {
  if (
    isExplicitProjectGrantRestriction(loose) ||
    exclusivePurposeFragmentPattern.test(loose)
  )
    return true
  if (!loose.includes(' software ')) return false
  const words = loose.split(' ')
  const end = permissionRequiredSubjectEnd(words, 0)
  return (
    end !== undefined &&
    words[end] === 'of' &&
    ['this', 'the'].includes(words[end + 1]) &&
    words[end + 2] === 'software' &&
    hasPermissionRequirementPredicate(words, end + 3, true)
  )
}

function hasExclusivePermissionCondition(loose: string): boolean {
  if (!loose.includes(' only with ')) return false
  const words = loose.split(' ')
  const end = permissionRequiredSubjectEnd(words, 0, true)
  if (end === undefined) return false
  const only = words.indexOf('only', end)
  const predicate = only - 2
  if (
    !['is', 'are'].includes(words[predicate]) ||
    !['allowed', 'permitted'].includes(words[predicate + 1]) ||
    words[only + 1] !== 'with' ||
    (predicate !== end &&
      !(
        words[end] === 'of' &&
        licenseApplicationProjectObjectPattern.test(
          words.slice(end + 1, predicate).join(' '),
        )
      ))
  )
    return false
  let permission = only + 2
  if (words[permission] === 'prior') permission++
  if (words[permission] === 'written') permission++
  if (!permissionRequirementWords.has(words[permission])) return false
  return (
    permission + 1 === words.length ||
    /^from the (?:copyright holders?|support team)$/.test(
      words.slice(permission + 1).join(' '),
    )
  )
}

function hasPermissionRequirementPredicate(
  words: string[],
  subjectEnd: number,
  softwareObject = false,
): boolean {
  const subjectToRequirement =
    ['is', 'are'].includes(words[subjectEnd]) &&
    matchesWordsAt(words, subjectEnd + 1, ['subject', 'to'])
  if (
    !subjectToRequirement &&
    !['need', 'needs', 'require', 'requires', 'requiring'].includes(
      words[subjectEnd],
    )
  )
    return false

  const objectStart = subjectEnd + (subjectToRequirement ? 3 : 1)
  if (additionalLicenseRequirementObjectEnd(words, objectStart) !== undefined)
    return true
  const objectEnd = Math.min(words.length, objectStart + 5)
  for (
    let objectIndex = objectStart;
    objectIndex < objectEnd;
    objectIndex += 1
  ) {
    if (isPermissionRequirementNegationAt(words, objectIndex)) return false
    if (
      ['permission', 'permissions'].includes(words[objectIndex]) &&
      (softwareObject
        ? isRetainedPermissionTextAt(words, objectStart, objectIndex)
        : isPermissionNoticeReferenceAt(words, objectIndex))
    )
      continue
    if (permissionRequirementWords.has(words[objectIndex])) return true
  }
  return false
}

function isPermissionRequirementNegationAt(
  words: string[],
  index: number,
): boolean {
  return (
    permissionRequirementNegationWords.has(words[index]) &&
    !(words[index] === 'not' && words[index + 1] === 'only')
  )
}

function isPermissionNoticeReferenceAt(
  words: string[],
  index: number,
): boolean {
  if (permissionNoticeWords.has(words[index + 1])) return true
  if (
    words[index + 1] === 'and' &&
    noticeDescriptorWords.has(words[index + 2]) &&
    permissionNoticeWords.has(words[index + 3])
  )
    return true
  return (
    noticeDescriptorWords.has(words[index + 1]) &&
    permissionNoticeWords.has(words[index + 2])
  )
}

function isRetainedPermissionTextAt(
  words: string[],
  objectStart: number,
  permissionIndex: number,
): boolean {
  let noun = permissionIndex + 1
  if (words[noun] === 'and' && noticeDescriptorWords.has(words[noun + 1]))
    noun += 1
  if (noticeDescriptorWords.has(words[noun])) noun += 1
  if (!/^(?:notices?|statements?)$/.test(words[noun] ?? '')) return false

  // The action governs the notice, regardless of adjectives like "all" or
  // "original". Do not let a second action borrow a retention verb.
  const prefix = words.slice(objectStart, permissionIndex).join(' ')
  if (
    /^(?:retaining|including|keeping|preserving|(?:retention|inclusion) of)\b/.test(
      prefix,
    )
  )
    return !/\b(?:to|obtaining|securing|acquiring)\b/.test(prefix)

  // A later "to be included" does not cancel a requirement to obtain the text.
  let start = permissionIndex
  while (
    start > objectStart &&
    /^(?:a|an|the|this|these|original|existing|signed)$/.test(words[start - 1])
  )
    start -= 1
  if (start !== objectStart) return false
  return /^(?:retention|inclusion|to be (?:retained|included|preserved))\b/.test(
    words.slice(noun + 1, noun + 4).join(' '),
  )
}

function hasSourceDisclosureRequirementAt(
  words: string[],
  index: number,
): boolean {
  const subjectIndex = restrictiveTailSubjectDeterminers.has(words[index])
    ? index + 1
    : index
  const subjectEnd =
    words[subjectIndex] === 'source' && words[subjectIndex + 1] === 'code'
      ? subjectIndex + 2
      : words[subjectIndex] === 'derivative' &&
          noPrefixedDerivativeWorkWords.has(words[subjectIndex + 1])
        ? subjectIndex + 2
        : sourceDisclosureSubjectWords.has(words[subjectIndex])
          ? subjectIndex + 1
          : undefined
  if (subjectEnd === undefined) return false
  if (!['must', 'shall'].includes(words[subjectEnd])) return false

  let predicateIndex = subjectEnd + 1
  if (words[predicateIndex] === 'be') predicateIndex += 1
  if (
    ['disclosed', 'published', 'released', 'shared'].includes(
      words[predicateIndex],
    )
  )
    return true
  if (
    words[predicateIndex] === 'made' &&
    words[predicateIndex + 1] === 'available'
  )
    return true
  return (
    words[predicateIndex] === 'open' && words[predicateIndex + 1] === 'source'
  )
}

function isDeclaredSourceDistributionSummary(
  segment: string,
  declaredIds?: Set<string>,
): boolean {
  if (!declaredIds?.size) return false
  for (const id of declaredIds) {
    if (!/^(?:GPL-(?:2|3)\.0|AGPL-3\.0)-(?:only|or-later)$/.test(id))
      return false
  }
  // Check the complete summary so additional conditions remain restrictive.
  return /^(?:the )?source code (?:must|shall) be made available (?:when|upon) (?:re)?distributing (?:binaries|object code)$/.test(
    normalizeHeaderLoose(segment),
  )
}

function hasRestrictiveSegmentContinuationTail(segment: string): boolean {
  const words = aliasWords(segment)
  // A word-by-word scan would detach "only for" or "for commercial use"
  // from the question, negation or support subject that governs it.
  if (words.includes('only') && isNonBindingUsageSegment(words.join(' ')))
    return false
  if (!hasThirdPartyBodyContextSegment(segment)) {
    return hasRestrictiveContinuationTail(words, 0)
  }
  return hasExplicitProjectRestrictiveTail(
    words,
    0,
    Math.min(words.length, restrictiveTailWindowWords),
  )
}

function hasExplicitProjectRestrictiveContinuationSegment(
  segment: string,
  requireCurrentStrongSubject = false,
): boolean {
  const words = aliasWords(segment)
  const start = restrictiveContinuationStart(words)
  const restrictive =
    start !== undefined &&
    !hasRestrictionSubjectBoundary(words, start) &&
    (selfReferenceContinuationStateIndex(words, start) !== undefined ||
      projectScopedUseRestrictionStateIndex(words, start, true) !==
        undefined) &&
    isRestrictiveContinuationAt(words, start)
  if (!restrictive || !requireCurrentStrongSubject) return restrictive
  const loose = words.slice(start).join(' ')
  const subject = strongProjectSubjectPattern.exec(loose)
  if (subject?.index !== 0) return false
  if (
    loose.length > headerContextCharacterLimit ||
    words.length - start > negatedHeaderPrefixWordLimit
  )
    throw new ClauseAnalysisLimitError()
  const ownStatement = licenseWordsBeforeIndependentClause(
    words.slice(start),
  ).join(' ')
  return (
    !['was', 'were', 'had'].includes(
      words[start + subject[0].split(' ').length],
    ) &&
    !hasUnassertedLicenseStatementContext(ownStatement) &&
    !hasHistoricalLicenseLabelContext(ownStatement) &&
    !historicalPassiveRestrictionContextPattern.test(ownStatement)
  )
}

function hasStandaloneRestrictiveScopeSegment(segment: string): boolean {
  const words = aliasWords(segment)
  const start = restrictiveContinuationStart(words)
  if (start === undefined) return false
  return (
    [
      'except',
      'excepting',
      'excluding',
      'for',
      'academic',
      'commercial',
      'demo',
      'documentation',
      'educational',
      'limited',
      'no',
      'not',
      'non',
      'noncommercial',
      'internal',
      'private',
      'evaluation',
      'nonprofit',
      'only',
      'personal',
      'provided',
      'restricted',
      'research',
      'test',
      'testing',
      'trial',
      'unless',
      'use',
    ].includes(words[start]) && isRestrictiveContinuationAt(words, start)
  )
}

function hasStandaloneRestrictiveLicenseOnlySegment(
  segment: string,
  allowAvailabilityException = true,
  words = aliasWords(segment),
): boolean {
  const start = restrictiveContinuationStart(words)
  if (start === undefined) return false
  if (hasProjectBundledThirdPartyLicenseOnlySegment(words)) return false
  const scopedToThirdParty =
    hasThirdPartyBodyContextSegment(segment) &&
    !hasProjectHeaderContext(normalizeHeaderLoose(segment))
  if (scopedToThirdParty) return false

  for (let index = start; index < words.length; index += 1) {
    const scopeIndex = words[index] === 'for' ? index + 1 : index
    if (
      !isStandaloneRestrictiveLicenseOnlyStart(words, start, index, scopeIndex)
    )
      continue
    const allowTailAvailabilityException =
      allowAvailabilityException &&
      !hasLicenseOnlyLabelPrefix(words, scopeIndex)
    if (
      hasRestrictiveScopeLicenseOnlyTail(
        words,
        scopeIndex,
        allowTailAvailabilityException,
      )
    )
      return true
  }
  return false
}

function isStandaloneRestrictiveLicenseOnlyStart(
  words: string[],
  start: number,
  index: number,
  scopeIndex: number,
): boolean {
  return (
    scopeIndex === start ||
    (index === start && words[index] === 'for') ||
    hasLicenseOnlyLabelPrefix(words, scopeIndex)
  )
}

function projectThirdPartyObjectVerbEnd(
  words: string[],
  index: number,
): number | undefined {
  if (
    [
      'bundle',
      'bundles',
      'contain',
      'contains',
      'include',
      'includes',
      'require',
      'requires',
      'use',
      'uses',
      'vendor',
      'vendors',
    ].includes(words[index])
  )
    return index + 1
  if (words[index] === 'ship' && words[index + 1] === 'with') return index + 2
  if (words[index] === 'ships' && words[index + 1] === 'with') return index + 2
  if (
    ['depend', 'depends'].includes(words[index]) &&
    ['on', 'upon'].includes(words[index + 1])
  )
    return index + 2
  return undefined
}

function hasCompleteProjectMainStatement(loose: string): boolean {
  const original = loose
  loose = loose.replace(/^(?:please )?note that /, '')
  const subject = strongProjectSubjectPattern.exec(loose)
  if (subject?.index !== 0) return false
  const words = loose.split(' ', negatedHeaderPrefixWordLimit + 1)
  const originalWords =
    original === loose
      ? words
      : original.split(' ', negatedHeaderPrefixWordLimit + 1)
  if (
    original.length > headerContextCharacterLimit ||
    originalWords.length > negatedHeaderPrefixWordLimit
  )
    throw new ClauseAnalysisLimitError()
  if (
    hasUnassertedLicenseStatementContext(loose) ||
    hasHistoricalLicenseLabelContext(loose) ||
    historicalPassiveRestrictionContextPattern.test(loose)
  )
    return false
  const predicateIndex = subject[0].split(' ').length
  if (['was', 'were', 'had'].includes(words[predicateIndex])) return false
  if (hasCompleteRestrictionMainPredicate(loose)) {
    if (incompleteRestrictionPredicateTailPattern.test(loose))
      throw new ClauseAnalysisLimitError()
    return true
  }
  const stateStart = useRestrictionStateIndex(words, predicateIndex)
  const stateIndex = ['not', 'never'].includes(words[stateStart])
    ? stateStart + 1
    : stateStart
  const objectStart =
    projectThirdPartyObjectVerbEnd(words, predicateIndex) ??
    (stateStart > predicateIndex
      ? licenseOnlyScopeStartAfterUnderWith(words, stateIndex)
      : undefined)
  return (
    objectStart !== undefined &&
    completeThirdPartyTailObjectPattern.test(words.slice(objectStart).join(' '))
  )
}

function hasLicenseOnlyLabelPrefix(
  words: string[],
  scopeIndex: number,
): boolean {
  if (scopeIndex === 1) {
    return [
      'licence',
      'license',
      'note',
      'notes',
      'notice',
      'notices',
    ].includes(words[0])
  }
  if (scopeIndex !== 2) return false
  return (
    (words[0] === 'project' &&
      ['licence', 'license', 'note', 'notes', 'notice', 'notices'].includes(
        words[1],
      )) ||
    (['package', 'source'].includes(words[0]) &&
      ['licence', 'license'].includes(words[1]))
  )
}

function hasProjectBundledThirdPartyObjectBefore(
  words: string[],
  objectEndIndex: number,
): boolean {
  for (let index = 0; index < objectEndIndex; index += 1) {
    const objectStartIndex = projectThirdPartyObjectVerbEnd(words, index)
    if (objectStartIndex === undefined) continue
    if (!hasProjectHeaderContext(words.slice(0, index).join(' '))) continue

    const objectWords = words.slice(objectStartIndex, objectEndIndex)
    const subjectNounIndex = objectWords.findIndex(
      (_word, offset) =>
        thirdPartyRestrictionSubjectNounFamilyAt(objectWords, offset) !==
        undefined,
    )
    if (subjectNounIndex < 0) continue

    const objectPrefixWords = objectWords.slice(0, subjectNounIndex)
    if (
      objectPrefixWords.some((word) =>
        ['main', 'our', 'primary', 'project', 'that', 'this'].includes(word),
      )
    )
      continue

    return true
  }
  return false
}

function hasProjectBundledThirdPartyLicenseOnlySegment(
  words: string[],
): boolean {
  for (let index = 0; index < words.length; index += 1) {
    const underWithScopeStart = licenseOnlyScopeStartAfterUnderWith(
      words,
      index,
    )
    if (underWithScopeStart !== undefined) {
      if (
        hasRestrictiveScopeLicenseOnlyTail(words, underWithScopeStart) &&
        hasProjectBundledThirdPartyObjectBefore(words, index)
      )
        return true
    }

    if (!['that', 'which'].includes(words[index])) continue

    const scopeStart =
      ['has', 'have', 'had'].includes(words[index + 1]) &&
      words[index + 2] === 'been'
        ? index + 3
        : ['is', 'are', 'was', 'were', 'has', 'have'].includes(words[index + 1])
          ? index + 2
          : undefined
    if (scopeStart === undefined) continue

    const effectiveScopeStart = ['a', 'an', 'the'].includes(words[scopeStart])
      ? scopeStart + 1
      : scopeStart
    if (
      hasRestrictiveScopeLicenseOnlyTail(words, effectiveScopeStart) &&
      hasProjectBundledThirdPartyObjectBefore(words, index)
    )
      return true
  }
  return false
}

function licenseOnlyScopeStartAfterUnderWith(
  words: string[],
  index: number,
): number | undefined {
  const relationIndex =
    ['licensed', 'released', 'distributed'].includes(words[index]) &&
    ['under', 'with'].includes(words[index + 1])
      ? index + 1
      : ['under', 'with'].includes(words[index])
        ? index
        : undefined
  if (relationIndex === undefined) return undefined

  let scopeStart = relationIndex + 1
  if (
    words[scopeStart] === 'the' &&
    words[scopeStart + 1] === 'terms' &&
    words[scopeStart + 2] === 'of'
  ) {
    scopeStart += 3
  } else if (words[scopeStart] === 'terms' && words[scopeStart + 1] === 'of') {
    scopeStart += 2
  }
  return ['a', 'an', 'the'].includes(words[scopeStart])
    ? scopeStart + 1
    : scopeStart
}

function hasProjectScopedRestrictiveLicenseOnlySegment(
  segment: string,
  words = aliasWords(segment),
): boolean {
  for (let index = 0; index < words.length; index += 1) {
    const stateIndex = projectScopedUseRestrictionStateIndex(words, index)
    const scopeIndex =
      stateIndex !== undefined && ['a', 'an', 'the'].includes(words[stateIndex])
        ? stateIndex + 1
        : stateIndex
    if (
      scopeIndex !== undefined &&
      hasRestrictiveScopeLicenseOnlyTail(words, scopeIndex, false)
    )
      return true

    const subjectIndex = ['the', 'this', 'our'].includes(words[index])
      ? index + 1
      : index
    if (
      ![
        'project',
        'codebase',
        'software',
        'package',
        'repository',
        'repo',
        'library',
        'program',
        'application',
        'component',
        'product',
        'service',
        'code',
        'source',
        'work',
      ].includes(words[subjectIndex])
    ) {
      continue
    }

    const subjectStateStart =
      ['has', 'have', 'had'].includes(words[subjectIndex + 1]) &&
      words[subjectIndex + 2] === 'been'
        ? subjectIndex + 3
        : ['is', 'are', 'was', 'were', 'has', 'have'].includes(
              words[subjectIndex + 1],
            )
          ? subjectIndex + 2
          : undefined
    if (subjectStateStart !== undefined) {
      const underWithScopeStart = licenseOnlyScopeStartAfterUnderWith(
        words,
        subjectStateStart,
      )
      if (
        underWithScopeStart !== undefined &&
        hasRestrictiveScopeLicenseOnlyTail(words, underWithScopeStart, false)
      )
        return true

      const scopeStart = ['a', 'an', 'the'].includes(words[subjectStateStart])
        ? subjectStateStart + 1
        : subjectStateStart
      if (hasRestrictiveScopeLicenseOnlyTail(words, scopeStart, false))
        return true
    }

    let licenseIndex = subjectIndex + 1
    if (words[licenseIndex] === 's') licenseIndex += 1
    if (!['license', 'licence'].includes(words[licenseIndex])) continue
    const stateStart =
      ['has', 'have', 'had'].includes(words[licenseIndex + 1]) &&
      words[licenseIndex + 2] === 'been'
        ? licenseIndex + 3
        : ['is', 'are', 'was', 'were', 'has', 'have'].includes(
              words[licenseIndex + 1],
            )
          ? licenseIndex + 2
          : licenseIndex + 1
    const scopeStart = ['a', 'an', 'the'].includes(words[stateStart])
      ? stateStart + 1
      : stateStart
    if (hasRestrictiveScopeLicenseOnlyTail(words, scopeStart, false))
      return true
  }
  return false
}

function hasCarriedThirdPartyRestrictiveLicenseOnlySegment(
  segment: string,
): boolean {
  const words = aliasWords(segment)
  const start = restrictiveContinuationStart(words)
  if (start === undefined) return false

  for (let stateIndex = start + 1; stateIndex < words.length; stateIndex += 1) {
    const scopeStart =
      ['has', 'have', 'had'].includes(words[stateIndex]) &&
      words[stateIndex + 1] === 'been'
        ? stateIndex + 2
        : ['is', 'are', 'was', 'were', 'has', 'have'].includes(
              words[stateIndex],
            )
          ? stateIndex + 1
          : undefined
    if (scopeStart === undefined) continue

    const hasThirdPartySubject = words
      .slice(start, stateIndex)
      .some(
        (_word, offset) =>
          thirdPartyRestrictionSubjectNounFamilyAt(words, start + offset) !==
          undefined,
      )
    if (!hasThirdPartySubject) continue

    const effectiveScopeStart = ['a', 'an', 'the'].includes(words[scopeStart])
      ? scopeStart + 1
      : scopeStart
    if (hasRestrictiveScopeLicenseOnlyTail(words, effectiveScopeStart))
      return true
  }

  return false
}

function hasNamedThirdPartyRestrictiveLicenseOnlySegment(
  segment: string,
  words = aliasWords(segment),
): boolean {
  const start = restrictiveContinuationStart(words)
  if (start === undefined) return false

  for (let stateIndex = start + 1; stateIndex < words.length; stateIndex += 1) {
    const scopeStart =
      ['has', 'have', 'had'].includes(words[stateIndex]) &&
      words[stateIndex + 1] === 'been'
        ? stateIndex + 2
        : ['is', 'are', 'was', 'were', 'has', 'have'].includes(
              words[stateIndex],
            )
          ? stateIndex + 1
          : undefined
    if (scopeStart === undefined) continue

    const subjectWords = words.slice(start, stateIndex)
    const subjectNounIndex = subjectWords.findIndex(
      (_word, offset) =>
        thirdPartyRestrictionSubjectNounFamilyAt(words, start + offset) !==
        undefined,
    )
    if (subjectNounIndex <= 0) continue
    const subjectNameWords = subjectWords.slice(0, subjectNounIndex)
    while (['a', 'an', 'the'].includes(subjectNameWords[0] || '')) {
      subjectNameWords.shift()
    }
    if (subjectNameWords.length === 0) continue
    if (
      subjectNameWords.some((word) =>
        ['main', 'our', 'primary', 'project', 'that', 'this'].includes(word),
      )
    )
      continue

    const effectiveScopeStart = ['a', 'an', 'the'].includes(words[scopeStart])
      ? scopeStart + 1
      : scopeStart
    if (hasRestrictiveScopeLicenseOnlyTail(words, effectiveScopeStart))
      return true
  }

  return false
}

function hasRestrictiveLicenseOnlyBodySegments(
  segments: string[],
  licenses: LicenseEntry[],
): boolean {
  const aliasesByFirstWord = headerAliasesByFirstWord(
    getHeaderAliases(licenses),
  )
  let previousSegmentCarriesThirdParty = false

  for (const [index, segment] of segments.entries()) {
    const previousSegment = segments[index - 1]
    const words = aliasWords(segment)
    const hasNamedThirdPartyLicenseOnly =
      hasNamedThirdPartyRestrictiveLicenseOnlySegment(segment, words)
    if (hasExplicitProjectRestrictiveCarryBoundary(segment)) return true

    const hasProjectScopedLicenseOnly =
      hasProjectScopedRestrictiveLicenseOnlySegment(segment, words)

    const carriesThirdParty =
      hasInheritedThirdPartyContextSegment(
        segment,
        previousSegment,
        previousSegmentCarriesThirdParty,
        isTransparentLicenseDocumentSegment,
      ) ||
      (previousSegmentCarriesThirdParty &&
        hasCarriedThirdPartyLicenseSubject(segment, previousSegment)) ||
      hasCarriedThirdPartyBodyContext(
        segment,
        previousSegment,
        aliasesByFirstWord,
      ) ||
      hasNamedThirdPartyLicenseOnly ||
      (previousSegmentCarriesThirdParty &&
        hasCarriedThirdPartyRestrictiveLicenseOnlySegment(segment)) ||
      (previousSegmentCarriesThirdParty &&
        hasStandaloneRestrictiveLicenseOnlySegment(segment, true, words))

    if (carriesThirdParty) {
      previousSegmentCarriesThirdParty = true
      continue
    }

    if (
      hasProjectScopedLicenseOnly ||
      hasStandaloneRestrictiveLicenseOnlySegment(segment, true, words)
    )
      return true

    if (hasThirdPartyBodyContextSegment(segment)) {
      previousSegmentCarriesThirdParty = true
    } else if (
      !isTransparentLicenseDocumentSegment(segment) &&
      !(
        previousSegmentCarriesThirdParty &&
        isStandaloneLicenseLabelSegment(segment)
      )
    ) {
      previousSegmentCarriesThirdParty = false
    }
  }

  return false
}

function hasBareNoLicenseMarkerSegment(segment: string): boolean {
  return /^(?:unlicensed|no license|no open source license|not open source|not licensed)$/.test(
    normalizeHeaderLoose(segment),
  )
}

function isThirdPartyNoLicenseMarkerBridgeSegment(segment: string): boolean {
  const words = aliasWords(segment)
  if (
    words.length >= 2 &&
    words.length <= 8 &&
    /^(?:author|authors|component|dependency|homepage|id|library|module|name|package|title|url|version|website)\s*[:：]\s*\S/i.test(
      segment.trim(),
    )
  ) {
    return true
  }
  if (words[0] !== 'see') return false
  if (words.length === 2) {
    return ['below', 'following'].includes(words[1])
  }
  if (words.length === 3) {
    return (
      (['license', 'licenses', 'licence', 'licences'].includes(words[1]) &&
        ['below', 'following'].includes(words[2])) ||
      (words[1] === 'following' &&
        ['license', 'licenses', 'licence', 'licences'].includes(words[2]))
    )
  }
  if (words.length === 4) {
    return (
      words[1] === 'the' &&
      ((['license', 'licenses', 'licence', 'licences'].includes(words[2]) &&
        ['below', 'following'].includes(words[3])) ||
        (words[2] === 'following' &&
          ['license', 'licenses', 'licence', 'licences'].includes(words[3])))
    )
  }
  return false
}

function hasBareNoLicenseMarkerThirdPartyContextSegment(
  segment: string,
): boolean {
  const loose = normalizeHeaderLoose(segment)
  return (
    hasExplicitThirdPartyBodyContextSegment(loose) ||
    /^(?:dependenc(?:y|ies)|components?|modules?|libraries|tools?|assets?|fonts?|plugins?|extensions?|add ons?|addons?)(?: (?:licen[cs]es?|notices?|terms))?$/.test(
      loose,
    )
  )
}

function hasBareNoLicenseMarkerBodySegments(
  segments: string[],
  licenses: LicenseEntry[],
): boolean {
  const aliasesByFirstWord = headerAliasesByFirstWord(
    getHeaderAliases(licenses),
  )
  let previousSegmentCarriesThirdParty = false

  for (const [index, segment] of segments.entries()) {
    const previousSegment = segments[index - 1]
    const hasBareNoLicenseMarker = hasBareNoLicenseMarkerSegment(segment)
    const carriesThirdParty =
      hasInheritedThirdPartyContextSegment(
        segment,
        previousSegment,
        previousSegmentCarriesThirdParty,
        isTransparentLicenseDocumentSegment,
      ) ||
      (previousSegmentCarriesThirdParty &&
        (hasCarriedThirdPartyLicenseSubject(segment, previousSegment) ||
          hasBareNoLicenseMarker ||
          isThirdPartyNoLicenseMarkerBridgeSegment(segment))) ||
      hasCarriedThirdPartyBodyContext(
        segment,
        previousSegment,
        aliasesByFirstWord,
      )

    if (carriesThirdParty) {
      previousSegmentCarriesThirdParty = true
      continue
    }

    if (!previousSegmentCarriesThirdParty && hasBareNoLicenseMarker) {
      return true
    }

    if (hasBareNoLicenseMarkerThirdPartyContextSegment(segment)) {
      previousSegmentCarriesThirdParty = true
    } else if (
      !isTransparentLicenseDocumentSegment(segment) &&
      !(
        previousSegmentCarriesThirdParty &&
        isStandaloneLicenseLabelSegment(segment)
      )
    ) {
      previousSegmentCarriesThirdParty = false
    }
  }

  return false
}

function isStandaloneLicenseLabelSegment(segment: string): boolean {
  const words = aliasWords(segment)
  return words.length === 1 && ['license', 'licence'].includes(words[0])
}

const explicitRestrictiveLicenseScopePattern =
  /^(?:commons clause|licenseref (?:proprietary|closed source|confidential))\b/
const namedLicenseDependencyObjectPattern = new RegExp(
  `^(?:licen[cs]ed )?(?:${thirdPartyTailQualifierPattern} )?(${thirdPartyRestrictionSubjectNounPattern})\\b`,
)

function hasExplicitProjectRestrictiveCarryBoundary(
  segment: string,
  loose = normalizeHeaderLoose(segment),
): boolean {
  loose = loose.replace(/^(?:please )?note that /, '')
  const rightsProjectScope = rightsDenialProjectScope(loose)
  if (rightsProjectScope !== undefined) return rightsProjectScope
  if (
    (hasPermissionRestrictionClauseCue(loose) &&
      coordinatedModalRightsClauseMatch(loose)?.hasProjectRestriction) ||
    (neverProjectRightsPattern.test(loose) &&
      strongProjectSubjectPattern.test(loose))
  )
    return true
  const useClause = useRestrictionClauseSyntax(loose)
  if (useClause?.closedClaim)
    return useClause.current && useClause.strongSubject
  const strongSubject = strongProjectSubjectPattern.exec(loose)
  if (strongSubject?.index === 0) {
    let remaining = loose.split(' ', negatedHeaderPrefixWordLimit + 1)
    if (
      loose.length > headerContextCharacterLimit ||
      remaining.length > negatedHeaderPrefixWordLimit
    ) {
      if (hasProjectRestrictiveBodySegment(segment))
        throw new ClauseAnalysisLimitError()
      remaining = []
    }
    while (remaining.length > 0) {
      const ownWords = licenseWordsBeforeIndependentClause(remaining)
      const ownStatement = ownWords.join(' ')
      const statementSubject = strongProjectSubjectPattern.exec(ownStatement)
      if (statementSubject?.index === 0) {
        const predicateIndex = statementSubject[0].split(' ').length
        const licenseIndex =
          ownWords[predicateIndex] === 's' ? predicateIndex + 1 : predicateIndex
        const licenseStateStart = ['license', 'licence'].includes(
          ownWords[licenseIndex],
        )
          ? licenseIndex + 1
          : predicateIndex
        const licenseStateIndex = useRestrictionStateIndex(
          ownWords,
          licenseStateStart,
        )
        const licenseStateScopeIndex = ['a', 'an', 'the'].includes(
          ownWords[licenseStateIndex],
        )
          ? licenseStateIndex + 1
          : licenseStateIndex
        const licenseObjectIndex =
          licenseOnlyScopeStartAfterUnderWith(ownWords, licenseStateIndex) ??
          projectThirdPartyObjectVerbEnd(ownWords, licenseStateIndex)
        const licenseScopeIndex =
          licenseObjectIndex === undefined
            ? undefined
            : ['a', 'an', 'the'].includes(ownWords[licenseObjectIndex])
              ? licenseObjectIndex + 1
              : licenseObjectIndex
        const hasRestrictiveLicenseScopeAt = (
          scopeIndex: number,
          scope = ownWords.slice(scopeIndex).join(' '),
        ): boolean => {
          const name = explicitRestrictiveLicenseScopePattern.exec(scope)
          if (!name) return false
          let nameWords = name[0].split(' ').length
          const strict = normalizeStrict(
            segment.replace(/\+/g, ' plus '),
          ).replace(/<year>(?:\s*[-,]\s*<year>)*/g, '<year>')
          const spans = [...strict.matchAll(/[a-z0-9<>]+/g)]
          const originalWords = aliasWords(segment)
          const scopeStart =
            originalWords.length - remaining.length + scopeIndex
          if (spans.length !== originalWords.length || !spans[scopeStart])
            return true
          let identifierAvailable = true
          // Identifier suffixes are not dependency nouns separated by whitespace.
          if (name[0].startsWith('licenseref ')) {
            const identifier = /^licenseref-[a-z0-9.-]+/.exec(
              strict.slice(spans[scopeStart].index),
            )
            identifierAvailable = identifier !== null
            if (identifier) nameWords = aliasWords(identifier[0]).length
          }
          const object = namedLicenseDependencyObjectPattern.exec(
            ownWords.slice(scopeIndex + nameWords).join(' '),
          )
          if (!object) return true
          if (!identifierAvailable) throw new ClauseAnalysisLimitError()
          const nounIndex =
            scopeStart +
            nameWords +
            object[0].split(' ').length -
            object[1].split(' ').length
          const previous = spans[nounIndex - 1]
          const noun = spans[nounIndex]
          return (
            !previous ||
            !noun ||
            !/^\s+$/.test(
              strict.slice(previous.index + previous[0].length, noun.index),
            )
          )
        }
        const currentStatement =
          !['was', 'were', 'had'].includes(ownWords[licenseStateStart]) &&
          !hasUnassertedLicenseStatementContext(ownStatement) &&
          !historicalPassiveRestrictionContextPattern.test(ownStatement) &&
          !hasHistoricalLicenseLabelContext(ownStatement)
        const licenseHeader = cloneLicenseHeaderPattern().exec(ownStatement)
        const headerPrefix = licenseHeader
          ? ownStatement.slice(0, licenseHeader.index).trim()
          : ''
        const directLicenseHeader =
          currentStatement &&
          licenseHeader !== null &&
          (licenseHeader.index === 0 ||
            headerPrefix === ownWords.slice(0, licenseStateIndex).join(' ') ||
            hasStrongProjectSubjectHeaderContext(headerPrefix)) &&
          hasRestrictiveLicenseScopeAt(
            aliasWords(
              ownStatement.slice(
                0,
                licenseHeader.index + licenseHeader[0].length,
              ),
            ).length,
            ownStatement.slice(licenseHeader.index + licenseHeader[0].length),
          )
        // Only predicates attached to this subject can clear third-party scope.
        if (
          currentStatement &&
          (projectOwnedRestrictiveStatePattern.exec(ownStatement)?.index ===
            0 ||
            projectOwnedRestrictiveUseLimitPattern.exec(ownStatement)?.index ===
              0 ||
            projectOwnedNoLicensePattern.exec(ownStatement)?.index === 0 ||
            (ownStatement.search(projectUnlicensedStatePattern) === 0 &&
              hasProjectUnlicensedStateInText(segment, loose)) ||
            hasDirectProjectAllRightsReserved(ownStatement) ||
            hasPermissionRequiredRestrictionAt(ownWords, 0) ||
            hasSourceDisclosureRequirementAt(ownWords, 0) ||
            directLicenseHeader ||
            hasRestrictiveScopeLicenseOnlyTail(
              ownWords,
              licenseStateScopeIndex,
              false,
            ) ||
            (licenseScopeIndex !== undefined &&
              (hasRestrictiveScopeLicenseOnlyTail(
                ownWords,
                licenseScopeIndex,
                false,
              ) ||
                hasRestrictiveLicenseScopeAt(licenseScopeIndex))) ||
            hasLicensedPurposeRestriction(ownStatement, true) ||
            isRestrictiveModalProhibitionAt(ownWords, predicateIndex) ||
            isRestrictiveCannotProhibitionAt(ownWords, predicateIndex) ||
            isRestrictivePermissionDenialAt(
              ownWords,
              predicateIndex,
              ownStatement,
            )) &&
          hasProjectRestrictiveBodySegment(ownStatement)
        )
          return true
      }
      if (
        ownWords.length === remaining.length ||
        hasUnassertedLicenseStatementContext(ownStatement) ||
        licenseDeclarationClaimPrefixPattern.test(ownStatement)
      )
        break
      remaining = remaining.slice(ownWords.length + 1)
    }
  }
  if (useClause?.qualified) return false
  if (useClause?.current && useClause.strongSubject) return true
  if (hasLicensedPurposeRestriction(loose, true)) return true
  const hasProjectSubject =
    /\b(?:(?:this|the|our) (?:project|codebase|repository|repo|file|source file)|(?:these|those) files|(?:main|primary) (?:project )?(?:source|code|repository|repo|files|file|source file))\b/.test(
      loose,
    )
  if (hasProjectSubject)
    return (
      noGrantRestrictiveTailPattern.test(loose) ||
      hasProjectRestrictiveBodySegment(segment) ||
      hasExclusivePermittedUseRestriction(loose) ||
      hasRightsReservedRestrictionTail(segment)
    )

  const projectNoticeIndex = loose.search(/\bproject notice\b/)
  return (
    projectNoticeIndex >= 0 &&
    hasStandaloneRestrictiveLicenseOnlySegment(
      loose.slice(projectNoticeIndex),
      false,
    )
  )
}

function hasExplicitProjectLicenseHeaderBoundary(segment: string): boolean {
  const loose = normalizeHeaderLoose(segment).replace(
    /^(?:please )?note that /,
    '',
  )
  if (strongProjectSubjectPattern.exec(loose)?.index !== 0) return false
  if (licenseDeclarationClaimPrefixPattern.test(loose)) return false
  const bounded = loose.slice(0, headerContextCharacterLimit)
  for (const header of bounded.matchAll(cloneLicenseHeaderPattern())) {
    const context = (
      header.index === 0 ? header[0] : bounded.slice(0, header.index)
    )
      .replace(/\b(?:now|currently|presently)\b/g, ' ')
      .replace(/ +/g, ' ')
      .trim()
    const subject = strongProjectSubjectPattern.exec(context)
    if (subject?.index !== 0) continue
    if (
      hasHistoricalLicenseLabelContext(context) ||
      historicalPassiveRestrictionContextPattern.test(context)
    )
      continue
    const words = context.split(' ')
    const predicateIndex = subject[0].split(' ').length
    const licenseIndex =
      words[predicateIndex] === 's' ? predicateIndex + 1 : predicateIndex
    const stateStart = ['license', 'licence'].includes(words[licenseIndex])
      ? licenseIndex + 1
      : predicateIndex
    if (['was', 'were', 'had'].includes(words[stateStart])) continue
    if (
      useRestrictionStateIndex(words, stateStart) !== words.length &&
      strongProjectSubjectHeaderContextPattern.exec(context)?.index !== 0
    )
      continue
    const inputWords = wordsAfterHeaderMatch(
      bounded,
      header.index + header[0].length,
    )
    if (!hasPotentialHeaderAlias(inputWords, projectUnlicensedGrantAliasWords))
      continue
    if (
      loose.length > headerContextCharacterLimit ||
      loose.split(' ', negatedHeaderPrefixWordLimit + 1).length >
        negatedHeaderPrefixWordLimit
    )
      throw new ClauseAnalysisLimitError()
    let statement = loose
    let scanned = 0
    for (const boundary of segment.matchAll(
      licenseRestrictionClauseBoundaryPattern,
    )) {
      if (scanned++ >= licenseRestrictionClauseScanLimit)
        throw new ClauseAnalysisLimitError()
      if (!/^(?:but|however|yet)$/.test(normalizeHeaderLoose(boundary[0])))
        continue
      const tail = segment.slice(boundary.index + boundary[0].length)
      const tailLoose = normalizeHeaderLoose(tail)
      if (
        immediateRestrictionConditionPattern.test(tailLoose) &&
        !/^(?:only|even)\b/.test(tailLoose) &&
        hasCompletedUseConditionMainClause(tail, tailLoose)
      ) {
        statement = normalizeHeaderLoose(
          segment.slice(0, boundary.index),
        ).replace(/^(?:please )?note that /, '')
        break
      }
    }
    if (
      hasUnassertedLicenseStatementContext(
        statement.replace(/\b(?:but|however|yet)\b/g, ' '),
      ) ||
      hasHistoricalLicenseLabelContext(statement) ||
      historicalPassiveRestrictionContextPattern.test(statement) ||
      /\b(?:in the past|until now|until recently)\b/.test(statement)
    )
      return false
    if (
      !hasNegatedLicenseHeaderContext(
        statement,
        header.index,
        projectUnlicensedGrantAliasWords,
      )
    )
      return true
  }
  return false
}

function hasInheritedThirdPartyContextSegment(
  segment: string,
  previousSegment: string | undefined,
  previousSegmentCarriesThirdParty: boolean,
  isTransparentSegment: (segment: string) => boolean,
): boolean {
  return (
    previousSegmentCarriesThirdParty &&
    !hasExplicitProjectRestrictiveCarryBoundary(segment) &&
    !hasExplicitProjectRestrictiveContinuationSegment(segment, true) &&
    (!previousSegment ||
      isTransparentSegment(previousSegment) ||
      (useRestrictionClauseSyntax(normalizeHeaderLoose(previousSegment))
        ?.strongSubject === false &&
        !hasExplicitProjectLicenseHeaderBoundary(segment)))
  )
}

function hasProjectRestrictiveBodySegments(
  segments: string[],
  licenses: LicenseEntry[],
  initialThirdPartyContext = false,
  declaredIds?: Set<string>,
  checkCopyrightNotices = false,
): boolean {
  segments = licenseRestrictionScopeSegments(segments)
  const aliasesByFirstWord = headerAliasesByFirstWord(
    getHeaderAliases(licenses),
  )
  let previousSegmentCarriesThirdParty = initialThirdPartyContext

  for (const [index, segment] of segments.entries()) {
    const previousSegment = segments[index - 1]
    if (hasExplicitProjectRestrictiveCarryBoundary(segment)) return true

    if (isDeclaredSourceDistributionSummary(segment, declaredIds)) {
      previousSegmentCarriesThirdParty = false
      continue
    }

    const carriesThirdParty =
      hasInheritedThirdPartyContextSegment(
        segment,
        previousSegment,
        previousSegmentCarriesThirdParty,
        isTransparentLicenseBodySegment,
      ) ||
      (previousSegmentCarriesThirdParty &&
        hasCarriedThirdPartyLicenseSubject(segment, previousSegment)) ||
      (previousSegmentCarriesThirdParty &&
        hasCarriedThirdPartyRestrictiveContinuationSegment(
          segment,
          previousSegment,
        )) ||
      hasCarriedThirdPartyBodyContext(
        segment,
        previousSegment,
        aliasesByFirstWord,
      )
    if (carriesThirdParty) {
      previousSegmentCarriesThirdParty = true
      continue
    }

    if (isPermissiveRightsReservedCopyrightSegment(segments, index)) {
      previousSegmentCarriesThirdParty = false
      continue
    }

    if (
      !previousSegmentCarriesThirdParty &&
      ((checkCopyrightNotices &&
        hasRestrictiveCopyrightNoticePrefix(segment)) ||
        hasProjectRestrictiveBodySegment(segment, true) ||
        hasRightsReservedRestrictionTail(segment))
    )
      return true

    if (hasProjectRestrictiveBodySegment(segment)) return true

    if (hasThirdPartyBodyContextSegment(segment)) {
      previousSegmentCarriesThirdParty = true
    } else if (
      !isTransparentLicenseBodySegment(segment) &&
      !(
        previousSegmentCarriesThirdParty &&
        isStandaloneLicenseLabelSegment(segment)
      )
    ) {
      previousSegmentCarriesThirdParty = false
    }
  }

  return false
}

function bodyTextSegmentsAfterWordPrefix(
  text: string,
  prefixLength: number,
): string[] {
  return bodySegmentsAfterWordPrefix(
    wrappedRestrictionTailSegments(text),
    prefixLength,
  )
}

function bodySegmentsAfterWordPrefix(
  segments: string[],
  prefixLength: number,
): string[] {
  const tailSegments: string[] = []
  let seenWords = 0

  for (const segment of segments) {
    const words = aliasWords(segment)
    if (words.length === 0) continue

    const nextSeenWords = seenWords + words.length
    if (nextSeenWords <= prefixLength) {
      seenWords = nextSeenWords
      continue
    }

    if (seenWords >= prefixLength) {
      tailSegments.push(segment)
    } else {
      const tailWords = words.slice(prefixLength - seenWords)
      if (tailWords.length > 0) tailSegments.push(tailWords.join(' '))
    }
    seenWords = nextSeenWords
  }

  return tailSegments
}

function hasRightsReservedRestrictionTail(segment: string): boolean {
  const loose = normalizeHeaderLoose(segment)
  if (
    isGrantRestrictionQuestion(segment, loose) ||
    hasThirdPartyBodyContextSegment(loose) ||
    /\b(?:bundled|vendored|external|included|third party|third-party)\b/.test(
      loose,
    )
  )
    return false

  return hasRestrictiveRightsReservedPhrase(loose)
}

function supportedLicenseBodyTailSegments(
  segments: string[],
  licenses: LicenseEntry[],
  totalBudget: FullLicensePrefixTotalBudget,
): string[] | undefined {
  const text = segments.join(String.fromCharCode(10))
  const words = aliasWords(text)
  if (words.length > maxFullLicensePrefixBodyWords) return undefined
  let consumedWords = 0

  while (
    consumedWords < words.length &&
    totalBudget.anchorChecks <= maxTotalFullLicensePrefixAnchorChecks
  ) {
    let longestPrefixEnd = consumedWords
    for (const entry of licenses) {
      if (totalBudget.anchorChecks > maxTotalFullLicensePrefixAnchorChecks)
        break
      const prefixEnd = matchFullLicensePrefixWords(
        words,
        licenseEntryWords(entry),
        consumedWords,
        0,
        fullLicensePrefixBudget(licenses, totalBudget),
      )
      if (prefixEnd !== undefined && prefixEnd > longestPrefixEnd) {
        longestPrefixEnd = prefixEnd
      }
    }
    if (longestPrefixEnd === consumedWords) break
    consumedWords = longestPrefixEnd
  }

  if (consumedWords === 0) return undefined
  if (consumedWords >= words.length) return []
  // Keep boundaries already established before canonical bodies were removed.
  return bodySegmentsAfterWordPrefix(segments, consumedWords)
}

function projectTailSegmentsAfterThirdPartyFullLicenseBody(
  segments: string[],
  licenses: LicenseEntry[],
):
  | {
      hasProjectRestrictiveThirdPartyBody: boolean
      segments: string[]
    }
  | undefined {
  const thirdPartySplit = splitBeforeThirdPartyFullLicenseBody(
    segments.join(String.fromCharCode(10, 10)),
    licenses,
  )
  if (!thirdPartySplit) return undefined

  return {
    hasProjectRestrictiveThirdPartyBody:
      hasStrongProjectOwnedRestrictiveBodySegments(
        bodyTextSegments(thirdPartySplit.thirdPartyBody),
      ),
    segments: bodyTextSegments(thirdPartySplit.projectBody),
  }
}

function hasRestrictiveFullBodyTailSegments(
  segments: string[],
  aliases: HeaderAlias[],
  aliasesByFirstWord: Map<string, HeaderAlias[]>,
  licenseAliasWords: string[][],
  allowBareRestrictiveTail = false,
  initialThirdPartyContext = false,
  declaredIds?: Set<string>,
  bodyIdentity?: FullBodyLicenseIdentity,
): boolean {
  segments = licenseRestrictionScopeSegments(segments)
  // An external body's license is not the project's declared identity.
  if (
    !initialThirdPartyContext &&
    bodyIdentity !== undefined &&
    hasNegatedProjectBodyLicenseContext(
      segments.join('\n\n'),
      bodyIdentity,
      aliases,
      licenseAliasWords,
    )
  )
    return true

  let previousSegmentEnablesContinuation = true
  let previousSegmentCarriesThirdParty = initialThirdPartyContext

  for (let index = 0; index < segments.length; index += 1) {
    let segment = segments[index]
    const looseSegment = normalizeHeaderLoose(segment)
    const previousSegment = segments[index - 1]
    if (hasExplicitProjectRestrictiveCarryBoundary(segment, looseSegment))
      return true

    if (isDeclaredSourceDistributionSummary(segment, declaredIds)) {
      previousSegmentEnablesContinuation = true
      previousSegmentCarriesThirdParty = false
      continue
    }

    const carriesThirdParty =
      hasInheritedThirdPartyContextSegment(
        segment,
        previousSegment,
        previousSegmentCarriesThirdParty,
        isTransparentLicenseBodySegment,
      ) ||
      (previousSegmentCarriesThirdParty &&
        hasCarriedThirdPartyLicenseSubject(segment, previousSegment)) ||
      (previousSegmentCarriesThirdParty &&
        hasCarriedThirdPartyRestrictiveContinuationSegment(
          segment,
          previousSegment,
        )) ||
      hasCarriedThirdPartyBodyContext(
        segment,
        previousSegment,
        aliasesByFirstWord,
      )
    if (carriesThirdParty) {
      previousSegmentEnablesContinuation = false
      previousSegmentCarriesThirdParty = true
      continue
    }
    if (hasThirdPartyLicenseBodySegment(segment, aliasesByFirstWord)) {
      if (
        hasRestrictiveProjectLicenseHeaderBody(
          segment,
          aliases,
          licenseAliasWords,
        ) ||
        hasRestrictiveBareLicenseBody(
          segment,
          aliasesByFirstWord,
          licenseAliasWords,
        )
      ) {
        return true
      }
      previousSegmentEnablesContinuation = false
      previousSegmentCarriesThirdParty = true
      continue
    }

    const restrictionContext = licenseRestrictionClauseContext(segment)
    if (
      !(restrictionContext === segment
        ? looseSegment
        : normalizeHeaderLoose(restrictionContext))
    )
      continue
    segment = restrictionContext

    if (isPermissiveRightsReservedCopyrightSegment(segments, index)) {
      previousSegmentEnablesContinuation = false
      previousSegmentCarriesThirdParty = false
      continue
    }

    if (
      !previousSegmentCarriesThirdParty &&
      (hasProjectRestrictiveBodySegment(segment, allowBareRestrictiveTail) ||
        hasRightsReservedRestrictionTail(segment))
    )
      return true

    const restrictiveContinuation = hasRestrictiveContinuationSegment(segment)
    const explicitProjectRestriction =
      hasExplicitProjectRestrictiveContinuationSegment(segment)
    const carriedThirdPartyRestriction =
      previousSegmentCarriesThirdParty &&
      hasCarriedThirdPartyRestrictiveContinuationSegment(
        segment,
        previousSegment,
      )
    if (
      previousSegmentCarriesThirdParty &&
      ((restrictiveContinuation && !explicitProjectRestriction) ||
        carriedThirdPartyRestriction)
    ) {
      previousSegmentCarriesThirdParty = true
      continue
    }
    if (
      (previousSegmentEnablesContinuation &&
        hasRestrictiveSegmentContinuationTail(segment)) ||
      (restrictiveContinuation &&
        (explicitProjectRestriction ||
          hasStandaloneRestrictiveScopeSegment(segment)))
    ) {
      return true
    }

    const cleanLicenseSegment = hasCleanNamedLicenseSegment(
      segment,
      aliases,
      aliasesByFirstWord,
      licenseAliasWords,
    )
    const headerWords = wordsAfterLicenseHeader(segment, licenseAliasWords)
    const projectScopedHeader =
      headerWords !== undefined &&
      hasProjectLicenseHeaderContext(segment, licenseAliasWords)
    const hasRestrictiveBody = headerWords
      ? matchesRestrictiveNamedBody(
          headerWords,
          aliases,
          licenseAliasWords,
          projectScopedHeader,
        )
      : hasRestrictiveBareLicenseBody(
          segment,
          aliasesByFirstWord,
          licenseAliasWords,
        )
    if (hasRestrictiveBody) return true

    if (cleanLicenseSegment) {
      previousSegmentEnablesContinuation = true
      previousSegmentCarriesThirdParty = false
    } else if (hasThirdPartyBodyContextSegment(segment)) {
      previousSegmentEnablesContinuation = false
      previousSegmentCarriesThirdParty = true
    } else if (
      !isTransparentLicenseBodySegment(segment) &&
      !(
        previousSegmentCarriesThirdParty &&
        isStandaloneLicenseLabelSegment(segment)
      )
    ) {
      previousSegmentEnablesContinuation = false
      previousSegmentCarriesThirdParty = false
    }
  }

  return false
}

const copyrightOwnerFieldWords = [
  '[name of copyright owner]',
  '<owner>',
  '<name of author>',
  '<copyright holder>',
  '<copyright holders>',
  '<copyright holder(s)>',
  '<owner organization name>',
].map(aliasWords)

function fullLicenseCopyrightField(
  words: string[],
  start: number,
): { end: number; hasOwner: boolean } | undefined {
  if (words[start - 1] !== 'copyright') return undefined
  const yearIndex = words[start] === 'c' ? start + 1 : start
  if (words[yearIndex] !== '<year>' && words[yearIndex] !== 'yyyy')
    return undefined
  const ownerStart = yearIndex + 1
  const owner = copyrightOwnerFieldWords.find((field) =>
    matchesWordsAt(words, ownerStart, field),
  )
  return { end: ownerStart + (owner?.length ?? 0), hasOwner: Boolean(owner) }
}

function matchFullLicensePrefixWords(
  bodyWords: string[],
  licenseWords: string[],
  bodyIndex: number,
  licenseIndex: number,
  budget: FullLicensePrefixBudget,
  stopLicenseIndex = licenseWords.length,
): number | undefined {
  while (licenseIndex < stopLicenseIndex) {
    const copyrightField = fullLicenseCopyrightField(licenseWords, licenseIndex)
    // Check the entire field even when its literal year already matches.
    if (
      !copyrightField &&
      bodyWords[bodyIndex] === licenseWords[licenseIndex]
    ) {
      bodyIndex += 1
      licenseIndex += 1
      continue
    }

    if (!copyrightField) return undefined

    const nextLicenseIndex = copyrightField.end
    if (nextLicenseIndex >= stopLicenseIndex) {
      return nextLicenseIndex === stopLicenseIndex &&
        isCompleteCanonicalCopyrightField(
          bodyWords.slice(bodyIndex).join(' '),
          copyrightField.hasOwner,
          budget.aliases,
          budget.allowCopyrightRestrictions,
        )
        ? bodyWords.length
        : undefined
    }
    const nextLicenseWord = licenseWords[nextLicenseIndex]
    let fieldCharacters = 'copyright'.length
    for (
      let nextBodyIndex = bodyIndex;
      nextBodyIndex < bodyWords.length;
      nextBodyIndex += 1
    ) {
      if (nextBodyIndex > bodyIndex)
        fieldCharacters += bodyWords[nextBodyIndex - 1].length + 1
      if (fieldCharacters > headerContextCharacterLimit) return undefined
      budget.anchorChecks += 1
      if (budget.totalBudget) budget.totalBudget.anchorChecks += 1
      if (budget.anchorChecks > maxFullLicensePrefixAnchorChecks)
        return undefined
      if (
        budget.totalBudget &&
        budget.totalBudget.anchorChecks > maxTotalFullLicensePrefixAnchorChecks
      )
        return undefined
      if (bodyWords[nextBodyIndex] !== nextLicenseWord) continue
      if (
        !isCompleteCanonicalCopyrightField(
          bodyWords.slice(bodyIndex, nextBodyIndex).join(' '),
          copyrightField.hasOwner,
          budget.aliases,
          budget.allowCopyrightRestrictions,
        )
      )
        continue
      const matchedLength = matchFullLicensePrefixWords(
        bodyWords,
        licenseWords,
        nextBodyIndex,
        nextLicenseIndex,
        budget,
        stopLicenseIndex,
      )
      if (matchedLength !== undefined) return matchedLength
    }
    return undefined
  }

  return bodyIndex
}

function fullLicensePrefixWordLength(
  bodyWords: string[],
  licenseWords: string[],
  budget: FullLicensePrefixBudget,
): number | undefined {
  if (bodyWords.length > maxFullLicensePrefixBodyWords) return undefined
  return matchFullLicensePrefixWords(bodyWords, licenseWords, 0, 0, budget)
}

function hasDeclaredSpdxBodyTextWithRestrictiveTail(
  input: string,
  spdxIds: Set<string>,
  licenses: LicenseEntry[],
  licenseById: Map<string, LicenseEntry>,
  gnuEvidence?: GnuBodyProjectEvidence,
): boolean {
  const body = bodyWithoutSpdxLines(input)
  if (!body) return false

  const bodyWords = aliasWords(body)
  const aliases = getHeaderAliases(licenses)
  const licenseAliasWords = aliases.map((alias) => alias.words)
  const aliasesByFirstWord = headerAliasesByFirstWord(aliases)
  const totalBudget: FullLicensePrefixTotalBudget = { anchorChecks: 0 }
  const bodyIdentity = fullBodyLicenseIdentityResolver(
    input,
    licenses,
    gnuEvidence,
  )
  for (const entry of declaredSpdxBodyEntries(spdxIds, licenseById)) {
    const licenseWords = licenseEntryWords(entry)
    const prefixLength = fullLicensePrefixWordLength(
      bodyWords,
      licenseWords,
      fullLicensePrefixBudget(licenses, totalBudget),
    )
    if (prefixLength === undefined || prefixLength >= bodyWords.length) continue

    let tailSegments = bodyTextSegmentsAfterWordPrefix(body, prefixLength)
    const thirdPartyTail = projectTailSegmentsAfterThirdPartyFullLicenseBody(
      tailSegments,
      licenses,
    )
    if (thirdPartyTail) {
      if (thirdPartyTail.hasProjectRestrictiveThirdPartyBody) return true
      if (thirdPartyTail.segments.length === 0) continue
      tailSegments = thirdPartyTail.segments
    }
    const supportedBodyTailSegments = supportedLicenseBodyTailSegments(
      tailSegments,
      licenses,
      totalBudget,
    )
    if (supportedBodyTailSegments) {
      if (supportedBodyTailSegments.length === 0) continue
      tailSegments = supportedBodyTailSegments
    }

    if (
      hasRestrictiveFullBodyTailSegments(
        tailSegments,
        aliases,
        aliasesByFirstWord,
        licenseAliasWords,
        true,
        false,
        spdxIds,
        bodyIdentity(entry),
      )
    )
      return true
  }
  return false
}

function hasContainedDeclaredSpdxBodyWithRestrictiveTail(
  input: string,
  spdxIds: Set<string>,
  licenses: LicenseEntry[],
  licenseById: Map<string, LicenseEntry>,
  gnuEvidence?: GnuBodyProjectEvidence,
): boolean {
  const body = bodyWithoutSpdxLines(input)
  if (!body) return false

  const aliases = getHeaderAliases(licenses)
  const licenseAliasWords = aliases.map((alias) => alias.words)
  const aliasesByFirstWord = headerAliasesByFirstWord(aliases)
  const totalBudget: FullLicensePrefixTotalBudget = { anchorChecks: 0 }
  const lineStarts = lineStartIndexes(body)
  const bodyIdentity = fullBodyLicenseIdentityResolver(
    input,
    licenses,
    gnuEvidence,
  )
  for (const entry of declaredSpdxBodyEntries(spdxIds, licenseById)) {
    const match = containedSupportedFullLicenseAnchor(
      body,
      entry,
      fullLicensePrefixBudget(licenses, totalBudget),
      lineStarts,
    )
    if (!match) continue

    const prefixSegments = bodyTextSegments(body.slice(0, match.start)).filter(
      Boolean,
    )
    const hasProjectHeading = prefixSegments.some((segment) =>
      isNonrestrictiveLicenseHeadingPrefix(segment),
    )
    const initialThirdPartyContext =
      !hasProjectHeading &&
      prefixSegments.some((segment) => hasThirdPartyBodyContextSegment(segment))

    let tailSegments = match.tailSegments
    const thirdPartyTail = projectTailSegmentsAfterThirdPartyFullLicenseBody(
      tailSegments,
      licenses,
    )
    if (thirdPartyTail) {
      if (thirdPartyTail.hasProjectRestrictiveThirdPartyBody) return true
      if (thirdPartyTail.segments.length === 0) continue
      tailSegments = thirdPartyTail.segments
    }
    const supportedBodyTailSegments = supportedLicenseBodyTailSegments(
      tailSegments,
      licenses,
      totalBudget,
    )
    if (supportedBodyTailSegments) {
      if (supportedBodyTailSegments.length === 0) continue
      tailSegments = supportedBodyTailSegments
    }

    if (
      hasProjectRestrictiveBodySegments(
        tailSegments,
        licenses,
        initialThirdPartyContext,
        spdxIds,
      ) ||
      hasRestrictiveFullBodyTailSegments(
        tailSegments,
        aliases,
        aliasesByFirstWord,
        licenseAliasWords,
        true,
        initialThirdPartyContext,
        spdxIds,
        bodyIdentity(entry),
      )
    )
      return true
  }
  return false
}

function hasSupportedBodyTextWithRestrictiveTail(
  input: string,
  licenses: LicenseEntry[],
  gnuEvidence?: GnuBodyProjectEvidence,
): boolean {
  const body = bodyWithoutSpdxLines(input)
  if (!body) return false

  const bodyWords = aliasWords(body)
  const aliases = getHeaderAliases(licenses)
  const licenseAliasWords = aliases.map((alias) => alias.words)
  const aliasesByFirstWord = headerAliasesByFirstWord(aliases)
  const totalBudget: FullLicensePrefixTotalBudget = { anchorChecks: 0 }
  const bodyIdentity = fullBodyLicenseIdentityResolver(
    input,
    licenses,
    gnuEvidence,
  )
  for (const entry of licenses) {
    const licenseWords = licenseEntryWords(entry)
    const prefixLength = fullLicensePrefixWordLength(
      bodyWords,
      licenseWords,
      fullLicensePrefixBudget(licenses, totalBudget),
    )
    if (prefixLength === undefined || prefixLength >= bodyWords.length) continue

    let tailSegments = bodyTextSegmentsAfterWordPrefix(body, prefixLength)
    const supportedBodyTailSegments = supportedLicenseBodyTailSegments(
      tailSegments,
      licenses,
      totalBudget,
    )
    if (supportedBodyTailSegments) {
      if (supportedBodyTailSegments.length === 0) continue
      tailSegments = supportedBodyTailSegments
    }

    if (
      hasRestrictiveFullBodyTailSegments(
        tailSegments,
        aliases,
        aliasesByFirstWord,
        licenseAliasWords,
        true,
        false,
        undefined,
        bodyIdentity(entry),
      )
    )
      return true
  }
  return false
}

function hasSupportedBodyTextWithSpdxLikeTail(
  input: string,
  licenses: LicenseEntry[],
  knownIds: Set<string>,
): boolean {
  const body = bodyWithoutInactiveRestrictiveLicenseLabelValueDeclarations(
    bodyWithoutSpdxLines(input, knownIds),
  )
  if (!body) return false

  const bodyWords = aliasWords(body)
  const totalBudget: FullLicensePrefixTotalBudget = { anchorChecks: 0 }
  for (const entry of licenses) {
    const prefixLength = fullLicensePrefixWordLength(
      bodyWords,
      licenseEntryWords(entry),
      fullLicensePrefixBudget(licenses, totalBudget),
    )
    if (prefixLength === undefined || prefixLength >= bodyWords.length) continue

    let tailSegments = bodyTextSegmentsAfterWordPrefix(body, prefixLength)
    const supportedBodyTailSegments = supportedLicenseBodyTailSegments(
      tailSegments,
      licenses,
      totalBudget,
    )
    if (supportedBodyTailSegments) {
      if (supportedBodyTailSegments.length === 0) continue
      tailSegments = supportedBodyTailSegments
    }

    if (
      hasUndeclaredSpdxLikeBodyDeclaration(
        tailSegments.join(String.fromCharCode(10)),
        new Set([entry.licenseId]),
        knownIds,
      )
    )
      return true
  }
  return false
}

const projectBodyStatementBoundaryPattern = new RegExp(
  `^${projectOwnedLicenseLabelSubjectPattern}(?:$| (?:is|are|was|were|has|have|had|remains|remain|uses|use|requires|require|must|shall)(?: |$))`,
)

const wrappedNoticeScopeObjectPattern =
  '(?:(?:all|any|each|every|the) )?(?:(?:source|binary|distributed|modified|unmodified) )?(?:cop(?:y|ies)|files?|distributions?|materials?|documentation|software)'
const wrappedNoticeQualifierPattern = `(?:in|on|with|for|of|to) ${wrappedNoticeScopeObjectPattern}`
const wrappedNoticeNominalTailPattern = new RegExp(
  `^(?:(?:retention|preservation|inclusion)(?: ${wrappedNoticeQualifierPattern})?|${wrappedNoticeQualifierPattern})?$`,
)
const wrappedNoticeStatePattern =
  '(?:retained|preserved|included|kept|intact|unchanged|optional|required)'
const wrappedNoticeStateTailPattern = `(?:not )?${wrappedNoticeStatePattern}(?: (?:intact|unchanged|verbatim))?`
const wrappedNoticePerfectPredicatePattern = `(?:been ${wrappedNoticeStateTailPattern}|remained (?:intact|unchanged))`
const wrappedNoticeBasePredicatePattern = `(?:be ${wrappedNoticeStateTailPattern}|remain (?:intact|unchanged)|have ${wrappedNoticePerfectPredicatePattern})`
const wrappedNoticePredicatePattern = `(?:(?:can|could|may|might|must|shall|should|will|would) (?:(?:not|always|still) )?${wrappedNoticeBasePredicatePattern}|(?:is|are|was|were) ${wrappedNoticeStateTailPattern}|(?:has|have|had) ${wrappedNoticePerfectPredicatePattern}|remains? (?:intact|unchanged)|appl(?:y|ies) to ${wrappedNoticeScopeObjectPattern})(?: ${wrappedNoticeQualifierPattern})?`
const wrappedNoticeRelativeTailPattern = new RegExp(
  `^(?:that|which) ${wrappedNoticePredicatePattern}(?: (?:and|or) (?:${wrappedNoticePredicatePattern}|(?:${wrappedNoticeBasePredicatePattern}|${wrappedNoticeStateTailPattern})(?: ${wrappedNoticeQualifierPattern})?))*$`,
)

function hasWrappedNoticeRequirementContinuation(
  segment: string,
  restrictivePrefix: string,
): boolean {
  if (!hasPermissionRequiredRestrictionAt(aliasWords(restrictivePrefix), 0))
    return false
  const words = aliasWords(segment)
  const objectIndex = words.findIndex(
    (word, index) =>
      /^(?:permissions?|licen[cs]es?|agreements?)$/.test(word) &&
      isPermissionNoticeReferenceAt(words, index),
  )
  if (objectIndex < 0) return false
  const noticeIndex = words.findIndex(
    (word, index) => index > objectIndex && permissionNoticeWords.has(word),
  )
  const noticeTail = words.slice(noticeIndex + 1)
  const relativeIndex = noticeTail.findIndex((word) =>
    ['that', 'which'].includes(word),
  )
  const nominalWords =
    relativeIndex < 0 ? noticeTail : noticeTail.slice(0, relativeIndex)
  // Only a recognized complete noun phrase may erase an existing restriction.
  return (
    wrappedNoticeNominalTailPattern.test(nominalWords.join(' ')) &&
    (relativeIndex < 0 ||
      wrappedNoticeRelativeTailPattern.test(
        noticeTail.slice(relativeIndex).join(' '),
      ))
  )
}

function hasWrappedUnlicensedStateQualification(
  segment: string,
  prefix: string,
): boolean {
  return (
    hasProjectUnlicensedStateInText(prefix) &&
    !hasProjectUnlicensedStateInText(segment)
  )
}

function hasWrappedScopedLicenseSubject(
  prefix: string,
  continuation: string,
): boolean {
  const loose = normalizeHeaderLoose(prefix)
  const nextLoose = normalizeHeaderLoose(continuation)
  let subject = loose.replace(/ (?:of|for|(?:used )?by)$/, '')
  if (/^by\b/.test(nextLoose)) subject = subject.replace(/ used$/, '')
  return (
    (/\b(?:of|for|by)$/.test(loose) || /^(?:of|for|by)\b/.test(nextLoose)) &&
    (isScopedAwayLicenseHeaderContext(subject) ||
      isThirdPartyOwnedHeaderContext(subject))
  )
}

function hasWrappedProjectLicenseRequirementQualification(
  segment: string,
  restrictivePrefix: string,
): boolean {
  const prefixWords = aliasWords(restrictivePrefix)
  const subject = projectAdditionalLicenseRequirementPattern.exec(
    prefixWords.join(' '),
  )
  if (subject?.index !== 0) return false
  const objectEnd = additionalLicenseRequirementObjectEnd(
    prefixWords,
    subject[0].split(' ').length,
  )
  if (objectEnd === undefined) return false
  const words = aliasWords(segment)
  return (
    ['for', 'to'].includes(words[objectEnd]) ||
    isPermissionNoticeReferenceAt(words, objectEnd - 1)
  )
}

function wrappedRestrictionTailSegments(
  text: string,
  joinProjectNegations = false,
): string[] {
  // Splitting a quoted payment sentence first can discard its closing quote.
  text = withoutQuotedRightsRestrictions(text, true)
  const ranges = licenseRestrictionTextSegmentRanges(text)
  const segments: string[] = []
  // Only line-separated segments can form a wrapped permission denial.
  const hasPermissionDenialContext =
    /[\r\n]/.test(text) &&
    projectPermissionPurposeDenialPattern.test(normalizeHeaderLoose(text))
  const preserveParagraphs = joinProjectNegations || hasPermissionDenialContext
  let lastCheckedSegment: string | undefined
  let lastRestriction = false
  const hasRestriction = (segment: string): boolean => {
    if (segment !== lastCheckedSegment) {
      lastRestriction =
        hasProjectRestrictiveBodySegment(segment, true) ||
        hasRestrictiveSegmentContinuationTail(segment) ||
        hasRightsReservedRestrictionTail(segment)
      lastCheckedSegment = segment
    }
    return lastRestriction
  }
  const findPermissionDenialScopeEnd = (
    segment: string,
    nextIndex: number,
  ): number | undefined => {
    if (
      !hasPermissionDenialContext ||
      !hasExplicitThirdPartyBodyContextSegment(segment) ||
      projectPermissionPurposeDenialPattern.test(normalizeHeaderLoose(segment))
    )
      return undefined
    let joined = segment
    const end = Math.min(ranges.length, nextIndex + 31)
    // Keep a complete quoted clause together, including wrapped qualifiers.
    for (let index = nextIndex; index < end; index += 1) {
      const previous = ranges[index - 1]
      const next = ranges[index]
      const gap = text
        .slice(previous.start + previous.text.length, next.start)
        .replace(/\r\n?/g, '\n')
      if (
        !/^[\t \r\n]+$/.test(gap) ||
        /\n[\t ]*\n/.test(gap) ||
        next.text.includes(':') ||
        hasExplicitThirdPartyBodyContextSegment(next.text)
      )
        break
      joined += ' ' + next.text
      if (aliasWords(joined).length > 32) break
      const loose = normalizeHeaderLoose(joined)
      const denial = projectPermissionPurposeDenialPattern.exec(loose)
      if (!denial) continue
      const prefix = loose.slice(0, denial.index).trim()
      if (/\b(?:that|and|or)$/.test(prefix)) return index
      const source = joined.normalize('NFKC')
      for (const token of source.matchAll(/\bno\b/gi)) {
        const rawPrefix = source.slice(0, token.index)
        if (
          /,[\s/*]*$/.test(rawPrefix) &&
          normalizeHeaderLoose(rawPrefix) === prefix
        )
          return index
      }
      break
    }
    return undefined
  }

  for (let index = 0; index < ranges.length; index += 1) {
    const first = ranges[index]
    let segment = first.text
    let restrictivePrefix = hasRestriction(segment)
      ? { text: segment, endIndex: index }
      : undefined
    const hasThirdPartyContext =
      hasExplicitThirdPartyBodyContextSegment(segment)
    let permissionDenialScopeEnd = findPermissionDenialScopeEnd(
      segment,
      index + 1,
    )
    if (
      (!hasThirdPartyContext ||
        permissionDenialScopeEnd !== undefined ||
        hasWrappedScopedLicenseSubject(
          segment,
          ranges[index + 1]?.text || '',
        )) &&
      !segment.includes(':')
    ) {
      const end = Math.min(ranges.length, index + 32)
      // Read the clause without discarding restrictions already present.
      for (let nextIndex = index + 1; nextIndex < end; nextIndex += 1) {
        const previous = ranges[nextIndex - 1]
        const next = ranges[nextIndex]
        const gap = text
          .slice(previous.start + previous.text.length, next.start)
          .replace(/\r\n?/g, '\n')
        const completesScopedSubject = hasWrappedScopedLicenseSubject(
          segment,
          next.text,
        )
        const continuesPermissionDenial =
          hasPermissionDenialContext &&
          incompleteProjectPermissionDenialPattern.test(
            normalizeHeaderLoose(segment),
          )
        permissionDenialScopeEnd ??= findPermissionDenialScopeEnd(
          segment,
          nextIndex,
        )
        const joinsPermissionDenialScope =
          permissionDenialScopeEnd !== undefined &&
          nextIndex <= permissionDenialScopeEnd
        if (
          previous.completeRightsClaim ||
          next.completeRightsClaim ||
          previous.text.endsWith('?') ||
          !/^[\t \r\n]+$/.test(gap) ||
          ((restrictivePrefix ||
            preserveParagraphs ||
            joinsPermissionDenialScope ||
            completesScopedSubject ||
            continuesPermissionDenial) &&
            /\n[\t ]*\n/.test(gap)) ||
          next.text.includes(':') ||
          hasExplicitThirdPartyBodyContextSegment(next.text)
        )
          break
        const nextWords = aliasWords(next.text)
        const nextLoose = normalizeHeaderLoose(next.text)
        if (
          nextLoose === 'and' &&
          nextIndex === ranges.length - 1 &&
          (permittedUseSyntaxMatch(segment) !== undefined ||
            passiveRestrictionPhrasePattern.test(normalizeHeaderLoose(segment)))
        )
          break
        const words = aliasWords(segment)
        const lastWord = words.at(-1) || ''
        const continuesPermissionDenialClaim =
          hasPermissionDenialContext &&
          incompletePermissionDenialClaimPrefixPattern.test(
            normalizeHeaderLoose(segment),
          )
        const completesSubject =
          restrictiveTailSubjectDeterminers.has(lastWord) ||
          ['of', 'for', 'by'].includes(lastWord) ||
          (lastWord === 'to' &&
            licenseApplicationPredicateEndPattern.test(words.join(' ')) &&
            (licenseApplicationProjectObjectPattern.test(nextLoose) ||
              restrictiveTailSubjectDeterminers.has(nextLoose)))
        const continuesUnassertedState =
          !/\n[\t ]*\n/.test(gap) &&
          (hasWrappedRestrictionConditionContext(segment, next.text) ||
            ((nextLoose.match(projectUnlicensedStatePattern) !== null ||
              projectAdditionalLicenseRequirementPattern.test(nextLoose) ||
              projectPermissionPurposeDenialPattern.test(nextLoose) ||
              projectOwnedLicenseSubjectSuffixPattern.test(nextLoose) ||
              (joinProjectNegations &&
                hasStrongProjectNegationSubject(next.text))) &&
              hasWrappedUnassertedLicenseStatementContext(segment, next.text)))
        if (
          !completesSubject &&
          !continuesPermissionDenial &&
          !joinsPermissionDenialScope &&
          !continuesPermissionDenialClaim &&
          !continuesUnassertedState &&
          (hasCompleteQualifiedRightsClausePrefix(next.text, nextLoose) ||
            isRestrictivePermissionDenialAt(nextWords, 1, next.text) ||
            ((permittedUseSyntaxMatch(next.text, nextLoose) !== undefined ||
              passiveRestrictionPhrasePattern.test(nextLoose)) &&
              (permittedUseSyntaxMatch(segment) !== undefined ||
                passiveRestrictionPhrasePattern.test(
                  normalizeHeaderLoose(segment),
                ))) ||
            projectBodyStatementBoundaryPattern.test(
              joinProjectNegations
                ? nextLoose.replace(
                    /\b(is|are|was|were|has|have|had)n t\b/g,
                    '$1 not',
                  )
                : nextLoose,
            ) ||
            hasProjectOwnedRestrictiveStatement(next.text) ||
            hasGenericRestrictiveBodySubject(nextLoose) ||
            hasPermissionRequiredRestrictionAt(nextWords, 0) ||
            hasSourceDisclosureRequirementAt(nextWords, 0))
        )
          break
        const joined = segment + ' ' + next.text
        if (aliasWords(joined).length > 32) break
        const joinedIsRestrictive = hasRestriction(joined)
        if (hasRestriction(next.text) && !joinedIsRestrictive) {
          const completesNegation =
            permissionRequirementNegationWords.has(lastWord) &&
            hasRestriction(words.slice(0, -1).join(' ') + ' ' + next.text)
          if (
            !completesNegation &&
            !joinsPermissionDenialScope &&
            !continuesPermissionDenialClaim &&
            !continuesUnassertedState &&
            !hasWrappedUnlicensedStateQualification(joined, segment) &&
            !(
              completesScopedSubject &&
              hasWrappedUnlicensedStateQualification(joined, next.text)
            )
          )
            break
        }
        segment = joined
        index = nextIndex
        if (joinedIsRestrictive)
          restrictivePrefix = { text: segment, endIndex: index }
      }
    }
    if (
      restrictivePrefix &&
      !hasRestriction(segment) &&
      !(
        hasNoPrefixedRestrictionTail(aliasWords(restrictivePrefix.text), 0) &&
        hasNoPrefixedRestrictionNegationTail(aliasWords(segment), 0)
      ) &&
      !hasWrappedNoticeRequirementContinuation(
        segment,
        restrictivePrefix.text,
      ) &&
      !hasWrappedProjectLicenseRequirementQualification(
        segment,
        restrictivePrefix.text,
      ) &&
      !(
        hasPermissionDenialContext &&
        hasProjectPermissionPurposeDenial(
          normalizeHeaderLoose(restrictivePrefix.text),
        ) &&
        !hasProjectPermissionPurposeDenial(normalizeHeaderLoose(segment))
      ) &&
      !hasWrappedUnlicensedStateQualification(segment, restrictivePrefix.text)
    ) {
      segment = restrictivePrefix.text
      index = restrictivePrefix.endIndex
    }
    segments.push(segment)
  }
  return segments
}

function hasSupportedNormalizedBodyWithRestrictiveTail(
  input: string,
  licenses: LicenseEntry[],
  gnuEvidence?: GnuBodyProjectEvidence,
): boolean {
  const normalizedInput = normalizeStrict(input.trim())
  const normalizedLicenses = normalizedLicenseTexts(licenses)
  const aliases = getHeaderAliases(licenses)
  const aliasesByFirstWord = headerAliasesByFirstWord(aliases)
  const licenseAliasWords = aliases.map((alias) => alias.words)
  const totalBudget: FullLicensePrefixTotalBudget = { anchorChecks: 0 }
  const bodyIdentity = fullBodyLicenseIdentityResolver(
    input,
    licenses,
    gnuEvidence,
  )
  return normalizedLicenses.some((normalizedLicenseText, index) => {
    if (
      normalizedInput === normalizedLicenseText ||
      !normalizedInput.startsWith(normalizedLicenseText)
    ) {
      return false
    }

    const tail = normalizedInput.slice(normalizedLicenseText.length).trim()
    if (!tail) return false
    const tailSegments = wrappedRestrictionTailSegments(tail)
    const supportedBodyTailSegments = supportedLicenseBodyTailSegments(
      tailSegments,
      licenses,
      totalBudget,
    )
    return hasRestrictiveFullBodyTailSegments(
      supportedBodyTailSegments ?? tailSegments,
      aliases,
      aliasesByFirstWord,
      licenseAliasWords,
      true,
      false,
      undefined,
      bodyIdentity(licenses[index]),
    )
  })
}

function hasRestrictiveNamedSpdxBody(
  input: string,
  licenses: LicenseEntry[],
  declaredIds?: Set<string>,
): boolean {
  const body = bodyWithoutSpdxLines(input)
  if (!body) return false

  const aliases = getHeaderAliases(licenses)
  const licenseAliasWords = aliases.map((alias) => alias.words)
  const aliasesByFirstWord = headerAliasesByFirstWord(aliases)
  const context = projectNegationContextText(body)
  const looseContext = normalizeHeaderLoose(context)
  const segments = licenseRestrictionScopeSegments(
    looseContext.match(projectUnlicensedStatePattern) ||
      projectAdditionalLicenseRequirementPattern.test(looseContext) ||
      projectPermissionPurposeDenialPattern.test(looseContext)
      ? wrappedRestrictionTailSegments(context)
      : licenseRestrictionTextSegments(context),
  )
  let previousSegmentEnablesContinuation = false
  let previousSegmentCarriesThirdParty = false

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]
    if (isDeclaredSourceDistributionSummary(segment, declaredIds)) {
      previousSegmentEnablesContinuation = true
      previousSegmentCarriesThirdParty = false
      continue
    }
    const carriesThirdParty =
      (previousSegmentCarriesThirdParty &&
        hasCarriedThirdPartyLicenseSubject(segment, segments[index - 1])) ||
      hasCarriedThirdPartyBodyContext(
        segment,
        segments[index - 1],
        aliasesByFirstWord,
      )
    if (carriesThirdParty) {
      previousSegmentEnablesContinuation = false
      previousSegmentCarriesThirdParty = true
      continue
    }
    if (hasThirdPartyLicenseBodySegment(segment, aliasesByFirstWord)) {
      if (
        hasRestrictiveProjectLicenseHeaderBody(
          segment,
          aliases,
          licenseAliasWords,
        ) ||
        hasRestrictiveBareLicenseBody(
          segment,
          aliasesByFirstWord,
          licenseAliasWords,
        )
      ) {
        return true
      }
      previousSegmentEnablesContinuation = false
      previousSegmentCarriesThirdParty = true
      continue
    }

    if (
      previousSegmentCarriesThirdParty &&
      hasAssertedUseOwnershipBoundary(
        useRestrictionClauseSyntax(normalizeHeaderLoose(segment)),
      )
    ) {
      previousSegmentEnablesContinuation = false
      previousSegmentCarriesThirdParty = false
      continue
    }
    const restrictiveContinuation = hasRestrictiveContinuationSegment(segment)
    const explicitProjectRestriction =
      hasExplicitProjectRestrictiveContinuationSegment(segment)
    const carriedThirdPartyRestriction =
      previousSegmentCarriesThirdParty &&
      hasCarriedThirdPartyRestrictiveContinuationSegment(
        segment,
        segments[index - 1],
      )
    if (
      previousSegmentCarriesThirdParty &&
      ((restrictiveContinuation && !explicitProjectRestriction) ||
        carriedThirdPartyRestriction)
    ) {
      previousSegmentCarriesThirdParty = true
      continue
    }
    if (
      (previousSegmentEnablesContinuation &&
        hasRestrictiveSegmentContinuationTail(segment)) ||
      (restrictiveContinuation &&
        ((previousSegmentEnablesContinuation &&
          !hasThirdPartyBodyContextSegment(segment)) ||
          explicitProjectRestriction ||
          hasStandaloneRestrictiveScopeSegment(segment)))
    ) {
      return true
    }

    const cleanLicenseSegment = hasCleanNamedLicenseSegment(
      segment,
      aliases,
      aliasesByFirstWord,
      licenseAliasWords,
    )
    const headerWords = wordsAfterLicenseHeader(segment, licenseAliasWords)
    const projectScopedHeader =
      headerWords !== undefined &&
      hasProjectLicenseHeaderContext(segment, licenseAliasWords)
    const hasRestrictiveBody = headerWords
      ? matchesRestrictiveNamedBody(
          headerWords,
          aliases,
          licenseAliasWords,
          projectScopedHeader,
        )
      : hasRestrictiveBareLicenseBody(
          segment,
          aliasesByFirstWord,
          licenseAliasWords,
        )
    if (hasRestrictiveBody) return true

    if (cleanLicenseSegment) {
      previousSegmentEnablesContinuation = true
      previousSegmentCarriesThirdParty = false
    } else if (hasThirdPartyBodyContextSegment(segment)) {
      previousSegmentEnablesContinuation = false
      previousSegmentCarriesThirdParty = true
    } else if (
      !isTransparentLicenseBodySegment(segment) &&
      !(
        previousSegmentCarriesThirdParty &&
        isStandaloneLicenseLabelSegment(segment)
      )
    ) {
      previousSegmentEnablesContinuation = false
      previousSegmentCarriesThirdParty = false
    }
  }

  return false
}

const projectUnlicensedPredicate =
  /\b(?:(?:is|are|remains|remain|has been|have been)(?: (?:currently|presently|now|still)){0,2} (?:unlicensed|not (?:currently |presently |now )?(?:open source|free software))|(?:isn|aren) t(?: (?:currently|presently|now))? (?:open source|free software))\b/
const projectUnlicensedStatePattern = new RegExp(
  `\\b(${projectOwnedLicenseLabelSubjectPattern}) ${projectUnlicensedPredicate.source}`,
  'g',
)
const projectUnlicensedGrantAliasWords = [
  ...spdxLicenseIds,
  ...licenseHeaders.flatMap((entry) =>
    canonicalLicenseHeaderTexts(entry).flatMap(orLaterHeaderTexts),
  ),
  ...legacyAliases.map((alias) => alias.legacyId),
  ...namedHeaderAliases.flatMap((alias) => alias.aliases),
].map(aliasWords)

function hasProjectUnlicensedState(loose: string): boolean {
  for (const match of loose.matchAll(projectUnlicensedStatePattern)) {
    const statementPrefix = loose.slice(0, match.index + match[1].length)
    const prefix = statementPrefix
      .split(/\b(?:and|but|however|though|although)\b/)
      .at(-1)!
      .trim()
    const statementSuffix = loose.slice(match.index + match[0].length)
    const suffix = statementSuffix.split(
      /\b(?:and|but|however|yet|although|though)\b/,
    )[0]
    if (
      hasNegatedLicenseDeclarationClaim(prefix, suffix) ||
      hasUnassertedLicenseStatementContext(statementPrefix) ||
      hasUnassertedLicenseStatementContext(suffix) ||
      (/\b(?:has|have) been\b/.test(match[0]) &&
        hasLaterSupersedingCurrentLicenseHeader(
          statementSuffix.trim().split(' '),
          projectUnlicensedGrantAliasWords,
        )) ||
      /\b(?:in the past|previously|formerly|until now|until recently)\b/.test(
        prefix + ' ' + suffix,
      )
    )
      continue
    const ownerPrefix = prefix.slice(0, -match[1].length).trim()
    if (
      !isThirdPartyOwnedHeaderContext(prefix) &&
      !isScopedAwayLicenseHeaderContext(prefix) &&
      !isScopedAwayLicenseHeaderContext(ownerPrefix)
    )
      return true
  }
  return false
}

function hasProjectUnlicensedStateInText(
  input: string,
  normalizedInput?: string,
): boolean {
  const context = projectNegationContextText(input)
  if (context.includes('?')) {
    const sentences = context.split(restrictionSentenceBoundary)
    if (sentences.some(isRestrictionQuestion))
      return sentences.some(
        (sentence) =>
          !isRestrictionQuestion(sentence) &&
          hasProjectUnlicensedState(normalizeHeaderLoose(sentence)),
      )
  }
  if (context === input)
    return hasProjectUnlicensedState(
      normalizedInput ?? normalizeHeaderLoose(input),
    )
  return licenseLabelContextLines(context).some((line) =>
    hasProjectUnlicensedState(normalizeHeaderLoose(line)),
  )
}

const projectPurposeDeclarationPattern = new RegExp(
  `\\b${projectPurposeDeclarationSubjectPattern} (?:is|are|was|were|has been|have been) for ${permittedUsePurposePattern} (?:use|usage|distribution|redistribution) only\\b`,
)
const exclusivePurpose = `for ${permittedUsePurposePattern} purposes?`
const additionalUsageDuty = new RegExp(
  ` and (?:only ${exclusivePurpose}|${exclusivePurpose} only|${perCopyPaymentObject} is required)$`,
)
const projectPurposeSubject = `${projectPurposeDeclarationSubjectPattern} (?:is|are)`
const exclusiveProjectPurposePattern = new RegExp(
  `^${projectPurposeSubject} (?:provided )?(?:only ${exclusivePurpose}|${exclusivePurpose} only)$`,
)
const supportPurposePattern = new RegExp(
  `^${projectPurposeSubject} (?:provided )?only for support purposes?$`,
)
const nonBindingPurposeSubject = [
  `(?:is|are) ${projectPurposeDeclarationSubjectPattern}`,
  `(?:example|(?:the )?(?:manual|guide|documentation) asks whether) ${projectPurposeSubject}`,
  `${projectPurposeSubject} not`,
  `support for ${projectPurposeSubject}`,
  '(?:(?:our|the|this) )?support is',
].join('|')
const nonBindingPurposePattern = new RegExp(
  `^(?:${nonBindingPurposeSubject})(?: provided)? only ${exclusivePurpose}$`,
)

function isNonBindingUsageSegment(loose: string): boolean {
  return (
    supportPurposePattern.test(loose) ||
    nonBindingPurposePattern.test(loose) ||
    (loose.startsWith('support for ') &&
      hasExclusivePermissionCondition(loose.slice('support for '.length)))
  )
}

function isExclusiveUsageCondition(loose: string): boolean {
  // A notice qualifies the permission noun, not a second duty sharing
  // the same subject. Validate both halves before treating it as binding.
  if (loose.includes(' only with ') && loose.includes(' and ')) {
    const duty = additionalUsageDuty.exec(loose)
    if (duty && isQualifiedUsageCondition(loose.slice(0, duty.index)))
      return true
  }
  return (
    exclusivePurposeFragmentPattern.test(loose) ||
    exclusiveProjectPurposePattern.test(loose) ||
    hasExclusivePermissionCondition(loose)
  )
}

const allLicensedPurposeDeclarationsPattern = new RegExp(
  licensedPurposeDeclarationExpression,
  'g',
)
const licensedPurposeThirdPartyQualifierStartPattern = new RegExp(
  `^(?:(?:a|an|the|this|our) )?${thirdPartyTailQualifierPattern}(?= |$)`,
)

function hasLicensedPurposeRestriction(
  loose: string,
  requireStrongSubject = false,
): boolean {
  if (!loose.includes(' licensed ')) return false
  for (const purpose of loose.matchAll(allLicensedPurposeDeclarationsPattern)) {
    if (
      requireStrongSubject &&
      strongProjectSubjectPattern.exec(purpose[0])?.index !== 0
    )
      continue
    if (/ (?:was|were) licensed /.test(purpose[0])) continue
    const rawPrefix = licenseHeaderPrefix(
      loose,
      purpose.index,
      negatedHeaderPrefixWordLimit,
    )
    const end = purpose.index + purpose[0].length
    const rawSuffix = loose.slice(end, end + headerContextCharacterLimit)
    const suffixWords = rawSuffix.split(' ').filter(Boolean)
    const suffix = suffixWords.slice(0, negatedHeaderPrefixWordLimit).join(' ')
    const completeSuffix =
      end + rawSuffix.length === loose.length &&
      suffixWords.length <= negatedHeaderPrefixWordLimit
    // An outer claim can enclose a contrast; temporal qualifiers cannot.
    if (hasNegatedLicenseDeclarationClaim(rawPrefix, suffix, completeSuffix))
      continue
    const prefix = licenseDeclarationPrefixContext(rawPrefix)
    const contrast = /\b(?:but|however|yet)\b/.exec(suffix)
    const clauseSuffix = contrast ? suffix.slice(0, contrast.index) : suffix
    const purposeWords = purpose[0].split(' ')
    const statementWords = [
      ...purposeWords,
      ...clauseSuffix.split(' ').filter(Boolean),
    ]
    const ownWords = licenseWordsBeforeIndependentClause(statementWords)
    const ownSuffix = ownWords.slice(purposeWords.length).join(' ')
    const closedSuffix =
      completeSuffix ||
      contrast !== null ||
      ownWords.length < statementWords.length
    const ownerPrefix =
      strongProjectSubjectPattern.exec(purpose[0])?.index === 0
        ? prefix
            .split(/\band\b/)
            .at(-1)!
            .trim()
        : prefix
    const qualifier = ownSuffix.replace(/^(?:as|for) /, '')
    const temporalContext = ownerPrefix + ' ' + ownSuffix
    if (
      !hasUnassertedLicenseStatementContext(prefix) &&
      !hasHistoricalLicenseLabelContext(temporalContext) &&
      !historicalPassiveRestrictionContextPattern.test(temporalContext) &&
      !/\b(?:in the past|until now|until recently)\b/.test(temporalContext) &&
      !isThirdPartyOwnedHeaderContext(ownerPrefix) &&
      !isScopedAwayLicenseHeaderContext(ownerPrefix) &&
      !hasExplicitThirdPartyBodyContextSegment(ownerPrefix) &&
      !(
        closedSuffix &&
        licensedPurposeThirdPartyQualifierStartPattern.test(qualifier) &&
        (completeThirdPartyTailObjectPattern.test(qualifier) ||
          completeOwnedThirdPartyTailObjectPattern.test(qualifier))
      )
    )
      return true
  }
  return false
}

function hasProjectRestrictiveBodySegment(
  segment: string,
  allowBareRestrictiveTail = false,
): boolean {
  const loose = normalizeHeaderLoose(segment)
  if (isStandaloneUsageQuestion(segment, loose)) return false
  const projectScopePattern =
    /\b(?:(?:this|the|our) (?:project|codebase|software|package|repository|repo|library|program|application|component|product|service|code|source|work|file|source file)|(?:these|those) files|(?:main|primary) (?:project )?(?:source|code|software|package|library|program|application|repository|repo|files|file|source file))\b/

  if (/\ball rights reserved\b/.test(loose)) {
    if (hasDirectProjectAllRightsReserved(loose)) return true
    if (
      projectOwnedRestrictiveStatePattern.test(loose) ||
      projectOwnedRestrictiveActionPattern.test(loose) ||
      projectOwnedRestrictiveUseLimitPattern.test(loose)
    )
      return true
    // Project-owned guards above must run before this third-party exclusion.
    if (
      hasThirdPartySubjectAllRightsReserved(loose) ||
      isThirdPartyOwnedHeaderContext(loose) ||
      hasExplicitThirdPartyBodyContextSegment(segment)
    )
      return false
    if (projectScopePattern.test(loose)) return true
    const withoutTrailingRights = loose
      .replace(/\ball rights reserved\.?$/, '')
      .trim()
    if (
      withoutTrailingRights !== loose &&
      /^copyright(?: <year>)?(?: [a-z0-9<>]+){0,128}$/.test(
        withoutTrailingRights,
      )
    )
      return false
    return allowBareRestrictiveTail
  }
  if (
    /\bcommons clause\b/.test(loose) &&
    (allowBareRestrictiveTail || projectScopePattern.test(loose))
  )
    return true
  if (
    /\blicenseref (?:proprietary|closed source|confidential)\b/.test(loose) &&
    (allowBareRestrictiveTail || projectScopePattern.test(loose))
  )
    return true
  if (
    /^(?:proprietary|closed source|source available only|source code available only|confidential|nondisclosure|non disclosure)(?: (?:and|or) (?:proprietary|closed source|source available only|source code available only|confidential|nondisclosure|non disclosure))*$/.test(
      loose,
    )
  ) {
    return allowBareRestrictiveTail
  }
  if (
    /^(?:unlicensed|no license|no open source license|not open source|not licensed)$/.test(
      loose,
    )
  ) {
    return allowBareRestrictiveTail
  }
  if (hasProjectUnlicensedStateInText(segment, loose)) return true
  if (hasGenericNegatedProjectLicenseLabelLine(loose)) {
    if (hasNegatedProjectScopeLicenseOnlyLine(loose)) return false
    if (
      hasThirdPartyBodyContextSegment(segment) &&
      !hasStrongProjectNegationSubject(segment)
    )
      return false
    return true
  }
  // Named third-party components can look project-scoped through the noun.
  if (hasNamedThirdPartyRestrictiveLicenseOnlySegment(segment)) return false
  if (
    allowBareRestrictiveTail &&
    ((!segment.trimEnd().endsWith('?') && hasAtomicBodyRestriction(loose)) ||
      hasStandaloneRestrictiveScopeSegment(segment))
  )
    return true
  if (
    allowBareRestrictiveTail &&
    hasStandaloneRestrictiveLicenseOnlySegment(segment)
  )
    return true
  if (
    hasRestrictiveModalProhibition(segment) &&
    (allowBareRestrictiveTail || projectScopePattern.test(loose))
  )
    return true
  const requirementWords = aliasWords(segment)
  if (hasBareProjectUseRestriction(requirementWords)) return true
  if (
    hasPermissionRequiredRestrictionAt(requirementWords, 0) ||
    hasSourceDisclosureRequirementAt(requirementWords, 0)
  ) {
    if (allowBareRestrictiveTail) return true
    const requirementProjectScope = hasMandatoryAdditionalLicenseRequirementAt(
      requirementWords,
      0,
    )
      ? strongProjectSubjectPattern.test(loose)
      : projectScopePattern.test(loose)
    if (requirementProjectScope) return true
  }
  if (
    /\b(?:(?:this|the|our) (?:project|codebase|software|package|repository|repo|library|program|application|component|product|service|code|source|work|file|source file)|(?:these|those) files|(?:main|primary) (?:project )?(?:source|code|software|package|library|program|application|repository|repo|files|file|source file)) (?:is|are|was|were|remains|remain|has been|have been) (?:proprietary|closed source|confidential|nondisclosure|non disclosure)\b/.test(
      loose,
    )
  )
    return true
  if (projectOwnedNoLicensePattern.test(loose)) return true
  if (hasProjectScopedRestrictiveLicenseOnlySegment(segment)) return true
  // Keep the existing is-for grammar; qualify only the new licensed form.
  if (
    projectPurposeDeclarationPattern.test(loose) ||
    (allowBareRestrictiveTail && isExclusiveUsageCondition(loose)) ||
    hasLicensedPurposeRestriction(loose)
  )
    return true
  if (hasProjectAndDependencyRestrictiveState(loose)) return true
  if (
    allowBareRestrictiveTail &&
    (noGrantRestrictiveTailPattern.test(loose) ||
      hasExclusivePermittedUseRestriction(loose))
  )
    return true
  if (hasProjectPermissionPurposeDenial(loose)) return true
  return hasProjectPermissionDenial(
    loose,
    /\b(?:no permission is (?:hereby )?granted|permission is (?:not (?:hereby )?|hereby not )granted) (?:to (?:(?:(?:use|copy|modify|distribute|redistribute),?|and|or) )+|for )(?:this|the|our) (?:project|codebase|software|package|repository|repo|library|program|application|component|product|service|code|source|work)\b/,
    true,
  )
}

function hasNegatedProjectScopeLicenseOnlyLine(line: string): boolean {
  return /\b(?:this|the|our) (?:project|codebase|software|package|repository|repo|library|program|application|component|product|service|code|source|work|file|source file) (?:is|are|was|were|has been|have been) not (?:(?:licensed|released|distributed) )?(?:under|with) (?:(?:the )?terms of )?(?:a |an |the )?(?:(?:non commercial|non profit)|commercial|noncommercial|nonprofit|internal|private|demo|documentation|evaluation|academic|educational|personal|research|test|testing|trial) licen[cs]e only\b/.test(
    line,
  )
}

const currentLicenseTermSubject = `(?:(?:this|the|our) license(?: (?:of|for) ${projectPurposeDeclarationSubjectPattern})?|${projectPurposeDeclarationSubjectPattern}(?: s)? license)`
// Loose text can lose all or part of a Unicode name. Validate it on the prose.
const licenseUsePlace = '(?:in|within)(?: [a-z]+){0,8}'
const licensePlaceWord =
  /[\p{Lu}\p{Lt}\p{Lo}][\p{L}\p{M}]*(?:['’‐‑-]\p{L}[\p{L}\p{M}]*)*/u.source
const licensePlaceComponent = `(?:the\\s+)?${licensePlaceWord}(?:\\s+(?:of\\s+(?:the\\s+)?)?${licensePlaceWord})*`
const licensePlaceNamePattern = new RegExp(
  `^(?:\\p{Ll}[\\p{Ll}\\p{M}]*|${licensePlaceComponent}(?:\\s+and\\s+${licensePlaceComponent})*)$`,
  'u',
)
const licenseExpiryMonths =
  'january february march april may june july august september october november december'.split(
    ' ',
  )
const expiryMonth = `(?:${licenseExpiryMonths.join('|')})`
const looseExpiryDate = `(?:[0-9]{4} [0-9]{2} [0-9]{2}|(?:${expiryMonth} [0-9]{1,2}|[0-9]{1,2} ${expiryMonth}) [0-9]{4})`
const licenseTermVerb = /\b(?:expires|permits|allows)\b/i
const commercialLicenseUse = /\b(?:permits|allows)\s+commercial\s+use\b/i
const licenseTermSubjectSuffix = new RegExp(`\\b${currentLicenseTermSubject}$`)
const currentLicenseTermPattern = new RegExp(
  `^(${currentLicenseTermSubject}) (?:expires (?:(?:after|in) [1-9][0-9]* (?:days?|weeks?|months?|years?)|(on ${looseExpiryDate}))|((?:permits|allows) (?:commercial )?use) (?:only ${licenseUsePlace}|${licenseUsePlace} only))$`,
)

function hasValidLicenseExpiryDate(prose: string): boolean {
  const raw = /\bexpires\s+on\s+(.+?)[.!;]?$/is.exec(prose)?.[1]
  if (!raw) return false
  let iso = raw
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(iso)) {
    const named =
      /^(?:([a-z]+)\s+([0-9]{1,2}),|([0-9]{1,2})\s+([a-z]+))\s+([0-9]{4})$/i.exec(
        raw,
      )
    if (!named) return false
    const [, leadingMonth, trailingDay, leadingDay, trailingMonth, year] = named
    const month =
      licenseExpiryMonths.indexOf(
        (leadingMonth ?? trailingMonth).toLowerCase(),
      ) + 1
    iso = [
      year,
      String(month).padStart(2, '0'),
      (leadingDay ?? trailingDay).padStart(2, '0'),
    ].join('-')
  }
  // UTC parsing can roll an impossible day into the following month.
  return new Date(iso + 'T00:00:00Z').getUTCDate() === Number(iso.slice(-2))
}

function hasValidExclusiveUsePlace(prose: string): boolean {
  const use = /\buse\s+/i.exec(prose)
  if (!use) return false
  const places =
    /^(?:only\s+(?:within|in)\s+(.+?)|(?:within|in)\s+(.+?)\s+only)[.!;]?$/is.exec(
      prose.slice(use.index + use[0].length),
    )
  const rawPlace = places?.[1] ?? places?.[2]
  return Boolean(
    rawPlace &&
    rawPlace.split(/\s+/, 9).length <= 8 &&
    licensePlaceNamePattern.test(rawPlace) &&
    !/\b(?:support|assistance)\b/i.test(rawPlace) &&
    !unassertedUsePlaceContextPattern.test(
      normalizeHeaderLoose(rawPlace.replace(/\s+and(?=\s)/g, ' ')),
    ),
  )
}

function geographicLicenseTermHeaderInput(input: string): string {
  if (!commercialLicenseUse.test(input)) return input
  const parts: string[] = []
  let cursor = 0
  for (const { text, start } of licenseRestrictionTextSegmentRanges(
    input,
    true,
  )) {
    const grant = commercialLicenseUse.exec(text)
    if (!grant) continue
    const rawSubject = text.slice(0, grant.index)
    const breakAt = rawSubject.indexOf('\n')
    // The segmenter keeps an example heading with its illustrated clause.
    const subject = normalizeHeaderLoose(
      breakAt >= 0 &&
        restrictionExampleHeading.test(rawSubject.slice(0, breakAt).trimEnd())
        ? rawSubject.slice(breakAt + 1)
        : rawSubject,
    )
    const owner = licenseTermSubjectSuffix.exec(subject)
    const prefix = owner && subject.slice(0, owner.index).trim()
    if (
      owner
        ? prefix &&
          !hasUnassertedLicenseStatementContext(prefix) &&
          !permissionDenialClaimPrefixPattern.test(prefix)
        : !/\blicense\b/.test(subject) ||
          !hasExplicitThirdPartyBodyContextSegment(subject)
    )
      continue
    const predicate = text.slice(grant.index).replace(/\??["'`”’]?$/u, '')
    if (!hasValidExclusiveUsePlace(predicate)) continue
    // For header identity, "only" qualifies the place, not "commercial".
    // The original clause still determines whether the project is restricted.
    parts.push(
      input.slice(cursor, start + grant.index),
      grant[0].replace(/commercial\s+/i, ''),
    )
    cursor = start + grant.index + grant[0].length
  }
  return cursor ? parts.join('') + input.slice(cursor) : input
}

function currentLicenseTermOwner(
  segment: string,
  loose: string,
): 'project' | 'implicit' | undefined {
  if (!licenseTermVerb.test(loose)) return
  const term = currentLicenseTermPattern.exec(loose)
  if (!term) return
  // Loose normalization drops the delimiters around quoted examples.
  const prose = stripCommentShell(segment).trim()
  if (isRestrictionQuestion(prose) || /^["'`>“‘]/.test(prose)) return
  const [, subject, date, use] = term
  if (date && !hasValidLicenseExpiryDate(prose)) return
  if (use && !hasValidExclusiveUsePlace(prose)) return
  return strongProjectSubjectPattern.test(subject) ? 'project' : 'implicit'
}

function hasProjectRestrictiveSpdxBody(
  input: string,
  licenses: LicenseEntry[],
  options: {
    allowBareRestrictiveTail?: boolean
    knownIds?: Set<string>
    declaredIds?: Set<string>
    onlyLicenseTerms?: boolean
  } = {},
): boolean {
  const { onlyLicenseTerms } = options
  if (onlyLicenseTerms && !licenseTermVerb.test(input)) return false
  const body = bodyWithoutSpdxLines(input, options.knownIds)
  if (!body) return false
  const allowBareRestrictiveTail = options.allowBareRestrictiveTail ?? true

  const aliases = getHeaderAliases(licenses)
  const aliasesByFirstWord = headerAliasesByFirstWord(aliases)
  const context = projectNegationContextText(body)
  const looseContext = normalizeHeaderLoose(context)
  const segments = licenseRestrictionScopeSegments(
    looseContext.match(projectUnlicensedStatePattern) ||
      projectAdditionalLicenseRequirementPattern.test(looseContext) ||
      projectPermissionPurposeDenialPattern.test(looseContext)
      ? wrappedRestrictionTailSegments(context)
      : licenseRestrictionTextSegments(context, true),
  )
  let previousSegmentCarriesThirdParty = false

  for (const [index, segment] of segments.entries()) {
    if (hasExplicitProjectRestrictiveCarryBoundary(segment)) {
      if (!onlyLicenseTerms) return true
      previousSegmentCarriesThirdParty = false
    }

    if (isDeclaredSourceDistributionSummary(segment, options.declaredIds)) {
      previousSegmentCarriesThirdParty = false
      continue
    }

    const carriesThirdParty =
      (previousSegmentCarriesThirdParty &&
        hasCarriedThirdPartyLicenseSubject(segment, segments[index - 1])) ||
      hasCarriedThirdPartyBodyContext(
        segment,
        segments[index - 1],
        aliasesByFirstWord,
      )
    if (carriesThirdParty) {
      previousSegmentCarriesThirdParty = true
      continue
    }

    if (isPermissiveRightsReservedCopyrightSegment(segments, index)) {
      previousSegmentCarriesThirdParty = false
      continue
    }

    const loose = normalizeHeaderLoose(segment)
    const termOwner = currentLicenseTermOwner(segment, loose)
    if (termOwner) {
      if (termOwner === 'project' || !previousSegmentCarriesThirdParty)
        return true
      continue
    }
    // Weak permission subjects retain the active third-party section.
    const useClause = useRestrictionClauseSyntax(loose)
    if (
      previousSegmentCarriesThirdParty &&
      hasAssertedUseOwnershipBoundary(useClause)
    ) {
      // Ownership applies after the claim, not to weak restrictions inside it.
      previousSegmentCarriesThirdParty = false
      continue
    }
    if (
      useClause &&
      (useClause.closedClaim
        ? useClause.current
        : useClause.subjectStart === 0 && !useClause.qualified) &&
      useClause.strongSubject
    )
      previousSegmentCarriesThirdParty = false
    const directPermission = permittedUseClauseMatch(loose)
    const assertion =
      directPermission?.index === 0
        ? directPermission
        : assertedModalRightsClauseMatch(loose)
    // Place qualifiers cannot supply the assertion's project owner.
    const assertionPlace = assertion?.[assertion === directPermission ? 5 : 1]
    if (
      assertion &&
      strongProjectSubjectPattern.test(
        assertionPlace
          ? assertion[0].slice(0, -assertionPlace.length)
          : assertion[0],
      )
    )
      previousSegmentCarriesThirdParty = false
    const permissionRetainsThirdParty =
      previousSegmentCarriesThirdParty &&
      ((useClause !== undefined && !useClause.strongSubject) ||
        rightsDenialProjectScope(loose) === false ||
        permittedUseSyntaxMatch(segment, loose) !== undefined)
    if (
      !onlyLicenseTerms &&
      !previousSegmentCarriesThirdParty &&
      (hasProjectRestrictiveBodySegment(segment, allowBareRestrictiveTail) ||
        hasRightsReservedRestrictionTail(segment))
    )
      return true

    const hasProjectScope =
      /\b(?:(?:this|the|our) (?:project|codebase|software|package|repository|repo|library|program|application|component|product|service|code|source|work)|(?:these|those) files|(?:main|primary) (?:project )?(?:source|code|software|package|library|program|application|repository|repo|files))\b/.test(
        loose,
      )
    if (!hasProjectScope) {
      if (permissionRetainsThirdParty) continue
      if (hasThirdPartyBodyContextSegment(segment)) {
        previousSegmentCarriesThirdParty = true
      } else if (
        !isTransparentLicenseBodySegment(segment) &&
        !(
          previousSegmentCarriesThirdParty &&
          isStandaloneLicenseLabelSegment(segment)
        )
      ) {
        previousSegmentCarriesThirdParty = false
      }
      continue
    }

    if (
      !onlyLicenseTerms &&
      (/\b(?:(?:this|the|our) (?:project|codebase|software|package|repository|repo|library|program|application|component|product|service|code|source|work)|(?:these|those) files|(?:main|primary) (?:project )?(?:source|code|software|package|library|program|application|repository|repo|files)) (?:is|are|was|were|remains|remain|has been|have been) (?:proprietary|closed source)\b/.test(
        loose,
      ) ||
        hasProjectPermissionPurposeDenial(loose) ||
        hasProjectPermissionDenial(
          loose,
          /\b(?:no permission is (?:hereby )?granted|permission is (?:not (?:hereby )?|hereby not )granted) (?:to (?:(?:(?:use|copy|modify|distribute|redistribute),?|and|or) )+|for )(?:this|the|our) (?:project|codebase|software|package|repository|repo|library|program|application|component|product|service|code|source|work)\b/,
          true,
        ))
    ) {
      return true
    }

    // A permission tail cannot override an explicit project restriction.
    if (permissionRetainsThirdParty) continue
    previousSegmentCarriesThirdParty =
      (!assertion && isThirdPartyOwnedHeaderContext(loose)) ||
      hasExplicitThirdPartyBodyContextSegment(segment)
  }

  return false
}

function hasDeclaredGnuCounterpartExactBody(
  input: string,
  spdxIds: Set<string>,
  licenseById: Map<string, LicenseEntry>,
): boolean {
  const body = bodyWithoutSpdxLines(input)
  if (!body) return false

  for (const entry of declaredSpdxBodyEntries(spdxIds, licenseById)) {
    const score = scoreText(body, entry.text)
    if (score.f1 >= 0.98 && score.precision >= 0.98 && score.recall >= 0.98) {
      return true
    }
  }

  return false
}

function negatedDeclaredSpdxIds(
  input: string,
  spdxIds: Set<string>,
  licenses: LicenseEntry[],
  licenseById: Map<string, LicenseEntry>,
): Set<string> {
  const body = bodyWithoutSpdxLines(input)
  if (!body) return new Set()

  const aliases = getHeaderAliases(licenses)
  const aliasesByFirstWord = headerAliasesByFirstWord(aliases)
  const licenseAliasWords = aliases.map((alias) => alias.words)
  const declaredIds = new Set(
    Array.from(spdxIds).filter((id) => licenseById.has(id)),
  )
  // Counterparts share body text, not declarations; aliases retain their scope.
  const declaredAliases = Array.from(declaredIds).flatMap((licenseId) =>
    licenseLabelNegationTargets([], [licenseId], aliases)
      .filter((words) => words.length > 0)
      .map((words) => ({ licenseId, words })),
  )
  const negatedIds = new Set<string>()
  const segments = projectNegationContextSegments(body)
  let previousSegmentCarriesThirdParty = false

  for (const [index, segment] of segments.entries()) {
    const carriesThirdParty =
      previousSegmentCarriesThirdParty ||
      hasCarriedThirdPartyBodyContext(
        segment,
        segments[index - 1],
        aliasesByFirstWord,
      ) ||
      hasThirdPartyBodyContextSegment(segment)
    const projectScopedNegation = hasStrongProjectNegationSubject(segment)
    if (carriesThirdParty && !projectScopedNegation) {
      previousSegmentCarriesThirdParty = true
      continue
    }

    const looseSegment = normalizeHeaderLoose(segment)
    if (
      hasGenericNegatedProjectLicenseLabelLine(looseSegment) &&
      !hasNegatedProjectScopeLicenseOnlyLine(looseSegment)
    )
      return declaredIds
    for (const alias of declaredAliases) {
      if (hasNegatedLicenseWordsInText(segment, alias.words, licenseAliasWords))
        negatedIds.add(alias.licenseId)
    }

    if (hasThirdPartyBodyContextSegment(segment)) {
      previousSegmentCarriesThirdParty = true
    } else if (
      !isTransparentLicenseDocumentSegment(segment) &&
      !(
        previousSegmentCarriesThirdParty &&
        isStandaloneLicenseLabelSegment(segment)
      )
    ) {
      previousSegmentCarriesThirdParty = false
    }
  }

  return negatedIds
}

function hasPureOrSpdxExpression(expression: string | undefined): boolean {
  const upper = expression?.toUpperCase() || ''
  return (
    /\s+OR\s+/.test(upper) &&
    !/\s+AND\s+/.test(upper) &&
    !/\s+WITH\s+/.test(upper)
  )
}

function isNonrestrictiveLicenseHeadingPrefix(prefix: string): boolean {
  const segments = bodyTextSegments(prefix)
    .map((segment) => normalizeHeaderLoose(segment))
    .filter(Boolean)
  if (segments.length === 0) return true

  return segments.every((segment) =>
    /^(?:(?:main|primary) project |project |source |repository |repo |package )?licen[cs]e(?: text| terms| notice)?$/.test(
      segment,
    ),
  )
}

function hasDeclaredSpdxBodyAfterNonrestrictiveContextPrefix(
  input: string,
  spdxIds: Set<string>,
  licenses: LicenseEntry[],
  licenseById: Map<string, LicenseEntry>,
): boolean {
  const body = bodyWithoutSpdxLines(input)
  if (!body) return false

  const aliases = getHeaderAliases(licenses)
  const licenseAliasWords = aliases.map((alias) => alias.words)
  const aliasesByFirstWord = headerAliasesByFirstWord(aliases)
  const totalBudget: FullLicensePrefixTotalBudget = { anchorChecks: 0 }
  const lineStarts = lineStartIndexes(body)
  for (const entry of declaredSpdxBodyEntries(spdxIds, licenseById)) {
    const match = containedSupportedFullLicenseAnchor(
      body,
      entry,
      fullLicensePrefixBudget(licenses, totalBudget),
      lineStarts,
    )
    if (!match) continue

    const prefixSegments = bodyTextSegments(body.slice(0, match.start)).filter(
      Boolean,
    )
    if (
      prefixSegments.some((segment) =>
        hasProjectOwnedRestrictiveStatement(segment),
      ) ||
      hasProjectRestrictiveBodySegments(prefixSegments, licenses) ||
      hasRestrictiveFullBodyTailSegments(
        prefixSegments,
        aliases,
        aliasesByFirstWord,
        licenseAliasWords,
        true,
        false,
        spdxIds,
      )
    )
      continue

    if (
      prefixSegments.length > 0 &&
      prefixSegments.every(
        (segment) =>
          hasThirdPartyBodyContextSegment(segment) ||
          isTransparentLicenseDocumentSegment(segment) ||
          isNonrestrictiveLicenseHeadingPrefix(segment) ||
          hasNonrestrictiveLicenseDenialPrefix(
            segment,
            entry.licenseId,
            aliases,
            licenseAliasWords,
          ),
      )
    ) {
      return true
    }
  }
  return false
}

function cleanDeclaredProjectBodyBeforeThirdPartyFullLicense(
  thirdPartySplit: { projectBody: string; thirdPartyBody: string },
  declaredEntries: LicenseEntry[],
  spdxIds: Set<string>,
  licenses: LicenseEntry[],
): {
  hasConflictingProjectBody: boolean
  hasDeclaredProjectBody: boolean
  hasProjectRestrictiveThirdPartyBody: boolean
  hasRestrictiveProjectBody: boolean
} {
  const hasProjectRestrictiveThirdPartyBody =
    hasStrongProjectOwnedRestrictiveBodySegments(
      bodyTextSegments(thirdPartySplit.thirdPartyBody),
    )

  const projectBodySegments = bodyTextSegments(thirdPartySplit.projectBody)
  const declaredProjectBodyBudget: FullLicensePrefixTotalBudget = {
    anchorChecks: 0,
  }
  let hasDeclaredProjectBody = false
  let hasDeclaredProjectBodyAfterHeading = false
  for (const entry of declaredEntries) {
    const match = containedSupportedFullLicenseAnchor(
      thirdPartySplit.projectBody,
      entry,
      fullLicensePrefixBudget(licenses, declaredProjectBodyBudget),
    )
    if (!match) continue
    hasDeclaredProjectBody = true
    if (
      isNonrestrictiveLicenseHeadingPrefix(
        thirdPartySplit.projectBody.slice(0, match.start),
      )
    ) {
      hasDeclaredProjectBodyAfterHeading = true
    }
  }

  const hasRestrictiveProjectPrefix =
    hasProjectRestrictivePrefixBeforeContainedSupportedFullLicenseBody(
      thirdPartySplit.projectBody,
      licenses,
      spdxIds,
    ) && !hasDeclaredProjectBodyAfterHeading
  const hasRestrictiveProjectTail =
    hasRestrictiveTailAfterContainedSupportedFullLicenseBody(
      thirdPartySplit.projectBody,
      licenses,
      false,
      spdxIds,
    )
  const hasRestrictiveProjectSpdxBody =
    !hasDeclaredProjectBodyAfterHeading &&
    hasProjectRestrictiveSpdxBody(thirdPartySplit.projectBody, licenses, {
      allowBareRestrictiveTail: !hasDeclaredProjectBody,
      declaredIds: spdxIds,
    })
  const hasRestrictiveProjectNamedBody =
    !hasDeclaredProjectBody &&
    hasRestrictiveNamedSpdxBody(thirdPartySplit.projectBody, licenses, spdxIds)
  const hasRestrictiveProjectBody =
    hasStrongProjectOwnedRestrictiveBodySegments(projectBodySegments) ||
    hasRestrictiveProjectPrefix ||
    hasRestrictiveProjectTail ||
    hasRestrictiveProjectSpdxBody ||
    hasRestrictiveProjectNamedBody
  const conflictingProjectBodyBudget: FullLicensePrefixTotalBudget = {
    anchorChecks: 0,
  }
  const projectBodyWordCount = aliasWords(thirdPartySplit.projectBody).length
  const hasConflictingProjectBody = licenses.some(
    (entry) =>
      !spdxIds.has(entry.licenseId) &&
      hasSupportedFullLicenseBodyMatch(
        thirdPartySplit.projectBody,
        entry,
        fullLicensePrefixBudget(licenses, conflictingProjectBodyBudget),
        projectBodyWordCount,
      ),
  )

  return {
    hasConflictingProjectBody,
    hasDeclaredProjectBody,
    hasProjectRestrictiveThirdPartyBody,
    hasRestrictiveProjectBody,
  }
}

function hasRestrictiveSpdxBodyConflict(
  input: string,
  spdxIds: Set<string>,
  licenses: LicenseEntry[],
  licenseById: Map<string, LicenseEntry>,
  knownIds: Set<string>,
  spdxExpression?: string,
  gnuEvidence?: GnuBodyProjectEvidence,
): boolean {
  const body = bodyWithoutInactiveRestrictiveLicenseLabelValueDeclarations(
    separateRestrictionQuestions(
      joinLineCommentRestrictionStatements(
        withoutQuotedRightsRestrictions(
          bodyWithoutSpdxLines(restrictionCommentStatements(input), knownIds),
        ),
      ),
    ),
  )
  const declaredEntries = declaredSpdxBodyEntries(spdxIds, licenseById)
  const hasDeclaredEntries = declaredEntries.length > 0
  const thirdPartySplit = body
    ? splitBeforeThirdPartyFullLicenseBody(body, licenses)
    : undefined
  let cachedCleanDeclaredThirdPartyBody:
    | ReturnType<typeof cleanDeclaredProjectBodyBeforeThirdPartyFullLicense>
    | undefined
  const getCleanDeclaredThirdPartyBody = ():
    | ReturnType<typeof cleanDeclaredProjectBodyBeforeThirdPartyFullLicense>
    | undefined => {
    if (!thirdPartySplit) return undefined
    cachedCleanDeclaredThirdPartyBody ??=
      cleanDeclaredProjectBodyBeforeThirdPartyFullLicense(
        thirdPartySplit,
        declaredEntries,
        spdxIds,
        licenses,
      )
    return cachedCleanDeclaredThirdPartyBody
  }
  let cachedSupportedSpdxBodyResults: MatchResult[] | undefined
  const getSupportedSpdxBodyResults = (): MatchResult[] => {
    cachedSupportedSpdxBodyResults ??= supportedSpdxBodyResults(
      input,
      licenses,
      licenseById,
      knownIds,
    )
    return cachedSupportedSpdxBodyResults
  }
  const cleanDeclaredThirdPartyBody = hasDeclaredEntries
    ? getCleanDeclaredThirdPartyBody()
    : undefined
  const hasCleanDeclaredProjectBodyBeforeThirdParty =
    hasDeclaredEntries &&
    cleanDeclaredThirdPartyBody?.hasDeclaredProjectBody &&
    !cleanDeclaredThirdPartyBody.hasProjectRestrictiveThirdPartyBody &&
    !cleanDeclaredThirdPartyBody.hasRestrictiveProjectBody &&
    !cleanDeclaredThirdPartyBody.hasConflictingProjectBody
  if (
    body &&
    !/\r|\n/.test(body) &&
    !mayContainSupportedFullLicenseBody(body, licenses) &&
    hasRestrictiveLicenseLabelSuffix(body) &&
    !hasRestrictiveDependencyNote(body, spdxIds)
  )
    return true
  if (
    body &&
    /\r|\n/.test(body) &&
    !mayContainSupportedFullLicenseBody(body, licenses) &&
    hasRestrictiveDependencyNoteConflict(body, spdxIds)
  )
    return true
  if (body && hasRestrictiveLicenseLabelValueDeclaration(body, licenses))
    return true
  if (
    body &&
    hasRestrictiveLicenseLabelDeclaration(body, licenses) &&
    !hasCleanDeclaredProjectBodyBeforeThirdParty
  )
    return true
  if (body && hasUndeclaredSpdxLikeBodyDeclaration(body, spdxIds, knownIds)) {
    return true
  }

  const hasPureOrDeclaredBody =
    hasPureOrSpdxExpression(spdxExpression) &&
    getSupportedSpdxBodyResults().some((result) =>
      spdxIds.has(result.licenseId),
    )
  gnuEvidence ??= gnuBodyProjectEvidence(input, licenses)
  const hasDeclaredBodyRestrictiveTail =
    hasDeclaredSpdxBodyTextWithRestrictiveTail(
      body,
      spdxIds,
      licenses,
      licenseById,
      gnuEvidence,
    ) ||
    hasContainedDeclaredSpdxBodyWithRestrictiveTail(
      body,
      spdxIds,
      licenses,
      licenseById,
      gnuEvidence,
    )
  const hasDeclaredBodyAfterNonrestrictivePrefix =
    hasDeclaredSpdxBodyAfterNonrestrictiveContextPrefix(
      body,
      spdxIds,
      licenses,
      licenseById,
    )
  if (
    !thirdPartySplit &&
    hasPureOrDeclaredBody &&
    !hasProjectRestrictivePrefixBeforeContainedSupportedFullLicenseBody(
      body,
      licenses,
      spdxIds,
      false,
      gnuEvidence,
    ) &&
    !hasDeclaredBodyRestrictiveTail &&
    !hasProjectRestrictiveSpdxBody(body, licenses, {
      allowBareRestrictiveTail: false,
      knownIds,
      declaredIds: spdxIds,
    })
  )
    return false
  if (hasDeclaredEntries) {
    const negatedIds = negatedDeclaredSpdxIds(
      input,
      spdxIds,
      licenses,
      licenseById,
    )
    if (negatedIds.size > 0) {
      const hasUnnegatedAlternativeBody =
        hasPureOrSpdxExpression(spdxExpression) &&
        getSupportedSpdxBodyResults().some(
          (result) =>
            spdxIds.has(result.licenseId) && !negatedIds.has(result.licenseId),
        )
      if (hasUnnegatedAlternativeBody) return false
      return true
    }
  }
  if (hasCleanDeclaredProjectBodyBeforeThirdParty) return false
  if (
    !thirdPartySplit &&
    hasDeclaredBodyAfterNonrestrictivePrefix &&
    !hasDeclaredBodyRestrictiveTail
  )
    return false

  if (thirdPartySplit) {
    const thirdPartyBody = getCleanDeclaredThirdPartyBody()
    const hasProjectRestrictiveThirdPartyBody =
      thirdPartyBody?.hasProjectRestrictiveThirdPartyBody ?? false
    const hasRestrictiveThirdPartyBody =
      hasProjectRestrictiveThirdPartyBody ||
      hasRestrictiveThirdPartyFullLicenseBody(
        thirdPartySplit.thirdPartyBody,
        licenses,
      )
    const hasDeclaredProjectBody =
      thirdPartyBody?.hasDeclaredProjectBody ?? false
    const hasRestrictiveProjectBody =
      thirdPartyBody?.hasRestrictiveProjectBody ?? false
    const hasConflictingProjectBody =
      thirdPartyBody?.hasConflictingProjectBody ?? false
    if (
      !hasProjectRestrictiveThirdPartyBody &&
      !hasRestrictiveProjectBody &&
      hasDeclaredProjectBody &&
      !hasConflictingProjectBody
    )
      return false
    if (
      !hasRestrictiveProjectBody &&
      hasPureOrSpdxExpression(spdxExpression) &&
      getSupportedSpdxBodyResults().some((result) =>
        spdxIds.has(result.licenseId),
      )
    )
      return false
    if (
      !hasRestrictiveThirdPartyBody &&
      !hasRestrictiveProjectBody &&
      (hasDeclaredProjectBody || !hasConflictingProjectBody)
    )
      return false
  }

  if (!hasDeclaredEntries) {
    if (
      hasSupportedBodyTextWithRestrictiveTail(input, licenses, gnuEvidence) ||
      hasSupportedNormalizedBodyWithRestrictiveTail(
        input,
        licenses,
        gnuEvidence,
      )
    )
      return true
    if (
      hasProjectRestrictivePrefixBeforeContainedSupportedFullLicenseBody(
        input,
        licenses,
        undefined,
        false,
        gnuEvidence,
      )
    )
      return true
    if (getSupportedSpdxBodyResults().length > 0) return false
    if (hasProjectRestrictiveSpdxBody(input, licenses)) return true
    return false
  }

  if (hasDeclaredBodyRestrictiveTail) return true
  if (
    hasProjectRestrictivePrefixBeforeContainedSupportedFullLicenseBody(
      body,
      licenses,
      spdxIds,
      false,
      gnuEvidence,
    )
  )
    return true
  if (
    hasDeclaredGnuCounterpartExactBody(body, spdxIds, licenseById) ||
    hasDeclaredSpdxBodyPrefix(body, spdxIds, licenses, licenseById)
  )
    return false
  if (body && isPermissiveCopyrightNoticePrefix(body)) return false
  if (hasProjectRestrictiveSpdxBody(body, licenses, { declaredIds: spdxIds }))
    return true

  return hasRestrictiveNamedSpdxBody(body, licenses, spdxIds)
}

export interface RankOptions {
  includeDiffs?: boolean
}

export {
  diffInputsForWorkerResponse,
  restoreWorkerResponseDiffInputs,
  type WorkerDiffInputs,
} from './worker-transfer'

function diffDetailsForResult(
  input: string,
  result: MatchResult,
  licenses: LicenseEntry[],
): Pick<MatchResult, 'diff' | 'diffSegments'> | undefined {
  const entry = licenses.find(
    (license) => license.licenseId === result.licenseId,
  )
  if (!entry) return undefined

  const resultDiffInput = diffInputForResult(result)
  const trimmedInput = maskCodeLiterals(resultDiffInput || input, {
    normalizeSourceLineEndings: true,
  }).trim()
  let diffInput = trimmedInput
  if (
    result.inputType !== 'spdx-expression' &&
    hasSpdxIdentifierDeclarationLine(trimmedInput)
  ) {
    const knownIds = knownIdsFor(licenses)
    diffInput = bodyWithoutSpdxLines(trimmedInput, knownIds)
    if (!detectSpdxIdentifier(trimmedInput, knownIds)) {
      diffInput =
        bodyWithoutBenignMalformedSpdxAnnotationLines(
          trimmedInput,
          knownIds,
          getHeaderAliases(licenses),
        ) || diffInput
    }
    if (!diffInput) return undefined
  }
  const normalizedInput = normalizeStrict(diffInput)
  const normalizedLicenseText = normalizeStrict(entry.text)
  if (normalizedInput === normalizedLicenseText) {
    const diffSegments: MatchResult['diffSegments'] = [
      {
        type: 'equal',
        text: 'No material differences after normalization.',
      },
    ]
    return {
      diff: formatDiffSegments(diffSegments),
      diffSegments,
    }
  }

  const diffSegments = explainNormalizedDiffSegments(
    normalizedInput,
    normalizedLicenseText,
  )
  return {
    diff: formatDiffSegments(diffSegments),
    diffSegments,
  }
}

function resultsWithDiffDetails(
  input: string,
  results: MatchResult[],
  licenses: LicenseEntry[],
  includeDiffs = true,
  resultLimit = maxDiffResults,
): MatchResult[] {
  // Qualify the published confidence after ranking: shingle scores and order
  // still describe similarity, not equality of the complete document.
  results = results.map((result) => {
    if (result.scoreIsSynthetic) return result
    const body = diffInputForResult(result) ?? input
    const entry = licenses.find(
      (license) => license.licenseId === result.licenseId,
    )
    if (!entry) return result
    const evidence = (result as ScopedMatchResult)[scoringEvidence]
    const scoped = evidence?.body
    if (scoped !== undefined) result = attachDiffInputToResult(result, scoped)
    if (result.flags.needsManualReview) return result
    const nearExact =
      result.confidence === 'Exact' ||
      (result.confidence === 'Likely' &&
        (result.inputType === 'full-license-text' || scoped !== undefined) &&
        result.score.recall >= 0.9)
    if (
      !nearExact &&
      !(
        ['Likely', 'Possible'].includes(result.confidence) &&
        result.score.recall >= 0.9
      )
    )
      return result
    const identity = scoringBodyIdentity(
      scoped ?? body,
      entry,
      licenses,
      false,
      evidence?.grants,
    )
    return identity === 'unverified-field' ||
      (nearExact && identity !== 'canonical' && identity !== 'scoped')
      ? modifiedBodyResult(result, identity)
      : result
  })
  if (!includeDiffs) return attachDiffInput(results, input, false)
  return results.map((result, index) => {
    if (index >= resultLimit) return result

    const diffDetails = diffDetailsForResult(input, result, licenses)
    return diffDetails ? { ...result, ...diffDetails } : result
  })
}

function licenseConflictFromDetection(
  conflict: GnuFamilyConflictDetection,
): LicenseConflict {
  const details: string[] = []
  const reasons = conflict.aggregateReasons || conflict.reasons
  const hasAggregateReasons = Boolean(conflict.aggregateReasons)
  const usesDocumentScopedWording =
    hasAggregateReasons || Boolean(conflict.hasMultipleGnuDocuments)
  if (reasons.includes('conflicting-identity-anchors')) {
    details.push(
      usesDocumentScopedWording
        ? 'At least one GNU license document contains conflicting GPL-3.0 ' +
            'and AGPL-3.0 identity evidence.'
        : 'The document contains conflicting GPL-3.0 and AGPL-3.0 identity ' +
            'evidence.',
    )
  }
  if (reasons.includes('unresolved-identity-anchors')) {
    details.push(
      usesDocumentScopedWording
        ? 'At least one GNU license document contains identity anchors that ' +
            'could not be resolved.'
        : 'One or more GNU license identity anchors could not be resolved.',
    )
  }
  if (
    reasons.includes('declared-identity-mismatch') &&
    (usesDocumentScopedWording || conflict.documentIdentity)
  ) {
    details.push(
      usesDocumentScopedWording
        ? 'At least one GNU license document declares a family that its ' +
            'formal terms do not corroborate.'
        : `The document declares ${conflict.documentIdentity?.declaredFamily}-3.0, ` +
            'but its formal terms do not match the canonical license text.',
    )
  }
  if (reasons.includes('uncorroborated-identity-anchor')) {
    details.push(
      usesDocumentScopedWording
        ? 'At least one GNU license document contains an identity anchor ' +
            'that its formal terms do not corroborate.'
        : `One identity anchor names ${conflict.relatedFamily}-3.0, but the ` +
            `formal terms are closest to ${conflict.primaryFamily}-3.0 and ` +
            'do not corroborate that identity.',
    )
  }
  if (reasons.includes('foreign-terms')) {
    details.push(
      usesDocumentScopedWording
        ? 'At least one GNU license document contains conflicting GPL-3.0 ' +
            'and AGPL-3.0 terms.'
        : `Conflicting ${conflict.primaryFamily}-3.0 and ` +
            `${conflict.relatedFamily}-3.0 terms were detected; ` +
            'the input is not a standard text for either license.',
    )
  }
  return {
    code: 'gnu-family-conflict',
    primaryFamily: conflict.primaryFamily,
    relatedFamily: conflict.relatedFamily,
    version: conflict.version,
    reasons: conflict.reasons,
    ...(conflict.aggregateReasons
      ? { aggregateReasons: conflict.aggregateReasons }
      : {}),
    affectedLicenseIds: conflict.affectedLicenseIds,
    ...(conflict.documentIdentity
      ? { documentIdentity: conflict.documentIdentity }
      : {}),
    ...(conflict.identityConflict
      ? { identityConflict: conflict.identityConflict }
      : {}),
    ...(conflict.hasMultipleGnuDocuments
      ? { hasMultipleGnuDocuments: true }
      : {}),
    ...(conflict.hasMultipleGnuConflicts
      ? { hasMultipleGnuConflicts: true }
      : {}),
    message: [
      ...(details.length > 0
        ? details
        : ['The GNU license identity could not be resolved.']),
      'Manual review is required.',
    ].join(' '),
  }
}

interface CanonicalPostTerms {
  raw: string
  normalized: string
  segments: Set<string>
}

function canonicalPostTermsCandidates(
  conflict: GnuFamilyConflictDetection,
  licenses: LicenseEntry[],
): CanonicalPostTerms[] {
  const candidates: CanonicalPostTerms[] = []
  const seen = new Set<string>()
  for (const id of [
    conflict.primaryLicenseIds[0],
    conflict.relatedLicenseIds[0],
  ]) {
    const entry = licenses.find((candidate) => candidate.licenseId === id)
    if (!entry) continue
    const end = /end\s+of\s+terms\s+and\s+conditions/i.exec(entry.text)
    if (!end) continue
    const raw = entry.text.slice((end.index ?? 0) + end[0].length)
    const normalized = normalizeLoose(raw)
    if (seen.has(normalized)) continue
    seen.add(normalized)
    candidates.push({
      raw,
      normalized,
      segments: new Set(
        bodyTextSegments(raw).map(normalizeStrict).filter(Boolean),
      ),
    })
  }
  return candidates
}

function matchingCanonicalPostTerms(
  rawTail: string,
  candidates: CanonicalPostTerms[],
): { candidate: CanonicalPostTerms; normalized: boolean } | undefined {
  const exact = candidates
    .filter((candidate) => candidate.raw && rawTail.startsWith(candidate.raw))
    .sort((left, right) => right.raw.length - left.raw.length)[0]
  if (exact) return { candidate: exact, normalized: false }

  const normalizedTail = normalizeLoose(rawTail)
  const normalized = candidates
    .filter(
      (candidate) =>
        candidate.normalized && normalizedTail.startsWith(candidate.normalized),
    )
    .sort((left, right) => right.normalized.length - left.normalized.length)[0]
  return normalized ? { candidate: normalized, normalized: true } : undefined
}

function bodyTextSegmentsAfterNormalizedPrefix(
  rawText: string,
  normalizedPrefix: string,
): string[] | undefined {
  const ranges = bodyTextSegmentRanges(rawText)
  for (let index = 0; index <= ranges.length; index += 1) {
    const boundary = ranges[index]?.start ?? rawText.length
    const normalizedRawPrefix = normalizeLoose(rawText.slice(0, boundary))
    if (normalizedRawPrefix === normalizedPrefix) {
      return ranges.slice(index).map((range) => range.text)
    }
    if (!normalizedPrefix.startsWith(normalizedRawPrefix)) break
  }
  return undefined
}

function canonicalPreTermsSegments(
  conflict: GnuFamilyConflictDetection,
  licenses: LicenseEntry[],
): Set<string> {
  const primaryEntry = licenses.find(
    (entry) => entry.licenseId === conflict.primaryLicenseIds[0],
  )
  if (!primaryEntry) return new Set()
  const terms = /^\s*terms\s+and\s+conditions\s*$/im.exec(primaryEntry.text)
  if (!terms) return new Set()
  return new Set(
    bodyTextSegments(primaryEntry.text.slice(0, terms.index))
      .map(normalizeStrict)
      .filter(Boolean),
  )
}

function canonicalGnuDocumentSegments(
  conflict: GnuFamilyConflictDetection,
  licenses: LicenseEntry[],
): Set<string> {
  const ids = [conflict.primaryLicenseIds[0], conflict.relatedLicenseIds[0]]
  const segments = new Set<string>()
  for (const id of ids) {
    const entry = licenses.find((candidate) => candidate.licenseId === id)
    if (!entry) continue
    const end = /end\s+of\s+terms\s+and\s+conditions/i.exec(entry.text)
    if (!end) continue
    const document = entry.text.slice(0, (end.index ?? 0) + end[0].length)
    for (const segment of bodyTextSegments(document)) {
      const normalized = normalizeStrict(segment)
      if (normalized) segments.add(normalized)
    }
  }
  return segments
}

interface CanonicalCopyrightTemplate {
  chunks: string[]
  ownerFields: boolean[]
}

const scoringCopyrightField =
  /(?:<program> )?\bcopyright\s*(?:\(c\)|\u00a9)?\s*(?:\[yyyy\]|<year>)(?:\s+(\[name of copyright owner\]|<owner(?: organization name)?>|<name of author>|<copyright holders?>|<copyright holder\(s\)>))?/gi

const scoringBodyCache = new WeakMap<
  LicenseEntry,
  { text: string; folded: string }
>()

// These checks describe complete exterior clauses, not whether their assertions
// apply. Project, dependency, conditional and GNU conflicts are decided before
// publishing scores. Never certify a clause from a matching substring.
function isScoringBodyAnnotation(
  text: string,
  entry: LicenseEntry,
  licenses: LicenseEntry[],
  grants?: Set<string>,
  depth = 0,
): boolean {
  const note = text.trim().replaceAll('\uFF1A', ':')
  if (!note) return true
  if (note.length >= 200 && depth < 5) {
    // Each independent document must be continuous and complete. Never use
    // loose/ASCII shingles to subtract one candidate from another's evidence.
    const folded = note.replaceAll('\n', ' ')
    for (const other of licenses) {
      if (other.text.length > note.length * 2) continue
      const document = foldedScoringBody(other)
      const start = folded.indexOf(document)
      if (
        !document ||
        start < 0 ||
        (start > 0 && folded[start - 1] !== ' ') ||
        (start + document.length < folded.length &&
          folded[start + document.length] !== ' ')
      )
        continue
      return (
        isScoringBodyAnnotation(
          note.slice(0, start),
          entry,
          licenses,
          grants,
          depth + 1,
        ) &&
        isScoringBodyAnnotation(
          note.slice(start + document.length),
          entry,
          licenses,
          grants,
          depth + 1,
        )
      )
    }
  }
  if (
    note.length > headerContextCharacterLimit * 4 ||
    /[^\w\s.,;:()?'/-]/.test(note)
  )
    return false
  if (note.includes('\n') && isInactiveScoringLabelBlock(note)) return true
  const sentences = note
    .split(/[.;](?:\s+|$)/)
    .map((part) => part.trim())
    .filter(Boolean)
  let foreign = false
  const accept = (part: string): boolean => {
    const loose = normalizeHeaderLoose(part)
    const section = scoringSectionScope(part, loose)
    if (section) {
      foreign = section === 'foreign'
      return true
    }
    if (
      !grants?.has(part) &&
      !isScoringMetadataClause(part, entry, licenses, grants, foreign)
    )
      return false
    if (
      annotatedThirdPartyRestrictiveSubject(part) !== undefined ||
      isScoringDependencyIntroduction(loose)
    )
      foreign = true
    else if (
      foreign &&
      (hasExplicitProjectRestrictiveCarryBoundary(part, loose) ||
        strongProjectSubjectPattern.exec(loose)?.index === 0)
    )
      foreign = false
    return true
  }
  return (
    sentences.length > 0 &&
    sentences.every((part) => {
      if (accept(part.replaceAll('\n', ' '))) return true
      // A physical break can wrap a clause or start the next one. Require a
      // complete interpretation for each run and never skip an unknown line.
      const pieces = part.split(/\n|,\s*(?:but|and|however|yet)\s+/i)
      if (
        pieces.length < 2 ||
        pieces.length > licenseRestrictionClauseScanLimit
      )
        return false
      let pending = ''
      for (const piece of pieces) {
        pending = pending ? pending + ' ' + piece.trim() : piece.trim()
        if (accept(pending)) pending = ''
      }
      return !pending
    })
  )
}

function scoringSectionScope(
  raw: string,
  loose: string,
): 'foreign' | 'project' | undefined {
  if (!/^[\w -]+:?$/.test(raw)) return undefined
  if (
    /^(?:(?:third party|bundled|vendored|external)(?: notices?| licen[cs]es?| metadata)?|(?:dependency|library|documentation) (?:metadata|notices?|licen[cs]es?))$/.test(
      loose,
    ) ||
    (raw.endsWith(':') &&
      scoringForeignNounPattern.test(
        loose.replace(/^(?:the|this|that) /, ''),
      ) &&
      isThirdPartyLicenseLabelSuffixBoundary(loose))
  )
    return 'foreign'
  if (
    (raw.endsWith(':') ||
      normalizedStandaloneLicenseLabelWithPrefixPattern.test(loose)) &&
    isCurrentLicenseLabelSuffixBoundary(loose)
  )
    return 'project'
  return undefined
}

function isInactiveScoringLabelBlock(note: string): boolean {
  const historicalHeader =
    /^(?:previously|formerly|originally) (?:licensed|distributed|released) (?:as|under)$/
  if (
    !note.split('\n').every((line) => {
      const loose = normalizeHeaderLoose(line)
      if (
        historicalHeader.test(loose) ||
        scopedAwayLicenseLabelSuffixPattern.test(loose) ||
        normalizedStandaloneLicenseLabelPattern.test(loose) ||
        restrictiveLicenseLabelConflictValuePattern.test(loose)
      )
        return true
      const label = normalizedInlineLicenseLabelPattern.exec(loose)
      return (
        !!label &&
        restrictiveLicenseLabelConflictValuePattern.test(
          loose.slice(label[0].length).trim(),
        )
      )
    })
  )
    return false
  // Only the existing scope resolver may exclude a restrictive label. Verify
  // that the entire remainder is empty or just its detached history heading.
  const residual =
    bodyWithoutInactiveRestrictiveLicenseLabelValueDeclarations(note)
  return (
    residual !== note &&
    (!residual || historicalHeader.test(normalizeHeaderLoose(residual)))
  )
}

function isScoringDependencyIntroduction(loose: string): boolean {
  const intro = /^(.+) (?:uses?|bundles?|includes?|vendors?) (.+)$/.exec(loose)
  if (!intro || !licenseApplicationProjectObjectPattern.test(intro[1]))
    return false
  const object = intro[2].replace(/^(?:some|several|multiple) /, '')
  return (
    completeThirdPartyTailObjectPattern.test(object) &&
    hasExplicitThirdPartyBodyContextSegment(object)
  )
}

const scoringForeignNounPattern = new RegExp(
  '^' + thirdPartyTailQualifiedNounPattern + '$',
)
const scoringForeignProhibition = new RegExp(
  `^${passiveRestrictionActionPattern} (?:is |are )?${passiveProhibitionWord}$`,
)
const scoringQualifiedProhibition = new RegExp(
  `^(?:(?:formerly|previously|historically) )?(?:distribution|redistribution|copying|use|modification) (?:is|was|has been) (?:(?:not|never|neither) )?${passiveProhibitionWord}(?: nor ${passiveProhibitionWord})?(?: in (?:previous|earlier) (?:versions?|releases?))?$`,
)
const scoringPurposeSuffix = new RegExp(
  ' for ' +
    permittedUsePurposePattern +
    ' (?:use|usage|distribution|redistribution) only$',
)
const scoringCarriedPurpose = new RegExp(
  '^(?:it|they|(?:the|this|that) ' +
    thirdPartyTailQualifiedNounPattern +
    ') (?:is|are) (?:restricted|limited) to ' +
    permittedUsePurposePattern +
    ' (?:use|usage|distribution|redistribution) only$',
)

function isScoringInformationCommand(command: string): boolean {
  return (
    command === 'contact us' ||
    (/^(?:please )?(?:contact|ask|notify|read|consult|check|review|see|refer to) /.test(
      command,
    ) &&
      completeRestrictionInstructionPattern.exec(command)?.[0] === command)
  )
}

function isScoringReferenceNote(note: string, loose: string): boolean {
  const comma = note.indexOf(',')
  if (comma > 0) {
    const words = aliasWords(note.slice(0, comma))
    const command = normalizeHeaderLoose(note.slice(comma + 1))
    if (
      words[0] === 'for' &&
      words.length <= 4 &&
      isBenignForTail(words, 0) &&
      !isBenignForTail(words.slice(0, -1), 0) &&
      isScoringInformationCommand(command)
    )
      return true
  }
  const limitation =
    /^(.+) (?:is|are) ((?:limited|restricted) to (?:the )?extent (?:(?:permitted|required|allowed) by (?:applicable )?(?:law|statute|regulation)|of (?:direct|actual) damages))$/.exec(
      loose,
    )
  return (
    !!limitation &&
    (limitation[1] === 'liability' ||
      limitation[1] === 'it' ||
      licenseApplicationProjectObjectPattern.test(limitation[1])) &&
    isBenignLegalLimitationTail(limitation[2].split(' '), 0)
  )
}

function isScoringMetadataClause(
  note: string,
  entry: LicenseEntry,
  licenses: LicenseEntry[],
  grants?: Set<string>,
  foreign = false,
): boolean {
  if (annotatedThirdPartyRestrictiveSubject(note) !== undefined) return true
  const loose = normalizeHeaderLoose(note)
  if (isScoringReferenceNote(note, loose)) return true
  if (
    isRestrictionQuestion(note) &&
    standalonePassiveProhibitionPattern.test(loose)
  )
    return true
  if (isPassiveBrandingRestriction(loose)) return true
  if (isScoringDependencyIntroduction(loose)) return true
  if (isScoringPermissionClause(loose, foreign)) return true
  if (
    foreign &&
    !strongProjectSubjectPattern.test(loose) &&
    (thirdPartyRestrictiveStateSegmentPattern.test(loose) ||
      scoringCarriedPurpose.test(loose) ||
      permittedUseClauseMatch(loose)?.index === 0 ||
      /^(?:it is|they are) licensed under (?:its|their) own terms$/.test(
        loose,
      ) ||
      scoringForeignProhibition.test(loose))
  )
    return true
  const mention =
    /^(.+) and ([a-z0-9.+-]+) is mentioned in the documentation$/i.exec(note)
  if (
    mention &&
    grants?.has(mention[1]) &&
    knownIdsFor(licenses).has(mention[2])
  )
    return true
  const aliases = getHeaderAliases(licenses)
  const annotated = trailingParenthesizedAnnotation(note)
  if (
    annotated
      ? completeThirdPartyTailObjectPattern.test(
          normalizeHeaderLoose(annotated.annotation),
        )
      : foreign
  ) {
    const header = annotated?.header ?? note
    const intro = affirmativeSpdxBodyPrefix.exec(header)
    const value = normalizeHeaderLoose(header.slice(intro?.[0].length ?? 0))
    const scope = scoringPurposeSuffix.exec(value)
    if (
      (!intro ||
        !strongProjectSubjectPattern.test(normalizeHeaderLoose(intro[0]))) &&
      scope &&
      aliases.some((a) => a.words.join(' ') === value.slice(0, scope.index))
    )
      return true
  }
  const alias = (value: string) =>
    aliases.some(
      (a) => a.licenseId === entry.licenseId && a.words.join(' ') === value,
    )
  const value = note.replace(affirmativeSpdxBodyPrefix, '')
  const label = /^(?:licen[cs]e(?: identifier)?):\s*(.+)$/i.exec(note)
  if (label && hasValidSpdxExpressionShape(label[1])) {
    const parsed = spdxDetectionForExpression(
      label[1],
      label[1].length,
      knownIdsFor(licenses),
    )
    if (
      parsed?.ids.length &&
      parsed.ids.every((id) => knownIdsFor(licenses).has(id)) &&
      parsed.unsupportedIds.length === 0 &&
      !parsed.hasWithException
    )
      return true
  }
  if (
    foreign &&
    (alias(loose) ||
      aliases.some((a) => a.words.join(' ') === loose) ||
      (label &&
        restrictiveLicenseLabelConflictValuePattern.test(
          normalizeHeaderLoose(label[1]),
        )))
  )
    return true
  if (alias(normalizeHeaderLoose(value)))
    return !gnuFamilyIds.has(entry.licenseId) || grants?.has(note) === true
  if (isScoringDeclaration(note, entry, aliases)) return true
  if (isScoringRequirement(loose)) return true
  if (isDeclaredSourceDistributionSummary(note, new Set([entry.licenseId])))
    return true
  if (
    /^(?:see|refer to|consult) (?:the )?(?:licen[cs]e(?: file| document)?|documentation|manual|readme)(?: for details)?$/.test(
      loose,
    )
  )
    return true
  const location =
    /^(.+) (?:is|are) (?:available|included) in (?:a |the )?(?:separate )?(?:file|document)$/.exec(
      loose,
    )
  if (location && isScopedAwayLicenseHeaderContext(location[1])) return true
  const denial = projectPermissionPurposeDenialPattern.exec(loose)
  if (denial) {
    const prefix = loose.slice(0, denial.index).trim()
    const suffix = loose.slice(denial.index + denial[0].length).trim()
    if (
      permissionDenialClaimPrefixPattern.exec(prefix)?.index === 0 &&
      /^(?:is false|is incorrect|is not true)$/.test(suffix)
    )
      return true
    if (!suffix && /^(?:it is (?:not true|false|incorrect) that)$/.test(prefix))
      return true
    const attribution =
      /^(.+) (?:states|says) that(?: attribution is required and(?: unlike this project)?)?$/.exec(
        prefix,
      )
    const owner =
      attribution?.[1] ?? (prefix.startsWith('for ') ? prefix.slice(4) : '')
    if (!suffix && completeThirdPartyTailObjectPattern.test(owner)) return true
    const coordinated = /^(.+) and its (.+?) for (.+)$/.exec(owner)
    if (
      !suffix &&
      coordinated &&
      completeThirdPartyTailObjectPattern.test(coordinated[1]) &&
      scoringForeignNounPattern.test(coordinated[2]) &&
      licenseApplicationProjectObjectPattern.test(coordinated[3])
    )
      return true
  }
  if (
    passiveRestrictionPhrasePattern.test(loose) &&
    !hasRightsReservedRestrictionTail(note) &&
    scoringQualifiedProhibition.test(loose)
  )
    return true
  if (permittedUseRestriction(loose) === false) return true
  const state = /^(.+) (?:is|are) (?:(not|never) )?(.+)$/.exec(loose)
  if (!state || !restrictiveLicenseLabelConflictValuePattern.test(state[3]))
    return false
  if (completeThirdPartyTailObjectPattern.test(state[1]))
    return hasExplicitThirdPartyBodyContextSegment(state[1])
  return (
    !!state[2] &&
    projectOwnedLicenseSubjectSuffixPattern.exec(state[1])?.index === 0 &&
    isNegatedRestrictiveLicenseTerm(loose, loose.length - state[3].length)
  )
}

function isScoringDeclaration(
  note: string,
  entry: LicenseEntry,
  aliases: HeaderAlias[],
): boolean {
  const clauses = note.split(
    /(?:,?\s+but\s+|,?\s+(?:and|or|nor)\s+(?=(?:this|the|these|our|it|its|they)\b(?:\s+[\w'-]+){0,4}\s+(?:is|are|was|will|may|has|have|isn['’]t)\b))/i,
  )
  const isAlias = (name: string, own: boolean) => {
    const value = name.replace(/^(?:either |both )?(?:the )?/, '')
    if (
      aliases.some(
        (a) =>
          (!own || a.licenseId === entry.licenseId) &&
          a.words.join(' ') === value,
      )
    )
      return true
    if (own) return false
    const family = gnuFamilyPattern.exec(value)
    return (
      (family?.index === 0 &&
        /^(?: version \d+(?: \d+)?)?$/.test(value.slice(family[0].length))) ||
      Array.from(gnuFamilyIds).some(
        (id) => id.toLowerCase().replace(/[.-]/g, ' ') === value,
      )
    )
  }
  return clauses.every((clause) => {
    let loose = normalizeHeaderLoose(clause)
    const qualified =
      hasHistoricalLicenseLabelContext(loose) ||
      hasUnassertedLicenseStatementContext(loose) ||
      isScopedAwayLicenseHeaderContext(loose) ||
      hasExplicitThirdPartyBodyContextSegment(loose)
    if (/^(?:if|unless)\b/i.test(clause) && clause.includes(',')) {
      const command = normalizeHeaderLoose(
        clause.slice(clause.indexOf(',') + 1),
      )
      if (isScoringInformationCommand(command))
        loose = normalizeHeaderLoose(
          clause
            .slice(0, clause.indexOf(','))
            .replace(/^(?:if|unless)\s+/i, ''),
        )
    }
    if (
      /^(?:if|unless)\b/i.test(clause.trim()) &&
      clause.includes(',') &&
      /^(?:if|unless) (?:needed|(?:the )?licen[cs]e file is missing(?: and redistribution is required)?)$/i.test(
        clause.slice(0, clause.indexOf(',')).trim(),
      )
    )
      loose = normalizeHeaderLoose(clause.slice(clause.indexOf(',') + 1))
    loose = loose
      .replace(/ (?:if|unless) (?:the )?license file is missing$/, '')
      .replace(
        /^(?:previously|formerly|historically|it is not true that|and|but|now) /,
        '',
      )
    // Bound the subject and predicate before consulting the existing header
    // parser. Its alias prefix alone cannot certify unknown trailing words.
    const copula =
      /\b(?:is|are|was|were|has|have|isn t|aren t|will|may|used to be)\b/.exec(
        loose,
      )
    if (!copula) return false
    const subject = loose.slice(0, copula.index).trim()
    const relation = /^(.+?) (?:of|for|used by|within) (.+)$/.exec(subject)
    const externalSubject =
      isScopedAwayLicenseHeaderContext(
        subject.replace(/^(the )?third party /, '$1'),
      ) ||
      completeThirdPartyTailObjectPattern.test(subject) ||
      (relation &&
        completeThirdPartyTailObjectPattern.test(relation[1]) &&
        projectOwnedLicenseSubjectSuffixPattern.exec(relation[2])?.index === 0)
    if (
      subject &&
      subject !== 'it' &&
      subject !== 'they' &&
      projectOwnedLicenseSubjectSuffixPattern.exec(subject)?.index !== 0 &&
      !externalSubject
    )
      return false
    const predicate = loose
      .slice(copula.index)
      .replace(
        /^(?:(?:is|are|was|were|has|have|will|may|been|be|not|never|no longer|isn t|aren t|now|currently|used to be) )+/,
        '',
      )
    if (['unlicensed', 'open source', 'free software'].includes(predicate))
      return true
    if (
      (qualified || copula[0] === 'used to be' || externalSubject) &&
      restrictiveLicenseLabelConflictValuePattern.test(predicate)
    )
      return true
    const header = cloneLicenseHeaderPattern().exec(predicate)
    if (header?.index !== 0) return false
    const names = predicate.slice(header[0].length)
    if (
      clauses.length > 1 &&
      /^(?:its|a|the) (?:new|original) name$/.test(names) &&
      /^(?:distributed|released) under /.test(predicate)
    )
      return true
    if (
      /^(?:any|an?) (?:open source |free software |standard )?license$/.test(
        names,
      ) &&
      hasGenericNegatedProjectLicenseLabelLine(loose)
    )
      return true
    const own =
      !qualified &&
      !externalSubject &&
      !/\b(?:not|never|no longer|isn t|was|were|will|may)\b/.test(loose)
    if (isAlias(names, own)) return true
    // Loose normalization drops commas. Only restore a list interpretation
    // inside a negated header whose actual operands contain that separator.
    if (
      /\b(?:not|never|isn t|aren t|no longer)\b/.test(loose) &&
      /\bunder\s+[^,]+,\s*\S/i.test(clause) &&
      parseGnuGrantAliasList(names, 0, aliases)
    )
      return true
    const operands = names.split(/ (?:and|or|nor) (?!later\b)/)
    return (
      operands.every((name) => isAlias(name, false)) &&
      (!own || operands.some((name) => isAlias(name, true)))
    )
  })
}

function isScoringPermissionClause(loose: string, foreign: boolean): boolean {
  const words = loose.split(' ')
  const right = permissionRequiredSubjectEnd(words, 0)
  if (right === undefined) return false
  let end = right
  if (words[end] === 'of') {
    end = words.findIndex(
      (word, i) =>
        i > right + 1 &&
        (projectLicenseRequirementVerbs.has(word) ||
          word === 'is' ||
          word === 'are'),
    )
    if (end < 0) return false
    const owner = words.slice(right + 1, end).join(' ')
    foreign = completeThirdPartyTailObjectPattern.test(owner)
    if (!foreign && !licenseApplicationProjectObjectPattern.test(owner))
      return false
  }
  const verbLength = projectLicenseRequirementVerbs.has(words[end])
    ? 1
    : /^(?:is|are) subject to$/.test(words.slice(end, end + 3).join(' '))
      ? 3
      : 0
  if (!verbLength) return false
  const object = words.slice(end + verbLength)
  if (
    (end !== right || verbLength !== 1) &&
    object.some((_, i) => isPermissionNoticeReferenceAt(object, i))
  ) {
    if (
      isScoringRequirement(
        [...words.slice(0, right), 'requires', ...object].join(' '),
      )
    )
      return true
  }
  return (
    (object[0] === 'no' || foreign) &&
    permissionRequirementWords.has(object.at(-1) ?? '') &&
    /^(?:no )?(?:prior )?(?:written )?\w+$/.test(object.join(' '))
  )
}

function isScoringRequirement(loose: string): boolean {
  const words = loose.split(' ')
  const subject = projectAdditionalLicenseRequirementPattern.exec(loose)
  if (subject?.index === 0) {
    const end = additionalLicenseRequirementObjectEnd(
      words,
      subject[0].split(' ').length,
    )
    if (
      end !== undefined &&
      classifyAdditionalLicenseSupportPurpose(words, end, true) === 'support'
    )
      return true
  }
  const end = permissionRequiredSubjectEnd(words, 0)
  if (end !== undefined && projectLicenseRequirementVerbs.has(words[end])) {
    const object = words.slice(end + 1).join(' ')
    if (
      /^no (?:prior )?(?:written )?(?:consent|permission|approval)$/.test(
        object,
      )
    )
      return true
    const notice = words.findIndex(
      (word, i) =>
        i > end &&
        /^(?:permissions?|licen[cs]es?|agreements?)$/.test(word) &&
        isPermissionNoticeReferenceAt(words, i),
    )
    if (
      notice > end &&
      (/^(?:(?:this|the) )?permissions?$/.test(
        words.slice(end + 1, notice + 1).join(' '),
      ) ||
        additionalLicenseRequirementObjectEnd(
          words.slice(0, notice + 1),
          end + 1,
        ) ===
          notice + 1) &&
      hasWrappedNoticeRequirementContinuation(
        loose,
        words.slice(0, notice + 1).join(' '),
      )
    )
      return true
  }
  const objectStart =
    /^(?:you may (?:obtain|purchase|acquire)|contact us to (?:purchase|obtain)|no) /.exec(
      loose,
    )
  const negated =
    end === undefined
      ? null
      : /^(?:does not require|is not subject to) /.exec(
          words.slice(end).join(' '),
        )
  const start = objectStart
    ? objectStart[0].trim().split(' ').length
    : negated && end !== undefined
      ? end + negated[0].trim().split(' ').length
      : 0
  const licenseEnd = additionalLicenseRequirementObjectEnd(words, start)
  if (licenseEnd !== undefined) {
    const required = matchesWordsAt(words, licenseEnd, ['is', 'required'])
    const purpose = required ? licenseEnd + 2 : licenseEnd
    if (
      classifyAdditionalLicenseSupportPurpose(words, purpose, true) ===
      'support'
    )
      return true
    if (start > 0 && hasCompleteLicensePurpose(words, purpose)) return true
  }
  if (/^you must (?:retain|preserve|include) /.test(loose)) {
    const noun =
      /^(?:a |the |this )?(?:license|copyright|permission) notices?\b/.exec(
        words.slice(3).join(' '),
      )
    if (noun && hasCompleteLicensePurpose(words, 3 + noun[0].split(' ').length))
      return true
  }
  const negation = words.findIndex((word) =>
    noPrefixedRestrictionNegationWords.has(word),
  )
  return (
    negation > 0 &&
    hasNoPrefixedRestrictionNegationTail(words, 0) &&
    (negation + 1 === words.length ||
      (negation + 2 === words.length && words.at(-1) === 'apply'))
  )
}

function hasCompleteLicensePurpose(words: string[], start: number): boolean {
  if (start === words.length) return true
  if (
    words[start] === 'for' &&
    permissionRequiredSubjectEnd(words, start + 1) === words.length
  )
    return true
  return (
    words[start] === 'to' &&
    (words[start + 1] === 'use' ||
      modalRestrictionActionWords.has(words[start + 1])) &&
    licenseApplicationProjectObjectPattern.test(
      words.slice(start + 2).join(' '),
    )
  )
}

// Remove only whole exterior lines certified by the project grant resolver.
// All other characters, including unrecognized notes, stay in the score/diff.
function bodyOutsideVerifiedGrants(
  input: string,
  grants: Set<string>,
): string | undefined {
  let body = input.trim()
  const matches = (line: string) =>
    grants.has(line.trim().replace(/\.$/, '').replace(/\s+/g, ' '))
  let consumed = false
  for (let n = 0; n < licenseRestrictionClauseScanLimit; n++) {
    const first = body.indexOf('\n')
    if (first < 0) break
    if (first <= headerContextCharacterLimit && matches(body.slice(0, first))) {
      body = body.slice(first + 1).trimStart()
    } else {
      const last = body.lastIndexOf('\n')
      if (
        body.length - last > headerContextCharacterLimit ||
        !matches(body.slice(last + 1))
      )
        break
      body = body.slice(0, last).trimEnd()
    }
    consumed = true
  }
  return consumed && body ? body : undefined
}

function scoringCommentBody(text: string, license: string): string | undefined {
  if (!text.startsWith('/*')) return undefined
  const close = text.indexOf('*/')
  if (close < 0) return undefined
  const title = license.split('\n', 1)[0].trim()
  const comment = stripCommentShell(text.slice(0, close + 2)).trim()
  if (!title || comment === title || !comment.startsWith(title))
    return undefined
  const tail = text.slice(close + 2).trim()
  const remainder = tail ? (proseAfterLicenseComment(tail) ?? tail) : ''
  return remainder ? comment + '\n\n' + remainder : comment
}

function scoringBodyProse(input: string, license: string): string {
  const text = /^(?:`{3,}|~{3,})/.test(input)
    ? maskCodeLiterals(input, { separateContainers: true })
    : input
  const scoped = scoringCommentBody(text, license)
  if (scoped !== undefined) return scoped
  const prose = stripCommentShell(text).trim()
  if (!text.startsWith('/*')) return prose
  const close = text.indexOf('*/')
  if (close < 0) return prose
  const title = license.split('\n', 1)[0].trim()
  const comment = stripCommentShell(text.slice(0, close + 2)).trim()
  if (comment === title && prose.startsWith(title + '\n' + title + '\n'))
    return prose.slice(title.length + 1)
  return prose
}

function hasCanonicalScoringBody(
  input: string,
  entry: LicenseEntry,
  licenses: LicenseEntry[],
  requireNonAsciiOwner = false,
): boolean {
  return (
    scoringBodyIdentity(input, entry, licenses, requireNonAsciiOwner) ===
    'canonical'
  )
}

type ScoringBodyIdentity =
  | 'canonical'
  | 'scoped'
  | 'extra-text'
  | 'unverified'
  | 'unverified-field'

function isScoringCopyrightOwner(
  owner: string,
  licenses: LicenseEntry[],
): boolean {
  if (owner.includes('\n')) {
    // A soft wrap may join words in an organization name, not arbitrary
    // title-cased prose that happens to end in a company suffix.
    const joined = owner.replace('\n', ' ')
    if (
      !/^[A-Z][a-z]+(?: (?:Computing|Research|Software))? (?:Consortium|Foundation|Corporation|Company|Inc\.?|Ltd\.?)$/.test(
        joined,
      ) ||
      immediateRestrictionConditionPattern.test(joined.toLowerCase()) ||
      /^(?:When|Who|What|Why|Where|How|Which|May|Can|Does|Will|Is|Are|Must|Shall|Provided|Only|No|Not|Pay|Use)\b/.test(
        joined,
      )
    )
      return false
    owner = joined
  }
  const name = owner
    .replace(/ <[\w.%+-]+@[\w-]+(?:\.[\w-]+)+>$/, '')
    .replaceAll('\u2019', "'")
    .normalize('NFD')
    .replace(/([a-zA-Z])[\u0300-\u036f]+/g, '$1')
  // Fold Latin accents for the word checks, but never drop an unparsed word.
  if (
    !/^[a-zA-Z0-9 .'&,_-]+$/.test(name) ||
    !/[a-zA-Z]/.test(name) ||
    /\s-\s/.test(name)
  )
    return false
  // A handle or given name and surname may be lowercase. For longer names
  // require name-like components, not an open-ended sequence of prose.
  const words = name.split(' ')
  if (
    /\b(?:provided|unless|must|shall|requires?|is|are)\b /i.test(name) ||
    (words.length > 2 &&
      !words.every(
        (word) =>
          /[A-Z]/.test(word) ||
          /^(?:and|of|for|de|del|la|van|von|&)$/.test(word),
      ))
  )
    return false
  // A new sentence is not part of the owner merely because it fits on the line.
  for (const period of name.matchAll(/\.(?= )/g)) {
    if (
      !/\b(?:dr|[a-z])$/i.test(name.slice(0, period.index)) &&
      !(
        isAbbreviationSentenceBoundary(name, period.index) &&
        /^ and /i.test(name.slice(period.index + 1))
      )
    )
      return false
  }
  return isCompleteCanonicalCopyrightField(
    '<year> ' + normalizeHeaderLoose(name),
    true,
    getHeaderAliases(licenses),
  )
}

function foldedScoringBody(entry: LicenseEntry): string {
  let cached = scoringBodyCache.get(entry)
  if (!cached || cached.text !== entry.text) {
    cached = {
      text: entry.text,
      folded: stripCommentShell(entry.text).replace(/\s+/g, ' ').trim(),
    }
    scoringBodyCache.set(entry, cached)
  }
  return cached.folded
}

function scoringBodyIdentity(
  input: string,
  entry: LicenseEntry,
  licenses: LicenseEntry[],
  checkNonAsciiOwnerFrame = false,
  grants?: Set<string>,
): ScoringBodyIdentity {
  if (input === entry.text || input === entry.text.trim())
    return checkNonAsciiOwnerFrame ? 'unverified' : 'canonical'
  const canonical = foldedScoringBody(entry)
  // Keep one character per gap so field boundaries also index the raw layout.
  const fieldLayout = scoringBodyProse(input, entry.text).replace(
    /\s+/g,
    (gap) => {
      if (!/[\r\n\u2028\u2029]/.test(gap)) return ' '
      return /^[ \t]*(?:\r\n|[\r\n\u2028])[ \t]*$/.test(gap) ? '\n' : '\u2029'
    },
  )
  const layout = fieldLayout.replaceAll('\u2029', '\n')
  let body = layout.replaceAll('\n', ' ')
  const title = entry.text.split('\n', 1)[0].trim()
  if (
    title &&
    !body.startsWith(title + ' ') &&
    canonical.startsWith(title + ' ') &&
    body
      .slice(0, title.length + 1)
      .toLowerCase()
      .replace(/\blicence\b/g, 'license') ===
      title.toLowerCase().replace(/\blicence\b/g, 'license') + ' ' &&
    (hasOpeningLicenseTitle(title) ||
      canonicalLicenseHeaderTexts(entry).some(
        (name) => name.toLowerCase() === title.toLowerCase(),
      ))
  ) {
    body = title + body.slice(title.length)
  }

  const classifyRange = (start: number, end: number): ScoringBodyIdentity => {
    if (start === 0 && end === body.length) return 'canonical'
    if (checkNonAsciiOwnerFrame) return 'unverified'
    return (start === 0 || body[start - 1] === ' ') &&
      (end === body.length || body[end] === ' ') &&
      isScoringBodyAnnotation(
        layout.slice(0, start),
        entry,
        licenses,
        grants,
      ) &&
      isScoringBodyAnnotation(layout.slice(end), entry, licenses, grants)
      ? 'scoped'
      : 'extra-text'
  }
  if (!checkNonAsciiOwnerFrame) {
    const start = body.indexOf(canonical)
    if (start >= 0) return classifyRange(start, start + canonical.length)
  }

  let source = 0
  let target = 0
  let start = 0
  let nonAsciiOwner = false
  let unverifiedField = false
  for (const field of canonical.matchAll(scoringCopyrightField)) {
    const fixed = canonical.slice(source, field.index)
    if (source === 0 && fixed && !checkNonAsciiOwnerFrame) {
      start = body.indexOf(fixed)
      if (start < 0) return 'unverified'
      target = start
    }
    if (!body.startsWith(fixed, target)) return 'unverified'
    target += fixed.length
    source = field.index + field[0].length
    // Bound a filled field by the unchanged text immediately following it.
    const anchor = canonical.slice(source, source + 48)
    if (!anchor) return 'unverified'
    const next = body.indexOf(anchor, target)
    if (next < 0) return 'unverified'
    const fieldStart = target
    target = next
    // Do not parse an oversized field, but still compare all remaining fixed
    // chunks. A longer opaque field cannot restore an exact SPDX result.
    if (target - fieldStart > 256) {
      unverifiedField = true
      continue
    }
    const notice = fieldLayout.slice(fieldStart, target)
    if (notice !== field[0]) {
      // GNU's example copyright notice begins with a program identifier.
      // Do not let a sentence or another paragraph fill that slot.
      let attribution = notice
      if (field[0].startsWith('<program> ')) {
        const program = /^(<program>|[a-z][a-z0-9_.+-]*)[ \n]/i.exec(notice)
        if (!program || program[1].toLowerCase() === 'copyright') {
          unverifiedField = true
          continue
        }
        attribution = notice.slice(program[0].length)
      }
      const match =
        /^(?:copyright *(?:\(c\)|\u00a9)?|\(c\)|\u00a9) *(?:<year>|\[yyyy\]|\d{4}(?:[-, ]+\d{4})*)(?: ([^\u2029]+))?$/i.exec(
          attribution,
        )
      if (!match || Boolean(match[1]) !== Boolean(field[1])) {
        unverifiedField = true
        continue
      }
      const owner = match[1]
      if (checkNonAsciiOwnerFrame && owner !== field[1]) {
        if (
          !owner ||
          !/^\p{L}[\p{L}\p{M}]*$/u.test(owner) ||
          /[a-z]/i.test(owner)
        )
          return 'unverified'
        nonAsciiOwner = true
        // The declared-prefix check needs only the exact surrounding body.
        // Final scoring checks the field itself before granting identity.
        continue
      }
      if (
        owner &&
        owner !== field[1] &&
        !isScoringCopyrightOwner(owner, licenses)
      )
        unverifiedField = true
    }
  }
  const suffix = canonical.slice(source)
  if (
    (checkNonAsciiOwnerFrame && !nonAsciiOwner) ||
    !body.startsWith(suffix, target)
  )
    return 'unverified'
  return unverifiedField
    ? 'unverified-field'
    : classifyRange(start, target + suffix.length)
}

function modifiedBodyResult(
  result: MatchResult,
  identity: 'unverified' | 'unverified-field' | 'extra-text',
): MatchResult {
  return {
    ...result,
    confidence: result.confidence === 'Exact' ? 'Likely' : result.confidence,
    flags: { ...result.flags, needsManualReview: true },
    explanation:
      identity === 'extra-text'
        ? `The input differs from the canonical ${result.licenseId} text: the complete body is present with additional text. Review that text before relying on this match.`
        : identity === 'unverified-field'
          ? `The copyright field could not be verified against the canonical ${result.licenseId} text. Review its contents before relying on this match.`
          : `The body differs from the canonical ${result.licenseId} text. Review the changes before relying on this match.`,
  }
}

function modifiedDeclaredBodyResponse(
  body: string,
  expression: string,
  declarations: MatchResult[],
  licenses: LicenseEntry[],
  includeDiffs: boolean,
  includingBareTitle?: string,
  evidence?: GnuBodyProjectEvidence,
): MatchResponse | undefined {
  if (!body || declarations.length !== 1) return undefined
  const result = declarations[0]
  const entry = licenses.find(
    (license) => license.licenseId === result.licenseId,
  )
  if (!entry) return undefined
  if (
    /^(?:third[- ]party|bundled|vendored|external) (?:notices?|licen[cs]es?|components?)\s*:/im.test(
      body,
    )
  ) {
    body =
      splitBeforeThirdPartyFullLicenseBody(body, licenses)?.projectBody ?? body
    if (!body) return undefined
  }
  const identity = scoringBodyIdentity(
    body,
    entry,
    licenses,
    false,
    evidence?.grantClauses.get(entry.licenseId),
  )
  if (
    identity === 'canonical' ||
    identity === 'scoped' ||
    (includingBareTitle &&
      hasCanonicalScoringBody(includingBareTitle, entry, licenses))
  )
    return undefined
  const score = scoreText(body, entry.text)
  if (identity === 'unverified' && (score.f1 < 0.9 || score.recall < 0.9))
    return undefined
  if (
    hasThirdPartyLicenseLabelContext(
      normalizeHeaderLoose(body.split('\n', 1)[0]),
    ) &&
    splitBeforeThirdPartyFullLicenseBody(body, licenses)?.projectBody === ''
  )
    return undefined
  const reviewed = modifiedBodyResult(
    {
      ...result,
      confidence: score.f1 >= 0.9 ? 'Likely' : 'Possible',
      inputType: 'mixed-license-text',
      score,
      scoreIsSynthetic: false,
    },
    identity,
  )
  return {
    inputType: reviewed.inputType,
    spdxExpression: expression,
    results: resultsWithDiffDetails(body, [reviewed], licenses, includeDiffs),
    message:
      identity === 'extra-text'
        ? 'The complete declared license body is present with additional text; manual review is required.'
        : 'The declared license body differs from the canonical text; manual review is required.',
  }
}

function canonicalCopyrightTemplate(
  text: string,
): CanonicalCopyrightTemplate | undefined {
  const fields = text.matchAll(
    /\bcopyright\s*(?:\(c\)|\u00a9)?\s*(?:\[yyyy\]|<year>)(?:\s+(\[name of copyright owner\]|<owner>|<name of author>|<copyright holders?>|<copyright holder\(s\)>))?/gi,
  )
  const chunks: string[] = []
  const ownerFields: boolean[] = []
  let start = 0
  for (const field of fields) {
    chunks.push(
      normalizeLoose(text.slice(start, field.index + 'copyright'.length)),
    )
    ownerFields.push(Boolean(field[1]))
    start = field.index + field[0].length
  }
  if (ownerFields.length === 0) return undefined
  chunks.push(normalizeLoose(text.slice(start)))
  // A final placeholder must never consume the rest of the input.
  if (chunks.some((chunk) => !chunk)) return undefined
  return { chunks, ownerFields }
}

function isCompleteCanonicalCopyrightField(
  field: string,
  hasOwner: boolean,
  aliases: HeaderAlias[],
  allowRestrictions = false,
): boolean {
  const notice = `copyright ${field}`
  // The existing notice checks have bounded contexts; validate the entire field.
  if (notice.length > headerContextCharacterLimit) return false
  const year = /^(?:c )?(?:<year>|yyyy)(?: |$)/.exec(field)
  if (!year || Boolean(field.slice(year[0].length)) !== hasOwner) return false
  if (allowRestrictions) return true
  if (!isPermissiveCopyrightNoticeSegment(notice)) return false
  if (hasRestrictiveLicenseLabelLine(field)) return false
  if (hasLicenseSpecificProjectNegationLine(field)) return false
  const licenseAliasWords = aliases.map((alias) => alias.words)
  for (const match of field.matchAll(cloneLicenseHeaderPattern())) {
    // A filtered corpus may omit the license named in an injected project grant.
    if (
      !isAdjectiveLicenseHeaderPrefix(match[0]) &&
      (hasStrongProjectSubjectHeaderContext(
        field.slice(0, match.index).trim(),
      ) ||
        hasPotentialHeaderAlias(
          wordsAfterHeaderMatch(field, match.index + match[0].length),
          licenseAliasWords,
        ))
    )
      return false
  }
  if (currentProjectNamedHeaderMatches(field, aliases).length > 0) return false
  return true
}

function hasCopyrightFieldRestriction(field: string): boolean {
  const words = field.split(' ')
  return words.some(
    (_word, index) =>
      hasNoPrefixedRestrictionTail(words, index) ||
      hasPermissionRequiredRestrictionAt(words, index) ||
      hasSourceDisclosureRequirementAt(words, index),
  )
}

function completeCanonicalCopyrightTemplateEnd(
  text: string,
  start: number,
  template: CanonicalCopyrightTemplate,
  budget: FullLicensePrefixTotalBudget,
  aliases: HeaderAlias[],
): number | undefined {
  let end = start + template.chunks[0].length
  for (const [index, hasOwner] of template.ownerFields.entries()) {
    if (text[end] !== ' ') return undefined
    const fieldStart = end + 1
    const nextChunk = ' ' + template.chunks[index + 1]
    const anchor = nextChunk.slice(0, 64)
    const window = text.slice(
      fieldStart,
      fieldStart + headerContextCharacterLimit + anchor.length,
    )
    let next = window.indexOf(anchor)
    let matched = false
    while (next >= 0 && next <= headerContextCharacterLimit) {
      budget.anchorChecks += 1
      if (budget.anchorChecks > maxTotalFullLicensePrefixAnchorChecks)
        return undefined
      const nextStart = fieldStart + next
      if (
        text.startsWith(nextChunk, nextStart) &&
        isCompleteCanonicalCopyrightField(
          text.slice(fieldStart, nextStart),
          hasOwner,
          aliases,
        )
      ) {
        end = nextStart + nextChunk.length
        matched = true
        break
      }
      next = window.indexOf(anchor, next + 1)
    }
    if (!matched) return undefined
  }
  return end
}

interface CanonicalLicenseTextIndex {
  looseTexts: Map<string, string[]>
  idsByLicenseId: Map<string, string[]>
  copyrightTemplates: Map<string, CanonicalCopyrightTemplate>
  segmentSequences: string[][]
}

const canonicalLicenseTextIndexCache = new WeakMap<
  LicenseEntry[],
  CanonicalLicenseTextIndex
>()
const nonTargetGnuLicenseCache = new WeakMap<LicenseEntry[], LicenseEntry[]>()

function nonTargetGnuLicenses(licenses: LicenseEntry[]): LicenseEntry[] {
  let entries = nonTargetGnuLicenseCache.get(licenses)
  if (!entries) {
    entries = licenses.filter(
      (entry) => !/^(?:AGPL|GPL)-3\.0-(?:only|or-later)$/.test(entry.licenseId),
    )
    nonTargetGnuLicenseCache.set(licenses, entries)
  }
  return entries
}

function hasUnresolvedGnuDocumentBoundary(
  input: string,
  analysis: GnuFamilyConflictAnalysis | undefined,
  licenses: LicenseEntry[],
): boolean {
  return Boolean(
    !analysis?.conflict &&
    analysis?.hasAmbiguousDocumentBoundary &&
    (analysis.hasPlausibleGnuDocument ||
      !hasContainedSupportedFullLicenseBody(
        input,
        nonTargetGnuLicenses(licenses),
      )),
  )
}

function getCanonicalLicenseTextIndex(
  licenses: LicenseEntry[],
): CanonicalLicenseTextIndex {
  let canonicalIndex = canonicalLicenseTextIndexCache.get(licenses)
  if (!canonicalIndex) {
    canonicalIndex = {
      looseTexts: new Map(),
      idsByLicenseId: new Map(),
      copyrightTemplates: new Map(),
      segmentSequences: licenses.map((entry) =>
        bodyTextSegments(entry.text).map(normalizeStrict).filter(Boolean),
      ),
    }
    for (const entry of licenses) {
      const loose = normalizeLoose(entry.text)
      const ids = canonicalIndex.looseTexts.get(loose)
      if (ids) {
        ids.push(entry.licenseId)
        canonicalIndex.idsByLicenseId.set(entry.licenseId, ids)
        continue
      }
      const licenseIds = [entry.licenseId]
      canonicalIndex.looseTexts.set(loose, licenseIds)
      canonicalIndex.idsByLicenseId.set(entry.licenseId, licenseIds)
      const template = canonicalCopyrightTemplate(entry.text)
      if (template) canonicalIndex.copyrightTemplates.set(loose, template)
    }
    canonicalLicenseTextIndexCache.set(licenses, canonicalIndex)
  }
  return canonicalIndex
}

function canonicalLicenseSegmentMatches(
  segments: string[],
  licenses: LicenseEntry[],
  options: {
    completeOnly?: boolean
    matchedLicenseIds?: Set<string>
    completeEnds?: Map<number, { end: number; licenseIds: string[] }>
  } = {},
): boolean[] {
  const canonicalIndex = getCanonicalLicenseTextIndex(licenses)
  if (options.completeOnly) {
    const looseSegments = segments.map(normalizeLoose)
    const starts: number[] = []
    let length = 0
    for (const segment of looseSegments) {
      starts.push(length)
      if (segment) length += segment.length + 1
    }
    const looseText = looseSegments.filter(Boolean).join(' ')
    const completeMatches = segments.map(() => false)
    const completeBodies: Array<{
      start: number
      end: number
      licenseIds: string[]
    }> = []
    const templateBudget: FullLicensePrefixTotalBudget = { anchorChecks: 0 }
    const aliases = getHeaderAliases(licenses)
    for (const [canonicalText, licenseIds] of canonicalIndex.looseTexts) {
      if (!canonicalText) continue
      let segmentIndex = 0
      const markCompleteMatch = (start: number, end: number): void => {
        if (
          (start === 0 || looseText[start - 1] === ' ') &&
          (end === looseText.length || looseText[end] === ' ')
        ) {
          if (options.matchedLicenseIds) {
            completeBodies.push({ start, end, licenseIds })
          }
          while (segmentIndex < starts.length && starts[segmentIndex] < start) {
            segmentIndex += 1
          }
          let endIndex = segmentIndex
          while (
            endIndex < starts.length &&
            starts[endIndex] + looseSegments[endIndex].length <= end
          ) {
            endIndex += 1
          }
          completeMatches.fill(true, segmentIndex, endIndex)
          if (
            options.completeEnds &&
            starts[segmentIndex] === start &&
            endIndex > segmentIndex &&
            starts[endIndex - 1] + looseSegments[endIndex - 1].length === end &&
            endIndex > (options.completeEnds.get(segmentIndex)?.end ?? 0)
          ) {
            options.completeEnds.set(segmentIndex, {
              end: endIndex,
              licenseIds,
            })
          }
          segmentIndex = endIndex
        }
      }
      let start = looseText.indexOf(canonicalText)
      while (start >= 0) {
        markCompleteMatch(start, start + canonicalText.length)
        start = looseText.indexOf(canonicalText, start + canonicalText.length)
      }
      const template = canonicalIndex.copyrightTemplates.get(canonicalText)
      if (!template) continue
      segmentIndex = 0
      let occurrences = 0
      start = looseText.indexOf(template.chunks[0])
      while (
        start >= 0 &&
        occurrences < maxFullLicensePrefixAnchorOccurrences
      ) {
        occurrences += 1
        templateBudget.anchorChecks += 1
        if (templateBudget.anchorChecks > maxTotalFullLicensePrefixAnchorChecks)
          break
        const end = completeCanonicalCopyrightTemplateEnd(
          looseText,
          start,
          template,
          templateBudget,
          aliases,
        )
        if (end !== undefined) markCompleteMatch(start, end)
        start = looseText.indexOf(
          template.chunks[0],
          end ?? start + template.chunks[0].length,
        )
      }
    }
    // An embedded copy, such as GPL terms inside LGPL, is not another identity.
    let outerStart = -1
    let outerEnd = -1
    for (const body of completeBodies.sort(
      (left, right) => left.start - right.start || right.end - left.end,
    )) {
      if (
        body.end <= outerEnd &&
        (body.start !== outerStart || body.end !== outerEnd)
      )
        continue
      outerStart = body.start
      outerEnd = body.end
      for (const licenseId of body.licenseIds)
        options.matchedLicenseIds?.add(licenseId)
    }
    return completeMatches
  }
  if (canonicalIndex.looseTexts.has(normalizeLoose(segments.join('\n\n')))) {
    return segments.map(() => true)
  }
  const normalizedSegments = segments.map(normalizeStrict)
  const canonicalMatches = normalizedSegments.map(() => false)
  for (const sequence of canonicalIndex.segmentSequences) {
    if (sequence.length === 0) continue
    if (sequence.length <= segments.length) {
      for (
        let start = 0;
        start <= normalizedSegments.length - sequence.length;
        start += 1
      ) {
        if (
          sequence.every(
            (canonicalSegment, offset) =>
              normalizedSegments[start + offset] === canonicalSegment,
          )
        ) {
          canonicalMatches.fill(true, start, start + sequence.length)
        }
      }
    }
    let prefixLength = 0
    while (
      prefixLength < sequence.length &&
      normalizedSegments[prefixLength] === sequence[prefixLength]
    ) {
      prefixLength += 1
    }
    if (prefixLength >= 3) {
      canonicalMatches.fill(true, 0, prefixLength)
    }
    for (
      let sequenceEnd = sequence.length - 1;
      sequenceEnd >= 0;
      sequenceEnd -= 1
    ) {
      if (
        sequence[sequenceEnd] !==
        normalizedSegments[normalizedSegments.length - 1]
      ) {
        continue
      }
      let suffixLength = 0
      while (
        suffixLength <= sequenceEnd &&
        suffixLength < normalizedSegments.length &&
        sequence[sequenceEnd - suffixLength] ===
          normalizedSegments[normalizedSegments.length - 1 - suffixLength]
      ) {
        suffixLength += 1
      }
      if (suffixLength >= 3) {
        canonicalMatches.fill(true, normalizedSegments.length - suffixLength)
      }
    }
  }
  return canonicalMatches
}

function rawFollowingLicenseEnd(
  input: string,
  start: number,
  last: BodyTextSegmentRange,
  licenseIds: string[],
  licenses: LicenseEntry[],
): number | undefined {
  // Loose matches nominate a body, but discard punctuation and non-ASCII prose.
  // Include the possible sentence terminator in the search, not in the deletion.
  const tail = input.slice(last.start, last.start + last.text.length + 1)
  for (const entry of licenses) {
    if (!licenseIds.includes(entry.licenseId)) continue
    const canonical = entry.text.trim()
    if (input.startsWith(canonical, start)) return start + canonical.length
    const terminal = /\S+$/.exec(canonical)?.[0]
    if (!terminal) continue
    const at = tail.lastIndexOf(terminal)
    if (at < 0) continue
    const end = last.start + at + terminal.length
    const raw = input.slice(start, end).replace(/\r\n?/g, '\n')
    if (raw.replace(/\s+/g, ' ') === canonical.replace(/\s+/g, ' ')) return end
    // Preserve the original line and paragraph boundaries when checking
    // filled notices. Scoring and exclusion must verify the same body.
    if (
      stripCommentShell(canonical) === canonical &&
      scoringBodyProse(raw, entry.text) === raw &&
      hasCanonicalScoringBody(raw, entry, licenses)
    )
      return end
  }
  return undefined
}

const denialWordGap = String.raw`(?:[ \t]+|[ \t]*(?:\r\n?|\n)[ \t]*)`
const followingLicenseDenialHeading = new RegExp(
  String.raw`(?:^|(?<=[.!?;][ \t]))([ \t]*)` +
    'the following licen[cs]e does not apply to this project'
      .split(' ')
      .join(denialWordGap) +
    '[ \\t]*:',
  'gim',
)

interface FollowingTextRange {
  start: number
  end: number
}

function followingCommentBlocks(input: string, licenses: LicenseEntry[]) {
  const comments: FollowingTextRange[] = []
  const opener = /\/\*|^[ \t]*\/\//gm
  const lineBody = /[^\r\n\u2028\u2029]*/y
  let through = 0
  for (let match; (match = opener.exec(input)); opener.lastIndex = through) {
    const start = match.index + match[0].length - 2
    const prefix = input.slice(through, start).trim().replace(/\r\n?/g, '\n')
    // An isolated comment, optionally following a complete license, can be
    // followed by prose that would prevent parsing the whole input as source.
    if (prefix && !licenses.some((entry) => entry.text.trim() === prefix)) {
      const parsedComments = (source: string) =>
        sourceContainerExclusions(source, new Set<number>()).filter(
          (range) =>
            range.start >= through &&
            (source.startsWith('//', range.start) ||
              (source.startsWith('/*', range.start) &&
                source.startsWith('*/', range.end - 2))),
        )
      let parsed = parsedComments(input)
      if (!parsed.length) {
        // Parse through the last possible comment before trailing license prose.
        // A truncated string cannot certify a comment.
        let lastEnd = input.lastIndexOf('*/') + 2
        for (const line of input.matchAll(/^[ \t]*\/\/[^\r\n\u2028\u2029]*/gm))
          lastEnd = Math.max(lastEnd, line.index + line[0].length)
        if (start < lastEnd && lastEnd < input.length)
          parsed = parsedComments(input.slice(0, lastEnd))
      }
      for (const range of parsed.sort((a, b) => a.start - b.start)) {
        if (range.start >= through) {
          comments.push(range)
          through = range.end
        }
      }
      break
    }
    if (input.startsWith('//', start)) {
      lineBody.lastIndex = start + 2
      lineBody.exec(input)
      through = lineBody.lastIndex
    } else {
      const close = input.indexOf('*/', start + 2)
      if (close < 0) break
      through = close + 2
    }
    comments.push({ start, end: through })
  }
  const blocks: (FollowingTextRange & {
    bodyEnd: number
    shell: FollowingTextRange[]
  })[] = []
  for (const { start, end } of comments) {
    const shell = [{ start, end: start + 2 }]
    if (input.startsWith('//', start)) {
      while (shell[0].start > 0 && /[ \t]/.test(input[shell[0].start - 1]))
        shell[0].start--
      if (/[ \t]/.test(input.charAt(start + 2))) shell[0].end++
      const previous = blocks.at(-1)
      // Only one physical newline plus indentation continues a line-comment run.
      if (
        previous &&
        input.startsWith('//', previous.start) &&
        /^(?:\r\n|[\r\n\u2028\u2029])[ \t]*$/.test(
          input.slice(previous.end, start),
        )
      ) {
        previous.end = previous.bodyEnd = end
        previous.shell.push(shell[0])
      } else {
        blocks.push({ start, end, bodyEnd: end, shell })
      }
      continue
    }
    const body = input.slice(start + 2, end - 2)
    for (const match of body.matchAll(/^[ \t]*\*(?:[ \t]|$)/gm)) {
      const at = start + 2 + match.index
      shell.push({ start: at, end: at + match[0].length })
    }
    shell.push({ start: end - 2, end })
    blocks.push({ start, end, bodyEnd: end - 2, shell })
  }
  return blocks
}

function applyFollowingRanges(
  input: string,
  ranges: FollowingTextRange[],
  mask: boolean,
): string {
  const parts: string[] = []
  let through = 0
  for (const { start, end } of ranges) {
    if (end <= through) continue
    if (start > through) parts.push(input.slice(through, start))
    if (mask) parts.push(' '.repeat(end - Math.max(through, start)))
    through = end
  }
  return parts.join('') + input.slice(through)
}

// A licensing action followed by a passive predicate is not an owner's name,
// even when a notice capitalizes both words and omits the auxiliary verb.
const aboveLicensePassiveClause = new RegExp(
  `\\b${passiveRestrictionActionPattern} (?:[a-z]+ed|forbidden)\\b`,
  'i',
)

function isAboveLicenseAttribution(
  line: string,
  licenses: LicenseEntry[],
): boolean {
  if (line.length > headerContextCharacterLimit) return false
  const field = /^SPDX-FileCopyrightText:[ \t]*(.+)$/i.exec(line.trim())
  if (!field) return false
  const attribution = field[1].replace(
    /^(?:Copyright\b[ \t]*)?(?:\(c\)|\u00a9)?[ \t]*/i,
    '',
  )
  const year = /^\d{4}(?:[-, ]+\d{4})*[ \t]+/.exec(attribution)
  const owner = attribution
    .slice(year?.[0].length ?? 0)
    .replace(/\. All rights reserved\.$/i, '.')
  if (
    aboveLicensePassiveClause.test(owner) ||
    completeRestrictionInstructionPattern.test(owner.toLowerCase()) ||
    /\b(?:pay|royalt(?:y|ies)|only|no|not|must|shall|required|forbidden|prohibited|permitted)\b/i.test(
      owner,
    )
  )
    return false
  if (isScoringCopyrightOwner(owner, licenses)) return true
  // Outside the scoring grammar, require a dated, punctuation-free name:
  // a short Han name or two to three capitalized name components.
  if (!year || /\p{Script=Latin}/u.test(owner)) return false
  const name = owner.normalize('NFC')
  if (/^\p{Unified_Ideograph}{2,3}$/u.test(name)) {
    // A prohibition or use term is evidence against discarding the field.
    return !/^(?:[禁勿僅限須]|嚴禁|不得|不可|不准)|商用|自用|營利|轉售|重製|改作|散布|轉載|授權|署名/u.test(
      name,
    )
  }
  return /^[\p{Lu}\p{Lt}][\p{Ll}\p{M}]{1,23}(?: [\p{Lu}\p{Lt}][\p{Ll}\p{M}]{1,23}){1,2}$/u.test(
    name,
  )
}

function uniqueAboveLicenseId(
  pair: string,
  denial: string,
  licenses: LicenseEntry[],
): string | undefined {
  if (!pair.endsWith(denial)) return undefined
  const prefix = pair.slice(0, -denial.length)
  const antecedent = prefix.trimEnd()
  if (
    prefix === antecedent ||
    (!antecedent.endsWith('.') &&
      !/[\r\n]/.test(prefix.slice(antecedent.length)))
  )
    return undefined
  return precedingHeaderId(
    antecedent,
    licenses,
    /[\r\n]/.test(prefix.slice(antecedent.length)),
  )
}

// Ignore surrounding metadata, never stitch a declaration across it.
function precedingHeaderId(
  antecedent: string,
  licenses: LicenseEntry[],
  separateLine = true,
) {
  const lines = antecedent.split('\n')
  const padding = (line: string) =>
    !line.trim() ||
    isAboveLicenseAttribution(line, licenses) ||
    (line.length <= headerContextCharacterLimit &&
      isDatedAttribution(line, licenses))
  let first = 0
  let last = lines.length
  while (first < last && padding(lines[first])) first++
  while (first < last && padding(lines[last - 1])) last--
  // A sentence inside a trailing metadata field is not a separate assertion.
  if (last < lines.length && !separateLine) return undefined
  return uniqueAboveLicenseHeaderId(
    lines.slice(first, last).join('\n').trim(),
    licenses,
  )
}

function uniqueAboveLicenseHeaderId(
  header: string,
  licenses: LicenseEntry[],
  independent = false,
): string | undefined {
  // Resolve the entire antecedent, not just the last recognizable license.
  const declaration = header.replace(/\.$/, '').replace(/\s+/g, ' ')
  const spdx = /^SPDX-License-Identifier:[ \t]*([^\r\n]+)$/i.exec(header)
  if (spdx) {
    const value = spdx[1]
    if (!hasValidSpdxExpressionShape(value)) return undefined
    const parsed = spdxDetectionForExpression(
      value,
      value.length,
      knownIdsFor(licenses),
    )
    return parsed && !parsed.legacyAlias && isSimpleSpdxIdDeclaration(parsed)
      ? parsed.ids[0]
      : undefined
  }
  const stripPrefix =
    !independent ||
    /^licen[cs]e:/i.test(declaration) ||
    explicitSpdxBodySubject.test(declaration)
  const name = (
    stripPrefix
      ? declaration.replace(affirmativeSpdxBodyPrefix, '').replace(/^the /i, '')
      : declaration
  ).toLowerCase()
  const matches = licenses.filter((entry) =>
    canonicalLicenseHeaderTexts(entry).some(
      (title) => title.toLowerCase() === name,
    ),
  )
  return matches.length === 1 ? matches[0].licenseId : undefined
}

function namedDenialLicenseId(name: string, licenses: LicenseEntry[]) {
  const words = aliasWords(name)
  const candidates = headerAliasesByFirstWord(getHeaderAliases(licenses)).get(
    words[0],
  )
  const exact = candidates?.filter((alias) =>
    sameLicenseLabelWords(words, alias.words),
  )
  return exact?.length === 1 ? exact[0].licenseId : undefined
}

const denialLineMargin = /^[ \t]*(\/\/+|#+|;+|--+)/

function sameDenialParagraph(
  input: string,
  start: number,
  end: number,
): boolean {
  let first = start
  while (first > 0 && input[first - 1] !== '\n' && input[first - 1] !== '\r')
    first--
  const [line, ...continuations] = input.slice(first, end).split(/\r\n?|\n/)
  const margin = denialLineMargin.exec(line)?.[1]
  return continuations.every((next) => {
    const prefix = denialLineMargin.exec(next)
    return (
      prefix?.[1] === margin &&
      next.slice(prefix?.[0].length ?? 0).trim() !== ''
    )
  })
}

function withoutDeniedAboveLicense(
  input: string,
  licenses: LicenseEntry[],
  deniedAnswers?: Map<string, number>,
): string | undefined {
  if (!/\bdoes[\s/*#;-]+not[\s/*#;-]+apply\b/i.test(input)) return input
  const denials = new RegExp(
    /\bthe/.source +
      denialWordGap +
      '(?:above' +
      denialWordGap +
      'licen[cs]e|' +
      /([a-z\d](?:[a-z\d+&'’ \t-]|\r?\n(?![ \t]*the\b)|\.(?=\d)|(?<=\blicen[cs]e),(?=[ \t]+version[ \t]+\d)){0,119}?)/
        .source +
      ')' +
      ' does not apply to this '.split(' ').join(denialWordGap) +
      /(?:project|file|software)(?:[.!](?=\s|\*\/|$)|(?=[ \t]*(?:[\r\n]|\*\/|$)))/
        .source,
    'gi',
  )
  const thirdPartyTitle = new RegExp(
    `\\b(?:${thirdPartyTailQualifierPattern}|${thirdPartyTailQualifiedNounPattern})\\b`,
  )
  const blocks =
    input.includes('/*') || input.includes('//')
      ? followingCommentBlocks(input, licenses)
      : []
  // Preserve offsets and block delimiters. Validate any matched wrap
  // against the original line prefixes before consuming the statement.
  const margins = blocks.flatMap(({ start, shell }) =>
    input.startsWith('/*', start) ? shell.slice(1, -1) : [],
  )
  const lines = input.replace(
    new RegExp(denialLineMargin.source, 'gm'),
    (margin) => ' '.repeat(margin.length),
  )
  const prose = margins.length
    ? applyFollowingRanges(lines, margins, true)
    : lines
  let denial = denials.exec(prose)
  if (!denial) return input
  const closer = /\s*\*\//y
  const nextLine = /[ \t]*(?:(?:\r\n?|\n)\s*([^\r\n]*)|$)/y
  let commentBody: string | undefined
  let blockIndex = 0
  let start = 0
  let opener = ''
  const retained: string[] = []
  let namedGroup:
    | { licenseId: string; declaration: string; ambiguous?: boolean }
    | undefined
  while (denial) {
    let end = denials.lastIndex
    if (!/[.!]$/.test(denial[0]) && end < input.length) {
      // Check the next content line in the original coordinate space, with
      // only verified comment delimiters and margins blanked out.
      commentBody ??= blocks.length
        ? applyFollowingRanges(
            input,
            blocks.flatMap((block) => block.shell),
            true,
          )
        : input
      nextLine.lastIndex = end
      const next = nextLine.exec(commentBody)
      if (
        !next ||
        (next[1] && !uniqueAboveLicenseHeaderId(next[1].trim(), licenses, true))
      )
        break
    }
    closer.lastIndex = end
    const close = closer.exec(input)
    if (close) end = closer.lastIndex
    while (blockIndex < blocks.length && blocks[blockIndex].end <= denial.index)
      blockIndex++
    const block = blocks[blockIndex]
    if (/[\r\n]/.test(denial[0])) {
      const inBlock =
        block &&
        block.start < denial.index &&
        input.startsWith('/*', block.start)
      if (
        inBlock
          ? denials.lastIndex > block.bodyEnd || /\n[ \t]*\r?\n/.test(denial[0])
          : !sameDenialParagraph(input, denial.index, denials.lastIndex)
      )
        break
    }
    const continuesBlock =
      !close &&
      block &&
      input.startsWith('/*', block.start) &&
      block.start < denial.index &&
      end <= block.bodyEnd
    // Verify just this pair; keep both sides of a split block in comment scope.
    const statement = denial[0].replace(/\s+/g, ' ')
    const pair = stripCommentShell(
      opener +
        input.slice(start, denial.index) +
        statement +
        input.slice(denials.lastIndex, end) +
        (continuesBlock ? '\n*/' : ''),
    ).trim()
    const name = denial[1]?.trimEnd().replace(/\s+/g, ' ')
    // Alias normalization would turn a dangling hyphen into a word break.
    if (name && /[ \t]-|-(?![a-z\d])/i.test(name)) break
    const deniedId =
      name && !/[&'’]/.test(name) && namedDenialLicenseId(name, licenses)
    // An unresolved name can continue a group, never withdraw it. Outside
    // legacy IDs require a short title, not a clause ending in "License".
    const legacyName = name?.replace(/[ \t]+licen[cs]e$/i, '').toLowerCase()
    const legacy =
      legacyName &&
      legacyAliases.find((entry) => entry.legacyId.toLowerCase() === legacyName)
    const family =
      name &&
      gnuFamilyPattern.exec(name.toLowerCase())?.[0] === name.toLowerCase()
        ? detectGnuNotice(name)?.family
        : undefined
    if (name && !deniedId && !legacy && !family) {
      const title = name.replace(
        /[ \t]+licen[cs]e(?:[ \t]+v?\d+(?:\.\d+)*)?$/i,
        '',
      )
      const loose = normalizeHeaderLoose(title)
      if (
        title === name ||
        !/^[a-z\d]*[A-Z][A-Za-z\d]*(?:['’]s)?(?:[ \t-]+(?:(?:(?:for|of)(?:[ \t]+the)?|&)[ \t]+)?[a-z\d]*[A-Z][A-Za-z\d]*(?:['’]s)?){0,3}(?:[ \t]+v?\d+(?:\.\d+)*)?$/.test(
          title,
        ) ||
        thirdPartyTitle.test(loose) ||
        hasUnassertedLicenseStatementContext(loose) ||
        /\b(?:the|and|or|that|when|provided|is|are|says|states|license)\b/.test(
          loose.replace(/\b(?:of|for) the /g, ''),
        ) ||
        /\b(?:no|not|only|must|shall|requires?|required|restricted|non ?commercial)\b/.test(
          loose,
        ) ||
        hasRestrictiveTailSegment(name)
      )
        break
    }
    let withdrawn: string | undefined
    if (!name || !namedGroup || pair !== statement) {
      const declaredId = uniqueAboveLicenseId(pair, statement, licenses)
      if (!declaredId) break
      if (!name) withdrawn = declaredId
      if (namedGroup?.declaration) {
        if (namedGroup.ambiguous) return undefined
        retained.push(namedGroup.declaration)
      }
      namedGroup = name
        ? {
            licenseId: declaredId,
            declaration:
              opener +
              input.slice(start, denial.index) +
              input.slice(denials.lastIndex, end) +
              (continuesBlock ? '\n*/' : ''),
          }
        : undefined
    }
    // A later denial in this group can still withdraw its original declaration.
    if (namedGroup && name) {
      if (family && family === parseGnuLicenseId(namedGroup.licenseId)?.family)
        namedGroup.ambiguous = true
      else if (legacy && legacy.candidates.includes(namedGroup.licenseId)) {
        if (legacy.candidates.length > 1) namedGroup.ambiguous = true
        else namedGroup.declaration = ''
      } else if (deniedId === namedGroup.licenseId) namedGroup.declaration = ''
      else if (
        !deniedId &&
        legacyName &&
        namedGroup.licenseId.toLowerCase().startsWith(legacyName + '-')
      )
        namedGroup.ambiguous = true
    }
    if (namedGroup && !namedGroup.declaration) withdrawn = namedGroup.licenseId
    // Reply offsets are in the text after question removal. A later grant
    // with the same ID may have its own reply, outside this withdrawal.
    if (
      withdrawn &&
      deniedAnswers &&
      (deniedAnswers.get(withdrawn) ?? Infinity) <= denial.index
    )
      deniedAnswers.delete(withdrawn)
    start = end
    opener = continuesBlock ? '/*' : ''
    denial = denials.exec(prose)
  }
  if (!start) return input
  if (namedGroup?.declaration) {
    if (namedGroup.ambiguous) return undefined
    retained.push(namedGroup.declaration)
  }
  const rest = opener
    ? opener + input.slice(start)
    : input.slice(start).trimStart()
  return retained.length ? [...retained, rest].join('\n').trimEnd() : rest
}

function withoutDeniedFollowingLicenseBodies(
  original: string,
  licenses: LicenseEntry[],
): string {
  const blocks =
    (original.includes('/*') || original.includes('//')) &&
    /\bfollowing\b/i.test(original) &&
    /\bapply\b/i.test(original)
      ? followingCommentBlocks(original, licenses)
      : []
  const input = blocks.length
    ? applyFollowingRanges(
        original,
        blocks.flatMap((block) => block.shell),
        true,
      )
    : original
  if (input.search(followingLicenseDenialHeading) < 0) return original
  // Split at the colon without changing offsets, including for inline bodies.
  const headings = new Map<number, number>()
  const segmented = input.replace(
    followingLicenseDenialHeading,
    (heading, indent: string, start: number) => {
      headings.set(start + indent.length, start + heading.length)
      return heading.slice(0, -1).replace(/[\r\n]/g, ' ') + '\n'
    },
  )
  const ranges = bodyTextSegmentRanges(segmented)
  const completeEnds = new Map<number, { end: number; licenseIds: string[] }>()
  const canonical = canonicalLicenseSegmentMatches(
    ranges.map((range) => range.text),
    licenses,
    { completeOnly: true, completeEnds },
  )
  const removed: FollowingTextRange[] = []
  const touched = new Set<(typeof blocks)[number]>()
  const terminator = blocks.length ? /\s*([.!?;])/y : /([.!?;])/y
  let blockIndex = 0
  let copied = 0
  let contextStart = 0
  let thirdParty = false
  const licenseAliasWords = getHeaderAliases(licenses).map(
    (alias) => alias.words,
  )
  let resumedProjectGrant: string | undefined
  for (const [index, range] of ranges.entries()) {
    if (range.start < copied || canonical[index]) {
      contextStart = ranges[index + 1]?.start ?? input.length
      continue
    }
    const candidate = completeEnds.get(index + 1)
    const headingEnd = headings.get(range.start)
    const bodyStart = ranges[index + 1]?.start
    if (
      !thirdParty &&
      headingEnd !== undefined &&
      bodyStart !== undefined &&
      (candidate || input.startsWith('GNU', bodyStart)) &&
      !input.slice(headingEnd, bodyStart).trim()
    ) {
      const words = aliasWords(
        input.slice(contextStart, range.start) + range.text,
      )
      const subject = words.lastIndexOf('following')
      if (hasNegatedLicenseApplication(words, subject, 1, true)) {
        let end =
          candidate &&
          rawFollowingLicenseEnd(
            input,
            bodyStart,
            ranges[candidate.end - 1],
            candidate.licenseIds,
            licenses,
          )
        if (end === undefined && input.startsWith('GNU', bodyStart)) {
          for (const entry of licenses) {
            end = standaloneLgpl3BodyEnd(
              input,
              bodyStart,
              entry.licenseId,
              entry.text,
            )
            if (end !== undefined) break
          }
        }
        while (blocks[blockIndex] && blocks[blockIndex].end <= range.start)
          blockIndex += 1
        const block = blocks[blockIndex]
        // The verified body must belong to the same container as the heading.
        if (
          end !== undefined &&
          (!block ||
            end <= block.start ||
            (range.start >= block.start && end <= block.bodyEnd))
        ) {
          removed.push({ start: range.start, end })
          if (block && range.start >= block.start) touched.add(block)
          copied = end
        }
      }
    }
    const loose = normalizeHeaderLoose(range.text)
    terminator.lastIndex = range.start + range.text.length
    const punctuation = terminator.exec(input)?.[1]
    if (isThirdPartyLicenseLabelSuffixBoundary(loose)) thirdParty = true
    else if (
      thirdParty &&
      punctuation !== '?' &&
      isCurrentLicenseSegmentBoundary(range.text, licenseAliasWords)
    ) {
      const context = normalizeHeaderLoose(
        input.slice(contextStart, range.start) + range.text,
      )
      if (
        !hasHistoricalLicenseLabelContext(context) &&
        !hasUnassertedLicenseStatementContext(context)
      ) {
        thirdParty = false
        if (!isCurrentLicenseLabelSuffixBoundary(loose))
          resumedProjectGrant = range.text
      }
    }
    if (punctuation) contextStart = ranges[index + 1]?.start ?? input.length
  }
  if (!removed.length) return original
  if (touched.size) {
    const bare = applyFollowingRanges(
      original,
      removed
        .concat(blocks.flatMap((block) => block.shell))
        .sort((a, b) => a.start - b.start),
      false,
    ).trim()
    const canonicalLines = bare.replace(/\r\n?/g, '\n')
    if (!bare || licenses.some((entry) => entry.text.trim() === canonicalLines))
      return canonicalLines
  }
  // Preserve the original shell around surviving content. Remove the whole
  // comment only if every non-shell character in it was excluded.
  const empty: FollowingTextRange[] = []
  let removalIndex = 0
  for (const block of touched) {
    let cursor = block.start
    let hasContent = false
    while (removed[removalIndex]?.end <= cursor) removalIndex++
    while (removed[removalIndex]?.start < block.end) {
      const cut = removed[removalIndex++]
      hasContent ||= Boolean(input.slice(cursor, cut.start).trim())
      cursor = cut.end
    }
    if (!hasContent && !input.slice(cursor, block.end).trim()) empty.push(block)
  }
  const remaining = applyFollowingRanges(
    original,
    removed.concat(empty).sort((a, b) => a.start - b.start),
    false,
  ).trim()
  if (resumedProjectGrant) {
    // A third-party body is not evidence against a sole surviving project grant.
    const split = splitBeforeThirdPartyFullLicenseBody(remaining, licenses)
    const project = split && bodyTextSegments(split.projectBody)
    if (
      split &&
      project?.length === 1 &&
      project[0] === resumedProjectGrant &&
      !hasRestrictiveThirdPartyFullLicenseBody(split.thirdPartyBody, licenses)
    )
      return split.projectBody
  }
  return remaining
}

function nonCanonicalLicenseSegments(
  segments: string[],
  licenses: LicenseEntry[],
  canonicalMatches = canonicalLicenseSegmentMatches(segments, licenses),
): string[] {
  return segments.filter((_, index) => !canonicalMatches[index])
}

function isNeutralProjectLicenseIntro(looseText: string): boolean {
  return /^(?:(?:this|the) )?(?:project|repository|repo|codebase|software|package|library|program|application|code|source|work) (?:contains|includes|provides) (?:the )?(?:following )?(?:licen[cs]e|licen[cs]e text|licen[cs]e terms)\b/.test(
    looseText,
  )
}

function hasGnuThirdPartyBoundarySegment(segment: string): boolean {
  const loose = normalizeHeaderLoose(segment)
  const hasLicenseScope =
    /\b(?:licen[cs](?:e|es|ed|ing)|notices?|terms)\b/.test(loose)
  return (
    (hasThirdPartyLicenseLabelContext(segment) &&
      (!hasProjectHeaderContext(loose) || hasLicenseScope)) ||
    (hasLicenseScope &&
      (hasThirdPartyHeaderContext(loose) ||
        isThirdPartyOwnedHeaderContext(loose)))
  )
}

function hasGnuThirdPartyContextSegment(segment: string): boolean {
  const loose = normalizeHeaderLoose(segment)
  if (
    isNeutralProjectLicenseIntro(loose) &&
    !hasThirdPartyBodyContextSegment(segment)
  ) {
    return false
  }
  return (
    hasGnuThirdPartyBoundarySegment(segment) ||
    (hasThirdPartyBodyContextSegment(segment) &&
      hasBackwardGnuLicenseReference(segment))
  )
}

function gnuCurrentLicenseBoundaryFlags(
  segments: string[],
  licenses: LicenseEntry[],
  canonicalMatches = canonicalLicenseSegmentMatches(segments, licenses),
): boolean[] {
  const licenseAliasWords = getHeaderAliases(licenses).map(
    (alias) => alias.words,
  )
  return segments.map(
    (segment, index) =>
      !canonicalMatches[index] &&
      isCurrentLicenseSegmentBoundary(segment, licenseAliasWords),
  )
}

interface GnuConflictPrefixAnalysis {
  ranges: BodyTextSegmentRange[]
  currentLicenseBoundaries: boolean[]
  scopedSegments: string[]
}

function gnuConflictPrefixAnalysis(
  input: string,
  conflict: GnuFamilyConflictDetection,
  licenses: LicenseEntry[],
): GnuConflictPrefixAnalysis {
  const ranges = bodyTextSegmentRanges(input.slice(0, conflict.documentStart))
  const segments = ranges.map((range) => range.text)
  const canonicalMatches = canonicalLicenseSegmentMatches(segments, licenses)
  const currentLicenseBoundaries = gnuCurrentLicenseBoundaryFlags(
    segments,
    licenses,
    canonicalMatches,
  )
  let candidateScopeStart = 0
  for (const [
    index,
    isCurrentLicenseBoundary,
  ] of currentLicenseBoundaries.entries()) {
    if (isCurrentLicenseBoundary) candidateScopeStart = index
  }

  const precedingSegments = nonCanonicalLicenseSegments(
    segments.slice(0, candidateScopeStart),
    licenses,
    canonicalMatches.slice(0, candidateScopeStart),
  )
  const hasExternalContext =
    precedingSegments.some(hasGnuThirdPartyContextSegment) &&
    !hasProjectRestrictiveBodySegments(precedingSegments, licenses)
  const scopeStart = hasExternalContext ? candidateScopeStart : 0
  return {
    ranges,
    currentLicenseBoundaries,
    scopedSegments: nonCanonicalLicenseSegments(
      segments.slice(scopeStart),
      licenses,
      canonicalMatches.slice(scopeStart),
    ),
  }
}

function projectBodyBeforeThirdPartyGnuConflict(
  input: string,
  conflict: GnuFamilyConflictDetection,
  licenses: LicenseEntry[],
  prefixAnalysis: GnuConflictPrefixAnalysis,
  allowDocumentBoundary = false,
): string | undefined {
  if (!conflict.hasMultipleGnuDocuments) return undefined
  const prefixSegments = prefixAnalysis.ranges
  const currentLicenseBoundaries = prefixAnalysis.currentLicenseBoundaries
  const hasCurrentLicenseBoundaryAfter = currentLicenseBoundaries.map(
    () => false,
  )
  let foundCurrentLicenseBoundary = false
  for (let index = prefixSegments.length - 1; index >= 0; index -= 1) {
    hasCurrentLicenseBoundaryAfter[index] = foundCurrentLicenseBoundary
    if (currentLicenseBoundaries[index]) foundCurrentLicenseBoundary = true
  }

  let projectBodyStart = 0
  for (let index = 0; index < prefixSegments.length; index += 1) {
    const segment = prefixSegments[index]
    if (!segment) continue
    if (currentLicenseBoundaries[index]) projectBodyStart = segment.start
    if (!hasGnuThirdPartyBoundarySegment(segment.text)) continue
    if (hasCurrentLicenseBoundaryAfter[index]) continue

    const projectBody = input.slice(projectBodyStart, segment.start).trim()
    return projectBody &&
      hasContainedSupportedFullLicenseBody(projectBody, licenses)
      ? projectBody
      : undefined
  }
  if (!allowDocumentBoundary) return undefined

  const projectBody = input
    .slice(projectBodyStart, conflict.documentStart)
    .trim()
  return projectBody &&
    hasContainedSupportedFullLicenseBody(projectBody, licenses)
    ? projectBody
    : undefined
}

const backwardGnuSameScopePredicatePattern =
  /\b(?:licen[cs]ed under|released under|distributed under|covered by|governed by|subject to) (?:the )?(?:same|such) (?:licen[cs]e|terms)\b/g
const backwardGnuSameScopeReferencePattern =
  /\b(?:the )?(?:same|such) (?:licen[cs]e|terms) (?:appl(?:y|ies)|covers?|governs?)\b/
const backwardGnuNegatedScopePrefixPattern =
  /\b(?:(?:is|are|was|were|has|have|had|should|would|could|can|must|may|might) )?(?:not|never|no longer|isn t|aren t|wasn t|weren t|hasn t|haven t|hadn t|shouldn t|wouldn t|couldn t|mustn t|mightn t|needn t|neither|without|cannot|can t)(?: (?:be|been|being|have|has|had|having|ever|currently|presently|actually|directly|still|explicitly|necessarily|legally)){0,5}\s*$/
const backwardGnuNeitherSubjectScopePrefixPattern =
  /\bneither (?:(?!(?:nor|is|are|was|were|has|have|had)\b)[a-z0-9<>]+ ){1,12}nor (?:(?!(?:is|are|was|were|has|have|had)\b)[a-z0-9<>]+ ){1,12}(?:is|are|was|were|has|have|had)(?: been)?\s*$/

function looseClauseHasAffirmativeBackwardGnuSameScope(loose: string): boolean {
  for (const match of loose.matchAll(backwardGnuSameScopePredicatePattern)) {
    if (match.index === undefined) continue
    const prefix = loose.slice(Math.max(0, match.index - 192), match.index)
    if (
      !backwardGnuNegatedScopePrefixPattern.test(prefix) &&
      !backwardGnuNeitherSubjectScopePrefixPattern.test(prefix)
    )
      return true
  }
  return backwardGnuSameScopeReferencePattern.test(loose)
}

function gnuParentheticalContent(parenthetical: string): string {
  return parenthetical
    .replace(/^,\s*(?:however|although|though)\b/i, ' ')
    .replace(/,$/, ' ')
}

function clauseHasAffirmativeBackwardGnuSameScope(clause: string): boolean {
  const hasThirdPartyContext = hasThirdPartyBodyContextSegment(clause)
  for (const match of clause.matchAll(
    /,\s*(?:however|although|though)\b[^,]*,/gi,
  )) {
    const parenthetical = gnuParentheticalContent(match[0])
    if (
      hasThirdPartyContext &&
      !hasBackwardGnuProjectScope(parenthetical) &&
      looseClauseHasAffirmativeBackwardGnuSameScope(
        normalizeHeaderLoose(parenthetical),
      )
    )
      return true
  }
  return looseClauseHasAffirmativeBackwardGnuSameScope(
    normalizeHeaderLoose(
      clause.replace(/,\s*(?:however|although|though)\b[^,]*,/gi, ' '),
    ),
  )
}

function hasAffirmativeBackwardGnuSameScope(segment: string): boolean {
  if (clauseHasAffirmativeBackwardGnuSameScope(segment)) return true
  return segment
    .split(/,\s*(?:and|but|however|yet|although|though)\b/i)
    .slice(1)
    .some(
      (clause) =>
        hasThirdPartyBodyContextSegment(clause) &&
        clauseHasAffirmativeBackwardGnuSameScope(clause),
    )
}

function hasBackwardGnuLicenseReference(segment: string): boolean {
  const loose = normalizeHeaderLoose(segment)
  const hasLicenseSubject =
    /\b(?:gnu (?:affero |lesser )?general public license|a?gpl|lgpl|licen[cs](?:e|es|ed|ing)|notices?|texts?|cop(?:y|ies)|terms)\b/.test(
      loose,
    )
  if (!hasLicenseSubject) return false
  if (/\b(?:above|preceding|foregoing|previous(?:ly)?|earlier)\b/.test(loose)) {
    return true
  }
  if (hasAffirmativeBackwardGnuSameScope(segment)) return true
  return (
    /\b(?:this (?:gnu )?(?:a?gpl|lgpl|licen[cs]e|notice|text|copy)|these (?:gnu )?(?:licen[cs]es|notices|texts|copies|terms))\b/.test(
      loose,
    ) ||
    /\bthe (?:licen[cs]es?(?: text)?|notices?|texts?|copies|terms) (?:appl(?:y|ies)|covers?|governs?)\b/.test(
      loose,
    )
  )
}

function hasAnaphoricGnuThirdPartyContext(segment: string): boolean {
  const loose = normalizeHeaderLoose(segment)
  return (
    /^(?:it\b|(?:this|that) (?:gnu )?(?:a?gpl|lgpl|licen[cs]e|notice|text|copy|term)|(?:these|those) (?:gnu )?(?:licen[cs]es|notices|texts|copies|terms)|its (?:licen[cs]e|notice|text|copy|terms|conditions))\b/.test(
      loose,
    ) && hasThirdPartyBodyContextSegment(segment)
  )
}

const backwardGnuScopeDirectionExpression =
  '(?:(?:(?:set forth|set out|printed|stated) )?(?:immediately )?(?:above|preceding|foregoing|previous|earlier))'
const backwardGnuScopeNounExpression =
  '(?:gnu (?:affero |lesser )?general public license(?: text)?|gnu (?:a?gpl|lgpl)(?: text)?|a?gpl(?: text)?|lgpl(?: text)?|licen[cs]e(?: text)?|terms)'
const backwardGnuScopeReferenceExpression = `(?:(?:this|that) ${backwardGnuScopeNounExpression}|these terms|(?:the )?(?:same|such) (?:licen[cs]e|terms)|(?:the )?(?:${backwardGnuScopeNounExpression} ${backwardGnuScopeDirectionExpression}|${backwardGnuScopeDirectionExpression} ${backwardGnuScopeNounExpression}))`
const backwardGnuProjectSubresourceExpression = `(?:docs|documentation|manuals?|guides?|examples?|samples?|tests?|fixtures?|images?|readme|website|site|${thirdPartyTailQualifiedNounPattern})`
const backwardGnuProjectStateExpression = `(?:${namedDependencyCarryStatePhrases.map((phrase) => phrase.join(' ')).join('|')}|have since been)`
const backwardGnuProjectDiscoursePrefixExpression =
  '(?:(?:however|therefore|accordingly|consequently|notably|note|for clarity) )?'
const backwardGnuProjectSubjectExpression = `(?:this (?:software|application|program|work)|${strongProjectSubjectExpression})`
const backwardGnuProjectLicenseSubjectPattern = new RegExp(
  `^${backwardGnuProjectDiscoursePrefixExpression}${backwardGnuProjectSubjectExpression}(?: ${backwardGnuProjectStateExpression})?(?: (?:also|currently|now|still|directly|itself)){0,3} (?:licen[cs]ed under|released under|distributed under|covered by|governed by|subject to) ${backwardGnuScopeReferenceExpression}\\b`,
)
const backwardGnuProjectLicenseObjectPattern = new RegExp(
  `\\b${backwardGnuScopeReferenceExpression}(?: (?:also|directly|still|currently|now)){0,4} (?:appl(?:y|ies) to|covers?|governs?) ${backwardGnuProjectSubjectExpression}(?! (?:s )?(?:(?!(?:and|or|but|including|with)\\b)[a-z0-9<>]+ ){0,3}${backwardGnuProjectSubresourceExpression}\\b)\\b`,
)

function hasBackwardGnuProjectScope(segment: string): boolean {
  return bodyTextSegments(segment).some((scopeSegment) => {
    const candidates = [scopeSegment]
    for (const match of scopeSegment.matchAll(
      /,\s*(?:however|although|though)\b[^,]*,/gi,
    )) {
      candidates.push(gnuParentheticalContent(match[0]))
    }
    return candidates.some((candidate) => {
      const loose = normalizeHeaderLoose(candidate)
      return (
        backwardGnuProjectLicenseSubjectPattern.test(loose) ||
        backwardGnuProjectLicenseObjectPattern.test(loose)
      )
    })
  })
}

function hasBackwardGnuThirdPartyScope(segments: string[]): boolean {
  if (segments.some(hasBackwardGnuProjectScope)) return false
  return segments.some((segment, index) => {
    if (!hasBackwardGnuLicenseReference(segment)) return false
    if (hasThirdPartyBodyContextSegment(segment)) return true
    const nextSegment = segments[index + 1]
    return Boolean(nextSegment && hasAnaphoricGnuThirdPartyContext(nextSegment))
  })
}

interface GnuFamilyConflictContextAnalysis {
  prefixAnalysis: GnuConflictPrefixAnalysis
  context: 'restrictive' | 'third-party' | undefined
  hasBackwardThirdPartyTail: boolean
}

function gnuFamilyConflictContext(
  input: string,
  conflict: GnuFamilyConflictDetection,
  licenses: LicenseEntry[],
): GnuFamilyConflictContextAnalysis {
  const prefixAnalysis = gnuConflictPrefixAnalysis(input, conflict, licenses)
  const prefixSegments = prefixAnalysis.scopedSegments
  if (hasProjectRestrictiveBodySegments(prefixSegments, licenses)) {
    return {
      prefixAnalysis,
      context: 'restrictive',
      hasBackwardThirdPartyTail: false,
    }
  }

  const rawTail = input.slice(conflict.documentEnd)
  const canonicalTails = canonicalPostTermsCandidates(conflict, licenses)
  const matchingTail = matchingCanonicalPostTerms(rawTail, canonicalTails)
  const canonicalTailSegments = new Set(
    canonicalTails.flatMap((candidate) => Array.from(candidate.segments)),
  )
  const rawExternalTailSegments = bodyTextSegments(rawTail).filter(
    (segment) => !canonicalTailSegments.has(normalizeStrict(segment)),
  )
  const externalTailSegments = nonCanonicalLicenseSegments(
    matchingTail && !matchingTail.normalized
      ? bodyTextSegments(rawTail.slice(matchingTail.candidate.raw.length))
      : matchingTail
        ? (bodyTextSegmentsAfterNormalizedPrefix(
            rawTail,
            matchingTail.candidate.normalized,
          ) ?? rawExternalTailSegments)
        : rawExternalTailSegments,
    licenses,
  )
  const hasBackwardThirdPartyTail =
    hasBackwardGnuThirdPartyScope(externalTailSegments)
  if (hasProjectRestrictiveBodySegments(externalTailSegments, licenses)) {
    return {
      prefixAnalysis,
      context: 'restrictive',
      hasBackwardThirdPartyTail: false,
    }
  }

  const canonicalPreTerms = canonicalPreTermsSegments(conflict, licenses)
  const externalPreTermsSegments = nonCanonicalLicenseSegments(
    bodyTextSegments(
      input.slice(conflict.documentStart, conflict.termsStart),
    ).filter((segment) => !canonicalPreTerms.has(normalizeStrict(segment))),
    licenses,
  )
  if (hasProjectRestrictiveBodySegments(externalPreTermsSegments, licenses)) {
    return {
      prefixAnalysis,
      context: 'restrictive',
      hasBackwardThirdPartyTail: false,
    }
  }
  const canonicalDocument = canonicalGnuDocumentSegments(conflict, licenses)
  const externalDocumentSegments = nonCanonicalLicenseSegments(
    bodyTextSegments(
      input.slice(conflict.documentStart, conflict.documentEnd),
    ).filter((segment) => !canonicalDocument.has(normalizeStrict(segment))),
    licenses,
  )
  if (hasProjectRestrictiveBodySegments(externalDocumentSegments, licenses)) {
    return {
      prefixAnalysis,
      context: 'restrictive',
      hasBackwardThirdPartyTail: false,
    }
  }
  const hasThirdPartyContext =
    [
      ...prefixSegments,
      ...externalPreTermsSegments,
      ...externalDocumentSegments,
    ].some(hasGnuThirdPartyContextSegment) || hasBackwardThirdPartyTail
  return {
    prefixAnalysis,
    context: hasThirdPartyContext ? 'third-party' : undefined,
    hasBackwardThirdPartyTail,
  }
}

function gnuFamilyConflictInputs(
  input: string,
  conflict: GnuFamilyConflictDetection,
  licenses: LicenseEntry[],
): { scoreInput: string; diffInput: string } {
  const documentInput = input.slice(
    conflict.documentStart,
    conflict.documentEnd,
  )
  const rawTail = input.slice(conflict.documentEnd)
  const matchingTail = matchingCanonicalPostTerms(
    rawTail,
    canonicalPostTermsCandidates(conflict, licenses),
  )
  if (matchingTail && !matchingTail.normalized) {
    const canonicalDocumentEnd =
      conflict.documentEnd + matchingTail.candidate.raw.length
    const scopedInput = input.slice(
      conflict.documentStart,
      canonicalDocumentEnd,
    )
    return { scoreInput: scopedInput, diffInput: scopedInput }
  }
  if (matchingTail) {
    const normalizedTail = normalizeLoose(rawTail)
    const canonicalScoreInput = documentInput + matchingTail.candidate.raw
    return {
      scoreInput: canonicalScoreInput,
      diffInput:
        normalizedTail === matchingTail.candidate.normalized
          ? input.slice(conflict.documentStart)
          : canonicalScoreInput,
    }
  }
  return {
    scoreInput: documentInput,
    diffInput: documentInput,
  }
}

function gnuFamilyConflictResponse(
  input: string,
  inputType: MatchResult['inputType'],
  conflict: GnuFamilyConflictDetection,
  licenses: LicenseEntry[],
  includeDiffs: boolean,
  spdxExpression?: string,
  legacyAlias?: LegacyAlias,
): MatchResponse {
  const licenseById = new Map(licenses.map((entry) => [entry.licenseId, entry]))
  const conflictingDocuments = conflict.conflictingDocuments || [conflict]
  const documentInputs = conflictingDocuments.map((documentConflict) => {
    const { scoreInput, diffInput } = gnuFamilyConflictInputs(
      input,
      documentConflict,
      licenses,
    )
    const notice = detectGnuNotice(scoreInput)
    return { documentConflict, scoreInput, diffInput, notice }
  })
  const selectedByLicenseId = new Map<
    string,
    { result: MatchResult; diffInput: string }
  >()
  for (const documentInput of documentInputs) {
    const { documentConflict, scoreInput, diffInput, notice } = documentInput
    for (const licenseId of documentConflict.affectedLicenseIds) {
      const entry = licenseById.get(licenseId)
      if (!entry) continue
      const result = resultFromEntry(entry, scoreInput, inputType, {
        notice,
        inputOrLater: hasOrLaterWording(notice),
        familyConflict: documentConflict,
      })
      if (result.confidence === 'Unknown') continue

      const selected = selectedByLicenseId.get(licenseId)
      if (
        !selected ||
        result.score.f1 > selected.result.score.f1 ||
        (result.score.f1 === selected.result.score.f1 &&
          (result.score.precision > selected.result.score.precision ||
            (result.score.precision === selected.result.score.precision &&
              (result.score.recall > selected.result.score.recall ||
                (result.score.recall === selected.result.score.recall &&
                  diffInput < selected.diffInput)))))
      ) {
        selectedByLicenseId.set(licenseId, { result, diffInput })
      }
    }
  }
  const results = conflict.affectedLicenseIds
    .map((licenseId) => selectedByLicenseId.get(licenseId))
    .map((selected) =>
      selected
        ? attachDiffInputToResult(selected.result, selected.diffInput)
        : undefined,
    )
    .filter((result): result is MatchResult => Boolean(result))

  return {
    inputType,
    ...(conflict.documentIdentity && !conflict.hasMultipleGnuDocuments
      ? { gnuIdentity: conflict.documentIdentity }
      : {}),
    ...(spdxExpression ? { spdxExpression } : {}),
    ...(legacyAlias ? { legacyAlias } : {}),
    conflicts: [licenseConflictFromDetection(conflict)],
    results: resultsWithDiffDetails(
      input,
      results,
      licenses,
      includeDiffs,
      results.length,
    ),
    message:
      (conflict.aggregateReasons || conflict.reasons).length === 1 &&
      (conflict.aggregateReasons || conflict.reasons)[0] === 'foreign-terms'
        ? 'Conflicting GNU license family terms detected.'
        : 'GNU license identity requires manual review.',
  }
}

export function diffForResult(
  input: string,
  result: MatchResult,
  licenses: LicenseEntry[],
): string | undefined {
  return diffDetailsForResult(input, result, licenses)?.diff
}

export function diffSegmentsForResult(
  input: string,
  result: MatchResult,
  licenses: LicenseEntry[],
): MatchResult['diffSegments'] {
  return diffDetailsForResult(input, result, licenses)?.diffSegments
}

const deniedMitGrantOpening =
  /\b(?:no\s+permission\s+is\s+(?:hereby\s+)?granted|permission\s+is\s+(?:(?:(?:not|never)\s+(?:hereby\s+)?|hereby\s+(?:not|never)\s+)granted|(?:hereby\s+)?(?:denied|withheld)))(?:,?\s+free\s+of\s+charge)?,?\s+to\s+any\s+person\s+obtaining\s+a\s+copy\b/

function hasDeniedMitGrant(input: string): boolean {
  // Check before loose template matching: a soft wrap can split a denial,
  // but the holder's last word cannot negate a grant in the next paragraph.
  const candidate = input.normalize('NFKC')
  if (
    !/\b(?:no[\s/*>#-]+permission|permission[\s/*>#-]+is[\s/*>#-]+(?:hereby[\s/*>#-]+)?(?:not|never|denied|withheld))\b/i.test(
      candidate,
    )
  )
    return false
  const normalized = normalizeStrict(candidate)
  if (!deniedMitGrantOpening.test(normalized)) return false
  let thirdParty = false
  let exampleLabel = false
  const readContext = (text: string) => {
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      const loose = normalizeHeaderLoose(line)
      if (isThirdPartyLicenseLabelSuffixBoundary(loose)) thirdParty = true
      else if (isCurrentLicenseLabelSuffixBoundary(loose)) thirdParty = false
      if (/\b(?:example|sample)s?\s*:\s*$/.test(line)) exampleLabel = true
      else if (
        exampleLabel &&
        loose !== 'mit license' &&
        !(
          loose.startsWith('copyright ') &&
          isPermissiveCopyrightNoticeSegment(loose)
        )
      )
        exampleLabel = false
    }
  }
  for (const paragraph of normalized.split(/\n\s*\n/)) {
    let cursor = 0
    for (const denial of paragraph.matchAll(
      new RegExp(deniedMitGrantOpening, 'g'),
    )) {
      const prefix = paragraph.slice(cursor, denial.index)
      readContext(prefix)
      cursor = denial.index + denial[0].length
      if (thirdParty || exampleLabel) {
        exampleLabel = false
        continue
      }
      if (!prefix.slice(prefix.lastIndexOf('\n') + 1).trim()) {
        const beforeWrap = prefix.trimEnd()
        const previousLine = beforeWrap.slice(beforeWrap.lastIndexOf('\n') + 1)
        if (
          previousLine &&
          !/[.!?;:]$/.test(previousLine) &&
          unassertedModalRightsPrefixPattern.test(
            normalizeHeaderLoose(previousLine),
          )
        )
          continue
        return true
      }
      // A reflowed notice can end immediately before the modified grant.
      const notice = /^(?:mit license )?(copyright [\s\S]*)$/m
        .exec(prefix)?.[1]
        ?.trim()
      if (
        notice &&
        notice.length <= headerContextCharacterLimit &&
        !/^no[ \t]*\n/.test(denial[0]) &&
        isPermissiveCopyrightNoticeSegment(normalizeHeaderLoose(notice))
      )
        return true
    }
    readContext(paragraph.slice(cursor))
  }
  return false
}

function comparisonFragment(
  fragment: string,
  projected: string,
  source?: string,
): string {
  if (source === undefined) return fragment
  if (fragment === projected) return source
  // Retain the label/body boundary when the surrounding source is unchanged.
  const at = projected.indexOf(fragment)
  if (at >= 0) {
    const prefix = projected.slice(0, at)
    const suffix = projected.slice(at + fragment.length)
    if (source.startsWith(prefix) && source.endsWith(suffix))
      return source.slice(at, source.length - suffix.length)
  }
  return source.includes(fragment) ? fragment : source
}

function rankLicensesInternal(
  input: string,
  licenses: LicenseEntry[],
  options: RankOptions = {},
  derivedInput = false,
): MatchResponse {
  if (
    !derivedInput &&
    (input.length > maxInputSize || new Blob([input]).size > maxInputSize)
  ) {
    resetInputShingleCache()
    return {
      inputType: 'unknown',
      results: [],
      message: inputTooLargeMessage,
    }
  }

  let uncertainShellScope = false
  const source = maskSpdxSource(input, false, () => {
    uncertainShellScope = true
  })
  if (uncertainShellScope) {
    resetInputShingleCache()
    return {
      inputType: 'unknown',
      results: [],
      message:
        'Unknown: the shell here-document boundary is uncertain. Manual review is required.',
    }
  }
  const masked = withoutGeneratedFileMaintenanceNotice(
    maskCompleteMarkdownQuote(source),
  )
  const projectText = (text: string) =>
    derivedInput || /^\uFEFF?#!/.test(input)
      ? text
      : withoutBundledLicenseSections(
          text,
          officialSpdxLicenseIds,
          hasRestrictiveTailSegment,
        )
  // A project grant can use a definition located inside a package appendix.
  const referenced = markdownHeaderText(masked, 'references')
  const scoped = projectText(referenced)
  const body = scoped.trim()
  const comparison =
    referenced === masked ? undefined : projectText(masked).trim()
  const response = rankMaskedLicenses(
    body,
    licenses,
    options,
    !body && !input.trim(),
    comparison,
  )
  if (scoped === masked && comparison === undefined) return response
  if (comparison !== undefined) {
    const results = response.results.map((result) => {
      const fragment = diffInputForResult(result) ?? body
      if (fragment !== body && comparison.includes(fragment)) return result
      const source = comparisonFragment(fragment, body, comparison)
      const bound = attachDiffInputToResult(result, source)
      return result.diff === undefined
        ? bound
        : { ...bound, ...diffDetailsForResult(source, bound, licenses) }
    })
    return { ...response, results }
  }
  // A later diff may be requested with the original, unprojected document.
  return {
    ...response,
    results: attachDiffInput(response.results, body, false),
  }
}

const datedCopyrightLine = new RegExp(
  String.raw`^(?:copyright\s*(?:\(c\)|\u00a9)?|\(c\)|\u00a9)\s*\d{4}${copyrightYearTailPatternSource}\s+(.+)$`,
  'i',
)

function isDatedAttribution(line: string, licenses: LicenseEntry[]): boolean {
  const notice = datedCopyrightLine.exec(line.trim())
  if (!notice) return false
  const owner = notice[1].replace(
    /\s+\([\w.%+-]+@[\w-]+(?:\.[\w-]+)+(?:,\s*https?:\/\/[^()\s]+)?\)$/,
    '',
  )
  return isScoringCopyrightOwner(owner, licenses)
}

function isDatedSpdxAttribution(
  line: string,
  licenses: LicenseEntry[],
): boolean {
  const field = /^SPDX-FileCopyrightText:[ \t]*(.+)$/i.exec(line)
  if (!field) return false
  const value = field[1]
  const notice = /^\d/.test(value) ? 'Copyright ' + value : value
  return (
    datedCopyrightLine.test(notice) && isAboveLicenseAttribution(line, licenses)
  )
}

const shortTitleParenthesis = /[()\uff08\uff09]/

function isShortTitleSpelling(name: string, result: MatchResult): boolean {
  if (/^[a-z0-9][a-z0-9., \t-]*$/i.test(name)) return true
  // Loose matching discards punctuation; only trust it in a recorded spelling.
  const spelling = name.toLowerCase()
  return (
    result.name.toLowerCase() === spelling ||
    namedHeaderAliases.some(
      (entry) =>
        entry.licenseId === result.licenseId &&
        entry.aliases.some((alias) => alias.toLowerCase() === spelling),
    )
  )
}

function standaloneShortTitleResults(
  input: string,
  licenses: LicenseEntry[],
  licenseById: Map<string, LicenseEntry>,
  knownIds: Set<string>,
  gnuContext: GnuReviewContext,
): MatchResult[] | undefined {
  if (
    input.length > headerContextCharacterLimit ||
    (!shortTitleParenthesis.test(input) &&
      !(/[\r\n]/.test(input) && /(?:copyright|\u00a9)/i.test(input)))
  )
    return undefined
  let title: string | undefined
  let attributed = false
  for (const raw of stripCommentShell(input).split('\n')) {
    const line = raw.trim()
    if (!line) continue
    if (
      isDatedAttribution(line, licenses) ||
      isDatedSpdxAttribution(line, licenses)
    ) {
      attributed = true
    } else {
      if (title) return undefined
      title = line
    }
  }
  if (!title) return undefined
  const boundary = title.search(shortTitleParenthesis)
  if (boundary > 0) {
    const name = title.slice(0, boundary).trimEnd()
    const confirmed = completeShortTitleResults(
      name,
      licenses,
      licenseById,
      knownIds,
      gnuReviewContextForBody(name, licenses),
    )
    if (confirmed) {
      // The annotation may corroborate a title, but must never resolve it.
      const suffix = title.slice(boundary)
      const id = /^\(([a-z0-9.-]+)\)$/i.exec(suffix)?.[1].toLowerCase()
      if (id && lowercaseOfficialSpdxLicenseIds.has(id))
        return confirmed.length === 1 &&
          !confirmed[0].flags.needsManualReview &&
          confirmed[0].licenseId.toLowerCase() === id &&
          isShortTitleSpelling(name, confirmed[0])
          ? confirmed
          : []

      // A qualifier such as "(or later)" can be part of the alias itself.
      if (!/^\([a-z0-9]+(?:[ .-][a-z0-9]+)*\)$/i.test(suffix)) return []
      const words = aliasWords(title)
      if (bareTitleLeadingArticles.has(words[0])) words.shift()
      if (
        !getHeaderAliases(licenses).some((alias) =>
          sameLicenseLabelWords(words, alias.words),
        )
      )
        return []
    }
  }
  if (!attributed) return undefined
  return completeShortTitleResults(
    title,
    licenses,
    licenseById,
    knownIds,
    gnuContext,
  )
}

function completeShortTitleResults(
  title: string,
  licenses: LicenseEntry[],
  licenseById: Map<string, LicenseEntry>,
  knownIds: Set<string>,
  gnuContext: GnuReviewContext,
): MatchResult[] | undefined {
  const results = namedHeaderResults(
    title,
    licenses,
    licenseById,
    classifyInput(title, knownIds),
    gnuContext,
    { allowExactBareTitle: true },
  )
  if (!results.length) return undefined

  // A named header can contain prose. Require the alias to cover the title.
  const raw = title.normalize('NFKC')
  if (raw.includes('?') || /[\p{L}\p{N}]/u.test(raw.replace(/[a-z0-9]/gi, '')))
    return undefined
  const words = aliasWords(title)
  if (bareTitleLeadingArticles.has(words[0])) words.shift()
  const complete = getHeaderAliases(licenses).some((alias) => {
    if (
      !results.some((result) => result.licenseId === alias.licenseId) ||
      !matchesWordsAt(words, 0, alias.words)
    )
      return false
    let end = alias.words.length
    if (words[end] === 'license') end++
    return (
      end === words.length ||
      isDuplicateAliasTail(words, end, alias.sameLicenseWords ?? []) ||
      (isApache20AliasWords(alias.words) &&
        isApache20OfficialTitleDateTail(words, end))
    )
  })
  return complete ? results : undefined
}

function hasCompleteUntitledMitTerms(
  input: string,
  entry: LicenseEntry | undefined,
  licenses: LicenseEntry[],
): boolean {
  if (!entry || !/^(?:copyright\b|\(c\)|\u00a9|permission\b)/i.test(input))
    return false
  const grant = /\bPermission\s+is\s+hereby\s+granted,/.exec(input)
  if (
    !grant ||
    grant.index > headerContextCharacterLimit ||
    (grant.index > 0 && !/\s/.test(input[grant.index - 1]))
  )
    return false
  const canonical = foldedScoringBody(entry)
  const start = canonical.indexOf('Permission is hereby granted,')
  if (
    start < 0 ||
    input.slice(grant.index).replace(/\s+/g, ' ') !== canonical.slice(start)
  )
    return false

  // Validate every preceding line as attribution; never discard a preamble
  // or let an owner field absorb other prose on the same line.
  const prefix = input.slice(0, grant.index).trim()
  if (!prefix) return true
  return prefix.split(/\r?\n/).every((line) => {
    if (!line.trim()) return true
    return isDatedAttribution(line, licenses)
  })
}

function rankMaskedLicenses(
  masked: string,
  licenses: LicenseEntry[],
  options: RankOptions,
  emptyInput: boolean,
  comparison?: string,
): MatchResponse {
  const answers = {
    affirmed: new Set<string>(),
    denied: new Map<string, number>(),
  }
  masked = withoutKnownLicenseGrantQuestions(masked, licenses, answers)
  const afterAboveDenial = withoutDeniedAboveLicense(
    masked,
    licenses,
    answers.denied,
  )
  if (afterAboveDenial === undefined)
    return {
      inputType: 'mixed-license-text',
      spdxExpression: detectSpdxIdentifier(masked, knownIdsFor(licenses))
        ?.expression,
      results: [],
      message:
        'An ambiguous exclusion may apply to the declared license; manual review is required.',
    }
  let trimmed = withoutDeniedFollowingLicenseBodies(afterAboveDenial, licenses)
  if (masked && !trimmed) {
    resetInputShingleCache()
    return {
      inputType: 'mixed-license-text',
      results: [],
      message: afterAboveDenial
        ? 'Detected license text is explicitly excluded from this project.'
        : 'The preceding license declaration is explicitly excluded from this project.',
    }
  }
  const knownIds = knownIdsFor(licenses)

  let licenseById = licenseByIdCache.get(licenses)
  if (!licenseById) {
    licenseById = new Map(
      licenses.map((license) => [license.licenseId, license]),
    )
    licenseByIdCache.set(licenses, licenseById)
  }
  const headerAliases = getHeaderAliases(licenses)
  const spdx = detectSpdxIdentifier(trimmed, knownIds)
  const deniedGrant =
    answers.denied.size > 0 &&
    (spdx
      ? spdx.ids.some((id) => answers.denied.has(id))
      : trimmed.length <= headerContextCharacterLimit &&
        answers.denied.has(
          precedingHeaderId(stripCommentShell(trimmed), licenses) ?? '',
        ))
  // A short reply is evidence of a competing grant, not enough to choose
  // between grants or to produce a copyable identifier on its own.
  if (
    deniedGrant ||
    [...answers.affirmed].some((id) => {
      if (spdx) return !spdx.ids.includes(id)
      if (
        trimmed.length <= headerContextCharacterLimit &&
        precedingHeaderId(stripCommentShell(trimmed), licenses) === id
      )
        return false
      const entry = licenseById.get(id)
      return !entry || !hasCanonicalScoringBody(trimmed, entry, licenses)
    })
  ) {
    return {
      inputType: 'mixed-license-text',
      spdxExpression: spdx?.expression,
      results: [],
      message: deniedGrant
        ? 'A negative answer contradicts the declared license. Manual review is required.'
        : 'An affirmative answer about the project license requires manual review.',
    }
  }
  const hasSpdxDeclarationLine = hasSpdxIdentifierDeclarationLine(trimmed)
  const hasMalformedSpdxLine = !spdx && hasSpdxDeclarationLine
  const inputType = spdx
    ? 'spdx-expression'
    : hasMalformedSpdxLine
      ? 'unknown'
      : classifyInput(trimmed, knownIds)

  if (hasDeniedMitGrant(trimmed)) {
    return {
      inputType: 'mixed-license-text',
      results: [],
      message: 'Detected license text conflicts with restrictive license text.',
    }
  }

  if (!trimmed) {
    resetInputShingleCache()
    return {
      inputType: 'unknown',
      results: [],
      message: emptyInput
        ? 'Paste license text to identify it.'
        : 'Unknown: the input is not a reliable match for a standard open-source license.',
    }
  }

  const repeatedHeaderLine =
    !spdx &&
    !hasMalformedSpdxLine &&
    (inputType === 'unknown' || inputType === 'license-header')
      ? repeatedNonEmptyLine(trimmed)
      : undefined
  if (repeatedHeaderLine !== undefined) {
    const repeatedGnuNotice = detectGnuNotice(repeatedHeaderLine)
    const repeatedGnuContext: GnuReviewContext = {
      notice: repeatedGnuNotice,
      inputOrLater: hasOrLaterWording(repeatedGnuNotice),
    }
    const repeatedHeaderResults = withoutProjectNegatedNamedResults(
      repeatedHeaderLine,
      consistentNormalizedHeaderLineResults(
        trimmed,
        licenses,
        licenseById,
        knownIds,
        repeatedGnuContext,
      ),
      licenses,
    )
    if (repeatedHeaderResults.length > 0) {
      return {
        inputType: 'license-header',
        results: repeatedHeaderResults,
        message: 'License candidates ranked by explicit header wording.',
      }
    }
  }

  const leadingBareSpdx = leadingBareSpdxDeclaration(trimmed, knownIds)

  const malformedSpdxBody = hasMalformedSpdxLine
    ? bodyWithoutBenignMalformedSpdxAnnotationLines(
        trimmed,
        knownIds,
        headerAliases,
      )
    : ''
  const malformedSpdxBodyResults = hasMalformedSpdxLine
    ? supportedSpdxBodyResults(
        trimmed,
        licenses,
        licenseById,
        knownIds,
        headerAliases,
      )
    : []
  const malformedSpdxDeclaredIds = hasMalformedSpdxLine
    ? supportedSpdxLineIds(trimmed, knownIds)
    : new Set<string>()
  const hasOnlyMalformedSpdxNamedHeaderFallback =
    hasMalformedSpdxLine &&
    !hasNonSpdxBodyLine(trimmed) &&
    malformedSpdxNamedHeaderInputs(trimmed, knownIds, headerAliases).some(
      (input) => input.allowHeaderFallback,
    )
  const hasMultipleMalformedSpdxDeclarationReferences =
    hasMalformedSpdxLine &&
    hasMultipleSpdxLikeDeclarationReferences(trimmed, knownIds, headerAliases)
  const hasOnlyMalformedSpdxHeaderBodyResults =
    hasMultipleMalformedSpdxDeclarationReferences &&
    malformedSpdxBodyResults.length > 0 &&
    malformedSpdxBodyResults.every(
      (result) => result.inputType === 'license-header',
    )
  const hasMalformedSpdxRestrictiveNamedHeaderTail =
    hasMalformedSpdxLine &&
    hasMalformedSpdxNamedHeaderRestrictiveTail(trimmed, headerAliases)
  const hasThirdPartyMalformedSpdxBodyLicenseContext =
    hasMalformedSpdxLine &&
    malformedSpdxBody &&
    (hasThirdPartyLicenseLabelFullBodyContextForAliases(
      malformedSpdxBody,
      headerAliases,
    ) ||
      hasThirdPartyLicenseLabelSentenceContext(
        malformedSpdxBody,
        headerAliases,
      ))
  const malformedGnuFamilyAnalysis =
    hasMalformedSpdxLine &&
    malformedSpdxBody &&
    classifyInput(malformedSpdxBody, knownIds) === 'full-license-text'
      ? analyzeGnuFamilyConflict(malformedSpdxBody, licenses)
      : undefined
  const malformedGnuFamilyConflict = malformedGnuFamilyAnalysis?.conflict
  const malformedGnuFamilyConflictContext = malformedGnuFamilyConflict
    ? gnuFamilyConflictContext(
        malformedSpdxBody,
        malformedGnuFamilyConflict,
        licenses,
      ).context
    : undefined
  if (malformedGnuFamilyConflict) {
    if (malformedGnuFamilyConflictContext === 'restrictive') {
      return {
        inputType: 'mixed-license-text',
        results: [],
        message:
          'Malformed SPDX identifier conflicts with restrictive license text.',
      }
    }
    if (malformedGnuFamilyConflictContext === 'third-party') {
      return {
        inputType: 'mixed-license-text',
        results: [],
        message: 'Detected license text applies to third-party text.',
      }
    }
    return gnuFamilyConflictResponse(
      malformedSpdxBody,
      'mixed-license-text',
      malformedGnuFamilyConflict,
      licenses,
      options.includeDiffs ?? true,
    )
  }
  if (
    hasUnresolvedGnuDocumentBoundary(
      malformedSpdxBody,
      malformedGnuFamilyAnalysis,
      licenses,
    )
  ) {
    return {
      inputType: 'mixed-license-text',
      results: [],
      message:
        'GNU license text has ambiguous document boundaries; manual review is required.',
    }
  }
  if (
    hasMalformedSpdxLine &&
    !malformedSpdxBody &&
    hasOnlyBenignMalformedSpdxAnnotationLines(trimmed, knownIds, headerAliases)
  ) {
    const exactResults = exactSpdxResults(
      Array.from(malformedSpdxDeclaredIds),
      'spdx-expression',
      licenseById,
    )
    if (exactResults.length === 1) {
      return {
        inputType: 'spdx-expression',
        spdxExpression: exactResults[0].licenseId,
        results: exactResults,
        message: 'SPDX license identifier detected.',
      }
    }
  }
  if (
    hasMalformedSpdxLine &&
    malformedSpdxBody &&
    hasOnlyBenignMalformedSpdxAnnotationLines(trimmed, knownIds, headerAliases)
  ) {
    const exactResults = exactSpdxResults(
      Array.from(
        declaredSpdxHeaderBodyIds(
          malformedSpdxBody,
          malformedSpdxDeclaredIds,
          licenses,
          licenseById,
          knownIds,
        ),
      ),
      'spdx-expression',
      licenseById,
    )
    if (exactResults.length === 1) {
      return {
        inputType: 'spdx-expression',
        spdxExpression: exactResults[0].licenseId,
        results: exactResults,
        message: 'SPDX license identifier detected.',
      }
    }
  }
  if (
    hasMalformedSpdxLine &&
    hasOnlyEmptySpdxDeclarationLines(trimmed) &&
    malformedSpdxBody
  ) {
    const headerResponse = rankLicensesInternal(
      malformedSpdxBody,
      licenses,
      {
        ...options,
        includeDiffs: false,
      },
      true,
    )
    if (
      headerResponse.inputType === 'license-header' &&
      headerResponse.results.length > 0 &&
      explicitLicenseHeaderCueIds(malformedSpdxBody, licenses).size <= 1 &&
      !hasThirdPartyMalformedSpdxBodyLicenseContext &&
      !hasRestrictiveModalProhibition(malformedSpdxBody)
    ) {
      return {
        ...headerResponse,
        results: resultsWithDiffDetails(
          malformedSpdxBody,
          headerResponse.results,
          licenses,
          options.includeDiffs ?? true,
        ),
      }
    }
  }
  if (
    hasMalformedSpdxLine &&
    malformedSpdxBodyResults.length > 0 &&
    !hasThirdPartyMalformedSpdxBodyLicenseContext &&
    !hasOnlyMalformedSpdxHeaderBodyResults &&
    !hasOnlyMalformedSpdxNamedHeaderFallback
  ) {
    const conflictingResults =
      malformedSpdxDeclaredIds.size > 0
        ? conflictingSpdxBodyResults(
            trimmed,
            malformedSpdxDeclaredIds,
            licenses,
            licenseById,
            knownIds,
            { body: malformedSpdxBody },
          )
        : []
    if (typeof conflictingResults === 'string')
      return unrankableSpdxBodyResponse(conflictingResults)
    if (conflictingResults.length > 0) {
      return {
        inputType: 'mixed-license-text',
        results: spdxConflictResultsWithDiffDetails(
          trimmed,
          conflictingResults,
          licenses,
          knownIds,
          options.includeDiffs ?? true,
          { body: malformedSpdxBody },
        ),
        message: 'SPDX identifier conflicts with the detected license text.',
      }
    }
    if (
      hasRestrictiveSpdxBodyConflict(
        trimmed,
        malformedSpdxDeclaredIds,
        licenses,
        licenseById,
        knownIds,
      ) ||
      hasMalformedSpdxRestrictiveNamedHeaderTail
    ) {
      return {
        inputType: 'mixed-license-text',
        results: [],
        message:
          malformedSpdxDeclaredIds.size > 0
            ? 'SPDX identifier conflicts with restrictive license text.'
            : 'Malformed SPDX identifier conflicts with restrictive license text.',
      }
    }
    if (
      hasMalformedSpdxPunctuationIdList(trimmed, knownIds) &&
      hasPartialDeclaredSpdxBodyMatch(
        malformedSpdxDeclaredIds,
        malformedSpdxBodyResults,
      )
    ) {
      return {
        inputType: 'mixed-license-text',
        results: [],
        message:
          'Malformed SPDX identifier lists multiple licenses without AND/OR.',
      }
    }
    const scoringBody = scopedSpdxRecoveryBody(
      trimmed,
      malformedSpdxBody,
      knownIds,
      malformedSpdxBodyResults,
      licenses,
    )
    const results = resultsWithDiffDetails(
      scoringBody,
      malformedSpdxBodyResults,
      licenses,
      options.includeDiffs ?? true,
    )
    return {
      inputType: 'mixed-license-text',
      results,
      message:
        'Malformed SPDX identifier ignored; detected license text separately.',
    }
  }
  if (
    hasMalformedSpdxLine &&
    malformedSpdxBodyResults.length === 0 &&
    (hasProjectRestrictivePrefixBeforeContainedSupportedFullLicenseBody(
      trimmed,
      licenses,
    ) ||
      hasMalformedSpdxRestrictiveNamedHeaderTail ||
      hasProjectRestrictiveBodySegments(
        bodyTextSegments(malformedSpdxBody),
        licenses,
      ) ||
      hasProjectRestrictiveSpdxBody(trimmed, licenses, { knownIds }))
  ) {
    return {
      inputType: 'mixed-license-text',
      results: [],
      message: 'SPDX identifier conflicts with restrictive license text.',
    }
  }
  if (
    hasMalformedSpdxLine &&
    malformedSpdxBodyResults.length === 0 &&
    malformedSpdxBody &&
    !hasMultipleMalformedSpdxDeclarationReferences &&
    !hasThirdPartyMalformedSpdxBodyLicenseContext &&
    !hasOnlyMalformedSpdxNamedHeaderFallback
  ) {
    const segmentBodyResults = supportedSpdxBodySegmentHeaderResults(
      malformedSpdxBody,
      licenses,
      licenseById,
      knownIds,
    )
    if (segmentBodyResults.length > 0) {
      return {
        inputType: 'mixed-license-text',
        results: resultsWithDiffDetails(
          malformedSpdxBody,
          segmentBodyResults,
          licenses,
          options.includeDiffs ?? true,
        ),
        message:
          'Malformed SPDX identifier ignored; detected license text separately.',
      }
    }
  }

  if (
    inputType === 'spdx-expression' &&
    spdx &&
    (spdx.unsupportedIds.length > 0 ||
      spdx.hasCompoundExpression ||
      spdx.hasWithException)
  ) {
    const expressionIds = new Set(spdx.ids)
    const body = bodyWithoutSpdxLines(trimmed, knownIds)
    const analysis =
      classifyInput(body, knownIds) === 'full-license-text'
        ? analyzeGnuFamilyConflict(body, licenses)
        : undefined
    if (hasUnresolvedGnuDocumentBoundary(body, analysis, licenses)) {
      return {
        inputType: 'mixed-license-text',
        spdxExpression: spdx.expression || trimmed,
        results: [],
        message:
          'GNU license text has ambiguous document boundaries; manual review is required.',
      }
    }
    if (spdx.ids.some((id) => knownIds.has(id))) {
      const conflictingResults = conflictingSpdxBodyResults(
        trimmed,
        expressionIds,
        licenses,
        licenseById,
        knownIds,
      )
      if (typeof conflictingResults === 'string')
        return unrankableSpdxBodyResponse(
          conflictingResults,
          spdx.expression || trimmed,
        )
      if (conflictingResults.length > 0) {
        return {
          inputType: 'mixed-license-text',
          spdxExpression: spdx.expression || trimmed,
          results: spdxConflictResultsWithDiffDetails(
            trimmed,
            conflictingResults,
            licenses,
            knownIds,
            options.includeDiffs ?? true,
          ),
          message: 'SPDX identifier conflicts with the detected license text.',
        }
      }
    }

    if (
      hasRestrictiveSpdxBodyConflict(
        trimmed,
        expressionIds,
        licenses,
        licenseById,
        knownIds,
        spdx.expression,
      )
    ) {
      return {
        inputType: 'mixed-license-text',
        spdxExpression: spdx.expression || trimmed,
        results: [],
        message: 'SPDX identifier conflicts with restrictive license text.',
      }
    }

    const bodyResults = supportedSpdxBodyResults(
      trimmed,
      licenses,
      licenseById,
      knownIds,
    )
    if (bodyResults.length > 0) {
      const results =
        spdx.unsupportedIds.length > 0
          ? markUnsupportedSpdxBodyResultsForReview(bodyResults)
          : spdx.hasConjunctiveExpression || spdx.hasWithException
            ? markAmbiguousSpdxBodyResultsForReview(bodyResults)
            : bodyResults
      return {
        inputType: 'mixed-license-text',
        spdxExpression: spdx.expression || trimmed,
        results: resultsWithDiffDetails(
          body,
          results,
          licenses,
          options.includeDiffs ?? true,
        ),
        message:
          'SPDX expression needs review; detected license text separately.',
      }
    }

    return {
      inputType,
      spdxExpression: spdx?.expression || trimmed,
      results: [],
      message:
        'Unknown: compound SPDX expressions, WITH exceptions, and unknown SPDX IDs need a future parser.',
    }
  }

  const simpleGnuSpdxIds =
    [
      spdx?.legacyAlias?.candidates,
      leadingBareSpdx?.legacyAlias?.candidates,
      spdx?.ids,
      leadingBareSpdx?.ids && Array.from(leadingBareSpdx.ids),
    ].find((ids) => ids && ids.length > 0) || []
  const leadingLicenseLabelBody = bodyAfterLeadingLicenseLabel(
    trimmed,
    headerAliases.map((alias) => alias.words),
  )
  const hasLeadingGnuLicenseLabel =
    Boolean(leadingLicenseLabelBody) &&
    classifyInput(leadingLicenseLabelBody || '', knownIds) ===
      'full-license-text'
  const gnuConflictInput = spdx
    ? bodyWithoutSpdxLines(trimmed, knownIds)
    : leadingBareSpdx?.body ||
      (hasLeadingGnuLicenseLabel ? leadingLicenseLabelBody || '' : trimmed)
  const shouldDetectGnuFamilyConflict =
    inputType === 'full-license-text' ||
    classifyInput(gnuConflictInput, knownIds) === 'full-license-text' ||
    (simpleGnuSpdxIds.length > 0 &&
      simpleGnuSpdxIds.every((id) =>
        /^(?:AGPL|GPL)-3\.0-(?:only|or-later)$/.test(id),
      ) &&
      new Set(simpleGnuSpdxIds.map((id) => id.split('-')[0])).size === 1)
  const gnuFamilyAnalysis = shouldDetectGnuFamilyConflict
    ? analyzeGnuFamilyConflict(gnuConflictInput, licenses)
    : undefined
  const detectedGnuFamilyConflict = gnuFamilyAnalysis?.conflict
  const familyConflictContextAnalysis = detectedGnuFamilyConflict
    ? gnuFamilyConflictContext(
        gnuConflictInput,
        detectedGnuFamilyConflict,
        licenses,
      )
    : undefined
  const familyConflictContext = familyConflictContextAnalysis?.context
  if (detectedGnuFamilyConflict && familyConflictContext === 'restrictive') {
    const spdxExpression = spdx?.expression || leadingBareSpdx?.expression
    const legacyAlias = spdx?.legacyAlias || leadingBareSpdx?.legacyAlias
    return {
      inputType: 'mixed-license-text',
      ...(spdxExpression ? { spdxExpression } : {}),
      ...(legacyAlias ? { legacyAlias } : {}),
      results: [],
      message: spdxExpression
        ? 'SPDX identifier conflicts with restrictive license text.'
        : 'Detected license text conflicts with restrictive license text.',
    }
  }
  const thirdPartyGnuProjectBody =
    detectedGnuFamilyConflict &&
    familyConflictContextAnalysis &&
    familyConflictContext === 'third-party' &&
    !spdx &&
    !leadingBareSpdx &&
    !leadingLicenseLabelBody
      ? projectBodyBeforeThirdPartyGnuConflict(
          gnuConflictInput,
          detectedGnuFamilyConflict,
          licenses,
          familyConflictContextAnalysis.prefixAnalysis,
          familyConflictContextAnalysis.hasBackwardThirdPartyTail,
        )
      : undefined
  if (thirdPartyGnuProjectBody) {
    const projectResponse = rankLicensesInternal(
      thirdPartyGnuProjectBody,
      licenses,
      options,
      true,
    )
    if (projectResponse.results.length > 0) {
      const projectResults = attachDiffInput(
        projectResponse.results,
        thirdPartyGnuProjectBody,
      )
      return {
        ...projectResponse,
        inputType: 'mixed-license-text',
        results: projectResults.map((result) => ({
          ...result,
          inputType: 'mixed-license-text',
        })),
        message:
          'Project license text detected separately from third-party license text.',
      }
    }
  }
  if (
    detectedGnuFamilyConflict &&
    familyConflictContext === 'third-party' &&
    !spdx &&
    !leadingBareSpdx
  ) {
    return {
      inputType: 'mixed-license-text',
      results: [],
      message: 'Detected license text applies to third-party text.',
    }
  }
  if (
    hasUnresolvedGnuDocumentBoundary(
      gnuConflictInput,
      gnuFamilyAnalysis,
      licenses,
    )
  ) {
    const spdxExpression = spdx?.expression || leadingBareSpdx?.expression
    const legacyAlias = spdx?.legacyAlias || leadingBareSpdx?.legacyAlias
    return {
      inputType: 'mixed-license-text',
      ...(spdxExpression ? { spdxExpression } : {}),
      ...(legacyAlias ? { legacyAlias } : {}),
      results: [],
      message:
        'GNU license text has ambiguous document boundaries; manual review is required.',
    }
  }
  const familyConflict =
    familyConflictContext === undefined ? detectedGnuFamilyConflict : undefined
  const projectGnuEvidence = !familyConflict
    ? gnuBodyProjectEvidence(trimmed, licenses)
    : undefined
  const conflictingGnuGrants = projectGnuEvidence
    ? Array.from(projectGnuEvidence.grants.keys()).filter((id) => {
        const counterpart = gnuCounterparts.get(id)
        return (
          projectGnuEvidence.bodyIds.has(id) &&
          counterpart &&
          projectGnuEvidence.grants.has(counterpart)
        )
      })
    : []
  const deniedGnuGrant = hasDeniedGnuBodyGrant(projectGnuEvidence)
  if (deniedGnuGrant || conflictingGnuGrants.length > 0) {
    const spdxExpression = spdx?.expression || leadingBareSpdx?.expression
    const legacyAlias = spdx?.legacyAlias || leadingBareSpdx?.legacyAlias
    const restricted =
      deniedGnuGrant ||
      hasProjectRestrictivePrefixBeforeContainedSupportedFullLicenseBody(
        trimmed,
        licenses,
        undefined,
        false,
        projectGnuEvidence,
      ) ||
      hasRestrictiveTailAfterContainedSupportedFullLicenseBody(
        trimmed,
        licenses,
        false,
        undefined,
        projectGnuEvidence,
      )
    const declaredIds = new Set(spdx?.ids || leadingBareSpdx?.ids)
    const results = restricted
      ? []
      : conflictingGnuGrants
          .sort(
            (left, right) =>
              Number(declaredIds.has(left)) - Number(declaredIds.has(right)),
          )
          .flatMap((id) => {
            const entry = licenseById.get(id)
            return entry
              ? [
                  resultFromEntry(entry, trimmed, 'mixed-license-text', {
                    notice: projectGnuEvidence?.grants.get(id),
                    inputOrLater: id.endsWith('-or-later'),
                  }),
                ]
              : []
          })
    return {
      inputType: 'mixed-license-text',
      ...(spdxExpression ? { spdxExpression } : {}),
      ...(legacyAlias ? { legacyAlias } : {}),
      results: resultsWithDiffDetails(
        trimmed,
        markSpdxBodyResultsForReview(
          results,
          'Conflicting GNU project declarations',
        ),
        licenses,
        options.includeDiffs ?? true,
      ),
      message: restricted
        ? spdxExpression
          ? 'SPDX identifier conflicts with restrictive license text.'
          : deniedGnuGrant
            ? 'Detected license text conflicts with a project license denial.'
            : 'Detected license text conflicts with restrictive license text.'
        : spdxExpression
          ? 'SPDX identifier conflicts with the detected license text.'
          : 'GNU project declarations conflict with each other.',
    }
  }
  const projectGnuNotice =
    projectGnuEvidence?.grants.size === 1
      ? projectGnuEvidence.grants.values().next().value
      : undefined
  const gnuNotice = projectGnuNotice ?? detectGnuNotice(gnuConflictInput)
  const gnuContext: GnuReviewContext = {
    notice: gnuNotice,
    inputOrLater: hasOrLaterWording(gnuNotice),
    familyConflict,
    projectEvidence: projectGnuEvidence,
  }

  if (spdx?.legacyAlias) {
    const candidates = legacySpdxCandidateResults(
      spdx.legacyAlias,
      inputType,
      licenseById,
    )
    const candidateIds = new Set(candidates.map((result) => result.licenseId))
    if (familyConflict) {
      return gnuFamilyConflictResponse(
        gnuConflictInput,
        'mixed-license-text',
        familyConflict,
        licenses,
        options.includeDiffs ?? true,
        spdx.expression,
        spdx.legacyAlias,
      )
    }
    const conflictingResults = conflictingSpdxBodyResults(
      trimmed,
      candidateIds,
      licenses,
      licenseById,
      knownIds,
    )
    if (typeof conflictingResults === 'string')
      return unrankableSpdxBodyResponse(
        conflictingResults,
        spdx.expression,
        spdx.legacyAlias,
      )
    if (conflictingResults.length > 0) {
      return {
        inputType: 'mixed-license-text',
        spdxExpression: spdx.expression,
        legacyAlias: spdx.legacyAlias,
        results: spdxConflictResultsWithDiffDetails(
          trimmed,
          conflictingResults,
          licenses,
          knownIds,
          options.includeDiffs ?? true,
        ),
        message: 'SPDX identifier conflicts with the detected license text.',
      }
    }
    if (
      hasRestrictiveSpdxBodyConflict(
        trimmed,
        candidateIds,
        licenses,
        licenseById,
        knownIds,
        spdx.expression,
        gnuContext.projectEvidence,
      )
    ) {
      return {
        inputType: 'mixed-license-text',
        spdxExpression: spdx.expression,
        legacyAlias: spdx.legacyAlias,
        results: [],
        message: 'SPDX identifier conflicts with restrictive license text.',
      }
    }

    return {
      inputType,
      spdxExpression: spdx.expression,
      legacyAlias: spdx.legacyAlias,
      results: candidates,
      message:
        'Legacy SPDX identifier detected. Confirm the correct only/or-later ID.',
    }
  }

  if (spdx) {
    const exactResults = exactSpdxResults(spdx.ids, inputType, licenseById)
    if (exactResults.length > 0) {
      const exactIds = new Set(exactResults.map((result) => result.licenseId))
      if (familyConflict) {
        return gnuFamilyConflictResponse(
          gnuConflictInput,
          'mixed-license-text',
          familyConflict,
          licenses,
          options.includeDiffs ?? true,
          spdx.expression,
        )
      }
      const conflictingResults = conflictingSpdxBodyResults(
        trimmed,
        exactIds,
        licenses,
        licenseById,
        knownIds,
        { singleDeclaration: isSimpleSpdxIdDeclaration(spdx) },
      )
      if (typeof conflictingResults === 'string')
        return unrankableSpdxBodyResponse(conflictingResults, spdx.expression)
      if (conflictingResults.length > 0) {
        return {
          inputType: 'mixed-license-text',
          spdxExpression: spdx.expression,
          results: spdxConflictResultsWithDiffDetails(
            trimmed,
            conflictingResults,
            licenses,
            knownIds,
            options.includeDiffs ?? true,
          ),
          message: 'SPDX identifier conflicts with the detected license text.',
        }
      }
      if (
        hasRestrictiveSpdxBodyConflict(
          trimmed,
          exactIds,
          licenses,
          licenseById,
          knownIds,
          spdx.expression,
          gnuContext.projectEvidence,
        )
      ) {
        return {
          inputType: 'mixed-license-text',
          spdxExpression: spdx.expression,
          results: [],
          message: 'SPDX identifier conflicts with restrictive license text.',
        }
      }

      const modified = modifiedDeclaredBodyResponse(
        bodyWithoutSpdxLines(trimmed, knownIds),
        spdx.expression,
        exactResults,
        licenses,
        options.includeDiffs ?? true,
        undefined,
        gnuContext.projectEvidence,
      )
      if (modified) return modified
      return {
        inputType,
        spdxExpression: spdx.expression,
        results: exactResults,
        message: 'SPDX license identifier detected.',
      }
    }
  }

  if (leadingBareSpdx) {
    const legacyCandidates = leadingBareSpdx.legacyAlias
      ? legacySpdxCandidateResults(
          leadingBareSpdx.legacyAlias,
          'spdx-expression',
          licenseById,
        )
      : []
    const leadingBareSpdxIds = leadingBareSpdx.legacyAlias
      ? new Set(legacyCandidates.map((result) => result.licenseId))
      : leadingBareSpdx.ids
    if (familyConflict) {
      return gnuFamilyConflictResponse(
        gnuConflictInput,
        'mixed-license-text',
        familyConflict,
        licenses,
        options.includeDiffs ?? true,
        leadingBareSpdx.expression,
        leadingBareSpdx.legacyAlias,
      )
    }
    const conflictingResults = conflictingSpdxBodyResults(
      leadingBareSpdx.body,
      leadingBareSpdxIds,
      licenses,
      licenseById,
      knownIds,
      { singleDeclaration: !leadingBareSpdx.legacyAlias },
    )
    if (typeof conflictingResults === 'string')
      return unrankableSpdxBodyResponse(
        conflictingResults,
        leadingBareSpdx.expression,
        leadingBareSpdx.legacyAlias,
      )
    if (conflictingResults.length > 0) {
      return {
        inputType: 'mixed-license-text',
        spdxExpression: leadingBareSpdx.expression,
        legacyAlias: leadingBareSpdx.legacyAlias,
        results: spdxConflictResultsWithDiffDetails(
          leadingBareSpdx.body,
          conflictingResults,
          licenses,
          knownIds,
          options.includeDiffs ?? true,
          { body: leadingBareSpdx.body },
        ),
        message: 'SPDX identifier conflicts with the detected license text.',
      }
    }
    if (
      hasRestrictiveSpdxBodyConflict(
        leadingBareSpdx.body,
        leadingBareSpdxIds,
        licenses,
        licenseById,
        knownIds,
        leadingBareSpdx.expression,
        gnuContext.projectEvidence,
      )
    ) {
      return {
        inputType: 'mixed-license-text',
        spdxExpression: leadingBareSpdx.expression,
        legacyAlias: leadingBareSpdx.legacyAlias,
        results: [],
        message: 'SPDX identifier conflicts with restrictive license text.',
      }
    }
    if (leadingBareSpdx.legacyAlias) {
      return {
        inputType: 'spdx-expression',
        spdxExpression: leadingBareSpdx.expression,
        legacyAlias: leadingBareSpdx.legacyAlias,
        results: legacyCandidates,
        message:
          'Legacy SPDX identifier detected. Confirm the correct only/or-later ID.',
      }
    }

    const exactResults = exactSpdxResults(
      Array.from(leadingBareSpdx.ids),
      'spdx-expression',
      licenseById,
    )
    if (exactResults.length > 0) {
      const modified = modifiedDeclaredBodyResponse(
        leadingBareSpdx.body,
        leadingBareSpdx.expression,
        exactResults,
        licenses,
        options.includeDiffs ?? true,
        trimmed,
        gnuContext.projectEvidence,
      )
      if (modified) return modified
      return {
        inputType: 'spdx-expression',
        spdxExpression: leadingBareSpdx.expression,
        results: exactResults,
        message: 'SPDX license identifier detected.',
      }
    }
  }

  let exactSupportedFullLicenseBodyRestrictivePrefix: boolean | undefined
  const hasExactSupportedFullLicenseBodyRestrictivePrefix = () =>
    (exactSupportedFullLicenseBodyRestrictivePrefix ??=
      hasProjectRestrictivePrefixBeforeExactSupportedFullLicenseBody(
        trimmed,
        licenses,
        gnuContext.projectEvidence,
      ))

  const licenseLabelInput = hasMalformedSpdxLine
    ? bodyWithoutSpdxLines(trimmed, knownIds)
    : trimmed
  const labelSpdx = standaloneLicenseLabelSpdxDetection(
    licenseLabelInput,
    knownIds,
    headerAliases,
  )
  if (labelSpdx) {
    if (labelSpdx.malformedDeclaredIds) {
      const bodyResults = supportedSpdxBodyResults(
        labelSpdx.body,
        licenses,
        licenseById,
        knownIds,
        headerAliases,
      )
      if (bodyResults.length > 0) {
        return {
          inputType: 'mixed-license-text',
          results: resultsWithDiffDetails(
            labelSpdx.body,
            bodyResults,
            licenses,
            options.includeDiffs ?? true,
          ),
          message:
            'License label lists multiple licenses without AND/OR; detected license text separately.',
        }
      }
      return {
        inputType: 'mixed-license-text',
        results: [],
        message: 'License label lists multiple licenses without AND/OR.',
      }
    }
    if (labelSpdx.body) {
      const bodyForRanking = projectBodyForLicenseLabelSpdxExpression(
        labelSpdx.body,
        licenses,
      )
      if (!bodyForRanking)
        return unsupportedSpdxExpressionResponse(labelSpdx.detection.expression)
      // Re-enter through the regular SPDX branch so the label expression is
      // handled once, then the remaining body follows the normal ranking flow.
      const labelSpdxResponse = rankLicensesInternal(
        'SPDX-License-Identifier: ' +
          labelSpdx.detection.expression +
          '\n\n' +
          bodyForRanking,
        licenses,
        options,
        true,
      )
      return {
        ...labelSpdxResponse,
        spdxExpression: labelSpdx.detection.expression,
        results: attachDiffInput(labelSpdxResponse.results, bodyForRanking),
      }
    }
    return unsupportedSpdxExpressionResponse(labelSpdx.detection.expression)
  }
  const hasLicenseLabelDeclaration =
    hasLicenseLabelDeclarationLine(licenseLabelInput)
  const licenseLabelAnalysis = analyzeLicenseLabelInput(
    licenseLabelInput,
    licenses,
  )
  const hasCurrentLicenseLabel = hasCurrentLicenseLabelDeclaration(
    licenseLabelInput,
    licenses,
    licenseLabelAnalysis,
  )
  const hasRestrictiveLicenseLabelValue =
    hasRestrictiveLicenseLabelValueDeclaration(licenseLabelInput, licenses)

  if (
    hasLicenseLabelDeclaration &&
    hasNegatedLicenseLabelDeclaration(
      licenseLabelInput,
      licenses,
      licenseLabelAnalysis,
    )
  ) {
    return {
      inputType: 'mixed-license-text',
      results: [],
      message: 'License label conflicts with restrictive license text.',
    }
  }
  if (hasCurrentLicenseLabel && hasRestrictiveLicenseLabelValue) {
    return {
      inputType: 'mixed-license-text',
      results: [],
      message: 'License label conflicts with restrictive license text.',
    }
  }
  const hasGnuConflictLicenseLabelWrapper =
    familyConflict &&
    (hasLeadingGnuLicenseLabel ||
      hasCurrentLicenseLabelDeclaration(
        gnuConflictInput.slice(0, familyConflict.documentStart),
        licenses,
      ))
  if (familyConflict && hasGnuConflictLicenseLabelWrapper) {
    return gnuFamilyConflictResponse(
      gnuConflictInput,
      'mixed-license-text',
      familyConflict,
      licenses,
      options.includeDiffs ?? true,
    )
  }
  if (
    hasLicenseLabelDeclaration &&
    hasRestrictiveLicenseLabelDeclaration(
      licenseLabelInput,
      licenses,
      licenseLabelAnalysis,
    ) &&
    hasRestrictiveLicenseLabelBodyConflict(licenseLabelInput, licenses)
  ) {
    return {
      inputType: 'mixed-license-text',
      results: [],
      message: 'License label conflicts with restrictive license text.',
    }
  }
  if (
    hasLicenseLabelDeclaration &&
    hasRestrictiveLicenseLabelValue &&
    hasContainedSupportedFullLicenseBody(licenseLabelInput, licenses)
  ) {
    return {
      inputType: 'mixed-license-text',
      results: [],
      message: 'License label conflicts with restrictive license text.',
    }
  }
  if (
    hasLicenseLabelDeclaration &&
    hasConflictingLicenseLabelFullBody(
      licenseLabelInput,
      licenses,
      licenseLabelAnalysis,
      gnuContext.projectEvidence,
    )
  ) {
    return {
      inputType: 'mixed-license-text',
      results: [],
      message: 'License label conflicts with the detected license text.',
    }
  }
  const conflictingLabelNamedBodyResults =
    hasLicenseLabelDeclaration && hasCurrentLicenseLabel
      ? conflictingLicenseLabelNamedBodyResults(
          licenseLabelInput,
          licenses,
          licenseById,
          licenseLabelAnalysis.declaredLicenseIds,
        )
      : []
  if (conflictingLabelNamedBodyResults.length > 0) {
    return {
      inputType: 'mixed-license-text',
      results: licenseLabelConflictResultsWithDiffDetails(
        licenseLabelInput,
        conflictingLabelNamedBodyResults,
        licenses,
        options.includeDiffs ?? true,
      ),
      message: 'License label conflicts with the detected license text.',
    }
  }

  const bodyWithoutLabel = hasLicenseLabelDeclaration
    ? bodyWithoutLicenseLabelLines(
        licenseLabelInput,
        licenseLabelAnalysis.licenseAliasWords,
        { skipPrefixedStandaloneLabelValues: true },
      )
    : ''
  const thirdPartyFullBodySplit = bodyWithoutLabel
    ? splitBeforeThirdPartyFullLicenseBody(bodyWithoutLabel, licenses)
    : undefined
  const unlabeledThirdPartyFullBodySplit = !hasLicenseLabelDeclaration
    ? splitBeforeThirdPartyFullLicenseBody(trimmed, licenses)
    : undefined
  const hasRestrictiveSplitFullBody = thirdPartyFullBodySplit
    ? hasRestrictiveThirdPartyFullLicenseBody(
        thirdPartyFullBodySplit.thirdPartyBody,
        licenses,
      ) ||
      hasProjectRestrictivePrefixBeforeContainedSupportedFullLicenseBody(
        thirdPartyFullBodySplit.projectBody,
        licenses,
      ) ||
      hasRestrictiveTailAfterContainedSupportedFullLicenseBody(
        thirdPartyFullBodySplit.projectBody,
        licenses,
      )
    : false
  const hasProjectFullBodyAfterThirdParty = Boolean(
    thirdPartyFullBodySplit?.projectBody &&
    hasContainedSupportedFullLicenseBody(
      thirdPartyFullBodySplit.projectBody,
      licenses,
    ),
  )
  const hasUnlabeledProjectFullBodyAfterThirdParty = Boolean(
    unlabeledThirdPartyFullBodySplit?.projectBody &&
    hasContainedSupportedFullLicenseBody(
      unlabeledThirdPartyFullBodySplit.projectBody,
      licenses,
    ),
  )
  const hasLeadingThirdPartyLabelBody = Boolean(
    bodyWithoutLabel &&
    hasLeadingThirdPartyLicenseLabelBodyContext(bodyWithoutLabel),
  )
  const bodyWithoutLabelContext = projectNegationContextText(bodyWithoutLabel)
  const looseBodyWithoutLabelContext = normalizeHeaderLoose(
    bodyWithoutLabelContext,
  )
  const bodyWithoutLabelSegments = bodyWithoutLabel
    ? looseBodyWithoutLabelContext.match(projectUnlicensedStatePattern) ||
      projectAdditionalLicenseRequirementPattern.test(
        looseBodyWithoutLabelContext,
      ) ||
      projectPermissionPurposeDenialPattern.test(looseBodyWithoutLabelContext)
      ? wrappedRestrictionTailSegments(bodyWithoutLabelContext)
      : licenseRestrictionScopeSegments(
          licenseRestrictionTextSegments(bodyWithoutLabel),
        )
    : []
  const hasThirdPartyContainedBody =
    hasLeadingThirdPartyLabelBody &&
    hasContainedSupportedFullLicenseBody(bodyWithoutLabel, licenses)
  const hasRestrictiveLicenseValueBodyWithoutLabel =
    bodyWithoutLabel &&
    hasBareNoLicenseMarkerBodySegments(bodyWithoutLabelSegments, licenses)
  const hasExplicitProjectRestrictiveBodyWithoutLabel =
    bodyWithoutLabel &&
    bodyWithoutLabelSegments.some((segment) =>
      hasProjectRestrictiveBodySegment(segment),
    )
  const hasStandaloneRestrictiveScopeBodyWithoutLabel =
    bodyWithoutLabel &&
    hasRestrictiveLicenseOnlyBodySegments(bodyWithoutLabelSegments, licenses)
  if (
    hasCurrentLicenseLabel &&
    (hasRestrictiveLicenseValueBodyWithoutLabel ||
      hasProjectRestrictiveSpdxBody(bodyWithoutLabel, licenses, {
        onlyLicenseTerms: true,
      }) ||
      hasStandaloneRestrictiveScopeBodyWithoutLabel ||
      bodyWithoutLabelSegments.some((segment) =>
        hasProjectPermissionPurposeDenial(normalizeHeaderLoose(segment)),
      ))
  ) {
    return {
      inputType: 'mixed-license-text',
      results: [],
      message: 'License label conflicts with restrictive license text.',
    }
  }
  if (
    hasThirdPartyContainedBody &&
    (hasProjectRestrictivePrefixBeforeContainedSupportedFullLicenseBody(
      bodyWithoutLabel,
      licenses,
    ) ||
      hasRestrictiveTailAfterContainedSupportedFullLicenseBody(
        bodyWithoutLabel,
        licenses,
        true,
      ))
  ) {
    return {
      inputType: 'mixed-license-text',
      results: [],
      message: 'License label conflicts with restrictive license text.',
    }
  }
  if (
    bodyWithoutLabel &&
    !hasThirdPartyContainedBody &&
    !hasProjectFullBodyAfterThirdParty &&
    !hasExplicitProjectRestrictiveBodyWithoutLabel &&
    hasScopedAwayLicenseLabelDeclaration(
      licenseLabelInput,
      licenses,
      licenseLabelAnalysis,
    ) &&
    (hasThirdPartyLicenseLabelFullBodyContext(bodyWithoutLabel, licenses) ||
      hasThirdPartyFullLicenseBodyAfterContext(bodyWithoutLabel, licenses)) &&
    hasContainedSupportedFullLicenseBody(bodyWithoutLabel, licenses)
  ) {
    return {
      inputType: 'mixed-license-text',
      results: [],
      message: 'License label applies outside the detected third-party text.',
    }
  }
  if (
    !spdx &&
    !hasCurrentLicenseLabel &&
    !familyConflict &&
    hasExactSupportedFullLicenseBodyRestrictivePrefix()
  ) {
    return {
      inputType: 'mixed-license-text',
      results: [],
      message: 'Detected license text conflicts with restrictive license text.',
    }
  }
  if (
    unlabeledThirdPartyFullBodySplit &&
    !hasUnlabeledProjectFullBodyAfterThirdParty &&
    !hasRestrictiveThirdPartyFullLicenseBody(
      unlabeledThirdPartyFullBodySplit.thirdPartyBody,
      licenses,
    )
  ) {
    return {
      inputType: 'mixed-license-text',
      results: [],
      message: 'Detected license text applies to third-party text.',
    }
  }
  if (
    bodyWithoutLabel &&
    thirdPartyFullBodySplit &&
    hasProjectFullBodyAfterThirdParty &&
    hasScopedAwayLicenseLabelDeclaration(
      licenseLabelInput,
      licenses,
      licenseLabelAnalysis,
    )
  ) {
    const projectBody = thirdPartyFullBodySplit.projectBody
    const projectGnuContext = gnuReviewContextForBody(projectBody, licenses)
    const projectResults = sortResults(
      markGnuAmbiguity(
        licenses.map((entry) =>
          resultFromEntry(
            entry,
            projectBody,
            'mixed-license-text',
            projectGnuContext,
          ),
        ),
        projectGnuContext,
      ),
    )
      .filter((result) => result.confidence !== 'Unknown')
      .slice(0, 5)
    if (projectResults.length > 0) {
      const resultsWithDiffInput = attachDiffInput(projectResults, projectBody)
      return {
        inputType: 'mixed-license-text',
        results: resultsWithDiffDetails(
          projectBody,
          resultsWithDiffInput,
          licenses,
          options.includeDiffs ?? true,
        ),
        message: 'License candidates ranked by shingle F1 score.',
      }
    }
  }
  if (familyConflict && hasCurrentLicenseLabel) {
    return gnuFamilyConflictResponse(
      gnuConflictInput,
      inputType,
      familyConflict,
      licenses,
      options.includeDiffs ?? true,
    )
  }
  const labelResults = hasCurrentLicenseLabel
    ? currentLicenseLabelResults(
        licenseLabelInput,
        licenses,
        licenseById,
        gnuContext,
        licenseLabelAnalysis,
      )
    : []
  if (
    bodyWithoutLabel &&
    thirdPartyFullBodySplit &&
    !hasRestrictiveSplitFullBody &&
    labelResults.length > 0
  ) {
    return {
      inputType: 'license-header',
      results: labelResults,
      message: 'License candidates ranked by explicit header wording.',
    }
  }
  if (
    bodyWithoutLabel &&
    hasThirdPartyContainedBody &&
    hasCurrentLicenseLabel
  ) {
    if (labelResults.length > 0) {
      return {
        inputType: 'license-header',
        results: labelResults,
        message: 'License candidates ranked by explicit header wording.',
      }
    }
    return {
      inputType: 'mixed-license-text',
      results: [],
      message: 'License label conflicts with restrictive license text.',
    }
  }
  const labelResultIds = new Set(labelResults.map((result) => result.licenseId))
  const labelResultEntries = labelResults
    .map((result) => licenseById.get(result.licenseId))
    .filter((entry): entry is LicenseEntry => Boolean(entry))
  const labelResultTexts = new Set(
    labelResultEntries.map((entry) => entry.text),
  )
  const isCompetingBodyLicense = (licenseId: string): boolean => {
    if (labelResultIds.has(licenseId)) return false
    const entry = licenseById.get(licenseId)
    return !entry || !labelResultTexts.has(entry.text)
  }
  const labelComparison =
    bodyWithoutLabel && comparisonFragment(bodyWithoutLabel, masked, comparison)
  const labelBodyInputType =
    labelResults.length > 0 && bodyWithoutLabel
      ? classifyInput(labelComparison, knownIds)
      : 'unknown'
  const unambiguousLabel =
    labelResults.length === 1 && !labelResults[0].flags.needsManualReview
      ? labelResults[0]
      : undefined
  const declaredGnuLabel = unambiguousLabel
    ? parseGnuLicenseId(unambiguousLabel.licenseId)
    : undefined
  const labelBodyGnuContext: GnuReviewContext | undefined =
    declaredGnuLabel && unambiguousLabel && licenseLabelAnalysis.labelMatch
      ? {
          ...gnuContext,
          notice: {
            ...declaredGnuLabel,
            wording: licenseLabelAnalysis.labelMatch.words.join(' '),
          },
          inputOrLater: unambiguousLabel.licenseId.endsWith('-or-later'),
        }
      : undefined
  const matchingLabelBodyAnalysis =
    labelResults.length > 0 && bodyWithoutLabel
      ? analyzeSupportedSpdxBody(
          labelComparison,
          labelBodyInputType === 'full-license-text'
            ? licenses
            : labelResultEntries,
          licenseById,
          knownIds,
          undefined,
          false,
          true,
          labelBodyGnuContext,
        )
      : { results: [], scoredResults: [] }
  const matchingLabelBodyResults = matchingLabelBodyAnalysis.results
  const credibleMatchingLabelBodyResults = matchingLabelBodyResults.filter(
    (result) =>
      result.inputType !== 'license-header' &&
      result.inputType !== 'unknown' &&
      labelResultIds.has(result.licenseId),
  )
  const normalizedLabelBody =
    credibleMatchingLabelBodyResults.length > 0
      ? normalizeStrict(labelComparison)
      : ''
  const normalizedCorpus = normalizedLicenseTexts(licenses)
  const hasExactMatchingLabelBody = labelResultEntries.some(
    (entry) =>
      normalizedCorpus[licenses.indexOf(entry)] === normalizedLabelBody,
  )
  const hasCompetingContainedBody =
    credibleMatchingLabelBodyResults.length > 0 &&
    !hasExactMatchingLabelBody &&
    licenses.some((entry, index) => {
      const normalizedCandidate = normalizedCorpus[index]
      return Boolean(
        normalizedCandidate &&
        isCompetingBodyLicense(entry.licenseId) &&
        normalizedLabelBody.includes(normalizedCandidate),
      )
    })
  const strongForeignBodyEntries =
    credibleMatchingLabelBodyResults.length === 0 &&
    labelBodyInputType === 'full-license-text'
      ? matchingLabelBodyAnalysis.scoredResults
          .filter(
            (result) =>
              !labelResultIds.has(result.licenseId) &&
              result.confidence !== 'Unknown' &&
              ((result.score.recall >= 0.98 && result.score.precision > 0) ||
                result.score.f1 >= 0.9 ||
                (result.score.precision >= 0.82 &&
                  result.score.recall >= 0.82)),
          )
          .slice(0, 5)
          .map((result) => licenseById.get(result.licenseId))
          .filter((entry): entry is LicenseEntry => Boolean(entry))
      : []
  if (
    credibleMatchingLabelBodyResults.length > 0 &&
    !hasCompetingContainedBody
  ) {
    if (
      hasSupportedBodyTextWithRestrictiveTail(
        bodyWithoutLabel,
        licenses,
        gnuContext.projectEvidence,
      ) ||
      hasSupportedNormalizedBodyWithRestrictiveTail(
        bodyWithoutLabel,
        licenses,
        gnuContext.projectEvidence,
      )
    ) {
      return {
        inputType: 'mixed-license-text',
        results: [],
        message:
          'Detected license text conflicts with restrictive license text.',
      }
    }
    const resultsWithDiffInput = attachDiffInput(
      credibleMatchingLabelBodyResults,
      labelComparison,
    )
    return {
      inputType: credibleMatchingLabelBodyResults[0].inputType,
      results: resultsWithDiffDetails(
        labelComparison,
        resultsWithDiffInput,
        licenses,
        options.includeDiffs ?? true,
      ),
      message: 'License candidates ranked by shingle F1 score.',
    }
  }
  if (strongForeignBodyEntries.length > 0) {
    const bodyGnuContext = gnuReviewContextForBody(labelComparison, licenses)
    const strongForeignBodyResults = sortResults(
      markGnuAmbiguity(
        strongForeignBodyEntries.map((entry) =>
          resultFromEntry(
            entry,
            labelComparison,
            'mixed-license-text',
            bodyGnuContext,
          ),
        ),
        bodyGnuContext,
      ),
    ).filter((result) => result.confidence !== 'Unknown')
    return {
      inputType: 'mixed-license-text',
      results: licenseLabelConflictResultsWithDiffDetails(
        licenseLabelInput,
        strongForeignBodyResults,
        licenses,
        options.includeDiffs ?? true,
      ),
      message: 'License label conflicts with the detected license text.',
    }
  }
  if (labelResults.length > 0) {
    return {
      inputType: 'license-header',
      results: labelResults,
      message: 'License candidates ranked by explicit header wording.',
    }
  }

  const namedHeaderInputType =
    bodyWithoutLabel &&
    (hasThirdPartyContainedBody ||
      hasThirdPartyLicenseLabelFullBodyContext(bodyWithoutLabel, licenses))
      ? 'license-header'
      : inputType
  const namedHeaderInputs = hasMalformedSpdxLine
    ? hasMultipleMalformedSpdxDeclarationReferences ||
      hasThirdPartyMalformedSpdxBodyLicenseContext
      ? []
      : malformedSpdxNamedHeaderInputs(trimmed, knownIds, headerAliases)
    : [{ text: trimmed, allowHeaderFallback: false }]
  let namedResults: MatchResult[] = []
  for (const namedHeaderInput of namedHeaderInputs) {
    namedResults = namedHeaderResults(
      namedHeaderInput.text,
      licenses,
      licenseById,
      namedHeaderInputType,
      gnuContext,
      { allowExactBareTitle: true },
    )
    if (
      namedResults.length === 0 &&
      hasMalformedSpdxLine &&
      namedHeaderInput.allowHeaderFallback
    ) {
      namedResults = namedHeaderResults(
        namedHeaderInput.text,
        licenses,
        licenseById,
        'license-header',
        gnuContext,
        { allowExactBareTitle: true },
      )
    }
    if (namedResults.length > 0) break
  }
  if (
    namedResults.length === 0 &&
    inputType === 'license-header' &&
    !hasMalformedSpdxLine
  ) {
    const headerInput = geographicLicenseTermHeaderInput(trimmed)
    if (headerInput !== trimmed)
      namedResults = namedHeaderResults(
        headerInput,
        licenses,
        licenseById,
        inputType,
        gnuContext,
        { allowExactBareTitle: true },
      )
  }
  let normalizedHeaderInput: string | undefined
  if (
    namedResults.length === 0 &&
    inputType === 'license-header' &&
    !hasMalformedSpdxLine
  ) {
    normalizedHeaderInput = normalizeStrict(trimmed)
    if (
      normalizedHeaderInput !== trimmed &&
      classifyInput(normalizedHeaderInput, knownIds) === 'license-header'
    ) {
      namedResults = namedHeaderResults(
        normalizedHeaderInput,
        licenses,
        licenseById,
        'license-header',
        gnuContext,
        { allowExactBareTitle: true },
      )
    }
  }
  if (
    (namedResults.length === 0 || shortTitleParenthesis.test(trimmed)) &&
    (inputType === 'unknown' || inputType === 'license-header') &&
    !hasMalformedSpdxLine
  ) {
    const shortTitleResults = standaloneShortTitleResults(
      trimmed,
      licenses,
      licenseById,
      knownIds,
      gnuContext,
    )
    if (shortTitleResults !== undefined) namedResults = shortTitleResults
    else if (!namedResults.length)
      namedResults = consistentNormalizedHeaderLineResults(
        normalizedHeaderInput ?? normalizeStrict(trimmed),
        licenses,
        licenseById,
        knownIds,
        gnuContext,
      )
  }
  namedResults = withoutProjectNegatedNamedResults(
    trimmed,
    namedResults,
    licenses,
  )
  const conflictingFullBodyHeaderResults =
    conflictingNamedHeadersAroundExactFullLicenseBody(
      trimmed,
      licenses,
      licenseById,
      knownIds,
    )
  if (namedResults.length > 0) {
    if (
      hasProjectRestrictiveSpdxBody(trimmed, licenses, {
        onlyLicenseTerms: true,
      })
    ) {
      return {
        inputType: 'mixed-license-text',
        results: [],
        message:
          'Detected license text conflicts with restrictive license text.',
      }
    }
    if (conflictingFullBodyHeaderResults.length > 0) {
      return {
        inputType: 'mixed-license-text',
        results: conflictingFullBodyHeaderResults,
        message: 'Detected license text conflicts with another license header.',
      }
    }
    return {
      inputType: 'license-header',
      results: namedResults,
      message: 'License candidates ranked by explicit header wording.',
    }
  }

  if (conflictingFullBodyHeaderResults.length > 0) {
    return {
      inputType: 'mixed-license-text',
      results: conflictingFullBodyHeaderResults,
      message: 'Detected license text conflicts with another license header.',
    }
  }

  if (gnuContext.familyConflict) {
    return gnuFamilyConflictResponse(
      gnuConflictInput,
      inputType,
      gnuContext.familyConflict,
      licenses,
      options.includeDiffs ?? true,
    )
  }

  // Link syntax is transparent to a header, but it is part of the supplied
  // license body. Score and diff that source, not the header projection.
  if (comparison !== undefined && trimmed === masked) {
    trimmed = comparison
    normalizedHeaderInput = undefined
  }
  const normalizedText = normalizedHeaderInput ?? normalizeStrict(trimmed)
  const standaloneLgpl = standaloneLgpl3BodyResults(
    trimmed,
    normalizedText,
    licenses,
    gnuContext,
  )
  if (standaloneLgpl.length > 0) {
    return {
      inputType: 'full-license-text',
      results: resultsWithDiffDetails(
        trimmed,
        standaloneLgpl,
        licenses,
        options.includeDiffs ?? true,
      ),
      message:
        'Standalone LGPL-3.0 terms detected; confirm the only/or-later grant.',
    }
  }

  // An excluded body does not make approximate alternatives to the remaining
  // exact document independent project grants. Keep all identical variants.
  const remainingExact =
    trimmed !== masked
      ? licenses.filter((entry) => entry.text.trim() === trimmed)
      : []
  const ranked = sortResults(
    markGnuAmbiguity(
      (remainingExact.length ? remainingExact : licenses).map((entry) =>
        resultFromEntry(entry, trimmed, inputType, gnuContext),
      ),
      gnuContext,
    ),
  )
  const exactFullText = ranked.some(
    (result) =>
      result.score.f1 >= 0.98 &&
      result.score.precision >= 0.98 &&
      result.score.recall >= 0.98,
  )
  // F1 sorting can put a broader but lower-precision license first.
  const hasHighScoringUnknownCandidate =
    inputType === 'unknown' &&
    ranked.some(
      (result) => result.score.precision >= 0.82 && result.score.f1 >= 0.55,
    )
  const hasContainedFullLicense = ranked.some(
    (result) => result.score.recall >= 0.98 && result.score.precision > 0,
  )
  const hasOpeningHighPrecisionFullCandidate =
    inputType === 'full-license-text' &&
    !hasContainedFullLicense &&
    (hasOpeningLicenseTitle(trimmed) || hasFullLicenseTermsMarker(trimmed)) &&
    ranked.some(
      (result) =>
        result.score.precision >= 0.9 &&
        result.score.recall >= 0.9 &&
        result.score.f1 >= 0.9,
    )
  const hasHighScoringImperfectFullCandidate =
    inputType === 'full-license-text' &&
    !exactFullText &&
    !hasContainedFullLicense &&
    !hasOpeningLicenseTitle(trimmed) &&
    !hasFullLicenseTermsMarker(trimmed) &&
    ranked.some(
      (result) => result.score.precision >= 0.82 && result.score.f1 >= 0.55,
    )
  const effectiveInputType =
    exactFullText ||
    hasOpeningHighPrecisionFullCandidate ||
    hasCompleteUntitledMitTerms(trimmed, licenseById.get('MIT'), licenses)
      ? 'full-license-text'
      : hasHighScoringUnknownCandidate ||
          hasHighScoringImperfectFullCandidate ||
          hasContainedFullLicense
        ? 'mixed-license-text'
        : inputType
  const effectiveRanked =
    effectiveInputType === inputType
      ? ranked
      : sortResults(
          markGnuAmbiguity(
            licenses.map((entry) =>
              resultFromEntry(entry, trimmed, effectiveInputType, gnuContext),
            ),
            gnuContext,
          ),
        )
  const hasIscTerms =
    effectiveRanked[0]?.licenseId === '0BSD' &&
    effectiveRanked.some(
      (result) => result.licenseId === 'ISC' && result.confidence !== 'Unknown',
    ) &&
    hasIscNoticeCondition(normalizedText)
  const filtered = effectiveRanked.filter(
    (result, index) =>
      !(hasIscTerms && result.licenseId === '0BSD') &&
      ((effectiveInputType === 'mixed-license-text' && index === 0) ||
        result.confidence !== 'Unknown'),
  )
  const detectedGnuIdentity = gnuFamilyAnalysis?.documentIdentity
  const rankableGnuIdentity =
    detectedGnuIdentity &&
    filtered.some(
      (result) =>
        result.confidence !== 'Unknown' &&
        result.licenseId.startsWith(
          detectedGnuIdentity.declaredFamily + '-3.0-',
        ),
    )
      ? detectedGnuIdentity
      : undefined
  const useful = prioritizeDeclaredGnuFamily(
    filtered,
    rankableGnuIdentity,
  ).slice(0, 5)
  const actionableGnuIdentity =
    rankableGnuIdentity &&
    useful.some(
      (result) =>
        result.confidence !== 'Unknown' &&
        result.licenseId.startsWith(
          rankableGnuIdentity.declaredFamily + '-3.0-',
        ),
    )
      ? rankableGnuIdentity
      : undefined
  const hasHighRecallNoncanonicalFullLicense =
    !normalizedCorpus.includes(normalizedText) &&
    useful.some(
      (result) => result.score.recall >= 0.95 && result.score.f1 >= 0.9,
    )
  const hasHighRecallFullLicenseRestrictiveContext =
    hasHighRecallNoncanonicalFullLicense &&
    ((!hasCurrentLicenseLabel &&
      hasProjectRestrictivePrefixBeforeContainedSupportedFullLicenseBody(
        trimmed,
        licenses,
        undefined,
        false,
        gnuContext.projectEvidence,
      )) ||
      hasRestrictiveTailAfterContainedSupportedFullLicenseBody(
        trimmed,
        licenses,
        false,
        undefined,
        gnuContext.projectEvidence,
      ))
  if (
    !hasCurrentLicenseLabel &&
    (exactFullText ||
      hasContainedFullLicense ||
      effectiveInputType === 'full-license-text' ||
      effectiveInputType === 'mixed-license-text') &&
    hasScopedAwayPrefixBeforeContainedSupportedFullLicenseBody(
      trimmed,
      licenses,
    )
  ) {
    return {
      inputType: effectiveInputType,
      results: [],
      message:
        'Unknown: the input is not a reliable match for a standard open-source license.',
    }
  }
  if (
    ((exactFullText ||
      hasContainedFullLicense ||
      effectiveInputType === 'full-license-text' ||
      effectiveInputType === 'mixed-license-text') &&
      ((!hasCurrentLicenseLabel &&
        hasExactSupportedFullLicenseBodyRestrictivePrefix()) ||
        hasSupportedBodyTextWithRestrictiveTail(
          trimmed,
          licenses,
          gnuContext.projectEvidence,
        ) ||
        hasSupportedBodyTextWithSpdxLikeTail(trimmed, licenses, knownIds) ||
        hasHighRecallFullLicenseRestrictiveContext)) ||
    hasSupportedNormalizedBodyWithRestrictiveTail(
      trimmed,
      licenses,
      gnuContext.projectEvidence,
    )
  ) {
    return {
      inputType: 'mixed-license-text',
      results: [],
      message: 'Detected license text conflicts with restrictive license text.',
    }
  }
  if (useful.length === 0 || effectiveInputType === 'unknown') {
    return {
      inputType: effectiveInputType,
      results: [],
      message:
        'Unknown: the input is not a reliable match for a standard open-source license.',
    }
  }

  const withDiffs = resultsWithDiffDetails(
    trimmed,
    useful,
    licenses,
    options.includeDiffs ?? true,
  )

  return {
    inputType: effectiveInputType,
    ...(actionableGnuIdentity ? { gnuIdentity: actionableGnuIdentity } : {}),
    results: withDiffs,
    message:
      actionableGnuIdentity?.declaredTermsAreCanonical &&
      actionableGnuIdentity.declaredFamily !==
        actionableGnuIdentity.closestFamily
        ? 'License candidates ranked by declared GNU identity and shingle F1 score.'
        : 'License candidates ranked by shingle F1 score.',
  }
}

export function rankLicenses(
  input: string,
  licenses: LicenseEntry[],
  options: RankOptions = {},
): MatchResponse {
  try {
    return withNormalizationCache(() =>
      rankLicensesInternal(input, licenses, options),
    )
  } catch (error) {
    if (!(error instanceof ClauseAnalysisLimitError)) throw error
    resetInputShingleCache()
    return {
      inputType: 'unknown',
      results: [],
      message:
        'Unknown: license clause analysis exceeded its complexity limit. Manual review is required.',
    }
  } finally {
    restrictiveNamedHeaderContextCache.delete(licenses)
  }
}
