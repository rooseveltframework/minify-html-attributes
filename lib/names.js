const NAME_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'

// for names that ignore case, such as those of attributes
const LOWERCASE_NAME_CHARS = 'abcdefghijklmnopqrstuvwxyz'

// the namespace a token found by one of the scanners belongs to
function namespaceOf ({ kind, attribute }) {
  if (kind === 'attrValue') return `attr:${attribute}`
  return kind === 'idReference' || kind === 'globalVariable' ? 'id' : kind
}

// produces a, b, ... Z, aa, ab, ... in order, skipping anything reserved
function * generateMinifiedNames (reserved, alphabet = NAME_CHARS) {
  for (let length = 1; ; length++) {
    const max = Math.pow(alphabet.length, length)
    for (let index = 0; index < max; index++) {
      let name = ''
      let remainder = index
      for (let position = 0; position < length; position++) {
        name = alphabet[remainder % alphabet.length] + name
        remainder = Math.floor(remainder / alphabet.length)
      }
      if (!reserved.has(name)) yield name
    }
  }
}

// how many forbidden replacements in a row to skip before giving up
const MAX_ATTEMPTS = 100000

// tracks every name seen in a namespace, then hands out replacements. the most used names get the shortest ones, and ties go to whichever name was seen first.
class NameRegistry {
  constructor ({ exemptNames = [], disabledNamespaces = [] } = {}) {
    this.exemptNames = new Set(exemptNames)
    this.disabledNamespaces = new Set(disabledNamespaces)
    this.namespaces = new Map() // namespace -> Map(name -> { count, order })
    this.assignments = new Map() // namespace -> Map(name -> minified)
    this.excluded = new Map() // namespace -> Set(name) of observed names that keep their spelling
    this.reserved = new Map() // namespace -> Set(name) of spellings a replacement must never take
    this.forbidden = new Map() // namespace -> function that says whether a replacement is not allowed
    this.assigned = false
    this.seenCount = 0
  }

  // counts one use of a name. with `onlyIfKnown`, the use only counts if something else has already brought the name into existence.
  observe (namespace, name, { onlyIfKnown = false } = {}) {
    if (this.assigned) throw new Error('cannot observe names after assignment')
    if (!this.isRenameable(namespace, name)) return
    if (onlyIfKnown && !this.namespaces.get(namespace)?.has(name)) return
    let names = this.namespaces.get(namespace)
    if (!names) {
      names = new Map()
      this.namespaces.set(namespace, names)
    }
    const existing = names.get(name)
    if (existing) existing.count++
    else names.set(name, { count: 1, order: this.seenCount++ })
  }

  isRenameable (namespace, name) {
    if (this.disabledNamespaces.has(namespace)) return false
    if (this.exemptNames.has(name)) return false
    return typeof name === 'string' && name.length > 0
  }

  // lists every name observed so far in a namespace
  observed (namespace) {
    return [...(this.namespaces.get(namespace)?.keys() ?? [])]
  }

  // keeps an observed name at its original spelling, which also stops any other name from being renamed to it
  exclude (namespace, name) {
    if (this.assigned) throw new Error('cannot exclude names after assignment')
    if (!this.excluded.has(namespace)) this.excluded.set(namespace, new Set())
    this.excluded.get(namespace).add(name)
  }

  // stops a replacement from ever taking one of these spellings
  reserve (namespace, names) {
    if (this.assigned) throw new Error('cannot reserve names after assignment')
    if (!this.reserved.has(namespace)) this.reserved.set(namespace, new Set())
    for (const name of names) this.reserved.get(namespace).add(name)
  }

  // stops a replacement from ever being a name the test returns true for
  forbid (namespace, test) {
    if (this.assigned) throw new Error('cannot forbid names after assignment')
    this.forbidden.set(namespace, test)
  }

  // allocates a replacement for each observed name, after which no more can be observed. with `ignoreCase`, no two replacements differ only by case.
  assign ({ ignoreCase = false } = {}) {
    if (this.assigned) return
    for (const [namespace, names] of this.namespaces) {
      const excluded = this.excluded.get(namespace) ?? new Set()
      const reserved = new Set([...this.exemptNames, ...excluded, ...(this.reserved.get(namespace) ?? [])])
      const generator = generateMinifiedNames(reserved, ignoreCase || namespace === 'data' ? LOWERCASE_NAME_CHARS : NAME_CHARS)
      const sorted = [...names.entries()].filter(([name]) => !excluded.has(name)).sort((a, b) => b[1].count - a[1].count || a[1].order - b[1].order)
      const assignments = new Map()
      const isForbidden = this.forbidden.get(namespace) ?? (() => false)
      for (const [name] of sorted) {
        let replacement = generator.next().value
        let attempts = 0
        while (isForbidden(replacement) && attempts++ < MAX_ATTEMPTS) replacement = generator.next().value
        if (attempts > MAX_ATTEMPTS) break // nearly everything is forbidden, so the remaining names keep their spelling
        assignments.set(name, replacement)
      }
      this.assignments.set(namespace, assignments)
    }
    this.assigned = true
  }

  // returns the replacement for a name, or null when it is not being renamed
  get (namespace, name) {
    if (!this.assigned) throw new Error('cannot read names before assignment')
    return this.assignments.get(namespace)?.get(name) ?? null
  }

  // returns every replacement as a plain object, for debugging and tests
  toJSON () {
    const result = {}
    for (const [namespace, assignments] of this.assignments) result[namespace] = Object.fromEntries(assignments)
    return result
  }
}

module.exports = { NameRegistry, namespaceOf, generateMinifiedNames, NAME_CHARS }
