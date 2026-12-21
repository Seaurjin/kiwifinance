/**
 * The reminder switch.
 *
 * Two things this screen does that a plain toggle does not:
 *
 * It tells the truth about whether a reminder is actually scheduled. iOS, not
 * the app, decides whether a notification may be delivered, so a switch that
 * sits in the "on" position while nothing is scheduled is a lie the user
 * cannot see through. When permission is missing the switch goes back to off
 * and says where to change it.
 *
 * And it says when reminders have stood down of their own accord, rather than
 * going quiet and letting the user assume they are still on. Standing down
 * after being ignored is the right behaviour; doing it silently is not.
 */

import { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import {
  EARLIEST_HOUR,
  LATEST_HOUR,
  hasStoodDown,
  type ReminderSettings,
  type ReminderState,
} from '../reminder-policy.ts';
import {
  loadSettings,
  loadState,
  setReminderTime,
  setRemindersEnabled,
} from '../reminders.ts';
import { useTheme, type as typeScale } from '../theme.ts';

/** A few sensible evenings rather than a time picker. */
const TIMES: readonly { hour: number; minute: number; label: string }[] = [
  { hour: 12, minute: 40, label: '12:40' },
  { hour: 18, minute: 50, label: '18:50' },
  { hour: 20, minute: 50, label: '20:50' },
  { hour: 21, minute: 40, label: '21:40' },
];

function describe(at: Date | null): string {
  if (at === null) return '';
  const today = new Date();
  const sameDay = at.toDateString() === today.toDateString();
  const time = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  return sameDay ? `Next one today at ${time}.` : `Next one tomorrow at ${time}.`;
}

export function Reminders({ onChanged }: { onChanged?: () => void } = {}) {
  const theme = useTheme();
  const [settings, setSettings] = useState<ReminderSettings>(loadSettings);
  const [state, setState] = useState<ReminderState>(loadState);
  const [scheduled, setScheduled] = useState<Date | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setState(loadState());
  }, [settings]);

  const toggle = useCallback(
    async (wanted: boolean) => {
      setBusy(true);
      try {
        const result = await setRemindersEnabled(wanted);
        setSettings((current) => ({ ...current, enabled: result.enabled }));
        setScheduled(result.scheduled);
        // Only surface the reason when it is something the user has to act
        // on. "scheduled" and "reminders are off" are not news.
        setNote(result.enabled === wanted ? null : result.why);
        onChanged?.();
      } finally {
        setBusy(false);
      }
    },
    [onChanged],
  );

  const pick = useCallback(
    async (hour: number, minute: number) => {
      setSettings((current) => ({ ...current, hour, minute }));
      const result = await setReminderTime(hour, minute);
      setScheduled(result.scheduled);
    },
    [],
  );

  const stoodDown = hasStoodDown(state);

  return (
    <View>
      <View style={styles.row}>
        <View style={{ flex: 1, paddingRight: 12 }}>
          <Text style={[typeScale.body, { color: theme.ink }]}>A nudge once a day</Text>
          <Text style={[typeScale.meta, { color: theme.muted, marginTop: 2 }]}>
            Only on days you haven’t recorded anything. Nothing leaves your phone.
          </Text>
        </View>
        <Switch
          value={settings.enabled}
          disabled={busy}
          onValueChange={(wanted) => void toggle(wanted)}
          trackColor={{ true: theme.accent, false: theme.ruleStrong }}
        />
      </View>

      {settings.enabled && (
        <>
          <View style={styles.times}>
            {TIMES.map((option) => {
              const active = option.hour === settings.hour && option.minute === settings.minute;
              return (
                <Pressable
                  key={option.label}
                  onPress={() => void pick(option.hour, option.minute)}
                  style={[
                    styles.time,
                    {
                      borderColor: active ? theme.accent : theme.ruleStrong,
                      backgroundColor: active ? theme.accent : theme.surface,
                    },
                  ]}
                >
                  <Text style={[typeScale.meta, { color: active ? theme.onAccent : theme.ink }]}>
                    {option.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={[typeScale.meta, { color: theme.muted, marginTop: 8 }]}>
            {describe(scheduled)} Reminders are never sent between {LATEST_HOUR}:00 and{' '}
            {EARLIEST_HOUR}:00.
          </Text>
        </>
      )}

      {stoodDown && (
        <Text style={[typeScale.meta, { color: theme.muted, marginTop: 10 }]}>
          These went quiet after a few unanswered days. Switch them off and on again to start
          over.
        </Text>
      )}

      {note !== null && (
        <Text style={[typeScale.meta, { color: theme.risk, marginTop: 10 }]}>{note}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  times: { flexDirection: 'row', gap: 8, marginTop: 14, flexWrap: 'wrap' },
  time: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 3,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
});
