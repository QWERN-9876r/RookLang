# Rook

[English](README.md) · **Русский**

[rooklang 1.2.0 — Вычисления при компиляции и собственные декораторы](CHANGELOG.ru.md#120)

[rooklang 1.1.1 — импорты, реэкспорты и автодополнение](CHANGELOG.ru.md#111)

[rooklang 1.1.0 — горутины, каналы, select и замеры](docs/concurrency-1.1.ru.md)

Язык с семантикой JavaScript, собственным синтаксисом, горутинами на настоящих потоках и статической
типизацией. Компилируется в читаемый JavaScript с маленькой библиотекой рантайма для каналов,
горутин и разметки (в планах — WebAssembly).

```go
async func square(jobs <-chan number, results chan<- number) {
    for n in jobs {
        results <- n * n
    }
}

const jobs = chan<number>(10)
const results = chan<number>()
go square(jobs, results)            // другой поток, одновременно с остальной программой
go square(jobs, results)

for let n = 1; n <= 4; n++ {
    jobs <- n
}
close(jobs)
for let i = 0; i < 4; i++ {
    console.log(<-results)
}
close(results)
```

- **Горутины и каналы.** `go f(x)` запускает функцию горутиной, на другом процессоре, а каналы,
  `select`, `after`, `tick` и `cancel` работают как в Go, а сигналы и `AbortSignal` тоже становятся
  каналами, `signal("SIGTERM")` и `done(request.signal)`; `go for i, v in pixels { ... }` делит
  массив между процессорами. Компилятор проверяет, что уходящее в другой поток можно туда
  скопировать, и предупреждает о канале, который никогда не закрывают; экземпляр `data class`
  уходит вместе с классом и методами.
- **Общие структуры.** Передайте именованную `struct` в `go`, и горутины смогут обновлять одни
  и те же типизированные данные. Изменения видны по исходной ссылке. Блокировки `rwMutex`
  защищают связанные записи и чтения. [Попробуйте демо прогресса импорта](https://rooklang.tech/ru/examples/shared-progress/).
- **Топики между вкладками.** `topic<CartEvent>("cart")` передаёт значения между вкладками сайта
  поверх `BroadcastChannel`: `cart <- e` отправляет и никого не ждёт, `for e in cart` принимает то,
  что шлют другие вкладки. В `Channel` и `Topic` лежит то, во что компилируются каналы и топики, по
  именам, и их закрытые нулевые значения `Channel.EMPTY` и `Topic.EMPTY`.
- **Синтаксис Rook.** `func`, тип после имени, несколько результатов, ошибки вторым значением
  (`try JSON.parse(text)` делает им то, что бросил JS), `defer`, один цикл `for`:

  ```go
  func divide(a, b number) (number, error) {
      if b == 0 {
          return 0, error("division by zero")
      }
      return a / b, null
  }
  ```

- **Статическая типизация с null-safety.** Значение типа `?User` нельзя использовать без проверки,
  `decode<User>(body)` во время работы сверяет с типом JSON, пришедший извне, а `make(User)` —
  значение типа, которое вычисляет компилятор: в JS не остаётся никаких типов.
- **Внутри — JavaScript.** Те же значения, классы и модули, любые JS-библиотеки; разметка создаёт
  настоящие DOM-элементы, а компоненты исчезают при компиляции.

[Программирование при компиляции](docs/comptime.ru.md) охватывает `comptime func`, блоки, типизированный `quote` и `comptime dec`. Браузерные компоненты автоматически используют `@dom`. В [примере с PixiJS](examples/pixi.rk) работают `@pixijs` и `Canvas`. Запустите его командой `npm run pixi:dev`.

Руководство с примерами и песочницей: <https://rooklang.tech/ru/>.
[Справочник языка](https://rooklang.tech/ru/reference/).
Спецификация: [docs/spec.ru.md](docs/spec.ru.md), [браузерные компоненты](docs/spec.ru.md#компоненты),
[структуры и общая память](docs/spec.ru.md#общие-структуры-в-горутинах),
[пример программы](examples/hello.rk).
Rook 1.0.0 уже выпущен. [Дорожная карта](docs/roadmap.ru.md) фиксирует этапы релиза;
[журнал изменений](CHANGELOG.ru.md) описывает версии.

См. [контракт совместимости 1.x](docs/spec.ru.md#совместимость-в-1x) и
[переход с 0.8.0](CHANGELOG.ru.md#переход-с-080).

## Установка

Нужен Node.js ≥ 24 или [Bun](#bun).

```sh
npm install rooklang
npx rook init my-app                 # шаблон проекта Vite, Vitest и VS Code
npx rook fmt src                     # форматировать исходники Rook
npx rook fmt --check src             # проверить форматирование в CI
npx rook build app.rk                # app.js рядом с исходником
npx rook build src --out-dir dist       # все модули папки
npx rook check src                    # проверить папку и её импорты в CI
npx rook run app.rk                  # скомпилировать и запустить
npx rook run --watch app.rk          # и запускать снова, когда меняется его файл
```

В пустой папке запускайте `npx --package rooklang rook init`. Если вызвать `npm run rook -- init` из подпапки
этого репозитория, проект создастся в этой подпапке. В созданном проекте выполните
`npm install`, затем `npm run dev` для разработки или `npm run build` для сборки Vite в `dist/`.

Prettier может форматировать файлы `.rk` с помощью парсера Rook. Установите Prettier в проект:

```sh
npm install --save-dev prettier
```

Затем добавьте плагин в конфигурацию:

```json
{ "plugins": ["rooklang/prettier"] }
```

Затем запустите `npx prettier --write "src/**/*.rk"`. Плагин учитывает настройку разметки пакета,
а также параметры отступов и кавычек из Prettier.

Скомпилированный код импортирует то, что нужно каналам, горутинам и разметке, из
`rooklang/runtime`, поэтому пакет — зависимость проекта, а не только его сборки.

Компилятор по умолчанию использует объявления TypeScript для стандартной библиотеки и DOM.

Из кода компилятор подключается как `import { compile } from 'rooklang'`. Ещё в пакете есть
плагин для [Vite](#vite) — `rooklang/vite`, — плагин для [Bun](#bun) — `rooklang/bun` — и
`rooklang/browser`: компилятор без
компилятора TypeScript, для работы в браузере, как в песочнице сайта; импорты там не проверяются
по типам.

## Разработка

Node.js ≥ 24 (`nvm use`). Компилятор написан на TypeScript, Node запускает `.ts`-файлы напрямую,
поэтому отдельная сборка для разработки не нужна: команды ниже запускают компилятор из `src/`.
`dist/` собирается только для npm-пакета.

`npm install` ставит и pre-commit хук, который форматирует застейдженные файлы: ESLint добавляет
пустые строки между операторами, которые Prettier сохраняет, но сам не добавляет, затем
форматирует Prettier. Форматируется только застейдженная версия, так что незастейдженные правки
в коммит не попадают.

## Команды

| Команда                           | Что делает                                               |
| --------------------------------- | -------------------------------------------------------- |
| `npm run rook -- build file.rk`   | Скомпилировать в `file.js` вместе с импортируемыми `.rk` |
| `npm run rook -- run file.rk`     | Скомпилировать и запустить                               |
| `npm run rook -- tokens file.rk`  | Показать токены лексера                                  |
| `npm run rook -- ast file.rk`     | Показать синтаксическое дерево                           |
| `npm test` / `npm run test:watch` | Тесты (Vitest)                                           |
| `npm run typecheck`               | Проверка типов                                           |
| `npm run lint` / `npm run format` | ESLint / Prettier с пустыми строками от ESLint           |
| `npm run check`                   | Всё сразу — типы, линт, формат, тесты                    |
| `npm run build`                   | Собрать npm-пакет в `dist/`                              |
| `npm run vscode:install`          | Собрать и установить расширение для VS Code              |
| `npm run vscode:package`          | Упаковать расширение для VS Code в `rooklang.vsix`       |

Опции `build`: `--out-dir dir` — писать `.js` и `.d.ts` в отдельную папку, `--stdout` — вывести
JS одного файла в консоль, `--no-check` — без проверки типов, `--no-source-map` — без source maps
(`app.js.map`, по умолчанию рядом с каждым `.js`). `--markup` и `--no-markup` включают или
выключают разметку и компоненты для всех файлов (и в `run`); по умолчанию они выключены, а пакет
включает их в своём `package.json`: `"rook": { "markup": true }`. `run --watch` останавливает
программу через `SIGTERM` и запускает её заново при изменении `.rk`-файла, CSS-модуля или
входных файлов проверки типов. К ним относятся декларации и `tsconfig.json`, включая
унаследованные конфигурации.
В монорепозитории общие декларации и конфигурации могут лежать за пределами пакета. Watch-режим
реагирует на их удаление и повторное создание.

## Релизы

Релиз — это новая версия в `package.json` в `main`. Обновите манифест и lock-файл командой
`npm version <версия> --no-git-tag-version` и откройте pull request. [Проверки релиза](.github/workflows/release-check.yml)
запускают тесты, собирают сайт и VSIX, устанавливают npm-пакет в новый проект и запускают
браузерные бенчмарки.

При пуше в `main` [Publish](.github/workflows/publish.yml) повторяет проверки на коммите релиза.
Если версия новая, workflow публикует пакет в npm, ставит тег и запускает сборку сайта для
того же коммита.

## VS Code

В [editors/vscode/](editors/vscode/) лежит расширение для файлов `.rk`: подсветка кода, типов и
разметки, ошибки прямо при наборе и автодополнение имён, членов, типов, тегов и атрибутов — от
языкового сервера с компилятором. Оно называется «Rook Language» и есть в
[Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=Qwern9876r.rooklang) и в [Open VSX](https://open-vsx.org/extension/Qwern9876r/rooklang).
`npm run vscode:install` собирает его из исходников и устанавливает через `code`; как с ним
работать — в [editors/vscode/DEVELOPMENT.ru.md](editors/vscode/DEVELOPMENT.ru.md).

Релиз расширения — это новая `version` в `editors/vscode/package.json` в `main`: workflow
[.github/workflows/vscode.yml](.github/workflows/vscode.yml) видит, что в магазине такой версии ещё
нет, запускает проверки релиза, публикует расширение в Marketplace и Open VSX и ставит на коммит тег
`vscode-v0.1.1`. Как настроены магазины — в
[editors/vscode/DEVELOPMENT.ru.md](editors/vscode/DEVELOPMENT.ru.md#публикация).

## Сайт с документацией

В В [site/](site/) находятся английская и русская версии сайта Rook. Руководство состоит из
самостоятельных глав с запускаемыми примерами. Страница «Примеры» показывает полные программы,
а песочница работает как небольшая IDE. Полный справочник собирается в HTML и Markdown из [docs/](docs/).

Автоматические клиенты могут получить оглавление по `/llms.txt` или `/ru/llms.txt`, а полный
справочник по `/llms-full.txt` или `/ru/llms-full.txt`. Каждая глава справочника также
доступна как `index.md` рядом с HTML.

- [site/src/en/](site/src/en/) и [site/src/ru/](site/src/ru/) — входной модуль каждой страницы
  (`home.rk`, `docs.rk`, `playground.rk`), тексты (`strings.rk`, `home-strings.rk`) и разделы
  руководства, перечисленные в `guide.rk`;
- [site/src/home/](site/src/home/), [site/src/docs/](site/src/docs/) и
  [site/src/playground/](site/src/playground/) — три страницы; руководство показывает по одному
  разделу, выбранному хешем адреса, и умеет искать; [site/src/layout/](site/src/layout/) — шапка
  и подвал;
- [packages/rook-ui/](packages/rook-ui/) — RookUI, набор компонентов и тёмная тема, на которых построены страницы;
- [site/examples/](site/examples/) и [site/examples/ru/](site/examples/ru/) — примеры кода; тесты
  проверяют, что все они компилируются и что у каждого есть перевод;
- [site/src/i18n.rk](site/src/i18n.rk) — язык страницы и тексты вокруг руководства;
- [site/src/example.rk](site/src/example.rk) и [site/src/sandbox.rk](site/src/sandbox.rk) — пример
  с вкладками, компиляция и запуск кода на странице;
- [site/src/highlight.rk](site/src/highlight.rk) — подсветка кода лексером компилятора;
- [site/src/editor/](site/src/editor/) — редактор песочницы, тот же, что в VS Code (Monaco), с
  грамматикой расширения VS Code, ошибками компилятора прямо в коде и его автодополнением;
  TypeScript для браузера, проверяется по [site/tsconfig.json](site/tsconfig.json);
- [site/server/main.rk](site/server/main.rk) — статический сервер на серверных компонентах с логом через декоратор.

Сайт собирает Vite ([vite.config.ts](vite.config.ts)): `.rk`-модули компилирует плагин
[src/integrations/vite.ts](src/integrations/vite.ts) с проверкой типов, компилятор для песочницы берётся прямо из
[src/browser.ts](src/browser.ts), а код примеров попадает в бандл из модулей
`virtual:examples/en` и `virtual:examples/ru`. Компилятор вынесен в отдельный чанк, его загружает
[site/src/compiler.ts](site/src/compiler.ts) при первом запуске, при открытии вкладки JavaScript и
в песочнице: самим страницам нужен только лексер для подсветки. Редактор песочницы, около 3,5 МБ,
загружает только песочница; до этого и на сенсорных экранах у неё свой textarea. Шрифты Geist и
Geist Mono идут вместе с сайтом из npm ([site/src/fonts.css](site/src/fonts.css)).

```sh
npm run site:dev    # сервер разработки Vite: изменения видны сразу
npm run site        # собирает сайт в site/dist и запускает site/server/main.rk на http://localhost:3000
```

## Vite

Плагин `rooklang/vite` ([src/integrations/vite.ts](src/integrations/vite.ts)) подключает Rook к любому проекту на
Vite:

```ts
import { defineConfig } from 'vite'
import { rook } from 'rooklang/vite'

export default defineConfig({ plugins: [rook()] })
```

После этого `.rk`-файлы можно импортировать из JS, TS и других `.rk`-модулей. Ошибки типов
останавливают сборку, а в режиме разработки показываются поверх страницы. Разметка и компоненты по
умолчанию выключены, поэтому `.rk`-модули подходят приложению на React, Svelte или Vue как
есть; включить их можно через `"rook": { "markup": true }` в `package.json` или
`rook({ markup: true })`.

`vite build` выпускает `src/app.d.rk.ts` для `src/app.rk` внутри `build.outDir`. Для импортов из
`src` включите `allowArbitraryExtensions` и укажите `rootDirs` со значением `["src", "dist/src"]`,
если используете стандартный каталог вывода. Эти настройки уже включает `rook init`.
Генерация деклараций отключается через `rook({ declarations: false })`.

В Chrome DevTools откройте Performance, включите **Show custom tracks** и запишите запуск.
Группа дорожек **Rook** показывает время в очереди, работу горутин в воркере и переход
в поток-владелец при отсутствии общей памяти. В выбранной записи видны строка исходника и
результат выполнения. Vite включает дорожки на сервере разработки и в dev-сборках.
Сборка `vite build --mode development` включает рантайм разработки.
`rook({ profile: false })` выключает профилирование в режиме разработки.

[Расширение Rook DevTools](editors/chrome/README.ru.md) записывает общую память, горутины,
каналы и мьютексы в отдельной вкладке Chrome. Используйте приложение в режиме разработки
Vite или запустите браузерную точку входа командой `rook dev app.rk`. Расширение собирается
командой `npm run chrome:build`.

## Webpack

Плагин `rooklang/webpack` добавляет `.rk`-модули в сборку webpack 5:

```js
import { rook } from 'rooklang/webpack'

export default {
  entry: './src/main.rk',
  plugins: [rook()],
}
```

По умолчанию плагин проверяет типы и выпускает декларации `.d.rk.ts` в `output.path`, сохраняя
пути исходников относительно контекста webpack. Проверку типов можно отключить через
`rook({ typeCheck: false })`, а генерацию деклараций через `rook({ declarations: false })`.
Разметка и компоненты настраиваются ближайшим `package.json` или включаются для всех файлов через
`rook({ markup: true })`. Горутины собираются в worker-чанки. Стили компонентов применяются
runtime Rook, а не выделяются в отдельный CSS-файл.

В watch-режиме webpack пересобирает Rook-модуль при изменении деклараций или настроек
TypeScript, использованных при его проверке, включая общие файлы за пределами пакета.
Эти зависимости отслеживаются и после ошибки типов или удаления файла.

### Тесты

Vitest запускает тесты на Rook через плагин `rooklang/vite`. Шаблон `rook init` уже
включает поиск файлов `.test.rk` и `.spec.rk` и добавляет тест для счётчика.
В существующем проекте добавьте маску Rook к стандартным маскам Vitest.

```ts
// vite.config.ts or vitest.config.ts
import { defaultInclude, defineConfig } from 'vitest/config'
import { rook } from 'rooklang/vite'

export default defineConfig({
  plugins: [rook()],
  test: { include: [...defaultInclude, '**/*.{test,spec}.rk'] },
})
```

```go
// math.test.rk
import { expect, it } from "vitest"
import { add } from "./math.rk"

it("adds", () => {
    expect(add(1, 2)).toBe(3)
})
```

В тестах горутины работают в потоках Node. Поток загружает `.rk`-модули загрузчиком `rook run`.

## Bun

Rook работает и в Bun: `bun add rooklang`, потом `bunx rook build app.rk` или `bunx rook run
app.rk`. Под рантаймом Bun, `bun --bun rook run app.rk`, программа выполняется в Bun.

Чтобы Bun сам загружал `.rk`-модули, плагин `rooklang/bun` подключают заранее в `bunfig.toml`:

```toml
preload = ["rooklang/bun/register"]

[test]
preload = ["rooklang/bun/register"]
```

Тогда `bun app.rk` запускает модуль, TypeScript импортирует `.rk`-модули, `bun --watch` и
`bun --hot` следят за ними, а `bun test` запускает их тесты; горутины там тоже работают. Сам плагин —
`import { rook } from 'rooklang/bun'`, для `Bun.plugin(rook())` или
`Bun.build({ plugins: [rook()] })`; в бандле `Bun.build` воркеров `go` пока быть не может, поэтому
такой код собирают `rook build` или Vite.

```ts
// math.test.ts
import { expect, test } from 'bun:test'
import { add } from './math.rk'

test('adds', () => expect(add(1, 2)).toBe(3))
```

## Соглашения

- Импорты пишутся с расширением `.ts` (`import { x } from './lexer.ts'`).
- Только «стираемый» синтаксис TS: вместо `enum` — union-типы строк или `as const`-объекты.
- Тексты для людей — сначала на английском (README, документация, сайт, примеры, комментарии);
  русские версии лежат рядом: `README.ru.md`, `docs/*.ru.md`, `site/examples/ru/`.
