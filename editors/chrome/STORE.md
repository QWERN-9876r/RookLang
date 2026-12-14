# Chrome Web Store release

[Русский](STORE.ru.md)

## Build and upload

Run `npm run chrome:package` with Node 24, repository dependencies and the `zip` CLI.
Upload `release/rook-devtools-0.1.0.zip` from the extension directory. The archive has
`manifest.json` at its root. Use the 128 px PNG from `public/icons` as the store icon.
The prepared screenshots and promo tile are in `release` and are uploaded separately.
Use English as the listing language and Developer Tools as the category.
[Chrome Web Store listing fields](https://developer.chrome.com/docs/webstore/cws-dashboard-listing)

## Store description

**Rook DevTools** adds a Rook profiler to Chrome DevTools. Record a running Rook
application or start capture on reload, then scrub through the recording to see
shared memory, goroutines, channels and mutexes at a chosen event.

Use the memory graph to jump to a peak or a sudden change. Select two moments to see
which allocations were added, released or resized. Inspect individual objects and use
optional value capture when you need historical fields or array elements. Export a
JSON recording on demand.

Open the Rook tab in DevTools on a page using the Rook development runtime.
Capture and export stay local to your browser.

- Website — https://qwern-9876r.github.io/RookLang/
- Support — https://github.com/QWERN-9876r/RookLang/issues

## Privacy practices

- Single purpose — Profile a Rook application under development in the inspected Chrome
  tab by recording and replaying runtime events and shared memory state.
- Permissions — The manifest declares a DevTools page and requests no additional
  permissions or host permissions.
- Remote code — Select **No**. Executable assets are bundled. The DevTools
  `inspectedWindow.eval` calls use expressions defined by the extension to invoke its
  Rook development-runtime bridge in the inspected tab. No expression is fetched from
  a network location or sourced from captured values.
- Data disclosure — Disclose **Website content**. Optional capture can include
  application values in the inspected page. Processing stays in the browser, and JSON
  is saved to a local file only when requested. The extension has no telemetry.
- Privacy policy — Publish [the policy](PRIVACY.md) at a public HTTPS URL and verify
  the page is accessible when signed out before entering it in the dashboard. The
  repository URL after the policy lands on main is
  `https://github.com/QWERN-9876r/RookLang/blob/main/editors/chrome/PRIVACY.md`.
  [Chrome Web Store privacy fields](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)

## Reviewer instructions

No credentials are required. The demo needs the Rook development runtime. Start the
Rook docs site from the project checkout with Node 24 using `npm ci` and
`npm run site:dev`. Open **Examples → Catalog relay** at the local address printed by
Vite. Open Chrome DevTools and select **Rook**.

1. Choose **New recording → Record current page**, run the benchmark on the page and
   stop capture.
2. Select an allocation under **Memory → Map**. Use **Go to peak** and drag the timeline
   to see allocations change. For field values, repeat with **Value previews** selected.
3. Choose **Compare**, then **Start of recording** to compare allocations against the
   current moment. The inspector opens from a map tile or a comparison row.
4. Choose **Export → Export JSON** to verify the local download.

In the dashboard, leave publication deferred if you want to review the approved
listing before making it live.
[Chrome Web Store submission](https://developer.chrome.com/docs/webstore/publish)
