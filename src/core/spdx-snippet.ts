import { parser as cppParser } from '@lezer/cpp'
import {
  maskJavaScriptLiterals,
  sourcePrefixDecrementStarts,
} from './source-literals'

// Both boundary families are valueless, standalone tags, not tag:value pairs.
const boundary =
  /^[ \t]*(?:(\/\*+!?|\*+|<!--|\/\/[/!]*|#+|;+|--)[ \t]*)?(SPDX-Snippet(?:Begin|End)|REUSE-Ignore(?:Start|End))[ \t]*(?:(\*\/|-->)[ \t]*)?$/
const exampleLabel =
  /^[ \t]*(?:(?:\/\/[/!]*|\/\*+!?|\*+|#+|;+|--|<!--)[ \t]*)?(?:for[ \t]+)?(?:example|sample)s?:[ \t]*(?:\*\/|-->)?[ \t]*$/i
const preprocessorDirective =
  /^#[ \t]*(?:if|ifdef|ifndef|elif|elifdef|elifndef|else|endif|define|undef|include|embed|line|error|warning|pragma)\b/

function directiveCanOpenBlock(line: string): boolean {
  if (!preprocessorDirective.test(line)) return false
  // The C++ grammar treats macro arguments as opaque text. A delimiter
  // inside a quoted argument or a line comment cannot open a block.
  const tokens =
    /"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|\/\/.*|\/\*.*?(?:(\*\/)|$)/gs
  for (const [token, close] of line.matchAll(tokens)) {
    if (token.startsWith('/*') && !close) return true
  }
  return false
}

export function maskSpdxSnippets(text: string): string {
  if (!/SPDX-Snippet(?:Begin|End)|REUSE-Ignore(?:Start|End)/.test(text))
    return text
  const markers: {
    start: number
    end: number
    tagStart: number
    kind: string
    afterExample: boolean
    pairedEnd?: number
  }[] = []
  const starts: number[] = []
  let block: '*/' | '-->' | undefined
  let cpp: ReturnType<typeof cppParser.parse> | undefined
  let decrements: Set<number> | undefined
  let javaScript: boolean | undefined
  let afterExample = false
  const hashComments = /^\uFEFF?#!/.test(text)
  // Work entirely in this projection: container separation can change offsets.
  for (const { 0: line, index: offset } of text.matchAll(/[^\r\n]+/g)) {
    const inBlock = block
    const trimmed = line.trimStart()
    if (!block && trimmed.startsWith('<!--')) block = '-->'
    const wrapper = block ?? (trimmed.startsWith('/*') ? '*/' : undefined)
    if (block && line.includes(block)) block = undefined
    const lastOpen = line.lastIndexOf('/*')
    if (
      !block &&
      lastOpen >= 0 &&
      line.indexOf('*/', lastOpen + 2) < 0 &&
      !/^(?:\/\/|;|--|<!--)/.test(trimmed) &&
      (!trimmed.startsWith('#') ||
        (!hashComments && directiveCanOpenBlock(trimmed)))
    ) {
      // Only a block comment spanning this newline can own the next line's '*'.
      // Normalize lone CRs for the lexer without changing projection offsets.
      cpp ??= cppParser.parse(text.replace(/\r(?!\n)/g, '\n'))
      const token = cpp.resolve(offset + line.length)
      if (token.name === 'BlockComment' && token.from >= offset) block = '*/'
    }
    const marker = boundary.exec(line)
    if (marker) {
      const [, shell = '', kind, close] = marker
      const reuse = kind.startsWith('REUSE-')
      const validShell = shell.startsWith('*')
        ? inBlock === '*/'
        : !inBlock || !shell
      if (
        (!reuse || (!afterExample && (shell || inBlock))) &&
        validShell &&
        (!close || close === wrapper) &&
        // A semicolon before REUSE-IgnoreStart may introduce a JS expression.
        !(
          reuse &&
          shell.startsWith(';') &&
          (javaScript ??= maskJavaScriptLiterals(text) !== undefined)
        ) &&
        (shell !== '--' ||
          !(decrements ??= sourcePrefixDecrementStarts(text)).has(
            offset + line.length - trimmed.length,
          ))
      ) {
        const end = offset + line.length
        markers.push({
          start: offset,
          end,
          tagStart: offset + line.indexOf(kind),
          kind,
          afterExample,
        })
        if (kind === 'REUSE-IgnoreStart') starts.push(markers.length - 1)
        else if (kind === 'REUSE-IgnoreEnd') {
          const opener = starts.pop()
          if (opener !== undefined) markers[opener].pairedEnd = end
        }
      }
    }
    if (trimmed) afterExample = exampleLabel.test(line)
  }

  // The outer scope owns its interior. Copy disjoint ranges only, even for
  // deeply nested pairs. A REUSE opener needs a partner; a snippet does not.
  const parts: string[] = []
  let through = 0
  let depth = 0
  let snippetStart = 0
  function mask(start: number, end: number) {
    parts.push(
      text.slice(through, start),
      text
        .slice(start, end)
        .replace(/[^\r\n]+/g, (line) => ' '.repeat(line.length)),
    )
    through = end
  }
  for (const {
    start,
    end,
    kind,
    tagStart,
    pairedEnd,
    afterExample,
  } of markers) {
    if (start < through) continue
    if (kind.startsWith('REUSE-')) {
      if (depth) continue
      if (pairedEnd !== undefined) mask(start, pairedEnd)
      // A solitary marker must not pair outside its source container.
      else mask(tagStart, tagStart + kind.length)
    } else if (kind === 'SPDX-SnippetBegin') {
      if (afterExample) continue
      if (!depth++) snippetStart = start
    } else if (depth) {
      if (!--depth) mask(snippetStart, end)
    } else if (!afterExample) mask(start, end)
  }
  if (depth) mask(snippetStart, text.length)
  return parts.length ? parts.join('') + text.slice(through) : text
}
