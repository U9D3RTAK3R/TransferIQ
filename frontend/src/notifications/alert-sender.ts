import {
  ADVISORY_DISCLAIMER,
  type ConnectionEvaluation,
  type FallbackOption,
  type Trip,
} from '../../../backend/domain/index.ts';
import type {
  DynamicAlertPolicy,
  DynamicAlertType,
  DynamicAlertStatus,
  TripAlertState,
} from './dynamic-alert-engine.ts';

export interface AlertHistoryEntry {
  id: string;
  timestampIso: string;
  tripId: string;
  shouldNotify: boolean;
  alertType: DynamicAlertType;
  riskLevel: DynamicAlertStatus | ConnectionEvaluation['riskLevel'];
  body: string;
  triggerReason?: string;
  suppressedReason?: string;
  source: 'auto' | 'manual';
  channelLabel: string;
  thresholdMinutes?: number;
  transferMinutes?: number;
}

export type BrowserAlertPermission = 'unsupported' | 'default' | 'granted' | 'denied';

const HISTORY_STORAGE_KEY = 'transferiq:alert_history_v2';
const ALERT_STATE_STORAGE_KEY = 'transferiq:alert_dynamic_state_v1';

export function loadAlertHistory(): AlertHistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is AlertHistoryEntry =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as AlertHistoryEntry).id === 'string' &&
          typeof (item as AlertHistoryEntry).timestampIso === 'string'
      )
      .slice(0, 12);
  } catch {
    return [];
  }
}

export function saveAlertHistory(entries: AlertHistoryEntry[]): void {
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(entries.slice(0, 12)));
  } catch {
    // Ignore storage write errors
  }
}

function loadTripAlertStateMap(): Record<string, TripAlertState> {
  try {
    const raw = localStorage.getItem(ALERT_STATE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, TripAlertState>;
    }
  } catch {
    // Ignore malformed storage
  }
  return {};
}

export function loadTripAlertState(tripAlertKey: string): TripAlertState | null {
  if (!tripAlertKey) return null;
  return loadTripAlertStateMap()[tripAlertKey] ?? null;
}

export function saveTripAlertState(tripAlertKey: string, state: TripAlertState): void {
  if (!tripAlertKey) return;
  try {
    const map = loadTripAlertStateMap();
    map[tripAlertKey] = state;
    const pruned = Object.fromEntries(Object.entries(map).slice(-24));
    localStorage.setItem(ALERT_STATE_STORAGE_KEY, JSON.stringify(pruned));
  } catch {
    // Ignore storage write errors
  }
}

export function getBrowserAlertPermission(): BrowserAlertPermission {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  return Notification.permission;
}

export async function requestBrowserAlertPermission(): Promise<BrowserAlertPermission> {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  if (Notification.permission === 'granted' || Notification.permission === 'denied') {
    return Notification.permission;
  }
  try {
    const result = await Notification.requestPermission();
    return result;
  } catch {
    return getBrowserAlertPermission();
  }
}

export async function showBrowserAlert(payload: {
  title: string;
  body: string;
  tag?: string;
  url?: string;
}): Promise<boolean> {
  if (getBrowserAlertPermission() !== 'granted') return false;
  const options: NotificationOptions = {
    body: payload.body,
    tag: payload.tag,
    data: { url: payload.url ?? '/' },
  };

  try {
    if ('serviceWorker' in navigator) {
      const registration = await navigator.serviceWorker.getRegistration();
      if (registration) {
        await registration.showNotification(payload.title, options);
        return true;
      }
    }
    new Notification(payload.title, options);
    return true;
  } catch (error) {
    console.error('[TransferIQ Alerts] Browser notification failed:', error);
    return false;
  }
}

function formatMinutesShort(minutes: number): string {
  const abs = Math.abs(Math.round(minutes));
  if (abs < 60) return `${abs} min`;
  const hours = Math.floor(abs / 60);
  const rest = abs % 60;
  return rest === 0 ? `${hours} hr` : `${hours} hr ${rest} min`;
}

function formatAlertIstTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'N/A';
  const ist = new Date(ms + 330 * 60_000);
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const mm = String(ist.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm} IST`;
}

function dataStateLabel(state: ConnectionEvaluation['leg1ObservationState']): string {
  if (state === 'live/verified') return 'live data';
  if (state === 'delayed/stale') return 'stale update';
  if (state === 'predicted') return 'estimated';
  return 'schedule only';
}

export interface ConnectionAlertCopy {
  title: string;
  body: string;
  toastMessage: string;
}

export function buildConnectionAlertCopy(params: {
  trip: Trip;
  evaluation: ConnectionEvaluation;
  policy: DynamicAlertPolicy;
  alertType: DynamicAlertType;
  triggerReason: string;
  nextFallback: FallbackOption | null;
  leg1DelayMinutes: number | null;
}): ConnectionAlertCopy {
  const {
    trip,
    evaluation,
    policy,
    alertType,
    triggerReason,
    nextFallback,
    leg1DelayMinutes,
  } = params;
  const slack = evaluation.conservativeSlackMinutes;
  const slackText =
    slack < 0
      ? `${formatMinutesShort(Math.abs(slack))} short`
      : `${formatMinutesShort(slack)} spare`;

  const headline =
    alertType === 'TIMETABLE_ONLY_ADVISORY'
      ? 'Timetable advisory: tight connection'
      : alertType === 'PATCHY_DATA_ADVISORY'
        ? 'Connection at risk (patchy updates)'
        : evaluation.riskLevel === 'MISSED_LIKELY' || slack < 0
          ? 'Connection likely missed'
          : 'Tight connection';

  const delayText =
    leg1DelayMinutes !== null && leg1DelayMinutes > 0
      ? `running ${formatMinutesShort(leg1DelayMinutes)} late`
      : 'on time';
  const stateText = dataStateLabel(evaluation.leg1ObservationState);
  const nextTrainText = nextFallback
    ? `${nextFallback.trainNumber} (${nextFallback.trainName}) at ${formatAlertIstTime(nextFallback.scheduledDepartureIso)}${
        nextFallback.platform ? `, Platform ${nextFallback.platform}` : ''
      }`
    : 'none found in the timetable';

  const title = `${headline}: ${trip.origin} → ${trip.interchange} → ${trip.destination}`;
  const body = `${triggerReason} Worst-case spare time is ${slackText} after a ${policy.transferMinutes}m transfer (alert limit ${policy.thresholdMinutes}m; first train ${trip.leg1.trainNumber} ${delayText}, ${stateText}). Next train: ${nextTrainText}. ${ADVISORY_DISCLAIMER}`;
  const toastMessage = `${headline} — ${slackText}. Next train: ${nextTrainText}.`;

  return { title, body, toastMessage };
}

export function formatAlertTypeLabel(type: DynamicAlertType | string): string {
  if (type === 'RISK_ESCALATED') return 'Risk increased';
  if (type === 'TIMETABLE_ONLY_ADVISORY') return 'Timetable advisory';
  if (type === 'PATCHY_DATA_ADVISORY') return 'Patchy data advisory';
  return 'Connection at risk';
}
