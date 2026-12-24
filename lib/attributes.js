// attributes whose value is one id
const ID_ATTRIBUTES = new Set(['for', 'form', 'list', 'aria-activedescendant', 'popovertarget', 'commandfor', 'interestfor', 'anchor', 'shadowrootreferencetarget'])

// attributes whose value is a whitespace separated list of ids
const ID_LIST_ATTRIBUTES = new Set(['headers', 'itemref', 'aria-actions', 'aria-controls', 'aria-describedby', 'aria-details', 'aria-errormessage', 'aria-flowto', 'aria-labelledby', 'aria-owns'])

// attributes whose value can be a `#fragment`
const LINK_ATTRIBUTES = new Set(['usemap', 'href', 'xlink:href'])

// attributes whose value is css
const CSS_ATTRIBUTES = new Set(['fill', 'stroke', 'clip-path', 'mask', 'filter', 'marker-start', 'marker-mid', 'marker-end', 'style'])

// standard attributes whose value can mention a name in some form of its own
const FREE_FORM_ATTRIBUTES = new Set(['value', 'srcdoc', 'begin', 'end'])

// other standard attributes, along with those of svg that are named after a css property
const PLAIN_ATTRIBUTE = /^(?:[a-z]+|(?:aria|stroke|fill|font|text|stop)-.*)$/

// says what the value of an attribute holds: 'class', 'id', 'attrValue', 'idReference', 'idReferences', 'link', 'css', 'script', 'attributes', 'plain' when it never refers to a name, or 'unknown'
function attributeKind (name, { valueAttributes, idReferenceAttributes } = {}, tagName) {
  if (name === 'class') return 'class'
  if (name === 'id' || (name === 'name' && tagName === 'map')) return 'id' // `usemap` points at the name of a <map>
  if (valueAttributes?.has(name)) return 'attrValue'
  if (idReferenceAttributes?.has(name) || ID_LIST_ATTRIBUTES.has(name) || (name === 'for' && tagName === 'output')) return 'idReferences'
  if (ID_ATTRIBUTES.has(name)) return 'idReference'
  if (LINK_ATTRIBUTES.has(name)) return 'link'
  if (CSS_ATTRIBUTES.has(name)) return 'css'
  if (/^on[a-z]+$/.test(name)) return 'script'
  if (name === 'true' || name === 'false') return 'attributes' // teddy's one-line if: <p if-done true='class="done"'>
  return PLAIN_ATTRIBUTE.test(name) && !FREE_FORM_ATTRIBUTES.has(name) ? 'plain' : 'unknown'
}

module.exports = { attributeKind }
