# Rook DevTools

[Русский](README.ru.md) · [Firefox build](../firefox/README.md)

The panel shares its components, theme and local fonts with the documentation site through
[the Rook UI workspace](../../packages/rook-ui/README.md).

Build the unpacked Chrome extension with Node 24 and the repository dependencies.

```sh
npm run chrome:build
```

Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked** and select
`editors/chrome/dist`. Open DevTools on the application tab, then choose **Rook**.

The application can run on a Vite development server, be built with
`vite build --mode development`, or be served by `rook dev app.rk`. Serve shared-memory
applications with cross-origin isolation enabled. The standalone server sets the required
headers. A production page reports that it needs a development build.

- Open **New recording** and choose **Metadata only**, **Value previews**, or **Exact values**.
  **Record current page** starts from the observed state. **Record reload** includes startup.
  Metadata capture uses the long mode by default and stays active when old events are dropped.
- Drag the timeline, use its arrow keys, or select an event to inspect the whole application
  at that event. **Latest** follows the live end again. Hatched intervals mark known gaps.
- Use **Map** to inspect rounded blocks and **List** to sort allocations or expand pools.
  The usage bar shows Rook-managed shared memory. Select a category in the legend to highlight
  its blocks. Hover or focus a block to see its size, ID and available preview.
- **Value previews** uses bounded capture and can trim early history. **Exact values**
  stops at the last trustworthy event when a limit is reached. **Include values in export**
  remains a separate choice under **Export**. Recordings and exports stay local.

See the [profiler specification](../../docs/devtools-profiler.md) and
[UI requirements](../../docs/devtools-profiler-ui.md).

Running time is measured between observed runtime transitions. The panel marks unknown
holders, unsupported object values, and array writes that may have bypassed the Rook
compiler. In browser development code, an application can add a completion event through
`globalThis[Symbol.for('rook.inspector.v1')]?.mark('operation complete')`.

Run `node scripts/check-profiler-chrome.ts` to verify the development entries and production
boundary with real Chrome workers. Run `node bench/profiler.ts` for the shared-array benchmark.

The timeline stays above the workspace. Select an object in a view or by clicking an event
to inspect it alongside the recording. Use **Compare** to choose Before and After and inspect allocations between them,
pin fields in the inspector, and follow a change to its event when the update is retained.
Use the object event arrows to visit changes, or use **Latest** to resume following the live end.

GitHub Releases publishes both browser ZIPs on the first relevant push to `main` for
each new version in the [extension manifest](manifest.json), under a tag such as
`devtools-v0.1.0`. Bump that version to publish updated ZIPs.

## Recording toolbar

[Controls](controls.rk) lays out the panel. [RecordingControls](recording-controls.rk)
defines the recording and export actions and their settings. The native `<summary>`
trigger, focus handling and outside-click behavior live in the shared
[Rook UI Dropdown](../../packages/rook-ui/dropdown.rk).
