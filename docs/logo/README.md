# Logo concepts (choice pending)

Original logo ideas for Clock1t. The site still uses the two-circles logo until one is chosen.

- [`logo-ideas.png`](logo-ideas.png): the first four concepts. Their SVG code is in [`concepts.cjs`](concepts.cjs).
- [`logo-dial-versions.png`](logo-dial-versions.png): more versions of concept 4, the camera dial. Their SVG code
  is in [`dial-variants.cjs`](dial-variants.cjs):

| On the sheet | In `dial-variants.cjs` |
|---|---|
| 4 · original violet dial | `original` |
| 4b · sunset ring | `sunset` |
| 4c · warm ring | `inverted` |
| 4d · with a clock hand | `hand` |
| 4e · simpler dial | `simple` |
| 4f · app icon | `app` |
| 4g · dial as the "o" in the name | `original`, placed inside the wordmark |
| 4h · one-colour | `mono` |

Once a version is picked, it replaces `LOGO_SVG` in `server/render.js` and `public/favicon.svg`, and
`npm run gen:images` redraws the app icons and the share image. This folder can then be deleted.
