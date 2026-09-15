# Building the profile pages

The React profile pages are pre-rendered to static HTML so content appears
immediately and search engines can read it without running JavaScript.

| Source (edit these)        | Generated (commit, don't edit)                     |
|----------------------------|----------------------------------------------------|
| `src/profile.html`         | `profile/index.html`, `MyProfile3p6r9o/index.html` |
| `src/upwork.html`          | `upwork3u6p9w/index.html`                          |
| `src/marketing-cloud.html` | `MarketingCloud3m6a9r/index.html`                  |

Each build also writes a hashed bundle to `assets/js/` that hydrates the page.

```bash
npm install
npm run build
```

The source pages still run on their own in a browser (via Babel standalone),
so you can open `src/*.html` from a local server to preview edits before
building. Keep render output independent of the browser (no `window`,
`localStorage` or dates that change between build and visit inside
components' render), or hydration will not match the pre-rendered HTML.
`index.html` and `meeting.html` are plain HTML and are not part of the build.
