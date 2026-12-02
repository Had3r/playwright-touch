// The shapes the gestures are described in, the same for Chrome and for Safari.

/** A place in the page, in CSS pixels from the top left of what is on screen. */
export interface Point {
  x: number;
  y: number;
}

/** The way the finger travels. Content follows the finger: a swipe up scrolls the page down. */
export type Direction = 'up' | 'down' | 'left' | 'right';

/** A stroke given by where the finger lands and where it lifts. */
export interface StrokeOptions {
  /** Where the finger lands, in CSS pixels of the viewport. */
  from: Point;
  /** Where the finger lifts. */
  to: Point;
  /** How long the finger travels, in milliseconds. */
  duration?: number;
}

/** A stroke given by the way the finger travels across the target. */
export interface DirectedOptions {
  direction: Direction;
  /** Length of the stroke in CSS pixels. Default: 60 % of the element (or the viewport) along the direction. */
  distance?: number;
  /** How long the finger travels, in milliseconds. */
  duration?: number;
}

/** How a drag is carried out. */
export interface DragOptions {
  /** How long the finger rests before it starts to move, for interfaces that pick an item up on a long press. Default 0. */
  hold?: number;
  /** How long the finger travels, in milliseconds. Default 500. */
  duration?: number;
}

/** How far two fingers spread or close. */
export interface PinchOptions {
  /** How far the fingers end up relative to where they start: 2 spreads them to twice the distance (zoom in), 0.5 brings them together. */
  scale: number;
  /** How long the fingers travel, in milliseconds. Default 400. */
  duration?: number;
}

/** How two fingers turn around the middle of an element. */
export interface RotateOptions {
  /** How far the fingers turn, in degrees. Positive is clockwise. */
  degrees: number;
  /** How long the fingers travel, in milliseconds. Default 500. */
  duration?: number;
}

/** A gesture described finger by finger, for anything the named gestures do not cover. */
export interface GestureOptions {
  /**
   * One list of points per finger, in CSS pixels of the viewport. Each finger lands on its first
   * point, passes through the others at an even pace and lifts on the last. All fingers land and
   * lift together.
   */
  fingers: Point[][];
  /** How long the fingers travel, in milliseconds. Default 500. */
  duration?: number;
  /** How long the fingers rest before they move, in milliseconds. Default 0. */
  hold?: number;
}
