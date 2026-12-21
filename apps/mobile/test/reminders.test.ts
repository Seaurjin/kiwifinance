/**
 * The reminder policy.
 *
 * Only the decisions are tested here, which is why they live in a module with
 * no Expo imports. Scheduling itself needs a device and is not pretended to
 * be covered.
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  EARLIEST_HOUR,
  EMPTY_STATE,
  IGNORED_BEFORE_BACKOFF,
  LATEST_HOUR,
  afterEvent,
  hasStoodDown,
  localDayOf,
  nextReminderAt,
  reminderBody,
  withinQuietHours,
} from '../src/reminder-policy.ts';

const on = { enabled: true, hour: 20, minute: 50 } as const;

/** Local time, because the whole policy is about the user's own day. */
const at = (iso: string) => new Date(iso);

describe('withinQuietHours', () => {
  it('refuses to schedule in the middle of the night', () => {
    expect(withinQuietHours({ enabled: true, hour: 3, minute: 0 }).hour).toBe(EARLIEST_HOUR);
    expect(withinQuietHours({ enabled: true, hour: 23, minute: 30 }).hour).toBe(LATEST_HOUR);
  });

  it('leaves a sensible time alone', () => {
    expect(withinQuietHours(on)).toMatchObject({ hour: 20, minute: 50 });
  });

  it('clamps a nonsense minute', () => {
    expect(withinQuietHours({ enabled: true, hour: 20, minute: 99 }).minute).toBe(59);
  });
});

describe('nextReminderAt', () => {
  it('is today when the time has not passed yet', () => {
    const next = nextReminderAt({
      settings: on,
      state: EMPTY_STATE,
      now: at('2026-03-21T09:00:00'),
    });
    expect(next?.getDate()).toBe(21);
    expect(next?.getHours()).toBe(20);
    expect(next?.getMinutes()).toBe(50);
  });

  it('is tomorrow when the time has already passed', () => {
    const next = nextReminderAt({
      settings: on,
      state: EMPTY_STATE,
      now: at('2026-03-21T21:30:00'),
    });
    expect(next?.getDate()).toBe(22);
  });

  it('is tomorrow when the user already recorded today', () => {
    // The whole point: a reminder that arrives after you have done the thing
    // teaches you to ignore the next one.
    const next = nextReminderAt({
      settings: on,
      state: { ...EMPTY_STATE, lastRecordedOn: '2026-03-21' },
      now: at('2026-03-21T09:00:00'),
    });
    expect(next?.getDate()).toBe(22);
  });

  it('still fires today when the last capture was yesterday', () => {
    const next = nextReminderAt({
      settings: on,
      state: { ...EMPTY_STATE, lastRecordedOn: '2026-03-20' },
      now: at('2026-03-21T09:00:00'),
    });
    expect(next?.getDate()).toBe(21);
  });

  it('schedules nothing when reminders are off', () => {
    expect(
      nextReminderAt({ settings: DEFAULT_SETTINGS, state: EMPTY_STATE, now: at('2026-03-21T09:00:00') }),
    ).toBeNull();
  });

  it('stands down rather than nagging', () => {
    const next = nextReminderAt({
      settings: on,
      state: { ...EMPTY_STATE, ignoredInARow: IGNORED_BEFORE_BACKOFF },
      now: at('2026-03-21T09:00:00'),
    });
    expect(next).toBeNull();
  });

  it('keeps going while the count is still under the limit', () => {
    const next = nextReminderAt({
      settings: on,
      state: { ...EMPTY_STATE, ignoredInARow: IGNORED_BEFORE_BACKOFF - 1 },
      now: at('2026-03-21T09:00:00'),
    });
    expect(next).not.toBeNull();
  });

  it('honours quiet hours when the user picks 3am', () => {
    const next = nextReminderAt({
      settings: { enabled: true, hour: 3, minute: 0 },
      state: EMPTY_STATE,
      now: at('2026-03-21T01:00:00'),
    });
    expect(next?.getHours()).toBe(EARLIEST_HOUR);
  });
});

describe('afterEvent', () => {
  it('counts a delivered reminder', () => {
    const state = afterEvent(EMPTY_STATE, { kind: 'reminded', on: '2026-03-21' });
    expect(state.ignoredInARow).toBe(1);
    expect(state.lastRemindedOn).toBe('2026-03-21');
  });

  it('counts two reminders on one day once', () => {
    // Rescheduling happens on every launch; without this an active user who
    // opens the app four times would be counted as ignoring four reminders
    // and get stood down for being engaged.
    const once = afterEvent(EMPTY_STATE, { kind: 'reminded', on: '2026-03-21' });
    const twice = afterEvent(once, { kind: 'reminded', on: '2026-03-21' });
    expect(twice.ignoredInARow).toBe(1);
  });

  it('resets the count when the user records something', () => {
    const ignored = { lastRecordedOn: null, ignoredInARow: 4, lastRemindedOn: '2026-03-20' };
    const state = afterEvent(ignored, { kind: 'recorded', on: '2026-03-21' });
    expect(state.ignoredInARow).toBe(0);
    expect(state.lastRecordedOn).toBe('2026-03-21');
  });
});

describe('hasStoodDown', () => {
  it('is true only at the limit', () => {
    expect(hasStoodDown({ ...EMPTY_STATE, ignoredInARow: IGNORED_BEFORE_BACKOFF - 1 })).toBe(false);
    expect(hasStoodDown({ ...EMPTY_STATE, ignoredInARow: IGNORED_BEFORE_BACKOFF })).toBe(true);
  });
});

describe('reminderBody', () => {
  it('never states a figure or a count', () => {
    // An iOS local notification's text is frozen when it is scheduled. Any
    // number in it may be hours out of date by the time it is read, and a
    // wrong figure on the lock screen of a finance app costs more trust than
    // a bland sentence saves.
    for (const ignored of [0, 1, 2, 3]) {
      const { title, body } = reminderBody({
        shortName: 'Kiwi',
        state: { ...EMPTY_STATE, ignoredInARow: ignored },
      });
      expect(`${title} ${body}`).not.toMatch(/\d/);
    }
  });

  it('softens once it has been ignored twice', () => {
    const polite = reminderBody({ shortName: 'Kiwi', state: { ...EMPTY_STATE, ignoredInARow: 2 } });
    expect(polite.body).toMatch(/stop/i);
  });

  it('uses the brand name it is given rather than a hard-coded one', () => {
    expect(reminderBody({ shortName: 'Zazzle', state: EMPTY_STATE }).title).toBe('Zazzle');
  });
});

describe('localDayOf', () => {
  it('uses the local calendar day, not UTC', () => {
    // 23:30 on the 21st in a +08 zone is the 21st to the user and the 15:30
    // of the 21st in UTC — but late evening in a -05 zone would be the next
    // UTC day, and a reminder about "today" that is filed under tomorrow
    // never fires when the user expects it.
    const evening = new Date(2026, 2, 21, 23, 30, 0);
    expect(localDayOf(evening)).toBe('2026-03-21');
  });

  it('pads single digits', () => {
    expect(localDayOf(new Date(2026, 0, 5, 12, 0, 0))).toBe('2026-01-05');
  });
});
