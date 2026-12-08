# Search visibility for Rook

**English** · [Русский](SEARCH.ru.md)

Rook's search entry points are its English and Russian home pages, interactive guide, technical
reference, runnable examples and playground. The website, npm package `rooklang` and GitHub
repository identify the same language. The public website uses `https://rooklang.tech/`.

## What to verify on each release

1. Run `npm run check` and `npm run site:build`. Check the generated sitemap and representative
   HTML for both locales. For every sitemap URL, expect one existing HTML page, a self-referencing
   canonical, reciprocal `en` and `ru` alternates, a descriptive title and primary content in
   `main`. On pages with a locale fallback, `x-default` points to the English equivalent.
2. After an authorized deployment, test the root, `robots.txt`, `sitemap.xml`, a guide section,
   an example, a reference chapter, the playground and the corresponding Russian URLs. Check
   HTTP status, canonical, HTML language and main heading using the response HTML. Test an
   unknown path for a 404 and one old GitHub Pages deep link for a permanent redirect to its
   equivalent on the custom domain. Compare source HTML with the rendered page.
3. Keep the sitemap limited to preferred HTML URLs. Send users to the same URLs with ordinary
   links. Keep Markdown and the two `llms.txt` indexes linked from the reference. If a section
   moves, update links in both locales and redirect any previously published URL when hosting
   supports it. Add sitemap `lastmod` only if it can reflect meaningful changes per URL.
4. Inspect the new version of priority URLs in Google Search Console. Compare the indexed and
   live views and the declared and Google-selected canonicals. Use the sitemap for discovery and
   individual indexing requests for a small number of important updates.

On 7 December 2026 the public robots file and 174-URL sitemap returned 200. The old GitHub Pages
goroutines URL returned a 301 to the corresponding custom-domain URL. The deployed English home
page and both playground pages returned empty body markup. The local changes address these
pages and replace links to the missing shared-memory reference with its current chapter.

[Google technical requirements](https://developers.google.com/search/docs/essentials/technical) ·
[Sitemaps](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap) ·
[URL Inspection](https://support.google.com/webmasters/answer/9012289) ·
[Localized pages](https://developers.google.com/search/docs/specialty/international/localized-versions)

## Which page should answer each question

| Reader question                                                  | Preferred landing page                                                          | What to keep close to the answer                                                                            |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| What is Rook and how do I install it?                            | Home and installation guide                                                     | JavaScript semantics, Go-style syntax, static types, package name and a verified install command            |
| Do goroutines run in parallel?                                   | Guide sections on goroutines and channels                                       | Minimal example, expected result and the worker model, with the exact behavior in the concurrency reference |
| When does a structure become shared?                             | Guide on structures and the shared-structures subsection of the classes chapter | Field types, direct argument and return rules, locking and behavior without cross-origin isolation          |
| What does the compiler generate?                                 | A runnable example and its JavaScript comparison                                | The task, both implementations, observable output and relevant runtime constraints                          |
| How do Rook modules use JavaScript packages or TypeScript types? | Modules and adoption guides                                                     | Supported environments, a working integration and any limit of the browser compiler                         |
| Can I try Rook in a browser?                                     | Playground                                                                      | What the editor can run and show, a link to the documentation and a shareable example                       |

Give each section a recognizable heading and put the answer and its assumptions in visible text
near the example. Guide pages teach a task, reference pages specify behavior, and examples
demonstrate a result. Link across them and keep translations equivalent. For performance claims,
link the benchmark and record the Rook version and environment. Keep experimental status visible
in HTML and Markdown. Use Search Console queries to decide which topics to expand.
[Helpful content guidance](https://developers.google.com/search/docs/fundamentals/creating-helpful-content)

## Search and AI services

| Service                                  | Access and discovery                                                                                                                                                                | Measurement                                                                                                         |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Google Search and AI Overviews / AI Mode | Verify the domain, submit the sitemap, allow Googlebot and keep key pages eligible for snippets. Check the Search generative AI setting.                                            | Search Console Indexing, URL Inspection, Performance and Generative AI performance when available.                  |
| Bing and Copilot                         | Verify the site in Bing Webmaster Tools, submit the same sitemap and allow Bingbot. Keep citation-limiting directives off the pages intended for answers.                           | URL Inspection, Search Performance and AI Performance for cited pages.                                              |
| Yandex Search and answers with Alice     | Verify the site in Yandex Webmaster, submit the sitemap, allow Yandex indexing and keep the YandexAdditional rules compatible with inclusion in AI answers.                         | Site diagnostics, pages in search, crawl statistics and queries for the Russian locale.                             |
| ChatGPT, Claude and Perplexity search    | Keep the technical pages available to `OAI-SearchBot`, `Claude-SearchBot` and `PerplexityBot`. Keep the original text, examples and anchors usable by a reader opening a cited URL. | Test repeatable EN and RU questions in search-enabled modes. Record cited URL, factual accuracy, language and date. |

The current wildcard rule permits crawling. Decisions on use for model training are independent
publisher settings. If Rook elects to change that policy, evaluate `GPTBot`, `ClaudeBot` and
`Google-Extended` separately from search access. Google's AI search uses indexed pages and its
Search Console setting. Rook's Markdown exports and `llms.txt` offer direct links to source
material for tools that choose to consume them.

IndexNow is an optional release integration for Bing and Yandex. If enabled, host a verification
key, compare the released page inventory and substantive content to the previous deployment,
and submit added, changed or removed URLs after deployment succeeds. A successful response
confirms receipt. The sitemap and webmaster reports remain the basis for checking indexing.

[Google AI search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) ·
[Google-Extended](https://developers.google.com/crawling/docs/google-extended) ·
[Bing guidelines](https://www.bing.com/webmasters/help/webmaster-guidelines-30fba23a) ·
[Bing AI Performance](https://www.bing.com/webmasters/help/ai-performance-9f8e7d6c) ·
[Yandex AI answers](https://yandex.ru/support/webmaster/ru/search-appearance/fast) ·
[IndexNow](https://www.indexnow.org/documentation) ·
[OpenAI crawlers](https://developers.openai.com/api/docs/bots) ·
[Claude crawlers](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler) ·
[Perplexity crawlers](https://docs.perplexity.ai/docs/resources/perplexity-crawlers)

## Release configuration

`npm run site:build` now validates the source HTML of every sitemap entry in Chrome without
running its scripts. The build checks canonicals, language pairs, titles, descriptions, written
content, link targets and reference anchors. It produces `search-manifest.json` with a digest of
the significant content at each URL. Each example catalog has an independent canonical URL.
Section links keep the document head in sync as the guide or example changes.

After deployment, the Pages workflow matches the published manifest to the build and compares the
source HTML of every sitemap URL with its content digest. It also checks AI exports in both
languages, robots.txt, a missing route and the old GitHub Pages redirect.

Pages deploys automatically after a push to `main` passes the build and tests. When the package
version changes, Publish dispatches Pages after the npm release. Pages also supports manual dispatch.

Set repository variables for the services the maintainer wants to connect:

| GitHub Actions variable    | Value                                                                                                       |
| -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `ROOK_GOOGLE_VERIFICATION` | Google HTML-tag token for the HTTPS URL-prefix property. A Domain property uses DNS verification.           |
| `ROOK_BING_VERIFICATION`   | Content of the Bing verification meta tag. Bing also supports importing a verified Search Console property. |
| `ROOK_YANDEX_VERIFICATION` | Content of the Yandex verification meta tag.                                                                |
| `ROOK_INDEXNOW_KEY`        | An IndexNow verification key. The build publishes the protocol's public key file.                           |

Complete ownership verification in each console after the authorized release, then submit
`https://rooklang.tech/sitemap.xml` in each console. For Google, review Search generative AI and
the live inspection of the URLs below. Bing AI Performance and Search Console reports require
access to the verified properties. IndexNow does not replace these steps.

With the IndexNow variable set, the workflow saves the previous manifest as the
`rook-search-previous` artifact before deploy. Run retries use that same snapshot to preserve
the list of changes. The workflow sends the difference after publication passes the search checks.
The first release without a prior manifest reports the current URLs. An equivalent release
sends zero URLs. To repeat a failed notification outside the workflow, download that artifact and use
`node scripts/search-release.ts verify <published-manifest-sha256> <previous-manifest-file>`
and the configured key. The command rechecks the published pages first.

## Questions for a repeatable AI check

Run the same set in search-enabled modes for both languages. Log the service, mode, date,
answer language, the exact cited URL, and whether the answer supports the listed claim.

| EN / RU question                                                                                           | Primary evidence to check                                                                                                   |
| ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| How do I install the Rook language? / Как установить язык Rook?                                            | Home and Tools, npm package `rooklang` and the supported runtime                                                            |
| Do Rook goroutines run in parallel in a browser? / Выполняются ли горутины Rook параллельно в браузере?    | Goroutines and Concurrency, Web Workers for CPU-bound work and the difference from async I/O                                |
| When does a Rook struct become shared? / Когда структура Rook становится общей?                            | Classes → Shared structures in goroutines, the direct argument and sole-result rules and the fallback without shared memory |
| Can I use Rook in an existing Vite project? / Можно ли использовать Rook в существующем проекте Vite?      | Adoption, `rooklang/vite`, import of `.rk` modules and type-declaration limits                                              |
| Where can I compare Rook with handwritten JavaScript? / Где сравнить Rook с написанным вручную JavaScript? | Examples catalog and the cited individual example                                                                           |

## Baseline and follow-up

A mobile Chrome reload of the published site on 7 December 2026 used a 390 px viewport,
Slow 4G and 4× CPU slowdown. Observed LCP was 0.57 s on the home page, 0.54 s on the
goroutines guide and 0.23 s in the playground. CLS was 0.00 in each trace. Each result
is a single reload. The trace reported no page-level CrUX data and did not measure INP.

- Record whether the home page and one guide, reference and example URL per language are indexed
  under the expected canonical. Record issues with snippets and crawled HTML alongside the date.
- Use comparable 28-day periods for visibility. Observe impressions, clicks and CTR by URL and
  query. Separate brand queries such as `rooklang` from questions about JavaScript concurrency,
  shared structures and adoption. Observe Russian and English pages independently.
- Measure mobile LCP, INP and CLS for the home page, guide and playground. Start from field data
  when available. Use a repeatable lab run to investigate render delays, modules, fonts or
  interaction long tasks. The good thresholds are 2.5 s, 200 ms and 0.1 at p75.
- For AI answers, start with the question set above. Record whether the service cites a Rook URL
  and whether the answer matches the current stable behavior and experimental status. Compare
  runs with similar settings. Investigate changes in citations alongside changes to the site and the service.
- Evaluate a standalone examples index if search data or navigation tests show a need for a
  catalog landing page. Keep exact example URLs available and measure them independently.

[Search Performance](https://support.google.com/webmasters/answer/7576553) ·
[Google AI performance](https://support.google.com/webmasters/answer/16984139) ·
[Core Web Vitals](https://developers.google.com/search/docs/appearance/core-web-vitals)
