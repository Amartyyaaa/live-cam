# Portrait photos

Real people shown on the landing page (cards band) and in the device mockups / screenshots.
All from [Pexels](https://www.pexels.com) under the [Pexels License](https://www.pexels.com/license/):
free to use, including commercially, no attribution required. Don't present these people as real
users or reviewers of the site. `photos.json` lists each photo's source page and where the face is,
used for cropping by `scripts/gen-landing-assets.cjs` and `scripts/screenshots.cjs`.

To use your own photos (e.g. friends who agreed), replace a file, adjust its `face` values and run
`npm run screenshots` then `npm run gen:landing`.
