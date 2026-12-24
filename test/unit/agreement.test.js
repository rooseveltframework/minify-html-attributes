const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const { runOnFixture } = require('../helpers')

// everything that refers to a name has to go on matching the page, whether or not the name was renamed. in all of these, `foo` is a class, `bar` is an id, and `baz` is a data attribute.
const PAGE = `${'<i class="one two" data-three></i>'.repeat(5)}<p class="foo" id="bar" data-baz="1"></p>`

// runs each line of `sources` as a file of its own alongside the page
function checkAgreement (file, sources) {
  for (const source of sources.trim().split('\n').map(line => line.trim())) {
    const { files } = runOnFixture({ 'html/page.html': PAGE, [file]: source })
    const [, foo, bar, baz] = /class="([^" ]+)" id="([^"]+)" data-([^=]+)="1"/.exec(files['html/page.html'])
    assert.equal(files[file], source.replace(/\b(?:foo|bar|baz)\b/g, name => ({ foo, bar, baz })[name]), source)
  }
}

describe('markup agrees with the page about', () => {
  const check = sources => checkAgreement('html/other.html', sources)

  test('attributes that hold an id', () => check(`
    <label for="bar"></label>
    <input form="bar" list="bar">
    <td headers="bar other"></td>
    <b itemref="other bar"></b>
    <output for="bar other"></output>
    <button popovertarget="bar" commandfor="bar" interestfor="bar"></button>
    <b anchor="bar"></b>
    <template shadowrootreferencetarget="bar"></template>
    <b aria-controls="bar other" aria-describedby="bar" aria-labelledby="other bar"></b>
    <b aria-activedescendant="bar" aria-details="bar" aria-errormessage="bar"></b>
    <b aria-flowto="bar" aria-owns="bar" aria-actions="bar"></b>
  `))

  test('links', () => check(`
    <a href="#bar"></a>
    <a href=" #bar "></a>
    <a href="./#bar"></a>
    <a href="?page=1#bar"></a>
    <a href="https://example.com/#bar"></a>
    <a href="#bar:~:text=words"></a>
    <a href="#bar:~:text=some%20words"></a>
    <img usemap="#bar">
    <form action="#bar"><button formaction="#bar"></button></form>
    <img srcset="icons.svg#bar 1x, icons.svg#other 2x">
    <meta http-equiv="refresh" content="0;url=#bar">
  `))

  test('svg', () => check(`
    <svg><use href="#bar"/><use xlink:href="#bar"/><use href="icons.svg#bar"/></svg>
    <svg><linearGradient href="#bar"/><textPath href="#bar"/><mpath href="#bar"/></svg>
    <svg><path fill="url(#bar)" stroke="url(#bar) red" clip-path="url(#bar)" mask="url(#bar)" filter="url(#bar)"/></svg>
    <svg><path marker-start="url(#bar)" marker-mid="url(#bar)" marker-end="url(#bar)"/></svg>
    <svg><path marker="url(#bar)" cursor="url(#bar)"/></svg>
    <svg><path fill="url(icons.svg#bar)"/></svg>
    <svg><set begin="bar.click" end="bar.end+1s"/></svg>
    <svg><animate attributeName="fill" values="url(#bar);url(#other)"/></svg>
    <svg><set attributeName="href" to="#bar"/></svg>
    <svg><style><![CDATA[ .foo { fill: red } #bar { fill: red } ]]></style></svg>
    <svg><style>/*<![CDATA[*/ .foo { fill: red } /*]]>*/</style></svg>
    <svg><script><![CDATA[ document.querySelector('.foo') ]]></script></svg>
  `))

  test('styles', () => check(`
    <b style="clip-path: url(#bar)"></b>
    <b style="clip-path: url(&quot;#bar&quot;)"></b>
    <b style="mask: url(icons.svg#bar)"></b>
    <b style="background: -moz-element(#bar)"></b>
    <b style="content: attr(data-baz)"></b>
    <style><!-- .foo { color: red } --></style>
  `))
})

test('stylesheets agree with the page', () => checkAgreement('css/styles.css', `
  p.foo#bar[data-baz="1"] > a:not(.foo):has(#bar) {}
  p:nth-child(2 of .foo), ::slotted(.foo), :host(.foo), :host-context(#bar) {}
  [class=foo], [class~="foo"], [id="bar" i], label[for="bar"], a[href="#bar"] {}
  @scope (.foo) to (#bar) { .foo {} }
  @media print { .foo {} } @layer x { .foo {} } @container (width > 1px) { .foo {} }
  p { mask-image: url(#bar); filter: blur(1px) url(#bar) url("#other") }
  p { offset-path: url( #bar ); --icon: url('#bar') }
  p { background: image-set(url(#bar) 1x, url(#other) 2x) }
  p { background: cross-fade(url(#other), url(#bar)) }
  p { background: element(#bar), -moz-element(#bar) }
  p { mask: url(icons.svg#bar) }
  p::after { content: "(" attr(data-baz) ")" attr(data-baz, "none") }
`))

describe('scripts agree with the page about', () => {
  const check = sources => checkAgreement('js/script.js', sources)

  test('an element found by its id', () => check(`
    document.getElementById('bar')
    document?.getElementById?.('bar')
    document['getElementById']('bar')
    const { getElementById } = document; getElementById.call(document, 'bar')
    const $ = id => document.getElementById(id); $('bar')
    document.all.bar
    document.all['bar']
    document.all('bar')
    document.forms.bar
    document.forms['bar']
    document.forms.namedItem('bar')
    document.images.namedItem('bar')
    document.links['bar']
    window.bar
    window['bar']
    self.bar
    globalThis.bar
    bar?.focus()
    if ('bar' in window) x()
    const { bar } = window
    top.bar
    parent.bar
    parent.document.getElementById('bar')
    document.evaluate("//*[@id='bar']", document)
    document.evaluate("id('bar')", document)
  `))

  test('ids in properties and attributes', () => check(`
    el.id = 'bar'
    el['id'] = 'bar'
    if (el.id === 'bar') x()
    if ('bar' === el.id) x()
    switch (el.id) { case 'bar': x() }
    el.setAttribute('id', 'bar')
    el.attributes.id.value = 'bar'
    Object.assign(el, { id: 'bar' })
    label.htmlFor = 'bar'
    output.htmlFor.add('bar')
    td.headers = 'bar'
    img.useMap = '#bar'
    el.style.mask = 'url(#bar)'
    el.style.setProperty('mask', 'url("#bar")')
    el.style.mask = 'url(icons.svg#bar)'
  `))

  test('links', () => check(`
    a.hash = '#bar'
    a.hash = 'bar'
    a.href = '#bar'
    a.setAttribute('href', '#bar')
    use.href.baseVal = '#bar'
    location = '#bar'
    location.href = '#bar'
    location.hash = 'bar'
    location.assign('#bar')
    history.pushState(null, '', '#bar')
    navigation.navigate('#bar')
    if (location.hash === '#bar') x()
    if (location.hash.slice(1) === 'bar') x()
    new URL('#bar', location)
  `))

  test('classes', () => check(`
    el.className = 'foo other'
    el.className += ' foo'
    el.classList = 'foo'
    el.classList.value = 'other foo'
    el.classList.add('other', 'foo')
    el?.classList?.remove('foo')
    el.classList.toggle('foo', on)
    el.classList.toggle(on ? 'foo' : 'other')
    el.classList.replace('other', 'foo')
    if (el.classList.contains('foo')) x()
    if (el.classList.item(0) === 'foo') x()
    if ([...el.classList].includes('foo')) x()
    el.classList.add(...['foo', 'other'])
    el['classList'].add('foo')
    el.classList['add']('foo')
    el.classList[on ? 'add' : 'remove']('foo')
    const { classList } = el; classList.add('foo')
    const list = el.classList; list.add('foo')
    DOMTokenList.prototype.add.call(el.classList, 'foo')
    el.attributes.class.value = 'foo'
    el.setAttribute('class', 'foo')
    el.setAttributeNS(null, 'class', 'foo')
    svg.className.baseVal = 'foo'
    document.getElementsByClassName('foo other')
    document.evaluate("//p[@class='foo']", document)
  `))

  test('selectors', () => check(`
    document.querySelector('p.foo#bar[data-baz="1"] > a')
    document.querySelectorAll('.other:not(.foo):has(#bar)')
    el.closest('.foo')
    el.matches('.foo, #bar')
    el.querySelector(':scope > .foo')
    document.querySelector('.foo /* a comment */ > #bar')
    document.querySelector('[class~=foo], [id="bar"]')
    document.querySelector('label[for="bar"], a[href="#bar"]')
    document.querySelector('a[href$="#bar"]')
    document.querySelector(\`.\${'foo'}\`)
    document.querySelector('.' + CSS.escape('foo'))
    document.querySelector(['.foo', '#bar'].join())
    const find = document.querySelector.bind(document); find('.foo')
  `))

  test('stylesheets', () => check(`
    sheet.insertRule('.foo { color: red }', 0)
    sheet.insertRule('.foo{}')
    sheet.addRule('.foo', 'color: red')
    sheet.replaceSync('.foo { color: red }')
    rule.selectorText = '.foo'
    if (rule.selectorText === '.foo') x()
    style.textContent = '.foo{color:red}'
    style.append('#bar { color: red; }')
    css\`.foo { color: red }\`
  `))

  test('data attributes', () => check(`
    el.dataset.baz = 2
    el.dataset?.baz
    el.dataset['baz']
    el['dataset'].baz
    delete el.dataset.baz
    if ('baz' in el.dataset) x()
    const { baz: value } = el.dataset
    const { dataset } = el; dataset.baz
    const data = el.dataset; data.baz
    els.map(({ dataset }) => dataset.baz)
    Object.keys(el.dataset).includes('baz')
    Reflect.get(el.dataset, 'baz')
    el.getAttribute('data-baz')
    el.getAttribute(\`data-\${'baz'}\`)
    el.toggleAttribute('data-baz')
    el.getAttributeNS(null, 'data-baz')
    el.getAttributeNames().includes('data-baz')
    el.attributes['data-baz']
    document.createAttribute('data-baz')
    observer.observe(el, { attributeFilter: ['data-baz'] })
    if (name === 'data-baz') x()
    document.evaluate('//p[@data-baz]', document)
  `))

  test('markup', () => check(`
    el.innerHTML = '<p class="foo" id="bar" data-baz="1">'
    el.insertAdjacentHTML('beforeend', '<p class=foo>')
    document.write('<label for="bar"><a href="#bar"><a href="/page#bar">')
    new DOMParser().parseFromString('<p class="foo">', 'text/html')
    const markup = '<p class="foo">'; el.innerHTML = markup
    const markup = () => \`<p class="\${on ? 'foo' : ''}">\`
    html\`<p class="foo" id=\${id} data-baz>\`
    parts.push('<p class="foo', other, '">')
    x = '<p class="other' + (on ? ' foo' : '') + '">'
    h('p', { id: 'bar', class: 'foo', 'data-baz': 1 })
  `))

  test('jquery', () => check(`
    $('p.foo > a, #bar, [data-baz]')
    $el.find('#bar .foo').is('.foo')
    $el.on('click', '.foo', f)
    $el.addClass('foo').hasClass('foo')
    $el.toggleClass('foo', on)
    $el.attr({ id: 'bar', class: 'foo' })
    $el.attr('data-baz')
    $el.data('baz')
    if ($el.prop('id') === 'bar') x()
    $('<p>', { class: 'foo', id: 'bar' })
  `))

  test('names that take a detour', () => check(`
    const name = 'foo'; el.classList.add(name)
    const name = on ? 'foo' : 'other'; el.classList.add(name)
    let name = 'other'; name += ' foo'; el.className = name
    for (const name of ['foo', 'other']) el.classList.add(name)
    const name = () => 'foo'; el.classList.add(name())
    const names = { active: 'foo' }; el.classList.add(names.active)
    const names = new Map([['bar', 1]]); names.get(el.id)
    const names = { bar: 1 }; names[el.id]
    ['bar'].forEach(id => show(id))
    classNames('foo', { other: on })
    classNames({ foo: on })
    setTimeout("el.classList.remove('foo')", 1)
    new Function('el', "el.classList.add('foo')")
    eval("document.getElementById('bar')")
  `))
})
