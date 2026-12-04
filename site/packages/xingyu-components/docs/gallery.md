# Component Gallery: real-renderer atlas

The gallery is a static HTML site built from the **same installed React `DocumentRenderer` and `createCapabilityManifest`** as `@xingyu/components`. It is not a separate UI simulation and does not call an AI provider.

## Local review

Requires Node.js 20+.

```bash
npm install
npm run gallery:build
npm run gallery:preview
# Visit http://127.0.0.1:4173/
```

Features:
- 26 documented components, **one real SSR preview per registered component**, sorted in registry order
- Category filtering, search, source JSON panels and copy buttons
- The **one registered `tip` component** has 15 live React showcase examples: three visual variants (`pill`, `inline`, `note`) × five tones (`neutral`, `info`, `success`, `warning`, `danger`). It remains one component in `capabilities.json`, while the gallery's `tip` example JSON contains all 15 validated blocks. The gallery groups/layout labels are presentation-only.
- Desktop view and 360px **real iframe** mobile view, so CSS media queries actually run against the iframe viewport
- Light/dark theme control, propagated to all same-origin preview frames
- Downloadable `capabilities.json` generated from the same strict input schema as parsing
- A static zipped/downloadable Actions artifact even when the repository has not yet enabled Pages
- Built without external fonts, CDN, third-party analytics, remote data fetches or site-specific backend dependencies; `link_cards` examples contain only author-supplied HTTPS links, and gallery iframes block navigation

All numbers and examples in `gallery/fixtures.mjs` are explicitly illustrative. They are not verified user analytics.

## Public preview and future builds

The gallery is now built inside the XINGYU Web repository (`site/packages/xingyu-components`). It is **not** deployed by the blog's Cloudflare workflow: the static atlas is generated locally and can be previewed, archived or published separately.

1. From `site/packages/xingyu-components`, run `npm run gallery:build`.
2. Run `npm run gallery:preview` and open the reported local URL.
3. To publish it, upload `gallery-dist/` to any static host (GitHub Pages, Cloudflare Pages or the blog's `public/` directory) and confirm the deployed URL before advertising it.

The legacy standalone repository (`zhangqiang8vipp/xingyu-components`) is kept read-only as historical archive; this repository is the source of truth.

This procedure never deploys the XINGYU blog/Knowledge Space app.

## Architecture and security

The generator, `gallery/build.mjs`, fails when the registered schema types do not exactly match fixture types, or any fixture fails `parseDocument`. The source is passed to `DocumentRenderer`, rendered server-side through React escaping, and written to `gallery-dist/preview/<type>.html`. The atlas loads these from same-origin, script-disabled iframes.

The parent site's small, trusted `gallery/gallery.js` controls only filtering, theme/viewport toggles and user-initiated clipboard copying. It has no network calls or persistent state. Example data cannot supply JS, HTML event handlers, CSS or external scripts; this remains the component library's read-only contract.

Compiled component CSS is copied unchanged from `src/styles.css`. Gallery layout CSS is separate and is **not shipped by the npm package**. All assets use relative URLs so the site works under a relative project path.

## Acceptance checklist

- `npm run ci` builds the site then checks all 26 schemas, SSR render fidelity, escaped JSON, theme/device controls, local asset paths, and the downloadable manifest.
- Manually open a desktop width around 1280px and 360px iframe mode. Inspect the table/chart horizontal scroll, progress labels, focus states and disclosure controls.
- Toggle light/dark while frames are loaded, then filter/search; keyboard-focus the search, code disclosure and copy button.
- Real browser mobile/a11y visual smoke is separate from automated source tests and must not be claimed as fully complete until performed.
