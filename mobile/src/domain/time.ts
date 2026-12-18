export const DEFAULT_FRESHNESS_WINDOW_MINUTES = 15;
export const DEFAULT_STALE_MAX_MINUTES = 45;
export const BASE_RECOVERY_MARGIN_MINUTES = 3;
export const BASE_UNCERTAINTY_MARGIN_MINUTES = 8;

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function buildIstIsoTimestamp(
  travelDate: string,
  hhmm: string,
  dayOffset = 0
): string {
  const [year, month, day] = travelDate.split('-').map(Number);
  const [hour, minute] = hhmm.split(':').map(Number);
  const baseUtcMs = Date.UTC(year, month - 1, day + dayOffset, hour, minute, 0) - 330 * 60_000;
  return new Date(baseUtcMs).toISOString();
}

export function addMinutesIso(iso: string, minutes: number): string {
  return new Date(Date.parse(iso) + minutes * 60_000).toISOString();
}

export function diffMinutes(laterIso: string, earlierIso: string): number {
  return Math.round((Date.parse(laterIso) - Date.parse(earlierIso)) / 60_000);
}

export function formatDurationMinutes(
  totalMinutes: number,
  options: { signed?: boolean; shortUnit?: boolean } = {}
): string {
  const rounded = Math.round(totalMinutes);
  const abs = Math.abs(rounded);
  const sign = rounded < 0 ? '-' : options.signed && rounded > 0 ? '+' : '';
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;

  if (hours === 0) {
    const unit = options.shortUnit === false ? ' min' : 'm';
    return `${sign}${mins}${unit}`;
  }

  return `${sign}${hours}h ${String(mins).padStart(2, '0')}m`;
}

export function formatIstTime(iso: string, includeDate = true): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return '—';
  const date = new Date(parsed + 330 * 60_000);
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  if (!includeDate) return `${hh}:${mm} IST`;
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const mon = SHORT_MONTHS[date.getUTCMonth()] ?? '';
  return `${hh}:${mm} IST, ${dd} ${mon}`;
}

export function formatMsIst(ms: number | null, includeDate = true): string {
  if (ms === null || !Number.isFinite(ms)) return '—';
  const ist = new Date(ms + 330 * 60_000);
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const mm = String(ist.getUTCMinutes()).padStart(2, '0');
  if (!includeDate) return `${hh}:${mm}`;
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const mon = SHORT_MONTHS[ist.getUTCMonth()] ?? '';
  return `${hh}:${mm}, ${dd} ${mon}`;
}

export function getTodayIstDateString(): string {
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
}

export function parseYyyyMmDd(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return new Date();
  }
  return new Date(y, m - 1, d);
}

export function formatYyyyMmDdLocal(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatDisplayDate(dateStr: string, todayStr: string): string {
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return dateStr;
  const [year, month, day] = parts;
  const shortMonth = SHORT_MONTHS[month - 1] ?? '';
  const readable = `${String(day).padStart(2, '0')} ${shortMonth} ${year}`;
  return dateStr === todayStr ? `Today (${readable})` : readable;
}

export function formatLastConnectedLabel(lastConnectedAt: string | null, nowMs: number): string {
  if (!lastConnectedAt) return 'Last connected: not yet';
  const parsedMs = Date.parse(lastConnectedAt);
  if (!Number.isFinite(parsedMs)) return 'Last connected: not yet';
  const elapsedSec = Math.max(0, Math.floor((nowMs - parsedMs) / 1000));
  if (elapsedSec < 60) return 'Last connected: just now';
  const elapsedMin = Math.floor(elapsedSec / 60);
  return `Last connected: ${formatDurationMinutes(elapsedMin)} ago`;
}
