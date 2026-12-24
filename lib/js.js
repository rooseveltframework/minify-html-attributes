const acorn = require('acorn')
const { scanSelector, isSafeName } = require('./selector')
const { scanStylesheet, scanValueReferences } = require('./css')
const { scanHtml, scanAttribute } = require('./html')
const { namespaceOf } = require('./names')
const { OPAQUE, visibleParts, describeParts } = require('./kept')

// globals defined by the browser or the runtime, which win over the one an element's id creates
const PROTECTED_GLOBALS = new Set([
  // language built-ins
  'AggregateError', 'Array', 'ArrayBuffer', 'Atomics', 'BigInt', 'BigInt64Array', 'BigUint64Array', 'Boolean', 'DataView', 'Date',
  'Error', 'EvalError', 'FinalizationRegistry', 'Float32Array', 'Float64Array', 'Function', 'Infinity', 'Int16Array', 'Int32Array',
  'Int8Array', 'Intl', 'Iterator', 'JSON', 'Map', 'Math', 'NaN', 'Number', 'Object', 'Promise', 'Proxy', 'RangeError', 'ReferenceError',
  'Reflect', 'RegExp', 'Set', 'SharedArrayBuffer', 'String', 'Symbol', 'SyntaxError', 'TypeError', 'URIError', 'Uint16Array',
  'Uint32Array', 'Uint8Array', 'Uint8ClampedArray', 'WeakMap', 'WeakRef', 'WeakSet', 'arguments', 'decodeURI', 'decodeURIComponent',
  'encodeURI', 'encodeURIComponent', 'escape', 'eval', 'globalThis', 'isFinite', 'isNaN', 'parseFloat', 'parseInt', 'undefined', 'unescape',
  // window properties and functions
  'alert', 'atob', 'blur', 'btoa', 'caches', 'cancelAnimationFrame', 'clearInterval', 'clearTimeout', 'close', 'closed', 'confirm',
  'console', 'createImageBitmap', 'crypto', 'customElements', 'devicePixelRatio', 'document', 'event', 'external', 'fetch', 'find',
  'focus', 'frameElement', 'frames', 'getComputedStyle', 'getSelection', 'history', 'indexedDB', 'innerHeight', 'innerWidth',
  'isSecureContext', 'length', 'localStorage', 'location', 'locationbar', 'matchMedia', 'menubar', 'moveBy', 'moveTo', 'name',
  'navigator', 'onerror', 'onload', 'open', 'opener', 'origin', 'outerHeight', 'outerWidth', 'pageXOffset', 'pageYOffset', 'parent',
  'performance', 'personalbar', 'postMessage', 'print', 'prompt', 'queueMicrotask', 'reportError', 'requestAnimationFrame',
  'requestIdleCallback', 'resizeBy', 'resizeTo', 'screen', 'screenLeft', 'screenTop', 'screenX', 'screenY', 'scroll', 'scrollBy',
  'scrollTo', 'scrollX', 'scrollY', 'scrollbars', 'self', 'sessionStorage', 'setInterval', 'setTimeout', 'speechSynthesis', 'status',
  'statusbar', 'stop', 'structuredClone', 'toolbar', 'top', 'visualViewport', 'window',
  // commonly used web api constructors
  'AbortController', 'AbortSignal', 'Audio', 'Blob', 'BroadcastChannel', 'CSS', 'CSSStyleSheet', 'CustomEvent', 'DOMParser', 'Element',
  'Event', 'EventSource', 'EventTarget', 'File', 'FileReader', 'FormData', 'HTMLElement', 'Headers', 'Image', 'IntersectionObserver',
  'MutationObserver', 'Node', 'Notification', 'Option', 'Request', 'ResizeObserver', 'Response', 'ShadowRoot', 'TextDecoder',
  'TextEncoder', 'URL', 'URLSearchParams', 'WebSocket', 'Worker', 'XMLHttpRequest',
  // module systems and node
  'Buffer', 'define', 'exports', 'global', 'module', 'process', 'require'
])

// words that cannot be a variable name
const RESERVED_WORDS = new Set([
  'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'enum', 'export',
  'extends', 'false', 'finally', 'for', 'function', 'if', 'implements', 'import', 'in', 'instanceof', 'interface', 'let', 'new', 'null',
  'package', 'private', 'protected', 'public', 'return', 'static', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var',
  'void', 'while', 'with', 'yield'
])

// objects whose properties are globals
const GLOBAL_OBJECTS = new Set(['window', 'globalThis', 'self'])

// other windows, which can hold the same page
const OTHER_WINDOWS = new Set(['frames', 'opener', 'parent', 'top'])

const SELECTOR_METHODS = new Set(['querySelector', 'querySelectorAll', 'closest', 'matches', 'webkitMatchesSelector', 'msMatchesSelector'])
const ATTRIBUTE_NAME_METHODS = new Set(['getAttribute', 'setAttribute', 'removeAttribute', 'hasAttribute', 'toggleAttribute', 'getAttributeNode'])

// the attribute that each of these methods takes the value of
const ATTRIBUTE_VALUE_METHODS = new Map([['getElementById', 'id'], ['getElementsByClassName', 'class']])

// how each of these string methods matches part of a string
const SUBSTRING_METHODS = new Map([['startsWith', 'prefix'], ['endsWith', 'suffix'], ['includes', 'contains'], ['indexOf', 'contains'], ['replace', 'contains'], ['replaceAll', 'contains'], ['split', 'contains']])

// the properties whose spelling matters to those methods, along with the namespace of the names in them
const SPELLED_PROPERTIES = new Map([['className', 'class'], ['id', 'id'], ['htmlFor', 'id'], ['hash', 'id']])

// methods whose first argument names an event or an element
const UNRELATED_METHODS = new Set(['addEventListener', 'removeEventListener', 'createElement', 'getElementsByTagName'])

// collections on `document` that find an element by its id as well as its name, such as `document.forms.login`
const DOCUMENT_COLLECTIONS = new Set(['all', 'anchors', 'embeds', 'forms', 'images', 'links', 'scripts'])
const COLLECTION_PROPERTIES = new Set(['item', 'length', 'namedItem'])

// the attribute that each of these properties holds the value of
const REFLECTED_PROPERTIES = new Map([['className', 'class'], ['classList', 'class'], ['id', 'id'], ['htmlFor', 'for'], ['href', 'href']])

const HTML_TAG = new RegExp(`<[A-Za-z${OPAQUE}][\\w${OPAQUE}-]*(\\s[^<>]*)?>`)

// whether a text has a css rule in it with a class, an id, or an attribute in its selector
function holdsRule (text) {
  const parts = text.split('{')
  return parts.slice(1).some((body, index) => {
    const selector = parts[index].slice(parts[index].lastIndexOf('}') + 1)
    return /[.#[][A-Za-z_-]/.test(selector) && body.includes(':') && /[;}]/.test(body)
  })
}

function camelToKebab (name) {
  return name.replace(/([A-Z])/g, '-$1').toLowerCase()
}

// visits every node from the top down, without recursion, since a long chain of `+` nests too deeply for it. `visit` is given a node, its parent, the key it sits under, and a context. it returns the context for the nodes below, or false to skip them.
function walk (root, context, visit) {
  const stack = [{ node: root, parent: null, key: null, context }]
  while (stack.length) {
    const { node, parent, key, context } = stack.pop()
    const inner = visit(node, parent, key, context)
    if (inner === false) continue
    const children = []
    for (const childKey in node) {
      const value = node[childKey]
      if (!value || typeof value !== 'object') continue
      for (const child of Array.isArray(value) ? value : [value]) if (typeof child?.type === 'string') children.push({ node: child, parent: node, key: childKey, context: inner })
    }
    while (children.length) stack.push(children.pop()) // in reverse, since the last one in is visited first
  }
}

function parse (source) {
  const shared = {
    ecmaVersion: 'latest',
    allowHashBang: true,
    allowReturnOutsideFunction: true,
    allowAwaitOutsideFunction: true,
    allowSuperOutsideMethod: true,
    allowImportExportEverywhere: true
  }
  try {
    return acorn.parse(source, { ...shared, sourceType: 'module' })
  } catch (moduleError) {
    try {
      return acorn.parse(source, { ...shared, sourceType: 'script' })
    } catch {
      throw moduleError
    }
  }
}

// whether a file imports or exports anything
function looksLikeModule (ast) {
  return ast.body.some(node => node.type.startsWith('Import') || node.type.startsWith('Export'))
}

// whether a node is a string with nothing else in it
function isString (node) {
  return node?.type === 'Literal' ? typeof node.value === 'string' : node?.type === 'TemplateLiteral' && !node.expressions.length
}

function isConcatenation (node) {
  return (node.type === 'BinaryExpression' && node.operator === '+') || (node.type === 'AssignmentExpression' && node.operator === '+=')
}

function unwrapChain (node) {
  return node?.type === 'ChainExpression' ? node.expression : node
}

function isProperty (node, name) {
  return node?.type === 'MemberExpression' && (node.computed ? node.property.value : node.property.name) === name
}

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'])

// nodes other than functions that open a scope of their own
const SCOPE_TYPES = new Set(['BlockStatement', 'ForStatement', 'ForInStatement', 'ForOfStatement', 'SwitchStatement', 'CatchClause', 'ClassExpression', 'StaticBlock'])

// lists the identifiers a binding or assignment pattern writes to
function patternNames (node, names = []) {
  switch (node?.type) {
    case 'Identifier': names.push(node.name); break
    case 'ObjectPattern': for (const property of node.properties) patternNames(property.type === 'RestElement' ? property.argument : property.value, names); break
    case 'ArrayPattern': for (const element of node.elements) patternNames(element, names); break
    case 'AssignmentPattern': patternNames(node.left, names); break
    case 'RestElement': patternNames(node.argument, names); break
  }
  return names
}

// the pattern a node writes to outside of a declaration, if any
function writeTarget (node) {
  if (node.type === 'AssignmentExpression') return node.left
  if (node.type === 'UpdateExpression') return node.argument
  if ((node.type === 'ForInStatement' || node.type === 'ForOfStatement') && node.left.type !== 'VariableDeclaration') return node.left
  return null
}

// whether an identifier is a variable, and not the name of a property, a label, or an export
function isVariable (parent, key) {
  switch (parent?.type) {
    case 'MemberExpression': return key === 'object' || parent.computed
    case 'Property':
    case 'MethodDefinition':
    case 'PropertyDefinition': return key === 'value' || parent.computed
    case 'ImportExpression': return true
    case 'LabeledStatement':
    case 'BreakStatement':
    case 'ContinueStatement':
    case 'MetaProperty': return false // `import.meta` and `new.target`
  }
  return !/^(?:Import|ExportSpecifier|ExportAll)/.test(parent?.type)
}

// recognizes `window.foo` and `window['foo']`, returning the name and the node that spells it
function globalProperty (node, lookup) {
  if (node?.type !== 'MemberExpression' || node.object.type !== 'Identifier' || !GLOBAL_OBJECTS.has(node.object.name) || lookup(node.object.name)) return null
  if (!node.computed && node.property.type === 'Identifier') return { name: node.property.name, node: node.property }
  if (node.computed && node.property.type === 'Literal' && typeof node.property.value === 'string') return { name: node.property.value, node: node.property }
  return null
}

// visits every node along with a function that finds what a name is bound to where the node stands
function walkScoped (ast, scopes, visit) {
  walk(ast, null, (node, parent, key, outer) => {
    const scope = scopes.has(node) ? { names: scopes.get(node), outer } : outer
    visit(node, parent, key, name => {
      let current = scope
      while (current && !current.names.has(name)) current = current.outer
      return current?.names.get(name)
    })
    return scope
  })
}

// collects every name the file binds, returning { scopes, declared, globals, constants }:
//
// - scopes: a map of what is bound directly in each node that opens a scope
//
// - declared: every name bound anywhere in the file
//
// - globals: names every other script on the page can see, which are those a classic script binds outside of any function
//
// - constants: a map from each identifier that always stands for the same string to the node that spells it
function collectBindings (ast, isModule) {
  const scopes = new Map([[ast, new Map()]])
  const declared = new Set()
  const globals = new Set()

  // a binding is { string }, which holds the string it is declared with, or null when it can hold anything else
  function bind (name, scope, string = null) {
    const bindings = scopes.get(scope)
    bindings.set(name, { string: bindings.has(name) ? null : string })
    declared.add(name)
    if (scope === ast && !isModule) globals.add(name)
  }

  // `block` is the innermost scope, where let, const, and class are bound. `func` is the innermost function, where var is.
  walk(ast, { block: ast, func: ast }, (node, parent, key, { block, func }) => {
    if (FUNCTION_TYPES.has(node.type)) {
      if (node.type === 'FunctionDeclaration' && node.id) {
        bind(node.id.name, block)
        if (block !== func) bind(node.id.name, func) // outside of strict mode, a function declared in a block can be seen from the function around it
      }
      scopes.set(node, new Map())
      if (node.type === 'FunctionExpression' && node.id) bind(node.id.name, node)
      for (const parameter of node.params) for (const name of patternNames(parameter)) bind(name, node)
      block = func = node
    } else if (SCOPE_TYPES.has(node.type)) {
      scopes.set(node, new Map())
      block = node
      if (node.type === 'StaticBlock') func = node
    }

    switch (node.type) {
      case 'VariableDeclaration':
        for (const { id, init } of node.declarations) {
          for (const name of patternNames(id)) bind(name, node.kind === 'var' ? func : block, id.type === 'Identifier' && isString(init) ? init : null)
        }
        break
      case 'ClassDeclaration': if (node.id) bind(node.id.name, block); break
      case 'ClassExpression': if (node.id) bind(node.id.name, node); break
      case 'CatchClause': for (const name of patternNames(node.param)) bind(name, node); break
      case 'ImportDefaultSpecifier':
      case 'ImportNamespaceSpecifier':
      case 'ImportSpecifier':
        bind(node.local.name, ast)
        break
    }
    return { block, func }
  })

  const reads = []
  walkScoped(ast, scopes, (node, parent, key, lookup) => {
    const target = writeTarget(node)
    for (const name of patternNames(target)) {
      const binding = lookup(name)
      if (binding) binding.string = null
      else globals.add(name)
    }
    const property = globalProperty(target, lookup)
    if (property) globals.add(property.name) // `window.foo = 1` defines a global just as `var foo` does

    // another file can do anything with what this one exports
    if (node.type === 'ExportNamedDeclaration') {
      const exported = [...node.specifiers.map(specifier => specifier.local.name), ...(node.declaration?.declarations ?? []).flatMap(({ id }) => patternNames(id))]
      for (const name of exported) if (lookup(name)) lookup(name).string = null
    }

    if (node.type === 'Identifier' && isVariable(parent, key) && !(parent.type === 'VariableDeclarator' && key === 'id')) reads.push([node, lookup(node.name)])
  })

  const constants = new Map(reads.filter(([, binding]) => binding?.string).map(([node, { string }]) => [node, string]))
  return { scopes, declared, globals, constants }
}

// what each single character escape in a javascript string stands for. any other escaped character stands for itself.
const STRING_ESCAPES = { n: '\n', r: '\r', t: '\t', b: '\b', v: '\v', f: '\f', 0: '\0' }

// decodes the escapes in the body of a string or template literal, returning { text, start, starts, ends }. starts and ends hold the source offsets of each character, or are null when nothing is escaped and offsets line up from `start`.
function decodeString (source, from, to) {
  const raw = source.slice(from, to)
  if (!raw.includes('\\')) return { text: raw, start: from, starts: null, ends: null }
  let text = ''
  const starts = []
  const ends = []
  const pattern = /\\(?:u\{([0-9a-f]+)\}|u([0-9a-f]{4})|x([0-9a-f]{2})|(\r\n|[^]))|[^\\]/gi
  for (const match of raw.matchAll(pattern)) {
    const code = match[1] ?? match[2] ?? match[3]
    let decoded = match[0]
    if (code !== undefined) decoded = String.fromCodePoint(parseInt(code, 16))
    else if (match[4] !== undefined) decoded = /^[\r\n\u2028\u2029]/.test(match[4]) ? '' : STRING_ESCAPES[match[4]] ?? match[4]
    text += decoded
    for (let index = 0; index < decoded.length; index++) {
      starts.push(from + match.index)
      ends.push(from + match.index + match[0].length)
    }
  }
  return { text, start: from, starts, ends }
}

// past this many combinations, the choices in an expression are tried one at a time
const MAX_COMBINATIONS = 32

// joins the ways each part of an expression can turn out into the ways the whole can. when there are too many, each part is varied on its own while the others stay at their first choice.
function combine (parts) {
  const total = parts.reduce((product, part) => product * part.length, 1)
  if (total <= MAX_COMBINATIONS) return parts.reduce((wholes, part) => wholes.flatMap(whole => part.map(way => [...whole, ...way])), [[]])
  const wholes = [parts.flatMap(part => part[0])]
  parts.forEach((part, varied) => {
    for (const way of part.slice(1)) wholes.push(parts.flatMap((other, index) => index === varied ? way : other[0]))
  })
  return wholes
}

// stitches pieces into one text, along with a function that maps a stretch of it back to the source, giving one range for each piece it touches
function joinPieces (pieces) {
  let text = ''
  const spans = []
  for (const piece of pieces) {
    if (piece.text) spans.push({ ...piece, from: text.length, to: text.length + piece.text.length })
    text += piece.text
  }
  const sourceRanges = (start, end) => spans.filter(span => span.start !== null && start < span.to && end > span.from).map(span => {
    const first = Math.max(start, span.from) - span.from
    const last = Math.min(end, span.to) - span.from
    return span.starts ? { start: span.starts[first], end: span.ends[last - 1] } : { start: span.start + first, end: span.start + last }
  })
  return { text, sourceRanges }
}

function overlaps (one, other) {
  return one.start < other.end && other.start < one.end
}

// scans javascript, reporting what scanSelector does with offsets into `source`, along with { kind: 'globalVariable' } for each variable that may be an element's id.
//
// a string is rewritten where it is certain what it means. any other string is reported as a mention, which keeps the names in it.
function analyzeJs (source, report, options = {}) {
  const ast = parse(source)
  const bindings = collectBindings(ast, options.isModule || looksLikeModule(ast))
  const { constants } = bindings
  const attributeOptions = { valueAttributes: options.valueAttributes, idReferenceAttributes: options.idReferenceAttributes }
  const freeNames = new Set() // names this file reads without declaring them
  const properties = new Set() // every property this file reads by name
  const understood = new Set() // nodes whose meaning has been worked out
  const shorthands = new Set() // the `foo` in each `{ foo }` that reads a variable this file does not declare
  const tokens = new Map() // keyed to drop duplicates
  const spoiled = [] // source ranges that also mean something else, and so cannot be rewritten

  const warn = message => options.warn?.(message)

  function emit (token) {
    if (isSafeName(token.name)) tokens.set(`${token.start}:${token.end}:${token.kind}:${token.name}`, token)
  }

  // reports every token. one that cannot be rewritten has its name kept instead.
  function flush () {
    const sorted = [...tokens.values()].sort((a, b) => a.start - b.start)
    sorted.forEach((token, index) => {
      const next = sorted[index + 1]
      if (next && overlaps(token, next) && (token.name !== next.name || namespaceOf(token) !== namespaceOf(next))) spoiled.push(token, next)
    })
    for (const token of sorted) {
      if (token.kind !== 'globalVariable' && spoiled.some(range => overlaps(token, range))) report({ kind: 'pattern', namespace: namespaceOf(token), match: 'exact', name: token.name })
      else report(token)
    }
  }

  // the values an expression can take when it chooses between several, such as `open ? 'active' : ''` or `open && 'active'`
  function choices (node) {
    understood.add(node)
    if (node.type === 'ConditionalExpression') return [...choices(node.consequent), ...choices(node.alternate)]
    if (node.type === 'LogicalExpression') return node.operator === '&&' ? choices(node.right) : [...choices(node.left), ...choices(node.right)]
    return [node]
  }

  function operands (node) {
    const right = []
    while (isConcatenation(node)) {
      understood.add(node)
      right.push(operands(node.right))
      node = node.left
    }
    understood.add(node)
    return [node, ...right.reverse().flat()]
  }

  // lists the ways an expression can turn out, each as a list of pieces of text that know where in the source they came from. anything unknown is OPAQUE.
  function resolveVariants (node) {
    const options = choices(node)
    if (options.length > 1 || options[0] !== node) return options.flatMap(resolveVariants)
    if (isString(node)) return [[decodeString(source, node.start + 1, node.end - 1)]]
    if (constants.has(node)) {
      const string = constants.get(node)
      understood.add(string)
      return [[{ ...decodeString(source, string.start + 1, string.end - 1), constant: string }]]
    }
    if (node.type === 'TemplateLiteral') {
      return combine(node.quasis.flatMap((quasi, index) => {
        const expression = node.expressions[index]
        return [[[decodeString(source, quasi.start, quasi.end)]], ...expression ? [resolveVariants(expression)] : []]
      }))
    }
    if (isConcatenation(node)) return combine(operands(node).map(resolveVariants))
    return [[{ text: OPAQUE, start: null }]]
  }

  // runs `scan` over each text an expression can turn out to be, and maps what it reports back onto the source
  function withResolved (node, scan) {
    if (!node) return
    for (const pieces of resolveVariants(node)) {
      const { text, sourceRanges } = joinPieces(pieces)
      if (!text.replaceAll(OPAQUE, '')) continue
      const rewritten = []

      scan(text, token => {
        if (token.kind === 'mention') { report(token); return }
        const ranges = sourceRanges(token.start, token.end)
        if (token.kind === 'pattern') {
          report(token)
          spoiled.push(...ranges)
          const shown = text.slice(token.start, token.end)
          if (shown.includes(OPAQUE)) warn(`"${shown.replaceAll(OPAQUE, '…')}" is built from a value only known at runtime, so names ${describeParts([token])} keep their original spelling`)
        } else if (ranges.length === 1) {
          emit({ ...token, ...ranges[0] })
          rewritten.push(ranges[0])
        } else {
          report({ kind: 'pattern', namespace: namespaceOf(token), match: 'exact', name: token.name })
          spoiled.push(...ranges)
          warn(`"${token.name}" is split across more than one expression, so it keeps its original spelling`)
        }
      })

      // a constant that means something else here cannot be rewritten where it is declared
      for (const { constant } of pieces) if (constant && !rewritten.some(range => overlaps(range, constant))) spoiled.push(constant)
    }
  }

  const handleSelector = node => withResolved(node, (text, forward) => scanSelector(text, forward, attributeOptions))

  // reads an expression as the value of an html attribute
  const handleAttribute = (name, node) => withResolved(node, (text, forward) => {
    scanAttribute({ name, value: text, valueStart: 0 }, forward, { ...attributeOptions, onEventHandler: () => forward({ kind: 'mention', text, isCode: true }) })
  })

  const handleStyleValue = node => withResolved(node, scanValueReferences)

  // `element.id.startsWith('tab')` depends on how names are spelled
  const handleSubstring = (namespace, match, node) => withResolved(node, (text, forward) => {
    for (const [name] of text.matchAll(/[\w-]+/g)) {
      forward({ kind: 'pattern', namespace, match, name, start: 0, end: text.length })
      warn(`"${name}" is looked for in part of ${namespace === 'class' ? 'a class' : 'an id'}, so names ${describeParts([{ match, name }])} keep their original spelling`)
    }
  })

  const handleAttributeName = node => withResolved(node, (text, forward) => {
    const name = text.trim().toLowerCase()
    const start = text.length - text.trimStart().length
    if (!name.startsWith('data-') && !name.startsWith(OPAQUE)) return
    if (!name.includes(OPAQUE)) forward({ kind: 'data', name: name.slice(5), start: start + 5, end: start + name.length })
    else for (const part of visibleParts(name.split(OPAQUE))) forward({ kind: 'pattern', ...part, start: 0, end: text.length })
  })

  // text to show on the page, or the contents of a <style>
  const handleShownText = node => withResolved(node, (text, forward) => {
    if (holdsRule(text)) scanStylesheet(text, forward, attributeOptions)
  })

  const ignore = node => withResolved(node, () => {})

  const handleDatasetKey = node => withResolved(node, (text, forward) => {
    const pieces = text.split(OPAQUE).map(camelToKebab)
    if (pieces.length === 1) forward({ kind: 'data', name: pieces[0], start: 0, end: text.length })
    else for (const part of visibleParts(pieces)) forward({ kind: 'pattern', namespace: 'data', ...part, start: 0, end: text.length })
  })

  // reads a string whose purpose is unknown, following any markup or css in it
  function scanText (text, forward) {
    const shift = offset => token => forward({ ...token, start: token.start + offset, end: token.end + offset })
    if (HTML_TAG.test(text)) {
      const htmlOptions = {
        ...attributeOptions,
        onStyle: (css, offset) => scanStylesheet(css, shift(offset), attributeOptions),
        onScript: js => forward({ kind: 'mention', text: js, isCode: true }),
        onHtml: (html, offset) => scanHtml(html, shift(offset), htmlOptions),
        onEventHandler: ({ value }) => forward({ kind: 'mention', text: value, isCode: true }),
        onFormProperty: options.onFormProperty
      }
      scanHtml(text + OPAQUE, forward, htmlOptions) // whatever is cut off at the end may be continued by another string
    } else if (holdsRule(text)) scanStylesheet(text, forward, attributeOptions)
    else forward({ kind: 'mention', text })
  }

  // `const { fooBar } = element.dataset`, where each key is the name of a data attribute
  function handleDatasetPattern (pattern) {
    if (pattern?.type === 'AssignmentPattern') pattern = pattern.left
    if (pattern?.type !== 'ObjectPattern') return keepAllData()
    for (const property of pattern.properties) {
      const { key } = property
      if (property.type === 'RestElement') keepAllData()
      else if (property.computed || key.type === 'Literal') handleDatasetKey(key)
      else emit({ kind: 'data', name: camelToKebab(key.name), start: key.start, end: key.end, rewrite: property.shorthand ? minified => `${minified}: ${key.name}` : undefined })
    }
  }

  // a dataset that is passed around as a whole can have any name read from it
  function keepAllData () {
    report({ kind: 'pattern', namespace: 'data', match: 'prefix', name: '' })
    warn('"dataset" is used as a whole, so every data-* attribute keeps its original name')
  }

  function handleCall (node) {
    const { callee, arguments: args } = node
    if (callee.name === 'require') { ignore(args[0]); return }
    if (callee.type !== 'MemberExpression') return
    const method = callee.computed ? null : callee.property.name

    if (isProperty(unwrapChain(callee.object), 'classList')) {
      const names = method === 'toggle' || method === 'contains' ? args.slice(0, 1) : args
      for (const argument of names) handleAttribute('class', argument)
    } else if (SELECTOR_METHODS.has(method)) handleSelector(args[0])
    else if (ATTRIBUTE_VALUE_METHODS.has(method)) handleAttribute(ATTRIBUTE_VALUE_METHODS.get(method), args[0])
    else if (ATTRIBUTE_NAME_METHODS.has(method)) {
      handleAttributeName(args[0])
      if (method === 'setAttribute' && isString(args[0])) handleAttribute(source.slice(args[0].start + 1, args[0].end - 1).trim().toLowerCase(), args[1])
    } else if (SUBSTRING_METHODS.has(method)) {
      const read = unwrapChain(callee.object)
      const namespace = read.type === 'MemberExpression' && !read.computed && SPELLED_PROPERTIES.get(read.property.name)
      if (namespace) handleSubstring(namespace, SUBSTRING_METHODS.get(method), args[0])
    } else if (method === 'setProperty') {
      ignore(args[0])
      handleStyleValue(args[1])
    } else if (method === 'createTextNode') handleShownText(args[0])
    else if (UNRELATED_METHODS.has(method)) ignore(args[0])
  }

  function handleAssignment (node) {
    const { left, right } = node
    if (isProperty(unwrapChain(right), 'dataset') && left.type === 'ObjectPattern') {
      understood.add(unwrapChain(right))
      handleDatasetPattern(left)
    }
    if (left.type !== 'MemberExpression') return
    const value = node.operator === '+=' ? node : right
    if (isProperty(unwrapChain(left.object), 'style')) handleStyleValue(value)
    else if (isProperty(left, 'textContent') || isProperty(left, 'innerText')) handleShownText(value)
    if (left.computed) return
    const isClassListValue = left.property.name === 'value' && isProperty(left.object, 'classList')
    const attribute = isClassListValue ? 'class' : REFLECTED_PROPERTIES.get(left.property.name)
    if (attribute) handleAttribute(attribute, value)
  }

  function handleMember (node, lookup) {
    const object = unwrapChain(node.object)
    if (!node.computed) properties.add(node.property.name)

    if (isProperty(object, 'dataset')) {
      understood.add(object)
      if (node.computed) handleDatasetKey(node.property)
      else emit({ kind: 'data', name: camelToKebab(node.property.name), start: node.property.start, end: node.property.end })
      return
    }

    // `window.panel` reaches the same element as `panel` does
    const property = globalProperty(node, lookup)
    if (property) {
      understood.add(property.node)
      const inset = property.node.type === 'Literal' ? 1 : 0
      handleGlobalName(property.name, { start: property.node.start + inset, end: property.node.end - inset })
      return
    }

    if (OTHER_WINDOWS.has(object.name) && !lookup(object.name)) keepKey(node)

    if (object.object?.name === 'document' && !object.computed && DOCUMENT_COLLECTIONS.has(object.property.name)) {
      if (node.computed) handleAttribute('id', node.property)
      else if (!COLLECTION_PROPERTIES.has(node.property.name)) emit({ kind: 'id', name: node.property.name, start: node.property.start, end: node.property.end })
    }
  }

  // keeps the name of a property that could be an element's id
  function keepKey ({ computed, key, property = key }) {
    if (!computed && property?.type === 'Identifier') report({ kind: 'mention', text: property.name })
  }

  // a variable that is not declared may be the implicit global the browser creates for `id="whatever"`
  function handleGlobalName (name, token) {
    freeNames.add(name)
    if (options.disableIdReplacements || options.disableGlobalVariableReplacements) return
    if (PROTECTED_GLOBALS.has(name) || bindings.globals.has(name)) return
    emit({ kind: 'globalVariable', name, fileBindings: bindings.declared, ...token })
  }

  walkScoped(ast, bindings.scopes, (node, parent, key, lookup) => {
    switch (node.type) {
      case 'CallExpression':
      case 'NewExpression': handleCall(node); break
      case 'AssignmentExpression': handleAssignment(node); break
      case 'MemberExpression': handleMember(node, lookup); break
      case 'ObjectExpression':
        for (const property of node.properties) {
          if (property.computed || property.key?.type !== 'Identifier') continue
          if (property.shorthand && !lookup(property.key.name)) shorthands.add(property.value)
          else report({ kind: 'mention', text: property.key.name }) // as in `classNames({ active: isActive })`
        }
        break
      case 'Identifier':
        if (!isVariable(parent, key) || lookup(node.name)) break
        // `{ foo }` is short for `{ foo: foo }`, and only the variable is renamed
        handleGlobalName(node.name, { start: node.start, end: node.end, rewrite: shorthands.has(node) ? minified => `${node.name}: ${minified}` : undefined })
        break
      case 'VariableDeclarator':
        if (node.id.type !== 'ObjectPattern') break
        if (isProperty(unwrapChain(node.init), 'dataset')) {
          understood.add(unwrapChain(node.init))
          handleDatasetPattern(node.id)
        } else if (GLOBAL_OBJECTS.has(node.init?.name) && !lookup(node.init.name)) node.id.properties.forEach(keepKey) // `const { foo } = window`
        break
      case 'Property':
        if (parent.type !== 'ObjectPattern' || node.computed) break
        properties.add(node.key.name)
        if (node.key.name === 'dataset') handleDatasetPattern(node.value) // `({ dataset: { fooBar } }) => …`
        break
      // `'fooBar' in element.dataset`
      case 'BinaryExpression':
        if (node.operator !== 'in' || !isProperty(unwrapChain(node.right), 'dataset')) break
        understood.add(unwrapChain(node.right))
        handleDatasetKey(node.left)
        break
    }
  })

  // reads everything the handlers above did not claim
  const constantStrings = new Set(constants.values())
  walk(ast, null, (node, parent, key) => {
    if ((key === 'source' && isString(node)) || node.directive) return false // a module path, or `'use strict'`
    if (understood.has(node) || constantStrings.has(node)) return
    if (isString(node) || node.type === 'TemplateLiteral' || isConcatenation(node)) withResolved(node, scanText)
    else if (node.regex) report({ kind: 'mention', text: node.regex.pattern, isCode: true })
    else if (isProperty(node, 'dataset')) keepAllData()
  })

  // a constant that is used in a way that was not followed can only be rewritten if it holds markup or css
  for (const [node, string] of constants) {
    if (understood.has(node)) continue
    withResolved(string, (text, forward) => scanText(text, token => {
      if (token.kind === 'mention' && token.text === text) spoiled.push(string)
      forward(token)
    }))
  }

  flush()

  // lets the caller see the names that matter to every script on a page
  options.onScriptNames?.({ globals: bindings.globals, free: freeNames, properties })
}

module.exports = { analyzeJs, PROTECTED_GLOBALS, RESERVED_WORDS }
