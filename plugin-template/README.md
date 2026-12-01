# Plugin template

Copied by `npm run plugin:new <id>`, which renames `my-plugin` / `My Plugin`.
A small working example: bookmarks the current moment of the playing track
(audio, storage, toast), with a test.

- `manifest.json`: id, name, version, permissions
- `index.tsx`: `registerPlugin(...)`
- `View.tsx`: the page
- `bookmarks.ts`: pure logic
- `View.test.tsx`: vitest, using `@gutemusik/sdk/testing`

Build: `npm run plugin:build <dir>`. Guide: [PLUGINS.md](../PLUGINS.md).
