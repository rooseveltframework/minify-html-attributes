const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { runOnFixture, minifyHtml, minifyCss } = require('../helpers')
const { NameRegistry } = require('../../lib/names')

// runs a page and a script together, returning what became of each
function withPage (html, js, extra = {}, params) {
  const { files, warnings, nameMap } = runOnFixture({ 'html/page.html': html, 'js/script.js': js, ...extra }, params)
  return { html: files['html/page.html'], js: files['js/script.js'], files, warnings, nameMap }
}

describe('replacements never collide with a name still in use', () => {
  test('a class or id only javascript uses', () => {
    const { html, js } = withPage('<p id="card" class="card"></p>', "el.classList.add('a'); el.id = 'a'; document.querySelector('.a')")
    assert.equal(html, '<p id="b" class="b"></p>')
    assert.equal(js, "el.classList.add('a'); el.id = 'a'; document.querySelector('.a')")
  })

  test('a fragment link to an id that is defined somewhere else', () => {
    assert.equal(minifyHtml('<p id="card"></p><a href="#a"></a>'), '<p id="b"></p><a href="#a"></a>')
  })

  test('a mixin', () => {
    assert.equal(minifyCss('.a() { color: red }\n.card { .a(); }', {}, 'less'), '.a() { color: red }\n.b { .a(); }')
  })

  test('a name a substring selector would match by accident', () => {
    assert.equal(minifyCss('[class*="a"] {}\n.other {}'), '[class*="a"] {}\n.b {}')
  })

  test('names keep their spelling when no replacement is allowed at all', () => {
    const registry = new NameRegistry()
    registry.observe('class', 'card')
    registry.forbid('class', () => true)
    registry.assign()
    assert.equal(registry.get('class', 'card'), null)
    assert.throws(() => registry.forbid('class', () => true))
  })
})

describe('which variables are globals', () => {
  test('a top level variable in a module is not', () => {
    for (const extra of [{ 'js/b.mjs': 'const modal = 1' }, { 'js/b.js': 'const modal = 1; export default modal' }, { 'html/b.html': '<script type="module">const modal = 1</script>' }]) {
      const { html, js } = withPage('<p id="modal"></p>', 'modal.hidden = true', extra)
      assert.equal(html, '<p id="a"></p>')
      assert.equal(js, 'a.hidden = true')
    }
  })

  test('when a classic script defines the same name, neither the id nor the variable is renamed', () => {
    const { html, js } = withPage('<p id="modal"></p>', 'modal.hidden = true', { 'js/b.js': 'const modal = 1' })
    assert.equal(html, '<p id="modal"></p>')
    assert.equal(js, 'modal.hidden = true')
  })

  test('a local variable only hides an element where it is in scope', () => {
    const cases = {
      'function f () { const foo = 1; return foo }\nfoo.hidden = 1': 'function f () { const foo = 1; return foo }\na.hidden = 1',
      'function f (foo) { return foo }\nfoo.hidden = 1': 'function f (foo) { return foo }\na.hidden = 1',
      '{ let foo = 1; use(foo) }\nfoo.hidden = 1': '{ let foo = 1; use(foo) }\na.hidden = 1',
      'for (const foo of list) use(foo)\nfoo.hidden = 1': 'for (const foo of list) use(foo)\na.hidden = 1',
      'try {} catch (foo) { use(foo) }\nfoo.hidden = 1': 'try {} catch (foo) { use(foo) }\na.hidden = 1',
      'class A { static { var foo = 1; use(foo) } }\nfoo.hidden = 1': 'class A { static { var foo = 1; use(foo) } }\na.hidden = 1',
      '(class foo { x = foo })\nfoo.hidden = 1': '(class foo { x = foo })\na.hidden = 1',
      'function f () { { function foo () {} } foo() }\nfoo.hidden = 1': 'function f () { { function foo () {} } foo() }\na.hidden = 1',
      'function f () { use(foo); var foo }\nfoo.hidden = 1': 'function f () { use(foo); var foo }\na.hidden = 1'
    }
    for (const [source, expected] of Object.entries(cases)) assert.equal(withPage('<p id="foo"></p>', source).js, expected)
  })

  test('a function in a block at the top level of a script is a global', () => {
    assert.equal(withPage('<p id="foo"></p>', 'if (x) { function foo () {} }\nfoo()').js, 'if (x) { function foo () {} }\nfoo()')
  })

  test('an element reached through window follows its id', () => {
    assert.equal(withPage('<p id="foo"></p>', "window.foo.hidden = window['foo'].x").js, "window.a.hidden = window['a'].x")
    assert.equal(withPage('<p id="foo"></p>', 'function f (window) { return window.foo }').js, 'function f (window) { return window.foo }')
  })
})

describe('string constants', () => {
  const page = '<p class="open"></p>'

  test('are rewritten where they are declared when every use refers to the same kind of name', () => {
    const cases = {
      "const name = 'open'\nel.classList.add(name)\nq.querySelector('.' + name)": "const name = 'a'\nel.classList.add(name)\nq.querySelector('.' + name)",
      "const name = 'open'\nel.classList.add(name)\nfunction f (name) { fetch(name) }": "const name = 'a'\nel.classList.add(name)\nfunction f (name) { fetch(name) }",
      "const name = 'open'\nel.innerHTML = '<p class=\"' + name + '\">'": "const name = 'a'\nel.innerHTML = '<p class=\"' + name + '\">'"
    }
    for (const [source, expected] of Object.entries(cases)) assert.equal(withPage(page, source).js, expected)
  })

  test('are rewritten however they are used when they hold markup or css', () => {
    const sources = [
      "const css = '.open { color: red }'\nstyle.append(css)",
      "const html = '<p class=\"open\">'\nel.innerHTML = html\nf(html)",
      "const html = '<p class=\"open\" data-options=\"some text\">'\nf(html)"
    ]
    for (const source of sources) assert.equal(withPage(page, source).js, source.replace('open', 'a'))
  })

  test('are left alone along with the name when any use does something else', () => {
    const uses = ["fetch('/api/' + name)", 'f(name)', 'f({ name })', 'export default name', 'export { name }', "el.id = name + '-x'", 'el.title = name', "name = 'other'"]
    for (const use of uses) {
      const source = `let name = 'open'\nel.classList.add(name)\n${use}`
      const { html, js } = withPage(page, source)
      assert.equal(js, source)
      assert.equal(html, page, use)
    }
  })

  test('are left alone when used as both a class and an id', () => {
    const source = "const name = 'open'\nel.id = name\nel.classList.add(name)"
    const { html, js } = withPage('<i class="x"></i><p class="x open" id="open"></p>', source)
    assert.equal(js, source)
    assert.equal(html, '<i class="a"></i><p class="a open" id="open"></p>')
  })
})

describe('selectors on attributes that point at an id', () => {
  const page = '<p id="foo"></p>'

  test('follow the id', () => {
    for (const selector of ['label[for="NAME"]', 'a[href="#NAME"]', '[aria-controls~=NAME]', '[xlink|href="#NAME"]']) {
      const { files, js } = withPage(page, `document.querySelector('${selector.replace('NAME', 'foo')}')`, { 'css/a.css': `${selector.replace('NAME', 'foo')} {}` })
      assert.equal(files['css/a.css'], `${selector.replace('NAME', 'a')} {}`)
      assert.equal(js, `document.querySelector('${selector.replace('NAME', 'a')}')`)
    }
  })

  test('keep every id they match by part of its name', () => {
    for (const selector of ['[for^="fo"]', '[href^="#fo"]', '[href$="oo"]', '[href$="#foo"]', '[href*="#f"]']) assert.equal(withPage(page, '', { 'css/a.css': `${selector} {}` }).html, page, selector)
    for (const selector of ['[href="foo"]', '[href="/page#foo"]', '[href^="/foo"]', '[title="foo"]']) assert.equal(withPage(page, '', { 'css/a.css': `${selector} {}` }).html, '<p id="a"></p>', selector)
  })
})

test('attr() follows a renamed data attribute', () => {
  const { html, js, files } = withPage(
    '<style>.tip::after { content: "(" attr( data-tip ) ")" }</style><p class="tip" data-tip="x" style="--x: attr(data-tip px, 0)"></p>',
    "sheet.insertRule('.tip::after { content: attr(data-tip); }')",
    { 'css/a.css': '.tip { width: calc(1px + attr(data-tip px)); content: "attr(data-tip)" }' })
  assert.equal(html, '<style>.a::after { content: "(" attr( data-a ) ")" }</style><p class="a" data-a="x" style="--x: attr(data-a px, 0)"></p>')
  assert.equal(js, "sheet.insertRule('.a::after { content: attr(data-a); }')")
  assert.equal(files['css/a.css'], '.a { width: calc(1px + attr(data-a px)); content: "attr(data-tip)" }')
})

test('renameAttributeValues can name a data attribute', () => {
  const { html, js, files } = withPage('<p data-role="big"></p>', "document.querySelector('[data-role=\"big\"]')", { 'css/a.css': '[data-role~=big] {}' }, { renameAttributeValues: ['data-role'] })
  assert.deepEqual([html, js, files['css/a.css']], ['<p data-a="a"></p>', "document.querySelector('[data-a=\"a\"]')", '[data-a~=a] {}'])
})

test('no id is renamed to one that would hide a property of a form', () => {
  const ids = Array.from({ length: 1000 }, (_, index) => `item${index}`)
  const { nameMap } = withPage(ids.map(id => `<p id="${id}"></p>`).join(''), '')
  assert.ok(Object.values(nameMap.id).includes('ic') && !Object.values(nameMap.id).includes('id'))
})

test('names do not differ only by case on a page in quirks mode', () => {
  const list = Array.from({ length: 40 }, (_, index) => `item${index}`).join(' ')
  const hasUppercase = page => Object.values(withPage(page, '').nameMap.class).some(name => /[A-Z]/.test(name))
  assert.ok(!hasUppercase(`<html><body class="${list}"></body></html>`))
  assert.ok(hasUppercase(`<!doctype html><html><body class="${list}"></body></html>`))
})

describe('template code in markup', () => {
  test('is never rewritten, whatever its delimiters', () => {
    const cases = ['{{ theme }}', '{{{ theme }}}', '{% if theme %}', '<%= user.theme %>', '<?= theme ?>', '{ theme }']
    for (const code of cases) {
      const html = `<p class="box ${code}" for="${code}" aria-controls="${code}"></p><i class="theme" id="theme"></i>`
      assert.equal(minifyHtml(html, { exemptNames: ['box'] }).split('<i')[0], html.split('<i')[0])
    }
  })

  test('names it can visibly produce keep their spelling', () => {
    const { html, warnings } = withPage('<p class="btn-{{ size }} {% if a %}on{% endif %} {{ x ? \'yes\' : \'no\' }} {{ y }}-end"></p><p class="btn-lg on yes no the-end other"></p>', '')
    assert.match(html, /<p class="btn-lg on yes no the-end a"><\/p>$/)
    assert.equal(warnings.length, 1)
  })

  test('quotes inside it do not end the attribute', () => {
    assert.equal(minifyHtml('<p class="<%= x ? "one" : "two" %> box" id="foo"></p>'), '<p class="<%= x ? "one" : "two" %> a" id="a"></p>')
  })

  test('stray braces in ordinary text do not swallow the tag', () => {
    assert.equal(minifyHtml('<p title="use {{ to open" class="foo"></p>'), '<p title="use {{ to open" class="a"></p>')
  })

  test('attributes behind a condition are renamed', () => {
    assert.equal(minifyHtml('<p {{#if x}}class="foo"{{/if}} {% if y %}id="bar"{% endif %} {{#if z}}data-open{{/if}}></p>'), '<p {{#if x}}class="a"{{/if}} {% if y %}id="a"{% endif %} {{#if z}}data-a{{/if}}></p>')
    assert.equal(minifyHtml('<p <% if (a > b) { %>class="foo"<% } %>></p>'), '<p <% if (a > b) { %>class="a"<% } %>></p>')
    assert.equal(minifyHtml('<p {{#if x}}class=foo{{/if}}></p>'), '<p {{#if x}}class=a{{/if}}></p>')
  })

  test('an attribute name that is only partly visible is left alone', () => {
    const source = '<p data-{{ x }}="y" data-a{% if x %}b{% endif %}="y" ="class=" title={{ x }}></p>'
    assert.equal(minifyHtml(source), source)
  })

  test('attributes in a one-line if are renamed', () => {
    const source = '<p if-done true=\'class="foo done" id="bar" data-x="1"\' false=\'class="foo {theme}"\'></p>'
    assert.equal(minifyHtml(source), '<p if-done true=\'class="a b" id="a" data-a="1"\' false=\'class="a {theme}"\'></p>')
  })

  test('in a <style> is never rewritten', () => {
    const { html, warnings } = withPage('<style>#item-{id} {} .row-{{ n }}-x {} {{ css }} .foo { color: {color} } .bar {}</style><p class="foo bar row-1-x other-x" id="item-1"></p>', '')
    assert.equal(html, '<style>#item-{id} {} .row-{{ n }}-x {} {{ css }} .a { color: {color} } .b {}</style><p class="a b row-1-x other-x" id="item-1"></p>')
    assert.equal(warnings.length, 2)
  })

  test('text between two values can be any part of a name', () => {
    assert.match(minifyHtml('<p class="{{ a }}foo{{ b }} {{#if a}}bar{{else}}baz{{/if}}"></p><p class="big-foo-lg bar big-bar"></p>'), /<p class="big-foo-lg bar a"><\/p>$/)
  })

  test('a long block of it is still template code', () => {
    const code = `<?php ${'$x = $y->z; '.repeat(500)} ?>`
    assert.equal(minifyHtml(`${code}<p class="foo"></p>`), `${code}<p class="a"></p>`)
  })

  test('the arguments of a directive can hold anything', () => {
    const source = "<p @class(['x' => $a > 1, 'y']) class=\"foo\"></p>"
    assert.equal(minifyHtml(source), source.replace('foo', 'a'))
  })

  test('comparisons outside of a tag are not markup', () => {
    assert.equal(minifyHtml('<% if (a <b) { %><p class="foo"></p><% } %>'), '<% if (a <b) { %><p class="a"></p><% } %>')
  })
})

test('a data attribute without a value is renamed', () => {
  const { html, js, files } = withPage('<p data-open></p>', "el.hasAttribute('data-open')", { 'css/a.css': '[data-open] {}' })
  assert.deepEqual([html, js, files['css/a.css']], ['<p data-a></p>', "el.hasAttribute('data-a')", '[data-a] {}'])
})

describe('escapes', () => {
  test('an escaped class name in css matches its markup', () => {
    const { files } = runOnFixture({
      'html/page.html': '<p class="md:flex w-1.5 1st md"></p>',
      'css/a.css': '.md\\:flex {}\n.w-1\\.5 {}\n.\\31 st {}\n.md {}'
    })
    assert.equal(files['html/page.html'], '<p class="a b c d"></p>')
    assert.equal(files['css/a.css'], '.a {}\n.b {}\n.c {}\n.d {}')
  })

  test('escaped punctuation does not hide the rest of the stylesheet', () => {
    const { files, warnings } = runOnFixture({
      'html/page.html': '<p class="w-[calc(1px)] foo"></p>',
      'css/a.css': ".w-\\[calc\\(1px\\)\\] {}\n.content-\\[\\'x {}\n.foo {}"
    })
    assert.equal(files['html/page.html'], '<p class="w-[calc(1px)] a"></p>')
    assert.equal(files['css/a.css'], ".w-\\[calc\\(1px\\)\\] {}\n.content-\\[\\'x {}\n.a {}")
    assert.deepEqual(warnings, [])
  })

  test('escaped quotes and characters in a javascript string', () => {
    const { js } = withPage('<p class="foo md:x"></p>', 'el.innerHTML = "<p\\n class=\\"foo\\">"; q.querySelector("[class=\\"foo\\"]"); q.querySelector(".md\\\\:x"); el.className = "\\x66oo \\u{66}oo f\\\noo"')
    assert.equal(js, 'el.innerHTML = "<p\\n class=\\"a\\">"; q.querySelector("[class=\\"a\\"]"); q.querySelector(".b"); el.className = "a a a"')
  })
})

describe('comments', () => {
  test('an apostrophe in one inside parentheses does not hide the rest of a stylesheet', () => {
    assert.equal(minifyCss(".foo:is(/* it's */ .bar) {}\n.baz { grid: repeat(2, /* don't */ 1fr) }\n.qux {}"), ".a:is(/* it's */ .b) {}\n.c { grid: repeat(2, /* don't */ 1fr) }\n.d {}")
    assert.equal(minifyCss("$sizes: (\n  // don't\n  'x': 1px\n);\n.foo {}", {}, 'scss'), "$sizes: (\n  // don't\n  'x': 1px\n);\n.a {}")
    assert.equal(minifyCss(".foo { .m(1px; // it's\n 2px); }\n.bar {}", {}, 'less'), ".a { .m(1px; // it's\n 2px); }\n.b {}")
  })

  test('a url is not one, whatever is in it', () => {
    assert.equal(minifyCss('.foo { background: url( //x/{y}?z=/* ) }\n.bar {}', {}, 'scss'), '.a { background: url( //x/{y}?z=/* ) }\n.b {}')
  })

  test('in markup end wherever a browser would end them', () => {
    for (const comment of ['<!-->', '<!--->', '<!-- x --!>', '<!-- x -->']) assert.equal(minifyHtml(`${comment}<p class="foo"></p><!-- y -->`), `${comment}<p class="a"></p><!-- y -->`)
  })
})

describe('names a preprocessor builds', () => {
  const list = ['card', 'card__title', 'btn', 'btn-lg', 'open', 'other']
  const page = `<p class="${list.join(' ')}"></p>`
  const namesLeftIn = html => html.match(/"(.*)"/)[1].split(' ').filter(name => list.includes(name)).sort().join(' ')

  test('keep their spelling, along with the names they are built from', () => {
    const cases = {
      '.card { $self: &; &:hover #{$self}__title { color: red } }': 'card card__title',
      "$card: '.card'; #{$card}__title { color: red }": 'card card__title',
      "$name: 'card'; .#{$name}__title { color: red }": 'card card__title',
      '@each $name in open, card { .#{$name} { color: red } }': 'card open',
      "$map: ('open': red, 'card': blue); @each $name, $x in $map { .#{$name} { color: $x } }": 'card open',
      '@mixin size { &-lg { color: red } } .btn { @include size }': 'btn btn-lg',
      '@include theme(".open") { color: red }': 'open',
      '@use "theme" with ($name: "open");': 'open',
      '#{selector.append(".btn", "-lg")} { color: red }': 'btn btn-lg'
    }
    for (const [source, expected] of Object.entries(cases)) {
      const { html } = withPage(page, '', { 'css/a.scss': source })
      assert.equal(namesLeftIn(html), expected, source)
    }
  })

  test('in less too', () => {
    const cases = {
      '@name: card; .@{name}__title { color: red }': 'card card__title',
      '@list: open, card; each(@list, { .@{value} { color: red } });': 'card open',
      '@kind: ~"lg"; @{kind} { .btn-& { color: red } }': 'btn-lg',
      '.theme(@name: card) { .@{name} { color: red } } .theme();': 'card'
    }
    for (const [source, expected] of Object.entries(cases)) {
      const { html } = withPage(page, '', { 'css/a.less': source })
      assert.equal(namesLeftIn(html), expected, source)
    }
  })

  test('rules passed as an argument are still rules', () => {
    assert.equal(minifyCss('each(@list, { .foo { color: red } });\n.bar {}', {}, 'less'), 'each(@list, { .a { color: red } });\n.b {}')
  })

  test('a color in the parameters or the condition of a mixin is not an id', () => {
    assert.equal(minifyCss('.m(@c: #abc; @d: #def) when (@c = #abc) { color: @c }\n.foo when (@e = #abc) { .m(#abc) }', {}, 'less'), '.m(@c: #abc; @d: #def) when (@c = #abc) { color: @c }\n.a when (@e = #abc) { .m(#abc) }')
  })

  test('nor is one in a property that has others nested in it', () => {
    assert.equal(minifyCss('.foo { border: 1px solid #abc { width: 2px } &:hover { color: red } }', {}, 'scss'), '.a { border: 1px solid #abc { width: 2px } &:hover { color: red } }')
  })

  test('a value looked up in a mixin keeps the names it is looked up by', () => {
    assert.equal(
      minifyCss('#ns { .m() { @x: 1px } }\n.foo { width: #ns.m[@x] }\n#bp { wide: 1px }\n@media (min-width: #bp[wide]) { .bar { color: red } }\n.baz when (#bp[wide] = 1px) { color: red }', {}, 'less'),
      '#ns { .m() { @x: 1px } }\n.a { width: #ns.m[@x] }\n#bp { wide: 1px }\n@media (min-width: #bp[wide]) { .b { color: red } }\n.c when (#bp[wide] = 1px) { color: red }')
  })

  test('a class joined to its parent is a name of its own', () => {
    assert.equal(minifyCss('.foo { .bar& { color: red } }', {}, 'less'), '.a { .b& { color: red } }')
  })

  test('a placeholder in a minified stylesheet is not template code', () => {
    assert.equal(minifyCss('.foo{%x{color:red}.bar{color:red}}.baz{color:red}', {}, 'scss'), '.a{%x{color:red}.b{color:red}}.c{color:red}')
  })
})

test('names that come from a css property are left alone', () => {
  assert.equal(minifyCss('::view-transition-group(.foo) {}\n.foo { view-transition-class: foo }'), '::view-transition-group(.foo) {}\n.a { view-transition-class: foo }')
})

test('an escaped name in a quoted attribute value matches its markup', () => {
  assert.equal(minifyCss('[class~="md\\:flex"] {}\n.md\\:flex {}'), '[class~="a"] {}\n.a {}')
})

describe('preprocessor nesting', () => {
  test('& followed by an interpolation keeps everything it could build', () => {
    const { html } = withPage('<p class="btn btn-sm btn-sm-x other"></p>', '', { 'css/a.scss': '.btn { &-#{$size} { &-x { color: red } } }' })
    assert.equal(html, '<p class="btn btn-sm btn-sm-x a"></p>')
  })

  test('& keeps its meaning inside other at-rules', () => {
    for (const rule of ['@include mq(md)', '@each $x in a, b', '@if $x == 1', '@at-root (without: media)']) {
      assert.equal(withPage('<p class="btn btn-sm"></p>', '', { 'css/a.scss': `.btn { ${rule} { &-sm { color: red } } }` }).html, '<p class="btn btn-sm"></p>')
    }
  })

  test('& in a mixin has no parent to be worked out', () => {
    const { warnings } = withPage('<p class="btn"></p>', '', { 'css/a.scss': '@mixin m { &-sm { color: red } }' })
    assert.ok(warnings.some(warning => warning.includes('cannot be worked out')))
  })

  test('#{&} means the same as &', () => {
    assert.equal(withPage('<p class="btn btn-x"></p>', '', { 'css/a.scss': '.btn { @at-root #{&}-x { color: red } }' }).html, '<p class="btn btn-x"></p>')
  })

  test('@at-root holds a selector', () => {
    assert.equal(minifyCss('.btn { @at-root .foo { color: red } }', {}, 'scss'), '.a { @at-root .b { color: red } }')
  })

  test('less :extend() follows a renamed class', () => {
    assert.equal(minifyCss('.foo { color: red }\n.bar { &:extend(.foo all); }', {}, 'less'), '.a { color: red }\n.b { &:extend(.a all); }')
  })
})

describe('substring selectors in scripts', () => {
  test('ones in an exempt script keep what they match', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mha-references-'))
    fs.writeFileSync(path.join(root, 'vendor.js'), "document.querySelector('[class^=\"tip-\"]')")
    assert.equal(minifyHtml('<p class="tip-x other"></p>', { exemptScripts: [path.join(root, 'vendor.js')] }), '<p class="tip-x a"></p>')
    fs.rmSync(root, { recursive: true, force: true })
  })

  test('|= keeps both the name and everything it prefixes', () => {
    assert.equal(withPage('<p class="lang lang-en"></p>', "document.querySelector('[class|=lang]')").html, '<p class="lang lang-en"></p>')
  })

  test('ones holding a runtime value keep what the visible part matches', () => {
    /* eslint-disable no-template-curly-in-string */
    assert.equal(withPage('<p class="col-6 x"></p>', 'document.querySelector(`[class^="col-${n}"]`)').html, '<p class="col-6 a"></p>')
    assert.equal(withPage('<p class="big-col x"></p>', 'document.querySelector(`[class$="${n}-col"]`)').html, '<p class="big-col a"></p>')
    assert.equal(withPage('<p class="a-col-b x"></p>', 'document.querySelector(`[class*="${n}-col-${m}"]`)').html, '<p class="a-col-b a"></p>')
    /* eslint-enable no-template-curly-in-string */
  })

  test('one holding several names keeps each of them', () => {
    assert.equal(withPage('<p class="foo bar x"></p>', '', { 'css/a.css': '[class*="foo bar"] {}' }).html, '<p class="foo bar a"></p>')
  })
})

/* eslint-disable no-template-curly-in-string */
describe('names chosen by an expression', () => {
  const html = '<p class="item active big"></p>'

  test('are followed through ternaries and logical operators', () => {
    const sources = [
      "el.className = 'item ' + (on ? 'active' : '')",
      "el.innerHTML = `<p class=\"item ${on ? 'active' : wide ? 'big' : ''}\">`",
      "el.classList.add(on && 'active')",
      "el.classList.add(name || 'active')"
    ]
    for (const source of sources) {
      const { js, warnings, nameMap } = withPage(html, source)
      assert.equal(js, source.replace(/\b(?:item|active|big)\b/g, name => nameMap.class[name]))
      assert.deepEqual(warnings, [])
    }
  })

  test('are kept when they are only part of a name in one case', () => {
    const source = "el.className = 'btn' + (big ? '-lg' : '')"
    const { js, html, warnings } = withPage('<p class="btn btn-lg other"></p>', source)
    assert.equal(js, source)
    assert.equal(html, '<p class="btn btn-lg a"></p>')
    assert.equal(warnings.length, 1)
  })

  test('are followed however many choices there are', () => {
    const names = Array.from({ length: 12 }, (_, index) => `name-${index}`)
    const { js, nameMap } = withPage(`<p class="${names.join(' ')}"></p>`, 'el.className = `' + names.map(name => `\${x ? '${name}' : ''}`).join(' ') + '`')
    assert.equal(js, 'el.className = `' + names.map(name => `\${x ? '${nameMap.class[name]}' : ''}`).join(' ') + '`')
  })

  test('are followed through a long concatenation', () => {
    assert.equal(withPage('<p class="item"></p>', "el.innerHTML = '<p class=\"item\">' + a + 'b' + c + 'd' + e + 'f' + g + '</p>'").js, "el.innerHTML = '<p class=\"a\">' + a + 'b' + c + 'd' + e + 'f' + g + '</p>'")
  })
})

describe('other ways javascript refers to a name', () => {
  test('markup built inside an expression', () => {
    assert.equal(
      withPage('<p class="row cell"></p>', 'el.innerHTML = `<ul>${rows.map(row => `<li class="row">${row.map(c => \'<b class="cell"></b>\')}</li>`).join("")}</ul>`').js,
      'el.innerHTML = `<ul>${rows.map(row => `<li class="a">${row.map(c => \'<b class="b"></b>\')}</li>`).join("")}</ul>`')
  })

  test('markup and stylesheets, whatever is done with them', () => {
    const cases = [
      'let html = \'<ul class="row">\'\nfor (const x of y) html += \'<li class="cell">\' + x + \'</li>\'',
      'const row = x => `<li class="row">${x}</li>`',
      'el.append(html`<li class="row">${x}</li>`)',
      'el.setHTMLUnsafe(\'<li class="row">\')',
      'range.createContextualFragment(\'<li class="row">\')',
      "style.append('.row { color: red }')",
      "style.appendChild(document.createTextNode('.row { color: red }'))",
      "style.textContent = '.row { color: red }'"
    ]
    for (const source of cases) assert.equal(withPage('<p class="row cell"></p>', source).js, source.replaceAll('row', 'a').replaceAll('const a', 'const row').replaceAll('cell', 'b'))
  })

  test('markup shown as text is left alone', () => {
    const source = 'code.textContent = \'<p class="row">\''
    assert.equal(withPage('<p class="row"></p>', source).js, source)
  })

  test('a class list assigned or changed in less common ways', () => {
    const cases = {
      "el.classList = 'row cell'": "el.classList = 'a b'",
      "el.classList.value = 'row cell'": "el.classList.value = 'a b'",
      "el.classList[on ? 'add' : 'remove']('row')": "el.classList[on ? 'add' : 'remove']('a')",
      "el.className += ' row'": "el.className += ' a'",
      "el.className += '-row'": "el.className += '-row'"
    }
    for (const [source, expected] of Object.entries(cases)) assert.equal(withPage('<p class="row cell"></p>', source).js, expected)
  })

  test('an id in a style property', () => {
    assert.equal(withPage('<p id="foo"></p>', "el.style.fill = 'url(#foo)'; el.style.setProperty('mask', 'url(\"#foo\")')").js, "el.style.fill = 'url(#a)'; el.style.setProperty('mask', 'url(\"#a\")')")
  })

  test('dataset destructuring and membership', () => {
    const cases = {
      'const { fooBar } = el.dataset': 'const { a: fooBar } = el.dataset',
      'const { fooBar = 1 } = el?.dataset': 'const { a: fooBar = 1 } = el?.dataset',
      "const { fooBar: x, 'fooBar': y } = el.dataset": "const { a: x, 'a': y } = el.dataset",
      '({ fooBar } = el.dataset)': '({ a: fooBar } = el.dataset)',
      'f(({ dataset: { fooBar } }) => fooBar)': 'f(({ dataset: { a: fooBar } }) => fooBar)',
      'f(({ dataset: { fooBar } = {} }) => fooBar)': 'f(({ dataset: { a: fooBar } = {} }) => fooBar)',
      "'fooBar' in el.dataset": "'a' in el.dataset",
      "el.dataset['fooBar']": "el.dataset['a']",
      'const { [key]: x } = el.dataset': 'const { [key]: x } = el.dataset'
    }
    for (const [source, expected] of Object.entries(cases)) assert.equal(withPage('<p data-foo-bar="1"></p>', source).js, expected)
  })

  test('attributes and properties that point at an id', () => {
    const cases = {
      "el.setAttribute('aria-controls', 'foo foo')": "el.setAttribute('aria-controls', 'a a')",
      "el.setAttribute('for', 'foo')": "el.setAttribute('for', 'a')",
      "el.setAttribute('href', '#foo')": "el.setAttribute('href', '#a')",
      "el.setAttribute('href', '/x#foo')": "el.setAttribute('href', '/x#foo')",
      "el.setAttribute('fill', 'url(#foo)')": "el.setAttribute('fill', 'url(#a)')",
      "el.setAttribute('x-target', 'foo')": "el.setAttribute('x-target', 'a')",
      "el.htmlFor = 'foo'": "el.htmlFor = 'a'"
    }
    for (const [source, expected] of Object.entries(cases)) assert.equal(withPage('<p id="foo"></p>', source, {}, { idReferenceAttributes: ['x-target'] }).js, expected)
  })

  test('setAttribute for an attribute whose values are renamed', () => {
    assert.equal(withPage('<p x-role="foo"></p>', "el.setAttribute('x-role', 'foo')", {}, { renameAttributeValues: ['x-role'] }).js, "el.setAttribute('x-role', 'a')")
  })
})
/* eslint-enable no-template-curly-in-string */
