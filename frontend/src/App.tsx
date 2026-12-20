import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildIstIsoTimestamp,
  buildSelectionTripId,
  diffMinutes,
  evaluateConnection,
  formatDurationMinutes,
  type DataState,
  type OfflineJourneyPack,
  type Provenance,
  type RiskLevel,
  type StationMetadata,
  type TrainObservation,
  type Trip,
} from '../../backend/domain/index.ts';
import { findFallbackServices } from '../../backend/connection-engine/fallback-search.ts';
import {
  classifyDynamicRisk,
  deriveDynamicPolicy,
  evaluateDynamicAlert,
  type DynamicAlertEvaluation,
  type TripAlertState,
} from './notifications/dynamic-alert-engine';
import {
  fetchCorridorSchedules,
  fetchScheduleShard,
  fetchStaticScheduleShard,
  loadDataMeetCatalog,
  mergeScheduleWithFullStops,
  setBackendCatalogAvailability,
  type StaticCatalogSummary,
} from './data/static-catalog-client';
import {
  clearPendingMutation,
  listPendingMutations,
  loadJourneyPackOffline,
  saveJourneyPackOffline,
} from './offline/journey-pack-store';
import {
  checkInternetConnectivity,
  clearLiveApiCache,
  fetchLiveTrainObservation,
  getLiveFeedConfig,
  hasLiveFeedSource,
  isRemoteApiConfigured,
  loadCachedLiveObservations,
  loadCachedLiveRouteSnapshots,
  loadLastConnectedAt,
  LiveFeedUnavailableError,
  type LiveTrainRouteSnapshot,
  RateLimitError,
  reconcilePendingMutation,
  saveCachedLiveObservations,
  saveLastConnectedAt,
  syncTripToBackend,
} from './api/client';
import type { TripPackViewModel } from './contracts';
import {
  checkServerHealth,
  completeTrip as completeServerTrip,
  createTrip as createServerTrip,
  getRememberedPhone,
  getTripPack as getServerTripPack,
  optInSms,
  optOutSms,
  sendTestSms,
  setRememberedPhone,
  updateTripPreferences,
} from './api/server-client';
import {
  clearAction,
  enqueueAction,
  loadPendingActions,
  savePendingActions,
  type PendingAction,
} from './offline-queue';
import { SearchableCombobox, StationCombobox } from './components/StationCombobox';
import { CelebrationBurst, type CelebrationBurstHandle } from './components/CelebrationBurst';
import { LoadingScreen } from './components/LoadingScreen';
import { UnifiedRouteGauge } from './components/UnifiedRouteGauge';
import {
  buildConnectionAlertCopy,
  formatAlertTypeLabel,
  getBrowserAlertPermission,
  loadAlertHistory,
  loadTripAlertState,
  requestBrowserAlertPermission,
  saveAlertHistory,
  saveTripAlertState,
  showBrowserAlert,
  type AlertHistoryEntry,
  type BrowserAlertPermission,
} from './notifications/alert-sender';

const STATIC_CATALOG_VERSION = 'datameet-cc0';

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatIstTime(iso: string, includeDate = true): string {
  const date = new Date(Date.parse(iso) + 330 * 60_000);
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  if (!includeDate) return `${hh}:${mm} IST`;
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const mon = SHORT_MONTHS[date.getUTCMonth()] ?? '';
  return `${hh}:${mm} IST, ${dd} ${mon}`;
}

function formatInputDepartureWithDate(
  hhmm: string,
  travelDate: string,
  schedule: Awaited<ReturnType<typeof fetchScheduleShard>>,
  boardStationCode: string
): string | null {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm) || !/^\d{4}-\d{2}-\d{2}$/.test(travelDate)) {
    return null;
  }
  const boardStop = schedule?.stops.find((s) => s.stationCode === boardStationCode) ?? schedule?.stops[0];
  const dayOffset = boardStop?.dayOffset ?? 0;
  return formatIstTime(buildIstIsoTimestamp(travelDate, hhmm, dayOffset));
}

function stateBadgeClass(state: DataState): string {
  if (state === 'live/verified') return 'badge state-live';
  if (state === 'delayed/stale') return 'badge state-stale';
  if (state === 'predicted') return 'badge state-predicted';
  return 'badge state-unavailable';
}

function formatRiskLabel(level: RiskLevel): string {
  if (level === 'SAFE') return 'On track';
  if (level === 'AT_RISK') return 'Tight connection';
  if (level === 'MISSED_LIKELY') return 'Likely missed';
  return 'Schedule only';
}

function formatDataStateLabel(state: DataState): string {
  if (state === 'live/verified') return 'Live';
  if (state === 'delayed/stale') return 'Stale update';
  if (state === 'predicted') return 'Estimated';
  return 'No live data';
}

function formatProviderLabel(provenance: Provenance): string {
  if (provenance.dataState === 'unavailable') return 'Timetable';
  if (provenance.providerClass === 'official_feed') return 'Live feed';
  return 'Timetable';
}

function formatLastConnectedLabel(lastConnectedAt: string | null, nowMs: number): string {
  if (!lastConnectedAt) return 'Last connected: not yet';
  const parsedMs = Date.parse(lastConnectedAt);
  if (!Number.isFinite(parsedMs)) return 'Last connected: not yet';
  const elapsedSec = Math.max(0, Math.floor((nowMs - parsedMs) / 1000));
  if (elapsedSec < 60) return 'Last connected: just now';
  const elapsedMin = Math.floor(elapsedSec / 60);
  return `Last connected: ${formatDurationMinutes(elapsedMin)} ago`;
}

const DEFAULT_MIN_TRANSFER_MINUTES = 20;
const DEFAULT_ALERT_THRESHOLD_MINUTES = 15;

const STATION_SEARCH_ALIASES: Record<string, string> = {
  CSTM: 'CSMT Mumbai Chhatrapati Shivaji Terminus',
  BCT: 'MMCT Mumbai Central',
  ALD: 'PRYJ Prayagraj Allahabad',
  MGS: 'DDU Deen Dayal Upadhyaya Mughalsarai',
  JHS: 'VGLJ Virangana Lakshmibai Jhansi',
  HBJ: 'RKMP Rani Kamalapati Habibganj',
  FD: 'AYC Ayodhya Cantt Faizabad',
  SBC: 'Bengaluru KSR Bengaluru City',
  YPR: 'Bengaluru Yesvantpur',
  BNC: 'Bengaluru Cant',
  HWH: 'Kolkata Howrah',
  NDLS: 'Delhi New Delhi',
};

function getTodayIstDateString(): string {
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function parseYyyyMmDd(dateStr: string): { year: number; month: number; day: number } {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    const [ty, tm, td] = getTodayIstDateString().split('-').map(Number);
    return { year: ty, month: tm - 1, day: td };
  }
  return { year: y, month: m - 1, day: d };
}

function formatYyyyMmDd(year: number, monthIndex: number, day: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function formatDisplayDate(dateStr: string, todayStr: string): string {
  const { year, month, day } = parseYyyyMmDd(dateStr);
  const shortMonth = MONTH_NAMES[month]?.slice(0, 3) ?? '';
  const readable = `${String(day).padStart(2, '0')} ${shortMonth} ${year}`;
  return dateStr === todayStr ? `Today (${readable})` : readable;
}

function buildCalendarGrid(year: number, monthIndex: number): Array<{ dateStr: string; day: number } | null> {
  const firstWeekday = new Date(Date.UTC(year, monthIndex, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const cells: Array<{ dateStr: string; day: number } | null> = [];
  for (let i = 0; i < firstWeekday; i += 1) {
    cells.push(null);
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    cells.push({ dateStr: formatYyyyMmDd(year, monthIndex, day), day });
  }
  return cells;
}


interface TrainSpeedSummary {
  speedKmh: number;
  sourceLabel: string;
}

function computeTrainAverageSpeed(params: {
  trainNumber: string;
  boardCode: string;
  alightCode: string;
  catalog: StaticCatalogSummary | null;
  snapshot: LiveTrainRouteSnapshot | null;
  scheduledDepartureIso?: string;
  scheduledArrivalIso?: string;
  predictedArrivalIso?: string;
}): TrainSpeedSummary | null {
  const {
    trainNumber,
    boardCode,
    alightCode,
    catalog,
    snapshot,
    scheduledDepartureIso,
    scheduledArrivalIso,
    predictedArrivalIso,
  } = params;

  if (snapshot && snapshot.stops.length > 0) {
    const boardStop = snapshot.stops.find(
      (s) => s.stationCode?.toUpperCase() === boardCode.toUpperCase()
    );
    const alightStop = snapshot.stops.find(
      (s) => s.stationCode?.toUpperCase() === alightCode.toUpperCase()
    );
    if (
      boardStop?.distanceKm !== undefined &&
      alightStop?.distanceKm !== undefined &&
      alightStop.distanceKm > boardStop.distanceKm
    ) {
      const distKm = alightStop.distanceKm - boardStop.distanceKm;
      const depMs = Date.parse(
        boardStop.actualOrPredictedDepartureIso ??
          boardStop.actualOrPredictedArrivalIso ??
          scheduledDepartureIso ??
          ''
      );
      const arrMs = Date.parse(
        alightStop.actualOrPredictedArrivalIso ??
          alightStop.actualOrPredictedDepartureIso ??
          predictedArrivalIso ??
          scheduledArrivalIso ??
          ''
      );
      if (Number.isFinite(depMs) && Number.isFinite(arrMs) && arrMs > depMs) {
        const hours = (arrMs - depMs) / 3_600_000;
        const speedKmh = Math.round(distKm / hours);
        if (speedKmh > 0 && speedKmh < 300) {
          return { speedKmh, sourceLabel: 'Live average' };
        }
      }
    }
  }

  const meta = catalog?.trains.find((t) => t.trainNumber === trainNumber);
  const totalDistKm = snapshot?.totalDistanceKm ?? meta?.distanceKm ?? null;
  const durationMinutes = meta?.durationMinutes ?? null;
  if (totalDistKm && totalDistKm > 0 && durationMinutes && durationMinutes > 0) {
    const speedKmh = Math.round(totalDistKm / (durationMinutes / 60));
    if (speedKmh > 0 && speedKmh < 300) {
      return {
        speedKmh,
        sourceLabel: snapshot?.totalDistanceKm ? 'Live average' : 'Timetable average',
      };
    }
  }

  return null;
}

type ThemeMode = 'dark' | 'light';

function getInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem('transferiq:theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage errors
  }
  return 'light';
}

function buildFallbackStationMeta(code: string): StationMetadata {
  return {
    code,
    name: code,
    platforms: 8,
    defaultMinTransferMinutes: 20,
    transferTimeSource: 'user_configurable_estimate',
    accessibilityBufferMinutes: 8,
    boardingCutoffMinutes: 5,
  };
}

interface InAppAlert {
  id: string;
  toneClass: 'is-danger' | 'is-warn';
  message: string;
}

function addDaysToYyyyMmDd(dateStr: string, days: number): string {
  const p = parseYyyyMmDd(dateStr);
  const dt = new Date(Date.UTC(p.year, p.month, p.day + days));
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function TimePickerField({
  id,
  label,
  value,
  dateValue,
  minDateStr,
  todayDateStr,
  subLabel,
  onChange,
  onDateChange,
}: {
  id: string;
  label: string;
  value: string;
  dateValue: string;
  minDateStr?: string;
  todayDateStr: string;
  subLabel?: string | null;
  onChange: (hhmm: string) => void;
  onDateChange: (dateStr: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [calMonth, setCalMonth] = useState(() => {
    const p = parseYyyyMmDd(dateValue || todayDateStr);
    return { year: p.year, month: p.month };
  });
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const p = parseYyyyMmDd(dateValue || todayDateStr);
    setCalMonth({ year: p.year, month: p.month });
  }, [open, dateValue, todayDateStr]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const parsed = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  const selectedHour = parsed ? parsed[1].padStart(2, '0') : '06';
  const selectedMinute = parsed ? parsed[2].padStart(2, '0') : '00';
  const hours = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
  const minutes = ['00', '05', '10', '15', '20', '25', '30', '35', '40', '45', '50', '55'];

  const firstWeekday = new Date(Date.UTC(calMonth.year, calMonth.month, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(calMonth.year, calMonth.month + 1, 0)).getUTCDate();
  const calCells: Array<{ day: number; dateStr: string } | null> = [];
  for (let i = 0; i < firstWeekday; i += 1) calCells.push(null);
  for (let d = 1; d <= daysInMonth; d += 1) {
    const ds = `${calMonth.year}-${String(calMonth.month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    calCells.push({ day: d, dateStr: ds });
  }

  return (
    <div className="date-picker-field" ref={wrapRef}>
      <span className="field-label-text" id={`${id}-label`}>
        {label}
      </span>
      <button
        type="button"
        id={id}
        className="date-trigger"
        aria-labelledby={`${id}-label`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="tabular-nums">
          {value ? `${value} IST · ${formatDisplayDate(dateValue || todayDateStr, todayDateStr)}` : `Select date & time`}
        </span>
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="3" y="4" width="18" height="18" rx="2" />
          <line x1="16" y1="2" x2="16" y2="6" />
          <line x1="8" y1="2" x2="8" y2="6" />
          <line x1="3" y1="10" x2="21" y2="10" />
        </svg>
      </button>
      {subLabel && <span className="helper-text tabular-nums">{subLabel}</span>}

      {open && (
        <div className="calendar-popover" role="dialog" aria-label={`Choose ${label}`}>
          <div className="calendar-header">
            <button
              type="button"
              className="calendar-nav-btn"
              aria-label="Previous month"
              onClick={() =>
                setCalMonth((prev) => {
                  const s = new Date(Date.UTC(prev.year, prev.month - 1, 1));
                  return { year: s.getUTCFullYear(), month: s.getUTCMonth() };
                })
              }
            >
              &lt;
            </button>
            <span className="calendar-month-title tabular-nums">
              {MONTH_NAMES[calMonth.month]} {calMonth.year}
            </span>
            <button
              type="button"
              className="calendar-nav-btn"
              aria-label="Next month"
              onClick={() =>
                setCalMonth((prev) => {
                  const s = new Date(Date.UTC(prev.year, prev.month + 1, 1));
                  return { year: s.getUTCFullYear(), month: s.getUTCMonth() };
                })
              }
            >
              &gt;
            </button>
          </div>

          <div className="calendar-weekdays" aria-hidden="true">
            <span>Su</span><span>Mo</span><span>Tu</span><span>We</span><span>Th</span><span>Fr</span><span>Sa</span>
          </div>

          <div className="calendar-grid">
            {calCells.map((cell, idx) =>
              cell === null ? (
                <span key={`empty-${idx}`} className="calendar-cell-empty" />
              ) : (
                <button
                  type="button"
                  key={cell.dateStr}
                  className={[
                    'calendar-day',
                    cell.dateStr === dateValue ? 'is-selected' : '',
                    cell.dateStr === todayDateStr ? 'is-today' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  aria-pressed={cell.dateStr === dateValue}
                  onClick={() => onDateChange(cell.dateStr)}
                >
                  {cell.day}
                </button>
              )
            )}
          </div>

          <div className="calendar-header" style={{ marginTop: 'var(--space-2)' }}>
            <span className="calendar-month-title">Hour (IST)</span>
            <span className="calendar-month-title tabular-nums">
              {selectedHour}:{selectedMinute}
            </span>
          </div>
          <div className="time-grid-hours">
            {hours.map((hh) => (
              <button
                type="button"
                key={hh}
                className={['calendar-day', hh === selectedHour ? 'is-selected' : '']
                  .filter(Boolean)
                  .join(' ')}
                aria-pressed={hh === selectedHour}
                onClick={() => onChange(`${hh}:${selectedMinute}`)}
              >
                {hh}
              </button>
            ))}
          </div>

          <div className="calendar-header" style={{ marginTop: 'var(--space-2)' }}>
            <span className="calendar-month-title">Minute</span>
            <input
              type="number"
              min={0}
              max={59}
              aria-label="Exact minute"
              value={Number(selectedMinute)}
              onChange={(e) => {
                const n = Math.max(0, Math.min(59, Number(e.target.value) || 0));
                onChange(`${selectedHour}:${String(n).padStart(2, '0')}`);
              }}
              style={{ width: 64, minHeight: 30, padding: '2px 6px', fontSize: '0.75rem' }}
            />
          </div>
          <div className="time-grid-minutes">
            {minutes.map((mm) => (
              <button
                type="button"
                key={mm}
                className={['calendar-day', mm === selectedMinute ? 'is-selected' : '']
                  .filter(Boolean)
                  .join(' ')}
                aria-pressed={mm === selectedMinute}
                onClick={() => {
                  onChange(`${selectedHour}:${mm}`);
                  setOpen(false);
                }}
              >
                :{mm}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function App() {
  const todayDateStr = useMemo(() => getTodayIstDateString(), []);
  const [travelDate, setTravelDate] = useState<string>(todayDateStr);
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);
  const [calendarMonth, setCalendarMonth] = useState<{ year: number; month: number }>(() => {
    const parsed = parseYyyyMmDd(getTodayIstDateString());
    return { year: parsed.year, month: parsed.month };
  });
  const datePickerRef = useRef<HTMLDivElement | null>(null);

  const [origin, setOrigin] = useState('');
  const [interchange, setInterchange] = useState('');
  const [destination, setDestination] = useState('');
  const [leg1TrainNo, setLeg1TrainNo] = useState('');
  const [leg2TrainNo, setLeg2TrainNo] = useState('');
  const [leg1DepartureTime, setLeg1DepartureTime] = useState('');
  const [leg2DepartureTime, setLeg2DepartureTime] = useState('');
  const [leg1DepartureDate, setLeg1DepartureDate] = useState('');
  const [leg2DepartureDate, setLeg2DepartureDate] = useState('');
  const [showAllStations, setShowAllStations] = useState(false);

  // Real browser connectivity & live API state
  const liveConfig = useMemo(() => getLiveFeedConfig(), []);
  const [isBrowserOffline, setIsBrowserOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [connectionLost, setConnectionLost] = useState(false);
  const [dismissedConnectionToast, setDismissedConnectionToast] = useState(false);
  const [dismissedOfflineToast, setDismissedOfflineToast] = useState(false);
  const [activeInAppAlert, setActiveInAppAlert] = useState<InAppAlert | null>(null);
  const [dismissedInAppAlertId, setDismissedInAppAlertId] = useState<string | null>(null);
  const [browserPermission, setBrowserPermission] = useState<BrowserAlertPermission>(() =>
    getBrowserAlertPermission()
  );
  const [alertStatusMessage, setAlertStatusMessage] = useState<string | null>(null);
  const [showDataDetails, setShowDataDetails] = useState(false);
  const [lastConnectedAt, setLastConnectedAt] = useState<string | null>(() => loadLastConnectedAt());
  const [liveObservationsByKey, setLiveObservationsByKey] = useState<Record<string, TrainObservation>>(() =>
    loadCachedLiveObservations()
  );
  const [liveSnapshotsByKey, setLiveSnapshotsByKey] = useState<Record<string, LiveTrainRouteSnapshot>>(() =>
    loadCachedLiveRouteSnapshots()
  );
  const [nowTickMs, setNowTickMs] = useState<number>(() => Date.now());
  const [isFetchingLive, setIsFetchingLive] = useState(false);
  const [checkingFallbackTrain, setCheckingFallbackTrain] = useState<string | null>(null);
  const [liveRefreshTick, setLiveRefreshTick] = useState(0);

  const [cachedPack, setCachedPack] = useState<OfflineJourneyPack | null>(null);
  const [alertHistory, setAlertHistory] = useState<AlertHistoryEntry[]>(() => loadAlertHistory());

  // Server-driven trip pack, SMS alerts, and offline mutation queue
  const [serverPack, setServerPack] = useState<TripPackViewModel | null>(null);
  const [serverHealthy, setServerHealthy] = useState<boolean | null>(null);
  const [smsEnabled, setSmsEnabled] = useState(false);
  const [smsFormOpen, setSmsFormOpen] = useState(false);
  const [phone, setPhone] = useState(() => getRememberedPhone());
  const [rememberPhone, setRememberPhone] = useState(() => Boolean(getRememberedPhone()));
  const [smsBusy, setSmsBusy] = useState(false);
  const [testAlertBusy, setTestAlertBusy] = useState(false);
  const [smsMessage, setSmsMessage] = useState<string | null>(null);
  const [pendingActions, setPendingActions] = useState<PendingAction[]>(() => loadPendingActions());
  const serverSyncKeyRef = useRef('');

  // Static DataMeet CC0 railway timetable catalog (stations & schedules)
  const [fullCatalog, setFullCatalog] = useState<StaticCatalogSummary | null>(null);
  const [staticLeg1Schedule, setStaticLeg1Schedule] = useState<Awaited<ReturnType<typeof fetchScheduleShard>>>(null);
  const [staticLeg2Schedule, setStaticLeg2Schedule] = useState<Awaited<ReturnType<typeof fetchScheduleShard>>>(null);
  // Full timetable schedules (all intermediate stops) for the route gauge
  const [fullStaticLeg1Schedule, setFullStaticLeg1Schedule] = useState<
    Awaited<ReturnType<typeof fetchStaticScheduleShard>>
  >(null);
  const [fullStaticLeg2Schedule, setFullStaticLeg2Schedule] = useState<
    Awaited<ReturnType<typeof fetchStaticScheduleShard>>
  >(null);
  const [leg1CorridorSchedules, setLeg1CorridorSchedules] = useState<
    Awaited<ReturnType<typeof fetchCorridorSchedules>>
  >([]);
  const [staticFallbackSchedules, setStaticFallbackSchedules] = useState<
    Awaited<ReturnType<typeof fetchCorridorSchedules>>
  >([]);
  const [isLoadingCatalog, setIsLoadingCatalog] = useState(true);
  const [isLoadingShards, setIsLoadingShards] = useState(false);
  const [loadedLeg1CorridorKey, setLoadedLeg1CorridorKey] = useState('');
  const [loadedLeg2CorridorKey, setLoadedLeg2CorridorKey] = useState('');
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);

  const celebrationRef = useRef<CelebrationBurstHandle | null>(null);
  const [openTopbarPanel, setOpenTopbarPanel] = useState<'alerts' | 'history' | null>(null);
  const dynamicAlertStateRef = useRef<TripAlertState | null>(null);
  const lastAutoAlertSignalRef = useRef('');
  const lastAutoSuppressedLogRef = useRef('');
  const [isLoadingScreenDone, setIsLoadingScreenDone] = useState(false);
  const lastVerdictStateRef = useRef<'none' | 'non_safe' | 'safe'>('none');
  const hasCelebratedThisLoadRef = useRef(false);
  const [isScreenShaking, setIsScreenShaking] = useState(false);
  const [isRedFlashing, setIsRedFlashing] = useState(false);
  const lastIncorrectOrderKeyRef = useRef('');
  const hasMountedTripBuilderRef = useRef(false);

  // Relative clock tick every 15s for "Last connected" and observation freshness
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowTickMs(Date.now());
    }, 15_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!isCalendarOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (datePickerRef.current && !datePickerRef.current.contains(event.target as Node)) {
        setIsCalendarOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsCalendarOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [isCalendarOpen]);

  useEffect(() => {
    if (!openTopbarPanel) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.('.topbar-panel, .topbar-menu-trigger')) return;
      setOpenTopbarPanel(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenTopbarPanel(null);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openTopbarPanel]);

  const calendarCells = useMemo(
    () => buildCalendarGrid(calendarMonth.year, calendarMonth.month),
    [calendarMonth]
  );

  const shiftCalendarMonth = (delta: number) => {
    setCalendarMonth((prev) => {
      const shifted = new Date(Date.UTC(prev.year, prev.month + delta, 1));
      return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() };
    });
  };

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'light' ? '#f6f1e7' : '#12151c');
    }
    try {
      localStorage.setItem('transferiq:theme', theme);
    } catch {
      // Ignore storage errors
    }
  }, [theme]);

  const loadStaticCatalogWithFeedback = async () => {
    setIsLoadingCatalog(true);
    setCatalogError(null);
    try {
      const loaded = await loadDataMeetCatalog();
      setFullCatalog(loaded);
    } catch (error) {
      console.error('[TransferIQ Catalog]', error);
      const message =
        error instanceof Error ? error.message : 'Unable to load the railway timetable catalog.';
      setCatalogError(message);
    } finally {
      setIsLoadingCatalog(false);
    }
  };

  // Check backend /api/health and auto-restore active non-expired trip on cold reload
  useEffect(() => {
    void checkServerHealth()
      .then((res) => {
        const ok = Boolean(res.ok);
        setServerHealthy(ok);
        setBackendCatalogAvailability(ok);
      })
      .catch(() => {
        setServerHealthy(false);
        setBackendCatalogAvailability(false);
      });

    try {
      const raw = localStorage.getItem('transferiq:last_pack_v2');
      if (!raw) return;
      const saved = JSON.parse(raw) as TripPackViewModel;
      if (
        saved?.trip?.status === 'ACTIVE' &&
        Date.parse(saved.trip.expiresAtIso) > Date.now()
      ) {
        setServerPack(saved);
        setSmsEnabled(Boolean(saved.notificationState?.enabled));
        setOrigin((prev) => prev || saved.trip.origin);
        setInterchange((prev) => prev || saved.trip.interchange);
        setDestination((prev) => prev || saved.trip.destination);
        setTravelDate(saved.trip.travelDate);
        setLeg1TrainNo((prev) => prev || saved.trip.leg1.trainNumber);
        setLeg2TrainNo((prev) => prev || saved.trip.leg2.trainNumber);
        const l1Ist = new Date(Date.parse(saved.trip.leg1.scheduledDepartureIso) + 330 * 60_000);
        const l2Ist = new Date(Date.parse(saved.trip.leg2.scheduledDepartureIso) + 330 * 60_000);
        setLeg1DepartureDate(
          `${l1Ist.getUTCFullYear()}-${String(l1Ist.getUTCMonth() + 1).padStart(2, '0')}-${String(l1Ist.getUTCDate()).padStart(2, '0')}`
        );
        setLeg1DepartureTime(
          `${String(l1Ist.getUTCHours()).padStart(2, '0')}:${String(l1Ist.getUTCMinutes()).padStart(2, '0')}`
        );
        setLeg2DepartureDate(
          `${l2Ist.getUTCFullYear()}-${String(l2Ist.getUTCMonth() + 1).padStart(2, '0')}-${String(l2Ist.getUTCDate()).padStart(2, '0')}`
        );
        setLeg2DepartureTime(
          `${String(l2Ist.getUTCHours()).padStart(2, '0')}:${String(l2Ist.getUTCMinutes()).padStart(2, '0')}`
        );
      }
    } catch {
      /* ignore corrupt cache */
    }
  }, []);

  // Load DataMeet CC0 station & train catalog on startup
  useEffect(() => {
    void loadStaticCatalogWithFeedback();
  }, []);

  const currentLeg1CorridorKey =
    origin && interchange && origin !== interchange ? `${origin}->${interchange}` : '';
  const currentLeg2CorridorKey =
    interchange && destination && interchange !== destination ? `${interchange}->${destination}` : '';
  const isLoadingLeg1Corridor = Boolean(
    currentLeg1CorridorKey && loadedLeg1CorridorKey !== currentLeg1CorridorKey
  );
  const isLoadingLeg2Corridor = Boolean(
    currentLeg2CorridorKey && loadedLeg2CorridorKey !== currentLeg2CorridorKey
  );

  // Load schedule shards and forward-only corridor trains when stations or trains change
  useEffect(() => {
    if (!fullCatalog) return;
    if (!leg1TrainNo && !leg2TrainNo && !currentLeg1CorridorKey && !currentLeg2CorridorKey) {
      setStaticLeg1Schedule(null);
      setStaticLeg2Schedule(null);
      setFullStaticLeg1Schedule(null);
      setFullStaticLeg2Schedule(null);
      setLeg1CorridorSchedules([]);
      setStaticFallbackSchedules([]);
      setLoadedLeg1CorridorKey('');
      setLoadedLeg2CorridorKey('');
      setIsLoadingShards(false);
      return;
    }

    let cancelled = false;
    setIsLoadingShards(true);
    setCatalogError(null);
    Promise.allSettled([
      leg1TrainNo ? fetchScheduleShard(leg1TrainNo) : Promise.resolve(null),
      leg2TrainNo ? fetchScheduleShard(leg2TrainNo) : Promise.resolve(null),
      currentLeg1CorridorKey
        ? fetchCorridorSchedules(fullCatalog, origin, interchange)
        : Promise.resolve([]),
      currentLeg2CorridorKey
        ? fetchCorridorSchedules(fullCatalog, interchange, destination)
        : Promise.resolve([]),
      leg1TrainNo ? fetchStaticScheduleShard(leg1TrainNo) : Promise.resolve(null),
      leg2TrainNo ? fetchStaticScheduleShard(leg2TrainNo) : Promise.resolve(null),
    ])
      .then(([r1, r2, rLeg1, rLeg2, rFull1, rFull2]) => {
        if (cancelled) return;
        const errors: string[] = [];

        if (r1.status === 'fulfilled') setStaticLeg1Schedule(r1.value);
        else {
          console.error('[TransferIQ Shards] Leg 1 shard error:', r1.reason);
          errors.push(r1.reason instanceof Error ? r1.reason.message : 'Could not load the first train schedule.');
        }

        if (r2.status === 'fulfilled') setStaticLeg2Schedule(r2.value);
        else {
          console.error('[TransferIQ Shards] Leg 2 shard error:', r2.reason);
          errors.push(r2.reason instanceof Error ? r2.reason.message : 'Could not load the second train schedule.');
        }

        // Full timetable shards are optional; failures fall back to API stops only.
        setFullStaticLeg1Schedule(rFull1.status === 'fulfilled' ? rFull1.value : null);
        setFullStaticLeg2Schedule(rFull2.status === 'fulfilled' ? rFull2.value : null);

        if (rLeg1.status === 'fulfilled') {
          setLeg1CorridorSchedules(rLeg1.value);
          setLoadedLeg1CorridorKey(currentLeg1CorridorKey);
        } else {
          console.error('[TransferIQ Shards] Leg 1 corridor error:', rLeg1.reason);
          setLeg1CorridorSchedules([]);
          setLoadedLeg1CorridorKey(currentLeg1CorridorKey);
          errors.push(
            rLeg1.reason instanceof Error ? rLeg1.reason.message : 'Could not load trains for the first part of your trip.'
          );
        }

        if (rLeg2.status === 'fulfilled') {
          setStaticFallbackSchedules(rLeg2.value);
          setLoadedLeg2CorridorKey(currentLeg2CorridorKey);
        } else {
          console.error('[TransferIQ Shards] Leg 2 corridor error:', rLeg2.reason);
          setStaticFallbackSchedules([]);
          setLoadedLeg2CorridorKey(currentLeg2CorridorKey);
          errors.push(
            rLeg2.reason instanceof Error ? rLeg2.reason.message : 'Could not load trains for the second part of your trip.'
          );
        }

        if (errors.length > 0) setCatalogError(errors[0]);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingShards(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    fullCatalog,
    origin,
    interchange,
    destination,
    leg1TrainNo,
    leg2TrainNo,
    currentLeg1CorridorKey,
    currentLeg2CorridorKey,
  ]);

  // Two scopes for the station pickers:
  //  - key: stations served by at least one train in the catalog (default)
  //  - all: every station in the catalog, including stops with no service data
  // Both are ordered by importance score so major hubs surface first.
  const { keyStations, allStations } = useMemo(() => {
    if (!fullCatalog) return { keyStations: [], allStations: [] };
    const { stations, stationTrains, trains } = fullCatalog;
    const hasStationTrainIndex = Object.keys(stationTrains).length > 0;
    const trainByNo = new Map(trains.map((t) => [t.trainNumber, t]));
    const majorTypes = new Set(['Raj', 'Shtb', 'Drnt', 'JShtb', 'SKr', 'GR', 'SF', 'Exp', 'Mail']);
    const scoreCache = new Map<string, number>();
    const stationScore = (code: string) => {
      const cached = scoreCache.get(code);
      if (cached !== undefined) return cached;
      const list = stationTrains[code] ?? [];
      let score = list.length;
      for (const num of list) {
        const meta = trainByNo.get(num);
        if (!meta) continue;
        if (meta.type && majorTypes.has(meta.type)) score += 10;
        if (meta.fromStationCode === code || meta.toStationCode === code) score += 8;
      }
      scoreCache.set(code, score);
      return score;
    };
    const byImportance = (a: StationMetadata, b: StationMetadata) => {
      const diff = stationScore(b.code) - stationScore(a.code);
      return diff !== 0 ? diff : a.code.localeCompare(b.code);
    };
    const withAliases = (s: StationMetadata) =>
      STATION_SEARCH_ALIASES[s.code] ? { ...s, keywords: STATION_SEARCH_ALIASES[s.code] } : s;

    const allStations = [...stations].sort(byImportance).map(withAliases);
    const keyStations = hasStationTrainIndex
      ? [...stations]
          .filter((s) => (stationTrains[s.code]?.length ?? 0) > 0)
          .sort(byImportance)
          .map(withAliases)
      : allStations;
    return { keyStations, allStations };
  }, [fullCatalog]);

  const availableStations = showAllStations ? allStations : keyStations;

  // Gauge schedules merge API stop times with the full timetable stops so the
  // "All stations" view can render every intermediate station on each leg.
  const gaugeLeg1Schedule = useMemo(
    () => mergeScheduleWithFullStops(staticLeg1Schedule, fullStaticLeg1Schedule),
    [staticLeg1Schedule, fullStaticLeg1Schedule]
  );
  const gaugeLeg2Schedule = useMemo(
    () => mergeScheduleWithFullStops(staticLeg2Schedule, fullStaticLeg2Schedule),
    [staticLeg2Schedule, fullStaticLeg2Schedule]
  );

  const interchangeMeta = useMemo(() => {
    if (fullCatalog && interchange) {
      const found = fullCatalog.stations.find((s) => s.code === interchange);
      if (found) return found;
    }
    return buildFallbackStationMeta(interchange || 'HUB');
  }, [fullCatalog, interchange]);

  const leg1TrainOptions = useMemo(() => {
    if (!fullCatalog) return [];
    if (currentLeg1CorridorKey) {
      if (isLoadingLeg1Corridor) return [];
      return leg1CorridorSchedules.map((s) => ({
        trainNumber: s.trainNumber,
        trainName: s.trainName,
      }));
    }
    const singleStation = origin || interchange;
    if (singleStation) {
      const allowed = new Set(fullCatalog.stationTrains[singleStation] ?? []);
      return fullCatalog.trains.filter((t) => allowed.has(t.trainNumber));
    }
    return fullCatalog.trains;
  }, [
    fullCatalog,
    origin,
    interchange,
    currentLeg1CorridorKey,
    isLoadingLeg1Corridor,
    leg1CorridorSchedules,
  ]);

  const leg2TrainOptions = useMemo(() => {
    if (!fullCatalog) return [];
    if (currentLeg2CorridorKey) {
      if (isLoadingLeg2Corridor) return [];
      return staticFallbackSchedules.map((s) => ({
        trainNumber: s.trainNumber,
        trainName: s.trainName,
      }));
    }
    const singleStation = interchange || destination;
    if (singleStation) {
      const allowed = new Set(fullCatalog.stationTrains[singleStation] ?? []);
      return fullCatalog.trains.filter((t) => allowed.has(t.trainNumber));
    }
    return fullCatalog.trains;
  }, [
    fullCatalog,
    interchange,
    destination,
    currentLeg2CorridorKey,
    isLoadingLeg2Corridor,
    staticFallbackSchedules,
  ]);

  const leg1TrainComboboxOptions = useMemo(
    () => leg1TrainOptions.map((t) => ({ code: t.trainNumber, name: t.trainName })),
    [leg1TrainOptions]
  );

  const leg2TrainComboboxOptions = useMemo(
    () => leg2TrainOptions.map((t) => ({ code: t.trainNumber, name: t.trainName })),
    [leg2TrainOptions]
  );

  useEffect(() => {
    if (!fullCatalog || isLoadingShards || isLoadingLeg1Corridor) return;
    if (origin && interchange && origin === interchange) {
      if (leg1TrainNo) setLeg1TrainNo('');
      if (leg1DepartureTime) setLeg1DepartureTime('');
      return;
    }
    if (
      (currentLeg1CorridorKey || origin || interchange) &&
      leg1TrainNo &&
      !leg1TrainOptions.some((t) => t.trainNumber === leg1TrainNo)
    ) {
      setLeg1TrainNo('');
      setLeg1DepartureTime('');
    }
  }, [
    fullCatalog,
    isLoadingShards,
    isLoadingLeg1Corridor,
    currentLeg1CorridorKey,
    origin,
    interchange,
    leg1TrainOptions,
    leg1TrainNo,
    leg1DepartureTime,
  ]);

  useEffect(() => {
    if (!fullCatalog || isLoadingShards || isLoadingLeg2Corridor) return;
    if (interchange && destination && interchange === destination) {
      if (leg2TrainNo) setLeg2TrainNo('');
      if (leg2DepartureTime) setLeg2DepartureTime('');
      return;
    }
    if (
      (currentLeg2CorridorKey || interchange || destination) &&
      leg2TrainNo &&
      !leg2TrainOptions.some((t) => t.trainNumber === leg2TrainNo)
    ) {
      setLeg2TrainNo('');
      setLeg2DepartureTime('');
    }
  }, [
    fullCatalog,
    isLoadingShards,
    isLoadingLeg2Corridor,
    currentLeg2CorridorKey,
    interchange,
    destination,
    leg2TrainOptions,
    leg2TrainNo,
    leg2DepartureTime,
  ]);

  useEffect(() => {
    if (!staticLeg1Schedule) return;
    const boardStop =
      staticLeg1Schedule.stops.find((s) => s.stationCode === origin) ?? staticLeg1Schedule.stops[0];
    const dep = boardStop?.scheduledDeparture ?? boardStop?.scheduledArrival;
    if (dep) {
      setLeg1DepartureTime(dep);
    }
  }, [staticLeg1Schedule, origin]);

  useEffect(() => {
    if (!staticLeg2Schedule) return;
    const boardStop =
      staticLeg2Schedule.stops.find((s) => s.stationCode === interchange) ??
      staticLeg2Schedule.stops[0];
    const dep = boardStop?.scheduledDeparture ?? boardStop?.scheduledArrival;
    if (dep) {
      setLeg2DepartureTime(dep);
    }
  }, [staticLeg2Schedule, interchange]);

  const hasRouteConflict = Boolean(
    (origin && interchange && origin === interchange) ||
      (interchange && destination && interchange === destination) ||
      (origin && destination && origin === destination) ||
      (leg1TrainNo && leg2TrainNo && leg1TrainNo === leg2TrainNo)
  );

  // Only reset Leg 1 override when Travel date changes; keep Leg 2 independent for multi-day layovers
  useEffect(() => {
    setLeg1DepartureDate('');
  }, [travelDate]);

  const l1EffectiveDateStr = useMemo(() => {
    if (leg1DepartureDate) return leg1DepartureDate;
    const l1Board =
      staticLeg1Schedule?.stops.find((s) => s.stationCode === origin) ?? staticLeg1Schedule?.stops[0];
    return addDaysToYyyyMmDd(travelDate, l1Board?.dayOffset ?? 0);
  }, [leg1DepartureDate, staticLeg1Schedule, origin, travelDate]);

  const l1ArrivalInfo = useMemo(() => {
    const l1Board =
      staticLeg1Schedule?.stops.find((s) => s.stationCode === origin) ?? staticLeg1Schedule?.stops[0];
    const l1Alight =
      staticLeg1Schedule?.stops.find((s) => s.stationCode === interchange) ??
      staticLeg1Schedule?.stops[staticLeg1Schedule.stops.length - 1];
    const daySpan = l1Board && l1Alight ? Math.max(0, l1Alight.dayOffset - l1Board.dayOffset) : 0;
    return {
      dateStr: addDaysToYyyyMmDd(l1EffectiveDateStr, daySpan),
      hhmm: l1Alight?.scheduledArrival ?? l1Alight?.scheduledDeparture ?? '11:20',
    };
  }, [l1EffectiveDateStr, staticLeg1Schedule, origin, interchange]);

  const l2EffectiveDateStr = useMemo(() => {
    if (leg2DepartureDate) return leg2DepartureDate;
    const l2Board =
      staticLeg2Schedule?.stops.find((s) => s.stationCode === interchange) ??
      staticLeg2Schedule?.stops[0];
    const l2DepHhMm =
      (/^([01]\d|2[0-3]):[0-5]\d$/.test(leg2DepartureTime) ? leg2DepartureTime : null) ??
      l2Board?.scheduledDeparture ??
      '12:10';
    // Smart default: if Leg 2 departs at an earlier clock time than Leg 1 arrives, default to the next day
    if (l2DepHhMm < l1ArrivalInfo.hhmm) {
      return addDaysToYyyyMmDd(l1ArrivalInfo.dateStr, 1);
    }
    return l1ArrivalInfo.dateStr;
  }, [leg2DepartureDate, staticLeg2Schedule, interchange, leg2DepartureTime, l1ArrivalInfo]);

  // Build canonical Trip only from verified static DataMeet train schedules (never demo fixtures)
  const trip: Trip | null = useMemo(() => {
    if (
      !origin ||
      !interchange ||
      !destination ||
      !leg1TrainNo ||
      !leg2TrainNo ||
      hasRouteConflict ||
      !staticLeg1Schedule ||
      !staticLeg2Schedule
    ) {
      return null;
    }

    const l1Board =
      staticLeg1Schedule.stops.find((s) => s.stationCode === origin) ?? staticLeg1Schedule.stops[0];
    const l1Alight =
      staticLeg1Schedule.stops.find((s) => s.stationCode === interchange) ??
      staticLeg1Schedule.stops[staticLeg1Schedule.stops.length - 1];

    const l2Board =
      staticLeg2Schedule.stops.find((s) => s.stationCode === interchange) ??
      staticLeg2Schedule.stops[0];
    const l2Alight =
      staticLeg2Schedule.stops.find((s) => s.stationCode === destination) ??
      staticLeg2Schedule.stops[staticLeg2Schedule.stops.length - 1];

    const isHhMm = (val: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(val);
    const l1DepartureHhMm = isHhMm(leg1DepartureTime)
      ? leg1DepartureTime
      : (l1Board.scheduledDeparture ?? '06:00');
    const l2DepartureHhMm = isHhMm(leg2DepartureTime)
      ? leg2DepartureTime
      : (l2Board.scheduledDeparture ?? '12:10');

    const l1EffectiveDate = l1EffectiveDateStr;
    const l2EffectiveDate = l2EffectiveDateStr;

    return {
      tripId: buildSelectionTripId({
        origin,
        interchange,
        destination,
        travelDate,
        leg1TrainNumber: staticLeg1Schedule.trainNumber,
        leg2TrainNumber: staticLeg2Schedule.trainNumber,
      }),
      origin,
      interchange,
      destination,
      travelDate,
      leg1: {
        trainNumber: staticLeg1Schedule.trainNumber,
        trainName: staticLeg1Schedule.trainName,
        boardingStation: l1Board.stationCode,
        alightingStation: l1Alight.stationCode,
        scheduledDepartureIso: buildIstIsoTimestamp(
          l1EffectiveDate,
          l1DepartureHhMm,
          0
        ),
        scheduledArrivalIso: buildIstIsoTimestamp(
          l1EffectiveDate,
          l1Alight.scheduledArrival ?? '11:20',
          Math.max(0, l1Alight.dayOffset - l1Board.dayOffset)
        ),
        platform: l1Alight.platform,
      },
      leg2: {
        trainNumber: staticLeg2Schedule.trainNumber,
        trainName: staticLeg2Schedule.trainName,
        boardingStation: l2Board.stationCode,
        alightingStation: l2Alight.stationCode,
        scheduledDepartureIso: buildIstIsoTimestamp(
          l2EffectiveDate,
          l2DepartureHhMm,
          0
        ),
        scheduledArrivalIso: buildIstIsoTimestamp(
          l2EffectiveDate,
          l2Alight.scheduledArrival ?? '13:45',
          Math.max(0, l2Alight.dayOffset - l2Board.dayOffset)
        ),
        platform: l2Board.platform,
      },
      minTransferMinutes: DEFAULT_MIN_TRANSFER_MINUTES,
      transferTimeSource: interchangeMeta.transferTimeSource,
      boardingCutoffMinutes: interchangeMeta.boardingCutoffMinutes,
      alertThresholdMinutes: DEFAULT_ALERT_THRESHOLD_MINUTES,
      quietHours: {
        enabled: false,
        startHourLocal: 23,
        endHourLocal: 6,
        allowCriticalOverride: true,
      },
      updatedAt: new Date().toISOString(),
      deviceSyncVersion: 1,
    };
  }, [
    origin,
    interchange,
    destination,
    travelDate,
    leg1DepartureTime,
    leg2DepartureTime,
    leg1DepartureDate,
    leg2DepartureDate,
    l1EffectiveDateStr,
    l2EffectiveDateStr,
    interchangeMeta,
    staticLeg1Schedule,
    staticLeg2Schedule,
  ]);

  const isLeg1AfterLeg2 = Boolean(
    trip &&
      (Date.parse(trip.leg1.scheduledArrivalIso) > Date.parse(trip.leg2.scheduledDepartureIso) ||
        Date.parse(trip.leg1.scheduledDepartureIso) > Date.parse(trip.leg2.scheduledDepartureIso))
  );

  const areAllTrainIdentitiesReady = Boolean(
    trip &&
      !hasRouteConflict &&
      /^\d{4}-\d{2}-\d{2}$/.test(travelDate) &&
      leg1TrainNo &&
      leg2TrainNo &&
      /^([01]\d|2[0-3]):[0-5]\d$/.test(leg1DepartureTime) &&
      /^([01]\d|2[0-3]):[0-5]\d$/.test(leg2DepartureTime)
  );

  const [committedSearchKey, setCommittedSearchKey] = useState('');
  const currentSearchKey = areAllTrainIdentitiesReady
    ? `${origin}|${interchange}|${destination}|${travelDate}|${leg1TrainNo}|${leg2TrainNo}|${leg1DepartureTime}|${leg2DepartureTime}`
    : '';
  const isSearchCommitted = Boolean(
    areAllTrainIdentitiesReady && committedSearchKey === currentSearchKey
  );
  // Deterministic trip id shared with the local/AWS backend. Available even
  // offline or before POST /trips succeeds, so SMS/complete actions can be
  // queued and later flushed against the same server trip.
  const activeServerTripId =
    trip && areAllTrainIdentitiesReady && !isLeg1AfterLeg2 ? trip.tripId : '';

  const nowIso = useMemo(() => new Date(nowTickMs).toISOString(), [nowTickMs]);

  // Listen to browser online/offline transitions. Reconnect does not fetch
  // live train status automatically; the user triggers Search / Reload.
  useEffect(() => {
    const onOnline = async () => {
      const hasInternet = await checkInternetConnectivity();
      setIsBrowserOffline(!hasInternet);
      clearLiveApiCache();
      if (hasInternet) {
        try {
          const health = await checkServerHealth();
          setServerHealthy(Boolean(health.ok));
          setBackendCatalogAvailability(Boolean(health.ok));
        } catch {
          setServerHealthy(false);
        }
      }
      const pending = await listPendingMutations();
      for (const item of pending) {
        const ok = await reconcilePendingMutation(item);
        if (ok) await clearPendingMutation(item.id);
      }
    };
    const onOffline = () => {
      setIsBrowserOffline(true);
      setConnectionLost(true);
      setDismissedConnectionToast(false);
      setDismissedOfflineToast(false);
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Fetch live Leg 1 + Leg 2 train observations ONLY on manual Search / Reload click
  useEffect(() => {
    if (!areAllTrainIdentitiesReady || !isSearchCommitted || liveRefreshTick === 0) {
      setIsFetchingLive(false);
      return;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsFetchingLive(false);
      setIsBrowserOffline(true);
      setConnectionLost(true);
      setDismissedConnectionToast(false);
      setDismissedOfflineToast(false);
      return;
    }

    if (!hasLiveFeedSource(liveConfig)) {
      console.error('[TransferIQ Live API] No live API endpoint configured.');
      void checkInternetConnectivity().then((online) => {
        setIsBrowserOffline(!online);
        setConnectionLost(true);
        setDismissedConnectionToast(false);
        if (!online) setDismissedOfflineToast(false);
      });
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    let pollTimer: number | undefined;
    let initialTimer: number | undefined;

    setIsFetchingLive(true);

    const pauseMs = (ms: number) =>
      new Promise<void>((resolve) => {
        const t = window.setTimeout(resolve, ms);
        controller.signal.addEventListener(
          'abort',
          () => {
            window.clearTimeout(t);
            resolve();
          },
          { once: true }
        );
      });

    const recordLiveSuccess = (updates: Record<string, TrainObservation>) => {
      const connectedIso = new Date().toISOString();
      setLastConnectedAt(connectedIso);
      saveLastConnectedAt(connectedIso);
      setNowTickMs(Date.parse(connectedIso));
      setConnectionLost(false);
      setDismissedConnectionToast(false);
      setDismissedOfflineToast(false);
      setLiveObservationsByKey((prev) => {
        const merged = { ...prev, ...updates };
        saveCachedLiveObservations(merged);
        return merged;
      });
      setLiveSnapshotsByKey(loadCachedLiveRouteSnapshots());
    };

    const runFetch = async () => {
      if (cancelled) return;
      setIsFetchingLive(true);

      const updates: Record<string, TrainObservation> = {};
      let hadConnectionError = false;
      let hadUnavailableResponse = false;
      let hitRateLimit = false;

      try {
        try {
          const leg1Val = await fetchLiveTrainObservation(
            { trainNumber: leg1TrainNo, travelDate: l1EffectiveDateStr },
            liveConfig,
            { signal: controller.signal }
          );
          if (!cancelled) {
            updates[`${leg1TrainNo}#${l1EffectiveDateStr}`] = leg1Val;
            setIsBrowserOffline(false);
            recordLiveSuccess({ [`${leg1TrainNo}#${l1EffectiveDateStr}`]: leg1Val });
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError' && controller.signal.aborted) {
            return;
          }
          if (err instanceof LiveFeedUnavailableError) {
            hadUnavailableResponse = true;
          } else {
            hadConnectionError = true;
          }
          if (err instanceof RateLimitError) hitRateLimit = true;
          console.error('[TransferIQ Live API] Leg 1 fetch error:', err);
        }

        if (cancelled) return;

        if (leg2TrainNo !== leg1TrainNo) {
          await pauseMs(500);
          if (cancelled || controller.signal.aborted) return;

          try {
            const leg2Val = await fetchLiveTrainObservation(
              { trainNumber: leg2TrainNo, travelDate: l2EffectiveDateStr },
              liveConfig,
              { signal: controller.signal }
            );
            if (!cancelled) {
              updates[`${leg2TrainNo}#${l2EffectiveDateStr}`] = leg2Val;
            }
          } catch (err) {
            if (err instanceof DOMException && err.name === 'AbortError' && controller.signal.aborted) {
              return;
            }
            if (err instanceof LiveFeedUnavailableError) {
              hadUnavailableResponse = true;
            } else {
              hadConnectionError = true;
            }
            if (err instanceof RateLimitError) hitRateLimit = true;
            console.error('[TransferIQ Live API] Leg 2 fetch error:', err);
          }
        }

        if (cancelled) return;

        if (Object.keys(updates).length > 0) {
          // At least one train observation succeeded, so the database/API connection is alive
          setIsBrowserOffline(false);
          recordLiveSuccess(updates);
        } else if (hadConnectionError) {
          const hasInternet = await checkInternetConnectivity(controller.signal);
          if (cancelled || controller.signal.aborted) return;
          setIsBrowserOffline(!hasInternet);
          setConnectionLost(true);
          setDismissedConnectionToast(false);
          if (!hasInternet) {
            setDismissedOfflineToast(false);
          }
        } else if (hadUnavailableResponse) {
          // HTTP 200 API response reached the database, but no live train run exists yet
          const connectedIso = new Date().toISOString();
          setIsBrowserOffline(false);
          setConnectionLost(false);
          setLastConnectedAt(connectedIso);
          saveLastConnectedAt(connectedIso);
          setNowTickMs(Date.parse(connectedIso));
        }

        if (hitRateLimit && pollTimer !== undefined) {
          window.clearInterval(pollTimer);
          pollTimer = undefined;
        }
      } finally {
        if (!cancelled) {
          setIsFetchingLive(false);
        }
      }
    };

    void runFetch();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [liveRefreshTick, isSearchCommitted]);

  // Sync updated trip preferences to AWS backend when configured
  // Trip sync is consolidated through createServerTrip (POST /api/trips) below.

  const liveLeg1Observation = areAllTrainIdentitiesReady
    ? (liveObservationsByKey[`${leg1TrainNo}#${l1EffectiveDateStr}`] ??
        liveObservationsByKey[`${leg1TrainNo}#${travelDate}`] ??
        null)
    : null;
  const liveLeg2Observation = areAllTrainIdentitiesReady
    ? (liveObservationsByKey[`${leg2TrainNo}#${l2EffectiveDateStr}`] ??
        liveObservationsByKey[`${leg2TrainNo}#${travelDate}`] ??
        null)
    : null;
  const liveLeg1Snapshot =
    trip && areAllTrainIdentitiesReady
      ? (liveSnapshotsByKey[`${trip.leg1.trainNumber}#${l1EffectiveDateStr}`] ??
          liveSnapshotsByKey[`${trip.leg1.trainNumber}#${trip.travelDate}`] ??
          null)
      : null;
  const liveLeg2Snapshot =
    trip && areAllTrainIdentitiesReady
      ? (liveSnapshotsByKey[`${trip.leg2.trainNumber}#${l2EffectiveDateStr}`] ??
          liveSnapshotsByKey[`${trip.leg2.trainNumber}#${trip.travelDate}`] ??
          null)
      : null;

  // Initial evaluation supplies arrival timing for fallback search and dynamic policy inputs.
  const baseEvaluation = useMemo(() => {
    if (!trip) return null;
    return evaluateConnection(trip, liveLeg1Observation, liveLeg2Observation, { nowIso });
  }, [trip, liveLeg1Observation, liveLeg2Observation, nowIso]);

  const liveObservationsForFallbacks = useMemo(() => {
    const map = new Map<string, TrainObservation>();
    for (const [key, obs] of Object.entries(liveObservationsByKey)) {
      if (key.endsWith(`#${travelDate}`)) {
        map.set(obs.trainNumber, obs);
      }
    }
    return map;
  }, [liveObservationsByKey, travelDate]);

  const fallbackOptions = useMemo(() => {
    if (!trip || !baseEvaluation || staticFallbackSchedules.length === 0) {
      return [];
    }
    return findFallbackServices({
      interchangeStation: trip.interchange,
      destinationStation: trip.destination,
      travelDate: trip.travelDate,
      earliestDepartureIso: baseEvaluation.predictedLeg1Arrival.latestIso,
      excludeTrainNumber: trip.leg2.trainNumber,
      schedules: staticFallbackSchedules,
      liveObservationsByTrain: liveObservationsForFallbacks,
    });
  }, [
    trip,
    baseEvaluation,
    isLeg1AfterLeg2,
    staticFallbackSchedules,
    liveObservationsForFallbacks,
  ]);

  // Derive the transfer assumption and alert horizon from the actual trip situation.
  const dynamicPolicy = useMemo(() => {
    if (!trip || !baseEvaluation) return null;
    return deriveDynamicPolicy({
      trip,
      evaluation: baseEvaluation,
      station: interchangeMeta,
      leg1Observation: liveLeg1Observation,
      leg2Observation: liveLeg2Observation,
      leg1Snapshot: liveLeg1Snapshot,
      leg2Snapshot: liveLeg2Snapshot,
      fallbackOptions,
      nowIso,
    });
  }, [
    trip,
    baseEvaluation,
    interchangeMeta,
    liveLeg1Observation,
    liveLeg2Observation,
    liveLeg1Snapshot,
    liveLeg2Snapshot,
    fallbackOptions,
    nowIso,
  ]);

  const effectiveTrip = useMemo(() => {
    if (!trip || !dynamicPolicy) return trip;
    return {
      ...trip,
      minTransferMinutes: dynamicPolicy.transferMinutes,
      alertThresholdMinutes: dynamicPolicy.thresholdMinutes,
    };
  }, [trip, dynamicPolicy]);

  const evaluation = useMemo(() => {
    if (!effectiveTrip) return null;
    return evaluateConnection(effectiveTrip, liveLeg1Observation, liveLeg2Observation, {
      nowIso,
    });
  }, [effectiveTrip, liveLeg1Observation, liveLeg2Observation, nowIso]);

  // Persist cached trip pack whenever live evaluation updates, or hydrate offline
  useEffect(() => {
    if (!trip) return;
    if (isBrowserOffline) {
      loadJourneyPackOffline(trip.tripId).then((pack) => {
        if (pack) setCachedPack(pack);
      });
      return;
    }

    if (!evaluation || lastConnectedAt === null) return;

    const pack: OfflineJourneyPack = {
      packVersion: '1.0.0',
      generatedAt: new Date().toISOString(),
      trip: effectiveTrip ?? trip,
      interchangeStation: interchangeMeta,
      latestEvaluation: evaluation,
      fallbackOptions,
      timetableVersion: STATIC_CATALOG_VERSION,
    };
    setCachedPack(pack);
    void saveJourneyPackOffline(pack);
  }, [
    isBrowserOffline,
    trip,
    effectiveTrip,
    interchangeMeta,
    evaluation,
    fallbackOptions,
    lastConnectedAt,
  ]);

  const handleCheckFallbackLive = async (trainNumber: string) => {
    if (checkingFallbackTrain || isBrowserOffline || !hasLiveFeedSource(liveConfig)) {
      if (isBrowserOffline) setConnectionLost(true);
      return;
    }
    setCheckingFallbackTrain(trainNumber);
    try {
      const obs = await fetchLiveTrainObservation(
        { trainNumber, travelDate },
        liveConfig,
        { forceRefresh: true }
      );
      const connectedIso = new Date().toISOString();
      setLastConnectedAt(connectedIso);
      saveLastConnectedAt(connectedIso);
      setNowTickMs(Date.parse(connectedIso));
      setConnectionLost(false);
      setLiveObservationsByKey((prev) => {
        const merged = { ...prev, [`${trainNumber}#${travelDate}`]: obs };
        saveCachedLiveObservations(merged);
        return merged;
      });
      setLiveSnapshotsByKey(loadCachedLiveRouteSnapshots());
    } catch (err) {
      console.error(`[TransferIQ Live API] Fallback ${trainNumber} fetch error:`, err);
      if (err instanceof LiveFeedUnavailableError) {
        const connectedIso = new Date().toISOString();
        setIsBrowserOffline(false);
        setConnectionLost(false);
        setLastConnectedAt(connectedIso);
        saveLastConnectedAt(connectedIso);
        setNowTickMs(Date.parse(connectedIso));
        return;
      }
      const hasInternet = await checkInternetConnectivity();
      setIsBrowserOffline(!hasInternet);
      setConnectionLost(true);
      setDismissedConnectionToast(false);
      if (!hasInternet) {
        setDismissedOfflineToast(false);
      }
    } finally {
      setCheckingFallbackTrain(null);
    }
  };

  const activeEval =
    isBrowserOffline && cachedPack && cachedPack.trip.tripId === trip?.tripId
      ? cachedPack.latestEvaluation
      : evaluation;
  const activeFallbacks =
    isBrowserOffline && cachedPack && cachedPack.trip.tripId === trip?.tripId
      ? cachedPack.fallbackOptions
      : fallbackOptions;
  const activeTrip =
    isBrowserOffline && cachedPack && cachedPack.trip.tripId === trip?.tripId
      ? cachedPack.trip
      : (effectiveTrip ?? trip);

  const hasLiveForTrip = Boolean(
    areAllTrainIdentitiesReady &&
      trip &&
      activeEval &&
      (activeEval.leg1ObservationState !== 'unavailable' ||
        activeEval.leg2ObservationState !== 'unavailable' ||
        (isBrowserOffline && cachedPack !== null && cachedPack.trip.tripId === trip.tripId))
  );

  const leg1ObservedDelay =
    trip && activeEval && activeEval.leg1ObservationState !== 'unavailable'
      ? diffMinutes(activeEval.predictedLeg1Arrival.expectedIso, trip.leg1.scheduledArrivalIso)
      : null;
  const leg2ObservedDelay =
    trip && activeEval && activeEval.leg2ObservationState === 'live/verified'
      ? diffMinutes(activeEval.leg2EffectiveDepartureIso, trip.leg2.scheduledDepartureIso)
      : null;

  // Yellow uncertainty state: data allows both on-time arrival or a slight delay until fresher updates
  const isSlightlyUncertain = useMemo(() => {
    if (!activeTrip || !activeEval || !hasLiveForTrip) return false;
    if (activeEval.riskLevel === 'MISSED_LIKELY') return false;

    const hasMixedSlackWindow =
      activeEval.optimisticSlackMinutes > activeTrip.alertThresholdMinutes &&
      activeEval.conservativeSlackMinutes <= activeTrip.alertThresholdMinutes;
    const hasUncertainObservation =
      activeEval.leg1ObservationState === 'delayed/stale' ||
      activeEval.leg1ObservationState === 'predicted' ||
      activeEval.leg1Provenance.confidenceScore < 0.75;
    const hasMinorReportedDelay =
      leg1ObservedDelay !== null && leg1ObservedDelay > 0 && leg1ObservedDelay <= 15;

    return (
      activeEval.riskLevel === 'AT_RISK' ||
      hasMixedSlackWindow ||
      hasUncertainObservation ||
      hasMinorReportedDelay
    );
  }, [activeTrip, activeEval, hasLiveForTrip, leg1ObservedDelay]);

  const toneClass = useMemo(() => {
    if (isLeg1AfterLeg2) return 'is-danger';
    if (!activeEval || !hasLiveForTrip) return 'is-info';
    if (activeEval.riskLevel === 'MISSED_LIKELY') return 'is-danger';
    if (isSlightlyUncertain) return 'is-warn';
    if (activeEval.riskLevel === 'SAFE') return 'is-safe';
    return 'is-info';
  }, [isLeg1AfterLeg2, activeEval, hasLiveForTrip, isSlightlyUncertain]);

  const isConfirmedSafe = Boolean(
    activeEval && hasLiveForTrip && activeEval.riskLevel === 'SAFE' && !isSlightlyUncertain
  );

  // Reset transient verdict state when trip builder inputs change. Do NOT
  // trigger a live fetch here: only the manual Search / Reload buttons fetch.
  useEffect(() => {
    if (!hasMountedTripBuilderRef.current) {
      hasMountedTripBuilderRef.current = true;
      return;
    }
    clearLiveApiCache();
    setCommittedSearchKey('');
    lastVerdictStateRef.current = 'none';
    hasCelebratedThisLoadRef.current = false;
    setActiveInAppAlert(null);
    setDismissedInAppAlertId(null);
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      setIsBrowserOffline(false);
    }
  }, [
    origin,
    interchange,
    destination,
    travelDate,
    leg1TrainNo,
    leg2TrainNo,
    leg1DepartureTime,
    leg2DepartureTime,
  ]);

  const celebrationTripKey = trip
    ? `${trip.tripId}#${trip.leg1.trainNumber}#${trip.leg2.trainNumber}#${trip.leg1.scheduledDepartureIso}#${trip.leg2.scheduledDepartureIso}`
    : '';

  useEffect(() => {
    // Pause celebration while the full-screen loading screen is still active,
    // and never re-celebrate a cached trip that already celebrated once.
    if (!isLoadingScreenDone || isFetchingLive || isLeg1AfterLeg2 || !activeEval || !hasLiveForTrip || !celebrationTripKey) return;
    if (isConfirmedSafe) {
      let alreadyCelebratedForKey = false;
      try {
        alreadyCelebratedForKey =
          localStorage.getItem('transferiq:last_celebrated_key') === celebrationTripKey;
      } catch {
        alreadyCelebratedForKey = false;
      }
      if (
        lastVerdictStateRef.current !== 'safe' &&
        !hasCelebratedThisLoadRef.current &&
        !alreadyCelebratedForKey
      ) {
        hasCelebratedThisLoadRef.current = true;
        try {
          localStorage.setItem('transferiq:last_celebrated_key', celebrationTripKey);
        } catch {
          /* ignore */
        }
        celebrationRef.current?.fire();
      }
      lastVerdictStateRef.current = 'safe';
    } else {
      lastVerdictStateRef.current = 'non_safe';
    }
  }, [isLoadingScreenDone, isFetchingLive, isLeg1AfterLeg2, activeEval, hasLiveForTrip, isConfirmedSafe, liveRefreshTick, celebrationTripKey]);

  const incorrectOrderKey = '';

  useEffect(() => {
    if (!incorrectOrderKey) {
      lastIncorrectOrderKeyRef.current = '';
      setIsScreenShaking(false);
      setIsRedFlashing(false);
      return;
    }
    if (incorrectOrderKey === lastIncorrectOrderKeyRef.current) return;
    lastIncorrectOrderKeyRef.current = incorrectOrderKey;

    if (
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }

    setIsScreenShaking(false);
    setIsRedFlashing(false);
    let shakeClearTimer: number | undefined;
    let flashClearTimer: number | undefined;
    const rafId = window.requestAnimationFrame(() => {
      setIsScreenShaking(true);
      setIsRedFlashing(true);
      shakeClearTimer = window.setTimeout(() => {
        setIsScreenShaking(false);
      }, 560);
      flashClearTimer = window.setTimeout(() => {
        setIsRedFlashing(false);
      }, 1540);
    });

    return () => {
      window.cancelAnimationFrame(rafId);
      if (shakeClearTimer !== undefined) window.clearTimeout(shakeClearTimer);
      if (flashClearTimer !== undefined) window.clearTimeout(flashClearTimer);
    };
  }, [incorrectOrderKey]);

  const showConnectionPopup = (connectionLost || isBrowserOffline) && !dismissedConnectionToast;
  const showOfflinePopup = isBrowserOffline && !dismissedOfflineToast;
  const showInAppAlert = Boolean(
    activeInAppAlert && dismissedInAppAlertId !== activeInAppAlert.id
  );
  const isConnectionThreatened = Boolean(
    activeEval &&
      hasLiveForTrip &&
      (activeEval.riskLevel === 'AT_RISK' ||
        activeEval.riskLevel === 'MISSED_LIKELY' ||
        isSlightlyUncertain)
  );

  const triggerTrainReloadEvaluation = () => {
    clearLiveApiCache();
    lastVerdictStateRef.current = 'none';
    hasCelebratedThisLoadRef.current = false;
    setActiveInAppAlert(null);
    setDismissedInAppAlertId(null);
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      setIsBrowserOffline(false);
    }
    setLiveRefreshTick((t) => t + 1);
    if (serverPack?.trip?.tripId && serverPack.trip.status === 'ACTIVE' && !isBrowserOffline) {
      void getServerTripPack(serverPack.trip.tripId, { refresh: true })
        .then((next) => setServerPack(next))
        .catch(() => { /* keep existing */ });
    }
  };

  const handleLeg1TrainChange = (nextTrain: string) => {
    setLeg1TrainNo(nextTrain);
  };

  const handleLeg2TrainChange = (nextTrain: string) => {
    setLeg2TrainNo(nextTrain);
  };

  const handleSelectFallbackAsLeg2 = (nextTrain: string) => {
    setLeg2TrainNo(nextTrain);
    const sched =
      staticFallbackSchedules.find((s) => s.trainNumber === nextTrain) ?? null;
    const departureTime =
      sched?.stops.find((s) => s.stationCode === interchange)?.scheduledDeparture ??
      sched?.stops.find((s) => s.stationCode === interchange)?.scheduledArrival ??
      null;
    if (departureTime && departureTime !== leg2DepartureTime) {
      setLeg2DepartureTime(departureTime);
    }
    // Wait for the user to press Search; selecting a train is not a fetch trigger.
  };

  const handleReloadLive = () => {
    if (!trip || !areAllTrainIdentitiesReady || isFetchingLive) return;
    if (isLeg1AfterLeg2) {
      return;
    }
    setCommittedSearchKey(currentSearchKey);
    triggerTrainReloadEvaluation();
  };

  const handleClearRoute = () => {
    setCommittedSearchKey('');
    try {
      localStorage.removeItem('transferiq:last_pack_v2');
      localStorage.removeItem('transferiq:last_celebrated_key');
    } catch {
      /* ignore */
    }
    setServerPack(null);
    setOrigin('');
    setInterchange('');
    setDestination('');
    setLeg1TrainNo('');
    setLeg2TrainNo('');
    setLeg1DepartureTime('');
    setLeg2DepartureTime('');
    setStaticLeg1Schedule(null);
    setStaticLeg2Schedule(null);
    setLeg1CorridorSchedules([]);
    setStaticFallbackSchedules([]);
    setLoadedLeg1CorridorKey('');
    setLoadedLeg2CorridorKey('');
    setCatalogError(null);
    lastIncorrectOrderKeyRef.current = '';
    setIsScreenShaking(false);
    setIsRedFlashing(false);
    lastVerdictStateRef.current = 'none';
    hasCelebratedThisLoadRef.current = false;
    setActiveInAppAlert(null);
    setDismissedInAppAlertId(null);
  };

  const leg1Speed = useMemo(() => {
    if (!trip) return null;
    return computeTrainAverageSpeed({
      trainNumber: trip.leg1.trainNumber,
      boardCode: trip.leg1.boardingStation,
      alightCode: trip.leg1.alightingStation,
      catalog: fullCatalog,
      snapshot: liveLeg1Snapshot,
      scheduledDepartureIso: trip.leg1.scheduledDepartureIso,
      scheduledArrivalIso: trip.leg1.scheduledArrivalIso,
      predictedArrivalIso: activeEval?.predictedLeg1Arrival.expectedIso,
    });
  }, [trip, fullCatalog, liveLeg1Snapshot, activeEval]);

  const leg2Speed = useMemo(() => {
    if (!trip) return null;
    return computeTrainAverageSpeed({
      trainNumber: trip.leg2.trainNumber,
      boardCode: trip.leg2.boardingStation,
      alightCode: trip.leg2.alightingStation,
      catalog: fullCatalog,
      snapshot: liveLeg2Snapshot,
      scheduledDepartureIso: activeEval?.leg2EffectiveDepartureIso ?? trip.leg2.scheduledDepartureIso,
      scheduledArrivalIso: trip.leg2.scheduledArrivalIso,
    });
  }, [trip, fullCatalog, liveLeg2Snapshot, activeEval]);

  const canSelectFallbackInList = (trainNumber: string) =>
    leg2TrainOptions.some((t) => t.trainNumber === trainNumber);

  const lastConnectedText = formatLastConnectedLabel(lastConnectedAt, nowTickMs);

  const tripAlertKey = trip
    ? `${trip.tripId}#${trip.leg1.trainNumber}#${trip.leg2.trainNumber}`
    : '';

  useEffect(() => {
    dynamicAlertStateRef.current = tripAlertKey ? loadTripAlertState(tripAlertKey) : null;
    lastAutoSuppressedLogRef.current = '';
  }, [tripAlertKey]);

  useEffect(() => {
    const refreshPermission = () => setBrowserPermission(getBrowserAlertPermission());
    window.addEventListener('focus', refreshPermission);
    return () => window.removeEventListener('focus', refreshPermission);
  }, []);

  const appendAlertHistory = (entry: AlertHistoryEntry) => {
    setAlertHistory((prev) => {
      const next = [entry, ...prev].slice(0, 12);
      saveAlertHistory(next);
      return next;
    });
  };

  const deliverDynamicAlert = (
    result: DynamicAlertEvaluation,
    source: 'auto' | 'manual'
  ) => {
    if (!trip || !activeEval || !dynamicPolicy) return;
    const copy = buildConnectionAlertCopy({
      trip: activeTrip ?? trip,
      evaluation: activeEval,
      policy: dynamicPolicy,
      alertType: result.alertType,
      triggerReason: result.triggerReason,
      nextFallback: activeFallbacks[0] ?? null,
      leg1DelayMinutes: leg1ObservedDelay,
    });
    const entryId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const channelLabel = browserPermission === 'granted' ? 'Browser + in-app' : 'In-app';
    appendAlertHistory({
      id: entryId,
      timestampIso: nowIso,
      tripId: trip.tripId,
      shouldNotify: true,
      alertType: result.alertType,
      riskLevel: result.status,
      body: copy.body,
      triggerReason: result.triggerReason,
      source,
      channelLabel,
      thresholdMinutes: dynamicPolicy.thresholdMinutes,
      transferMinutes: dynamicPolicy.transferMinutes,
    });
    const tone: InAppAlert['toneClass'] =
      result.status === 'MISSED_LIKELY' || activeEval.conservativeSlackMinutes < 0
        ? 'is-danger'
        : 'is-warn';
    setActiveInAppAlert({ id: entryId, toneClass: tone, message: copy.toastMessage });
    setDismissedInAppAlertId(null);
    setAlertStatusMessage(
      browserPermission === 'granted'
        ? 'Alert sent to this browser and shown in the app.'
        : 'Alert shown in the app. Enable browser alerts to get notified outside this tab.'
    );
    if (browserPermission === 'granted') {
      void showBrowserAlert({
        title: copy.title,
        body: copy.body,
        tag: `transferiq-${tripAlertKey}`,
        url: '/',
      });
    }
  };

  const autoAlertSignal = useMemo(() => {
    if (
      !trip ||
      !activeEval ||
      !dynamicPolicy ||
      !hasLiveForTrip ||
      isLeg1AfterLeg2 ||
      isBrowserOffline
    ) {
      return '';
    }
    return [
      tripAlertKey,
      activeEval.riskLevel,
      activeEval.conservativeSlackMinutes,
      activeEval.leg1ObservationState,
      activeEval.leg2ObservationState,
      liveLeg1Observation?.provenance.observationTime ?? '',
      liveLeg2Observation?.provenance.observationTime ?? '',
      dynamicPolicy.transferMinutes,
      dynamicPolicy.thresholdMinutes,
      lastConnectedAt ?? '',
      activeFallbacks[0]?.trainNumber ?? '',
      activeFallbacks[0]?.scheduledDepartureIso ?? '',
      isBrowserOffline ? 'offline' : 'online',
    ].join('#');
  }, [
    trip,
    activeEval,
    dynamicPolicy,
    hasLiveForTrip,
    isLeg1AfterLeg2,
    tripAlertKey,
    liveLeg1Observation,
    liveLeg2Observation,
    lastConnectedAt,
    activeFallbacks,
    isBrowserOffline,
  ]);

  useEffect(() => {
    if (
      !autoAlertSignal ||
      !trip ||
      !activeEval ||
      !dynamicPolicy ||
      !hasLiveForTrip ||
      isLeg1AfterLeg2 ||
      isBrowserOffline
    ) {
      return;
    }
    if (autoAlertSignal === lastAutoAlertSignalRef.current) return;
    lastAutoAlertSignalRef.current = autoAlertSignal;

    const result = evaluateDynamicAlert({
      trip: activeTrip ?? trip,
      evaluation: activeEval,
      policy: dynamicPolicy,
      fallbackOptions: activeFallbacks,
      state: dynamicAlertStateRef.current,
      nowIso,
    });
    dynamicAlertStateRef.current = result.nextState;
    saveTripAlertState(tripAlertKey, result.nextState);

    if (result.shouldNotify) {
      lastAutoSuppressedLogRef.current = '';
      deliverDynamicAlert(result, 'auto');
      return;
    }

    if (result.status === 'AT_RISK' || result.status === 'MISSED_LIKELY' || result.status === 'TIMETABLE_ONLY') {
      let suppressionKey = '';
      if (result.nextState.pendingStatus === result.status && result.nextState.pendingCount === 1) {
        suppressionKey = `pending-${result.status}-${result.suppressedReason ?? ''}`;
      } else if (result.suppressedReason?.startsWith('Duplicate alert suppressed')) {
        suppressionKey = `cooldown-${result.nextState.lastNotifiedAtIso ?? ''}-${result.status}`;
      } else if (!result.inActiveWindow) {
        suppressionKey = `window-${result.status}-${result.suppressedReason ?? ''}`;
      }

      if (suppressionKey && suppressionKey !== lastAutoSuppressedLogRef.current) {
        lastAutoSuppressedLogRef.current = suppressionKey;
        const copy = buildConnectionAlertCopy({
          trip: activeTrip ?? trip,
          evaluation: activeEval,
          policy: dynamicPolicy,
          alertType: result.alertType,
          triggerReason: result.triggerReason,
          nextFallback: activeFallbacks[0] ?? null,
          leg1DelayMinutes: leg1ObservedDelay,
        });
        appendAlertHistory({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          timestampIso: nowIso,
          tripId: trip.tripId,
          shouldNotify: false,
          alertType: result.alertType,
          riskLevel: result.status,
          body: copy.body,
          triggerReason: result.triggerReason,
          suppressedReason: result.suppressedReason,
          source: 'auto',
          channelLabel: browserPermission === 'granted' ? 'Browser + in-app' : 'In-app',
          thresholdMinutes: dynamicPolicy.thresholdMinutes,
          transferMinutes: dynamicPolicy.transferMinutes,
        });
      }
    }
  }, [
    autoAlertSignal,
    nowIso,
    trip,
    activeTrip,
    activeEval,
    dynamicPolicy,
    activeFallbacks,
    hasLiveForTrip,
    isLeg1AfterLeg2,
    tripAlertKey,
    browserPermission,
    leg1ObservedDelay,
    isBrowserOffline,
  ]);

  const handleEnableBrowserAlerts = async () => {
    const permission = await requestBrowserAlertPermission();
    setBrowserPermission(permission);
    if (permission === 'granted') {
      setAlertStatusMessage(
        'Browser alerts are on. You can close this tab and still get a heads-up.'
      );
    } else if (permission === 'denied') {
      setAlertStatusMessage(
        'Browser alerts are blocked. Allow notifications in your browser settings, or keep this tab open for in-app alerts.'
      );
    } else if (permission === 'unsupported') {
      setAlertStatusMessage(
        'This browser does not support system notifications. In-app alerts still work.'
      );
    } else {
      setAlertStatusMessage('Browser alerts were not enabled yet.');
    }
  };

  const handleSendTestAlert = async () => {
    setTestAlertBusy(true);
    try {
      let permission = browserPermission;
      if (permission === 'default') {
        permission = await requestBrowserAlertPermission();
        setBrowserPermission(permission);
      }
      const hasTripContext = Boolean(trip && activeEval && hasLiveForTrip);
      const title = hasTripContext
        ? `Test alert: ${trip!.origin} → ${trip!.interchange} → ${trip!.destination}`
        : 'TransferIQ test alert';
      const body = hasTripContext
        ? `Browser alerts are working. You will get a heads-up here if your connection at ${trip!.interchange} is at risk.`
        : 'Browser alerts are working. Enter your two trains to get a heads-up when your connection is at risk.';
      const testId = `test-${Date.now()}`;
      setActiveInAppAlert({
        id: testId,
        toneClass: 'is-warn',
        message: `Test alert — ${body}`,
      });
      setDismissedInAppAlertId(null);

      let browserStatus: string;
      if (permission === 'granted') {
        const delivered = await showBrowserAlert({ title, body, tag: 'transferiq-test', url: '/' });
        browserStatus = delivered
          ? 'Test alert sent to this browser.'
          : 'Could not show a browser notification. In-app alerts still work.';
      } else if (permission === 'denied') {
        browserStatus =
          'Browser alerts are blocked. Allow notifications in your browser settings to enable them.';
      } else if (permission === 'unsupported') {
        browserStatus =
          'This browser does not support system notifications. In-app alerts still work.';
      } else {
        browserStatus =
          'Browser alerts are not enabled yet. Allow notifications to send a system alert.';
      }

      const smsTripId = activeServerTripId || serverPack?.trip?.tripId;
      let smsStatus: string;
      if (smsEnabled && smsTripId) {
        if (isBrowserOffline) {
          smsStatus = 'Test SMS not sent because you are offline.';
        } else {
          try {
            const res = await sendTestSms(smsTripId);
            smsStatus = `Test SMS sent to ${res.maskedPhone ?? 'your phone'}.`;
          } catch (e: unknown) {
            smsStatus = e instanceof Error ? e.message : 'Failed to send test SMS.';
          }
        }
      } else {
        smsStatus =
          'No test SMS sent: enable server SMS alerts and save your phone number first.';
      }
      setSmsMessage(smsStatus);
      setAlertStatusMessage(`${browserStatus} ${smsStatus}`);
    } finally {
      setTestAlertBusy(false);
    }
  };

  const handleClearAlertHistory = () => {
    setAlertHistory([]);
    saveAlertHistory([]);
    setAlertStatusMessage(null);
  };

  const handleOpenAlertsPanel = () => {
    setOpenTopbarPanel('alerts');
  };

  const nextFallback = activeFallbacks[0] ?? null;
  const dynamicRiskStatus =
    activeEval && dynamicPolicy ? classifyDynamicRisk(activeEval, dynamicPolicy) : null;
  const alertWindowStartMs = dynamicPolicy ? Date.parse(dynamicPolicy.activeWindowStartIso) : null;
  const alertWindowEndMs = dynamicPolicy ? Date.parse(dynamicPolicy.activeWindowEndIso) : null;
  const isInsideAlertWindow =
    alertWindowStartMs !== null &&
    alertWindowEndMs !== null &&
    nowTickMs >= alertWindowStartMs &&
    nowTickMs <= alertWindowEndMs;

  const monitoringLine = (() => {
    if (!trip || !activeEval || !dynamicPolicy || !hasLiveForTrip) {
      return 'Enter both trains to start automatic monitoring.';
    }
    if (isLeg1AfterLeg2) return 'Check the train order to start automatic monitoring.';
    if (!isInsideAlertWindow) {
      if (alertWindowStartMs !== null && nowTickMs < alertWindowStartMs) {
        return `Automatic alerts start 2 hours before ${trip.leg1.trainNumber} departs.`;
      }
      return 'This trip has passed. Automatic alerts are finished.';
    }
    if (dynamicRiskStatus === 'MISSED_LIKELY') {
      return 'Likely missed — an alert is sent with the next train you could take.';
    }
    if (dynamicRiskStatus === 'AT_RISK') {
      return `Connection at risk — spare time is under the ${dynamicPolicy.thresholdMinutes} min limit.`;
    }
    if (dynamicRiskStatus === 'TIMETABLE_ONLY') {
      return 'Patchy live data — a timetable advisory is sent because the connection is tight.';
    }
    if (dynamicRiskStatus === 'WATCH') {
      return `Watching closely — spare time is near the ${dynamicPolicy.thresholdMinutes} min limit.`;
    }
    return `Watching automatically — alerts when spare time drops under ${dynamicPolicy.thresholdMinutes} min.`;
  })();

  const alertStatusBadge =
    browserPermission === 'granted'
      ? { className: 'badge badge-success', label: 'Browser alerts on' }
      : browserPermission === 'denied'
        ? { className: 'badge badge-warning', label: 'Browser blocked' }
        : browserPermission === 'unsupported'
          ? { className: 'badge state-unavailable', label: 'In-app only' }
          : { className: 'badge state-unavailable', label: 'In-app only' };

  const selectionTripPayload = useMemo(
    () =>
      trip
        ? {
            origin: trip.origin,
            interchange: trip.interchange,
            destination: trip.destination,
            travelDate: trip.travelDate,
            leg1TrainNumber: trip.leg1.trainNumber,
            leg2TrainNumber: trip.leg2.trainNumber,
            leg1TrainName: trip.leg1.trainName,
            leg2TrainName: trip.leg2.trainName,
            leg1DepartureIso: trip.leg1.scheduledDepartureIso,
            leg1ArrivalIso: trip.leg1.scheduledArrivalIso,
            leg2DepartureIso: trip.leg2.scheduledDepartureIso,
            leg2ArrivalIso: trip.leg2.scheduledArrivalIso,
            minTransferMinutes: dynamicPolicy?.transferMinutes ?? trip.minTransferMinutes,
            alertThresholdMinutes: dynamicPolicy?.thresholdMinutes ?? trip.alertThresholdMinutes,
          }
        : null,
    [trip, dynamicPolicy?.transferMinutes, dynamicPolicy?.thresholdMinutes]
  );

  // Sync active trip to backend API (POST /trips) ONLY after Search is committed
  useEffect(() => {
    if (!isSearchCommitted || !trip || !areAllTrainIdentitiesReady || isLeg1AfterLeg2 || isBrowserOffline || serverHealthy !== true) {
      if (!trip || !isSearchCommitted) setServerPack(null);
      return;
    }
    const syncKey = `${trip.tripId}#${trip.leg1.scheduledDepartureIso}#${trip.leg2.scheduledDepartureIso}#${trip.leg1.trainNumber}#${trip.leg2.trainNumber}`;
    if (syncKey === serverSyncKeyRef.current) return;
    serverSyncKeyRef.current = syncKey;

    void createServerTrip(selectionTripPayload ?? {
      origin: trip.origin,
      interchange: trip.interchange,
      destination: trip.destination,
      travelDate: trip.travelDate,
      leg1TrainNumber: trip.leg1.trainNumber,
      leg2TrainNumber: trip.leg2.trainNumber,
      leg1TrainName: trip.leg1.trainName,
      leg2TrainName: trip.leg2.trainName,
      leg1DepartureIso: trip.leg1.scheduledDepartureIso,
      leg1ArrivalIso: trip.leg1.scheduledArrivalIso,
      leg2DepartureIso: trip.leg2.scheduledDepartureIso,
      leg2ArrivalIso: trip.leg2.scheduledArrivalIso,
      minTransferMinutes: dynamicPolicy?.transferMinutes ?? trip.minTransferMinutes,
      alertThresholdMinutes: dynamicPolicy?.thresholdMinutes ?? trip.alertThresholdMinutes,
    })
      .then((res) => {
        setServerPack(res.pack);
        setSmsEnabled(res.pack.notificationState.enabled);
        setServerHealthy(true);
        try {
          localStorage.setItem('transferiq:last_pack_v2', JSON.stringify(res.pack));
        } catch {
          /* ignore */
        }
      })
      .catch((err) => {
        console.error('[TransferIQ] Backend trip sync error:', err);
      });
  }, [isSearchCommitted, trip, isLeg1AfterLeg2, areAllTrainIdentitiesReady, isBrowserOffline, serverHealthy, dynamicPolicy?.transferMinutes, dynamicPolicy?.thresholdMinutes]);

  // Sync preferences when dynamicPolicy changes on an active server trip
  useEffect(() => {
    if (!serverPack?.trip?.tripId || serverPack.trip.status !== 'ACTIVE' || !dynamicPolicy || isBrowserOffline) return;
    if (
      serverPack.trip.minTransferMinutes === dynamicPolicy.transferMinutes &&
      serverPack.trip.alertThresholdMinutes === dynamicPolicy.thresholdMinutes
    ) {
      return;
    }
    void updateTripPreferences(serverPack.trip.tripId, {
      minTransferMinutes: dynamicPolicy.transferMinutes,
      alertThresholdMinutes: dynamicPolicy.thresholdMinutes,
    })
      .then((res) => setServerPack(res.pack))
      .catch(() => { /* ignore */ });
  }, [serverPack?.trip?.tripId, serverPack?.trip?.status, serverPack?.trip?.minTransferMinutes, serverPack?.trip?.alertThresholdMinutes, dynamicPolicy?.transferMinutes, dynamicPolicy?.thresholdMinutes, isBrowserOffline]);

  const savePendingActionsLocal = (actions: PendingAction[]) => {
    setPendingActions(actions);
    savePendingActions(actions);
  };

  const serverPackRef = useRef<TripPackViewModel | null>(null);
  useEffect(() => {
    serverPackRef.current = serverPack;
  }, [serverPack]);

  // Flush offline mutation queue when back online (or when a server trip becomes available)
  useEffect(() => {
    if (isBrowserOffline) return;
    const actions = loadPendingActions();
    if (actions.length === 0) return;
    void (async () => {
      const currentPack = serverPackRef.current;
      const remaining: PendingAction[] = [];
      let didComplete = false;
      for (const action of actions) {
        try {
          if (action.type === 'sms_opt_in') {
            // The queued opt-in may have been created offline before the trip
            // existed on the server; make sure the server trip exists first.
            if (
              activeServerTripId === action.tripId &&
              selectionTripPayload &&
              (!currentPack ||
                currentPack.trip.tripId !== action.tripId ||
                currentPack.trip.status !== 'ACTIVE')
            ) {
              await createServerTrip(selectionTripPayload);
              setServerHealthy(true);
            }
            await optInSms(action.tripId, action.phoneE164);
          }
          if (action.type === 'sms_opt_out') await optOutSms(action.tripId);
          if (action.type === 'complete_trip') {
            await completeServerTrip(action.tripId);
            didComplete = true;
          }
        } catch {
          remaining.push(action);
        }
      }
      savePendingActionsLocal(remaining);
      if (
        (currentPack?.trip?.tripId || activeServerTripId) &&
        remaining.length !== actions.length &&
        !didComplete
      ) {
        const refreshTripId = currentPack?.trip?.tripId ?? activeServerTripId;
        try {
          const next = await getServerTripPack(refreshTripId, { refresh: false });
          setServerPack(next);
          setSmsEnabled(next.notificationState.enabled);
          if (next.notificationState.enabled) setSmsFormOpen(false);
        } catch {
          /* ignore */
        }
      }
    })();
  }, [isBrowserOffline, serverHealthy, activeServerTripId, selectionTripPayload]);

  const handleSmsToggle = async (nextEnabled: boolean) => {
    const tripId = activeServerTripId || serverPack?.trip?.tripId;
    if (!tripId) {
      setSmsMessage('Select your route and both trains first to enable server SMS alerts.');
      return;
    }
    setSmsMessage(null);
    if (!nextEnabled) {
      setSmsFormOpen(false);
      if (!smsEnabled) return;
      if (isBrowserOffline) {
        savePendingActionsLocal(enqueueAction({ type: 'sms_opt_out', tripId }));
        setSmsEnabled(false);
        setSmsMessage('Offline: SMS opt-out queued and will sync when online.');
        return;
      }
      setSmsBusy(true);
      try {
        await optOutSms(tripId);
        setSmsEnabled(false);
        setServerPack((prev) =>
          prev && prev.trip.tripId === tripId
            ? {
                ...prev,
                notificationState: { enabled: false, maskedPhone: null, consentAtIso: null },
                trip: { ...prev.trip, smsAlertsEnabled: false },
              }
            : prev
        );
        if (serverPack?.trip?.tripId === tripId) {
          try {
            const next = await getServerTripPack(tripId);
            setServerPack(next);
          } catch {
            /* keep optimistic disabled state */
          }
        }
        savePendingActionsLocal(clearAction({ type: 'sms_opt_out', tripId }));
        setSmsMessage('Offline SMS alerts disabled for this trip. Server contact removed.');
      } catch (e: unknown) {
        setSmsMessage(e instanceof Error ? e.message : 'Failed to disable SMS alerts');
      } finally {
        setSmsBusy(false);
      }
      return;
    }
    setSmsFormOpen(true);
  };

  const handleSaveSms = async () => {
    const tripId = activeServerTripId || serverPack?.trip?.tripId;
    if (!tripId) {
      setSmsMessage('Select your route and both trains first to enable server SMS alerts.');
      return;
    }
    const normalized = phone.trim();
    if (!normalized) {
      setSmsMessage('Enter a phone number in E.164 format (e.g. +919876543210).');
      return;
    }
    if (rememberPhone) setRememberedPhone(normalized);
    else setRememberedPhone('');

    if (isBrowserOffline) {
      savePendingActionsLocal(enqueueAction({ type: 'sms_opt_in', tripId, phoneE164: normalized }));
      setSmsFormOpen(true);
      setSmsMessage('Offline: SMS opt-in queued. It will sync to the server when online.');
      return;
    }
    setSmsBusy(true);
    setSmsMessage(null);
    try {
      let targetTripId = tripId;
      // The websocket/HTTP sync effect may not have created the server trip yet
      // (e.g. user enabled SMS immediately after selecting trains); create it now.
      if (
        !serverPack?.trip?.tripId ||
        serverPack.trip.tripId !== tripId ||
        serverPack.trip.status !== 'ACTIVE'
      ) {
        if (!selectionTripPayload) {
          throw new Error('Select your route and both trains first to enable server SMS alerts.');
        }
        const created = await createServerTrip(selectionTripPayload);
        targetTripId = created.tripId;
        setServerPack(created.pack);
        setServerHealthy(true);
      }
      const res = await optInSms(targetTripId, normalized);
      const next = res.pack ?? (await getServerTripPack(targetTripId));
      setServerPack(next);
      setSmsEnabled(true);
      setSmsFormOpen(false);
      setSmsMessage(`Server SMS alerts enabled.${res.notificationState.maskedPhone ? ` Number: ${res.notificationState.maskedPhone}` : ''}`);
      savePendingActionsLocal(clearAction({ type: 'sms_opt_in', tripId: targetTripId, phoneE164: normalized }));
    } catch (e: unknown) {
      setSmsMessage(e instanceof Error ? e.message : 'Failed to enable SMS alerts');
    } finally {
      setSmsBusy(false);
    }
  };

  const handleForgetPhone = () => {
    setRememberedPhone('');
    setRememberPhone(false);
    setPhone('');
    setSmsMessage('Saved phone number removed from this device.');
  };

  const handleEndServerTrip = async () => {
    const tripId = activeServerTripId || serverPack?.trip?.tripId;
    if (!tripId) return;
    try {
      localStorage.removeItem('transferiq:last_pack_v2');
      localStorage.removeItem('transferiq:last_celebrated_key');
    } catch {
      /* ignore */
    }
    if (isBrowserOffline) {
      setServerPack((prev) =>
        prev
          ? { ...prev, trip: { ...prev.trip, status: 'COMPLETED' }, notificationState: { enabled: false, maskedPhone: null, consentAtIso: null } }
          : null
      );
      setSmsEnabled(false);
      setSmsFormOpen(false);
      savePendingActionsLocal(enqueueAction({ type: 'complete_trip', tripId }));
      setSmsMessage('Offline: trip end queued. Server records will be deleted when online.');
      return;
    }
    try {
      await completeServerTrip(tripId);
      setServerPack((prev) =>
        prev
          ? { ...prev, trip: { ...prev.trip, status: 'COMPLETED' }, notificationState: { enabled: false, maskedPhone: null, consentAtIso: null } }
          : null
      );
      setSmsEnabled(false);
      setSmsFormOpen(false);
      setSmsMessage('Trip ended. Server-side trip and contact records deleted.');
      savePendingActionsLocal(clearAction({ type: 'complete_trip', tripId }));
    } catch (e: unknown) {
      setSmsMessage(e instanceof Error ? e.message : 'Failed to end trip');
    }
  };

  return (
    <div className="app-shell">
      {isRedFlashing && <div className="screen-red-flash" aria-hidden="true" />}
      <LoadingScreen
        isLoading={isLoadingCatalog}
        minDisplayMs={5000}
        onFinish={() => setIsLoadingScreenDone(true)}
      />
      <CelebrationBurst ref={celebrationRef} />

      {(showConnectionPopup || showOfflinePopup || showInAppAlert) && (
        <div className="connection-toast-stack">
          {showConnectionPopup && (
            <div className="connection-toast" role="alert" aria-live="assertive">
              <span>Connection lost.</span>
              <button
                type="button"
                className="toast-dismiss-btn"
                aria-label="Dismiss connection alert"
                onClick={() => setDismissedConnectionToast(true)}
              >
                ×
              </button>
            </div>
          )}
          {showOfflinePopup && (
            <div className="connection-toast" role="alert" aria-live="assertive">
              <span>You are offline</span>
              <button
                type="button"
                className="toast-dismiss-btn"
                aria-label="Dismiss offline status alert"
                onClick={() => setDismissedOfflineToast(true)}
              >
                ×
              </button>
            </div>
          )}
          {showInAppAlert && activeInAppAlert && (
            <div
              className={`connection-toast ${activeInAppAlert.toneClass}`}
              role="alert"
              aria-live="assertive"
            >
              <span>{activeInAppAlert.message}</span>
              <button
                type="button"
                className="toast-dismiss-btn"
                aria-label="Dismiss connection alert"
                onClick={() => setDismissedInAppAlertId(activeInAppAlert.id)}
              >
                ×
              </button>
            </div>
          )}
        </div>
      )}

      <div className={isScreenShaking ? 'topbar-sticky-wrap is-screen-shaking' : 'topbar-sticky-wrap'}>
        {isRedFlashing && <div className="topbar-flash-bg" aria-hidden="true" />}
        <header className="topbar">
        <div className="brand">
          <div className="brand-row">
            <h1>TransferIQ</h1>
            <span
              className={
                isBrowserOffline || connectionLost
                  ? 'badge badge-error'
                  : !hasLiveFeedSource(liveConfig)
                    ? 'badge state-unavailable'
                    : 'badge state-live'
              }
            >
              {isBrowserOffline
                ? 'Offline'
                : connectionLost
                  ? 'Connection lost'
                  : !hasLiveFeedSource(liveConfig)
                    ? 'No live API'
                    : isFetchingLive
                      ? 'Updating…'
                      : 'Live'}
            </span>
            <span className="last-connected-pill tabular-nums" aria-live="polite">
              {lastConnectedText}
            </span>
          </div>
          <p>Check whether you'll make your train change — and get alerted if you won't.</p>
        </div>

        <div className="controls-row">
          <button
            type="button"
            className="btn-toolbar"
            aria-pressed={theme === 'light'}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          >
            {theme === 'dark' ? (
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2" />
                <path d="M12 20v2" />
                <path d="m4.93 4.93 1.41 1.41" />
                <path d="m17.66 17.66 1.41 1.41" />
                <path d="M2 12h2" />
                <path d="M20 12h2" />
                <path d="m6.34 17.66-1.41 1.41" />
                <path d="m19.07 4.93-1.41 1.41" />
              </svg>
            ) : (
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
              </svg>
            )}
            <span>{theme === 'dark' ? 'Light theme' : 'Dark theme'}</span>
          </button>

          <button
            type="button"
            className="btn-toolbar topbar-menu-trigger"
            aria-haspopup="dialog"
            aria-expanded={openTopbarPanel === 'alerts'}
            aria-controls="topbar-alerts-panel"
            onClick={() => setOpenTopbarPanel((current) => (current === 'alerts' ? null : 'alerts'))}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
              <path d="M13.73 21a2 2 0 0 1-3.46 0" />
            </svg>
            <span>Alerts</span>
          </button>

          <button
            type="button"
            className="btn-toolbar topbar-menu-trigger"
            aria-haspopup="dialog"
            aria-expanded={openTopbarPanel === 'history'}
            aria-controls="topbar-history-panel"
            onClick={() => setOpenTopbarPanel((current) => (current === 'history' ? null : 'history'))}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
              <path d="M3 3v5h5" />
              <path d="M12 7v5l3 2" />
            </svg>
            <span>Alert history</span>
          </button>
        </div>

        {openTopbarPanel === 'alerts' && (
          <div
            id="topbar-alerts-panel"
            className="topbar-panel"
            role="dialog"
            aria-label="Connection alerts"
          >
            <div className="topbar-panel-head">
              <h2>Connection alerts</h2>
              <div className="controls-row">
                <span className={alertStatusBadge.className}>{alertStatusBadge.label}</span>
                <button
                  type="button"
                  className="btn-toolbar topbar-panel-close"
                  aria-label="Close connection alerts"
                  onClick={() => setOpenTopbarPanel(null)}
                >
                  ×
                </button>
              </div>
            </div>

            <div className="topbar-panel-body">
              <div className="controls-row">
                {browserPermission === 'default' && (
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => void handleEnableBrowserAlerts()}
                  >
                    Enable browser alerts
                  </button>
                )}
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={testAlertBusy}
                  onClick={() => void handleSendTestAlert()}
                >
                  {testAlertBusy ? 'Sending…' : 'Send test alert'}
                </button>
                {(serverPack?.trip?.tripId || activeServerTripId) &&
                  (!serverPack || serverPack.trip.status === 'ACTIVE') && (
                  <button
                    type="button"
                    className="btn-toolbar"
                    onClick={() => void handleEndServerTrip()}
                  >
                    {isBrowserOffline ? 'End trip (queue delete)' : 'End trip (delete server records)'}
                  </button>
                )}
              </div>

              <div className="field-group" style={{ marginTop: 'var(--space-3)' }}>
                <div className="group-legend">
                  Server SMS alerts
                  {serverHealthy === true ? ' · API online' : serverHealthy === false ? ' · API offline' : ''}
                  {pendingActions.length > 0 ? ` (${pendingActions.length} queued)` : ''}
                </div>
                {pendingActions.length > 0 && (
                  <p className="helper-text" role="status">
                    Queued for sync when back online:{' '}
                    {pendingActions
                      .map((a) =>
                        a.type === 'sms_opt_in'
                          ? 'SMS opt-in'
                          : a.type === 'sms_opt_out'
                            ? 'SMS opt-out'
                            : 'End trip'
                      )
                      .join(' · ')}
                  </p>
                )}
                <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={smsEnabled || smsFormOpen}
                    onChange={(e) => void handleSmsToggle(e.target.checked)}
                    disabled={smsBusy}
                  />
                  <span>Enable offline SMS alerts for this trip (server-sent)</span>
                </label>

                {(smsEnabled || smsFormOpen) && (
                  <>
                    <div className="field-grid" style={{ marginTop: 'var(--space-2)' }}>
                      <label>
                        Mobile number (E.164)
                        <input
                          type="tel"
                          placeholder="+919876543210"
                          value={phone}
                          onChange={(e) => setPhone(e.target.value)}
                        />
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 10, alignSelf: 'end', paddingBottom: 10 }}>
                        <input
                          type="checkbox"
                          checked={rememberPhone}
                          onChange={(e) => setRememberPhone(e.target.checked)}
                        />
                        <span>Remember on this device</span>
                      </label>
                    </div>
                    <div className="controls-row" style={{ marginTop: 'var(--space-2)' }}>
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={smsBusy}
                        onClick={() => void handleSaveSms()}
                      >
                        {smsBusy ? 'Saving…' : isBrowserOffline ? 'Queue SMS opt-in' : 'Save SMS opt-in (server)'}
                      </button>
                      <button type="button" className="btn-toolbar" onClick={handleForgetPhone}>
                        Forget saved number
                      </button>
                    </div>
                  </>
                )}

                {smsMessage && (
                  <p className="helper-text" role="status" style={{ marginTop: 'var(--space-2)' }}>
                    {smsMessage}
                  </p>
                )}
              </div>

              <p className="helper-text" role="status">
                {monitoringLine}
              </p>

              <p className="helper-text">
                Alert decisions are automatic. The safety margin widens when live updates are patchy,
                platforms change, or there is no nearby backup train, and repeated unchanged warnings
                are held back.
              </p>

              {browserPermission === 'denied' && (
                <p className="helper-text">
                  Browser alerts are blocked. Allow notifications in your browser settings, or keep
                  this tab open for in-app alerts.
                </p>
              )}

              {alertStatusMessage && (
                <p className="helper-text" role="status">
                  {alertStatusMessage}
                </p>
              )}

              {dynamicPolicy && (
                <>
                  <div className="policy-rules-summary tabular-nums">
                    <div>
                      <span className="detail-k">Transfer time</span>
                      <span className="detail-v">{dynamicPolicy.transferMinutes} min</span>
                    </div>
                    <div>
                      <span className="detail-k">Alert under</span>
                      <span className="detail-v">{dynamicPolicy.thresholdMinutes} min spare</span>
                    </div>
                    <div>
                      <span className="detail-k">Live checking</span>
                      <span className="detail-v">{isInsideAlertWindow ? 'Active' : 'Waiting'}</span>
                    </div>
                  </div>
                  <p className="helper-text">
                    Changing trains at {trip?.interchange ?? 'the change station'} needs about{' '}
                    {dynamicPolicy.transferMinutes} min: {dynamicPolicy.factors.baseTransferMinutes} min
                    station estimate + {dynamicPolicy.factors.platformTransferPenalty} min platform
                    change + {dynamicPolicy.factors.stationComplexityPenalty} min station size.{' '}
                    {dynamicPolicy.factors.platformLabel}.
                  </p>
                  <p className="helper-text">
                    Alert limit is {dynamicPolicy.thresholdMinutes} min spare:{' '}
                    {dynamicPolicy.factors.baseHorizonMinutes} min base
                    {dynamicPolicy.factors.thresholdReasons.length > 0
                      ? ` · ${dynamicPolicy.factors.thresholdReasons.join(' · ')}`
                      : ' · fresh live data, high confidence and a nearby backup train'}
                    .
                  </p>
                </>
              )}

              {isConnectionThreatened && (
                <div className="list-item">
                  <div className="list-item-head">
                    <strong>Next train you could take</strong>
                    {nextFallback ? (
                      <span className="badge badge-warning">Next option</span>
                    ) : (
                      <span className="badge state-unavailable">None found</span>
                    )}
                  </div>
                  {nextFallback ? (
                    <p className="muted">
                      {nextFallback.trainNumber} {nextFallback.trainName} leaves{' '}
                      {nextFallback.departureStation} at{' '}
                      {formatIstTime(nextFallback.scheduledDepartureIso)} from Platform{' '}
                      {nextFallback.platform ?? 'TBD'} and reaches {nextFallback.arrivalStation} at{' '}
                      {formatIstTime(nextFallback.scheduledArrivalIso)}.
                    </p>
                  ) : (
                    <p className="muted">
                      No later train was found from {trip?.interchange ?? 'your change station'} on this
                      date.
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {openTopbarPanel === 'history' && (
          <div
            id="topbar-history-panel"
            className="topbar-panel"
            role="dialog"
            aria-label="Alert history"
          >
            <div className="topbar-panel-head">
              <h2>Alert history</h2>
              <div className="controls-row">
                {alertHistory.length > 0 && (
                  <button type="button" className="btn-toolbar" onClick={handleClearAlertHistory}>
                    Clear history
                  </button>
                )}
                <button
                  type="button"
                  className="btn-toolbar topbar-panel-close"
                  aria-label="Close alert history"
                  onClick={() => setOpenTopbarPanel(null)}
                >
                  ×
                </button>
              </div>
            </div>

            <div aria-live="polite">
              {alertHistory.length === 0 ? (
                <div className="empty-state">
                  <p>
                    No alerts yet. When live updates show your connection is at risk, the alert and
                    the reason appear here, even after you reload the page.
                  </p>
                </div>
              ) : (
                alertHistory.slice(0, 8).map((a) => (
                  <div key={a.id} className="list-item">
                    <div className="list-item-head">
                      <span
                        className={
                          a.shouldNotify ? 'badge badge-warning' : 'badge state-unavailable'
                        }
                      >
                        {a.shouldNotify ? formatAlertTypeLabel(a.alertType) : 'Not sent'}
                      </span>
                      <span className="muted tabular-nums">
                        {formatIstTime(a.timestampIso, false)} ·{' '}
                        {a.source === 'auto' ? 'Automatic' : 'Manual'} · {a.channelLabel}
                      </span>
                    </div>
                    <p className="muted">
                      {a.shouldNotify
                        ? a.body
                        : (a.suppressedReason ?? a.triggerReason ?? 'Not sent.')}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
        </header>
      </div>

      <main className={isScreenShaking ? 'main-stack is-screen-shaking' : 'main-stack'}>
        {catalogError && (
          <div className="banner banner-error" role="alert">
            <span>{catalogError}</span>
            <button
              type="button"
              className="btn-secondary"
              disabled={isLoadingCatalog}
              aria-busy={isLoadingCatalog}
              onClick={() => void loadStaticCatalogWithFeedback()}
            >
              {isLoadingCatalog ? 'Retrying…' : 'Retry catalog'}
            </button>
          </div>
        )}

        {/* Main workspace: trip builder on the left, later trains on the right */}
        <div className="workspace-grid">
          {/* Left Column: Trip Builder */}
          <section className="card" aria-labelledby="trip-builder-heading">
            <div className="card-header-strip">
              <h2 id="trip-builder-heading">Plan your trip</h2>
              <div className="controls-row">
                {(origin || interchange || destination || leg1TrainNo || leg2TrainNo) && (
                  <button
                    type="button"
                    className="btn-toolbar"
                    onClick={handleClearRoute}
                  >
                    Clear route
                  </button>
                )}
                <span className="badge state-unavailable tabular-nums">
                  {fullCatalog
                    ? `${availableStations.length.toLocaleString()} ${
                        showAllStations ? 'stations' : 'key stations'
                      }`
                    : 'Loading catalog…'}
                </span>
              </div>
            </div>

            {isLoadingCatalog || isLoadingShards ? (
              <div className="skeleton-card" aria-busy="true" aria-live="polite">
                <div className="skeleton skeleton-line short" />
                <div className="skeleton skeleton-line" />
                <div className="skeleton skeleton-line" />
                <p className="helper-text">
                  {isLoadingCatalog
                    ? 'Loading stations and trains…'
                    : 'Loading train times…'}
                </p>
              </div>
            ) : null}

            {hasRouteConflict && (
              <div className="banner banner-warning" role="status" style={{ marginBottom: 'var(--space-3)' }}>
                <span>
                  Start, change station, destination, and both trains must be different.
                </span>
              </div>
            )}

            {isLeg1AfterLeg2 && trip && (
              <div className="banner banner-error" role="alert" style={{ marginBottom: 'var(--space-3)' }}>
                <span>
                  Your first train arrives after your second train leaves (
                  {formatIstTime(trip.leg1.scheduledArrivalIso)} vs{' '}
                  {formatIstTime(trip.leg2.scheduledDepartureIso)}). Choose an earlier first train or a later second train.
                </span>
              </div>
            )}

            <div className="field-group">
              <div className="group-legend">1. Route and date</div>
              <div className="field-grid">
                <StationCombobox
                  id="station-origin"
                  label="Start station"
                  value={origin}
                  stations={availableStations}
                  scopeLabel={showAllStations ? 'All stations' : 'Key stations'}
                  invalid={Boolean(
                    (origin && interchange && origin === interchange) ||
                      (origin && destination && origin === destination)
                  )}
                  placeholder="Station code or name (e.g. NDLS)…"
                  onChange={setOrigin}
                />

                <StationCombobox
                  id="station-interchange"
                  label="Change station"
                  value={interchange}
                  stations={availableStations}
                  scopeLabel={showAllStations ? 'All stations' : 'Key stations'}
                  invalid={Boolean(
                    (origin && interchange && origin === interchange) ||
                      (interchange && destination && interchange === destination)
                  )}
                  placeholder="Station code or name (e.g. CNB)…"
                  onChange={setInterchange}
                />

                <StationCombobox
                  id="station-destination"
                  label="Destination station"
                  value={destination}
                  stations={availableStations}
                  scopeLabel={showAllStations ? 'All stations' : 'Key stations'}
                  invalid={Boolean(
                    (interchange && destination && interchange === destination) ||
                      (origin && destination && origin === destination)
                  )}
                  placeholder="Station code or name (e.g. LKO)…"
                  onChange={setDestination}
                />

                <div className="date-picker-field" ref={datePickerRef}>
                  <span className="field-label-text" id="travel-date-label">
                    Travel date
                  </span>
                  <button
                    type="button"
                    className="date-trigger"
                    aria-labelledby="travel-date-label"
                    aria-haspopup="dialog"
                    aria-expanded={isCalendarOpen}
                    onClick={() => {
                      if (!isCalendarOpen) {
                        const parsed = parseYyyyMmDd(travelDate);
                        setCalendarMonth({ year: parsed.year, month: parsed.month });
                      }
                      setIsCalendarOpen((open) => !open);
                    }}
                  >
                    <span className="tabular-nums">{formatDisplayDate(travelDate, todayDateStr)}</span>
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <rect x="3" y="4" width="18" height="18" rx="2" />
                      <line x1="16" y1="2" x2="16" y2="6" />
                      <line x1="8" y1="2" x2="8" y2="6" />
                      <line x1="3" y1="10" x2="21" y2="10" />
                    </svg>
                  </button>

                  {isCalendarOpen && (
                    <div
                      className="calendar-popover"
                      role="dialog"
                      aria-label="Choose travel date"
                    >
                      <div className="calendar-header">
                        <button
                          type="button"
                          className="calendar-nav-btn"
                          aria-label="Previous month"
                          onClick={() => shiftCalendarMonth(-1)}
                        >
                          &lt;
                        </button>
                        <span className="calendar-month-title tabular-nums">
                          {MONTH_NAMES[calendarMonth.month]} {calendarMonth.year}
                        </span>
                        <button
                          type="button"
                          className="calendar-nav-btn"
                          aria-label="Next month"
                          onClick={() => shiftCalendarMonth(1)}
                        >
                          &gt;
                        </button>
                      </div>

                      <div className="calendar-weekdays" aria-hidden="true">
                        <span>Su</span>
                        <span>Mo</span>
                        <span>Tu</span>
                        <span>We</span>
                        <span>Th</span>
                        <span>Fr</span>
                        <span>Sa</span>
                      </div>

                      <div className="calendar-grid">
                        {calendarCells.map((cell, idx) =>
                          cell === null ? (
                            <span key={`empty-${idx}`} className="calendar-cell-empty" />
                          ) : (
                            <button
                              type="button"
                              key={cell.dateStr}
                              className={[
                                'calendar-day',
                                cell.dateStr === travelDate ? 'is-selected' : '',
                                cell.dateStr === todayDateStr ? 'is-today' : '',
                              ]
                                .filter(Boolean)
                                .join(' ')}
                              aria-pressed={cell.dateStr === travelDate}
                              aria-current={cell.dateStr === todayDateStr ? 'date' : undefined}
                              onClick={() => {
                                setTravelDate(cell.dateStr);
                                setIsCalendarOpen(false);
                              }}
                            >
                              {cell.day}
                            </button>
                          )
                        )}
                      </div>

                      <div className="calendar-footer">
                        <button
                          type="button"
                          className="btn-toolbar"
                          onClick={() => {
                            const parsed = parseYyyyMmDd(todayDateStr);
                            setTravelDate(todayDateStr);
                            setCalendarMonth({ year: parsed.year, month: parsed.month });
                            setIsCalendarOpen(false);
                          }}
                        >
                          Today ({todayDateStr})
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="field-group">
              <div className="group-legend-row">
                <span>2. Trains and times</span>
                <button
                  type="button"
                  className="btn-toolbar btn-compact"
                  disabled={!areAllTrainIdentitiesReady || isFetchingLive}
                  aria-label="Search live train status"
                  onClick={handleReloadLive}
                >
                  {isFetchingLive ? 'Searching…' : 'Search'}
                </button>
              </div>
              <div className="field-grid">
                <SearchableCombobox
                  id="leg1-train"
                  label="First train number"
                  value={leg1TrainNo}
                  options={leg1TrainComboboxOptions}
                  disabled={isLoadingCatalog}
                  invalid={Boolean(leg1TrainNo && leg2TrainNo && leg1TrainNo === leg2TrainNo)}
                  itemNoun="train"
                  emptyMessage={
                    isLoadingLeg1Corridor || isLoadingShards
                      ? 'Loading trains…'
                      : origin && interchange && origin !== interchange
                        ? `No direct trains from ${origin} to ${interchange}.`
                        : origin
                          ? `No trains found leaving ${origin}.`
                          : 'No trains available.'
                  }
                  placeholder={
                    isLoadingCatalog
                      ? 'Loading trains…'
                      : isLoadingLeg1Corridor
                        ? 'Loading trains…'
                        : 'Train number or name (e.g. 12004)…'
                  }
                  onChange={handleLeg1TrainChange}
                />

                <SearchableCombobox
                  id="leg2-train"
                  label="Second train number"
                  value={leg2TrainNo}
                  options={leg2TrainComboboxOptions}
                  disabled={isLoadingCatalog}
                  invalid={Boolean(leg1TrainNo && leg2TrainNo && leg1TrainNo === leg2TrainNo)}
                  itemNoun="train"
                  emptyMessage={
                    isLoadingLeg2Corridor || isLoadingShards
                      ? 'Loading trains…'
                      : interchange && destination && interchange !== destination
                        ? `No direct trains from ${interchange} to ${destination}.`
                        : interchange
                          ? `No trains found leaving ${interchange}.`
                          : 'No trains available.'
                  }
                  placeholder={
                    isLoadingCatalog
                      ? 'Loading trains…'
                      : isLoadingLeg2Corridor
                        ? 'Loading trains…'
                        : 'Train number or name (e.g. 12420)…'
                  }
                  onChange={handleLeg2TrainChange}
                />

                <TimePickerField
                  id="leg1-departure-time"
                  label="First train departure (IST)"
                  value={leg1DepartureTime}
                  dateValue={l1EffectiveDateStr}
                  todayDateStr={todayDateStr}
                  subLabel={leg1DepartureTime ? formatIstTime(buildIstIsoTimestamp(l1EffectiveDateStr, leg1DepartureTime, 0)) : null}
                  onChange={setLeg1DepartureTime}
                  onDateChange={setLeg1DepartureDate}
                />

                <TimePickerField
                  id="leg2-departure-time"
                  label="Second train departure (IST)"
                  value={leg2DepartureTime}
                  dateValue={l2EffectiveDateStr}
                  minDateStr={l1ArrivalInfo.dateStr}
                  todayDateStr={todayDateStr}
                  subLabel={leg2DepartureTime ? formatIstTime(buildIstIsoTimestamp(l2EffectiveDateStr, leg2DepartureTime, 0)) : null}
                  onChange={setLeg2DepartureTime}
                  onDateChange={setLeg2DepartureDate}
                />
              </div>
            </div>
          </section>

          {/* Right Column: Later trains you could take */}
          <div className="fallback-column">
            <section className="card fallback-card" aria-labelledby="fallbacks-heading">
              <div className="card-header-strip">
                <h2 id="fallbacks-heading">Later trains from {interchange || 'your change station'}</h2>
                <span className="badge state-unavailable tabular-nums">
                  {activeFallbacks.length} trains
                </span>
              </div>

              <div className="fallback-scroll-area">
                {isLoadingShards || isLoadingCatalog ? (
                  <div className="skeleton-card" aria-busy="true">
                    <div className="skeleton skeleton-line short" />
                    <div className="skeleton skeleton-line" />
                  </div>
                ) : !trip ? (
                  <div className="empty-state">
                    <p>
                      Enter your route and both trains in Plan your trip to see later trains you could take.
                    </p>
                  </div>
                ) : !activeEval || !hasLiveForTrip ? (
                  <div className="empty-state">
                    <p>
                      {!areAllTrainIdentitiesReady
                        ? 'Enter all train numbers, stations, and times in Plan your trip to start checking live data.'
                        : (
                          <>
                            Waiting for live train status before suggesting later trains from{' '}
                            <strong>{interchange}</strong> to <strong>{destination}</strong>.
                          </>
                        )}
                    </p>
                  </div>
                ) : activeFallbacks.length === 0 ? (
                  <div className="empty-state">
                    <p>
                      No later trains from <strong>{trip.interchange}</strong> to{' '}
                      <strong>{trip.destination}</strong> were found in the timetable.
                    </p>
                    <p className="helper-text">
                      Try a different change station or travel date.
                    </p>
                  </div>
                ) : (
                  activeFallbacks.map((fb, index) => (
                    <article key={fb.trainNumber} className="ticket-card">
                      <div className="ticket-head">
                        <div className="ticket-train-title">
                          <span className="mono">{fb.trainNumber}</span>
                          <span>{fb.trainName}</span>
                        </div>
                        <div className="controls-row">
                          {index === 0 && isConnectionThreatened && (
                            <span className="badge badge-warning">Next train</span>
                          )}
                          <span className={stateBadgeClass(fb.dataState)}>
                            {fb.liveStatusAvailable ? 'Live' : 'Schedule only'}
                          </span>
                        </div>
                      </div>

                      <div className="ticket-body">
                        <div className="ticket-times">
                          <div className="ticket-time-col">
                            <span className="ticket-time-main tabular-nums">
                              {formatIstTime(fb.scheduledDepartureIso)}
                            </span>
                            <span className="ticket-station-sub">{fb.departureStation}</span>
                          </div>
                          <span className="ticket-arrow" aria-hidden="true">
                            ---
                          </span>
                          <div className="ticket-time-col">
                            <span className="ticket-time-main tabular-nums">
                              {formatIstTime(fb.scheduledArrivalIso)}
                            </span>
                            <span className="ticket-station-sub">{fb.arrivalStation}</span>
                          </div>
                        </div>

                        <div className="controls-row">
                          <span className="platform-chip tabular-nums">
                            Platform {fb.platform ?? 'TBD'}
                          </span>
                          {canSelectFallbackInList(fb.trainNumber) && (
                            <button
                              type="button"
                              className={isConnectionThreatened ? 'btn-primary' : 'btn-secondary'}
                              onClick={() => handleSelectFallbackAsLeg2(fb.trainNumber)}
                            >
                              Make this my second train
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="ticket-foot">
                        <span className="helper-text">
                          {fb.liveStatusAvailable
                            ? 'Live status updated'
                            : 'Scheduled time — live status not checked yet'}
                        </span>
                        {!isBrowserOffline &&
                          hasLiveFeedSource(liveConfig) &&
                          !fb.liveStatusAvailable && (
                            <button
                              type="button"
                              className="btn-toolbar"
                              disabled={checkingFallbackTrain !== null}
                              aria-busy={checkingFallbackTrain === fb.trainNumber}
                              onClick={() => void handleCheckFallbackLive(fb.trainNumber)}
                            >
                              {checkingFallbackTrain === fb.trainNumber
                                ? 'Checking…'
                                : 'Check status'}
                            </button>
                          )}
                      </div>
                    </article>
                  ))
                )}
              </div>
            </section>
          </div>
        </div>

        {/* Hero Boarding-Pass Verdict Ticket (extends full-width below top row) */}
        <section className={`card card-hero ${toneClass}`} aria-labelledby="risk-panel-heading">
          <div className="ticket-top-strip">
            <h2 id="risk-panel-heading">Will you make your connection?</h2>
            {trip && isSearchCommitted && activeEval && hasLiveForTrip ? (
              <div className="controls-row">
                {isSlightlyUncertain ? (
                  <span className="badge badge-warning">Slight delay — check connection</span>
                ) : (
                  <span className={`badge badge-${activeEval.riskLevel}`}>
                    {formatRiskLabel(activeEval.riskLevel)}
                  </span>
                )}
                <span className={stateBadgeClass(activeEval.leg1ObservationState)}>
                  First train: {formatDataStateLabel(activeEval.leg1ObservationState)}
                </span>
                <span className={stateBadgeClass(activeEval.leg2ObservationState)}>
                  Second train: {formatDataStateLabel(activeEval.leg2ObservationState)}
                </span>
                {isConnectionThreatened && (
                  <button
                    type="button"
                    className={
                      browserPermission === 'granted' ? 'btn-toolbar' : 'btn-primary'
                    }
                    onClick={handleOpenAlertsPanel}
                  >
                    {browserPermission === 'default'
                      ? 'Enable browser alerts'
                      : 'Alert details'}
                  </button>
                )}
                <button
                  type="button"
                  className="btn-toolbar"
                  disabled={isFetchingLive}
                  aria-busy={isFetchingLive}
                  aria-label="Reload live train data"
                  onClick={handleReloadLive}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                    <polyline points="21 3 21 9 15 9" />
                  </svg>
                  <span>{isFetchingLive ? 'Reloading…' : 'Reload'}</span>
                </button>
              </div>
            ) : trip && isSearchCommitted ? (
              <div className="controls-row">
                <span className="badge state-unavailable">
                  {!areAllTrainIdentitiesReady
                    ? 'Awaiting train details'
                    : isFetchingLive || isLoadingCatalog || isLoadingShards
                      ? 'Awaiting live API…'
                      : 'Awaiting live data'}
                </span>
                <button
                  type="button"
                  className="btn-toolbar"
                  disabled={!areAllTrainIdentitiesReady || isFetchingLive}
                  aria-busy={isFetchingLive}
                  aria-label="Reload live train data"
                  onClick={handleReloadLive}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                    <polyline points="21 3 21 9 15 9" />
                  </svg>
                  <span>{isFetchingLive ? 'Reloading…' : 'Reload'}</span>
                </button>
              </div>
            ) : (
              <span className="badge state-unavailable">
                No route selected
              </span>
            )}
          </div>

          <div className="ticket-perforation" aria-hidden="true" />

          <div className="ticket-hero-body">
            {!trip || !isSearchCommitted ? (
              <div className="empty-state" aria-live="polite">
                <p>
                  {isLoadingCatalog || isLoadingShards
                    ? 'Loading stations and train times…'
                    : trip && areAllTrainIdentitiesReady
                      ? 'Ready to check. Click Search in 2. Trains and times above to fetch live status.'
                      : 'No trip selected yet. Enter your start station, change station, destination, and both trains in Plan your trip above.'}
                </p>
              </div>
            ) : !activeEval ? (
              <div className="empty-state" aria-live="polite">
                <p>Loading stations and train times…</p>
              </div>
            ) : (
              <>
                <div className="hero-top-grid">
                  {hasLiveForTrip ? (
                    <div className={`verdict-color-block ${toneClass}`}>
                      <span className="verdict-kicker">Worst-case spare time at {trip.interchange}</span>
                      <div className="hero-slack-row" aria-live="polite">
                        <span className="hero-slack-number tabular-nums">
                          {isLeg1AfterLeg2
                            ? 'Incorrect combination'
                            : formatDurationMinutes(activeEval.conservativeSlackMinutes, { shortUnit: false })}
                        </span>
                        <span className="verdict-sub">
                          {isLeg1AfterLeg2
                            ? `First train arrives after second train departs (${formatIstTime(trip.leg1.scheduledArrivalIso)} vs ${formatIstTime(trip.leg2.scheduledDepartureIso)})`
                            : isSlightlyUncertain
                              ? `Small delay reported — spare time could be as much as ${formatDurationMinutes(activeEval.optimisticSlackMinutes)}`
                              : activeEval.conservativeSlackMinutes < 0
                                ? `Short by ${formatDurationMinutes(Math.abs(activeEval.conservativeSlackMinutes))} if the first train is as late as expected`
                                : `Could be as much as ${formatDurationMinutes(activeEval.optimisticSlackMinutes)} if the first train is on time`}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="verdict-color-block is-info">
                      <span className="verdict-kicker">Live connection check</span>
                      <div className="hero-slack-row" aria-live="polite">
                        <span className="hero-slack-number tabular-nums">
                          {!areAllTrainIdentitiesReady
                            ? 'Details needed'
                            : isFetchingLive
                              ? 'Checking…'
                              : 'Waiting for live data'}
                        </span>
                        <span className="verdict-sub">
                          {!areAllTrainIdentitiesReady
                            ? `Start: ${trip.origin} · Destination: ${trip.destination}. Enter both train numbers and departure times to check your connection.`
                            : `Checking live trains from ${trip.origin} to ${trip.destination} via ${trip.interchange}.`}
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="hero-timing-pills">
                    <div className="metric-box">
                      <div className="label">
                        {hasLiveForTrip ? 'Expected arrival at change station' : 'Scheduled first train arrival'}
                      </div>
                      <div className="value tabular-nums">
                        {hasLiveForTrip
                          ? `${formatIstTime(activeEval.predictedLeg1Arrival.earliestIso)} – ${formatIstTime(activeEval.predictedLeg1Arrival.latestIso)}`
                          : formatIstTime(trip.leg1.scheduledArrivalIso)}
                      </div>
                    </div>
                    <div className="metric-box">
                      <div className="label">Second train departure</div>
                      <div className="value tabular-nums">
                        {hasLiveForTrip
                          ? formatIstTime(activeEval.leg2EffectiveDepartureIso)
                          : formatIstTime(trip.leg2.scheduledDepartureIso)}
                      </div>
                    </div>
                    <div className="metric-box is-full-span">
                      <div className="label">Average speed</div>
                      <div className="value tabular-nums">
                        First train ({trip.leg1.trainNumber}):{' '}
                        {leg1Speed ? `${leg1Speed.speedKmh} km/h (${leg1Speed.sourceLabel})` : 'Not available'} ·
                        Second train ({trip.leg2.trainNumber}):{' '}
                        {leg2Speed ? `${leg2Speed.speedKmh} km/h (${leg2Speed.sourceLabel})` : 'Not available'}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Connected Rail Schematic (shown once live API data is fetched) */}
                {hasLiveForTrip && (
                  <div className="rail-schematic" aria-label="Route schematic with both trains">
                    <div className="rail-node">
                      <div className="rail-node-head">
                        <span className="rail-dot" aria-hidden="true" />
                        <span className="rail-station-code">{trip.origin}</span>
                      </div>
                      <span className="rail-node-meta tabular-nums">
                        First train leaves {formatIstTime(trip.leg1.scheduledDepartureIso)}
                      </span>
                    </div>

                    <div className="rail-leg">
                      <div className="rail-leg-info tabular-nums">
                        <strong>First train {trip.leg1.trainNumber}</strong>
                        {leg1Speed && (
                          <span className="badge state-unavailable">
                            Avg {leg1Speed.speedKmh} km/h
                          </span>
                        )}
                        {leg1ObservedDelay !== null ? (
                          <span
                            className={
                              leg1ObservedDelay > 0
                                ? 'delay-tilt-tag'
                                : 'delay-tilt-tag is-ontime'
                            }
                          >
                            {leg1ObservedDelay > 0
                              ? formatDurationMinutes(leg1ObservedDelay, { signed: true })
                              : 'ON TIME'}
                          </span>
                        ) : (
                          <span className="badge state-unavailable">Waiting for live data</span>
                        )}
                      </div>
                      <span className="muted tabular-nums">
                        Expected arrival {formatIstTime(activeEval.predictedLeg1Arrival.earliestIso)} –{' '}
                        {formatIstTime(activeEval.predictedLeg1Arrival.latestIso)}
                      </span>
                    </div>

                    <div className="rail-node">
                      <div className="rail-node-head">
                        <span className="rail-dot is-hub" aria-hidden="true" />
                        <span className="rail-station-code">{trip.interchange}</span>
                      </div>
                      <span className="rail-node-meta tabular-nums">
                        {activeEval.minimumTransferMinutes}m walk + {activeEval.boardingCutoffMinutes}m cutoff
                        {trip.leg1.platform || trip.leg2.platform
                          ? ` (Platform ${trip.leg1.platform ?? 'TBD'} to ${trip.leg2.platform ?? 'TBD'})`
                          : ''}
                      </span>
                    </div>

                    <div className="rail-leg is-dashed">
                      <div className="rail-leg-info tabular-nums">
                        <strong>Second train {trip.leg2.trainNumber}</strong>
                        {leg2Speed && (
                          <span className="badge state-unavailable">
                            Avg {leg2Speed.speedKmh} km/h
                          </span>
                        )}
                        <span className="badge state-unavailable">
                          Leaves {formatIstTime(activeEval.leg2EffectiveDepartureIso)}
                        </span>
                        {leg2ObservedDelay !== null && leg2ObservedDelay > 0 && (
                          <span className="delay-tilt-tag">
                            {formatDurationMinutes(leg2ObservedDelay, { signed: true })}
                          </span>
                        )}
                      </div>
                      <span className="muted tabular-nums">Date {trip.travelDate}</span>
                    </div>

                    <div className="rail-node">
                      <div className="rail-node-head">
                        <span className="rail-dot" aria-hidden="true" />
                        <span className="rail-station-code">{trip.destination}</span>
                      </div>
                      <span className="rail-node-meta tabular-nums">
                        Arrives {formatIstTime(trip.leg2.scheduledArrivalIso)}
                      </span>
                    </div>
                  </div>
                )}

                {/* Unified Margin Gauge + Integrated Stoppage & Train Position Bar */}
                <UnifiedRouteGauge
                  trip={trip}
                  evaluation={activeEval}
                  stations={allStations}
                  leg1Schedule={gaugeLeg1Schedule}
                  leg2Schedule={gaugeLeg2Schedule}
                  leg1Observation={liveLeg1Observation}
                  leg2Observation={liveLeg2Observation}
                  leg1Snapshot={liveLeg1Snapshot}
                  leg2Snapshot={liveLeg2Snapshot}
                  nowMs={nowTickMs}
                  showAllStations={showAllStations}
                  onShowAllStationsChange={setShowAllStations}
                />

                {hasLiveForTrip && (
                  <div className="controls-row">
                    <button
                      type="button"
                      className="btn-toolbar"
                      aria-expanded={showDataDetails}
                      onClick={() => setShowDataDetails((open) => !open)}
                    >
                      {showDataDetails ? 'Hide data details' : 'Show data details'}
                    </button>
                  </div>
                )}

                {/* Compact Monospace Metadata Footer */}
                {hasLiveForTrip && showDataDetails && (
                  <div className="telemetry-footer">
                    <div className="telemetry-meta tabular-nums">
                      <span>
                        First train data: <code>{formatProviderLabel(activeEval.leg1Provenance)}</code>
                      </span>
                      <span>
                        Second train data: <code>{formatProviderLabel(activeEval.leg2Provenance)}</code> (
                        {formatDataStateLabel(activeEval.leg2ObservationState)})
                      </span>
                      <span>
                        Observed:{' '}
                        {activeEval.leg1Provenance.observationTime
                          ? formatIstTime(activeEval.leg1Provenance.observationTime, false)
                          : 'N/A'}
                      </span>
                      <span>Fetched: {formatIstTime(activeEval.leg1Provenance.retrievalTime, false)}</span>
                      <span>Confidence: {Math.round(activeEval.leg1Provenance.confidenceScore * 100)}%</span>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </section>

      </main>
    </div>
  );
}
