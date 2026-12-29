# Developing the Rook extension for VS Code

**English** · [Русский](DEVELOPMENT.ru.md)

How to build the extension from this repository and work on it. What it does for its users is in
[README.md](README.md).

## Building from source

From the root of the repository:

```sh
npm run vscode:install
```

The command bundles the client and the language server with the compiler into
`editors/vscode/dist` (`npm run vscode:build`), packs `editors/vscode/rooklang.vsix` and installs
it with `code`. After changes to the grammar or the compiler, run it again and reload the VS Code
window.

For working on the extension, a window with it loaded straight from this folder is handier; build it
first:

```sh
npm run vscode:build
code --extensionDevelopmentPath="$PWD/editors/vscode"
```

The sources of the extension are in `src/`: `extension.mts` starts the server, `server.mts` answers
VS Code, `compiler.mts` picks the compiler of a file (the `rooklang` installed next to it in a
trusted workspace, else the bundled one; tested in `tests/vscode-compiler.test.ts`) and
`convert.mts` turns what the compiler gives into the types of the protocol. Completion
itself is in the compiler (`src/language-service/completion.ts` and the last layer of the checker,
`src/compiler/checker/completion.ts`), and so are the imports it adds and the quick fixes of names that are
not defined (`src/language-service/node/auto-import.ts`, with the exports of the modules of the package from
`src/project/project-modules.ts`). They are tested in `tests/completion.test.ts`,
`tests/auto-import.test.ts` and `tests/vscode-server.test.ts`.

The grammar is checked by the tests in `tests/vscode-grammar.test.ts` with the same engine that VS
Code uses (`vscode-textmate`). The scopes under the cursor are shown by the command
"Developer: Inspect Editor Tokens and Scopes".

## Publishing

The extension has the version of the package, since it carries that compiler: each release of
`rooklang` raises both, and `tests/vscode-compiler.test.ts` fails while they differ. The stores
give users a new copy of the compiler only with a new version.

A new `version` in `package.json` on `main` publishes the extension:
[.github/workflows/vscode.yml](../../.github/workflows/vscode.yml) checks the repository, packs
`rooklang.vsix` and publishes it to each store that does not have this version yet, then tags the
commit `vscode-v0.1.1`. If one store fails, running the workflow again (Actions → VS Code extension
→ Run workflow) publishes to that store only.

Open VSX trusts the workflow itself (trusted publishing): on [open-vsx.org](https://open-vsx.org),
under Settings → Trusted Publishers, the namespace `Qwern9876r` registers GitHub Actions with the
owner `QWERN-9876r`, the repository `RookLang` and the workflow `vscode.yml`. Only an owner of the
namespace can do it, and Open VSX makes one of its creator when it approves the claim of the
namespace. Until then the workflow publishes with a token from Settings → Access Tokens in the
secret `OVSX_PAT` of the repository (Settings → Secrets and variables → Actions); once the workflow
is registered, the secret is deleted, since a token takes precedence over trusted publishing.

In the [Marketplace publisher dashboard](https://marketplace.visualstudio.com/manage/publishers/qwern9876r),
open Trusted Publishing → Create. Select GitHub Actions and set the owner to `QWERN-9876r`, the
repository to `RookLang` and the workflow to `vscode.yml`. Leave Environment blank. The workflow
publishes only from `main` with `vsce publish --oidc`. Microsoft issues a short-lived credential
for the publication.

To test the policy, run VS Code extension manually from `main` with “Check Marketplace OIDC
authentication without publishing” selected. The job checks the token exchange without uploading
a package.

By hand, a `.vsix` from `npm run vscode:package` can be uploaded on the same page of the
Marketplace, and `npx ovsx publish rooklang.vsix -p <token>` publishes it to Open VSX.
