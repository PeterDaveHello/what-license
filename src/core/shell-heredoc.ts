// Before the command, env -S may split plain, unquoted NAME=value words.
const shellShebang =
  /^\uFEFF?#![ \t]*(?:\/[^/\s]+)*\/(?:env[ \t]+(?:-S[ \t]+(?:[A-Za-z_]\w*=[\w./:+-]*[ \t]+)*)?)?(bash|dash|ash|ksh|zsh|sh)(?=[ \t\r\n]|$)/
const busyboxShellShebang =
  /^\uFEFF?#![ \t]*(?:\/[^/\s]+)*\/busybox[ \t]+(sh|ash)[ \t]*(?=[\r\n]|$)/
const simpleParameter =
  /\$(?:[a-zA-Z_]\w*|[\d@*#?$!-]|\{(?:[a-zA-Z_]\w*|\d+|[@*#?$!-])\})/y

// null is a confirmed document without a provable terminator.
type Delimiter = { word: string | null; stripTabs: boolean; quoted: boolean }
type ParameterScope = { outerQuote: string; doubleQuoted: boolean }

// An ordinary subscripted word, unlike an assignment, may precede a redirect.
function assignmentPrefixEnd(line: string, start: number): number {
  const name = /[a-zA-Z_]\w*/y
  name.lastIndex = start
  if (!name.test(line)) return start
  let i = name.lastIndex
  if (line[i] === '[') {
    let depth = 1
    const limit = Math.min(line.length, i + 1024)
    while (++i < limit) {
      const ch = line[i]
      if (ch === '[') depth++
      else if (ch === ']') {
        if (!--depth) break
      } else if (
        !/[\w$ \t()+*/%<>=!&|^~?:,#-]/.test(ch) ||
        line.startsWith('$(', i)
      ) {
        return start
      }
    }
    if (depth) return start
    i++
  }
  if (line[i] === '+') i++
  return line[i] === '=' ? i + 1 : start
}

function skipJoins(input: string, i: number): number {
  while (input[i] === '\\') {
    if (input[i + 1] === '\n') i += 2
    else if (input[i + 1] === '\r') i += input[i + 2] === '\n' ? 3 : 2
    else break
  }
  return i
}

const ansiEscapes: Readonly<Record<string, string>> = {
  a: '\x07',
  b: '\b',
  e: '\x1b',
  E: '\x1b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
  '\\': '\\',
  "'": "'",
  '"': '"',
  '?': '?',
}

// Bash keeps these substitution spellings literal in a delimiter. Only
// consume a group when its closing character needs no nested shell grammar.
const simpleGroup =
  /(?:\([\w .:+/-]*\)|\{[\w .:+/-]*\}|\[[\w .:+/-]*\]|`[\w .:+/-]*`)/y

function ansiEscape(input: string, i: number) {
  const ch = input[i]
  if (!ch || ch === 'c') return { value: null, end: i }
  if (Object.hasOwn(ansiEscapes, ch)) return { value: ansiEscapes[ch], end: i }
  if (/[0-7xuU]/.test(ch)) {
    const octal = /[0-7]/.test(ch)
    const start = octal ? i : i + 1
    const max = octal ? 3 : ch === 'x' ? 2 : ch === 'u' ? 4 : 8
    const digits = input
      .slice(start, start + max)
      .match(octal ? /^[0-7]+/ : /^[\da-f]+/i)?.[0]
    if (digits) {
      const code = parseInt(digits, octal ? 8 : 16)
      // Non-ASCII bytes depend on the encoding; NUL truncates a segment.
      const value = code > 0 && code <= 127 ? String.fromCharCode(code) : null
      return { value, end: start + digits.length - 1 }
    }
  }
  return { value: '\\' + ch, end: i }
}

function readDelimiter(
  input: string,
  start: number,
  stripTabs: boolean,
  bash: boolean,
) {
  let i = skipJoins(input, start)
  while (input[i] === ' ' || input[i] === '\t') i = skipJoins(input, i + 1)
  const begin = i
  if (input[i] === '#') return
  let word = ''
  let known = true
  let quote = ''
  let quoted = false
  for (; i < input.length; i++) {
    const ch = input[i]
    if (!quote && /[\r\n \t;&|<>()]/.test(ch)) break
    if (quote === "$'" && ch === '\\') {
      const escape = ansiEscape(input, i + 1)
      if (escape.value === null) known = false
      else word += escape.value
      i = escape.end
    } else if (quote === "$'" ? ch === "'" : quote && ch === quote) {
      quote = ''
    } else if (!quote && (ch === '$' || ch === '`')) {
      const next = ch === '$' ? skipJoins(input, i + 1) : i
      if (input[next] === "'" || input[next] === '"') {
        i = next
        quote = input[i] === "'" && bash ? "$'" : input[i]
        if (quote !== "$'") known = false
        quoted = true
      } else if (ch === '`' || ['(', '{', '['].includes(input[next])) {
        simpleGroup.lastIndex = next
        const group = simpleGroup.exec(input)
        if (!group)
          return {
            delimiter: { word: null, quoted, stripTabs },
            end: input.length,
          }
        if (!bash && /[ ()]/.test(group[0])) known = false
        word += (ch === '$' ? '$' : '') + group[0]
        i = simpleGroup.lastIndex - 1
      } else word += ch
    } else if (!quote && (ch === "'" || ch === '"')) {
      quote = ch
      quoted = true
    } else if (ch === '\\' && quote !== "'") {
      const next = skipJoins(input, i)
      if (next !== i) {
        i = next - 1
      } else if (i + 1 === input.length) {
        known = false
      } else if (!quote || /[$`"\\]/.test(input[i + 1])) {
        quoted = true
        word += input[++i]
      } else word += ch
    } else word += ch
  }
  if (i > begin)
    return {
      delimiter: { word: known && !quote ? word : null, quoted, stripTabs },
      end: Math.min(i, input.length),
    }
}

export function maskShellHereDocuments(
  input: string,
  onUncertainScope?: () => void,
): string {
  const shell =
    shellShebang.exec(input)?.[1] ?? busyboxShellShebang.exec(input)?.[1]
  if (!shell || !/[<'"]/.test(input)) return input

  const newline = /\r\n?|\n/g
  if (!newline.exec(input)) return input
  const parts: string[] = []
  let copied = 0
  function mask(start: number, end: number) {
    parts.push(
      input.slice(copied, start),
      input.slice(start, end).replace(/[^\r\n]+/g, (s) => ' '.repeat(s.length)),
    )
    copied = end
  }

  let pending: Delimiter[] = []
  const substitutions: {
    quote: string
    arithmeticDepth: number
    parameters: ParameterScope[]
    assignmentPosition: boolean
    pending: Delimiter[]
    close: ')' | '`'
    depth: number
  }[] = []
  let next = 0
  let bodyStart = -1
  let matched = 0
  let quote = ''
  let ansiQuoteAt = -1
  let literalStart = -1
  function finishLiteral(end: number) {
    // Keep the quotes and substitutions intact for repeated projections.
    if (literalStart >= 0 && literalStart < end) mask(literalStart, end)
    literalStart = -1
  }
  let arithmeticDepth = 0
  let parameters: ParameterScope[] = []
  let wordStart = true
  let assignmentPosition = true
  for (let start = newline.lastIndex; start < input.length; ) {
    let eol = newline.exec(input)
    let end = eol?.index ?? input.length
    let after = eol ? newline.lastIndex : end
    let line = input.slice(start, end)
    if (bodyStart !== -1) {
      const { word, stripTabs, quoted } = pending[next]
      if (word === null) break
      let tail = line.length
      if (!quoted && eol) while (tail && line[tail - 1] === '\\') tail--
      const join = (line.length - tail) % 2 === 1
      const length = line.length - Number(join)
      let i = 0
      // Compare the folded logical line without buffering its body.
      if (stripTabs && matched === 0) while (line[i] === '\t') i++
      if (matched >= 0) {
        matched = word.startsWith(line.slice(i, length), matched)
          ? matched + length - i
          : -1
      }
      if (!join && matched === word.length) {
        if (++next === pending.length) {
          mask(bodyStart, end)
          pending.length = 0
          next = 0
          bodyStart = -1
        }
      }
      if (!join) matched = 0
    } else {
      let continued = false
      for (let i = 0; i < line.length; i++) {
        const ch = line[i]
        const frame = substitutions.at(-1)
        const parameter = parameters.at(-1)
        if (
          ch === '$' &&
          !quote &&
          !parameter?.doubleQuoted &&
          shell === 'bash'
        ) {
          const next = skipJoins(input, start + i + 1)
          if (input[next] === "'") ansiQuoteAt = next
        }
        if (
          shell === 'bash' &&
          wordStart &&
          assignmentPosition &&
          !quote &&
          !/[ \t;&|()]/.test(ch)
        ) {
          const end = assignmentPrefixEnd(line, i)
          if (end > i) {
            i = end - 1
            wordStart = false
            continue
          }
          assignmentPosition = false
        }
        if (
          ch === '$' &&
          (quote === '"' || (!quote && parameter?.doubleQuoted))
        ) {
          simpleParameter.lastIndex = i
          if (simpleParameter.test(line)) {
            finishLiteral(start + i)
            i = simpleParameter.lastIndex - 1
            literalStart = start + i + 1
            continue
          }
        }
        if (ch === '\\' && quote !== "'") {
          if (++i === line.length) continued = true
          else wordStart = false
        } else if (
          !quote &&
          !arithmeticDepth &&
          !parameter &&
          frame &&
          ch === frame.close &&
          (ch === '`' || --frame.depth === 0)
        ) {
          substitutions.pop()
          quote = frame.quote
          arithmeticDepth = frame.arithmeticDepth
          parameters = frame.parameters
          if (quote === '"' || parameters.at(-1)?.doubleQuoted)
            literalStart = start + i + 1
          pending = frame.pending
          assignmentPosition = frame.assignmentPosition
          wordStart = false
        } else if (
          (!quote || quote === '"') &&
          (ch === '`' ||
            (line.startsWith('$(', i) && line[i + 2] !== '(') ||
            (!quote &&
              parameter &&
              !parameter.doubleQuoted &&
              (ch === '<' || ch === '>') &&
              line[i - 1] !== ch &&
              line[i + 1] === '('))
        ) {
          // A nested command has its own expansion scopes and documents.
          finishLiteral(start + i)
          substitutions.push({
            quote,
            arithmeticDepth,
            parameters,
            assignmentPosition,
            pending,
            close: ch === '`' ? '`' : ')',
            depth: 1,
          })
          quote = ''
          arithmeticDepth = 0
          parameters = []
          pending = []
          assignmentPosition = wordStart = true
          if (ch !== '`') i++
        } else if (
          shell === 'bash' &&
          (!quote || quote === '"') &&
          line.startsWith('${', i)
        ) {
          // Quotes in the parameter word must close before its matching brace.
          const doubleQuoted: boolean =
            quote === '"' || !!parameter?.doubleQuoted
          parameters.push({ outerQuote: quote, doubleQuoted })
          if (doubleQuoted) {
            finishLiteral(start + i)
            literalStart = start + i + 2
          }
          quote = ''
          i++
          wordStart = false
        } else if (ch === '}' && !quote && parameter) {
          parameters.pop()
          quote = parameter.outerQuote
          if (parameter.doubleQuoted) {
            finishLiteral(start + i)
            literalStart = start + i + 1
          }
        } else if (quote) {
          if (ch === (quote === "$'" ? "'" : quote)) {
            finishLiteral(start + i)
            quote = ''
            if (parameter?.doubleQuoted) literalStart = start + i + 1
          }
        } else if (ch === '"' || (ch === "'" && !parameter?.doubleQuoted)) {
          if (parameter?.doubleQuoted) finishLiteral(start + i)
          quote = start + i === ansiQuoteAt ? "$'" : ch
          literalStart = start + i + 1
          wordStart = false
        } else if (parameter) {
          // Parameter words can contain <<, but cannot redirect the command.
          continue
        } else if (arithmeticDepth) {
          if (ch === '(') arithmeticDepth++
          if (ch === ')') arithmeticDepth--
        } else if (line.startsWith('((', i)) {
          arithmeticDepth = 2
          i++
        } else if (ch === '#' && wordStart) {
          if (frame?.close !== '`') break
          // A command comment cannot hide the outer raw backtick delimiter.
          // Leave the first unescaped backtick for the normal frame close.
          while (i + 1 < line.length && line[i + 1] !== '`')
            i += line[i + 1] === '\\' ? 2 : 1
        } else if (
          ch === '<' &&
          input[skipJoins(input, start + i + 1)] === '<'
        ) {
          const op = start + i
          const second = skipJoins(input, op + 1)
          const operand = skipJoins(input, second + 1)
          let resume = second + 1
          if (input[operand] === '<') {
            resume = operand + 1
            while (input[resume] === '<') resume++
            wordStart = true
          } else {
            const stripTabs = input[operand] === '-'
            const match = readDelimiter(
              input,
              operand + Number(stripTabs),
              stripTabs,
              shell === 'bash',
            )
            if (match) {
              // A later projection may mask this source again without its terminator.
              mask(op, match.end)
              // An unbounded operand can itself cover later command lines.
              if (match.delimiter.word === null && match.end === input.length) {
                onUncertainScope?.()
                return parts.join('')
              }
              pending.push(match.delimiter)
              resume = match.end
            }
            wordStart = !match
          }
          if (resume > end) {
            // Resume the command on the physical line where the token ended.
            start = resume
            newline.lastIndex = resume
            eol = newline.exec(input)
            end = eol?.index ?? input.length
            after = eol ? newline.lastIndex : end
            line = input.slice(start, end)
          }
          i = resume - start - 1
        } else {
          if (frame?.close === ')' && ch === '(') frame.depth++
          if (/[;&|()]/.test(ch)) assignmentPosition = true
          wordStart = /[ \t;&|<>()]/.test(ch)
        }
      }
      if (!eol || after === input.length) finishLiteral(end)
      if (!continued && !quote && !parameters.length) {
        if (pending.length) bodyStart = after
        wordStart = true
        assignmentPosition = true
      }
    }
    start = after
  }
  if (bodyStart !== -1) {
    if (pending[next].word === null) onUncertainScope?.()
    mask(bodyStart, input.length)
  }
  return parts.length ? parts.join('') + input.slice(copied) : input
}
