const { isSafeName } = require('./selector')
const { scanValueReferences, skipParens } = require('./css')
const { attributeKind } = require('./attributes')
const { namespaceOf } = require('./names')
const { OPAQUE } = require('./kept')
const { regionEnd, isControlRegion, maskRegions, quotedStrings, templateStrings, findClosingQuote, splitTemplatedList, visibleNames } = require('./templates')

// elements whose contents are raw text
const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes'])

const JAVASCRIPT_TYPES = new Set(['', 'module', 'text/javascript', 'application/javascript', 'text/ecmascript', 'application/ecmascript', 'text/babel', 'module/esm'])

// script types that hold markup for a client side template language
const MARKUP_TYPE = /html|template|tmpl|handlebars|mustache/

// script types that never refer to the page they are on
const DATA_TYPE = /ld\+json|importmap/

const COMMENT = /<!--(?:-?>|[^]*?(?:--!?>|$))/y

// what can go around a whole script or stylesheet in an svg
const CDATA_MARKERS = /^\s*<!\[CDATA\[|\]\]>\s*$/g

// elements that can be found by their id or name as a property of the form they are in, such as `form.email` or `form.elements.email`
const FORM_CONTROLS = new Set(['button', 'fieldset', 'input', 'object', 'output', 'select', 'textarea'])

// custom elements and components, such as `<my-menu>` or `<Menu>`
const COMPONENT = /-|^[A-Z].*[a-z]/

// characters that suggest an entry in a class attribute is template code of a kind that is not recognized
const TEMPLATE_CHARACTERS = /[{}<$@]/

// scans an html document or fragment, reporting what scanSelector does with offsets into `text`. takes these callbacks along with the options of attributeKind:
//
// - onStyle, onScript, and onHtml are given the contents of embedded css, js, and markup, along with their offset
//
// - onEventHandler is given each inline event handler attribute
//
// - onUnrenamedClass is given each entry in a class attribute that could turn out to be anything
//
// - onFormProperty is given the id of each form control that does not share it with its name
function scanHtml (text, report, options = {}) {
  let index = 0

  // names quoted in template code can end up anywhere in the page
  for (const string of templateStrings(text)) report({ kind: 'mention', text: string })

  while (index < text.length) {
    const open = text.indexOf('<', index)
    if (open === -1) break

    if (text.startsWith('<!--', open)) {
      COMMENT.lastIndex = open
      COMMENT.test(text)
      index = COMMENT.lastIndex
      continue
    }

    if (text.startsWith('<![CDATA[', open)) {
      const close = text.indexOf(']]>', open + 9)
      index = close === -1 ? text.length : close + 3
      continue
    }

    // template code such as `<% if (a < b) { %>` is not markup
    const codeEnd = regionEnd(text, open)
    if (codeEnd !== -1) { index = codeEnd; continue }

    if (/[!?/]/.test(text[open + 1] ?? '')) {
      const close = text.indexOf('>', open)
      index = close === -1 ? text.length : close + 1
      continue
    }

    // the name can be template code itself, as in `<{{ tag }} class="foo">`
    let position = regionEnd(text, open + 1)
    if (position === -1) {
      if (!/[A-Za-z]/.test(text[open + 1] ?? '')) { index = open + 1; continue }
      position = open + 1
      while (position < text.length && /[^\s/>]/.test(text[position]) && regionEnd(text, position) === -1) position++
    }
    const element = text.slice(open + 1, position)
    const tagName = element.toLowerCase()

    const { attributes, end: tagEnd, selfClosing } = readAttributes(text, position)
    for (const attribute of attributes) scanAttribute(attribute, report, options, element)
    index = tagEnd

    const valueOf = name => attributes.find(attribute => attribute.name.toLowerCase() === name)?.value ?? ''
    if (FORM_CONTROLS.has(tagName) && valueOf('id') !== valueOf('name')) options.onFormProperty?.(valueOf('id'))

    if (RAW_TEXT_ELEMENTS.has(tagName) && !selfClosing) {
      index = findClosingTag(text, tagEnd, tagName)
      const raw = text.slice(tagEnd, index).replace(CDATA_MARKERS, marker => ' '.repeat(marker.length))
      if (tagName === 'style') options.onStyle?.(raw, tagEnd)
      else if (tagName === 'script') {
        const type = valueOf('type').trim().toLowerCase()
        if (JAVASCRIPT_TYPES.has(type)) options.onScript?.(raw, tagEnd, type.startsWith('module'))
        else if (MARKUP_TYPE.test(type)) options.onHtml?.(raw, tagEnd)
        else if (!DATA_TYPE.test(type)) for (const string of quotedStrings(raw)) report({ kind: 'mention', text: string }) // such as settings for a script to read
      }
    }
  }
}

// reports the names in an attribute, which is { name, nameStart, nameEnd, value, valueStart }, with a null value for one that has none
function scanAttribute (attribute, report, options = {}, element = '') {
  const { value, valueStart } = attribute
  const name = attribute.name.toLowerCase()
  let kind = attributeKind(name, options, element.toLowerCase())
  if (kind === 'plain' && (COMPONENT.test(element) || /[a-z][A-Z]/.test(attribute.name))) kind = 'unknown' // a component can use any attribute for anything, as in `<my-menu trigger="open-menu">`
  const isData = name.startsWith('data-')
  const mention = (text, isCode) => report({ kind: 'mention', text: maskRegions(text), isCode })

  if (isData && attribute.nameStart !== undefined) {
    if (maskRegions(name).includes(OPAQUE)) mention(name)
    else if (isSafeName(name.slice(5))) report({ kind: 'data', name: name.slice(5), start: attribute.nameStart + 5, end: attribute.nameEnd })
  }
  if (kind === 'unknown' && !isData && /\b(?:class|id|data)\b/.test(name)) mention(name, true) // such as `class:active` in svelte
  if (value === null) return

  // reports every name in a whitespace separated list. any name that template code in it can be seen to produce is kept.
  function reportNames (kind, start = 0) {
    for (const entry of splitTemplatedList(value.slice(start), valueStart + start)) {
      // a library's attribute can hold a selector, as in `data-target="#menu"`
      const sigil = kind === 'idReference' && /^[.#]/.test(entry.name) ? entry.name[0] : ''
      if (sigil === '.') { mention(entry.name); continue }

      const at = { start: entry.start + sigil.length, end: entry.end }
      if (!entry.pieces) {
        const spelled = entry.name.slice(sigil.length)
        if (isSafeName(spelled)) report({ kind, attribute: name, name: spelled, ...at })
        else if (kind === 'class' && TEMPLATE_CHARACTERS.test(spelled)) options.onUnrenamedClass?.(spelled)
        continue
      }
      const visible = visibleNames(entry.pieces)
      for (const part of visible) report({ kind: 'pattern', namespace: namespaceOf({ kind, attribute: name }), match: part.match, name: part.name.replace(sigil, ''), ...at })
      for (const piece of entry.pieces) if (piece.region) for (const string of quotedStrings(piece.text)) mention(string)
      if (kind === 'class' && !visible.length) options.onUnrenamedClass?.(entry.name)
    }
  }

  // reports a value that is one name, unless it has whitespace in it
  function reportName (kind, start) {
    const entries = splitTemplatedList(value.slice(start))
    if (entries.length === 1 || entries.some(entry => entry.pieces)) reportNames(kind, start)
  }

  switch (kind) {
    case 'class':
    case 'attrValue': reportNames(kind); break
    case 'id': reportName('id'); break
    case 'idReference': reportName('idReference'); break
    case 'idReferences': reportNames('idReference'); break
    case 'css': scanValueReferences(value, report, valueStart); break
    case 'script': options.onEventHandler?.(attribute); break
    case 'unknown': mention(value, !isData && name !== 'value'); break
    case 'attributes':
      for (const inner of readAttributes(value, 0).attributes) scanAttribute({ ...inner, nameStart: inner.nameStart + valueStart, nameEnd: inner.nameEnd + valueStart, valueStart: inner.valueStart + valueStart }, report, options, element)
      break
    case 'link':
    case 'plain': {
      if (/^\s*javascript:/i.test(value)) { mention(value, true); break }
      if (!value.includes('#')) break
      if (kind === 'link' && /^\s*#[^%]*$/.test(value) && !value.includes(':~:')) { reportName('idReference', value.indexOf('#') + 1); break }
      // any other fragment points at an id in another page or file, is percent encoded, or has text to highlight on the end of it
      for (const [, fragment] of maskRegions(value).matchAll(/#([^\s,;"'()]+)/g)) mention(decodeFragment(fragment))
    }
  }
}

function decodeFragment (fragment) {
  try {
    return decodeURIComponent(fragment)
  } catch {
    return fragment
  }
}

// moves past any run of template regions starting at `index`
function skipRegions (text, index) {
  let end = regionEnd(text, index)
  while (end !== -1) {
    index = end
    end = regionEnd(text, index)
  }
  return index
}

// whether the region from `start` to `end` ends what comes right before it, as in `class=foo{{/if}}`
function endsBefore (text, start, end) {
  return isControlRegion(text.slice(start, end)) && /^[\s/>]?$/.test(text[skipRegions(text, end)] ?? '')
}

// reads attributes from `index` until the end of the tag, returning them along with the offset just past it
function readAttributes (text, index) {
  const attributes = []
  let position = index
  let selfClosing = false

  while (position < text.length) {
    while (position < text.length && /\s/.test(text[position])) position++
    if (position >= text.length) break

    if (text[position] === '>') { position++; break }
    if (text[position] === '/' && text[position + 1] === '>') { selfClosing = true; position += 2; break }
    if (text[position] === '/') { position++; continue }

    // template code that prints nothing can sit right up against an attribute, as in `{{#if x}}class="foo"{{/if}}`
    const region = regionEnd(text, position)
    if (region !== -1 && isControlRegion(text.slice(position, region))) { position = region; continue }

    const nameStart = position
    while (position < text.length && !/[\s=/>]/.test(text[position])) {
      const end = regionEnd(text, position)
      if (end !== -1) {
        if (position > nameStart && endsBefore(text, position, end)) break
        position = end
      } else {
        // the arguments of a blade directive can hold anything, as in `@class(['a' => $b])`
        const close = text[position] === '(' ? skipParens(text, position) : position
        position = text[close - 1] === ')' && close > position ? close : position + 1
      }
    }
    const nameEnd = position
    if (nameEnd === nameStart) {
      // a stray `=`, along with any quoted value it carries
      position++
      if (text[position] === '"' || text[position] === "'") position = Math.min(findClosingQuote(text, position + 1, text[position]) + 1, text.length)
      continue
    }
    const name = text.slice(nameStart, nameEnd)

    let cursor = position
    while (cursor < text.length && /\s/.test(text[cursor])) cursor++

    if (text[cursor] !== '=') {
      attributes.push({ name, nameStart, nameEnd, value: null, valueStart: null })
      continue
    }

    cursor++
    while (cursor < text.length && /\s/.test(text[cursor])) cursor++

    let valueStart = cursor
    let valueEnd
    if (text[cursor] === '"' || text[cursor] === "'") {
      valueStart = cursor + 1
      valueEnd = findClosingQuote(text, valueStart, text[cursor])
      position = Math.min(valueEnd + 1, text.length)
    } else {
      while (cursor < text.length && !/[\s>]/.test(text[cursor])) {
        const end = regionEnd(text, cursor)
        if (end !== -1 && cursor > valueStart && endsBefore(text, cursor, end)) break
        cursor = end === -1 ? cursor + 1 : end
      }
      valueEnd = cursor
      position = cursor
    }

    attributes.push({ name, nameStart, nameEnd, value: text.slice(valueStart, valueEnd), valueStart })
  }

  return { attributes, end: position, selfClosing }
}

const CLOSING_TAGS = new Map([...RAW_TEXT_ELEMENTS].map(tagName => [tagName, new RegExp(`</${tagName}[\\s/>]`, 'gi')]))

// finds the offset of the tag that closes a raw text element, or the end of the text when it is never closed
function findClosingTag (text, from, tagName) {
  const pattern = CLOSING_TAGS.get(tagName)
  pattern.lastIndex = from
  return pattern.exec(text)?.index ?? text.length
}

module.exports = { scanHtml, scanAttribute }
