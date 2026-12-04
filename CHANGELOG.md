# Changelog

## 0.2.0 (2026-12-04)

- `playwright-touch/test`: the gestures as a Playwright Test fixture. `test('…', async ({ page, touch }) => …)`, each gesture a step in the report and the trace, and `touchOptions.showFingers` for the dots. `@playwright/test` is an optional peer dependency, needed only for this entry point.
- `swipeUntilVisible`, `pullToRefresh`, `edgeSwipe` and `twoFingerSwipe`: gestures named after what a person is doing, built from `swipe` and `gesture`, so they work in Chrome and in Safari.
- Tested against Swiper, Embla Carousel, Leaflet and Hammer.js in every test run, and the README says what is checked for each.
- WebKit and Firefox through Playwright: the gestures no longer throw there. They are sent as pointer, touch and click events made by script, so handlers on the page run; the browser does not scroll, coast or zoom, and the README says exactly what that covers. `isSynthetic(page)` tells the two apart.
- `edgeSwipe` takes `inset`, the distance of its start from the edge. Checked on an iPhone: at the default 2 px Safari takes a stroke from the left edge as its back gesture, from 6 px the page gets it.
- The four task gestures were checked on a real iPhone and a real Android phone, and the README says what each phone did, including what does not happen: Chrome's own pull-to-refresh does not fire on Android.

## 0.1.0 (2026-12-02)

- Gestures through the browser's own touch input: `tap`, `doubleTap`, `swipe`, `fling`, `drag`, `longPress`, `pinch`, `rotate`, and `gesture` for any path, finger by finger.
- `showTouches()`: a dot under every finger, for films and for finding out where a gesture landed. `report --fingers` puts them in the film strips.
- `connectAndroid()`: Chrome on an Android phone over a USB cable, without attaching to the tabs already open on it.
- `connectSimulator()`: Safari in an iPhone simulator through the Web Inspector, with fingers through WebDriverAgent or idb.
- `connectIphone()`: Safari on a real iPhone over a USB cable, in a tab of its own, with fingers through WebDriverAgent.
- `SharedPage`: one script for Chrome and Safari.
- Measurements on the device: `coldLoad`, `watchVitals`, `film`, `findOverflow`, `findSmallTargets`, `writeReport`, `writeComparison`.
- Commands: `playwright-touch report`, `playwright-touch fits`, `playwright-touch simulator` and `playwright-touch iphone`.
- `tap`, `longPress` and `drag` refuse an element that something else covers and name what is in the way.
- `steadyScrollArgs()` and `playwright-touch steady-args`: a browser switch that makes scroll distances exact to the pixel under load.
