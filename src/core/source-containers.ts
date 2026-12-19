import { parser as cppParser } from '@lezer/cpp'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { html, Parser, type DefaultTreeAdapterTypes, type Token } from 'parse5'
import { maskSpdxSnippets } from './spdx-snippet'
import {
  maskJavaScriptLiterals,
  sourceContainerExclusions,
} from './source-literals'

type MaskSource = (text: string) => string
type DocumentContext = 'infer' | 'html'
type SourceRanges = (
  text: string,
  commentEndAt: HtmlCommentEndAt,
) => Array<{ start: number; end: number }>
export type HtmlCommentEndAt = (
  text: string,
  start: number,
) => number | undefined

interface Container {
  start: number
  end: number
  textData?: { start: number; end: number }
  mask: (separateContainers: boolean) => string
}

interface HtmlTag {
  tagName: string
  location: Token.LocationWithAttributes
  selfClosing: boolean
  bodyEnd?: number
  hasExplicitEndTag?: boolean
  cssBodyEnd?: number
}

interface HtmlSource {
  fragment: DefaultTreeAdapterTypes.DocumentFragment
  elements: DefaultTreeAdapterTypes.Element[]
  tags: HtmlTag[]
  doctypes: Token.Location[]
  commentEnds?: Map<number, number>
  hasRootHtmlComment: boolean
}

const javaScriptLanguages = /^(?:[cm]?[jt]s|[jt]sx|javascript|typescript)$/i
const javaScriptMimeTypes =
  /^(?:(?:application|text)\/(?:x-)?(?:java|ecma)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/i
const htmlWhitespace = /[\t\n\f\r ]/
const htmlExampleTag = /^(?:pre|code|samp|template)$/
const scriptingEnabled = true
const strictCppParser = cppParser.configure({ strict: true })
const knownHtmlTagNames = Object.values(html.TAG_NAMES)
  .map((name) => name.toLowerCase())
  .filter((name) => html.getTagID(name) !== html.TAG_ID.UNKNOWN)
  .join('|')
const htmlSyntaxPattern = new RegExp(
  String.raw`<(?:[A-Za-z][A-Za-z0-9:-]*[\t\n\f\r ][^<>]*[=:]|/[A-Za-z]|!doctype\b|(?:${knownHtmlTagNames})(?=[\t\n\f\r />]))`,
  'i',
)

function isHtmlTextDataTag(tagName: string): boolean {
  return (
    tagName === 'title' ||
    tagName === 'textarea' ||
    (tagName !== 'script' &&
      tagName !== 'style' &&
      html.hasUnescapedText(tagName, scriptingEnabled))
  )
}

function blank(text: string): string {
  return text.replace(/[^\r\n]/g, ' ')
}

function trimHtmlWhitespace(text: string): string {
  let start = 0
  let end = text.length
  while (start < end && htmlWhitespace.test(text[start])) start += 1
  while (end > start && htmlWhitespace.test(text[end - 1])) end -= 1
  return text.slice(start, end)
}

function startsMarkup(text: string, offset: number): boolean {
  while (offset > 0 && /[\t\f ]/.test(text[offset - 1])) offset--
  return offset === 0 || /[\r\n>]/.test(text[offset - 1])
}

// Only a parsed label at this offset is executable; a caption can live in a
// comment in the very same file.
export function sourceStatementLabelStarts(text: string): Set<number> {
  const starts = new Set<number>()
  if (
    maskJavaScriptLiterals(text, false, false, {
      statementLabelStarts: starts,
    }) !== undefined
  )
    return starts
  if (text.includes('{') && isCppSource(text)) {
    const cursor = cppParser.parse(text.replace(/\r(?!\n)/g, '\n')).cursor()
    do {
      if (cursor.name === 'LabeledStatement') starts.add(cursor.from)
    } while (cursor.next())
  }
  return starts
}

export function isCppSource(text: string): boolean {
  const source = text.replace(/\r\n?/g, '\n') + '\n'
  try {
    strictCppParser.parse(source)
    return true
  } catch {
    // Declared macro names may not match the grammar's uppercase fallback.
  }
  if (!source.includes('#')) return false
  try {
    const tree = cppParser.parse(source)
    const macros = new Map<string, string>()
    let cursor = tree.cursor()
    do {
      if (cursor.name !== 'PreprocDirective') continue
      const directive = cursor.node
      if (directive.firstChild?.name !== '#define') continue
      const identifier = directive.getChild('Identifier')
      if (!identifier) continue
      const name = source.slice(identifier.from, identifier.to)
      if (!macros.has(name))
        macros.set(name, `__WHAT_LICENSE_MACRO_${macros.size}`)
    } while (cursor.next())
    if (macros.size === 0) return false
    const parts: string[] = []
    let copiedThrough = 0
    cursor = tree.cursor()
    do {
      if (
        cursor.from < copiedThrough ||
        (!cursor.name.endsWith('Identifier') && cursor.name !== 'MacroName')
      )
        continue
      const replacement = macros.get(source.slice(cursor.from, cursor.to))
      if (replacement === undefined) continue
      parts.push(source.slice(copiedThrough, cursor.from), replacement)
      copiedThrough = cursor.to
    } while (cursor.next())
    parts.push(source.slice(copiedThrough))
    // Recovered tokens only locate macro names; the projection must parse strictly.
    strictCppParser.parse(parts.join(''))
    return true
  } catch {
    return false
  }
}

function isLicensePlaceholder(text: string, tag: HtmlTag): boolean {
  return (
    html.getTagID(tag.tagName) === html.TAG_ID.UNKNOWN &&
    !tag.hasExplicitEndTag &&
    !tag.tagName.includes('-') &&
    /^<[A-Za-z][A-Za-z0-9 _-]*>$/.test(
      text.slice(tag.location.startOffset, tag.location.endOffset),
    )
  )
}

// Call in source order to test fragments against independently quoted ranges.
function quotedFragmentProbe(
  text: string,
  pattern = /(?<!\\)(?:"(?:\\[^\r\n]|[^"\\\r\n])*"|`(?:\\[^\r\n]|[^`\\\r\n])*`|(?<!\w)'(?:\\[^\r\n]|[^'\\\r\n])*')/g,
) {
  const quotes = text.matchAll(pattern)
  let quote: IteratorResult<RegExpExecArray> | undefined
  return ({
    startOffset: start,
    endOffset: end,
  }: Pick<Token.Location, 'startOffset' | 'endOffset'>) => {
    quote ??= quotes.next()
    while (!quote.done && quote.value.index + quote.value[0].length <= start)
      quote = quotes.next()
    return !quote.done &&
      quote.value.index < start &&
      end < quote.value.index + quote.value[0].length
      ? quote.value
      : undefined
  }
}

function htmlSource(
  text: string,
  context: DocumentContext,
  includeBareComments = false,
): HtmlSource | undefined {
  if (
    !text.includes('<') ||
    (!includeBareComments && !htmlSyntaxPattern.test(text))
  )
    return undefined
  const parser =
    Parser.getFragmentParser<DefaultTreeAdapterTypes.DefaultTreeAdapterMap>(
      null,
      {
        scriptingEnabled,
        sourceCodeLocationInfo: true,
      },
    )
  const tags = new Map<number, HtmlTag>()
  const doctypes: Token.Location[] = []
  const consumeDoctype = parser.onDoctype.bind(parser)
  parser.onDoctype = (token) => {
    if (token.location) doctypes.push(token.location)
    consumeDoctype(token)
  }
  // Tree construction can discard tags or merge their attributes into earlier nodes.
  const recordTag = (token: Token.TagToken) => {
    if (token.location)
      tags.set(token.location.startOffset, {
        tagName: token.tagName,
        location: token.location,
        selfClosing: token.selfClosing,
      })
  }
  const consumeStartTag = parser.onStartTag.bind(parser)
  const fragmentRoot = parser.openElements.current
  const isQuotedTag = quotedFragmentProbe(text)
  parser.onStartTag = (token) => {
    if (
      context === 'infer' &&
      (isHtmlTextDataTag(token.tagName) ||
        htmlExampleTag.test(token.tagName)) &&
      token.location &&
      parser.openElements.current === fragmentRoot &&
      doctypes.length === 0
    ) {
      // A quoted tag name in prose does not open a document container.
      if (
        !startsMarkup(text, token.location.startOffset) &&
        isQuotedTag(token.location)
      )
        return
    }
    recordTag(token)
    consumeStartTag(token)
  }
  const consumeEndTag = parser.onEndTag.bind(parser)
  parser.onEndTag = (token) => {
    recordTag(token)
    consumeEndTag(token)
  }
  parser.tokenizer.write(text, true)
  const fragment = parser.getFragment()
  const pending: DefaultTreeAdapterTypes.Node[] = [fragment]
  const elements = new Map<number, DefaultTreeAdapterTypes.Element>()
  let commentEnds: Map<number, number> | undefined
  while (pending.length > 0) {
    const node = pending.pop()!
    if ('childNodes' in node) {
      for (const child of node.childNodes) pending.push(child)
    }
    if ('content' in node) pending.push(node.content)
    if (node.nodeName === '#comment' && node.sourceCodeLocation) {
      const { startOffset, endOffset } = node.sourceCodeLocation
      // A complete comment delimits source even after a fragment's text node.
      // This range prevents literal pairing; it does not promote a declaration.
      const closedComment =
        text.startsWith('<!--', startOffset) &&
        text.startsWith('-->', endOffset - 3)
      if (
        closedComment ||
        node.parentNode !== fragment ||
        startsMarkup(text, startOffset)
      )
        (commentEnds ??= new Map()).set(startOffset, endOffset)
    }
    if ('tagName' in node && node.sourceCodeLocation?.startTag) {
      elements.set(node.sourceCodeLocation.startOffset, node)
      const tag = tags.get(node.sourceCodeLocation.startOffset)
      if (tag) {
        tag.hasExplicitEndTag = node.sourceCodeLocation.endTag !== undefined
        if (node.namespaceURI === html.NS.HTML && node.tagName === 'style') {
          const type = node.attrs.find(({ name }) => name === 'type')?.value
          if (!type || trimHtmlWhitespace(type).toLowerCase() === 'text/css')
            tag.cssBodyEnd =
              node.sourceCodeLocation.endTag?.startOffset ?? text.length
        }
        if (!isLicensePlaceholder(text, tag))
          tag.bodyEnd =
            node.sourceCodeLocation.endTag?.startOffset ??
            node.sourceCodeLocation.endOffset
      }
    }
  }
  return {
    fragment,
    elements: [...elements.values()],
    tags: [...tags.values()],
    doctypes,
    commentEnds,
    hasRootHtmlComment: fragment.childNodes.some((node) => {
      const location = node.sourceCodeLocation
      return (
        node.nodeName === '#comment' &&
        location &&
        text.startsWith('<!--', location.startOffset) &&
        text.startsWith('-->', location.endOffset - 3)
      )
    }),
  }
}

function htmlSpdxCommentContainers(
  text: string,
  document: HtmlSource,
): Container[] {
  const markup = [
    ...document.doctypes.map((location) => ({ tagName: '!doctype', location })),
    ...document.tags,
  ]
  const headers = new Set<number>()
  const pending: DefaultTreeAdapterTypes.Node[] = [document.fragment]
  while (pending.length) {
    const node = pending.pop()!
    if ('tagName' in node && htmlExampleTag.test(node.tagName)) continue
    if ('childNodes' in node) {
      for (const child of node.childNodes) pending.push(child)
    }
    if (!('data' in node) || !node.sourceCodeLocation) continue
    const location = node.sourceCodeLocation
    if (
      !text.startsWith('<!--', location.startOffset) ||
      !text.startsWith('-->', location.endOffset - 3)
    )
      continue
    markup.push({ tagName: '#comment', location })
    if (/^\s*SPDX-License-Identifier:/i.test(node.data))
      headers.add(location.startOffset)
  }

  const containers: Container[] = []
  if (!headers.size) return containers
  const closingTags = new Map<number, number>()
  for (const node of document.elements) {
    const location = node.sourceCodeLocation
    if (location?.endTag)
      closingTags.set(location.startOffset, location.endTag.startOffset)
  }
  markup.sort((a, b) => a.location.startOffset - b.location.startOffset)
  // Fragment construction discards document wrappers. Match their actual tokens.
  const shellEnds = new Map<string, number>()
  for (let i = markup.length - 1; i >= 0; i--) {
    const { tagName, location } = markup[i]
    const start = location.startOffset
    if (tagName === '!doctype') {
      closingTags.set(start, shellEnds.get('html') ?? text.length)
    } else if (tagName === 'html' || tagName === 'head' || tagName === 'body') {
      if (text.startsWith('</', start)) shellEnds.set(tagName, start)
      else {
        const close = shellEnds.get(tagName)
        if (close !== undefined) closingTags.set(start, close)
      }
    }
  }
  const anchoredCloses = new Set<number>()
  let codeLines: Set<number> | undefined
  let enclosingEnd = 0
  let previousEnd = 0
  let markupEnd = 0
  for (const { location } of markup) {
    const { startOffset: start, endOffset: end, startLine } = location
    let before = start
    while (before > 0 && /[\t\f ]/.test(text[before - 1])) before--
    const followsMarkup = markupEnd > 0 && before === markupEnd
    // Outside established markup, start only at the source boundary or after
    // standalone declarations, not at a tag on a fresh line inside an example.
    const startsSection =
      (!before || /[\r\n]/.test(text[before - 1])) &&
      (start < enclosingEnd ||
        (previousEnd === markupEnd &&
          onlySpdxPreamble(text.slice(previousEnd, start)) &&
          (before === start ||
            !(codeLines ??= rootMarkdownCodeLines(text)).has(startLine))))
    previousEnd = end
    if (!followsMarkup && !startsSection && !anchoredCloses.has(start)) continue
    markupEnd = end
    const close = closingTags.get(start)
    if (close !== undefined) {
      anchoredCloses.add(close)
      enclosingEnd = Math.max(enclosingEnd, close)
    }
    if (followsMarkup && headers.has(start))
      containers.push({ start, end, mask: () => '\n' + text.slice(start, end) })
  }
  return containers
}

function rootMarkdownCodeLines(text: string): Set<number> {
  const lines = new Set<number>()
  for (const block of fromMarkdown(text).children) {
    if (block.type !== 'code' || !block.position) continue
    const { start, end } = block.position
    for (let line = start.line; line <= end.line; line++) lines.add(line)
  }
  return lines
}

function onlySpdxPreamble(text: string): boolean {
  if (!text.trim()) return true
  const header =
    /^\s*(?:(?:[#;]+|\/\/[/!]*|\/\*+!?|\*+|--|-)\s*)?SPDX-License-Identifier:/i
  return text
    .split(/\r\n?|\n/)
    .every((line) => !line.trim() || header.test(line))
}

function documentSourceExclusions(
  tags: HtmlTag[],
  doctypeStarts: number[],
  exclusions: Array<{ start: number; end: number; includeStart?: boolean }>,
  containers: Container[],
): typeof exclusions {
  // A container's data cannot open a source range around subsequent attributes.
  exclusions = exclusions.filter(
    (range) =>
      !containers.some(
        ({ start, end }) => start < range.start && range.start < end,
      ),
  )
  const hasDocumentType = doctypeStarts.some(
    (offset) =>
      !exclusions.some(({ start, end }) => start <= offset && offset < end) &&
      !containers.some(({ start, end }) => start <= offset && offset < end),
  )
  if (hasDocumentType) {
    // A real doctype makes comment-like body text HTML, not source syntax.
    exclusions = []
  } else {
    const bodies = tags.filter(({ location, bodyEnd }) => {
      if (bodyEnd === undefined) return false
      if (
        exclusions.some(
          ({ start, end }) =>
            start <= location.startOffset && location.startOffset < end,
        )
      )
        return false
      return true
    })
    // HTML text cannot extend a source comment beyond its containing element.
    exclusions = exclusions.filter(
      (range) =>
        !bodies.some(
          ({ location, bodyEnd }) =>
            location.endOffset <= range.start && range.start < bodyEnd!,
        ),
    )
  }
  return exclusions
}

function maskHtmlTagData(
  text: string,
  tags: HtmlTag[],
  exclusions: Array<{ start: number; end: number; includeStart?: boolean }>,
  containers: Container[],
  context: DocumentContext,
): string {
  const ranges: Array<{ start: number; end: number; masked: string }> = []
  let sourceChecked = false
  let sourceMask: string | undefined
  for (const htmlTag of tags) {
    const { location: tag, selfClosing } = htmlTag
    const attributes = Object.values(tag.attrs ?? {})
    if (attributes.length === 0 && htmlTag.cssBodyEnd === undefined) continue
    if (
      containers.some(
        ({ start, end }) => start <= tag.startOffset && tag.startOffset < end,
      ) ||
      exclusions.some(
        ({ start, end, includeStart }) =>
          (start < tag.startOffset ||
            (includeStart && start === tag.startOffset)) &&
          tag.startOffset < end,
      )
    )
      continue
    if (htmlTag.cssBodyEnd !== undefined) {
      const start = tag.endOffset
      const end = htmlTag.cssBodyEnd
      const body = text.slice(start, end)
      if (/\\[\r\n\f]/.test(body)) {
        const masked = maskCssContinuedStrings(body)
        if (masked !== body) ranges.push({ start, end, masked })
      }
    }
    if (attributes.length === 0) continue
    const opening = text.slice(tag.startOffset, tag.endOffset)
    // Angle-bracket placeholders in license prose are not unclosed HTML elements.
    if (isLicensePlaceholder(text, htmlTag)) continue
    const prefix = /^<\/?[^\t\n\f\r />]+/.exec(opening)!
    const start = tag.startOffset + prefix[0].length
    const end = tag.endOffset - (selfClosing ? 2 : 1)
    if (context === 'infer' && !sourceChecked) {
      sourceMask = maskJavaScriptLiterals(text, true)
      sourceChecked = true
    }
    if (sourceMask !== undefined) {
      // Source syntax, including real comments in type arguments, takes precedence.
      ranges.push({ start, end, masked: sourceMask.slice(start, end) })
      continue
    }
    let masked = blank(text.slice(start, end))
    // Keep HTML-only syntax from becoming JSX after its attributes are blanked.
    const marker =
      attributes.reduce(
        (first, attribute) => Math.min(first, attribute.startOffset),
        end,
      ) - start
    if (marker >= 0 && marker < masked.length)
      masked = masked.slice(0, marker) + '?' + masked.slice(marker + 1)
    ranges.push({ start, end, masked })
    // Attribute data cannot open a source range around later tags.
    exclusions = exclusions.filter(
      (range) => range.start < start || range.start >= end,
    )
  }
  ranges.sort((left, right) => left.start - right.start)
  const parts: string[] = []
  let copiedThrough = 0
  for (const range of ranges) {
    if (range.start < copiedThrough) continue
    parts.push(text.slice(copiedThrough, range.start), range.masked)
    copiedThrough = range.end
  }
  parts.push(text.slice(copiedThrough))
  return parts.join('')
}

function htmlTextDataContainer(
  text: string,
  node: DefaultTreeAdapterTypes.Element,
  knownHtml: boolean,
): Container | undefined {
  const opening = node.sourceCodeLocation?.startTag
  if (!opening) return undefined
  const closing = node.sourceCodeLocation?.endTag
  const start = opening.startOffset
  // parse5 never emits an end tag for HTML plaintext, even for </plaintext>.
  const end = closing?.endOffset ?? text.length
  if (!knownHtml && node.parentNode?.nodeName === '#document-fragment') {
    // An unclosed inline prose mention is not a control extending to EOF.
    if (!closing) {
      let before = start
      while (before > 0 && /[\t\f ]/.test(text[before - 1])) before -= 1
      if (before > 0 && !/[>\r\n]/.test(text[before - 1])) {
        const firstContent = node.parentNode.childNodes.find(
          (child) =>
            child.nodeName !== '#comment' &&
            !('value' in child && !child.value.trim()),
        )
        if (!firstContent || !('tagName' in firstContent)) return undefined
      }
    }
  }
  // HTML tag names ignore case; JSX requires matching case. Keep that distinction
  // even when the original default or attributes were the only HTML evidence.
  const shell = (tag: Token.Location, prefix: string): string =>
    prefix +
    blank(text.slice(tag.startOffset + prefix.length, tag.endOffset - 1)) +
    '>'
  return {
    start,
    end,
    textData: {
      start: opening.endOffset,
      end: closing?.startOffset ?? end,
    },
    mask: (separateContainers) =>
      separateContainers
        ? '\n' + blank(text.slice(start + 1, end))
        : shell(opening, '<' + node.tagName) +
          blank(text.slice(opening.endOffset, closing?.startOffset ?? end)) +
          (closing ? shell(closing, '</' + node.tagName.toUpperCase()) : ''),
  }
}

function htmlElementContainers(
  text: string,
  maskSource: MaskSource,
  document: HtmlSource | undefined,
  normalizeSourceLineEndings: boolean,
  context: DocumentContext,
): Container[] {
  const containers: Container[] = []
  if (!document) return containers
  let labels: ReturnType<typeof htmlExampleLabels> | undefined
  for (const node of document.elements) {
    if (
      node.namespaceURI === html.NS.HTML &&
      htmlExampleTag.test(node.tagName)
    ) {
      const location = node.sourceCodeLocation!
      labels ??= htmlExampleLabels(text, document)
      const label = labels.get(location.startOffset)
      if (label && label.node.parentNode === node.parentNode) {
        // Keep any genuine HTML comments between the visible siblings intact.
        const start = label.node.sourceCodeLocation!.startOffset
        const labelEnd = label.maskEnd
        const end = location.endOffset
        containers.push({
          start,
          end,
          mask: () =>
            blank(text.slice(start, labelEnd)) +
            text.slice(labelEnd, location.startOffset) +
            blank(text.slice(location.startOffset, end)),
        })
      }
    }
    if (node.namespaceURI === html.NS.HTML && isHtmlTextDataTag(node.tagName)) {
      const container = htmlTextDataContainer(
        text,
        node,
        context === 'html' || document.doctypes.length > 0,
      )
      if (container) containers.push(container)
      continue
    }
    if (node.tagName !== 'script') continue
    const location = node.sourceCodeLocation
    if (!location?.startTag) continue
    const start = location.startOffset
    const bodyStart = location.startTag.endOffset
    const end = node.childNodes.reduce(
      (offset, child) =>
        Math.max(offset, child.sourceCodeLocation?.endOffset ?? offset),
      Math.max(location.endOffset, bodyStart),
    )
    const bodyEnd = location.endTag?.startOffset ?? end
    const type = node.attrs.find(
      (attribute) => attribute.name === 'type',
    )?.value
    const language = node.attrs.find(
      (attribute) => attribute.name === 'language',
    )?.value
    const scriptType = type ?? (language ? 'text/' + language : '')
    const isJavaScript =
      scriptType === '' ||
      /^module$/i.test(scriptType) ||
      javaScriptMimeTypes.test(
        type === undefined ? scriptType : trimHtmlWhitespace(scriptType),
      )
    containers.push({
      start,
      end,
      mask: (separateContainers) => {
        const body = text.slice(bodyStart, bodyEnd)
        const maskedBody = isJavaScript
          ? maskSpdxSnippets(
              maskJavaScriptLiterals(body, true, normalizeSourceLineEndings) ??
                maskSource(body),
            )
          : blank(body)
        if (separateContainers) return '\n' + maskedBody + '\n'
        // Keep the script shell stable for subsequent normalization passes.
        let opening =
          text.slice(start, start + 7) +
          blank(text.slice(start + 7, bodyStart - 1)) +
          '>'
        const attributeName = type === undefined ? 'language' : 'type'
        const attributeLocation = location.attrs?.[attributeName]
        if (!isJavaScript && attributeLocation) {
          const rawAttribute = text.slice(
            attributeLocation.startOffset,
            attributeLocation.endOffset,
          )
          const valueStart = rawAttribute.indexOf('=') + 1
          const maskedAttribute =
            rawAttribute.slice(0, valueStart) +
            rawAttribute.slice(valueStart).replace(/[^\s'"]/g, 'x')
          opening =
            opening.slice(0, attributeLocation.startOffset - start) +
            maskedAttribute +
            opening.slice(attributeLocation.endOffset - start)
        }
        return opening + maskedBody + text.slice(bodyEnd, end)
      },
    })
  }
  return containers
}

function htmlExampleLabels(text: string, document: HtmlSource) {
  const labels = new Map<
    number,
    { node: DefaultTreeAdapterTypes.Element; maskEnd: number }
  >()
  for (const node of document.elements) {
    if (
      node.namespaceURI !== html.NS.HTML ||
      !/^(?:p|h[1-6])$/.test(node.tagName)
    )
      continue
    const location = node.sourceCodeLocation!
    if (!location.endTag && node.tagName !== 'p') continue
    const maskEnd = htmlExampleLabelMaskEnd(node)
    if (maskEnd === undefined) continue
    let next = location.endOffset
    for (;;) {
      while (next < text.length && htmlWhitespace.test(text[next])) next++
      const commentEnd = document.commentEnds?.get(next)
      if (commentEnd === undefined) break
      next = commentEnd
    }
    labels.set(next, { node, maskEnd })
  }
  return labels
}

function htmlExampleLabelMaskEnd(
  label: DefaultTreeAdapterTypes.Element,
): number | undefined {
  const location = label.sourceCodeLocation!
  let firstTrailingComment: number | undefined
  let value = ''
  const pending: DefaultTreeAdapterTypes.Node[] = [label]
  while (pending.length) {
    const node = pending.pop()!
    // With an omitted </p>, intervening comments are children of the label.
    if (
      !location.endTag &&
      node.nodeName === '#comment' &&
      node.parentNode === label
    ) {
      firstTrailingComment ??= node.sourceCodeLocation!.startOffset
      continue
    }
    if (firstTrailingComment !== undefined) {
      if ('value' in node && !node.value.trim()) continue
      return undefined
    }
    if ('value' in node) value += node.value
    else if (
      'tagName' in node &&
      (node === label || /^(?:strong|em|b|i)$/.test(node.tagName)) &&
      !node.attrs.some(
        ({ name, value }) =>
          name === 'hidden' ||
          name === 'style' ||
          name === '?' ||
          (name === 'aria-hidden' && value.toLowerCase() === 'true'),
      )
    ) {
      for (let i = node.childNodes.length - 1; i >= 0; i--)
        pending.push(node.childNodes[i])
    } else return undefined
  }
  return /^(?:for\s+)?(?:example|sample)s?:$/i.test(value.trim())
    ? (firstTrailingComment ?? location.endOffset)
    : undefined
}

function maskCssContinuedStrings(body: string): string {
  // A comment consumes its quotes; an unescaped newline ends a bad string.
  // Consume escapes outside strings too, so an escaped quote cannot open one.
  return body.replace(
    /\/\*[\s\S]*?(?:\*\/|$)|\\[\s\S]|"(?:\\(?:\r\n|[\s\S])|[^"\\\r\n\f])*"?|'(?:\\(?:\r\n|[\s\S])|[^'\\\r\n\f])*'?/g,
    (token) =>
      (token[0] === '"' || token[0] === "'") && /\\[\r\n\f]/.test(token)
        ? blank(token)
        : token,
  )
}

function maskHtmlExampleFields(
  text: string,
  document: HtmlSource,
  sourceExclusions?: () => Array<{ start: number; end: number }>,
): string {
  if (
    !/SPDX-(?:License-Identifier:|Snippet(?:Begin|End)\b)|REUSE-Ignore(?:Start|End)\b/i.test(
      text,
    )
  )
    return text
  const examples = document.elements
    .filter(
      (node) =>
        htmlExampleTag.test(node.tagName) && node.namespaceURI === html.NS.HTML,
    )
    .sort(
      (a, b) =>
        a.sourceCodeLocation!.startOffset - b.sourceCodeLocation!.startOffset,
    )
  if (!examples.length) return text
  const exclusions =
    sourceExclusions?.().sort((a, b) => a.start - b.start) ?? []
  const fields: Array<{ start: number; end: number; masked: string }> = []
  const isQuotedTag = quotedFragmentProbe(text)
  let excluded = 0
  let through = 0
  for (const node of examples) {
    const location = node.sourceCodeLocation!
    const start = location.startOffset
    if (start < through) continue
    while (excluded < exclusions.length && exclusions[excluded].end <= start)
      excluded++
    if (exclusions[excluded]?.start <= start) continue
    if (
      sourceExclusions &&
      !document.doctypes.length &&
      node.parentNode === document.fragment &&
      !startsMarkup(text, start) &&
      !(location.endTag && startsMarkup(text, location.endTag.startOffset))
    ) {
      if (!location.endTag) continue
      // A closed element can start and end in prose, but separately quoted
      // tag fragments (e.g. shell arguments) do not enclose intervening lines.
      if (isQuotedTag(location.startTag!)) continue
    }
    const bodyStart = location.startTag!.endOffset
    const bodyEnd = location.endTag?.startOffset ?? location.endOffset
    const pending: DefaultTreeAdapterTypes.Node[] = [node]
    while (pending.length) {
      const child = pending.pop()!
      if ('childNodes' in child) {
        for (const item of child.childNodes) pending.push(item)
      }
      if ('content' in child) pending.push(child.content)
      const span = child.sourceCodeLocation
      if (
        !span ||
        !('data' in child || 'value' in child) ||
        span.startOffset < bodyStart ||
        span.endOffset > bodyEnd
      )
        continue
      const raw = text.slice(span.startOffset, span.endOffset)
      const comment =
        'data' in child && raw.startsWith('<!--') && raw.endsWith('-->')
      const content = comment ? raw.slice(4, -3) : raw
      // The field value is opaque. Its extent is bounded by the physical line
      // and the parse5 node, never by the apparent validity of the expression.
      const masked = content.replace(
        /SPDX-License-Identifier:[^\r\n]*|(?:SPDX-Snippet(?:Begin|End)|REUSE-Ignore(?:Start|End))\b/gi,
        blank,
      )
      if (masked === content) continue
      fields.push({
        start: span.startOffset,
        end: span.endOffset,
        masked: comment
          ? masked.trim()
            ? '<!--' + masked + '-->'
            : blank(raw)
          : masked,
      })
    }
    through = bodyEnd
  }
  if (!fields.length) return text
  const parts: string[] = []
  through = 0
  for (const field of fields.sort((a, b) => a.start - b.start)) {
    parts.push(text.slice(through, field.start), field.masked)
    through = field.end
  }
  return parts.join('') + text.slice(through)
}

function maskHtmlFence(
  text: string,
  maskSource: MaskSource,
  separateContainers: boolean,
  normalizeSourceLineEndings: boolean,
): string {
  const document = htmlSource(text, 'html')
  if (!document) return text
  text = maskHtmlExampleFields(text, document)
  const containers = htmlElementContainers(
    text,
    maskSource,
    document,
    normalizeSourceLineEndings,
    'html',
  ).sort((left, right) => left.start - right.start || right.end - left.end)
  const masked = maskHtmlTagData(text, document.tags, [], containers, 'html')
  const parts: string[] = []
  let through = 0
  for (const container of containers) {
    if (container.start < through) continue
    parts.push(
      masked.slice(through, container.start),
      container.mask(separateContainers),
    )
    through = container.end
  }
  parts.push(masked.slice(through))
  return parts.join('')
}

const interiorSpdxLine =
  /[\r\n][^\r\n]*(?:SPDX-License-Identifier:|REUSE-Ignore(?:Start|End)\b)[^\r\n]*[\r\n]/i

function couldContainInlineDeclaration(text: string): boolean {
  const first = text.indexOf('`')
  if (first < 0 || text.startsWith('#!')) return false
  const last = text.lastIndexOf('`')
  if (last === first) return false
  const candidate = text.slice(first, last + 1)
  if (!/SPDX-License-Identifier:|REUSE-Ignore(?:Start|End)\b/i.test(candidate))
    return false
  // A span cannot cross a blank line. Do not split a single CRLF in two.
  return candidate.split(/(?:\n|\r(?!\n))[\t ]*[\r\n]/).some((paragraph) => {
    const open = paragraph.indexOf('`')
    const close = paragraph.lastIndexOf('`')
    return (
      open >= 0 &&
      close > open &&
      interiorSpdxLine.test(paragraph.slice(open, close))
    )
  })
}

function markdownContainers(
  text: string,
  maskSource: MaskSource,
  normalizeSourceLineEndings: boolean,
  checkInline: boolean,
): Container[] {
  const containers: Container[] = []
  let blockStart = 0
  let blockEnd = 0
  let stringAt: ReturnType<typeof quotedFragmentProbe> | undefined
  const pending = fromMarkdown(text).children.reverse()
  while (pending.length > 0) {
    const node = pending.pop()!
    if (node.type === 'paragraph' || node.type === 'heading') {
      blockStart = node.position!.start.offset!
      blockEnd = node.position!.end.offset!
      stringAt = undefined
    }
    if ('children' in node) {
      for (let i = node.children.length - 1; i >= 0; i--)
        pending.push(node.children[i])
    }
    if (node.type !== 'code' && node.type !== 'inlineCode') continue
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start === undefined || end === undefined) continue
    const original = text.slice(start, end)
    if (node.type === 'inlineCode') {
      if (!checkInline || !interiorSpdxLine.test(original)) continue
      // Compact shell and Lisp line comments need not parse as Markdown blocks.
      const lineStart = start - node.position!.start.column + 1
      if (/^[\t ]*[#;]/.test(text.slice(lineStart, start))) continue
      // Only pair quotes within this block. A source string may cross lines
      // and escape its delimiter by doubling it or with a backslash.
      stringAt ??= quotedFragmentProbe(
        text.slice(blockStart, blockEnd),
        /(?<!\\)(?:"(?:\\[\s\S]|""|[^"\\])*"|(?<!\w)'(?:\\[\s\S]|''|[^'\\])*')/g,
      )
      const left = start - blockStart
      const right = end - blockStart
      const opening = stringAt({ startOffset: left, endOffset: left + 1 })
      if (opening) {
        const closing = stringAt({ startOffset: right - 1, endOffset: right })
        if (closing && closing !== opening) continue
      }
      containers.push({ start, end, mask: () => blank(original) })
      continue
    }
    const opening = /^(`{3,}|~{3,})[^\r\n]*(?:\r\n|\r|\n|$)/.exec(original)
    if (!opening) continue
    const bodyStart = opening[0].length
    const lines = original.slice(bodyStart).split(/\r\n|\r|\n/)
    const bodyLines = node.value.split(/\r\n|\r|\n/)
    const closing = lines.at(-1) ?? ''
    const closingFence = new RegExp(
      `^[\\s>]*${opening[1][0]}{${opening[1].length},}[\\t ]*$`,
    )
    if (closingFence.test(closing)) lines.pop()
    // mdast removes container prefixes and expands indentation. Map only the
    // unchanged line suffixes, keeping original UTF-16 offsets and newlines.
    if (
      lines.length !== bodyLines.length ||
      lines.some((line, index) => !line.endsWith(bodyLines[index].trimStart()))
    )
      continue
    containers.push({
      start,
      end,
      mask: (separateContainers) => {
        const source = javaScriptLanguages.test(node.lang ?? '')
          ? (maskJavaScriptLiterals(
              node.value,
              true,
              normalizeSourceLineEndings,
            ) ?? maskSource(node.value))
          : /^(?:html|htm)$/i.test(node.lang ?? '')
            ? maskHtmlFence(
                node.value,
                maskSource,
                separateContainers,
                normalizeSourceLineEndings,
              )
            : maskSource(node.value)
        // A snippet boundary belongs to this source, not the enclosing document.
        const masked = maskSpdxSnippets(source)
        if (separateContainers) return '\n' + masked + '\n'
        // Analysis can add LF boundaries; map using the original line offsets.
        const valueLineEndings = node.value.match(/\r\n|\r|\n/g) ?? []
        let valueStart = 0
        const body = original.slice(bodyStart).split(/(\r\n|\r|\n)/)
        for (let index = 0; index < lines.length; index += 1) {
          const value = bodyLines[index]
          const suffix = value.trimStart()
          const maskedLine = masked.slice(valueStart, valueStart + value.length)
          body[index * 2] =
            lines[index].slice(0, lines[index].length - suffix.length) +
            maskedLine.slice(value.length - suffix.length)
          valueStart += value.length + (valueLineEndings[index]?.length ?? 0)
        }
        const languageEnd =
          /^(?:html|htm)$/i.test(node.lang ?? '') ||
          javaScriptLanguages.test(node.lang ?? '')
            ? opening[1].length +
              /^\s*\S*/.exec(original.slice(opening[1].length))![0].length
            : opening[1].length
        const header =
          original.slice(0, languageEnd) +
          original.slice(languageEnd, bodyStart).replace(/[^\r\n]/g, ' ')
        return header + body.join('')
      },
    })
  }
  return containers
}

export function maskDocumentCode(
  text: string,
  maskLiterals: (text: string, commentEndAt: HtmlCommentEndAt) => string,
  literalRanges: SourceRanges,
  separateContainers = false,
  normalizeSourceLineEndings = false,
): string {
  const original = text
  const document = htmlSource(text, 'infer')
  // Only the original text shares the document's UTF-16 source offsets.
  // A projected fragment (or bare comment not parsed above) is parsed on demand.
  let projectedText: string | undefined
  let projectedEnds: HtmlSource['commentEnds']
  const commentEndAt: HtmlCommentEndAt = (source, start) => {
    if (source === original && document) return document.commentEnds?.get(start)
    if (source !== projectedText) {
      projectedText = source
      projectedEnds = htmlSource(source, 'infer', true)?.commentEnds
    }
    return projectedEnds?.get(start)
  }
  const maskSource: MaskSource = (source) => maskLiterals(source, commentEndAt)
  const legacyRanges = (source: string) => literalRanges(source, commentEndAt)
  const hasFence = text.includes('~~~') || text.includes('```')
  let checkInline = couldContainInlineDeclaration(text)
  if (checkInline) {
    // In actual JS, template interpolation may contain an authoritative comment.
    const source = maskJavaScriptLiterals(
      text,
      false,
      normalizeSourceLineEndings,
    )
    if (source !== undefined) {
      if (!document && !hasFence) return source
      checkInline = false
    }
  }
  if (!document && !hasFence && !checkInline) return maskSource(original)
  const tags = document?.tags ?? []
  const doctypeStarts =
    document?.doctypes.map((location) => location.startOffset) ?? []
  if (tags.length > 0 && isCppSource(text)) return maskSource(original)
  const markdown =
    hasFence || checkInline
      ? markdownContainers(
          text,
          maskSource,
          normalizeSourceLineEndings,
          checkInline,
        )
      : []
  if (document)
    text = maskHtmlExampleFields(text, document, () => [
      ...documentSourceExclusions(
        tags,
        doctypeStarts,
        [
          ...sourceContainerExclusions(
            text,
            new Set(markdown.map(({ start }) => start)),
          ),
          ...legacyRanges(text),
        ],
        markdown,
      ),
      ...markdown,
    ])
  const containers = [
    ...markdown,
    ...(separateContainers &&
    document &&
    /<!--\s*SPDX-License-Identifier:/i.test(text)
      ? htmlSpdxCommentContainers(text, document)
      : []),
    ...htmlElementContainers(
      text,
      maskSource,
      document,
      normalizeSourceLineEndings,
      'infer',
    ),
  ]
  if (containers.length === 0 && tags.length === 0) return maskSource(original)
  containers.sort(
    (left, right) => left.start - right.start || right.end - left.end,
  )
  const starts = new Set(containers.map(({ start }) => start))
  let parsedExclusions = sourceContainerExclusions(text, starts)
  if (
    document?.hasRootHtmlComment &&
    parsedExclusions.some((range) => range.includeStart)
  ) {
    // Test for JSX evidence outside text-only elements without shifting offsets.
    const parts: string[] = []
    let through = 0
    for (const { textData } of containers) {
      if (!textData || textData.start < through) continue
      parts.push(
        text.slice(through, textData.start),
        blank(text.slice(textData.start, textData.end)),
      )
      through = textData.end
    }
    if (parts.length) {
      parts.push(text.slice(through))
      const remaining = new Set(
        sourceContainerExclusions(parts.join(''), starts)
          .filter((range) => range.includeStart)
          .map((range) => range.start),
      )
      parsedExclusions = parsedExclusions.filter(
        (range) => !range.includeStart || remaining.has(range.start),
      )
    }
  }
  let exclusions: Array<{
    start: number
    end: number
    includeStart?: boolean
  }> = [...parsedExclusions, ...legacyRanges(text)]
  exclusions.sort(
    (left, right) => left.start - right.start || right.end - left.end,
  )
  exclusions = documentSourceExclusions(
    tags,
    doctypeStarts,
    exclusions,
    containers,
  )
  const masked = maskHtmlTagData(text, tags, exclusions, containers, 'infer')
  if (masked !== text) {
    // Removed attribute data cannot open a comment around a later source container.
    exclusions = [...parsedExclusions, ...legacyRanges(masked)]
    exclusions.sort(
      (left, right) => left.start - right.start || right.end - left.end,
    )
    exclusions = documentSourceExclusions(
      tags,
      doctypeStarts,
      exclusions,
      containers,
    )
  }
  const parts: string[] = []
  const sectionTextData: Container[] = []
  let sectionStart = 0
  let copiedThrough = 0
  const flushSection = (end: number) => {
    // Removing text-only content first can turn HTML (e.g. "1 < 2") into valid JSX.
    const value = maskSource(masked.slice(sectionStart, end))
    let from = 0
    for (const field of sectionTextData) {
      parts.push(
        value.slice(from, field.start - sectionStart),
        field.mask(separateContainers),
      )
      from = field.end - sectionStart
    }
    parts.push(value.slice(from))
    sectionTextData.length = 0
  }
  let exclusionIndex = 0
  for (const container of containers) {
    if (container.start < copiedThrough) continue
    while (
      exclusionIndex < exclusions.length &&
      exclusions[exclusionIndex].end <= container.start
    )
      exclusionIndex += 1
    const exclusion = exclusions[exclusionIndex]
    if (
      exclusion &&
      (exclusion.start < container.start ||
        (exclusion.includeStart && exclusion.start === container.start))
    )
      continue
    if (container.textData) {
      // Text inside the element cannot change the surrounding source language.
      sectionTextData.push(container)
    } else {
      flushSection(container.start)
      parts.push(container.mask(separateContainers))
      sectionStart = container.end
    }
    copiedThrough = container.end
    // Data inside a container cannot open a source range in later containers.
    while (
      exclusionIndex < exclusions.length &&
      exclusions[exclusionIndex].start < copiedThrough
    )
      exclusionIndex += 1
  }
  if (copiedThrough === 0 && masked === original) return maskSource(original)
  flushSection(masked.length)
  return parts.join('')
}
