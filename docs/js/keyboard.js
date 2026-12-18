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

/**
 * What a change of focus does: measure again now, and again once the keyboard
 * has finished opening or closing, which iOS reports late.
 *
 * Not now on the way out. Tapping a button while typing takes the focus off the
 * field in the middle of the tap, between the finger landing and the click.
 * Android's page is still short then, with the keyboard still showing, but no
 * field is focused, so it read as closed and the tab bar and the search sheet's
 * Cancel came back at once; the screen moved under the finger, the tap landed
 * on whatever was there now, and it took a second tap to do anything. The
 * later measures, after the click, put them back.
 */
export function focusSettler(apply, later = setTimeout) {
  return (event) => {
    if (event.type !== 'focusout') apply();
    later(apply, 300);
    later(apply, 700);
  };
}
