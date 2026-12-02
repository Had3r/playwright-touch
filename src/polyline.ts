// A finger's way through several points, for gestures that do not go in a straight line.
import type { Point } from './types.ts';

/** The length of the way through the points. */
export function lengthOf(points: Point[]): number {
  let length = 0;
  for (let i = 1; i < points.length; i++)
    length += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y);
  return length;
}

/**
 * The way through the points as a function of progress: 0 is the first point, 1 the last, and
 * equal steps of progress are equal lengths of the way, however unevenly the points are spaced.
 */
export function along(points: Point[]): (k: number) => Point {
  if (points.length === 0) throw new Error('playwright-touch: a finger needs at least one point to be at.');
  const total = lengthOf(points);
  if (total === 0) return () => points[0]!;
  return (k) => {
    let left = Math.min(1, Math.max(0, k)) * total;
    for (let i = 1; i < points.length; i++) {
      const [from, to] = [points[i - 1]!, points[i]!];
      const piece = Math.hypot(to.x - from.x, to.y - from.y);
      if (left <= piece && piece > 0) {
        return { x: from.x + ((to.x - from.x) * left) / piece, y: from.y + ((to.y - from.y) * left) / piece };
      }
      left -= piece;
    }
    return points.at(-1)!;
  };
}

/** Points on a circle around `centre`, from one angle to another, one about every four degrees. Angles in degrees, clockwise from the right. */
export function arc(centre: Point, radius: number, from: number, to: number): Point[] {
  const steps = Math.max(1, Math.ceil(Math.abs(to - from) / 4));
  return Array.from({ length: steps + 1 }, (_, step) => {
    const angle = ((from + ((to - from) * step) / steps) * Math.PI) / 180;
    return { x: centre.x + radius * Math.cos(angle), y: centre.y + radius * Math.sin(angle) };
  });
}
