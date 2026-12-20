import AsyncStorage from '@react-native-async-storage/async-storage';

export type PendingAction =
  | { type: 'sms_opt_in'; tripId: string; phoneE164: string }
  | { type: 'sms_opt_out'; tripId: string }
  | { type: 'complete_trip'; tripId: string };

const KEY = 'transferiq:pending_actions_v1';

export async function loadPendingActions(): Promise<PendingAction[]> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as PendingAction[]) : [];
  } catch {
    return [];
  }
}

export async function savePendingActions(actions: PendingAction[]): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(actions));
  } catch {
    // Ignore storage errors
  }
}

function conflicts(a: PendingAction, b: PendingAction): boolean {
  if (a.tripId !== b.tripId) return false;
  if (a.type === b.type) return true;
  // opposite SMS actions conflict; completing trip supersedes SMS actions
  const sms = new Set(['sms_opt_in', 'sms_opt_out']);
  if (a.type === 'complete_trip' && sms.has(b.type)) return true;
  if (b.type === 'complete_trip' && sms.has(a.type)) return true;
  if (sms.has(a.type) && sms.has(b.type)) return true;
  return false;
}

export async function enqueueAction(action: PendingAction): Promise<PendingAction[]> {
  const existing = await loadPendingActions();
  const actions = existing.filter((a) => !conflicts(a, action));
  actions.push(action);
  await savePendingActions(actions);
  return actions;
}

export async function clearAction(match: PendingAction): Promise<PendingAction[]> {
  const existing = await loadPendingActions();
  const actions = existing.filter(
    (a) => !(a.type === match.type && a.tripId === match.tripId)
  );
  await savePendingActions(actions);
  return actions;
}
