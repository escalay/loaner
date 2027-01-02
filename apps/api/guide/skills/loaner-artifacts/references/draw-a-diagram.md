# Draw a diagram

Draw one when the reader would otherwise have to build the picture in their head: what talks to what, what happens in
which order, what a change adds or removes. If a sentence says it, write the sentence.

- **Show the thing that matters,** not the whole system. Leave out every box the point doesn't need.
- **Comparing two ways?** Draw both the same way, one above the other, and colour only what differs.
- **Every arrow says what it does:** "writes", "asks every 30 s", "signs". Time runs left to right, layers top to
  bottom.
- **One picture, one claim.** The `<figcaption>` says it, and so does the SVG's `aria-label`.

## As inline SVG

`starter-document` (artifact_guide) has one to copy.

```html
<figure>
  <div class="scroll"><svg viewBox="0 0 720 120" role="img" aria-label="Loans go straight from borrowed to returned">
    <defs><marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto">
      <path d="M0 0 8 4 0 8z" fill="context-stroke"/></marker></defs>
    <rect x="0" y="36" width="160" height="48" fill="var(--tile)"/>
    <text x="80" y="65" text-anchor="middle">Borrowed</text>
    <path d="M160 60H388" stroke="var(--chart-1)" stroke-width="2" marker-end="url(#arrow)"/>
    <text x="274" y="50" text-anchor="middle">7 days</text>
  </svg></div>
  <figcaption>No extension in between.</figcaption>
</figure>
```

- Colours from the theme's variables, or `currentColor`, so it reads in light and dark.
- Boxes on a grid, all one size, with the same gap. Labels of one to three words. Draw it about 720
  wide inside `.scroll`: on a phone it then scrolls and stays readable.
- Mermaid and other text formats show as plain text unless the page loads their library. Prefer the SVG.
