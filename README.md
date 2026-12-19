# i18n-atlas

Local dashboard showing which translations each page uses, with all languages side by side. Results come from parsing the code with the TypeScript compiler: no AI, nothing to maintain by hand, same code = same output. It never runs or edits the app.

## Use in an app

1. `pnpm add -D link:../i18n-atlas` (path to this repo)
2. Add `i18n-atlas.config.json` next to `package.json`
3. `pnpm i18n-atlas` and open http://localhost:4400. It re-scans on every save.

`pnpm i18n-atlas scan` prints the same data as JSON.

## Config

Typed dictionaries, `t.home.title`:

```json
{
  "sourceLocale": "en",
  "messages": {
    "type": "typescript",
    "locales": {
      "en": { "file": "src/i18n/en.ts", "export": "en" },
      "ka": { "file": "src/i18n/ka.ts", "export": "ka" }
    }
  },
  "routes": { "type": "tanstack" }
}
```

JSON dictionaries, `t('home.title')` (i18next, next-intl and similar):

```json
{
  "sourceLocale": "en",
  "messages": {
    "type": "json",
    "path": "locales/{locale}/{ns}.json",
    "locales": ["en", "de"],
    "defaultNamespace": "common"
  },
  "routes": { "type": "manual", "pages": { "/": "src/pages/Home.tsx" } }
}
```

| Option | Default | |
| --- | --- | --- |
| `name` | folder name | Shown in the dashboard |
| `include` | `["src"]` | Folders that count as app code |
| `tsconfig` | `tsconfig.json` | |
| `port` | `4400` | `--port` overrides it |
| `preview` | off | See Preview |
| `routes.dir` | `src/routes` | TanStack only |
| `messages.functions` | `["t"]` | JSON only: translate function names |
| `messages.hooks` | `useTranslations`, `useTranslation`, `getTranslations`, `getTranslation` | JSON only: where a namespace is set |

## Preview

Shows the running app's real page in each selected language, side by side. Scrolling and navigation stay in sync, and hot reload works. Start the app, then open a page and choose Preview.

```json
"preview": { "url": "http://localhost:3000", "cookie": "locale" }
```

- `url`: the app's dev server. Local addresses only.
- `cookie`: name of the cookie holding the language.
- `path`: for apps with the language in the address, e.g. `/{locale}{path}` or `{path}?lang={locale}`.

Each language is served from its own host (`en.localhost`, `ka.localhost`), which passes requests on with that language set. If you are signed in to the app at `localhost` in the same browser, previews are signed in too. Actions in a preview are real: saving or deleting there changes the app's data.

## Limits

- A page lists every text it *can* show, including error and empty states.
- Keys picked at runtime appear as a group (`errors.*`). Fully dynamic `t(key)` calls are listed under All texts.
- Components passed around as data (registries, config objects) are followed only if the page's code refers to them.
- Text hardcoded in components is not reported.

## Develop

`pnpm dev` (compile on change), `pnpm test`.
