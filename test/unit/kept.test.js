const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const { runOnFixture } = require('../helpers')
const minifyHtmlAttributes = require('../../minify-html-attributes')

// lists the names of this page that keep their spelling when it is minified along with some other files
const PAGE = '<p class="open panel nav-item" id="menu" data-foo-bar="1"></p>'
function keptNames (files, params) {
  runOnFixture({ 'html/page.html': PAGE, ...files }, params)
  return Object.values(minifyHtmlAttributes.lastRun.keptNames).flat().sort().join(' ')
}

function check (cases, toFiles) {
  for (const [source, expected] of Object.entries(cases)) assert.equal(keptNames(toFiles(source)), expected, source)
}

describe('names that javascript refers to in a way that is not followed', () => {
  const inScript = source => ({ 'js/script.js': source })

  test('comparisons', () => check({
    "if (el.id === 'menu') x()": 'menu',
    "if (el.className != 'open') x()": 'open',
    "switch (el.className) { case 'open': x(); break; case 'panel': y() }": 'open panel',
    "if (el.getAttribute('id') === 'menu') x()": 'menu',
    "if (['menu', 'other'].includes(el.id)) x()": 'menu',
    "if (mutation.attributeName === 'data-foo-bar') x()": 'foo-bar',
    '/(^|\\s)open(\\s|$)/.test(el.className)': 'open',
    "new RegExp('\\\\bopen\\\\b').test(el.className)": 'open',
    '/^nav-(\\w+)$/.exec(el.className)': 'nav-item'
  }, inScript))

  test('functions and libraries', () => check({
    "show('menu')": 'menu',
    "$('.open').addClass('panel').find('#menu')": 'menu open panel',
    "$(el).toggleClass({ open: on, 'nav-item': off })": 'nav-item open',
    "$(el).data('foo-bar')": 'foo-bar',
    "$(el).data('fooBar')": 'foo-bar',
    "window['me' + 'nu'].focus()": 'menu',
    "Object.assign(el, { id: 'menu', className: 'open' })": 'menu open',
    "el.setAttributeNS(null, 'class', 'open')": 'open',
    "observer.observe(el, { attributeFilter: ['data-foo-bar'] })": 'foo-bar',
    "class X extends HTMLElement { static observedAttributes = ['data-foo-bar'] }": 'foo-bar'
  }, inScript))

  test('names kept in variables, lists, and objects', () => check({
    "const selectors = { nav: '.nav-item' }": 'nav-item',
    "el.className = ['open', on && 'panel'].join(' ')": 'open panel',
    "const settings = JSON.parse('{\"target\": \"menu\"}')": 'menu',
    "export const ACTIVE = 'open'": 'open'
  }, inScript))

  test('links and markup', () => check({
    "location.hash = '#menu'": 'menu',
    "location.hash = 'menu'": 'menu',
    "window.open('/page#menu')": 'menu',
    "a.setAttribute('href', '/page#menu')": 'menu',
    "use.setAttribute('href', '#me' + name)": 'menu',
    "el.innerHTML = '<a onclick=\"show(\\'menu\\')\">x</a>'": 'menu',
    "el.innerHTML = '<script>show(\"menu\")</script>'": 'menu',
    "el.setAttribute('onclick', 'show(\"menu\")')": 'menu',
    "html += on ? ' class=\"open\" title=\"x\" lang=\"y\" dir=\"z\"' : ''": 'open'
  }, inScript))

  test('names that are only partly known', () => check({
    "add('nav-' + kind)": 'nav-item',
    // eslint-disable-next-line no-template-curly-in-string
    'add(`${kind}-item`)': 'nav-item',
    "add('nav-')": 'nav-item',
    "el.id.startsWith('me')": 'menu',
    "el.className.includes('pan')": 'panel',
    "el.className.split('-')": 'nav-item',
    "el.getAttribute('data-foo-' + kind)": 'foo-bar',
    "el.getAttribute('data-' + kind)": 'foo-bar',
    "el.dataset['foo' + kind]": 'foo-bar'
  }, inScript))

  test('a dataset used as a whole', () => {
    for (const source of ['f(el.dataset)', 'const all = { ...el.dataset }', 'for (const key in el.dataset) x()', 'const { dataset } = el', 'const { foo, ...rest } = el.dataset', 'f(({ dataset }) => dataset.fooBar)', 'Object.assign(el.dataset, x)']) {
      const { files, warnings } = runOnFixture({ 'html/page.html': PAGE, 'js/script.js': source })
      assert.ok(files['html/page.html'].includes('data-foo-bar'), source)
      assert.ok(warnings.some(warning => warning.includes('"dataset" is used as a whole')), source)
    }
  })

  test('strings that are not names', () => check({
    "alert('Please open the settings panel before you change anything else')": '',
    "fetch('/open/panel.html')": '',
    "el.addEventListener('open', f)": '',
    "document.createElement('menu')": '',
    "el.style.display = 'open'": '',
    "el.textContent = 'open'": '',
    "el.setAttribute('title', 'open')": '',
    "require('panel')": '',
    "import panel from 'panel'": '',
    "'use strict'": ''
  }, inScript))
})

describe('names that markup refers to in a way that is not followed', () => {
  const inPage = source => ({ 'html/other.html': source })

  test('attributes that belong to a framework', () => check({
    '<p :class="{ open: on, panel: off }"></p>': 'open panel',
    '<p x-bind:class="on ? \'open\' : \'\'"></p>': 'open',
    '<p [class.open]="on"></p>': 'open',
    '<p class:open={on}></p>': 'open',
    '<p @class([\'open\' => $on])></p>': 'open',
    '<x-card headerClass="open"></x-card>': 'open',
    '<my-menu trigger="menu"></my-menu><Tabs target="panel" />': 'menu panel'
  }, inPage))

  test('values that hold settings', () => check({
    '<p data-options=\'{"target": "menu", "a": {"class": "open"}}\'></p>': 'menu open',
    '<p data-action="click->nav-item#open"></p>': 'nav-item open',
    '<option value="open"></option>': 'open',
    '<script type="application/json">{"target": "#menu"}</script>': 'menu',
    '<script type="speculationrules">{"where": {"selector_matches": ".open"}}</script>': 'open',
    '<script type="application/ld+json">{"name": "open"}</script>': ''
  }, inPage))

  test('links to another page', () => check({
    '<a href="/page#menu"></a>': 'menu',
    '<a href="{base}/page#menu"></a>': 'menu',
    '<a href="#men%75"></a>': 'menu',
    '<a href="/page#menu%"></a>': 'menu',
    '<use href="/icons.svg#menu"></use>': 'menu',
    '<a href="javascript:show(\'menu\')"></a>': 'menu',
    '<rect fill="url(/icons.svg#menu)"/>': 'menu',
    '<p style="mask: url(&quot;/icons.svg#menu&quot;)"></p>': 'menu',
    '<a href="/menu/open.html"></a>': '',
    '<p style="background: url(/menu/open.png)"></p>': ''
  }, inPage))

  test('strings in template code', () => check({
    '<?php echo \'<p class="open">\'; ?>': 'open',
    '<% print(\'<p class="open">\') %>': 'open',
    '{{> button class="open"}}': 'open',
    '<%= link_to "Home", home, class: "open" %>': 'open',
    '<p class="x {on ? \'open\' : \'\'}"></p>': 'open',
    '<p title="{open}">{menu}</p>': ''
  }, inPage))

  test('template variables that could be read as javascript', () => check({
    '<button onclick="{menu}"></button>': 'menu',
    '<script>const data = {menu}</script>': 'menu',
    '<script>const data = {menu|s}</script>': 'menu'
  }, inPage))

  test('text that only mentions a name in passing', () => check({
    '<p title="open"></p>': '',
    '<p alt="panel"></p>': '',
    '<p data-confirm="Are you sure you want to open this panel right now?"></p>': ''
  }, inPage))
})

test('an id that is read as a property of a form', () => {
  const read = (control, js) => keptNames({ 'html/form.html': `<form>${control}</form>`, 'js/script.js': js })
  for (const js of ["form.email.value = ''", 'f(form.elements.email)', 'const { email } = form.elements', 'form?.elements?.email']) {
    assert.equal(read('<input id="email">', js), 'email', js)
    assert.equal(read('<select id="email" name="other"></select>', js), 'email', js)
    assert.equal(read('<input id="email" name="email">', js), '', 'its name still works')
    assert.equal(read('<p id="email"></p>', js), '', 'it is not in the form')
  }
  assert.equal(keptNames({ 'css/a.css': '#email {}', 'js/script.js': "el.innerHTML = '<input id=\"email\">'; form.email" }), 'email', 'it is in markup that a script adds')
})

test('an id that css refers to in another file', () => {
  check({
    'p { mask: url(icons.svg#menu) }': 'menu',
    'p { mask: url("/icons.svg#menu") no-repeat }': 'menu',
    'p { mask: url("#{$path}/icons.svg#menu") }': 'menu',
    'p { background: url("/#{$panel}/#{$open}") }': '',
    'p { background: url("data:image/svg+xml,%3Csvg/%3E#menu") }': ''
  }, source => ({ 'css/a.scss': source }))
  assert.equal(keptNames({ 'js/script.js': "el.style.mask = 'url(icons.svg#menu)'" }), 'menu')
})

describe('files that cannot be followed at all', () => {
  test('every name in them keeps its spelling, and it says so', () => {
    const cases = {
      'js/script.js': "const = $('.open', menu)",
      'html/other.html': '<script>const user = {{ user }}; show("open", menu)</script>',
      'css/a.sass': '.open\n  color: red\n#menu\n  color: red'
    }
    for (const [file, source] of Object.entries(cases)) {
      const { warnings } = runOnFixture({ 'html/page.html': PAGE, [file]: source }, { cssExtensions: ['.sass'] })
      assert.equal(Object.values(minifyHtmlAttributes.lastRun.keptNames).flat().sort().join(' '), 'menu open', file)
      assert.equal(warnings.length, 1, file)
      assert.ok(warnings[0].includes('every name in it keeps its original spelling'), file)
    }
  })

  test('an event handler with html entities in it', () => {
    assert.equal(keptNames({ 'html/other.html': '<p onclick="on &amp;&amp; show(menu)"></p>' }), 'menu')
    assert.equal(keptNames({ 'html/other.html': '<p onclick="on && show(menu)"></p>' }), '', 'a bare ampersand is not an entity')
  })
})

test('no name is renamed to something that a partly known name would match', () => {
  const { files } = runOnFixture({ 'html/page.html': '<p class="card"></p>', 'js/script.js': "document.querySelector('.a' + kind)" })
  assert.equal(files['html/page.html'], '<p class="b"></p>')
})
