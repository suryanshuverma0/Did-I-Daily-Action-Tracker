import type * as NotificationsModule from 'expo-notifications';
import { Platform } from 'react-native';

import type { Action } from './store';

const CHANNEL_ID = 'reminders';

/**
 * expo-notifications is loaded defensively: if its native side is missing or broken on a device
 * (e.g. some Expo Go versions), reminders are disabled instead of crashing the whole app.
 */
let N: typeof NotificationsModule | null = null;
let loadError: string | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  N = require('expo-notifications') as typeof NotificationsModule;
} catch (e) {
  loadError = String((e as Error)?.message ?? e);
  console.warn('[notifications] unavailable:', loadError);
}

export const notificationsAvailable = N !== null;
export const notificationsError = loadError;

export function setupNotifications() {
  if (!N) return;
  try {
    N.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });
    if (Platform.OS === 'android') {
      N.setNotificationChannelAsync(CHANNEL_ID, {
        name: 'Daily reminders',
        importance: N.AndroidImportance.HIGH,
      }).catch(() => {});
    }
  } catch (e) {
    console.warn('[notifications] setup failed', e);
  }
}

/** Asks for notification permission if needed. Returns true when granted. */
export async function ensureNotificationPermission(): Promise<boolean> {
  if (!N) return false;
  const current = await N.getPermissionsAsync();
  if (current.granted) return true;
  if (!current.canAskAgain) return false;
  const next = await N.requestPermissionsAsync();
  return next.granted;
}

/**
 * Android 12+ can delay reminders by several minutes (and OEMs like Xiaomi or Samsung even longer)
 * unless the app may use exact alarms ("Alarms & reminders" in system settings).
 * The exact-alarm API shape is typed locally so a missing native method never crashes the app.
 */
type ExactAlarmApi = {
  getExactAlarmPermissionsAsync?: () => Promise<{ canScheduleExactAlarms: boolean }>;
  requestExactAlarmPermissionsAsync?: () => Promise<{ canScheduleExactAlarms: boolean }>;
};

/** True when reminders can ring on the exact minute (always true off Android). */
export async function canRingExactly(): Promise<boolean> {
  if (!N || Platform.OS !== 'android') return true;
  const api = N as unknown as ExactAlarmApi;
  if (!api.getExactAlarmPermissionsAsync) return true;
  try {
    const res = await api.getExactAlarmPermissionsAsync();
    return !!res.canScheduleExactAlarms;
  } catch {
    return true;
  }
}

/** Opens the "Alarms & reminders" screen for NoDoubt. Returns true once exact alarms are allowed. */
export async function requestExactAlarms(): Promise<boolean> {
  if (!N || Platform.OS !== 'android') return true;
  const api = N as unknown as ExactAlarmApi;
  if (!api.requestExactAlarmPermissionsAsync) return false;
  try {
    const res = await api.requestExactAlarmPermissionsAsync();
    return !!res.canScheduleExactAlarms;
  } catch (e) {
    console.warn('[notifications] exact alarm request failed', e);
    return false;
  }
}

export async function cancelReminder(notificationId?: string) {
  if (!N || !notificationId) return;
  await N.cancelScheduledNotificationAsync(notificationId).catch(() => {});
}

/**
 * Cancels the action's old reminder and schedules a new daily one if enabled.
 * Returns the new notification id (or undefined if the reminder is off).
 */
export async function syncReminder(action: Action): Promise<string | undefined> {
  if (!N) return undefined;
  await cancelReminder(action.notificationId);
  if (!action.reminder.enabled) return undefined;
  // With exact alarms allowed, deliver through AlarmManager.setAlarmClock so OEM battery savers
  // can't push the reminder back; otherwise fall back to the normal (possibly late) delivery.
  const exact = await canRingExactly();
  const trigger = {
    type: N.SchedulableTriggerInputTypes.DAILY,
    hour: action.reminder.hour,
    minute: action.reminder.minute,
    channelId: CHANNEL_ID,
    delivery: exact ? 'alarmClock' : 'bestEffort',
  } as NotificationsModule.DailyTriggerInput;
  return N.scheduleNotificationAsync({
    content: {
      title: action.title,
      body: 'Daily reminder: have you done it? Tap to check it off in NoDoubt.',
    },
    trigger,
  });
}

/** Reschedules every enabled reminder, e.g. after exact alarms were just allowed. */
export async function resyncReminders(
  actions: Action[],
  save: (action: Action) => void,
): Promise<void> {
  for (const action of actions) {
    if (!action.reminder.enabled) continue;
    try {
      save({ ...action, notificationId: await syncReminder(action) });
    } catch (e) {
      console.warn('Reminder scheduling failed', e);
    }
  }
}
