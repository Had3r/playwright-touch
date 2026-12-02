// The way a finger takes across the screen, in screen points and milliseconds.
import { along, lengthOf } from '../polyline.ts';
import type { Point } from '../types.ts';
import type { Path } from './touch.ts';

/** How far along the way the finger is (0 to 1) at a share of the time (0 to 1). */
export type Ease = (t: number) => number;
export const linear: Ease = (t) => t;
export const easeOut: Ease = (t) => 1 - (1 - t) ** 3;
export const easeInOut: Ease = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

const FRAME = 1000 / 60;

/** A finger that lands and stays where it is. */
export const rest = (at: Point, duration: number): Path => [
  { ...at, ms: 0 },
  { ...at, ms: duration },
];

/** A finger travelling from one point to another, placed by `ease` on every frame, with optional rests. */
export function travel(start: Point, end: Point, duration: number, ease: Ease, restBefore = 0, restAfter = 0): Path {
  const path: Path = [{ ...start, ms: 0 }];
  if (restBefore) path.push({ ...start, ms: restBefore });
  if (ease === linear) {
    // A straight, even stroke is given as one move and the system fills in the rest. Cut into
    // frames, a 100 ms fling carried the page anywhere from 548 to 1400 px in thirty runs; as
    // one move, 1806 to 1939.
    path.push({ ...end, ms: duration });
  } else {
    // A stroke that changes speed is cut into pieces of equal length, about 15 px each, and
    // the change of speed goes into how long each piece takes. Cut into equal times instead,
    // the slow end of a swipe became moves of a pixel or two, which the system merges or drops:
    // a 300 px swipe then moved the page 264 px, and 231 in two runs out of thirty. In equal
    // lengths it moves it 285 px in thirty runs out of thirty. No piece is shorter than a frame.
    const pieces = Math.max(
      2,
      Math.min(Math.round(Math.hypot(end.x - start.x, end.y - start.y) / 15), Math.floor(duration / FRAME)),
    );
    /** The share of the time by which the easing has covered this share of the way. */
    const timeAt = (share: number) => {
      let [low, high] = [0, 1];
      for (let i = 0; i < 40; i++) {
        const middle = (low + high) / 2;
        if (ease(middle) < share) low = middle;
        else high = middle;
      }
      return (low + high) / 2;
    };
    let before = 0;
    for (let piece = 1; piece <= pieces; piece++) {
      const now = piece === pieces ? 1 : timeAt(piece / pieces);
      // Where the stroke is fast, a 15 px piece would take less than a frame, and is given a
      // whole frame instead. That stretches a 400 ms swipe to about 500 ms. Joining such pieces
      // into longer ones keeps the time right and was measured to be worse: 255 px with a
      // spread, against 285 px every time.
      path.push({
        x: start.x + ((end.x - start.x) * piece) / pieces,
        y: start.y + ((end.y - start.y) * piece) / pieces,
        ms: Math.max(FRAME, (now - before) * duration),
      });
      before = now;
    }
  }
  if (restAfter) path.push({ ...end, ms: restAfter });
  return path;
}

/**
 * A finger passing through several points at an even pace. The way is cut into pieces of about
 * 15 px, none shorter than a frame, for the same reason as in `travel`: shorter moves are merged
 * or dropped by the system.
 */
export function through(points: Point[], duration: number, restBefore = 0, restAfter = 0): Path {
  const at = along(points);
  const pieces = Math.max(1, Math.min(Math.round(lengthOf(points) / 15), Math.floor(duration / FRAME)));
  const path: Path = [{ ...at(0), ms: 0 }];
  if (restBefore) path.push({ ...at(0), ms: restBefore });
  for (let piece = 1; piece <= pieces; piece++) path.push({ ...at(piece / pieces), ms: duration / pieces });
  if (restAfter) path.push({ ...at(1), ms: restAfter });
  return path;
}
