# Changelog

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
