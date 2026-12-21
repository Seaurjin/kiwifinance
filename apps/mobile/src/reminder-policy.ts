/**
 * When to nudge, and when to shut up.
 *
 * A reminder is the cheapest feature in a finance app to build and the
 * easiest one to make worse than nothing. Three ways it goes wrong, all of
 * which this module exists to prevent:
 *
 * - **It fires after the user already recorded.** Now the notification is
 *   noise, and the next one is noise by association. People learn in about a
 *   week to swipe a reminder away without reading it, and that habit is very
 *   hard to undo.
 * - **It nags.** Someone who has ignored five in a row has told you
 *   something. Sending a sixth at the same time tomorrow is not persistence,
 *   it is the reason the app gets deleted.
 * - **It claims something that was true an hour ago.** An iOS local
 *   notification's text is frozen when it is scheduled. "2 waiting for you"
 *   scheduled at noon is a lie by eight in the evening if the user confirmed
 *   them at one — and a finance app that states a wrong figure on the lock
 *   screen has spent trust it cannot easily earn back.
 *
 * None of this needs a server, a push certificate or an Apple push key: it is
 * all decided on the device, from what the device already knows.
 */

/** Nothing is scheduled outside these hours, whatever the user picks. */
export const EARLIEST_HOUR = 7;
export const LATEST_HOUR = 22;

/** After this many ignored in a row, the daily reminder stands down. */
export const IGNORED_BEFORE_BACKOFF = 5;

export interface ReminderSettings {
  readonly enabled: boolean;
  /** Local time of day, 24-hour. */
  readonly hour: number;
  readonly minute: number;
}

export const DEFAULT_SETTINGS: ReminderSettings = {
  enabled: false,
  // Early evening: the day's spending has happened and the user is not yet
  // asleep. Not a round hour, so it does not arrive in the same minute as
  // every other app's notification.
  hour: 20,
  minute: 50,
};

export interface ReminderState {
  /** The last day the user recorded anything, as YYYY-MM-DD. */
  readonly lastRecordedOn: string | null;
  /** Reminders delivered since the user last recorded anything. */
  readonly ignoredInARow: number;
  /** The last day a reminder was delivered, as YYYY-MM-DD. */
  readonly lastRemindedOn: string | null;
}

export const EMPTY_STATE: ReminderState = {
  lastRecordedOn: null,
  ignoredInARow: 0,
  lastRemindedOn: null,
};

/** Clamps a chosen time into the hours a reminder may arrive. */
export function withinQuietHours(settings: ReminderSettings): ReminderSettings {
  const hour = Math.min(LATEST_HOUR, Math.max(EARLIEST_HOUR, Math.trunc(settings.hour)));
  const minute = Math.min(59, Math.max(0, Math.trunc(settings.minute)));
  return { ...settings, hour, minute };
}

function dayOf(moment: Date): string {
  const year = moment.getFullYear();
  const month = String(moment.getMonth() + 1).padStart(2, '0');
  const day = String(moment.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * The next moment a reminder should fire, or null for "do not schedule one".
 *
 * Local time throughout, deliberately: a reminder to record today's spending
 * belongs to the day the user is living in, not to UTC. The caller passes
 * `now` rather than reading the clock so this is testable and so a reschedule
 * triggered by a background refresh cannot drift.
 */
export function nextReminderAt(input: {
  settings: ReminderSettings;
  state: ReminderState;
  now: Date;
}): Date | null {
  if (!input.settings.enabled) return null;
  if (input.state.ignoredInARow >= IGNORED_BEFORE_BACKOFF) return null;

  const { hour, minute } = withinQuietHours(input.settings);
  const candidate = new Date(input.now);
  candidate.setHours(hour, minute, 0, 0);

  // Already recorded today: today's reminder has nothing to ask for, so the
  // next one is tomorrow's.
  const alreadyRecordedToday = input.state.lastRecordedOn === dayOf(input.now);
  if (candidate.getTime() <= input.now.getTime() || alreadyRecordedToday) {
    candidate.setDate(candidate.getDate() + 1);
  }

  return candidate;
}

/**
 * What the reminder says.
 *
 * No counts and no figures. The text is frozen at scheduling time and read
 * hours later, by which point any number in it may be wrong — and a wrong
 * number on the lock screen of a finance app is a worse outcome than a bland
 * sentence. It names the action and gets out of the way.
 */
export function reminderBody(input: { shortName: string; state: ReminderState }): {
  title: string;
  body: string;
} {
  const quietFor = input.state.ignoredInARow;
  if (quietFor >= 2) {
    // Already been ignored twice. Ask more softly, and say that it will stop,
    // because an honest "this is the last one for a while" is the only kind
    // of nudge a person who is ignoring you will read.
    return {
      title: input.shortName,
      body: 'Anything to record? These stop on their own if you’d rather not.',
    };
  }
  return { title: input.shortName, body: 'Anything to record from today?' };
}

/**
 * Folds an event into the stored state.
 *
 * `recorded` resets the ignored count: the user did the thing, so whatever
 * was or was not working, it is no longer evidence of being ignored.
 */
export function afterEvent(
  state: ReminderState,
  event: { kind: 'recorded' | 'reminded'; on: string },
): ReminderState {
  if (event.kind === 'recorded') {
    return { ...state, lastRecordedOn: event.on, ignoredInARow: 0 };
  }
  // Two reminders on one day count once: a reschedule on every app open must
  // not inflate the count into a false back-off.
  if (state.lastRemindedOn === event.on) return state;
  return { ...state, lastRemindedOn: event.on, ignoredInARow: state.ignoredInARow + 1 };
}

/** True when reminders have stood down and the user has not been told why. */
export function hasStoodDown(state: ReminderState): boolean {
  return state.ignoredInARow >= IGNORED_BEFORE_BACKOFF;
}

export { dayOf as localDayOf };
