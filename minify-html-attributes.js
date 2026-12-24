const fs = require('node:fs')
const path = require('node:path')
const { listFiles, readTextFile, hasExtension } = require('./lib/files')
const { NameRegistry, namespaceOf } = require('./lib/names')
const { KeptNames } = require('./lib/kept')
const { applyEdits } = require('./lib/edits')
const { scanHtml } = require('./lib/html')
const { scanStylesheet } = require('./lib/css')
const { analyzeJs, PROTECTED_GLOBALS, RESERVED_WORDS } = require('./lib/js')

const DEFAULT_CSS_EXTENSIONS = ['.css', '.less', '.scss']
const DEFAULT_JS_EXTENSIONS = ['.js', '.mjs', '.cjs']
const DEFAULT_MAX_FILE_SIZE = 16 * 1024 * 1024

// dialects where `//` starts a comment
const LINE_COMMENT_EXTENSIONS = new Set(['.less', '.scss'])

// dialects that can be written without braces, which cannot be followed
const INDENTED_EXTENSIONS = new Set(['.sass', '.styl'])

// scripts whose top level variables are not globals
const MODULE_EXTENSIONS = new Set(['.mjs', '.cjs'])

// tokens that point at a name defined elsewhere. an undeclared variable is only an element's id if some element has that id.
const REFERENCE_ONLY_KINDS = new Set(['idReference', 'globalVariable'])

// `{name}` or `{name|filter}`, which could be a template variable when it is in a page
const TEMPLATE_VARIABLE = /(?<!\$|\\[pP])\{\s*[A-Za-z_][\w.]*(?:\|\w+)*\s*\}/g

const HTML_ENTITY = /&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/i

const extensionOf = filePath => path.extname(filePath).toLowerCase()

// a list option can also be given as a single string
const listOf = option => typeof option === 'string' ? [option] : [...option ?? []]

// moves every token a nested scan reports to where it is in the outer file
const shift = (collect, offset) => token => collect({ ...token, start: token.start + offset, end: token.end + offset })

// minifies class names, ids, and data-* attribute names in the same way across a set of html, css, and js files. takes the params documented in CONFIGURATION.md and returns a map of file path to { type, contents } for each file it changed.
//
// every file is analyzed before any name is given a replacement. the replacements are then spliced into the original text, so formatting, comments, and template code survive.
function minifyHtmlAttributes (params = {}) {
  const warnings = new Set()
  const warn = message => {
    if (warnings.has(message)) return
    warnings.add(message)
    params.onWarning?.(message)
  }

  const attributesOf = option => new Set(listOf(option).map(attribute => attribute.toLowerCase()))
  const extensionsOf = option => listOf(option).map(extension => `.${extension.toLowerCase().replace(/^\./, '')}`)
  const cssExtensions = extensionsOf(params.cssExtensions ?? DEFAULT_CSS_EXTENSIONS)
  const jsExtensions = extensionsOf(params.jsExtensions ?? DEFAULT_JS_EXTENSIONS)
  const htmlExtensions = params.htmlExtensions && extensionsOf(params.htmlExtensions)
  const maxBytes = params.maxFileSize ?? DEFAULT_MAX_FILE_SIZE

  const disabledNamespaces = []
  if (params.disableClassReplacements) disabledNamespaces.push('class')
  if (params.disableIdReplacements) disabledNamespaces.push('id')
  if (params.disableDataReplacements) disabledNamespaces.push('data')

  const exemptNames = listOf(params.exemptNames).map(name => name.replace(/^[.#]/, ''))
  const registry = new NameRegistry({ exemptNames, disabledNamespaces })
  const kept = new KeptNames(exemptNames)

  // every script on a page shares one set of globals, and any two scripts could share a page
  const scriptGlobals = new Set()
  const scriptFreeNames = new Set()
  const scriptProperties = new Set()
  const formProperties = new Set() // ids that scripts can read as a property of a form

  const scanOptions = {
    valueAttributes: attributesOf(params.renameAttributeValues),
    idReferenceAttributes: attributesOf(params.idReferenceAttributes),
    disableIdReplacements: !!params.disableIdReplacements,
    disableGlobalVariableReplacements: !!params.disableGlobalVariableReplacements,
    onFormProperty: name => formProperties.add(name),
    onScriptNames ({ globals, free, properties }) {
      for (const name of globals) scriptGlobals.add(name)
      for (const name of free) scriptFreeNames.add(name)
      for (const name of properties) scriptProperties.add(name)
    }
  }

  const unrenamedClasses = new Map() // class values built by template code -> Set(file path)

  // analyzers

  // prefixes warnings with where they come from, and drops ones from an exempt file
  const warnFrom = (label, isExempt) => message => { if (!isExempt) warn(`${label}: ${message}`) }

  // each reports what it finds in a file to `collect`
  const analyze = {
    css (source, collect, filePath, isExempt) {
      const extension = extensionOf(filePath)
      if (INDENTED_EXTENSIONS.has(extension) && !source.replace(/[#@]\{/g, '').includes('{')) {
        collect({ kind: 'mention', text: source, isCode: true })
        warn(`${filePath} uses indented syntax, which cannot be followed, so every name in it keeps its original spelling`)
      } else scanStylesheet(source, collect, { ...scanOptions, lineComments: LINE_COMMENT_EXTENSIONS.has(extension), warn: warnFrom(filePath, isExempt) })
    },

    js (source, collect, filePath, isExempt) {
      analyzeScript(source, collect, filePath, MODULE_EXTENSIONS.has(extensionOf(filePath)), isExempt)
    },

    html (source, collect, filePath) {
      scanHtml(source, collect, {
        ...scanOptions,
        onUnrenamedClass (text) {
          if (!unrenamedClasses.has(text)) unrenamedClasses.set(text, new Set())
          unrenamedClasses.get(text).add(filePath)
        },
        onStyle: (css, offset) => scanStylesheet(css, shift(collect, offset), { ...scanOptions, warn: warnFrom(filePath) }),
        onScript: (js, offset, isModule) => analyzePageScript(js, shift(collect, offset), `${filePath} (inline script)`, isModule),
        onHtml: (html, offset) => analyze.html(html, shift(collect, offset), filePath),
        onEventHandler ({ name, value, valueStart }) {
          const label = `${filePath} (${name} handler)`
          if (HTML_ENTITY.test(value)) {
            collect({ kind: 'mention', text: value, isCode: true })
            warn(`${label} contains html entities, so every name in it keeps its original spelling`)
          } else analyzePageScript(value, shift(collect, valueStart), label, true) // variables declared in a handler belong to it
        }
      })
    }
  }

  function analyzeScript (source, collect, label, isModule, isExempt) {
    try {
      analyzeJs(source, token => collect({ ...token, isReference: true }), { ...scanOptions, isModule, warn: warnFrom(label, isExempt) })
    } catch (error) {
      collect({ kind: 'mention', text: source, isCode: true })
      warn(`${label} could not be parsed, so every name in it keeps its original spelling: ${error.message}`)
    }
  }

  function analyzePageScript (source, collect, label, isModule) {
    const script = source.replace(TEMPLATE_VARIABLE, variable => {
      collect({ kind: 'mention', text: variable })
      return `{${' '.repeat(variable.length - 2)}}`
    })
    analyzeScript(script, collect, label, isModule)
  }

  // discovery

  const files = new Map() // path -> { type, source, tokens }

  function addFile (filePath, type) {
    if (files.has(filePath)) return
    const onSkip = reason => {
      if (reason === 'binary' && type === 'html') return // such as an image kept alongside the templates
      const reasons = { 'too large': `larger than maxFileSize (${maxBytes} bytes)`, 'not utf-8': 'not valid UTF-8' }
      warn(`${filePath} was skipped because it is ${reasons[reason] ?? reason}, so any class, id, or data-* name it uses may no longer match`)
    }
    const source = readTextFile(filePath, { maxBytes, onSkip })
    if (source !== null) files.set(filePath, { type, source, tokens: [] })
  }

  // css and js are claimed first, since one directory can hold everything
  for (const filePath of listFiles(params.cssDir)) if (hasExtension(filePath, cssExtensions)) addFile(filePath, 'css')
  for (const filePath of listFiles(params.jsDir)) if (hasExtension(filePath, jsExtensions)) addFile(filePath, 'js')
  for (const filePath of listFiles(params.htmlDir)) {
    if (hasExtension(filePath, cssExtensions) || hasExtension(filePath, jsExtensions)) continue
    if (!htmlExtensions || hasExtension(filePath, htmlExtensions)) addFile(filePath, 'html')
  }

  // analysis pass

  // files that cannot be rewritten keep every name they use
  const keepAll = token => {
    if (token.kind === 'mention' || token.kind === 'pattern') kept.add(token)
    else if (token.kind !== 'globalVariable') kept.addPattern({ namespace: namespaceOf(token), match: 'exact', name: token.name })
  }
  for (const [type, option, extensions] of [['css', params.exemptStylesheets, null], ['js', params.exemptScripts, jsExtensions]]) {
    for (const entry of listOf(option)) {
      const isDirectory = fs.statSync(entry, { throwIfNoEntry: false })?.isDirectory()
      const paths = isDirectory ? listFiles(entry).filter(filePath => !extensions || hasExtension(filePath, extensions)) : [entry]
      for (const filePath of paths) {
        const source = readTextFile(filePath)
        if (source === null) warn(`the exempt ${type === 'css' ? 'stylesheet' : 'script'} ${filePath} could not be read`)
        else analyze[type](source, keepAll, filePath, true)
      }
    }
  }

  for (const [filePath, file] of files) {
    analyze[file.type](file.source, token => {
      if (token.kind === 'mention' || token.kind === 'pattern') kept.add(token)
      else file.tokens.push(token)
    }, filePath)
  }

  const allTokens = [...files.values()].flatMap(file => file.tokens)
  const isReference = token => token.isReference || REFERENCE_ONLY_KINDS.has(token.kind)

  // only markup and stylesheets bring a name into existence. what javascript refers to is renamed to match, and counts toward how short the replacement is.
  for (const token of allTokens) if (!isReference(token)) registry.observe(namespaceOf(token), token.name)
  for (const token of allTokens) if (token.isReference && token.kind !== 'globalVariable') registry.observe(namespaceOf(token), token.name, { onlyIfKnown: true })

  // a variable that some script defines may be that variable or an element, depending on which scripts share its page
  for (const token of allTokens) if (token.kind === 'globalVariable' && scriptGlobals.has(token.name)) registry.exclude('id', token.name)

  for (const name of formProperties) if (scriptProperties.has(name)) registry.exclude('id', name)

  const names = new Map([...registry.namespaces.keys()].map(namespace => [namespace, new Set(registry.observed(namespace))]))
  kept.settle(names)
  for (const [namespace, seen] of names) {
    for (const name of seen) if (kept.has(namespace, name)) registry.exclude(namespace, name)
    registry.forbid(namespace, name => kept.matches(namespace, name))
  }

  // a name that is not being renamed is still in use, such as a class that only javascript adds, so nothing else can be renamed to it
  for (const token of allTokens) if (!names.get(namespaceOf(token))?.has(token.name)) registry.reserve(namespaceOf(token), [token.name])

  // an id that a script reads as a global variable becomes a variable name. `id` itself would hide the property of that name on a form.
  registry.reserve('id', ['id', ...RESERVED_WORDS, ...PROTECTED_GLOBALS, ...scriptGlobals, ...scriptFreeNames])
  for (const token of allTokens) if (token.kind === 'globalVariable' && names.get('id')?.has(token.name)) registry.reserve('id', token.fileBindings)

  // a page without a doctype is in quirks mode, where selectors ignore the case of classes and ids
  registry.assign({ ignoreCase: [...files.values()].some(({ type, source }) => type === 'html' && /<html[\s>]/i.test(source) && !/<!doctype/i.test(source)) })

  if (unrenamedClasses.size && Object.keys(registry.toJSON().class ?? {}).length) {
    const found = [...unrenamedClasses].map(([text, paths]) => `${text} (${[...paths].join(', ')})`).join('; ')
    warn(`class values built by template expressions were left as they are, so a class they produce will not match it if it was renamed in your css or js: ${found}. Add any class they can produce to exemptNames.`)
  }

  // rewrite pass

  const editedFiles = {}

  for (const [filePath, { type, source, tokens }] of files) {
    const edits = []
    for (const token of tokens) {
      const minified = registry.get(namespaceOf(token), token.name)
      if (minified) edits.push({ start: token.start, end: token.end, text: token.rewrite ? token.rewrite(minified) : minified })
    }
    const contents = applyEdits(source, edits)
    if (contents !== source) editedFiles[filePath] = { type, contents }
  }

  const keptNames = Object.fromEntries([...names].map(([namespace, seen]) => [namespace, [...seen].filter(name => !registry.get(namespace, name))]))
  minifyHtmlAttributes.lastRun = { nameMap: registry.toJSON(), keptNames, warnings: [...warnings], fileCount: files.size }

  return editedFiles
}

module.exports = minifyHtmlAttributes
