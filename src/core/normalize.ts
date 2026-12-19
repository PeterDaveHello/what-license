import { namedHeaderAliases } from '../data/license-header-aliases'
import { spdxExceptionIds } from '../data/spdx-exceptions.generated'
import { spdxLicenseIds } from '../data/spdx-license-ids.generated'
import {
  hasLicenseHeaderSourceWord,
  hasRestrictiveSourceWord,
  maskJavaScriptLiterals,
} from './source-literals'
import { maskDocumentCode, type HtmlCommentEndAt } from './source-containers'
import { maxInputSize } from './constants'

type AnalysisKey =
  | 'mask'
  | 'maskSeparate'
  | 'maskLines'
  | 'maskSeparateLines'
  | 'strip'
  | 'strict'
  | 'loose'

type AnalysisEntries = Map<string, Partial<Record<AnalysisKey, string>>>

interface NormalizationCache {
  documents: AnalysisEntries
  fragments: AnalysisEntries
  fragmentCharacters: number
}

let activeCache: NormalizationCache | undefined

// Ranking is synchronous. Nested public calls get a separate lifetime too.
export function withNormalizationCache<T>(run: () => T): T {
  const previous = activeCache
  activeCache = {
    documents: new Map(),
    fragments: new Map(),
    fragmentCharacters: 0,
  }
  try {
    return run()
  } finally {
    activeCache = previous
  }
}

function analysisEntry(text: string) {
  if (!activeCache || text.length > maxInputSize) return undefined
  // Keep repeated lines and aliases without evicting whole-document masks.
  const fragment = text.length < 4096
  const entries = fragment ? activeCache.fragments : activeCache.documents
  let entry = entries.get(text)
  if (!entry) {
    if (fragment) {
      while (
        entries.size >= 16_384 ||
        activeCache.fragmentCharacters + text.length > maxInputSize
      ) {
        const oldest = entries.keys().next().value!
        entries.delete(oldest)
        activeCache.fragmentCharacters -= oldest.length
      }
      activeCache.fragmentCharacters += text.length
    } else if (entries.size === 8) entries.delete(entries.keys().next().value!)
    entry = {}
    entries.set(text, entry)
  }
  return entry
}

export const modalRestrictionActionWords: ReadonlySet<string> = new Set([
  'copy',
  'distribute',
  'modify',
  'reproduce',
  'redistribute',
  'sell',
  'sublicense',
])
export const modalPassiveRestrictionActionWords: ReadonlySet<string> = new Set([
  'copied',
  'distributed',
  'modified',
  'reproduced',
  'redistributed',
  'sold',
  'sublicensed',
])
export const projectOwnedLicenseLabelSubjectPattern =
  '(?:(?:this|the|our) (?:project|codebase|software|package|repository|repo|library|program|application|tool|app|cli|product|code|source|work)|(?:these|those) files|our (?:project|code|source|software|library|package|repository|repo|files|program|application|product|work)|(?:(?:this|the|our) )?(?:main |primary )?project licen[cs]e|(?:main|primary) (?:project )?(?:source code|source|code|software|package|library|program|application|repository|repo|files|tool|app|cli|product)|command line interface|browser build)'
export const modalRightsObjectPattern = `(?:${projectOwnedLicenseLabelSubjectPattern}|(?:(?:this|the|our|your|that|their|such) )?(?:software|source code|code|program|project|work))`
export const modalRightsAdverbExpression = '(?:commercially|publicly)'
export const modalPermissionDenialExpression =
  'you are (?:forbidden|not (?:allowed|permitted)) to'
export const modalRightsActionExpression = `(?:use|${[...modalRestrictionActionWords].join('|')}|reverse engineer)`
export const modalRightsComplementExpression =
  '(?:to|in|on|by|from|with|as|at)(?: (?!and\\b|or\\b|but\\b|however\\b|yet\\b|if\\b|unless\\b|whether\\b|suppose\\b|assuming\\b|may\\b|can\\b|must\\b|shall\\b|do\\b|cannot\\b|you\\b|is\\b|are\\b|was\\b|were\\b|not\\b|never\\b|only\\b|for\\b)[a-z0-9]+){1,8}'
export const permittedUsePurposePattern =
  '(?:commercial|noncommercial|non commercial|internal|private|evaluation|academic|educational|nonprofit|non profit|personal|research|test|testing|trial|demo)'
export const permittedUsePlaceSuffixPattern = '( within(?: [a-z0-9]+){1,8})?'
export const projectPurposeDeclarationSubjectPattern =
  '(?:(?:this|the|our) (?:project|codebase|software|package|repository|repo|library|program|application|component|product|service|code|source|work|file|source file)|(?:these|those) files|(?:main|primary) (?:project )?(?:source|code|software|package|library|program|application|repository|repo|files|file|source file))'
export const licensedPurposeDeclarationExpression = `\\b${projectPurposeDeclarationSubjectPattern} (?:is|are|was|were|has been|have been) licensed (?:(only )for ${permittedUsePurposePattern} (?:use|usage|distribution|redistribution)(?: only)?|for ${permittedUsePurposePattern} (?:use|usage|distribution|redistribution) only)\\b`
const modalPurposeSubjectPattern = `(?:${projectOwnedLicenseLabelSubjectPattern}|(?:this|the|our) source code)`
export const modalPurposeTailExpression = `(?:not only |only )?for (?:${permittedUsePurposePattern} (?:use|usage|purposes?|distribution|redistribution)(?: only)?${permittedUsePlaceSuffixPattern}|[1-9][0-9]* days?(?: only)?)`
export const modalPurposeExpressions = {
  active: `\\byou (?:may|can|must|shall) (?:not only |only )?(?:use|${[...modalRestrictionActionWords].join('|')}|reverse engineer) ${modalPurposeSubjectPattern} ${modalPurposeTailExpression}`,
  passive: `\\b${modalPurposeSubjectPattern} (?:may|can|must|shall) (?:not only |only )?be (?:used|${[...modalPassiveRestrictionActionWords].join('|')}|reverse engineered) ${modalPurposeTailExpression}`,
} as const

function rawModalRightsExpression(expression: string): string {
  // Ranking sees normalized words; comment evidence retains raw spacing.
  return expression
    .replaceAll('reverse engineer', 'reverse[-\\s]+engineer')
    .replaceAll('non commercial', 'non[-\\s]+commercial')
    .replaceAll('non profit', 'non[-\\s]+profit')
    .replaceAll(' ', '\\s+')
}

function modalPurposeCommentPattern(expression: string): RegExp {
  const raw = rawModalRightsExpression(expression)
  return new RegExp(
    `${raw}(?=\\s*(?:$|[.!?,;:()\\uFE10\\uFE50\\uFF0C]|(?:and|or|but|however|yet)\\b))`,
    'gi',
  )
}

const modalPurposeCommentPatterns = [
  modalPurposeCommentPattern(modalPurposeExpressions.active),
  modalPurposeCommentPattern(modalPurposeExpressions.passive),
]
const licensedPurposeCommentPattern = new RegExp(
  rawModalRightsExpression(licensedPurposeDeclarationExpression).replaceAll(
    'licensed',
    'licen[cs]ed',
  ),
  'i',
)

const shebangPattern = /^#!.*$/m
const blockCommentOpenLinePattern = /^[ \t]*\/\*+!?[ \t]?(.*)$/
const standaloneBlockCommentCloseLinePattern = /^[ \t]*\*+\/[ \t]*$/
export const lineCommentShellPattern = /^\s*(?:\*|\/\/|#|--|;)+\s?/
// Mid-line */ alone does not trigger stripping without a matching /* opener.
const commentShellCandidatePattern =
  /\/\*|(?:^|[\r\n])[^\S\r\n]*(?:\*|\/\/|#|--|;)+\s?/
const shortLicenseMarkerPattern =
  /^(?:0bsd|afl(?:[- ]?3(?:\.0)?)?|agpl(?:[- ]?[13](?:\.0)?(?:\+|[- ](?:only|or[- ]later))?)?|apache(?:[- ]?(?:2(?:\.0)?|license))?|artistic(?:[- ]?2(?:\.0)?)?|blue[- ]?oak(?:[- ]?1(?:\.0){2})?|bsd(?:[- ]?[23][ -]?clause)?|bsl(?:[- ]?1(?:\.0)?)?|cddl(?:[- ]?1(?:\.[01])?)?|cc0(?:[- ]?1(?:\.0)?)?|epl(?:[- ]?[12](?:\.0)?)?|eupl(?:[- ]?1(?:\.2)?)?|gpl(?:[- ]?[23](?:\.0)?(?:\+|[- ](?:only|or[- ]later))?)?|isc|lgpl(?:[- ]?[23](?:\.[01])?(?:\+|[- ](?:only|or[- ]later))?)?|mit(?:[- ]?0)?|mpl(?:[- ]?v?[12](?:\.[01])?)?|ms[- ]?pl|ncsa|postgresql|wtfpl|zlib|unlicense)$/
const lowercaseSpdxLicenseIds = new Set(
  spdxLicenseIds.map((id) => id.toLowerCase()),
)
const lowercaseSpdxExceptionIds = new Set(
  spdxExceptionIds.map((id) => id.toLowerCase()),
)
const maximumCompactLicenseMarkerLength = Math.max(
  0,
  ...spdxLicenseIds.map((id) => id.length),
  ...spdxExceptionIds.map((id) => id.length),
)
const namedLicenseTitlesByFirstWord = new Map<string, string[]>()
let maximumNamedLicenseTitleLength = 0
for (const { aliases } of namedHeaderAliases) {
  for (const alias of aliases) {
    const match = /^(.*?\blicen[cs]e)\b/.exec(alias)
    if (!match) continue
    const title = match[1]
    const firstWord = title.split(' ', 1)[0]
    const titles = namedLicenseTitlesByFirstWord.get(firstWord) || []
    if (!titles.includes(title)) titles.push(title)
    namedLicenseTitlesByFirstWord.set(firstWord, titles)
    maximumNamedLicenseTitleLength = Math.max(
      maximumNamedLicenseTitleLength,
      title.length,
    )
  }
}
export const copyrightYearTailPatternSource = String.raw`(?:[ \t]*(?:[-‐‑‒–—,][ \t]*)+\d{4}|[ \t]+(?:and|or)[ \t]+\d{4}|[ \t]+\d{4})*`
const copyrightYearPattern = new RegExp(
  String.raw`(?:copyright\s*)?(?:\(c\)|©)\s*\d{4}${copyrightYearTailPatternSource}|copyright\s*\d{4}${copyrightYearTailPatternSource}`,
  'gi',
)
const stronglyLicenseRelevantBlockCommentTrailingPattern =
  /@licen[cs]e\b|\blicen[cs]e-identifier\s*:|\b(?:all rights reserved|software\s+is\s+provided|spdx-license-identifier)\b|(?:\(c\)|©)\s*\d{4}/i
const restrictiveLicenseStatementPattern =
  /\b(?:closed[- ]source|confidential|internal use only|proprietary|no\s+commercial\s+us(?:e|age)|non[- ]?commercial\s+us(?:e|age)\s+only|commercial\s+us(?:e|age)\s+(?:is\s+)?(?:prohibited|forbidden|not\s+(?:allowed|permitted)))\b/gi
const passivePermissionCommentPattern =
  /\b(?:use|usage|distribution|modification)\b(?:(?:\s+|-)[a-z0-9]+){0,12}?\s+(?:prohibited|forbidden|permitted|allowed)\b/i
const permissionCommentRightsObjectExpression = `${modalRightsObjectPattern.replaceAll(' ', '\\s+')}(?![\\w-])`
const permissionCommentModalExpression = String.raw`(?:(?:may|must|shall|can)(?:\s+(?:not|only)){0,2}|(?:cannot|can['\u2019]t)(?:\s+not)?)`
// Preserve complete evidence, including conditions and negation, for ranking.
// Explicit software targets keep ordinary implementation instructions discardable.
const activeRightsCommentPattern = new RegExp(
  String.raw`(?:^|[^\w-])(?:${permissionCommentModalExpression}|do\s+not|never|(${rawModalRightsExpression(modalPermissionDenialExpression)}))\s+${rawModalRightsExpression(modalRightsActionExpression)}\s+${permissionCommentRightsObjectExpression}(?:\s+${modalRightsAdverbExpression})?(?=\s*(?:$|[.!?,;:()]|(?:only|for|within|without|unless|if|under|except|and|or|but|however|yet|is|was|to|in|on|by|from|with|as|at)\b))`,
  'gi',
)
const passiveRightsCommentPattern = new RegExp(
  String.raw`(?:^|[^\w-])${permissionCommentRightsObjectExpression}\s+${permissionCommentModalExpression}\s+be\s+(?:used|${[...modalPassiveRestrictionActionWords].join('|')}|reverse[-\s]+engineered)(?![\w-])`,
  'gi',
)
const positiveRightsCommentExpression = String.raw`(?:(?:you\s+)?(?:may|can)\s+(?:use|${[...modalRestrictionActionWords].join('|')}|reverse[-\s]+engineer)\s+${permissionCommentRightsObjectExpression}|${permissionCommentRightsObjectExpression}\s+(?:may|can)\s+be\s+(?:used|${[...modalPassiveRestrictionActionWords].join('|')}|reverse[-\s]+engineered)(?![\w-]))`
const positiveRightsCommentClausePattern = new RegExp(
  String.raw`^${positiveRightsCommentExpression}(?:\s+${modalRightsAdverbExpression})?(?:\s+${rawModalRightsExpression(modalRightsComplementExpression)})?(?:\s+${rawModalRightsExpression(modalPurposeTailExpression)})?$`,
  'i',
)
const deniedPositiveRightsCommentPrefixPattern =
  /\b(?:it\s+(?:is\s+(?:(?:not|never)\s+true|false|incorrect)|isn['\u2019]t\s+true)\s+that|((?:the|a|an|this|that)\s+(?:claim|statement|assertion)\s+that))\s+/i
const permissionCommentPurposeExpression =
  '(?:commercial|non(?:[-\\s]+)?commercial|internal|private|evaluation|academic|educational|non(?:[-\\s]+)?profit|personal|research|test|testing|trial|demo)'
const permissionCommentUseExpression =
  '(?:use|usage|distribution|redistribution)(?:-[a-z0-9]+)*'
const permissionCommentForPrefixExpression = '(?:for\\s+(?:\\(\\s*)?)?'
const permissionCommentLimitExpression = `${permissionCommentPurposeExpression}\\s+${permissionCommentUseExpression}\\b\\s*(?:,\\s*)?only\\b`
// A leading "only" needs a phrase boundary; a trailing "only" completes the limit.
const standalonePermissionCommentLimitPattern = new RegExp(
  `^\\s*(?:${permissionCommentForPrefixExpression}${permissionCommentLimitExpression}|only\\s+${permissionCommentForPrefixExpression}${permissionCommentPurposeExpression}\\s+${permissionCommentUseExpression}\\b(?!-\\w)(?=\\s*(?:[^\\w\\s]|$)))`,
  'i',
)
const permissionCommentPrefixQualifierPattern = new RegExp(
  `\\b(?:no|not|never|neither|nor|only(?:\\s+for)?)(?:\\s+${permissionCommentPurposeExpression})?\\s*$`,
  'i',
)
const permissionCommentSuffixQualifierPattern = new RegExp(
  `^\\s*(?:,\\s*)?(?:\\(\\s*)?(?:only\\b|${permissionCommentForPrefixExpression}${permissionCommentLimitExpression})`,
  'i',
)
const permissionCommentRightsSuffixQualifierPattern = new RegExp(
  `^\\s*(?:,\\s*)?(?:\\(\\s*)?(?:only\\b|${permissionCommentForPrefixExpression}(?:${permissionCommentLimitExpression}|${permissionCommentPurposeExpression}\\s+purposes?\\b\\s*(?:,\\s*)?only\\b))`,
  'i',
)
const permissionCommentContinuationPattern =
  /^\s*(?:,\s*)?(?:and|but|however|yet)\b\s*(?:,\s*)?(?:\(\s*)?/i
const parenthesizedOnlyPurposePattern = new RegExp(
  `\\bonly\\s+(?:for\\s+)?(\\(\\s*)?${permissionCommentPurposeExpression}\\s+${permissionCommentUseExpression}\\b(?!-\\w)`,
  'i',
)
const plainPermissionCommentStatementPattern = new RegExp(
  `^(?:${permissionCommentPurposeExpression}\\s+)?(?:use|usage|distribution|modification)\\s+(?:(?:is|are|was|were)|(?:has|have|had)\\s+been)\\s+(?:permitted|allowed)$`,
  'i',
)
const permissionCommentNeutralAsidePattern = new RegExp(
  `^including\\s+${permissionCommentPurposeExpression}(?:\\s+${permissionCommentUseExpression})?\\s*\\.?$`,
  'i',
)
const permissionCommentOpaqueContextPattern =
  /(?:^|[^\w-])(?:no|not|never|neither|nor|must|shall|cannot|[a-z]+n['\u2019]t|prohibited|forbidden|requires?|needs?)(?![\w-])/i
// A closed subject cannot absorb unknown predicates or subordinate clauses.
const permissionCommentSubjectExpression = String.raw`(?:\s+(?:(?:this|these|the)\s+)?(?:(?:read-only|no-op)\s+)?(?:messages?|events?|counters?|calls?|callbacks?|software))?`
const permissionCommentImplementationContinuationPattern = new RegExp(
  String.raw`^\s*(?:(?:is|are|was|were)\b${permissionCommentSubjectExpression}|(?:has|have|had)\b${permissionCommentSubjectExpression}\s+been)(?:\s+regularly)?\s+(?:logged|recorded|counted|updated)(?![\w-])(?:\s+in\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)(?:\s+\d{4})?)?\s*$`,
  'i',
)
const trailingLineCommentShellPattern = /^(?:\/\/+\s?|#(?:\s+|$)|--+(?:\s+|$))/
const codeDeclarationAfterBlockCommentPattern =
  /^(?:(?:export(?:\s+default)?|declare)\s+)?(?:(?:public|private|protected|static|abstract|readonly)\s+)*(?:async\s+)?(?:(?:class\s+[$A-Z_a-z][\w$]*(?:\s+(?:extends|implements)\b[^;]*)?\s*\{|(?:enum|interface|namespace)\s+[$A-Z_a-z][\w$]*(?:\s+extends\b[^;]*)?\s*\{|function\s+[$A-Z_a-z][\w$]*\s*\(|type\s+[$A-Z_a-z][\w$]*\s*=)|(?:const|let|var)\s+(?:[$A-Z_a-z][\w$]*(?:\s*:[^;=]+)?\s*(?:=|[,;])|[[{]))/
const bracedDeclarationAfterBlockCommentPattern =
  /^(?:(?:export(?:\s+default)?|declare)\s+)?(?:(?:public|private|protected|static|abstract|readonly)\s+)*(?:async\s+)?(?:class|enum|function|interface|namespace)\b/
const cFamilyPointerDeclarationAfterBlockCommentPattern =
  /^(?:(?:const|constexpr|extern|static|volatile)\s+)*[$A-Z_a-z][\w$]*(?:::[A-Z_a-z][\w$]*)*(?:\s+(?:const|volatile))*\s*[*&]+\s*[$A-Z_a-z][\w$]*\s*(?:=|,|;|\(|\[)/
const codeAssignmentAfterBlockCommentPattern =
  /^[$A-Z_a-z][\w$]*(?:(?:\.|\?\.|::)[$A-Z_a-z][\w$]*)+\s*(?:[+\-*/%&|^]=|&&=|\|\|=|\?\?=|=(?![=>])|\+\+|--)/
const codeCallAfterBlockCommentPattern =
  /^[$A-Z_a-z][\w$]*(?:(?:\.|\?\.|::)[$A-Z_a-z][\w$]*)+\s*\(/
const bareCodeAssignmentAfterConfirmedCodePattern =
  /^[$A-Z_a-z][\w$]*\s*(?:[+\-*/%&|^]=|&&=|\|\|=|\?\?=|=(?!=)|\+\+|--)/
const terminalCodeAfterConfirmedCodePattern =
  /^(?:(?:break|continue)(?:\s+[$A-Z_a-z][\w$]*)?|(?:return|throw)(?:\s+(?:(?:await|new)\b.*|\S+|\S.*[()[\]=+\-*/].*?))?)$/
const constructedCodeAfterBlockCommentPattern =
  /^(?:await|new)\s+[$A-Z_a-z][\w$]*(?:(?:\.|\?\.|::)[$A-Z_a-z][\w$]*)*\s*\(/
const prefixUpdateAfterBlockCommentPattern =
  /^(?:\+\+|--)\s*[$A-Z_a-z][\w$]*(?:(?:\.|\?\.|::)[$A-Z_a-z][\w$]*)*\s*;?/
const barePostfixUpdateAfterBlockCommentPattern =
  /^[$A-Z_a-z][\w$]*(?:(?:\.|\?\.|::)[$A-Z_a-z][\w$]*)*\s*(?:\+\+|--)\s*;?/
const namespaceCodeAfterBlockCommentPattern =
  /^(?:package|using)\s+[$A-Z_a-z][\w$]*(?:\.[$A-Z_a-z][\w$]*)*\s*;/
const preprocessorDirectiveAfterBlockCommentPattern =
  /^#\s*(?:define|elif|else|endif|if|ifdef|ifndef|include|pragma)\b/
const moduleStatementAfterBlockCommentPattern =
  /^(?:import(?:\s+(?:type\b|\{|\*|['"]|[$A-Z_a-z][\w$]*(?:\s*,|\s+from\b))|\s*\()|export\s+(?:default\b|type\b|\*|\{)|require\s*\()/

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

function joinBlockCommentContent(content: string, trailing: string): string {
  if (!content) return trailing
  if (!trailing) return content
  return content + ' ' + trailing
}

function matchingBlockCommentClose(
  text: string,
  openIndex: number,
  cache?: Map<number, number>,
): number {
  const cached = cache?.get(openIndex)
  if (cached !== undefined) return cached
  let depth = 1
  let firstClose = -1
  const root = cache ? { openIndex, firstClose: -1 } : undefined
  const active = root ? [root] : undefined
  const pendingFirstClose = root ? [root] : undefined
  for (let index = openIndex + 2; index < text.length - 1; index += 1) {
    if (
      text[index] === '/' &&
      text[index + 1] === '*' &&
      text[index + 2] !== '/'
    ) {
      depth += 1
      if (active && pendingFirstClose) {
        const frame = { openIndex: index, firstClose: -1 }
        active.push(frame)
        pendingFirstClose.push(frame)
      }
      index += 1
    } else if (text[index] === '*' && text[index + 1] === '/') {
      if (firstClose < 0) firstClose = index
      if (active && pendingFirstClose) {
        for (const frame of pendingFirstClose) frame.firstClose = index
        pendingFirstClose.length = 0
        const closed = active.pop()
        if (closed) cache?.set(closed.openIndex, index)
      }
      depth -= 1
      if (depth === 0) return index
      index += 1
    }
  }
  if (active) {
    for (const frame of active) cache?.set(frame.openIndex, frame.firstClose)
  }
  return firstClose
}

function matchingBlockCommentOpen(
  text: string,
  closeIndex: number,
  lowerBound = 0,
): number {
  let depth = 1
  for (let index = closeIndex - 2; index >= lowerBound + 1; index -= 1) {
    if (text[index] === '/' && text[index - 1] === '*') {
      depth += 1
      index -= 1
    } else if (text[index] === '*' && text[index - 1] === '/') {
      depth -= 1
      if (depth === 0) return index - 1
      index -= 1
    }
  }
  return -1
}

function previousCodeIndex(text: string, start: number): number {
  let index = start
  while (index >= 0) {
    while (index >= 0 && /\s/.test(text[index] || '')) index -= 1
    if (text[index] !== '/' || text[index - 1] !== '*') return index

    const openIndex = matchingBlockCommentOpen(text, index)
    if (openIndex < 0) return index
    index = openIndex - 1
  }
  return -1
}

function looksLikeSimpleCodeAfterBlockComment(content: string): boolean {
  return (
    codeDeclarationAfterBlockCommentPattern.test(content) ||
    cFamilyPointerDeclarationAfterBlockCommentPattern.test(content) ||
    codeAssignmentAfterBlockCommentPattern.test(content) ||
    codeCallAfterBlockCommentPattern.test(content) ||
    constructedCodeAfterBlockCommentPattern.test(content) ||
    prefixUpdateAfterBlockCommentPattern.test(content) ||
    barePostfixUpdateAfterBlockCommentPattern.test(content) ||
    namespaceCodeAfterBlockCommentPattern.test(content) ||
    preprocessorDirectiveAfterBlockCommentPattern.test(content) ||
    moduleStatementAfterBlockCommentPattern.test(content)
  )
}

function looksLikeConfirmedCodeAfterBlockComment(content: string): boolean {
  return (
    looksLikeSimpleCodeAfterBlockComment(content) ||
    controlFlowHeaderOpenIndex(content, 0) !== undefined ||
    controlFlowKeywordBody(content, 0) !== undefined
  )
}

type QuotedContentContext =
  | { type: 'quote'; quote: "'" | '"' }
  | { type: 'template' }
  | { type: 'template-expression'; braceDepth: number }

function isWordCharacter(character: string | undefined): boolean {
  return character !== undefined && /[\p{L}\p{N}]/u.test(character)
}

function hasCharacterLiteralPrefix(text: string, quoteIndex: number): boolean {
  for (const prefix of ['u8', 'L', 'u', 'U', 'b']) {
    const start = quoteIndex - prefix.length
    if (
      start >= 0 &&
      text.slice(start, quoteIndex) === prefix &&
      (start === 0 || !/[\w$]/.test(text[start - 1] || ''))
    ) {
      return true
    }
  }
  return false
}

function hasClosedCharacterLiteralPrefix(
  text: string,
  quoteIndex: number,
): boolean {
  if (!hasCharacterLiteralPrefix(text, quoteIndex)) return false
  for (let index = quoteIndex + 1; index < text.length; index += 1) {
    const character = text[index]
    if (character === '\\') {
      index += 1
    } else if (character === "'") {
      return !isWordCharacter(text[index + 1])
    } else if (character === ';' || character === '\n' || character === '\r') {
      return false
    }
  }
  return false
}

function isProseApostrophe(text: string, index: number): boolean {
  if (text[index] !== "'" || hasClosedCharacterLiteralPrefix(text, index))
    return false
  const previous = text[index - 1]
  const next = text[index + 1]
  if (!isWordCharacter(previous)) return false
  if (isWordCharacter(next)) return true
  return (
    /[sS]/.test(previous || '') &&
    (next === undefined || /[\s.,;:!?)]/.test(next))
  )
}

function hasSameLineClosingSingleQuote(text: string, start: number): boolean {
  for (let index = start; index < text.length; index += 1) {
    const character = text[index]
    if (character === '\\') {
      index += 1
    } else if (character === '\n' || character === '\r') {
      return false
    } else if (character === "'") {
      if (isProseApostrophe(text, index)) continue
      return !isWordCharacter(text[index + 1])
    }
  }
  return false
}

function isRustLifetimeApostrophe(text: string, index: number): boolean {
  if (text[index] !== "'" || !/[A-Z_a-z]/.test(text[index + 1] || '')) {
    return false
  }
  let end = index + 2
  while (/\w/.test(text[end] || '')) end += 1
  if (text[end] === "'") return false
  if (hasSameLineClosingSingleQuote(text, end)) return false

  let previousIndex = index - 1
  while (previousIndex >= 0 && /\s/.test(text[previousIndex] || '')) {
    previousIndex -= 1
  }
  const previous = text[previousIndex]
  if (/[&<(:,+=|]/.test(previous || '') || text[end] === ':') return true

  let wordStart = previousIndex
  while (wordStart >= 0 && /[$\w]/.test(text[wordStart] || '')) wordStart -= 1
  return /^(?:dyn|for|mut|where)$/.test(
    text.slice(wordStart + 1, previousIndex + 1),
  )
}

function isNonStringApostrophe(text: string, index: number): boolean {
  return isProseApostrophe(text, index) || isRustLifetimeApostrophe(text, index)
}

function rawQuotedContentRange(
  text: string,
  quoteIndex: number,
): { start: number; end: number } | undefined {
  if (text[quoteIndex] !== '"') return undefined

  let hashStart = quoteIndex
  while (hashStart > 0 && text[hashStart - 1] === '#') hashStart -= 1
  let rustPrefixStart = hashStart - 1
  if (text[rustPrefixStart] === 'r') {
    if (text[rustPrefixStart - 1] === 'b') rustPrefixStart -= 1
    if (
      rustPrefixStart === 0 ||
      !/[$\w]/.test(text[rustPrefixStart - 1] || '')
    ) {
      const closing = '"' + '#'.repeat(quoteIndex - hashStart)
      const closeIndex = text.indexOf(closing, quoteIndex + 1)
      return {
        start: rustPrefixStart,
        end: closeIndex < 0 ? -1 : closeIndex + closing.length - 1,
      }
    }
  }

  for (const prefix of ['u8R', 'uR', 'UR', 'LR', 'R']) {
    const prefixStart = quoteIndex - prefix.length
    if (
      prefixStart < 0 ||
      text.slice(prefixStart, quoteIndex) !== prefix ||
      (prefixStart > 0 && /[$\w]/.test(text[prefixStart - 1] || ''))
    ) {
      continue
    }
    let delimiterEnd = quoteIndex + 1
    while (delimiterEnd <= quoteIndex + 17 && text[delimiterEnd] !== '(') {
      delimiterEnd += 1
    }
    if (
      text[delimiterEnd] !== '(' ||
      delimiterEnd > quoteIndex + 17 ||
      /[\s\\()]/.test(text.slice(quoteIndex + 1, delimiterEnd))
    ) {
      return undefined
    }
    const delimiter = text.slice(quoteIndex + 1, delimiterEnd)
    const closing = ')' + delimiter + '"'
    const closeIndex = text.indexOf(closing, delimiterEnd + 1)
    return {
      start: prefixStart,
      end: closeIndex < 0 ? -1 : closeIndex + closing.length - 1,
    }
  }
  return undefined
}

function rawQuotedContentEnd(
  text: string,
  quoteIndex: number,
): number | undefined {
  return rawQuotedContentRange(text, quoteIndex)?.end
}

const controlFlowHeaderKeywords = new Set(['for', 'if', 'while', 'with'])
const controlFlowExpressionKeywords = new Set([
  'and',
  'as',
  'await',
  'auto',
  'char',
  'const',
  'double',
  'false',
  'float',
  'in',
  'instanceof',
  'int',
  'is',
  'let',
  'long',
  'new',
  'not',
  'null',
  'of',
  'or',
  'short',
  'signed',
  'struct',
  'true',
  'typeof',
  'undefined',
  'unsigned',
  'var',
  'void',
  'volatile',
  'yield',
])
const regexPrefixKeywords = new Set([
  'await',
  'case',
  'delete',
  'do',
  'else',
  'in',
  'instanceof',
  'of',
  'return',
  'throw',
  'typeof',
  'void',
  'yield',
])
const regexPrefixPunctuationPattern = /[[({,:;=!?&|+\-*%^~<>]/
const noControlFlowHeaderCloses: ReadonlySet<number> = new Set()

function hasControlFlowStatementBoundary(text: string, index: number): boolean {
  const previousIndex = previousCodeIndex(text, index - 1)
  if (previousIndex < 0) return true
  if (/[\r\n]/.test(text.slice(previousIndex + 1, index))) return true
  if (/[;{}:]/.test(text[previousIndex] || '')) return true

  let wordStart = previousIndex
  while (wordStart >= 0 && /[$\w]/.test(text[wordStart] || '')) wordStart -= 1
  return /^(?:do|else)$/.test(text.slice(wordStart + 1, previousIndex + 1))
}

function hasMemberAccessPrefix(text: string, wordStart: number): boolean {
  const previousIndex = previousCodeIndex(text, wordStart - 1)
  return (
    text[previousIndex] === '.' ||
    (text[previousIndex] === ':' && text[previousIndex - 1] === ':')
  )
}

function hasEscapedIdentifierPrefix(text: string, wordStart: number): boolean {
  return text[wordStart - 1] === '@' || text[wordStart - 1] === '#'
}

function isRegexPrefixKeyword(
  text: string,
  word: string,
  wordStart: number,
): boolean {
  return (
    regexPrefixKeywords.has(word) &&
    !hasMemberAccessPrefix(text, wordStart) &&
    !hasEscapedIdentifierPrefix(text, wordStart)
  )
}

function looksLikeControlFlowHeaderContent(
  text: string,
  keyword: string,
  openIndex: number,
  closeIndex: number,
): boolean {
  const content = text.slice(openIndex + 1, closeIndex).trim()
  if (!content) return false
  if (/[^$\p{L}\p{N}_\s]/u.test(content)) return true

  const words = content.match(/[$\p{L}_][$\p{L}\p{N}_]*/gu) || []
  if (words.length <= 1) return true
  if (keyword === 'for' && words.some((word) => word === 'of')) return true
  return words.some((word) => controlFlowExpressionKeywords.has(word))
}

function controlFlowHeaderCloseIndexes(
  text: string,
  blockCommentCloses = new Map<number, number>(),
): Set<number> {
  const closeIndexes = new Set<number>()
  const regexScanState: RegexScanState = { failedAmbiguousRegexLineEnd: -1 }
  const parenthesisContexts: Array<{
    keyword?: string
    openIndex: number
  }> = []
  let canStartRegex = true
  let pendingGenericCloseIndex: number | undefined
  let pendingControlHeader: string | undefined
  let currentLineEnd = sourceLineEnd(text, 0)

  for (let index = 0; index < text.length; index += 1) {
    if (index > currentLineEnd) currentLineEnd = sourceLineEnd(text, index)
    const character = text[index]
    if (/\s/.test(character || '')) continue
    let deferredRegexEnd: number | undefined
    const startsBlockComment = character === '/' && text[index + 1] === '*'
    if (pendingGenericCloseIndex !== undefined && !startsBlockComment) {
      if (
        character === '/' &&
        text[index + 1] !== '/' &&
        text[index + 1] !== '*'
      ) {
        deferredRegexEnd = recognizedRegexLiteralEnd(
          text,
          index,
          closeIndexes,
          regexScanState,
          blockCommentCloses,
        )
        canStartRegex = deferredRegexEnd !== undefined && deferredRegexEnd >= 0
      }
      pendingGenericCloseIndex = undefined
    }
    if (character === "'" || character === '"' || character === '`') {
      if (character === "'" && isNonStringApostrophe(text, index)) continue
      const end = quotedContentEnd(
        text,
        index,
        noControlFlowHeaderCloses,
        undefined,
        undefined,
        blockCommentCloses,
      )
      if (end < 0) break
      index = end
      pendingControlHeader = undefined
      canStartRegex = false
    } else if (character === '/' && text[index + 1] === '/') {
      const uriEnd = uriAuthorityTokenEnd(text, index)
      if (uriEnd !== undefined) {
        index = uriEnd - 1
        pendingControlHeader = undefined
        canStartRegex = false
      } else {
        const newlineIndex = sourceLineEnd(text, index + 2)
        if (newlineIndex === text.length) break
        index = newlineIndex
      }
    } else if (
      (character === '#' || character === '-') &&
      sourceLineCommentShellEnd(text, index, currentLineEnd) !== index &&
      !(
        hasControlFlowStatementBoundary(text, index) &&
        preprocessorDirectiveAfterBlockCommentPattern.test(text.slice(index))
      )
    ) {
      const newlineIndex = sourceLineEnd(text, index + 1)
      if (newlineIndex === text.length) break
      index = newlineIndex
    } else if (character === '/' && text[index + 1] === '*') {
      const closeIndex = matchingBlockCommentClose(
        text,
        index,
        blockCommentCloses,
      )
      if (closeIndex < 0) break
      index = closeIndex + 1
    } else if (character === '/' && canStartRegex) {
      const end =
        deferredRegexEnd ??
        recognizedRegexLiteralEnd(
          text,
          index,
          closeIndexes,
          regexScanState,
          blockCommentCloses,
        )
      if (end === undefined) {
        canStartRegex = true
        continue
      }
      if (end < 0) break
      index = end
      pendingControlHeader = undefined
      canStartRegex = false
    } else if (/[$A-Z_a-z]/.test(character || '')) {
      let wordEnd = index + 1
      while (wordEnd < text.length && /[$\w]/.test(text[wordEnd] || '')) {
        wordEnd += 1
      }
      const word = text.slice(index, wordEnd)
      pendingControlHeader =
        controlFlowHeaderKeywords.has(word) &&
        hasControlFlowStatementBoundary(text, index)
          ? word
          : undefined
      canStartRegex = isRegexPrefixKeyword(text, word, index)
      index = wordEnd - 1
    } else if (character === '(') {
      parenthesisContexts.push({
        keyword: pendingControlHeader,
        openIndex: index,
      })
      pendingControlHeader = undefined
      canStartRegex = true
    } else if (character === ')') {
      const context = parenthesisContexts.pop()
      const closesControlHeader =
        context?.keyword !== undefined &&
        looksLikeControlFlowHeaderContent(
          text,
          context.keyword,
          context.openIndex,
          index,
        )
      if (closesControlHeader) closeIndexes.add(index)
      pendingControlHeader = undefined
      canStartRegex = closesControlHeader
    } else if (
      (character === '+' || character === '-') &&
      text[index + 1] === character
    ) {
      const isPrefixOperator: boolean = canStartRegex
      index += 1
      pendingControlHeader = undefined
      canStartRegex = isPrefixOperator
    } else {
      pendingControlHeader = undefined
      canStartRegex =
        character === '/' || regexPrefixPunctuationPattern.test(character || '')
      if (character === '>') pendingGenericCloseIndex = index
    }
  }
  return closeIndexes
}

function bracedCodeEnd(
  text: string,
  start: number,
  controlFlowHeaderCloses: ReadonlySet<number>,
): number | undefined {
  const regexScanState: RegexScanState = { failedAmbiguousRegexLineEnd: -1 }
  let depth = 1
  for (let index = start + 1; index < text.length; index += 1) {
    const character = text[index]
    if (character === "'" || character === '"' || character === '`') {
      if (character === "'" && isNonStringApostrophe(text, index)) continue
      const end = quotedContentEnd(text, index, controlFlowHeaderCloses)
      if (end < 0) return undefined
      index = end
    } else if (character === '/' && text[index + 1] === '/') {
      const uriEnd = uriAuthorityTokenEnd(text, index)
      if (uriEnd !== undefined) {
        index = uriEnd - 1
      } else {
        const newlineIndex = sourceLineEnd(text, index + 2)
        if (newlineIndex === text.length) return undefined
        index = newlineIndex
      }
    } else if (character === '/' && text[index + 1] === '*') {
      const closeIndex = matchingBlockCommentClose(text, index)
      if (closeIndex < 0) return undefined
      index = closeIndex + 1
    } else if (character === '/') {
      const end = recognizedRegexLiteralEnd(
        text,
        index,
        controlFlowHeaderCloses,
        regexScanState,
      )
      if (end !== undefined) {
        if (end < 0) return undefined
        index = end
      }
    } else if (character === '{') {
      depth += 1
    } else if (character === '}') {
      depth -= 1
      if (depth === 0) return index + 1
    }
  }
  return undefined
}

function firstTopLevelBracedCodeEnd(
  text: string,
  controlFlowHeaderCloses: ReadonlySet<number>,
): number | undefined {
  const regexScanState: RegexScanState = { failedAmbiguousRegexLineEnd: -1 }
  let delimiterDepth = 0
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (character === "'" || character === '"' || character === '`') {
      if (character === "'" && isNonStringApostrophe(text, index)) continue
      const end = quotedContentEnd(text, index, controlFlowHeaderCloses)
      if (end < 0) return undefined
      index = end
    } else if (character === '/' && text[index + 1] === '/') {
      const uriEnd = uriAuthorityTokenEnd(text, index)
      if (uriEnd === undefined) return undefined
      index = uriEnd - 1
    } else if (character === '/' && text[index + 1] === '*') {
      const closeIndex = matchingBlockCommentClose(text, index)
      if (closeIndex < 0) return undefined
      index = closeIndex + 1
    } else if (character === '/') {
      const end = recognizedRegexLiteralEnd(
        text,
        index,
        controlFlowHeaderCloses,
        regexScanState,
      )
      if (end !== undefined) {
        if (end < 0) return undefined
        index = end
      }
    } else if (character === '(' || character === '[') {
      delimiterDepth += 1
    } else if (character === ')' || character === ']') {
      delimiterDepth = Math.max(0, delimiterDepth - 1)
    } else if (character === '{') {
      const end = bracedCodeEnd(text, index, controlFlowHeaderCloses)
      if (end === undefined) return undefined
      if (delimiterDepth === 0) return end
      index = end - 1
    }
  }
  return undefined
}

function controlFlowHeaderOpenIndex(
  text: string,
  offset: number,
): number | undefined {
  let keywordEnd = offset
  while (/[A-Z_a-z]/.test(text[keywordEnd] || '')) keywordEnd += 1
  if (!controlFlowHeaderKeywords.has(text.slice(offset, keywordEnd))) {
    return undefined
  }
  while (/\s/.test(text[keywordEnd] || '')) keywordEnd += 1
  return text[keywordEnd] === '(' ? keywordEnd : undefined
}

function controlFlowKeywordBody(
  text: string,
  offset: number,
): { keyword: 'do' | 'else'; start: number } | undefined {
  for (const keyword of ['do', 'else'] as const) {
    if (!text.startsWith(keyword, offset)) continue
    let start = offset + keyword.length
    if (/[$\w]/.test(text[start] || '')) continue
    while (/\s/.test(text[start] || '')) start += 1
    return { keyword, start }
  }
  return undefined
}

function controlFlowHeaderChainBodyStart(
  text: string,
  offset: number,
  controlFlowHeaderCloses: ReadonlySet<number>,
  blockCommentCloses?: Map<number, number>,
): number | undefined {
  let cursor = offset
  let sawHeader = false

  while (cursor < text.length) {
    const keywordBody = controlFlowKeywordBody(text, cursor)
    if (keywordBody?.keyword === 'else') {
      cursor = keywordBody.start
      continue
    }

    const headerOpen = controlFlowHeaderOpenIndex(text, cursor)
    if (headerOpen === undefined) return sawHeader ? cursor : undefined
    const closeIndex = parenthesizedCodeClose(
      text,
      headerOpen,
      controlFlowHeaderCloses,
      blockCommentCloses,
    )
    if (
      closeIndex === undefined ||
      !looksLikeControlFlowHeaderContent(
        text,
        text.slice(cursor, headerOpen).trim(),
        headerOpen,
        closeIndex,
      )
    ) {
      return undefined
    }
    sawHeader = true
    cursor = codeStartAfterOrdinaryBlockComments(
      text,
      closeIndex + 1,
      undefined,
      blockCommentCloses,
    )
  }
  return sawHeader ? cursor : undefined
}

function doWhileCodeEnd(
  text: string,
  blockEnd: number,
  controlFlowHeaderCloses: ReadonlySet<number>,
): number {
  let cursor = codeStartAfterOrdinaryBlockComments(text, blockEnd)
  if (!text.startsWith('while', cursor)) return blockEnd

  const headerOpen = controlFlowHeaderOpenIndex(text, cursor)
  if (headerOpen === undefined) return blockEnd
  const closeIndex = parenthesizedCodeClose(
    text,
    headerOpen,
    controlFlowHeaderCloses,
  )
  if (
    closeIndex === undefined ||
    !looksLikeControlFlowHeaderContent(text, 'while', headerOpen, closeIndex)
  ) {
    return blockEnd
  }

  cursor = codeStartAfterOrdinaryBlockComments(text, closeIndex + 1)
  return text[cursor] === ';' ? cursor + 1 : cursor
}

function controlFlowCodeEnd(text: string): number | undefined {
  const controlFlowHeaderCloses = controlFlowHeaderCloseIndexes(text)
  let statementStart = 0
  let hasDoBody = false
  let consumedEnd: number | undefined

  while (statementStart < text.length) {
    const headerOpen = controlFlowHeaderOpenIndex(text, statementStart)
    const keywordBody =
      headerOpen === undefined
        ? controlFlowKeywordBody(text, statementStart)
        : undefined
    let bodyStart: number

    if (headerOpen !== undefined) {
      const closeIndex = parenthesizedCodeClose(
        text,
        headerOpen,
        controlFlowHeaderCloses,
      )
      if (
        closeIndex === undefined ||
        !looksLikeControlFlowHeaderContent(
          text,
          text.slice(statementStart, headerOpen).trim(),
          headerOpen,
          closeIndex,
        )
      ) {
        return consumedEnd
      }
      bodyStart = codeStartAfterOrdinaryBlockComments(text, closeIndex + 1)
    } else if (keywordBody) {
      if (keywordBody.keyword === 'do') hasDoBody = true
      bodyStart = codeStartAfterOrdinaryBlockComments(text, keywordBody.start)
    } else {
      return consumedEnd
    }

    if (text[bodyStart] === '{') {
      const blockEnd = bracedCodeEnd(text, bodyStart, controlFlowHeaderCloses)
      if (blockEnd === undefined) return consumedEnd
      let statementEnd = blockEnd
      if (hasDoBody) {
        statementEnd = doWhileCodeEnd(text, blockEnd, controlFlowHeaderCloses)
        hasDoBody = false
      }
      consumedEnd = statementEnd

      const nextStatementStart = codeStartAfterBlockComments(text, statementEnd)
      if (
        controlFlowHeaderOpenIndex(text, nextStatementStart) !== undefined ||
        controlFlowKeywordBody(text, nextStatementStart) !== undefined
      ) {
        statementStart = nextStatementStart
        continue
      }
      return statementEnd
    }
    if (text[bodyStart] === ';') {
      let statementEnd = bodyStart + 1
      if (hasDoBody) {
        statementEnd = doWhileCodeEnd(
          text,
          statementEnd,
          controlFlowHeaderCloses,
        )
        hasDoBody = false
      }
      consumedEnd = statementEnd

      const nextStatementStart = codeStartAfterBlockComments(text, statementEnd)
      if (
        controlFlowHeaderOpenIndex(text, nextStatementStart) !== undefined ||
        controlFlowKeywordBody(text, nextStatementStart) !== undefined
      ) {
        statementStart = nextStatementStart
        continue
      }
      return statementEnd
    }
    const lineCommentContentStart = trailingLineCommentShellEnd(text, bodyStart)
    if (lineCommentContentStart !== bodyStart) {
      const trailing = text.slice(lineCommentContentStart).trim()
      return isLicenseRelevantBlockCommentTrailing(trailing)
        ? lineCommentContentStart
        : text.length
    }
    const bodyRegexEnd = recognizedRegexLiteralEnd(
      text,
      bodyStart,
      controlFlowHeaderCloses,
    )
    if (bodyRegexEnd !== undefined && bodyRegexEnd >= 0) {
      const licenseStart = licenseRelevantTrailingStart(
        text,
        bodyRegexEnd + 1,
        controlFlowHeaderCloses,
      )
      if (licenseStart !== undefined) return licenseStart.contentStart

      const lineCommentStart = lineCommentStartOutsideQuotedContent(
        text,
        bodyRegexEnd + 1,
        controlFlowHeaderCloses,
      )
      if (lineCommentStart !== undefined) {
        const contentStart = trailingLineCommentShellEnd(text, lineCommentStart)
        const trailing = text.slice(contentStart).trim()
        return isLicenseRelevantBlockCommentTrailing(trailing)
          ? contentStart
          : text.length
      }
      return text.length
    }
    if (
      controlFlowHeaderOpenIndex(text, bodyStart) !== undefined ||
      controlFlowKeywordBody(text, bodyStart) !== undefined
    ) {
      statementStart = bodyStart
      continue
    }

    if (hasDoBody) {
      const bodySegments = splitOutsideStrings(text.slice(bodyStart))
      if (bodySegments && bodySegments.length > 1) {
        const bodyEnd = bodyStart + bodySegments[0].length + 1
        return doWhileCodeEnd(text, bodyEnd, controlFlowHeaderCloses)
      }
    }

    const licenseStart = licenseRelevantTrailingStart(
      text,
      bodyStart + 1,
      controlFlowHeaderCloses,
    )
    if (licenseStart !== undefined) {
      const codePrefix = text.slice(bodyStart, licenseStart.shellStart).trim()
      if (looksLikeControlFlowBodyCode(codePrefix)) {
        return licenseStart.contentStart
      }
    }

    const lineCommentStart = lineCommentStartOutsideQuotedContent(
      text,
      bodyStart + 1,
      controlFlowHeaderCloses,
    )
    if (lineCommentStart !== undefined) {
      const codePrefix = text.slice(bodyStart, lineCommentStart).trim()
      if (looksLikeControlFlowBodyCode(codePrefix)) {
        const contentStart = trailingLineCommentShellEnd(text, lineCommentStart)
        const trailing = text.slice(contentStart).trim()
        return isLicenseRelevantBlockCommentTrailing(trailing)
          ? contentStart
          : text.length
      }
    }

    const body = text.slice(bodyStart)
    if (looksLikeControlFlowBodyCode(body)) {
      return text.length
    }
    return consumedEnd
  }
  return consumedEnd
}

function looksLikeControlFlowBodyCode(content: string): boolean {
  return (
    looksLikeSimpleCodeAfterBlockComment(content) ||
    looksLikeBareCodeCall(content) ||
    terminalCodeAfterConfirmedCodePattern.test(content.replace(/;\s*$/, ''))
  )
}

function parenthesizedCodeClose(
  text: string,
  openIndex: number,
  controlFlowHeaderCloses: ReadonlySet<number>,
  blockCommentCloses?: Map<number, number>,
): number | undefined {
  const regexScanState: RegexScanState = { failedAmbiguousRegexLineEnd: -1 }
  let depth = 1
  for (let index = openIndex + 1; index < text.length; index += 1) {
    const character = text[index]
    if (character === "'" || character === '"' || character === '`') {
      if (character === "'" && isNonStringApostrophe(text, index)) continue
      const end = quotedContentEnd(
        text,
        index,
        controlFlowHeaderCloses,
        undefined,
        undefined,
        blockCommentCloses,
      )
      if (end < 0) return undefined
      index = end
    } else if (character === '/' && text[index + 1] === '/') {
      const uriEnd = uriAuthorityTokenEnd(text, index)
      if (uriEnd !== undefined) {
        index = uriEnd - 1
      } else {
        const end = sourceLineEnd(text, index + 2)
        if (end === text.length) return undefined
        index = end
      }
    } else if (character === '/' && text[index + 1] === '*') {
      const closeIndex = matchingBlockCommentClose(
        text,
        index,
        blockCommentCloses,
      )
      if (closeIndex < 0) return undefined
      index = closeIndex + 1
    } else if (character === '/') {
      const end = recognizedRegexLiteralEnd(
        text,
        index,
        controlFlowHeaderCloses,
        regexScanState,
        blockCommentCloses,
      )
      if (end !== undefined) {
        if (end < 0) return undefined
        index = end
      }
    } else if (character === '(') {
      depth += 1
    } else if (character === ')') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return undefined
}

function looksLikeBareCodeCall(content: string): boolean {
  const match = /^[$A-Z_a-z][\w$]*\s*\(/.exec(content)
  if (!match) return false
  const openIndex = content.indexOf('(', match.index)
  const closeIndex = parenthesizedCodeClose(
    content,
    openIndex,
    controlFlowHeaderCloseIndexes(content),
  )
  if (closeIndex === undefined) return false
  const argumentsContent = content.slice(openIndex + 1, closeIndex)
  const hasFlatCodeArguments =
    /^\s*(?:|[^(),\s]+(?:\s*,\s*[^(),\s]+)*)\s*$/.test(argumentsContent)
  const hasNestedCall = /[$A-Z_a-z][\w$]*\s*\(/.test(argumentsContent)
  return (
    (hasFlatCodeArguments || hasNestedCall) &&
    /^;?\s*$/.test(content.slice(closeIndex + 1))
  )
}

function leadingBracedControlFlowCodeEnd(
  text: string,
  offset: number,
  controlFlowHeaderCloses: ReadonlySet<number>,
): number | undefined {
  const bodyStart = controlFlowHeaderChainBodyStart(
    text,
    offset,
    controlFlowHeaderCloses,
  )
  if (bodyStart === undefined || text[bodyStart] !== '{') return undefined
  return bracedCodeEnd(text, bodyStart, controlFlowHeaderCloses)
}

function isControlFlowHeaderOnly(text: string): boolean {
  const controlFlowHeaderCloses = controlFlowHeaderCloseIndexes(text)
  const bodyStart = controlFlowHeaderChainBodyStart(
    text,
    0,
    controlFlowHeaderCloses,
  )
  return bodyStart !== undefined && !text.slice(bodyStart).trim()
}

type RegexLiteralStartKind = 'ambiguous' | 'definite' | 'none'

interface RegexScanState {
  failedAmbiguousRegexLineEnd: number
}

function regexLiteralStartKind(
  text: string,
  index: number,
  controlFlowHeaderCloses: ReadonlySet<number>,
): RegexLiteralStartKind {
  if (
    text[index] !== '/' ||
    text[index + 1] === '/' ||
    text[index + 1] === '*'
  ) {
    return 'none'
  }

  const previousIndex = previousCodeIndex(text, index - 1)
  if (previousIndex < 0) return 'definite'

  const previous = text[previousIndex] || ''
  if (previous === '>') {
    return text[previousIndex - 1] === '=' ? 'definite' : 'ambiguous'
  }
  if (previous === '/') return 'ambiguous'
  if (previous === '!') {
    const operandIndex = previousCodeIndex(text, previousIndex - 1)
    if (/[$\w)\]}]/.test(text[operandIndex] || '')) return 'none'
  }
  if (
    (previous === '+' || previous === '-') &&
    text[previousIndex - 1] === previous
  ) {
    const operandIndex = previousCodeIndex(text, previousIndex - 2)
    if (/[$\w)\]}]/.test(text[operandIndex] || '')) return 'none'
  }
  if (regexPrefixPunctuationPattern.test(previous)) return 'definite'
  if (previous === ')' && controlFlowHeaderCloses.has(previousIndex))
    return 'ambiguous'

  let wordStart = previousIndex
  while (wordStart >= 0 && /[$\w]/.test(text[wordStart] || '')) wordStart -= 1
  const word = text.slice(wordStart + 1, previousIndex + 1)
  return isRegexPrefixKeyword(text, word, wordStart + 1) ? 'definite' : 'none'
}

function recognizedRegexLiteralEnd(
  text: string,
  index: number,
  controlFlowHeaderCloses: ReadonlySet<number>,
  state?: RegexScanState,
  blockCommentCloses?: Map<number, number>,
): number | undefined {
  const kind = regexLiteralStartKind(text, index, controlFlowHeaderCloses)
  if (kind === 'none') return undefined
  if (
    kind === 'ambiguous' &&
    state &&
    index < state.failedAmbiguousRegexLineEnd
  ) {
    return undefined
  }

  const end = regexLiteralEnd(text, index)
  if (kind === 'ambiguous') {
    if (end < 0) {
      if (state) {
        state.failedAmbiguousRegexLineEnd = sourceLineEnd(text, index + 1)
      }
      return undefined
    }
    let contentStart = index + 1
    while (/\s/.test(text[contentStart] || '')) contentStart += 1
    if (text[end + 1] === '*') {
      const segment = leadingBlockCommentSegment(text, end, blockCommentCloses)
      const closeIndex = matchingBlockCommentClose(
        text,
        end,
        blockCommentCloses,
      )
      const continuesAsAdjacentRegex =
        segment !== undefined &&
        closeIndex >= 0 &&
        segment.nextOffset === closeIndex + 2 &&
        /[$\w("'`[{]/.test(text[segment.nextOffset] || '') &&
        regexLiteralEnd(text, closeIndex + 1) >= 0
      if (
        segment &&
        !segment.content.includes('/*') &&
        isLicenseRelevantBlockCommentTrailing(segment.content) &&
        !continuesAsAdjacentRegex
      ) {
        return undefined
      }
    }
    if (text[contentStart] !== '[') {
      let continuationIndex = end + 1
      while (/\s/.test(text[continuationIndex] || '')) continuationIndex += 1
      const continuation = text[continuationIndex]
      return continuation === undefined ||
        /[/),.;:?+\-*%&|^!=<>\]}]/.test(continuation)
        ? end
        : undefined
    }
  }
  return end
}

function regexLiteralEnd(text: string, start: number): number {
  let inCharacterClass = false
  for (let index = start + 1; index < text.length; index += 1) {
    const character = text[index]
    if (character === '\\') {
      index += 1
    } else if (character === '[') {
      inCharacterClass = true
    } else if (character === ']' && inCharacterClass) {
      inCharacterClass = false
    } else if (character === '/' && !inCharacterClass) {
      while (/[dgimsuvy]/.test(text[index + 1] || '')) index += 1
      return index
    } else if (character === '\n' || character === '\r') {
      return -1
    }
  }
  return -1
}

interface SourceCommentRange {
  start: number
  end: number
}

function sourceLineEnd(text: string, start: number): number {
  let end = start
  while (end < text.length && text[end] !== '\n' && text[end] !== '\r') {
    end += 1
  }
  return end
}

function sourceDecrementKind(
  text: string,
  index: number,
  endOfLine?: number,
): 'prefix' | 'postfix' | undefined {
  if (!text.startsWith('--', index) || text[index + 2] === '-') return undefined
  const lineEnd = endOfLine ?? sourceLineEnd(text, index + 2)
  let next = index + 2
  while (next < lineEnd && /[ \t]/.test(text[next])) next += 1
  const previous = previousCodeIndex(text, index - 1)
  if (
    previous >= 0 &&
    !/[\r\n]/.test(text.slice(previous + 1, index)) &&
    /[$\w)\]}]/.test(text[previous]) &&
    (next === lineEnd || /[;),\]}=+\-*/%&|^<>?:]/.test(text[next]))
  ) {
    return 'postfix'
  }
  if (startsCompactLicenseMarker(text.slice(next, lineEnd))) return undefined
  let wordStart = previous
  while (wordStart >= 0 && /[$\w]/.test(text[wordStart])) wordStart -= 1
  if (
    previous < 0 ||
    (!regexPrefixPunctuationPattern.test(text[previous]) &&
      !regexPrefixKeywords.has(text.slice(wordStart + 1, previous + 1)))
  ) {
    return undefined
  }
  const operand =
    /^(?:[*&][ \t]*)?[$A-Z_a-z][\w$]*(?:(?:\.|\?\.|::)#?[$A-Z_a-z][\w$]*)*/.exec(
      text.slice(next, lineEnd),
    )
  if (!operand) return undefined
  let after = next + operand[0].length
  while (after < lineEnd && /[ \t]/.test(text[after])) after += 1
  return after === lineEnd || /[;),\]}=+\-*/%&|^<>?:[]/.test(text[after])
    ? 'prefix'
    : undefined
}

function sourceLineCommentShellEnd(
  text: string,
  index: number,
  endOfLine?: number,
): number {
  return sourceDecrementKind(text, index, endOfLine)
    ? index
    : trailingLineCommentShellEnd(text, index)
}

function quotedContentEnd(
  text: string,
  start: number,
  controlFlowHeaderCloses: ReadonlySet<number>,
  licenseComments?: string[],
  commentRanges?: SourceCommentRange[],
  blockCommentCloses?: Map<number, number>,
): number {
  const regexScanState: RegexScanState = { failedAmbiguousRegexLineEnd: -1 }
  const rawEnd = rawQuotedContentEnd(text, start)
  if (rawEnd !== undefined) return rawEnd

  const quote = text[start]
  const contexts: QuotedContentContext[] = [
    quote === '`'
      ? { type: 'template' }
      : { type: 'quote', quote: quote as "'" | '"' },
  ]

  for (let index = start + 1; index < text.length; index += 1) {
    const context = contexts[contexts.length - 1]
    const character = text[index]
    if (context.type === 'quote') {
      if (character === '\\') {
        index += 1
      } else if (character === context.quote) {
        contexts.pop()
      }
    } else if (context.type === 'template') {
      if (character === '\\') {
        index += 1
      } else if (character === '`') {
        contexts.pop()
      } else if (character === '$' && text[index + 1] === '{') {
        contexts.push({ type: 'template-expression', braceDepth: 1 })
        index += 1
      }
    } else if (character === "'" || character === '"') {
      if (character === "'" && isNonStringApostrophe(text, index)) continue
      const nestedRawEnd = rawQuotedContentEnd(text, index)
      if (nestedRawEnd === undefined) {
        contexts.push({ type: 'quote', quote: character })
      } else if (nestedRawEnd < 0) {
        return -1
      } else {
        index = nestedRawEnd
      }
    } else if (character === '`') {
      contexts.push({ type: 'template' })
    } else if (character === '{') {
      context.braceDepth += 1
    } else if (character === '}') {
      context.braceDepth -= 1
      if (context.braceDepth === 0) contexts.pop()
    } else if (character === '/' && text[index + 1] === '/') {
      const uriEnd = uriAuthorityTokenEnd(text, index)
      if (uriEnd !== undefined) {
        index = uriEnd - 1
      } else {
        const newlineIndex = sourceLineEnd(text, index + 2)
        const content = text.slice(index + 2, newlineIndex).trim()
        if (
          licenseComments &&
          (isLicenseRelevantBlockCommentTrailing(content) ||
            hasNegatedLicenseGrant(content))
        ) {
          licenseComments.push(content)
        }
        commentRanges?.push({ start: index, end: newlineIndex })
        if (newlineIndex === text.length) return -1
        index = newlineIndex
      }
    } else if (character === '/' && text[index + 1] === '*') {
      const closeIndex = matchingBlockCommentClose(
        text,
        index,
        blockCommentCloses,
      )
      if (closeIndex < 0) return -1
      commentRanges?.push({ start: index, end: closeIndex + 2 })
      const segment = licenseComments
        ? leadingBlockCommentSegment(text, index, blockCommentCloses)
        : undefined
      if (
        licenseComments &&
        segment &&
        (isLicenseRelevantBlockCommentTrailing(segment.content) ||
          hasNegatedLicenseGrant(segment.content))
      ) {
        licenseComments.push(segment.content)
      }
      index = closeIndex + 1
    } else if (character === '/') {
      const end = recognizedRegexLiteralEnd(
        text,
        index,
        controlFlowHeaderCloses,
        regexScanState,
        blockCommentCloses,
      )
      if (end !== undefined) {
        if (end < 0) return -1
        index = end
      }
    }

    if (contexts.length === 0) return index
  }
  return -1
}

export function maskCodeLiterals(
  text: string,
  options: {
    separateContainers?: boolean
    normalizeSourceLineEndings?: boolean
  } = {},
): string {
  const normalizeSourceLineEndings =
    options.normalizeSourceLineEndings === true && /[\u2028\u2029]/.test(text)
  const key = options.separateContainers
    ? normalizeSourceLineEndings
      ? 'maskSeparateLines'
      : 'maskSeparate'
    : normalizeSourceLineEndings
      ? 'maskLines'
      : 'mask'
  const entry = analysisEntry(text)
  if (entry?.[key] !== undefined) return entry[key]
  const masked = maskDocumentCode(
    maskPythonEvidence(text, options.separateContainers === true),
    (source, commentEndAt) =>
      maskUnwrappedCodeLiterals(
        source,
        commentEndAt,
        undefined,
        normalizeSourceLineEndings,
      ),
    legacyContainerExclusions,
    options.separateContainers,
    normalizeSourceLineEndings,
  )
  if (entry) entry[key] = masked
  return masked
}

function legacyContainerExclusions(
  text: string,
  commentEndAt: HtmlCommentEndAt,
): SourceCommentRange[] {
  const ranges: SourceCommentRange[] = []
  maskUnwrappedCodeLiterals(text, commentEndAt, ranges)
  return ranges
}

const licenseHeaderSourcePunctuation = [
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  '=',
  ';',
  '!',
  '\\',
]

function hasLicenseHeaderSourceHint(text: string): boolean {
  const code = text.includes('/')
    ? text.replace(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\r\n\u2028\u2029]*/g, ' ')
    : text
  const dot = code.indexOf('.')
  // A colon, SPDX hyphen, or license name alone does not establish source syntax.
  return (
    (licenseHeaderSourcePunctuation.some((value) => code.includes(value)) ||
      /[^\t\n\r\x20-\x7e]/.test(code) ||
      (dot >= 0 && /\.\s*[$A-Z_a-z]/.test(code.slice(dot))) ||
      /\b(?:let|var|throw|export|declare|as|satisfies)\s+[$A-Z_a-z]/.test(
        code,
      )) &&
    hasLicenseHeaderSourceWord(code)
  )
}

function singleLinePythonFStringEnd(
  text: string,
  start: number,
  delimiter: string,
): number | undefined {
  const closers: string[] = []
  let innerQuote = ''
  let fieldStart = start
  let formatSpec = false
  for (let index = start; index < text.length; index++) {
    const char = text[index]
    if (char === '\r' || char === '\n') break
    if (innerQuote) {
      if (char === innerQuote && !isEscapedCharacter(text, index))
        innerQuote = ''
    } else if (!closers.length) {
      if (char === delimiter && !isEscapedCharacter(text, index))
        return index + 1
      if (char !== '{' && char !== '}') continue
      if (text[index + 1] === char) index++
      else if (char === '}') break
      else {
        closers.push('}')
        fieldStart = index + 1
        formatSpec = false
      }
    } else if (
      char === delimiter ||
      char === '{' ||
      char === '#' ||
      char === '\\'
    ) {
      break
    } else if (char === '"' || char === "'") {
      // Only an ordinary inner string has a self-contained quote boundary.
      if (
        formatSpec ||
        text.startsWith(char.repeat(3), index) ||
        /\b(?:f|fr|rf)$/i.test(text.slice(index - 3, index))
      )
        break
      innerQuote = char
    } else if (char === ':' && closers.length === 1) {
      formatSpec = true
    } else if (char === '(' || char === '[') {
      closers.push(char === '(' ? ')' : ']')
    } else if (char === ')' || char === ']' || char === '}') {
      if (closers.pop() !== char) break
      if (char === '}' && !text.slice(fieldStart, index).trim()) break
    }
  }
  return undefined
}

function pythonStringEnd(
  text: string,
  start: number,
  delimiter: string,
  formatted: boolean,
  minimumClose = 0,
): number | undefined {
  if (formatted && delimiter.length === 1)
    return singleLinePythonFStringEnd(text, start, delimiter)
  let close = text.indexOf(delimiter, start)
  while (close >= 0 && isEscapedCharacter(text, close)) {
    close = text.indexOf(delimiter, close + 1)
  }
  if (close < minimumClose) return undefined
  if (formatted) {
    const body = text.slice(start, close)
    // Multiline fields can reuse the outer delimiter on a later line. Only
    // trust escaped braces and simple references without an expression parser.
    const fields = /\{\{|\}\}|\{[ \t]*[a-z_]\w*(?:\.[a-z_]\w*)*[ \t]*\}|[{}]/gi
    for (const field of body.matchAll(fields)) {
      if (field[0].length === 1) return undefined
    }
  }
  return close + delimiter.length
}

function maskPythonLiteral(literal: string): string {
  return literal.replace(/[^\r\n\u2028\u2029]+/g, (run) =>
    ' '.repeat(run.length),
  )
}

function maskPythonEvidence(text: string, separateComments: boolean): string {
  if (
    !/^#![ \t]*(?:(?:\/[^\s/]+)*\/env[ \t]+(?:-S[ \t]+)?|(?:\/[^\s/]+)*\/)?python(?:[23](?:\.\d+)*)?(?=[ \t\r\n]|$)/.test(
      text,
    ) ||
    (!/"""|'''/.test(text) &&
      !(separateComments && /SPDX-License-Identifier:/i.test(text)))
  )
    return text

  // A standalone string may be a docstring containing a real license notice.
  // Only mask multiline literals that are part of a larger expression.
  const tokens =
    /#[^\r\n]*|(?:br|rb|fr|rf|[rubf])?("""|'''|"|')|[a-z_]\w*|\\(?:\r\n?|\n)|[\r\n]|\S/gi
  const parts: string[] = []
  let copied = 0
  let depth = 0
  let expression = false
  let lineHasCode = false
  let token: RegExpExecArray | null
  while ((token = tokens.exec(text))) {
    const [word, delimiter] = token
    if (word.startsWith('#')) {
      // The declaration reader expects a comment at a line boundary. Keep
      // original offsets in the normal mask; separate only in its projection.
      if (
        separateComments &&
        lineHasCode &&
        /^#+[ \t]*SPDX-License-Identifier:/i.test(word)
      ) {
        parts.push(text.slice(copied, token.index), '\n')
        copied = token.index
      }
      continue
    }
    if (word === '\n' || word === '\r') {
      lineHasCode = false
      if (!depth) expression = false
      continue
    }
    if (word.startsWith('\\') && word.length > 1) {
      lineHasCode = false
      continue
    }
    if (delimiter) {
      const end = pythonStringEnd(
        text,
        tokens.lastIndex,
        delimiter,
        /f/i.test(word),
      )
      if (end === undefined) break
      if (delimiter.length === 3 && expression) {
        const literal = text.slice(token.index, end)
        if (/[\r\n]/.test(literal)) {
          parts.push(
            text.slice(copied, token.index),
            maskPythonLiteral(literal),
          )
          copied = end
        }
      }
      tokens.lastIndex = end
    } else {
      // Grouping parentheses alone do not turn a docstring into source data.
      if (word !== '(' && word !== ')') expression = true
      if ('([{'.includes(word)) depth++
      else if (')]}'.includes(word)) depth = Math.max(0, depth - 1)
    }
    lineHasCode = true
  }
  return copied ? parts.join('') + text.slice(copied) : text
}

function pythonMultilineAssignmentLiteral(
  text: string,
  lineStart: number,
  lineEnd: number,
): SourceCommentRange | undefined {
  const assignment =
    /[ \t]*[a-z_]\w*(?:\.[a-z_]\w*)*(?:[ \t]*:[ \t]*[a-z_]\w*)?[ \t]*=[ \t]*((?:br|rb|fr|rf|[rubf])?("""|'''))/iy
  assignment.lastIndex = lineStart
  const open = assignment.exec(text)
  if (!open) return undefined
  const delimiter = open[2]
  const end = pythonStringEnd(
    text,
    assignment.lastIndex,
    delimiter,
    /f/i.test(open[1]),
    lineEnd,
  )
  if (end === undefined) return undefined
  return { start: assignment.lastIndex - open[1].length, end }
}

function maskUnwrappedCodeLiterals(
  text: string,
  commentEndAt: HtmlCommentEndAt,
  ranges?: SourceCommentRange[],
  normalizeSourceLineEndings = false,
): string {
  const hasQuotedText = /['"`]/.test(text)
  // Comment delimiters alone do not require JavaScript source parsing.
  if (
    !ranges &&
    !hasQuotedText &&
    (!normalizeSourceLineEndings || !/[\u2028\u2029]/.test(text)) &&
    !text.includes('<') &&
    !/(?:^|[^/*])\/(?![/*])/.test(text) &&
    !hasRestrictiveSourceWord(text, true) &&
    // Strings and non-comment slashes were excluded above; hints must be code.
    !hasLicenseHeaderSourceHint(text)
  )
    return text

  const parsed = ranges
    ? undefined
    : maskJavaScriptLiterals(text, false, normalizeSourceLineEndings)
  if (parsed !== undefined) return parsed
  if (!hasQuotedText && !ranges) return text

  const parts: string[] = []
  const hasPythonDelimiter =
    hasQuotedText && (text.includes('"""') || text.includes("'''"))
  const checkHtmlComments = hasPythonDelimiter && text.includes('<!--')
  let htmlCommentEnd = 0
  const regexScanState: RegexScanState = { failedAmbiguousRegexLineEnd: -1 }
  const blockCommentCloses = new Map<number, number>()
  let controlFlowHeaderCloses: ReadonlySet<number> | undefined
  let copiedThrough = 0
  let index = 0
  let code = false
  let hadConfirmedCode = false
  let statementStart = true
  let bracedStatement = false
  let pendingBodyStart: number | undefined
  let afterExpression = false
  let operandExpected = false
  let adjacentLiterals = false
  let delimiterDepth = 0
  let lastCodeCharacter = ''
  let lineStart = 0
  let lineEnd = sourceLineEnd(text, 0)
  let lineHasCode = false
  let lineFirstNonWhitespace: number | undefined
  let lineControlFlowHeaderCloses: ReadonlySet<number> | undefined
  let headerCloseIterator: IterableIterator<number> | undefined
  let nextHeaderClose: IteratorResult<number> | undefined
  const mask = (start: number, end: number): string =>
    text.slice(start, end).replace(/[^\r\n]/g, ' ')

  while (index < text.length) {
    while (lineEnd < index) {
      lineStart = lineEnd + 1
      lineEnd = sourceLineEnd(text, lineStart)
      lineHasCode = false
      lineFirstNonWhitespace = undefined
      lineControlFlowHeaderCloses = undefined
    }
    if (hasPythonDelimiter && index === lineStart && index >= htmlCommentEnd) {
      const literal = pythonMultilineAssignmentLiteral(text, lineStart, lineEnd)
      if (literal) {
        ranges?.push(literal)
        parts.push(
          text.slice(copiedThrough, literal.start),
          maskPythonLiteral(text.slice(literal.start, literal.end)),
        )
        copiedThrough = literal.end
        index = literal.end
        continue
      }
    }
    const character = text[index]
    if (character === '\n' || character === '\r') {
      code =
        code &&
        (delimiterDepth > 0 ||
          (pendingBodyStart !== undefined && index < pendingBodyStart) ||
          afterExpression ||
          /[=,:?+\-*/\\|&([{]/.test(lastCodeCharacter))
      statementStart = !code
      index += 1
      continue
    }
    if (/\s/.test(character)) {
      index += 1
      continue
    }
    if (character === '/' && text[index + 1] === '*') {
      const close = matchingBlockCommentClose(text, index, blockCommentCloses)
      ranges?.push({ start: index, end: close < 0 ? text.length : close + 2 })
      if (close < 0) break
      index = close + 2
      continue
    }
    if (character === '/' && text[index + 1] === '/') {
      const uriEnd = uriAuthorityTokenEnd(text, index)
      if (uriEnd === undefined)
        ranges?.push({ start: index, end: sourceLineEnd(text, index + 2) })
      index = uriEnd ?? sourceLineEnd(text, index + 2)
      continue
    }
    if (
      (character === '#' || character === '-') &&
      sourceLineCommentShellEnd(text, index, lineEnd) !== index &&
      !(
        statementStart &&
        preprocessorDirectiveAfterBlockCommentPattern.test(
          text.slice(index, lineEnd),
        )
      )
    ) {
      ranges?.push({ start: index, end: lineEnd })
      index = lineEnd
      continue
    }
    if (pendingBodyStart !== undefined && index >= pendingBodyStart) {
      pendingBodyStart = undefined
    }
    if (afterExpression) {
      if (character === '!' && text[index + 1] !== '=') {
        index += 1
        continue
      }
      const continuesExpression =
        /[.[({`=,+\-*/%&|^<>?:]/.test(character) ||
        (adjacentLiterals &&
          /^(?:(?:u8|L|u|U|b)?['"]|(?:u8R|uR|UR|LR|R)")/.test(
            text.slice(index, lineEnd),
          )) ||
        /^(?:as|satisfies|instanceof|in)\b/.test(text.slice(index, lineEnd))
      afterExpression = false
      if (!continuesExpression) {
        code = false
        statementStart = true
      }
    }
    if (statementStart) {
      let candidate = text.slice(index, lineEnd)
      code = looksLikeConfirmedCodeAfterBlockComment(candidate)
      if (!code && hadConfirmedCode) {
        const line = text.slice(lineStart, lineEnd)
        if (lineControlFlowHeaderCloses === undefined) {
          controlFlowHeaderCloses ??= controlFlowHeaderCloseIndexes(
            text,
            blockCommentCloses,
          )
          headerCloseIterator ??= controlFlowHeaderCloses.values()
          nextHeaderClose ??= headerCloseIterator.next()
          const closes = new Set<number>()
          // A line may begin with the closing delimiter of an earlier literal.
          while (!nextHeaderClose.done && nextHeaderClose.value < lineEnd) {
            if (nextHeaderClose.value >= lineStart)
              closes.add(nextHeaderClose.value - lineStart)
            nextHeaderClose = headerCloseIterator.next()
          }
          lineControlFlowHeaderCloses = closes
        }
        const semicolon = firstTopLevelSemicolonOutsideStrings(
          line,
          index - lineStart,
          lineControlFlowHeaderCloses,
        )
        if (semicolon !== undefined) {
          candidate = text.slice(index, lineStart + semicolon + 1)
        }
        code = looksLikeCodeAfterConfirmedCode(candidate)
        if (!code && semicolon !== undefined) {
          index = lineStart + semicolon + 1
          continue
        }
      }
      bracedStatement =
        code && bracedDeclarationAfterBlockCommentPattern.test(candidate)
      const keywordBody = code ? controlFlowKeywordBody(text, index) : undefined
      if (
        code &&
        !bracedStatement &&
        (controlFlowHeaderOpenIndex(text, index) !== undefined || keywordBody)
      ) {
        controlFlowHeaderCloses ??= controlFlowHeaderCloseIndexes(
          text,
          blockCommentCloses,
        )
        const bodyStart =
          controlFlowHeaderChainBodyStart(
            text,
            index,
            controlFlowHeaderCloses,
            blockCommentCloses,
          ) ?? keywordBody?.start
        pendingBodyStart =
          bodyStart === undefined
            ? undefined
            : codeStartAfterBlockComments(text, bodyStart, blockCommentCloses)
        while (
          pendingBodyStart !== undefined &&
          pendingBodyStart < text.length
        ) {
          if (
            text.startsWith('//', pendingBodyStart) &&
            uriAuthorityTokenEnd(text, pendingBodyStart) === undefined
          ) {
            pendingBodyStart = codeStartAfterBlockComments(
              text,
              sourceLineEnd(text, pendingBodyStart + 2),
              blockCommentCloses,
            )
            continue
          }
          const nestedBodyStart = controlFlowHeaderChainBodyStart(
            text,
            pendingBodyStart,
            controlFlowHeaderCloses,
            blockCommentCloses,
          )
          if (
            nestedBodyStart === undefined ||
            nestedBodyStart <= pendingBodyStart
          )
            break
          pendingBodyStart = codeStartAfterBlockComments(
            text,
            nestedBodyStart,
            blockCommentCloses,
          )
        }
        bracedStatement =
          pendingBodyStart !== undefined && text[pendingBodyStart] === '{'
      }
      adjacentLiterals =
        code &&
        cFamilyPointerDeclarationAfterBlockCommentPattern.test(candidate)
      operandExpected =
        code &&
        !(
          codeDeclarationAfterBlockCommentPattern.test(candidate) ||
          cFamilyPointerDeclarationAfterBlockCommentPattern.test(candidate) ||
          namespaceCodeAfterBlockCommentPattern.test(candidate) ||
          moduleStatementAfterBlockCommentPattern.test(candidate)
        )
      hadConfirmedCode = code
      statementStart = false
    }
    if (!code) {
      // A Python-looking assignment inside an HTML comment is still comment
      // text. Keep scanning it normally, but do not open Python literals there.
      const segmentEnd =
        index < htmlCommentEnd ? Math.min(htmlCommentEnd, lineEnd) : lineEnd
      const marker =
        checkHtmlComments && index >= htmlCommentEnd ? /\/[/*]|<!--/ : /\/[/*]/
      const comment = marker.exec(text.slice(index, segmentEnd))
      if (comment?.[0] === '<!--') {
        const start = index + comment.index
        index = start + 4
        htmlCommentEnd = commentEndAt(text, start) ?? 0
        continue
      }
      index = comment ? index + comment.index : segmentEnd
      continue
    }
    const decrement =
      character === '-' ? sourceDecrementKind(text, index, lineEnd) : undefined
    if (decrement) {
      lastCodeCharacter = decrement === 'prefix' ? '=' : ')'
      operandExpected = decrement === 'prefix'
      afterExpression = decrement === 'postfix' && delimiterDepth === 0
      lineHasCode = true
      index += 2
      continue
    }
    if (/[$A-Z_a-z]/.test(character)) {
      let end = index + 1
      while (end < text.length && /[$\w]/.test(text[end])) end += 1
      const word = text.slice(index, end)
      const keyword =
        !hasMemberAccessPrefix(text, index) &&
        !hasEscapedIdentifierPrefix(text, index)
      let quote = end
      while (text[quote] === '#') quote += 1
      const literalPrefix =
        /['"]/.test(text[quote] || '') &&
        (rawQuotedContentEnd(text, quote) !== undefined ||
          hasCharacterLiteralPrefix(text, quote))
      if (
        keyword &&
        /^(?:const|let|var|function|class|interface|namespace|type|export|import|declare|public|private|protected|static|abstract|readonly|package|using)$/.test(
          word,
        )
      ) {
        operandExpected = false
      } else if (
        keyword &&
        (regexPrefixKeywords.has(word) ||
          /^(?:new|extends|from|default|as|satisfies)$/.test(word))
      ) {
        operandExpected = true
      } else if (keyword && controlFlowHeaderKeywords.has(word)) {
        operandExpected = false
      } else if (operandExpected && !literalPrefix) {
        afterExpression = delimiterDepth === 0
        operandExpected = false
      }
      lastCodeCharacter = text[end - 1]
      lineHasCode = true
      index = end
      continue
    }
    if (
      operandExpected &&
      (/\d/.test(character) ||
        (character === '.' && /\d/.test(text[index + 1] || '')))
    ) {
      let end = index + 1
      while (
        end < text.length &&
        (/[\w.]/.test(text[end]) ||
          (/[+-]/.test(text[end]) &&
            /[eEpP]/.test(text[end - 1]) &&
            /\d/.test(text[end + 1] || '')))
      )
        end += 1
      afterExpression = delimiterDepth === 0
      operandExpected = false
      lastCodeCharacter = text[end - 1]
      lineHasCode = true
      index = end
      continue
    }
    if (character === "'" || character === '"' || character === '`') {
      if (character === "'" && isNonStringApostrophe(text, index)) {
        index += 1
        continue
      }
      controlFlowHeaderCloses ??= controlFlowHeaderCloseIndexes(
        text,
        blockCommentCloses,
      )
      const comments: SourceCommentRange[] = []
      const raw = rawQuotedContentRange(text, index)
      const end =
        raw?.end ??
        quotedContentEnd(
          text,
          index,
          controlFlowHeaderCloses,
          undefined,
          comments,
          blockCommentCloses,
        )
      if (end < 0) break
      const start = raw?.start ?? index
      ranges?.push({ start, end: end + 1 })
      if (raw && lineFirstNonWhitespace === undefined) {
        lineFirstNonWhitespace = lineStart
        while (
          lineFirstNonWhitespace < lineEnd &&
          /\s/.test(text[lineFirstNonWhitespace])
        ) {
          lineFirstNonWhitespace += 1
        }
      }
      const hasCode = raw
        ? (lineFirstNonWhitespace ?? start) < start
        : lineHasCode
      const placeholder = hasCode
        ? /[\r\n]/.test(text[start + 1])
          ? '$'
          : '""'
        : ' '
      // Keep an operand in same-line expressions without adding standalone text.
      parts.push(text.slice(copiedThrough, start), placeholder)
      let maskedThrough = start + placeholder.length
      // Preserve real interpolation comments at their original source offsets.
      for (const comment of comments) {
        parts.push(
          mask(maskedThrough, comment.start),
          text.slice(comment.start, comment.end),
        )
        maskedThrough = comment.end
      }
      parts.push(mask(maskedThrough, end + 1))
      copiedThrough = end + 1
      index = end + 1
      lastCodeCharacter = character
      afterExpression = delimiterDepth === 0
      operandExpected = false
      continue
    }
    if (character === '/') {
      controlFlowHeaderCloses ??= controlFlowHeaderCloseIndexes(
        text,
        blockCommentCloses,
      )
      const end = recognizedRegexLiteralEnd(
        text,
        index,
        controlFlowHeaderCloses,
        regexScanState,
        blockCommentCloses,
      )
      if (end !== undefined) {
        if (end < 0) break
        index = end + 1
        lastCodeCharacter = '/'
        lineHasCode = true
        afterExpression = delimiterDepth === 0
        operandExpected = false
        continue
      }
    }
    if (/[([{]/.test(character)) delimiterDepth += 1
    if (/[.=[({,:?+\-*/%&|^!~<>]/.test(character)) operandExpected = true
    if (/[)\]}]/.test(character)) {
      delimiterDepth = Math.max(0, delimiterDepth - 1)
    }
    if (
      delimiterDepth === 0 &&
      (character === ';' || (character === '}' && bracedStatement))
    ) {
      code = false
      statementStart = true
      bracedStatement = false
      pendingBodyStart = undefined
      afterExpression = false
    } else if (
      delimiterDepth === 0 &&
      /[)\]}]/.test(character) &&
      !(character === ')' && controlFlowHeaderCloses?.has(index))
    ) {
      afterExpression = true
      operandExpected = false
    } else if (character === ')' && controlFlowHeaderCloses?.has(index)) {
      operandExpected = true
    }
    lastCodeCharacter = character
    lineHasCode = true
    index += 1
  }

  if (parts.length === 0) return text
  parts.push(text.slice(copiedThrough))
  const masked = parts.join('')
  // Legacy literal masking can make other source languages parseable as JS.
  return !ranges && masked !== text && hasRestrictiveSourceWord(masked)
    ? (maskJavaScriptLiterals(masked) ?? masked)
    : masked
}

function splitOutsideStrings(content: string): string[] | undefined {
  const segments: string[] = []
  const controlFlowHeaderCloses = controlFlowHeaderCloseIndexes(content)
  const regexScanState: RegexScanState = { failedAmbiguousRegexLineEnd: -1 }
  const delimiters: string[] = []
  let start = 0
  for (let index = 0; index < content.length; index += 1) {
    const character = content[index]
    if (character === "'" || character === '"' || character === '`') {
      if (character === "'" && isNonStringApostrophe(content, index)) continue
      const end = quotedContentEnd(content, index, controlFlowHeaderCloses)
      if (end < 0) return undefined
      index = end
    } else if (character === '/' && content[index + 1] === '/') {
      const uriEnd = uriAuthorityTokenEnd(content, index)
      index = uriEnd === undefined ? content.length : uriEnd - 1
    } else if (character === '/' && content[index + 1] === '*') {
      const closeIndex = matchingBlockCommentClose(content, index)
      if (closeIndex < 0) return undefined
      index = closeIndex + 1
    } else if (character === '/') {
      const end = recognizedRegexLiteralEnd(
        content,
        index,
        controlFlowHeaderCloses,
        regexScanState,
      )
      if (end !== undefined) {
        if (end < 0) return undefined
        index = end
      }
    } else if (/[([{]/.test(character || '')) {
      delimiters.push(character)
    } else if (/[)\]}]/.test(character || '')) {
      const opening = delimiters.pop()
      if (
        (character === ')' && opening !== '(') ||
        (character === ']' && opening !== '[') ||
        (character === '}' && opening !== '{')
      )
        return undefined
    } else if (character === ';' && delimiters.length === 0) {
      const currentSegment = content.slice(start, index).trim()
      let nextStart = index + 1
      while (/\s/.test(content[nextStart] || '')) nextStart += 1
      if (
        controlFlowKeywordBody(currentSegment, 0)?.keyword === 'do' &&
        content.startsWith('while', nextStart) &&
        controlFlowHeaderOpenIndex(content, nextStart) !== undefined
      ) {
        continue
      }
      segments.push(content.slice(start, index))
      start = index + 1
    }
  }
  if (delimiters.length > 0) return undefined
  segments.push(content.slice(start))
  return segments
}

function licenseRelevantBlockCommentsInCode(
  content: string,
  end: number,
  controlFlowHeaderCloses: ReadonlySet<number>,
): string[] {
  const comments: string[] = []
  const regexScanState: RegexScanState = { failedAmbiguousRegexLineEnd: -1 }
  for (let index = 0; index < end; index += 1) {
    const character = content[index]
    if (character === "'" || character === '"' || character === '`') {
      if (character === "'" && isNonStringApostrophe(content, index)) continue
      const quotedEnd = quotedContentEnd(
        content,
        index,
        controlFlowHeaderCloses,
        comments,
      )
      if (quotedEnd < 0) break
      index = quotedEnd
    } else if (character === '/' && content[index + 1] === '/') {
      const uriEnd = uriAuthorityTokenEnd(content, index)
      if (uriEnd !== undefined) {
        index = uriEnd - 1
      } else {
        const newlineIndex = sourceLineEnd(content, index + 2)
        if (newlineIndex >= end) break
        index = newlineIndex
      }
    } else if (character === '/' && content[index + 1] === '*') {
      const segment = leadingBlockCommentSegment(content, index)
      if (!segment || segment.nextOffset > end) break
      if (
        isLicenseRelevantBlockCommentTrailing(segment.content) ||
        hasNegatedLicenseGrant(segment.content)
      ) {
        comments.push(segment.content)
      }
      index = segment.nextOffset - 1
    } else if (character === '/') {
      const regexEnd = recognizedRegexLiteralEnd(
        content,
        index,
        controlFlowHeaderCloses,
        regexScanState,
      )
      if (regexEnd !== undefined) {
        if (regexEnd < 0 || regexEnd >= end) break
        index = regexEnd
      }
    }
  }
  return comments
}

function looksLikeCodeAfterConfirmedCode(content: string): boolean {
  return (
    looksLikeSimpleCodeAfterBlockComment(content) ||
    looksLikeBareCodeCall(content) ||
    bareCodeAssignmentAfterConfirmedCodePattern.test(content) ||
    terminalCodeAfterConfirmedCodePattern.test(content.replace(/;\s*$/, ''))
  )
}

function bareDashCompactLicenseContentStart(
  content: string,
): number | undefined {
  const match = /^(?:([$A-Z_a-z][\w$]*)\s+)?--+\s*/.exec(content)
  if (
    match?.[1] &&
    /^(?:await|break|case|const|continue|default|do|else|for|if|let|new|return|throw|var|while|yield)$/i.test(
      match[1],
    )
  ) {
    return undefined
  }
  if (!match || !startsCompactLicenseMarker(content.slice(match[0].length))) {
    return undefined
  }
  return match[0].length
}

function stripLikelyCodeAfterBlockComment(content: string): string {
  const segments = splitOutsideStrings(content)
  if (!segments) return content
  interface CodeSegmentMatch {
    prefix: string
    trailing: string
  }
  const directCodeMatch = (candidate: string): CodeSegmentMatch | undefined => {
    const bareDashContentStart = bareDashCompactLicenseContentStart(candidate)
    if (bareDashContentStart !== undefined) {
      return {
        prefix: '',
        trailing: candidate
          .slice(bareDashContentStart)
          .replace(/;\s*$/, '')
          .trim(),
      }
    }
    const controlFlowHeaderCloses = controlFlowHeaderCloseIndexes(candidate)
    const controlFlowEnd = controlFlowCodeEnd(candidate)
    if (controlFlowEnd !== undefined) {
      const internalComments = licenseRelevantBlockCommentsInCode(
        candidate,
        controlFlowEnd,
        controlFlowHeaderCloses,
      )
      const trailingWithShell = candidate
        .slice(controlFlowEnd)
        .replace(/^;\s*/, '')
        .trim()
      const contentStart = trailingLineCommentShellEnd(trailingWithShell, 0)
      const trailing = trailingWithShell.slice(contentStart).trim()
      const hasCommentShell =
        contentStart > 0 || trailingWithShell.startsWith('/*')
      if (
        isLicenseRelevantBlockCommentTrailing(trailing) ||
        (!hasCommentShell &&
          trailing &&
          !looksLikeCodeAfterConfirmedCode(trailing))
      ) {
        internalComments.push(trailing)
      }
      return {
        prefix: '',
        trailing: internalComments.join(' '),
      }
    }
    if (looksLikeSimpleCodeAfterBlockComment(candidate)) {
      const isBracedDeclaration =
        bracedDeclarationAfterBlockCommentPattern.test(candidate)
      const bracedEnd = isBracedDeclaration
        ? firstTopLevelBracedCodeEnd(candidate, controlFlowHeaderCloses)
        : undefined
      if (isBracedDeclaration && bracedEnd === undefined) return undefined
      const internalComments = licenseRelevantBlockCommentsInCode(
        candidate,
        candidate.length,
        controlFlowHeaderCloses,
      )
      const postfixUpdateMatch =
        barePostfixUpdateAfterBlockCommentPattern.exec(candidate)
      const trailingStart = licenseRelevantTrailingStart(
        candidate,
        postfixUpdateMatch?.[0].length ?? 1,
      )
      if (trailingStart !== undefined) {
        const codePrefix = candidate.slice(0, trailingStart.shellStart).trim()
        const trailing = candidate
          .slice(trailingStart.contentStart)
          .replace(/;\s*$/, '')
          .trim()
        const isExportedIdentifier =
          /\bexport\s+default$/i.test(codePrefix) &&
          /^[$A-Z_a-z][\w$]*$/.test(trailing)
        if (
          looksLikeSimpleCodeAfterBlockComment(codePrefix) &&
          !isExportedIdentifier
        ) {
          internalComments.push(trailing)
          return { prefix: '', trailing: internalComments.join(' ') }
        }
      }
      if (bracedEnd !== undefined) {
        const trailingWithShell = candidate
          .slice(bracedEnd)
          .replace(/^;\s*/, '')
          .replace(/;\s*$/, '')
          .trim()
        const contentStart = trailingLineCommentShellEnd(trailingWithShell, 0)
        const hasCommentShell =
          contentStart > 0 || trailingWithShell.startsWith('/*')
        if (
          !hasCommentShell &&
          trailingWithShell &&
          (normalizedLicenseBridge(trailingWithShell) !== undefined ||
            !looksLikeCodeAfterConfirmedCode(trailingWithShell))
        ) {
          internalComments.push(trailingWithShell)
        }
      }
      return { prefix: '', trailing: internalComments.join(' ') }
    }
    return undefined
  }
  const segmentCodeMatch = (
    segment: string,
    index: number,
    followsConfirmedCode: boolean,
  ): CodeSegmentMatch | undefined => {
    const candidate = segment.trim() + (index < segments.length - 1 ? ';' : '')
    if (followsConfirmedCode) {
      const contentStart = trailingLineCommentShellEnd(candidate, 0)
      const trailing = candidate.slice(contentStart).replace(/;\s*$/, '').trim()
      if (
        contentStart > 0 &&
        (isCompactLicenseMarkerShell(candidate, 0, contentStart) ||
          isLicenseRelevantBlockCommentTrailing(trailing) ||
          hasNegatedLicenseGrant(trailing))
      ) {
        return { prefix: '', trailing }
      }
      if (
        contentStart === 0 &&
        candidate.startsWith('#') &&
        !preprocessorDirectiveAfterBlockCommentPattern.test(candidate)
      ) {
        return { prefix: '', trailing: '' }
      }
    }
    const directMatch = directCodeMatch(candidate)
    if (directMatch) return directMatch
    const bridge = normalizedLicenseBridge(candidate.replace(/;\s*$/, ''))
    if (followsConfirmedCode && bridge !== undefined) {
      return { prefix: bridge, trailing: '' }
    }
    if (followsConfirmedCode && looksLikeBareCodeCall(candidate)) {
      const internalComments = licenseRelevantBlockCommentsInCode(
        candidate,
        candidate.length,
        controlFlowHeaderCloseIndexes(candidate),
      )
      return { prefix: '', trailing: internalComments.join(' ') }
    }

    let boundary = 0
    for (let tokenCount = 0; tokenCount < 8; tokenCount += 1) {
      while (
        boundary < candidate.length &&
        !/\s/.test(candidate[boundary] || '')
      ) {
        boundary += 1
      }
      while (
        boundary < candidate.length &&
        /\s/.test(candidate[boundary] || '')
      ) {
        boundary += 1
      }
      if (boundary >= candidate.length) break

      const prefix = candidate.slice(0, boundary).trim()
      if (normalizedLicenseBridge(prefix) !== undefined) {
        const bridgedMatch = directCodeMatch(candidate.slice(boundary))
        if (bridgedMatch) return { ...bridgedMatch, prefix }
      }
    }
    return undefined
  }
  let hasConfirmedCode = false
  const codeMatches = segments.map((segment, index) => {
    const match = segmentCodeMatch(segment, index, hasConfirmedCode)
    if (match) hasConfirmedCode = true
    return match
  })
  const firstCodeIndex = codeMatches.findIndex((match) => match !== undefined)
  if (firstCodeIndex < 0) return content

  const keptSegments: string[] = []
  const prefix = segments.slice(0, firstCodeIndex).join(';').trim()
  if (prefix) keptSegments.push(prefix)
  const firstMatch = codeMatches[firstCodeIndex]
  if (firstMatch?.prefix) keptSegments.push(firstMatch.prefix)
  if (firstMatch?.trailing) keptSegments.push(firstMatch.trailing)
  let hasKeptLicenseRelevantSegment = keptSegments.some((segment) =>
    isLicenseRelevantBlockCommentTrailing(segment),
  )
  const keepSegment = (segment: string, isLicenseRelevant?: boolean): void => {
    keptSegments.push(segment)
    if (
      !hasKeptLicenseRelevantSegment &&
      (isLicenseRelevant ?? isLicenseRelevantBlockCommentTrailing(segment))
    ) {
      hasKeptLicenseRelevantSegment = true
    }
  }
  for (let index = firstCodeIndex + 1; index < segments.length; index += 1) {
    const segment = segments[index].trim()
    const match = codeMatches[index]
    if (match?.prefix) keepSegment(match.prefix)
    if (match?.trailing) keepSegment(match.trailing)
    const blockComment = singleLineBlockCommentShellContent(segment)
    if (!match && blockComment !== undefined) {
      const trailing = blockComment.content.trim()
      const isLicenseRelevant = isLicenseRelevantBlockCommentTrailing(trailing)
      if (isLicenseRelevant || hasNegatedLicenseGrant(trailing)) {
        keepSegment(trailing, isLicenseRelevant)
      } else if (hasKeptLicenseRelevantSegment) {
        keptSegments.push(segment)
      }
      continue
    }
    const lineCommentContentStart = trailingLineCommentShellEnd(segment, 0)
    if (!match && lineCommentContentStart > 0) {
      const trailing = segment.slice(lineCommentContentStart).trim()
      if (isLicenseRelevantBlockCommentTrailing(trailing)) {
        keepSegment(trailing, true)
      }
      continue
    }
    if (
      !match &&
      segment &&
      !bareCodeAssignmentAfterConfirmedCodePattern.test(segment)
    ) {
      const isLicenseRelevant = isLicenseRelevantBlockCommentTrailing(segment)
      if (isLicenseRelevant || !looksLikeCodeAfterConfirmedCode(segment)) {
        keepSegment(segment, isLicenseRelevant)
      }
    }
  }
  return keptSegments.join(' ')
}

function lineCommentStartOutsideQuotedContent(
  content: string,
  start: number,
  controlFlowHeaderCloses = controlFlowHeaderCloseIndexes(content),
): number | undefined {
  const regexScanState: RegexScanState = { failedAmbiguousRegexLineEnd: -1 }
  for (let index = start; index < content.length - 1; index += 1) {
    const character = content[index]
    if (character === "'" || character === '"' || character === '`') {
      if (character === "'" && isNonStringApostrophe(content, index)) continue
      const end = quotedContentEnd(content, index, controlFlowHeaderCloses)
      if (end < 0) return undefined
      index = end
    } else if (trailingLineCommentShellEnd(content, index) !== index) {
      const uriEnd = uriAuthorityTokenEnd(content, index)
      if (uriEnd === undefined) return index
      index = uriEnd - 1
    } else if (character === '/' && content[index + 1] === '*') {
      const closeIndex = matchingBlockCommentClose(content, index)
      if (closeIndex < 0) return undefined
      index = closeIndex + 1
    } else if (character === '/') {
      const end = recognizedRegexLiteralEnd(
        content,
        index,
        controlFlowHeaderCloses,
        regexScanState,
      )
      if (end !== undefined) {
        if (end < 0) return undefined
        index = end
      }
    }
  }
  return undefined
}

function preprocessorLicenseTrailing(content: string): string {
  const directive =
    /^#\s*(define|elif|else|endif|if|ifdef|ifndef|include|pragma)\b/i.exec(
      content,
    )
  if (!directive) return ''

  const lineCommentStart = lineCommentStartOutsideQuotedContent(
    content,
    directive[0].length,
  )
  if (lineCommentStart !== undefined) {
    const comment = content
      .slice(lineCommentStart)
      .replace(trailingLineCommentShellPattern, '')
      .trim()
    if (isLicenseRelevantBlockCommentTrailing(comment)) return comment
    content = content.slice(0, lineCommentStart)
  }

  const name = directive[1].toLowerCase()
  let searchStart = directive[0].length
  if (name === 'include') {
    searchStart = preprocessorIncludeOperandEnd(content, 0) ?? searchStart
  } else if (/^(?:define|ifdef|ifndef|pragma)$/.test(name)) {
    while (/\s/.test(content[searchStart] || '')) searchStart += 1
    while (/[$\w]/.test(content[searchStart] || '')) searchStart += 1
    if (name === 'define' && content[searchStart] === '(') {
      let depth = 1
      for (searchStart += 1; searchStart < content.length; searchStart += 1) {
        if (content[searchStart] === '(') depth += 1
        if (content[searchStart] === ')') depth -= 1
        if (depth === 0) {
          searchStart += 1
          break
        }
      }
    }
  }

  const trailingStart = licenseRelevantTrailingStart(content, searchStart)
  return trailingStart === undefined
    ? ''
    : content.slice(trailingStart.contentStart).trim()
}

function blockCommentTrailingContent(trailing: string): string {
  const trimmed = trailing.trim()
  if (!trimmed) return ''
  if (/^[;*]+$/.test(trimmed)) return ''
  if (preprocessorDirectiveAfterBlockCommentPattern.test(trimmed)) {
    return preprocessorLicenseTrailing(trimmed)
  }

  const content = trimmed.replace(trailingLineCommentShellPattern, '')
  return stripLikelyCodeAfterBlockComment(content)
}

function leadingBlockCommentSegment(
  text: string,
  offset: number,
  blockCommentCloses?: Map<number, number>,
): { content: string; nextOffset: number } | undefined {
  if (
    text.length - offset < 4 ||
    text[offset] !== '/' ||
    text[offset + 1] !== '*'
  ) {
    return undefined
  }
  const closeIndex = matchingBlockCommentClose(text, offset, blockCommentCloses)
  if (closeIndex < 0) return undefined

  let start = offset + 2
  while (start < closeIndex && text[start] === '*') start += 1
  if (text[start] === '!') start += 1
  while (start < closeIndex && /\s/.test(text[start] || '')) start += 1

  let end = closeIndex
  while (end > start && text[end - 1] === '*') end -= 1
  while (end > start && /\s/.test(text[end - 1] || '')) end -= 1

  let nextOffset = closeIndex + 2
  while (nextOffset < text.length && /\s/.test(text[nextOffset] || '')) {
    nextOffset += 1
  }
  return {
    content: text.slice(start, end),
    nextOffset,
  }
}

function codeStartAfterOrdinaryBlockComments(
  text: string,
  start: number,
  cache?: Map<number, number>,
  blockCommentCloses?: Map<number, number>,
): number {
  let index = start
  const traversedOffsets: number[] = []
  while (index < text.length) {
    while (/\s/.test(text[index] || '')) index += 1
    const cached = cache?.get(index)
    if (cached !== undefined) {
      index = cached
      break
    }
    const segment = leadingBlockCommentSegment(text, index, blockCommentCloses)
    if (!segment || isLicenseRelevantBlockCommentTrailing(segment.content)) {
      break
    }
    traversedOffsets.push(index)
    index = segment.nextOffset
  }
  if (cache) {
    cache.set(start, index)
    for (const offset of traversedOffsets) cache.set(offset, index)
  }
  return index
}

function codeStartAfterBlockComments(
  text: string,
  start: number,
  blockCommentCloses?: Map<number, number>,
): number {
  let index = start
  while (index < text.length) {
    while (/\s/.test(text[index] || '')) index += 1
    const segment = leadingBlockCommentSegment(text, index, blockCommentCloses)
    if (!segment) return index
    index = segment.nextOffset
  }
  return index
}

function isLicenseBridgeBetweenBlockComments(content: string): boolean {
  return content
    .trim()
    .split(/\s+/)
    .every((rawToken) => {
      const token = stripTrailingParentheticalToken(
        rawToken.replace(/^[([]+|[\],;:.!?\u2026]+$/g, ''),
      )
        .replace(/\)+$/, '')
        .toLowerCase()
      return (
        /^(?:and|or|with)$/.test(token) ||
        shortLicenseMarkerPattern.test(token) ||
        lowercaseSpdxExceptionIds.has(token.toLowerCase())
      )
    })
}

function stripTrailingParentheticalToken(token: string): string {
  if (!token.endsWith(')')) return token
  const openIndex = token.lastIndexOf('(')
  if (openIndex < 0 || token.indexOf(')', openIndex + 1) !== token.length - 1) {
    return token
  }
  return token.slice(0, openIndex)
}

function normalizedLicenseBridge(content: string): string | undefined {
  const trimmed = content.trim()
  if (isLicenseBridgeBetweenBlockComments(trimmed)) return trimmed
  const withoutShell = trimmed.replace(lineCommentShellPattern, '')
  if (isLicenseBridgeBetweenBlockComments(withoutShell)) return withoutShell
  return undefined
}

function startsWithNamedPlaceholder(content: string, index: number): boolean {
  return /^(?:<[A-Za-z][A-Za-z0-9 _-]*>|\[[A-Za-z][A-Za-z0-9 _-]*\])/.test(
    content.slice(index),
  )
}

function startsAffirmativeLicenseGrant(
  content: string,
  index: number,
): boolean {
  if (
    !/^(?:(?:distributed|released)\s+under|licensed\s+(?:by|under))\b/i.test(
      content.slice(index),
    )
  ) {
    return false
  }
  return !hasNearbyNegation(content, index)
}

function hasNearbyNegation(content: string, index: number): boolean {
  return /\bnot(?:\s+\w+){0,2}\s+$/i.test(
    content.slice(Math.max(0, index - 32), index),
  )
}

function startsExplicitLicenseReference(
  content: string,
  index: number,
): boolean {
  if (hasNearbyNegation(content, index)) return false
  if (startsLicenseMarkerReference(content, index)) return true
  return /^(?:(?:the\s+)?licen[cs]es?(?=\s*(?:$|[.:;](?:\s|$)))|(?:the\s+)?licen[cs]e\s+(?:agreements?|applies\b|files?|for\b|governs\b|notices?|terms?)|see\s+(?:the\s+)?licen[cs]e\b|under\s+(?:(?:the\s+)?terms\s+of\s+)?(?:this|the)\s+licen[cs]e\b|(?:this\s+)?(?:program|project|software|work)\s+is\s+licensed\b)/i.test(
    content.slice(index),
  )
}

function startsBareLicenseCodeOperand(content: string, index: number): boolean {
  if (!/^licen[cs]e\s*;?\s*$/i.test(content.slice(index))) return false
  return /(?:[=(:,]|\b(?:return|throw))\s*$/i.test(content.slice(0, index))
}

function startsLicenseMarkerReference(content: string, index: number): boolean {
  const match = /^(?:the\s+)?licen[cs]e\s+([A-Z0-9][A-Z0-9.+-]*)/i.exec(
    content.slice(index),
  )
  return Boolean(
    match && shortLicenseMarkerPattern.test(match[1].toLowerCase()),
  )
}

function hasExplicitLicenseReference(content: string): boolean {
  for (const match of content.matchAll(/\b[A-Z_a-z]+/g)) {
    if (startsExplicitLicenseReference(content, match.index || 0)) return true
  }
  return false
}

function normalizedLicenseTitleText(content: string): string {
  return content
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function startsNamedLicenseTitle(content: string, index: number): boolean {
  const firstWord = /^[A-Z_a-z0-9]+/.exec(content.slice(index))?.[0]
  if (!firstWord) return false
  const titles = namedLicenseTitlesByFirstWord.get(firstWord.toLowerCase())
  if (!titles) return false

  const candidate = normalizedLicenseTitleText(
    content.slice(index, index + maximumNamedLicenseTitleLength + 16),
  )
  return titles.some(
    (title) => candidate === title || candidate.startsWith(title + ' '),
  )
}

function hasNamedLicenseTitle(content: string): boolean {
  for (const match of content.matchAll(/\b[A-Z_a-z0-9]+/g)) {
    if (startsNamedLicenseTitle(content, match.index || 0)) return true
  }
  return false
}

function hasAffirmativeLicenseGrant(content: string): boolean {
  for (const match of content.matchAll(
    /\b(?:(?:distributed|released)\s+under|licensed\s+(?:by|under))\b/gi,
  )) {
    if (startsAffirmativeLicenseGrant(content, match.index || 0)) return true
  }
  return false
}

function hasNegatedLicenseGrant(content: string): boolean {
  for (const match of content.matchAll(
    /\b(?:(?:distributed|released)\s+under|licensed\s+(?:by|under))\b/gi,
  )) {
    if (hasNearbyNegation(content, match.index || 0)) return true
  }
  return false
}

function hasRestrictiveLicenseStatement(content: string): boolean {
  for (const match of content.matchAll(restrictiveLicenseStatementPattern)) {
    if (!hasNearbyNegation(content, match.index || 0)) return true
  }
  return false
}

function isPlainPermissionCommentStatement(statement: string): boolean {
  const text = statement.trim()
  return !text || plainPermissionCommentStatementPattern.test(text)
}

// Only relevance analysis sees this projection; original comments stay untouched.
function normalizePermissionCommentParentheses(content: string): string {
  const qualifiers = content.matchAll(/(?:^|[^\w-])only(?![\w-])/gi)
  // Multiple conditions stay opaque, bounding projection to one purpose phrase.
  if (
    qualifiers.next().done ||
    !qualifiers.next().done ||
    permissionCommentOpaqueContextPattern.test(content)
  )
    return content
  const pattern = new RegExp(parenthesizedOnlyPurposePattern, 'gi')
  const exclusions: Array<[number, number]> = []
  for (
    let match = pattern.exec(content);
    match;
    match = pattern.exec(content)
  ) {
    if (match.index > 0 && /[\w-]/.test(content[match.index - 1])) continue
    const prefix = content
      .slice(0, match.index)
      .trim()
      .replace(/(?:^|[\s,])(?:and|but|however|yet)\s*,?$/i, '')
      .trim()
      .replace(/,$/, '')
    if (
      !prefix.split(/[.!?](?=\s|$)|;/).every(isPlainPermissionCommentStatement)
    )
      return content
    const opening = match[1] ? content.indexOf('(', match.index) : undefined
    let wrapperClose: number | undefined
    if (opening !== undefined) {
      wrapperClose = parenthesizedCodeClose(
        content,
        opening,
        noControlFlowHeaderCloses,
      )
      if (wrapperClose === undefined) return content
    }

    const ranges: Array<[number, number]> = []
    if (opening !== undefined) ranges.push([opening, opening + 1])
    let cursor = match.index + match[0].length
    while (/\s/.test(content[cursor] || '')) cursor += 1
    let opaqueAside = false
    let wrapperClosed = wrapperClose === undefined
    while (true) {
      if (cursor === wrapperClose) {
        ranges.push([cursor, cursor + 1])
        cursor += 1
        wrapperClosed = true
        while (/\s/.test(content[cursor] || '')) cursor += 1
        continue
      }
      if (content[cursor] !== '(') break
      const close = parenthesizedCodeClose(
        content,
        cursor,
        noControlFlowHeaderCloses,
      )
      if (close === undefined) return content
      const aside = content.slice(cursor + 1, close).trim()
      if (!permissionCommentNeutralAsidePattern.test(aside)) {
        opaqueAside = true
        cursor = close + 1
        break
      }
      ranges.push([cursor, close + 1])
      cursor = close + 1
      while (/\s/.test(content[cursor] || '')) cursor += 1
    }
    pattern.lastIndex = Math.max(cursor, (wrapperClose ?? -1) + 1)
    if (opaqueAside || !wrapperClosed) continue
    if (ranges.length === 0) continue
    const [continuation = '', ...following] = content
      .slice(cursor)
      .split(/[.!?](?=\s|$)|;/)
    if (!following.every(isPlainPermissionCommentStatement)) return content
    // An implementation prefix alone cannot make later conditions discardable.
    if (
      /\w/.test(continuation) &&
      !permissionCommentImplementationContinuationPattern.test(continuation)
    )
      continue
    exclusions.push(...ranges)
  }
  if (exclusions.length === 0) return content
  const parts: string[] = []
  let copiedThrough = 0
  for (const [start, end] of exclusions) {
    parts.push(content.slice(copiedThrough, start))
    parts.push(content.slice(start, end).replace(/[^\r\n\u2028\u2029]/g, ' '))
    copiedThrough = end
  }
  parts.push(content.slice(copiedThrough))
  return parts.join('')
}

function hasLicenseRelevantPermissionComment(content: string): boolean {
  if (content.includes('(') && /\bonly\b/i.test(content)) {
    content = normalizePermissionCommentParentheses(content)
  }
  const hasPermission = passivePermissionCommentPattern.test(content)
  if (!hasPermission && !/\bonly\b/i.test(content)) return false
  const permissionPattern = hasPermission
    ? new RegExp(passivePermissionCommentPattern, 'gi')
    : undefined
  for (const statement of content.split(/[.!?](?=\s|$)|;/)) {
    if (
      standalonePermissionCommentLimitPattern.test(
        statement.replace(permissionCommentContinuationPattern, ''),
      )
    )
      return true
    if (!permissionPattern) continue
    for (const permission of statement.matchAll(permissionPattern)) {
      const suffix = statement.slice(permission.index + permission[0].length)
      const continuation = suffix.replace(
        permissionCommentContinuationPattern,
        '',
      )
      // Associate qualifiers with this predicate, not unrelated implementation notes.
      if (
        /(?:prohibited|forbidden)$/i.test(permission[0]) ||
        /(?:^|[^\w-])(?:no|not|never|neither|nor|only)(?![\w-])/i.test(
          permission[0],
        ) ||
        permissionCommentPrefixQualifierPattern.test(
          statement.slice(0, permission.index),
        ) ||
        permissionCommentSuffixQualifierPattern.test(suffix) ||
        (continuation !== suffix &&
          standalonePermissionCommentLimitPattern.test(continuation))
      )
        return true
    }
  }
  return false
}

function followsLicenseKeywordExpression(
  content: string,
  nextIndex: number,
): boolean {
  const nextCharacter = content[nextIndex] || ''
  if (nextCharacter === '.') {
    return /[$A-Z_a-z]/.test(content[nextIndex + 1] || '')
  }
  return /[=+\-*/%?&|^<>!([\]]/.test(nextCharacter)
}

function hasDeniedPositiveRightsComment(content: string): boolean {
  // Parse coordinated clauses separately: shared subject alternatives overlap.
  for (const sentence of content.split(/[.!?;]/)) {
    const prefix = deniedPositiveRightsCommentPrefixPattern.exec(sentence)
    if (!prefix) continue
    let body = sentence.slice(prefix.index + prefix[0].length).trim()
    if (prefix[1]) {
      const suffix = /\s+is\s+(?:false|incorrect|not\s+true)$/i.exec(body)
      if (!suffix) continue
      body = body.slice(0, suffix.index)
    }
    if (
      body
        .split(/(?:,\s*|\s+)(?:and|or)\s+/i)
        .every((clause) =>
          positiveRightsCommentClausePattern.test(clause.trim()),
        )
    )
      return true
  }
  return false
}

function hasLicenseRelevantRightsComment(content: string): boolean {
  const analysisContent = /[\u0080-\uffff]/.test(content)
    ? content.normalize('NFKC')
    : content
  if (licensedPurposeCommentPattern.test(analysisContent)) return true
  if (hasDeniedPositiveRightsComment(analysisContent)) return true
  for (const pattern of [
    activeRightsCommentPattern,
    passiveRightsCommentPattern,
  ]) {
    for (const match of analysisContent.matchAll(pattern)) {
      const predicate = match[0].replace(/\bnot\s+only\b/gi, ' ')
      if (
        (pattern === activeRightsCommentPattern && match[1]) ||
        /\b(?:not|never|cannot|can['\u2019]t|only)\b/i.test(predicate) ||
        permissionCommentRightsSuffixQualifierPattern.test(
          analysisContent.slice(match.index + match[0].length),
        )
      )
        return true
    }
  }
  if (
    !/\bonly\b/i.test(analysisContent) ||
    !/\b(?:may|can|must|shall)\b/i.test(analysisContent)
  )
    return false
  for (const pattern of modalPurposeCommentPatterns) {
    for (const match of analysisContent.matchAll(pattern)) {
      const statement = match[1]
        ? match[0].slice(0, -match[1].length)
        : match[0]
      if (/\bonly\b/i.test(statement.replace(/\bnot\s+only\b/gi, ' ')))
        return true
    }
  }
  return false
}

function isLicenseRelevantBlockCommentTrailing(content: string): boolean {
  if (normalizedLicenseBridge(content) !== undefined) return true
  if (stronglyLicenseRelevantBlockCommentTrailingPattern.test(content)) {
    return true
  }
  if (hasRestrictiveLicenseStatement(content)) return true
  if (hasLicenseRelevantPermissionComment(content)) return true
  if (hasLicenseRelevantRightsComment(content)) return true
  if (hasAffirmativeLicenseGrant(content)) return true
  if (hasNamedLicenseTitle(content)) return true
  if (hasExplicitLicenseReference(content)) return true

  for (const match of content.matchAll(
    /\b(?:conditions|copying|copyright|licen[cs]es?|permissions?|redistributions?|warranty)\b/gi,
  )) {
    const word = match[0].toLowerCase()
    let nextIndex = (match.index || 0) + match[0].length
    while (/\s/.test(content[nextIndex] || '')) nextIndex += 1
    if (
      (word === 'copyright' &&
        (/^\(c\)/i.test(content.slice(nextIndex, nextIndex + 3)) ||
          startsWithNamedPlaceholder(content, nextIndex))) ||
      (word === 'permission' &&
        /^\(s\)/i.test(content.slice(nextIndex, nextIndex + 3)))
    ) {
      return true
    }
    if (/^licen[cs]es?$/.test(word)) {
      if (/^(?:are|is)\s+granted\b/i.test(content.slice(nextIndex))) return true
      continue
    }
    if (!followsLicenseKeywordExpression(content, nextIndex)) {
      return true
    }
  }
  return false
}

interface LicenseRelevantTrailingStart {
  shellStart: number
  contentStart: number
}

function licenseRelevantTrailingStart(
  content: string,
  minimumStart = 0,
  controlFlowHeaderCloses = controlFlowHeaderCloseIndexes(content),
): LicenseRelevantTrailingStart | undefined {
  const regexScanState: RegexScanState = { failedAmbiguousRegexLineEnd: -1 }
  let delimiterDepth = 0
  for (let index = minimumStart; index < content.length; index += 1) {
    const character = content[index]
    if (character === "'" || character === '"' || character === '`') {
      if (character === "'" && isNonStringApostrophe(content, index)) continue
      const end = quotedContentEnd(content, index, controlFlowHeaderCloses)
      if (end < 0) return undefined
      index = end
      continue
    }
    const lineCommentContentStart = trailingLineCommentShellEnd(content, index)
    if (lineCommentContentStart !== index) {
      const uriEnd = uriAuthorityTokenEnd(content, index)
      if (uriEnd !== undefined) {
        index = uriEnd - 1
        continue
      }
      if (delimiterDepth > 0) return undefined
      const trailing = content.slice(lineCommentContentStart).trim()
      return isCompactLicenseMarkerShell(
        content,
        index,
        lineCommentContentStart,
      ) ||
        isLicenseRelevantBlockCommentTrailing(trailing) ||
        hasNegatedLicenseGrant(trailing)
        ? { shellStart: index, contentStart: lineCommentContentStart }
        : undefined
    }
    if (character === '/' && content[index + 1] === '*') {
      const closeIndex = matchingBlockCommentClose(content, index)
      if (closeIndex < 0) return undefined
      index = closeIndex + 1
      continue
    }
    if (character === '/') {
      const end = recognizedRegexLiteralEnd(
        content,
        index,
        controlFlowHeaderCloses,
        regexScanState,
      )
      if (end !== undefined) {
        if (end < 0) return undefined
        index = end
        continue
      }
    }

    if (/[([{]/.test(character || '')) {
      if (
        delimiterDepth === 0 &&
        /^(?:\(c\)|©)\s*\d{4}/i.test(content.slice(index, index + 16))
      ) {
        return { shellStart: index, contentStart: index }
      }
      delimiterDepth += 1
      continue
    }
    if (/[)\]}]/.test(character || '')) {
      delimiterDepth = Math.max(0, delimiterDepth - 1)
      continue
    }
    if (delimiterDepth > 0) continue

    if (startsBareLicenseCodeOperand(content, index)) {
      index += 'license'.length - 1
      continue
    }

    const phrase = content.slice(index, index + 32).toLowerCase()
    if (
      /^@licen[cs]e\b/i.test(content.slice(index)) ||
      phrase.startsWith('all rights reserved') ||
      /^(?:spdx-)?licen[cs]e-identifier\s*:/i.test(content.slice(index)) ||
      phrase.startsWith('software is provided') ||
      phrase.startsWith('spdx-license-identifier') ||
      /^©\s*\d{4}/i.test(content.slice(index, index + 16))
    ) {
      return { shellStart: index, contentStart: index }
    }
    if (startsAffirmativeLicenseGrant(content, index)) {
      return { shellStart: index, contentStart: index }
    }
    if (startsExplicitLicenseReference(content, index)) {
      return { shellStart: index, contentStart: index }
    }
    if (!/[A-Z_a-z]/.test(character || '')) continue
    if (startsNamedLicenseTitle(content, index)) {
      return { shellStart: index, contentStart: index }
    }

    let wordEnd = index + 1
    while (/[A-Z_a-z]/.test(content[wordEnd] || '')) wordEnd += 1
    const word = content.slice(index, wordEnd).toLowerCase()
    if (
      !/^(?:conditions|copying|copyright|licences?|licenses?|permissions?|redistributions?|warranty)$/.test(
        word,
      )
    ) {
      index = wordEnd - 1
      continue
    }
    let nextIndex = wordEnd
    while (/\s/.test(content[nextIndex] || '')) nextIndex += 1
    if (
      (word === 'copyright' &&
        (/^\(c\)/i.test(content.slice(nextIndex, nextIndex + 3)) ||
          startsWithNamedPlaceholder(content, nextIndex))) ||
      (word === 'permission' &&
        /^\(s\)/i.test(content.slice(nextIndex, nextIndex + 3)))
    ) {
      return { shellStart: index, contentStart: index }
    }
    if (/^licen[cs]es?$/.test(word)) {
      if (/^(?:are|is)\s+granted\b/i.test(content.slice(nextIndex))) {
        return { shellStart: index, contentStart: index }
      }
      index = wordEnd - 1
      continue
    }
    if (!followsLicenseKeywordExpression(content, nextIndex)) {
      return { shellStart: index, contentStart: index }
    }
    index = wordEnd - 1
  }
  return undefined
}

function trailingLineCommentShellEnd(text: string, offset: number): number {
  let cursor = offset
  if (text[cursor] === '/' && text[cursor + 1] === '/') {
    while (text[cursor] === '/') cursor += 1
  } else if (text[cursor] === '#') {
    cursor += 1
    let markerStart = cursor
    while (/\s/.test(text[markerStart] || '')) markerStart += 1
    const hasCompactMarker = startsCompactLicenseMarker(text.slice(markerStart))
    if (
      hasCompactMarker &&
      !hasSafeCompactLineCommentBoundary(text, offset, '#')
    ) {
      return offset
    }
    if (
      cursor < text.length &&
      !/\s/.test(text[cursor] || '') &&
      !hasCompactMarker
    ) {
      return offset
    }
  } else if (text[cursor] === '-' && text[cursor + 1] === '-') {
    while (text[cursor] === '-') cursor += 1
    let markerStart = cursor
    while (/\s/.test(text[markerStart] || '')) markerStart += 1
    const hasCompactMarker = startsCompactLicenseMarker(text.slice(markerStart))
    if (
      hasCompactMarker &&
      !hasSafeCompactLineCommentBoundary(text, offset, '--')
    ) {
      return offset
    }
    if (
      cursor < text.length &&
      !/\s/.test(text[cursor] || '') &&
      !hasCompactMarker
    ) {
      return offset
    }
  } else {
    return offset
  }
  while (cursor < text.length && /\s/.test(text[cursor] || '')) cursor += 1
  return cursor
}

function hasSafeCompactLineCommentBoundary(
  text: string,
  offset: number,
  marker: '#' | '--',
): boolean {
  if (offset === 0) return true
  if (!/\s/.test(text[offset - 1] || '')) return false

  let previousIndex = offset - 1
  while (previousIndex >= 0 && /\s/.test(text[previousIndex] || '')) {
    previousIndex -= 1
  }
  const previousCharacter = text[previousIndex] || ''
  if (marker === '#') return !/[=([{,:?.]/.test(previousCharacter)
  if (/[=([{,:?+\-*/%!&|^<>.)\]}]/.test(previousCharacter)) return false
  if (/[$A-Z_a-z]/.test(previousCharacter)) return false
  if (!/[0-9]/.test(previousCharacter)) return true

  const left = text.slice(0, offset).trimEnd()
  return /(?:^|[^$\w.])\d+(?:\.\d+)?$/.test(left)
}

function isCompactLicenseMarkerShell(
  text: string,
  shellStart: number,
  contentStart: number,
): boolean {
  const shell = text.slice(shellStart, contentStart).trim()
  return (
    /^(?:\/\/+|#|--+)$/.test(shell) &&
    startsCompactLicenseMarker(text.slice(contentStart))
  )
}

function startsCompactLicenseMarker(content: string): boolean {
  // Keep the two boundary characters used below without scanning long operands.
  const rawToken = /^\S+/.exec(
    content.slice(0, maximumCompactLicenseMarkerLength + 2),
  )?.[0]
  if (!rawToken) return false
  const candidateEnd = Math.min(
    rawToken.length,
    maximumCompactLicenseMarkerLength,
  )
  for (let end = candidateEnd; end > 0; end -= 1) {
    const token = rawToken.slice(0, end).toLowerCase()
    if (
      !shortLicenseMarkerPattern.test(token) &&
      !lowercaseSpdxLicenseIds.has(token) &&
      !lowercaseSpdxExceptionIds.has(token)
    ) {
      continue
    }
    if (end === rawToken.length) return true
    const boundary = rawToken[end] || ''
    if (boundary === '.' && /[A-Za-z0-9]/.test(rawToken[end + 1] || '')) {
      return false
    }
    return /[\p{P}\p{S}]/u.test(boundary) && !/[_+-]/.test(boundary)
  }
  return false
}

function preprocessorIncludeOperandEnd(
  text: string,
  offset: number,
): number | undefined {
  let cursor = offset
  if (text[cursor] !== '#') return undefined
  cursor += 1
  while (/\s/.test(text[cursor] || '')) cursor += 1
  if (!text.startsWith('include', cursor)) return undefined
  cursor += 'include'.length
  if (/[$\w]/.test(text[cursor] || '')) return undefined
  while (/\s/.test(text[cursor] || '')) cursor += 1
  const opener = text[cursor]
  if (opener !== '<' && opener !== '"') return undefined
  const closer = opener === '<' ? '>' : '"'
  const closeIndex = text.indexOf(closer, cursor + 1)
  return closeIndex < 0 ? undefined : closeIndex + 1
}

function uriAuthorityTokenEnd(
  text: string,
  slashIndex: number,
): number | undefined {
  if (
    text[slashIndex] !== '/' ||
    text[slashIndex + 1] !== '/' ||
    text[slashIndex - 1] !== ':'
  ) {
    return undefined
  }

  let schemeStart = slashIndex - 2
  while (/[A-Z_a-z0-9+.-]/.test(text[schemeStart] || '')) schemeStart -= 1
  const scheme = text.slice(schemeStart + 1, slashIndex - 1)
  if (!/^[A-Z_a-z][A-Z_a-z0-9+.-]*$/.test(scheme)) return undefined

  let end = slashIndex + 2
  while (end < text.length && !/[\s)\]},;]/.test(text[end] || '')) end += 1
  return end
}

function firstTopLevelSemicolonOutsideStrings(
  text: string,
  offset: number,
  controlFlowHeaderCloses: ReadonlySet<number>,
): number | undefined {
  const regexScanState: RegexScanState = { failedAmbiguousRegexLineEnd: -1 }
  let delimiterDepth = 0
  for (let index = offset; index < text.length; index += 1) {
    const character = text[index]
    if (character === "'" || character === '"' || character === '`') {
      if (character === "'" && isNonStringApostrophe(text, index)) continue
      const end = quotedContentEnd(text, index, controlFlowHeaderCloses)
      if (end < 0) return undefined
      index = end
    } else if (character === '/' && text[index + 1] === '/') {
      const uriEnd = uriAuthorityTokenEnd(text, index)
      if (uriEnd === undefined) return undefined
      index = uriEnd - 1
    } else if (character === '/' && text[index + 1] === '*') {
      const closeIndex = matchingBlockCommentClose(text, index)
      if (closeIndex < 0) return undefined
      index = closeIndex + 1
    } else if (character === '/') {
      const end = recognizedRegexLiteralEnd(
        text,
        index,
        controlFlowHeaderCloses,
        regexScanState,
      )
      if (end !== undefined) {
        if (end < 0) return undefined
        index = end
      }
    } else if (/[([{]/.test(character || '')) {
      delimiterDepth += 1
    } else if (/[)\]}]/.test(character || '')) {
      delimiterDepth = Math.max(0, delimiterDepth - 1)
    } else if (character === ';' && delimiterDepth === 0) {
      let nextStart = index + 1
      while (/\s/.test(text[nextStart] || '')) nextStart += 1
      const currentSegment = text.slice(offset, index).trim()
      if (
        controlFlowKeywordBody(currentSegment, 0)?.keyword === 'do' &&
        text.startsWith('while', nextStart) &&
        controlFlowHeaderOpenIndex(text, nextStart) !== undefined
      ) {
        continue
      }
      return index
    }
  }
  return undefined
}

function nextBlockCommentOpenOutsideStrings(
  text: string,
  offset: number,
  controlFlowHeaderCloses: ReadonlySet<number>,
): number | undefined {
  const regexScanState: RegexScanState = { failedAmbiguousRegexLineEnd: -1 }
  offset = trailingLineCommentShellEnd(text, offset)
  const includeEnd = preprocessorIncludeOperandEnd(text, offset)
  if (includeEnd !== undefined) offset = includeEnd
  const leadingCodeEnd = leadingBracedControlFlowCodeEnd(
    text,
    offset,
    controlFlowHeaderCloses,
  )
  if (leadingCodeEnd !== undefined) offset = leadingCodeEnd
  let remainingStart = offset
  while (/\s/.test(text[remainingStart] || '')) remainingStart += 1
  const startsWithBlockComment =
    text[remainingStart] === '/' && text[remainingStart + 1] === '*'
  const remaining = startsWithBlockComment ? '' : text.slice(offset)
  const startsWithConfirmedCode =
    !startsWithBlockComment &&
    looksLikeConfirmedCodeAfterBlockComment(remaining)
  const firstTopLevelSemicolonIndex = startsWithConfirmedCode
    ? firstTopLevelSemicolonOutsideStrings(
        text,
        offset,
        controlFlowHeaderCloses,
      )
    : undefined

  let delimiterDepth = 0
  for (let index = offset; index < text.length; index += 1) {
    const character = text[index]
    if (character === "'" || character === '"' || character === '`') {
      if (character === "'" && isNonStringApostrophe(text, index)) continue
      const end = quotedContentEnd(text, index, controlFlowHeaderCloses)
      if (end < 0) return undefined
      index = end
    } else if (character === '/' && text[index + 1] === '/') {
      const uriEnd = uriAuthorityTokenEnd(text, index)
      if (uriEnd === undefined) return -1
      index = uriEnd - 1
    } else if (
      character === '/' &&
      text[index + 1] === '*' &&
      !isEscapedCharacter(text, index)
    ) {
      const segment = leadingBlockCommentSegment(text, index)
      if (
        startsWithConfirmedCode &&
        segment &&
        (delimiterDepth > 0 ||
          !isLicenseRelevantBlockCommentTrailing(segment.content) ||
          (firstTopLevelSemicolonIndex !== undefined &&
            index < firstTopLevelSemicolonIndex))
      ) {
        index = segment.nextOffset - 1
        continue
      }
      return index
    } else if (character === '/') {
      const end = recognizedRegexLiteralEnd(
        text,
        index,
        controlFlowHeaderCloses,
        regexScanState,
      )
      if (end !== undefined) {
        if (end < 0) return undefined
        index = end
      }
    } else if (/[([{]/.test(character || '')) {
      delimiterDepth += 1
    } else if (/[)\]}]/.test(character || '')) {
      delimiterDepth = Math.max(0, delimiterDepth - 1)
    }
  }
  return -1
}

function isEscapedCharacter(text: string, index: number): boolean {
  let backslashes = 0
  for (
    let cursor = index - 1;
    cursor >= 0 && text[cursor] === '\\';
    cursor -= 1
  )
    backslashes += 1
  return backslashes % 2 === 1
}

interface ParsedBlockCommentContent {
  content: string
  wrappedRemainder?: string
}

interface ResolvedBlockCommentContent {
  content: string
  opensWrappedBlock: boolean
}

function joinedBlockCommentContents(contents: string[]): string {
  return contents.join(' ').replace(/[ \t]*\n[ \t]*/g, '\n')
}

function preservesTrailingLicenseDeclarationBoundary(
  trailing: string,
): boolean {
  const trailingStart = licenseRelevantTrailingStart(trailing, 0)
  if (!trailingStart) return false
  const content = trailing.slice(trailingStart.contentStart)
  return (
    isCompactLicenseMarkerShell(
      trailing,
      trailingStart.shellStart,
      trailingStart.contentStart,
    ) ||
    /@licen[cs]e\b|\blicen[cs]e-identifier\s*:|\bspdx-license-identifier\b/i.test(
      content,
    )
  )
}

function appendBlockCommentTrailingContent(
  contents: string[],
  trailing: string,
): void {
  const trailingContent = blockCommentTrailingContent(trailing)
  if (!trailingContent) return
  contents.push(
    (looksLikeConfirmedCodeAfterBlockComment(trailing) &&
    preservesTrailingLicenseDeclarationBoundary(trailing)
      ? '\n'
      : '') + trailingContent,
  )
}

function singleLineBlockCommentShellContent(
  line: string,
): ParsedBlockCommentContent | undefined {
  const trimmed = line.trim()
  if (!trimmed.startsWith('/*')) return undefined
  const contents: string[] = []
  const controlFlowHeaderCloses = controlFlowHeaderCloseIndexes(trimmed)
  const ordinaryCommentCodeStarts = new Map<number, number>()
  let offset = 0
  let foundComment = false

  while (offset < trimmed.length) {
    const segment = leadingBlockCommentSegment(trimmed, offset)
    if (!segment) {
      if (!foundComment) return undefined
      if (trimmed.startsWith('/*', offset)) {
        return {
          content: joinedBlockCommentContents(contents),
          wrappedRemainder: trimmed.slice(offset),
        }
      }
      appendBlockCommentTrailingContent(contents, trimmed.slice(offset))
      break
    }
    const hadPriorComment = foundComment
    foundComment = true
    const isOrdinaryCommentBeforeConfirmedCode =
      hadPriorComment &&
      !isLicenseRelevantBlockCommentTrailing(segment.content) &&
      looksLikeConfirmedCodeAfterBlockComment(
        trimmed.slice(
          codeStartAfterOrdinaryBlockComments(
            trimmed,
            segment.nextOffset,
            ordinaryCommentCodeStarts,
          ),
        ),
      )
    if (segment.content && !isOrdinaryCommentBeforeConfirmedCode) {
      contents.push(segment.content)
    }
    offset = segment.nextOffset

    const nextCommentOffset = nextBlockCommentOpenOutsideStrings(
      trimmed,
      offset,
      controlFlowHeaderCloses,
    )
    if (nextCommentOffset === undefined || nextCommentOffset < 0) {
      appendBlockCommentTrailingContent(contents, trimmed.slice(offset))
      break
    }

    const betweenRaw = trimmed.slice(offset, nextCommentOffset)
    const betweenComments = blockCommentTrailingContent(betweenRaw)
    const nextSegment = leadingBlockCommentSegment(trimmed, nextCommentOffset)
    if (
      betweenRaw.trim() &&
      (!betweenComments ||
        isControlFlowHeaderOnly(betweenComments) ||
        (nextSegment !== undefined &&
          !isLicenseRelevantBlockCommentTrailing(nextSegment.content) &&
          looksLikeControlFlowBodyCode(betweenComments)))
    ) {
      if (
        nextSegment &&
        !isLicenseRelevantBlockCommentTrailing(nextSegment.content)
      ) {
        const followingCommentOffset = nextBlockCommentOpenOutsideStrings(
          trimmed,
          nextSegment.nextOffset,
          controlFlowHeaderCloses,
        )
        offset =
          followingCommentOffset !== undefined && followingCommentOffset >= 0
            ? followingCommentOffset
            : nextSegment.nextOffset
        while (/\s|;/.test(trimmed[offset] || '')) offset += 1
      } else {
        offset = nextCommentOffset
      }
      continue
    }
    if (nextSegment === undefined) {
      if (betweenComments) contents.push(betweenComments)
      return {
        content: joinedBlockCommentContents(contents),
        wrappedRemainder: trimmed.slice(nextCommentOffset),
      }
    }
    const bridge = normalizedLicenseBridge(betweenComments)
    if (betweenComments && !bridge) {
      contents.push(betweenComments)
      if (isLicenseRelevantBlockCommentTrailing(nextSegment.content)) {
        offset = nextCommentOffset
        continue
      }
      const separator = /\s$/.test(betweenRaw) ? ' ' : ''
      contents[contents.length - 1] +=
        separator + trimmed.slice(nextCommentOffset)
      break
    }
    if (bridge) contents.push(bridge)
    offset = nextCommentOffset
  }
  if (!foundComment) return undefined
  return {
    content: joinedBlockCommentContents(contents),
  }
}

interface BlockCommentCloseLineParts {
  content: string
  afterClose: string
}

function blockCommentCloseLineParts(
  line: string,
): BlockCommentCloseLineParts | undefined {
  const closeIndex = line.indexOf('*/')
  if (closeIndex === -1) return undefined

  let contentEnd = closeIndex
  while (contentEnd > 0 && line[contentEnd - 1] === '*') contentEnd -= 1
  while (contentEnd > 0 && /[ \t]/.test(line[contentEnd - 1] || '')) {
    contentEnd -= 1
  }

  let trailingStart = closeIndex + 2
  while (
    trailingStart < line.length &&
    /[ \t]/.test(line[trailingStart] || '')
  ) {
    trailingStart += 1
  }

  return {
    content: line.slice(0, contentEnd),
    afterClose: line.slice(trailingStart),
  }
}

function hasIncompleteVariableDeclaration(content: string): boolean {
  return (
    splitOutsideStrings(content)?.some((segment) => {
      const codeStart = codeStartAfterOrdinaryBlockComments(segment, 0)
      return (
        /^(?:(?:export(?:\s+default)?|declare)\s+)?(?:const|let|var)\b/.test(
          segment.slice(codeStart),
        ) && maskJavaScriptLiterals(segment, true) === undefined
      )
    }) ?? false
  )
}

function hasOnlyDiscardableBlockCommentTrailing(line: string): boolean {
  const trailing = blockCommentCloseLineParts(line)?.afterClose.trim() || ''
  const codeStart = codeStartAfterOrdinaryBlockComments(trailing, 0)
  const code = trailing.slice(codeStart)
  return (
    !trailing ||
    (looksLikeConfirmedCodeAfterBlockComment(code) &&
      !blockCommentTrailingContent(code) &&
      !hasIncompleteVariableDeclaration(code))
  )
}

function blockCommentCloseLineContent(
  line: string,
): ParsedBlockCommentContent | undefined {
  const parts = blockCommentCloseLineParts(line)
  if (!parts) return undefined

  let afterClose = parts.afterClose
  const codeStart = codeStartAfterOrdinaryBlockComments(afterClose, 0)
  if (
    codeStart > 0 &&
    looksLikeConfirmedCodeAfterBlockComment(afterClose.slice(codeStart))
  ) {
    afterClose = afterClose.slice(codeStart)
  }

  const controlFlowHeaderCloses = controlFlowHeaderCloseIndexes(afterClose)
  const trailingCommentOffset = nextBlockCommentOpenOutsideStrings(
    afterClose,
    0,
    controlFlowHeaderCloses,
  )
  if (trailingCommentOffset === undefined) {
    // Keep ambiguous trailing text when lexical scanning cannot prove it is code.
    return {
      content: joinBlockCommentContent(parts.content, afterClose),
    }
  }
  if (trailingCommentOffset >= 0) {
    const trailingBlockComments = singleLineBlockCommentShellContent(
      '/* */ ' + afterClose,
    )
    if (trailingBlockComments) {
      return {
        content: joinBlockCommentContent(
          parts.content,
          trailingBlockComments.content,
        ),
        wrappedRemainder: trailingBlockComments.wrappedRemainder,
      }
    }
    return {
      content: joinBlockCommentContent(parts.content, afterClose),
    }
  }
  const trailingContent = blockCommentTrailingContent(afterClose)
  if (!isLicenseRelevantBlockCommentTrailing(trailingContent)) {
    return { content: parts.content }
  }
  return {
    content: joinBlockCommentContent(parts.content, trailingContent),
  }
}

function resolveWrappedBlockRemainder(
  parsed: ParsedBlockCommentContent,
  lines: string[],
  lineIndex: number,
  nextCloseIndex: number | undefined,
  lineCommentShellPrefixCounts: number[],
  wrappedBlockCloseLineContents: Map<number, string>,
): ResolvedBlockCommentContent {
  if (!parsed.wrappedRemainder) {
    return {
      content: parsed.content,
      opensWrappedBlock: false,
    }
  }

  const opener = blockCommentOpenLinePattern.exec(parsed.wrappedRemainder)
  if (
    opener &&
    nextCloseIndex !== undefined &&
    hasWrappedBlockCommentShell(
      lines,
      lineIndex,
      nextCloseIndex,
      opener[1],
      lineCommentShellPrefixCounts,
      wrappedBlockCloseLineContents,
    )
  ) {
    return {
      content: joinBlockCommentContent(parsed.content, opener[1]),
      opensWrappedBlock: true,
    }
  }

  return {
    content: joinBlockCommentContent(parsed.content, parsed.wrappedRemainder),
    opensWrappedBlock: false,
  }
}

export function stripCommentShell(text: string): string {
  const entry = analysisEntry(text)
  if (entry) return (entry.strip ??= stripUncachedCommentShell(text))
  return stripUncachedCommentShell(text)
}

function stripUncachedCommentShell(text: string): string {
  const normalized = maskCodeLiterals(normalizeNewlines(text), {
    normalizeSourceLineEndings: true,
  })
  if (!commentShellCandidatePattern.test(normalized)) return normalized

  const lines = normalized.split('\n')
  const strippedLines: string[] = []
  const nextBlockCloseIndex: Array<number | undefined> = []
  const singleLineBlockCommentCache = new Map<
    string,
    ParsedBlockCommentContent | undefined
  >()
  const singleLineBlockComments = lines.map((line) => {
    if (singleLineBlockCommentCache.has(line)) {
      return singleLineBlockCommentCache.get(line)
    }
    const parsed = singleLineBlockCommentShellContent(line)
    singleLineBlockCommentCache.set(line, parsed)
    return parsed
  })
  const blockCommentCloseLineCache = new Map<
    string,
    ParsedBlockCommentContent | undefined
  >()
  const blockCommentCloseLines = lines.map((line, index) => {
    if (singleLineBlockComments[index] !== undefined) return undefined
    if (blockCommentCloseLineCache.has(line)) {
      return blockCommentCloseLineCache.get(line)
    }
    const parsed = blockCommentCloseLineContent(line)
    blockCommentCloseLineCache.set(line, parsed)
    return parsed
  })
  const lineCommentShellPrefixCounts = [0]
  const wrappedBlockCloseLineContents = new Map<number, string>()
  let inBlockComment = false
  let followingBlockCloseIndex: number | undefined
  let previousStandaloneLicenseBlock = false
  let wrappedBlockContentStart: number | undefined

  for (let index = 0; index < lines.length; index += 1) {
    lineCommentShellPrefixCounts[index + 1] =
      lineCommentShellPrefixCounts[index] +
      (lineCommentShellPattern.test(lines[index]) ? 1 : 0)
  }

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    nextBlockCloseIndex[index] = followingBlockCloseIndex
    if (
      blockCommentCloseLines[index] !== undefined &&
      singleLineBlockComments[index] === undefined
    ) {
      followingBlockCloseIndex = index
    }
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const followsStandaloneLicenseBlock = previousStandaloneLicenseBlock
    if (line.trim()) previousStandaloneLicenseBlock = false
    if (shebangPattern.test(line)) continue

    const singleLineBlockComment = singleLineBlockComments[index]
    if (singleLineBlockComment !== undefined) {
      const resolvedContentStart = strippedLines.length
      const resolved = resolveWrappedBlockRemainder(
        singleLineBlockComment,
        lines,
        index,
        nextBlockCloseIndex[index],
        lineCommentShellPrefixCounts,
        wrappedBlockCloseLineContents,
      )
      strippedLines.push(resolved.content)
      if (resolved.opensWrappedBlock) {
        inBlockComment = true
        wrappedBlockContentStart = resolvedContentStart
      }
      previousStandaloneLicenseBlock =
        !resolved.opensWrappedBlock &&
        hasOnlyDiscardableBlockCommentTrailing(line) &&
        isLicenseRelevantBlockCommentTrailing(resolved.content)
      continue
    }

    if (inBlockComment) {
      if (standaloneBlockCommentCloseLinePattern.test(line)) {
        inBlockComment = false
        previousStandaloneLicenseBlock = isLicenseRelevantBlockCommentTrailing(
          strippedLines.slice(wrappedBlockContentStart).join('\n'),
        )
        wrappedBlockContentStart = undefined
        continue
      }
      const blockCommentCloseLine = blockCommentCloseLines[index]
      if (blockCommentCloseLine !== undefined) {
        inBlockComment = false
        const resolvedContentStart = strippedLines.length
        const resolved = resolveWrappedBlockRemainder(
          blockCommentCloseLine,
          lines,
          index,
          nextBlockCloseIndex[index],
          lineCommentShellPrefixCounts,
          wrappedBlockCloseLineContents,
        )
        if (resolved.content) {
          strippedLines.push(
            resolved.content.replace(lineCommentShellPattern, ''),
          )
        }
        if (resolved.opensWrappedBlock) {
          inBlockComment = true
          wrappedBlockContentStart = resolvedContentStart
        } else {
          previousStandaloneLicenseBlock =
            hasOnlyDiscardableBlockCommentTrailing(line) &&
            isLicenseRelevantBlockCommentTrailing(
              strippedLines.slice(wrappedBlockContentStart).join('\n'),
            )
          wrappedBlockContentStart = undefined
        }
        continue
      }
      strippedLines.push(line.replace(lineCommentShellPattern, ''))
      continue
    }

    const blockCommentOpenLine = blockCommentOpenLinePattern.exec(line)
    const blockCommentCloseIndex = nextBlockCloseIndex[index]
    if (
      blockCommentOpenLine &&
      blockCommentCloseIndex !== undefined &&
      hasWrappedBlockCommentShell(
        lines,
        index,
        blockCommentCloseIndex,
        blockCommentOpenLine[1],
        lineCommentShellPrefixCounts,
        wrappedBlockCloseLineContents,
      )
    ) {
      inBlockComment = true
      wrappedBlockContentStart = strippedLines.length
      if (blockCommentOpenLine[1]) strippedLines.push(blockCommentOpenLine[1])
      continue
    }

    const trimmedLine = line.trim()
    if (
      followsStandaloneLicenseBlock &&
      looksLikeConfirmedCodeAfterBlockComment(trimmedLine)
    ) {
      // Retained evidence already stops continuation, so validate only discarded code.
      const retained = blockCommentTrailingContent(trimmedLine)
      const trailing =
        retained ||
        (hasIncompleteVariableDeclaration(trimmedLine) ? trimmedLine : '')
      if (trailing) strippedLines.push(trailing)
      previousStandaloneLicenseBlock = !trailing
      continue
    }

    strippedLines.push(line.replace(lineCommentShellPattern, ''))
  }

  return strippedLines.join('\n')
}

function hasWrappedBlockCommentShell(
  lines: string[],
  openIndex: number,
  closeIndex: number,
  openerContent: string,
  lineCommentShellPrefixCounts: number[],
  wrappedBlockCloseLineContents: Map<number, string>,
): boolean {
  if (!openerContent.trim()) return true
  if (
    lineCommentShellPrefixCounts[closeIndex + 1] >
    lineCommentShellPrefixCounts[openIndex + 1]
  )
    return true
  if (standaloneBlockCommentCloseLinePattern.test(lines[closeIndex]))
    return true
  let closeLineContent = wrappedBlockCloseLineContents.get(closeIndex)
  if (closeLineContent === undefined) {
    const closeLineParts = blockCommentCloseLineParts(lines[closeIndex])
    const closeLineTrailing = blockCommentTrailingContent(
      closeLineParts?.afterClose || '',
    )
    closeLineContent = joinBlockCommentContent(
      closeLineParts?.content || '',
      isLicenseRelevantBlockCommentTrailing(closeLineTrailing)
        ? closeLineTrailing
        : '',
    ).trim()
    wrappedBlockCloseLineContents.set(closeIndex, closeLineContent)
  }
  if (closeLineContent) {
    if (
      isLiteralBlockMarker(openerContent) &&
      isLiteralBlockMarker(closeLineContent)
    )
      return false
    return true
  }
  return false
}

function isLiteralBlockMarker(text: string): boolean {
  const normalized = text.trim().toLowerCase()
  if (!normalized) return false
  if (/[^\w .-]/.test(normalized)) return false
  if (normalized.split(/\s+/).length > 3) return false
  if (shortLicenseMarkerPattern.test(normalized)) return false
  return !/\b(?:conditions|copyright|grant|granted|license|permission|software|terms|warranty)\b/.test(
    normalized,
  )
}

export function normalizeStrict(text: string): string {
  const entry = analysisEntry(text)
  if (entry) return (entry.strict ??= normalizeStrictUncached(text))
  return normalizeStrictUncached(text)
}

function normalizeStrictUncached(text: string): string {
  return stripCommentShell(text.replace(/^\uFEFF/, ''))
    .normalize('NFKC')
    .replace(copyrightYearPattern, 'copyright <year>')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .toLowerCase()
}

// Apply after source masking so quoted source data cannot become evidence.
export function maskCompleteMarkdownQuote(text: string): string {
  const prefix = /^ {0,3}>(?:[\t ]|$)/m
  if (!prefix.test(text)) return text
  const lines = text.split(/(\r\n|\r|\n)/)
  let quotedLines = 0
  for (let index = 0; index < lines.length; index += 2) {
    const line = lines[index]
    if (!line.trim()) continue
    if (!prefix.test(line)) return text
    quotedLines += 1
  }
  if (quotedLines < 2) return text
  // Preserve source offsets and line endings while masking container markers.
  return lines
    .map((line) =>
      line.replace(/^(?: {0,3}>(?:[\t ]|$))+/, (prefix) =>
        prefix.replace(/>/g, ' '),
      ),
    )
    .join('')
}

function normalizedWordInput(text: string): string {
  const analysis = /^ {0,3}>(?:[\t ]|$)/m.test(text)
    ? maskCompleteMarkdownQuote(maskCodeLiterals(text))
    : text
  return normalizeStrict(analysis).replace(
    /<year>(?:\s*[-,]\s*<year>)*/g,
    '<year>',
  )
}

export function normalizeLoose(text: string): string {
  const entry = analysisEntry(text)
  if (entry) return (entry.loose ??= normalizeLooseUncached(text))
  return normalizeLooseUncached(text)
}

function normalizeLooseUncached(text: string): string {
  return normalizedWordInput(text)
    .replace(/[^a-z0-9<>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function tokenizeWords(text: string): string[] {
  return (
    normalizedWordInput(text).match(/[\p{L}\p{N}<>][\p{L}\p{M}\p{N}<>]*/gu) ||
    []
  )
}
