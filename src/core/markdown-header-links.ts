import type { Nodes, PhrasingContent } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'

export function markdownLabel(children: PhrasingContent[]): string | undefined {
  let label = ''
  const pending = [...children].reverse()
  while (pending.length) {
    const node = pending.pop()!
    if (node.type === 'text' || node.type === 'inlineCode') {
      label += node.value
    } else if (
      node.type === 'emphasis' ||
      node.type === 'strong' ||
      node.type === 'link' ||
      node.type === 'linkReference'
    ) {
      for (let i = node.children.length - 1; i >= 0; i--)
        pending.push(node.children[i])
    } else {
      // Unknown markup is not evidence for a name.
      return undefined
    }
  }
  return label
}

export function withoutListMarker(line: string): string {
  return line.replace(/^(?:[-+*]|\d{1,9}[.)])[ \t]+/, '')
}

// Resolve references at document scope, before individual declaration lines
// lose their definitions. Inline labels are read only on declaration lines.
export function markdownHeaderText(
  text: string,
  declaration: RegExp | 'references',
  { allowLeadingListItem = false } = {},
): string {
  const references = declaration === 'references'
  if (!text.includes(references ? ']:' : '](')) return text
  const lines = new Set<number>()
  if (!references) {
    let number = 0
    let leading = allowLeadingListItem
    for (const line of text.split(/\r\n?|\n/)) {
      number++
      const content = line.trimStart()
      if (!content) continue
      // A caption or section before a list may own its examples. Resolve a
      // list marker only at the start of the scoped declaration body.
      const candidate = leading ? withoutListMarker(content) : content
      leading = false
      if (line.includes('](') && declaration.test(candidate)) lines.add(number)
    }
    if (!lines.size) return text
  }

  const edits: {
    start: number
    end: number
    label: string
    definition?: string
  }[] = []
  const used = new Set<string>()
  const pending: Nodes[] = fromMarkdown(text).children.reverse()
  while (pending.length) {
    const node = pending.pop()!
    if (references && node.type === 'definition' && node.position) {
      const start = node.position.start.offset
      const end = node.position.end.offset
      if (start !== undefined && end !== undefined)
        edits.push({ start, end, label: '', definition: node.identifier })
      continue
    }
    if (
      node.type === 'paragraph' ||
      node.type === 'list' ||
      node.type === 'listItem' ||
      node.type === 'emphasis' ||
      node.type === 'strong' ||
      (references && (node.type === 'blockquote' || node.type === 'heading'))
    ) {
      for (let i = node.children.length - 1; i >= 0; i--)
        pending.push(node.children[i])
      continue
    }
    const pos = node.position
    if (
      (node.type !== 'link' && node.type !== 'linkReference') ||
      (node.type === 'linkReference') !== references ||
      !pos ||
      (!references &&
        (pos.start.line !== pos.end.line || !lines.has(pos.start.line)))
    )
      continue
    const start = pos.start.offset
    const end = pos.end.offset
    if (start === undefined || end === undefined || text[start] !== '[')
      continue
    if (node.type === 'linkReference') {
      // Retain the original inline markup, including escaped punctuation.
      // A neutral target cannot supply a license ID or look like an empty
      // parenthetical annotation on an otherwise standalone license title.
      const labelEnd = node.children.at(-1)?.position?.end.offset
      if (labelEnd === undefined || text[labelEnd] !== ']') continue
      edits.push({
        start,
        end,
        label: text.slice(start, labelEnd + 1) + '(#reference)',
      })
      used.add(node.identifier)
    } else {
      const label = markdownLabel(node.children)
      if (label && !/[\r\n]/.test(label)) edits.push({ start, end, label })
    }
  }
  let through = 0
  const parts: string[] = []
  for (const { start, end, label, definition } of edits) {
    if (definition !== undefined && !used.has(definition)) continue
    const kept = text.slice(through, start)
    parts.push(kept, label)
    // Do not turn the next real field into an Example: caption's operand.
    if (
      definition &&
      /(?:^|[\r\n])[ \t#/*!_]*(?:for[ \t]+)?(?:example|sample)s?[*_]*:[*_]*$/i.test(
        kept.trimEnd(),
      )
    )
      parts.push('.')
    through = end
  }
  return parts.length ? parts.join('') + text.slice(through) : text
}
