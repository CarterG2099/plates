/**
 * app.js — Alpine stores and screen components.
 *
 * Screens read from `$store.data`, which is a snapshot of IndexedDB. Writes go
 * through food.js, refresh the snapshot immediately, and let sync.js catch up
 * with the server whenever it can. Nothing on screen ever waits for a network
 * round trip.
 */

import Alpine from './vendor/alpine.esm.js';
import { supabase, signIn, signOut, loadMembership, describeError, partnerOf } from './supabase.js';
import * as local from './local.js';
import * as sync from './sync.js';
import * as food from './food.js';
import { lookupBarcode, draftsFromProducts } from './lookup.js';
import * as recipes from './recipes.js';
import * as grocery from './grocery.js';
import * as scanner from './scanner.js';
import * as photo from './photo.js';
import * as progress from './progress.js';
import * as messages from './messages.js';
import * as e2ee from './e2ee.js';
import * as camera from './camera.js';
import * as workout from './workout.js';
import { importHevy } from './import-hevy.js';
import { exerciseArt, muscleMap as figureFor } from './muscle-map.js';
import * as motion from './motion.js';
import { backStack, topBackdrop } from './back.js';
import { keyboardWatch, focusSettler } from './keyboard.js';
import * as batch from './batch.js';
import * as cook from './cook.js';
import * as prices from './prices.js';
import * as week from './week.js';
import * as recipeNutrition from './recipe-nutrition.js';
import * as measures from './measures.js';
import * as stats from './stats.js';
import * as push from './push.js';
import * as reminders from './reminders.js';
import * as rings from './rings.js';
import * as watch from './watch.js';

/** Exactly, so a round-trip through miles does not drift the stored metres. */
const MILE_M = 1609.344;
// An installed app stays open for days; past this the recipe list is asked
// for again, so one added in the other app shows up without a restart.
const RECIPES_FRESH_MS = 60_000;

/**
 * Drag a sheet down to dismiss it.
 *
 * The grabber has been implying this since the sheets were built. Only engages
 * when the sheet is scrolled to the top, so a long list still scrolls normally —
 * pulling down mid-list should not throw the sheet away.
 */
Alpine.magic('swipe', () => (sheet, close) => {
  if (!sheet || sheet.dataset.swipe) return;
  sheet.dataset.swipe = '1';

  const THRESHOLD = 90;
  let startY = 0;
  let delta = 0;
  let dragging = false;

  /**
   * Whether the finger landed inside anything scrolled away from its top.
   * The sheet is not always the scroller — a search sheet keeps its own
   * overflow hidden and scrolls the results list inside it — so the check
   * walks from the touch up. A gesture that starts mid-list is a scroll for
   * its whole life: reaching the top must not convert it into a dismiss.
   * Starting at the top, or anywhere outside the list, drags the sheet.
   */
  const inScrolledRegion = (node) => {
    for (let el = node; el && el !== sheet; el = el.parentElement) {
      if (el.scrollTop > 0) return true;
    }
    return sheet.scrollTop > 0;
  };

  sheet.addEventListener('touchstart', (e) => {
    if (inScrolledRegion(e.target)) return;
    startY = e.touches[0].clientY;
    delta = 0;
    dragging = true;
    sheet.style.transition = 'none';
  }, { passive: true });

  sheet.addEventListener('touchmove', (e) => {
    if (!dragging) return;
    delta = e.touches[0].clientY - startY;
    // Upward means scrolling: disarm for the rest of the gesture, or dragging
    // back down would move the sheet while the list scrolls under the finger.
    if (delta < -10) { delta = 0; dragging = false; sheet.style.transform = ''; return; }
    if (delta <= 0) { delta = 0; sheet.style.transform = ''; return; }
    sheet.style.transform = `translateY(${delta}px)`;
  }, { passive: true });

  const release = () => {
    if (!dragging) return;
    dragging = false;
    sheet.style.transition = 'transform 180ms ease';

    if (delta > THRESHOLD) {
      sheet.style.transform = 'translateY(100%)';
      setTimeout(close, 160);
    } else {
      sheet.style.transform = '';
    }
  };

  sheet.addEventListener('touchend', release);
  sheet.addEventListener('touchcancel', release);
});

/**
 * Drag a row left to reveal its action.
 *
 * Pointer events, so a mouse does this as well as a finger — with no remove
 * button on the row any more, a touch-only gesture would leave a desktop with
 * no way to delete anything.
 *
 * Direction is decided on the first move and then locked: if the pointer goes
 * more vertical than horizontal it is a scroll, and the row must not creep
 * sideways while the list moves under it. On touch that verdict is the
 * browser's to make as well — `touch-action: pan-y` (set in CSS alongside the
 * transition) lets it keep vertical panning and hand us the horizontal, and it
 * sends `pointercancel` if it claims the gesture mid-drag.
 */
Alpine.magic('swipeRow', () => (wrap) => {
  if (!wrap || wrap.dataset.swipeRow) return;
  wrap.dataset.swipeRow = '1';

  // `.setrow` too: a set inside a workout is swiped away exactly like a food row.
  const slide = wrap.querySelector('.row, .setrow');
  if (!slide) return;

  const WIDTH = 96;             // matches .row-remove
  const THRESHOLD = 40;

  let startX = 0, startY = 0, dx = 0, pointerId = null;
  let dragging = false, locked = false, dragged = false;

  const isOpen = () => wrap.classList.contains('is-open');

  slide.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;      // primary button or touch; never a right-click

    // A mouse dragging sideways inside the weight or reps box is selecting
    // text, not swiping the row away. Only a mouse: dragging a finger across a
    // number field is a swipe, and excluding those columns on touch would
    // leave barely any of a set row to grab.
    if (e.pointerType === 'mouse' && e.target.closest('input, textarea, select')) return;

    // One row open at a time; two revealed actions is a mis-tap waiting.
    for (const other of document.querySelectorAll('.row-swipe.is-open')) {
      if (other !== wrap) other.classList.remove('is-open');
    }
    startX = e.clientX;
    startY = e.clientY;
    dx = isOpen() ? -WIDTH : 0;
    pointerId = e.pointerId;
    dragging = true;
    locked = false;
    slide.style.transition = 'none';
  });

  slide.addEventListener('pointermove', (e) => {
    if (!dragging || e.pointerId !== pointerId) return;

    const x = e.clientX - startX;
    const y = e.clientY - startY;

    if (!locked) {
      if (Math.abs(y) > Math.abs(x)) { dragging = false; slide.style.transition = ''; return; }
      if (Math.abs(x) < 6) return;                 // too small to call yet
      locked = true;
      dragged = true;
      // The action is not painted until this lands — see .row-remove.
      wrap.classList.add('is-sliding');
      // Captured only once the gesture is known to be ours, so a vertical drag
      // is left entirely to the browser.
      slide.setPointerCapture(pointerId);
    }

    dx = Math.min(0, Math.max(-WIDTH, (isOpen() ? -WIDTH : 0) + x));
    slide.style.transform = `translateX(${dx}px)`;
  });

  const release = () => {
    if (!dragging) return;
    dragging = false;
    pointerId = null;
    slide.style.transition = '';
    slide.style.transform = '';        // the class drives it from here
    wrap.classList.remove('is-sliding');
    wrap.classList.toggle('is-open', dx < -THRESHOLD);
  };

  slide.addEventListener('pointerup', release);
  slide.addEventListener('pointercancel', release);

  // While open, a tap closes rather than logging. Capture phase, so it lands
  // before the row's own click handlers.
  slide.addEventListener('click', (e) => {
    // A mouse fires a click at the end of a drag; touch suppresses it once the
    // finger has moved past the browser's slop. Without this, dragging a row
    // open with a mouse would open and then immediately close it.
    if (dragged) {
      dragged = false;
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    if (!isOpen()) return;
    e.preventDefault();
    e.stopPropagation();
    wrap.classList.remove('is-open');
  }, true);
});

/**
 * Drag a card by its handle to reorder it among its siblings.
 *
 * Pointer events rather than touch, so the same code serves a finger and a
 * mouse. The dragged card is lifted with a transform and its siblings shift to
 * open a gap; nothing is written until the drop, and then only the new index is
 * reported — the caller owns what "order" means.
 *
 * Positions are measured once at drag start. Reading layout during the move
 * would be both slower and wrong, because the transforms being applied are
 * exactly what would be read back.
 *
 * The dragged card's identity is read off the DOM at drop time rather than
 * captured when the handle was bound. x-init runs once per element, and x-for
 * reuses elements across reorders — a captured scope reference is exactly the
 * kind of thing that ends up one position stale.
 *
 * @param {HTMLElement} handle  what you press to start dragging
 * @param {() => HTMLElement[]} cards  siblings in current display order
 * @param {(toIndex: number, key: string) => void} onDrop  only when the index changes
 */
Alpine.magic('dragCard', () => (handle, cards, onDrop) => {
  if (!handle || handle.dataset.dragCard) return;
  handle.dataset.dragCard = '1';

  handle.style.touchAction = 'none';

  handle.addEventListener('pointerdown', (down) => {
    // Left button or touch only; a right-click must not start a drag.
    if (down.button !== 0) return;

    const list = cards();
    const card = handle.closest('[data-card]');
    const from = list.indexOf(card);
    if (from === -1 || list.length < 2) return;

    down.preventDefault();
    handle.setPointerCapture(down.pointerId);

    const boxes = list.map((el) => el.getBoundingClientRect());
    const height = boxes[from].height;
    // Gap included, or every card shifts short by the flex gap and the stack
    // visibly overlaps as it opens.
    const stride = list.length > 1
      ? Math.abs((boxes[1].top - boxes[0].top) || height)
      : height;

    let to = from;
    card.classList.add('is-dragging');

    const move = (e) => {
      const dy = e.clientY - down.clientY;
      card.style.transform = `translateY(${dy}px)`;

      // Half a card's travel is one place. Rounding means the swap happens as
      // the dragged card's centre passes its neighbour's, which is where the
      // eye expects it.
      const next = Math.max(0, Math.min(list.length - 1, from + Math.round(dy / stride)));
      if (next === to) return;
      to = next;

      list.forEach((el, i) => {
        if (i === from) return;
        // Everything between the old and new slot steps one place the other way.
        let shift = 0;
        if (from < to && i > from && i <= to) shift = -stride;
        else if (from > to && i >= to && i < from) shift = stride;
        el.style.transform = shift ? `translateY(${shift}px)` : '';
      });
    };

    /**
     * `commit` is what separates letting go from being interrupted. A
     * pointercancel is the system taking the gesture away — a notification, a
     * call, the browser deciding it was a scroll — and reordering somebody's
     * workout off the back of that is not something they asked for. Lifting a
     * finger commits; anything else puts the card back.
     */
    const finish = (commit) => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', cancel);

      card.classList.remove('is-dragging');
      for (const el of list) el.style.transform = '';

      if (commit && to !== from) onDrop(to, card.dataset.key);
    };

    const up = () => finish(true);
    const cancel = () => finish(false);

    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', cancel);
  });
});

/**
 * A picker wheel: the numbers themselves spin past a fixed centre line, the
 * way a native time picker works — not a thumb on a track.
 *
 * Built on scroll snap, so flicks, momentum and settling are the platform's.
 * The wheel writes into the model through `set` on every scroll; the paired
 * text input pushes the other way through `el._sync`, which repositions the
 * wheel without writing back — so typing 220 into the box parks the wheel at
 * its end without the wheel "correcting" the box to 199.
 *
 * @param {HTMLElement} el  empty container; the wheel is built inside it
 * @param {{ base: number, value: any, set: (label: string) => void }} opts
 */
Alpine.magic('wheel', () => (el, { base, value, set }) => {
  if (!el || el.dataset.wheel) return;
  el.dataset.wheel = '1';

  const stops = stats.wheelStops(base);

  const scroll = document.createElement('div');
  scroll.className = 'wheel-scroll';
  const pad = () => Object.assign(document.createElement('div'), { className: 'wheel-pad' });
  const items = [];
  scroll.appendChild(pad());
  for (let i = 0; i < stops.count; i++) {
    const row = document.createElement('div');
    row.className = 'wheel-item';
    row.textContent = stops.label(i);
    items.push(row);
    scroll.appendChild(row);
  }
  scroll.appendChild(pad());

  const centre = document.createElement('div');
  centre.className = 'wheel-centre';
  el.append(scroll, centre);

  // The sheet reads a downward touch drag as "dismiss". Spinning the wheel is
  // not that, so its touches never reach the sheet's listeners.
  for (const type of ['touchstart', 'touchmove']) {
    scroll.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
  }

  let itemH = 42;      // measured on mount; this is only the fallback
  let current = -1;
  let muted = 0;       // scrolls we caused ourselves must not write the model

  const centreOn = (i, behavior) => {
    muted = Date.now() + 250;
    scroll.scrollTo({ top: i * itemH, behavior });
  };

  const settle = (i) => {
    if (i === current) return;
    items[current]?.classList.remove('is-centred');
    items[i]?.classList.add('is-centred');
    current = i;
    if (Date.now() >= muted) set(stops.label(i));
  };

  let raf = null;
  scroll.addEventListener('scroll', () => {
    raf ??= requestAnimationFrame(() => {
      raf = null;
      settle(Math.min(stops.count - 1, Math.max(0, Math.round(scroll.scrollTop / itemH))));
    });
  }, { passive: true });

  // Tapping a visible number beats dragging it to the line.
  scroll.addEventListener('click', (e) => {
    const i = items.indexOf(e.target);
    if (i < 0) return;
    set(stops.label(i));
    centreOn(i, 'smooth');
  });

  el._sync = (v) => {
    if (v === '' || !Number.isFinite(Number(v))) return;
    centreOn(stops.indexOf(v), 'auto');
  };

  requestAnimationFrame(() => {
    itemH = items[0]?.offsetHeight || itemH;
    const opening = value === '' || !Number.isFinite(Number(value)) ? base : value;
    const i = stops.indexOf(opening);
    centreOn(i, 'auto');
    settle(i);   // paint the highlight; muted keeps an empty box empty
  });
});

// ---- auth ------------------------------------------------------------------

/**
 * Membership, cached where it can be read synchronously.
 *
 * Deciding whether to show the app required a Supabase round trip, so a
 * local-first app sat on a spinner waiting for the network to confirm something
 * it already knew. The cache paints immediately; the real check runs behind it
 * and corrects if access was revoked.
 */
// The rest clock, kept on the phone: Train is rebuilt on every visit and the
// app can be closed mid-rest, and either used to lose it. {session, endsAt}.
const REST_KEY = 'plates:rest';
/** The buzz a rest left running when Train closed, so coming back doesn't buzz twice. */
let restBuzz = null;

function readRest(sessionId) {
  try {
    const saved = JSON.parse(localStorage.getItem(REST_KEY) || 'null');
    return saved && saved.session === sessionId && saved.endsAt > Date.now() ? saved.endsAt : null;
  } catch { return null; }
}

function writeRest(sessionId, endsAt) {
  try {
    if (endsAt) localStorage.setItem(REST_KEY, JSON.stringify({ session: sessionId, endsAt }));
    else localStorage.removeItem(REST_KEY);
  } catch { /* private mode: lasts while Train is open */ }
}

// A finished estimate waiting to be reviewed — see the ui store. Per device,
// and per account so a shared phone does not hand one person another's lunch.
const READY_ESTIMATE_KEY = 'plates:ready-estimate';
const READY_ESTIMATE_MAX_MS = 24 * 3600_000;

function readReadyEstimate() {
  try {
    const saved = JSON.parse(localStorage.getItem(READY_ESTIMATE_KEY) || 'null');
    if (!saved?.result?.items?.length) return null;
    if (Date.now() - Date.parse(saved.at) > READY_ESTIMATE_MAX_MS) return null;
    return saved;
  } catch {
    return null;
  }
}

/** A banner-sized name for what is being estimated: one line, ~60 characters. */
function shortLabel(text) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > 60 ? `${s.slice(0, 57).trimEnd()}…` : s;
}

function writeReadyEstimate(entry) {
  try {
    if (entry) localStorage.setItem(READY_ESTIMATE_KEY, JSON.stringify(entry));
    else localStorage.removeItem(READY_ESTIMATE_KEY);
  } catch { /* private mode: it still waits in memory for this session */ }
}

const MEMBERSHIP_KEY = 'plates:membership';

/**
 * The training index for someone else, for their Stats. Built from the same
 * synced sessions as yours (RLS already lets the two of you read each other's)
 * and kept until the training data changes, so switching back and forth is free.
 */
let otherIndex = null;   // { email, version, index }

function indexFor(email) {
  if (!email || email === raw.indexEmail) return raw.index;
  const version = Alpine.store('data').trainVersion;
  if (otherIndex?.email !== email || otherIndex.version !== version) {
    otherIndex = { email, version, index: workout.buildIndex(raw.sessionSets, raw.sessions, email) };
  }
  return otherIndex.index;
}

/** The first session someone started on a day, or null. */
function trainedOn(data, email, date) {
  const key = food.toDateOnly(date);
  return (data.sessions ?? [])
    .filter((s) => s.owner_email === email && !s.deleted_at && s.started_at
      && food.toDateOnly(new Date(s.started_at)) === key)
    .sort((a, b) => (a.started_at < b.started_at ? -1 : 1))[0] ?? null;
}

/** The Stats tabs' order and which are hidden: a per-phone preference. */
const STATS_TABS_KEY = 'plates:stats-tabs';

function loadStatsTabs() {
  try {
    return stats.normaliseStatsTabs(JSON.parse(localStorage.getItem(STATS_TABS_KEY) || 'null'));
  } catch {
    return stats.normaliseStatsTabs(null);
  }
}

function saveStatsTabs(value) {
  try { localStorage.setItem(STATS_TABS_KEY, JSON.stringify(value)); } catch { /* private mode: lasts the session */ }
}

const readMembership = () => {
  try { return JSON.parse(localStorage.getItem(MEMBERSHIP_KEY) || 'null'); }
  catch { return null; }
};

const writeMembership = (value) => {
  try {
    if (value) localStorage.setItem(MEMBERSHIP_KEY, JSON.stringify(value));
    else localStorage.removeItem(MEMBERSHIP_KEY);
  } catch { /* private mode; we just lose the fast path */ }
};

Alpine.store('auth', {
  ready: false,
  session: null,
  isMember: false,
  isAdmin: false,
  members: [],
  error: '',

  get email() { return this.session?.user?.email ?? ''; },

  get displayName() {
    const me = this.members.find((m) => m.email?.toLowerCase() === this.email.toLowerCase());
    return me?.display_name || this.email;
  },

  /** The letter on the profile button. */
  get initial() {
    return this.displayName.trim().charAt(0).toUpperCase();
  },

  async init() {
    const { data } = await supabase.auth.getSession();
    const session = data.session ?? null;
    this.session = session;

    const cached = readMembership();
    const trusted = session && cached && cached.email === session.user?.email;

    if (trusted) {
      // Paint from what we already know. Nothing here touches the network.
      this.members = cached.members ?? [];
      this.isMember = true;
      this.isAdmin = Boolean(cached.isAdmin);
      this.ready = true;

      await Alpine.store('data').refreshCore();
      sync.start();
      Alpine.store('data').refreshTraining();
      this.verify();                       // deliberately not awaited
      Alpine.store('data').refreshApiFoods();   // upkeep, also not awaited
      Alpine.store('data').refreshRecipeNutrition();   // upkeep too
      Alpine.store('data').refreshThumbs();     // pictures for the exercise lists

      // A granted permission is not a subscription. Re-establishing it here
      // rather than only from the reminders toggle, because the toggle lives
      // inside a menu nobody opens twice — and without a subscription row the
      // idle-workout push has nowhere to go.
      push.ensureSubscribed();             // silent; never prompts
    } else {
      await this.apply(session);
      this.ready = true;
      if (this.isMember) push.ensureSubscribed();
    }

    // Every listener is called at once with the session it already has, and
    // again at each hourly token refresh. For the same member that changes
    // nothing, and asking the server again with no signal put them out of the
    // app ("isn't on the list") on every cold start at the gym.
    supabase.auth.onAuthStateChange((_event, next) => {
      if (next && this.isMember && next.user?.email === this.email) { this.session = next; return; }
      this.apply(next ?? null);
    });

    // Opened by a tap on a reminder (sw.js). Cleared so a reload doesn't reopen it.
    if (this.isMember && Alpine.store('ui').openLink(globalThis.location?.hash)) {
      history.replaceState(null, '', location.pathname + location.search);
    }

    // Opened from Android's share menu with a Walmart product. Cleared for the same reason.
    if (this.isMember && Alpine.store('ui').openShare(globalThis.location?.search)) {
      history.replaceState(null, '', location.pathname + location.hash);
    }
  },

  /** Confirm the cached membership against the server, after the app is usable. */
  async verify() {
    const { isMember, members, error } = await loadMembership();
    if (error) return;                     // offline, or the schema is unreachable

    if (!isMember) {
      writeMembership(null);
      this.isMember = false;
      this.members = [];
      return;
    }
    this.members = members;
    writeMembership({ email: this.email, members, isAdmin: this.isAdmin });
  },

  async apply(session) {
    this.session = session;

    if (!session) {
      this.isMember = false;
      this.isAdmin = false;
      this.members = [];
      sync.stop();
      return;
    }

    const { isMember, members, error } = await loadMembership();

    if (error) {
      this.error = describeError(error);
      this.isMember = false;
      return;
    }

    this.error = '';
    this.members = members;
    this.isMember = isMember;
    this.isAdmin = members.some(
      (m) => m.email?.toLowerCase() === this.email.toLowerCase() && m.is_admin,
    );

    if (isMember) {
      writeMembership({ email: this.email, members, isAdmin: this.isAdmin });

      // Paint Today, then fill in training in the background.
      await Alpine.store('data').refreshCore();
      sync.start();
      Alpine.store('data').refreshTraining();
      Alpine.store('data').refreshApiFoods();
      Alpine.store('data').refreshRecipeNutrition();
      Alpine.store('data').refreshThumbs();
    } else {
      writeMembership(null);
    }
  },

  signIn() { return signIn().catch((e) => { this.error = e.message; }); },

  async signOut() {
    // Signing out clears the phone, so upload what's waiting first, and ask
    // before throwing away anything that still couldn't go (no signal).
    await sync.sync();
    const left = await local.pendingCount();
    if (left) {
      const what = left === 1 ? 'One change hasn’t' : `${left} changes haven’t`;
      if (!confirm(`${what} uploaded yet. Signing out deletes ${left === 1 ? 'it' : 'them'} from this phone. Sign out anyway?`)) return;
    }
    await sync.stop();
    writeMembership(null);
    await local.wipe();
    await signOut();
  },
});

// ---- sync status -----------------------------------------------------------

// Recipes from the recipes app, kept on the phone; shared by the food search and the Plan tab.
Alpine.store('recipes', recipes.recipeBook({ freshMs: RECIPES_FRESH_MS }));

Alpine.store('sync', {
  online: navigator.onLine,
  status: 'idle',
  pending: 0,
  rejected: 0,
  lastSyncedAt: null,
  error: null,

  init() {
    sync.subscribe((s) => {
      const wasSyncing = this.status === 'syncing';
      Object.assign(this, s);
      // A completed pull may have brought in the other person's rows — but only
      // re-read if it actually brought something. Refreshing unconditionally
      // rebuilt the screen to show what it was already showing, and that was
      // the 0.15 layout shift a second after every load.
      if (wasSyncing && s.status === 'idle' && s.changed) Alpine.store('data').refresh();
    });
  },

  get label() {
    if (!this.online) return this.pending ? `Offline · ${this.pending} queued` : 'Offline';
    if (this.status === 'syncing') return 'Syncing…';
    if (this.status === 'error') return this.pending ? `Retrying · ${this.pending} queued` : 'Retrying…';
    if (this.pending) return `${this.pending} queued`;
    if (this.rejected) return `Synced · ${this.rejected} not saved`;
    return 'Synced';
  },

  get dotClass() {
    if (!this.online) return 'dot dot-offline';
    if (this.status === 'error') return 'dot dot-error';
    if (this.pending || this.status === 'syncing') return 'dot dot-pending';
    return 'dot dot-synced';
  },
});

// ---- local snapshot --------------------------------------------------------

/**
 * Raw rows, deliberately OUTSIDE Alpine's reactive store.
 *
 * With two years of history this holds ~6,000 sets. Proxying them meant every
 * property read in a template went through a proxy trap, and every reactive tick
 * re-ran getters that scanned the whole log — a single Train render was doing
 * millions of row comparisons. Templates depend on `version` instead, which is a
 * single reactive integer.
 */
const raw = {
  goals: [], foods: [], log: [], combos: [], templates: [], weightLog: [], dayMarks: [],
  exercises: [], routines: [], routineExercises: [], sessions: [], sessionSets: [],
  progressPhotos: [],
  mealPlans: [], shoppingItems: [], walmartItems: [], walmartProducts: [], ingredientMeasures: [], containers: [], cookRuns: [], ingredientNutrition: [], ingredientProducts: [],
  messages: [], messageReactions: [],
  index: workout.buildIndex([], [], ''),
  prior: new Map(),
  stalls: new Map(),   // exercise key → stats.stallFor(), see refreshTraining
};

/** One map per refreshTraining still reading; see there. */
const patchesInFlight = new Set();

/**
 * Read raw data while still re-rendering when it changes.
 *
 * There are two counters, not one, because `x-show` keeps a tab's component
 * mounted and reactive while it is hidden — Today and the log panel stay live
 * through an entire workout. On one shared counter, checking a set re-ran
 * `rankFoods` over the whole food log twice (Today's remaining-in-food line and
 * the log panel's results) before the tick could paint. Splitting them means a
 * set toggle touches the set rows and nothing else.
 */
function snapshot() {
  Alpine.store('data').version;        // registers the dependency
  return raw;
}

/** The training half: exercises, routines, sessions, sets, and the set index. */
function snapshotTraining() {
  Alpine.store('data').trainVersion;
  return raw;
}

/** For the one screen that reads both halves. */
function snapshotAll() {
  const store = Alpine.store('data');
  store.version;
  store.trainVersion;
  return raw;
}

/**
 * A figure worked out once and kept until something it's made from changes.
 *
 * Alpine re-runs a getter every time the page reads it, and Stats reads the
 * same ones over and over while it draws: the muscle chart read its whole
 * four-week count once per bar. Opening Stats did about forty passes over the
 * food log and every set, which on a phone was most of a second.
 *
 * `deps` must name everything the figure depends on — the data store's
 * counters (bumped on every change, including a set patched in place), whose
 * figures they are, and the date for anything that counts back from today.
 * Reading them here is also what keeps the page re-rendering when they move.
 */
function memo(page, name, deps, compute) {
  // Kept on the component, in a Map it declares as `figures`. Not keyed on
  // `this`: Alpine hands every read a new wrapper around the component, so
  // nothing keyed on it is ever found again.
  const kept = Alpine.raw(page.figures);
  const hit = kept.get(name);
  if (hit && hit.deps.length === deps.length && hit.deps.every((d, i) => Object.is(d, deps[i]))) return hit.value;
  const value = compute();
  kept.set(name, { deps, value });
  return value;
}

/** Today, for figures that count back from it, so they move on at midnight. */
function todayKey() { return food.toDateOnly(new Date(Date.now())); }

Alpine.store('data', {
  ready: false,
  version: 0,        // the food half — see snapshot()
  trainVersion: 0,   // the training half — see snapshotTraining()
  thumbsVersion: 0,  // bumped when the exercise stills arrive, see motion.js
  goals: [],
  foods: [],
  log: [],
  combos: [],
  templates: [],
  weightLog: [],
  exercises: [],
  routines: [],
  routineExercises: [],
  sessions: [],
  sessionSets: [],

  /** What Today needs: small, and read first so the app paints immediately. */
  refreshThumbs() {
    return motion.loadThumbs(() => { this.thumbsVersion++; });
  },

  async refreshCore() {
    const [goals, foods, log, combos, templates, weightLog, progressPhotos, dayMarks,
      mealPlans, shoppingItems, walmartItems, walmartProducts, ingredientMeasures, containers,
      cookRuns, ingredientNutrition, ingredientProducts, messageRows, reactionRows] = await Promise.all([
      local.all('goals'),
      local.all('foods'),
      local.all('food_log'),
      local.all('meal_combos'),
      local.all('day_templates'),
      local.all('weight_log'),
      local.all('progress_photos'),
      local.all('day_marks'),
      local.all('meal_plans'),
      local.all('shopping_items'),
      local.all('walmart_items'),
      local.all('walmart_products'),
      local.all('ingredient_measures'),
      local.all('containers'),
      local.all('cook_runs'),
      local.all('ingredient_nutrition'),
      local.all('ingredient_products'),
      local.all('messages'),
      local.all('message_reactions'),
    ]);

    Object.assign(raw, { goals, foods, log, combos, templates, weightLog, progressPhotos, dayMarks,
      mealPlans, shoppingItems, walmartItems, walmartProducts, ingredientMeasures, containers,
      cookRuns, ingredientNutrition, ingredientProducts, messages: messageRows, messageReactions: reactionRows });
    this.ready = true;
    this.version++;
  },

  /**
   * Bring API-sourced foods back in step with Open Food Facts.
   *
   * Deliberately here and not on the food sheet. Nothing in the logging path may
   * touch the network, and a lookup while the sheet is open could move the
   * calories between reading them and pressing Log.
   *
   * Not awaited by its caller and swallows its own failures: this is upkeep, and
   * upkeep must never be the reason the app did not start.
   */
  /**
   * Keep every recipe's nutrition added up from its ingredients, and written
   * onto the recipe when it changes (recipe-nutrition.js). The first pass looks
   * up each ingredient once, in the background; after that it's all local and
   * only a changed recipe is written. Upkeep: never awaited, never fails loud.
   */
  async refreshRecipeNutrition() {
    const email = Alpine.store('auth').email;
    if (!email) return;
    try {
      const list = recipes.ours(await Alpine.store('recipes').load(), Alpine.store('auth').members);
      const missed = await recipeNutrition.missedKeys();
      const { written } = await recipeNutrition.keepUp(list, this.recipeLookups({ skip: missed }));
      if (written) this.version++;
    } catch { /* upkeep; the next start carries on from what was looked up */ }
  },

  /**
   * What keepUp needs to look up a recipe's ingredients: what they weigh
   * (Gemini) and their nutrition (USDA), remembered for the household. `skip`
   * holds names that found nothing before, left out of the background pass.
   */
  recipeLookups({ skip = new Set() } = {}) {
    const email = Alpine.store('auth').email;
    return {
      nutrition: raw.ingredientNutrition,
      learned: raw.ingredientMeasures,
      learn: async ({ needWeights, needNutrition }) => {
        const weights = needWeights.filter((n) => measures.LEARNABLE.includes(n.unit));
        if (weights.length) await grocery.learnMeasures(weights, email, raw.ingredientMeasures);
        const notFound = await cook.learnNutrition(needNutrition.filter((k) => !skip.has(k)), email, raw.ingredientNutrition);
        await recipeNutrition.rememberMissed(notFound);
        await this.refreshCore();
        return { nutrition: raw.ingredientNutrition, learned: raw.ingredientMeasures };
      },
    };
  },

  async refreshApiFoods() {
    const email = Alpine.store('auth').email;
    if (!email) return;

    try {
      const { updated } = await food.refreshApiFoods(raw.foods, email, lookupBarcode);
      if (!updated.length) return;

      await this.refreshCore();
      Alpine.store('ui').flash(updated.length === 1
        ? `Updated ${updated[0].name} from Open Food Facts`
        : `Updated ${updated.length} foods from Open Food Facts`);
    } catch { /* upkeep; the local copy stands */ }
  },

  /**
   * The training tables, which are the big ones and which Today never reads.
   * With two years imported, session_sets alone is thousands of rows.
   */
  async refreshTraining() {
    // Sets patched while the reads below are in flight. A read can begin before
    // a tick's write lands and come back without it, and assigning that over
    // memory took the tick off the screen — a sync's refresh, triggered by the
    // other person logging anything, was enough. Those patches are newer than
    // anything the read can hold, so they go back on top.
    const patched = new Map();
    patchesInFlight.add(patched);
    let exercises, routines, routineExercises, sessions, sessionSets, exerciseNotes;
    try {
      [exercises, routines, routineExercises, sessions, sessionSets, exerciseNotes] = await Promise.all([
        local.all('exercises'),
        local.all('routines'),
        local.all('routine_exercises'),
        local.all('sessions'),
        local.all('session_sets'),
        local.all('exercise_notes'),
      ]);
    } finally {
      patchesInFlight.delete(patched);
    }
    if (patched.size) sessionSets = sessionSets.map((s) => patched.get(s.id) ?? s);

    Object.assign(raw, { exercises, routines, routineExercises, sessions, sessionSets, exerciseNotes });

    // Indexed once per refresh rather than per render.
    // Whoever the screens are acting as: switching to the other person makes
    // Train theirs, their workout in progress and their history.
    const who = Alpine.store('ui').viewEmail;
    raw.index = workout.buildIndex(sessionSets, sessions, who);
    raw.indexEmail = who;
    // Excluding the workout in progress, which is what makes "previous" mean the
    // last time rather than the set you just did — and makes a PR a PR against
    // history rather than against yourself ten seconds ago.
    const running = workout.activeSession(sessions, who);
    raw.prior = workout.priorForm(raw.index, running?.id ?? null);
    // Same exclusion, so a stall flag describes the sessions before today and
    // does not vanish halfway through the set that would end it.
    raw.stalls = stats.stallMap(raw.index, running?.id ?? null);
    // A workout can be going on the watch too; check for its sets more often.
    sync.workoutRunning(Boolean(running || workout.activeSession(sessions, Alpine.store('auth').email)));
    this.trainVersion++;
  },

  /**
   * Splice one changed set into the data already in memory.
   *
   * A full refresh re-reads all eleven stores and rebuilds the whole set index —
   * thousands of rows with two years imported. Checking a set was paying that
   * twice, because the weight/reps input's `change` fires before the button's
   * `click`, and it is the single most repeated interaction in the app. Nothing
   * about one set changes any of the rest, so nothing else is recomputed.
   *
   * Updates only. Adding or removing a set changes ordering and grouping, and
   * those go through the full refresh.
   */
  patchSet(row) {
    for (const patched of patchesInFlight) patched.set(row.id, row);

    const splice = (list) => {
      const i = list?.findIndex((s) => s.id === row.id) ?? -1;
      if (i !== -1) list[i] = row;
    };

    splice(raw.sessionSets);
    splice(raw.index.bySession.get(row.session_id));
    splice(raw.index.byExercise.get(row.exercise_id ?? row.exercise_name));

    const bucket = raw.index.bySession.get(row.session_id);
    if (bucket) raw.index.volumeBySession.set(row.session_id, workout.volume(bucket));

    this.trainVersion++;
  },

  async refresh() {
    await this.refreshCore();
    await this.refreshTraining();
  },
});

// ---- ui --------------------------------------------------------------------

const AWAY_MS = 5 * 60 * 1000;

Alpine.store('ui', {
  view: 'today',
  // The day being viewed and written to. Logging is always "to this date", which
  // is what makes meal prep work without a separate planning mode.
  viewDate: food.toDateOnly(new Date()),
  logOpen: window.matchMedia('(min-width: 900px)').matches,
  toast: '',
  _toastTimer: null,

  // Opening Today always starts on today: the day picked to fix yesterday's
  // log is not where the next thing eaten belongs.
  go(view) {
    if (view === 'today') this.goToday();
    this.view = view;
  },

  /**
   * The share menu opened the app with a Walmart product: it goes in the
   * catalog the shopping list picks products from. Nothing to answer; a list
   * that needs it finds it by name.
   */
  openShare(search) {
    const shared = grocery.sharedProduct(new URLSearchParams(search ?? ''));
    if (!shared) return false;
    if (!shared.itemId) {
      this.flash('That isn\'t a Walmart product. Share it from the product\'s own page.');
      return true;
    }
    this.go('plan');
    this.addShared(shared);
    return true;
  },

  async addShared(shared) {
    try {
      // Kept at once with the brand guessed, so closing the sheet loses nothing.
      const guess = grocery.splitName(shared.name);
      const row = await grocery.addProduct({
        itemId: shared.itemId,
        name: grocery.joinName(guess.name, guess.size),
        brand: guess.brand || undefined,
      }, Alpine.store('auth').email, snapshot().walmartProducts);
      await Alpine.store('data').refreshCore();
      // Then asked: the Walmart app often sends only a stock sentence for the
      // name, and a title never says where the brand ends.
      const saved = grocery.splitName(row.name);
      this.naming = {
        itemId: row.walmart_item_id, sent: Boolean(row.name),
        brand: row.brand ?? '', name: saved.name, size: saved.size, error: '',
      };
    } catch (e) {
      this.flash(`Couldn't add that product: ${e.message ?? e}`);
    }
  },

  /** A shared product to confirm: {itemId, sent, brand, name, size, error}. */
  naming: null,

  async saveNaming() {
    const n = this.naming;
    if (!n.name.trim()) { n.error = 'Type what it is.'; return; }
    const row = await grocery.addProduct({
      itemId: n.itemId, name: grocery.joinName(n.name, n.size), brand: n.brand,
    }, Alpine.store('auth').email, snapshot().walmartProducts);
    await Alpine.store('data').refreshCore();
    this.naming = null;
    this.flash(`Added ${grocery.productLabel(row)}`);
  },

  // ---- Messages from the top bar ------------------------------------------------
  //
  // The conversation lives on the Stats screen, behind the photo PIN. The top
  // bar's icon asks for it from anywhere: Stats picks the request up, puts the
  // PIN pad in front if the photos are locked, then opens the conversation.
  // Leaving it goes back to where the icon was tapped, locked again.
  chatRequested: false,
  chatReturnTo: null,
  messagesReadAt: null,   // mirrors the conversation's read mark, for the icon's dot

  /** Only the two people who have a conversation get the icon. */
  get canMessage() {
    const auth = Alpine.store('auth');
    return Boolean(messages.partnerFor(auth.members, auth.email));
  },

  get messagesUnread() {
    return messages.unreadCount(snapshot().messages, Alpine.store('auth').email, this.messagesReadAt);
  },

  /** The read mark, so the icon's dot is right before Stats has ever opened. */
  init() {
    messages.readAt().then((stamp) => { this.messagesReadAt = stamp; }).catch(() => {});
    document.addEventListener('visibilitychange', () => this.onVisibility(document.visibilityState));
  },

  // A phone keeps the app alive in the background for days, so the day set at
  // load goes stale overnight and the morning's food lands on yesterday. Back
  // after a while, the app is on today again; a quick look at another app keeps
  // the day picked.
  hiddenAt: null,
  onVisibility(state, now = Date.now()) {
    if (state === 'hidden') { this.hiddenAt = now; return; }
    if (this.hiddenAt != null && now - this.hiddenAt >= AWAY_MS) this.goToday();
  },

  openMessages() {
    if (!this.canMessage) return;
    this.chatReturnTo = this.view === 'stats' ? null : this.view;
    this.chatRequested = true;
    this.go('stats');
  },

  get date() { return food.fromDateOnly(this.viewDate); },
  get dayLabel() { return food.dayLabel(this.date); },
  get isToday() { return this.viewDate === food.toDateOnly(new Date()); },
  get isFuture() { return food.isFuture(this.date); },

  shiftDay(n) { this.viewDate = food.toDateOnly(food.addDays(this.date, n)); },
  goToday() { this.viewDate = food.toDateOnly(new Date()); },

  openLog() { this.logOpen = true; },
  closeLog() {
    if (this.choosing) { this.finishChoosing(null); return; }
    this.logOpen = false;
  },

  /**
   * The food logger, opened to choose a food rather than log one: the batch
   * sheet asks which product an ingredient was. Resolves with the food picked,
   * saved first if it came from a search or a scan, or null when backed out.
   */
  choosing: null,
  chooseFood(prompt) {
    if (this.choosing) this.finishChoosing(null);
    return new Promise((resolve) => {
      this.choosing = { prompt, resolve, wasOpen: this.logOpen };
      this.logOpen = true;
    });
  },
  finishChoosing(item) {
    const c = this.choosing;
    if (!c) return;
    this.choosing = null;
    this.logOpen = c.wasOpen;
    c.resolve(item);
  },

  get canScan() { return scanner.isSupported(); },

  /**
   * Straight to the camera from Today. The scanner lives inside the log panel's
   * component, so this opens the panel and raises a flag it watches for — one
   * tap from anywhere to a viewfinder.
   */
  scanRequested: false,
  startScan() {
    this.logOpen = true;
    this.scanRequested = true;
  },

  /**
   * "1 day" / "2 days". On the store because three screens format counts now and
   * the plural is the mistake this project has shipped four times — see
   * stats.count, which is where the logic and its test live.
   */
  count(n, singular, plural) { return stats.count(n, singular, plural); },

  flash(message) {
    this.toast = message;
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => { this.toast = ''; }, 1800);
  },

  /**
   * The post-workout popup. Lives on the ui store rather than trainPage because
   * finishing a workout leaves the Train screen's session state behind — the
   * component that raised it is mid-teardown by the time this shows.
   *
   * Dismissed by hand, not on a timer: it is the one moment worth stopping for,
   * and a toast that vanishes in 1.8s is not that.
   */
  finished: null,
  celebrate(payload) { this.finished = payload; },
  dismissFinished() { this.finished = null; },

  // ---- an AI estimate finishing in the background ---------------------------
  //
  // Closing the photo or describe sheet mid-estimate used to throw the answer
  // away when it arrived. The request was never cancelled — only ignored — so
  // now it is kept: `estimatingAway` says one is still running, and the result
  // waits in `readyEstimate` until reviewed, in localStorage so closing the app
  // does not lose it. A day old and it is dropped as stale.

  estimatingAway: '',     // what is being estimated, while its sheet is closed
  readyEstimate: readReadyEstimate(),   // { result, target, label, at } | null
  estimateRequested: false,

  holdEstimate(entry) {
    this.readyEstimate = entry;
    writeReadyEstimate(entry);
  },
  dropReadyEstimate() {
    this.readyEstimate = null;
    writeReadyEstimate(null);
  },
  /** The waiting estimate, if it is for whoever the screens are acting as. */
  get myReadyEstimate() {
    const r = this.readyEstimate;
    return r && r.owner === this.viewEmail ? r : null;
  },
  /** Open the log panel, which opens the waiting estimate where it belongs. */
  reviewEstimate() {
    this.logOpen = true;
    this.estimateRequested = true;
  },

  // ---- settings ------------------------------------------------------------
  //
  // Two separate things, and the sheet keeps them separate. Notifications is
  // whether this browser has a push subscription at all — permission lives in
  // the browser, not the database, and cannot be re-requested once denied.
  // Reminders are rows in Postgres that an Edge Function reads every minute,
  // and they are meaningless while the first is off.

  settingsOpen: false,
  notifications: 'unknown',   // unknown | unsupported | off | on | blocked
  prefs: { ...push.DEFAULT_PREFS },
  prefsBusy: false,

  openSettings() {
    this.settingsOpen = true;
    this.loadSettings();
    this.loadReminders();
  },

  /**
   * The version this phone is running: the service worker's cache, which is
   * named for it, so a phone that hasn't picked up a fix can be told apart from
   * one that has. Newest wins if an old cache is still being cleared away.
   */
  appVersion: '',
  async loadVersion() {
    try {
      const numbers = (await globalThis.caches.keys())
        .map((name) => /^plates-v(\d+)$/.exec(name)?.[1])
        .filter(Boolean)
        .map(Number);
      this.appVersion = numbers.length ? String(Math.max(...numbers)) : '';
    } catch {
      this.appVersion = '';   // no cache to read (a private tab, or no service worker): say nothing
    }
  },

  /** #reminders, from a tapped reminder notification: the sheet with its Taken button. */
  openLink(hash) {
    if (hash !== '#reminders') return false;
    this.openSettings();
    return true;
  },

  // Who is signed in, the watch, and signing out. A code from last time has
  // expired or been used, so the sheet opens without one.
  profileOpen: false,

  openProfile() {
    this.profileOpen = true;
    this.watchCode = null;
    this.loadVersion();
  },

  async loadSettings() {
    if (!push.isSupported()) this.notifications = 'unsupported';
    else if (push.permission() === 'denied') this.notifications = 'blocked';
    else {
      try { await push.ensureSubscribed(); } catch { /* surfaced by the toggle */ }
      this.notifications = (await push.isSubscribed()) ? 'on' : 'off';
    }

    await this.loadPrefs();
  },

  /** The alerts' switches of whoever the screens are acting as. */
  async loadPrefs() {
    const email = this.viewEmail;
    if (!email) return;
    try { this.prefs = await push.loadPrefs(email); } catch { /* keep the defaults */ }
  },

  /** Must run straight off the click: a prompt with no gesture is ignored. */
  async toggleNotifications() {
    if (this.notifications === 'on') {
      await push.disable();
      this.notifications = 'off';
      this.flash('Notifications off');
      return;
    }

    const result = await push.enable();
    if (result === 'granted') {
      this.notifications = 'on';
      this.flash('Notifications on');
    } else if (result === 'denied') {
      // Not recoverable from script; the browser has to be told directly.
      this.notifications = 'blocked';
    }
  },

  // ---- each other's day ----------------------------------------------------------
  //
  // The two of you can be each other: tap the avatar, pick the other person,
  // and every screen is theirs, under a bar that says so. Logging, training,
  // weighing in, goals and reminders all act as them (plates.can_write lets
  // them land). Messages, the profile's sign-in and this phone's notification
  // permission stay the signed-in person's.

  viewAs: '',        // the other person's email while viewing their day; '' is you
  whoOpen: false,    // the "whose day?" sheet

  /** The person you share with, or null — the test account has nobody. */
  get partner() {
    const auth = Alpine.store('auth');
    return auth.email ? partnerOf(auth.members ?? [], auth.email) ?? null : null;
  },

  /** Whose data the screens show: the other person while viewing, otherwise you. */
  get viewEmail() { return this.viewAs || Alpine.store('auth').email; },

  get viewName() {
    if (!this.viewAs) return Alpine.store('auth').displayName;
    return this.partner?.display_name || this.viewAs.split('@')[0];
  },

  get viewInitial() { return this.viewName.trim().charAt(0).toUpperCase(); },

  /** The avatar: the switcher when there is someone to switch to, else straight to your profile. */
  openWho() {
    if (!this.partner) return this.openProfile();
    this.whoOpen = true;
    this.loadReminders();
  },

  viewPerson(email) {
    const me = Alpine.store('auth').email;
    this.viewAs = !email || email.toLowerCase() === me.toLowerCase() ? '' : email;
    this.whoOpen = false;
    this.nudgeOpen = false;
    // Everything kept for one person is rebuilt for the other.
    this.reminderList = reminders.ownedBy(this.reminderAll ?? [], this.viewEmail);
    this.prefs = { ...push.DEFAULT_PREFS };
    this.loadPrefs();
    return Alpine.store('data').refreshTraining();
  },

  backToMe() { return this.viewPerson(''); },

  /** One person's day in a line or two, for the switcher. */
  daySummary(email) {
    const data = snapshotAll();
    const today = new Date();
    const entries = food.entriesForDay(data.log, email, today);
    const kcal = Math.round(food.sumTotals(entries).calories);
    const target = Number(food.currentGoal(data.goals, email, today)?.calorie_target) || null;
    const food1 = entries.length
      ? `${kcal.toLocaleString()}${target ? ` of ${target.toLocaleString()}` : ''} kcal`
      : 'No food logged today';

    const meds = reminders.ownedBy(this.reminderAll, email)
      .filter((r) => r.kind === 'meds' && r.enabled && (r.days ?? []).includes(today.getDay()));
    const taken = meds.filter((r) => this.reminderToday[r.id]?.taken_at).length;
    const medsLine = meds.length ? `${taken} of ${meds.length} meds taken` : '';

    const trained = trainedOn(data, email, today);
    return [food1, medsLine, trained ? `Trained: ${trained.name}` : ''].filter(Boolean);
  },

  // Nudges and cheers: one tap sends a push to the other person, through the
  // send-nudge function, which spaces nudges an hour apart.
  nudgeOpen: false,
  nudgeText: '',
  nudgeBusy: false,
  nudgePresets: ['Log what you ate today?', 'Weigh in this morning?', 'Gym today?', 'Take your meds?'],

  openNudge(text = '') {
    this.nudgeText = text;
    this.nudgeOpen = true;
  },

  async sendNudge(kind, body) {
    if (!this.viewAs || this.nudgeBusy) return;
    this.nudgeBusy = true;
    try {
      const { data, error } = await supabase.functions.invoke('send-nudge', {
        body: { to: this.viewAs, kind, body },
      });
      if (error) {
        // The function's own words ("One nudge an hour…") are in the response body.
        let message = describeError(error);
        try { message = (await error.context?.json())?.error || message; } catch { /* keep the generic one */ }
        throw new Error(message);
      }
      this.nudgeOpen = false;
      this.flash(kind === 'nudge'
        ? (data?.sent ? `Nudged ${this.viewName}` : `Saved, but ${this.viewName} has notifications off`)
        : `Cheered ${this.viewName}`);
    } catch (e) {
      this.flash(e.message || describeError(e));
    } finally {
      this.nudgeBusy = false;
    }
  },

  // ---- the Stats tabs ----------------------------------------------------------
  //
  // Here rather than on statsPage because the swipe handler moves between them
  // and the Stats screen is x-if: it remounts, and the tab you were on should
  // still be the one showing.

  statsArrangement: loadStatsTabs(),
  statsTab: null,
  statsEditing: false,

  get statsHidden() { return this.statsArrangement.hidden; },

  /** Every tab in the saved order, with whether it is hidden — the Edit tabs list. */
  get statsTabOrder() {
    return this.statsArrangement.order.map((key) => ({
      key, ...stats.STATS_TABS[key], hidden: this.statsArrangement.hidden.includes(key),
    }));
  },

  /** The tabs that show, in order. */
  get statsTabs() { return this.statsTabOrder.filter((t) => !t.hidden); },

  /**
   * The tab on screen: the chosen one while it is showing, else Body — what
   * Stats is opened for most — else the first that shows.
   */
  get statsActive() {
    const keys = this.statsTabs.map((t) => t.key);
    if (keys.includes(this.statsTab)) return this.statsTab;
    return keys.includes('body') ? 'body' : keys[0];
  },

  setStatsTab(key) { this.statsTab = key; },

  /** One tab along; false at either end, so the swipe can fall through to the app's tabs. */
  shiftStatsTab(step) {
    const keys = this.statsTabs.map((t) => t.key);
    const next = keys[keys.indexOf(this.statsActive) + step];
    if (!next) return false;
    this.statsTab = next;
    return true;
  },

  moveStatsTab(key, to) {
    const order = this.statsArrangement.order.filter((k) => k !== key);
    order.splice(Math.max(0, Math.min(order.length, to)), 0, key);
    this.statsArrangement = stats.normaliseStatsTabs({ ...this.statsArrangement, order });
    saveStatsTabs(this.statsArrangement);
  },

  /** Hide or show a tab. The last one showing stays: a Stats screen with no tabs is empty. */
  toggleStatsTab(key) {
    const hidden = this.statsArrangement.hidden;
    if (!hidden.includes(key) && this.statsTabs.length === 1) return;
    const next = hidden.includes(key) ? hidden.filter((k) => k !== key) : [...hidden, key];
    this.statsArrangement = stats.normaliseStatsTabs({ ...this.statsArrangement, hidden: next });
    saveStatsTabs(this.statsArrangement);
  },

  // ---- reminders -------------------------------------------------------------
  //
  // The list is this person's own; reminderDraft is the one open in the
  // reminder sheet, a copy, so Cancel leaves the list as it was.

  reminderList: [],           // your own rows
  reminderAll: [],            // every row you can read: yours and the other person's
  reminderToday: {},          // reminder id → today's send row (sends, taken_at)
  reminderDays: {},           // any other day Today has shown → its send rows, by reminder id
  reminderDraft: null,
  reminderBusy: false,
  reminderError: '',

  async loadReminders() {
    try {
      const all = await reminders.load();
      this.reminderList = reminders.ownedBy(all, this.viewEmail);
      this.reminderAll = all;
      this.reminderToday = await reminders.loadToday();
      this.reminderError = '';
    } catch (e) {
      this.reminderError = describeError(e);
    }
  },

  /**
   * Today's ticks read again. Taken on a notification is recorded by the
   * server while the app sits in the background, and an installed app stays
   * open for days, so what it read at start goes stale. Offline it keeps what
   * it had.
   */
  async refreshTaken() {
    try {
      this.reminderToday = await reminders.loadToday();
    } catch {
      // The next return to the app tries again.
    }
  },

  reminderTitle(r) { return reminders.title(r); },
  reminderDetail(r) { return reminders.detail(r); },
  reminderTime(r) { return reminders.timeLabel(r.at_time); },
  dayNames: reminders.DAY_NAMES,

  sendsOn(day) {
    return day === food.toDateOnly(new Date()) ? this.reminderToday : (this.reminderDays[day] ?? {});
  },

  /** Another day's check-offs, so Today's meds row is true on any day it shows. */
  async loadSendsOn(day) {
    if (day === food.toDateOnly(new Date())) return;
    try {
      this.reminderDays = { ...this.reminderDays, [day]: await reminders.loadDay(day) };
    } catch {
      // Off the logging path: the row shows the doses unticked, as before it loaded.
    }
  },

  /**
   * "Taken 8:02am" for a med, "Done 12:40pm" for food, checked off on the day
   * (today unless given); or ''. A day ticked afterwards says only "Taken" —
   * its stamp is when the tap happened, not when the dose was.
   */
  takenLabel(r, day = food.toDateOnly(new Date())) {
    const at = this.sendsOn(day)[r.id]?.taken_at;
    if (!at) return '';
    const d = new Date(at);
    if (food.toDateOnly(d) !== day) return reminders.checkOffWord(r);
    return `${reminders.checkOffWord(r)} ${reminders.timeLabel(`${d.getHours()}:${d.getMinutes()}`)}`;
  },

  checksOff(r) { return reminders.checksOff(r); },
  checkOffWord(r) { return reminders.checkOffWord(r); },
  canPersist(r) { return reminders.canPersist(r); },

  /** The rows gathered into reminders, each with all its times, in the member's order. */
  get reminderSeries() { return reminders.seriesOf(this.reminderList); },

  /** What fires next, for the top of the page. */
  get reminderNext() { return reminders.nextUp(this.reminderList); },

  newKinds: reminders.NEW_KINDS,
  kindPicking: false,      // the "what should it remind you about?" sheet
  reminderOrdering: false, // the list in drag-to-reorder mode

  newReminder(kind) {
    this.kindPicking = false;
    this.reminderDraft = reminders.blank(kind);
    this.reminderError = '';
  },

  editReminder(series) {
    this.reminderDraft = reminders.draftOf(series);
    this.reminderError = '';
  },

  addReminderTime() { this.reminderDraft = reminders.addTime(this.reminderDraft); },
  removeReminderTime(index) { this.reminderDraft = reminders.removeTime(this.reminderDraft, index); },

  toggleReminderDay(index, day) {
    const time = this.reminderDraft.times[index];
    time.days = time.days.includes(day) ? time.days.filter((d) => d !== day) : [...time.days, day];
  },

  get reminderProblem() { return this.reminderDraft ? reminders.problem(this.reminderDraft) : ''; },

  /** The fixed two have one time each — the server keeps one row of each kind. */
  get reminderCanAddTime() {
    return Boolean(this.reminderDraft) && !reminders.isFixed(this.reminderDraft);
  },

  async saveReminder() {
    if (this.reminderProblem) return;
    this.reminderBusy = true;
    const { key, removed } = this.reminderDraft;
    try {
      const saved = await reminders.saveSeries(this.reminderDraft, this.viewEmail);
      const keep = this.reminderList.filter((r) => (r.series_id ?? r.id) !== key && !removed.includes(r.id));
      this.reminderList = reminders.sorted([...keep, ...saved]);
      this.reminderDraft = null;
      this.flash('Reminder saved');
    } catch (e) {
      this.reminderError = describeError(e);
    } finally {
      this.reminderBusy = false;
    }
  },

  /** The switch on a reminder: every time of it at once, saved straight away, put back on failure. */
  async toggleReminder(series) {
    const next = !series.enabled;
    const ids = series.rows.map((r) => r.id);
    const flip = (on) => {
      this.reminderList = this.reminderList.map((x) => (ids.includes(x.id) ? { ...x, enabled: on } : x));
    };
    flip(next);
    try {
      for (const r of series.rows) await reminders.save({ ...r, enabled: next });
      this.flash(`${series.title} ${next ? 'on' : 'off'}`);
    } catch (e) {
      flip(!next);
      this.flash(describeError(e));
    }
  },

  async deleteReminder() {
    const { key, times, removed } = this.reminderDraft;
    const ids = [...times.filter((t) => !t.isNew).map((t) => t.id), ...removed];
    this.reminderBusy = true;
    try {
      for (const id of ids) await reminders.remove(id);
      this.reminderList = this.reminderList.filter((r) => (r.series_id ?? r.id) !== key && !ids.includes(r.id));
      this.reminderDraft = null;
      this.flash('Reminder deleted');
    } catch (e) {
      this.reminderError = describeError(e);
    } finally {
      this.reminderBusy = false;
    }
  },

  /**
   * A drag in Edit order. Every reminder gets its place written, not just the
   * one moved, so an order is never half old and half new; rows already in the
   * right place are not sent.
   */
  async moveReminder(key, to) {
    const order = this.reminderSeries.map((s) => s.key).filter((k) => k !== key);
    order.splice(Math.max(0, Math.min(order.length, to)), 0, key);
    const before = this.reminderList;
    const place = new Map(order.map((k, i) => [k, i]));
    this.reminderList = before.map((r) => ({ ...r, sort_order: place.get(r.series_id ?? r.id) }));
    try {
      for (const r of this.reminderList) {
        if (before.find((b) => b.id === r.id)?.sort_order !== r.sort_order) await reminders.setOrder(r.id, r.sort_order);
      }
    } catch (e) {
      this.reminderList = before;
      this.flash(describeError(e));
    }
  },

  /** "Send a test": the first time of a reminder, now, to this person's phones. */
  async testReminder(series) {
    try {
      const result = await reminders.sendTest(series.rows[0].id);
      this.flash(result?.sent ? 'Test sent' : 'Nothing sent: notifications are off on every phone');
    } catch (e) {
      this.flash(describeError(e));
    }
  },

  /** The automatic alerts' switches, saved straight away and put back on failure. */
  async togglePref(key) {
    const email = this.viewEmail;
    const before = this.prefs[key];
    this.prefs = { ...this.prefs, [key]: !before };
    this.prefsBusy = true;
    try {
      this.prefs = await push.savePrefs(email, { [key]: !before });
    } catch (e) {
      this.prefs = { ...this.prefs, [key]: before };
      this.flash(describeError(e));
    } finally {
      this.prefsBusy = false;
    }
  },

  /** Checked off today, from the list — for a dose taken without the notification. */
  async toggleTaken(r, day = food.toDateOnly(new Date())) {
    const isToday = day === food.toDateOnly(new Date());
    const was = this.sendsOn(day)[r.id] ?? null;
    const taking = !was?.taken_at;
    try {
      const at = await reminders.setTaken(r.id, taking, day);
      const sends = { ...this.sendsOn(day), [r.id]: { ...was, taken_at: at } };
      if (isToday) this.reminderToday = sends;
      else this.reminderDays = { ...this.reminderDays, [day]: sends };
      this.flash(taking ? `${reminders.title(r)}: ${reminders.checkOffWord(r).toLowerCase()}` : 'Unmarked');
    } catch (e) {
      this.flash(describeError(e));
    }
  },

  // ---- pairing a watch -------------------------------------------------------
  //
  // The code lives only in this sheet's memory: it works once and dies in five
  // minutes, so there is nothing worth keeping once the sheet closes.

  watchCode: null,   // { code, expiresAt }
  watchBusy: false,

  async pairWatch() {
    this.watchBusy = true;
    try {
      this.watchCode = await watch.createPairing();
    } catch (e) {
      this.flash(describeError(e));
    } finally {
      this.watchBusy = false;
    }
  },

  get watchCodeText() { return this.watchCode ? watch.formatCode(this.watchCode.code) : ''; },
  get watchExpiryText() { return this.watchCode ? watch.expiryLabel(this.watchCode.expiresAt) : ''; },

  get notificationLabel() {
    return {
      unknown: 'Checking…',
      unsupported: 'Not supported in this browser',
      off: 'Off',
      on: 'On',
      blocked: 'Blocked in your browser settings',
    }[this.notifications];
  },
});

// ---- today -----------------------------------------------------------------

/** A day's chip, and the end of its name in the strip's spoken label. */
const STATUS_TEXT = {
  complete: 'Complete',
  incomplete: 'Incomplete',
  today: 'In progress',
  unreviewed: 'Not reviewed',
  empty: 'Not logged',
  future: 'Ahead',
};

/** The four average tiles (Today's week, Stats' goals) from food.completedAverages. */
/**
 * A save that runs once at a time. Its sheet closes only after the write, so a
 * second tap before then used to log the food, or copy the whole day, twice.
 */
function once(fn) {
  let going = false;
  return async function (...args) {
    if (going) return;
    going = true;
    try { return await fn.apply(this, args); } finally { going = false; }
  };
}

function averageTiles(avg) {
  return [['calories', 'Calories'], ['protein_g', 'Protein'], ['carbs_g', 'Carbs'], ['fat_g', 'Fat']]
    .map(([key, label]) => ({
      key, label,
      text: avg[key] === null ? '–' : `${avg[key]}%`,
      width: Math.min(100, avg[key] ?? 0),
    }));
}

/**
 * The count chip before a food has a count: tapping it asks what one serving
 * is. "Pieces" until told otherwise; the word asked for can be anything.
 */
const UNKNOWN_COUNT = { key: 'count', label: 'Pieces', unit: 'pieces' };

/** The food's two count fields from what was typed, or null if not usable. */
function countFields(count, word) {
  const n = Number(count);
  const w = String(word ?? '').trim().slice(0, 30);
  return n > 0 && w ? { serving_count: n, serving_count_unit: w } : null;
}

Alpine.data('todayPage', () => ({
  get email() { return Alpine.store('ui').viewEmail; },   // the other person's while viewing their day
  get date() { return Alpine.store('ui').date; },
  get data() { return snapshot(); },

  get goal() {
    return food.currentGoal(this.data.goals, this.email, this.date);
  },

  get entries() {
    return food.entriesForDay(this.data.log, this.email, this.date);
  },

  get totals() { return food.sumTotals(this.entries); },

  // ---- the plan --------------------------------------------------------------
  //
  // Planned entries stack against the targets without claiming they were eaten:
  // the headline numbers stay what actually happened, and the plan appears as a
  // projection — ghost segments on the bars, and a second "left" figure.

  get plannedEntries() {
    return food.plannedForDay(this.data.log, this.email, this.date);
  },

  get plannedTotals() { return food.sumTotals(this.plannedEntries); },

  /** What would be left if every planned entry gets eaten. */
  get afterPlan() {
    if (!this.calorieTarget) return null;
    return Math.round(this.calorieTarget - this.totals.calories - this.plannedTotals.calories);
  },

  async confirmPlanned(entry) {
    await food.confirmPlanned(entry);
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash('Logged');
  },

  // ---- the week strip and the rings -----------------------------------------------
  //
  // Monday to Sunday around the day on screen. Each day is measured against the
  // goal that was in force on it, so changing a target next month does not
  // redraw last week's rings.

  init() {
    // Today's doses for the Meds card. Off the logging path: a failure here
    // leaves the card empty and says nothing, the notifications page reports it.
    Alpine.store('ui').loadReminders();
    this.$watch('$store.ui.viewDate', (day) => Alpine.store('ui').loadSendsOn(day));
    // Coming back to the app, and the worker saying Taken was recorded while
    // the app is on screen behind the notification shade.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') Alpine.store('ui').refreshTaken();
    });
    navigator.serviceWorker?.addEventListener('message', (event) => {
      if (event.data === 'reminder-taken') Alpine.store('ui').refreshTaken();
    });
  },

  /**
   * The past seven days, ending today — or ending on the day on screen, once
   * that is further back than a week (or ahead, on a plan).
   */
  get stripEnd() {
    return food.stripEnd(Alpine.store('ui').viewDate, food.toDateOnly(new Date()));
  },

  get weekDays() {
    const data = { log: this.data.log, goals: this.data.goals, marks: this.data.dayMarks };
    return food.sevenDaysTo(food.fromDateOnly(this.stripEnd))
      .map((d) => food.dayAgainstGoal(data, this.email, d));
  },

  get week() {
    const viewDate = Alpine.store('ui').viewDate;
    const todayKey = food.toDateOnly(new Date());
    return this.weekDays.map((d) => {
      const status = food.dayStatus(d, todayKey);
      return {
        key: d.key,
        letter: d.date.toLocaleDateString(undefined, { weekday: 'narrow' }),
        on: d.key === viewDate,
        isFuture: status === 'future',
        svg: rings.svg(rings.fromTotals(d.totals, d.targets), { kind: 'mini' }),
        markSvg: rings.markIcon(status),
        aria: `${d.date.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}, ${STATUS_TEXT[status].toLowerCase()}`,
      };
    });
  },

  pickDay(key) { Alpine.store('ui').viewDate = key; },

  get dayDate() {
    return this.date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  },

  get status() {
    const key = food.dayStatus(
      { key: Alpine.store('ui').viewDate, mark: this.viewMark, logged: this.entries.length },
      food.toDateOnly(new Date()),
    );
    return { key, text: STATUS_TEXT[key] };
  },

  get dayTargets() {
    return {
      calories: this.calorieTarget,
      protein_g: this.target('protein_g'),
      carbs_g: this.target('carbs_g'),
      fat_g: this.target('fat_g'),
    };
  },

  get ringsSvg() {
    const t = this.totals;
    const label = `${this.round(t.calories)} kcal, ${this.round(t.protein_g)} g protein, `
      + `${this.round(t.carbs_g)} g carbs, ${this.round(t.fat_g)} g fat`;
    // The plan rides on the rings as a faded segment, as it did on the old bars.
    const planned = this.plannedEntries.length ? this.plannedTotals : null;
    const plan = planned ? `, plus ${this.round(planned.calories)} kcal planned` : '';
    return rings.svg(rings.fromTotals(t, this.dayTargets, planned), { kind: 'big', label: label + plan });
  },

  /** The four lines beside the rings: amount, target, share, and how far over. */
  get ringRows() {
    return [
      { key: 'calories',  label: 'Calories', unit: '',   nutrient: { key: 'calories',  name: 'Calories', unit: ' kcal' } },
      { key: 'protein_g', label: 'Protein',  unit: ' g', nutrient: { key: 'protein_g', name: 'Protein',  unit: 'g' } },
      { key: 'carbs_g',   label: 'Carbs',    unit: ' g', nutrient: { key: 'carbs_g',   name: 'Carbs',    unit: 'g' } },
      { key: 'fat_g',     label: 'Fat',      unit: ' g', nutrient: { key: 'fat_g',     name: 'Fat',      unit: 'g' } },
    ].map((row) => {
      const value = this.round(this.totals[row.key]);
      const target = this.dayTargets[row.key];
      const pct = target ? Math.round((this.totals[row.key] / target) * 100) : null;
      return {
        ...row,
        value: value.toLocaleString(),
        of: target ? `/ ${target.toLocaleString()}${row.unit} · ${pct}%` : 'no target',
        over: pct !== null && pct > 100,
        overText: pct !== null && pct > 100 ? `+${pct - 100}% over` : '',
        planned: this.plannedLine(row),
      };
    });
  },

  /**
   * Where one number lands with the plan eaten: "→ 148 g", on the row's own
   * line so the card doesn't grow. Empty when nothing is planned. The one
   * calorie line under the rings didn't say what the plan did to protein.
   */
  plannedLine(row) {
    if (!this.plannedEntries.length) return '';
    const total = this.round(this.totals[row.key] + this.plannedTotals[row.key]);
    return `→ ${total.toLocaleString()}${row.unit}`;
  },

  /** The line under the rings: what is left today, or how a past day landed. */
  get ringNote() {
    if (!this.calorieTarget) return 'No calorie target set';
    const left = this.remaining;
    if (Alpine.store('ui').isToday) {
      return left >= 0 ? `${left.toLocaleString()} kcal left` : `${(-left).toLocaleString()} kcal over`;
    }
    if (!this.entries.length) return 'Nothing logged';
    if (left === 0) return 'Right on the calorie target';
    return left > 0 ? `${left.toLocaleString()} kcal under target` : `${(-left).toLocaleString()} kcal over target`;
  },

  /**
   * The average complete day of the seven on screen, as a full label — what
   * the Average day card showed before the tiles. Counted up to today, so days
   * that haven't happened yet are never part of it.
   */
  weekLabelOpen: false,
  get weekLabel() {
    const days = this.weekDays;
    const today = food.toDateOnly(new Date());
    const upTo = days.filter((d) => d.key <= today);
    if (!upTo.length) return { ...food.weeklyNutritionLabel([], this.email), loggedDays: 0 };
    return food.weeklyNutritionLabel(this.data.log, this.email, {
      end: upTo.at(-1).date, days: upTo.length, marks: this.data.dayMarks,
    });
  },

  /** The week's tiles: each macro's average share of target, complete days only. */
  get weekAverages() {
    const avg = food.completedAverages(this.weekDays);
    const days = this.weekDays;
    const title = this.stripEnd === food.toDateOnly(new Date()) ? 'Last 7 days'
      : `7 days to ${days.at(-1).date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
    const sub = avg.count
      ? `average of ${stats.count(avg.count, 'complete day')}`
      : 'counts days once you mark them complete';
    return { title, sub, tiles: averageTiles(avg), count: avg.count };
  },

  // ---- meds ------------------------------------------------------------------

  /** Every meds reminder that is on, whatever its days. */
  get allMeds() {
    const ui = Alpine.store('ui');
    return ui.reminderList.filter((r) => r.kind === 'meds' && r.enabled);
  },

  /** The day on screen's doses: the meds that fall on its weekday. */
  get meds() {
    const weekday = this.date.getDay();
    return this.allMeds.filter((r) => (r.days ?? []).includes(weekday));
  },

  /**
   * The row shows on every day once there are any meds, even a day with none
   * due, so stepping between days never moves what sits under it.
   */
  get hasMeds() { return this.allMeds.length > 0; },

  /** On today or a day gone — a dose ahead hasn't happened. */
  get canTakeMeds() { return !Alpine.store('ui').isFuture; },

  medTaken(m) { return Alpine.store('ui').takenLabel(m, Alpine.store('ui').viewDate); },

  /** The workout started on the day on screen, for the card under the rings. */
  get trained() {
    const s = trainedOn(snapshotAll(), this.email, this.date);
    if (!s) return null;
    const mins = s.ended_at ? Math.round((Date.parse(s.ended_at) - Date.parse(s.started_at)) / 60_000) : null;
    return { name: s.name || 'Workout', line: mins ? `${mins} min` : 'In progress' };
  },

  get medsSummary() {
    const taken = this.meds.filter((m) => this.medTaken(m)).length;
    return `${taken} of ${this.meds.length} taken`;
  },

  medLine(m) {
    const taken = this.medTaken(m);
    const at = reminders.timeLabel(m.at_time);
    return taken ? `${at} · ${taken.toLowerCase()}` : at;
  },

  // ---- marking a day complete ------------------------------------------------

  /** true | false | null for the day on screen. */
  get viewMark() {
    return food.isComplete(this.data.dayMarks, this.email, Alpine.store('ui').viewDate);
  },

  /** Unreviewed taps to complete; after that it flips between yes and no. */
  async toggleDayMark() {
    const next = this.viewMark !== true;
    await food.setDayMark(this.data.dayMarks, this.email, Alpine.store('ui').viewDate, next);
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash(next ? 'Day marked complete' : 'Day marked incomplete');
  },

  /** The whole label for the day, behind its toggle. */
  labelOpen: false,
  get dayNutrition() { return food.dayNutritionLabel(this.entries); },

  /**
   * Its button, named apart from the Weekly label beside the averages:
   * "Today's label" on today, "Day label" on any other day.
   */
  get dayLabelButton() {
    const name = Alpine.store('ui').isToday ? 'today\'s label' : 'day label';
    return this.labelOpen ? `Hide ${name}` : name[0].toUpperCase() + name.slice(1);
  },

  /** The tapped label row — opens the who-contributed sheet. */
  nutrientDetail: null,
  openNutrient(row) { this.nutrientDetail = { key: row.key, name: row.name, unit: row.unit }; },
  get nutrientItems() {
    return this.nutrientDetail
      ? food.nutrientContributions(this.entries, this.nutrientDetail.key)
      : { items: [], unreported: 0 };
  },
  nutrientAmount(value) {
    const rounded = Math.round(Number(value) * 10) / 10;
    return `${rounded.toLocaleString()}${this.nutrientDetail?.unit ?? ''}`;
  },

  get calorieTarget() { return Number(this.goal?.calorie_target) || null; },

  get remaining() {
    if (!this.calorieTarget) return null;
    return Math.round(this.calorieTarget - this.totals.calories);
  },

  target(macro) {
    const key = { protein_g: 'protein_target_g', carbs_g: 'carbs_target_g', fat_g: 'fat_target_g' }[macro];
    return Number(this.goal?.[key]) || null;
  },

  round(n) { return Math.round(Number(n) || 0); },

  async removeEntry(id) {
    await food.deleteEntry(id);
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash('Removed');
  },

  amountLabel(quantity, unit) { return food.amountLabel(quantity, unit); },

  // ---- editing a logged amount ---------------------------------------------
  //
  // Everything needed to correct a mis-tapped amount was already on the entry;
  // the row just had no way to be opened. Weight is offered as a lens over
  // servings rather than a second unit, so the entry keeps reading the way it
  // was logged no matter which box you typed the number into.

  edit: null,       // { entry, item, amount, lens }
  sizeInput: '',    // one-time capture, for a food with no serving size yet
  sizeUnit: 'g',
  countInput: '',   // "one serving is 4 pieces", see applyEditCount()
  countWord: 'pieces',
  countEditing: false,

  openEdit(entry) {
    const item = this.data.foods.find((f) => f.id === entry.food_id) ?? null;
    const basis = this.basisFor(entry, item);
    this.edit = {
      entry, item,
      amount: Number(entry.quantity),
      // Opened on the unit it was logged in, whatever that was.
      lens: food.lensesFor(basis)[0]?.key ?? 'measure',
      // A logged meal's foods, changeable for this entry only. `amount` is each
      // one's share of the meal as logged; the portion scales them all.
      items: Array.isArray(entry.items) ? entry.items.map((i) => ({ ...i, amount: Number(i.quantity) || 0 })) : null,
    };
    this.sizeInput = '';
    this.sizeUnit = item?.serving_size_unit ?? 'g';
    this.countInput = '';
    this.countWord = item?.serving_count_unit ?? 'pieces';
    this.countEditing = false;
  },

  closeEdit() { this.edit = null; },

  /**
   * What to convert against: the entry's own snapshot, dressed as a food.
   *
   * The snapshot, not the food row, because that is what scaleEntry scales from
   * — fixing an amount you mis-tapped must not quietly pull in a food that has
   * been edited or rescanned since. The serving size is the one thing borrowed
   * from the food, since an entry never recorded one.
   */
  basisFor(entry, item) {
    const qty = Number(entry?.quantity) || 0;

    // A zero-amount entry holds no ratio, so the food it came from is the only
    // basis left — the same fallback scaleEntry makes, for the same reason.
    if (!qty) return item ?? null;

    return {
      serving_unit: entry.unit,
      serving_qty: qty,
      calories: entry.calories,
      serving_size: item?.serving_size ?? null,
      serving_size_unit: item?.serving_size_unit ?? null,
      serving_count: item?.serving_count ?? null,
      serving_count_unit: item?.serving_count_unit ?? null,
    };
  },

  get editBasis() {
    return this.edit ? this.basisFor(this.edit.entry, this.edit.item) : null;
  },

  /**
   * The chips this entry can offer.
   *
   * The measure chip is offered even when nothing is on record for what one
   * serving weighs — selecting it is how the food gets told, via the notice
   * underneath. Every other chip only appears once it can be honoured.
   */
  get editLenses() {
    // A meal is counted in portions of itself; it has no weight or label to convert to.
    if (this.editIsMeal) return [{ key: 'serving', label: 'Servings', unit: 'serving' }];
    const lenses = this.editBasis ? food.lensesFor(this.editBasis) : [];
    if (this.canMeasure && !this.servingSize && !lenses.some((l) => l.key === 'measure')) {
      lenses.splice(1, 0, { key: 'measure', label: this.servingSizeUnit, unit: this.servingSizeUnit });
    }
    // Same for a count: offered before it is known, and asked for when tapped.
    if (this.canMeasure && !food.servingCount(this.edit.item)) {
      lenses.splice(1, 0, UNKNOWN_COUNT);
    }
    return lenses;
  },

  /** From the entry's own snapshot, so it is a label for what you ate. */

  get editLabel() { return food.nutritionLabel(this.editMacros); },
  get editSource() { return food.sourceLabel(this.edit?.item, Alpine.store('auth').members, Alpine.store('auth').email); },

  get editServingLabel() {
    if (!this.edit) return '';
    return food.amountLabel(this.editQuantity, this.edit.entry.unit);
  },

  /**
   * What one serving is in the source's own words, for the line under the
   * label's serving size.
   *
   * Its own line rather than folded into the amount above, because it describes
   * one serving while that line describes however many are being logged —
   * "1.5 servings (2 skewers)" would be false, and pluralising it into
   * "3 skewers" would be inventing a figure nobody published.
   */
  get editServingText() {
    return this.edit?.item?.serving_text || food.servingCountText(this.edit?.item);
  },

  editMax() { return food.LENS_MAX[this.edit?.lens] ?? 100; },
  editStepSize() { return food.LENS_STEP[this.edit?.lens] ?? 1; },

  get editUnitLabel() {
    const lens = this.editLenses.find((l) => l.key === this.edit?.lens);
    if (!lens) return '';
    if (lens.key === 'count') return food.countWord(this.editAmount, lens.unit);
    if (lens.key !== 'serving') return lens.unit;
    return this.editAmount === 1 ? 'serving' : 'servings';
  },

  /** Only worth saying when the box is not already showing what gets stored. */
  get editStoredLabel() {
    if (!this.edit || this.editLenses[0]?.key === this.edit.lens) return '';
    return `Logged as ${food.amountLabel(this.editQuantity, this.edit.entry.unit)}`;
  },

  /**
   * What one serving of this food measures. Null is not a failure — it means
   * nobody has told this food yet, and the sheet asks once.
   */
  get servingSize() {
    return Number(this.edit?.item?.serving_size) || null;
  },

  get servingSizeUnit() { return this.edit?.item?.serving_size_unit ?? 'g'; },

  /**
   * Only a serving can be looked at through a weight. A food already logged in
   * grams is its own lens, and one with no food row behind it — a deleted food,
   * or an entry from a photo estimate — has nothing to convert against.
   */
  get canMeasure() {
    return !!this.edit?.item && this.edit.entry.unit === 'serving';
  },

  /**
   * The number in the box. Cleared to empty by the input while typing, which
   * would otherwise reach the macros as NaN and render every one of them blank.
   */
  get editAmount() { return Number(this.edit?.amount) || 0; },

  /**
   * Switching chips respells the amount; the entry is not touched.
   *
   * Through the quantity both ways, so tapping around the row and back comes
   * home to the number it started on rather than drifting on each hop.
   */
  setLens(lens) {
    if (!this.edit || this.edit.lens === lens) return;

    const quantity = this.editQuantity;
    this.edit.lens = lens;

    // Nothing to convert against yet — the notice below the chips is about to
    // ask, and applyServingSize picks the amount back up.
    const basis = this.editBasis;
    if (basis) {
      this.edit.amount = food.fromQuantity(basis, quantity, lens);
      this.edit.held = { amount: this.edit.amount, quantity };
    }
  },

  /**
   * Teach the food what one serving measures.
   *
   * Written onto the food rather than held for this edit, so it is asked once
   * and then known everywhere — including the next time this food is logged.
   */
  async applyServingSize() {
    const size = Number(this.sizeInput);
    if (!(size > 0) || !this.edit?.item) return;

    this.edit.item = await food.saveFood({
      ...this.edit.item,
      serving_size: size,
      serving_size_unit: this.sizeUnit.trim() || 'g',
    });
    this.edit.amount = Math.round(this.editAmount * size * 10) / 10;
    this.sizeInput = '';
    await Alpine.store('data').refresh();
  },

  editCount() { return food.servingCount(this.edit?.item); },
  get editCountText() { return food.servingCountText(this.edit?.item); },

  /**
   * The count lens is lit and has nothing to count by yet, or Change was
   * tapped beside it. Asked over the amount; Add on the label asks there.
   */
  get editAsksCount() {
    return this.edit?.lens === 'count' && (this.countEditing === 'chip' || !food.servingCount(this.edit.item));
  },

  /** Only a food counted in servings can say how many of something a serving is. */
  get editCanCount() {
    return this.canMeasure;
  },

  /** Open the count form, over the amount ('chip') or in the label ('label'). */
  startEditCount(where) {
    this.countInput = String(this.editCount()?.count ?? '');
    this.countEditing = where;
  },

  /** "One serving is 4 pieces", for the food; asked once like the weight is. */
  async applyEditCount() {
    const fields = countFields(this.countInput, this.countWord);
    if (!fields || !this.edit?.item) return;

    const quantity = this.editQuantity;
    this.edit.item = await food.saveFood({ ...this.edit.item, ...fields });
    // Spelled in whichever chip is lit: Add on the label leaves servings as servings.
    this.edit.amount = food.fromQuantity(this.editBasis, quantity, this.edit.lens);
    this.edit.held = { amount: this.edit.amount, quantity };
    this.countInput = '';
    this.countEditing = false;
    await Alpine.store('data').refresh();
  },

  /** The number in the box, back in the entry's own unit. */
  get editQuantity() {
    const basis = this.editBasis;
    if (!basis) return this.editAmount;
    // Unchanged since a chip was tapped: the amount it came from, not the
    // rounded number shown (37 g is 6 kcal, and 6 kcal back is 39.6 g).
    const held = this.edit.held;
    if (held && held.amount === this.edit.amount) return held.quantity;
    return food.toQuantity(basis, this.editAmount, this.edit.lens);
  },

  /** The step follows the lens: half a serving, or ten of whatever it weighs. */
  editStep(direction) {
    if (!this.edit) return;
    const size = food.LENS_STEP[this.edit.lens] ?? 1;
    const next = this.editAmount + Math.sign(direction) * size;
    this.edit.amount = Math.max(0, Math.round(next * 100) / 100);
  },

  get editMacros() {
    // Empty object rather than null, for the reason sheetMacros gives: Alpine
    // flushes this sheet's bindings after `edit` is cleared but before the
    // template unmounts, and a null throws on every one of them.
    if (!this.edit) return {};
    if (this.editIsMeal) return food.mealTotals(this.editMealItems);
    // fillGaps: an entry logged before its food learned its saturated fat should
    // still show it. Only the blanks are filled; recorded figures stay frozen.
    return food.scaleEntry(this.edit.entry, this.editQuantity, this.edit.item, { fillGaps: true });
  },

  /** The same bars and tag as the amount sheet, for an entry already logged. */
  get editShare() { return food.calorieShare(this.editMacros); },
  get editHighProtein() { return food.isHighProtein(this.editMacros); },

  // ---- a logged meal's foods ---------------------------------------------------

  get editIsMeal() { return Array.isArray(this.edit?.items); },

  /** The portion against what was logged: 2 servings of a meal logged as 1 doubles every food. */
  get editMealFactor() {
    const logged = Number(this.edit?.entry.quantity);
    return logged > 0 ? this.editQuantity / logged : 1;
  },

  /** Each food at the amount it would save as, with its figures. */
  get editMealItems() {
    if (!this.editIsMeal) return [];
    const factor = this.editMealFactor;
    return this.edit.items.map((i) => food.scaleMealItem(i, i.amount * factor));
  },

  /** A food's amount typed in at the current portion; kept as its share of the meal as logged. */
  setMealItemAmount(index, value) {
    const factor = this.editMealFactor;
    if (!(factor > 0)) return;
    this.edit.items[index].amount = Math.max(0, Number(value) || 0) / factor;
  },

  /** The builder's steps: half a serving, or ten of anything weighed. */
  stepMealItem(index, direction) {
    const shown = this.editMealItems[index];
    const size = shown.unit === 'serving' ? 0.5 : 10;
    this.setMealItemAmount(index, Math.max(0, Math.round((Number(shown.quantity) + Math.sign(direction) * size) * 10) / 10));
  },

  removeMealItem(index) { this.edit.items.splice(index, 1); },

  async saveEdit() {
    const { entry, item } = this.edit;
    if (this.editIsMeal) {
      await food.updateMealEntry({ entry, quantity: this.editQuantity, items: this.editMealItems });
      this.closeEdit();
      await Alpine.store('data').refresh();
      Alpine.store('ui').flash('Updated');
      return;
    }
    await food.updateEntry({ entry, quantity: this.editQuantity, food: item });

    this.closeEdit();
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash('Updated');
  },

  // ---- meal prep -----------------------------------------------------------

  prep: null,       // 'copy' | 'save' | 'apply'
  copyCount: 3,
  templateName: '',

  openPrep(mode) {
    this.prep = mode;
    this.templateName = '';
  },
  closePrep() { this.prep = null; },

  get templates() { return this.data.templates; },

  /** Cook once, eat for the next N days. */
  copyForward: once(async function () {
    // The box takes typing too: blank, 0, 2.5 or 500 all meant something odd.
    const days = Math.min(14, Math.max(1, Math.round(Number(this.copyCount)) || 1));
    this.copyCount = days;
    const targets = Array.from({ length: days }, (_, i) => food.addDays(this.date, i + 1));
    const rows = await food.copyDay({
      log: this.data.log,
      ownerEmail: this.email,
      from: this.date,
      targets,
    });

    this.closePrep();
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash(`Copied ${stats.count(rows.length, 'entry', 'entries')} to ${stats.count(days, 'day')}`);
  }),

  async saveAsTemplate() {
    const name = this.templateName.trim();
    if (!name) return;

    await food.saveDayTemplate({
      name,
      log: this.data.log,
      ownerEmail: this.email,
      date: this.date,
    });

    this.closePrep();
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash(`Saved “${name}”`);
  },

  applyTemplate: once(async function (template) {
    const rows = await food.applyDayTemplate({
      template,
      ownerEmail: this.email,
      date: this.date,
    });

    this.closePrep();
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash(`Added ${stats.count(rows.length, 'entry', 'entries')}`);
  }),

  async removeTemplate(template) {
    await food.deleteTemplate(template.id);
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash('Template deleted');
  },
}));

// ---- log -------------------------------------------------------------------

/**
 * A food saved before scanned foods were stored as servings.
 *
 * Only OFF rows qualify: a hand-entered food measured in grams is measured in
 * grams on purpose, and rescanning must not overwrite that.
 */
function isStaleGramFood(f) {
  return f.source === 'off' && f.serving_unit !== 'serving';
}

/** Digits only, and the length of a real UPC or EAN. */
const isBarcode = (term) => /^\d{8,14}$/.test(term);

/** One shape for the food form, whether typed by hand or filled from a lookup. */
function blankDraft(name = '') {
  return {
    id: null,
    name,
    brand: '',
    barcode: null,
    serving_qty: 100,
    serving_unit: 'g',
    serving_size: null,
    serving_size_unit: null,
    default_qty: null,
    calories: '',
    protein_g: '',
    carbs_g: '',
    fat_g: '',
    fiber_g: '',
    sodium_mg: '',
    source: 'manual',
  };
}

Alpine.data('logPage', () => ({
  term: '',
  filter: '',       // '' | 'recent' | 'mine' | 'recipes'

  // Recipes from Mom's Kitchen, fetched once per page and searched locally.
  // Fifteen rows; not worth a cache store, and never on the logging path — the
  // log itself is still a local write.
  sheet: null,      // { food, quantity, unit }
  creating: false,
  draft: null,

  servingSize: '',      // review-form converter, see applyServingSize()
  countInput: '',       // "one serving is 4 pieces", see applySheetCount()
  countWord: 'pieces',
  countEditing: false,
  menu: false,
  photoBusy: '',        // '' | 'label' | 'meal' | 'describe'
  photoError: '',
  estimate: null,       // { items, confidence, note }
  mealPhoto: null,      // { file, url, target, note, error }, see openMealPhoto()
  describing: null,     // { text, error }, see startDescribe()
  meal: null,           // { id, name, items: [{food_id, name, quantity, unit}] }
  mealTerm: '',
  mealBrand: null,      // the meal search narrowed to one maker, as activeBrand
  mealOnline: { status: 'idle', results: [], error: '', term: '' },
  // Keyed by state slot, so both searches share the machinery without sharing
  // results. See queueSearch().
  _timers: {},
  _gens: {},

  init() {
    // Recipes come up in the food search, so they're there before anything is typed.
    this.loadRecipes();

    // Today's camera button raises this flag; the panel it opens is where the
    // scanner actually lives.
    this.$watch(() => Alpine.store('ui').scanRequested, (wanted) => {
      if (!wanted) return;
      Alpine.store('ui').scanRequested = false;
      this.openScanner();
    });

    // "Review" on a finished background estimate: open it where it would have
    // opened had the sheet stayed up — the estimate sheet, or the meal builder.
    this.$watch(() => Alpine.store('ui').estimateRequested, (wanted) => {
      if (!wanted) return;
      const ui = Alpine.store('ui');
      ui.estimateRequested = false;
      const ready = ui.myReadyEstimate;
      if (!ready) return;
      ui.dropReadyEstimate();
      if (ready.target === 'meal') this.mealFromEstimate(ready.result);
      else this.estimate = ready.result;
    });

    // One search box. Local results are already reactive off `term`; this runs
    // the network half behind them.
    this.$watch('term', () => this.queueSearch('online', this.term));

    // The ingredient picker searches the internet too. An ingredient you have
    // never logged is exactly as likely as a food you have never logged.
    this.$watch('mealTerm', () => this.queueSearch('mealOnline', this.mealTerm));

    // A pasted screenshot of a label reads like a photographed one. Desktop has
    // no camera worth pointing at a box; it has a clipboard. Anywhere in the
    // app, on any page: requiring the log panel to already be open was tried
    // first and just meant "paste did nothing" — the panel is opened for you,
    // and the toast says the read has started, because a paste with no visible
    // reaction is indistinguishable from a broken one. Pasting text is
    // untouched — only an image on the clipboard is claimed.
    this.onLabelPaste = (event) => {
      const file = [...(event.clipboardData?.files ?? [])].find((f) => f.type?.startsWith('image/'));
      if (!file || this.photoBusy) return;
      event.preventDefault();

      Alpine.store('ui').openLog();
      Alpine.store('ui').flash('Reading the label…');
      this.readLabelFile(file).then(() => {
        if (this.photoError) Alpine.store('ui').flash(this.photoError);
      });
    };
    document.addEventListener('paste', this.onLabelPaste);
  },

  destroy() {
    document.removeEventListener('paste', this.onLabelPaste);
  },

  get email() { return Alpine.store('ui').viewEmail; },   // the other person's while switched to them
  get data() { return snapshot(); },

  /** The most recent past day with entries and no verdict, or null. */
  get reviewDay() {
    return food.reviewCandidate(this.data.log, this.data.dayMarks, this.email);
  },

  reviewLabel(dayKey) { return food.dayLabel(food.fromDateOnly(dayKey)); },

  async answerReview(complete) {
    const day = this.reviewDay;
    if (!day) return;
    await food.setDayMark(this.data.dayMarks, this.email, day, complete);
    await Alpine.store('data').refresh();
  },

  amountLabel(quantity, unit) { return food.amountLabel(quantity, unit); },

  get ranked() {
    return food.rankFoods(this.data.foods, this.data.log, this.email);
  },

  get results() {
    // The recipes view is recipes only. Appending them under sixty foods put
    // them below the fold, and tapping the chip looked like it did nothing.
    if (this.filter === 'recipes') return [];

    let list = food.searchFoods(this.ranked, this.term);
    if (this.filter === 'recent') {
      list = list.filter((f) => f.lastLoggedAt)
        .sort((a, b) => (a.lastLoggedAt < b.lastLoggedAt ? 1 : -1));
    } else if (this.filter === 'mine') {
      // Made by you, not merely logged by you. Owner alone matched everything,
      // because logging a lookup hit writes it as a food — see food.isCreated.
      list = list.filter((f) => f.owner_email === this.email && food.isCreated(f));
    }
    const brand = this.activeBrand;
    if (brand) list = list.filter((f) => food.ofBrand(f, brand));
    return list.slice(0, 60);
  },

  /** Yours and undeleted — the raw table carries both, and the other person's. */
  get combos() { return food.ownedCombos(this.data.combos, this.email); },

  /**
   * Meals matching the search, shown above ingredients.
   *
   * A meal is the more specific intent: typing "shake" when you have a meal
   * called Protein Shake means the meal, not every food with "shake" in it.
   */
  /**
   * Recipes matching the search, shown under meals: no need to open the
   * Recipes view to log one. A recipe already saved as one of your foods is
   * left to that food's row; one with no nutrition yet shows greyed, with a
   * button to work it out there and then.
   */
  get recipeMatches() {
    if (!this.term || this.filter === 'recipes') return [];
    const asFoods = new Set(this.results.map((f) => f.recipe_id).filter((id) => id != null));
    return recipes.mineFirst(recipes.searchRecipes(this.ourRecipes, this.term), this.email)
      .filter((r) => !asFoods.has(r.id))
      .slice(0, 5);
  },

  get comboResults() {
    return this.term ? food.searchCombos(this.combos, this.term) : [];
  },

  get foodsById() {
    // Includes soft-deleted rows on purpose: a meal whose ingredient was
    // removed should still log, since the log snapshots macros anyway.
    return new Map(this.data.foods.map((f) => [f.id, f]));
  },

  comboSummary(combo) {
    const totals = food.comboTotals(combo, this.foodsById);
    const n = (combo.items ?? []).length;
    return `${n} item${n === 1 ? '' : 's'} · ${Math.round(totals.calories)} kcal`;
  },

  get date() { return Alpine.store('ui').date; },

  /** The one-tap path: log at the amount you last used for this food. */
  /** What the + button logs: last time's amount, else the food's default. */
  rowQuantity(item) {
    return item.lastQuantity ?? item.default_qty ?? item.serving_qty ?? 1;
  },

  /**
   * Calories for that amount, not per serving. The row read "1.5 servings ·
   * 130 kcal" with 130 being one serving's worth — two numbers side by side
   * that did not describe the same thing.
   */
  rowKcal(item) {
    return food.fromQuantity(item, this.rowQuantity(item), 'kcal');
  },

  async quickLog(item) {
    if (Alpine.store('ui').choosing) { this.choose(item); return; }
    const quantity = this.rowQuantity(item);
    await food.logFood({
      food: item,
      quantity,
      unit: item.lastUnit ?? item.serving_unit,
      ownerEmail: this.email,
      date: this.date,
    });
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash(`${item.name} · ${Math.round(quantity)}${item.serving_unit}`);
  },

  /** Times logged today. The undo button only exists when there's something to undo. */
  loggedToday(item) {
    return food.countLoggedToday(this.data.log, this.email, item.id, this.date);
  },

  /** "2 servings today": what of this food the day already has, so a double tap shows here. */
  loggedOnDay(item) {
    const amount = food.loggedAmountLabel(this.data.log, this.email, item.id, this.date);
    if (!amount) return '';
    const label = food.dayLabel(this.date);
    const when = ['Today', 'Yesterday', 'Tomorrow'].includes(label) ? label.toLowerCase() : `on ${label}`;
    return `${amount} ${when}`;
  },

  /**
   * Exact inverse of the + button: takes back the most recent log of this food.
   * A mis-tap should be fixable where it happened, not by navigating to Today
   * and hunting for the row.
   */
  async undoLast(item) {
    const entry = food.lastEntryForFood(this.data.log, this.email, item.id, this.date);
    if (!entry) return;

    await food.deleteEntry(entry.id);
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash(`Removed ${item.name}`);
  },

  /**
   * The amount sheet for a food that hasn't been written yet.
   *
   * There is no "save the food" step, because that was never something anyone
   * wanted to do — you save a food *because* you are logging it. The write
   * happens on Log, as a consequence of logging, and backing out writes nothing.
   */
  openDraftSheet(draft) {
    this.creating = false;
    this.sheet = {
      food: { ...draft },
      pending: { ...draft },
      unit: draft.serving_unit ?? 'g',
      lens: food.lensesFor(draft)[0]?.key ?? 'measure',
      amount: draft.default_qty ?? draft.serving_qty ?? 1,
      prefilled: false,
    };
    this.resetCount(draft);
  },

  resetCount(item) {
    this.countInput = '';
    this.countWord = item?.serving_count_unit ?? 'pieces';
    this.countEditing = false;
  },

  openSheet(item) {
    this.sheet = {
      food: item,
      pending: null,
      // What you ate last wins; then the label's serving; then the basis the
      // macros are stored against, which is only a sensible amount by accident.
      unit: item.lastUnit ?? item.serving_unit ?? 'g',
      // Opened on the food's own unit, which is the one it was logged in.
      lens: food.lensesFor(item)[0]?.key ?? 'measure',
      amount: item.lastQuantity ?? item.default_qty ?? item.serving_qty ?? 1,
      prefilled: item.lastQuantity != null,
    };
    this.resetCount(item);
  },

  closeSheet() { this.sheet = null; },

  /**
   * The step follows the unit. Ten grams is a sensible nudge; ten servings is
   * ten cans of Fresca. `delta` is a direction, not an amount.
   */
  step(direction) {
    const size = food.LENS_STEP[this.sheet.lens] ?? 1;
    const next = this.sheetAmount + Math.sign(direction) * size;
    this.sheet.amount = Math.max(0, Math.round(next * 100) / 100);
  },

  // ---- the four ways of saying how much ------------------------------------

  /** Which chips this food can offer — a weight needs no serving size, and a
   *  food with no calorie figure cannot be logged by calories. */
  get sheetLenses() {
    if (!this.sheet) return [];
    const lenses = food.lensesFor(this.sheet.food);
    // Offered before it is known, and asked for when tapped.
    if (lenses[0]?.key === 'serving' && !food.servingCount(this.sheet.food)) lenses.splice(1, 0, UNKNOWN_COUNT);
    return lenses;
  },

  sheetCount() { return food.servingCount(this.sheet?.food); },
  get sheetCountText() { return food.servingCountText(this.sheet?.food); },

  /**
   * The count lens is lit and has nothing to count by yet, or Change was
   * tapped beside it. Asked over the amount; Add on the label asks there.
   */
  get sheetAsksCount() {
    return this.sheet?.lens === 'count' && (this.countEditing === 'chip' || !food.servingCount(this.sheet.food));
  },

  /** Only a food counted in servings can say how many of something a serving is. */
  get sheetCanCount() {
    return food.lensesFor(this.sheet?.food)[0]?.key === 'serving';
  },

  /** Open the count form, over the amount ('chip') or in the label ('label'). */
  startSheetCount(where) {
    this.countInput = String(this.sheetCount()?.count ?? '');
    this.countEditing = where;
  },

  /**
   * "One serving is 4 pieces", for the food. A food not yet saved keeps it on
   * the draft, written with it on Log; one already saved is written now, so it
   * is asked once and known everywhere after.
   */
  async applySheetCount() {
    const fields = countFields(this.countInput, this.countWord);
    if (!fields || !this.sheet) return;

    const quantity = this.sheetQuantity;
    if (this.sheet.pending) {
      Object.assign(this.sheet.pending, fields);
      this.sheet.food = { ...this.sheet.food, ...fields };
    } else {
      // The stored row, not the sheet's copy: that one carries what was last
      // logged and other search extras with no column to sync to.
      const row = await local.get('foods', this.sheet.food.id);
      if (!row) return;
      const saved = await food.saveFood({ ...row, ...fields });
      this.sheet.food = { ...this.sheet.food, ...fields, updated_at: saved.updated_at };
      await Alpine.store('data').refresh();
    }
    // Spelled in whichever chip is lit: Add on the label leaves servings as servings.
    this.sheet.amount = food.fromQuantity(this.sheet.food, quantity, this.sheet.lens);
    this.sheet.held = { amount: this.sheet.amount, quantity };
    this.countInput = '';
    this.countEditing = false;
  },

  /**
   * The number in the box, which is the state.
   *
   * Held rather than derived from the quantity, because a box whose value is
   * recomputed on every keystroke fights the person typing into it: "1." is
   * Number 1, which renders as "1", which deletes the point they just pressed.
   * The edit sheet has kept its own amount for the same reason.
   */
  get sheetAmount() { return Number(this.sheet?.amount) || 0; },

  /** What the amount comes to in the food's own unit — the only thing stored. */
  get sheetQuantity() {
    if (!this.sheet) return 0;
    // Unchanged since a chip was tapped: the amount it came from, not the
    // rounded number shown (37 g is 6 kcal, and 6 kcal back is 39.6 g).
    const held = this.sheet.held;
    if (held && held.amount === this.sheet.amount) return held.quantity;
    return food.toQuantity(this.sheet.food, this.sheetAmount, this.sheet.lens);
  },

  /**
   * Switching chips respells the amount, it does not change it. Through the
   * quantity both ways, so grams → ounces → calories → grams comes home to the
   * number it started on rather than drifting a little each time.
   */
  setSheetLens(lens) {
    if (!this.sheet || this.sheet.lens === lens) return;
    const quantity = this.sheetQuantity;
    this.sheet.lens = lens;
    this.sheet.amount = food.fromQuantity(this.sheet.food, quantity, lens);
    this.sheet.held = { amount: this.sheet.amount, quantity };
  },

  /** The panel, for the amount currently chosen rather than for one serving. */

  get sheetLabel() { return food.nutritionLabel(this.sheetMacros); },
  get sheetSource() { return food.sourceLabel(this.sheet?.food, Alpine.store('auth').members, this.email); },

  /** What the panel is a label *for* — the amount, spelled the food's own way. */
  get sheetServingLabel() {
    if (!this.sheet) return '';
    return food.amountLabel(this.sheetQuantity, this.sheet.unit);
  },

  /** See editServingText — same line, same reasoning. */
  get sheetServingText() {
    return this.sheet?.food?.serving_text || food.servingCountText(this.sheet?.food);
  },

  sheetMax() { return food.LENS_MAX[this.sheet?.lens] ?? 100; },
  sheetStep() { return food.LENS_STEP[this.sheet?.lens] ?? 1; },

  /** The unit beside the number, pluralised where that reads better. */
  get sheetUnitLabel() {
    const lens = this.sheetLenses.find((l) => l.key === this.sheet?.lens);
    if (!lens) return '';
    if (lens.key === 'count') return food.countWord(this.sheetAmount, lens.unit);
    if (lens.key !== 'serving') return lens.unit;
    return this.sheetAmount === 1 ? 'serving' : 'servings';
  },

  /** What actually gets written, whenever that is not what the box says. */
  get sheetStoredLabel() {
    if (!this.sheet || this.sheetLenses[0]?.key === this.sheet.lens) return '';
    return `${this.sheet.forMeal ? 'Added' : 'Logged'} as ${food.amountLabel(this.sheetQuantity, this.sheet.unit)}`;
  },

  get sheetMacros() {
    // Empty object rather than null: Alpine flushes effects for the sheet's
    // markup after `sheet` is cleared but before the template unmounts, so a
    // null here throws on every macro binding as the sheet closes.
    if (!this.sheet) return {};
    return food.scaleMacros(this.sheet.food, this.sheetQuantity);
  },

  /** Each macro's share of the food's calories, for the bars beside them. */
  get sheetShare() { return food.calorieShare(this.sheetMacros); },
  get sheetHighProtein() { return food.isHighProtein(this.sheetMacros); },

  /** @param planned  true adds it to the day's plan instead of the day. */
  confirmSheet: once(async function (planned = false) {
    if (this.sheet?.forMeal) return this.addSheetToMeal();
    if (Alpine.store('ui').choosing) return this.chooseSheet();
    const { pending, unit } = this.sheet;
    const quantity = this.sheetQuantity;

    // A food from a lookup is written here, on the way to logging it, rather
    // than in a step of its own beforehand.
    const item = pending ? await this.persistDraft(pending) : this.sheet.food;

    await food.logFood({ food: item, quantity, unit, ownerEmail: this.email, date: this.date, planned });
    this.closeSheet();
    if (pending) { this.draft = null; this.term = ''; }
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash(planned ? 'Planned' : 'Logged');
  }),

  /**
   * Take a food out of your list.
   *
   * Soft, and safe for history: every log entry snapshots its own macros, so
   * removing the food leaves what you already ate untouched.
   */
  async removeFood(item) {
    await food.deleteFood(item.id);
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash(`Removed ${item.name}`);
  },

  // ---- menu ----------------------------------------------------------------
  // Everything that isn't searching lives here, so the page below the search
  // stays results and nothing else. Buttons stacked under the results just sank
  // further down the page as the list grew.

  openMenu() { this.menu = true; },
  closeMenu() { this.menu = false; },

  /** Your own foods and meals, without typing anything. */
  browseMine() {
    this.term = '';
    this.filter = 'mine';
    this.closeMenu();
  },

  fromMenu(action) {
    this.closeMenu();
    action();
  },

  // ---- recipes -------------------------------------------------------------
  // The other app's table, read here so a recipe logs like any other food.

  /** All recipes, fetched again once a minute old. Never throws, so search never breaks on it. */
  get recipeBook() { return Alpine.store('recipes'); },
  loadRecipes() { return Alpine.store('recipes').load(); },

  /** The recipes view: every recipe, the ones with nutrition tappable. */
  browseRecipes() {
    this.term = '';
    this.filter = 'recipes';
    this.closeMenu();
    this.loadRecipes();
  },

  /** Only the recipes you and the others in Plates saved; see recipes.ours. */
  get ourRecipes() { return recipes.ours(this.recipeBook.list, Alpine.store('auth').members); },
  get recipeRows() { return recipes.mineFirst(recipes.searchRecipes(this.ourRecipes, this.term), this.email); },
  recipeHasNutrition(r) { return recipes.hasNutrition(r); },

  /** Why a recipe can't be logged yet, short enough for the greyed row. */
  recipeWhyNot(r) {
    if (!(Number(r.servings_count) > 0)) return 'No servings count';
    if (!measures.nutritionLines(r).length) return 'Ingredients not read yet';
    return 'No nutrition yet';
  },

  /**
   * Whether Work it out can help: it looks ingredients up, but the servings
   * and the ingredient list itself are fixed in the recipes app.
   */
  recipeCanWorkOut(r) {
    return !recipes.hasNutrition(r) && Number(r.servings_count) > 0 && measures.nutritionLines(r).length > 0;
  },

  workingOut: null,   // the id of the recipe being worked out

  /**
   * Work a recipe's nutrition out from its ingredients now, look up whatever
   * hasn't been, and write it onto the recipe. Done, it opens to log; not
   * done, the line-by-line sheet shows what's missing to fix here.
   */
  async workOutRecipe(r) {
    if (this.workingOut) return;
    if (!navigator.onLine) {
      Alpine.store('ui').flash('Working it out needs a connection');
      return;
    }
    this.workingOut = r.id;
    try {
      await recipeNutrition.workOutNow(r, Alpine.store('data').recipeLookups());
      await this.recipeBook.keep();
    } catch (e) {
      Alpine.store('ui').flash(`Couldn't work it out: ${e.message ?? e}`);
      return;
    } finally {
      this.workingOut = null;
    }
    if (recipes.hasNutrition(r)) { this.closeBreakdown(); this.logRecipe(r); } else this.openBreakdown(r);
  },
  recipeEditUrl(r) { return recipes.recipeUrl(r, { edit: true }); },
  recipeMissing(r) { return recipes.missingMacros(r); },

  /** Straight to the amount sheet; the food is written on Log, like a lookup hit. */
  logRecipe(r) { this.openDraftSheet(recipes.recipeToDraft(r)); },

  /** "· from its ingredients", "· estimated by AI", "· typed in". */
  recipeSourceText(r) {
    return { ingredients: '· from its ingredients', gemini: '· estimated by AI', manual: '· typed in' }[r.nutrition_source] ?? '';
  },

  // ---- a recipe's nutrition, line by line ---------------------------------------

  breakdown: null,   // {recipeId, matching, busy, error} while the sheet is open

  openBreakdown(r) { this.breakdown = { recipeId: r.id, matching: null, busy: false, error: '' }; },
  closeBreakdown() { this.breakdown = null; },

  get breakdownRecipe() {
    return this.recipeBook.list.find((r) => r.id === this.breakdown?.recipeId) ?? null;
  },

  get breakdownResult() {
    const r = this.breakdownRecipe;
    if (!r) return null;
    const data = snapshot();   // redrawn when a lookup lands
    return measures.workOut(r, data.ingredientNutrition, data.ingredientMeasures);
  },

  get breakdownSummary() {
    const r = this.breakdownRecipe;
    const w = this.breakdownResult;
    if (!r || !w) return '';
    if (w.complete) {
      const kcal = Math.round(w.perServing.calories);
      return r.nutrition_source === 'manual' && Math.round(Number(r.calories)) !== kcal
        ? `Added up from its ingredients: ${kcal} kcal a serving. The recipe has ${Math.round(Number(r.calories))}, typed in.`
        : `${kcal} kcal a serving, added up from its ingredients. Tap a line to change what it was matched to.`;
    }
    return 'Not all of it is worked out yet, so the recipe keeps its old numbers.';
  },

  breakdownLineText(line) {
    if (!line.counted) return 'No amount, so not counted';
    if (line.waiting === 'weight') return 'Waiting to learn what it weighs';
    if (line.waiting === 'nutrition') return `${line.grams} g · not found yet — tap to search`;
    return `${line.grams} g · ${line.calories == null ? 'calories unknown' : `${line.calories} kcal`} · ${line.match}`;
  },

  async openRecipeMatch(line) {
    this.breakdown.matching = { key: line.nutritionKey, name: line.name, term: line.nutritionKey, results: [], busy: true, error: '' };
    await this.searchRecipeMatch();
  },

  async searchRecipeMatch() {
    const m = this.breakdown.matching;
    m.busy = true;
    m.error = '';
    try {
      m.results = await cook.lookUp(m.term);
      if (!m.results.length) m.error = 'Nothing found. Try a plainer name.';
    } catch (e) {
      m.error = e.message ?? String(e);
    } finally {
      m.busy = false;
    }
  },

  /** Every recipe with this ingredient is worked out again with the new match. */
  async pickRecipeMatch(result) {
    const m = this.breakdown.matching;
    await cook.rememberNutrition(m.key, result, this.email, snapshot().ingredientNutrition);
    await Alpine.store('data').refreshCore();
    this.breakdown.matching = null;
    await Alpine.store('data').refreshRecipeNutrition();
  },

  /** Replace numbers someone typed in with the worked-out ones, when asked. */
  async useWorkedOut() {
    const b = this.breakdown;
    const w = this.breakdownResult;
    if (!w?.complete) return;
    b.busy = true;
    b.error = '';
    try {
      await recipeNutrition.writeBack(this.breakdownRecipe, w.perServing, { replaceManual: true });
    } catch (e) {
      b.error = `Couldn't save that: ${e.message ?? e}`;
    } finally {
      b.busy = false;
    }
  },

  // ---- photos --------------------------------------------------------------
  // A label is transcription; a meal is estimation. They are different kinds of
  // claim and the UI keeps them apart on purpose.

  /** A Nutrition Facts panel becomes a draft, reviewed like any lookup hit. */
  async readLabel(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    return this.readLabelFile(file);
  },

  /** The same read for a file that didn't come through an input — a paste. */
  async readLabelFile(file) {
    if (!file) return;

    this.photoBusy = 'label';
    this.photoError = '';
    try {
      const result = await photo.readLabel(file);
      // Straight to the review form, never saved on the model's say-so: this is
      // OCR of small print at an angle, and a misread digit is a wrong food.
      this.acceptLookup(result);
    } catch (e) {
      this.photoError = e.message ?? String(e);
    } finally {
      this.photoBusy = '';
    }
  },

  closeEstimate() { this.estimate = null; },

  /**
   * Build a saved meal out of an estimated plate.
   *
   * The items keep their own macros rather than becoming foods. A plate you ate
   * once is not a food worth keeping, and creating one per item would fill the
   * list you search with guesses.
   */
  buildMealFromPhoto(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    this.openMealPhoto(file, 'meal');
  },

  /**
   * The plate photo, held for a note before it is read.
   *
   * The photo can't show the Greek yogurt in the sauce or which restaurant it
   * came from, and those move the estimate more than anything in frame. The
   * note is optional; Read it with the box empty is the same read as before.
   *
   * `target` is where the result lands: 'estimate' to log it as is, 'meal' to
   * build a saved meal from it.
   */
  openMealPhoto(file, target) {
    this.closeMealPhoto();
    this.mealPhoto = { file, url: URL.createObjectURL(file), target, note: '', error: '' };
  },

  closeMealPhoto() {
    if (this.mealPhoto) {
      URL.revokeObjectURL(this.mealPhoto.url);
      this.noteRunningAway(this.mealPhoto.note || 'Your photo');
    }
    this.mealPhoto = null;
  },

  async readMealPhoto() {
    const pending = this.mealPhoto;
    if (!pending || this.photoBusy) return;

    this.photoBusy = 'meal';
    pending.error = '';
    try {
      const result = await photo.estimateMeal(pending.file, pending.note);
      // Closed while reading: kept for later rather than thrown away.
      if (this.mealPhoto !== pending) {
        this.keepForLater(result, pending.target, pending.note || 'Your photo');
        return;
      }
      this.closeMealPhoto();
      if (pending.target === 'meal') this.mealFromEstimate(result);
      else this.estimate = result;
    } catch (e) {
      // The sheet stays up with the photo and the note, so a retry is one tap.
      // Gone already, it is said out loud instead.
      if (this.mealPhoto !== pending) Alpine.store('ui').flash(`Estimate failed · ${e.message ?? e}`);
      else pending.error = e.message ?? String(e);
    } finally {
      this.photoBusy = '';
      Alpine.store('ui').estimatingAway = '';
    }
  },

  /**
   * A result whose sheet was closed while it ran: held, announced, and opened
   * from the Today banner or the log panel when you get to it.
   */
  keepForLater(result, target, label) {
    const ui = Alpine.store('ui');
    ui.holdEstimate({ result, target, label: shortLabel(label), at: new Date().toISOString(), owner: this.email });
    ui.flash('Estimate ready');
  },

  /** Closing mid-estimate leaves it running, and says so where you land. */
  noteRunningAway(label) {
    if (this.photoBusy === 'meal' || this.photoBusy === 'describe') {
      Alpine.store('ui').estimatingAway = shortLabel(label);
    }
  },

  /**
   * The meal that is already eaten and gone — no label, no photo, nothing a
   * database would know. Words in, the same estimate sheet out. A search term
   * that found nothing is the usual way here, so it seeds the box.
   */
  startDescribe(seed = '') {
    this.describing = { text: typeof seed === 'string' ? seed : '', error: '' };
  },

  closeDescribe() {
    if (this.describing) this.noteRunningAway(this.describing.text);
    this.describing = null;
  },

  async readDescription() {
    const pending = this.describing;
    if (!pending || !pending.text.trim() || this.photoBusy) return;

    this.photoBusy = 'describe';
    pending.error = '';
    try {
      const result = await photo.describeMeal(pending.text);
      // Closed while estimating: kept for later rather than thrown away.
      if (this.describing !== pending) {
        this.keepForLater(result, 'estimate', pending.text);
        return;
      }
      this.closeDescribe();
      this.estimate = result;
    } catch (e) {
      // The sheet stays up with the text, so a retry is one tap. Gone already,
      // it is said out loud instead.
      if (this.describing !== pending) Alpine.store('ui').flash(`Estimate failed · ${e.message ?? e}`);
      else pending.error = e.message ?? String(e);
    } finally {
      this.photoBusy = '';
      Alpine.store('ui').estimatingAway = '';
    }
  },

  mealFromEstimate(result) {
    this.meal = {
      id: null,
      name: '',
      items: result.items.map((i) => ({
        food_id: null,
        name: i.portion ? `${i.name} (${i.portion})` : i.name,
        quantity: 1,
        unit: 'serving',
        calories: i.calories,
        protein_g: i.protein_g,
        carbs_g: i.carbs_g,
        fat_g: i.fat_g,
        fiber_g: null,
        sodium_mg: null,
      })),
    };
    this.mealTerm = '';
  },

  /** Portion up or down by a quarter: the guess was half the bowl, or seconds. */
  stepEstimateItem(index, direction) {
    const item = this.estimate.items[index];
    item.servings = photo.stepPortion(photo.servingsOf(item), direction);
  },

  estimateItemLine(item) {
    const s = photo.scaledItem(item);
    const g = (v) => (v == null ? '—' : v);
    return `≈${s.calories} kcal · P${g(s.protein_g)} C${g(s.carbs_g)} F${g(s.fat_g)}`;
  },

  portionLabel(item) { return photo.portionLabel(photo.servingsOf(item)); },

  removeEstimateItem(index) {
    this.estimate.items.splice(index, 1);
    if (!this.estimate.items.length) this.estimate = null;
  },

  get estimateTotals() {
    return photo.mealTotals(this.estimate?.items ?? []);
  },

  get confidenceLabel() {
    return {
      high: 'Rough estimate',
      medium: 'Rough estimate — portion size is a guess',
      low: 'Very rough — portion size and hidden fat are guesses',
    }[this.estimate?.confidence] ?? 'Rough estimate';
  },

  /**
   * Log the estimate.
   *
   * Each item logs as its own entry with its own macros and no food_id: these
   * are one-off guesses about one plate, not foods worth keeping. Putting them
   * in your food list would poison the search you rely on.
   */
  async logEstimate() {
    let logged = 0;

    // The model's numbers are one of its portions; the multiplier is the
    // quantity, so the entry scales the same way any logged food does.
    for (const item of this.estimate.items) {
      await food.logFood({
        food: {
          id: null,
          name: item.portion ? `${item.name} (${item.portion})` : item.name,
          brand: null,
          serving_qty: 1,
          serving_unit: 'serving',
          calories: item.calories,
          protein_g: item.protein_g,
          carbs_g: item.carbs_g,
          fat_g: item.fat_g,
          fiber_g: null,
          sodium_mg: null,
        },
        quantity: photo.servingsOf(item),
        unit: 'serving',
        ownerEmail: this.email,
        date: this.date,
      });
      logged += 1;
    }

    const kcal = this.estimateTotals.calories;
    this.closeEstimate();
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash(`Logged ${stats.count(logged, 'item')} · ~${kcal} kcal`);
  },

  // ---- meals ---------------------------------------------------------------
  // A meal is several foods logged together under one name. Stored as a recipe
  // of references, not a snapshot — see saveCombo().

  startMeal() {
    this.meal = { id: null, name: this.term.trim(), items: [] };
    this.mealTerm = '';
    this.mealBrand = null;
  },

  editMeal(combo) {
    this.meal = {
      id: combo.id,
      name: combo.name,
      items: (combo.items ?? []).map((i) => ({ ...i })),
    };
    this.mealTerm = '';
    this.mealBrand = null;
  },

  closeMeal() {
    this.meal = null;
    this.mealTerm = '';
    this.mealBrand = null;
    this._gens.mealOnline = (this._gens.mealOnline ?? 0) + 1;   // strand any in-flight lookup
    this.mealOnline = { status: 'idle', results: [], error: '', term: '' };
  },


  get mealOnlineResults() {
    if (this.mealOnline.term !== this.mealTerm.trim()) return [];
    const local = this.mealChoices;
    const brand = this.mealBrand;
    return this.mealOnline.results.filter((r) => !local.some((f) => food.matchesDraft(f, r.draft))
      && (!brand || food.ofBrand(r.draft, brand)));
  },

  get mealOnlineBusy() {
    return this.mealOnline.status === 'searching' && this.mealOnline.term === this.mealTerm.trim();
  },

  /**
   * Add a food the app has never seen as an ingredient.
   *
   * Unlike logging, this has to write the food first: a meal's items reference
   * food_id, so there is nothing to point at until the row exists.
   */
  async addOnlineIngredient(result) {
    const saved = await this.persistDraft({ ...blankDraft(''), ...result.draft });
    await Alpine.store('data').refresh();
    this.addIngredient(saved);
  },

  /** Foods to pick from, ranked exactly as the main list is. */
  get mealChoices() {
    const brand = this.mealBrand;
    return food.searchFoods(this.ranked, this.mealTerm)
      .filter((f) => !brand || food.ofBrand(f, brand))
      .slice(0, 30);
  },

  addIngredient(item, quantity = item.lastQuantity ?? item.default_qty ?? item.serving_qty ?? 1) {
    this.meal.items.push({
      food_id: item.id,
      name: item.name,
      quantity,
      unit: item.serving_unit ?? 'g',
    });
    this.mealTerm = '';
    this.mealBrand = null;
  },

  /**
   * The logger's food sheet, over the meal, to check it's the right food
   * before adding it: its nutrition, for the amount chosen there, which is
   * the amount added. The row's + still adds it in one tap.
   */
  openIngredient(item) {
    this.openSheet(item);
    this.sheet.forMeal = true;
  },

  openOnlineIngredient(result) {
    this.openDraftSheet(result.draft);
    this.sheet.forMeal = true;
  },

  /** The sheet's Add to meal. A food found online is saved first, as adding it from the + would. */
  async addSheetToMeal() {
    const { pending, food: item } = this.sheet;
    const quantity = this.sheetQuantity;
    const saved = pending ? await this.persistDraft({ ...blankDraft(''), ...pending }) : item;
    if (pending) await Alpine.store('data').refresh();
    this.closeSheet();
    if (this.meal) this.addIngredient(saved, quantity);
  },

  removeIngredient(index) { this.meal.items.splice(index, 1); },

  stepIngredient(index, direction) {
    const item = this.meal.items[index];
    const size = item.unit === 'serving' ? 0.5 : 10;
    item.quantity = Math.max(0, Math.round((Number(item.quantity) + Math.sign(direction) * size) * 10) / 10);
  },

  get mealTotals() {
    if (!this.meal) return food.emptyTotals();
    return food.comboTotals(this.meal, this.foodsById);
  },

  get canSaveMeal() {
    return Boolean(this.meal?.name?.trim()) && this.meal.items.length > 0;
  },

  /**
   * Log the meal as the sheet has it, portions and all, without saving them:
   * today's bowl was bigger, not the meal. The row's + still logs it as saved
   * in one tap.
   */
  async logMeal(planned = false) {
    const meal = this.meal;
    this.closeMeal();
    await this.logCombo(meal, 1, planned);
  },

  async saveMeal() {
    if (!this.canSaveMeal) return;

    const saved = await food.saveCombo(this.meal, this.email);
    this.closeMeal();
    this.term = '';
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash(`Saved “${saved.name}”`);
  },

  async removeMeal(combo) {
    await food.deleteCombo(combo.id);
    this.closeMeal();
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash(`Removed ${combo.name}`);
  },

  /** One entry for the whole meal, `portion` of it; see food.logCombo. */
  async logCombo(combo, portion = 1, planned = false) {
    await food.logCombo({
      combo, foodsById: this.foodsById, ownerEmail: this.email, date: this.date, portion, planned,
    });
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash(`${planned ? 'Planned' : 'Logged'} ${combo.name}`);
  },

  // ---- a meal's amount sheet ------------------------------------------------
  // Tapping a meal asks how much of it, as tapping a food does; the + still
  // logs the whole meal in one tap, and Edit meal opens the builder.

  mealSheet: null,   // { combo, amount, items }

  /**
   * The meal at one portion, each food's `amount` its share of that. The
   * portion scales them all; a food changed here is changed for this log only.
   */
  openMealSheet(combo) {
    const { items } = food.mealEntry(combo, this.foodsById, 1);
    this.mealSheet = { combo, amount: 1, items: items.map((i) => ({ ...i, amount: i.quantity })) };
  },
  closeMealSheet() { this.mealSheet = null; },

  /** Half a meal at a time. */
  mealSheetStep(direction) {
    const next = (Number(this.mealSheet.amount) || 0) + Math.sign(direction) * 0.5;
    this.mealSheet.amount = Math.max(0, Math.round(next * 100) / 100);
  },

  get mealSheetPortion() { return Math.max(0, Number(this.mealSheet?.amount) || 0); },

  /** Each food at the amount it would log, with its figures. */
  get mealSheetItems() {
    if (!this.mealSheet) return [];
    const portion = this.mealSheetPortion;
    return this.mealSheet.items.map((i) => food.scaleMealItem(i, i.amount * portion));
  },

  /** The entry this would log, for the sheet's numbers. */
  get mealSheetEntry() {
    if (!this.mealSheet) return null;
    const items = this.mealSheetItems;
    return { description: this.mealSheet.combo.name, quantity: this.mealSheetPortion, unit: 'serving', items, ...food.mealTotals(items) };
  },

  /** A food's amount typed in at the current portion; kept as its share of one portion. */
  setMealSheetItemAmount(index, value) {
    const portion = this.mealSheetPortion;
    if (!(portion > 0)) return;
    this.mealSheet.items[index].amount = Math.max(0, Number(value) || 0) / portion;
  },

  /** The builder's steps: half a serving, or ten of anything weighed. */
  stepMealSheetItem(index, direction) {
    const shown = this.mealSheetItems[index];
    const size = shown.unit === 'serving' ? 0.5 : 10;
    this.setMealSheetItemAmount(index, Math.max(0, Math.round((Number(shown.quantity) + Math.sign(direction) * size) * 10) / 10));
  },

  removeMealSheetItem(index) { this.mealSheet.items.splice(index, 1); },

  /** The same label, bars and tag a food's amount sheet shows. Empty objects, not null: see sheetMacros. */
  get mealSheetLabel() { return food.nutritionLabel(this.mealSheetEntry ?? {}); },
  get mealSheetShare() { return food.calorieShare(this.mealSheetEntry ?? {}); },
  get mealSheetHighProtein() { return this.mealSheetEntry ? food.isHighProtein(this.mealSheetEntry) : false; },

  /** @param planned  true adds it to the day's plan instead of the day, as a food's Plan it does. */
  async logMealSheet(planned = false) {
    const entry = this.mealSheetEntry;
    if (!(entry.quantity > 0) || !entry.items.length) return;
    this.closeMealSheet();
    await food.logMeal({ description: entry.description, quantity: entry.quantity, items: entry.items, ownerEmail: this.email, date: this.date, planned });
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash(`${planned ? 'Planned' : 'Logged'} ${entry.description}`);
  },

  editMealFromSheet() {
    const { combo } = this.mealSheet;
    this.closeMealSheet();
    this.editMeal(combo);
  },

  // ---- manual entry --------------------------------------------------------
  // Core, not a fallback: Open Food Facts is patchy on US store brands, so
  // typing a label in has to be a first-class path.

  startCreate() {
    this.creating = true;
    this.draft = blankDraft(this.term);
  },

  // ---- online lookup -------------------------------------------------------
  // Not a separate search. Your own foods render instantly from IndexedDB; this
  // runs behind them and appends what the internet knows, so one query covers
  // both. Barcodes go to Open Food Facts straight from the browser; names go to
  // USDA through the Edge Function, which holds the key. Either way the result
  // is a draft you review, never a silent write — OFF is crowd-sourced and
  // USDA's name matching is loose.

  online: { status: 'idle', results: [], error: '', term: '', unmatched: [] },

  get looksLikeBarcode() {
    return isBarcode(this.term.trim());
  },

  /**
   * Online results that your own foods don't already cover.
   *
   * Deduped against the local list rather than merged into it: a lookup hit for
   * something you already have is noise, and scanning a food you eat weekly
   * should never offer to create a second copy of it.
   */
  get onlineResults() {
    if (this.online.term !== this.term.trim()) return [];
    const mine = this.results;
    const brand = this.activeBrand;
    return this.online.results.filter((r) => !mine.some((f) => food.matchesDraft(f, r.draft))
      && (!brand || food.ofBrand(r.draft, brand)));
  },

  /** A row's name and brand, the brand taken off the front of the name. */
  label(item) { return food.labelOf(item); },

  // Tapping a result's brand narrows what was searched to that maker's foods,
  // saved and online. The search stays as typed: "milk", then Great Value, is
  // Great Value's milk. It holds until its chip is tapped.
  activeBrand: null,

  filterBrand(brand) { this.activeBrand = brand; },

  clearBrand() { this.activeBrand = null; },

  /** FatSecret's terms: its credit shows under any list that has one of its foods. */
  hasFatSecret(results) {
    return (results ?? []).some((r) => r.draft?.source === 'fatsecret');
  },

  get onlineBusy() {
    return this.online.status === 'searching' && this.online.term === this.term.trim();
  },

  /** A word nothing matched. Reads as "did you mean", without guessing at one. */
  get onlineUnmatched() {
    if (this.online.term !== this.term.trim()) return [];
    return this.online.unmatched ?? [];
  },

  /**
   * The one online search, used by the main field and the ingredient picker.
   *
   * Those had separate copies of the debounce, the generation guard and the
   * offline check. Two implementations of the same thing is how the picker ends
   * up behaving differently from the search above it, so `slot` names the state
   * property to write into and everything else is shared.
   *
   * Debounced so a network call isn't fired per keystroke, and generation-
   * guarded so a slow response for "ch" can't land on top of results for
   * "chicken".
   */
  queueSearch(slot, raw) {
    clearTimeout(this._timers[slot]);
    const term = raw.trim();
    const state = this[slot];

    // Already asked, or asking. Covers retyping the same word and the scanner,
    // which fires its own immediate lookup the instant it reads a code.
    if (term && term === state.term && state.status !== 'idle') return;

    // Two characters match half your foods; there is nothing useful to ask for.
    if (term.length < 3 && !isBarcode(term)) {
      this._gens[slot] = (this._gens[slot] ?? 0) + 1;
      this[slot] = { status: 'idle', results: [], error: '', term: '', unmatched: [] };
      return;
    }

    this._timers[slot] = setTimeout(() => this.runSearch(slot, term), 350);
  },

  async runSearch(slot, term) {
    if (!navigator.onLine) {
      this[slot] = { status: 'done', results: [], error: '', term, unmatched: [] };
      return;
    }

    const mine = (this._gens[slot] = (this._gens[slot] ?? 0) + 1);
    this[slot] = { status: 'searching', results: [], error: '', term, unmatched: [] };

    let next;
    try {
      next = isBarcode(term)
        ? await this.lookupByBarcode(term)
        : await this.lookupByName(term);
    } catch (e) {
      next = { results: [], error: e.message ?? String(e) };
    }

    if (mine !== this._gens[slot]) return;      // a newer search already started
    this[slot] = { status: 'done', ...next, term };
  },

  async lookupByBarcode(term) {
    const r = await lookupBarcode(term);
    if (r.status === 'found') {
      return { results: [{ draft: r.draft, missing: r.missing, source: 'Open Food Facts' }], error: '' };
    }
    // Open Food Facts doesn't have it: USDA's labels, then FatSecret, through
    // the function. Only on a miss, so a scan it does know stays one fast call.
    if (r.status !== 'offline') {
      const fallback = await this.barcodeFallback(term);
      if (fallback.length) return { results: fallback, error: '' };
    }
    return {
      results: [],
      error: {
        not_found: 'No product with that barcode. Add it by hand.',
        offline: '',
      }[r.status] ?? r.message ?? 'Lookup failed.',
    };
  },

  /** USDA's and FatSecret's answer for a barcode, or [] when neither knows it or the function fails. */
  async barcodeFallback(code) {
    try {
      // A failed call has no data, so it is [] like a miss.
      const { data } = await supabase.functions.invoke('lookup-usda', { body: { barcode: code } });
      return (data?.results ?? []).map((r) => ({
        draft: r.draft,
        missing: r.missing ?? [],
        source: r.dataType ?? 'USDA',
      }));
    } catch {
      return [];
    }
  },

  /**
   * Both sources at once, merged into one ranked list.
   *
   * USDA's Branded set is manufacturer-submitted, so store brands are patchy —
   * Great Value milk simply is not in it. Open Food Facts is crowd-sourced and
   * covers exactly that gap, and its ODbL licence permits storing what it
   * returns, which is what makes it usable in a local-first app at all.
   *
   * Neither is allowed to take the other down: each is caught separately, and
   * one source failing still returns the other's results.
   */
  async lookupByName(term) {
    // Your own recipes, asked for alongside and kept when USDA is down: they
    // are a different table, and losing them with it hid every recipe.
    const ownRecipes = this.loadRecipes()
      .then((book) => recipes.toResults(recipes.searchRecipes(recipes.ours(book, Alpine.store('auth').members), term)));

    let data;
    try {
      const res = await supabase.functions.invoke('lookup-usda', { body: { query: term } });
      if (res.error) throw res.error;
      data = res.data;
    } catch (e) {
      const results = food.mergeDrafts([await ownRecipes], term);
      return {
        results,
        unmatched: [],
        sources: { usda: 0, usdaError: e.message ?? String(e), off: 0, offFetched: 0, offError: 'not reached' },
        error: results.length ? '' : (e.message ?? String(e)),
      };
    }

    const usda = (data.results ?? []).map((r) => ({
      draft: r.draft,
      missing: r.missing ?? [],
      source: r.dataType ?? 'USDA',
    }));

    // Mapped here with the same code the barcode path uses, so serving basis and
    // sodium conversion cannot drift between the two.
    const offProducts = data.off ?? [];
    const off = draftsFromProducts(offProducts);

    // Mapped in the function: no other path ever sees a FatSecret food.
    const fatsecret = (data.fatsecret ?? []).map((r) => ({
      draft: r.draft,
      missing: r.missing ?? [],
      source: r.dataType ?? 'FatSecret',
    }));

    // USDA first on a collision: its values are lab-measured or label-verified,
    // where OFF is whatever the last person to scan it typed in.
    // Your own recipes first: on a name collision "banana bread" should be the
    // one your mom wrote, not USDA's reference loaf. A failed recipe fetch costs
    // nothing but the recipes — the other two sources are already in hand.
    // FatSecret between the two: a curated set, checked by its own staff.
    const results = food.mergeDrafts([await ownRecipes, usda, fatsecret, off], term);

    return {
      results,
      // Only trust the typo hint when the word is missing from every source.
      unmatched: (data.unmatched ?? []).filter(
        (t) => ![...off, ...fatsecret].some((r) => `${r.draft.name} ${r.draft.brand ?? ''}`.toLowerCase().includes(t)),
      ),
      // Which source produced what. Both failure modes are silent by design —
      // one source going down must not take the other with it — so without this
      // there is no way to tell a source that returned nothing from one that
      // never answered.
      sources: {
        usda: usda.length,
        usdaError: data.error ?? '',
        off: off.length,
        offFetched: offProducts.length,
        offError: data.offError ?? '',
        fatsecret: fatsecret.length,
        fatsecretError: data.fatsecretError ?? '',
      },
      error: results.length ? '' : (data.error ?? ''),
    };
  },

  // ---- scanner -------------------------------------------------------------

  scan: null,   // { status, message, decoder }

  get canScan() { return scanner.isSupported(); },

  /** The scanner's live video, made on the page (see camera.liveVideo). */
  scanVideo() { return camera.liveVideo(this.$refs.viewfinder); },

  async openScanner() {
    this.scan = { status: 'starting', message: '', decoder: '' };

    // The template renders on the next tick; the video element must exist first.
    await new Promise((r) => requestAnimationFrame(r));
    const video = this.scanVideo();

    const result = await scanner.start(video);
    if (!result.ok) {
      this.scan = { status: 'error', message: result.reason, decoder: '' };
      return;
    }

    this.applyScanResult(result);
    this.startScanLoop(video);
  },

  /** One place turns a start/switch result into scan state; both paths use it. */
  applyScanResult(result) {
    this.scan = {
      status: 'ready',
      decoder: result.decoder ?? this.scan?.decoder ?? '',
      focus: result.focus,
      focusAt: null,
      zoom: result.zoom,
      torch: result.torch,
      torchOn: false,          // a fresh track always starts with the torch off
      canSwitch: result.canSwitch,
      // Say so rather than letting it look broken: on iOS there is no focus
      // control, and the camera app is the answer.
      message: result.focus === 'unavailable'
        ? 'This browser can’t control focus — use the camera app if it won’t read.'
        : 'Tap the preview to focus.',
    };
  },

  startScanLoop(video) {
    scanner.startDecoding(video, {
      onResult: (code) => this.acceptCode(code),
      onError: (error) => { this.scan = { status: 'error', message: error.message, decoder: '' }; },
    });
  },

  async setScanZoom(value) {
    const applied = await scanner.setZoom(value);
    if (applied != null && this.scan?.zoom) this.scan.zoom = { ...this.scan.zoom, value: applied };
  },

  async toggleTorch() {
    if (!this.scan) return;
    this.scan.torchOn = await scanner.setTorch(!this.scan.torchOn);
  },

  /**
   * Cycle rear lenses. The auto-pick is a heuristic over labels, and the phone
   * it guesses wrong on is always the one in your hand — this is the way out.
   * The lens that works is remembered, so it is a once-per-phone tap.
   */
  async switchScanCamera() {
    const video = this.scanVideo();
    scanner.stopDecoding();
    this.scan = { ...this.scan, status: 'starting', message: '' };

    const result = await scanner.switchCamera(video);
    if (result.ok || result.zoom !== undefined) {
      this.applyScanResult(result);
      if (!result.ok) this.scan.message = result.reason;
    } else {
      this.scan = { ...this.scan, status: 'ready', message: result.reason };
    }
    this.startScanLoop(video);
  },

  /**
   * Shared by the live loop and the camera-app photo.
   *
   * A scan goes straight to the quantity sheet, so the whole gesture is: point
   * the camera, press Add. It used to require tapping the result, then Save on a
   * review form, then Add — three taps to log something the app had already
   * identified.
   *
   * The review form is still there, but only when it earns its place: a product
   * the app has never seen AND whose macros came back incomplete. Reviewing a
   * result that is already complete is a confirmation step with nothing to
   * confirm.
   */
  async acceptCode(code) {
    if (navigator.vibrate) navigator.vibrate(40);
    this.closeScanner();
    this.term = code;

    // Already yours: no lookup, no write, straight to the amount.
    //
    // Unless it was saved on the old per-100g basis. That shortcut made every
    // badly-stored food permanently badly-stored — rescanning found the local
    // copy and never asked Open Food Facts again, so the thing you rescanned it
    // to fix was exactly the thing it skipped.
    const mine = this.data.foods.find(
      (f) => !f.deleted_at && f.barcode && String(f.barcode) === code,
    );
    if (mine && !isStaleGramFood(mine)) {
      const ranked = this.ranked.find((f) => f.id === mine.id) ?? mine;
      this.openSheet(ranked);
      return;
    }

    // Immediately, not debounced: a scan is not a keystroke.
    await this.runSearch('online', code);
    if (this.online.term !== code) return;      // superseded while we waited

    const hit = this.online.results[0];

    // Nothing found, or found but with no serving to log it in. Either way the
    // review form is the honest answer — it must NOT silently save a 100 g
    // basis for a can of drink and call that done.
    if (!hit) {
      if (mine) this.openSheet(this.ranked.find((f) => f.id === mine.id) ?? mine);
      return;
    }

    // Same rule as tapping a search result, so a scan and a search behave
    // identically from here on.
    this.chooseOnline({ ...hit, existingId: mine?.id });
  },

  /**
   * One photo, whichever kind of thing it turns out to be.
   *
   * A barcode is looked up; anything else is treated as a plate and estimated.
   * You should not have to decide which of those you are photographing before
   * you photograph it — the picture already says.
   *
   * Barcode first because it is cheap, local, and exact: if there is a code in
   * the frame the packet tells us what this is, and no estimate can beat that.
   */
  async decodePhoto(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    // The live loop would otherwise keep reading underneath and could resolve
    // first, closing the sheet out from under this decode.
    scanner.stopDecoding();
    this.scan = { ...(this.scan ?? {}), status: 'reading', message: '' };

    let code = null;
    try {
      code = await scanner.decodeImageFile(file);
    } catch {
      code = null;                         // not a barcode; the plate path may still work
    }

    if (code) {
      await this.acceptCode(code);
      return;
    }

    // No barcode, so it's a plate: off to the note sheet, which reads it.
    this.closeScanner();
    this.openMealPhoto(file, 'estimate');
  },

  /**
   * Tap-to-focus.
   *
   * The video is object-fit: cover, so the element's box is a crop of the
   * frame — the tap has to be mapped back through that crop or the camera
   * focuses somewhere other than where you touched.
   */
  async focusHere(event) {
    if (this.scan?.status !== 'ready') return;

    const box = event.currentTarget.getBoundingClientRect();
    const left = ((event.clientX - box.left) / box.width) * 100;
    const top = ((event.clientY - box.top) / box.height) * 100;
    this.scan.focusAt = { left, top };

    const video = this.scanVideo();
    const source = video.videoWidth / video.videoHeight;
    const shown = box.width / box.height;

    // cover: the wider dimension is the one cropped.
    let x = left / 100;
    let y = top / 100;
    if (source > shown) {
      const visible = shown / source;                 // fraction of source width shown
      x = (1 - visible) / 2 + x * visible;
    } else if (source < shown) {
      const visible = source / shown;
      y = (1 - visible) / 2 + y * visible;
    }

    const ok = await scanner.focusAt(x, y);
    if (!ok) this.scan.message = 'This browser won’t let the page steer focus — use the camera app.';

    setTimeout(() => { if (this.scan) this.scan.focusAt = null; }, 700);
  },

  /** Put the live loop back after a photo attempt that didn't resolve. */
  resumeDecoding() {
    if (this.scan?.status !== 'ready') return;
    scanner.startDecoding(this.scanVideo(), {
      onResult: (code) => this.acceptCode(code),
      onError: (error) => { this.scan = { status: 'error', message: error.message, decoder: '' }; },
    });
  },

  closeScanner() {
    scanner.stop(this.scanVideo());
    this.scan = null;
  },

  /** Pull a looked-up result into the same review form manual entry uses. */
  /**
   * Complete results go straight to the amount sheet. The review form is for
   * results that actually need reviewing — missing macros, or no serving to
   * express the food in.
   */
  chooseOnline(result) {
    const draft = { ...blankDraft(''), ...result.draft, id: result.existingId ?? null };
    if (result.missing.length || draft.serving_unit !== 'serving') {
      this.draft = draft;
      this.creating = true;
      return;
    }
    this.openDraftSheet(draft);
  },

  /** Force the review form, whatever the data looks like. */
  acceptLookup(result) {
    this.draft = { ...blankDraft(''), ...result.draft, id: result.existingId ?? null };
    this.creating = true;
  },

  cancelCreate() { this.creating = false; this.draft = null; this.servingSize = ''; },

  /**
   * Turn a per-100g draft into a per-serving one.
   *
   * Open Food Facts does not always record a serving size, and when it doesn't
   * there is nothing to derive one from — a can of drink comes back measured in
   * 100 ml, which is not how anyone drinks it. Rather than guess (a 355 ml can
   * and a 2 l bottle are both just `quantity` to OFF), this takes the number off
   * the label once and converts the macros to match. After this the food is
   * stored as 1 serving like any other scan.
   */
  applyServingSize() {
    const size = Number(this.servingSize);
    const basis = Number(this.draft.serving_qty);
    if (!(size > 0) || !(basis > 0)) return;

    const unit = this.draft.serving_unit || 'g';
    const factor = size / basis;

    // All of them, or a label rebased to its real serving keeps per-100g
    // saturated fat next to per-serving calories.
    for (const key of food.MACROS) {
      const value = this.draft[key];
      if (value === '' || value == null) continue;
      this.draft[key] = Math.round(Number(value) * factor * 10) / 10;
    }

    this.draft.serving_qty = 1;
    this.draft.serving_unit = 'serving';
    this.draft.serving_size = size;
    this.draft.serving_size_unit = unit;
    this.draft.basis = `${size} ${unit}`;
    this.servingSize = '';
  },

  get draftBasis() { return food.basisLabel(this.draft); },

  get canSaveDraft() {
    return this.draft?.name?.trim() && Number(this.draft.serving_qty) > 0;
  },

  /** Review done — carry the draft to the amount sheet, which does the write. */
  addDraft() {
    if (!this.canSaveDraft) return;
    this.openDraftSheet(this.draft);
  },

  /** The write itself, shared with the scan path which skips the review form. */
  /** A food chosen for whoever asked (see ui.chooseFood), not logged. */
  choose(item) {
    this.term = '';
    this.creating = false;
    this.draft = null;
    Alpine.store('ui').finishChoosing(item);
  },

  /**
   * The sheet's Log, when the logger was opened to choose: the food goes back
   * to whoever asked. The amount isn't used (a batch knows how much went in);
   * the sheet is there to see the food's nutrition before picking it. A food
   * found online is saved first, as logging it would have, so it's one of your
   * foods from now on.
   */
  async chooseSheet() {
    const { pending, food: item } = this.sheet;
    const chosen = pending ? await this.persistDraft({ ...blankDraft(''), ...pending }) : item;
    if (pending) await Alpine.store('data').refresh();
    this.closeSheet();
    this.choose(chosen);
  },

  async persistDraft(d) {
    const numeric = (v) => (v === '' || v == null ? null : Number(v));

    return food.saveFood({
      // Present when rescanning a food you already have: updates that row rather
      // than leaving a stale duplicate behind, so the log keeps pointing at it.
      ...(d.id ? { id: d.id } : {}),
      name: d.name.trim(),
      brand: (d.brand ?? '').trim() || null,
      // No external_id here: plates.foods has no such column. The barcode is the
      // provenance that matters, and a USDA fdcId with nowhere to live would
      // write to IndexedDB happily and then fail on sync.
      barcode: d.barcode || null,
      serving_qty: Number(d.serving_qty),
      serving_unit: d.serving_unit.trim() || 'g',
      serving_size: numeric(d.serving_size),
      serving_size_unit: (d.serving_size_unit ?? '').trim() || null,
      serving_text: (d.serving_text ?? '').trim() || null,
      serving_count: numeric(d.serving_count),
      serving_count_unit: (d.serving_count_unit ?? '').trim() || null,
      default_qty: d.default_qty == null || d.default_qty === '' ? null : Number(d.default_qty),
      // Every nutrient the label can print, not just the six Today totals.
      // Naming them individually here is what quietly threw away the saturated
      // fat, sugars, cholesterol and micros that the lookup had already read —
      // the columns were there and the draft was carrying them.
      ...Object.fromEntries(food.MACROS.map((m) => [m, numeric(d[m])])),
      // Provenance for a food made from a recipe. plates.foods has the column;
      // the log stamps it again from the food, so history keeps the link too.
      recipe_id: d.recipe_id ?? null,
      source: d.source ?? 'manual',
    }, this.email);
  },
}));

// ---- boot ------------------------------------------------------------------

// ---- train -----------------------------------------------------------------

Alpine.data('trainPage', () => ({
  menu: false,
  picker: false,
  pickerTerm: '',
  replacing: null,  // the group whose exercise is being swapped out; null = adding
  supersetting: null, // the card "Superset with…" opened the picker for

  // A workout in progress otherwise fills the tab, so there is no way to look at
  // a routine or last week's numbers without finishing or discarding it. Folded
  // away it becomes one bar, and the rest of the tab comes back.
  collapsed: false,
  finishing: false,
  routineName: '',
  restEndsAt: null,
  restLeft: 0,
  tick: 0,          // bumped by an interval so the timers re-render
  ticker: null,     // that interval, stopped when Train closes
  timerOff: false,  // the timer bar has scrolled out of view
  timerWatch: null, // what watches it, stopped when Train closes
  rangeEditing: null, // the card whose rep range boxes are open, by its key

  init() {
    // A rest still running when Train last closed, or the app did, carries on.
    clearTimeout(restBuzz);
    restBuzz = null;
    const resting = this.session ? readRest(this.session.id) : null;
    if (resting) {
      this.restEndsAt = resting;
      this.restLeft = Math.ceil((resting - Date.now()) / 1000);
    }

    // The drawn figure keys off primary_muscle, and exercises imported from Hevy
    // arrive without it. Filled in quietly in the background, at most weekly.
    this.$nextTick(async () => {
      if (!navigator.onLine) return;
      const missing = this.data.exercises.filter((e) => !e.deleted_at && !e.primary_muscle);
      if (!missing.length) return;

      const last = await local.getMeta('muscles:lastAttempt', 0);
      if (Date.now() - Number(last) < 7 * 86_400_000) return;
      await local.setMeta('muscles:lastAttempt', Date.now());

      try {
        await workout.importExerciseMetadata(this.data.exercises, this.email);
        await Alpine.store('data').refreshTraining();
      } catch { /* cosmetic; the figure falls back to reading the name */ }
    });

    // One ticker for both clocks. Only runs while the tab is visible, because a
    // phone in a pocket mid-set doesn't need to repaint a stopwatch. Stopped in
    // destroy(): Train is rebuilt on every visit, and each visit used to leave
    // another ticker running for good.
    this.ticker = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      this.tick++;
      if (this.restEndsAt) {
        this.restLeft = Math.ceil((this.restEndsAt - Date.now()) / 1000);
        if (this.restLeft <= 0) this.endRest(true);
      }
    }, 1000);
  },

  destroy() {
    clearInterval(this.ticker);
    this.timerWatch?.disconnect();
    // A rest still running buzzes when it's up, even from another tab, as it
    // did while the ticker was left behind.
    const left = this.restEndsAt ? this.restEndsAt - Date.now() : 0;
    if (left > 0) restBuzz = setTimeout(() => { if (navigator.vibrate) navigator.vibrate([120, 60, 120]); }, left);
  },

  get email() { return Alpine.store('ui').viewEmail; },   // the other person's while switched to them
  get data() { return snapshotTraining(); },

  // Off the index, which resolved it once when the data was last refreshed.
  // Deriving it here meant a filter-and-sort over every session you have ever
  // logged, on every one of the dozens of reads a single render makes.
  get session() { return this.data.index.active; },
  get sets() { return this.session ? workout.setsOf(this.data.index, this.session.id) : []; },
  /**
   * Cards, each carrying what you did for that exercise last time.
   *
   * Attached here rather than looked up per row: `groups` is read once by the
   * x-for, whereas a getter called from inside the loop would rebuild the whole
   * lookup for every set on screen.
   */
  get groups() {
    // The rep range each card is aiming for, from the routine it was started from.
    // An empty workout has no routine_id, and so no routine rows to match.
    // The row is kept too, so the card can change the range in place.
    const items = new Map(workout.routineExercises(this.data.routineExercises, this.session?.routine_id ?? null)
      .map((item) => [item.exercise_id ?? item.notes, item]));
    return workout.markSupersets(workout.groupByExercise(this.sets)).map((group) => {
      const item = items.get(group.exerciseId ?? group.name) ?? null;
      return {
        ...group,
        previous: this.data.prior.get(group.exerciseId ?? group.name)?.previous ?? [],
        item,
        range: workout.repRange(item?.target_reps),
      };
    });
  },

  /** "6–10 reps" under the exercise's name, when its routine sets one. */
  rangeLine(group) { return workout.rangeLabel(group.range); },

  /**
   * Whether the card can set its range: only an exercise in the routine the
   * workout came from, as that is where the range is kept, and not cardio.
   */
  canSetRange(group) { return Boolean(group.item) && !this.isCardioGroup(group); },

  /** The range, or the way to set one, as the tap under the name. */
  rangeTap(group) { return this.rangeLine(group) || 'Set rep range'; },

  openRange(group) { this.rangeEditing = group.key; },
  closeRange() { this.rangeEditing = null; },

  /**
   * "Add weight · 11 reps last time" once last time's first set reached the
   * top of the range. Gone as soon as a set heavier than last time is ticked.
   */
  addWeightLine(group) {
    const ready = workout.readyToAdd(group.previous, group.range);
    if (!ready) return null;
    const added = group.sets.some((s) => {
      const set = this.currentSet(s);
      return set.completed_at && !set.is_warmup && (Number(set.weight_lb) || 0) > ready.weight;
    });
    return added ? null : `Add weight · ${stats.count(ready.reps, 'rep')} last time`;
  },

  /** Distance and time, rather than load and reps. */
  isCardioGroup(group) {
    return workout.isCardio(this.exerciseById(group.exerciseId), group.name);
  },

  /** "5.20 km · 26:00 · 5:00 /km" for the PREVIOUS column and the history line. */
  cardioLine(set) { return workout.cardioLine(set); },

  /**
   * Cardio cells are typed in miles and minutes, while the row stores metres and
   * seconds. A canonical base unit keeps pace a plain division and means a
   * stored distance is never ambiguous — only the input and the label are
   * imperial, which is the same split as weight_lb being the stored truth.
   */
  cardioValue(set, field) {
    const row = this.currentSet(set);
    if (field === 'mi') return row.distance_m == null ? '' : +(row.distance_m / MILE_M).toFixed(2);
    return row.duration_s == null ? '' : +(row.duration_s / 60).toFixed(2);
  },

  async editCardio(set, field, value) {
    const raw = value === '' ? null : Number(value);
    const next = field === 'mi'
      ? { distance_m: raw == null ? null : Math.round(raw * MILE_M) }
      : { duration_s: raw == null ? null : Math.round(raw * 60) };

    Alpine.store('data').patchSet({ ...this.currentSet(set), ...next });
    await workout.updateSet(set, next);
  },

  /** The greyed number in a row: that set last time, else the last one there was. */
  placeholderFor(group, index) {
    const previous = group.previous ?? [];
    return previous[index] ?? previous[previous.length - 1] ?? null;
  },

  /** The PREVIOUS column. Blank past what you actually did, rather than repeating. */
  previousLabel(group, index) {
    const set = (group.previous ?? [])[index];
    if (!set) return '';
    // No unit and no spaces: the column it prints into is narrow so the plate
    // chips can have the room, and the heading above the next column says lb.
    return `${set.weight_lb ?? '—'}×${set.reps ?? '—'}`;
  },

  placeholderWeight(group, index) {
    const p = this.placeholderFor(group, index);
    return p?.weight_lb == null ? '' : String(p.weight_lb);
  },

  placeholderReps(group, index) {
    const p = this.placeholderFor(group, index);
    return p?.reps == null ? '' : String(p.reps);
  },
  get routines() { return workout.routinesFor(this.data.routines, this.email); },

  // ---- routine categories --------------------------------------------------
  //
  // Which categories are folded shut is a per-device view preference, so it goes
  // to localStorage rather than through sync: collapsing a group on the phone at
  // the gym should not fold it on the laptop, and it is not worth a table.

  // NOT `collapsed`. That name already belongs to the folded-away workout a few
  // hundred lines up, and an object literal keeps the last one written: this
  // array won, so `session && collapsed` was true the moment a workout started
  // — every workout opened minimised — and `collapsed = false` on expanding it
  // then made `false.includes(...)` throw, which took the category folds with it
  // until the tab remounted and re-read this from storage.
  foldedCategories: JSON.parse(localStorage.getItem('plates:collapsedCategories') || '[]'),

  get routineGroups() {
    return workout.groupRoutinesByCategory(this.data.routines, this.email);
  },

  get knownCategories() {
    return workout.routineCategories(this.data.routines, this.email);
  },

  /** Uncategorised has no name to key on, so it gets a reserved one. */
  categoryKey(category) { return category ?? '\u0000none'; },

  isFolded(category) { return this.foldedCategories.includes(this.categoryKey(category)); },

  toggleCategory(category) {
    const key = this.categoryKey(category);
    // Replaced rather than mutated: Alpine tracks the array, and push() on a
    // plain array read out of localStorage would not re-render the group.
    this.foldedCategories = this.isFolded(category)
      ? this.foldedCategories.filter((k) => k !== key)
      : [...this.foldedCategories, key];
    localStorage.setItem('plates:collapsedCategories', JSON.stringify(this.foldedCategories));
  },

  /**
   * Reordering is a mode rather than a permanent grip on every card.
   *
   * The routine grid goes multi-column above 700px, and $dragCard measures a
   * single vertical stride — so the drag is only honest in a one-column list.
   * The mode is what guarantees one, at any width.
   */
  reordering: false,

  toggleReorder() { this.reordering = !this.reordering; },

  /** The grouped reorder list: category headers interleaved with routine rows. */
  get reorderRows() { return workout.reorderRows(this.data.routines, this.email); },

  /**
   * One drag does both jobs: where the routine sits, and which category it is in.
   *
   * The category is written before the reindex, so a failure between the two
   * leaves the routine in the right group at a stale position — which the next
   * reorder fixes — rather than in the wrong group entirely.
   */
  async reorderRoutineTo(id, toIndex) {
    const rows = this.reorderRows;
    const drop = workout.dropRoutineInto(rows, id, toIndex);
    if (!drop) return;

    const routine = rows.find((r) => r.kind === 'routine' && r.routine.id === id)?.routine;
    if (routine && (routine.category ?? null) !== drop.category) {
      await workout.upsertRoutine(
        { id, name: routine.name, category: drop.category ?? '' },
        this.email, this.data.routines,
      );
      Alpine.store('ui').flash(drop.category ? `Moved to ${drop.category}` : 'Category cleared');
    }

    await workout.reindexRoutines(drop.routines);
    await Alpine.store('data').refreshTraining();
  },
  // `history` lives with the past-session code below, since it depends on
  // historyOwner rather than always meaning "mine".

  get elapsed() {
    this.tick;   // read so Alpine re-evaluates each second
    return this.session ? workout.elapsed(this.session.started_at) : '00:00';
  },

  get volume() { return Math.round(workout.volume(this.sets)); },

  get progress() { return workout.setProgress(this.sets); },

  // ---- session lifecycle ---------------------------------------------------

  async startEmpty() {
    await workout.startSession({ name: null, ownerEmail: this.email });
    await Alpine.store('data').refreshTraining();
    this.picker = true;
  },

  async startFromRoutine(routine) {
    const session = await workout.startSession({
      name: routine.name, routineId: routine.id, ownerEmail: this.email,
    });

    // Seed the session with the routine's exercises so you start with the plan
    // in front of you rather than an empty screen.
    const planned = workout.routineExercises(this.data.routineExercises, routine.id);
    const library = workout.libraryFor(this.data.exercises, this.email);

    let existing = [];
    for (const item of planned) {
      const exercise = library.find((e) => e.id === item.exercise_id)
        ?? { id: item.exercise_id, name: item.notes || 'Exercise' };

      // As many sets as the routine plans. target_sets is recorded when a routine
      // is saved from a session or imported from Hevy; only a hand-built one
      // leaves it empty, and that gets the same default as adding from the picker.
      //
      // Deliberately empty. Last time's numbers show as placeholders instead, so
      // tapping a box gives you an empty field rather than a value to clear —
      // and checking the set without typing adopts them. See toggleDone.
      const planCount = Number(item.target_sets) || workout.DEFAULT_SETS;
      for (let n = 0; n < planCount; n++) {
        const { set } = await workout.addSet({
          session,
          exercise,
          weight: null,
          reps: null,
          isWarmup: false,
          ownerEmail: this.email,
          existingSets: existing,
          supersetId: item.superset_id ?? null,
        });
        existing = [...existing, set];
      }
    }

    await Alpine.store('data').refreshTraining();
  },

  /**
   * The routine this workout was started from, if it is still around.
   *
   * Null for an empty workout, and for one whose routine has since been
   * deleted — in both cases there is nothing to offer updating.
   */
  get startedFrom() {
    if (!this.session?.routine_id) return null;
    return this.routines.find((r) => r.id === this.session.routine_id) ?? null;
  },

  /** Off by default: a workout is usually a one-off, not a new plan. */
  updateRoutine: false,

  // ---- when the workout actually ended ---------------------------------------
  //
  // Forgetting to press Finish is routine, and stamping "now" on a session that
  // ended two hours ago records a two-hour lie. The sheet asks for the duration
  // — "it was about an hour" is how a workout is actually remembered — and
  // start plus a duration is one moment whatever the day, which is why this
  // replaced a wall-clock time that had to guess which day "18:42" meant.
  //
  // Prefilled with the elapsed time, so the normal case costs nothing.
  endHours: 0,
  endMinutes: 0,

  openFinish() {
    const elapsed = Math.max(0, Math.floor(
      (Date.now() - Date.parse(this.session.started_at)) / 60_000));
    this.endHours = Math.floor(elapsed / 60);
    this.endMinutes = elapsed % 60;
    this.finishing = true;
  },

  get chosenMinutes() {
    return (Number(this.endHours) || 0) * 60 + (Number(this.endMinutes) || 0);
  },

  get finishAt() {
    return workout.endFromDuration(this.session.started_at, this.chosenMinutes);
  },

  /**
   * Formatted from the clamped end, not the raw fields, so typing more time
   * than has elapsed visibly falls back to what has.
   */
  get finishDuration() {
    return this.clockLabel(Math.max(0, Math.round(
      (this.finishAt - new Date(this.session.started_at)) / 60_000)));
  },

  clockLabel(minutes) {
    if (minutes < 60) return `${minutes} min`;
    return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
  },

  /** Start to the newest checked set — how long the workout really was. */
  get lastSetMinutes() {
    const at = workout.lastActivityAt(this.sets);
    if (!at) return null;
    return Math.max(0, Math.round((Date.parse(at) - Date.parse(this.session.started_at)) / 60_000));
  },

  /**
   * Offered only once it would change anything: within a quarter hour of now,
   * the prefilled elapsed time is already the right answer.
   */
  get lastSetSuggestion() {
    const at = workout.lastActivityAt(this.sets);
    if (!at || Date.now() - Date.parse(at) < 15 * 60_000) return null;
    return { label: `Last set · ${this.clockLabel(this.lastSetMinutes)}` };
  },

  useLastSet() {
    const minutes = this.lastSetMinutes ?? 0;
    this.endHours = Math.floor(minutes / 60);
    this.endMinutes = minutes % 60;
  },

  async finishSession() {
    const name = this.routineName.trim();
    const source = this.startedFrom;
    const rewriting = this.updateRoutine && source;

    if (name) {
      await workout.saveSessionAsRoutine({
        name, session: this.session, sets: this.data.sessionSets, ownerEmail: this.email,
        routines: this.data.routines,
      });
    }
    if (rewriting) {
      await workout.updateRoutineFromSession({
        routine: source,
        session: this.session,
        sets: this.data.sessionSets,
        ownerEmail: this.email,
        allRoutineExercises: this.data.routineExercises,
      });
    }

    // Held before finishSession clears it, for the popup underneath. Duration
    // from the chosen end, not the wall clock — the whole point of choosing one.
    const done = {
      name: this.session.name,
      volume: Math.round(this.volume),
      exercises: this.groups.length,
      elapsed: this.finishDuration,
    };

    await workout.finishSession(this.session, this.finishAt);
    this.finishing = false;
    this.routineName = '';
    this.updateRoutine = false;
    this.endHours = 0;
    this.endMinutes = 0;
    this.endRest();
    await Alpine.store('data').refreshTraining();

    if (name) Alpine.store('ui').flash(`Saved “${name}”`);
    else if (rewriting) Alpine.store('ui').flash(`Updated “${source.name}”`);

    // After the refresh, deliberately: the streak has to include the session
    // that was just finished, and before the refresh it is still open and
    // therefore not counted at all.
    const consistency = stats.trainingConsistency(this.data.index);
    Alpine.store('ui').celebrate({ ...stats.finishNote(consistency, done), consistency, session: done });
  },

  async discard() {
    await workout.discardSession(this.session, this.data.sessionSets);
    this.finishing = false;
    this.endRest();
    await Alpine.store('data').refreshTraining();
    Alpine.store('ui').flash('Workout discarded');
  },

  // ---- sets ----------------------------------------------------------------

  get library() {
    let list = workout.searchExercises(
      workout.libraryFor(this.data.exercises, this.email), this.pickerTerm,
    );
    list = workout.filterExercises(list, {
      group: this.pickerGroup, muscle: this.pickerMuscle, equipment: this.pickerEquipment,
    });
    // Replacing: similar first, because that is what a replacement is. The
    // alphabetical order stays for plain adding, where there is no "similar to".
    if (this.replacing) list = workout.rankSimilar(list, this.replaceReference);
    return list;
  },

  /** The exercise being swapped out, as similarity's reference point. */
  get replaceReference() {
    return this.exerciseById(this.replacing?.exerciseId)
      ?? { name: this.replacing?.name ?? '' };
  },

  // ---- picker filters --------------------------------------------------------

  pickerGroup: null,      // 'arms' — a muscle family
  pickerMuscle: null,     // 'triceps' — one of the family's specific muscles
  pickerEquipment: null,

  get pickerGroups() { return Object.keys(workout.MUSCLE_GROUPS); },

  /** The selected family's specific muscles — only offered when there is a choice. */
  get pickerMuscles() {
    const keys = workout.MUSCLE_GROUPS[this.pickerGroup] ?? [];
    return keys.length > 1 ? keys : [];
  },

  /** Implements actually present in the library, so no chip filters to nothing. */
  get pickerEquipments() {
    const found = new Set();
    for (const e of workout.libraryFor(this.data.exercises, this.email)) {
      const kind = workout.equipmentOf(e);
      if (kind) found.add(kind);
    }
    const order = ['barbell', 'dumbbell', 'cable', 'machine', 'bodyweight', 'bands'];
    return [...found].sort((a, b) => {
      const i = order.indexOf(a); const j = order.indexOf(b);
      return (i === -1 ? 99 : i) - (j === -1 ? 99 : j) || a.localeCompare(b);
    });
  },

  toggleGroup(group) {
    this.pickerGroup = this.pickerGroup === group ? null : group;
    this.pickerMuscle = null;   // a new family invalidates the old specific
  },

  toggleMuscle(muscle) {
    this.pickerMuscle = this.pickerMuscle === muscle ? null : muscle;
  },

  toggleEquipment(kind) {
    this.pickerEquipment = this.pickerEquipment === kind ? null : kind;
  },

  /** lowerBack -> "lower back", everything else is already a word. */
  muscleLabel(key) { return key.replace(/([A-Z])/g, ' $1').toLowerCase(); },

  /**
   * Ticked in the picker, in the order they were ticked: adding several at
   * once, to the workout or the routine being built — whichever opened it.
   * Kept as rows, not ids, so a pick that a later search or filter hides is
   * still added.
   */
  picked: [],

  isPicked(e) { return this.picked.some((p) => p.id === e.id); },

  togglePick(e) {
    this.picked = this.isPicked(e) ? this.picked.filter((p) => p.id !== e.id) : [...this.picked, e];
  },

  // ---- your own exercise ------------------------------------------------------
  //
  // For the one the shared list doesn't have. Private to whoever makes it, like
  // a food you enter yourself; it lands picked (or, when replacing, swapped in)
  // so making it is also choosing it.

  creating: null,     // {name, muscle, equipment, error}

  /** The muscles and kit to choose from, in the order people think of them. */
  createMuscles: ['chest', 'shoulders', 'triceps', 'biceps', 'forearms', 'lats', 'middle back', 'lower back',
    'traps', 'quads', 'hamstrings', 'glutes', 'calves', 'core', 'full body'],
  createEquipment: ['barbell', 'dumbbell', 'machine', 'cable', 'bodyweight', 'kettlebell', 'bands', 'plate', 'other'],

  startCreateExercise() {
    this.creating = { name: this.pickerTerm.trim(), muscle: '', equipment: '', error: '' };
  },

  async saveCreatedExercise() {
    const c = this.creating;
    const name = c.name.trim().replace(/\s+/g, ' ');
    if (!name) { c.error = 'Give it a name.'; return; }
    if (!c.muscle) { c.error = 'Pick the main muscle it works.'; return; }
    const library = workout.libraryFor(this.data.exercises, this.email);
    const same = library.find((e) => e.name.toLowerCase() === name.toLowerCase());
    if (same) { c.error = `There's already ${same.name}. Search for it instead.`; return; }

    const exercise = await workout.createExercise({
      name,
      primary_muscle: c.muscle,
      secondary_muscles: [],
      equipment: c.equipment || null,
      category: workout.categoryOf(c.muscle),
      instructions: [],
      image_urls: [],
    }, this.email);
    await Alpine.store('data').refreshTraining();
    this.creating = null;

    if (this.replacing) return this.applyReplace(exercise);
    if (this.supersetting) return this.applySuperset(exercise);
    this.pickerTerm = name;
    if (!this.isPicked(exercise)) this.togglePick(exercise);
    Alpine.store('ui').flash(`Made ${name}`);
  },

  /** "Add 3 to workout" — or to the routine, when the builder opened the picker. */
  get pickedLabel() {
    const n = this.picked.length;
    return `Add ${n || ''} ${n === 1 ? 'exercise' : 'exercises'} to ${this.builder ? 'routine' : 'workout'}`.replace('  ', ' ');
  },

  async addPicked() {
    const list = this.picked;
    if (!list.length) return;
    if (this.builder) await this.addToRoutine(list);
    else await this.addExercises(list);
  },

  /**
   * The picker serves three callers — add, replace, and the routine builder —
   * so which one opened it has to be remembered while it is up.
   *
   * Replacing pre-selects the outgoing exercise's muscle family: the list opens
   * already narrowed to plausible substitutes, ranked most-similar first, and
   * one tap on the lit chip widens back out.
   */
  openPicker(group = null) {
    this.replacing = group;
    this.pickerTerm = '';
    this.pickerGroup = null;
    this.pickerMuscle = null;
    this.pickerEquipment = null;
    if (group) {
      this.pickerGroup = workout.groupOf(workout.muscleKeyOf(this.replaceReference));
    }
    this.picker = true;
  },

  closePicker() {
    this.picker = false;
    this.creating = null;
    this.replacing = null;
    this.supersetting = null;
    this.picked = [];
    this.pickerTerm = '';
    this.pickerGroup = null;
    this.pickerMuscle = null;
    this.pickerEquipment = null;
  },

  /**
   * Each opens with as many sets as last time — see workout.openingSets — in
   * the order they were ticked.
   */
  async addExercises(exercises) {
    // `existingSets` is threaded by hand because addSet takes the next set_index
    // from its length, and `this.sets` will not have grown until the refresh
    // below. Without this every seeded set lands on the same index.
    let existing = this.sets;
    for (const exercise of exercises) {
      const previous = this.data.prior.get(exercise.id ?? exercise.name)?.previous ?? [];
      for (let n = 0; n < workout.openingSets(previous); n++) {
        const { set } = await workout.addSet({
          session: this.session, exercise, weight: null, reps: null,
          isWarmup: false, ownerEmail: this.email, existingSets: existing,
        });
        existing = [...existing, set];
      }
    }

    this.closePicker();
    await Alpine.store('data').refreshTraining();
  },

  /** Sets you have already done stay behind — see workout.replaceExercise. */
  async applyReplace(exercise) {
    const group = this.replacing;
    await workout.replaceExercise({
      session: this.session,
      group,
      exercise,
      previous: this.data.prior.get(exercise.id ?? exercise.name)?.previous ?? [],
      ownerEmail: this.email,
      existingSets: this.sets,
    });

    const kept = group.sets.some((s) => s.completed_at);
    this.closePicker();
    await Alpine.store('data').refreshTraining();
    Alpine.store('ui').flash(
      kept ? `Rest of ${group.name} → ${exercise.name}` : `${group.name} → ${exercise.name}`,
    );
  },

  /** Empty, like the planned sets — the placeholder carries the suggestion. */
  async addSetTo(group) {
    await workout.addSet({
      session: this.session,
      exercise: { id: group.exerciseId, name: group.name },
      weight: null,
      reps: null,
      isWarmup: false,
      ownerEmail: this.email,
      existingSets: this.sets,
      supersetId: group.supersetId ?? null,
    });
    await Alpine.store('data').refreshTraining();
  },

  /**
   * The set as it stands right now.
   *
   * Handlers close over the set object as it was when the row rendered, and by
   * the time one runs that copy can be a revision behind — typing reps fires
   * `change` and then the checkmark's `click`, and the click's copy predates the
   * reps. The in-memory index is the current truth, so read from that.
   */
  currentSet(set) {
    return this.sets.find((s) => s.id === set.id) ?? set;
  },

  async edit(set, field, value) {
    const next = { [field]: value === '' ? null : Number(value) };

    // Painted from memory first, persisted after. Three IndexedDB round trips
    // and a sync nudge sit inside updateSet, and none of them are the reason a
    // number appears in a box.
    //
    // What updateSet returns is deliberately thrown away. Its row is a snapshot
    // from whenever its own write ran, which can predate a later change: typing
    // reps and then checking the set made this one resolve holding
    // completed_at: null, and patching that in flicked the tick off and back on.
    // Memory is advanced only by the optimistic patches, which run synchronously
    // in event order and so can never go backwards; the serialised writes make
    // storage converge on the same thing.
    Alpine.store('data').patchSet({ ...this.currentSet(set), ...next });
    await workout.updateSet(set, next);
  },

  /**
   * Checking a set is what starts the rest clock — the moment you finish lifting.
   *
   * `fallback` is the greyed placeholder the row was showing. Checking a set you
   * never typed into means "yes, that again", so the placeholder becomes the
   * value — which is the whole point of them being placeholders rather than
   * prefilled text you would have to clear first.
   */
  toggleDone(set, fallback = null) {
    // From the current row, the same one the green is drawn from: the row's own
    // copy can be a revision behind, and a tap on a green set must untick it.
    const current = this.currentSet(set);
    const done = Boolean(current.completed_at);
    const next = { completed_at: done ? null : new Date().toISOString() };

    // Adopted in the same object as the checkmark, so the numbers filling in and
    // the row going green are one patch and therefore one repaint. Setting them
    // separately showed as two steps.
    if (!done) {
      if (current.weight_lb == null && fallback?.weight_lb != null) next.weight_lb = fallback.weight_lb;
      if (current.reps == null && fallback?.reps != null) next.reps = fallback.reps;
      if (current.distance_m == null && fallback?.distance_m != null) next.distance_m = fallback.distance_m;
      if (current.duration_s == null && fallback?.duration_s != null) next.duration_s = fallback.duration_s;
    }

    const optimistic = { ...current, ...next };
    Alpine.store('data').patchSet(optimistic);

    if (!done) {
      // Inside a superset, straight on to the next exercise: rest comes after the round.
      const { rest, next: upNext } = workout.afterTick(this.groups, set.id);
      if (rest) this.startRest(workout.DEFAULT_REST_SECONDS);
      else this.goToSet(upNext);
      if (navigator.vibrate) navigator.vibrate(30);
      this.announceRecord(optimistic);
    }

    // Started, not awaited, so the handler returns and the frame paints. It was
    // briefly deferred to requestAnimationFrame instead, which was a mistake: a
    // backgrounded tab never gets a frame, so tapping the tick and switching
    // away would have dropped the write silently. Measured at 0.014 ms against
    // 6,000 stored sets, it was never worth moving off the path anyway.
    //
    // Result discarded for the reason given in edit(): a later-resolving write
    // can carry an older row, and patching it in is what made the tick flicker.
    // A failure still has to be said out loud, or the row on screen quietly
    // stops matching what is stored.
    workout.updateSet(set, next).catch((error) => {
      Alpine.store('ui').flash(`Could not save that set · ${error?.message ?? error}`);
    });
  },

  /**
   * Told at the moment it happens, not discovered in a stats screen weeks on.
   *
   * Split out because finding the set's card rebuilds every card, which is far
   * too much to do between a tap and the frame that answers it.
   */
  announceRecord(set) {
    const group = this.groups.find((g) => g.sets.some((s) => s.id === set.id));
    if (!group) return;

    // The set that ends a stall is the bigger news, and said once: a second
    // record set in the same session is still a PR, not a second stall broken.
    const stall = this.data.stalls.get(group.exerciseId ?? group.name);
    if (stall && stats.beatsFrontier(set, stall.frontier)) {
      const earlier = group.sets.some((s) => s.id !== set.id
        && stats.beatsFrontier(this.currentSet(s), stall.frontier));
      if (!earlier) {
        const what = this.setText(set.weight_lb, set.reps, stall.addedWeight);
        Alpine.store('ui').flash(`Stall broken · ${group.name} · ${what}`);
        if (navigator.vibrate) navigator.vibrate([80, 60, 80, 60, 160]);
        return;
      }
    }

    if (!workout.isRecord(set, this.bestBefore(group))) return;
    Alpine.store('ui').flash(`PR · ${group.name}`);
    if (navigator.vibrate) navigator.vibrate([60, 50, 60]);
  },

  async dropSet(set) {
    await workout.removeSet(set.id);
    await Alpine.store('data').refreshTraining();
  },

  // ---- the exercise card's menu --------------------------------------------

  exMenu: null,   // the group whose menu is open

  openExMenu(group) { this.exMenu = group; },
  closeExMenu() { this.exMenu = null; },

  // ---- the plate calculator ------------------------------------------------
  // Its own sheet, from the card's menu or a set's plate chips.

  plateCalcFor: null,   // the group it is working out plates for
  plateCalcLb: '',      // the total being worked out

  /**
   * Opens on the tapped set's weight, or from the menu on the card's working
   * weight: either way the likely question.
   */
  openPlateCalc(group, set = null, i = 0) {
    this.plateCalcFor = group;
    const eff = set && workout.effectiveWeight(this.currentSet(set), this.placeholderFor(group, i));
    const working = group.sets.find((s) => !s.is_warmup && s.weight_lb);
    const lb = eff ? eff.lb : working ? Number(working.weight_lb) : null;
    this.plateCalcLb = lb == null ? '' : String(lb);
  },

  plateCalcFromMenu() {
    const group = this.exMenu;
    this.closeExMenu();
    this.openPlateCalc(group);
  },

  closePlateCalc() { this.plateCalcFor = null; },

  /** Five pounds a tap, the smallest change a pair of 2.5s makes. */
  stepPlateCalc(direction) {
    const now = Number(this.plateCalcLb) || 0;
    this.plateCalcLb = String(Math.max(0, now + Math.sign(direction) * 5));
  },

  /**
   * Any total, less this exercise's own starting weight — the bar, Smith bar or
   * sled, as set in the exercise sheet — split per side. The same sums as the
   * chips on each set row. `stack` is one side's plates, heaviest first, for
   * drawing; `plates` is the same as size and count.
   */
  get plateCalc() {
    const group = this.plateCalcFor;
    if (!group) return null;
    const setup = workout.plateSetup(this.data.exerciseNotes, this.email,
      this.exerciseById(group.exerciseId), group.name);
    const start = setup.startLb;
    const what = { 'Smith bar': 'Smith bar', bar: 'bar', machine: 'sled' }[setup.fallback.what] ?? 'starting weight';
    const base = start ? `${start} lb ${what}` : null;
    const shaft = base ?? 'No bar';
    const none = (text) => ({ text, note: text, perSide: null, stack: [], plates: [], shaft });

    const total = Number(this.plateCalcLb);
    if (String(this.plateCalcLb).trim() === '' || !Number.isFinite(total) || total <= 0) {
      return none(base ? `Takes off the ${base}.` : 'Type a total.');
    }
    if (total <= start) return none(`${total} lb is just the ${base}.`);

    const load = workout.plateMath(total, start);
    if (!load) return none(`${total} lb can't be made with 2.5 lb plates and up.`);
    const short = load.leftover ? `${load.leftover} lb short a side` : '';
    return {
      text: `Per side${base ? `, after the ${base}` : ''}: ${load.perSide} lb${short ? ` · ${short}` : ''}`,
      note: [base && `After the ${base}`, short].filter(Boolean).join(' · '),
      perSide: load.perSide,
      stack: load.plates,
      plates: workout.plateCounts(load.plates),
      shaft,
    };
  },

  /** A drawn plate: its own colour, taller and thicker the heavier it is. */
  plateStyle(size) {
    const [height, width] = workout.PLATE_SHAPE[size] ?? [30, 6];
    return `background: ${this.plateColour(size)}; height: ${height}%; width: ${width}px`;
  },

  /** Reopens the picker in swap mode — see workout.replaceExercise. */
  replaceFromMenu() {
    const group = this.exMenu;
    this.closeExMenu();
    this.openPicker(group);
  },

  async addWarmupFromMenu() {
    const group = this.exMenu;
    this.closeExMenu();

    // Warm-ups start well under the working weight; half is the usual first
    // rung and is easier to correct than an empty box.
    const working = group.sets.find((s) => !s.is_warmup && s.weight_lb);
    await workout.addWarmupSet({
      session: this.session,
      group,
      exercise: { id: group.exerciseId, name: group.name },
      weight: working ? Math.round((Number(working.weight_lb) / 2) / 5) * 5 : null,
      ownerEmail: this.email,
      existingSets: this.sets,
    });
    await Alpine.store('data').refreshTraining();
  },

  async duplicateFromMenu() {
    const group = this.exMenu;
    this.closeExMenu();

    const made = await workout.duplicateExercise({
      session: this.session,
      group,
      ownerEmail: this.email,
      existingSets: this.sets,
    });
    await Alpine.store('data').refreshTraining();
    Alpine.store('ui').flash(`${made.length} more ${group.name}`);
  },

  async removeFromMenu() {
    const group = this.exMenu;
    this.closeExMenu();

    const count = await workout.removeExercise(group);
    await Alpine.store('data').refreshTraining();
    Alpine.store('ui').flash(`Removed ${group.name} · ${stats.count(count, 'set')}`);
  },

  count(n, singular, plural) { return stats.count(n, singular, plural); },

  get exMenuInSuperset() {
    return Boolean(this.exMenu && this.groups.find((g) => g.key === this.exMenu.key)?.superset);
  },

  /**
   * "Superset with…" opens the picker for one exercise to join this card's
   * superset: the workout's own cards first, then the whole library.
   */
  openSupersetPicker() {
    const group = this.exMenu;
    this.closeExMenu();
    this.openPicker();
    this.supersetting = group;
  },

  /** The workout's other cards, not already in this one's superset, matching the search. */
  get supersetCandidates() {
    if (!this.supersetting) return [];
    const groups = this.groups;
    const term = this.pickerTerm.trim().toLowerCase();
    return groups.filter((g) => workout.supersetJoin(groups, this.supersetting.key, g.key)
      && (!term || g.name.toLowerCase().includes(term)));
  },

  /**
   * Join a card, or a library exercise, to the superset. A library exercise
   * already in the workout joins as its card; a new one is added first. Either
   * way it moves to just after the round.
   */
  async applySuperset(choice) {
    const group = this.supersetting;
    let key = choice.key ?? choice.id ?? choice.name;
    if (!this.groups.some((g) => g.key === key)) {
      await this.addExercises([choice]);
      key = choice.id ?? choice.name;
    }
    this.closePicker();
    await Alpine.store('data').refreshTraining();

    const join = workout.supersetJoin(this.groups, group.key, key);
    if (!join) return;
    for (const member of join.members) await workout.setSupersetOf(member, join.id);
    await workout.reindexSets(join.order.flatMap((g) => g.sets));
    await Alpine.store('data').refreshTraining();
    Alpine.store('ui').flash(`${group.name} + ${join.members.at(-1).name}`);
  },

  async leaveSupersetFromMenu() {
    const group = this.exMenu;
    this.closeExMenu();
    for (const member of workout.leaveSuperset(this.groups, group.key)) await workout.setSupersetOf(member, null);
    await Alpine.store('data').refreshTraining();
  },

  /** Menu equivalent of dragging: one place up or down the card list. */
  async nudgeExercise(direction) {
    const group = this.exMenu;
    const groups = this.groups;
    const at = groups.findIndex((g) => g.key === group.key);
    const to = at + direction;
    if (at === -1 || to < 0 || to >= groups.length) return;

    this.closeExMenu();
    await this.reorderTo(group.key, to);
  },

  get exMenuIndex() {
    if (!this.exMenu) return -1;
    return this.groups.findIndex((g) => g.key === this.exMenu.key);
  },

  /**
   * Move a card to a position. Both the menu and the drag handle end here, so
   * there is one definition of what reordering means.
   */
  async reorderTo(key, toIndex) {
    const ordered = workout.orderGroups(this.groups, key, toIndex);
    await workout.reindexSets(ordered.flatMap((g) => g.sets));
    await Alpine.store('data').refreshTraining();
  },

  previous(group) {
    const best = this.data.prior.get(group.exerciseId ?? group.name)?.best;
    if (!best) return null;
    return workout.setSummary(best, this.exerciseById(group.exerciseId), group.name);
  },

  /**
   * "No PR in 3 sessions · try 245 × 9" when the lift has stopped moving, else
   * null. The step is the smallest one that would be a record next time.
   */
  stallLine(group) {
    const stall = this.data.stalls.get(group.exerciseId ?? group.name);
    if (!stall || this.stallBreaker(group)) return null;
    const { weight, reps } = stall.next;
    return `No PR in ${stats.count(stall.since, 'session')} · try ${this.setText(weight, reps, stall.addedWeight)}`;
  },

  /**
   * "245 × 8", "12 reps", or "+5 lb × 8" for weight on top of body weight —
   * a pull-up's 5 is not a 5 lb pull-up.
   */
  setText(weight, reps, addedWeight = false) {
    const w = Number(weight) || 0;
    if (!w) return stats.count(Number(reps), 'rep');
    return addedWeight ? `+${w} lb × ${reps}` : `${w} × ${reps}`;
  },

  /**
   * The set in this session that ended the lift's stall, heaviest first, or
   * null. Read off the live rows, so the nudge gives way the moment the set is
   * ticked — and comes back if it is unticked.
   */
  stallBreaker(group) {
    const stall = this.data.stalls.get(group.exerciseId ?? group.name);
    if (!stall) return null;
    let best = null;
    for (const s of group.sets) {
      const set = this.currentSet(s);
      if (!stats.beatsFrontier(set, stall.frontier)) continue;
      if (!best || (Number(set.weight_lb) || 0) > (Number(best.weight_lb) || 0)) best = set;
    }
    return best;
  },

  /** What replaces the nudge once it is beaten. */
  brokenLine(group) {
    const set = this.stallBreaker(group);
    if (!set) return null;
    const stall = this.data.stalls.get(group.exerciseId ?? group.name);
    const what = this.setText(set.weight_lb, set.reps, stall?.addedWeight);
    return `Stall broken · ${what} · best in 6 months`;
  },

  oneRm(set) { return workout.estimate1RM(set.weight_lb, set.reps); },

  /** Best estimated 1RM before this session — the bar a set has to clear. */
  /** Precomputed once per refresh; this used to rescan the whole log per set row. */
  bestBefore(group) {
    return this.data.prior.get(group.exerciseId ?? group.name)?.bestRm ?? null;
  },

  isRecord(set, group) { return workout.isRecord(set, this.bestBefore(group)); },

  /**
   * What to load per side, after the bar, sled or Smith bar's own weight.
   * Null for anything that doesn't take plates — see workout.plateDefault, and
   * the exercise sheet where each person can change both.
   *
   * Works off the effective weight — typed value or the row's placeholder — so
   * the plates show BEFORE the set is checked, which is the only time anyone is
   * standing at the bar wondering what to put on it. Waiting for completion was
   * answering the question after it stopped being one.
   */
  loadout(group, set, i) {
    const setup = workout.plateSetup(this.data.exerciseNotes, this.email,
      this.exerciseById(group.exerciseId), group.name);
    if (!setup.loadsPlates) return null;
    const eff = workout.effectiveWeight(this.currentSet(set), this.placeholderFor(group, i));
    if (!eff) return null;
    const load = workout.plateMath(eff.lb, setup.startLb);
    return load ? { ...load, ghost: eff.ghost } : null;
  },

  plateColour(size) { return workout.PLATE_COLOURS[size] ?? 'var(--color-text-muted)'; },

  /**
   * Plates as one chip per size rather than one per plate: 45,45,45,45 reads
   * "45x4". Four separate chips did not fit beside the weight box on a phone —
   * they wrapped into a column and squeezed the input until 225 showed as "22".
   */
  plateGroups(group, set, i) {
    const load = this.loadout(group, set, i);
    return load ? workout.plateCounts(load.plates) : [];
  },

  /** The load in words. The row shows it as colour and number, which a screen
   *  reader cannot read out, and the "Per side" caption went with the stack. */
  loadLabel(group, set, i) {
    const load = this.loadout(group, set, i);
    if (!load) return null;
    return `Per side: ${load.plates.join(' + ')} lb${load.ghost ? ', if you keep the suggested weight' : ''}`;
  },

  /** Tentative until the weight is real — the chips dim like the placeholder. */
  loadoutGhost(group, set, i) { return this.loadout(group, set, i)?.ghost ?? false; },

  /** Bring the next set of a superset into view, as ticking would have started the rest clock. */
  goToSet(set) {
    if (!set) return;
    this.$nextTick(() => {
      document.querySelector(`[data-set="${set.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  },

  // ---- rest timer ----------------------------------------------------------

  startRest(seconds) {
    this.restEndsAt = Date.now() + seconds * 1000;
    this.restLeft = seconds;
    writeRest(this.session?.id, this.restEndsAt);
  },

  endRest(rang = false) {
    this.restEndsAt = null;
    this.restLeft = 0;
    writeRest(null, null);
    if (rang && navigator.vibrate) navigator.vibrate([120, 60, 120]);
  },

  addRest(seconds) {
    if (!this.restEndsAt) return this.startRest(Math.max(0, seconds));
    this.restEndsAt += seconds * 1000;
    this.restLeft = Math.ceil((this.restEndsAt - Date.now()) / 1000);
    writeRest(this.session?.id, this.restEndsAt);
  },

  get restClock() { return workout.formatClock(this.restLeft); },

  /**
   * Watch the timer bar, so a slim copy of the rest clock can pin to the top
   * once it has scrolled away: checking the rest shouldn't mean scrolling up.
   * Run again each time the workout is shown, as its bar is a new element.
   */
  watchTimer(el) {
    this.timerWatch?.disconnect();
    this.timerOff = false;
    this.timerWatch = new IntersectionObserver(([entry]) => { this.timerOff = !entry.isIntersecting; });
    this.timerWatch.observe(el);
  },

  /** The slim rest bar: only while resting, and only with the timer bar out of view. */
  get restPinned() { return Boolean(this.restEndsAt) && this.timerOff; },

  // ---- misc ----------------------------------------------------------------

  sessionDate(session) {
    return new Date(session.started_at).toLocaleDateString(undefined, {
      weekday: 'short', month: 'short', day: 'numeric',
    });
  },

  sessionSummary(session) {
    const sets = workout.setsOf(this.data.index, session.id);
    const groups = workout.groupByExercise(sets);
    return `${stats.count(groups.length, 'exercise')} · ${Math.round(workout.volume(sets)).toLocaleString()} lb`;
  },

  // ---- past sessions -------------------------------------------------------
  //
  // Whose history you are looking at. RLS already allows this both ways — the
  // policies on sessions and session_sets are can_read(), which honours
  // share_grants — so the other person's sessions are already in IndexedDB. All
  // that was missing was somewhere to look at them.

  past: null,        // a finished session being read back
  historyOwner: '',  // '' means you; set from the chips below

  /** You first, then anyone whose training you can see. */
  get trainingPeople() {
    const me = this.email;
    const label = (m) => m.display_name || (m.email ?? '').split('@')[0];

    return [
      { email: me, name: 'You' },
      ...Alpine.store('auth').members
        .filter((m) => m.email && m.email.toLowerCase() !== me.toLowerCase() && m.sharing !== false)
        .map((m) => ({ email: m.email, name: label(m) })),
    ];
  },

  get viewingOwner() { return this.historyOwner || this.email; },
  get viewingSelf() { return this.viewingOwner.toLowerCase() === this.email.toLowerCase(); },

  get history() {
    return workout.recentSessions(this.data.sessions, this.viewingOwner, 20);
  },

  openSession(session) { this.past = session; },
  closeSession() { this.past = null; },

  get pastIsMine() {
    return (this.past?.owner_email ?? '').toLowerCase() === this.email.toLowerCase();
  },

  get pastOwnerName() {
    const person = this.trainingPeople.find(
      (p) => p.email.toLowerCase() === (this.past?.owner_email ?? '').toLowerCase(),
    );
    return person?.name ?? this.past?.owner_email ?? '';
  },

  get pastGroups() {
    if (!this.past) return [];
    return workout.groupByExercise(workout.setsOf(this.data.index, this.past.id));
  },

  /** How long it ran. Sessions abandoned without finishing have no end. */
  sessionLength(session) {
    if (!session?.ended_at) return null;
    const minutes = Math.round(
      (new Date(session.ended_at) - new Date(session.started_at)) / 60_000,
    );
    return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  },

  /** "135 × 10, 135 × 8" for one exercise within a past session. */
  groupLine(group) {
    return group.sets
      .map((s) => `${s.weight_lb ?? '—'}×${s.reps ?? '—'}${s.is_warmup ? 'w' : ''}`)
      .join(', ');
  },

  async deleteRoutine(routine) {
    await workout.deleteRoutine(routine, this.data.routineExercises);
    await Alpine.store('data').refreshTraining();
    Alpine.store('ui').flash('Routine deleted');
  },

  // ---- exercise history ----------------------------------------------------

  detail: null,   // { exerciseId, name, exercise }
  detailMotion: null,   // { url, credit } of the looping clip, see motion.js
  noteSaving: null,   // the last save of your exercise_notes row, see queueNoteSave

  openExercise(exerciseId, name) {
    const detail = {
      exerciseId,
      name,
      exercise: this.exerciseById(exerciseId) ?? { name },
    };
    this.detail = detail;
    this.detailMotion = null;
    this.progressHover = null;
    // The figure shows at once; the clip replaces it when it arrives, but only
    // if the same exercise is still the one open. Compared by id because Alpine
    // hands `this.detail` back as a reactive proxy, never the object assigned.
    motion.motionUrl(detail.exercise.name || name).then((clip) => {
      if (this.detail?.exerciseId === exerciseId) this.detailMotion = clip;
    });
  },

  closeExercise() { this.detail = null; this.detailMotion = null; },

  /**
   * The note is yours alone — one row per person per exercise — and it carries
   * from workout to workout because it hangs off the exercise, not the session.
   * Saved as it is typed, like the starting weight, so a note swiped away is
   * kept; the change event, when you do tap out, is the one that says so.
   */
  async saveExerciseNote(text, { typing = false } = {}) {
    const saved = await this.queueNoteSave((exercise, existing) =>
      workout.setExerciseNotes(exercise, text, this.email, existing));
    if (!typing) Alpine.store('ui').flash(saved.notes ? 'Noted' : 'Note cleared');
  },

  /**
   * One save of your exercise_notes row at a time, each after the last has been
   * read back. The note and the plate setup are both on that row and both save
   * on every keystroke, and the first save for an exercise creates the row:
   * saves that overlapped would each see no row yet and create one. The
   * exercise is taken now, because the sheet may be swiped shut before this
   * save's turn comes.
   */
  queueNoteSave(write) {
    const exercise = this.detail.exercise;
    const save = async () => {
      const saved = await write(exercise, this.data.exerciseNotes);
      await Alpine.store('data').refreshTraining();
      return saved;
    };
    this.noteSaving = (this.noteSaving ?? Promise.resolve()).then(save, save);
    return this.noteSaving;
  },

  /** Your plate setup for the open exercise, and the line under its switch. */
  get detailPlates() {
    const setup = workout.plateSetup(this.data.exerciseNotes, this.email,
      this.detail?.exercise, this.detail?.name ?? '');
    const { what, loadsPlates, startLb } = setup.fallback;
    const usual = !loadsPlates ? 'Off by default'
      : what === 'machine' ? 'Default: the plates only'
      : `Default: ${startLb} lb ${what}`;
    return { ...setup, usual };
  },

  setDetailPlates(changes) {
    return this.queueNoteSave((exercise, existing) =>
      workout.setPlateSetup(exercise, changes, this.email, existing));
  },

  /**
   * Saved as it is typed, not on change: swiping the sheet away never takes
   * focus off the box, so a change event never came and the number was lost.
   * While typing, a number that isn't one yet is skipped without a word; the
   * change event, when it does come, says what was wrong.
   */
  async setDetailStart(value, { typing = false } = {}) {
    const lb = workout.cleanStartWeight(value);
    if (lb === undefined) {
      if (!typing) Alpine.store('ui').flash('Starting weight is 0 to 500 lb');
      return;
    }
    await this.setDetailPlates({ start_weight_lb: lb });
  },

  resetDetailPlates() {
    return this.setDetailPlates({ loads_plates: null, start_weight_lb: null });
  },

  /** The open sheet's note, for its textarea. */
  get detailNote() {
    return workout.exerciseNoteFor(this.data.exerciseNotes, this.email, this.detail?.exercise?.id);
  },

  /** The note for a workout card's exercise, shown where you need the cue. */
  exerciseNote(group) {
    return workout.exerciseNoteFor(this.data.exerciseNotes, this.email, group.exerciseId);
  },

  get detailHistory() {
    if (!this.detail) return [];
    return workout.historyOf(this.data.index, this.detail.exerciseId, this.detail.name);
  },

  get detailBests() { return workout.personalBests(this.detailHistory); },

  get detailIsCardio() {
    return workout.isCardio(this.detail?.exercise, this.detail?.name ?? '');
  },

  // ---- progress: weight, reps and volume on one indexed chart --------------

  progressHover: null,   // index into detailProgress.points

  get detailProgress() {
    if (!this.detail || this.detailIsCardio) return null;
    return stats.progressPlot(this.detailHistory);
  },

  /** Snap to the nearest session by x, as the weight chart does. */
  trackProgress(event) {
    if (!tracksPointer(event)) return;
    const plot = this.detailProgress;
    if (!plot) return;
    const box = event.currentTarget.getBoundingClientRect();
    const at = ((event.clientX - box.left) / box.width) * plot.width;
    let nearest = 0;
    plot.points.forEach((p, i) => {
      if (Math.abs(p.x - at) < Math.abs(plot.points[nearest].x - at)) nearest = i;
    });
    this.progressHover = nearest;
  },

  /** The tapped session, else the latest; with each line's y at that point. */
  get progressFocus() {
    const plot = this.detailProgress;
    if (!plot) return null;
    const i = this.progressHover != null && this.progressHover < plot.points.length
      ? this.progressHover : plot.points.length - 1;
    const point = plot.points[i];
    return {
      ...point,
      marks: plot.series.map((s) => ({ key: s.key, y: s.ys[i] })),
    };
  },

  /**
   * Everything inside the chart's <svg>, as markup. Built here rather than with
   * x-for because a <template> inside <svg> never renders (markup.test.mjs).
   * Numbers only go in — every value is coerced — so this is not an injection
   * surface.
   */
  get progressMarks() {
    const plot = this.detailProgress;
    const focus = this.progressFocus;
    if (!plot || !focus) return '';
    const n = (v) => Number(v);
    return [
      `<line x1="0" x2="${n(plot.width)}" y1="${n(plot.zeroY)}" y2="${n(plot.zeroY)}" class="progress-zero"/>`,
      ...plot.series.map((s) => `<path d="${s.line.replace(/[^MLe\d.\s-]/g, '')}" class="progress-line is-${s.key}"/>`),
      `<line x1="${n(focus.x)}" x2="${n(focus.x)}" y1="0" y2="${n(plot.height)}" class="plot-crosshair"/>`,
      ...focus.marks.map((m) => `<circle cx="${n(focus.x)}" cy="${n(m.y)}" r="1.6" class="progress-dot is-${m.key}"/>`),
    ].join('');
  },

  /** An axis label: "Feb 2025" across a long span, "Feb 21" across a short one. */
  progressTick(iso) {
    const unit = this.detailProgress?.tickUnit;
    return new Date(iso).toLocaleDateString(undefined, unit === 'month'
      ? { month: 'short', year: 'numeric' }
      : { month: 'short', day: 'numeric' });
  },

  progressDate(iso) {
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  },

  signedPct(n) { return `${n > 0 ? '+' : n < 0 ? '−' : '±'}${Math.abs(Math.round(n))}%`; },

  /**
   * The headline record. A run's is the furthest one; a lift's is the heaviest
   * set. There is no third case — an exercise is one or the other.
   */
  get detailBestLine() {
    const { heaviest, furthest } = this.detailBests;

    if (this.detailIsCardio) {
      return furthest ? workout.distanceLabel(furthest.distance_m) : null;
    }
    return heaviest ? `${heaviest.weight_lb ?? '—'} lb × ${heaviest.reps ?? '—'}` : null;
  },

  /** An estimated one-rep max means nothing for a run. */
  get detailShowsOneRm() { return !this.detailIsCardio && Boolean(this.detailBests.bestRm); },

  detailDate(entry) {
    return new Date(entry.date).toLocaleDateString(undefined, {
      year: 'numeric', month: 'short', day: 'numeric',
    });
  },

  /** "125 × 10, 125 × 8, 125 × 7" — the whole session at a glance. */
  setLine(entry) {
    if (this.detailIsCardio) {
      return entry.sets.map((s) => workout.cardioLine(s)).filter(Boolean).join(', ');
    }
    return entry.sets
      .map((s) => `${s.weight_lb ?? '—'}×${s.reps ?? '—'}${s.is_warmup ? 'w' : ''}`)
      .join(', ');
  },

  /**
   * What a session came to. Load moved for a lift; distance covered for a run,
   * which is the same question asked of an exercise that moves you rather than a
   * weight — and stops the column reading "0 lb" against every run.
   */
  detailTotal(entry) {
    if (this.detailIsCardio) {
      const metres = entry.sets.reduce((sum, s) => sum + (Number(s.distance_m) || 0), 0);
      return workout.distanceLabel(metres) ?? '—';
    }
    return `${Math.round(entry.volume).toLocaleString()} lb`;
  },

  // ---- routine builder -----------------------------------------------------

  // { routine, name, mode: 'view' | 'edit' } — null when closed. Opening a
  // routine shows what's in it; starting it is a deliberate second action, so a
  // curious tap can't accidentally begin a workout.
  builder: null,

  newRoutine() { this.builder = { routine: null, name: '', category: '', mode: 'edit' }; },

  openRoutine(routine) {
    this.builder = { routine, name: routine.name, category: routine.category ?? '', mode: 'view' };
  },

  toEdit() { this.builder.mode = 'edit'; },

  closeBuilder() { this.builder = null; },

  async startFromBuilder() {
    const routine = this.builder.routine;
    this.closeBuilder();
    await this.startFromRoutine(routine);
  },

  async deleteFromBuilder() {
    const routine = this.builder.routine;
    this.closeBuilder();
    await this.deleteRoutine(routine);
  },

  routineCount(routine) {
    return workout.routineExercises(this.data.routineExercises, routine.id).length;
  },

  /** Everything a routine card shows, all derived from history. */
  routineCard(routine) {
    const stats = workout.routineStats(routine, this.data.index);
    return {
      ...workout.coverage(routine, this.data.routineExercises, this.data.exercises),
      ...stats,
      exercises: this.routineCount(routine),
      lastLabel: workout.relativeDay(stats.last),
      volumeLabel: stats.avgVolume
        ? `${(stats.avgVolume / 1000).toFixed(1)}k lb`
        : null,
    };
  },

  /** What you last did, rather than a target — history is the better guide. */
  lastLine(row) {
    const p = workout.lastPerformance(
      this.data.sessionSets, this.data.sessions, this.email,
      row.item.exercise_id, row.name, null,
    );
    if (!p?.best) return 'Not done yet';
    return `Last: ${workout.setSummary(p.best, this.exerciseById(row.item.exercise_id), row.name)}`;
  },

  /** A routine row's range, for the two boxes in the editor. */
  rangeOf(item) { return workout.repRange(item.target_reps); },

  /**
   * Saved once both ends are filled in, or both cleared. The two boxes are read
   * together, so typing the low end first doesn't save half a range.
   */
  async setRange(item, low, high) {
    const text = workout.rangeText(low, high);
    if (text === undefined || text === (item.target_reps ?? null)) return;
    await workout.updateRoutineExercise(item, { target_reps: text });
    await Alpine.store('data').refreshTraining();
  },

  /** Either box changed: both are read, as they make one range. */
  setRangeFrom(item, box) {
    const [low, high] = [...box.closest('.range-edit').querySelectorAll('input')].map((i) => i.value);
    return this.setRange(item, low, high);
  },

  /** "8–12 reps · Last: 200 lb × 11" on a routine's exercise. */
  routineRowLine(row) {
    return [workout.rangeLabel(this.rangeOf(row.item)), this.lastLine(row)].filter(Boolean).join(' · ');
  },

  get builderExercises() {
    if (!this.builder?.routine) return [];
    return workout.markSupersets(workout.routineExercises(this.data.routineExercises, this.builder.routine.id)
      .map((item) => ({
        key: item.id,
        supersetId: item.superset_id ?? null,
        item,
        exercise: this.data.exercises.find((e) => e.id === item.exercise_id) ?? null,
        name: this.data.exercises.find((e) => e.id === item.exercise_id)?.name
          ?? item.notes ?? 'Exercise',
      })));
  },

  /** Link a routine row with the one below it, or (when they already are) unlink it. */
  async toggleRoutineSuperset(row) {
    const rows = this.builderExercises;
    const i = rows.findIndex((r) => r.key === row.key);
    const linked = rows[i + 1] && row.supersetId && rows[i + 1].supersetId === row.supersetId;
    if (linked) {
      for (const { item, id } of workout.splitSupersetAfter(rows, row.key)) {
        await workout.updateRoutineExercise(item.item, { superset_id: id });
      }
    } else {
      const link = workout.supersetWithNext(rows, row.key);
      if (!link) return;
      for (const r of link.members) {
        if (r.supersetId !== link.id) await workout.updateRoutineExercise(r.item, { superset_id: link.id });
      }
    }
    await Alpine.store('data').refreshTraining();
  },

  /** Whether a routine row is joined to the one below it. */
  linkedToNext(row) {
    const rows = this.builderExercises;
    const next = rows[rows.findIndex((r) => r.key === row.key) + 1];
    return Boolean(next && row.supersetId && next.supersetId === row.supersetId);
  },

  async saveRoutineName() {
    const name = this.builder.name.trim();
    if (!name) return;

    const routine = await workout.upsertRoutine(
      { id: this.builder.routine?.id, name, category: this.builder.category },
      this.email, this.data.routines,
    );
    this.builder.routine = routine;
    await Alpine.store('data').refreshTraining();
  },

  /** Picker doubles as "add to routine" while the builder is open. */
  async addToRoutine(exercises) {
    if (!this.builder.routine) await this.saveRoutineName();

    const start = this.builderExercises.length;
    for (const [i, exercise] of exercises.entries()) {
      await workout.addRoutineExercise({
        routineId: this.builder.routine.id,
        exercise,
        position: start + i,
        ownerEmail: this.email,
      });
    }
    this.closePicker();
    await Alpine.store('data').refreshTraining();
  },

  async reorderRoutineItemTo(id, toIndex) {
    const items = this.builderExercises.map((row) => row.item);
    await workout.reindexRoutineExercises(workout.orderRoutineExercises(items, id, toIndex));
    await Alpine.store('data').refreshTraining();
  },

  async dropRoutineItem(item) {
    await workout.removeRoutineExercise(item.id);
    await Alpine.store('data').refreshTraining();
  },

  // ---- Hevy import ---------------------------------------------------------

  hevy: null,

  async importFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    this.hevy = { phase: 'reading' };
    try {
      const text = await file.text();
      await importHevy(text, {
        ownerEmail: this.email,
        existingExercises: this.data.exercises,
      }, (p) => { this.hevy = p; });

      await Alpine.store('data').refreshTraining();
      Alpine.store('ui').flash(
        `Imported ${stats.count(this.hevy.sessions, 'workout')} · ${stats.count(this.hevy.routines, 'routine')}`);
    } catch (e) {
      this.hevy = { phase: 'error', message: e.message };
    } finally {
      event.target.value = '';   // let the same file be picked again after a fix
    }
  },

  get hevyLabel() {
    if (!this.hevy) return '';
    switch (this.hevy.phase) {
      case 'reading':   return 'Reading file…';
      case 'parsing':   return 'Parsing…';
      case 'exercises': return `Exercises: ${this.hevy.created} new of ${this.hevy.total}`;
      case 'sessions':  return `Workouts ${this.hevy.done}/${this.hevy.total} · ${stats.count(this.hevy.sets, 'set')}`;
      case 'done':      return `Done · ${stats.count(this.hevy.sessions, 'workout')}, ${stats.count(this.hevy.sets, 'set')}, ${stats.count(this.hevy.routines, 'routine')}`;
      default:          return '';
    }
  },

  // ---- muscle map ----------------------------------------------------------
  // A still from the exercise's clip, over a drawn figure with the worked muscle
  // lit for the exercises without one.

  exerciseById(id) { return this.data.exercises.find((e) => e.id === id) ?? null; },

  muscleMap(exerciseId, name) {
    Alpine.store('data').thumbsVersion;   // read so the lists redraw when the stills land
    const exercise = this.exerciseById(exerciseId);
    return exerciseArt(exercise, name, motion.thumbUrl(exercise?.name || name));
  },

  /** Front and back together, for the detail sheet until its clip arrives. */
  muscleMapPair(exerciseId, name) {
    return figureFor(this.exerciseById(exerciseId), name, { both: true });
  },

  /** Written form cues. The figure says which muscle; these say how. */
  get detailInstructions() {
    const raw = this.detail?.exercise?.instructions;
    if (Array.isArray(raw)) return raw.filter(Boolean);
    if (typeof raw === 'string' && raw.trim()) return [raw];
    return [];
  },

}));

// ---- stats -----------------------------------------------------------------

/**
 * Whether a pointer event should move a plot's readout.
 *
 * A mouse hovers, so it tracks on every move. A finger does not hover at all —
 * it tracks while it is down, and a tap is the whole gesture. Without the
 * `buttons` half, dragging the page up past a chart drags the readout along
 * with it; without the `pointerdown` half, a tap that never moves reports
 * nothing, which is most taps.
 */
const tracksPointer = (event) =>
  event.pointerType === 'mouse' || event.type === 'pointerdown' || event.buttons > 0;

/**
 * The Plan tab: meal prep. Search your recipes, add the ones you're cooking with
 * how many portions of each, and make one shopping list from them. The list
 * picks a Walmart product for each line and works out how many to buy; tick
 * what you have and the rest goes to the cart. Shared by the household — see
 * grocery.js. The recipes stay a draft here until "Make the list" saves them.
 */

/** Weights already asked of Gemini this session, so a failed or empty answer isn't asked again in a loop. */
const askedMeasures = new Set();

/**
 * One food of a meal on its own label, at the amount it has in the meal. Opened
 * from Today's edit sheet and the log screen's meal sheet, so it's a store
 * rather than either page's.
 */
Alpine.store('ingredient', {
  item: null,
  open(item) { this.item = item; },
  close() { this.item = null; },
  get label() { return food.nutritionLabel(this.item ?? {}); },
  get amount() { return this.item ? food.amountLabel(this.item.quantity, this.item.unit) : ''; },
});

/**
 * The household's pots: each with its empty weight and a photo, so the two of
 * you can tell them apart. Opened from Plan (under Weigh a cooked batch) and
 * from Profile, so it's a store rather than either page's.
 */
Alpine.store('pots', {
  open: false,
  form: null,      // {id, name, grams, photo_path, error, busy}
  urls: {},        // photo_path → an object URL, once loaded

  get list() { return batch.containersOf(snapshot().containers); },

  show() { this.open = true; this.form = null; },
  close() { this.open = false; this.form = null; },

  add() { this.form = { id: null, name: '', grams: '', photo_path: null, error: '', busy: false }; },

  edit(c) { this.form = { id: c.id, name: c.name, grams: c.grams, photo_path: c.photo_path ?? null, error: '', busy: false }; },

  async save() {
    const f = this.form;
    try {
      const row = await batch.saveContainer(f, Alpine.store('auth').email);
      await Alpine.store('data').refreshCore();
      if (f.id) this.form = null;
      else Object.assign(f, { id: row.id, error: '' });   // a new pot stays open, for its photo
    } catch (e) {
      f.error = e.message ?? String(e);
    }
  },

  async remove() {
    await batch.removeContainer(this.form.id);
    await Alpine.store('data').refreshCore();
    this.form = null;
  },

  /** A photo for the pot being changed: taken or picked, then saved at once. */
  async takePhoto(event) {
    const f = this.form;
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !f?.id) return;
    const pot = snapshot().containers.find((c) => c.id === f.id);
    f.busy = true;
    f.error = '';
    try {
      const row = await batch.savePotPhoto(pot, file, Alpine.store('auth').email);
      await Alpine.store('data').refreshCore();
      f.photo_path = row.photo_path;
    } catch (e) {
      f.error = e.message ?? String(e);
    }
    f.busy = false;
  },

  async dropPhoto() {
    const f = this.form;
    const pot = snapshot().containers.find((c) => c.id === f.id);
    await batch.removePotPhoto(pot, Alpine.store('auth').email);
    await Alpine.store('data').refreshCore();
    f.photo_path = null;
  },

  /** Loads a photo once; the markup asks for it as it draws each pot. */
  async load(path) {
    if (!path || path in this.urls) return;
    this.urls[path] = '';
    try {
      this.urls[path] = URL.createObjectURL(await batch.potPhotoBlob(path));
    } catch {
      delete this.urls[path];   // offline and never seen here: try again next time
    }
  },
});

Alpine.data('planPage', () => ({
  get email() { return Alpine.store('ui').viewEmail; },   // the other person's while switched to them

  term: '',             // the recipe search
  picks: [],            // [{recipe_id, portions}] — unsaved
  planning: false,      // choosing recipes for a new shopping list
  shopping: false,      // the shopping list open, over the batches
  busy: '',             // '' | 'saving'
  learning: false,      // asking what some ingredients weigh
  error: '',
  recipeList: [],       // every recipe, yours first
  choosing: null,       // the product sheet: {item, term, itemId, link, name, qty}
  choosingError: '',
  weighing: null,       // the batch sheet: {recipeId, term, servings, times, containerId, full, portions, error, saving}
  potForm: null,        // a container being added or changed: {id, name, grams, error}
  reviewing: null,      // a Samsung meal being gone through: {combo, rows: [{item, food, quantity, skip}]}
  priceList: [],        // the household's prices, from the recipes app's list
  homeView: null,       // over the Plan screen: 'batches' (every past batch) or 'samsung'
  leftForm: null,       // saying how many of a batch are left: {run, food, name, portions}

  init() {
    this.loadRecipes();
    this.learn();
    prices.loadPrices((list) => { this.priceList = list; });
  },

  /** The recipes kept on the phone at once, then the network's when they come. */
  async loadRecipes() {
    const book = Alpine.store('recipes');
    const ours = (list) => recipes.mineFirst(recipes.ours(list, Alpine.store('auth').members), this.email);
    this.recipeList = ours(await book.loadSaved());
    this.recipeList = ours(await book.load());
  },

  get plan() { return grocery.currentPlan(snapshot().mealPlans); },

  /**
   * Which screen. Plan opens on the batches (home); the shopping list and
   * choosing recipes for a new one are each a tap away. It used to open on the
   * list every time, which is the least used of the three.
   */
  get mode() {
    if (this.reviewing) return 'review';
    if (this.planning) return 'prep';
    if (this.shopping && this.plan) return 'list';
    return this.homeView ?? 'home';
  },

  // ---- the week: list, shop, cook, weigh ---------------------------------------------

  count(n, singular, plural) { return stats.count(n, singular, plural); },

  get week() {
    const data = snapshot();
    return week.weekOf({ plan: this.plan, items: data.shoppingItems, runs: data.cookRuns, cooking: this.cooking,
      log: data.log, foods: data.foods });
  },

  /** The four steps across the top, each done, now or to come. */
  get weekSteps() {
    const order = ['list', 'shop', 'cook', 'weigh'];
    const labels = { list: 'List', shop: 'Shop', cook: 'Cook', weigh: 'Weigh' };
    const stage = this.week.stage;
    const at = stage === 'done' ? order.length : order.indexOf(stage);
    return order.map((key, i) => ({
      key, label: i < at ? `${labels[key]} ✓` : labels[key], state: i < at ? 'done' : i === at ? 'now' : 'todo',
    }));
  },

  /** "3 recipes · 18 portions", "1 of 3 made", or nothing with no list. */
  get weekSummary() {
    const w = this.week;
    if (!w.recipes.length) return '';
    if (w.made) return `${w.made} of ${w.recipes.length} made`;
    const portions = w.recipes.reduce((n, r) => n + (Number(r.portions) || 0), 0);
    return `${stats.count(w.recipes.length, 'recipe')} · ${stats.count(portions, 'portion')}`;
  },

  /** The big button: what to do next, or null while a cook under way has its own. */
  get weekAction() {
    const w = this.week;
    if (w.stage === 'list') return { label: 'Make a shopping list', detail: '' };
    if (w.stage === 'done') return { label: 'Make the next list', detail: '' };
    if (w.stage === 'shop') return { label: 'Shop', detail: `${w.bought} of ${w.total} bought` };
    if (this.cooking.length) return null;
    const next = w.recipes.find((r) => r.status === 'ready');
    return next ? { label: 'Start cooking', detail: next.title } : null;
  },

  async doWeekAction() {
    const w = this.week;
    if (w.stage === 'list' || w.stage === 'done') return this.planNext();
    if (w.stage === 'shop') return this.openShopping();
    const next = w.recipes.find((r) => r.status === 'ready');
    if (next) return this.startRecipe(next);
  },

  /** Bought, as a share of the list, for the bar under Shop. */
  get boughtShare() { const w = this.week; return w.total ? Math.round((w.bought / w.total) * 100) : 0; },

  /** On the chip at a recipe's right. */
  weekChip(r) {
    if (r.status === 'made') return 'Made';
    if (r.status === 'cooking') return 'Cooking';
    if (r.status === 'buy') return `${r.toBuy} to buy`;
    return this.week.stage === 'shop' ? 'All bought' : 'Start ›';
  },

  /** "6 portions · ~$1.74 each", from the batch once it's made, else the recipe at the plan's portions. */
  weekLine(r) {
    if (r.status === 'made' && !r.run) return `${stats.count(r.portions, 'portion')} · not weighed`;
    if (r.status === 'made') {
      const b = this.pastBatches.find((x) => x.run.id === r.run.id);
      const each = b ? this.costEach(b) : '';
      const kcal = b?.food.calories != null ? `${Math.round(b.food.calories)} kcal` : '';
      const portions = Number(r.run.weigh?.portions) || r.portions;
      return [stats.count(portions, 'portion'), each && `${each} each`, kcal].filter(Boolean).join(' · ');
    }
    const recipe = this.recipesById.get(Number(r.recipe_id));
    let each = '';
    if (recipe && r.status !== 'cooking') {
      const makes = grocery.recipeYield(recipe);
      const times = makes ? r.portions / makes : 1;
      const data = snapshot();
      const cost = prices.batchCost(recipe, cook.linesOf(recipe, times, null, data.ingredientProducts), [], this.priceList,
        data.ingredientMeasures);
      if (cost.total != null && r.portions > 0) each = `${cost.estimate ? '~' : ''}${prices.money(cost.total / r.portions)} each`;
    }
    return [stats.count(r.portions, 'portion'), each].filter(Boolean).join(' · ');
  },

  async boughtAll() {
    await week.boughtAll(this.items);
    await Alpine.store('data').refreshCore();
  },

  /** Made it without weighing: the recipe counts as made, with no batch. */
  async markMade(r) {
    await week.markMade(this.plan, r.recipe_id);
    await Alpine.store('data').refreshCore();
  },

  /** A recipe on the week, tapped: its batch, its cook, the list, or a new cook of it. */
  weekTap(r) {
    if (r.status === 'made' && r.run) {
      const b = this.pastBatches.find((x) => x.run.id === r.run.id);
      return b ? this.openBatch(b) : undefined;
    }
    if (r.status === 'cooking') {
      const recipe = this.recipesById.get(Number(r.recipe_id));
      return recipe ? this.continueCooking({ recipe }) : undefined;
    }
    if (r.status === 'buy') return this.openShopping();
    return this.startRecipe(r);
  },

  startRecipe(r) {
    const recipe = this.recipesById.get(Number(r.recipe_id));
    if (!recipe) return undefined;
    this.openWeigh();
    return this.pickWeighRecipe(recipe);
  },

  /** A cook under way, every line in: weigh it; else carry on. */
  cookingAction(c) { return c.total > 0 && c.done === c.total ? 'Weigh it' : 'Carry on'; },

  /** "9 of 14 in · ×1.5 · ~$11.52 so far" */
  cookingDetail(c) {
    const data = snapshot();
    const lines = cook.linesOf(c.recipe, Number(c.run.times) || 1, c.run, data.ingredientProducts);
    const cost = prices.batchCost(c.recipe, lines, c.run.extras, this.priceList, data.ingredientMeasures);
    const times = Number(c.run.times) || 1;
    return [
      c.total ? `${c.done} of ${c.total} in` : '',
      times !== 1 ? `×${times}` : '',
      cost.total != null ? `${cost.estimate ? '~' : ''}${prices.money(cost.total)} so far` : '',
    ].filter(Boolean).join(' · ');
  },

  // ---- in the fridge -----------------------------------------------------------------

  get fridge() {
    const data = snapshot();
    return week.inFridge(data.cookRuns, data.foods, data.log)
      .map((b) => ({ ...b, recipe: this.recipesById.get(Number(b.run.recipe_id)) ?? null }));
  },

  get fridgeCount() { return Math.round(this.fridge.reduce((n, b) => n + b.left, 0) * 10) / 10; },

  /** A batch's cost a portion, "~$2.09", or '' when nothing in it is priced. */
  costEach(b) {
    const data = snapshot();
    const lines = cook.linesOf(b.recipe, Number(b.run.times) || 1, b.run, data.ingredientProducts);
    const cost = prices.batchCost(b.recipe, lines, b.run.extras, this.priceList, data.ingredientMeasures);
    const portions = Number(b.run.weigh?.portions);
    if (cost.total == null || !(portions > 0)) return '';
    return `${cost.estimate ? '~' : ''}${prices.money(cost.total / portions)}`;
  },

  /** "Today", "Dec 6": when it was made. */
  madeOn(b) {
    const d = new Date(b.run.started_at);
    const today = new Date();
    return d.toDateString() === today.toDateString() ? 'Today'
      : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  },

  /** "11 of 18 left · 334 g a portion", or "2 of 9 left · eat these first" when it's running low. */
  fridgeLine(b) {
    const left = `${b.left} of ${b.made} left`;
    if (b.low) return `${left} · eat these first`;
    return b.food.serving_size ? `${left} · ${b.food.serving_size} g a portion` : left;
  },

  fridgeShare(b) { return `${Math.round((b.left / b.made) * 100)}%`; },

  openLeft(b) {
    this.leftForm = { run: b.run, food: b.food, name: b.food.name, portions: Math.round(b.left) };
  },

  stepLeft(by) {
    const f = this.leftForm;
    f.portions = Math.max(0, Math.min(99, (Number(f.portions) || 0) + by));
  },

  async saveLeft(portions = this.leftForm.portions) {
    const f = this.leftForm;
    await week.setLeft(f.run, portions, this.email);
    await Alpine.store('data').refreshCore();
    this.leftForm = null;
  },

  /** From the left sheet: the batch itself, to change what went in or its portions. */
  leftToBatch() {
    const b = this.pastBatches.find((x) => x.run.id === this.leftForm.run.id)
      ?? { run: this.leftForm.run, food: this.leftForm.food, recipe: this.recipesById.get(Number(this.leftForm.run.recipe_id)) ?? null };
    this.leftForm = null;
    return this.openBatch(b);
  },

  openShopping() { this.shopping = true; },
  closeShopping() { this.shopping = false; },

  // ---- meals from Samsung, to go through ---------------------------------------

  get samsungMeals() { return food.pendingCombos(snapshot().combos, this.email); },

  /** "8 foods · 481 kcal · 38 g protein": what the meal came to in Samsung. */
  samsungLine(combo) {
    const t = food.mealEntry(combo, new Map(), 1);
    return [
      Alpine.store('ui').count(combo.items?.length ?? 0, 'food'),
      t.calories != null ? `${Math.round(t.calories)} kcal` : '',
      t.protein_g != null ? `${Math.round(t.protein_g)} g protein` : '',
    ].filter(Boolean).join(' · ');
  },

  openReview(combo) {
    this.reviewing = { combo, rows: (combo.items ?? []).map((item) => ({ item, food: null, quantity: '', skip: false })) };
  },
  closeReview() { this.reviewing = null; },

  /** What an item came to in Samsung: its per-unit calories times the amount. */
  itemKcal(item) {
    return item.calories == null ? null : Math.round(Number(item.calories) * Number(item.quantity));
  },
  itemText(item) {
    const kcal = this.itemKcal(item);
    return [food.amountLabel(item.quantity, item.unit), kcal != null ? `${kcal} kcal` : ''].filter(Boolean).join(' · ');
  },

  /** The food logger, opened to pick the Plates food this item becomes. */
  async chooseFor(row) {
    const picked = await Alpine.store('ui').chooseFood(`Which food is ${row.item.name}?`);
    if (!picked || !this.reviewing) return;
    row.food = picked;
    row.quantity = food.startingQuantity(picked, this.itemKcal(row.item));
    row.skip = false;
  },
  leaveOut(row) { row.skip = !row.skip; if (row.skip) row.food = null; },
  rowKcal(row) { return row.food ? food.fromQuantity(row.food, row.quantity, 'kcal') : null; },
  foodName(f) { return f.brand ? `${f.name} · ${f.brand}` : f.name; },

  /** Every item either has its Plates food or is left out, and something is left. */
  get reviewReady() {
    const rows = this.reviewing?.rows ?? [];
    return rows.every((r) => r.skip || (r.food && Number(r.quantity) > 0)) && rows.some((r) => r.food);
  },

  /** "Samsung 481 kcal · now 470 kcal" */
  get reviewTotals() {
    const rows = this.reviewing?.rows ?? [];
    const was = rows.reduce((n, r) => n + (this.itemKcal(r.item) ?? 0), 0);
    const now = rows.reduce((n, r) => n + (r.skip ? 0 : this.rowKcal(r) ?? 0), 0);
    return `Samsung ${was} kcal · now ${Math.round(now)} kcal`;
  },

  keepReviewed: once(async function () {
    if (!this.reviewReady) return;
    const { combo, rows } = this.reviewing;
    await food.keepCombo(combo, rows.filter((r) => r.food).map((r) => ({ food: r.food, quantity: Number(r.quantity) })), this.email);
    this.reviewing = null;
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash(`Kept ${combo.name}`);
  }),

  removeReviewed: once(async function () {
    const { combo } = this.reviewing;
    await food.deleteCombo(combo.id);
    this.reviewing = null;
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash(`Removed ${combo.name}`);
  }),

  // ---- the batches: cooking now, and the ones already made ----------------------

  /** Unfinished cooks whose recipe is known, with how far along each is. */
  get cooking() {
    const data = snapshot();
    return cook.cookingNow(data.cookRuns).flatMap((run) => {
      const recipe = this.recipesById.get(Number(run.recipe_id));
      if (!recipe) return [];
      const lines = cook.linesOf(recipe, run.times, run, data.ingredientProducts);
      return [{ run, recipe, done: lines.filter((l) => l.done).length, total: lines.length }];
    });
  },

  get pastBatches() {
    const data = snapshot();
    return cook.pastBatches(data.cookRuns, data.foods, 50)
      .map((b) => ({ ...b, recipe: this.recipesById.get(Number(b.run.recipe_id)) ?? null }));
  },

  /** "Dec 3 · 8 portions · 412 g · 520 kcal each" */
  batchLine(b) {
    const date = new Date(b.run.started_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const portions = b.run.weigh?.portions;
    return [
      date,
      portions ? Alpine.store('ui').count(portions, 'portion') : '',
      b.food.serving_size ? `${b.food.serving_size} g` : '',
      b.food.calories != null ? `${Math.round(b.food.calories)} kcal each` : '',
    ].filter(Boolean).join(' · ');
  },

  /** "~$29.10 · $1.62 a portion" for a batch already made, '' when nothing in it is priced. */
  batchCostLine(b) {
    const data = snapshot();
    const lines = cook.linesOf(b.recipe, Number(b.run.times) || 1, b.run, data.ingredientProducts);
    const cost = prices.batchCost(b.recipe, lines, b.run.extras, this.priceList, data.ingredientMeasures);
    return prices.costLine(cost, b.run.weigh?.portions);
  },

  continueCooking(c) {
    this.openWeigh();
    return this.pickWeighRecipe(c.recipe);
  },

  /**
   * A batch already made, open again as it was weighed, to correct anything:
   * what went in, the pot, the weight, the portions. Saving puts the changes
   * on the same batch.
   */
  openBatch(b) {
    if (!b.recipe) return;
    this.openWeigh();
    const w = this.weighing;
    const weigh = b.run.weigh ?? {};
    w.recipeId = b.recipe.id;
    w.runId = b.run.id;
    w.foodId = b.food.id;
    w.times = Number(b.run.times) || 1;
    w.servings = weigh.servings ?? grocery.recipeYield(b.recipe);
    w.portions = weigh.portions ?? (w.servings ? Math.round(w.servings * w.times) : null);
    w.containerId = weigh.container_id ?? null;
    w.loads = [...(weigh.loads ?? [])];
    w.full = weigh.full ?? '';
    return this.fillCook();
  },

  // ---- choosing recipes --------------------------------------------------------

  get recipesById() { return new Map(this.recipeList.map((r) => [r.id, r])); },

  /** The search's matches, yours first, the ones already added left out. */
  get searchRows() {
    const added = new Set(this.picks.map((p) => p.recipe_id));
    return recipes.searchRecipes(this.recipeList, this.term).filter((r) => !added.has(r.id));
  },

  get batches() {
    return this.picks.map((p) => grocery.batchFor(this.recipesById.get(p.recipe_id) ?? { id: p.recipe_id }, p.portions));
  },

  /** Added at what the recipe makes, or four when it doesn't say. */
  add(recipe) {
    this.picks = [...this.picks, { recipe_id: recipe.id, portions: grocery.recipeYield(recipe) ?? 4 }];
    this.term = '';
  },

  step(index, by) {
    this.picks = this.picks.map((p, i) => (i === index ? { ...p, portions: Math.max(1, Math.min(99, p.portions + by)) } : p));
  },

  removePick(index) { this.picks = this.picks.filter((_, i) => i !== index); },

  scaleLine(batch) { return grocery.scaleLine(batch); },

  /** Read the recipes' ingredients, add them up, save the plan and its list. */
  async makeList() {
    const batches = this.batches;
    if (!batches.length) return;
    this.error = '';
    this.busy = 'saving';
    try {
      const ingredients = await grocery.ingredientsFor(batches.map((b) => b.recipe_id), this.recipesById);
      const lines = grocery.combine(batches.map((b) => ({ recipe_id: b.recipe_id, servings: b.portions })),
        ingredients, this.recipesById);
      await grocery.acceptPlan({ batches, lines, email: this.email });
      await Alpine.store('data').refreshCore();
      this.planning = false;
      this.picks = [];
      this.shopping = true;
    } catch (e) {
      this.error = e.message ?? String(e);
    } finally {
      this.busy = '';
    }
    await this.learn();
  },

  planNext() {
    this.planning = true;
    this.picks = [];
    this.term = '';
  },

  cancelPlanning() { this.planning = false; this.picks = []; this.error = ''; },

  // ---- weighing a cooked batch ----------------------------------------------------
  //
  // The recipe gives the pot's total; the pot weighed full, less its empty
  // weight, gives what that total weighs cooked. See batch.js.

  openWeigh() {
    this.potForm = null;
    this.weighing = {
      recipeId: null, term: '', servings: null, times: 1,
      containerId: null, full: '', loads: [], portions: null, error: '', saving: false,
      runId: null, edit: null, extra: null, matching: null, weightFor: null, looking: false, lookupError: '',
      foodId: null,   // a batch already made, being corrected
    };
  },

  closeWeigh() { this.weighing = null; this.potForm = null; },

  get weighRecipe() {
    return this.weighing?.recipeId == null ? null : this.recipesById.get(this.weighing.recipeId) ?? null;
  },

  /** The recipes on the current list first, then the search's matches. */
  get weighRows() {
    if (!this.weighing) return [];
    const term = this.weighing.term.trim();
    if (term) return recipes.searchRecipes(this.recipeList, term).slice(0, 12);
    const planned = (this.plan?.meals ?? []).map((m) => this.recipesById.get(m.recipe_id)).filter(Boolean);
    return planned.length ? planned : this.recipeList.slice(0, 12);
  },

  /**
   * A cook of this recipe already under way, here or from the recipes app,
   * is picked up where it was left.
   */
  pickWeighRecipe(recipe) {
    const w = this.weighing;
    w.recipeId = recipe.id;
    w.term = '';
    const run = cook.openRunFor(recipe.id, snapshot().cookRuns);
    w.runId = run?.id ?? null;
    if (run) w.times = Number(run.times) || 1;
    w.servings = grocery.recipeYield(recipe);
    w.portions = w.servings ? Math.round(w.servings * w.times) : null;
    // Every line counts, so any the household has no nutrition for is looked up now.
    return this.fillCook();
  },

  /** Made one and a half times: the portions follow, until you set them yourself. */
  stepTimes(by) {
    const w = this.weighing;
    w.times = Math.max(0.5, Math.min(10, (Number(w.times) || 1) + by));
    if (w.servings) w.portions = Math.round(w.servings * w.times);
    if (w.runId) this.writeRun({ ...this.cookRun, times: w.times });
  },

  // ---- what went in: the recipe's lines, ticked off and corrected while cooking ----

  /** This cook's record, or a blank one until something is ticked or changed. */
  get cookRun() {
    const w = this.weighing;
    const saved = w?.runId ? snapshot().cookRuns.find((r) => r.id === w.runId) : null;
    return saved ?? { recipe_id: w?.recipeId, times: w?.times ?? 1, lines: [], extras: [] };
  },

  get cookLines() {
    return this.weighRecipe
      ? cook.linesOf(this.weighRecipe, this.weighing.times, this.cookRun, snapshot().ingredientProducts)
      : [];
  },

  /** What went in, added up line by line: the batch's figures come from this. */
  get cookBatch() {
    const data = snapshot();
    return cook.batchOf(this.cookLines, this.cookRun.extras, data.ingredientNutrition, data.ingredientMeasures,
      data.ingredientProducts);
  },

  /**
   * Under each line: what it counts as. "7 oz used · Bettergoods Protein and
   * Fiber Spaghetti · 960 kcal", "Pasta, dry, enriched · 1,050 kcal",
   * "Skipped", or what it still needs.
   */
  cookTag(line) {
    if (line.status === 'skipped') return 'Skipped';
    const used = line.status === 'changed' ? `${cook.amountText(line.used.qty, line.used.unit, '')} used` : '';
    const counted = this.cookBatch.lines.find((l) => l.i === line.i);
    return [used, this.countedText(counted)].filter(Boolean).join(' · ');
  },

  /** Something added that the recipe never had, and what it counts as. */
  extraTag(extra) {
    return this.countedText(this.cookBatch.extras.find((x) => x.id === extra.id));
  },

  countedText(counted) {
    if (!counted?.counted) return '';
    if (counted.waiting === 'weight') return 'Needs its weight · tap to set how much';
    if (counted.waiting === 'nutrition') {
      return this.weighing?.looking ? 'Looking up its nutrition…' : 'No nutrition yet · tap to pick what you used';
    }
    return [counted.match, counted.calories == null ? '' : `${counted.calories.toLocaleString()} kcal`]
      .filter(Boolean).join(' · ');
  },

  async writeRun(next) {
    const row = await cook.saveRun({ ...next, recipe_id: this.weighing.recipeId, times: this.weighing.times }, this.email);
    this.weighing.runId = row.id;
    await Alpine.store('data').refreshCore();
    return row;
  },

  toggleCookLine(line) {
    return this.writeRun(cook.withLine(this.cookRun, line.i, { done: !line.done }));
  },

  editCookLine(line) {
    this.weighing.extra = null;
    this.weighing.edit = {
      i: line.i,
      name: line.name,
      qty: line.used?.qty ?? (line.qty == null ? '' : Math.round(line.qty * 100) / 100),
      unit: line.used?.unit ?? line.unit ?? 'g',
      units: cook.unitsFor(line.unit),
    };
  },

  /** As written, skipped, or what you used instead; any of them ticks the line off. */
  async saveCookLine(status) {
    const e = this.weighing.edit;
    const fields = status === 'changed'
      ? { status, qty: Number(e.qty), unit: e.unit, done: true }
      : { status, qty: null, unit: null, done: true };
    if (status === 'changed' && (String(e.qty).trim() === '' || !(fields.qty >= 0))) return;
    this.weighing.edit = null;
    await this.writeRun(cook.withLine(this.cookRun, e.i, fields));
    await this.fillCook();
  },

  newExtra() {
    this.weighing.edit = null;
    this.weighing.extra = { name: '', qty: '', unit: 'g', units: cook.UNITS };
  },

  async saveExtra() {
    const x = this.weighing.extra;
    if (!x.name.trim() || !(Number(x.qty) > 0)) return;
    this.weighing.extra = null;
    const extras = [...(this.cookRun.extras ?? []), { id: crypto.randomUUID(), name: x.name.trim(), qty: Number(x.qty), unit: x.unit }];
    await this.writeRun({ ...this.cookRun, extras });
    await this.fillCook();
  },

  async removeExtra(id) {
    await this.writeRun({ ...this.cookRun, extras: this.cookRun.extras.filter((x) => x.id !== id) });
  },

  /**
   * Look up what the changes need: a weight for a unit nobody has weighed
   * (Gemini, as the shopping list does) and an ingredient's nutrition (USDA).
   * Both are remembered, so each is asked once.
   */
  async fillCook() {
    const w = this.weighing;
    if (!w || w.looking) return;
    w.looking = true;
    w.lookupError = '';
    try {
      const data = snapshot();
      const { needWeights } = this.cookBatch;
      if (needWeights.length) {
        await grocery.learnMeasures(needWeights.filter((n) => measures.LEARNABLE.includes(n.unit)), this.email, data.ingredientMeasures);
        await Alpine.store('data').refreshCore();
      }
      const missed = await cook.learnNutrition(this.cookBatch.needNutrition, this.email, snapshot().ingredientNutrition);
      await Alpine.store('data').refreshCore();
      if (missed.length) w.lookupError = `No nutrition found for ${missed.join(', ')}. Tap it to pick what you used.`;
    } catch (e) {
      w.lookupError = `Couldn't look that up: ${e.message ?? e}. Tap a line to try again.`;
    } finally {
      w.looking = false;
    }
  },

  // ---- which product you used: one of your foods in place of the generic match ----

  /**
   * The food logger, opened to choose the product a line was: whatever it can
   * find, from your foods, a search, a scan or a label, comes back here
   * instead of being logged.
   */
  async openUsed(line) {
    this.weighing.edit = null;
    const picked = await Alpine.store('ui').chooseFood(`Which ${line.name} did you use?`);
    if (!picked || !this.weighing) return;
    const key = line.nutritionKey ?? line.key;
    if (!cook.per100OfFood(picked)) {
      this.weighing.weightFor = { i: line.i, key, food: picked, size: '', unit: 'g' };
      return;
    }
    await this.useFood(line.i, key, picked);
  },

  usedLabel(item) { return cook.productName(item); },

  /** A food that never said how much a serving is: asked once, and kept on the food. */
  async saveWeightFor() {
    const wf = this.weighing.weightFor;
    if (!(Number(wf.size) > 0)) return;
    const saved = await food.saveFood({ ...wf.food, serving_size: Number(wf.size), serving_size_unit: wf.unit },
      wf.food.owner_email ?? this.email);
    this.weighing.weightFor = null;
    await this.useFood(wf.i, wf.key, saved);
  },

  /** This batch uses it, and it's remembered for the household's next one. */
  async useFood(i, key, picked) {
    const product = await cook.rememberProduct(key, picked, this.email, snapshot().ingredientProducts);
    await this.writeRun(cook.withLine(this.cookRun, i, { product, done: true }));
    await this.fillCook();
  },

  /** Back to the generic match, here and next time. */
  async useGeneric(line) {
    this.weighing.edit = null;
    await cook.forgetProduct(line.nutritionKey ?? line.key, snapshot().ingredientProducts);
    await this.writeRun(cook.withLine(this.cookRun, line.i, { product: null }));
    await this.fillCook();
  },

  /**
   * USDA's other matches for an ingredient with no product picked, to swap the
   * one it took: `item` is a line ({nutritionKey, name}) or something added ({name}).
   */
  async openMatch(item) {
    const w = this.weighing;
    w.edit = null;
    const key = (item.nutritionKey ?? item.key ?? item.name).toLowerCase().trim();
    w.matching = { key, name: item.name, term: item.name, results: [], busy: true, error: '' };
    await this.searchMatch();
  },

  /** The generic match a line counts as, when no product was picked. */
  lineMatch(line) {
    return line.product ? '' : this.cookBatch.lines.find((l) => l.i === line.i)?.match ?? '';
  },

  async searchMatch() {
    const m = this.weighing.matching;
    m.busy = true;
    m.error = '';
    try {
      m.results = await cook.lookUp(m.term);
      if (!m.results.length) m.error = 'Nothing found. Try a plainer name.';
    } catch (e) {
      m.error = e.message ?? String(e);
    } finally {
      m.busy = false;
    }
  },

  async pickMatch(result) {
    const m = this.weighing.matching;
    await cook.rememberNutrition(m.key, result, this.email, snapshot().ingredientNutrition);
    await Alpine.store('data').refreshCore();
    this.weighing.matching = null;
  },

  stepPortions(by) {
    const w = this.weighing;
    w.portions = Math.max(1, Math.min(99, (Number(w.portions) || 0) + by));
  },

  get containers() { return batch.containersOf(snapshot().containers); },

  // A full pot can be more than the scale takes: the food is weighed in loads,
  // each one added here, and the one on the scale now counts too.
  addLoad() {
    const w = this.weighing;
    if (!(Number(w.full) > 0)) return;
    w.loads.push(Number(w.full));
    w.full = '';
  },

  removeLoad(index) { this.weighing.loads.splice(index, 1); },

  get weighFull() {
    const w = this.weighing;
    return w ? batch.weighedTotal(w.loads, w.full) : '';
  },

  get weighContainer() {
    return this.containers.find((c) => c.id === this.weighing?.containerId) ?? null;
  },

  get weighResult() {
    const w = this.weighing;
    if (!w) return null;
    // A recipe whose ingredients were never read is weighed on its own figures.
    const pot = this.cookLines.length ? this.cookBatch : null;
    const waiting = pot?.waiting ?? [];
    if (waiting.length) {
      if (w.looking) return { missing: ['its ingredients looked up'] };
      const names = (kind) => waiting.filter((l) => l.waiting === kind).map((l) => l.name).join(', ');
      return {
        missing: [names('nutrition') && `nutrition for ${names('nutrition')}`, names('weight') && `the weight of ${names('weight')}`]
          .filter(Boolean),
      };
    }
    return batch.workOut({
      recipe: this.weighRecipe, servings: w.servings, times: w.times,
      full: this.weighFull, container: this.weighContainer, portions: w.portions,
      totals: pot?.totals ?? null,
    });
  },

  /** What the batch being weighed cost, from what went in. */
  get weighCost() {
    if (!this.weighing || !this.weighRecipe) return null;
    return prices.batchCost(this.weighRecipe, this.cookLines, this.cookRun.extras, this.priceList,
      snapshot().ingredientMeasures);
  },

  get weighCostLine() { return prices.costLine(this.weighCost, this.weighing?.portions); },

  /** Over the lines: they are the whole pot's amounts, already scaled to the times made. */
  get potAmountsHint() {
    const times = Number(this.weighing?.times) || 1;
    return times === 1
      ? 'Amounts are for the whole pot, not a serving.'
      : `Amounts are for the whole pot, the recipe ${times}×, not a serving.`;
  },

  /** Under the box a line's amount is typed in: what the recipe says, and what goes in the box. */
  lineUsedHint(line) {
    const times = Number(this.weighing?.times) || 1;
    return `The recipe${times === 1 ? '' : ` ${times}×`} says ${line.text}. Type what went in the whole pot.`;
  },

  /** At the right of a line that went in: what it cost. */
  lineCost(line) { return prices.lineText(this.weighCost?.lines.find((l) => l.i === line.i)); },

  extraCost(extra) { return prices.lineText(this.weighCost?.lines.find((l) => l.id === extra.id)); },

  /** Under a line being changed: the price its cost came from. */
  linePrice(line) {
    const costed = this.weighCost?.lines.find((l) => l.i === line.i);
    return costed?.kind === 'priced' ? `Priced from ${prices.sourceText(costed)}` : '';
  },

  async saveWeighed() {
    const w = this.weighing;
    const result = this.weighResult;
    if (result.missing.length) { w.error = `Still needs ${result.missing.join(' and ')}.`; return; }
    w.saving = true;
    try {
      const recipe = this.weighRecipe;
      const run = this.cookRun;
      const changed = this.cookLines.some((l) => l.status !== 'as written' || l.product) || (run.extras ?? []).length > 0;
      // Corrected: the same food, still dated the day it was cooked, still its maker's.
      const made = w.foodId ? snapshot().foods.find((f) => f.id === w.foodId) : null;
      const saved = await batch.saveBatch({
        recipe, result, email: made?.owner_email ?? this.email, changed,
        ...(made ? { id: made.id, date: new Date(run.started_at ?? Date.now()) } : {}),
      });
      // The cook is finished: it has its batch, and isn't picked up again. It
      // keeps how it was weighed, so the batch can be opened and corrected.
      await cook.saveRun({
        ...run, recipe_id: w.recipeId, times: w.times, food_id: saved.id,
        weigh: {
          container_id: w.containerId, loads: [...w.loads], full: w.full, portions: w.portions, servings: w.servings,
          // How many are left, if someone said: correcting the batch doesn't undo it.
          ...(run.weigh?.left ? { left: run.weigh.left } : {}),
        },
      }, this.email);
      await Alpine.store('data').refreshCore();
      this.closeWeigh();
      const each = result.portionGrams ? `${result.portionGrams} g a portion` : stats.count(result.portions, 'portion');
      Alpine.store('ui').flash(made
        ? `${recipe.title}: updated, ${each}.`
        : `${recipe.title}: ${each}. Log it from food search.`);
    } catch (e) {
      w.error = e.message ?? String(e);
      w.saving = false;
    }
  },

  newPot() { this.potForm = { id: null, name: '', grams: '', error: '' }; },

  editPot(container) {
    this.potForm = { id: container.id, name: container.name, grams: container.grams, error: '' };
  },

  async savePot() {
    const f = this.potForm;
    try {
      const row = await batch.saveContainer(f, this.email);
      await Alpine.store('data').refreshCore();
      if (this.weighing) this.weighing.containerId = row.id;
      this.potForm = null;
    } catch (e) {
      f.error = e.message ?? String(e);
    }
  },

  async deletePot() {
    const id = this.potForm.id;
    await batch.removeContainer(id);
    await Alpine.store('data').refreshCore();
    if (this.weighing?.containerId === id) this.weighing.containerId = null;
    this.potForm = null;
  },

  // ---- the list -------------------------------------------------------------------

  get items() {
    const plan = this.plan;
    if (!plan) return [];
    return snapshot().shoppingItems
      .filter((i) => i.plan_id === plan.id)
      .sort((a, b) => Number(a.have) - Number(b.have) || a.label.localeCompare(b.label));
  },

  get catalog() {
    const data = snapshot();
    return { products: data.walmartProducts, usuals: data.walmartItems, measures: data.ingredientMeasures };
  },

  /** Each item with its product and how many to buy. */
  get lines() {
    const catalog = this.catalog;
    return this.items.map((item) => grocery.lineFor(item, catalog));
  },

  get toBuyCount() { return this.items.filter((i) => !i.have).length; },
  get haveCount() { return this.items.filter((i) => i.have).length; },

  get cart() { return grocery.cartLink(this.lines); },

  amount(item) { return grocery.amountLabel(item.qty, item.unit); },

  /** The tag on the right of a row: had, how many, or the gap. */
  productTag(line) {
    if (line.item.have) return 'Have';
    if (!line.product) return 'No product';
    return `×${line.count}`;
  },

  /** Under the amount: the product, and whether its count is still being worked out. */
  productLine(line) {
    if (line.item.have || !line.product) return '';
    const label = grocery.productLabel(line.product);
    return this.learning && line.need.length ? `${label} · working out how many…` : label;
  },

  async toggleHave(item) {
    await grocery.setHave(item, !item.have);
    await Alpine.store('data').refreshCore();
  },

  /**
   * Counts that need an ingredient's weight nobody knows yet: ask Gemini once,
   * keep the answers, and the counts redo themselves. Offline, or if it
   * fails, the count stays at 1 and it's asked again next session.
   */
  async learn() {
    if (!navigator.onLine) return;
    const needs = [];
    for (const line of this.lines) {
      if (line.item.have) continue;
      for (const n of line.need) {
        const id = `${n.key}|${n.unit}`;
        if (askedMeasures.has(id)) continue;
        askedMeasures.add(id);
        needs.push({ key: n.key, name: line.item.label, unit: n.unit });
      }
    }
    if (!needs.length) return;
    this.learning = true;
    try {
      await grocery.learnMeasures(needs, this.email, snapshot().ingredientMeasures);
      await Alpine.store('data').refreshCore();
    } catch { /* the count stays at 1; asked again next session */ } finally {
      this.learning = false;
    }
  },

  // ---- choosing a line's product ---------------------------------------------------

  openProduct(line) {
    if (line.item.have) return;
    this.choosingError = '';
    this.choosing = {
      item: line.item,
      chosen: line.chosen,
      was: line.product?.walmart_item_id ?? '',
      term: '',
      itemId: line.product?.walmart_item_id ?? '',
      link: '',
      name: '',
      qty: line.count ?? 1,
    };
  },

  /**
   * The products that fit this line, best first; the whole catalog when none
   * do; or whatever matches what's typed.
   */
  get productRows() {
    if (!this.choosing) return [];
    const key = this.choosing.item.ingredient_key;
    const term = this.choosing.term.trim();
    const all = this.catalog.products.filter((p) => !p.deleted_at);
    const fitting = all.filter((p) => grocery.fit(key, p.name) > 0);
    const shown = term ? all.filter((p) => grocery.fit(term, `${p.brand ?? ''} ${p.name}`) > 0) : (fitting.length ? fitting : all);
    return shown.sort((a, b) => grocery.fit(key, b.name) - grocery.fit(key, a.name) || a.name.localeCompare(b.name));
  },

  /** Picking a product redoes the count for it. */
  pickProduct(product) {
    const c = this.choosing;
    c.itemId = product.walmart_item_id;
    c.link = '';
    c.qty = grocery.countFor({ ...c.item, buy_qty: null }, product.name, this.catalog.measures);
  },

  stepQty(by) { this.choosing.qty = Math.max(1, Math.min(99, (Number(this.choosing.qty) || 1) + by)); },

  /**
   * Save the line's product and count. A pasted link adds its product to the
   * catalog. A different product is remembered for this ingredient; a count
   * other than the worked-out one is kept on this line only.
   */
  async saveProduct() {
    const c = this.choosing;
    this.choosingError = '';
    try {
      let itemId = c.itemId;
      let name = this.catalog.products.find((p) => p.walmart_item_id === itemId)?.name ?? '';
      if (c.link.trim()) {
        itemId = grocery.walmartItemId(c.link);
        if (!itemId) throw new Error('That isn\'t a Walmart product link. It should look like walmart.com/ip/…/12345678.');
        name = (await grocery.addProduct({ itemId, name: c.name }, this.email, this.catalog.products)).name;
      }
      if (!itemId) throw new Error('Pick a product, or paste a Walmart link.');

      const key = c.item.ingredient_key;
      if (itemId !== c.was || c.chosen) {
        const existing = grocery.usualFor(key, this.catalog.usuals);
        await grocery.saveUsual({ key, link: itemId, label: name, qty: 1 }, this.email, existing);
      }
      const worked = grocery.countFor({ ...c.item, buy_qty: null }, name, this.catalog.measures);
      const typed = Number(c.qty) === worked ? null : Number(c.qty);
      if (typed !== (c.item.buy_qty ?? null)) await grocery.setBuyQty(c.item, typed);

      await Alpine.store('data').refreshCore();
      this.choosing = null;
      await this.learn();
    } catch (e) {
      this.choosingError = e.message ?? String(e);
    }
  },

  /** Back to the catalog's best fit and the worked-out count. */
  async resetProduct() {
    const c = this.choosing;
    const existing = grocery.usualFor(c.item.ingredient_key, this.catalog.usuals);
    if (existing) await grocery.removeUsual(existing.id);
    if (c.item.buy_qty != null) await grocery.setBuyQty(c.item, null);
    await Alpine.store('data').refreshCore();
    this.choosing = null;
  },
}));


/**
 * The live camera, outside Alpine: a MediaStream wrapped in a reactive proxy
 * stops being a MediaStream the <video> will accept.
 */
let cameraStream = null;
/**
 * Counts camera opens, so one that finishes after a newer open is shut instead
 * of used (one that lands after the camera closed finds it gone, and is shut too). An iPhone runs one camera stream at a time: a second
 * open silences the first, and the page was left showing the silenced one.
 */
let cameraOpening = 0;
// Watches the conversation's size; outside the component, as Alpine's proxy breaks a ResizeObserver's methods.
let chatFollow = null;
/** The clip being recorded in the chat camera, and the ticker for its clock. */
let cameraRecorder = null;
let cameraTicker = null;
/**
 * The conversation's keys while it is open: this phone's identity (with its
 * non-extractable private key) and pair keys by the other person's key id.
 * Outside Alpine's store on purpose — CryptoKeys don't belong in a Proxy — and
 * dropped when the conversation closes or locks.
 */
let chatIdentity = null;
const chatPairs = new Map();

Alpine.data('statsPage', () => ({
  figures: new Map(),   // see memo()
  weighing: false,
  newWeight: '',
  /**
   * The slider's centre, frozen when the sheet opens. Bounds derived live from
   * the value would slide under the thumb as it moves.
   */
  weighBase: null,

  openWeighing() {
    const latest = this.weightSummary?.latest ?? null;
    this.newWeight = latest ?? '';
    this.weighBase = latest ?? 170;
    this.weighing = true;
  },

  // ---- fixing a reading ------------------------------------------------------

  editingWeight: null,   // { id, at, lb, base }

  openWeightEdit(reading) {
    if (!reading.id) return;
    this.editingWeight = { id: reading.id, at: reading.at, lb: reading.lb, base: reading.lb };
  },

  async saveWeightEdit() {
    const lb = Number(this.editingWeight?.lb);
    if (!Number.isFinite(lb) || lb <= 0) return;

    await stats.updateWeight(this.editingWeight.id, lb);
    this.editingWeight = null;
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash(`Corrected to ${lb} lb`);
  },

  async deleteWeightEdit() {
    if (!confirm('Delete this weigh-in?')) return;
    await stats.removeWeight(this.editingWeight.id);
    this.editingWeight = null;
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash('Weigh-in deleted');
  },

  // While viewing the other person, their email, and their training index in
  // place of yours: every card below reads through these two.
  // `me` is always the signed-in person: Messages, the photo PIN and the member
  // row stay theirs. Everything else here, weigh-ins, goals and photos, is
  // `email`'s, whoever the screens are acting as.
  get me() { return Alpine.store('auth').email; },
  get email() { return Alpine.store('ui').viewEmail; },
  get data() {
    const all = snapshotAll();
    const who = Alpine.store('ui').viewEmail;
    return who === raw.indexEmail ? all : { ...all, index: indexFor(who) };
  },

  // ---- body weight ---------------------------------------------------------

  get goal() { return food.currentGoal(this.data.goals, this.email); },

  /**
   * The progress photo nearest the selected weight reading — the picture of
   * the number. Null while the photo section is locked: the chart must not
   * leak what the PIN is guarding.
   */
  get focusPhoto() {
    if (this.photosLocked || !this.weightFocus) return null;
    return progress.photoNear(this.data.progressPhotos, this.email, this.weightFocus.at);
  },

  /** What the food and training figures are made from; see memo(). */
  foodDeps() { return [Alpine.store('data').version, this.email, todayKey()]; },
  trainDeps() { return [Alpine.store('data').trainVersion, this.email, todayKey()]; },

  get weight() { return memo(this, 'weight', this.foodDeps(), () => stats.weightSeries(this.data.weightLog, this.email)); },
  get weightSummary() { return memo(this, 'weightSummary', [this.weight, this.goal], () => stats.weightSummary(this.weight, this.goal)); },

  // ---- weight, in detail ---------------------------------------------------
  //
  // One series, so no legend — the heading names it. Stroked in
  // --color-primary-hover rather than --color-primary: the darker blue measures
  // 2.6:1 against the card and the validator wants 3:1, and the lighter step
  // clears it.

  weightOpen: false,
  // The selected reading, or null until one is tapped. Named *Hover across
  // these charts for historical reasons — it is a selection now, and it
  // persists until another tap moves it.
  weightHover: null,

  get weightTarget() { return Number(this.goal?.target_weight_lb) || null; },

  get weightPlot() {
    // 100x32 so the preserved aspect ratio lands near 140px tall on a phone.
    return stats.weightPlot(this.weight, { target: this.weightTarget, height: 32 });
  },

  /**
   * The dots are built as markup rather than with x-for, because an x-for
   * <template> written inside <svg> is parsed into the SVG namespace, where it
   * is a plain SVGElement with no .content for Alpine to clone — the loop
   * silently never runs and the literal <circle> sits there unbound. Setting
   * innerHTML on a <g> parses in the SVG namespace, which is the thing we need.
   */
  get weightDots() {
    const plot = this.weightPlot;
    if (!plot) return '';
    const on = this.weightHover?.at;
    return plot.points.map((pt) => {
      const cls = pt.at === on ? 'plot-dot is-on' : 'plot-dot';
      return `<circle cx="${Number(pt.x)}" cy="${Number(pt.y)}" r="1" class="${cls}"/>`;
    }).join('');
  },

  get weightReadings() { return stats.weightReadings(this.weight); },
  gapLabel(days) { return stats.gapLabel(days); },
  count(n, singular, plural) { return stats.count(n, singular, plural); },
  get weightTrend() { return stats.weightTrend(this.weight, { target: this.weightTarget }); },
  get weightWeek() { return stats.weightWindows(this.weight, 7); },
  get weightMonth() { return stats.weightWindows(this.weight, 30); },
  get weightExtremes() { return stats.weightExtremes(this.weight); },

  /**
   * Snap to the nearest reading by x, so the reader aims at a date rather than
   * at a 2px line. Four weigh-ins across a phone's width are ~90px apart, and
   * nobody hits that reliably.
   */
  trackWeight(event) {
    if (!tracksPointer(event)) return;
    const plot = this.weightPlot;
    if (!plot) return;

    const box = event.currentTarget.getBoundingClientRect();
    const at = ((event.clientX - box.left) / box.width) * plot.width;

    let nearest = plot.points[0];
    for (const point of plot.points) {
      if (Math.abs(point.x - at) < Math.abs(nearest.x - at)) nearest = point;
    }
    this.weightHover = nearest;
  },

  /** Whichever reading is being pointed at, else the most recent. */
  get weightFocus() {
    return this.weightHover ?? this.weightPlot?.points?.[this.weightPlot.points.length - 1] ?? null;
  },

  weightDate(iso, { long = false } = {}) {
    return new Date(iso).toLocaleDateString(undefined, long
      ? { weekday: 'short', month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric' });
  },

  /** "+0.4" / "-1.2" / "—". Signed, because the sign is the whole point. */
  signed(n, unit = '', decimals = 1) { return stats.signed(n, unit, decimals); },

  /** How much to trust the line, said in words rather than as an r-squared. */
  get trendConfidence() {
    const t = this.weightTrend;
    if (!t.enough) {
      return t.sameDay
        ? 'Every reading is from the same day — weigh in across a few days to see a trend.'
        : `${t.points} of ${t.needed} readings needed before a trend means anything.`;
    }
    if (t.noisy) return `Scattered — ${t.points} readings over ${stats.count(t.spanDays, 'day')}, but they jump around.`;
    return `${t.points} readings over ${stats.count(t.spanDays, 'day')}, closely fitted.`;
  },

  async saveWeight() {
    const lb = Number(this.newWeight);
    if (!Number.isFinite(lb) || lb <= 0) return;

    await stats.logWeight(lb, this.email);
    this.newWeight = '';
    this.weighing = false;
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash(`Logged ${lb} lb`);
  },

  // ---- training ------------------------------------------------------------

  get weeks() { return memo(this, 'weeks', this.trainDeps(), () => stats.weeklyTraining(this.data.index)); },

  get thisWeek() { return this.weeks[this.weeks.length - 1] ?? { volume: 0, sessions: 0 }; },

  // The bars are real elements now, so the week under the pointer can be named.
  volumeOpen: false,
  volumeHover: null,

  get volumePlot() { return memo(this, 'volumePlot', [this.weeks], () => stats.volumePlot(this.weeks, { height: 40 })); },
  get volumeStats() { return memo(this, 'volumeStats', [this.weeks], () => stats.volumeStats(this.weeks)); },
  get sessions() { return memo(this, 'sessions', this.trainDeps(), () => stats.sessionSummaries(this.data.index, 12)); },

  // ---- consistency ---------------------------------------------------------

  gridHover: null,

  get consistency() { return memo(this, 'consistency', this.trainDeps(), () => stats.trainingConsistency(this.data.index)); },
  get grid() { return stats.trainingGrid(this.data.index, { weeks: 12 }); },

  /**
   * The grid as markup, for the same namespace reason as the other charts.
   *
   * Two steps of one hue, not a gradient: trained or not is the whole signal,
   * and shading by volume would make a light day look like a missed one.
   */
  get gridCells() {
    const on = this.gridHover?.key;
    return this.grid.map((column, x) => column.cells.map((cell, y) => {
      const fill = cell.trained ? 'var(--color-primary-hover)' : 'var(--color-ink)';
      const opacity = cell.future ? 0.35 : 1;
      const ring = cell.key === on
        ? ' stroke="var(--color-text)" stroke-width="0.5" vector-effect="non-scaling-stroke"'
        : '';
      return `<rect x="${(x * 8.4).toFixed(2)}" y="${(y * 8.4).toFixed(2)}"`
        + ` width="6.6" height="6.6" rx="1.6" fill="${fill}" opacity="${opacity}"${ring}/>`;
    }).join('')).join('');
  },

  /** 12 columns of 8.4 units, less the trailing gap. */
  get gridBox() { return { width: 12 * 8.4 - 1.8, height: 7 * 8.4 - 1.8 }; },

  trackGrid(event) {
    if (!tracksPointer(event)) return;
    const box = event.currentTarget.getBoundingClientRect();
    const unit = box.width / this.gridBox.width;
    const x = Math.floor((event.clientX - box.left) / unit / 8.4);
    const y = Math.floor((event.clientY - box.top) / unit / 8.4);
    this.gridHover = this.grid[x]?.cells[y] ?? null;
  },

  /** "Trained · 1 workout" or "Rest day", for whichever square is under the pointer. */
  get gridReadout() {
    const cell = this.gridHover;
    if (!cell) return null;
    return {
      date: this.weightDate(cell.date.toISOString(), { long: true }),
      what: cell.future ? 'Still to come'
        : cell.trained ? stats.count(cell.sessions, 'workout')
          : 'Rest day',
    };
  },

  /**
   * The bars, as markup for the same reason stats.js builds its charts that way
   * — x-for cannot clone a <template> parsed into the SVG namespace.
   */
  get volumeBars() {
    const plot = this.volumePlot;
    const on = this.volumeHover?.i;
    const last = plot.bars.length - 1;

    return plot.bars.map((bar) => {
      const lit = bar.i === on || (on == null && bar.i === last);
      return `<rect x="${bar.x.toFixed(2)}" y="${bar.y.toFixed(2)}"`
        + ` width="${bar.w.toFixed(2)}" height="${bar.h.toFixed(2)}" rx="1"`
        + ` fill="var(--color-primary-hover)" opacity="${lit ? 1 : 0.55}"/>`;
    }).join('');
  },

  // ---- sets per muscle -----------------------------------------------------

  get muscleSets() {
    return memo(this, 'muscleSets', this.trainDeps(), () => stats.muscleSets(this.data.index, this.data.exercises, { weeks: 4 }));
  },

  get muscleInRange() {
    return this.muscleSets.groups.filter((g) => g.status === 'ok').length;
  },

  /**
   * A set count as a % of the bar's width. The scale runs past the top of the
   * range so "too much" has somewhere to go, and stretches for a group beyond it.
   */
  setsPct(n) {
    const max = Math.max(this.muscleSets.high * 1.25, ...this.muscleSets.groups.map((g) => g.sets));
    return Math.min(100, (Number(n) / max) * 100);
  },

  /** Pointer x to a week: the slot, not the bar, so an untrained week answers too. */
  trackVolume(event) {
    if (!tracksPointer(event)) return;
    const plot = this.volumePlot;
    if (!plot.bars.length) return;

    const box = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - box.left) / box.width) * plot.width;
    const i = Math.min(plot.bars.length - 1, Math.max(0, Math.floor(x / plot.slot)));
    this.volumeHover = plot.bars[i];
  },

  /** Whichever week is being pointed at, else the one in progress. */
  get volumeFocus() {
    return this.volumeHover ?? this.volumePlot.bars[this.volumePlot.bars.length - 1] ?? null;
  },

  /** "Aug 18" — the Monday a week is anchored to. */
  weekOf(start) {
    return start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  },

  /**
   * Duration in the unit that reads, which is not always minutes: 140 min is a
   * number you have to convert in your head, 2h 20m is not.
   */
  duration(minutes) {
    if (minutes == null) return '';
    if (minutes < 90) return `${minutes} min`;
    return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
  },

  get lifts() { return memo(this, 'lifts', this.trainDeps(), () => stats.topLifts(this.data.index)); },

  // ---- the folded lists on Training, and the Goals tab -----------------------
  //
  // Best lifts, the comparison and the records are long lists; folded, each is
  // one line that says what is inside, and a tap opens the whole thing.

  get liftsSummary() {
    const top = this.lifts.slice(0, 3).map((l) => `${l.name.replace(/\s*\(.*\)$/, '')} ${l.best}`);
    return top.length ? `${top.join(' · ')} lb` : '';
  },

  get compareSummary() {
    const rated = this.standings.rows.filter((r) => r.rating);
    return rated.length
      ? rated.slice(0, 3).map((r) => `${r.label} ${r.rating.level}`).join(' · ')
      : 'Where your lifts stand for your size';
  },

  get prsSummary() {
    const latest = this.prs.events[0];
    return latest ? `Latest: ${latest.name}` : '';
  },

  /** Groups under the weekly range, with their count to one decimal. */
  get lowMuscles() {
    return this.muscleSets.groups
      .filter((g) => g.status === 'low')
      .map((g) => ({ ...g, sets: Math.round(g.sets * 10) / 10 }));
  },

  /** Each target's average share over the complete days of the last two weeks. */
  get goalAverages() { return memo(this, 'goalAverages', this.foodDeps(), () => this.workOutGoalAverages()); },

  workOutGoalAverages() {
    const data = { log: this.data.log, goals: this.data.goals, marks: this.data.dayMarks };
    const days = Array.from({ length: 14 }, (_, i) => food.dayAgainstGoal(data, this.email, food.addDays(new Date(), -i)));
    const avg = food.completedAverages(days);
    return {
      tiles: averageTiles(avg),
      sub: avg.count ? `average of ${stats.count(avg.count, 'complete day')}, last 14` : 'no complete days in the last 14',
    };
  },

  // ---- records and strength for your size -----------------------------------

  /** Every record, newest first, worked out once per training-data change. */
  get prs() { return memo(this, 'prs', this.trainDeps(), () => stats.prTimeline(this.data.index, { limit: 15 })); },

  get prsThisMonth() {
    const since = Date.now() - 30 * 86_400_000;
    return this.prs.events.filter((e) => Date.parse(e.at) >= since).length;
  },

  /** What a record was, in words: the heaviest set, the rep record, the 1RM. */
  prLine(event) {
    const parts = [];
    if (event.kinds.includes('weight')) parts.push(`Heaviest ${event.top.weight} lb × ${event.top.reps}`);
    if (event.kinds.includes('reps') && event.repSet) {
      parts.push(event.repSet.weight
        ? `Rep PR ${event.repSet.weight} × ${event.repSet.reps}`
        : `Rep PR ${stats.count(event.repSet.reps, 'rep')}`);
    }
    if (event.kinds.includes('1rm')) parts.push(`Est. 1RM ${event.rm} lb`);
    return parts.join(' · ');
  },

  /** A year of body weight, so a ratio from three months back has a weigh-in. */
  get weightYear() { return memo(this, 'weightYear', this.foodDeps(), () => stats.weightSeries(this.data.weightLog, this.email, 400)); },

  // ---- against other lifters ------------------------------------------------

  /** 'male' | 'female' | null — which standards to rank against; asked, never assumed. */
  get mySex() {
    const me = Alpine.store('auth').members
      .find((m) => m.email?.toLowerCase() === this.email.toLowerCase());
    return me?.sex ?? null;
  },

  get standings() {
    return memo(this, 'standings', [...this.trainDeps(), this.weightYear, this.mySex],
      () => stats.standings(this.data.index, this.weightYear, this.mySex));
  },

  sexSaving: false,

  /** Saved on the member row, like the photo PIN, and patched into the cache. */
  async setSex(sex) {
    if (this.sexSaving) return;
    this.sexSaving = true;
    try {
      const { error } = await supabase.schema('plates').from('members')
        .update({ sex }).eq('email', this.me);
      if (error) throw error;
      const auth = Alpine.store('auth');
      const me = auth.members.find((m) => m.email?.toLowerCase() === this.me.toLowerCase());
      if (me) me.sex = sex;
      auth.members = [...auth.members];      // a new array, so the getters re-run
      writeMembership({ email: auth.email, members: auth.members, isAdmin: auth.isAdmin });
    } catch (e) {
      Alpine.store('ui').flash(describeError(e));
    } finally {
      this.sexSaving = false;
    }
  },

  standingLine(row) {
    if (!row.rating) return row.ratio == null ? 'No weigh-in near your last session' : '';
    const next = row.nextLb ? ` · ${row.rating.next.level} at ~${row.nextLb} lb` : '';
    return `Stronger than ~${row.rating.percentile}%${next}`;
  },

  /**
   * The line under a lift's name: sessions, strength for your size and how it
   * has moved, and how long since its last record.
   */
  liftMeta(lift) {
    return memo(this, `liftMeta:${lift.id ?? lift.name}`, [...this.trainDeps(), lift, this.weightYear, this.prs],
      () => this.workOutLiftMeta(lift));
  },

  workOutLiftMeta(lift) {
    const parts = [stats.count(lift.sessions, 'session')];

    const history = workout.historyOf(this.data.index, lift.id, lift.name);
    const rel = stats.relativeStrength(history, this.weightYear);
    if (rel) {
      const change = rel.then ? rel.ratio - rel.then.ratio : null;
      const trend = change == null || Math.abs(change) < 0.005 ? ''
        : ` (${change > 0 ? '+' : '−'}${Math.abs(change).toFixed(2)} since ${
          new Date(rel.then.at).toLocaleDateString(undefined, { month: 'short' })})`;
      parts.push(`${rel.ratio.toFixed(2)}× body weight${trend}`);
    }

    const last = this.prs.lastByKey.get(lift.id ?? lift.name);
    if (last) parts.push(`last PR ${stats.agoLabel(Math.round((Date.now() - Date.parse(last)) / 86_400_000))}`);

    return parts.join(' · ');
  },

  // Which lift's history is open, by name — the id can be null on rows that
  // came in from the Hevy import with a name and nothing else.
  liftOpen: null,

  toggleLift(lift) {
    this.liftOpen = this.liftOpen === lift.name ? null : lift.name;
  },

  /** Only the open one is computed: this walks every set of every session. */
  get liftDetail() {
    if (!this.liftOpen) return null;
    const lift = this.lifts.find((l) => l.name === this.liftOpen);
    return lift ? stats.liftDetail(this.data.index, lift) : null;
  },

  /** The 1RM line, in the same markup form as the other charts. */
  get liftLine() {
    const plot = this.liftDetail?.plot;
    if (!plot || !plot.line) return '';
    return `<path d="${plot.area}" class="plot-area"/><path d="${plot.line}" class="plot-line"/>`
      + plot.points.map((pt) =>
        `<circle cx="${pt.x}" cy="${pt.y}" r="1" class="plot-dot"/>`).join('');
  },

  // ---- nutrition -----------------------------------------------------------

  get days() {
    return memo(this, 'days', this.foodDeps(),
      () => stats.calorieDays(this.data.log, this.data.goals, this.email, 14, this.data.dayMarks));
  },

  get completeDays() { return memo(this, 'completeDays', this.foodDeps(), () => food.completeDayStats(this.data.dayMarks, this.email)); },
  get calorieSummary() { return memo(this, 'calorieSummary', [this.days], () => stats.calorieSummary(this.days)); },
  get protein() {
    return memo(this, 'protein', [this.days, this.weightSummary, this.weight],
      () => stats.proteinSummary(this.days, this.weightSummary?.latest ?? this.weight.at(-1)?.lb ?? null));
  },

  calorieOpen: false,
  calorieHover: null,

  get caloriePlot() { return memo(this, 'caloriePlot', [this.days], () => stats.caloriePlot(this.days, { height: 40 })); },
  get adherence() { return memo(this, 'adherence', [this.days], () => stats.calorieAdherence(this.days)); },
  get loggedDays() { return this.days.filter((d) => d.logged).length; },
  get streak() { return stats.loggingStreak(this.days); },

  /**
   * Bars in the calories green, the colour calories have everywhere since the
   * 2026-11-24 redesign (the outer ring, the numbers, the tiles). A day over
   * target is outlined rather than recoloured — the danger red is reserved for
   * status, and "over" on a bulk is not an error.
   */
  get calorieBars() {
    const plot = this.caloriePlot;
    const on = this.calorieHover?.i;

    return plot.bars.map((bar) => {
      if (!bar.h) return '';
      const lit = bar.i === on || (on == null && bar.i === plot.bars.length - 1);
      // Incomplete and unreviewed days stay visible but faded: they are real
      // food, just not numbers the averages trust.
      const partial = this.days[bar.i]?.complete !== true;
      const opacity = partial ? 0.18 : lit ? 1 : 0.5;
      const stroke = bar.over
        ? ' stroke="var(--color-success)" stroke-width="0.6" vector-effect="non-scaling-stroke"'
        : '';
      return `<rect x="${bar.x.toFixed(2)}" y="${bar.y.toFixed(2)}"`
        + ` width="${bar.w.toFixed(2)}" height="${bar.h.toFixed(2)}" rx="1"`
        + ` fill="var(--color-success)" opacity="${opacity}"${stroke}/>`;
    }).join('');
  },

  trackCalories(event) {
    if (!tracksPointer(event)) return;
    const plot = this.caloriePlot;
    if (!plot.bars.length) return;

    const box = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - box.left) / box.width) * plot.width;
    const i = Math.min(plot.bars.length - 1, Math.max(0, Math.floor(x / plot.slot)));
    this.calorieHover = plot.bars[i];
  },

  get calorieFocus() {
    return this.calorieHover ?? this.caloriePlot.bars[this.caloriePlot.bars.length - 1] ?? null;
  },

  round(n) { return Math.round(Number(n) || 0); },
  thousands(n) { return `${(Number(n) / 1000).toFixed(1)}k`; },

  // ---- targets -------------------------------------------------------------

  editing: false,
  draft: null,

  get phases() { return food.goalHistory(this.data.goals, this.email); },

  editGoal() {
    const g = this.goal;
    this.draft = {
      phase: g?.phase ?? 'maintain',
      calorie_target: g?.calorie_target ?? '',
      protein_target_g: g?.protein_target_g ?? '',
      carbs_target_g: g?.carbs_target_g ?? '',
      fat_target_g: g?.fat_target_g ?? '',
      target_weight_lb: g?.target_weight_lb ?? '',
    };
    this.editing = true;
  },

  /** Calories the macro split actually adds up to — a cheap sanity check. */
  get draftMacroKcal() { return this.draft ? food.caloriesFromMacros(this.draft) : null; },

  get draftMismatch() {
    const target = Number(this.draft?.calorie_target);
    const implied = this.draftMacroKcal;
    if (!target || !implied) return null;
    return Math.abs(implied - target) > 60 ? implied - target : null;
  },

  async saveGoal() {
    await food.updateGoal(this.goal ?? {}, this.draft, this.email);
    this.editing = false;
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash('Targets updated');
  },

  async saveNewPhase() {
    await food.startPhase(this.draft, this.goal, this.email);
    this.editing = false;
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash(`Started ${this.draft.phase}`);
  },

  // ---- progress photos -------------------------------------------------------
  //
  // Locked by default, every time. The stats page lives in a template x-if, so
  // switching tabs destroys this component and the section arrives locked on
  // the way back — no relock bookkeeping for navigation. Hiding the app (home
  // button, app switcher) relocks via visibilitychange below.
  //
  // The PIN is a per-account curtain: the hash lives on plates.members so the
  // same PIN unlocks on any device, and after unlock the photos shown are
  // whatever RLS lets this account read — both of ours, under the same sharing
  // grants the weight log uses.

  photosLocked: true,
  pinEntry: '',
  pinFirst: '',        // holds the first entry while confirming a new PIN
  pinStage: 'enter',   // enter | set | confirm
  pinError: '',
  poseFilter: 'all',
  poses: progress.POSES,

  addingPhoto: false,
  photoFile: null,
  photoDraft: { takenOn: '', pose: 'front', note: '', together: false },
  photoBusy: false,

  viewingPhoto: null,
  compareMode: false,
  compareSel: [],
  // Months tapped open or shut, by key; the rest follow monthOpen().
  openMonths: {},
  comparing: null,

  photoUrls: {},
  photoUrlQueue: new Set(),

  /**
   * True from tapping "Take photo"/"From library" until the chosen file arrives
   * (or shortly after coming back without one). The camera and the photo picker
   * both hide the page, and the relock-on-hide used to fire on that very hide —
   * tearing down the section mid-pick. While a pick is in flight, don't relock.
   */
  pickerHeld: false,

  init() {
    this.relockOnHide = () => {
      if (document.visibilityState === 'hidden') {
        this.viewerReset();
        if (!this.pickerHeld) this.relockPhotos();
      } else if (this.pickerHeld) {
        // Back without a change event = the pick was cancelled. The event, if
        // coming, lands right after visibility; give it a beat, then disarm.
        setTimeout(() => { this.pickerHeld = false; }, 3000);
      }
    };
    document.addEventListener('visibilitychange', this.relockOnHide);
    messages.readAt().then((stamp) => { this.chatReadAt = stamp; Alpine.store('ui').messagesReadAt = stamp; });
  },

  // ---- opened from the top bar ---------------------------------------------------

  chatGate: false,       // the PIN pad over everything, until the photos unlock
  chatReturnTo: null,    // the screen to go back to when that conversation closes

  /** Run from an x-effect: picks up the top bar's request, and again once the PIN unlocks. */
  takeChatRequest() {
    const ui = Alpine.store('ui');
    if (!ui.chatRequested) return;
    if (!this.chatPartner) { ui.chatRequested = false; return; }
    if (this.photosLocked) { this.chatGate = true; return; }
    ui.chatRequested = false;
    this.chatGate = false;
    this.chatReturnTo = ui.chatReturnTo;
    ui.chatReturnTo = null;
    this.openChat();
  },

  /** Backing out of the PIN pad: nothing opened, back where you were. */
  cancelChatGate() {
    const ui = Alpine.store('ui');
    const back = ui.chatReturnTo;
    ui.chatRequested = false;
    ui.chatReturnTo = null;
    this.chatGate = false;
    this.pinEntry = '';
    this.pinError = '';
    if (back) ui.go(back);
  },

  /**
   * The conversation's close button. Opened from the top bar, it locks the
   * photos again and goes back: going in for messages shouldn't leave the
   * progress photos open on the Stats screen.
   */
  leaveChat() {
    const back = this.chatReturnTo;
    if (!back) { this.closeChat(); return; }
    this.relockPhotos();
    Alpine.store('ui').go(back);
  },

  /** The conversation's Lock: locked either way, and back where you came from if that was the top bar. */
  lockFromChat() {
    const back = this.chatReturnTo;
    this.relockPhotos();
    if (back) Alpine.store('ui').go(back);
  },

  destroy() {
    document.removeEventListener('visibilitychange', this.relockOnHide);
    this.revokePhotoUrls();
    this.closeChat();
  },

  get myPinHash() {
    const email = this.me.toLowerCase();
    return Alpine.store('auth').members
      .find((m) => m.email?.toLowerCase() === email)?.photo_pin_hash ?? null;
  },

  /** 'mine' | 'partner' — two people, two tabs. */
  ownerFilter: 'mine',

  get partnerName() {
    return partnerOf(Alpine.store('auth').members, this.email)?.display_name || 'Theirs';
  },

  /** Whose timeline is showing: yours, or the other person's. */
  get timelineEmail() {
    if (this.ownerFilter === 'mine') return this.email;
    return partnerOf(Alpine.store('auth').members, this.email)?.email ?? '';
  },

  /** Their own photos, and the ones of you both, which show in either timeline. */
  get photos() {
    const email = this.timelineEmail;
    const rows = email ? this.data.progressPhotos.filter((p) => progress.inTimeline(p, email)) : [];
    return progress.photosFor(rows, this.poseFilter);
  },

  get photoMonths() { return progress.byMonth(this.photos); },

  /** The newest month starts open and the rest folded, until one is tapped. */
  monthOpen(month) {
    return this.openMonths[month.key] ?? month.key === this.photoMonths[0]?.key;
  },

  toggleMonth(month) {
    this.openMonths = { ...this.openMonths, [month.key]: !this.monthOpen(month) };
  },

  /** The photo pad opens on "set a PIN" for the first visit ever, "enter" after. */
  get pinPrompt() {
    if (this.pinStage === 'confirm') return 'Enter it again to confirm';
    if (this.pinStage === 'set' || !this.myPinHash) return 'Set a 4-digit PIN';
    return 'Enter your PIN';
  },

  async submitPin() {
    const pin = this.pinEntry;
    this.pinEntry = '';

    const step = await progress.pinStep({
      pin,
      stage: this.pinStage,
      storedHash: this.myPinHash,
      first: this.pinFirst,
      email: this.me,
    });

    this.pinStage = step.stage;
    this.pinError = step.error ?? '';
    if (step.first) this.pinFirst = step.first;
    if (step.unlocked) this.photosLocked = false;
    if (step.save) await this.savePin(step.save);
  },

  async savePin(pin) {
    try {
      const hash = await progress.hashPin(this.me, pin);
      const { error } = await supabase.schema('plates').from('members')
        .update({ photo_pin_hash: hash }).eq('email', this.me);
      if (error) throw error;

      // Patch the in-memory copy and its localStorage cache so the lock works
      // offline from now on without waiting for the next membership check.
      const auth = Alpine.store('auth');
      const me = auth.members.find((m) => m.email?.toLowerCase() === this.me.toLowerCase());
      if (me) me.photo_pin_hash = hash;
      writeMembership({ email: auth.email, members: auth.members, isAdmin: auth.isAdmin });

      this.pinStage = 'enter';
      this.photosLocked = false;
    } catch (error) {
      this.pinStage = this.myPinHash ? 'enter' : 'set';
      this.pinError = describeError(error) || 'Could not save the PIN — are you online?';
    }
  },

  /**
   * Anyone holding the unlocked phone could also do this, which is the honest
   * shape of a curtain: it resets the PIN, it never shows the photos without one.
   */
  resetPin() {
    if (!confirm('Set a new PIN? The photos stay locked until you do.')) return;
    this.pinStage = 'set';
    this.pinFirst = '';
    this.pinError = '';
  },

  relockPhotos() {
    this.closeCamera();
    this.closeChat();
    this.photosLocked = true;
    this.pinEntry = '';
    this.pinFirst = '';
    this.pinStage = 'enter';
    this.pinError = '';
    this.viewingPhoto = null;
    this.comparing = null;
    this.compareMode = false;
    this.compareSel = [];
    this.revokePhotoUrls();
  },

  revokePhotoUrls() {
    for (const url of Object.values(this.photoUrls)) URL.revokeObjectURL(url);
    this.photoUrls = {};
    this.photoUrlQueue.clear();
  },

  /**
   * Object URL for a photo, loading it on first ask. Returns '' until the blob
   * is here; the grid cell shows its date placeholder in the meantime.
   */
  photoUrl(p) {
    const known = this.photoUrls[p.id];
    if (known) return known;

    if (!this.photoUrlQueue.has(p.id)) {
      this.photoUrlQueue.add(p.id);
      progress.photoBlob(p.object_path)
        .then((blob) => {
          if (this.photosLocked) return; // relocked while downloading
          this.photoUrls = { ...this.photoUrls, [p.id]: URL.createObjectURL(blob) };
        })
        .catch(() => this.photoUrlQueue.delete(p.id));
    }
    return '';
  },

  /** As whoever the screens are acting as, the way they'd see it. */
  canEditPhoto(p) {
    return progress.canEdit(p, this.email);
  },

  ownedBy(p) {
    if (p.owner_email === this.email) return '';
    const other = Alpine.store('auth').members
      .find((m) => m.email?.toLowerCase() === p.owner_email?.toLowerCase());
    return other?.display_name || p.owner_email;
  },

  /** The weight of whoever's timeline it is — a photo of you both was taken on one of your phones. */
  photoWeight(p) {
    return progress.nearestWeight(this.data.weightLog, p.together ? this.timelineEmail : p.owner_email, p.taken_on);
  },

  photoDate(on, opts) {
    return new Date(`${on}T12:00:00`).toLocaleDateString(undefined,
      opts?.long ? { month: 'long', day: 'numeric', year: 'numeric' }
                 : { month: 'short', day: 'numeric' });
  },

  // ---- the camera ---------------------------------------------------------------
  //
  // The shutter freezes the shot in the frame; tapping front, side or back
  // under it saves it as today's, Together if that is lit, and goes back to the
  // viewfinder. The pose comes after the shot because it is easier to say what
  // a photo is than to remember to set it before walking into frame. Saving
  // runs behind the viewfinder, so the next shot doesn't wait on the upload.

  // `purpose` is 'progress' (the shot is saved under a pose) or 'chat' (the
  // shot goes into the message box). A chat photo is taken here, never by the
  // phone's camera app, because that app keeps its own copy in the gallery —
  // and a photo that stays only in the conversation is what Messages is for.
  //
  // In chat the camera can also record a clip (`mode` 'video'): the shutter
  // starts and stops it, it stops itself at camera.VIDEO_MAX_S, and the clip is
  // handed over exactly like a photo.
  camera: null,        // { purpose, mode, facing, together, timer, countdown, recording, elapsed, shot: { blob, url, kind } | null }
  cameraError: '',
  cameraDetail: '',    // under a black camera's message: what the viewfinder and stream are doing
  cameraNote: '',      // e.g. no microphone: the clip records without sound
  cameraSaving: 0,
  cameraTimers: camera.TIMERS,
  cameraMaxS: camera.VIDEO_MAX_S,
  // Together, carried from a camera that failed into the phone camera's save sheet.
  phoneCameraTogether: false,

  /** Video is offered only in chat, and only where the browser can record. */
  get canRecordVideo() {
    return this.camera?.purpose === 'chat' && camera.canRecord();
  },

  async openCamera(purpose = 'progress') {
    this.cameraError = '';
    if (!camera.supported()) {
      // For chat there is no fallback: the phone camera would save to the gallery.
      if (purpose === 'chat') { Alpine.store('ui').flash('This browser can’t show a camera inside Plates.'); return; }
      this.usePhoneCamera();
      return;
    }
    this.camera = { purpose, mode: 'photo', facing: 'environment', together: false, timer: 0, countdown: 0, recording: false, elapsed: 0, shot: null };
    this.cameraNote = '';
    await this.startStream();
  },

  async startStream() {
    const opening = ++cameraOpening;
    camera.close(cameraStream);
    cameraStream = null;
    this.cameraDetail = '';
    const audio = this.camera.mode === 'video';
    let stream = null;
    try {
      try {
        stream = await camera.open(this.camera.facing, { audio });
      } catch (error) {
        // A refused microphone shouldn't cost the clip: record it silent.
        if (!audio) throw error;
        stream = await camera.open(this.camera.facing);
        this.cameraNote = 'No sound: the microphone is off for Plates.';
      }
      if (opening !== cameraOpening || !this.camera) { camera.close(stream); return; }   // overtaken
      cameraStream = stream;
      await this.$nextTick?.();
      const video = this.viewfinder();
      if (!video) return;
      await camera.attach(video, stream);
      this.watchForFrames(video, stream, opening);
    } catch (error) {
      if (opening === cameraOpening) this.cameraError = camera.problem(error, this.camera?.purpose);
    }
  },

  /** The live video in the frame on screen: the ref's, unless that frame has fallen off the page. */
  viewfinder() {
    const ref = this.$refs?.viewfinder;
    const slot = ref && ref.isConnected !== false ? ref : document.querySelector?.('.camera-frame') ?? ref;
    return camera.liveVideo(slot);
  },

  /** A camera that is on but shows nothing says so, with the details to send. */
  async watchForFrames(video, stream, opening) {
    if (await camera.waitForFrame(video)) return;
    if (opening !== cameraOpening || !this.camera || this.cameraError) return;
    this.cameraError = this.camera.purpose === 'chat'
      ? 'No picture from the camera. Close it and try again.'
      : 'No picture from the camera. Close it and try again, or use the phone camera.';
    this.cameraDetail = camera.diagnose(video, stream);
    // Only slow, not broken: a frame arriving late takes the message away again.
    video.requestVideoFrameCallback?.(() => {
      if (opening !== cameraOpening || !this.cameraDetail) return;
      this.cameraError = '';
      this.cameraDetail = '';
    });
  },

  /** Photo or Video, from the chips above the viewfinder. Not mid-clip. */
  async setCameraMode(mode) {
    if (!this.camera || this.camera.recording || this.camera.mode === mode) return;
    if (mode === 'video' && !this.canRecordVideo) return;
    this.retake();
    this.camera.mode = mode;
    this.cameraNote = '';
    this.cameraError = '';
    await this.startStream();
  },

  async flipCamera() {
    if (this.camera?.recording) return;
    this.camera.facing = this.camera.facing === 'user' ? 'environment' : 'user';
    await this.startStream();
  },

  cycleTimer() {
    const timers = camera.TIMERS;
    this.camera.timer = timers[(timers.indexOf(this.camera.timer) + 1) % timers.length];
  },

  /** The shutter: counts down if the timer is set, then shoots. */
  async shutter() {
    if (this.camera?.recording) { await this.stopRecording(); return; }
    if (!this.camera || this.camera.countdown || this.camera.shot) return;
    for (let left = this.camera.timer; left > 0; left--) {
      this.camera.countdown = left;
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (!this.camera) return;   // closed mid-countdown
    }
    this.camera.countdown = 0;
    if (this.camera.mode === 'video') this.startRecording();
    else await this.snap();
  },

  startRecording() {
    let recorder;
    try {
      recorder = camera.record(cameraStream);
    } catch (error) {
      this.cameraError = error.message ?? String(error);
      return;
    }
    cameraRecorder = recorder;
    this.camera.recording = true;
    this.camera.elapsed = 0;
    const started = Date.now();
    clearInterval(cameraTicker);
    cameraTicker = setInterval(() => {
      if (this.camera) this.camera.elapsed = Math.min(camera.VIDEO_MAX_S, Math.floor((Date.now() - started) / 1000));
    }, 250);

    // However it ends — the shutter, or the limit — the clip lands as the shot.
    recorder.done.then((blob) => {
      if (cameraRecorder !== recorder || !this.camera) return;   // closed mid-clip: thrown away
      this.camera.shot = { blob, url: URL.createObjectURL(blob), kind: 'video' };
    }).catch((error) => {
      if (cameraRecorder === recorder && this.camera) this.cameraError = error.message ?? String(error);
    }).finally(() => {
      if (cameraRecorder !== recorder) return;
      cameraRecorder = null;
      clearInterval(cameraTicker);
      if (this.camera) this.camera.recording = false;
    });
  },

  async stopRecording() {
    const recorder = cameraRecorder;
    if (!recorder) return;
    try { await recorder.stop(); } catch { /* reported by startRecording's handler */ }
    await Promise.resolve();
  },

  /** "0:07 / 0:15" while recording. */
  get cameraClock() {
    const s = this.camera?.elapsed ?? 0;
    return `0:${String(s).padStart(2, '0')} / 0:${String(camera.VIDEO_MAX_S).padStart(2, '0')}`;
  },

  async snap() {
    let blob;
    try {
      blob = await camera.still(cameraStream, this.viewfinder());
    } catch (error) {
      this.cameraError = error.message ?? String(error);
      return;
    }
    if (!this.camera) return;   // closed while the still was coming
    this.camera.shot = { blob, url: URL.createObjectURL(blob) };
  },

  /** Throw the frozen shot away and go back to the viewfinder. */
  retake() {
    if (this.camera?.shot) URL.revokeObjectURL(this.camera.shot.url);
    if (this.camera) this.camera.shot = null;
  },

  /** Tapping a pose under the frozen shot is what saves it. */
  async keepShot(pose) {
    const blob = this.camera?.shot?.blob;
    if (!blob || this.camera.purpose !== 'progress') return;
    const { together } = this.camera;
    this.retake();
    this.cameraSaving++;
    try {
      await progress.addPhoto({ file: blob, takenOn: food.toDateOnly(new Date()), pose, note: '', together, ownerEmail: this.email });
      await Alpine.store('data').refresh();
      Alpine.store('ui').flash(`${together ? 'Together, ' : ''}${pose} saved`);
    } catch (error) {
      Alpine.store('ui').flash(describeError(error) || 'Could not save the photo');
    } finally {
      this.cameraSaving--;
    }
  },

  /**
   * The frozen shot goes into the message box, and the camera closes back onto
   * the conversation. Nothing is sent yet: a caption can still be added, and
   * the × on the pending photo still throws it away. The bytes exist only in
   * this page until Send, never as a file on the phone.
   */
  useChatShot() {
    const shot = this.camera?.shot;
    if (!shot || this.camera.purpose !== 'chat') return;
    this.camera.shot = null;        // handed over, so closeCamera doesn't revoke its URL
    this.closeCamera();
    if (!this.chatOpen) { URL.revokeObjectURL(shot.url); return; }
    this.clearChatPhoto();
    this.chatPhoto = { file: shot.blob, url: shot.url, kind: shot.kind ?? 'photo' };
  },

  closeCamera() {
    // A clip still recording is thrown away, never handed over.
    const recorder = cameraRecorder;
    cameraRecorder = null;
    clearInterval(cameraTicker);
    if (recorder) Promise.resolve(recorder.stop()).catch(() => {});
    this.retake();
    camera.close(cameraStream);
    cameraStream = null;
    this.camera = null;
    this.cameraError = '';
    this.cameraDetail = '';
    this.cameraNote = '';
  },

  /** No camera in the page, or it was refused: the phone's camera app and the save sheet, as before. */
  usePhoneCamera() {
    this.phoneCameraTogether = Boolean(this.camera?.together);
    this.closeCamera();
    this.pickerHeld = true;
    document.getElementById?.('pp-camera')?.click?.();
  },

  pickPhoto(event) {
    this.pickerHeld = false;
    const together = event.target.id === 'pp-camera' && this.phoneCameraTogether;
    this.phoneCameraTogether = false;
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    this.photoFile = file;
    this.photoDraft = { takenOn: food.toDateOnly(new Date()), pose: 'front', note: '', together };
    this.addingPhoto = true;
  },


  async savePhoto() {
    if (this.photoBusy) return;
    this.photoBusy = true;
    try {
      await progress.addPhoto({
        file: this.photoFile,
        takenOn: this.photoDraft.takenOn,
        pose: this.photoDraft.pose,
        note: this.photoDraft.note.trim(),
        together: this.photoDraft.together,
        ownerEmail: this.email,
      });
      this.addingPhoto = false;
      this.photoFile = null;
      await Alpine.store('data').refresh();
      Alpine.store('ui').flash('Photo saved');
    } catch (error) {
      Alpine.store('ui').flash(describeError(error) || 'Could not save the photo');
    } finally {
      this.photoBusy = false;
    }
  },

  /** Saved on change, like every other field in the app. Own photos only. */
  async editPhoto(fields) {
    const saved = await progress.updatePhoto(this.viewingPhoto, fields);
    this.viewingPhoto = saved;
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash('Photo updated');
  },

  async deletePhoto(p) {
    if (!confirm('Delete this photo? This cannot be undone.')) return;
    await progress.removePhoto(p);
    this.viewingPhoto = null;
    await Alpine.store('data').refresh();
    Alpine.store('ui').flash('Photo deleted');
  },

  /** In compare mode a tap selects; outside it, a tap opens the viewer. */
  tapPhoto(p) {
    if (!this.compareMode) { this.viewingPhoto = p; return; }

    if (this.compareSel.includes(p.id)) {
      this.compareSel = this.compareSel.filter((id) => id !== p.id);
      return;
    }
    this.compareSel = [...this.compareSel, p.id].slice(-2);
    if (this.compareSel.length === 2) {
      // Older on the left, the way before/after reads.
      const pair = this.compareSel
        .map((id) => this.photos.find((x) => x.id === id))
        .filter(Boolean)
        .sort((a, b) => (a.taken_on < b.taken_on ? -1 : 1));
      this.comparing = pair;
    }
  },

  closeCompare() {
    this.comparing = null;
    this.compareSel = [];
    this.compareMode = false;
  },

  // ---- messages ----------------------------------------------------------------
  //
  // The conversation lives behind the same PIN: it opens only from the unlocked
  // section, and relockPhotos() closes it, so hiding the app or tapping Lock
  // takes it off the screen along with the photos.

  chatOpen: false,
  chatText: '',
  chatPhoto: null,     // { file, url } waiting in the composer
  chatBusy: false,
  chatReadAt: null,
  chatViewing: null,   // the message open full screen (photos)
  chatUrls: {},
  chatUrlQueue: new Set(),
  chatUrlFailed: {},   // message id → why its photo wouldn't load; a tap retries
  stopChatListen: null,
  chatReactionBar: messages.REACTIONS,
  chatTimeFor: null,   // id of the message whose time a tap is showing
  chatMenu: null,      // the message a long-press lifted: reactions, Copy, Unsend
  chatRevealed: null,  // what a held finger is uncovering: a message id, 'pending' or 'viewer'
  viewerZoom: { scale: 1, x: 0, y: 0 },  // the full-screen photo's pinch and pan
  viewerMaxZoom: 4,
  viewerDoubleTapZoom: 2.5,
  viewerSwipePx: 80,   // how far down a swipe goes to close it
  _viewerPts: null,    // fingers on the full-screen photo, by pointer id
  _viewerGesture: null,
  _viewerTap: null,
  chatTheyType: false,
  chatTyping: null,    // the typing channel while the conversation is open
  _press: null,        // the gesture in progress on a bubble
  _lastTap: null,      // { id, at } for double-tap

  get chatThread() {
    return messages.thread(this.data.messages);
  },

  /** The thread with day/time markers and each bubble's place in its run. */
  get chatItems() {
    return messages.layout(this.data.messages);
  },

  chatReactions(m) {
    return messages.reactionsFor(this.data.messageReactions, m.id);
  },

  chatReactedBy(r) {
    return r.owner_email?.toLowerCase() === this.me.toLowerCase();
  },

  async chatReact(m, emoji) {
    this.chatMenu = null;
    await messages.react({ reactions: this.data.messageReactions, messageId: m.id, emoji, ownerEmail: this.me });
    await Alpine.store('data').refreshCore();
  },

  // ---- gestures on a bubble ---------------------------------------------------
  //
  // One press decides what it was when it ends or times out, so tap, double-tap
  // and hold never fight. A held photo is uncovered for as long as the finger
  // stays down; a held text bubble opens the reactions. Moving the finger is a
  // scroll, which cancels the lot.

  /** How long a press must last to count as a hold. */
  holdMs: 420,
  /** A photo starts uncovering sooner than a hold, so it doesn't feel sticky. */
  revealMs: 150,
  doubleTapMs: 300,

  /** `part` is 'photo' or 'text': a caption under a photo behaves as text. */
  chatPressStart(m, event, part = 'text') {
    clearTimeout(this._press?.timer);
    const photo = part === 'photo';
    this._press = {
      id: m.id, part, x: event?.clientX ?? 0, y: event?.clientY ?? 0, held: false,
      timer: setTimeout(() => {
        if (this._press?.id !== m.id) return;
        this._press.held = true;
        if (photo) this.chatRevealed = m.id;
        else this.chatMenu = m;
      }, photo ? this.revealMs : this.holdMs),
    };
  },

  chatPressMove(event) {
    if (!this._press) return;
    const dx = (event?.clientX ?? 0) - this._press.x;
    const dy = (event?.clientY ?? 0) - this._press.y;
    if (Math.hypot(dx, dy) > 10) this.chatPressCancel();
  },

  chatPressCancel() {
    clearTimeout(this._press?.timer);
    this._press = null;
    this.chatRevealed = null;
  },

  chatPressEnd(m) {
    const press = this._press;
    clearTimeout(press?.timer);
    this._press = null;
    this.chatRevealed = null;
    if (!press || press.id !== m.id || press.held) return;
    const photo = press.part === 'photo';

    const now = Date.now();
    const last = this._lastTap;
    if (last?.id === m.id && now - last.at < this.doubleTapMs) {
      clearTimeout(last.timer);
      this._lastTap = null;
      this.chatReact(m, messages.REACTIONS[0]);
      return;
    }
    clearTimeout(last?.timer);
    this._lastTap = {
      id: m.id, at: now,
      timer: setTimeout(() => {
        this._lastTap = null;
        if (photo && this.chatUrlFailed[m.id]) this.chatRetryPhoto(m);
        else if (photo) this.chatViewing = m;
        else this.chatTimeFor = this.chatTimeFor === m.id ? null : m.id;
      }, this.doubleTapMs),
    };
  },

  /** A clip in the thread or full screen plays only while it is uncovered. */
  chatPlay(el, on) {
    if (!el) return;
    if (!on) { el.pause?.(); return; }
    el.muted = false;
    Promise.resolve(el.play?.()).catch(() => {
      // Sound needs a direct tap on some phones; play it silent rather than not at all.
      el.muted = true;
      Promise.resolve(el.play?.()).catch(() => {});
    });
  },

  chatIsVideo(m) {
    if (m?.enc) return /^video\//.test(this.chatOpened[m.id]?.media ?? '');
    return messages.isVideo(m?.photo_path);
  },

  /** A message's text: as stored, or unlocked if it is sealed. */
  chatBody(m) {
    if (!m?.enc) return m?.body ?? '';
    const opened = this.chatOpened[m.id];
    if (!opened) return '';
    return opened.failed ? '🔒 This message can’t be unlocked on this phone.' : (opened.text ?? '');
  },

  /** Hold on the pending photo: uncovered until let go. */
  chatHold(what) { this.chatRevealed = what; },
  chatRelease() { this.chatRevealed = null; },

  // ---- the full-screen photo ----------------------------------------------------
  //
  // A tap uncovers it and it stays uncovered; another tap covers it again.
  // Pinch zooms, one finger moves it around while zoomed, a double tap jumps
  // in and back out, and a swipe down closes it when not zoomed. Every gesture
  // is Plates' own: the photo cancels the phone's, whose long press lifted the
  // picture and dragged it around.

  /** Opening, closing, or leaving Plates: covered, and back to fitting the screen. */
  viewerReset() {
    clearTimeout(this._viewerTap?.timer);
    this._viewerTap = null;
    this._viewerPts = new Map();
    this._viewerGesture = null;
    this.viewerZoom = { scale: 1, x: 0, y: 0 };
    if (this.chatRevealed === 'viewer') this.chatRevealed = null;
  },

  get viewerStyle() {
    const { scale, x, y } = this.viewerZoom;
    return scale === 1 && !x && !y ? '' : `transform: translate(${x}px, ${y}px) scale(${scale})`;
  },

  /** Keeps a zoomed photo's edges from coming in past the frame's. */
  viewerClamp(zoom, box) {
    const maxX = ((zoom.scale - 1) * (box?.w ?? 0)) / 2;
    const maxY = ((zoom.scale - 1) * (box?.h ?? 0)) / 2;
    const clamp = (v, m) => Math.min(m, Math.max(-m, v));
    return { scale: zoom.scale, x: clamp(zoom.x, maxX), y: clamp(zoom.y, maxY) };
  },

  viewerDown(event) {
    const el = event?.currentTarget;
    this._viewerPts ??= new Map();
    this._viewerPts.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const r = el?.getBoundingClientRect?.();
    const box = { w: r?.width ?? 0, h: r?.height ?? 0, left: r?.left ?? 0, top: r?.top ?? 0 };
    const pts = [...this._viewerPts.values()];
    if (pts.length === 1) {
      this._viewerGesture = { kind: 'one', x0: pts[0].x, y0: pts[0].y, moved: false, from: { ...this.viewerZoom }, box };
    } else if (pts.length === 2) {
      const [a, b] = pts;
      this._viewerGesture = {
        kind: 'pinch', box, from: { ...this.viewerZoom },
        dist0: Math.hypot(b.x - a.x, b.y - a.y) || 1,
        mid0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      };
    }
  },

  viewerMove(event) {
    if (!this._viewerPts?.has(event.pointerId)) return;
    this._viewerPts.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const g = this._viewerGesture;
    if (!g) return;
    const pts = [...this._viewerPts.values()];
    if (g.kind === 'pinch' && pts.length >= 2) {
      const [a, b] = pts;
      const scale = Math.min(this.viewerMaxZoom, Math.max(1, g.from.scale * (Math.hypot(b.x - a.x, b.y - a.y) / g.dist0)));
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      this.viewerZoom = this.viewerClamp({ scale, x: g.from.x + mid.x - g.mid0.x, y: g.from.y + mid.y - g.mid0.y }, g.box);
      return;
    }
    if (g.kind !== 'one') return;
    const dx = event.clientX - g.x0;
    const dy = event.clientY - g.y0;
    if (Math.hypot(dx, dy) > 10) g.moved = true;
    if (g.from.scale > 1) {
      this.viewerZoom = this.viewerClamp({ scale: g.from.scale, x: g.from.x + dx, y: g.from.y + dy }, g.box);
    }
  },

  viewerUp(event, cancelled = false) {
    const g = this._viewerGesture;
    const point = this._viewerPts?.get(event.pointerId);
    this._viewerPts?.delete(event.pointerId);
    if (!g) return;
    if (g.kind === 'pinch') {
      // The finger left on the glass carries on as a move, not as a tap.
      if (this._viewerPts.size === 0) this._viewerGesture = null;
      else {
        const [rest] = [...this._viewerPts.values()];
        this._viewerGesture = { kind: 'one', x0: rest.x, y0: rest.y, moved: true, from: { ...this.viewerZoom }, box: g.box };
      }
      return;
    }
    this._viewerGesture = null;
    if (cancelled || !point) return;
    const dx = point.x - g.x0;
    const dy = point.y - g.y0;
    if (g.from.scale === 1 && dy >= this.viewerSwipePx && dy > Math.abs(dx)) {
      this.chatViewing = null;
      this.viewerReset();
      return;
    }
    if (!g.moved) this.viewerTap(point, g.box);
  },

  viewerTap(point, box) {
    const now = Date.now();
    const last = this._viewerTap;
    if (last && now - last.at < this.doubleTapMs) {
      clearTimeout(last.timer);
      this._viewerTap = null;
      // In to where the finger is, or back out to fit.
      if (this.viewerZoom.scale > 1) this.viewerZoom = { scale: 1, x: 0, y: 0 };
      else {
        const s = this.viewerDoubleTapZoom;
        const cx = (box?.w ?? 0) / 2;
        const cy = (box?.h ?? 0) / 2;
        this.viewerZoom = this.viewerClamp({ scale: s, x: (cx - (point.x - (box?.left ?? 0))) * (s - 1), y: (cy - (point.y - (box?.top ?? 0))) * (s - 1) }, box);
      }
      this.chatRevealed = 'viewer';
      return;
    }
    clearTimeout(last?.timer);
    if (this.chatRevealed !== 'viewer') {
      // Uncovering can't wait: a second tap only zooms what is already showing.
      this.chatRevealed = 'viewer';
      this._viewerTap = { at: now, timer: null };
      return;
    }
    // Covering waits a beat, in case this is the first of a double tap.
    this._viewerTap = {
      at: now,
      timer: setTimeout(() => {
        this._viewerTap = null;
        this.chatRevealed = null;
        this.viewerZoom = { scale: 1, x: 0, y: 0 };
      }, this.doubleTapMs),
    };
  },

  async chatCopy(m) {
    this.chatMenu = null;
    try {
      await navigator.clipboard.writeText(this.chatBody(m) ?? '');
      Alpine.store('ui').flash('Copied');
    } catch {
      Alpine.store('ui').flash('Could not copy');
    }
  },

  chatClock(m) { return messages.clockLabel(m.sent_at); },

  /** Grow the message box with its text, up to about six lines. */
  chatGrow(el) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 148)}px`;
  },

  chatInput(event) {
    this.chatGrow(event?.target);
    if (this.chatText.trim()) this.chatTyping?.typing();
    else this.chatTyping?.stopped();
  },

  /** Enter sends on a keyboard; on a phone it is a new line, and Send sends. */
  chatKey(event) {
    if (event.key !== 'Enter' || event.shiftKey) return;
    if (globalThis.matchMedia?.('(pointer: coarse)')?.matches) return;
    event.preventDefault();
    this.sendChat();
  },

  get chatUnread() {
    return messages.unreadCount(this.data.messages, this.me, this.chatReadAt);
  },

  get chatPartner() {
    return messages.partnerFor(Alpine.store('auth').members, this.me);
  },

  // ---- end-to-end encryption ------------------------------------------------------
  //
  // `chatCrypto` is where this phone stands:
  //   checking      looking up keys
  //   setup         I have no key yet: make one, save the chat key
  //   saved-check   made; the chat key is still on screen until I say it's saved
  //   unlock        I have a key, this phone doesn't: let the manager fill it in
  //   waiting       the other person hasn't set up, so there's no one to lock for
  //   needs-network offline on a phone that has never been unlocked
  //   ready         sealing and opening
  // Sending is only offered when ready, so nothing goes out unlocked by mistake.

  chatCrypto: 'checking',
  chatNewKey: '',        // the chat key being set up, in memory until it's saved
  chatKeyEntry: '',      // what the password manager filled in, to unlock
  chatCryptoBusy: false,
  chatCryptoError: '',
  chatPartnerChanged: false,
  chatPartnerVerified: false,
  chatSafety: '',        // the safety code while its sheet is open
  chatOpened: {},        // message id → { text, media } | { failed: true }

  async loadChatCrypto() {
    const me = this.me.toLowerCase();
    const partner = this.chatPartner?.email?.toLowerCase();
    if (!partner) return;
    this.chatCryptoError = '';

    chatIdentity = await e2ee.savedIdentity();
    if (chatIdentity && chatIdentity.email !== me) chatIdentity = null;   // someone else's, on a shared phone

    let server = null;
    try { server = await e2ee.fetchPublicKeys([me, partner]); } catch { server = null; }

    if (server) {
      const mine = server[me];
      if (!mine) {
        chatIdentity = null;
        if (this.chatCrypto !== 'setup') this.chatNewKey = e2ee.newChatKey();
        this.chatCrypto = 'setup';
        return;
      }
      if (!chatIdentity || chatIdentity.keyId !== mine.keyId) {
        chatIdentity = null;
        this.chatCrypto = 'unlock';
        return;
      }
      if (server[partner]) {
        const changed = await e2ee.keepPartner(partner, server[partner]);
        if (changed) { this.chatPartnerChanged = true; chatPairs.clear(); }
      }
    } else if (!chatIdentity) {
      this.chatCrypto = 'needs-network';
      return;
    }

    const known = await e2ee.savedPartner();
    if (!known || known.email !== partner) { this.chatCrypto = 'waiting'; return; }
    this.chatPartnerVerified = Boolean(known.verified);
    this.chatCrypto = 'ready';
    this.chatUnlockPending();
    this.chatResealPast();
  },

  /**
   * Once encryption is ready, lock what I sent before it was: the server should
   * hold nothing readable. Quiet and best-effort — a failure leaves those rows
   * as they were and tries again the next time Messages opens.
   */
  chatResealing: false,
  async chatResealPast() {
    if (this.chatResealing || this.chatCrypto !== 'ready') return;
    this.chatResealing = true;
    try {
      const n = await messages.resealPast({
        rows: snapshot().messages ?? [],
        ownerEmail: this.me,
        lock: await this.chatLock(),
      });
      if (n) {
        await Alpine.store('data').refresh();
        this.chatUnlockPending();
        Alpine.store('ui').flash(`${n === 1 ? '1 earlier message' : `${n} earlier messages`} now encrypted`);
      }
    } catch (error) {
      console.warn('Encrypting earlier messages:', error);
    } finally {
      this.chatResealing = false;
    }
  },

  /**
   * Make my keys and put them on the server. Submitting the form is also what
   * makes the password manager offer to save the chat key; the submit itself
   * goes nowhere. The key stays on screen until I confirm it is saved.
   */
  async setUpChatCrypto() {
    if (this.chatCryptoBusy || !this.chatNewKey) return;
    this.chatCryptoBusy = true;
    this.chatCryptoError = '';
    try {
      const me = this.me.toLowerCase();
      const identity = await e2ee.createIdentity(this.chatNewKey);
      await e2ee.publish(me, identity);
      await e2ee.keepIdentity(me, identity);
      chatIdentity = { email: me, ...identity };
      this.chatCrypto = 'saved-check';
    } catch (error) {
      this.chatCryptoError = describeError(error) || 'Could not turn on encryption — are you online?';
    } finally {
      this.chatCryptoBusy = false;
    }
  },

  async chatKeySaved() {
    this.chatNewKey = '';
    this.chatCrypto = 'checking';
    await this.loadChatCrypto();
  },

  async copyChatKey() {
    try {
      await navigator.clipboard.writeText(this.chatNewKey);
      Alpine.store('ui').flash(`Copied. Save it as the password of “${e2ee.KEY_LABEL}”.`);
    } catch {
      Alpine.store('ui').flash('Could not copy');
    }
  },

  /** A new phone: the password manager fills the chat key, which opens my locked private key. */
  async unlockChatCrypto() {
    if (this.chatCryptoBusy) return;
    this.chatCryptoBusy = true;
    this.chatCryptoError = '';
    const entered = this.chatKeyEntry;
    this.chatKeyEntry = '';
    try {
      const me = this.me.toLowerCase();
      const vault = await e2ee.fetchVault(me);
      if (!vault) { this.chatCrypto = 'checking'; await this.loadChatCrypto(); return; }
      const privateKey = await e2ee.unlockIdentity(vault, entered);
      const mine = (await e2ee.fetchPublicKeys([me]))[me];
      await e2ee.keepIdentity(me, { keyId: vault.keyId, publicKey: mine.publicKey, privateKey });
      this.chatCrypto = 'checking';
      await this.loadChatCrypto();
    } catch (error) {
      this.chatCryptoError = describeError(error) || 'Could not unlock — are you online?';
    } finally {
      this.chatCryptoBusy = false;
    }
  },

  /** Lost the chat key everywhere: a new one. What the old one locked stays locked. */
  startChatCryptoOver() {
    if (!confirm('Make a new chat key? Messages locked with the old one can’t be opened again on any phone.')) return;
    this.chatNewKey = e2ee.newChatKey();
    this.chatCryptoError = '';
    this.chatCrypto = 'setup';
  },

  async showSafetyCode() {
    const partner = await e2ee.savedPartner();
    if (!chatIdentity || !partner) return;
    this.chatSafety = await e2ee.safetyCode(chatIdentity.publicKey, partner.publicKey);
  },

  async confirmSafetyCode() {
    await e2ee.markVerified();
    this.chatPartnerVerified = true;
    this.chatPartnerChanged = false;
    this.chatSafety = '';
  },

  /** The pair key for a sealed row: mine with whichever of their keys it names. */
  async chatPairFor(enc) {
    if (!chatIdentity || !enc) return null;
    const mine = chatIdentity.keyId;
    const theirs = enc.from === mine ? enc.to : enc.to === mine ? enc.from : null;
    if (!theirs) return null;   // locked for a key this phone doesn't have
    if (!chatPairs.has(theirs)) {
      const publicKey = await e2ee.partnerKey(theirs);
      if (!publicKey) return null;
      chatPairs.set(theirs, await e2ee.pairKey(chatIdentity.privateKey, publicKey));
    }
    return chatPairs.get(theirs);
  },

  /** What sending passes to messages.js: seal with the current pair key. */
  async chatLock() {
    if (this.chatCrypto !== 'ready' || !chatIdentity) throw new Error('Encryption isn’t set up on this phone yet.');
    const partner = await e2ee.savedPartner();
    const ids = { from: chatIdentity.keyId, to: partner.keyId };
    const pair = await this.chatPairFor(ids);
    if (!pair) throw new Error('Could not lock for the other person’s key.');
    return (content) => e2ee.seal(pair, content, ids);
  },

  /** Unlock any sealed rows not yet opened. Text lives only in memory. */
  async chatUnlockPending() {
    if (this.chatCrypto !== 'ready') return;
    for (const m of this.chatThread) {
      if (!m.enc || this.chatOpened[m.id]) continue;
      let opened;
      try {
        const pair = await this.chatPairFor(m.enc);
        opened = pair ? await e2ee.open(pair, m) : { failed: true };
      } catch {
        opened = { failed: true };
      }
      if (!this.chatOpen) return;
      this.chatOpened = { ...this.chatOpened, [m.id]: opened };
    }
  },

  /** A message's file, unlocked if sealed. */
  async chatFile(m) {
    const stored = await messages.photoBlob(m.photo_path);
    if (!m.enc) return stored;
    const pair = await this.chatPairFor(m.enc);
    if (!pair) throw new Error('Locked for another key');
    const opened = this.chatOpened[m.id] ?? await e2ee.open(pair, m);
    return e2ee.openFile(pair, m, stored, opened.media);
  },

  openChat() {
    if (this.photosLocked || !this.chatPartner) return;
    this.chatOpen = true;
    this.chatCrypto = 'checking';
    this.loadChatCrypto().catch((error) => {
      this.chatCryptoError = describeError(error) || 'Could not check encryption';
    });
    this.stopChatListen?.();
    this.stopChatListen = messages.listen(() => Alpine.store('data').refreshCore());
    this.chatTyping?.close();
    this.chatTyping = messages.typingChannel({
      myEmail: this.me,
      partnerEmail: this.chatPartner.email,
      onChange: (on) => { this.chatTheyType = on; },
    });
    // The other person's unsends arrive as tombstones; their photos go too.
    messages.purgeUnsent().catch(() => {});
  },

  closeChat() {
    this.chatReturnTo = null;
    chatFollow?.disconnect();
    chatFollow = null;
    this.stopChatListen?.();
    this.stopChatListen = null;
    this.chatTyping?.close();
    this.chatTyping = null;
    this.chatTheyType = false;
    this.chatPressCancel();
    clearTimeout(this._lastTap?.timer);
    this._lastTap = null;
    this.chatMenu = null;
    this.chatTimeFor = null;
    this.chatOpen = false;
    this.chatViewing = null;
    this.chatText = '';
    // Keys and unlocked text leave memory with the conversation.
    chatIdentity = null;
    chatPairs.clear();
    this.chatOpened = {};
    this.chatNewKey = '';
    this.chatKeyEntry = '';
    this.chatSafety = '';
    this.chatPartnerChanged = false;
    this.clearChatPhoto();
    for (const url of Object.values(this.chatUrls)) URL.revokeObjectURL(url);
    this.chatUrls = {};
    this.chatUrlQueue.clear();
    this.chatUrlFailed = {};
  },

  /** Run from an x-effect on the open conversation: whatever is on screen has been seen. */
  async chatSeen() {
    const rows = this.chatThread;
    if (!this.chatOpen) return;
    this.chatUnlockPending();
    this.chatReadAt = await messages.markRead(rows);
    Alpine.store('ui').messagesReadAt = this.chatReadAt;
    await this.$nextTick?.();
    this.chatToEnd();
  },

  /**
   * The list scrolled to its very end, bottom padding included. scrollIntoView
   * on a marker stopped short by that padding, and scrolled the page behind too.
   */
  chatToEnd() {
    const list = this.$refs?.chatList;
    if (list) list.scrollTop = list.scrollHeight;
  },

  /**
   * Keeps the newest message in view while the list changes size under it:
   * the keyboard coming up shrinks it, a photo loading makes it taller. Not
   * once you have scrolled up to read.
   */
  followChatEnd(list) {
    let pinned = true;
    list.addEventListener('scroll', () => {
      pinned = list.scrollHeight - list.scrollTop - list.clientHeight <= CHAT_END_SLACK;
    }, { passive: true });
    const follow = () => { if (pinned) list.scrollTop = list.scrollHeight; };
    chatFollow?.disconnect();
    chatFollow = new ResizeObserver(follow);
    chatFollow.observe(list);
    list.addEventListener('load', follow, true);             // img: load does not bubble, so capture
    list.addEventListener('loadedmetadata', follow, true);   // video
  },

  chatMine(m) {
    return m.owner_email?.toLowerCase() === this.me.toLowerCase();
  },

  chatTime(m) {
    const at = new Date(m.sent_at);
    const today = food.toDateOnly(new Date()) === food.toDateOnly(at);
    return at.toLocaleString(undefined, today
      ? { hour: 'numeric', minute: '2-digit' }
      : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  },

  chatPhotoUrl(m) {
    if (!m.photo_path) return '';
    const known = this.chatUrls[m.id];
    if (known) return known;

    if (!this.chatUrlQueue.has(m.id)) {
      this.chatUrlQueue.add(m.id);
      this.chatFile(m)
        .then((blob) => {
          if (!this.chatOpen) return; // closed or relocked while downloading
          this.chatUrls = { ...this.chatUrls, [m.id]: URL.createObjectURL(blob) };
        })
        // A photo that won't load says so and waits for a tap to try again.
        // It stays in the queue meanwhile: retrying on every render would loop.
        // This used to drop the error, and the empty box had no height, so a
        // failed photo simply wasn't there.
        .catch((error) => {
          console.warn('Message photo would not load', m.photo_path, error);
          if (!this.chatOpen) { this.chatUrlQueue.delete(m.id); return; }
          this.chatUrlFailed = { ...this.chatUrlFailed, [m.id]: describeError(error) || error?.message || 'Unknown error' };
        });
    }
    return '';
  },

  /** 'ready', 'loading' or 'failed', for the photo box's placeholder. */
  chatPhotoState(m) {
    if (this.chatUrls[m.id]) return 'ready';
    return this.chatUrlFailed[m.id] ? 'failed' : 'loading';
  },

  chatRetryPhoto(m) {
    const { [m.id]: _was, ...rest } = this.chatUrlFailed;
    this.chatUrlFailed = rest;
    this.chatUrlQueue.delete(m.id);
    this.chatPhotoUrl(m);
  },

  pickChatPhoto(event) {
    this.pickerHeld = false;
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !this.chatOpen) return;
    this.clearChatPhoto();
    this.chatPhoto = { file, url: URL.createObjectURL(file) };
  },

  clearChatPhoto() {
    if (this.chatPhoto?.url) URL.revokeObjectURL(this.chatPhoto.url);
    this.chatPhoto = null;
  },

  async sendChat() {
    if (this.chatBusy) return;
    const recipientEmail = this.chatPartner?.email;
    const text = this.chatText.trim();
    if (!text && !this.chatPhoto) return;

    this.chatBusy = true;
    try {
      const lock = await this.chatLock();
      if (this.chatPhoto?.kind === 'video') {
        await messages.sendVideo({ blob: this.chatPhoto.file, text, ownerEmail: this.me, recipientEmail, lock });
        this.clearChatPhoto();
      } else if (this.chatPhoto) {
        await messages.sendPhoto({ file: this.chatPhoto.file, text, ownerEmail: this.me, recipientEmail, lock });
        this.clearChatPhoto();
      } else {
        await messages.sendText({ text, ownerEmail: this.me, recipientEmail, lock });
      }
      this.chatText = '';
      this.chatTyping?.stopped();
      this.chatGrow(this.$refs?.chatBox);
      await Alpine.store('data').refreshCore();
    } catch (error) {
      Alpine.store('ui').flash(describeError(error) || 'Could not send');
    } finally {
      this.chatBusy = false;
    }
  },

  async unsendChat(m) {
    this.chatMenu = null;
    if (!confirm('Unsend this? It disappears for both of you.')) return;
    await messages.unsend(m);
    this.chatViewing = null;
    if (this.chatUrls[m.id]) URL.revokeObjectURL(this.chatUrls[m.id]);
    const { [m.id]: _gone, ...rest } = this.chatUrls;
    this.chatUrls = rest;
    await Alpine.store('data').refreshCore();
    Alpine.store('ui').flash('Unsent');
  },
}));

// The offline shell. Registered after the app is up so it never delays first
// paint, and skipped in dev-by-file-protocol where it can't work anyway.
if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((e) => {
      console.warn('Service worker registration failed:', e.message);
    });
  });
  // A reminder tapped while the app was already open (sw.js).
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data === 'open-reminders') Alpine.store('ui').openLink('#reminders');
  });
}

// Hand off from the static boot screen once the real shell is mounted.
document.addEventListener('alpine:initialized', () => {
  const boot = document.getElementById('boot');
  if (!boot) return;
  boot.classList.add('is-done');
  setTimeout(() => boot.remove(), 200);
});

/** How near the end of the conversation still counts as at the end, px. */
const CHAT_END_SLACK = 40;

/** A field that brings up a keyboard has focus. */
const typing = () =>
  document.activeElement?.matches?.('input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=range]), textarea') ?? false;

/**
 * Publish how much of the screen the on-screen keyboard is covering.
 *
 * A sheet sits at the bottom, which is exactly where the keyboard opens. The
 * keyboard resizes the *visual* viewport and leaves the layout viewport alone,
 * so `vh` — and a `position: fixed` backdrop — never learn about it, and a sheet
 * you are typing into ends up behind the thing you are typing on.
 *
 * visualViewport is the only thing that does know. The bottom inset is whatever
 * the layout viewport has that the visual one does not, once the browser's own
 * scroll to reveal the focused field is accounted for; the backdrop pads by it
 * and the sheet, sized as a percentage of that backdrop, shortens to match.
 *
 * No feature detection beyond the null check: browsers without visualViewport
 * leave the property at its 0px fallback and behave exactly as before.
 */
function trackKeyboardInset() {
  const vv = window.visualViewport;
  if (!vv) return;

  const root = document.documentElement;
  const touch = window.matchMedia?.('(pointer: coarse)');
  const keyboardUp = keyboardWatch();
  const apply = () => {
    const covered = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    root.style.setProperty('--keyboard-inset', `${covered}px`);
    // iOS pans the visual viewport up to reveal the field; the backdrop pads its
    // top by the same amount so a full-height sheet starts where the screen does.
    root.style.setProperty('--viewport-top', `${Math.max(0, Math.round(vv.offsetTop))}px`);
    // Search sheets give the list every pixel while the keyboard is up, and the
    // tab bar steps aside; see .keyboard-up in pages.css and keyboard.js.
    root.classList.toggle('keyboard-up', keyboardUp({
      covered,
      width: window.innerWidth,
      height: window.innerHeight,
      touch: Boolean(touch?.matches),
      typing: typing(),
    }));
  };

  vv.addEventListener('resize', apply);
  // The browser scrolls the visual viewport to bring a focused field into view;
  // without this the inset is right only while nothing has moved.
  vv.addEventListener('scroll', apply);

  // iOS reports the keyboard through visualViewport late — and sometimes not at
  // all until the opening animation has settled. Focus changes are the real
  // signal that a keyboard is coming or going, so re-measure on those, after
  // the settle; see focusSettler for why not straight away when leaving a field.
  const settle = focusSettler(apply);
  document.addEventListener('focusin', settle);
  document.addEventListener('focusout', settle);
  window.addEventListener('resize', apply);

  apply();
}

/**
 * Swipe sideways to move between tabs — and, on the readout card, between days.
 *
 * The card is the exception because the arrows either side of it already mean
 * "another day". A sideways drag starting there should agree with them rather
 * than leave the screen entirely.
 *
 * Bound once on the document rather than per page, because two of the three tabs
 * are x-if and are not in the DOM to be bound until you are already looking at
 * them.
 *
 * Touch only. A sideways drag with a mouse is how text gets selected, and a
 * pointer device has the tab bar one click away.
 *
 * What moves under the finger is damped rather than pinned to it. A true
 * carousel would need all three tabs mounted side by side, and Train and Stats
 * are deliberately x-if so their getters do not recompute through an entire
 * workout — see the two-counter note above `snapshot`. Damping keeps the gesture
 * physical without paying for that.
 */
function swipeNav() {
  const TABS = ['today', 'plan', 'train', 'stats'];
  const DISTANCE = 60;    // px before a drag counts as a swipe
  const SLOPE = 1.2;      // and how much more sideways than up-and-down it must be
  const DECIDE = 8;       // px before there is enough of a gesture to judge
  const DAMP = .35;       // how far what you are dragging actually travels

  /* Anything that already means something by a sideways drag, or that changing
     what is on screen underneath would interrupt. A sheet's backdrop covers the
     screen, so matching it is also what stops a swipe behind an open sheet. */
  const CLAIMED = '.sheet-backdrop, .log-panel, .row-swipe, .grip, input, textarea, select';

  let id = null, startX = 0, startY = 0, sideways = null, subject = null, kind = null;

  const visiblePane = () => [...document.querySelectorAll('main.app-main')]
    .find((m) => !m.classList.contains('log-panel') && m.offsetParent !== null) ?? null;

  const forget = () => { id = null; subject = null; sideways = null; };

  const settle = (el) => {
    if (!el) return;
    el.style.transition = 'transform 180ms ease';
    el.style.transform = '';
  };

  /* Cleared outright rather than eased back, because the entry animation below
     is about to take the same element over — and an inline transform left behind
     would reassert itself the moment that animation finishes. */
  const clear = (el) => {
    if (!el) return;
    el.style.transition = '';
    el.style.transform = '';
  };

  let enterTimer = null;

  const enter = (which, forward) => {
    const dir = forward ? 'forward' : 'back';

    // The card is already on screen and never remounts, so its animation has to
    // be restarted by hand. Reading layout in between is what restarts it —
    // without that, a second swipe the same way re-adds a class that is already
    // there and nothing plays.
    if (which === 'day' || which === 'week' || which === 'stats') {
      const el = which === 'stats'
        ? document.querySelector(`.stats-panel[data-tab="${Alpine.store('ui').statsActive}"]`)
        : document.querySelector(which === 'week' ? '.week-strip' : '.card.readout');
      if (!el) return;
      el.classList.remove('is-entering-forward', 'is-entering-back');
      void el.offsetWidth;
      el.classList.add(`is-entering-${dir}`);
      return;
    }

    /* Marked on the shell rather than on the arriving pane, because that pane
       does not exist yet: two of the three tabs are x-if, and how many frames
       Alpine needs to mount one is not something to guess at — a rule that waits
       for whatever turns up cannot be raced. Cleared afterwards so the next
       thing to mount does not inherit a stale direction. */
    const app = document.querySelector('.app');
    if (!app) return;
    app.removeAttribute('data-enter');
    void app.offsetWidth;
    app.dataset.enter = dir;

    clearTimeout(enterTimer);
    enterTimer = setTimeout(() => app.removeAttribute('data-enter'), 400);
  };

  document.addEventListener('pointerdown', (e) => {
    forget();
    if (e.pointerType !== 'touch' || !e.isPrimary) return;
    if (!e.target?.closest || e.target.closest(CLAIMED)) return;

    const view = Alpine.store('ui').view;
    // On Today the day card moves a day and the strip a week; on Stats a panel
    // moves between the Stats tabs. Anywhere else, the app's own tabs.
    const card = view === 'today' ? e.target.closest('.card.readout') : null;
    const strip = view === 'today' ? e.target.closest('.week-strip') : null;
    const panel = view === 'stats' ? e.target.closest('.stats-panel') : null;

    kind = card ? 'day' : strip ? 'week' : panel ? 'stats' : 'tab';
    subject = card ?? strip ?? panel ?? visiblePane();
    if (!subject) return;

    id = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    sideways = null;
  }, { passive: true });

  document.addEventListener('pointermove', (e) => {
    if (e.pointerId !== id) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;

    // Decided once, on the first movement worth reading, and then left alone —
    // so a drag that starts sideways and wanders does not stop tracking.
    if (sideways === null) {
      if (Math.abs(dx) < DECIDE && Math.abs(dy) < DECIDE) return;
      sideways = Math.abs(dx) > Math.abs(dy) * SLOPE;
      if (!sideways) { forget(); return; }
      subject.style.transition = 'none';
    }

    subject.style.transform = `translateX(${dx * DAMP}px)`;
  }, { passive: true });

  /* The browser sends this when it claims the gesture for scrolling, which is a
     better statement of which way the finger was going than any coordinate check
     of ours — the same distinction $dragCard draws between letting go and being
     interrupted. */
  document.addEventListener('pointercancel', (e) => {
    if (e.pointerId !== id) return;
    const el = subject;
    forget();
    settle(el);
  }, { passive: true });

  document.addEventListener('pointerup', (e) => {
    if (e.pointerId !== id) return;

    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    const el = subject;
    let which = kind;
    const far = sideways && Math.abs(dx) >= DISTANCE && Math.abs(dx) >= Math.abs(dy) * SLOPE;
    forget();

    if (!far) { settle(el); return; }

    const ui = Alpine.store('ui');
    const forward = dx < 0;

    if (which === 'day') {
      ui.shiftDay(forward ? 1 : -1);
    } else if (which === 'week') {
      ui.shiftDay(forward ? 7 : -7);
    } else if (which === 'stats' && ui.shiftStatsTab(forward ? 1 : -1)) {
      // Moved within Stats; the panel that arrives animates in below.
    } else {
      // The ends are ends: a swipe past Stats or before Today springs back
      // rather than wrapping round to the far side. From the first Stats tab a
      // swipe back carries on to Train, so it animates as a change of tab.
      const next = TABS[TABS.indexOf(ui.view) + (forward ? 1 : -1)];
      if (!next) { settle(el); return; }
      ui.go(next);
      which = 'tab';
    }

    clear(el);
    enter(which, forward);
  }, { passive: true });
}

trackKeyboardInset();
swipeNav();

window.Alpine = Alpine;

// Console handle for poking at things during development. The client only ever
// holds the publishable key, so this exposes nothing the page didn't already ship.
window.plates = { supabase, local, sync, food };

Alpine.start();

/**
 * The phone's back steps back through the app — see back.js for the model.
 *
 * A layer is an open sheet, or the log panel where it covers the screen (on a
 * phone; on desktop it is a side panel that stays open, not a step to undo).
 * Sheets are found by their backdrop, and the top one is closed by a click on
 * that backdrop: every sheet already closes itself that way, so back reuses
 * each sheet's own close rather than knowing about any of them.
 */
function backNavigation() {
  const ui = Alpine.store('ui');
  const desktop = window.matchMedia('(min-width: 900px)');
  const panelIsLayer = () => ui.logOpen && !desktop.matches;

  const stack = backStack({
    history: window.history,
    layers: () => document.querySelectorAll('.sheet-backdrop').length + (panelIsLayer() ? 1 : 0),
    closeTop: () => {
      const top = topBackdrop(document, (el) => getComputedStyle(el).zIndex);
      if (top) top.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      else if (panelIsLayer()) ui.closeLog();
    },
    getView: () => ui.view,
    setView: (view) => ui.go(view),
  });

  // Batched: one render can add and remove many nodes, and only the count after
  // it has settled matters.
  let queued = false;
  const later = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; stack.sync(); });
  };

  new MutationObserver(later).observe(document.body, { childList: true, subtree: true });
  Alpine.effect(() => { ui.view; ui.logOpen; later(); });
  window.addEventListener('popstate', (event) => stack.onPop(event));
}

backNavigation();
