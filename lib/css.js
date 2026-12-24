const { scanSelector, readSequence, isInterpolation, skipInterpolation, parentReferenceEnd, skipString, isSafeName } = require('./selector')
const { visibleParts } = require('./kept')

// at-rules whose bodies are not nested inside the selector around them
const DETACHED_AT_RULES = /^@(?:(?:-[a-z]+-)?keyframes|font-face|page|property|counter-style|function|mixin)\b|^@[\w-]+\s*:/i

// preprocessor code whose values can end up in a selector: variables, loops, conditions, and what mixins, functions, and modules are given
const PREPROCESSOR_CODE = /^\s*(?:(?!@page\b)[$@][\w-]+\s*:|@(?:include|mixin|function)\s+[\w.-]+|@(?:each|if|else|while|return|apply)\b|@(?:use|forward)\b[^]*?\swith\b|each\()/

// a mixin with parameters in less, like `.rounded(@radius: 2px) { … }`
const MIXIN_DEFINITION = /^\s*[.#](?:[\w-]|[^\x00-\x7f]|\\.)+\s*(?=\()/ // eslint-disable-line no-control-regex

// a condition on a rule or a mixin in less, like `.foo when (@mode = dark) { … }`
const GUARD = /[\s)]when\b(?=\s*(?:not\s*)?\()/

// a property with others nested inside it in sass, like `margin: auto { top: 1px }`
const NESTED_PROPERTIES = /^\s*[\w-]+\s*:\s/

// a mixin call in less is a bare selector used as a statement, like `.rounded;` or `#ns > .mixin(1px);`
const MIXIN_CALL = /^\s*((?:[.#](?:[\w-]|[^\x00-\x7f]|\\.)+\s*(?:>\s*)?)+)(\([^]*\))?\s*(?:!important)?\s*$/ // eslint-disable-line no-control-regex

// `&:extend(.foo all);` in less refers to a rule by its selector, like `@extend` in sass
const EXTEND_CALL = /^\s*[&.#][^{}]*:extend\(/

// skips the balanced run of parentheses that opens at index, returning the offset just past it
function skipParens (text, index) {
  let depth = 0
  let position = index
  while (position < text.length) {
    const character = text[position]
    if (character === '\\') { position += 2; continue }
    if (character === '"' || character === "'") { position = skipString(text, position); continue }
    if (character === '(') depth++
    position++
    if (character === ')' && --depth === 0) return position
  }
  return position
}

// an unquoted url, in which `//` is not a comment
const BARE_URL = /url\((?!\s*["'])/iy

// returns a copy of `text` with every comment replaced by spaces of the same length
function blankComments (text, lineComments) {
  let result = ''
  let index = 0
  const blank = run => run.replace(/[^\n]/g, ' ')
  while (index < text.length) {
    const character = text[index]
    let end = index + 1
    let isComment = false
    if (character === '\\') end = Math.min(index + 2, text.length)
    else if (character === '"' || character === "'") end = skipString(text, index)
    else if (character === '/' && text[index + 1] === '*') {
      const close = text.indexOf('*/', index + 2)
      end = close === -1 ? text.length : close + 2
      isComment = true
    } else if (lineComments && character === '/' && text[index + 1] === '/') {
      const newline = text.indexOf('\n', index)
      end = newline === -1 ? text.length : newline
      isComment = true
    } else if (character === 'u' || character === 'U') {
      BARE_URL.lastIndex = index
      if (BARE_URL.test(text)) end = skipParens(text, index + 3)
    }
    result += isComment ? blank(text.slice(index, end)) : text.slice(index, end)
    index = end
  }
  return result
}

// a quoted string, or the start of a reference
const VALUE_REFERENCE = /(["'])(?:\\.|(?!\1)[^\\])*\1|\b(?:url|element)\(\s*(&quot;|&apos;|&#0*3[49];|["']?)#|\battr\(\s*data-/gi

// an id in another file, such as `url(sprite.svg#icon)`
const EXTERNAL_REFERENCE = /\burl\(\s*(?:&quot;|&apos;|&#0*3[49];|["']?)(?!data:|&)(?:#\{[^{}]*\}|[^#\s"'()])+(#(?!\{)[^\s"'()&]+)/gi

// reports each `url(#someId)`, `element(#someId)`, and `attr(data-some-name)` in a css value
function scanValueReferences (text, report, offset = 0) {
  for (const [, fragment] of text.matchAll(EXTERNAL_REFERENCE)) report({ kind: 'mention', text: fragment })

  for (const match of text.matchAll(VALUE_REFERENCE)) {
    if (match[1]) continue
    const start = match.index + match[0].length
    const { end, pieces } = readSequence(text, start)
    const at = { start: offset + start, end: offset + end }
    const isId = match[2] !== undefined
    if (pieces.length > 1) {
      for (const part of visibleParts(pieces)) report({ kind: 'pattern', namespace: isId ? 'id' : 'data', ...part, ...at })
      continue
    }
    const isWhole = isId && match[2] ? text.startsWith(match[2], end) : /^[\s,)]/.test(text.slice(end, end + 1))
    if (isWhole && isSafeName(pieces[0])) report({ kind: isId ? 'idReference' : 'data', name: isId ? pieces[0] : pieces[0].toLowerCase(), ...at })
  }
}

// splits a selector list on its top level commas, returning { text, start } for each selector
function splitSelectorList (prelude) {
  const parts = []
  let depth = 0
  let start = 0
  for (let index = 0; index < prelude.length; index++) {
    const character = prelude[index]
    if (character === '"' || character === "'") { index = skipString(prelude, index) - 1; continue }
    if (character === '(' || character === '[') depth++
    else if (character === ')' || character === ']') depth--
    else if (character === ',' && depth === 0) {
      parts.push({ text: prelude.slice(start, index), start })
      start = index + 1
    }
  }
  parts.push({ text: prelude.slice(start), start })
  return parts
}

// what `&` stands for when its selector cannot be worked out
const UNKNOWN_PARENT = [{ name: '', isTail: true }]

// scans a stylesheet, including nested less and scss, reporting what scanSelector does with offsets into `text`
function scanStylesheet (text, report, options = {}) {
  const warn = options.warn ?? (() => {})
  const clean = blankComments(text, options.lineComments ?? false)
  let index = 0
  let statementStart = 0

  // for each open block, the names `&` stands for inside it, as { namespace, name }. `isCut` marks one whose end is built with interpolation, and `isTail` one whose start is unknown.
  const parents = [UNKNOWN_PARENT]

  const reportAt = offset => token => report({ ...token, start: token.start + offset, end: token.end + offset })

  function keepName ({ namespace, name, isCut, isTail }, at) {
    if (!/[^-_]/.test(name) || !isSafeName(name)) return
    const match = isTail && isCut ? 'contains' : isTail ? 'suffix' : isCut ? 'prefix' : 'exact'
    report({ kind: 'pattern', namespace, match, name, stem: match === 'suffix', start: at, end: at })
  }

  // keeps every name in a preprocessor value
  function handlePreprocessorValue (value, at) {
    report({ kind: 'mention', text: value.replace(/[$@][\w-]+/g, ' '), isCode: true })
    if (value.includes('&') && value.trim() !== '&') for (const parent of parents.at(-1)) keepName(parent, at)
  }

  // keeps the names in a less lookup, such as `width: #ns.mixin[@width]`
  function keepLookups (value, at) {
    if (!value.includes('[')) return
    for (const [, sigil, name] of value.matchAll(/([.#])([a-z_-][\w-]*)/gi)) keepName({ namespace: sigil === '.' ? 'class' : 'id', name }, at)
  }

  // works out what `&` stands for in the block a selector opens. any name that `&-suffix` builds is kept, along with the parent it is built from.
  function resolveNesting (prelude, offset) {
    const outer = parents.at(-1)
    const trailing = []
    for (const part of splitSelectorList(prelude)) {
      const selector = part.text
      let last = null // the last name in this selector, as { end, names }
      let index = 0
      while (index < selector.length) {
        const character = selector[index]
        if (character === '\\') { index += 2; continue }
        if (character === '"' || character === "'") { index = skipString(selector, index); continue }

        const parentEnd = parentReferenceEnd(selector, index)
        if (parentEnd !== -1) {
          const { end, pieces } = readSequence(selector, parentEnd)
          const names = outer.map(parent => parent.isCut ? parent : { ...parent, name: parent.name + pieces[0], isCut: pieces.length > 1 })
          if (end > parentEnd) keepSuffixed(selector, outer, names, offset + part.start + index)
          index = end
          last = { end, names }
          continue
        }

        if (isInterpolation(selector, index)) {
          const { end, pieces } = readSequence(selector, index)
          index = end
          last = { end, names: [{ name: pieces.at(-1), isTail: true }] }
          continue
        }

        if (character === '.' || character === '#') {
          const { end, pieces } = readSequence(selector, index + 1)
          last = { end, names: pieces[0] ? [{ namespace: character === '.' ? 'class' : 'id', name: pieces[0], isCut: pieces.length > 1 }] : null }
          index = Math.max(end, index + 1)
          continue
        }
        index++
      }

      // `&` stands for whatever each selector ends with
      trailing.push(...last?.names && !selector.slice(last.end).trim() ? last.names : UNKNOWN_PARENT)
    }
    return trailing
  }

  function keepSuffixed (selector, outer, names, at) {
    for (const name of [...outer, ...names]) keepName(name, at)
    const shown = selector.trim().replace(/\s+/g, ' ').slice(0, 80)
    if (names.some(name => name.isTail)) {
      warn(`selector "${shown}" adds onto a parent selector whose name cannot be worked out, so every name with the same ending keeps its original spelling`)
      return
    }
    const kept = [...new Set([...outer, ...names].map(({ name, isCut }) => isCut ? `anything starting with "${name}"` : `"${name}"`))]
    warn(`selector "${shown}" builds a name out of its parent with "&", so ${kept.join(', ')} keep their original spelling`)
  }

  function scanPrelude (prelude, offset) {
    const trimmed = prelude.trim()

    const code = PREPROCESSOR_CODE.exec(prelude)
    if (code) handlePreprocessorValue(prelude.slice(code[0].length), offset)
    for (let index = prelude.indexOf('#{'); index !== -1; index = prelude.indexOf('#{', index + 1)) handlePreprocessorValue(prelude.slice(index + 2, skipInterpolation(prelude, index) - 1), offset)

    if (trimmed.startsWith('@') && !trimmed.startsWith('@{')) {
      if (/^@scope\b/i.test(trimmed)) scanSelector(prelude, reportAt(offset), options)
      const atRoot = /^\s*@(?:at-root|nest)\b(?!\s*(?:\(|$))/i.exec(prelude)
      if (atRoot) {
        const start = atRoot[0].length
        parents.push(resolveNesting(prelude.slice(start), offset + start))
        scanSelector(prelude.slice(start), reportAt(offset + start), options)
        return
      }
      keepLookups(prelude, offset)
      parents.push(DETACHED_AT_RULES.test(trimmed) ? UNKNOWN_PARENT : parents.at(-1))
      return
    }

    const guard = GUARD.exec(prelude)
    if (guard) {
      keepLookups(prelude.slice(guard.index), offset)
      prelude = prelude.slice(0, guard.index + 1)
    }
    const definition = MIXIN_DEFINITION.exec(prelude)
    if (definition) {
      handlePreprocessorValue(prelude.slice(definition[0].length), offset)
      parents.push(UNKNOWN_PARENT)
    } else if (NESTED_PROPERTIES.test(prelude)) parents.push(parents.at(-1))
    else {
      parents.push(resolveNesting(prelude, offset))
      scanSelector(prelude, reportAt(offset), options)
    }
  }

  function scanStatement (statement, offset) {
    const extend = /^\s*@extend\b/.exec(statement)
    if (extend) {
      scanSelector(statement.slice(extend[0].length), reportAt(offset + extend[0].length), options)
      return
    }
    if (EXTEND_CALL.test(statement)) {
      scanSelector(statement, reportAt(offset), options)
      return
    }

    const code = PREPROCESSOR_CODE.exec(statement)
    if (code) handlePreprocessorValue(statement.slice(code[0].length), offset)

    // a rule that is called as a mixin keeps its name
    const mixin = MIXIN_CALL.exec(statement)
    if (!mixin) { keepLookups(statement, offset); return }
    scanSelector(mixin[1], ({ kind, name }) => report({ kind: 'pattern', namespace: kind, match: 'exact', name, start: offset, end: offset }))
    if (mixin[2]) handlePreprocessorValue(mixin[2], offset)
  }

  while (index < clean.length) {
    const character = clean[index]

    if (character === '\\') { index += 2; continue }
    if (character === '"' || character === "'") { index = skipString(clean, index); continue }
    if (isInterpolation(clean, index)) { index = skipInterpolation(clean, index); continue }

    if (character === '(') {
      const end = skipParens(clean, index)
      let start = index
      while (/[\w-]/.test(clean[start - 1] ?? '')) start-- // back to where the name of the function starts
      const run = clean.slice(start, end)
      // less can pass whole rules as an argument, as in `each(@list, { .foo { … } })`
      if (!/url\($/i.test(clean.slice(start, index + 1)) && run.replace(/[#@]\{[^{}]*\}/g, '').includes('{')) { index++; continue }
      scanValueReferences(run, report, start)
      index = end
      continue
    }

    if (character === '{') {
      scanPrelude(clean.slice(statementStart, index), statementStart)
      index++
      statementStart = index
      continue
    }

    if (character === '}' || character === ';') {
      scanStatement(clean.slice(statementStart, index), statementStart)
      if (character === '}' && parents.length > 1) parents.pop()
      index++
      statementStart = index
      continue
    }

    index++
  }
}

module.exports = { scanStylesheet, scanValueReferences, skipParens }
