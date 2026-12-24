const { OPAQUE, visibleParts, describeParts } = require('./kept')
const { attributeKind } = require('./attributes')
const { regionEnd } = require('./templates')

// characters a renameable name cannot hold: template code, quotes, whitespace, and punctuation that would need escaping
const UNSAFE_NAME = /[{}$@\\<>%*+&|/\s'"()[\]]/

function isSafeName (name) {
  return name.length > 0 && !UNSAFE_NAME.test(name) && !name.includes(OPAQUE)
}

function isIdentStart (character) {
  if (character === undefined) return false
  return /[A-Za-z_-]/.test(character) || character.charCodeAt(0) >= 0x80
}

function isIdentPart (character) {
  return isIdentStart(character) || /[0-9]/.test(character)
}

// reads a css identifier starting at index, returning the end offset or -1. a digit may follow a leading hyphen, as in `-1col`.
function readIdent (text, index) {
  if (!isIdentStart(text[index])) return -1
  if (text[index] === '-' && !isIdentStart(text[index + 1]) && !/[0-9]/.test(text[index + 1] ?? '')) return -1
  let end = index + 1
  while (end < text.length && isIdentPart(text[end])) end++
  return end
}

// skips the string that opens at index, returning the offset just past its closing quote, or of the line break that cuts it off
function skipString (text, index) {
  const quote = text[index]
  let position = index + 1
  while (position < text.length) {
    if (text[position] === '\\') position += text.startsWith('\r\n', position + 1) ? 3 : 2
    else if (text[position] === quote) return position + 1
    else if (text[position] === '\n') return position
    else position++
  }
  return text.length
}

// template code in a page's <style>
const TEMPLATE_CODE = /\{\{|\{%|<%|<\?|\{\w[\w.|]*\}/y

// whether an unknown value starts at index: `#{…}` in sass, `@{…}` in less, template code, or a runtime value in javascript
function isInterpolation (text, index) {
  const character = text[index]
  if (character === OPAQUE) return true
  if (character === '#' || character === '@') return text[index + 1] === '{'
  if (character !== '{' && character !== '<') return false
  TEMPLATE_CODE.lastIndex = index
  return TEMPLATE_CODE.test(text) && regionEnd(text, index) !== -1
}

// returns the offset just past the interpolation starting at index
function skipInterpolation (text, index) {
  if (text[index] !== '#' && text[index] !== '@') return regionEnd(text, index)
  let depth = 0
  let position = index + 1
  while (position < text.length) {
    const character = text[position]
    if (character === '"' || character === "'") { position = skipString(text, position); continue }
    if (character === '{') depth++
    else if (character === '}' && --depth === 0) return position + 1
    position++
  }
  return position
}

// returns the offset just past a parent reference, which is `&`, or `#{&}` in sass, or -1 when there is none at index
function parentReferenceEnd (text, index) {
  if (text[index] === '&') return index + 1
  if (!text.startsWith('#{', index)) return -1
  const end = skipInterpolation(text, index)
  return text.slice(index + 2, end - 1).trim() === '&' ? end : -1
}

const ESCAPE = /\\(?:([0-9a-f]{1,6})\s?|([^\n\r\f0-9a-f]))/iy

// reads a css escape such as `\:` or `\31 `, returning the character it stands for and the offset just past it, or null when there is none at index
function readEscape (text, index) {
  ESCAPE.lastIndex = index
  const match = ESCAPE.exec(text)
  if (!match) return null
  const code = match[1] ? parseInt(match[1], 16) : 0
  return { character: match[2] ?? String.fromCodePoint(code > 0 && code <= 0x10ffff ? code : 0xfffd), end: ESCAPE.lastIndex }
}

// reads a name for as long as its characters run on from one another, returning { end, pieces }. pieces holds the text around any interpolations in it, so a name without one is a single piece. escapes are decoded.
function readSequence (text, index, isPart = isIdentPart) {
  const pieces = ['']
  let end = index
  while (end < text.length) {
    if (isInterpolation(text, end)) {
      pieces.push('')
      end = skipInterpolation(text, end)
    } else if (text[end] === '\\') {
      const escape = readEscape(text, end)
      if (!escape) break
      pieces[pieces.length - 1] += escape.character
      end = escape.end
    } else if (isPart(text[end])) pieces[pieces.length - 1] += text[end++]
    else break
  }
  return { end, pieces }
}

// pseudo-elements that take classes from somewhere other than markup: `::view-transition-group(.name)` and its siblings from css, and `::cue(.name)` from subtitles
const UNRELATED_PSEUDO_ELEMENT = /::(?:view-transition-[\w-]+|cue(?:-region)?)\([^)]*\)/y

// scans css selector text, reporting what it finds as offsets into that text:
//
// - { kind, name, start, end } for a name that can be renamed, where kind is 'class', 'id', 'idReference', 'data', or 'attrValue', which also has `attribute`
//
// - { kind: 'pattern', namespace, match, name } for names that have to keep their spelling, where match is 'exact', 'prefix', 'suffix', or 'contains'
//
// - { kind: 'mention', text } for text that may hold names in some other form
function scanSelector (text, report, options = {}) {
  let index = 0

  while (index < text.length) {
    const character = text[index]

    if (character === '\\') { index += 2; continue }
    if (character === '"' || character === "'") { index = skipString(text, index); continue }

    if (character === '/' && text[index + 1] === '*') {
      const close = text.indexOf('*/', index + 2)
      index = close === -1 ? text.length : close + 2
      continue
    }

    if (character === ':') {
      UNRELATED_PSEUDO_ELEMENT.lastIndex = index
      index = UNRELATED_PSEUDO_ELEMENT.test(text) ? UNRELATED_PSEUDO_ELEMENT.lastIndex : index + 1
      continue
    }

    if (isInterpolation(text, index)) {
      const { end, pieces } = readSequence(text, index)
      // text that runs on from an interpolation can complete a class or an id
      if (parentReferenceEnd(text, index) === -1) for (const part of visibleParts(pieces)) report({ kind: 'pattern', stem: true, ...part, start: index, end })
      index = end
      continue
    }

    if (character === '.' || character === '#') {
      const start = index + 1
      const kind = character === '.' ? 'class' : 'id'
      if (text[start] !== '\\' && !isInterpolation(text, start) && readIdent(text, start) === -1) { index++; continue }
      const { end, pieces } = readSequence(text, start)
      if (text[end] === '&' && /[-_]$/.test(pieces.at(-1))) pieces.push('') // `.foo-&` in less puts the parent selector on the end of the name
      if (pieces.length > 1) {
        const parts = visibleParts(pieces)
        for (const part of parts) report({ kind: 'pattern', namespace: kind, ...part, start, end })
        options.warn?.(`selector "${text.slice(index, end)}" is built with interpolation; ${parts.length ? `names ${describeParts(parts)} keep their original spelling` : 'the names it builds cannot be seen, so add them to exemptNames'}`)
      } else if (isSafeName(pieces[0]) && text[end] !== '(') report({ kind, name: pieces[0], start, end }) // `.mixin()` in less is not a selector
      index = Math.max(end, start)
      continue
    }

    index = character === '[' ? scanAttributeSelector(text, index, report, options) : index + 1
  }
}

// how each operator matches a name in the value. the ones that match a whole name can be renamed.
const OPERATORS = { '=': 'whole', '~=': 'whole', '^=': 'prefix', '$=': 'suffix', '*=': 'contains', '|=': 'exact' }

const NAMESPACE_PREFIX = /[\w-]*\|(?!=)/y
const OPERATOR = /\s*([~^$*|]?=)\s*/y

// scans `[name]`, `[name=value]`, or `[name="value" i]`, returning the offset just past the closing bracket
function scanAttributeSelector (text, start, report, options) {
  let index = start + 1
  while (/\s/.test(text[index] ?? '')) index++
  NAMESPACE_PREFIX.lastIndex = index
  if (NAMESPACE_PREFIX.test(text)) index = NAMESPACE_PREFIX.lastIndex // as in `[svg|href]`

  const { end: nameEnd, pieces: nameParts } = readSequence(text, index)
  const attribute = nameParts.join(OPAQUE).toLowerCase()
  if (attribute.startsWith('data-')) {
    if (nameParts.length > 1) report({ kind: 'mention', text: attribute })
    else if (isSafeName(attribute.slice(5))) report({ kind: 'data', name: attribute.slice(5), start: index + 5, end: nameEnd })
  }

  OPERATOR.lastIndex = nameEnd
  const operator = OPERATOR.exec(text)
  if (!operator) return closeBracket(text, nameEnd)

  let valueStart = OPERATOR.lastIndex
  let valueEnd = valueStart
  if (text[valueStart] === '"' || text[valueStart] === "'") {
    valueEnd = skipString(text, valueStart)
    if (text[valueEnd - 1] === text[valueStart]) valueEnd--
    valueStart++
  } else while (valueEnd < text.length && text[valueEnd] !== ']' && !/\s/.test(text[valueEnd])) valueEnd++

  scanAttributeValue(attribute, OPERATORS[operator[1]], text.slice(valueStart, valueEnd), token => report({ ...token, start: token.start + valueStart, end: token.end + valueStart }), options)
  return closeBracket(text, valueEnd)
}

// reports the names in the value of an attribute selector
function scanAttributeValue (attribute, match, value, report, options) {
  const kind = attributeKind(attribute, options)
  const isReference = kind === 'idReference' || kind === 'idReferences' || kind === 'link'
  if (!isReference && kind !== 'class' && kind !== 'id' && kind !== 'attrValue') return
  const namespace = isReference ? 'id' : kind === 'attrValue' ? `attr:${attribute}` : kind

  const names = readValueNames(value)
  for (const { pieces, end, ...name } of names) {
    let { start } = name
    let how = names.length > 1 && match !== 'whole' ? 'contains' : match // a name at either end of the value may be cut short
    if (kind === 'link') {
      if (pieces[0][0] === '#') {
        pieces[0] = pieces[0].slice(1)
        start++
        how = { contains: 'prefix', suffix: 'exact' }[how] ?? how
      } else if (how === 'whole' || how === 'prefix') continue // a link to another page
    }

    const keep = part => { if (isSafeName(part.name)) report({ kind: 'pattern', namespace, ...part, start, end }) }
    if (how === 'whole') {
      if (pieces.length > 1) visibleParts(pieces).forEach(keep)
      else if (isSafeName(pieces[0])) report({ kind: isReference ? 'idReference' : kind, attribute, name: pieces[0], start, end })
      continue
    }

    // `[class^="col-"]` keeps every class that starts with `col-`
    const longest = pieces.reduce((longest, piece) => piece.length > longest.length ? piece : longest)
    const visible = how === 'suffix' ? pieces.at(-1) : how === 'contains' ? longest : pieces[0]
    keep({ match: how === 'exact' && pieces.length > 1 ? 'prefix' : how, name: visible })
    if (how === 'exact') keep({ match: 'prefix', name: `${visible}-` }) // `[class|=en]` matches `en` and anything starting with `en-`
  }
}

// splits the value of an attribute selector into names, decoding any escapes
function readValueNames (value) {
  const names = []
  let index = 0
  while (index < value.length) {
    if (/\s/.test(value[index])) { index++; continue }
    const { end, pieces } = readSequence(value, index, character => !/\s/.test(character))
    if (end > index) names.push({ start: index, end, pieces })
    index = Math.max(end, index + 1)
  }
  return names
}

function closeBracket (text, from) {
  const close = text.indexOf(']', from)
  return close === -1 ? text.length : close + 1
}

module.exports = { scanSelector, readSequence, isInterpolation, skipInterpolation, parentReferenceEnd, skipString, isSafeName }
