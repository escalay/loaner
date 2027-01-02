# Draw a chart

Say the finding in the heading, then draw the simplest thing that proves it. `starter-dashboard` (artifact_guide) has
each of these working.

| The data says | Draw |
|---|---|
| one number | a `.figure` with its change beside it; no chart |
| how amounts compare | bars, longest first, each with its value (`.bars` in the theme) |
| how something changed | a line; the last point and the one under the pointer labelled |
| parts of a whole | one stacked bar, or bars; a pie only for two or three parts |
| how two measures relate | dots |
| exact values people look up | a table |

## Rules

- Bars start at zero. One vertical axis, never two: two measures on different scales are two charts.
- Colour belongs to a thing and stays with it when filters change. Take `--chart-1` to `--chart-5` in that order; they
  are checked for colour blindness in both themes. A sixth series goes into "Other" or a chart of its own.
- One series needs no legend. Name two to four at the ends of their lines, in ink, not in the line's colour.
- `good`, `warn` and `bad` colours mean states, never a series.
- Few grid lines, thin and pale. Every axis says its unit once.
- Every plotted value can be read: a label, a tooltip inside the page, or a table under it.
- Show where the numbers come from and when. Say "sample data" when they are made up.

## Drawing

- Bars and timelines: HTML rows with a width in percent.
- Lines and dots: inline SVG drawn at its real width, so text never shrinks:
  `new ResizeObserver(draw).observe(svg)`, `clientWidth` for the width, and a `viewBox` of the same size.
- A library (d3, Observable Plot) for maps, many series or zooming, not for five bars.
- `role="img"` and an `aria-label` that says the finding.
- Large data goes in a `.csv` or `.json` file beside the page. Cells of a CSV are text: convert before you add or sort.
