# playwright-touch

Real touch for browser tests: tap, double tap, swipe, fling, drag, long press, pinch and rotate,
plus measurements taken on the device itself.

Playwright's own touchscreen can tap and nothing else. This package sends the rest through the
browser's touch input, so the page receives trusted touch events and the browser itself works out
scrolling, momentum and zoom.

| Chrome, emulated phone | Safari, iPhone simulator |
| --- | --- |
| ![A swipe, a fling, a drag and a pinch in an emulated phone](docs/demo.gif) | ![The same gestures in Safari in an iPhone simulator](docs/demo-safari.gif) |

| Where | How it gets there | Needs |
| --- | --- | --- |
| Chrome, emulated phone | Playwright | nothing else |
| Chrome on a real Android phone | Playwright over a USB cable | `adb` |
| Safari in an iPhone simulator | Safari's Web Inspector, spoken by this package | Xcode, and WebDriverAgent or idb |
| Safari on a real iPhone | The same Web Inspector, over USB | Xcode, and WebDriverAgent signed for the phone |

The same script runs in all four.

Not affiliated with Microsoft or the Playwright team.

## Install

```sh
npm install --save-dev playwright-touch
```

It works with `@playwright/test`, `playwright` and `playwright-core`, version 1.40 or newer, on Node.js 22 or newer. Through
Playwright it drives Chromium-based browsers only; Safari is reached without Playwright.

## Try it in a minute

Save this as `touch.spec.ts` in a project that has `@playwright/test`, and run
`npx playwright test touch.spec.ts`. It needs no site of its own.

```ts
import { test, expect, devices } from '@playwright/test';
import { fling, swipe, tap } from 'playwright-touch';

test.use({ ...devices['Pixel 7'] });

test('a swipe stops, a fling carries on', async ({ page }) => {
  await page.setContent(`
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <button id="more" style="width:100%;height:64px">More</button>
    <div style="height:20000px;background:linear-gradient(#fff,#99b)"></div>
    <script>document.getElementById('more').onclick = () => document.title = 'tapped'</script>`);

  await tap(page.locator('#more'));
  await expect(page).toHaveTitle('tapped');

  await swipe(page, { direction: 'up', distance: 300 });
  await page.waitForTimeout(500);
  const afterSwipe = await page.evaluate(() => scrollY);
  expect(afterSwipe).toBeGreaterThan(250);
  expect(afterSwipe).toBeLessThan(320);

  await fling(page, { direction: 'up', distance: 300 });
  await page.waitForTimeout(2500);
  expect(await page.evaluate(() => scrollY) - afterSwipe).toBeGreaterThan(600);
});
```

## From the command line

```sh
npx playwright-touch report https://example.com --tap '#menu'
npx playwright-touch fits https://example.com https://example.com/pricing
```

`report` visits the address cold on every device at hand, flings the page, taps the selector and
writes `report.html` with one column per device: an emulated phone, the Android phone on the cable
and a booted iPhone simulator. What is not there is skipped with the reason. `--json numbers.json`
also writes the numbers alone, for a script that compares them with a budget. `--fingers` draws a
dot where each finger was in the film strips. `--iphone` adds the iPhone on the cable; it is only
touched when asked for, because it is somebody's own phone.

`fits` opens each address cold at 320, 360 and 393 px, flings it three times and names whatever
makes the page wider than the screen. It exits with 1 if anything does and with 2 if a page could
not be opened, so it can guard a build. It also counts the links and buttons that are too small for a
finger, and with `--targets` those fail the check as well.

## Use

```ts
import { test, devices } from '@playwright/test';
import { tap, swipe, fling, drag, longPress, pinch } from 'playwright-touch';

test.use({ ...devices['Pixel 7'] });

test('the feed keeps scrolling after a flick', async ({ page }) => {
  await page.goto('https://example.com/feed');

  await tap(page.locator('#menu'));
  await swipe(page.locator('#carousel'), { direction: 'left' }); // moves by the stroke, then stops
  await fling(page, { direction: 'up' });                        // carries on by momentum
  await drag(page.locator('#card'), page.locator('#slot'), { hold: 400 });
  await longPress(page.locator('#row'));
  await pinch(page, { scale: 2 });                               // zooms the page to twice its size
  await pinch(page.locator('#map'), { scale: 0.5 });             // two fingers closing on an element
});
```

The address and the selectors above stand for your own. A direction is the way the finger travels.
Content follows the finger, so a swipe up scrolls the page down.

A complete small project with Playwright Test is in [`examples/playwright-test`](examples/playwright-test):
the config with the switch for exact scroll distances, and four tests.

### As a Playwright Test fixture

With Playwright Test the gestures also come as a fixture. Import `test` from `playwright-touch/test`
and ask for `touch` next to `page`:

```ts
import { test, expect } from 'playwright-touch/test';

test('the carousel moves under a finger', async ({ page, touch }) => {
  await page.goto('https://example.com');

  await touch.tap(page.locator('#menu'));
  await touch.swipe(page.locator('#carousel'), { direction: 'left' });
  await touch.fling({ direction: 'up' }); // no target: the whole page
  await expect(page.locator('#footer')).toBeInViewport();
});
```

Each gesture is a step of its own, so the report and the trace say `touch.swipe left on
locator('#carousel')` where the test touched the page. A bare point needs no `{ page }` here, the
fixture knows its page. To see the fingers in a video or a trace, switch the dots on for a file or
for the whole project:

```ts
import { test } from 'playwright-touch/test';

test.use({ touchOptions: { showFingers: true } });
```

`test` is Playwright's own, extended. If you have fixtures of your own, join the two with
`mergeTests` from `@playwright/test`. The functions from `playwright-touch` keep working next to
the fixture, and they are still the way to use the package without Playwright Test.

## Gestures

| Call | What the finger does |
| --- | --- |
| `swipe(target, options)` | Slows to a stop before it lifts. The content moves by the length of the stroke and no further. |
| `fling(target, options)` | Is still at full speed when it lifts. The browser adds the momentum, as it does under a thumb. |
| `drag(source, destination, { hold, duration })` | Carries the source to the destination and lets go at a standstill. `hold` rests the finger first, for lists that pick an item up on a long press. |
| `tap(target)` | Touches and lifts, and the browser turns it into a click. Playwright's own `tap` refuses to run on a real phone, because that browser was not created with `hasTouch`. |
| `doubleTap(target)` | Taps twice in quick succession. The page gets two clicks and a `dblclick`. |
| `longPress(target, { duration })` | Rests without moving. 700 ms by default. |
| `pinch(target, { scale, duration })` | On a page, zooms by `scale` relative to the current zoom: exactly in Chrome, and to within a few percent in Safari, where two fingers do it and the result is checked and corrected. On an element, moves two fingers around its centre, for maps and canvases that read the touches themselves. |
| `rotate(locator, { degrees, duration })` | Turns two fingers around the middle of an element, clockwise for positive degrees, keeping their distance. For maps and pictures that follow the angle between the touches. |
| `gesture(page, { fingers, duration, hold })` | Anything else, finger by finger: each finger lands on its first point, passes through the others at an even pace and lifts on the last. |

`swipe` and `fling` take a page or a locator, and either a direction or two points:

```ts
await swipe(page, { direction: 'up' });                    // 60 % of the viewport
await swipe(list, { direction: 'up', distance: 300 });     // 300 CSS pixels inside the element
await fling(page, { from: { x: 200, y: 600 }, to: { x: 200, y: 200 }, duration: 120 });
```

`tap`, `doubleTap`, `drag` and `longPress` take a locator or a point. With points only, pass the page
as well: `longPress({ x: 100, y: 200 }, { page })`.

`gesture` is for what has no name, a signature or a drawing. Each finger is a list of points in CSS
pixels of the viewport:

```ts
await gesture(page, {
  fingers: [[{ x: 60, y: 300 }, { x: 160, y: 220 }, { x: 260, y: 300 }]],   // one finger, a bent line
  duration: 600,
});
```

### What a person is doing

Four more gestures are named after the task and built from the ones above.

| Call | What it does |
| --- | --- |
| `swipeUntilVisible(locator, { direction, within, distance, max })` | Swipes until the middle of the element is in the viewport, the way a person scrolls a list to find a row. Resolves to the number of swipes. Fails when the content stops moving or after `max` swipes (10 by default), and says which. |
| `pullToRefresh(page, { distance, duration })` | Pulls the page down from near its top by half the screen and comes to rest before lifting. |
| `edgeSwipe(page, { edge, distance, duration, inset })` | Starts `inset` pixels (2 by default) from the `left`, `right`, `top` or `bottom` edge and comes inward, for a side drawer or a sheet. |
| `twoFingerSwipe(target, { direction, distance, gap, duration })` | Moves two fingers side by side, for maps and embeds that leave one finger to the page. |

```ts
const swipes = await swipeUntilVisible(page.locator('#order-42'));          // down the page
await swipeUntilVisible(page.locator('#slide-6'), {                          // inside a carousel
  direction: 'left',
  within: page.locator('#carousel'),
});
await pullToRefresh(page);
await edgeSwipe(page, { edge: 'left' });
await twoFingerSwipe(page.locator('#map'), { direction: 'down' });
```

`pullToRefresh` reaches the handlers of the page, which is what a pull-to-refresh written in
JavaScript listens to. Chrome's own reload on a pull at the top did not fire in Chrome on an Android
phone: the page saw a pull of 405 px, and of 700 px, and was not reloaded. To test a reload, call
`page.reload()`.

On a real phone the outermost strip of the screen belongs to the system. In Safari on an iPhone a
stroke that starts 2 px from the left edge goes back in history and the page never sees it, as
under a real finger; one that starts 6 px in reached the page (iPhone 12 Pro, iOS 17.5). For a
drawer of your own page pass `inset: 20`. In Chrome on an Android phone the same stroke from 2 px reached the
page and did not trigger the system's back gesture.

`swipeUntilVisible` does not wait for an element that is not on the page yet, so it works with lists
that add rows while they scroll. All four are on the Playwright Test fixture as well, as
`touch.swipeUntilVisible(locator)`, `touch.pullToRefresh()`, `touch.edgeSwipe({ edge })` and
`touch.twoFingerSwipe(locator, { direction })`.

### Seeing the fingers

```ts
await showTouches(page);
```

From then on a dot follows every finger, also on the pages gone to later. The dots are drawn from
the touches the page really gets, so a dot is proof that a finger arrived there. They show in a
`film`, they take no touches themselves and they are not part of the layout: a swipe moves the page
just as far with them. Useful when a gesture does not do what was expected, and in recordings.

## A real Android phone

```ts
import { connectAndroid, fling } from 'playwright-touch';

const phone = await connectAndroid();
const page = await phone.newPage();
await page.goto('https://example.com');
await fling(page, { direction: 'up' });
await phone.close();
```

The phone needs USB debugging switched on, this computer trusted, and an unlocked screen. `adb`
has to be on the `PATH`. Nothing has to be changed in Chrome. `connectAndroid()` joins the Chrome
that is already running and opens tabs of its own. The owner's tabs, the ones open before and any
they open meanwhile, are never shown to the test: they are not listed, cannot be attached to by
the test, and cannot hold the connection up. When the phone is missing,
untrusted, asleep or locked, it says which one instead of hanging.

## Safari in an iPhone simulator

There is no Playwright page here, because Playwright cannot join Safari on iOS. The package talks
to Safari's Web Inspector itself and touches the screen through the simulator, so the page gets
real touches, scrolling and momentum.

```ts
import { connectSimulator } from 'playwright-touch';

const phone = await connectSimulator();          // a booted simulator, or { udid } to boot one
await phone.page.goto('https://en.wikipedia.org/wiki/Touchscreen');
await phone.page.fling({ direction: 'up' });
console.log(await phone.page.evaluate(() => scrollY));    // a few thousand pixels down
await phone.page.tap('#firstHeading');
await phone.close();
```

The measurements work here too:

```ts
const loaded = await phone.page.coldLoad('https://example.com');   // no HTTP cache
const flung = await phone.page.film(() => phone.page.fling({ direction: 'up' }));
writeReport('report.html', { title: 'Safari', url: 'https://example.com', device: phone.model, vitals: await phone.page.vitals(), films: [{ label: 'A fling', film: flung }] });
```

Safari reports the first byte, the paints and interactions. It does not report layout shift or
long tasks, so those come back as `null` and the report says "not measured" instead of showing a
zero.

It needs Xcode. Targets are CSS selectors or points. Fingers reach the screen in one of two ways:

| | With WebDriverAgent running | With only [idb](https://fbidb.io) on the `PATH` |
| --- | --- | --- |
| `tap`, `doubleTap`, `longPress` | yes | yes |
| `fling` | a 300 px fling carried the page about 1800 to 1940 px | 1030 to 1260 px |
| `swipe` | stops with the finger: a 300 px swipe moves the page 285 px, as in Chrome | coasts: a 300 px swipe moved the page 408 to 431 px |
| `drag` with `hold` | yes | no rest before the move |
| `pinch` | yes, two fingers | no |
| `rotate` | yes, two fingers | no |
| `gesture` | yes | one finger in a straight line |
| `film` | about 30 pictures a second | a picture whenever the screen changes |

[WebDriverAgent](https://github.com/appium/WebDriverAgent) is the Appium project's helper app. It
is used when it answers on `http://127.0.0.1:8100` (or at the `wda` option), and idb is the
fallback. One command boots a simulator without its window, builds WebDriverAgent the first time
and keeps it running until Ctrl-C:

```sh
git clone --depth 1 https://github.com/appium/WebDriverAgent.git
npx playwright-touch simulator --wda ./WebDriverAgent
```

`node bench/stress-safari.ts` repeats each gesture thirty times through WebDriverAgent. Tap, drag
with a rest, pinch on an element and swipe came out the same in every run: a 300 px swipe moved the
page 285 px thirty times out of thirty. A 300 px fling carried it between about 1800 and 1940 px, and a
page asked to zoom to twice its size ended between 2.03 and 2.07.

Connecting again within a few seconds of the last disconnect can take a quarter of a minute: the
simulator's inspector goes quiet for a while after a short visit, and the package waits it out. A
new connection takes over the tab the last one left when that tab is still in front, so tabs do
not pile up in Safari.

Numbers measured in a simulator say nothing about a real iPhone.

Safari's own WebDriver was tried first and does not do this job: in the simulator a touch stroke
sent through it never returns, and while its session is open the page receives no real touches.

## Measuring on the device

The same connection can tell how the page behaves on that device, on its own processor and network.

```ts
import { connectAndroid, coldLoad, film, fling, watchVitals, writeReport } from 'playwright-touch';

const phone = await connectAndroid();
const page = await phone.newPage();

const loaded = await coldLoad(page, 'https://example.com'); // no HTTP cache, no service worker
const vitals = await watchVitals(page);
const flung = await film(page, () => fling(page, { direction: 'up' }), { settle: 2500 });

writeReport('report.html', {
  title: 'A cold visit and a fling',
  url: 'https://example.com',
  device: phone.model,
  vitals: await vitals.read(),
  films: [{ label: 'A hard fling', film: flung }],
});
await phone.close();
```

| Call | What it gives |
| --- | --- |
| `coldLoad(page, url)` | Opens the address without the HTTP cache, and in Chrome without a service worker, and returns the metrics. Nothing is deleted, so the owner's cache, cookies and sign-ins stay as they were. |
| `watchVitals(page)` | Collects first byte, first and largest paint, layout shift, the slowest interaction and long tasks, in the page itself. Read it whenever needed, for example after a gesture. |
| `film(page, action)` | Records the frames the screen showed while the action ran and settled, each with its time. It also says for how long the page kept scrolling after the first touch, wheel turn or key, and the longest pause between two frames in that time, which is how a stall under a fling shows up. Scrolling inside a frame, or done by a script, is not seen. |
| `findOverflow(page)` | Names what makes the page wider than the screen, the cause of sideways scrolling on a phone. Empty when the page fits. |
| `findSmallTargets(page, { min })` | Names the links, buttons and form controls too small to hit with a finger: under 24 CSS pixels either way without that much room around them, the measure in WCAG 2.2. Links inside a sentence are left out. `min: 44` checks against the size Apple recommends. |
| `writeReport(path, report)` | Writes one self-contained HTML file with the metrics, rated against the published thresholds, and the film strips. |

All of this also works in an emulated phone, where it is useful for tests but says nothing about
real hardware.

A cold load cannot close connections the browser already holds open, so a second cold load of the
same site is faster than the first. In one session on the test phone the first visit painted after
4.0 s and the next three after 0.4 to 0.6 s.

## One script, two browsers

The gestures and measurements take Safari's page as well, so a script typed against `SharedPage`
runs unchanged in Chrome and in Safari:

```ts
import { coldLoad, fling, tap, watchVitals, type SharedPage } from 'playwright-touch';

async function visit(page: SharedPage, url: string) {
  const loaded = await coldLoad(page, url);
  const vitals = await watchVitals(page);
  await tap(page.locator('#menu'));
  await fling(page, { direction: 'up' });
  return { loaded, after: await vitals.read(), top: await page.evaluate(() => scrollY) };
}

await visit(await androidPhone.newPage(), url);   // Chrome, through Playwright
await visit(simulator.page, url);                 // Safari, through the Web Inspector
```

`writeComparison` puts such visits side by side in one report, one column per device. The `report`
command does exactly that.

`SharedPage` is what the two have in common: `goto`, `evaluate` with a function, and `locator` with
a CSS selector.

## Why momentum is worth getting right

A helper that sends touch moves without timestamps leaves the timing to the test machine. The
browser measures the finger's speed from that timing, so the same stroke flings a different
distance from run to run, and more so on a busy machine. This package stamps every touch event on
an even 60 Hz clock, which makes the browser see the same finger speed every time.

`node bench/steady.ts` measures it: the same 300 px fling, twelve runs each, on an idle computer
and with ten processes keeping the processor busy. On a 14-core MacBook, how far the page ended up:

| | Idle computer | Busy computer |
| --- | --- | --- |
| This package | 873 to 876 px | 852 to 894 px |
| Hand-written, no timestamps, three rounds | 422 to 580 px | 285 to 648 px |

The same fling on a real phone (`node bench/steady.ts --android`, a Motorola edge 30 fusion, twelve
runs each): this package ended between 1300 and 1316 px, the hand-written helper between 292 and
706 px over three rounds. A 300 px swipe on that phone moved the page 292 px in 39 runs out of 40.

A phone keeps its own clock, and the events are stamped in its time, not this computer's. The test
phone was a third of a second behind; stamped in the computer's time, three swipes in thirty turned
into flings.

### Exact to the pixel

`node bench/stress.ts` repeats every gesture a few hundred times. Tap, drag, long press and pinch
came out the same in every run, idle or busy. A 300 px swipe moved the page 285 px in 200 runs out
of 200 on an idle computer, and in 165 out of 200 with the processor kept busy; the other 35 ended
15 px short.

Those 15 px are Chromium's doing: it smooths scrolling between touch events by guessing where the
finger is at each frame, and on a busy machine the guess can be off. One browser switch turns the
smoothing off, and then the swipe ends at 285 px in 150 runs out of 150 under the same load.

Chromium honours only the last `--disable-features` switch it is given, and Playwright passes one
of its own. So the switch has to carry Playwright's list as well, and the package works it out for
the Playwright that is installed:

```sh
npx playwright-touch steady-args
# --disable-features=AvoidUnnecessaryBeforeUnloadCheckSync,...,ResamplingScrollEvents
```

```ts
export default defineConfig({ use: { launchOptions: { args: ['--disable-features=...'] } } });
```

In code that launches the browser itself, `await steadyScrollArgs()` returns the same. Print it
again after upgrading Playwright. Use it when a test asserts an exact scroll position. It does not
apply to a browser on a phone, where the point is to see what the phone really does.

## Safari on a real iPhone

The same page object, on an iPhone connected by cable:

```ts
import { connectIphone } from 'playwright-touch';

const phone = await connectIphone();              // the iPhone on the cable; { udid } when there are several
await phone.page.goto('https://en.wikipedia.org/wiki/Touchscreen');
await phone.page.fling({ direction: 'up' });
console.log(phone.model, phone.system, await phone.page.evaluate(() => scrollY));
await phone.close();
```

The page is read through the Web Inspector, which the phone offers over USB to a Mac its owner
trusted, and touched through WebDriverAgent running on the phone. The package's own traffic to both
goes over the cable; it speaks to macOS's own `usbmuxd` and needs no other tool. Before the first
run:

1. Connect the phone, unlock it and choose Trust.
2. Switch on Settings, Privacy & Security, Developer Mode.
3. Switch on Settings, Safari, Advanced, Web Inspector, then close Safari and open it again.
4. Add an Apple Account in Xcode (Settings, Apple Accounts; a free one works, and the app then
   expires after seven days) and create an Apple Development certificate there.

One command then builds WebDriverAgent for the phone, signs it and keeps it running until Ctrl-C:

```sh
git clone --depth 1 https://github.com/appium/WebDriverAgent.git
npx playwright-touch iphone --wda ./WebDriverAgent
```

The first time, the phone asks to trust the developer in Settings, General, VPN & Device
Management.

### What it does on a person's own phone

- **Only its own tab.** The package works in a tab it opened itself. When it disconnects, the tab
  goes back to its start page, and next time only a Safari tab on that start page is taken over.
  The owner's other tabs are listed by the Web Inspector with their titles and addresses, which
  cannot be avoided, but none of them is attached to or read.
- **No finger outside Safari.** Before every gesture the phone is asked which app is in front. When
  it is not Safari, or the page does not answer, the gesture fails and nothing is touched.
- **Safari is not restarted unless you say so.** Safari does not always announce a new tab while it
  is running. `connectIphone()` then fails and says so. With `connectIphone({ restartSafari: true })`
  Safari is closed and opened again once; its tabs come back, but their pages reload, so text typed
  into a form or a video that was playing is lost. `phone.restartedSafari` tells whether it
  happened.
- **A Trust question may appear.** When the phone no longer knows the Mac, connecting puts the
  Trust question on its screen. Nothing happens until its owner answers.
- **The film shows the whole screen.** A film, and the film strips of `report --iphone`, are
  pictures of the phone's screen. A notification that arrives while one is recorded is in it. Turn
  on a Focus mode before recording something to share.
- **WebDriverAgent is open while it runs.** It is the Appium project's app, and it accepts commands
  and serves the screen to whoever can reach its ports 8100 and 9100. The `iphone` command starts
  it on the phone's loopback address, so other devices on the phone's Wi-Fi cannot reach it
  (checked: it stopped answering over Wi-Fi and went on answering over the cable). Pages opened on
  the phone itself still can, and while connected the package offers both ports on this
  computer's loopback address. Stop the `iphone` command when you are not testing. Started by hand
  without `TEST_RUNNER_USE_IP=127.0.0.1`, WebDriverAgent listens on the phone's Wi-Fi as well.
- **Signing registers the phone.** The `iphone` command signs with the team of the Apple
  Development certificate in the keychain and prints which one. With certificates of several teams
  it asks for `--team` instead of choosing.

When something is missing, the error says which: no phone on the cable or several, a phone that
does not trust the Mac, a locked phone, Web Inspector switched off, or WebDriverAgent not running.

Measured by hand on an iPhone 12 Pro with iOS 17.5.1, not by a test in this repository: a 300 px
swipe moved the page 275 or 281 px in twelve runs out of twelve, a 300 px fling carried it between
1753 and 1872 px in twenty-eight runs, a pinch asked for 1.8 was read by the page as 1.80 and a
rotate by 90 degrees as 90.0.

## WebKit and Firefox

Playwright can send touch input only to Chromium. A project that also runs its tests in WebKit and
Firefox can keep the same test: there the package sends each gesture to the page as pointer events,
touch events and, after a tap, a click, all made by script.

| | Chromium | WebKit, Firefox |
| --- | --- | --- |
| Handlers on the page (carousels, maps, drag and drop, gesture recognisers) | run | run |
| A tap clicks, a double tap gives `dblclick` | yes | yes |
| The page scrolls under the finger | yes | no |
| A fling coasts on | yes | no |
| A pinch zooms the page | yes | no, and `pinch(page, …)` says so |
| Events are trusted (`isTrusted`) | yes | no |

So in WebKit and Firefox a test can check what your own code does with a gesture, and cannot check
what the browser does. The first gesture in each of them prints a line saying this;
`PLAYWRIGHT_TOUCH_QUIET=1` hides it. `isSynthetic(page)` tells a test which kind of page it has, for
an assertion that only holds with real input:

```ts
await swipe(page, { direction: 'up', distance: 300 });
if (!isSynthetic(page)) expect(await page.evaluate(() => scrollY)).toBe(285);
```

This is WebKit as Playwright runs it on a desktop. Safari on an iPhone or in the simulator gets real
fingers, as described above.

## Works with

The gestures are tested against the libraries people ask about first. Each test loads the library's
own build into an emulated phone and checks what the library made of the touch.

| Library | Version | What is checked |
| --- | --- | --- |
| [Swiper](https://swiperjs.com) | 14.5 | `swipe` and `fling` move one slide, a swipe back returns |
| [Embla Carousel](https://www.embla-carousel.com) | 8.6 | `swipe` selects the next slide, `fling` the previous |
| [Leaflet](https://leafletjs.com) | 1.9 | `swipe` pans the map, `pinch` to twice the distance zooms one level |
| [Hammer.js](https://hammerjs.github.io) | 2.0 | `swipeleft`, `pinch` with its scale, `rotate` with its angle, `press` and `doubletap` are recognised |

These run in emulated Chrome with every `npm test`. Swiper, Embla and Hammer.js are also run in
WebKit and Firefox, with events made by script. A carousel reacts only when the finger lands on
it: a stroke across a container that is taller than its slides can start on empty space, and Swiper
ignores that, under a real finger too. Aim at the slides.

## Checked on

- An emulated phone in desktop Chrome and in the Chromium that Playwright downloads (`npm test`).
- Safari in an iPhone 17 simulator with iOS 26.5, through WebDriverAgent 16.15.3 and through idb
  (`npm test` with a simulator booted).
- Safari on an iPhone 12 Pro with iOS 17.5.1 over USB, through WebDriverAgent 16.15.3: tap, double
  tap, drag, pinch, rotate and swipe by `IPHONE=1 node --test test/iphone.test.ts`; long press,
  fling, a cold load, a film and `report --iphone` by hand.
- Chrome 157 and 158 on a Motorola edge 30 fusion with Android 14, over adb: gestures, cold loads, metrics,
  films, the overflow check and the `report` command together with the other two. The same fling carries about half as far again on the phone as in emulation.

## Known limits

- On a real iPhone the benchmarks and `idb` are not available; the gestures, the measurements and
  `report --iphone` are. It was checked on one phone with iOS 17.5.1. Newer systems may
  offer the Web Inspector only through a tunnel this package does not open.
- A tab in the background of Safari on a phone does not answer; the tab has to stay in front.
- On a phone whose default browser is not Safari the tab is still opened in Safari. A phone with
  iOS before 16 was not tried.
- Through Playwright, real touch input exists only in Chromium. In WebKit and Firefox the gestures
  are events made by script, which reach the page's handlers and nothing else. See
  [WebKit and Firefox](#webkit-and-firefox).
- Chrome on a phone zooms on a double tap unless the page is laid out for phones, and in a tab no
  finger has scrolled yet it does not know that the page is. The first `doubleTap` there is taken
  for a zoom. `doubleTap` notices, undoes the zoom and taps twice again, so the page gets its two
  clicks and its `dblclick`, after four touches instead of two. A page without a viewport tag
  zooms, as it does under a thumb, and gets no click.
- In Chrome on a phone the swipe that hides the address bar moves the page by the height of the bar
  less: 236 px instead of 292 px for a 300 px swipe on the phone this was checked on. A thumb gets
  the same.
- The native long-press menu does not open in Chrome, in emulation or on the phone. `longPress`
  holds the finger down, which is enough for pages that time the press themselves.
- Desktop Chrome on Linux does not pinch-zoom pages, so `pinch(page)` fails there with a message
  that says so. Pinch on an element works everywhere.
- In Safari, two fingers closing on a page that cannot get smaller open the tab overview. `pinch`
  on a page therefore never asks for less than the page allows, and says so when the page is
  already at its smallest. An element that does not handle two fingers itself passes them on to
  the page; when that opens the overview, `pinch` fails with a message that says so.
- `tap`, `longPress` and the start of a `drag` refuse an element that something else covers, such
  as a cookie bar or a sticky header, and name what is in the way. Close it or scroll first.
- A page that is not on screen cannot be touched. A gesture on a hidden tab or behind a lock screen
  fails with a message that says so.
- A cold load cannot close connections the browser already holds open.
- Safari reports no layout shift and no long tasks.

## Working on it

```sh
npm install
npm test                      # emulated tests; phone and simulator tests run when one is attached
npm run lint                  # formatting, checked on every pull request; npm run format fixes it
node bench/steady.ts          # how steady a fling is, idle and under load
node demo/android-playground.ts   # every gesture on the Android phone on the cable
node demo/record.ts           # re-records docs/demo.gif (needs ffmpeg)
node demo/record-safari.ts    # re-records docs/demo-safari.gif (needs ffmpeg and WebDriverAgent)
```

The tests need Chrome installed; `PLAYWRIGHT_TOUCH_BUNDLED=1` runs them in the browser Playwright
downloads instead. With an iPhone simulator booted they also cover Safari, and
`PLAYWRIGHT_TOUCH_IDB=1` runs those through idb instead of WebDriverAgent.

## Licence

MIT
