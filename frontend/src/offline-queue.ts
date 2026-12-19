export type PendingAction =
  | { type: 'sms_opt_in'; tripId: string; phoneE164: string }
  | { type: 'sms_opt_out'; tripId: string }
  | { type: 'complete_trip'; tripId: string };

const KEY = 'transferiq:pending_actions_v1';

export function loadPendingActions(): PendingAction[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PendingAction[]) : [];
  } catch {
    return [];
  }
}

export function savePendingActions(actions: PendingAction[]): void {
  try { localStorage.setItem(KEY, JSON.stringify(actions)); } catch { /* ignore */ }
}

function conflicts(a: PendingAction, b: PendingAction): boolean {
  if (a.tripId !== b.tripId) return false;
  if (a.type === b.type) return true;
  // opposite SMS actions conflict; completing trip supersedes SMS actions
  const sms = new Set(['sms_opt_in','sms_opt_out']);
  if (a.type === 'complete_trip' && sms.has(b.type)) return true;
  if (b.type === 'complete_trip' && sms.has(a.type)) return true;
  if (sms.has(a.type) && sms.has(b.type)) return true;
  return false;
}

export function enqueueAction(action: PendingAction): PendingAction[] {
  const actions = loadPendingActions().filter((a) => !conflicts(a, action));
  actions.push(action);
  savePendingActions(actions);
  return actions;
}

export function clearAction(match: PendingAction): PendingAction[] {
  const actions = loadPendingActions().filter((a) => !(a.type === match.type && a.tripId === match.tripId));
  savePendingActions(actions);
  return actions;
}
