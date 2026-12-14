# Rook DevTools для Firefox

[English](README.md)

Для сборки нужны Node 24 и зависимости репозитория.

```sh
npm run firefox:build
npm run firefox:package
```

Первая команда помещает распакованное расширение в `editors/firefox/dist`. Вторая
также создаёт версионный ZIP в `editors/firefox/release` с помощью утилиты `zip`.

В Firefox 140 или новее откройте `about:debugging#/runtime/this-firefox`, выберите
**Загрузить временное дополнение** и укажите `editors/firefox/dist/manifest.json`.
Откройте инструменты разработчика на странице с рантаймом разработки Rook и выберите
**Rook**. Для локальной проверки запустите `npm run site:dev` и откройте
**Examples → Catalog relay** по адресу, который напечатает Vite.

Временное дополнение выгружается при перезапуске Firefox. Для постоянной установки
в обычном Firefox расширению нужна подпись Mozilla. ZIP можно отправить в
[Firefox Add-ons](https://addons.mozilla.org/developers/).

См. [руководство по профайлеру](../chrome/README.ru.md) и
[политику конфиденциальности](../chrome/PRIVACY.ru.md).

В GitHub Releases ZIP для Firefox и Chrome публикуются вместе под тегом, например
`devtools-v0.1.0`. Для новой публикации увеличьте версию в общем
[манифесте расширения](../chrome/manifest.json) и отправьте изменения в `main`.
