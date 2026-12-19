import type { Heading, List, RootContent } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { markdownLabel } from './markdown-header-links'
import { isCppSource } from './source-containers'
import { maskJavaScriptLiterals } from './source-literals'

// First-person project references in a quotation belong to its speaker.
const quotedProse = /"[^"]*"|“[^“”]*”|‘[^‘’]*’|(?<!\w)'[^']*'(?!\w)|`[^`]*`/g
const projectOwner =
  /\b(?:(?:our|this)\s+(?:project|repository|repo|codebase)|(?:main|primary|host|parent|top-level)\s+(?:project|package|repository))\b(?:['’]s\s+(?:source\s+)?code\b)?(?!['’]s\b|\s+(?:dependenc(?:y|ies)|packages?)\b)/i
const packageUsage = new RegExp(
  `\\b(?:for\\s+use|used)\\s+(?:by|in|with)\\s+${projectOwner.source}`,
  'gi',
)
const packageName =
  /^(?:@[\w.-]+\/)?[\w.-]+(?:@\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)?$/

const fieldPrefix =
  /^(?:(?:License|SPDX-License-Identifier|By|Repository):[ \t]*\S[^\r\n]*(?:\r\n?|\n|$))+/i
const licenseField = /^(?:License|SPDX-License-Identifier):/im

function packageFields(raw: string): string {
  return fieldPrefix.exec(raw)?.[0] ?? ''
}

function projectBoundary(paragraph: string): number {
  if (/^(?:\/\/|#|\/\*)\s*SPDX-License-Identifier:/i.test(paragraph)) return 0
  const label = /^Project (?:license|terms):/im
  const first = paragraph.search(label)
  if (first <= 0) return first
  // A soft line break can introduce a project label, but not inside a
  // quoted package notice. Keep offsets in the original paragraph.
  return paragraph
    .replace(quotedProse, (quote) => ' '.repeat(quote.length))
    .search(label)
}

function isPackageHeading(heading: Heading): boolean {
  const label = markdownLabel(heading.children)
  return (
    label !== undefined &&
    label.split(/,[ \t]*/).every((part) => packageName.test(part))
  )
}

function projectIntroducesQuote(
  introduction: string,
  completeSentence: boolean,
): boolean {
  const owner = projectOwner.exec(introduction)
  if (!owner) return false
  const tail = introduction.slice(owner.index + owner[0].length)
  // A period closes an introduction unless the project explicitly adopts
  // the quoted notice in that same sentence.
  if (completeSentence) {
    return (
      owner.index === 0 &&
      /^\s+(?:adopts?|accepts?)\s+(?:the\s+following|this|these|the)\s+(?:notices?|terms|licen[cs]es?)$/i.test(
        tail,
      )
    )
  }
  // "Our project ... whose license" keeps its owner unless the clause
  // introduces another package as the source of the quotation.
  const citation =
    /\b(?:whose|its|their)\s+(?:licen[cs]es?|notices?|terms)\b[^,;:.!?]*:?\s*$/i.exec(
      tail,
    )
  if (!citation) return true
  const antecedent = tail.slice(0, citation.index)
  return (
    !/\b(?:bundles?|includes?|vendors?|uses?|ships(?:\s+with)?|depends?\s+on)\s+[^,;:\s]+/i.test(
      antecedent,
    ) || projectOwner.test(antecedent)
  )
}

// Attribute quoted declarations and restrictions to their speaker alike.
function projectAssertion(
  paragraph: string,
  unquoted = paragraph.replace(quotedProse, ' '),
  projectLabel = false,
): string | undefined {
  if (!projectLabel && !projectOwner.test(unquoted)) return undefined
  let previousEnd = 0
  return paragraph.replace(quotedProse, (quote, offset: number) => {
    const beforeQuote = paragraph.slice(previousEnd, offset).trim()
    const completeSentence = beforeQuote.endsWith('.')
    const clause = completeSentence ? beforeQuote.slice(0, -1) : beforeQuote
    const introduction =
      clause
        .split(/[.!?;]/)
        .at(-1)
        ?.trim() ?? ''
    previousEnd = offset + quote.length
    return projectIntroducesQuote(introduction, completeSentence) ||
      (projectLabel && !beforeQuote)
      ? quote
      : ' '
  })
}

// Skip punctuation inside quotations and keep a quoted notice with its
// introduction. A soft line break alone does not end an assertion.
const packageAssertionBoundary = new RegExp(
  quotedProse.source + '|[.!?;](?=\\s)(?!\\s*["\'“‘`])',
  'g',
)

function packageProjectAssertions(paragraph: string): string | undefined {
  if (!projectOwner.test(paragraph)) return undefined
  const kept: string[] = []
  let start = 0
  const collect = (end: number) => {
    const part = paragraph.slice(start, end)
    const ownerText = part.replace(quotedProse, ' ').replace(packageUsage, ' ')
    const owned = projectAssertion(part, ownerText)
    if (owned !== undefined) kept.push(owned)
    start = end
  }
  for (const match of paragraph.matchAll(packageAssertionBoundary)) {
    const token = match[0]
    if (token.length === 1 || /[.!?;].$/.test(token))
      collect(match.index + token.length)
  }
  collect(paragraph.length)
  return kept.length ? kept.join('').trim() : undefined
}

function projectListTerms(list: List, text: string): string {
  const terms: string[] = []
  // Each sibling iterator has its own label. A nested list or another
  // item cannot inherit the owner of its parent's paragraphs.
  const frame = (nodes: RootContent[]) => ({
    siblings: nodes.values(),
    projectLabel: false,
  })
  const pending = [frame(list.children)]
  while (pending.length) {
    const current = pending[pending.length - 1]
    const next = current.siblings.next()
    if (next.done) {
      pending.pop()
      continue
    }
    const node = next.value
    if (node.type === 'list' || node.type === 'listItem') {
      pending.push(frame(node.children))
    } else if (node.type === 'paragraph' && node.position) {
      const raw = text.slice(
        node.position.start.offset,
        node.position.end.offset,
      )
      // A label starts its own scope even when Markdown keeps it and the
      // following field in one paragraph. Other soft breaks stay in the prose.
      for (const part of raw.split(
        /(?:\r\n?|\n)(?=[^\r\n]+:[ \t]*(?:[\r\n]|$))/,
      )) {
        const labelLine = /^([^\r\n]+):[ \t]*(?:[\r\n]|$)/.exec(part)
        if (labelLine) {
          const label = labelLine[1].trim()
          current.projectLabel = projectOwner.exec(label)?.[0] === label
        }
        const assertion = current.projectLabel
          ? projectAssertion(part, undefined, true)
          : packageProjectAssertions(part)
        if (assertion !== undefined) terms.push(assertion)
      }
    }
  }
  return terms.join('\n\n')
}

const noticeTitles = [
  'third-party notices',
  'third party notices',
  'bundled dependencies',
  'licenses of bundled dependencies',
]

function titleWords(text: string): string {
  return text.toLowerCase().replace(/[ \t]+/g, ' ')
}

export function bundledNoticeCue(text: string): boolean {
  if (/^\uFEFF?#!/.test(text)) return false
  if (/^\uFEFF?[ \t]*Third(?:-|[ \t]+)party[ \t]+notices:[ \t]*$/im.test(text))
    return true
  const headings =
    /^\uFEFF? {0,3}(?:#{1,6}[ \t]+(.+)|(.+)(?=(?:\r\n?|\n) {0,3}(?:=+|-+)[ \t]*$))/gm
  for (const match of text.matchAll(headings)) {
    const raw = match[1] ?? match[2]
    // A link or emphasis may interrupt even the first word. Compare the
    // literal prefix only; the parsed heading must still match in full.
    const prefix = /^[*_`[ \t]*([a-z-][a-z \t-]*)/i.exec(raw)?.[1]
    if (prefix === undefined) {
      if (/^[*_`[ \t]*(?:&|\])/.test(raw)) return true
    } else {
      const words = titleWords(prefix.trimEnd())
      if (noticeTitles.some((title) => title.startsWith(words))) return true
    }
  }
  return false
}

export function withoutBundledLicenseSections(
  text: string,
  licenseIds: ReadonlySet<string>,
  isLicenseRestriction: (text: string) => boolean,
): string {
  return projectNoticeFields(text, { licenseIds, isLicenseRestriction })
}

export function withoutBundledSpdxFields(text: string): string {
  return projectNoticeFields(text)
}

function projectNoticeFields(
  text: string,
  ranking?: {
    licenseIds: ReadonlySet<string>
    isLicenseRestriction: (text: string) => boolean
  },
): string {
  if (!bundledNoticeCue(text)) return text
  if (
    text.includes('/*') &&
    (maskJavaScriptLiterals(text, false, true) !== undefined ||
      isCppSource(text))
  )
    return text

  const blocks = fromMarkdown(text).children
  const assignedIds = new Set<string>()
  const noteAssignments = (paragraph: string) => {
    if (!ranking || !paragraph.includes('=')) return
    const assignment =
      /^[ \t]*([a-z_]\w*(?:[ \t]*,[ \t]*[a-z_]\w*)*)[ \t]*=(?!=)/gim
    for (const match of paragraph.matchAll(assignment)) {
      for (const name of match[1].split(/[ \t]*,[ \t]*/)) {
        if (ranking.licenseIds.has(name)) assignedIds.add(name)
      }
    }
  }
  const project: string[] = []
  let projectStart = 0
  const replace = (from: number, to: number, value: string) => {
    project.push(text.slice(projectStart, from), value)
    projectStart = to
  }
  const remove = (from: number, to: number) => {
    const kept = text.slice(projectStart, from)
    project.push(kept)
    // Don't let a surviving example caption acquire the next declaration.
    // Ordinary header lines, including copyright attributions, stay adjacent.
    if (
      to < text.length &&
      /(?:^|[\r\n])[ \t#/*!_]*(?:for[ \t]+)?(?:example|sample)s?[*_]*:[*_]*$/i.test(
        kept.trimEnd(),
      )
    )
      project.push('.\n')
    projectStart = to
  }
  // The raw scanner only needs the field delimiter disabled. Leave source
  // quoting, example labels and comment boundaries intact for its own parser.
  const disableDeclarations = (fields: string, offset: number) => {
    for (const match of fields.matchAll(/^SPDX-License-Identifier:/gim)) {
      const end = offset + match.index + match[0].length
      replace(end - 1, end, ' ')
    }
  }
  // A standalone block comment in mixed documentation may contain headings.
  // Only a paragraph starting with its delimiter can open this fallback.
  function* commentRanges() {
    const lastClose = text.lastIndexOf('*/')
    let end = 0
    for (const block of blocks) {
      const start = block.position?.start.offset
      if (start === undefined || start < end) continue
      if (start >= lastClose) break
      if (
        block.type !== 'paragraph' ||
        !/^\/\*+[ \t]*(?:[\r\n]|$)/.test(text.slice(start))
      )
        continue
      end = text.indexOf('*/', start + 2) + 2
      yield { start, end }
    }
  }
  const comments = commentRanges()
  let comment = comments.next().value
  const inComment = (offset: number) => {
    while (comment && comment.end <= offset) comment = comments.next().value
    return comment !== undefined && comment.start <= offset
  }
  let notice: { start: number; next: number } | undefined
  for (let i = 0; i < blocks.length; i++) {
    const node = blocks[i]
    const start = node.position?.start.offset
    if (start === undefined) continue
    if (node.type === 'paragraph') {
      const raw = text.slice(start, node.position?.end.offset)
      noteAssignments(raw)
      const header =
        /^(?:Third(?:-|[ \t]+)party[ \t]+notices:[ \t]*|Bundled[ \t]+package:[ \t]+([^\r\n]+))(?:\r\n?|\n|$)/gim
      for (const match of raw.matchAll(header)) {
        const from = start + match.index
        const fieldStart = match.index + match[0].length
        if (!match[1]) {
          notice = inComment(from)
            ? undefined
            : { start: from, next: start + fieldStart }
          continue
        }
        if (!notice) continue
        if (
          !packageName.test(match[1].trim()) ||
          text.slice(notice.next, from).trim()
        ) {
          notice = undefined
          continue
        }
        const fields = packageFields(raw.slice(fieldStart))
        if (!licenseField.test(fields)) {
          notice = undefined
          continue
        }
        const end = start + fieldStart + fields.length
        if (ranking) remove(notice.start, end)
        else disableDeclarations(fields, start + fieldStart)
        notice = { start: end, next: end }
      }
      continue
    }
    notice = undefined
    if (node.type !== 'heading' || inComment(start)) continue
    const title = markdownLabel(node.children)
    if (
      title === undefined ||
      !noticeTitles.includes(titleWords(title.replace(/:$/, '')))
    )
      continue

    // Hash comments can look like a heading hierarchy. Require an actual
    // license inventory or a package subheading with unquoted license terms.
    let packageHeading: number | undefined
    let packageTerms = false
    let inventorySeen = false
    let confirmed = false
    const section = i
    const edits = new Map<number, string>()
    while (i + 1 < blocks.length) {
      const block = blocks[i + 1]
      if (block.type === 'heading' && block.depth <= node.depth) break
      i++
      if (block.type === 'heading') {
        packageHeading = isPackageHeading(block) ? i : undefined
        packageTerms = false
        inventorySeen = false
      } else if (
        block.type === 'paragraph' &&
        block.position?.start.offset !== undefined
      ) {
        const offset = block.position.start.offset
        const raw = text.slice(offset, block.position.end.offset)
        noteAssignments(raw)
        const fields = packageFields(raw)
        if (
          packageHeading !== undefined &&
          licenseField.test(fields) &&
          !inComment(offset)
        ) {
          packageTerms = true
          if (ranking) {
            confirmed = true
            edits.set(packageHeading, '')
          } else disableDeclarations(fields, offset)
        }
        // Package fields own their whole line, not the prose after it.
        const paragraph = packageTerms ? raw.slice(fields.length) : raw
        const boundary = packageTerms ? projectBoundary(paragraph) : -1
        if (boundary >= 0) {
          if (ranking) {
            const prefix = packageProjectAssertions(
              paragraph.slice(0, boundary),
            )
            const labeled = paragraph.slice(boundary)
            edits.set(i, prefix ? prefix + '\n' + labeled : labeled)
          }
          packageHeading = undefined
          packageTerms = false
          continue
        }
        if (!ranking) continue
        const unquoted = paragraph.replace(quotedProse, ' ')
        const authorText = packageTerms
          ? packageProjectAssertions(paragraph)
          : projectAssertion(paragraph, unquoted)
        if (authorText !== undefined) {
          if (authorText !== raw) edits.set(i, authorText)
          continue
        }
        if (unquoted !== paragraph && !ranking.isLicenseRestriction(unquoted)) {
          edits.set(i, '')
          continue
        }
        const inventory = /(?:^|\n)([\w.-]+(?:,[ \t]*[\w.-]+)+)$/.exec(
          paragraph,
        )
        if (inventory) {
          const ids = inventory[1].split(/,[ \t]*/)
          // A tuple of bound names is not independent evidence that the
          // following source comment belongs to a bundled package.
          const bareTuple =
            ids.every((id) => assignedIds.has(id)) &&
            !/:[ \t]*\r?$/.test(paragraph.slice(0, inventory.index))
          if (!bareTuple && ids.every((id) => ranking.licenseIds.has(id))) {
            inventorySeen = true
            confirmed = true
            edits.set(i, '')
          }
        }
        if (
          packageHeading !== undefined &&
          !packageTerms &&
          /^[a-z]/i.test(paragraph) &&
          ranking.isLicenseRestriction(paragraph)
        ) {
          packageTerms = true
          confirmed = true
          edits.set(packageHeading, '')
        }
        if (inventorySeen && /^#?SPDX-License-Identifier:/i.test(paragraph))
          edits.set(i, '')
      } else if (block.type === 'list' && packageTerms) {
        edits.set(i, projectListTerms(block, text))
        continue
      } else if (
        block.type === 'blockquote' ||
        block.type === 'thematicBreak'
      ) {
        // A new unquoted paragraph after an excerpt needs its own owner.
        edits.set(i, '')
        packageHeading = undefined
        packageTerms = false
      }
      if (packageTerms) edits.set(i, '')
    }
    if (confirmed) {
      edits.set(section, '')
      for (let index = section; index <= i; index++) {
        const replacement = edits.get(index)
        if (replacement === undefined) continue
        const position = blocks[index].position
        const from = position?.start.offset
        if (from === undefined || position?.end.offset === undefined) continue
        if (replacement) replace(from, position.end.offset, replacement)
        else
          remove(from, blocks[index + 1]?.position?.start.offset ?? text.length)
      }
    }
  }
  if (!project.length) return text
  project.push(text.slice(projectStart))
  return project.join('')
}
