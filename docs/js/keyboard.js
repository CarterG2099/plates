/**
 * keyboard.js — whether the on-screen keyboard is up.
 *
 * The two phones say so differently. iPhone leaves the page its full height and
 * lays the keyboard over it, so the part the visual viewport no longer shows is
 * the keyboard. Android (interactive-widget=resizes-content) shrinks the whole
 * page to the space above the keyboard, so nothing reads as covered; there the
 * page being shorter than it has been at this width is the sign.
 *
 * A focused field alone is not: closing Android's keyboard with back or the
 * down arrow leaves the field focused, and the tab bar, hidden while typing,
 * stayed hidden until something else was tapped.
 */

/** Browser chrome sliding in and out moves things by a few dozen pixels; a phone keyboard is several hundred. */
export const KEYBOARD_MIN = 120;

/**
 * A reader that remembers the tallest the page has been at each width, so a
 * turn of the phone is measured against its own full height.
 */
export function keyboardWatch() {
  const tallest = new Map();
  return ({ covered, width, height, touch, typing }) => {
    const full = Math.max(tallest.get(width) ?? 0, height);
    tallest.set(width, full);
    if (covered > KEYBOARD_MIN) return true;
    return touch && typing && full - height > KEYBOARD_MIN;
  };
}
