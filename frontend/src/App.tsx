import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ADVISORY_DISCLAIMER,
  buildIstIsoTimestamp,
  diffMinutes,
  evaluateConnection,
  formatDurationMinutes,
  type AlertDecision,
  type CellEstimate,
  type DataState,
  type OfflineJourneyPack,
  type RiskLevel,
  type TrainObservation,
  type Trip,
} from '../../backend/domain/index.ts';
import { type ThirdPartyAuthMode } from '../../backend/ingestion/adapters/payload-normalizer.ts';
import { findFallbackServices } from '../../backend/connection-engine/fallback-search.ts';
import { evaluateAlertPolicy, type PreviousAlertRecord } from '../../backend/notifications/policy.ts';
import {
  DEMO_SCENARIOS,
  DEMO_SCHEDULES,
  DEMO_STATIONS,
  DEMO_TIMETABLE_VERSION,
  findStation,
} from './data/demo-catalog';
import {
  fetchCorridorSchedules,
  fetchScheduleShard,
  loadDataMeetCatalog,
  type StaticCatalogSummary,
} from './data/static-catalog-client';
import {
  clearPendingMutation,
  enqueueOfflineMutation,
  listPendingMutations,
  loadJourneyPackOffline,
  saveJourneyPackOffline,
} from './offline/journey-pack-store';
import {
  clearLiveApiCache,
  clearThirdPartyConfig,
  fetchLiveTrainObservation,
  hasLiveFeedSource,
  isRemoteApiConfigured,
  loadThirdPartyConfig,
  RateLimitError,
  reconcilePendingMutation,
  saveThirdPartyConfig,
  syncTripToBackend,
  type ThirdPartyFeedConfig,
} from './api/client';
import { StationCombobox } from './components/StationCombobox';
import { CelebrationBurst, type CelebrationBurstHandle } from './components/CelebrationBurst';

function formatIstTime(iso: string): string {
  const date = new Date(Date.parse(iso) + 330 * 60_000);
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm} IST`;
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

function riskToneClass(level: RiskLevel): string {
  if (level === 'SAFE') return 'is-safe';
  if (level === 'MISSED_LIKELY') return 'is-danger';
  if (level === 'TIMETABLE_ONLY') return 'is-info';
  return 'is-warn';
}

function formatDataStateLabel(state: DataState): string {
  if (state === 'live/verified') return 'Live verified';
  if (state === 'delayed/stale') return 'Delayed / stale';
  if (state === 'predicted') return 'Estimated';
  return 'Unavailable';
}

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  if (raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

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

function toGaugePct(minutes: number, minScale = -30, maxScale = 60): number {
  const clamped = Math.max(minScale, Math.min(maxScale, minutes));
  return ((clamped - minScale) / (maxScale - minScale)) * 100;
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
  const [origin, setOrigin] = useState('NDLS');
  const [interchange, setInterchange] = useState('CNB');
  const [destination, setDestination] = useState('LKO');
  const [leg1TrainNo, setLeg1TrainNo] = useState('12004');
  const [leg2TrainNo, setLeg2TrainNo] = useState('12420');
  const [minTransferMinutes, setMinTransferMinutes] = useState(20);
  const [alertThresholdMinutes, setAlertThresholdMinutes] = useState(15);
  const [quietHoursEnabled, setQuietHoursEnabled] = useState(false);

  // Simulation & connectivity controls
  const [simulatedDelayMinutes, setSimulatedDelayMinutes] = useState(12);
  const [observationAgeMinutes, setObservationAgeMinutes] = useState(3);
  const [feedAvailable, setFeedAvailable] = useState(true);
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [deviceSyncVersion, setDeviceSyncVersion] = useState(1);

  // 3rd-party / backend live feed configuration & telemetry state
  const [thirdPartyConfig, setThirdPartyConfig] = useState<ThirdPartyFeedConfig>(() =>
    loadThirdPartyConfig()
  );
  const [draftFeedConfig, setDraftFeedConfig] = useState<ThirdPartyFeedConfig>(() =>
    loadThirdPartyConfig()
  );
  const [feedMode, setFeedMode] = useState<'demo' | 'live'>(() =>
    hasLiveFeedSource(loadThirdPartyConfig()) ? 'live' : 'demo'
  );
  const [liveObservationsByKey, setLiveObservationsByKey] = useState<Record<string, TrainObservation>>({});
  const [liveClockIso, setLiveClockIso] = useState<string>(() => new Date().toISOString());
  const [isFetchingLive, setIsFetchingLive] = useState(false);
  const [checkingFallbackTrain, setCheckingFallbackTrain] = useState<string | null>(null);
  const [liveFeedError, setLiveFeedError] = useState<string | null>(null);
  const [liveRefreshTick, setLiveRefreshTick] = useState(0);

  // Experimental consented Journey Mode (off by default)
  const [journeyModeConsent, setJourneyModeConsent] = useState(false);
  const [cachedPack, setCachedPack] = useState<OfflineJourneyPack | null>(null);
  const [alertHistory, setAlertHistory] = useState<AlertLogEntry[]>([]);
  const [previousAlert, setPreviousAlert] = useState<PreviousAlertRecord | null>(null);

  // Full DataMeet CC0 static dataset (enabled by default)
  const [fullCatalog, setFullCatalog] = useState<StaticCatalogSummary | null>(null);
  const [staticLeg1Schedule, setStaticLeg1Schedule] = useState<typeof DEMO_SCHEDULES[number] | null>(null);
  const [staticLeg2Schedule, setStaticLeg2Schedule] = useState<typeof DEMO_SCHEDULES[number] | null>(null);
  const [staticFallbackSchedules, setStaticFallbackSchedules] = useState<typeof DEMO_SCHEDULES>([]);
  const [staticLoadStatus, setStaticLoadStatus] = useState('Loading DataMeet static catalog...');

  // Landing UI state management (loading, inline error/retry, pending guards, simulator drawer)
  const [isLoadingCatalog, setIsLoadingCatalog] = useState(false);
  const [isLoadingShards, setIsLoadingShards] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [isEvaluatingAlert, setIsEvaluatingAlert] = useState(false);
  const [isSimulatorOpen, setIsSimulatorOpen] = useState(false);
  const [activeScenarioKey, setActiveScenarioKey] = useState<string | null>(null);
  const [activeScenarioLabel, setActiveScenarioLabel] = useState<string>('');
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);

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
    if (isLoadingCatalog) return;
    setIsLoadingCatalog(true);
    setCatalogError(null);
    setStaticLoadStatus('Loading DataMeet static timetable catalog...');
    try {
      const loaded = await loadDataMeetCatalog();
      setFullCatalog(loaded);
      setStaticLoadStatus(
        `Loaded ${loaded.stations.length.toLocaleString()} stations and ${loaded.trains.length.toLocaleString()} trains (DataMeet CC0)`
      );
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unable to load the static timetable catalog.';
      setCatalogError(message);
      setStaticLoadStatus('Static catalog unavailable');
    } finally {
      setIsLoadingCatalog(false);
    }
  };

  // Automatically load the full DataMeet CC0 static catalog on startup
  useEffect(() => {
    void loadStaticCatalogWithFeedback();
  }, []);

  useEffect(() => {
    if (!fullCatalog) return;
    let cancelled = false;
    setIsLoadingShards(true);
    setCatalogError(null);
    Promise.all([
      fetchScheduleShard(leg1TrainNo),
      fetchScheduleShard(leg2TrainNo),
      fetchCorridorSchedules(fullCatalog, interchange, destination),
    ])
      .then(([s1, s2, fallbacks]) => {
        if (cancelled) return;
        setStaticLeg1Schedule(s1);
        setStaticLeg2Schedule(s2);
        setStaticFallbackSchedules(fallbacks);
      })
      .catch((error) => {
        if (cancelled) return;
        setCatalogError(
          error instanceof Error ? error.message : 'Failed to load train schedule shards.'
        );
      })
      .finally(() => {
        if (!cancelled) setIsLoadingShards(false);
      });
    return () => {
      cancelled = true;
    };
  }, [fullCatalog, leg1TrainNo, leg2TrainNo, interchange, destination]);

  const availableStations = useMemo(
    () => (fullCatalog ? fullCatalog.stations : DEMO_STATIONS),
    [fullCatalog]
  );

  const interchangeMeta = useMemo(() => {
    if (fullCatalog) {
      const found = fullCatalog.stations.find((s) => s.code === interchange);
      if (found) return found;
    }
    return findStation(interchange);
  }, [fullCatalog, interchange]);

  const leg1TrainOptions = useMemo(() => {
    if (!fullCatalog) return DEMO_SCHEDULES;
    const fromSet = new Set(fullCatalog.stationTrains[origin] ?? []);
    const matching = (fullCatalog.stationTrains[interchange] ?? []).filter((t) => fromSet.has(t));
    return matching.length > 0
      ? fullCatalog.trains.filter((t) => matching.includes(t.trainNumber))
      : fullCatalog.trains.slice(0, 100);
  }, [fullCatalog, origin, interchange]);

  const leg2TrainOptions = useMemo(() => {
    if (!fullCatalog) return DEMO_SCHEDULES;
    const fromSet = new Set(fullCatalog.stationTrains[interchange] ?? []);
    const matching = (fullCatalog.stationTrains[destination] ?? []).filter((t) => fromSet.has(t));
    return matching.length > 0
      ? fullCatalog.trains.filter((t) => matching.includes(t.trainNumber))
      : fullCatalog.trains.slice(0, 100);
  }, [fullCatalog, interchange, destination]);

  useEffect(() => {
    if (!fullCatalog) return;
    if (leg1TrainOptions.length > 0 && !leg1TrainOptions.some((t) => t.trainNumber === leg1TrainNo)) {
      setLeg1TrainNo(leg1TrainOptions[0].trainNumber);
    }
  }, [fullCatalog, leg1TrainOptions, leg1TrainNo]);

  useEffect(() => {
    if (!fullCatalog) return;
    if (leg2TrainOptions.length > 0 && !leg2TrainOptions.some((t) => t.trainNumber === leg2TrainNo)) {
      setLeg2TrainNo(leg2TrainOptions[0].trainNumber);
    }
  }, [fullCatalog, leg2TrainOptions, leg2TrainNo]);

  // Build canonical Trip object from selections
  const trip: Trip = useMemo(() => {
    const leg1Train =
      staticLeg1Schedule ||
      DEMO_SCHEDULES.find((t) => t.trainNumber === leg1TrainNo) ||
      DEMO_SCHEDULES[0];
    const leg2Train =
      staticLeg2Schedule ||
      DEMO_SCHEDULES.find((t) => t.trainNumber === leg2TrainNo) ||
      DEMO_SCHEDULES[4];

    const l1Board = leg1Train.stops.find((s) => s.stationCode === origin) ?? leg1Train.stops[0];
    const l1Alight =
      leg1Train.stops.find((s) => s.stationCode === interchange) ??
      leg1Train.stops[leg1Train.stops.length - 1];

    const l2Board =
      leg2Train.stops.find((s) => s.stationCode === interchange) ?? leg2Train.stops[0];
    const l2Alight =
      leg2Train.stops.find((s) => s.stationCode === destination) ??
      leg2Train.stops[leg2Train.stops.length - 1];

    return {
      tripId: `trip-${origin}-${interchange}-${destination}-${travelDate}`,
      origin,
      interchange,
      destination,
      travelDate,
      leg1: {
        trainNumber: leg1Train.trainNumber,
        trainName: leg1Train.trainName,
        boardingStation: l1Board.stationCode,
        alightingStation: l1Alight.stationCode,
        scheduledDepartureIso: buildIstIsoTimestamp(
          travelDate,
          l1Board.scheduledDeparture ?? '06:00',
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
        trainNumber: leg2Train.trainNumber,
        trainName: leg2Train.trainName,
        boardingStation: l2Board.stationCode,
        alightingStation: l2Alight.stationCode,
        scheduledDepartureIso: buildIstIsoTimestamp(
          travelDate,
          l2Board.scheduledDeparture ?? '12:10',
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
      deviceSyncVersion,
    };
  }, [
    origin,
    interchange,
    destination,
    travelDate,
    leg1TrainNo,
    leg2TrainNo,
    minTransferMinutes,
    alertThresholdMinutes,
    quietHoursEnabled,
    interchangeMeta,
    deviceSyncVersion,
    staticLeg1Schedule,
    staticLeg2Schedule,
  ]);

  const nowIso = useMemo(
    () => (feedMode === 'live' ? liveClockIso : buildIstIsoTimestamp(travelDate, '10:30')),
    [feedMode, liveClockIso, travelDate]
  );

  // Keep live freshness clock ticking so observations naturally transition live -> stale -> unavailable
  useEffect(() => {
    if (feedMode !== 'live') return;
    const timer = window.setInterval(() => {
      setLiveClockIso(new Date().toISOString());
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [feedMode]);

  // Fetch live Leg 1 + Leg 2 train observations sequentially with burst protection & 429 backoff
  useEffect(() => {
    if (feedMode !== 'live' || isOffline || !hasLiveFeedSource(thirdPartyConfig)) {
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    let pollTimer: number | undefined;
    let initialTimer: number | undefined;

    const pauseMs = (ms: number) =>
      new Promise<void>((resolve) => {
        const t = window.setTimeout(resolve, ms);
        controller.signal.addEventListener('abort', () => {
          window.clearTimeout(t);
          resolve();
        }, { once: true });
      });

    const runFetch = async () => {
      if (cancelled) return;
      setIsFetchingLive(true);
      setLiveFeedError(null);

      const updates: Record<string, TrainObservation> = {};
      const errors: string[] = [];
      let hitRateLimit = false;

      try {
        try {
          const leg1Val = await fetchLiveTrainObservation(
            { trainNumber: leg1TrainNo, travelDate },
            thirdPartyConfig,
            { signal: controller.signal }
          );
          if (!cancelled && leg1Val) {
            updates[`${leg1TrainNo}#${travelDate}`] = leg1Val;
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return;
          if (err instanceof RateLimitError) hitRateLimit = true;
          errors.push(err instanceof Error ? err.message : 'Leg 1 live fetch failed');
        }

        if (cancelled) return;

        // Space Leg 2 request by 1.2s and skip it if Leg 1 already hit HTTP 429
        if (!hitRateLimit && leg2TrainNo !== leg1TrainNo) {
          await pauseMs(1200);
          if (cancelled || controller.signal.aborted) return;

          try {
            const leg2Val = await fetchLiveTrainObservation(
              { trainNumber: leg2TrainNo, travelDate },
              thirdPartyConfig,
              { signal: controller.signal }
            );
            if (!cancelled && leg2Val) {
              updates[`${leg2TrainNo}#${travelDate}`] = leg2Val;
            }
          } catch (err) {
            if (err instanceof DOMException && err.name === 'AbortError') return;
            if (err instanceof RateLimitError) hitRateLimit = true;
            errors.push(err instanceof Error ? err.message : 'Leg 2 live fetch failed');
          }
        }

        if (cancelled) return;

        setLiveClockIso(new Date().toISOString());
        if (Object.keys(updates).length > 0) {
          setLiveObservationsByKey((prev) => ({ ...prev, ...updates }));
        }
        if (errors.length > 0) {
          setLiveFeedError(errors.join(' · '));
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

    // Debounce initial mount/route changes so React StrictMode and catalog shards don't burst API
    initialTimer = window.setTimeout(() => {
      void runFetch();
    }, 450);

    const pollMs = Math.max(30, thirdPartyConfig.pollIntervalSeconds) * 1000;
    pollTimer = window.setInterval(() => {
      void runFetch();
    }, pollMs);

    return () => {
      cancelled = true;
      if (initialTimer !== undefined) window.clearTimeout(initialTimer);
      if (pollTimer !== undefined) window.clearInterval(pollTimer);
      controller.abort();
    };
  }, [
    feedMode,
    isOffline,
    thirdPartyConfig,
    leg1TrainNo,
    leg2TrainNo,
    travelDate,
    liveRefreshTick,
  ]);

  // Sync updated trip preferences to AWS backend when configured
  useEffect(() => {
    if (feedMode !== 'live' || isOffline || !isRemoteApiConfigured()) return;
    void syncTripToBackend(trip).catch(() => undefined);
  }, [feedMode, isOffline, trip]);

  const demoLeg1Observation: TrainObservation | null = useMemo(() => {
    if (!feedAvailable) return null;
    const obsTimeMs = Date.parse(nowIso) - observationAgeMinutes * 60_000;
    return {
      trainNumber: trip.leg1.trainNumber,
      travelDate,
      currentStationCode: 'CNB-APPR',
      delayMinutes: simulatedDelayMinutes,
      provenance: {
        provider: 'demo_ntes_fixture',
        providerClass: 'demo',
        observationTime: new Date(obsTimeMs).toISOString(),
        retrievalTime: nowIso,
        dataState: 'live/verified',
        confidenceScore: 0.88,
        note: 'Seeded demo fixture (replace with authorized NTES adapter in production).',
      },
    };
  }, [feedAvailable, nowIso, observationAgeMinutes, simulatedDelayMinutes, trip.leg1.trainNumber, travelDate]);

  const liveLeg1Observation = liveObservationsByKey[`${trip.leg1.trainNumber}#${travelDate}`] ?? null;
  const liveLeg2Observation = liveObservationsByKey[`${trip.leg2.trainNumber}#${travelDate}`] ?? null;

  const leg1Observation = feedMode === 'live' ? liveLeg1Observation : demoLeg1Observation;
  const leg2Observation = feedMode === 'live' ? liveLeg2Observation : null;

  const evaluation = useMemo(
    () => evaluateConnection(trip, leg1Observation, leg2Observation, { nowIso }),
    [trip, leg1Observation, leg2Observation, nowIso]
  );

  const liveObservationsForFallbacks = useMemo(() => {
    const map = new Map<string, TrainObservation>();
    if (feedMode !== 'live') return map;
    for (const [key, obs] of Object.entries(liveObservationsByKey)) {
      if (key.endsWith(`#${trip.travelDate}`)) {
        map.set(obs.trainNumber, obs);
      }
    }
    return map;
  }, [feedMode, liveObservationsByKey, trip.travelDate]);

  const fallbackOptions = useMemo(
    () =>
      findFallbackServices({
        interchangeStation: trip.interchange,
        destinationStation: trip.destination,
        travelDate: trip.travelDate,
        earliestDepartureIso: evaluation.predictedLeg1Arrival.latestIso,
        excludeTrainNumber: trip.leg2.trainNumber,
        schedules:
          staticFallbackSchedules.length > 0
            ? staticFallbackSchedules
            : DEMO_SCHEDULES,
        liveObservationsByTrain: liveObservationsForFallbacks,
      }),
    [
      trip,
      evaluation.predictedLeg1Arrival.latestIso,
      staticFallbackSchedules,
      liveObservationsForFallbacks,
    ]
  );

  const experimentalCellEstimate: CellEstimate | null = useMemo(() => {
    if (!journeyModeConsent) return null;
    return {
      estimatedStationCode: 'CNB-OUTER',
      estimatedAt: nowIso,
      confidenceLabel: 'experimental_low',
      towerCount: 2,
      disclaimer:
        'Experimental cell-context estimate (requires validated tower dataset). Never shown as official railway status.',
    };
  }, [journeyModeConsent, nowIso]);

  // Listen to browser online/offline transitions and reconcile queued edits
  useEffect(() => {
    const onOnline = async () => {
      setIsOffline(false);
      const pending = await listPendingMutations();
      for (const item of pending) {
        const ok = await reconcilePendingMutation(item);
        if (ok) await clearPendingMutation(item.id);
      }
      setPendingSyncCount((await listPendingMutations()).length);
    };
    const onOffline = () => setIsOffline(true);

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Persist Offline Trip Pack whenever online evaluation updates
  useEffect(() => {
    if (isOffline) {
      loadJourneyPackOffline(trip.tripId).then((pack) => {
        if (pack) setCachedPack(pack);
      });
      return;
    }

    const pack: OfflineJourneyPack = {
      packVersion: '1.0.0',
      generatedAt: new Date().toISOString(),
      trip,
      interchangeStation: interchangeMeta,
      latestEvaluation: evaluation,
      fallbackOptions,
      timetableVersion: DEMO_TIMETABLE_VERSION,
    };
    setCachedPack(pack);
    void saveJourneyPackOffline(pack);
  }, [isOffline, trip, interchangeMeta, evaluation, fallbackOptions]);

  const handleEvaluateAlert = () => {
    if (isEvaluatingAlert) return;
    setIsEvaluatingAlert(true);
    try {
      const decision = evaluateAlertPolicy(
        trip,
        evaluation,
        fallbackOptions,
        previousAlert,
        { nowIso }
      );
      const entryId = `${nowIso}-${Date.now()}-${alertHistory.length}`;
      setAlertHistory((prev) => [{ ...decision, id: entryId, timestampIso: nowIso }, ...prev.slice(0, 7)]);
      if (decision.shouldNotify) {
        setPreviousAlert({
          lastSentAtIso: nowIso,
          lastRiskLevel: evaluation.riskLevel,
          lastConservativeSlackMinutes: evaluation.conservativeSlackMinutes,
        });
      }
    } finally {
      setIsEvaluatingAlert(false);
    }
  };

  const handleTransferMinutesChange = async (nextMinutes: number) => {
    setMinTransferMinutes(nextMinutes);
    const nextVer = deviceSyncVersion + 1;
    setDeviceSyncVersion(nextVer);
    if (isOffline) {
      await enqueueOfflineMutation({
        id: `mut-${Date.now()}`,
        tripId: trip.tripId,
        minTransferMinutes: nextMinutes,
        alertThresholdMinutes,
        deviceSyncVersion: nextVer,
        queuedAtIso: new Date().toISOString(),
      });
      setPendingSyncCount((await listPendingMutations()).length);
    }
  };

  const applyScenarioStep = (scenarioId: string, stepIndex: number) => {
    const scenario = DEMO_SCENARIOS.find((s) => s.id === scenarioId);
    if (!scenario) return;
    const step = scenario.timeline[stepIndex];
    if (!step) return;
    setFeedMode('demo');
    setLiveFeedError(null);
    setOrigin(scenario.sampleTrip.origin);
    setInterchange(scenario.sampleTrip.interchange);
    setDestination(scenario.sampleTrip.destination);
    setLeg1TrainNo(scenario.sampleTrip.leg1TrainNumber);
    setLeg2TrainNo(scenario.sampleTrip.leg2TrainNumber);
    setMinTransferMinutes(scenario.sampleTrip.minTransferMinutes);
    setAlertThresholdMinutes(scenario.sampleTrip.alertThresholdMinutes);
    setSimulatedDelayMinutes(step.leg1DelayMinutes);
    setObservationAgeMinutes(step.offsetMinutesFromObservation);
    setFeedAvailable(step.feedAvailable);
    setActiveScenarioKey(`${scenarioId}:${step.step}`);
    setActiveScenarioLabel(`${scenario.name} — Step ${step.step}: ${step.label}`);
  };

  const handleSaveThirdPartyConfig = () => {
    const nextConfig: ThirdPartyFeedConfig = {
      ...draftFeedConfig,
      enabled: draftFeedConfig.endpointUrl.trim().length > 0,
      endpointUrl: draftFeedConfig.endpointUrl.trim(),
      apiKey: draftFeedConfig.apiKey.trim(),
      providerName: draftFeedConfig.providerName.trim() || 'third_party_live_api',
      rapidApiHost: draftFeedConfig.rapidApiHost.trim(),
      trainParam: draftFeedConfig.trainParam.trim() || 'trainNumber',
      dateParam: draftFeedConfig.dateParam.trim() || 'travelDate',
      pollIntervalSeconds: Math.max(15, draftFeedConfig.pollIntervalSeconds || 60),
    };
    clearLiveApiCache();
    saveThirdPartyConfig(nextConfig);
    setThirdPartyConfig(nextConfig);
    setDraftFeedConfig(nextConfig);
    if (hasLiveFeedSource(nextConfig)) {
      setFeedMode('live');
      setActiveScenarioKey(null);
      setActiveScenarioLabel('');
      setLiveRefreshTick((t) => t + 1);
    }
  };

  const handleManualLiveRefresh = () => {
    clearLiveApiCache();
    setLiveRefreshTick((t) => t + 1);
  };

  const handleCheckFallbackLive = async (trainNumber: string) => {
    if (checkingFallbackTrain || isOffline || !hasLiveFeedSource(thirdPartyConfig)) return;
    setCheckingFallbackTrain(trainNumber);
    setLiveFeedError(null);
    try {
      const obs = await fetchLiveTrainObservation(
        { trainNumber, travelDate },
        thirdPartyConfig,
        { forceRefresh: true }
      );
      if (obs) {
        setLiveObservationsByKey((prev) => ({
          ...prev,
          [`${trainNumber}#${travelDate}`]: obs,
        }));
        setLiveClockIso(new Date().toISOString());
      }
    } catch (err) {
      setLiveFeedError(
        err instanceof Error ? err.message : `Failed to fetch live status for ${trainNumber}`
      );
    } finally {
      setCheckingFallbackTrain(null);
    }
  };

  const handleClearThirdPartyConfig = () => {
    clearLiveApiCache();
    const reset = clearThirdPartyConfig();
    setThirdPartyConfig(reset);
    setDraftFeedConfig(reset);
    setLiveFeedError(null);
    if (!hasLiveFeedSource(reset)) {
      setFeedMode('demo');
    } else {
      setLiveRefreshTick((t) => t + 1);
    }
  };

  const activeEval = isOffline && cachedPack ? cachedPack.latestEvaluation : evaluation;
  const activeFallbacks = isOffline && cachedPack ? cachedPack.fallbackOptions : fallbackOptions;

  const celebrationRef = useRef<CelebrationBurstHandle | null>(null);
  const previousRiskLevelRef = useRef<RiskLevel>(activeEval.riskLevel);

  useEffect(() => {
    const prevRisk = previousRiskLevelRef.current;
    const nextRisk = activeEval.riskLevel;
    previousRiskLevelRef.current = nextRisk;

    if (prevRisk !== 'SAFE' && nextRisk === 'SAFE') {
      celebrationRef.current?.fire();
    }
  }, [activeEval.riskLevel]);
  const leg1ObservedDelay =
    activeEval.leg1ObservationState === 'unavailable'
      ? null
      : diffMinutes(activeEval.predictedLeg1Arrival.expectedIso, trip.leg1.scheduledArrivalIso);
  const leg2ObservedDelay =
    activeEval.leg2ObservationState === 'live/verified'
      ? diffMinutes(activeEval.leg2EffectiveDepartureIso, trip.leg2.scheduledDepartureIso)
      : null;
  const toneClass = riskToneClass(activeEval.riskLevel);
  const isConnectionThreatened =
    activeEval.riskLevel === 'AT_RISK' || activeEval.riskLevel === 'MISSED_LIKELY';

  const hasRouteConflict =
    origin === interchange || interchange === destination || leg1TrainNo === leg2TrainNo;

  // Segmented gauge geometry over [-30m .. +60m]
  const minScale = -30;
  const maxScale = 60;
  const zeroPct = toGaugePct(0, minScale, maxScale);
  const thresholdPct = toGaugePct(trip.alertThresholdMinutes, minScale, maxScale);
  const conservativePct = toGaugePct(activeEval.conservativeSlackMinutes, minScale, maxScale);
  const optimisticPct = toGaugePct(activeEval.optimisticSlackMinutes, minScale, maxScale);
  const bandLeft = Math.min(conservativePct, optimisticPct);
  const bandWidth = Math.max(2, Math.abs(optimisticPct - conservativePct));

  const canSelectFallbackInList = (trainNumber: string) =>
    leg2TrainOptions.some((t) => t.trainNumber === trainNumber);

  return (
    <div className="app-shell">
      <CelebrationBurst ref={celebrationRef} />
      <header className="topbar">
        <div className="brand">
          <div className="brand-row">
            <h1>TransferIQ</h1>
            <span className="fog-stamp">FOG MODE</span>
            <span className={isOffline ? 'badge badge-warning' : 'badge state-live'}>
              {isOffline
                ? 'Offline pack'
                : feedMode === 'live' && hasLiveFeedSource(thirdPartyConfig)
                  ? isFetchingLive
                    ? 'Syncing live API...'
                    : 'Live API connected'
                  : 'Telemetry ready'}
            </span>
          </div>
          <p>
            Rail interchange risk board and offline journey packs (
            {feedMode === 'live' && hasLiveFeedSource(thirdPartyConfig)
              ? thirdPartyConfig.endpointUrl.trim()
                ? thirdPartyConfig.providerName
                : 'backend live API'
              : fullCatalog
                ? 'DataMeet static catalog'
                : 'loading static catalog'}
            )
          </p>
        </div>
        <div className="controls-row">
          {feedMode === 'live' && hasLiveFeedSource(thirdPartyConfig) && !isOffline && (
            <button
              type="button"
              className="btn-toolbar"
              disabled={isFetchingLive}
              aria-busy={isFetchingLive}
              onClick={handleManualLiveRefresh}
            >
              {isFetchingLive ? 'Refreshing...' : 'Refresh live'}
            </button>
          )}
          <button
            type="button"
            className="btn-toolbar"
            aria-pressed={theme === 'light'}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          >
            {theme === 'dark' ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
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
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
              </svg>
            )}
            <span>{theme === 'dark' ? 'Light theme' : 'Dark theme'}</span>
          </button>
          <button
            type="button"
            className="btn-toolbar"
            aria-pressed={isOffline}
            onClick={() => setIsOffline((v) => !v)}
          >
            {isOffline ? 'Switch to online' : 'Simulate offline'}
          </button>
          <button
            type="button"
            className="btn-toolbar"
            aria-expanded={isSimulatorOpen}
            aria-controls="demo-simulator-panel"
            onClick={() => setIsSimulatorOpen((v) => !v)}
          >
            {isSimulatorOpen ? 'Hide simulator' : 'Demo simulator'}
          </button>
          <button
            type="button"
            className="btn-toolbar"
            disabled={isEvaluatingAlert}
            aria-busy={isEvaluatingAlert}
            onClick={handleEvaluateAlert}
          >
            {isEvaluatingAlert ? 'Checking policy...' : 'Check alert policy'}
          </button>
        </div>
      </header>

      <main className="main-stack">
        {isOffline && (
          <div className="banner offline" role="status" aria-live="polite">
            <div>
              <strong>Offline mode active.</strong> Showing cached trip pack (saved{' '}
              <span className="tabular-nums">
                {cachedPack ? new Date(cachedPack.generatedAt).toLocaleTimeString() : 'locally'}
              </span>
              , timetable {DEMO_TIMETABLE_VERSION}). Pending edits queued:{' '}
              <strong className="tabular-nums">{pendingSyncCount}</strong>.
            </div>
          </div>
        )}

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
              {isLoadingCatalog ? 'Retrying...' : 'Retry load'}
            </button>
          </div>
        )}

        {liveFeedError && feedMode === 'live' && !isOffline && (
          <div className="banner banner-error" role="alert">
            <span>
              Live API warning ({liveFeedError}). Board fell back safely to Timetable-Only evaluation where status is unavailable.
            </span>
            <button
              type="button"
              className="btn-secondary"
              disabled={isFetchingLive}
              aria-busy={isFetchingLive}
              onClick={handleManualLiveRefresh}
            >
              {isFetchingLive ? 'Retrying...' : 'Retry live feed'}
            </button>
          </div>
        )}

        {isSimulatorOpen && (
          <section
            id="demo-simulator-panel"
            className="card simulator-panel"
            aria-labelledby="simulator-heading"
          >
            <div className="card-header-strip">
              <h2 id="simulator-heading">Live Feed, Simulator &amp; Static Catalog</h2>
              <span className="badge state-unavailable">
                {feedMode === 'live' && hasLiveFeedSource(thirdPartyConfig)
                  ? `Live: ${thirdPartyConfig.endpointUrl.trim() ? thirdPartyConfig.providerName : 'Backend API'}`
                  : staticLoadStatus || 'DataMeet CC0 catalog'}
              </span>
            </div>

            <div className="controls-row" style={{ marginBottom: 'var(--space-3)' }}>
              <button
                type="button"
                aria-pressed={feedMode === 'demo'}
                onClick={() => {
                  setFeedMode('demo');
                  setLiveFeedError(null);
                }}
              >
                Demo simulator mode
              </button>
              <button
                type="button"
                aria-pressed={feedMode === 'live'}
                disabled={!hasLiveFeedSource(thirdPartyConfig)}
                onClick={() => {
                  setFeedMode('live');
                  setActiveScenarioKey(null);
                  setActiveScenarioLabel('');
                  setLiveRefreshTick((t) => t + 1);
                }}
              >
                3rd-party live API mode
              </button>
            </div>

            <div className="field-group">
              <div className="group-legend">3rd-Party Live Train Status API</div>
              <div className="field-grid">
                <label>
                  API Endpoint URL (supports &#123;trainNumber&#125; / &#123;travelDate&#125;)
                  <input
                    type="url"
                    value={draftFeedConfig.endpointUrl}
                    onChange={(e) =>
                      setDraftFeedConfig((prev) => ({ ...prev, endpointUrl: e.target.value }))
                    }
                    placeholder="https://api.example.com/v1/trains/status"
                  />
                </label>

                <label>
                  API Key (stored locally in browser; use backend env in production)
                  <input
                    type="password"
                    value={draftFeedConfig.apiKey}
                    onChange={(e) =>
                      setDraftFeedConfig((prev) => ({ ...prev, apiKey: e.target.value }))
                    }
                    placeholder="Optional if auth mode is None"
                  />
                </label>

                <label>
                  Auth Header Mode
                  <select
                    value={draftFeedConfig.authMode}
                    onChange={(e) =>
                      setDraftFeedConfig((prev) => ({
                        ...prev,
                        authMode: e.target.value as ThirdPartyAuthMode,
                      }))
                    }
                  >
                    <option value="bearer">Authorization: Bearer &lt;key&gt;</option>
                    <option value="x-rapidapi-key">x-rapidapi-key</option>
                    <option value="x-api-key">x-api-key</option>
                    <option value="query">Query parameter (?apikey=...)</option>
                    <option value="none">None / Public or proxy URL</option>
                  </select>
                </label>

                <label>
                  Provider Label
                  <input
                    type="text"
                    value={draftFeedConfig.providerName}
                    onChange={(e) =>
                      setDraftFeedConfig((prev) => ({ ...prev, providerName: e.target.value }))
                    }
                    placeholder="e.g. rapidapi_irctc"
                  />
                </label>

                {draftFeedConfig.authMode === 'x-rapidapi-key' && (
                  <label>
                    RapidAPI Host Header
                    <input
                      type="text"
                      value={draftFeedConfig.rapidApiHost}
                      onChange={(e) =>
                        setDraftFeedConfig((prev) => ({ ...prev, rapidApiHost: e.target.value }))
                      }
                      placeholder="irctc1.p.rapidapi.com"
                    />
                  </label>
                )}

                <label>
                  Auto-Poll Interval (sec)
                  <input
                    type="number"
                    min={15}
                    max={600}
                    value={draftFeedConfig.pollIntervalSeconds}
                    onChange={(e) =>
                      setDraftFeedConfig((prev) => ({
                        ...prev,
                        pollIntervalSeconds: clampInt(e.target.value, 15, 600, 60),
                      }))
                    }
                  />
                </label>
              </div>
              <div className="controls-row" style={{ marginTop: 'var(--space-3)' }}>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={!draftFeedConfig.endpointUrl.trim()}
                  onClick={handleSaveThirdPartyConfig}
                >
                  Apply &amp; Fetch Live
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={handleClearThirdPartyConfig}
                >
                  Reset API Config
                </button>
              </div>
              {isRemoteApiConfigured() && (
                <p className="helper-text" style={{ marginTop: 'var(--space-2)' }}>
                  Backend HTTP API detected via VITE_API_BASE_URL — Live API mode automatically queries /trains/status when no custom direct URL is entered.
                </p>
              )}
            </div>

            <div className="field-group">
              <div className="group-legend">Replay Scenarios</div>
              <div className="controls-row">
                {DEMO_SCENARIOS[0].timeline.map((s, idx) => {
                  const key = `${DEMO_SCENARIOS[0].id}:${s.step}`;
                  return (
                    <button
                      type="button"
                      key={key}
                      aria-pressed={activeScenarioKey === key}
                      onClick={() => applyScenarioStep(DEMO_SCENARIOS[0].id, idx)}
                    >
                      Fog step {s.step} (+{s.leg1DelayMinutes}m)
                    </button>
                  );
                })}
                {DEMO_SCENARIOS[1].timeline.map((s, idx) => {
                  const key = `${DEMO_SCENARIOS[1].id}:${s.step}`;
                  return (
                    <button
                      type="button"
                      key={key}
                      aria-pressed={activeScenarioKey === key}
                      onClick={() => applyScenarioStep(DEMO_SCENARIOS[1].id, idx)}
                    >
                      Outage step {s.step} ({s.feedAvailable ? `${s.offsetMinutesFromObservation}m old` : 'no feed'})
                    </button>
                  );
                })}
                <button
                  type="button"
                  className="btn-toolbar"
                  onClick={() => celebrationRef.current?.fire()}
                >
                  Test celebration
                </button>
              </div>
              {activeScenarioLabel && (
                <p className="simulator-caption">{activeScenarioLabel}</p>
              )}
            </div>

            <div className="field-group">
              <div className="group-legend">Live Feed Injection Overrides</div>
              <div className="field-grid">
                <label>
                  Simulated Leg 1 Delay (min)
                  <input
                    type="number"
                    min={0}
                    max={240}
                    value={simulatedDelayMinutes}
                    onChange={(e) =>
                      setSimulatedDelayMinutes(clampInt(e.target.value, 0, 240, simulatedDelayMinutes))
                    }
                  />
                </label>
                <label>
                  Observation Age (min)
                  <input
                    type="number"
                    min={0}
                    max={120}
                    value={observationAgeMinutes}
                    onChange={(e) =>
                      setObservationAgeMinutes(clampInt(e.target.value, 0, 120, observationAgeMinutes))
                    }
                  />
                </label>
              </div>
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={feedAvailable}
                  onChange={(e) => setFeedAvailable(e.target.checked)}
                />
                Live or demo feed available
              </label>
            </div>
          </section>
        )}

        {/* Hero Boarding-Pass Verdict Ticket */}
        <section className={`card card-hero ${toneClass}`} aria-labelledby="risk-panel-heading">
          <div className="ticket-top-strip">
            <h2 id="risk-panel-heading">Connection Verdict</h2>
            <div className="controls-row">
              <span className={`badge badge-${activeEval.riskLevel}`}>
                {formatRiskLabel(activeEval.riskLevel)} ({activeEval.riskLevel})
              </span>
              <span className={stateBadgeClass(activeEval.leg1ObservationState)}>
                Leg 1: {formatDataStateLabel(activeEval.leg1ObservationState)}
              </span>
              <span className={stateBadgeClass(activeEval.leg2ObservationState)}>
                Leg 2: {formatDataStateLabel(activeEval.leg2ObservationState)}
              </span>
              <span className="badge state-unavailable">
                {activeEval.transferTimeSource === 'user_configurable_estimate'
                  ? 'User estimate'
                  : 'Verified transfer'}
              </span>
            </div>
          </div>

          <div className="ticket-perforation" aria-hidden="true" />

          <div className="ticket-hero-body">
            <div className="hero-top-grid">
              <div className={`verdict-color-block ${toneClass}`}>
                <span className="verdict-kicker">Conservative Transfer Slack</span>
                <div className="hero-slack-row" aria-live="polite">
                  <span className="hero-slack-number tabular-nums">
                    {formatDurationMinutes(activeEval.conservativeSlackMinutes, { shortUnit: false })}
                  </span>
                  <span className="verdict-sub">
                    {activeEval.conservativeSlackMinutes < 0
                      ? `Short by ${formatDurationMinutes(Math.abs(activeEval.conservativeSlackMinutes))} under worst-case arrival`
                      : `Optimistic margin up to ${formatDurationMinutes(activeEval.optimisticSlackMinutes)}`}
                  </span>
                </div>
              </div>

              <div className="hero-timing-pills">
                <div className="metric-box">
                  <div className="label">Predicted Leg 1 Arrival</div>
                  <div className="value tabular-nums">
                    {formatIstTime(activeEval.predictedLeg1Arrival.earliestIso)} –{' '}
                    {formatIstTime(activeEval.predictedLeg1Arrival.latestIso)}
                  </div>
                </div>
                <div className="metric-box">
                  <div className="label">Leg 2 Departure</div>
                  <div className="value tabular-nums">
                    {formatIstTime(activeEval.leg2EffectiveDepartureIso)}
                  </div>
                </div>
              </div>
            </div>

            {/* Connected Rail Schematic */}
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
                    <span className="badge state-unavailable">Schedule only</span>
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

            {/* Chunky Segmented Margin Gauge */}
            <div className="margin-gauge" aria-live="polite">
              <div className="margin-gauge-head">
                <span>
                  Margin gauge: conservative{' '}
                  <strong className="tabular-nums">
                    {formatDurationMinutes(activeEval.conservativeSlackMinutes)}
                  </strong>{' '}
                  vs threshold{' '}
                  <strong className="tabular-nums">
                    {formatDurationMinutes(trip.alertThresholdMinutes)}
                  </strong>
                </span>
                <span className="tabular-nums">
                  Scale {minScale}m to +{maxScale}m
                </span>
              </div>
              <div className="gauge-track-wrap">
                <div className="gauge-zones" aria-hidden="true">
                  <div className="gauge-zone-missed" style={{ width: `${zeroPct}%` }} />
                  <div
                    className="gauge-zone-risk"
                    style={{ width: `${Math.max(0, thresholdPct - zeroPct)}%` }}
                  />
                  <div
                    className="gauge-zone-safe"
                    style={{ width: `${Math.max(0, 100 - thresholdPct)}%` }}
                  />
                </div>
                <div
                  className="gauge-uncertainty-band"
                  style={{ left: `${bandLeft}%`, width: `${bandWidth}%` }}
                  aria-hidden="true"
                />
                <div
                  className="gauge-threshold-pin"
                  style={{ left: `${thresholdPct}%` }}
                  title={`Alert threshold: ${trip.alertThresholdMinutes}m`}
                  aria-hidden="true"
                />
                <div
                  className="gauge-slack-marker"
                  style={{ left: `${conservativePct}%` }}
                  title={`Conservative slack: ${formatDurationMinutes(activeEval.conservativeSlackMinutes)}`}
                  aria-hidden="true"
                />
              </div>
              <div className="gauge-scale-labels tabular-nums">
                <span>Missed (&lt; 0m)</span>
                <span>At Risk (0–{trip.alertThresholdMinutes}m)</span>
                <span>Safe (&gt; {trip.alertThresholdMinutes}m)</span>
              </div>
            </div>

            {/* Compact Monospace Metadata Footer */}
            <div className="telemetry-footer">
              <p className="telemetry-explanation" aria-live="polite">
                {activeEval.explanation}
              </p>
              <div className="telemetry-meta tabular-nums">
                <span>
                  LEG 1 SRC: <code>{activeEval.leg1Provenance.provider}</code> ({activeEval.leg1Provenance.providerClass})
                </span>
                <span>
                  LEG 2 SRC: <code>{activeEval.leg2Provenance.provider}</code> ({formatDataStateLabel(activeEval.leg2ObservationState)})
                </span>
                <span>
                  OBS:{' '}
                  {activeEval.leg1Provenance.observationTime
                    ? formatIstTime(activeEval.leg1Provenance.observationTime)
                    : 'N/A'}
                </span>
                <span>FETCH: {formatIstTime(activeEval.leg1Provenance.retrievalTime)}</span>
                <span>CONF: {Math.round(activeEval.leg1Provenance.confidenceScore * 100)}%</span>
              </div>
            </div>
          </div>
        </section>

        <div className="banner advisory">
          <span>
            <span className="caution-tag">Advisory</span>
            {ADVISORY_DISCLAIMER}
          </span>
        </div>

        {/* Balanced 2-Column Cockpit Workspace */}
        <div className="workspace-grid">
          {/* Left Column: Two-Leg Trip Builder */}
          <section className="card" aria-labelledby="trip-builder-heading">
            <div className="card-header-strip">
              <h2 id="trip-builder-heading">Two-Leg Trip Builder</h2>
              <span className="badge state-unavailable tabular-nums">
                {fullCatalog ? `${fullCatalog.stations.length.toLocaleString()} stations` : 'Loading catalog...'}
              </span>
            </div>

            {isLoadingCatalog || isLoadingShards ? (
              <div className="skeleton-card" aria-busy="true" aria-live="polite">
                <div className="skeleton skeleton-line short" />
                <div className="skeleton skeleton-line" />
                <div className="skeleton skeleton-line" />
                <p className="helper-text">
                  {isLoadingCatalog
                    ? 'Loading 8,967 stations and 5,208 train records...'
                    : 'Loading corridor schedule shards...'}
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

            <div className="field-group">
              <div className="group-legend">Route &amp; Date</div>
              <div className="field-grid">
                <StationCombobox
                  id="station-origin"
                  label="Origin"
                  value={origin}
                  stations={availableStations}
                  invalid={origin === interchange}
                  placeholder="Type code or name (e.g. NDLS)"
                  onChange={setOrigin}
                />

                <StationCombobox
                  id="station-interchange"
                  label="Interchange"
                  value={interchange}
                  stations={availableStations}
                  invalid={origin === interchange || interchange === destination}
                  placeholder="Type code or name (e.g. CNB)"
                  onChange={setInterchange}
                />

                <StationCombobox
                  id="station-destination"
                  label="Destination"
                  value={destination}
                  stations={availableStations}
                  invalid={interchange === destination}
                  placeholder="Type code or name (e.g. LKO)"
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
                <label>
                  Leg 1 Train
                  <select
                    value={leg1TrainNo}
                    disabled={isLoadingShards}
                    aria-invalid={leg1TrainNo === leg2TrainNo}
                    onChange={(e) => setLeg1TrainNo(e.target.value)}
                  >
                    {leg1TrainOptions.map((t) => (
                      <option key={t.trainNumber} value={t.trainNumber}>
                        {t.trainNumber} — {t.trainName}
                      </option>
                    ))}
                  </select>
                </label>

                <label>
                  Leg 2 Train
                  <select
                    value={leg2TrainNo}
                    disabled={isLoadingShards}
                    aria-invalid={leg1TrainNo === leg2TrainNo}
                    onChange={(e) => setLeg2TrainNo(e.target.value)}
                  >
                    {leg2TrainOptions.map((t) => (
                      <option key={t.trainNumber} value={t.trainNumber}>
                        {t.trainNumber} — {t.trainName}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>

            <div className="field-group">
              <div className="group-legend">Transfer Allowance &amp; Alert Rules</div>
              <div className="field-grid">
                <label>
                  Min Transfer (min) [{trip.transferTimeSource === 'user_configurable_estimate' ? 'User Estimate' : 'Verified'}]
                  <input
                    type="number"
                    min={5}
                    max={90}
                    value={minTransferMinutes}
                    onChange={(e) =>
                      void handleTransferMinutesChange(
                        clampInt(e.target.value, 5, 90, minTransferMinutes)
                      )
                    }
                  />
                </label>

                <label>
                  Alert Threshold Slack (min)
                  <input
                    type="number"
                    min={0}
                    max={60}
                    value={alertThresholdMinutes}
                    onChange={(e) =>
                      setAlertThresholdMinutes(
                        clampInt(e.target.value, 0, 60, alertThresholdMinutes)
                      )
                    }
                  />
                </label>
              </div>
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={quietHoursEnabled}
                  onChange={(e) => setQuietHoursEnabled(e.target.checked)}
                />
                Quiet hours (23:00–06:00 IST, critical missed-connection override enabled)
              </label>
            </div>
          </section>

          {/* Right Column: Equal-Height Scrollable Boarding-Ticket Fallbacks */}
          <div className="fallback-column">
            <section className="card fallback-card" aria-labelledby="fallbacks-heading">
              <div className="card-header-strip">
                <h2 id="fallbacks-heading">Fallback Services from {trip.interchange}</h2>
                <span className="badge state-unavailable tabular-nums">
                  {activeFallbacks.length} options
                </span>
              </div>

              <div className="fallback-scroll-area">
                {isLoadingShards ? (
                  <div className="skeleton-card" aria-busy="true">
                    <div className="skeleton skeleton-line short" />
                    <div className="skeleton skeleton-line" />
                  </div>
                ) : activeFallbacks.length === 0 ? (
                  <div className="empty-state">
                    <p>
                      No later services from <strong>{trip.interchange}</strong> to{' '}
                      <strong>{trip.destination}</strong> were found in the currently loaded timetable.
                    </p>
                    <p className="helper-text">
                      Try adjusting your interchange station, travel date, or opening the Demo simulator to reduce simulated Leg 1 delay.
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
                              onClick={() => setLeg2TrainNo(fb.trainNumber)}
                            >
                              Use as Leg 2
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="ticket-foot">
                        <span className="helper-text">{fb.provenanceNote}</span>
                        {feedMode === 'live' &&
                          !isOffline &&
                          hasLiveFeedSource(thirdPartyConfig) &&
                          !fb.liveStatusAvailable && (
                            <button
                              type="button"
                              className="btn-toolbar"
                              disabled={checkingFallbackTrain !== null}
                              aria-busy={checkingFallbackTrain === fb.trainNumber}
                              onClick={() => void handleCheckFallbackLive(fb.trainNumber)}
                            >
                              {checkingFallbackTrain === fb.trainNumber
                                ? 'Checking...'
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
        </div>

        <section className="card alerts-card" aria-labelledby="alerts-journey-heading">
          <div className="card-header-strip">
            <h2 id="alerts-journey-heading">Alert Policy &amp; Journey Mode</h2>
            {alertHistory.length > 0 && (
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  setAlertHistory([]);
                  setPreviousAlert(null);
                }}
              >
                Clear history
              </button>
            )}
          </div>

          <div className="alerts-scroll-area">
            <div className="list-item">
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={journeyModeConsent}
                  onChange={(e) => setJourneyModeConsent(e.target.checked)}
                />
                Enable experimental Journey Mode (explicit consent required)
              </label>
              {experimentalCellEstimate ? (
                <div style={{ marginTop: 'var(--space-2)' }}>
                  <span className="badge state-predicted">Experimental local estimate</span>
                  <p className="muted" style={{ marginTop: 'var(--space-1)' }}>
                    Estimated segment:{' '}
                    <strong className="mono">{experimentalCellEstimate.estimatedStationCode}</strong> (
                    <span className="tabular-nums">{experimentalCellEstimate.towerCount}</span> cell towers).{' '}
                    {experimentalCellEstimate.disclaimer}
                  </p>
                </div>
              ) : (
                <p className="helper-text">
                  Off by default. No location or cellular identifiers are sampled unless explicitly enabled.
                </p>
              )}
            </div>

            <h3 className="section-subtitle" style={{ marginTop: 'var(--space-4)' }}>
              Alert Evaluation History
            </h3>
            <div aria-live="polite">
              {alertHistory.length === 0 ? (
                <div className="empty-state">
                  <p>
                    No policy evaluations yet. Run a check to verify threshold, cooldown deduplication, and quiet-hours behavior.
                  </p>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={isEvaluatingAlert}
                    aria-busy={isEvaluatingAlert}
                    onClick={handleEvaluateAlert}
                  >
                    {isEvaluatingAlert ? 'Checking policy...' : 'Check alert policy'}
                  </button>
                </div>
              ) : (
                alertHistory.map((a) => (
                  <div key={a.id} className="list-item">
                    <div className="list-item-head">
                      <span className={a.shouldNotify ? 'badge badge-warning' : 'badge state-unavailable'}>
                        {a.shouldNotify ? `Sent: ${a.alertType}` : 'Suppressed'}
                      </span>
                      <span className="muted tabular-nums">{formatIstTime(a.timestampIso)}</span>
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
      </main>
    </div>
  );
}
