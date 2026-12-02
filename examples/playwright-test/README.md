# playwright-touch with Playwright Test

A small project that uses the package the way a real one would: an emulated phone, the switch for
exact scroll distances in the config, and four tests.

```sh
npm install
npx playwright install chromium
npm test
```

In your own project the dependency is `playwright-touch` from npm; here it points at this
repository, so build that first with `npm run build` in its root.
