# Rook UI

[Русский](README.ru.md)

Rook UI is a private npm workspace containing the Rook components, theme and local Geist fonts
used by the documentation site and Chrome DevTools panel. Install dependencies from the
repository root with `npm ci`. In this repository, import Rook components using
`#rook-ui/button.rk`, `#rook-ui/tabs.rk`, and the other paths under `#rook-ui/`.

Import `#rook-ui/theme.rk` once per page and `@rooklang/ui/fonts.css` to bundle the fonts.
The standard theme uses the documentation site's dark palette. Add `data-rui-theme="system"`
to the page's root element to follow the browser color scheme.

Use `LoadingDots` from `#rook-ui/loading-dots.rk` next to a loading status.
The dots are decorative and stay still when the user requests reduced motion.

[Icon](icon.rk) combines SVG parts into one path at compile time. Start each part with an
absolute `M` to keep its coordinates independent of the preceding part. A change of icon updates
the existing path. The GitHub mark uses a filled 16 × 16 grid.

For icon-only buttons and links, pass a translated `label` describing the action. The
`@iconControl` decorator checks the declarations of `icon IconName` and `label string` at build
time. Each control forwards the label to `aria-label` and `title`.

[Dropdown](dropdown.rk) wraps native `<details>` and `<summary>`. Its
[styles](dropdown.module.css) and dismissal behavior belong to Rook UI. Give each
dropdown a unique `id` and use the same `group` for mutually exclusive menus. Use
`closeDropdown(control)` after a choice to return focus to the trigger. See the
[recording and export controls](../../editors/chrome/recording-controls.rk).

Build consumers from the repository root with `npm run site:build` and `npm run chrome:build`.
