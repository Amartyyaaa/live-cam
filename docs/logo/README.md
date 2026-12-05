# Logo

The site uses concept **4, the camera dial** (violet ring, twelve ticks with a lemon one at the top, orange
"recording" dot). It is drawn in code: `LOGO_PATHS` in `server/render.js`. `npm run gen:images` renders the favicon,
the app icons, the share image and [`app-icon-1024.png`](app-icon-1024.png) (for app dashboards such as Facebook's)
from it.

The other ideas are kept here in case you want to switch:

- [`logo-ideas.png`](logo-ideas.png): the first four concepts. Their SVG code is in [`concepts.cjs`](concepts.cjs).
- [`logo-dial-versions.png`](logo-dial-versions.png): more versions of concept 4. Their SVG code is in
  [`dial-variants.cjs`](dial-variants.cjs):

| On the sheet | In `dial-variants.cjs` |
|---|---|
| 4 · original violet dial (in use) | `original` |
| 4b · sunset ring | `sunset` |
| 4c · warm ring | `inverted` |
| 4d · with a clock hand | `hand` |
| 4e · simpler dial | `simple` |
| 4f · app icon | `app` |
| 4g · dial as the "o" in the name | `original`, placed inside the wordmark |
| 4h · one-colour | `mono` |

To switch, put the chosen version's shapes into `LOGO_PATHS` (keep the `logo-dial` and `logo-eye` groups, which the
searching animation turns and pulses) and run `npm run gen:images`.
