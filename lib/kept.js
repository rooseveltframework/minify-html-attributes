// stands in for text that is only known at runtime. no name can hold it.
const OPAQUE = '\u0000'

const MATCHES = {
  prefix: (name, text) => name.startsWith(text),
  suffix: (name, text) => name.endsWith(text),
  contains: (name, text) => name.includes(text)
}

const DESCRIPTIONS = { exact: 'spelled', prefix: 'starting with', suffix: 'ending with', contains: 'containing' }

// says what can be told about a name from `pieces`, the text around the unknown values in it, as a list of { match, name }
function visibleParts (pieces) {
  if (pieces.length === 1) return [{ match: 'exact', name: pieces[0] }]
  const parts = pieces.map((name, index) => ({ match: index === 0 ? 'prefix' : index === pieces.length - 1 ? 'suffix' : 'contains', name }))
  return parts.filter(({ name }) => /[^-_]/.test(name)) // a lone separator says nothing
}

function describeParts (parts) {
  return parts.map(({ match, name }) => `${DESCRIPTIONS[match]} "${name}"`).join(' or ')
}

// anything in a text that could be a name, with the sigil in front of it if it has one
const WORD = new RegExp(`[.#]?[\\w${OPAQUE}\\u0080-\\uffff-]+`, 'g')

// a word that is unlikely to be anything but a name, such as `nav-item`, `navItem`, or `col2`
const DISTINCTIVE = /[-_]|[a-z][A-Z\d]/

// punctuation that marks a text as code
const CODE = /[=<>{}[\]]/

// a run of text that could be a path or a url
const RUN = /[^\s"'`,()[\]]+/g

// the ways a name can be written out: `data-foo-bar` is also `fooBar` in a dataset
function spellings (namespace, name) {
  return namespace === 'data' ? [name, `data-${name}`, name.replace(/-([a-z])/g, (match, letter) => letter.toUpperCase())] : [name]
}

// the names that keep their spelling because something refers to them in a way that cannot be rewritten
class KeptNames {
  constructor (words = []) {
    this.words = new Set(words) // kept in every namespace
    this.names = new Set() // kept in one namespace, as `namespace name`
    this.patterns = new Map() // keyed to drop duplicates
    this.texts = [] // lists of words that may or may not be names, see settle
  }

  // takes anything a scanner reports, other than names it can rewrite
  add (token) {
    if (token.kind === 'mention') this.addText(token.text, token.isCode)
    else this.addPattern(token)
  }

  // keeps every name that matches, in one namespace or in all of them. `stem` marks a suffix a preprocessor adds to a name it does not show, see settle.
  addPattern ({ namespace, match, name, stem = false }) {
    if (match === 'exact') this.names.add(`${namespace} ${name}`)
    else this.patterns.set([namespace, match, name, stem].join(' '), { namespace, match, name, stem })
  }

  // keeps the names a text mentions, whole or in part. every word counts in code. in anything else, a word has to look like a name or be among others that are.
  addText (text, isCode = false) {
    for (const [token] of text.matchAll(/[^\s"'`,]+/g)) if (/[^\w-]/.test(token)) this.words.add(token.replaceAll('\\', '').replace(/^[.#]/, '')) // names with punctuation in them, such as `md:flex`
    text = text.replace(/\\(\W)/g, '$1').replace(/\\\w/g, ' ') // escapes in a regular expression, such as `\b`
    if (!isCode) text = text.replace(RUN, run => run.includes('/') ? run.slice(run.lastIndexOf('/')).replace(/^[^#]*/, ' ') : run) // only the fragment of a url can be a name
    const words = []
    for (const [word] of text.matchAll(WORD)) {
      const isSelector = word[0] === '.' || word[0] === '#'
      const name = isSelector ? word.slice(1) : word
      if (!/[^\W\d]|[\u0080-\uffff]/.test(name)) continue // a number or a lone separator
      const isPartial = name.includes(OPAQUE) || /^[-_]|[-_]$/.test(name)
      if (!isPartial) words.push(name)
      if (isSelector || DISTINCTIVE.test(name)) this.words.add(name)
      if (!isPartial) continue

      // a separator at either end means the rest of the name comes from somewhere else
      for (const part of visibleParts(name.replace(/^(?=[-_])/, OPAQUE).replace(/[-_]$/, `$&${OPAQUE}`).split(OPAQUE))) {
        if (isSelector || part.name.length > 2 || /[-_]/.test(part.name)) this.addPattern(part) // short ones are mostly units, such as the `px` in `${width}px`
      }
    }
    if (isCode || CODE.test(text)) for (const word of words) this.words.add(word)
    else if (words.length) this.texts.push(words)
  }

  // settles what depends on which names exist, given a map of each namespace to the names seen in it
  settle (names) {
    const known = new Set([...names.values()].flatMap(seen => [...seen]))
    for (const words of this.texts) {
      if (words.filter(word => known.has(word) || DISTINCTIVE.test(word)).length * 2 >= words.length) for (const word of words) this.words.add(word)
    }

    // the names that `&-suffix` in a mixin is added to can only be known from the names it produces
    const suffixes = [...this.patterns.values()].filter(pattern => pattern.stem).map(pattern => pattern.name)
    for (const [namespace, seen] of names) {
      for (const name of seen) for (const suffix of suffixes) if (name.endsWith(suffix)) this.addPattern({ namespace, match: 'exact', name: name.slice(0, -suffix.length) })
    }
  }

  // whether anything other than a word matches a name, which means that no other name can be renamed to it either
  matches (namespace, name) {
    const written = spellings(namespace, name)
    if (written.some(spelling => this.names.has(`${namespace} ${spelling}`))) return true
    for (const pattern of this.patterns.values()) {
      if ((!pattern.namespace || pattern.namespace === namespace) && written.some(spelling => MATCHES[pattern.match](spelling, pattern.name))) return true
    }
    return false
  }

  has (namespace, name) {
    return spellings(namespace, name).some(spelling => this.words.has(spelling)) || this.matches(namespace, name)
  }
}

module.exports = { OPAQUE, visibleParts, describeParts, KeptNames }
