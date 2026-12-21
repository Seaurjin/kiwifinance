/**
 * Scheduling the nudge on the device.
 *
 * Local notifications only. No push certificate, no Apple push key, no server
 * that has to know when it is evening where you are, and nothing leaves the
 * phone — which also means a reminder keeps working when the API is down,
 * when the user is on a plane, and before any of the paid infrastructure
 * exists.
 *
 * The decisions all live in `reminder-policy.ts`, which has no Expo imports
 * and is covered by tests. This file is the part that cannot be tested
 * without a device: permission, scheduling, cancelling.
 */

import { BRAND } from '@kiwi/brand';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import {
  DEFAULT_SETTINGS,
  EMPTY_STATE,
  afterEvent,
  localDayOf,
  nextReminderAt,
  reminderBody,
  withinQuietHours,
  type ReminderSettings,
  type ReminderState,
} from './reminder-policy.ts';

const SETTINGS_KEY = 'kiwi.reminder.settings';
const STATE_KEY = 'kiwi.reminder.state';

/** One identifier, so rescheduling replaces rather than stacks. */
const CHANNEL = 'kiwi-daily-capture';

function read<T>(key: string, fallback: T): T {
  try {
    const raw = SecureStore.getItem(key);
    if (raw === null || raw === '') return fallback;
    return { ...fallback, ...(JSON.parse(raw) as Partial<T>) };
  } catch {
    // A reminder preference is not worth crashing a launch over.
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    SecureStore.setItem(key, JSON.stringify(value));
  } catch {
    // Same: losing the preference is survivable, failing to start is not.
  }
}

export function loadSettings(): ReminderSettings {
  return read<ReminderSettings>(SETTINGS_KEY, DEFAULT_SETTINGS);
}

export function loadState(): ReminderState {
  return read<ReminderState>(STATE_KEY, EMPTY_STATE);
}

export function saveSettings(settings: ReminderSettings): void {
  write(SETTINGS_KEY, withinQuietHours(settings));
}

export function saveState(state: ReminderState): void {
  write(STATE_KEY, state);
}

/**
 * Asks for permission, once, at the moment the user turns reminders on.
 *
 * Not at launch. A permission prompt before the user has seen what the app
 * does is the fastest way to a permanent no, and iOS only asks once — a
 * refusal then has to be undone in Settings, which nobody does.
 */
export async function requestPermission(): Promise<boolean> {
  const existing = await Notifications.getPermissionsAsync();
  if (existing.granted) return true;
  if (!existing.canAskAgain) return false;
  const asked = await Notifications.requestPermissionsAsync();
  return asked.granted;
}

/** Whether the user has already been asked and said no. */
export async function permissionRefused(): Promise<boolean> {
  const existing = await Notifications.getPermissionsAsync();
  return !existing.granted && !existing.canAskAgain;
}

export async function cancelReminders(): Promise<void> {
  await Notifications.cancelAllScheduledNotificationsAsync();
}

/**
 * Puts the next reminder in place, replacing whatever was there.
 *
 * Called on every launch and after every capture, because both change the
 * answer: the first may be a new day, the second means today is done. Always
 * cancels first — iOS keeps every request you make, so rescheduling without
 * cancelling is how an app ends up firing four reminders in an evening.
 */
export async function rescheduleReminders(input: {
  settings?: ReminderSettings;
  state?: ReminderState;
  now?: Date;
}): Promise<{ scheduled: Date | null; why: string }> {
  const settings = input.settings ?? loadSettings();
  const state = input.state ?? loadState();
  const now = input.now ?? new Date();

  await cancelReminders();

  if (!settings.enabled) return { scheduled: null, why: 'reminders are off' };

  const at = nextReminderAt({ settings, state, now });
  if (at === null) {
    return {
      scheduled: null,
      why: 'stood down after being ignored; the user can switch it back on',
    };
  }

  const granted = await requestPermission();
  if (!granted) return { scheduled: null, why: 'notifications are not permitted' };

  const { title, body } = reminderBody({ shortName: BRAND.shortName, state });

  await Notifications.scheduleNotificationAsync({
    identifier: CHANNEL,
    content: { title, body, sound: false },
    // A calendar trigger rather than a repeating interval: the user picked a
    // time of day, and an interval drifts away from it across a daylight
    // saving change.
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.CALENDAR,
      hour: at.getHours(),
      minute: at.getMinutes(),
      repeats: true,
    },
  });

  return { scheduled: at, why: 'scheduled' };
}

/**
 * Records that the user captured something, and stands the day's reminder
 * down. Call it from wherever a transaction is committed.
 */
export async function noteCapture(now: Date = new Date()): Promise<void> {
  const state = afterEvent(loadState(), { kind: 'recorded', on: localDayOf(now) });
  saveState(state);
  await rescheduleReminders({ state, now });
}

/** Records that a reminder was delivered, for the back-off count. */
export function noteReminderDelivered(now: Date = new Date()): ReminderState {
  const state = afterEvent(loadState(), { kind: 'reminded', on: localDayOf(now) });
  saveState(state);
  return state;
}

/**
 * Turns reminders on or off.
 *
 * Returns what actually happened rather than what was asked for: the user can
 * ask for reminders and not get them, because iOS has the final say on
 * permission, and the UI has to be able to say so instead of showing a switch
 * that is on while nothing is scheduled.
 */
export async function setRemindersEnabled(
  enabled: boolean,
  now: Date = new Date(),
): Promise<{ enabled: boolean; scheduled: Date | null; why: string }> {
  const settings = { ...loadSettings(), enabled };

  if (enabled) {
    const granted = await requestPermission();
    if (!granted) {
      saveSettings({ ...settings, enabled: false });
      await cancelReminders();
      return {
        enabled: false,
        scheduled: null,
        why: `iOS has notifications turned off for ${BRAND.shortName}. Settings → Notifications.`,
      };
    }
  }

  // The count resets when reminders are switched back on: an explicit "yes,
  // do this" is not something to hold five old ignores against.
  const state = enabled ? { ...loadState(), ignoredInARow: 0 } : loadState();
  saveSettings(settings);
  saveState(state);

  const result = await rescheduleReminders({ settings, state, now });
  return { enabled, ...result };
}

/** Changes the time of day and reschedules. */
export async function setReminderTime(
  hour: number,
  minute: number,
  now: Date = new Date(),
): Promise<{ scheduled: Date | null; why: string }> {
  const settings = withinQuietHours({ ...loadSettings(), hour, minute });
  saveSettings(settings);
  return rescheduleReminders({ settings, now });
}
