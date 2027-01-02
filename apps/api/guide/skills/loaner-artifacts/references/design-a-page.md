# Design a page

Decide what the reader should know or do in the first five seconds, and give that most of the first screen. A page is
done when removing anything would lose something.

## Start from what it is

| Page | First screen |
|---|---|
| report or dashboard | the finding as the title, its key figures with their change, the chart that shows it |
| proposal or document | the conclusion and what the reader must decide, then why |
| tool, calculator, board, game | the thing itself, ready to use, with sensible values in it |
| explainer | the mechanism working, its parts labelled in place |
| invitation, landing page, personal page | one strong picture or object from the subject's own world |

## The theme: a loan slip

`/_loaner/theme-1.css` styles plain HTML, in light and dark and down to a phone. (You can read it, and
`/_loaner/loaner-1.js`, at Loaner's own address too.) Use it for work pages: reports,
dashboards, documents, tools. Write elements, not styles:

| Want | Write |
|---|---|
| the green head with a torn edge | `<header>` straight in `<body>`: `h1`, a `p`, and a `.stamp` or `.actions` on the right |
| a date or word that settles something | `<div class="stamp"><small>Due</small>14 Nov</div>`, once on a page |
| key figures | `.tiles` of `<div><span class="figure">71%</span><span>label</span><small>change</small></div>`; one may be `.strong` |
| facts on ruled lines | `<dl><div><dt>Owner</dt><dd>Tool desk</dd></div></dl>` |
| a wide column beside a narrow one | `.split` (one column on a phone); `.columns` for equal ones |
| a table | `<table>` inside `.scroll`; numbers in `.number` cells |
| bars | `<ul class="bars"><li style="--value:71"><span>Cargo</span><strong>71%</strong></li></ul>` |
| a state | `<span class="status good">Returned</span>` (`good`, `warn`, `bad`), always with its word |
| a board | `.board` of sections, each holding `<article>` cards |
| section links on a long page | `<nav>` between the header and `<main>` |
| buttons | `<button>`; `.plain` for every one but the main one; links as buttons take `.button` |

Put the content in `<main>` as `<section>`s with an `h2`. Your own CSS goes in a `<style>` after the link and uses the
theme's colours: `--ground`, `--tile`, `--ink`, `--quiet`, `--line`, `--accent`, `--stamp`, `--chart-1` to `--chart-5`.

**When not to use it:** a brand, a named mood or a subject with its own world (a wedding, a game, a café) gets its
own colours, type and layout. Take them from the subject: its materials, its signs, its print. Pick one idea and
carry it through.

## Fonts

The theme brings its own (Archivo). A page with a look of its own picks one or two that fit the subject. Every Google font is
there under the same name, from a service that keeps no record of visitors. `fonts.googleapis.com` is blocked.

```html
<link rel="preconnect" href="https://cdn.fonts.coollabs.io" crossorigin>
<link rel="stylesheet" href="https://api.fonts.coollabs.io/css2?family=Fraunces:wght@400;600&family=Work+Sans:wght@400;600&display=swap">
<style>
  body { font-family: 'Work Sans', system-ui, sans-serif }
  h1, h2 { font-family: Fraunces, Georgia, serif }
</style>
```

- The address is Google's with another host: keep everything after `/css2?`.
- Name each weight you use, and italics as `ital,wght@0,400;1,400`. A width axis isn't served: take the font's narrow family
  (`Archivo Narrow`) instead.
- Spell the name exactly. A wrong one still answers, and then its files are missing: look_at_artifact shows it.
- Arabic, Greek or Cyrillic text needs a font that has those letters (`Noto Naskh Arabic`).
- End every `font-family` with a font the reader has, so the page reads well before the other arrives.

## Holds for every page

- Headings say the point ("Loans rose every week but one"), not the topic ("Loans"). Sentence case.
- Body text 16 px or more, lines under 70 characters, contrast 4.5:1 or better in light and in dark.
- Nothing wider than a 360 px screen: wrap rows, put wide tables in `.scroll`, never fix a width in pixels.
- Controls at least 44 px tall, labelled, with visible focus. Motion short, and off under `prefers-reduced-motion`.
- Build dialogs with `<dialog>`. Bring back what someone typed after a reload if losing it would hurt.
- Text from data, files or people goes in with `textContent`, or escaped: never straight into `innerHTML`.
- Leave out: filler sections, numbers said twice, icons beside every heading, gradients and shadows that carry nothing.
- Look at it before you call it done: look_at_artifact shows a desktop in light and a phone in dark.
