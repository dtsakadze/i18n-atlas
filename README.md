# i18n-atlas

See which translations each page of your app uses, where each one appears, and how the languages compare. Runs as a local dashboard that updates every time you save.

![The cart page of the example app, with its texts in English and German](docs/page.jpg)

- **Per page.** Every text a page can show, grouped by component, with the element and line it lands on.
- **Or per component.** Switch the sidebar to components to go through shared texts once, with the pages that show each one. **Show on page** opens a real page and outlines the component in every language. In React development builds the match is exact; elsewhere it goes by the component's texts. The eye icon next to each text does the same for that text. Anything not on screen (dialogs, errors, signed-in parts) is listed but can't be outlined.
- **Side by side.** All languages next to each other. Show or hide any of them.
- **Problems found for you.** Missing, empty and unused texts, keys that don't exist, variables that differ between languages.
- **Live preview.** Your real running page in several languages at once, scrolling and navigating together.
- **Edit in place.** Click a text in the preview, change it in any language, and it's saved to your translation files.
- **Review what's new.** See which texts you haven't approved yet, or that changed since you did. Handy when AI writes them.
- **Nothing to maintain.** Results come from reading your code with the TypeScript compiler. No AI, no manual mapping of texts to pages, and the same code always gives the same result.

Scanning never runs your app's code, and nothing is written unless you save or approve a text.

> Early version: no releases yet, and config options may still change.

## Try the example

```bash
git clone https://github.com/dtsakadze/i18n-atlas.git
cd i18n-atlas
pnpm install
pnpm example
```

Open http://localhost:4410. The code is in [`examples/shop`](examples/shop). It has three mistakes to find: a missing German text, a German text that drops the order number, and a text nothing uses.

![The order page, showing a missing translation and a text with different variables](docs/issues.jpg)

## Add it to your app

You need Node 22 or newer, and a `tsconfig.json`.

**1. Install**

```bash
pnpm add -D github:dtsakadze/i18n-atlas
```

There are no versions yet, so this takes the latest commit. Run it again to update.

**2. Add `i18n-atlas.config.json`** next to your `package.json`. For JSON translations used as `t('home.title')`:

```json
{
  "sourceLocale": "en",
  "messages": {
    "type": "json",
    "path": "locales/{locale}.json",
    "locales": ["en", "de"]
  },
  "routes": {
    "type": "manual",
    "pages": {
      "/": "src/pages/Home.tsx",
      "/cart": "src/pages/Cart.tsx"
    }
  }
}
```

**3. Start it**

```bash
pnpm i18n-atlas
```

Open http://localhost:4400 and keep it open while you work.

## What works with what

| | Supported |
| --- | --- |
| Code | TypeScript and JSX. Plain JavaScript if `allowJs` is on in your tsconfig. Not `.vue` or `.svelte` files. |
| Translations | JSON files with `t('key')` (i18next, next-intl and similar), or typed objects used as `t.home.title` |
| Pages | Found automatically with TanStack Router and Start. Listed in the config for any other router. |
| Preview | Any app with a local dev server that picks its language from a cookie or the address |

## Config

### Translations in JSON files

```json
"messages": {
  "type": "json",
  "path": "locales/{locale}/{ns}.json",
  "locales": ["en", "de"],
  "defaultNamespace": "common"
}
```

- `path`: where the files are. `{ns}` is for one file per namespace; leave it out if each language is one file.
- `defaultNamespace`: used when a key names no namespace. Only with `{ns}`.
- `functions`: names of your translate functions. Default `["t"]`.
- `hooks`: functions that set a namespace, as in `useTranslations('home')`. Default `["useTranslations", "useTranslation", "getTranslations", "getTranslation"]`.

Understood in code: `t('a.b')`, `t('ns:a.b')`, `` t(`status.${x}`) ``, `t.rich('a')`, `<Trans i18nKey="a" />`, and i18next plurals (`items_one`, `items_other`).

### Translations as typed objects

```ts
// src/i18n/en.ts
export const en = {
  home: { title: 'Home', hello: (name: string) => `Hello ${name}` },
}
```

```json
"messages": {
  "type": "typescript",
  "locales": {
    "en": { "file": "src/i18n/en.ts", "export": "en" },
    "de": { "file": "src/i18n/de.ts", "export": "de" }
  }
}
```

How `t` reaches your components doesn't matter: types are followed through hooks, props and helper functions. Texts written as functions appear as `Hello {name}`, with one line per outcome if they contain a condition.

### Pages

TanStack Router or Start, with layouts included:

```json
"routes": { "type": "tanstack", "dir": "src/routes" }
```

Any other router, as page address and entry file:

```json
"routes": { "type": "manual", "pages": { "/": "src/pages/Home.tsx" } }
```

### Preview

```json
"preview": { "url": "http://localhost:3000", "cookie": "locale" }
```

- `url`: your dev server. Local addresses only.
- `cookie`: name of the cookie that holds the language.
- `path`: for apps with the language in the address, such as `"/{locale}{path}"` or `"{path}?lang={locale}"`.

Start your app, open a page in the dashboard and choose **Preview**. Pages with a variable part, such as `/orders/:id`, ask for a real address once.

Each language is served from its own local address (`en.localhost`, `de.localhost`) that passes requests on to your app with that language set. If you are signed in to your app at `localhost` in the same browser, previews are signed in too.

**Previews are your real app.** Saving or deleting something there changes your development data.

### Editing texts

In the **Texts** tab, click any text to edit it in place, in every shown language. In the preview, choose **Edit texts** and click a text on the page. Save writes to the translation files, changing only that text and keeping the rest of the file as it is. Your app's hot reload then shows the result. If your app doesn't hot reload translations, press Reload.

- Parts in braces, such as `{name}`, are filled in by the app. Keep them where the value should go.
- In the preview, texts are found by what's on screen. If several could match, you choose which one to edit.
- If a text is used in more than one place, the panel says where else it will change.
- Texts assembled by code, such as `'a' + b`, and missing translations can't be edited here. Change those in the file.

### Reviewing texts

The dashboard asks once whether to keep track of reviews. **Review them all** starts with every text unreviewed. **Only new and changed ones** approves everything as it is now.

- The tick next to each text approves it, per language. **To review** shows what's left, and **Approve all shown** approves everything on screen.
- If an approved text changes, it comes back for review with its old wording.
- If the source language changes, its translations come back too.
- Saving a text in the dashboard approves it.

Approved texts are kept in `i18n-atlas.reviewed.json`. Commit it to share reviews with your team. Your app never loads it, and it needs no flags in your translation files. If AI works in your project, tell it to leave this file alone. To stop tracking reviews, delete the file.

### Everything else

| Option | Default | |
| --- | --- | --- |
| `sourceLocale` | required | The language others are compared with |
| `name` | folder name | Shown in the dashboard |
| `include` | `["src"]` | Folders that count as app code |
| `tsconfig` | `"tsconfig.json"` | |
| `port` | `4400` | |

## Commands

| | |
| --- | --- |
| `i18n-atlas` | Start the dashboard and re-scan on every save |
| `i18n-atlas --port 5000` | Use another port |
| `i18n-atlas scan` | Print the full result as JSON, for scripts |

## How it works

1. Reads the translation files as syntax, without running them.
2. Finds every place a translation is used, and works out which key it means from the types.
3. Starts at each page and follows what it uses, declaration by declaration. Importing one component from a file doesn't pull in the file's other components.

## Limits

- A page lists every text it *can* show, including error and empty states.
- When a key is picked at runtime, all the keys it could be are listed as a group. If nothing is known about it, as in `t(key)`, the call is listed under All texts.
- Components a page only reaches through data, such as a registry, are found only if the page's code refers to that data.
- Text written directly in components, without a translation, isn't reported.
- With `manual` routes, shared layouts aren't added to pages automatically.

## Development

```bash
pnpm install
pnpm dev      # compile on change
pnpm test     # also compiles
```

`dist/` is committed so the package installs straight from GitHub, without a build step. Commit it together with changes in `src/`.

| | |
| --- | --- |
| `src/messages.ts` | Reads translation files |
| `src/usages.ts` | Finds where translations are used |
| `src/pages.ts` | Finds pages and what they can reach |
| `src/preview.ts` | Serves the app once per language |
| `src/edit.ts` | Writes edited texts back into the files |
| `src/review.ts` | Remembers approved texts and spots changes |
| `ui/` | The dashboard, plain JavaScript with no build step |

## License

[MIT](LICENSE)
