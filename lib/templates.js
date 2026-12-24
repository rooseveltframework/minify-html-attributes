const { OPAQUE } = require('./kept')

// template code embedded in markup, such as `{{ theme }}` or `{% if active %}`, for handlebars, mustache, jinja, nunjucks, twig, liquid, ejs, erb, php, svelte, teddy, and others that share their delimiters.
//
// most are limited in length, or end their search at the next opening, which stops a stray `{{` from pairing up with a distant `}}`.
const REGION = /\{\{\{[^]{0,2000}?\}\}\}|\{\{[^]{0,2000}?\}\}|\{%[^]{0,2000}?%\}|\{#[^{}]*#\}|<%(?:(?!<%)[^])*?%>|<\?(?:php|=)[^]*?(?:\?>|$)|<\?(?:(?!<\?)[^])*?\?>|\$\{[^{}]*\}|\{[^{}]*\}/y

// the regions among those that cannot be mistaken for css or javascript
const DISTINCT_REGIONS = /\{\{[^]{0,2000}?\}\}|\{%[^]{0,2000}?%\}|<%(?:(?!<%)[^])*?%>|<\?(?:php|=)[^]*?(?:\?>|$)|<\?(?:(?!<\?)[^])*?\?>/g

// regions that steer the template and print nothing, such as `{{#if x}}`, `{% endif %}`, or `<% } %>`
const CONTROL_REGION = /^(?:\{\{~?\s*(?:[#/^!]|else\b)|\{%|\{(?:[#/:@]|!(?!!))|<%(?![=-])|<\?(?!=))/
const PRINTS = /\b(?:echo|print)\b/

// regions that separate alternatives, such as `{{else}}` or `<% } else { %>`
const ELSE_REGION = /^(?:\{\{|\{[%:]|<%|<\?(?:php)?)[\s~}-]*(?:else|elif|elsif)/

// returns the offset just past the region starting at `index`, or -1 when there is none
function regionEnd (text, index) {
  const character = text[index]
  if (character === OPAQUE) return index + 1
  if (character !== '{' && character !== '<' && character !== '$') return -1
  REGION.lastIndex = index
  return REGION.test(text) ? REGION.lastIndex : -1
}

function isControlRegion (region) {
  return CONTROL_REGION.test(region) && !PRINTS.test(region)
}

// an object or an expression in single braces, such as `{ active: isOpen }`, as opposed to a variable
const EXPRESSION = /^\{[^{%#:/@!][^]*["':,?]/

// replaces every region with OPAQUE, other than expressions
function maskRegions (text) {
  let masked = ''
  let index = 0
  while (index < text.length) {
    const end = regionEnd(text, index)
    const isMasked = end !== -1 && !EXPRESSION.test(text.slice(index, end))
    masked += isMasked ? OPAQUE : text[index]
    index = isMasked ? end : index + 1
  }
  return masked
}

// lists the strings quoted in a piece of code that fit on one line
function quotedStrings (code) {
  return [...code.matchAll(/(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g)].map(match => match[2])
}

// lists the strings quoted in any template code in a document
function templateStrings (text) {
  return [...text.matchAll(DISTINCT_REGIONS)].flatMap(([region]) => quotedStrings(region))
}

const QUOTE_OR_CODE = { '"': /"|\{[{%]|<[%?]/g, "'": /'|\{[{%]|<[%?]/g }

// finds the quote that closes an attribute value, looking past template code whose quotes pair up, such as `class="<%= x ? "a" : "b" %>"`
function findClosingQuote (text, start, quote) {
  const pattern = QUOTE_OR_CODE[quote]
  pattern.lastIndex = start
  let match
  while ((match = pattern.exec(text))) {
    if (match[0] === quote) return match.index
    const end = regionEnd(text, match.index)
    const isPaired = end !== -1 && text.slice(match.index, end).split(quote).length % 2 === 1
    pattern.lastIndex = isPaired ? end : match.index + 1
  }
  return text.length
}

// splits a whitespace separated list into { name, start, end, pieces }, keeping each region whole. pieces lists the parts of an entry with template code in it as { text, region }, and is null for any other entry.
function splitTemplatedList (text, offset = 0) {
  const entries = []
  let index = 0
  while (index < text.length) {
    if (/\s/.test(text[index])) { index++; continue }
    const start = index
    const pieces = []
    let literalStart = index
    while (index < text.length && !/\s/.test(text[index])) {
      const end = regionEnd(text, index)
      if (end === -1) { index++; continue }
      if (index > literalStart) pieces.push({ text: text.slice(literalStart, index), region: false })
      pieces.push({ text: text.slice(index, end), region: true })
      index = end
      literalStart = end
    }
    const templated = pieces.length > 0
    if (templated && index > literalStart) pieces.push({ text: text.slice(literalStart, index), region: false })
    entries.push({ name: text.slice(start, index), start: offset + start, end: offset + index, pieces: templated ? pieces : null })
  }
  return entries
}

// lists what can be told about the names an entry with template code in it can produce, as { match, name }
function visibleNames (pieces) {
  // whether anything can run on from the text at `index` in one direction
  const isOpen = (index, step) => {
    for (let at = index + step; pieces[at]; at += step) {
      if (!pieces[at].region || !isControlRegion(pieces[at].text)) return true
      if (ELSE_REGION.test(pieces[at].text)) return false
    }
    return false
  }
  return pieces.flatMap((piece, index) => {
    if (piece.region || !/[^-_]/.test(piece.text)) return []
    const before = isOpen(index, -1)
    const after = isOpen(index, 1)
    return [{ match: before && after ? 'contains' : before ? 'suffix' : after ? 'prefix' : 'exact', name: piece.text }]
  })
}

module.exports = { regionEnd, isControlRegion, maskRegions, quotedStrings, templateStrings, findClosingQuote, splitTemplatedList, visibleNames }
