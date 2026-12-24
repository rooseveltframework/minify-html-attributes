💫 **minify-html-attributes** [![npm](https://img.shields.io/npm/v/minify-html-attributes.svg)](https://www.npmjs.com/package/minify-html-attributes)

A Node.js module that will minify HTML attribute class names, IDs, and `data-*` attributes in a coordinated fashion across your HTML, CSS, and JS files. This is useful if you want to minify your code even more than standard minifiers do, or if you want to obfuscate your code and make it harder to read, reverse engineer, or repurpose.

This module is a pre-minifier that focuses only on HTML class names, IDs, and `data-*` attributes. It will not minify the rest of your code. As such, this tool should be run on your code *before* you run it through your standard minifier(s). You could do it in the opposite order if you like, but the outputs from this module will not be minified even if the inputs were.

This module was built and is maintained by the [Roosevelt web framework](https://rooseveltframework.org) [team](https://rooseveltframework.org/contributors), but it can be used independently of Roosevelt as well.

<details open>
  <summary>Documentation</summary>
  <ul>
    <li><a href="./USAGE.md">Usage</a></li>
    <li><a href="./CONFIGURATION.md">Configuration</a></li>
  </ul>
</details>

## Specific modifications

- This module renames:

  - `class` attribute values.
  - `id` attribute values.
  - `data-*` attribute names.
  - The values of any other attributes you list in the `renameAttributeValues` param, the way `class` and `id` values are renamed. Those attributes' names are left alone.

The new names will be renamed to the shortest possible value, e.g. `a`, `b`, `c`, etc. Names are handed out in descending order of how often each one appears, so the names you use most get the shortest replacements.

- This module then updates:

  - In HTML files:
    - Attributes that reference any IDs that have been renamed. Attributes that reference IDs are: `for` (a list of IDs on `<output>`), `form`, `headers`, `itemref`, `list`, `usemap`, `popovertarget`, `commandfor`, `interestfor`, `anchor`, `shadowrootreferencetarget`, `aria-actions`, `aria-activedescendant`, `aria-controls`, `aria-describedby`, `aria-details`, `aria-errormessage`, `aria-flowto`, `aria-labelledby`, `aria-owns`, and any you list in the `idReferenceAttributes` param, such as a library's `data-for`.
    - In-page fragment links, e.g. `<a href="#someId">`.
    - `<map name>`, so that `usemap` keeps pointing at the right image map.
    - Inline CSS code in `<style>` tags that references any renamed attributes.
    - Inline JS code in `<script>` tags that references any renamed attributes.
    - Markup in `<script type="text/template">` tags and similar.
    - Attributes in [Teddy](https://github.com/rooseveltframework/teddy) one-line ifs, e.g. `<p if-done true='class="done"'>`.
    - Inline JS code in event handler attributes like `onclick`, `onmouseover`, etc that references any renamed attributes.
    - SVG `url(#someId)` references in `fill`, `stroke`, `clip-path`, `mask`, `filter`, `marker-start`, `marker-mid`, `marker-end`, and `style` attributes.
  - In CSS files and inline CSS code:
    - Class and ID selectors, including inside functional pseudo-classes like `:not()`, `:is()`, and `:has()`.
    - Attribute selectors: `[data-*]` attribute names, and the values in `[class="…"]`, `[class~="…"]`, `[id="…"]`, any `renameAttributeValues` attributes you configured, and any attribute that references an ID, e.g. `label[for="…"]` or `a[href="#…"]`.
    - Selectors in `@scope`, and in preprocessor code like `@extend`, `@at-root`, and `&:extend()`.
    - `url(#someId)` and `element(#someId)` references to renamed IDs.
    - `attr(data-some-name)` references to renamed `data-*` attributes.
  - In JS files and inline JS code:
    - Selector strings passed to `querySelector`, `querySelectorAll`, `closest`, and `matches`.
    - `getElementById` and `getElementsByClassName` arguments.
    - `classList.add`, `.remove`, `.toggle`, `.contains`, and `.replace` arguments.
    - `className`, `classList`, `id`, `htmlFor`, and `href` assignments.
    - `data-*` attribute names passed to `getAttribute`, `setAttribute`, `removeAttribute`, `hasAttribute`, and `toggleAttribute`, plus the values passed to `setAttribute` for `class`, `id`, and any attribute that references an ID.
    - `element.dataset.someName`, `element.dataset['someName']`, `'someName' in element.dataset`, and `const { someName } = element.dataset`.
    - `document.forms.someFormId`, and other collections like it such as `document.images`.
    - `url(#someId)` references in `style` properties.
    - HTML and CSS in any string, whatever is done with it, including markup built inside an expression, like `` ${items.map(item => `<li class="row">`)} ``.
    - The implicit global variables browsers create for elements with an `id`, on their own or as `window.someId`. If a classic script also defines a global with that name, neither is renamed.
    - Any of the above assembled out of template literals, string concatenation, a variable holding a string literal, or a choice between them like `open ? 'active' : ''`.

  JS only ever follows names your HTML or CSS defines. A name that only appears in JS is left alone.

### Caveats

This module only renames what it can follow. When something refers to a name in a way it cannot follow, that name keeps its original spelling everywhere, so your app goes on working at the cost of a few bytes. That applies to:

- **Names given to other code**, such as `$('.foo')`, `$(element).addClass('foo')`, `element.id === 'foo'`, `classNames({ foo: isFoo })`, or a setting in JSON. A name that only turns up in passing, like in a sentence or a module path, does not count.
- **Names in attributes that belong to a framework or a component**, such as `:class="{ foo: isFoo }"` or `<my-menu trigger="foo">`.
- **IDs in links to other pages and files**, such as `/page#foo` or `icons.svg#foo`.
- **Names that are only partly visible**, such as the ones `class="btn-{size}"`, `'btn-' + size`, or `[class^="btn-"]` could refer to. Every name that starts with `btn-` keeps its spelling.
- **Names built by Less and Sass.** `.block { &-element { … } }` produces a `.block-element` class that never appears literally in your source, so both `block` and `block-element` keep their spelling. The same goes for names built with interpolation like `.icon-#{$name}`, names in variables, loops, and maps, and rules called as mixins like `.rounded;`.
- **Names in files that cannot be parsed**, including those in the indented Sass syntax (`.sass`) if you add it to `cssExtensions`.

The full list is in [`lastRun.keptNames`](./CONFIGURATION.md#the-return-value) after each run. Pass an `onWarning` callback to hear about the ones most likely to surprise you.

Some references cannot be seen at all:

- **Names only known at runtime.** This module cannot know what `class="{someVariable}"`, `element.id = getId()`, or markup from a server will contain. Add the names they can produce to `exemptNames`.
- **Names taken apart by position**, such as `element.id.slice(4)`. Add the names it is used on to `exemptNames`.
- **Links to your IDs from other websites.** Add those IDs to `exemptNames`.
- **Stylesheets outside your `cssDir`.** If you `@import` a third party stylesheet from `node_modules`, the class names it defines cannot be renamed in it, while your HTML using those classes would be. Point the `exemptStylesheets` param at those files and every name they use is left alone on your side of the fence too.
- **Scripts outside your `jsDir`.** A library bundled in from `node_modules` may look up its own class names or read `data-*` attributes from your markup, and it would stop finding them once your markup was renamed. Point the `exemptScripts` param at its files and every class, ID, and `data-*` name it uses is left alone.

Also be sure to run this module before anything that depends on the exact contents of your files, such as `integrity` attributes, content security policy hashes, or source maps.

If you find an edge case this module doesn't handle yet, file an issue, or better yet submit a pull request with a failing test for the scenario you would like to work. Or even better submit a PR with the code fix too!
