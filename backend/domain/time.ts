export const DEFAULT_FRESHNESS_WINDOW_MINUTES = 15;
export const DEFAULT_STALE_MAX_MINUTES = 45;
export const BASE_RECOVERY_MARGIN_MINUTES = 3;
export const BASE_UNCERTAINTY_MARGIN_MINUTES = 8;
export const ADVISORY_DISCLAIMER =
  'Advisory only: TransferIQ never guarantees a connection or directs boarding based on estimated or crowdsourced data.';

/**
 * Parse a schedule time (YYYY-MM-DD + HH:mm + dayOffset) into an ISO timestamp in IST (+05:30).
 */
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

/**
 * Format minute durations cleanly: values >= 60m display as "Xh YYm" (e.g. "7h 37m"),
 * while sub-hour values stay in minutes (e.g. "15 min" or "15m").
 */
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
