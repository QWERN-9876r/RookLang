# Rook DevTools for Firefox

[Русский](README.ru.md)

Build with Node 24 and the repository dependencies.

```sh
npm run firefox:build
npm run firefox:package
```

The first command writes the unpacked add-on to `editors/firefox/dist`. The second
also creates the versioned ZIP under `editors/firefox/release` using the `zip` CLI.

On Firefox 140 or newer, open `about:debugging#/runtime/this-firefox`, choose
**Load Temporary Add-on**, and select `editors/firefox/dist/manifest.json`.
Open Developer Tools on a page using the Rook development runtime and select **Rook**.
For local profiling, run the docs site with `npm run site:dev` and open
**Examples → Catalog relay** at the address printed by Vite.

The temporary add-on is unloaded when Firefox restarts. Permanent installation in
standard Firefox requires a signed add-on. The ZIP is suitable for submission to
[Firefox Add-ons](https://addons.mozilla.org/developers/).

See the [profiler guide](../chrome/README.md) and [privacy policy](../chrome/PRIVACY.md).

GitHub Releases publishes the Firefox and Chrome ZIPs together under a tag such as
`devtools-v0.1.0`. To release new ZIPs, bump the version in the shared
[extension manifest](../chrome/manifest.json) and push to `main`.
