import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildIstIsoTimestamp,
  diffMinutes,
  evaluateConnection,
  formatDurationMinutes,
  type AlertDecision,
  type DataState,
  type OfflineJourneyPack,
  type Provenance,
  type RiskLevel,
  type StationMetadata,
  type TrainObservation,
  type Trip,
} from '../../backend/domain/index.ts';
import { findFallbackServices } from '../../backend/connection-engine/fallback-search.ts';
import { evaluateAlertPolicy, type PreviousAlertRecord } from '../../backend/notifications/policy.ts';
import {
  fetchCorridorSchedules,
  fetchScheduleShard,
  loadDataMeetCatalog,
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
import { SearchableCombobox, StationCombobox } from './components/StationCombobox';
import { CelebrationBurst, type CelebrationBurstHandle } from './components/CelebrationBurst';
import { UnifiedRouteGauge } from './components/UnifiedRouteGauge';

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
  if (state === 'live/verified') return 'Live verified';
  if (state === 'delayed/stale') return 'Delayed / stale';
  if (state === 'predicted') return 'Estimated';
  return 'Unavailable';
}

function formatProviderLabel(provenance: Provenance): string {
  if (provenance.dataState === 'unavailable') return 'Unavailable';
  if (provenance.providerClass === 'official_feed') return 'Live Rail Feed';
  return 'Schedule Catalog';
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
const DEFAULT_QUIET_HOURS_ENABLED = false;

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
          return { speedKmh, sourceLabel: 'Live leg avg' };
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
        sourceLabel: snapshot?.totalDistanceKm ? 'Live dist avg' : 'Scheduled avg',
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

interface AlertLogEntry extends AlertDecision {
  id: string;
  timestampIso: string;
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
  const minTransferMinutes = DEFAULT_MIN_TRANSFER_MINUTES;
  const alertThresholdMinutes = DEFAULT_ALERT_THRESHOLD_MINUTES;
  const quietHoursEnabled = DEFAULT_QUIET_HOURS_ENABLED;

  // Real browser connectivity & live API state
  const liveConfig = useMemo(() => getLiveFeedConfig(), []);
  const [isBrowserOffline, setIsBrowserOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [connectionLost, setConnectionLost] = useState(false);
  const [dismissedConnectionToast, setDismissedConnectionToast] = useState(false);
  const [dismissedOfflineToast, setDismissedOfflineToast] = useState(false);
  const [dismissedRiskKey, setDismissedRiskKey] = useState<string | null>(null);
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
  const [alertHistory, setAlertHistory] = useState<AlertLogEntry[]>([]);
  const [previousAlert, setPreviousAlert] = useState<PreviousAlertRecord | null>(null);

  // Static DataMeet CC0 railway timetable catalog (stations & schedules)
  const [fullCatalog, setFullCatalog] = useState<StaticCatalogSummary | null>(null);
  const [staticLeg1Schedule, setStaticLeg1Schedule] = useState<Awaited<ReturnType<typeof fetchScheduleShard>>>(null);
  const [staticLeg2Schedule, setStaticLeg2Schedule] = useState<Awaited<ReturnType<typeof fetchScheduleShard>>>(null);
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
  const [isEvaluatingAlert, setIsEvaluatingAlert] = useState(false);
  const [isAlertPanelOpen, setIsAlertPanelOpen] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);

  const celebrationRef = useRef<CelebrationBurstHandle | null>(null);
  const lastVerdictStateRef = useRef<'none' | 'non_safe' | 'safe'>('none');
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
    ])
      .then(([r1, r2, rLeg1, rLeg2]) => {
        if (cancelled) return;
        const errors: string[] = [];

        if (r1.status === 'fulfilled') setStaticLeg1Schedule(r1.value);
        else {
          console.error('[TransferIQ Shards] Leg 1 shard error:', r1.reason);
          errors.push(r1.reason instanceof Error ? r1.reason.message : 'Failed to load Leg 1 schedule.');
        }

        if (r2.status === 'fulfilled') setStaticLeg2Schedule(r2.value);
        else {
          console.error('[TransferIQ Shards] Leg 2 shard error:', r2.reason);
          errors.push(r2.reason instanceof Error ? r2.reason.message : 'Failed to load Leg 2 schedule.');
        }

        if (rLeg1.status === 'fulfilled') {
          setLeg1CorridorSchedules(rLeg1.value);
          setLoadedLeg1CorridorKey(currentLeg1CorridorKey);
        } else {
          console.error('[TransferIQ Shards] Leg 1 corridor error:', rLeg1.reason);
          setLeg1CorridorSchedules([]);
          setLoadedLeg1CorridorKey(currentLeg1CorridorKey);
          errors.push(
            rLeg1.reason instanceof Error ? rLeg1.reason.message : 'Failed to load Leg 1 corridor.'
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
            rLeg2.reason instanceof Error ? rLeg2.reason.message : 'Failed to load Leg 2 corridor.'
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

  const availableStations = useMemo(() => {
    if (!fullCatalog) return [];
    const { stations, stationTrains, trains } = fullCatalog;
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

    return stations
      .filter((s) => (stationTrains[s.code]?.length ?? 0) > 0)
      .sort((a, b) => {
        const diff = stationScore(b.code) - stationScore(a.code);
        return diff !== 0 ? diff : a.code.localeCompare(b.code);
      })
      .map((s) =>
        STATION_SEARCH_ALIASES[s.code] ? { ...s, keywords: STATION_SEARCH_ALIASES[s.code] } : s
      );
  }, [fullCatalog]);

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

    return {
      tripId: `trip-${origin}-${interchange}-${destination}-${travelDate}`,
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
          travelDate,
          l1DepartureHhMm,
          l1Board.dayOffset
        ),
        scheduledArrivalIso: buildIstIsoTimestamp(
          travelDate,
          l1Alight.scheduledArrival ?? '11:20',
          l1Alight.dayOffset
        ),
        platform: l1Alight.platform,
      },
      leg2: {
        trainNumber: staticLeg2Schedule.trainNumber,
        trainName: staticLeg2Schedule.trainName,
        boardingStation: l2Board.stationCode,
        alightingStation: l2Alight.stationCode,
        scheduledDepartureIso: buildIstIsoTimestamp(
          travelDate,
          l2DepartureHhMm,
          l2Board.dayOffset
        ),
        scheduledArrivalIso: buildIstIsoTimestamp(
          travelDate,
          l2Alight.scheduledArrival ?? '13:45',
          l2Alight.dayOffset
        ),
        platform: l2Board.platform,
      },
      minTransferMinutes,
      transferTimeSource: interchangeMeta.transferTimeSource,
      boardingCutoffMinutes: interchangeMeta.boardingCutoffMinutes,
      alertThresholdMinutes,
      quietHours: {
        enabled: quietHoursEnabled,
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
    minTransferMinutes,
    alertThresholdMinutes,
    quietHoursEnabled,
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
      !isLeg1AfterLeg2 &&
      !hasRouteConflict &&
      /^\d{4}-\d{2}-\d{2}$/.test(travelDate) &&
      leg1TrainNo &&
      leg2TrainNo &&
      /^([01]\d|2[0-3]):[0-5]\d$/.test(leg1DepartureTime) &&
      /^([01]\d|2[0-3]):[0-5]\d$/.test(leg2DepartureTime)
  );

  const nowIso = useMemo(() => new Date(nowTickMs).toISOString(), [nowTickMs]);

  // Listen to browser online/offline transitions and silently re-fetch on reconnect
  useEffect(() => {
    const onOnline = async () => {
      const hasInternet = await checkInternetConnectivity();
      setIsBrowserOffline(!hasInternet);
      clearLiveApiCache();
      setLiveRefreshTick((t) => t + 1);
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

  // Fetch live Leg 1 + Leg 2 train observations sequentially only after all train identities are entered
  useEffect(() => {
    if (!areAllTrainIdentitiesReady) {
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
            { trainNumber: leg1TrainNo, travelDate },
            liveConfig,
            { signal: controller.signal }
          );
          if (!cancelled) {
            updates[`${leg1TrainNo}#${travelDate}`] = leg1Val;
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

        if (!hitRateLimit && leg2TrainNo !== leg1TrainNo) {
          await pauseMs(2500);
          if (cancelled || controller.signal.aborted) return;

          try {
            const leg2Val = await fetchLiveTrainObservation(
              { trainNumber: leg2TrainNo, travelDate },
              liveConfig,
              { signal: controller.signal }
            );
            if (!cancelled) {
              updates[`${leg2TrainNo}#${travelDate}`] = leg2Val;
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

    initialTimer = window.setTimeout(() => {
      void runFetch();
    }, 150);

    const pollMs = Math.max(30, liveConfig.pollIntervalSeconds) * 1000;
    pollTimer = window.setInterval(() => {
      void runFetch();
    }, pollMs);

    return () => {
      cancelled = true;
      if (initialTimer !== undefined) window.clearTimeout(initialTimer);
      if (pollTimer !== undefined) window.clearInterval(pollTimer);
      controller.abort();
    };
  }, [areAllTrainIdentitiesReady, isBrowserOffline, liveConfig, leg1TrainNo, leg2TrainNo, travelDate, liveRefreshTick]);

  // Sync updated trip preferences to AWS backend when configured
  useEffect(() => {
    if (!trip || isLeg1AfterLeg2 || isBrowserOffline || !isRemoteApiConfigured()) return;
    void syncTripToBackend(trip).catch((err) => {
      console.error('[TransferIQ Trip Sync]', err);
    });
  }, [isBrowserOffline, isLeg1AfterLeg2, trip]);

  const liveLeg1Observation = areAllTrainIdentitiesReady
    ? (liveObservationsByKey[`${leg1TrainNo}#${travelDate}`] ?? null)
    : null;
  const liveLeg2Observation = areAllTrainIdentitiesReady
    ? (liveObservationsByKey[`${leg2TrainNo}#${travelDate}`] ?? null)
    : null;

  const evaluation = useMemo(() => {
    if (!trip || isLeg1AfterLeg2) return null;
    return evaluateConnection(trip, liveLeg1Observation, liveLeg2Observation, { nowIso });
  }, [trip, isLeg1AfterLeg2, liveLeg1Observation, liveLeg2Observation, nowIso]);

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
    if (!trip || !evaluation || isLeg1AfterLeg2 || staticFallbackSchedules.length === 0) return [];
    return findFallbackServices({
      interchangeStation: trip.interchange,
      destinationStation: trip.destination,
      travelDate: trip.travelDate,
      earliestDepartureIso: evaluation.predictedLeg1Arrival.latestIso,
      excludeTrainNumber: trip.leg2.trainNumber,
      schedules: staticFallbackSchedules,
      liveObservationsByTrain: liveObservationsForFallbacks,
    });
  }, [trip, evaluation, isLeg1AfterLeg2, staticFallbackSchedules, liveObservationsForFallbacks]);

  // Persist cached trip pack whenever live evaluation updates, or hydrate offline
  useEffect(() => {
    if (!trip || isLeg1AfterLeg2) return;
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
      trip,
      interchangeStation: interchangeMeta,
      latestEvaluation: evaluation,
      fallbackOptions,
      timetableVersion: STATIC_CATALOG_VERSION,
    };
    setCachedPack(pack);
    void saveJourneyPackOffline(pack);
  }, [isBrowserOffline, trip, interchangeMeta, evaluation, fallbackOptions, lastConnectedAt]);

  const handleEvaluateAlert = () => {
    if (!trip || !activeEval || isEvaluatingAlert) return;
    setIsEvaluatingAlert(true);
    try {
      const decision = evaluateAlertPolicy(
        trip,
        activeEval,
        activeFallbacks,
        previousAlert,
        { nowIso }
      );
      const entryId = `${nowIso}-${Date.now()}-${alertHistory.length}`;
      setAlertHistory((prev) => [{ ...decision, id: entryId, timestampIso: nowIso }, ...prev.slice(0, 7)]);
      if (decision.shouldNotify) {
        setPreviousAlert({
          lastSentAtIso: nowIso,
          lastRiskLevel: activeEval.riskLevel,
          lastConservativeSlackMinutes: activeEval.conservativeSlackMinutes,
        });
      }
    } finally {
      setIsEvaluatingAlert(false);
    }
  };

  // Close right-side Alert Policy drawer on Escape
  useEffect(() => {
    if (!isAlertPanelOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsAlertPanelOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isAlertPanelOpen]);

  const handleToggleAlertPanel = () => {
    const next = !isAlertPanelOpen;
    setIsAlertPanelOpen(next);
    if (next && trip && activeEval && hasLiveForTrip) {
      handleEvaluateAlert();
    }
  };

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
    if (!trip || !activeEval || !hasLiveForTrip) return false;
    if (activeEval.riskLevel === 'MISSED_LIKELY') return false;

    const hasMixedSlackWindow =
      activeEval.optimisticSlackMinutes > trip.alertThresholdMinutes &&
      activeEval.conservativeSlackMinutes <= trip.alertThresholdMinutes;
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
  }, [trip, activeEval, hasLiveForTrip, leg1ObservedDelay]);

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

  useEffect(() => {
    if (!hasMountedTripBuilderRef.current) {
      hasMountedTripBuilderRef.current = true;
      return;
    }
    clearLiveApiCache();
    lastVerdictStateRef.current = 'none';
    setDismissedRiskKey(null);
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      setIsBrowserOffline(false);
    }
    setLiveRefreshTick((t) => t + 1);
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

  useEffect(() => {
    if (isFetchingLive || isLeg1AfterLeg2 || !activeEval || !hasLiveForTrip) return;
    if (isConfirmedSafe) {
      if (lastVerdictStateRef.current !== 'safe') {
        celebrationRef.current?.fire();
      }
      lastVerdictStateRef.current = 'safe';
    } else {
      lastVerdictStateRef.current = 'non_safe';
    }
  }, [isFetchingLive, isLeg1AfterLeg2, activeEval, hasLiveForTrip, isConfirmedSafe, liveRefreshTick]);

  const incorrectOrderKey =
    isLeg1AfterLeg2 && trip
      ? `${trip.tripId}#${trip.leg1.trainNumber}#${trip.leg2.trainNumber}#${trip.leg1.scheduledDepartureIso}#${trip.leg2.scheduledDepartureIso}`
      : '';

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
  const activeRiskKey =
    !isFetchingLive &&
    !isLeg1AfterLeg2 &&
    trip &&
    activeEval &&
    hasLiveForTrip &&
    (toneClass === 'is-warn' || toneClass === 'is-danger')
      ? `${trip.tripId}#${trip.leg1.trainNumber}#${trip.leg2.trainNumber}#${toneClass}#${liveRefreshTick}`
      : null;
  const showRiskPopup = activeRiskKey !== null && dismissedRiskKey !== activeRiskKey;

  useEffect(() => {
    if (!activeRiskKey && dismissedRiskKey !== null) {
      setDismissedRiskKey(null);
    }
  }, [activeRiskKey, dismissedRiskKey]);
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
    setDismissedRiskKey(null);
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      setIsBrowserOffline(false);
    }
    setLiveRefreshTick((t) => t + 1);
  };

  const handleLeg1TrainChange = (nextTrain: string) => {
    setLeg1TrainNo(nextTrain);
  };

  const handleLeg2TrainChange = (nextTrain: string) => {
    setLeg2TrainNo(nextTrain);
  };

  const handleReloadLive = () => {
    if (!trip || !areAllTrainIdentitiesReady || isFetchingLive) return;
    triggerTrainReloadEvaluation();
  };

  const handleClearRoute = () => {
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
    setDismissedRiskKey(null);
  };

  const liveLeg1Snapshot =
    trip && areAllTrainIdentitiesReady
      ? (liveSnapshotsByKey[`${trip.leg1.trainNumber}#${trip.travelDate}`] ?? null)
      : null;
  const liveLeg2Snapshot =
    trip && areAllTrainIdentitiesReady
      ? (liveSnapshotsByKey[`${trip.leg2.trainNumber}#${trip.travelDate}`] ?? null)
      : null;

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

  return (
    <div className={isAlertPanelOpen ? 'app-shell has-alert-drawer' : 'app-shell'}>
      {isRedFlashing && <div className="screen-red-flash" aria-hidden="true" />}
      <CelebrationBurst ref={celebrationRef} />

      {(showConnectionPopup || showOfflinePopup || showRiskPopup) && (
        <div className="connection-toast-stack">
          {showConnectionPopup && (
            <div className="connection-toast" role="alert" aria-live="assertive">
              <span>Database Connection Lost.</span>
              <button
                type="button"
                className="toast-dismiss-btn"
                aria-label="Dismiss database connection alert"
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
          {showRiskPopup && activeEval && (
            <div
              className={`connection-toast ${toneClass === 'is-danger' ? 'is-danger' : 'is-warn'}`}
              role="alert"
              aria-live="assertive"
            >
              <span>
                {toneClass === 'is-danger'
                  ? `Missed connection declared (${formatDurationMinutes(activeEval.conservativeSlackMinutes)} slack)`
                  : `Warning: Train may be late by a little time (${formatDurationMinutes(activeEval.conservativeSlackMinutes)} slack)`}
              </span>
              <button
                type="button"
                className="toast-dismiss-btn"
                aria-label="Dismiss transfer slack alert"
                onClick={() => setDismissedRiskKey(activeRiskKey)}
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
                isBrowserOffline || connectionLost ? 'badge badge-error' : 'badge state-live'
              }
            >
              {isBrowserOffline
                ? 'Offline'
                : connectionLost
                  ? 'Database lost'
                  : isFetchingLive
                    ? 'Syncing live…'
                    : 'Live connected'}
            </span>
            <span className="last-connected-pill tabular-nums" aria-live="polite">
              {lastConnectedText}
            </span>
          </div>
          <p>Live train connection status and interchange slack monitor</p>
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
            className="btn-toolbar"
            aria-expanded={isAlertPanelOpen}
            aria-controls="alert-policy-panel"
            aria-pressed={isAlertPanelOpen}
            onClick={handleToggleAlertPanel}
          >
            Check alert policy
          </button>
        </div>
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

        {/* Balanced Cockpit Top Row (Two-Leg Trip Builder | Fallbacks | Optional Alert Policy) */}
        <div className={isAlertPanelOpen ? 'workspace-grid is-drawer-open' : 'workspace-grid'}>
          {/* Left Column: Two-Leg Trip Builder */}
          <section className="card" aria-labelledby="trip-builder-heading">
            <div className="card-header-strip">
              <h2 id="trip-builder-heading">Two-Leg Trip Builder</h2>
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
                  {fullCatalog ? `${fullCatalog.stations.length.toLocaleString()} stations` : 'Loading catalog…'}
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
                    ? 'Loading 8,967 stations and 5,208 train records…'
                    : 'Loading corridor schedule shards…'}
                </p>
              </div>
            ) : null}

            {hasRouteConflict && (
              <div className="banner banner-warning" role="status" style={{ marginBottom: 'var(--space-3)' }}>
                <span>
                  Origin, interchange, destination, and both train numbers should be distinct for a valid two-leg transfer.
                </span>
              </div>
            )}

            {isLeg1AfterLeg2 && trip && (
              <div className="banner banner-error" role="alert" style={{ marginBottom: 'var(--space-3)' }}>
                <span>
                  Leg 1 train starts after Leg 2 journey commits ({formatIstTime(trip.leg1.scheduledArrivalIso)} vs{' '}
                  {formatIstTime(trip.leg2.scheduledDepartureIso)}). Choose an earlier Leg 1 train or later Leg 2 train.
                </span>
              </div>
            )}

            <div className="field-group">
              <div className="group-legend">Route &amp; Date</div>
              <div className="field-grid">
                <StationCombobox
                  id="station-origin"
                  label="Origin"
                  value={origin}
                  stations={availableStations}
                  invalid={Boolean(
                    (origin && interchange && origin === interchange) ||
                      (origin && destination && origin === destination)
                  )}
                  placeholder="Type code or name (e.g. NDLS)…"
                  onChange={setOrigin}
                />

                <StationCombobox
                  id="station-interchange"
                  label="Interchange"
                  value={interchange}
                  stations={availableStations}
                  invalid={Boolean(
                    (origin && interchange && origin === interchange) ||
                      (interchange && destination && interchange === destination)
                  )}
                  placeholder="Type code or name (e.g. CNB)…"
                  onChange={setInterchange}
                />

                <StationCombobox
                  id="station-destination"
                  label="Destination"
                  value={destination}
                  stations={availableStations}
                  invalid={Boolean(
                    (interchange && destination && interchange === destination) ||
                      (origin && destination && origin === destination)
                  )}
                  placeholder="Type code or name (e.g. LKO)…"
                  onChange={setDestination}
                />

                <div className="date-picker-field" ref={datePickerRef}>
                  <span className="field-label-text" id="travel-date-label">
                    Travel Date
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
              <div className="group-legend">Selected Trains</div>
              <div className="field-grid">
                <SearchableCombobox
                  id="leg1-train"
                  label="Leg 1 Train Number"
                  value={leg1TrainNo}
                  options={leg1TrainComboboxOptions}
                  disabled={isLoadingCatalog}
                  invalid={Boolean(leg1TrainNo && leg2TrainNo && leg1TrainNo === leg2TrainNo)}
                  itemNoun="train"
                  emptyMessage={
                    isLoadingLeg1Corridor || isLoadingShards
                      ? 'Loading forward trains…'
                      : origin && interchange && origin !== interchange
                        ? `No direct forward trains from ${origin} to ${interchange}.`
                        : origin
                          ? `No scheduled trains found departing ${origin}.`
                          : 'No trains available.'
                  }
                  placeholder={
                    isLoadingCatalog
                      ? 'Loading trains…'
                      : isLoadingLeg1Corridor
                        ? 'Loading forward trains…'
                        : 'Type train no. or name (e.g. 12004)…'
                  }
                  onChange={handleLeg1TrainChange}
                />

                <SearchableCombobox
                  id="leg2-train"
                  label="Leg 2 Train Number"
                  value={leg2TrainNo}
                  options={leg2TrainComboboxOptions}
                  disabled={isLoadingCatalog}
                  invalid={Boolean(leg1TrainNo && leg2TrainNo && leg1TrainNo === leg2TrainNo)}
                  itemNoun="train"
                  emptyMessage={
                    isLoadingLeg2Corridor || isLoadingShards
                      ? 'Loading forward trains…'
                      : interchange && destination && interchange !== destination
                        ? `No direct forward trains from ${interchange} to ${destination}.`
                        : interchange
                          ? `No scheduled trains found departing ${interchange}.`
                          : 'No trains available.'
                  }
                  placeholder={
                    isLoadingCatalog
                      ? 'Loading trains…'
                      : isLoadingLeg2Corridor
                        ? 'Loading forward trains…'
                        : 'Type train no. or name (e.g. 12420)…'
                  }
                  onChange={handleLeg2TrainChange}
                />

                <label>
                  Leg 1 Departure Time (IST)
                  <input
                    type="time"
                    name="leg1DepartureTime"
                    value={leg1DepartureTime}
                    onChange={(e) => setLeg1DepartureTime(e.target.value)}
                  />
                  {formatInputDepartureWithDate(leg1DepartureTime, travelDate, staticLeg1Schedule, origin) && (
                    <span className="helper-text tabular-nums">
                      {formatInputDepartureWithDate(leg1DepartureTime, travelDate, staticLeg1Schedule, origin)}
                    </span>
                  )}
                </label>

                <label>
                  Leg 2 Departure Time (IST)
                  <input
                    type="time"
                    name="leg2DepartureTime"
                    value={leg2DepartureTime}
                    onChange={(e) => setLeg2DepartureTime(e.target.value)}
                  />
                  {formatInputDepartureWithDate(leg2DepartureTime, travelDate, staticLeg2Schedule, interchange) && (
                    <span className="helper-text tabular-nums">
                      {formatInputDepartureWithDate(leg2DepartureTime, travelDate, staticLeg2Schedule, interchange)}
                    </span>
                  )}
                </label>
              </div>
            </div>
          </section>

          {/* Right Column: Equal-Height Scrollable Boarding-Ticket Fallbacks */}
          <div className="fallback-column">
            <section className="card fallback-card" aria-labelledby="fallbacks-heading">
              <div className="card-header-strip">
                <h2 id="fallbacks-heading">Fallback Services from {interchange || 'Interchange'}</h2>
                <span className="badge state-unavailable tabular-nums">
                  {activeFallbacks.length} options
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
                      Select Origin, Interchange, Destination, and trains in Two-Leg Trip Builder to see fallback options.
                    </p>
                  </div>
                ) : isLeg1AfterLeg2 ? (
                  <div className="empty-state">
                    <p>
                      Leg 1 train starts after Leg 2 journey commits, so this combination is not processed. Choose an earlier Leg 1 train or a later Leg 2 train.
                    </p>
                  </div>
                ) : !activeEval || !hasLiveForTrip ? (
                  <div className="empty-state">
                    <p>
                      {!areAllTrainIdentitiesReady
                        ? 'Enter all train numbers, stations, and departure times in Two-Leg Trip Builder to start fetching live data.'
                        : (
                          <>
                            Waiting for live telemetry before ranking fallback trains from{' '}
                            <strong>{interchange}</strong> to <strong>{destination}</strong>.
                          </>
                        )}
                    </p>
                  </div>
                ) : activeFallbacks.length === 0 ? (
                  <div className="empty-state">
                    <p>
                      No later services from <strong>{trip.interchange}</strong> to{' '}
                      <strong>{trip.destination}</strong> were found in the loaded timetable.
                    </p>
                    <p className="helper-text">
                      Try adjusting your interchange station or travel date.
                    </p>
                  </div>
                ) : (
                  activeFallbacks.map((fb) => (
                    <article key={fb.trainNumber} className="ticket-card">
                      <div className="ticket-head">
                        <div className="ticket-train-title">
                          <span className="mono">{fb.trainNumber}</span>
                          <span>{fb.trainName}</span>
                        </div>
                        <span className={stateBadgeClass(fb.dataState)}>
                          {fb.liveStatusAvailable ? 'Live status' : 'Timetable only'}
                        </span>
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
                            PF {fb.platform ?? 'TBD'}
                          </span>
                          {canSelectFallbackInList(fb.trainNumber) && (
                            <button
                              type="button"
                              className={isConnectionThreatened ? 'btn-primary' : 'btn-secondary'}
                              onClick={() => handleLeg2TrainChange(fb.trainNumber)}
                            >
                              Use as Leg 2
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="ticket-foot">
                        <span className="helper-text">
                          {fb.liveStatusAvailable
                            ? 'Updated from live rail status'
                            : 'Scheduled timetable time; live status not yet fetched'}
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
                                : 'Check live'}
                            </button>
                          )}
                      </div>
                    </article>
                  ))
                )}
              </div>
            </section>
          </div>

          {isAlertPanelOpen && (
            <aside
              id="alert-policy-panel"
              className="alert-drawer"
              aria-labelledby="alerts-heading"
            >
              <section className="card alerts-card">
                <div className="card-header-strip">
                  <h2 id="alerts-heading">Alert Policy</h2>
                  <div className="controls-row">
                    {alertHistory.length > 0 && (
                      <button
                        type="button"
                        className="btn-toolbar"
                        onClick={() => {
                          setAlertHistory([]);
                          setPreviousAlert(null);
                        }}
                      >
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-ghost drawer-close-btn"
                      aria-label="Close alert policy panel"
                      onClick={() => setIsAlertPanelOpen(false)}
                    >
                      ×
                    </button>
                  </div>
                </div>

                <div className="alerts-scroll-area">
                  <div className="policy-rules-summary tabular-nums">
                    <div>
                      <span className="detail-k">Threshold</span>
                      <span className="detail-v">{alertThresholdMinutes}m slack</span>
                    </div>
                    <div>
                      <span className="detail-k">Min Transfer</span>
                      <span className="detail-v">{minTransferMinutes}m</span>
                    </div>
                    <div>
                      <span className="detail-k">Quiet Hours</span>
                      <span className="detail-v">{quietHoursEnabled ? '23:00–06:00' : 'Off'}</span>
                    </div>
                  </div>

                  <div style={{ marginBottom: 'var(--space-3)' }}>
                    <button
                      type="button"
                      className="btn-primary"
                      style={{ width: '100%' }}
                      disabled={isEvaluatingAlert || !trip || !activeEval || !hasLiveForTrip}
                      aria-busy={isEvaluatingAlert}
                      onClick={handleEvaluateAlert}
                    >
                      {isEvaluatingAlert ? 'Checking policy…' : 'Evaluate alert policy'}
                    </button>
                    {(!trip || !hasLiveForTrip) && (
                      <p className="helper-text" style={{ marginTop: 'var(--space-2)' }}>
                        Select a journey route and wait for live telemetry to run an alert policy check.
                      </p>
                    )}
                  </div>

                  <h3 className="section-subtitle">
                    Alert Evaluation History
                  </h3>
                  <div aria-live="polite">
                    {alertHistory.length === 0 ? (
                      <div className="empty-state">
                        <p>
                          No policy evaluations yet. Run a check to verify threshold, cooldown deduplication, and quiet-hours behavior.
                        </p>
                      </div>
                    ) : (
                      alertHistory.map((a) => (
                        <div key={a.id} className="list-item">
                          <div className="list-item-head">
                            <span className={a.shouldNotify ? 'badge badge-warning' : 'badge state-unavailable'}>
                              {a.shouldNotify ? `Sent: ${a.alertType}` : 'Suppressed'}
                            </span>
                            <span className="muted tabular-nums">{formatIstTime(a.timestampIso, false)}</span>
                          </div>
                          <p className="muted" style={{ marginTop: 'var(--space-2)' }}>
                            {a.shouldNotify ? a.body : a.suppressedReason}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </section>
            </aside>
          )}
        </div>

        {/* Hero Boarding-Pass Verdict Ticket (extends full-width below top row) */}
        <section className={`card card-hero ${toneClass}`} aria-labelledby="risk-panel-heading">
          <div className="ticket-top-strip">
            <h2 id="risk-panel-heading">Connection Verdict</h2>
            {trip && activeEval && hasLiveForTrip ? (
              <div className="controls-row">
                {isSlightlyUncertain ? (
                  <span className="badge badge-warning">Train may be late by a little time</span>
                ) : (
                  <span className={`badge badge-${activeEval.riskLevel}`}>
                    {formatRiskLabel(activeEval.riskLevel)} ({activeEval.riskLevel})
                  </span>
                )}
                <span className={stateBadgeClass(activeEval.leg1ObservationState)}>
                  Leg 1: {formatDataStateLabel(activeEval.leg1ObservationState)}
                </span>
                <span className={stateBadgeClass(activeEval.leg2ObservationState)}>
                  Leg 2: {formatDataStateLabel(activeEval.leg2ObservationState)}
                </span>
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
            ) : trip && isLeg1AfterLeg2 ? (
              <span className="badge badge-MISSED_LIKELY">Invalid schedule order</span>
            ) : trip ? (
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
            {!trip ? (
              <div className="empty-state" aria-live="polite">
                <p>
                  {isLoadingCatalog || isLoadingShards
                    ? 'Loading railway timetable catalog and corridor schedules…'
                    : 'No journey route selected yet. Choose Origin, Interchange, Destination, and trains in Two-Leg Trip Builder above.'}
                </p>
              </div>
            ) : isLeg1AfterLeg2 ? (
              <>
                <div className="hero-top-grid">
                  <div className="verdict-color-block is-danger">
                    <span className="verdict-kicker">Conservative Transfer Slack</span>
                    <div className="hero-slack-row" aria-live="polite">
                      <span className="hero-slack-number">Not processed</span>
                      <span className="verdict-sub">
                        Leg 1 train starts after Leg 2 journey commits
                      </span>
                    </div>
                  </div>

                  <div className="hero-timing-pills">
                    <div className="metric-box">
                      <div className="label">Scheduled Leg 1 Arrival</div>
                      <div className="value tabular-nums">
                        {formatIstTime(trip.leg1.scheduledArrivalIso)}
                      </div>
                    </div>
                    <div className="metric-box">
                      <div className="label">Leg 2 Departure</div>
                      <div className="value tabular-nums">
                        {formatIstTime(trip.leg2.scheduledDepartureIso)}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="margin-gauge" aria-live="polite">
                  <div className="margin-gauge-head">
                    <span className="tabular-nums">
                      Station details: <strong>{trip.origin}</strong> →{' '}
                      <strong>{trip.interchange}</strong> → <strong>{trip.destination}</strong>
                    </span>
                    <span className="badge badge-MISSED_LIKELY">
                      Leg 1 train starts after Leg 2 journey commits
                    </span>
                  </div>
                  <div className="route-gauge-footnotes tabular-nums">
                    <span>
                      Leg 1 ({trip.leg1.trainNumber}): Dep{' '}
                      {formatIstTime(trip.leg1.scheduledDepartureIso)} · Arr at {trip.interchange}{' '}
                      {formatIstTime(trip.leg1.scheduledArrivalIso)}
                    </span>
                    <span>
                      Leg 2 ({trip.leg2.trainNumber}): Dep from {trip.interchange}{' '}
                      {formatIstTime(trip.leg2.scheduledDepartureIso)} · Arr{' '}
                      {formatIstTime(trip.leg2.scheduledArrivalIso)}
                    </span>
                  </div>
                </div>
              </>
            ) : !activeEval ? (
              <div className="empty-state" aria-live="polite">
                <p>Loading railway timetable catalog and corridor schedules…</p>
              </div>
            ) : (
              <>
                <div className="hero-top-grid">
                  {hasLiveForTrip ? (
                    <div className={`verdict-color-block ${toneClass}`}>
                      <span className="verdict-kicker">Conservative Transfer Slack</span>
                      <div className="hero-slack-row" aria-live="polite">
                        <span className="hero-slack-number tabular-nums">
                          {formatDurationMinutes(activeEval.conservativeSlackMinutes, { shortUnit: false })}
                        </span>
                        <span className="verdict-sub">
                          {isSlightlyUncertain
                            ? `Train may be late by a little time — optimistic margin up to ${formatDurationMinutes(activeEval.optimisticSlackMinutes)}`
                            : activeEval.conservativeSlackMinutes < 0
                              ? `Short by ${formatDurationMinutes(Math.abs(activeEval.conservativeSlackMinutes))} under worst-case arrival`
                              : `Optimistic margin up to ${formatDurationMinutes(activeEval.optimisticSlackMinutes)}`}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="verdict-color-block is-info">
                      <span className="verdict-kicker">Live Connection Telemetry</span>
                      <div className="hero-slack-row" aria-live="polite">
                        <span className="hero-slack-number tabular-nums">
                          {!areAllTrainIdentitiesReady
                            ? 'Details needed'
                            : isFetchingLive
                              ? 'Fetching…'
                              : 'Pending'}
                        </span>
                        <span className="verdict-sub">
                          {!areAllTrainIdentitiesReady
                            ? `Showing Origin (${trip.origin}) and Destination (${trip.destination}). Enter both train numbers and departure times to start fetching live data.`
                            : `Showing Origin (${trip.origin}) and Destination (${trip.destination}) until live API data is fetched.`}
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="hero-timing-pills">
                    <div className="metric-box">
                      <div className="label">
                        {hasLiveForTrip ? 'Predicted Leg 1 Arrival' : 'Scheduled Leg 1 Arrival'}
                      </div>
                      <div className="value tabular-nums">
                        {hasLiveForTrip
                          ? `${formatIstTime(activeEval.predictedLeg1Arrival.earliestIso)} – ${formatIstTime(activeEval.predictedLeg1Arrival.latestIso)}`
                          : formatIstTime(trip.leg1.scheduledArrivalIso)}
                      </div>
                    </div>
                    <div className="metric-box">
                      <div className="label">Leg 2 Departure</div>
                      <div className="value tabular-nums">
                        {hasLiveForTrip
                          ? formatIstTime(activeEval.leg2EffectiveDepartureIso)
                          : formatIstTime(trip.leg2.scheduledDepartureIso)}
                      </div>
                    </div>
                    <div className="metric-box is-full-span">
                      <div className="label">Average Speed</div>
                      <div className="value tabular-nums">
                        Leg 1 ({trip.leg1.trainNumber}):{' '}
                        {leg1Speed ? `${leg1Speed.speedKmh} km/h (${leg1Speed.sourceLabel})` : 'N/A'} ·
                        Leg 2 ({trip.leg2.trainNumber}):{' '}
                        {leg2Speed ? `${leg2Speed.speedKmh} km/h (${leg2Speed.sourceLabel})` : 'N/A'}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Connected Rail Schematic (shown once live API data is fetched) */}
                {hasLiveForTrip && (
                  <div className="rail-schematic" aria-label="Two-leg rail connection schematic">
                    <div className="rail-node">
                      <div className="rail-node-head">
                        <span className="rail-dot" aria-hidden="true" />
                        <span className="rail-station-code">{trip.origin}</span>
                      </div>
                      <span className="rail-node-meta tabular-nums">
                        Dep {formatIstTime(trip.leg1.scheduledDepartureIso)}
                      </span>
                    </div>

                    <div className="rail-leg">
                      <div className="rail-leg-info tabular-nums">
                        <strong>Train {trip.leg1.trainNumber}</strong>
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
                          <span className="badge state-unavailable">Awaiting live</span>
                        )}
                      </div>
                      <span className="muted tabular-nums">
                        Est. arr {formatIstTime(activeEval.predictedLeg1Arrival.earliestIso)} –{' '}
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
                          ? ` (PF ${trip.leg1.platform ?? 'TBD'} to PF ${trip.leg2.platform ?? 'TBD'})`
                          : ''}
                      </span>
                    </div>

                    <div className="rail-leg is-dashed">
                      <div className="rail-leg-info tabular-nums">
                        <strong>Train {trip.leg2.trainNumber}</strong>
                        {leg2Speed && (
                          <span className="badge state-unavailable">
                            Avg {leg2Speed.speedKmh} km/h
                          </span>
                        )}
                        <span className="badge state-unavailable">
                          Dep {formatIstTime(activeEval.leg2EffectiveDepartureIso)}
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
                        Arr {formatIstTime(trip.leg2.scheduledArrivalIso)}
                      </span>
                    </div>
                  </div>
                )}

                {/* Unified Margin Gauge + Integrated Stoppage & Train Position Bar */}
                <UnifiedRouteGauge
                  trip={trip}
                  evaluation={activeEval}
                  stations={availableStations}
                  leg1Schedule={staticLeg1Schedule}
                  leg2Schedule={staticLeg2Schedule}
                  leg1Observation={liveLeg1Observation}
                  leg2Observation={liveLeg2Observation}
                  leg1Snapshot={liveLeg1Snapshot}
                  leg2Snapshot={liveLeg2Snapshot}
                  nowMs={nowTickMs}
                />

                {/* Compact Monospace Metadata Footer */}
                {hasLiveForTrip && (
                  <div className="telemetry-footer">
                    <div className="telemetry-meta tabular-nums">
                      <span>
                        LEG 1 SRC: <code>{formatProviderLabel(activeEval.leg1Provenance)}</code>
                      </span>
                      <span>
                        LEG 2 SRC: <code>{formatProviderLabel(activeEval.leg2Provenance)}</code> (
                        {formatDataStateLabel(activeEval.leg2ObservationState)})
                      </span>
                      <span>
                        OBS:{' '}
                        {activeEval.leg1Provenance.observationTime
                          ? formatIstTime(activeEval.leg1Provenance.observationTime, false)
                          : 'N/A'}
                      </span>
                      <span>FETCH: {formatIstTime(activeEval.leg1Provenance.retrievalTime, false)}</span>
                      <span>CONF: {Math.round(activeEval.leg1Provenance.confidenceScore * 100)}%</span>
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
