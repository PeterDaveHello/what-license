import { parse, type ParseResult, type ParserOptions } from '@babel/parser'
import { legacyAliases } from '../data/legacy-aliases'
import { namedHeaderAliases } from '../data/license-header-aliases'
import { licenseHeaders } from '../data/license-headers.generated'
import {
  canonicalLicenseHeaderTexts,
  orLaterHeaderTexts,
} from './license-header-texts'

interface SourceRange {
  start: number
  end: number
  placeholder?: ' ' | 'x' | '/x/'
  identifier?: boolean
  requirementIdentifier?: boolean
  headerIdentifier?: boolean
  boundHeaderName?: string
  sourceContextStart?: number
  memberProperty?: boolean
}

interface SyntaxNode {
  type: string
  start?: number | null
  end?: number | null
  [key: string]: unknown
}

const parserOptions: ParserOptions = {
  sourceType: 'unambiguous',
  allowAwaitOutsideFunction: true,
  attachComment: false,
  errorRecovery: false,
}

function couldStartJavaScript(text: string): boolean {
  let index = 0
  while (index < text.length) {
    if (/\s/.test(text[index]) || text[index] === ';') {
      index += 1
    } else if (text.startsWith('/*', index)) {
      const close = text.indexOf('*/', index + 2)
      if (close < 0) return false
      index = close + 2
    } else if (
      text.startsWith('//', index) ||
      (index === 0 && text.startsWith('#!'))
    ) {
      while (
        index < text.length &&
        text[index] !== '\r' &&
        text[index] !== '\n' &&
        text[index] !== '\u2028' &&
        text[index] !== '\u2029'
      )
        index += 1
    } else {
      break
    }
  }
  const beginning = text.slice(index, index + 256)
  if (/^copyright\b/i.test(beginning)) return false
  return (
    /^(?:const|let|var|using|function|class|import|export|async|await|if|for|while|do|switch|try|throw|return|new|delete|void|typeof|yield|with|debugger|interface|type|enum|namespace|declare|abstract)\b/.test(
      beginning,
    ) ||
    /^(?:[('"`[{/!~+<0-9@-]|\.\d)/.test(beginning) ||
    /^[$\p{ID_Start}][\p{ID_Continue}$]*\s*(?:[.([=,?+*/%&|^<>-]|`)/u.test(
      beginning,
    )
  )
}

function isCommentOnlySource(source: ParseResult): boolean {
  return (
    source.program.body.every(
      (statement) => statement.type === 'EmptyStatement',
    ) &&
    source.program.directives.length === 0 &&
    (source.comments?.length ?? 0) > 0
  )
}

function parsedSource(
  text: string,
  force = false,
  analyzeCommentOnly = false,
): ParseResult | undefined {
  // Most calls contain license prose, not source. Avoid unnecessary parsing.
  const hasSourcePrefix = couldStartJavaScript(text)
  // Labels are parse candidates; their bodies must still establish source syntax.
  if (
    !force &&
    !hasSourcePrefix &&
    !text.includes('`') &&
    !text.includes(':') &&
    !analyzeCommentOnly
  )
    return undefined
  const configurations: NonNullable<ParserOptions['plugins']>[] = [
    ['typescript', 'jsx', 'decorators'],
    ['typescript', 'decorators'],
  ]
  // Legacy TypeScript parameter decorators need a separate parser mode.
  if (text.includes('@')) {
    configurations.push(
      ['typescript', 'jsx', 'decorators-legacy'],
      ['typescript', 'decorators-legacy'],
    )
  }
  for (const plugins of configurations) {
    try {
      const source = parse(text, {
        ...parserOptions,
        plugins: ['decoratorAutoAccessors', ...plugins],
      })
      // Hints in comments or strings do not make parseable license labels code.
      return force ||
        hasSourcePrefix ||
        hasEmbeddedSourceSyntax(source.program) ||
        (analyzeCommentOnly && isCommentOnlySource(source))
        ? source
        : undefined
    } catch {
      // Prose and other source languages continue through the existing path.
    }
  }
  return undefined
}

function isSyntaxNode(value: unknown): value is SyntaxNode {
  return (
    value !== null &&
    typeof value === 'object' &&
    'type' in value &&
    typeof value.type === 'string'
  )
}

function topLevelSourceBindings(
  source: ParseResult,
): Array<{ name: string; start: number }> {
  const patterns: Array<{ node: unknown; start: number }> = []
  for (const statement of source.program.body) {
    const start = statement.start
    if (typeof start !== 'number') continue
    const declaration =
      statement.type === 'ExportNamedDeclaration' ||
      statement.type === 'ExportDefaultDeclaration'
        ? statement.declaration
        : statement
    if (!declaration) continue
    if (
      declaration.type === 'FunctionDeclaration' ||
      declaration.type === 'TSDeclareFunction' ||
      declaration.type === 'ClassDeclaration'
    )
      patterns.push({ node: declaration.id, start })
    else if (declaration.type === 'VariableDeclaration')
      for (const declarator of declaration.declarations)
        patterns.push({ node: declarator.id, start })
    else if (
      declaration.type === 'ImportDeclaration' &&
      declaration.importKind !== 'type'
    )
      for (const specifier of declaration.specifiers)
        if (
          specifier.type !== 'ImportSpecifier' ||
          specifier.importKind !== 'type'
        )
          patterns.push({ node: specifier.local, start })
  }
  const bindings: Array<{ name: string; start: number }> = []
  while (patterns.length > 0) {
    const { node: pattern, start } = patterns.pop()!
    if (!isSyntaxNode(pattern)) continue
    if (
      pattern.type === 'Identifier' &&
      typeof pattern.name === 'string' &&
      typeof pattern.start === 'number'
    )
      bindings.push({ name: pattern.name, start })
    else if (pattern.type === 'RestElement')
      patterns.push({ node: pattern.argument, start })
    else if (pattern.type === 'AssignmentPattern')
      patterns.push({ node: pattern.left, start })
    else if (pattern.type === 'ArrayPattern' && Array.isArray(pattern.elements))
      for (const element of pattern.elements)
        patterns.push({ node: element, start })
    else if (
      pattern.type === 'ObjectPattern' &&
      Array.isArray(pattern.properties)
    )
      for (const property of pattern.properties) {
        if (!isSyntaxNode(property)) continue
        if (property.type === 'ObjectProperty')
          patterns.push({ node: property.value, start })
        else if (property.type === 'RestElement')
          patterns.push({ node: property.argument, start })
      }
  }
  return bindings
}

function hasExplicitTypeSyntax(node: {
  type: string
  typeAnnotation?: unknown
}): boolean {
  if (node.type === 'TSAsExpression' || node.type === 'TSSatisfiesExpression')
    return true
  if (node.type !== 'TSTypeAssertion' || !isSyntaxNode(node.typeAnnotation))
    return false
  const annotation = node.typeAnnotation
  // Bare named types and the object keyword can also be unclosed markup.
  if (annotation.type === 'TSObjectKeyword') return false
  return (
    annotation.type !== 'TSTypeReference' ||
    Boolean(annotation.typeParameters || annotation.typeArguments) ||
    (isSyntaxNode(annotation.typeName) &&
      annotation.typeName.type === 'Identifier' &&
      annotation.typeName.name === 'const')
  )
}

function normalizePlainHeader(text: string): string {
  // Match header word normalization without recursively invoking source analysis.
  return text
    .replace(/\+/g, ' plus ')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9<>]+/g, ' ')
    .replace(/\blicence\b/g, 'license')
    .replace(/\blicences\b/g, 'licenses')
    .replace(/\blicenced\b/g, 'licensed')
    .replace(/\blicencing\b/g, 'licensing')
    .trim()
}

const licenseRequirementSourceWordPattern = /\b(?:requires?|needs?)\b/i

export function hasRestrictiveSourceWord(
  text: string,
  includeLicenseRequirements = false,
): boolean {
  const normalized = text.normalize('NFKC').replace(/_+/g, ' ')
  // Lexical hints are not restriction verdicts; AST context controls masking.
  return (
    /\b(?:proprietary|closed\s+source|confidential|nondisclosure|non\s+disclosure|all\s+rights\s+reserved|prohibited|forbidden|permitted|allowed|neither|no|nor|not|never|isn|aren|wasn|weren|hasn|haven|hadn)\b/i.test(
      normalized,
    ) ||
    /\blicen[cs]ed(?:\s+only)?\s+for\b/i.test(normalized) ||
    (includeLicenseRequirements &&
      licenseRequirementSourceWordPattern.test(normalized))
  )
}

function hasLicenseRequirementSourceWord(text: string): boolean {
  return licenseRequirementSourceWordPattern.test(
    text.normalize('NFKC').replace(/_+/g, ' '),
  )
}

const plainHeaders = new Set(
  [
    ...licenseHeaders.flatMap(canonicalLicenseHeaderTexts),
    ...namedHeaderAliases.flatMap((entry) => entry.aliases),
    ...legacyAliases.map((entry) => entry.legacyId),
  ]
    .flatMap(orLaterHeaderTexts)
    .map(normalizePlainHeader),
)

// Normalized headers contain no regex metacharacters; require whole words.
const plainHeaderIdentifierPattern = new RegExp(
  `(?:^| )(?:${[...plainHeaders].join('|')})(?= |$)`,
)

export function hasLicenseHeaderSourceWord(text: string): boolean {
  return plainHeaderIdentifierPattern.test(normalizePlainHeader(text))
}

function hasEmbeddedSourceSyntax(
  root: unknown,
  ignoreScriptBodies = false,
): boolean {
  const pending: Array<{ node: unknown; withinContainer: boolean }> = [
    { node: root, withinContainer: false },
  ]
  while (pending.length > 0) {
    const { node, withinContainer } = pending.pop()!
    if (!isSyntaxNode(node)) continue
    const nestedContainer =
      withinContainer ||
      node.type === 'ArrayExpression' ||
      node.type === 'ObjectExpression'
    if (
      hasExplicitTypeSyntax(node) ||
      node.type.endsWith('Declaration') ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression' ||
      node.type === 'ClassExpression' ||
      node.type === 'ObjectMethod' ||
      node.type === 'MemberExpression' ||
      node.type === 'OptionalMemberExpression' ||
      (node.type === 'ObjectProperty' && node.computed === true) ||
      (nestedContainer &&
        /^(?:Assignment|Update|Call|OptionalCall|New|Await|TaggedTemplate)Expression$/.test(
          node.type,
        )) ||
      (node.type === 'TemplateLiteral' &&
        Array.isArray(node.expressions) &&
        node.expressions.length > 0) ||
      /^(?:JSXExpressionContainer|JSXSpreadAttribute|JSXSpreadChild)$/.test(
        node.type,
      ) ||
      (node.type === 'JSXOpeningElement' &&
        (node.typeParameters || node.typeArguments))
    )
      return true
    for (const [key, value] of Object.entries(node)) {
      if (
        ignoreScriptBodies &&
        key === 'children' &&
        node.type === 'JSXElement' &&
        isSyntaxNode(node.openingElement) &&
        isSyntaxNode(node.openingElement.name) &&
        node.openingElement.name.type === 'JSXIdentifier' &&
        typeof node.openingElement.name.name === 'string' &&
        node.openingElement.name.name.toLowerCase() === 'script'
      )
        continue
      if (Array.isArray(value)) {
        for (const child of value)
          if (isSyntaxNode(child))
            pending.push({ node: child, withinContainer: nestedContainer })
      } else if (isSyntaxNode(value)) {
        pending.push({ node: value, withinContainer: nestedContainer })
      }
    }
  }
  return false
}

function hasSourceStatements(
  source: ParseResult,
  ignoreScriptBodies = false,
  documentStarts?: ReadonlySet<number>,
): boolean {
  return source.program.body.some(
    sourceStatementPredicate(ignoreScriptBodies, documentStarts),
  )
}

function sourceStatementPredicate(
  ignoreScriptBodies = false,
  documentStarts?: ReadonlySet<number>,
): (statement: ParseResult['program']['body'][number]) => boolean {
  return (statement) => {
    if (statement.type === 'EmptyStatement') return false
    if (statement.type !== 'ExpressionStatement') return true
    const expressions = [statement.expression]
    while (expressions.length > 0) {
      const expression = expressions.pop()!
      if (hasExplicitTypeSyntax(expression)) return true
      if (expression.type === 'UnaryExpression') {
        if (/^(?:void|typeof|delete)$/.test(expression.operator)) return true
        expressions.push(expression.argument)
        continue
      } else if (
        expression.type === 'LogicalExpression' ||
        expression.type === 'BinaryExpression'
      ) {
        if (expression.left.type !== 'PrivateName')
          expressions.push(expression.left)
        expressions.push(expression.right)
        continue
      } else if (expression.type === 'SequenceExpression') {
        for (const child of expression.expressions) expressions.push(child)
        continue
      } else if (expression.type === 'ConditionalExpression') {
        expressions.push(
          expression.test,
          expression.consequent,
          expression.alternate,
        )
        continue
      } else if (
        expression.type === 'TSTypeAssertion' ||
        expression.type === 'TSNonNullExpression' ||
        expression.type === 'TSInstantiationExpression' ||
        expression.type === 'ParenthesizedExpression'
      ) {
        expressions.push(expression.expression)
        continue
      }
      if (
        expression.type === 'JSXElement' ||
        expression.type === 'JSXFragment'
      ) {
        if (hasEmbeddedSourceSyntax(expression, ignoreScriptBodies)) return true
        continue
      }
      if (documentStarts && expression.type === 'TaggedTemplateExpression') {
        let tag = expression.tag
        let start = expression.quasi.start
        while (tag.type === 'TaggedTemplateExpression') {
          start = tag.quasi.start
          tag = tag.tag
        }
        // Plain markup followed by a Markdown fence can also parse as a tag.
        if (
          typeof start === 'number' &&
          documentStarts.has(start) &&
          (tag.type === 'JSXElement' || tag.type === 'JSXFragment')
        ) {
          if (hasEmbeddedSourceSyntax(tag, true)) return true
          continue
        }
      }
      if (
        expression.type === 'CallExpression' &&
        !expression.typeParameters &&
        !expression.typeArguments &&
        expression.callee.type === 'Identifier' &&
        expression.arguments.length === 1 &&
        expression.arguments[0].type === 'StringLiteral'
      ) {
        const title = normalizePlainHeader(
          `${expression.callee.name} ${expression.arguments[0].value}`,
        )
        if (plainHeaders.has(title)) continue
      }
      if (
        expression.type === 'RegExpLiteral' ||
        /^(?:Assignment|Update|Call|OptionalCall|New|Await|TaggedTemplate)Expression$/.test(
          expression.type,
        ) ||
        hasEmbeddedSourceSyntax(expression, ignoreScriptBodies)
      )
        return true
    }
    return false
  }
}

// At a license-comment boundary every discarded statement needs its own proof:
// a bare identifier may be prose, even beside a valid declaration.
export function proseAfterLicenseComment(text: string): string | undefined {
  const source = parsedSource(text)
  if (!source) return undefined
  const kept: SourceRange[] = []
  let hasCode = false
  const isSourceStatement = sourceStatementPredicate()
  for (const node of source.program.body) {
    if (node.type !== 'LabeledStatement' && isSourceStatement(node))
      hasCode = true
    else if (
      node.type !== 'EmptyStatement' &&
      node.start != null &&
      node.end != null
    )
      kept.push({ start: node.start, end: node.end })
  }
  if (!hasCode) return undefined
  for (const node of [
    ...source.program.directives,
    ...(source.comments ?? []),
  ]) {
    if (node.start != null && node.end != null)
      kept.push({ start: node.start, end: node.end })
  }
  kept.sort((a, b) => a.start - b.start || b.end - a.end)
  let end = 0
  const parts: string[] = []
  for (const range of kept) {
    if (range.end <= end) continue
    parts.push(text.slice(Math.max(end, range.start), range.end))
    end = range.end
  }
  return parts.join('\n')
}

export function sourceContainerExclusions(
  text: string,
  documentStarts: ReadonlySet<number>,
): Array<SourceRange & { includeStart: boolean }> {
  const source = parsedSource(text)
  if (!source) return []
  const hasSourceStatement = hasSourceStatements(source, true, documentStarts)
  const ranges: Array<SourceRange & { includeStart: boolean }> = []
  const pending: unknown[] = [source.program, ...(source.comments ?? [])]
  while (pending.length > 0) {
    const node = pending.pop()
    if (!isSyntaxNode(node)) continue
    if (
      (/^(?:StringLiteral|DirectiveLiteral|TemplateLiteral|RegExpLiteral|CommentBlock|CommentLine)$/.test(
        node.type,
      ) ||
        (hasSourceStatement &&
          /^(?:JSXElement|JSXFragment)$/.test(node.type))) &&
      typeof node.start === 'number' &&
      typeof node.end === 'number'
    ) {
      ranges.push({
        start: node.start,
        end: node.end,
        includeStart: node.type === 'JSXElement' || node.type === 'JSXFragment',
      })
      continue
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value) if (isSyntaxNode(child)) pending.push(child)
      } else if (isSyntaxNode(value)) pending.push(value)
    }
  }
  return ranges
}

// SPDX extraction must distinguish confirmed prefix updates from SQL shells.
export function sourcePrefixDecrementStarts(text: string): Set<number> {
  const starts = new Set<number>()
  maskJavaScriptLiterals(text, false, false, { prefixDecrementStarts: starts })
  return starts
}

export function maskJavaScriptLiterals(
  text: string,
  force = false,
  normalizeLineEndings = false,
  {
    prefixDecrementStarts,
    statementLabelStarts,
  }: {
    prefixDecrementStarts?: Set<number>
    statementLabelStarts?: Set<number>
  } = {},
): string | undefined {
  const source = parsedSource(text, force, normalizeLineEndings)
  if (!source) return undefined
  const hasSourceStatement = force || hasSourceStatements(source)
  const hasCommentOnlySource =
    normalizeLineEndings && isCommentOnlySource(source)
  const hasMarkup = source.program.body.some(
    (statement) =>
      statement.type === 'ExpressionStatement' &&
      /^(?:JSXElement|JSXFragment)$/.test(statement.expression.type),
  )
  if (!hasSourceStatement && !hasMarkup && !hasCommentOnlySource)
    return undefined

  const ranges: SourceRange[] = []
  const ambiguousCommentStarts: number[] = []
  const explicitStatementStarts: number[] = []
  const expressionStatementStarts: number[] = []
  const memberPropertyStarts = new Set<number>()
  const bindings = topLevelSourceBindings(source)
  const bindingNames = new Set(bindings.map(({ name }) => name))
  const boundCallReferences = new Map<number, string>()
  const pending: Array<{
    node: unknown
    withinMemberProperty: boolean
    withinSourceStatement: boolean
    sourceContextStart?: number
    withinReferenceExpression: boolean
  }> = [
    {
      node: source.program,
      withinMemberProperty: false,
      withinSourceStatement: force,
      withinReferenceExpression: false,
    },
  ]
  while (pending.length > 0) {
    const {
      node,
      withinMemberProperty,
      withinSourceStatement,
      sourceContextStart: inheritedSourceContextStart,
      withinReferenceExpression,
    } = pending.pop()!
    if (!isSyntaxNode(node)) continue
    if (
      statementLabelStarts &&
      node.type === 'LabeledStatement' &&
      node.start != null
    )
      statementLabelStarts.add(node.start)
    const referenceExpression =
      withinReferenceExpression &&
      !(node.type === 'TSTypeAssertion' && !hasExplicitTypeSyntax(node))
    if (
      referenceExpression &&
      /^(?:Call|OptionalCall|New|TaggedTemplate)Expression$/.test(node.type)
    ) {
      let callee =
        node.type === 'TaggedTemplateExpression' ? node.tag : node.callee
      while (isSyntaxNode(callee)) {
        if (/^(?:MemberExpression|OptionalMemberExpression)$/.test(callee.type))
          callee = callee.object
        else if (
          /^(?:ParenthesizedExpression|TSNonNullExpression|TSInstantiationExpression)$/.test(
            callee.type,
          ) ||
          hasExplicitTypeSyntax(callee)
        )
          callee = callee.expression
        else break
      }
      if (
        isSyntaxNode(callee) &&
        callee.type === 'Identifier' &&
        typeof callee.name === 'string' &&
        typeof callee.start === 'number' &&
        bindingNames.has(callee.name)
      )
        boundCallReferences.set(callee.start, callee.name)
    }
    const isMemberExpression =
      /^(?:MemberExpression|OptionalMemberExpression)$/.test(node.type)
    if (
      isMemberExpression &&
      node.computed === false &&
      isSyntaxNode(node.property) &&
      node.property.type === 'Identifier' &&
      typeof node.property.start === 'number'
    )
      memberPropertyStarts.add(node.property.start)
    const explicitSourceStatement =
      hasExplicitTypeSyntax(node) ||
      node.type === 'TSDeclareFunction' ||
      (/(?:Declaration|Statement)$/.test(node.type) &&
        !/^(?:Empty|Expression|Block|Labeled)Statement$/.test(node.type))
    const identifierSourceStatement =
      explicitSourceStatement ||
      /^(?:FunctionExpression|ArrowFunctionExpression|ClassExpression|ObjectMethod)$/.test(
        node.type,
      )
    const sourceContextStart =
      inheritedSourceContextStart ??
      (identifierSourceStatement && typeof node.start === 'number'
        ? node.start
        : undefined)
    if (explicitSourceStatement && typeof node.start === 'number')
      explicitStatementStarts.push(node.start)
    else if (identifierSourceStatement && sourceContextStart !== undefined)
      expressionStatementStarts.push(sourceContextStart)
    if (
      !force &&
      node.type === 'UpdateExpression' &&
      node.prefix === true &&
      node.operator === '--' &&
      typeof node.start === 'number'
    )
      ambiguousCommentStarts.push(node.start)
    if (
      /^(?:JSXOpeningElement|JSXClosingElement)$/.test(node.type) &&
      isSyntaxNode(node.name) &&
      typeof node.name.start === 'number' &&
      typeof node.name.end === 'number'
    ) {
      ranges.push({
        start: node.name.start,
        end: node.name.end,
        placeholder: 'x',
      })
    }
    const isRequirementIdentifier =
      node.type === 'Identifier' &&
      typeof node.name === 'string' &&
      hasLicenseRequirementSourceWord(node.name) &&
      (withinMemberProperty || node.name.normalize('NFKC').includes('_'))
    const isRestrictiveIdentifier =
      node.type === 'Identifier' &&
      typeof node.name === 'string' &&
      hasRestrictiveSourceWord(node.name)
    const boundHeaderName =
      typeof node.start === 'number'
        ? boundCallReferences.get(node.start)
        : undefined
    const isHeaderIdentifier =
      node.type === 'Identifier' &&
      typeof node.name === 'string' &&
      (withinSourceStatement ||
        withinMemberProperty ||
        boundHeaderName !== undefined) &&
      hasLicenseHeaderSourceWord(node.name)
    const isLicenseIdentifier =
      isRestrictiveIdentifier || isRequirementIdentifier || isHeaderIdentifier
    if (
      // Plain markup masks only metadata, not surrounding quoted prose.
      (node.type === 'JSXAttribute' ||
        (hasSourceStatement &&
          (/^(?:StringLiteral|DirectiveLiteral|TemplateLiteral|RegExpLiteral|JSXElement|JSXFragment)$/.test(
            node.type,
          ) ||
            isLicenseIdentifier))) &&
      typeof node.start === 'number' &&
      typeof node.end === 'number'
    ) {
      ranges.push({
        start: node.start,
        end: node.end,
        identifier: node.type === 'Identifier',
        requirementIdentifier: isRequirementIdentifier,
        headerIdentifier:
          isHeaderIdentifier &&
          !isRestrictiveIdentifier &&
          !isRequirementIdentifier,
        boundHeaderName:
          withinSourceStatement || withinMemberProperty
            ? undefined
            : boundHeaderName,
        sourceContextStart,
        memberProperty: withinMemberProperty,
        placeholder:
          node.type === 'JSXAttribute'
            ? ' '
            : node.type === 'Identifier'
              ? 'x'
              : node.type === 'RegExpLiteral'
                ? '/x/'
                : undefined,
      })
      // Outer template and JSX ranges include nested strings and expressions.
      if (node.type !== 'StringLiteral' && node.type !== 'DirectiveLiteral')
        continue
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value)
          if (isSyntaxNode(child))
            pending.push({
              node: child,
              withinMemberProperty,
              withinSourceStatement:
                withinSourceStatement || identifierSourceStatement,
              sourceContextStart,
              withinReferenceExpression:
                referenceExpression ||
                (node.type === 'Program' &&
                  child.type === 'ExpressionStatement'),
            })
      } else if (isSyntaxNode(value)) {
        pending.push({
          node: value,
          withinMemberProperty:
            withinMemberProperty ||
            (isMemberExpression && value === node.property),
          withinSourceStatement:
            withinSourceStatement || identifierSourceStatement,
          sourceContextStart,
          withinReferenceExpression: referenceExpression,
        })
      }
    }
  }
  if (
    !prefixDecrementStarts &&
    ranges.length === 0 &&
    (!normalizeLineEndings || !/[\u2028\u2029]/.test(text))
  )
    return text
  ranges.sort((left, right) => left.start - right.start || right.end - left.end)

  // SQL comments continue past semicolons and other expression boundaries.
  const ambiguousComments: SourceRange[] = []
  for (const start of ambiguousCommentStarts.sort(
    (left, right) => left - right,
  )) {
    if (start < (ambiguousComments.at(-1)?.end ?? 0)) continue
    let end = start
    while (end < text.length && text[end] !== '\r' && text[end] !== '\n')
      end += 1
    ambiguousComments.push({ start, end })
  }
  // A declaration parsed from a possible SQL comment is not a JS binding.
  const visibleBindings = new Set<string>()
  let bindingCommentIndex = 0
  for (const binding of bindings.sort(
    (left, right) => left.start - right.start,
  )) {
    while (
      bindingCommentIndex < ambiguousComments.length &&
      ambiguousComments[bindingCommentIndex].end <= binding.start
    )
      bindingCommentIndex += 1
    const comment = ambiguousComments[bindingCommentIndex]
    if (!comment || comment.start > binding.start)
      visibleBindings.add(binding.name)
  }
  // Apparent statements inside a possible SQL comment cannot establish JS.
  const unambiguousStatementStarts = (starts: number[]): number[] => {
    let statementCommentIndex = 0
    return starts
      .sort((left, right) => left - right)
      .filter((start) => {
        while (
          statementCommentIndex < ambiguousComments.length &&
          ambiguousComments[statementCommentIndex].end <= start
        )
          statementCommentIndex += 1
        const comment = ambiguousComments[statementCommentIndex]
        return !comment || comment.start > start
      })
  }
  const hasStatementContext =
    force || unambiguousStatementStarts(explicitStatementStarts).length > 0
  const expressionContextStarts = new Set(
    unambiguousStatementStarts(expressionStatementStarts),
  )
  if (prefixDecrementStarts) {
    // SPDX extraction needs proof before --, never inside a possible SQL comment.
    const firstSourceStart = Math.min(
      unambiguousStatementStarts(explicitStatementStarts)[0] ?? Infinity,
      expressionContextStarts.values().next().value ?? Infinity,
    )
    for (const start of ambiguousCommentStarts) {
      if (firstSourceStart < start) prefixDecrementStarts.add(start)
    }
  }
  // Analyze JS line endings only after masking, without changing possible SQL scope.
  const finish = (masked: string): string =>
    normalizeLineEndings &&
    (hasSourceStatement || hasCommentOnlySource) &&
    (force || ambiguousComments.length === 0 || hasStatementContext)
      ? masked.replace(/[\u2028\u2029]/g, '\n')
      : masked
  if (ranges.length === 0) return finish(text)
  const comments = source.comments ?? []
  const firstStatementStart =
    source.program.body.find((statement) => statement.type !== 'EmptyStatement')
      ?.start ?? 0
  const hasLeadingComment = comments.some(
    (comment) =>
      typeof comment.end === 'number' && comment.end <= firstStatementStart,
  )
  const canMaskExpressionIdentifiers =
    hasLeadingComment && ambiguousComments.length === 0
  const parts: string[] = []
  let copiedThrough = 0
  let commentIndex = 0
  let lineHasCode = false
  let lineScan = 0
  let identifierCommentIndex = 0
  const mask = (start: number, end: number): string =>
    text.slice(start, end).replace(/[^\r\n\u2028\u2029]/g, ' ')
  for (const range of ranges) {
    if (range.start < copiedThrough) continue
    if (range.identifier) {
      while (
        identifierCommentIndex < ambiguousComments.length &&
        ambiguousComments[identifierCommentIndex].end <= range.start
      )
        identifierCommentIndex += 1
      const comment = ambiguousComments[identifierCommentIndex]
      // New expression scopes do not relax the existing SQL ambiguity policy.
      if (
        comment &&
        comment.start <= range.start &&
        (range.headerIdentifier || !hasStatementContext)
      )
        continue
    }
    if (
      range.headerIdentifier &&
      range.boundHeaderName !== undefined &&
      !visibleBindings.has(range.boundHeaderName)
    )
      continue
    // Extracted comment fragments can resemble calls or other expressions.
    if (
      range.identifier &&
      !hasStatementContext &&
      !(
        (range.sourceContextStart !== undefined &&
          expressionContextStarts.has(range.sourceContextStart)) ||
        (expressionContextStarts.size > 0 && range.memberProperty) ||
        (canMaskExpressionIdentifiers &&
          (memberPropertyStarts.has(range.start) ||
            range.requirementIdentifier))
      )
    )
      continue
    parts.push(text.slice(copiedThrough, range.start))
    while (lineScan < range.start) {
      const character = text[lineScan]
      if (
        character === '\r' ||
        character === '\n' ||
        character === '\u2028' ||
        character === '\u2029'
      )
        lineHasCode = false
      else if (!/\s/.test(character)) lineHasCode = true
      lineScan += 1
    }
    // Keep import and trailing-comment boundaries without inventing numeric suffixes.
    const placeholder =
      range.placeholder ??
      (lineHasCode
        ? /[\r\n\u2028\u2029]/.test(text[range.start + 1])
          ? '$'
          : '""'
        : ' ')
    parts.push(placeholder)
    let maskedThrough = range.start + placeholder.length
    while (commentIndex < comments.length) {
      const comment = comments[commentIndex]
      if (comment.start === undefined || comment.end === undefined) {
        commentIndex += 1
        continue
      }
      if (comment.start >= range.end) break
      commentIndex += 1
      if (comment.start < range.start) continue
      parts.push(
        mask(maskedThrough, comment.start),
        text.slice(comment.start, comment.end),
      )
      maskedThrough = comment.end
    }
    parts.push(mask(maskedThrough, range.end))
    copiedThrough = range.end
  }
  parts.push(text.slice(copiedThrough))
  return finish(parts.join(''))
}
