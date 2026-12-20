import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  AppState,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import NetInfo from '@react-native-community/netinfo';
import { StatusBar } from 'expo-status-bar';
import Animated, {
  Easing,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Line, Path, Polyline, Rect } from 'react-native-svg';
import { AlertHistoryModal } from '@/components/AlertHistoryModal';
import {
  BrutalBadge,
  BrutalButton,
  BrutalCard,
  SkeletonCard,
  type BadgeTone,
} from '@/components/BrutalPrimitives';
import { CelebrationBurst, type CelebrationBurstHandle } from '@/components/CelebrationBurst';
import { CellLocatorModal } from '@/components/CellLocatorModal';
import { CellTowerFeedModal } from '@/components/CellTowerFeedModal';
import { ConnectionAlertsModal } from '@/components/ConnectionAlertsModal';
import { ConnectionToastStack, type ToastItem } from '@/components/ConnectionToastStack';
import { DateTimePickerModal } from '@/components/DateTimePickerModal';
import { DottedBackdrop } from '@/components/DottedBackdrop';
import { HomeMenuDrawer } from '@/components/HomeMenuDrawer';
import {
  InlineDropdownField,
  type InlineDropdownOption,
} from '@/components/InlineDropdownField';
import { LoaderScreen } from '@/components/LoaderScreen';
import { StationPickerModal, type PickerOption } from '@/components/StationPickerModal';
import { UnifiedRouteGauge } from '@/components/UnifiedRouteGauge';
import {
  fetchCorridorSchedules,
  fetchScheduleShard,
  loadDataMeetCatalog,
  setBackendCatalogAvailability,
  type StaticCatalogSummary,
} from '@/data/static-catalog-client';
import {
  buildConnectionAlertCopy,
  classifyDynamicRisk,
  deriveDynamicPolicy,
  evaluateDynamicAlert,
  type AlertHistoryEntry,
  type DynamicAlertEvaluation,
  type TripAlertState,
} from '@/domain/dynamic-alert-engine';
import { evaluateConnection } from '@/domain/evaluator';
import { findFallbackServices } from '@/domain/fallback-search';
import type {
  DataState,
  LiveTrainRouteSnapshot,
  RiskLevel,
  StationMetadata,
  TrainObservation,
  TrainSchedule,
  Trip,
} from '@/domain/models';
import {
  buildIstIsoTimestamp,
  diffMinutes,
  formatDisplayDate,
  formatDurationMinutes,
  formatIstTime,
  formatLastConnectedLabel,
  getTodayIstDateString,
} from '@/domain/time';
import {
  checkInternetConnectivity,
  clearLiveApiCache,
  fetchLiveTrainObservation,
  getLiveFeedConfig,
  hasLiveFeedSource,
  LiveFeedUnavailableError,
  loadAlertHistory,
  loadCachedLiveObservations,
  loadCachedLiveRouteSnapshots,
  loadLastConnectedAt,
  loadTripAlertState,
  RateLimitError,
  saveAlertHistory,
  saveCachedLiveObservations,
  saveLastConnectedAt,
  saveTripAlertState,
} from '@/services/live-api-client';
import { performCellTowerPoll, type CellPollUpdate } from '@/services/cellPolling';
import { requestCellLocationPermission } from '@/services/stationLocator';
import { useTheme } from '@/theme/ThemeContext';
import {
  loadJourneyPackOffline,
  saveJourneyPackOffline,
  type OfflineJourneyPack,
} from '@/services/journey-pack-store';
import {
  clearAction,
  enqueueAction,
  loadPendingActions,
  savePendingActions,
  type PendingAction,
} from '@/services/offline-queue';
import {
  checkServerHealth,
  clearLastTripPack,
  completeTrip as completeServerTrip,
  createTrip as createServerTrip,
  getRememberedPhone,
  getTripPack as getServerTripPack,
  loadLastTripPack,
  optInSms,
  optOutSms,
  saveLastTripPack,
  setRememberedPhone,
  updateTripPreferences,
  type TripPackViewModel,
} from '@/services/server-client';
import { loadDevModeEnabled, saveDevModeEnabled } from '@/services/stationLocator';
import {
  borderWidths,
  fonts,
  palettes,
  radius,
  shadowOffsets,
  spacing,
  typography,
  type NeoBrutalPalette,
  type ThemeMode,
} from '@/theme/tokens';

const DEFAULT_MIN_TRANSFER_MINUTES = 20;
const DEFAULT_ALERT_THRESHOLD_MINUTES = 15;
const DEFAULT_QUIET_HOURS_ENABLED = false;

const STATION_SEARCH_ALIASES: Record<string, string> = {
  CSTM: 'CSMT Mumbai Chhatrapati Shivaji Terminus',
  BCT: 'MMCT Mumbai Central',
  ALD: 'PRYJ Prayagraj Allahabad',
  MGS: 'DDU Pt Deen Dayal Upadhyaya Mughalsarai',
  JHS: 'VGLJ Virangana Lakshmibai Jhansi',
  HBJ: 'RKMP Rani Kamalapati Habibganj',
  FD: 'AYC Ayodhya Cantt Faizabad',
  SBC: 'Bengaluru KSR Bengaluru City',
  YPR: 'Bengaluru Yesvantpur',
  BNC: 'Bengaluru Cant',
  HWH: 'Kolkata Howrah',
  NDLS: 'Delhi New Delhi',
};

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

function stateBadgeTone(state: DataState): BadgeTone {
  if (state === 'live/verified') return 'safe';
  if (state === 'delayed/stale') return 'stale';
  if (state === 'predicted') return 'info';
  return 'neutral';
}

function formatDataStateLabel(state: DataState): string {
  if (state === 'live/verified') return 'Live verified';
  if (state === 'delayed/stale') return 'Delayed / stale';
  if (state === 'predicted') return 'Estimated';
  return 'Unavailable';
}

function formatRiskLabel(level: RiskLevel): string {
  if (level === 'SAFE') return 'On track';
  if (level === 'AT_RISK') return 'Tight connection';
  if (level === 'MISSED_LIKELY') return 'Likely missed';
  return 'Schedule only';
}

function riskToTone(level: RiskLevel): BadgeTone {
  if (level === 'SAFE') return 'safe';
  if (level === 'AT_RISK') return 'warn';
  if (level === 'MISSED_LIKELY') return 'danger';
  return 'info';
}

function PickerField({
  label,
  valueText,
  placeholder,
  invalid,
  palette,
  accessibilityLabel,
  onPress,
}: {
  label: string;
  valueText: string;
  placeholder: string;
  invalid?: boolean;
  palette: NeoBrutalPalette;
  accessibilityLabel: string;
  onPress: () => void;
}) {
  const hasVal = valueText.trim().length > 0;
  return (
    <View style={styles.fieldWrap}>
      <Text style={[styles.fieldLabel, { color: palette.ink }]}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        onPress={onPress}
        style={({ pressed }) => [
          styles.fieldButton,
          {
            backgroundColor: palette.surface,
            borderColor: invalid ? palette.crimson : palette.border,
            opacity: pressed ? 0.85 : 1,
          },
        ]}
      >
        <Text
          numberOfLines={1}
          style={[
            styles.fieldValue,
            { color: hasVal ? palette.ink : palette.muted },
          ]}
        >
          {hasVal ? valueText : placeholder}
        </Text>
        <Text style={[styles.fieldChevron, { color: palette.ink }]}>▼</Text>
      </Pressable>
    </View>
  );
}

export function HomeScreen() {
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const todayDateStr = useMemo(() => getTodayIstDateString(), []);

  const { theme, palette, toggleTheme, isHydrated } = useTheme();
  const [minLoaderElapsed, setMinLoaderElapsed] = useState(false);
  const [activeView, setActiveView] = useState<'timing' | 'details'>('details');
  const [cellFeedVisible, setCellFeedVisible] = useState(false);
  const [cellUpdates, setCellUpdates] = useState<CellPollUpdate[]>([]);
  const [unreadCellCount, setUnreadCellCount] = useState(0);
  const [secondsUntilNextScan, setSecondsUntilNextScan] = useState(60);
  const [isScanningCell, setIsScanningCell] = useState(false);
  const [cellPermissionDenied, setCellPermissionDenied] = useState(false);
  const [cellPositionOverride, setCellPositionOverride] = useState<{
    stationCode: string;
    capturedAtIso: string;
  } | null>(null);
  const isCellPollingRef = useRef(false);
  const lastResolvedCellStationRef = useRef<string | null>(null);
  const lastCellIdRef = useRef<number | null>(null);

  const [travelDate, setTravelDate] = useState<string>(todayDateStr);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [activeTimePicker, setActiveTimePicker] = useState<'leg1' | 'leg2' | null>(null);

  const [origin, setOrigin] = useState('');
  const [interchange, setInterchange] = useState('');
  const [destination, setDestination] = useState('');
  const [leg1TrainNo, setLeg1TrainNo] = useState('');
  const [leg2TrainNo, setLeg2TrainNo] = useState('');
  const [leg1DepartureTime, setLeg1DepartureTime] = useState('');
  const [leg2DepartureTime, setLeg2DepartureTime] = useState('');

  const [activePickerModal, setActivePickerModal] = useState<
    'origin' | 'interchange' | 'destination' | 'leg1' | 'leg2' | null
  >(null);
  const [openDropdown, setOpenDropdown] = useState<
    'origin' | 'interchange' | 'destination' | 'travelDate' | 'leg1' | 'leg2' | null
  >(null);

  const liveConfig = useMemo(() => getLiveFeedConfig(), []);
  const [isNetworkOffline, setIsNetworkOffline] = useState(false);
  const [connectionLost, setConnectionLost] = useState(false);
  const [dismissedConnectionToast, setDismissedConnectionToast] = useState(false);
  const [dismissedOfflineToast, setDismissedOfflineToast] = useState(false);
  const [dismissedInAppAlertId, setDismissedInAppAlertId] = useState<string | null>(null);
  const [activeInAppAlert, setActiveInAppAlert] = useState<{
    id: string;
    tone: 'danger' | 'warn';
    message: string;
  } | null>(null);

  const [lastConnectedAt, setLastConnectedAt] = useState<string | null>(null);
  const [liveObservationsByKey, setLiveObservationsByKey] = useState<
    Record<string, TrainObservation>
  >({});
  const [liveSnapshotsByKey, setLiveSnapshotsByKey] = useState<
    Record<string, LiveTrainRouteSnapshot>
  >({});
  const [nowTickMs, setNowTickMs] = useState<number>(() => Date.now());
  const [isFetchingLive, setIsFetchingLive] = useState(false);
  const [checkingFallbackTrain, setCheckingFallbackTrain] = useState<string | null>(null);
  const [liveRefreshTick, setLiveRefreshTick] = useState(0);

  const [alertHistory, setAlertHistory] = useState<AlertHistoryEntry[]>([]);
  const [alertStatusMessage, setAlertStatusMessage] = useState<string | null>(null);
  const [devModeEnabled, setDevModeEnabled] = useState(false);
  const [showDataDetails, setShowDataDetails] = useState(false);
  const [menuVisible, setMenuVisible] = useState(false);
  const [activeTopbarPanel, setActiveTopbarPanel] = useState<
    'alerts' | 'history' | 'cell' | null
  >(null);

  // Server-driven trip pack, SMS alerts, and offline mutation queue
  const [serverPack, setServerPack] = useState<TripPackViewModel | null>(null);
  const [serverHealthy, setServerHealthy] = useState<boolean | null>(null);
  const [smsEnabled, setSmsEnabled] = useState(false);
  const [phone, setPhone] = useState('');
  const [rememberPhone, setRememberPhone] = useState(false);
  const [smsBusy, setSmsBusy] = useState(false);
  const [smsMessage, setSmsMessage] = useState<string | null>(null);
  const [pendingActions, setPendingActions] = useState<PendingAction[]>([]);
  const [cachedPack, setCachedPack] = useState<OfflineJourneyPack | null>(null);

  const [fullCatalog, setFullCatalog] = useState<StaticCatalogSummary | null>(null);
  const [staticLeg1Schedule, setStaticLeg1Schedule] = useState<TrainSchedule | null>(null);
  const [staticLeg2Schedule, setStaticLeg2Schedule] = useState<TrainSchedule | null>(null);
  const [leg1CorridorSchedules, setLeg1CorridorSchedules] = useState<TrainSchedule[]>([]);
  const [staticFallbackSchedules, setStaticFallbackSchedules] = useState<TrainSchedule[]>([]);
  const [isLoadingCatalog, setIsLoadingCatalog] = useState(true);
  const [isLoadingShards, setIsLoadingShards] = useState(false);
  const [loadedLeg1CorridorKey, setLoadedLeg1CorridorKey] = useState('');
  const [loadedLeg2CorridorKey, setLoadedLeg2CorridorKey] = useState('');
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const celebrationRef = useRef<CelebrationBurstHandle | null>(null);
  const lastVerdictStateRef = useRef<'none' | 'non_safe' | 'safe'>('none');
  const lastIncorrectOrderKeyRef = useRef('');
  const hasMountedTripBuilderRef = useRef(false);
  const dynamicAlertStateRef = useRef<TripAlertState | null>(null);
  const lastAutoAlertSignalRef = useRef('');
  const lastAutoSuppressedLogRef = useRef('');
  const serverSyncKeyRef = useRef('');

  const [topbarHeight, setTopbarHeight] = useState(110);

  // Reanimated shared values for incorrect-order screen shake + dual 0.5s red background flash
  const shakeX = useSharedValue(0);
  const shakeRotate = useSharedValue(0);
  const flashOpacity = useSharedValue(0);

  // Reanimated collapsible top navbar on scroll
  const prevScrollY = useSharedValue(0);
  const navHidden = useSharedValue(0); // 0 = visible, 1 = collapsed

  const scrollHandler = useAnimatedScrollHandler({
    onScroll: (event) => {
      const y = event.contentOffset.y;
      const dy = y - prevScrollY.value;
      if (y <= 12) {
        navHidden.value = withTiming(0, { duration: 180 });
      } else if (dy > 4 && y > 28) {
        navHidden.value = withTiming(1, { duration: 180 });
      } else if (dy < -4) {
        navHidden.value = withTiming(0, { duration: 180 });
      }
      prevScrollY.value = y;
    },
  });

  const collapsibleNavStyle = useAnimatedStyle(() => ({
    opacity: 1 - navHidden.value,
    maxHeight: (1 - navHidden.value) * 140,
    transform: [{ translateY: -navHidden.value * 16 }],
    overflow: 'hidden',
  }));

  const shakeAnimStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: shakeX.get() },
      { rotateZ: `${shakeRotate.get()}deg` },
    ],
  }));

  const flashAnimStyle = useAnimatedStyle(() => ({
    opacity: flashOpacity.get(),
  }));

  // Minimum splash/loader display duration
  useEffect(() => {
    const timer = setTimeout(() => setMinLoaderElapsed(true), 750);
    return () => clearTimeout(timer);
  }, []);

  // Hydrate AsyncStorage preferences & cached live state on startup
  useEffect(() => {
    let active = true;
    void Promise.all([
      loadLastConnectedAt(),
      loadCachedLiveObservations(),
      loadCachedLiveRouteSnapshots(),
      loadAlertHistory(),
      loadDevModeEnabled(),
    ]).then(([savedConn, savedObs, savedSnaps, savedAlerts, savedDevMode]) => {
      if (!active) return;
      if (savedConn) setLastConnectedAt(savedConn);
      setLiveObservationsByKey(savedObs);
      setLiveSnapshotsByKey(savedSnaps);
      setAlertHistory(savedAlerts);
      setDevModeEnabled(savedDevMode);
    });
    return () => {
      active = false;
    };
  }, []);

  // Hydrate server settings, remembered phone, queued actions and active server pack
  useEffect(() => {
    let active = true;
    void Promise.all([loadPendingActions(), getRememberedPhone()]).then(
      ([savedActions, savedPhone]) => {
        if (!active) return;
        setPendingActions(savedActions);
        setPhone(savedPhone);
        setRememberPhone(Boolean(savedPhone));
      }
    );
    return () => {
      active = false;
    };
  }, []);

  // Check backend /api/health and auto-restore active non-expired trip on cold reload
  useEffect(() => {
    let active = true;
    void checkServerHealth().then((res) => {
      if (!active) return;
      const ok = Boolean(res.ok);
      setServerHealthy(ok);
      setBackendCatalogAvailability(ok);
    });

    void loadLastTripPack().then((saved) => {
      if (!active || !saved) return;
      if (
        saved.trip?.status !== 'ACTIVE' ||
        !Number.isFinite(Date.parse(saved.trip.expiresAtIso)) ||
        Date.parse(saved.trip.expiresAtIso) <= Date.now()
      ) {
        return;
      }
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
      setLeg1DepartureTime(
        `${String(l1Ist.getUTCHours()).padStart(2, '0')}:${String(l1Ist.getUTCMinutes()).padStart(2, '0')}`
      );
      setLeg2DepartureTime(
        `${String(l2Ist.getUTCHours()).padStart(2, '0')}:${String(l2Ist.getUTCMinutes()).padStart(2, '0')}`
      );
    });

    return () => {
      active = false;
    };
  }, []);

  // Load offline DataMeet catalog on mount
  useEffect(() => {
    let active = true;
    setIsLoadingCatalog(true);
    loadDataMeetCatalog()
      .then((loaded) => {
        if (!active) return;
        setFullCatalog(loaded);
      })
      .catch((error) => {
        if (!active) return;
        console.error('[TransferIQ Catalog]', error);
        setCatalogError(
          error instanceof Error ? error.message : 'Unable to load railway timetable catalog.'
        );
      })
      .finally(() => {
        if (active) setIsLoadingCatalog(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // 15s relative clock tick for "Last connected" and freshness timestamps
  useEffect(() => {
    const timer = setInterval(() => {
      setNowTickMs(Date.now());
    }, 15_000);
    return () => clearInterval(timer);
  }, []);

  // Listen to NetInfo connectivity changes for connection state only. Reconnect
  // does not fetch live train status automatically; Search / Reload does.
  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener((state) => {
      const online = state.isConnected !== false && state.isInternetReachable !== false;
      setIsNetworkOffline(!online);
      if (!online) {
        setConnectionLost(true);
        setDismissedConnectionToast(false);
        setDismissedOfflineToast(false);
      } else {
        clearLiveApiCache();
      }
    });
    return () => unsubscribe();
  }, []);

  const currentLeg1CorridorKey =
    origin && interchange && origin !== interchange ? `${origin}->${interchange}` : '';
  const currentLeg2CorridorKey =
    interchange && destination && interchange !== destination
      ? `${interchange}->${destination}`
      : '';
  const isLoadingLeg1Corridor = Boolean(
    currentLeg1CorridorKey && loadedLeg1CorridorKey !== currentLeg1CorridorKey
  );
  const isLoadingLeg2Corridor = Boolean(
    currentLeg2CorridorKey && loadedLeg2CorridorKey !== currentLeg2CorridorKey
  );

  // Load schedule shards and forward-only corridor trains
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
          errors.push('Failed to load Leg 1 schedule.');
        }

        if (r2.status === 'fulfilled') setStaticLeg2Schedule(r2.value);
        else {
          console.error('[TransferIQ Shards] Leg 2 shard error:', r2.reason);
          errors.push('Failed to load Leg 2 schedule.');
        }

        if (rLeg1.status === 'fulfilled') {
          setLeg1CorridorSchedules(rLeg1.value);
          setLoadedLeg1CorridorKey(currentLeg1CorridorKey);
        } else {
          console.error('[TransferIQ Shards] Leg 1 corridor error:', rLeg1.reason);
          setLeg1CorridorSchedules([]);
          setLoadedLeg1CorridorKey(currentLeg1CorridorKey);
          errors.push('Failed to load Leg 1 corridor.');
        }

        if (rLeg2.status === 'fulfilled') {
          setStaticFallbackSchedules(rLeg2.value);
          setLoadedLeg2CorridorKey(currentLeg2CorridorKey);
        } else {
          console.error('[TransferIQ Shards] Leg 2 corridor error:', rLeg2.reason);
          setStaticFallbackSchedules([]);
          setLoadedLeg2CorridorKey(currentLeg2CorridorKey);
          errors.push('Failed to load Leg 2 corridor.');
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

  // Rank stations by major Express/Mail/Raj/Shtb connectivity
  const availableStations = useMemo(() => {
    if (!fullCatalog) return [];
    const { stations, stationTrains, trains } = fullCatalog;
    const hasStationTrainIndex = Object.keys(stationTrains).length > 0;
    const trainByNo = new Map(trains.map((t) => [t.trainNumber, t]));
    const majorTypes = new Set([
      'Raj',
      'Shtb',
      'Drnt',
      'JShtb',
      'SKr',
      'GR',
      'SF',
      'Exp',
      'Mail',
    ]);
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
      .filter((s) => !hasStationTrainIndex || (stationTrains[s.code]?.length ?? 0) > 0)
      .sort((a, b) => {
        const diff = stationScore(b.code) - stationScore(a.code);
        return diff !== 0 ? diff : a.code.localeCompare(b.code);
      })
      .map((s) =>
        STATION_SEARCH_ALIASES[s.code] ? { ...s, keywords: STATION_SEARCH_ALIASES[s.code] } : s
      );
  }, [fullCatalog]);

  const stationPickerOptions: PickerOption[] = useMemo(
    () =>
      availableStations.map((s) => ({
        code: s.code,
        name: s.name,
        keywords: STATION_SEARCH_ALIASES[s.code],
      })),
    [availableStations]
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

  const leg1PickerOptions: (PickerOption & InlineDropdownOption)[] = useMemo(() => {
    const scheduleByNo = new Map(leg1CorridorSchedules.map((s) => [s.trainNumber, s]));
    return leg1TrainOptions.map((t) => {
      const sched = scheduleByNo.get(t.trainNumber);
      const depStop = sched?.stops.find((s) => s.stationCode === origin);
      const arrStop = sched?.stops.find((s) => s.stationCode === interchange);
      const dep = depStop?.scheduledDeparture ?? depStop?.scheduledArrival;
      const arr = arrStop?.scheduledArrival ?? arrStop?.scheduledDeparture;
      return {
        code: t.trainNumber,
        name: t.trainName,
        subtitle: dep && arr ? `${dep} → ${arr}` : undefined,
      };
    });
  }, [leg1TrainOptions, leg1CorridorSchedules, origin, interchange]);

  const leg2PickerOptions: (PickerOption & InlineDropdownOption)[] = useMemo(() => {
    const scheduleByNo = new Map(staticFallbackSchedules.map((s) => [s.trainNumber, s]));
    return leg2TrainOptions.map((t) => {
      const sched = scheduleByNo.get(t.trainNumber);
      const depStop = sched?.stops.find((s) => s.stationCode === interchange);
      const arrStop = sched?.stops.find((s) => s.stationCode === destination);
      const dep = depStop?.scheduledDeparture ?? depStop?.scheduledArrival;
      const arr = arrStop?.scheduledArrival ?? arrStop?.scheduledDeparture;
      return {
        code: t.trainNumber,
        name: t.trainName,
        subtitle: dep && arr ? `${dep} → ${arr}` : undefined,
      };
    });
  }, [leg2TrainOptions, staticFallbackSchedules, interchange, destination]);

  // Clear incompatible selected train when station endpoints change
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

  // Auto-populate scheduled departure times from selected static schedule
  useEffect(() => {
    if (!staticLeg1Schedule) return;
    const boardStop =
      staticLeg1Schedule.stops.find((s) => s.stationCode === origin) ?? staticLeg1Schedule.stops[0];
    const dep = boardStop?.scheduledDeparture ?? boardStop?.scheduledArrival;
    if (dep) setLeg1DepartureTime(dep);
  }, [staticLeg1Schedule, origin]);

  useEffect(() => {
    if (!staticLeg2Schedule) return;
    const boardStop =
      staticLeg2Schedule.stops.find((s) => s.stationCode === interchange) ??
      staticLeg2Schedule.stops[0];
    const dep = boardStop?.scheduledDeparture ?? boardStop?.scheduledArrival;
    if (dep) setLeg2DepartureTime(dep);
  }, [staticLeg2Schedule, interchange]);

  const hasRouteConflict = Boolean(
    (origin && interchange && origin === interchange) ||
      (interchange && destination && interchange === destination) ||
      (origin && destination && origin === destination) ||
      (leg1TrainNo && leg2TrainNo && leg1TrainNo === leg2TrainNo)
  );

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
      staticLeg1Schedule.stops.find((s) => s.stationCode === origin) ??
      staticLeg1Schedule.stops[0];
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
        platform: l2Alight.platform,
      },
      minTransferMinutes: DEFAULT_MIN_TRANSFER_MINUTES,
      transferTimeSource: interchangeMeta.transferTimeSource,
      boardingCutoffMinutes: interchangeMeta.boardingCutoffMinutes,
      alertThresholdMinutes: DEFAULT_ALERT_THRESHOLD_MINUTES,
      quietHours: {
        enabled: DEFAULT_QUIET_HOURS_ENABLED,
        startHourLocal: 23,
        endHourLocal: 6,
        allowCriticalOverride: true,
      },
      updatedAt: nowTickMs ? new Date(nowTickMs).toISOString() : new Date().toISOString(),
      deviceSyncVersion: 1,
    };
  }, [
    origin,
    interchange,
    destination,
    travelDate,
    leg1TrainNo,
    leg2TrainNo,
    leg1DepartureTime,
    leg2DepartureTime,
    hasRouteConflict,
    interchangeMeta,
    staticLeg1Schedule,
    staticLeg2Schedule,
    nowTickMs,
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

  // Reset celebration state when trip builder inputs change (no automatic API fetch)
  useEffect(() => {
    if (!hasMountedTripBuilderRef.current) {
      hasMountedTripBuilderRef.current = true;
      return;
    }
    lastVerdictStateRef.current = 'none';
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

  const [committedSearchKey, setCommittedSearchKey] = useState('');
  const currentSearchKey = areAllTrainIdentitiesReady
    ? `${origin}|${interchange}|${destination}|${travelDate}|${leg1TrainNo}|${leg2TrainNo}|${leg1DepartureTime}|${leg2DepartureTime}`
    : '';
  const isSearchCommitted = Boolean(
    areAllTrainIdentitiesReady && committedSearchKey === currentSearchKey
  );

  // Clear any previous commitment when builder inputs change so returning to an
  // old route never auto-fetches; the user must press Search again.
  useEffect(() => {
    setCommittedSearchKey('');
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

  // Fetch live Leg 1 + Leg 2 train observations ONLY on manual Search / Reload click
  useEffect(() => {
    if (!areAllTrainIdentitiesReady || !isSearchCommitted || liveRefreshTick === 0) {
      setIsFetchingLive(false);
      return;
    }

    if (!hasLiveFeedSource(liveConfig)) {
      setIsFetchingLive(false);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    let initialTimer: ReturnType<typeof setTimeout> | undefined;
    let pollTimer: ReturnType<typeof setInterval> | undefined;

    const pauseMs = (ms: number) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        controller.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(t);
            resolve();
          },
          { once: true }
        );
      });

    const recordLiveSuccess = async (updates: Record<string, TrainObservation>) => {
      const connectedIso = new Date().toISOString();
      setLastConnectedAt(connectedIso);
      await saveLastConnectedAt(connectedIso);
      setNowTickMs(Date.parse(connectedIso));
      setConnectionLost(false);
      setDismissedConnectionToast(false);
      setDismissedOfflineToast(false);
      setLiveObservationsByKey((prev) => {
        const merged = { ...prev, ...updates };
        void saveCachedLiveObservations(merged);
        return merged;
      });
      const latestSnaps = await loadCachedLiveRouteSnapshots();
      if (!cancelled) setLiveSnapshotsByKey(latestSnaps);
    };

    const runFetch = async () => {
      if (cancelled) return;
      const onlineNow = await checkInternetConnectivity();
      if (cancelled) return;
      if (!onlineNow) {
        setIsNetworkOffline(true);
        setConnectionLost(true);
        setDismissedConnectionToast(false);
        setDismissedOfflineToast(false);
        setIsFetchingLive(false);
        return;
      }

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
          if (!cancelled) updates[`${leg1TrainNo}#${travelDate}`] = leg1Val;
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') return;
          if (err instanceof LiveFeedUnavailableError) {
            hadUnavailableResponse = true;
          } else {
            hadConnectionError = true;
          }
          if (err instanceof RateLimitError) hitRateLimit = true;
          if (!(err instanceof LiveFeedUnavailableError)) {
            console.error('[TransferIQ Live API] Leg 1 fetch error:', err);
          }
        }

        if (cancelled) return;

        if (!hitRateLimit && leg2TrainNo !== leg1TrainNo) {
          await pauseMs(2200);
          if (cancelled || controller.signal.aborted) return;

          try {
            const leg2Val = await fetchLiveTrainObservation(
              { trainNumber: leg2TrainNo, travelDate },
              liveConfig,
              { signal: controller.signal }
            );
            if (!cancelled) updates[`${leg2TrainNo}#${travelDate}`] = leg2Val;
          } catch (err) {
            if (err instanceof Error && err.name === 'AbortError') return;
            if (err instanceof LiveFeedUnavailableError) {
              hadUnavailableResponse = true;
            } else {
              hadConnectionError = true;
            }
            if (err instanceof RateLimitError) hitRateLimit = true;
            if (!(err instanceof LiveFeedUnavailableError)) {
              console.error('[TransferIQ Live API] Leg 2 fetch error:', err);
            }
          }
        }

        if (cancelled) return;

        if (Object.keys(updates).length > 0) {
          setIsNetworkOffline(false);
          await recordLiveSuccess(updates);
        } else if (hadConnectionError) {
          const stillOnline = await checkInternetConnectivity();
          if (cancelled || controller.signal.aborted) return;
          setIsNetworkOffline(!stillOnline);
          setConnectionLost(true);
          setDismissedConnectionToast(false);
          if (!stillOnline) setDismissedOfflineToast(false);
        } else if (hadUnavailableResponse) {
          const connectedIso = new Date().toISOString();
          setIsNetworkOffline(false);
          setConnectionLost(false);
          setLastConnectedAt(connectedIso);
          await saveLastConnectedAt(connectedIso);
          setNowTickMs(Date.parse(connectedIso));
        }

        if (hitRateLimit && pollTimer !== undefined) {
          clearInterval(pollTimer);
          pollTimer = undefined;
        }
      } finally {
        if (!cancelled) setIsFetchingLive(false);
      }
    };

    void runFetch();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [liveRefreshTick, isSearchCommitted]);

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
    if (!trip || !evaluation || isLeg1AfterLeg2 || staticFallbackSchedules.length === 0) {
      return [];
    }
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

  const offlinePackForTrip =
    isNetworkOffline && cachedPack && trip && cachedPack.trip.tripId === trip.tripId
      ? cachedPack
      : null;
  const baseEvaluation = offlinePackForTrip ? offlinePackForTrip.latestEvaluation : evaluation;
  const baseFallbackOptions = offlinePackForTrip
    ? offlinePackForTrip.fallbackOptions
    : fallbackOptions;

  const liveLeg1Snapshot =
    trip && areAllTrainIdentitiesReady
      ? (liveSnapshotsByKey[`${trip.leg1.trainNumber}#${trip.travelDate}`] ?? null)
      : null;
  const liveLeg2Snapshot =
    trip && areAllTrainIdentitiesReady
      ? (liveSnapshotsByKey[`${trip.leg2.trainNumber}#${trip.travelDate}`] ?? null)
      : null;

  const hasLiveForTrip = Boolean(
    areAllTrainIdentitiesReady &&
      trip &&
      baseEvaluation &&
      (baseEvaluation.leg1ObservationState !== 'unavailable' ||
        baseEvaluation.leg2ObservationState !== 'unavailable' ||
        offlinePackForTrip !== null)
  );

  const leg1ObservedDelay =
    trip && baseEvaluation && baseEvaluation.leg1ObservationState !== 'unavailable'
      ? diffMinutes(baseEvaluation.predictedLeg1Arrival.expectedIso, trip.leg1.scheduledArrivalIso)
      : null;
  const leg2ObservedDelay =
    trip && baseEvaluation && baseEvaluation.leg2ObservationState === 'live/verified'
      ? diffMinutes(baseEvaluation.leg2EffectiveDepartureIso, trip.leg2.scheduledDepartureIso)
      : null;

  // Yellow uncertainty state: "Train may be late by a little time"
  const isSlightlyUncertain = useMemo(() => {
    if (!trip || !baseEvaluation || !hasLiveForTrip) return false;
    if (baseEvaluation.riskLevel === 'MISSED_LIKELY') return false;

    const hasMixedSlackWindow =
      baseEvaluation.optimisticSlackMinutes > trip.alertThresholdMinutes &&
      baseEvaluation.conservativeSlackMinutes <= trip.alertThresholdMinutes;
    const hasUncertainObservation =
      baseEvaluation.leg1ObservationState === 'delayed/stale' ||
      baseEvaluation.leg1ObservationState === 'predicted' ||
      baseEvaluation.leg1Provenance.confidenceScore < 0.75;
    const hasMinorReportedDelay =
      leg1ObservedDelay !== null && leg1ObservedDelay > 0 && leg1ObservedDelay <= 15;

    return (
      baseEvaluation.riskLevel === 'AT_RISK' ||
      hasMixedSlackWindow ||
      hasUncertainObservation ||
      hasMinorReportedDelay
    );
  }, [trip, baseEvaluation, hasLiveForTrip, leg1ObservedDelay]);

  const dynamicPolicy = useMemo(() => {
    if (!trip || !baseEvaluation || isLeg1AfterLeg2) return null;
    return deriveDynamicPolicy({
      trip,
      evaluation: baseEvaluation,
      station: interchangeMeta,
      leg1Observation: liveLeg1Observation,
      leg2Observation: liveLeg2Observation,
      leg1Snapshot: liveLeg1Snapshot,
      leg2Snapshot: liveLeg2Snapshot,
      fallbackOptions: baseFallbackOptions,
      nowIso,
    });
  }, [
    trip,
    baseEvaluation,
    isLeg1AfterLeg2,
    interchangeMeta,
    liveLeg1Observation,
    liveLeg2Observation,
    liveLeg1Snapshot,
    liveLeg2Snapshot,
    baseFallbackOptions,
    nowIso,
  ]);

  const effectiveTrip: Trip | null = useMemo(() => {
    if (!trip || !dynamicPolicy) return trip;
    return {
      ...trip,
      minTransferMinutes: dynamicPolicy.transferMinutes,
      alertThresholdMinutes: dynamicPolicy.thresholdMinutes,
    };
  }, [trip, dynamicPolicy]);

  const computedActiveEval = useMemo(() => {
    if (!effectiveTrip || isLeg1AfterLeg2) return null;
    return evaluateConnection(effectiveTrip, liveLeg1Observation, liveLeg2Observation, { nowIso });
  }, [effectiveTrip, isLeg1AfterLeg2, liveLeg1Observation, liveLeg2Observation, nowIso]);

  const activeEval = offlinePackForTrip ? offlinePackForTrip.latestEvaluation : computedActiveEval;
  const activeFallbacks = offlinePackForTrip
    ? offlinePackForTrip.fallbackOptions
    : fallbackOptions;
  const activeTrip = offlinePackForTrip ? offlinePackForTrip.trip : (effectiveTrip ?? trip);

  const verdictTone: 'safe' | 'warn' | 'danger' | 'info' = useMemo(() => {
    if (isLeg1AfterLeg2) return 'danger';
    if (!activeEval || !hasLiveForTrip) return 'info';
    if (activeEval.riskLevel === 'MISSED_LIKELY') return 'danger';
    if (isSlightlyUncertain) return 'warn';
    if (activeEval.riskLevel === 'SAFE') return 'safe';
    return 'info';
  }, [isLeg1AfterLeg2, activeEval, hasLiveForTrip, isSlightlyUncertain]);

  const isConfirmedSafe = Boolean(
    activeEval && hasLiveForTrip && activeEval.riskLevel === 'SAFE' && !isSlightlyUncertain
  );

  const [showSecuredBanner, setShowSecuredBanner] = useState(false);

  // Fire Reanimated dual-side celebration burst once on transition from non-safe to confirmed SAFE, only in Timing view
  useEffect(() => {
    if (isFetchingLive || isLeg1AfterLeg2 || !activeEval || !hasLiveForTrip) {
      setShowSecuredBanner(false);
      return;
    }
    if (isConfirmedSafe) {
      setShowSecuredBanner(true);
      if (activeView !== 'timing') return;
      if (lastVerdictStateRef.current !== 'safe') {
        celebrationRef.current?.fire();
        if (Platform.OS !== 'web') {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        }
      }
      lastVerdictStateRef.current = 'safe';
    } else {
      setShowSecuredBanner(false);
      lastVerdictStateRef.current = 'non_safe';
    }
  }, [
    activeView,
    isFetchingLive,
    isLeg1AfterLeg2,
    activeEval,
    hasLiveForTrip,
    isConfirmedSafe,
    liveRefreshTick,
  ]);

  // Incorrect order screen shake + dual 0.5s red background flash inside 1.5s window
  const incorrectOrderKey =
    isLeg1AfterLeg2 && trip
      ? `${trip.tripId}#${trip.leg1.trainNumber}#${trip.leg2.trainNumber}#${trip.leg1.scheduledDepartureIso}#${trip.leg2.scheduledDepartureIso}`
      : '';

  useEffect(() => {
    if (!incorrectOrderKey) {
      lastIncorrectOrderKeyRef.current = '';
      shakeX.set(0);
      shakeRotate.set(0);
      flashOpacity.set(0);
      return;
    }
    if (incorrectOrderKey === lastIncorrectOrderKeyRef.current) return;
    lastIncorrectOrderKeyRef.current = incorrectOrderKey;

    if (Platform.OS !== 'web') {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    }

    if (reducedMotion) return;
    void AccessibilityInfo.isReduceMotionEnabled().then((isReduced) => {
      if (isReduced) return;
      shakeX.set(
        withSequence(
          withTiming(-9, { duration: 60 }),
          withTiming(9, { duration: 65 }),
          withTiming(-7, { duration: 65 }),
          withTiming(7, { duration: 65 }),
          withTiming(-5, { duration: 65 }),
          withTiming(4, { duration: 65 }),
          withTiming(-2, { duration: 65 }),
          withTiming(0, { duration: 70 })
        )
      );
      shakeRotate.set(
        withSequence(
          withTiming(-0.55, { duration: 60 }),
          withTiming(0.55, { duration: 65 }),
          withTiming(-0.4, { duration: 65 }),
          withTiming(0.4, { duration: 65 }),
          withTiming(-0.25, { duration: 65 }),
          withTiming(0.2, { duration: 65 }),
          withTiming(0, { duration: 135 })
        )
      );
      // Two 0.5s red background flashes across a 1.5s (1500ms) window
      flashOpacity.set(
        withSequence(
          withTiming(0.75, { duration: 120, easing: Easing.bezier(0.23, 1, 0.32, 1) }),
          withDelay(260, withTiming(0, { duration: 120 })), // 500ms flash #1
          withDelay(
            250,
            withSequence(
              withTiming(0.75, { duration: 120, easing: Easing.bezier(0.23, 1, 0.32, 1) }),
              withDelay(260, withTiming(0, { duration: 120 })) // 500ms flash #2
            )
          )
        )
      );
    });
  }, [incorrectOrderKey, reducedMotion, shakeX, shakeRotate, flashOpacity]);

  const tripAlertKey = trip
    ? `${trip.tripId}#${trip.leg1.trainNumber}#${trip.leg2.trainNumber}`
    : '';

  useEffect(() => {
    let active = true;
    if (!tripAlertKey) {
      dynamicAlertStateRef.current = null;
      return;
    }
    void loadTripAlertState(tripAlertKey).then((saved) => {
      if (active) dynamicAlertStateRef.current = saved;
    });
    return () => {
      active = false;
    };
  }, [tripAlertKey]);

  const appendAlertHistory = (entry: AlertHistoryEntry) => {
    setAlertHistory((prev) => {
      const next = [entry, ...prev].slice(0, 12);
      void saveAlertHistory(next);
      return next;
    });
  };

  const handleEvaluateAlertNow = () => {
    if (!effectiveTrip || !activeEval || !dynamicPolicy || !hasLiveForTrip) return;
    const result = evaluateDynamicAlert({
      trip: effectiveTrip,
      evaluation: activeEval,
      policy: dynamicPolicy,
      fallbackOptions,
      state: dynamicAlertStateRef.current,
      nowIso,
    });
    dynamicAlertStateRef.current = result.nextState;
    if (tripAlertKey) {
      void saveTripAlertState(tripAlertKey, result.nextState);
    }

    const copy = buildConnectionAlertCopy({
      trip: effectiveTrip,
      evaluation: activeEval,
      policy: dynamicPolicy,
      alertType: result.alertType,
      triggerReason: result.triggerReason,
      nextFallback: fallbackOptions[0] ?? null,
      leg1DelayMinutes: leg1ObservedDelay,
    });
    const entryId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    appendAlertHistory({
      id: entryId,
      timestampIso: nowIso,
      tripId: effectiveTrip.tripId,
      shouldNotify: result.shouldNotify,
      alertType: result.alertType,
      riskLevel: result.status,
      body: copy.body,
      triggerReason: result.triggerReason,
      suppressedReason: result.suppressedReason,
      source: 'manual',
      channelLabel: 'Mobile app',
      thresholdMinutes: dynamicPolicy.thresholdMinutes,
      transferMinutes: dynamicPolicy.transferMinutes,
    });
    if (result.shouldNotify) {
      setActiveInAppAlert({
        id: entryId,
        tone:
          result.status === 'MISSED_LIKELY' || activeEval.conservativeSlackMinutes < 0
            ? 'danger'
            : 'warn',
        message: copy.toastMessage,
      });
      setDismissedInAppAlertId(null);
    }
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
      channelLabel: 'Mobile app',
      thresholdMinutes: dynamicPolicy.thresholdMinutes,
      transferMinutes: dynamicPolicy.transferMinutes,
    });
    const tone: 'danger' | 'warn' =
      result.status === 'MISSED_LIKELY' || activeEval.conservativeSlackMinutes < 0
        ? 'danger'
        : 'warn';
    setActiveInAppAlert({ id: entryId, tone, message: copy.toastMessage });
    setDismissedInAppAlertId(null);
    setAlertStatusMessage('Alert shown in the app.');
    void Haptics.notificationAsync(
      tone === 'danger'
        ? Haptics.NotificationFeedbackType.Error
        : Haptics.NotificationFeedbackType.Warning
    ).catch(() => undefined);
  };

  const autoAlertSignal = useMemo(() => {
    if (
      !trip ||
      !activeEval ||
      !dynamicPolicy ||
      !hasLiveForTrip ||
      isLeg1AfterLeg2 ||
      isNetworkOffline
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
    ].join('#');
  }, [
    trip,
    activeEval,
    dynamicPolicy,
    hasLiveForTrip,
    isLeg1AfterLeg2,
    isNetworkOffline,
    tripAlertKey,
    liveLeg1Observation,
    liveLeg2Observation,
    lastConnectedAt,
    activeFallbacks,
  ]);

  useEffect(() => {
    if (
      !autoAlertSignal ||
      !trip ||
      !activeEval ||
      !dynamicPolicy ||
      !hasLiveForTrip ||
      isLeg1AfterLeg2 ||
      isNetworkOffline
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
    if (tripAlertKey) void saveTripAlertState(tripAlertKey, result.nextState);

    if (result.shouldNotify) {
      lastAutoSuppressedLogRef.current = '';
      deliverDynamicAlert(result, 'auto');
      return;
    }

    if (
      result.status === 'AT_RISK' ||
      result.status === 'MISSED_LIKELY' ||
      result.status === 'TIMETABLE_ONLY'
    ) {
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
          channelLabel: 'Mobile app',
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
    isNetworkOffline,
    tripAlertKey,
    leg1ObservedDelay,
  ]);

  // Re-check server health when connectivity returns
  useEffect(() => {
    if (isNetworkOffline) return;
    let active = true;
    void checkServerHealth().then((res) => {
      if (!active) return;
      const ok = Boolean(res.ok);
      setServerHealthy(ok);
      setBackendCatalogAvailability(ok);
    });
    return () => {
      active = false;
    };
  }, [isNetworkOffline]);

  // Create or refresh the server trip pack ONLY after Search is committed
  useEffect(() => {
    if (!isSearchCommitted || !trip || isLeg1AfterLeg2 || isNetworkOffline || serverHealthy !== true) return;
    const syncKey = `${trip.tripId}#${trip.minTransferMinutes}#${trip.alertThresholdMinutes}#${trip.leg1.trainNumber}#${trip.leg2.trainNumber}#${trip.travelDate}`;
    if (serverSyncKeyRef.current === syncKey) return;
    serverSyncKeyRef.current = syncKey;

    let active = true;
    void createServerTrip({
      origin: trip.origin,
      interchange: trip.interchange,
      destination: trip.destination,
      travelDate: trip.travelDate,
      leg1TrainNumber: trip.leg1.trainNumber,
      leg2TrainNumber: trip.leg2.trainNumber,
      leg1DepartureIso: trip.leg1.scheduledDepartureIso,
      leg1ArrivalIso: trip.leg1.scheduledArrivalIso,
      leg2DepartureIso: trip.leg2.scheduledDepartureIso,
      leg2ArrivalIso: trip.leg2.scheduledArrivalIso,
      minTransferMinutes: trip.minTransferMinutes,
      alertThresholdMinutes: trip.alertThresholdMinutes,
    })
      .then(async (res) => {
        if (!active || !res?.pack) return;
        setServerPack(res.pack);
        setServerHealthy(true);
        setSmsEnabled(Boolean(res.pack.notificationState?.enabled));
        await saveLastTripPack(res.pack);
      })
      .catch(() => {
        if (active) {
          serverSyncKeyRef.current = '';
          setServerHealthy(false);
        }
      });

    return () => {
      active = false;
    };
  }, [isSearchCommitted, trip, isLeg1AfterLeg2, isNetworkOffline, serverHealthy]);

  // Persist the current evaluation as an offline journey pack
  useEffect(() => {
    if (!trip || !evaluation || !interchangeMeta) return;
    void saveJourneyPackOffline({
      packVersion: 'mobile-offline-v1',
      generatedAtIso: nowIso,
      trip,
      interchangeStation: interchangeMeta,
      latestEvaluation: evaluation,
      fallbackOptions,
      timetableVersion: 'datameet-bundled',
    }).then(() => {
      void loadJourneyPackOffline(trip.tripId).then((saved) => {
        if (saved) setCachedPack(saved);
      });
    });
  }, [trip, evaluation, interchangeMeta, fallbackOptions, nowIso]);

  const flushPendingActions = async () => {
    const actions = await loadPendingActions();
    if (actions.length === 0) return;
    let remaining = actions;
    for (const action of actions) {
      try {
        if (action.type === 'sms_opt_in') {
          await optInSms(action.tripId, action.phoneE164);
        } else if (action.type === 'sms_opt_out') {
          await optOutSms(action.tripId);
        } else if (action.type === 'complete_trip') {
          await completeServerTrip(action.tripId);
        }
        remaining = await clearAction(action);
      } catch {
        // Keep the action queued for a later retry
      }
    }
    setPendingActions(remaining);
  };

  useEffect(() => {
    if (serverHealthy !== true || isNetworkOffline) return;
    void flushPendingActions();
  }, [serverHealthy, isNetworkOffline]);

  const handleSaveSms = async () => {
    if (!serverPack?.trip?.tripId) {
      setSmsMessage('Start a trip first so the server can send SMS alerts.');
      return;
    }
    const trimmed = phone.trim();
    if (!/^\+[1-9]\d{7,14}$/.test(trimmed)) {
      setSmsMessage('Enter a valid E.164 number, e.g. +919876543210.');
      return;
    }
    setSmsBusy(true);
    setSmsMessage(null);
    if (rememberPhone) await setRememberedPhone(trimmed);
    else await setRememberedPhone('');
    if (isNetworkOffline) {
      const next = await enqueueAction({
        type: 'sms_opt_in',
        tripId: serverPack.trip.tripId,
        phoneE164: trimmed,
      });
      setPendingActions(next);
      setSmsBusy(false);
      setSmsMessage('Offline. SMS opt-in queued and will sync when back online.');
      return;
    }
    try {
      const res = await optInSms(serverPack.trip.tripId, trimmed);
      setSmsEnabled(true);
      if (res.pack) {
        setServerPack(res.pack);
        await saveLastTripPack(res.pack);
      }
      setSmsMessage('Server SMS alerts enabled for this trip.');
    } catch {
      const next = await enqueueAction({
        type: 'sms_opt_in',
        tripId: serverPack.trip.tripId,
        phoneE164: trimmed,
      });
      setPendingActions(next);
      setSmsMessage('Server unreachable. SMS opt-in queued and will sync when back online.');
    } finally {
      setSmsBusy(false);
    }
  };

  const handleToggleSms = async (nextEnabled: boolean) => {
    if (!serverPack?.trip?.tripId) return;
    setSmsEnabled(nextEnabled);
    if (nextEnabled) {
      if (!phone.trim()) {
        setSmsMessage('Add your mobile number and save to receive server SMS alerts.');
      }
      return;
    }
    if (isNetworkOffline) {
      const next = await enqueueAction({ type: 'sms_opt_out', tripId: serverPack.trip.tripId });
      setPendingActions(next);
      setSmsMessage('Offline: SMS opt-out queued and will sync when online.');
      return;
    }
    setSmsBusy(true);
    try {
      await optOutSms(serverPack.trip.tripId);
      setSmsMessage('Offline SMS alerts disabled for this trip. Server contact removed.');
    } catch {
      const next = await enqueueAction({ type: 'sms_opt_out', tripId: serverPack.trip.tripId });
      setPendingActions(next);
      setSmsMessage('Server unreachable. SMS opt-out queued and will sync when back online.');
    } finally {
      setSmsBusy(false);
    }
  };

  const handleEndServerTrip = async () => {
    if (!serverPack?.trip?.tripId) return;
    const tripId = serverPack.trip.tripId;
    await clearLastTripPack();
    if (isNetworkOffline) {
      const next = await enqueueAction({ type: 'complete_trip', tripId });
      setPendingActions(next);
      setServerPack(null);
      setSmsEnabled(false);
      setSmsMessage('Offline: trip end queued. Server records will be deleted when online.');
      return;
    }
    try {
      await completeServerTrip(tripId);
      setServerPack(null);
      setSmsEnabled(false);
      setSmsMessage('Trip ended. Server-side trip and contact records deleted.');
    } catch {
      const next = await enqueueAction({ type: 'complete_trip', tripId });
      setPendingActions(next);
      setSmsMessage('Server unreachable. End-trip queued and will sync when back online.');
    }
  };

  const handleSendTestAlert = () => {
    const entryId = `${Date.now()}-test`;
    setActiveInAppAlert({
      id: entryId,
      tone: 'warn',
      message: 'Test alert: in-app alerts and haptics are working on this device.',
    });
    setDismissedInAppAlertId(null);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
      () => undefined
    );
  };

  const handleForgetPhone = async () => {
    setPhone('');
    setRememberPhone(false);
    await setRememberedPhone('');
    setSmsMessage('Saved phone number forgotten on this device.');
  };

  const handleToggleTheme = () => {
    toggleTheme();
  };

  const routeStopCodes = useMemo(() => {
    const codes: string[] = [];
    if (staticLeg1Schedule?.stops) {
      for (const s of staticLeg1Schedule.stops) {
        if (s.stationCode) codes.push(s.stationCode);
      }
    }
    if (staticLeg2Schedule?.stops) {
      for (const s of staticLeg2Schedule.stops) {
        if (s.stationCode) codes.push(s.stationCode);
      }
    }
    if (origin) codes.push(origin);
    if (interchange) codes.push(interchange);
    if (destination) codes.push(destination);
    return Array.from(new Set(codes));
  }, [staticLeg1Schedule, staticLeg2Schedule, origin, interchange, destination]);

  const runCellPoll = async (opts?: { manual?: boolean; requestPerms?: boolean }) => {
    if (isCellPollingRef.current) return;
    isCellPollingRef.current = true;
    setIsScanningCell(true);
    try {
      if (opts?.requestPerms && Platform.OS === 'android') {
        const perm = await requestCellLocationPermission();
        setCellPermissionDenied(perm !== 'granted');
      }
      const update = await performCellTowerPoll({
        previousStationCode: lastResolvedCellStationRef.current,
        previousCellId: lastCellIdRef.current,
        routeStopCodes,
      });
      setCellPermissionDenied(Boolean(update.permissionDenied));
      if (update.resolvedStationCode) {
        lastResolvedCellStationRef.current = update.resolvedStationCode;
      }
      if (update.cellId !== null) {
        lastCellIdRef.current = update.cellId;
      }
      if (update.routePositionUpdated && update.resolvedStationCode) {
        setCellPositionOverride({
          stationCode: update.resolvedStationCode,
          capturedAtIso: update.capturedAtIso,
        });
      }
      const cutoffMs = Date.now() - 5 * 60_000;
      setCellUpdates((prev) =>
        [update, ...prev]
          .filter((item) => {
            const ts = Date.parse(item.capturedAtIso);
            return !Number.isFinite(ts) || ts >= cutoffMs;
          })
          .slice(0, 5)
      );
      setNowTickMs(Date.now());
      if (!opts?.manual) {
        setUnreadCellCount((c) => Math.min(99, c + 1));
      }
      setSecondsUntilNextScan(60);
    } finally {
      isCellPollingRef.current = false;
      setIsScanningCell(false);
    }
  };

  // Request cellular/location permissions once on Android launch and perform initial scan
  useEffect(() => {
    if (Platform.OS === 'android') {
      void runCellPoll({ manual: true, requestPerms: true });
    }
  }, []);

  // 1-minute cellular tower tracking loop + 1s countdown + AppState foreground refresh
  useEffect(() => {
    const pollId = setInterval(() => {
      void runCellPoll();
    }, 60_000);
    const countdownId = setInterval(() => {
      setSecondsUntilNextScan((sec) => (sec <= 1 ? 60 : sec - 1));
    }, 1000);
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        setNowTickMs(Date.now());
        void runCellPoll({ manual: false });
      }
    });
    return () => {
      clearInterval(pollId);
      clearInterval(countdownId);
      sub.remove();
    };
  }, [routeStopCodes]);

  const handleCheckFallbackLive = async (trainNumber: string) => {
    if (isNetworkOffline || !hasLiveFeedSource(liveConfig) || checkingFallbackTrain) return;
    setCheckingFallbackTrain(trainNumber);
    try {
      const obs = await fetchLiveTrainObservation(
        { trainNumber, travelDate },
        liveConfig,
        { forceRefresh: true }
      );
      const connectedIso = new Date().toISOString();
      setIsNetworkOffline(false);
      setConnectionLost(false);
      setDismissedConnectionToast(false);
      setDismissedOfflineToast(false);
      setLastConnectedAt(connectedIso);
      await saveLastConnectedAt(connectedIso);
      setNowTickMs(Date.parse(connectedIso));
      setLiveObservationsByKey((prev) => {
        const merged = { ...prev, [`${trainNumber}#${travelDate}`]: obs };
        void saveCachedLiveObservations(merged);
        return merged;
      });
    } catch (err) {
      console.error('[TransferIQ Fallback Live]', err);
      const online = await checkInternetConnectivity();
      setIsNetworkOffline(!online);
      setConnectionLost(true);
      setDismissedConnectionToast(false);
      if (!online) setDismissedOfflineToast(false);
    } finally {
      setCheckingFallbackTrain(null);
    }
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
    lastVerdictStateRef.current = 'none';
    shakeX.set(0);
    shakeRotate.set(0);
    flashOpacity.set(0);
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
      return 'Enter both trains to monitor your connection.';
    }
    if (isLeg1AfterLeg2) return 'Check train order to monitor connection.';
    if (dynamicRiskStatus === 'MISSED_LIKELY') {
      return 'Likely missed — check later trains below.';
    }
    if (dynamicRiskStatus === 'AT_RISK') {
      return `Connection at risk — spare time under ${dynamicPolicy.thresholdMinutes}m limit.`;
    }
    return `Watching automatically — threshold ${dynamicPolicy.thresholdMinutes}m spare.`;
  })();

  const toasts: ToastItem[] = [];
  if ((connectionLost || isNetworkOffline) && !dismissedConnectionToast) {
    toasts.push({
      id: 'db-connection-lost',
      message: 'Database Connection Lost.',
      tone: 'danger',
      accessibilityLabel: 'Dismiss database connection lost alert',
      onDismiss: () => setDismissedConnectionToast(true),
    });
  }
  if ((isNetworkOffline || connectionLost) && !dismissedOfflineToast && isNetworkOffline) {
    toasts.push({
      id: 'you-are-offline',
      message: 'You are offline',
      tone: 'danger',
      accessibilityLabel: 'Dismiss offline alert',
      onDismiss: () => setDismissedOfflineToast(true),
    });
  }
  if (
    activeInAppAlert &&
    dismissedInAppAlertId !== activeInAppAlert.id &&
    !isFetchingLive &&
    !isLeg1AfterLeg2
  ) {
    toasts.push({
      id: activeInAppAlert.id,
      message: activeInAppAlert.message,
      tone: activeInAppAlert.tone,
      accessibilityLabel: 'Dismiss connection risk alert',
      onDismiss: () => setDismissedInAppAlertId(activeInAppAlert.id),
    });
  }

  const lastConnectedText = formatLastConnectedLabel(lastConnectedAt, nowTickMs);
  const isConnectionThreatened = Boolean(
    activeEval &&
      hasLiveForTrip &&
      (activeEval.riskLevel === 'AT_RISK' ||
        activeEval.riskLevel === 'MISSED_LIKELY' ||
        isSlightlyUncertain)
  );

  const heroColorBlockBg =
    verdictTone === 'danger'
      ? palette.crimson
      : verdictTone === 'warn'
        ? palette.amber
        : verdictTone === 'safe'
          ? palette.emerald
          : palette.skySoft;
  const heroColorBlockInk = verdictTone === 'danger' ? palette.crimsonInk : '#111111';

  const getStationDisplay = (code: string) => {
    if (!code) return '';
    const found = fullCatalog?.stations.find((s) => s.code === code);
    return found ? `${found.code} — ${found.name}` : code;
  };

  const getTrainDisplay = (code: string) => {
    if (!code) return '';
    const found = fullCatalog?.trains.find((t) => t.trainNumber === code);
    return found ? `${found.trainNumber} — ${found.trainName}` : code;
  };

  const travelDateOptions = useMemo<InlineDropdownOption[]>(() => {
    const baseMs = Date.parse(`${todayDateStr}T00:00:00+05:30`);
    const list: InlineDropdownOption[] = [];
    for (let d = 0; d < 14; d += 1) {
      const iso = new Date(baseMs + d * 86_400_000).toISOString().slice(0, 10);
      list.push({
        code: iso,
        title: formatDisplayDate(iso, todayDateStr),
        subtitle: d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : undefined,
      });
    }
    return list;
  }, [todayDateStr]);

  const isInitialReady = minLoaderElapsed && !isLoadingCatalog && isHydrated;

  return (
    <View style={[styles.screenRoot, { backgroundColor: palette.bg }]}>
      <StatusBar style={theme === 'dark' ? 'light' : 'dark'} />
      <DottedBackdrop palette={palette} />
      <LoaderScreen visible={!isInitialReady} palette={palette} />

      {/* Red flash background layer during incorrect-order screen shake */}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.redFlashLayer,
          { backgroundColor: palette.crimson },
          flashAnimStyle,
        ]}
      />

      {/* Red/amber rounded toast stack */}
      <ConnectionToastStack
        palette={palette}
        toasts={toasts}
        topOffset={Math.max(insets.top, 12)}
      />

      {/* Single Parent ScrollView with Sticky Control Bar at index 1 */}
      <ScrollView
        style={styles.scrollView}
        stickyHeaderIndices={[1]}
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: insets.bottom + spacing.xxl },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={isFetchingLive}
            onRefresh={() => {
              if (!areAllTrainIdentitiesReady) return;
              clearLiveApiCache();
              lastVerdictStateRef.current = 'none';
              setCommittedSearchKey(currentSearchKey);
              setLiveRefreshTick((t) => t + 1);
            }}
            tintColor={palette.ink}
          />
        }
      >
        {/* Child 0: Top TRANSFERIQ Navbar Card (scrolls up naturally) */}
        <View style={[styles.topNavbarWrap, { paddingTop: insets.top + spacing.sm }]}>
          <BrutalCard palette={palette} shadowSize="sm" contentStyle={styles.topbarInner}>
            <View style={styles.brandGroup}>
              <View style={styles.brandRow}>
                <Text style={[styles.brandTitle, { color: palette.ink }]}>TRANSFERIQ</Text>
                <BrutalBadge
                  palette={palette}
                  label={
                    isNetworkOffline
                      ? '■ OFFLINE'
                      : connectionLost
                        ? '■ LOST'
                        : isFetchingLive
                          ? '■ SYNCING'
                          : '■ LIVE'
                  }
                  tone={isNetworkOffline || connectionLost ? 'danger' : 'safe'}
                />
                <Text selectable style={[styles.lastConnectedPill, { color: palette.muted }]}>
                  {lastConnectedText}
                </Text>
              </View>
              <Text style={[styles.brandSubtitle, { color: palette.muted }]} numberOfLines={2}>
                {"Check whether you'll make your train change — and get alerted if you won't."}
              </Text>
            </View>
          </BrutalCard>
        </View>

        {/* Child 1 (Sticky): Details | Timing | Dark/Light | Bell */}
        <View
          style={[
            styles.stickyControlOuter,
            {
              backgroundColor: palette.bg,
              paddingTop: Math.max(insets.top, spacing.xs),
              borderBottomColor: palette.border,
            },
          ]}
        >
          <View
            style={[
              styles.stickySubBar,
              {
                backgroundColor: palette.surface,
                borderColor: palette.border,
                shadowColor: palette.shadow,
              },
            ]}
          >
            <Pressable
              accessibilityRole="tab"
              accessibilityState={{ selected: activeView === 'details' }}
              accessibilityLabel="Details view: Trip planner, later trains, and alerts"
              onPress={() => setActiveView('details')}
              style={[
                styles.subBarBtn,
                {
                  backgroundColor: activeView === 'details' ? palette.amber : palette.surface,
                  borderRightColor: palette.border,
                },
              ]}
            >
              <Text
                numberOfLines={1}
                style={[
                  styles.subBarBtnText,
                  { color: activeView === 'details' ? palette.amberInk : palette.ink },
                ]}
              >
                Details
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="tab"
              accessibilityState={{ selected: activeView === 'timing' }}
              accessibilityLabel="Timing view: Slack time and route tracker"
              onPress={() => setActiveView('timing')}
              style={[
                styles.subBarBtn,
                {
                  backgroundColor: activeView === 'timing' ? palette.amber : palette.surface,
                  borderRightColor: palette.border,
                },
              ]}
            >
              <Text
                numberOfLines={1}
                style={[
                  styles.subBarBtnText,
                  { color: activeView === 'timing' ? palette.amberInk : palette.ink },
                ]}
              >
                Timing
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Switch to ${theme === 'dark' ? 'Light' : 'Dark'} theme`}
              onPress={toggleTheme}
              style={[
                styles.subBarBtn,
                {
                  backgroundColor: palette.surfaceTint,
                  borderRightColor: palette.border,
                },
              ]}
            >
              <View style={styles.themeBtnInner}>
                {theme === 'dark' ? (
                  <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                    <Circle cx={12} cy={12} r={4.5} stroke={palette.ink} strokeWidth={2.2} />
                    <Line x1={12} y1={2} x2={12} y2={4.5} stroke={palette.ink} strokeWidth={2.2} />
                    <Line x1={12} y1={19.5} x2={12} y2={22} stroke={palette.ink} strokeWidth={2.2} />
                    <Line x1={2} y1={12} x2={4.5} y2={12} stroke={palette.ink} strokeWidth={2.2} />
                    <Line x1={19.5} y1={12} x2={22} y2={12} stroke={palette.ink} strokeWidth={2.2} />
                    <Line x1={4.9} y1={4.9} x2={6.7} y2={6.7} stroke={palette.ink} strokeWidth={2.2} />
                    <Line x1={17.3} y1={17.3} x2={19.1} y2={19.1} stroke={palette.ink} strokeWidth={2.2} />
                    <Line x1={17.3} y1={6.7} x2={19.1} y2={4.9} stroke={palette.ink} strokeWidth={2.2} />
                    <Line x1={4.9} y1={19.1} x2={6.7} y2={17.3} stroke={palette.ink} strokeWidth={2.2} />
                  </Svg>
                ) : (
                  <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                    <Path
                      d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"
                      stroke={palette.ink}
                      strokeWidth={2.2}
                    />
                  </Svg>
                )}
                <Text numberOfLines={1} style={[styles.subBarBtnText, { color: palette.ink }]}>
                  {theme === 'dark' ? 'Light' : 'Dark'}
                </Text>
              </View>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Cell tower notifications, ${unreadCellCount} unread`}
              onPress={() => {
                setUnreadCellCount(0);
                setCellFeedVisible(true);
              }}
              style={[
                styles.subBarBellBtn,
                {
                  backgroundColor: cellFeedVisible ? palette.amber : palette.surfaceTint,
                },
              ]}
            >
              <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
                <Path
                  d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"
                  stroke={cellFeedVisible ? '#111111' : palette.ink}
                  strokeWidth={2.2}
                />
                <Path
                  d="M13.73 21a2 2 0 0 1-3.46 0"
                  stroke={cellFeedVisible ? '#111111' : palette.ink}
                  strokeWidth={2.2}
                />
              </Svg>
              {unreadCellCount > 0 && (
                <View
                  style={[
                    styles.bellBadge,
                    { backgroundColor: palette.crimson, borderColor: palette.border },
                  ]}
                >
                  <Text style={styles.bellBadgeText}>
                    {unreadCellCount > 9 ? '9+' : String(unreadCellCount)}
                  </Text>
                </View>
              )}
            </Pressable>
          </View>
        </View>

        {/* Child 2: Main Content Column */}
        <Animated.View style={[styles.mainColumn, shakeAnimStyle]}>
          {Boolean(catalogError) && (
            <View
              accessibilityRole="alert"
              style={[
                styles.errorBanner,
                { backgroundColor: palette.crimsonSoft, borderColor: palette.border },
              ]}
            >
              <Text selectable style={styles.errorBannerText}>
                {catalogError}
              </Text>
            </View>
          )}

          {activeView === 'details' && (
            <>
              {/* Plan Your Trip Card */}
              <BrutalCard palette={palette}>
            <View
              style={[
                styles.cardHeaderStrip,
                { backgroundColor: palette.mint, borderBottomColor: palette.border },
              ]}
            >
              <Text style={[styles.cardHeaderTitle, { color: '#111111' }]}>Plan your trip</Text>
              <View style={styles.controlsRow}>
                {Boolean(origin || interchange || destination || leg1TrainNo || leg2TrainNo) && (
                  <BrutalButton
                    palette={palette}
                    label="Clear"
                    variant="toolbar"
                    size="sm"
                    accessibilityLabel="Clear selected route and trains"
                    onPress={handleClearRoute}
                  />
                )}
                <BrutalBadge
                  palette={palette}
                  label={
                    fullCatalog
                      ? `${fullCatalog.stations.length.toLocaleString()} stations`
                      : 'Loading…'
                  }
                  tone="neutral"
                  mono
                />
              </View>
            </View>

            <View style={styles.cardBody}>
              {(isLoadingCatalog || isLoadingShards) && <SkeletonCard palette={palette} />}

              {hasRouteConflict && (
                <View
                  style={[
                    styles.inlineBanner,
                    { backgroundColor: palette.amberSoft, borderColor: palette.border },
                  ]}
                >
                  <Text selectable style={styles.inlineBannerText}>
                    Start, change station, destination, and both trains must be different.
                  </Text>
                </View>
              )}

              {isLeg1AfterLeg2 && trip && (
                <View
                  accessibilityRole="alert"
                  style={[
                    styles.inlineBanner,
                    { backgroundColor: palette.crimsonSoft, borderColor: palette.border },
                  ]}
                >
                  <Text selectable style={styles.inlineBannerText}>
                    Your first train arrives after your second train leaves (
                    {formatIstTime(trip.leg1.scheduledArrivalIso)} vs{' '}
                    {formatIstTime(trip.leg2.scheduledDepartureIso)}). Choose an earlier first
                    train or a later second train.
                  </Text>
                </View>
              )}

              <Text style={[styles.groupLegend, { color: palette.muted, borderBottomColor: palette.border }]}>
                1. ROUTE &amp; DATE
              </Text>

              <InlineDropdownField
                label="Start station"
                valueText={getStationDisplay(origin)}
                placeholder="Choose start station (e.g. NDLS)"
                options={stationPickerOptions}
                selectedCode={origin}
                isOpen={openDropdown === 'origin'}
                searchable
                searchPlaceholder="Type code or city (e.g. NDLS, Delhi)…"
                emptyMessage="No stations loaded."
                invalid={Boolean(
                  (origin && interchange && origin === interchange) ||
                    (origin && destination && origin === destination)
                )}
                palette={palette}
                accessibilityLabel="Select start station"
                onToggle={() =>
                  setOpenDropdown((curr) => (curr === 'origin' ? null : 'origin'))
                }
                onSelect={setOrigin}
                onClose={() => setOpenDropdown(null)}
              />

              <InlineDropdownField
                label="Change station"
                valueText={getStationDisplay(interchange)}
                placeholder="Choose change station (e.g. CNB)"
                options={stationPickerOptions}
                selectedCode={interchange}
                isOpen={openDropdown === 'interchange'}
                searchable
                searchPlaceholder="Type code or city (e.g. CNB, Kanpur)…"
                emptyMessage="No stations loaded."
                invalid={Boolean(
                  (origin && interchange && origin === interchange) ||
                    (interchange && destination && interchange === destination)
                )}
                palette={palette}
                accessibilityLabel="Select change station"
                onToggle={() =>
                  setOpenDropdown((curr) => (curr === 'interchange' ? null : 'interchange'))
                }
                onSelect={setInterchange}
                onClose={() => setOpenDropdown(null)}
              />

              <InlineDropdownField
                label="Destination station"
                valueText={getStationDisplay(destination)}
                placeholder="Choose destination (e.g. LKO)"
                options={stationPickerOptions}
                selectedCode={destination}
                isOpen={openDropdown === 'destination'}
                searchable
                searchPlaceholder="Type code or city (e.g. LKO, Lucknow)…"
                emptyMessage="No stations loaded."
                invalid={Boolean(
                  (interchange && destination && interchange === destination) ||
                    (origin && destination && origin === destination)
                )}
                palette={palette}
                accessibilityLabel="Select destination station"
                onToggle={() =>
                  setOpenDropdown((curr) => (curr === 'destination' ? null : 'destination'))
                }
                onSelect={setDestination}
                onClose={() => setOpenDropdown(null)}
              />

              <InlineDropdownField
                label="Travel date"
                valueText={formatDisplayDate(travelDate, todayDateStr)}
                placeholder="Select travel date"
                options={travelDateOptions}
                selectedCode={travelDate}
                isOpen={openDropdown === 'travelDate'}
                palette={palette}
                accessibilityLabel="Select travel date"
                onToggle={() =>
                  setOpenDropdown((curr) => (curr === 'travelDate' ? null : 'travelDate'))
                }
                onSelect={setTravelDate}
                onClose={() => setOpenDropdown(null)}
              />

              <View style={[styles.groupLegendRow, { borderBottomColor: palette.border }]}>
                <Text style={[styles.groupLegendText, { color: palette.muted }]}>
                  2. TRAINS &amp; TIMES
                </Text>
                <BrutalButton
                  palette={palette}
                  label={isFetchingLive ? 'Searching…' : 'Search'}
                  variant="toolbar"
                  size="sm"
                  disabled={!areAllTrainIdentitiesReady || isFetchingLive}
                  accessibilityLabel="Search live train status"
                  onPress={() => {
                    if (!areAllTrainIdentitiesReady || isFetchingLive) return;
                    clearLiveApiCache();
                    lastVerdictStateRef.current = 'none';
                    setOpenDropdown(null);
                    setCommittedSearchKey(currentSearchKey);
                    setActiveView('timing');
                    setLiveRefreshTick((t) => t + 1);
                  }}
                />
              </View>

              <InlineDropdownField
                label="First train number"
                valueText={getTrainDisplay(leg1TrainNo)}
                placeholder={
                  isLoadingLeg1Corridor
                    ? 'Loading forward trains…'
                    : 'Choose first train (e.g. 12004)'
                }
                options={leg1PickerOptions}
                selectedCode={leg1TrainNo}
                isOpen={openDropdown === 'leg1'}
                isLoading={isLoadingLeg1Corridor}
                searchable
                searchPlaceholder="Type train no. or name (e.g. 12004, Shatabdi)…"
                emptyMessage={
                  isLoadingLeg1Corridor
                    ? 'Fetching latest trains…'
                    : origin && interchange && origin !== interchange
                      ? `No matching trains from ${origin} to ${interchange}.`
                      : origin
                        ? `No matching trains departing ${origin}.`
                        : 'No matching trains.'
                }
                invalid={Boolean(leg1TrainNo && leg2TrainNo && leg1TrainNo === leg2TrainNo)}
                palette={palette}
                accessibilityLabel="Select first train number"
                onToggle={() =>
                  setOpenDropdown((curr) => (curr === 'leg1' ? null : 'leg1'))
                }
                onSelect={setLeg1TrainNo}
                onClose={() => setOpenDropdown(null)}
              />

              <InlineDropdownField
                label="Second train number"
                valueText={getTrainDisplay(leg2TrainNo)}
                placeholder={
                  isLoadingLeg2Corridor
                    ? 'Loading forward trains…'
                    : 'Choose second train (e.g. 12420)'
                }
                options={leg2PickerOptions}
                selectedCode={leg2TrainNo}
                isOpen={openDropdown === 'leg2'}
                isLoading={isLoadingLeg2Corridor}
                searchable
                searchPlaceholder="Type train no. or name (e.g. 12420, Vande Bharat)…"
                emptyMessage={
                  isLoadingLeg2Corridor
                    ? 'Fetching latest trains…'
                    : interchange && destination && interchange !== destination
                      ? `No matching trains from ${interchange} to ${destination}.`
                      : interchange
                        ? `No matching trains departing ${interchange}.`
                        : 'No matching trains.'
                }
                invalid={Boolean(leg1TrainNo && leg2TrainNo && leg1TrainNo === leg2TrainNo)}
                palette={palette}
                accessibilityLabel="Select second train number"
                onToggle={() =>
                  setOpenDropdown((curr) => (curr === 'leg2' ? null : 'leg2'))
                }
                onSelect={setLeg2TrainNo}
                onClose={() => setOpenDropdown(null)}
              />

              <View style={styles.timesRow}>
                <View style={styles.timeCol}>
                  <PickerField
                    label="First train dep (IST)"
                    valueText={
                      leg1DepartureTime
                        ? `${leg1DepartureTime} IST`
                        : ''
                    }
                    placeholder="Select time"
                    palette={palette}
                    accessibilityLabel="Set first train departure time"
                    onPress={() => setActiveTimePicker('leg1')}
                  />
                </View>
                <View style={styles.timeCol}>
                  <PickerField
                    label="Second train dep (IST)"
                    valueText={
                      leg2DepartureTime
                        ? `${leg2DepartureTime} IST`
                        : ''
                    }
                    placeholder="Select time"
                    palette={palette}
                    accessibilityLabel="Set second train departure time"
                    onPress={() => setActiveTimePicker('leg2')}
                  />
                </View>
              </View>

              <DateTimePickerModal
                visible={activeTimePicker !== null}
                mode="time"
                value={activeTimePicker === 'leg2' ? leg2DepartureTime : leg1DepartureTime}
                todayDateStr={todayDateStr}
                palette={palette}
                title={
                  activeTimePicker === 'leg2'
                    ? 'Second train departure (IST)'
                    : 'First train departure (IST)'
                }
                onSelectTime={(next) => {
                  if (activeTimePicker === 'leg2') setLeg2DepartureTime(next);
                  else setLeg1DepartureTime(next);
                }}
                onClose={() => setActiveTimePicker(null)}
              />
            </View>
          </BrutalCard>
            </>
          )}

          {activeView === 'timing' && (
            <>
              {/* Hero Verdict Boarding Pass */}
              <BrutalCard palette={palette}>
            <View
              style={[
                styles.cardHeaderStrip,
                { backgroundColor: palette.surfaceTint, borderBottomColor: palette.border },
              ]}
            >
              <Text style={[styles.cardHeaderTitle, { color: palette.ink }]}>
                Will you make your connection?
              </Text>
              <View style={styles.controlsRow}>
                {trip && activeEval && hasLiveForTrip ? (
                  <>
                    {isSlightlyUncertain ? (
                      <BrutalBadge
                        palette={palette}
                        label="Train may be late by a little time"
                        tone="warn"
                      />
                    ) : (
                      <BrutalBadge
                        palette={palette}
                        label={formatRiskLabel(activeEval.riskLevel)}
                        tone={riskToTone(activeEval.riskLevel)}
                      />
                    )}
                    <BrutalBadge
                      palette={palette}
                      label={`Leg 1: ${formatDataStateLabel(activeEval.leg1ObservationState)}`}
                      tone={stateBadgeTone(activeEval.leg1ObservationState)}
                    />
                    <BrutalBadge
                      palette={palette}
                      label={`Leg 2: ${formatDataStateLabel(activeEval.leg2ObservationState)}`}
                      tone={stateBadgeTone(activeEval.leg2ObservationState)}
                    />
                  </>
                ) : trip && isLeg1AfterLeg2 ? (
                  <BrutalBadge palette={palette} label="Invalid schedule order" tone="danger" />
                ) : trip ? (
                  <BrutalBadge
                    palette={palette}
                    label={
                      !areAllTrainIdentitiesReady
                        ? 'Details needed'
                        : isFetchingLive
                          ? 'Checking live…'
                          : 'Waiting for live data'
                    }
                    tone="neutral"
                  />
                ) : (
                  <BrutalBadge palette={palette} label="No route selected" tone="neutral" />
                )}

                {trip && !isLeg1AfterLeg2 && (
                  <BrutalButton
                    palette={palette}
                    label={isFetchingLive ? 'Reloading…' : 'Reload'}
                    variant="toolbar"
                    size="sm"
                    disabled={!areAllTrainIdentitiesReady || isFetchingLive}
                    accessibilityLabel="Reload live train status"
                    leftIcon={
                      <Svg width={14} height={14} viewBox="0 0 24 24" fill="none">
                        <Path
                          d="M21 12a9 9 0 1 1-2.64-6.36"
                          stroke={palette.ink}
                          strokeWidth={2.4}
                        />
                        <Polyline
                          points="21 3 21 9 15 9"
                          stroke={palette.ink}
                          strokeWidth={2.4}
                        />
                      </Svg>
                    }
                    onPress={() => {
                      if (!areAllTrainIdentitiesReady || isFetchingLive) return;
                      clearLiveApiCache();
                      lastVerdictStateRef.current = 'none';
                      setCommittedSearchKey(currentSearchKey);
                      setLiveRefreshTick((t) => t + 1);
                    }}
                  />
                )}
              </View>
            </View>

            <View
              style={[
                styles.perforation,
                { borderBottomColor: palette.border },
              ]}
            />

            <View style={styles.cardBody}>
              {!trip || !isSearchCommitted ? (
                <View
                  style={[
                    styles.emptyBox,
                    { borderColor: palette.border, backgroundColor: palette.surfaceTint },
                  ]}
                >
                  <Text style={[styles.emptyText, { color: palette.muted }]}>
                    {isLoadingCatalog || isLoadingShards
                      ? 'Loading stations and train times…'
                      : trip && areAllTrainIdentitiesReady
                        ? 'Tap Search in 2. Trains & times to fetch live status and inspect your connection.'
                        : 'Enter start station, change station, destination, and both trains in Details first.'}
                  </Text>
                </View>
              ) : isLeg1AfterLeg2 ? (
                <View style={styles.heroStack}>
                  <View
                    style={[
                      styles.verdictBlock,
                      { backgroundColor: palette.crimson, borderColor: palette.border },
                    ]}
                  >
                    <Text style={[styles.verdictKicker, { color: palette.crimsonInk }]}>
                      WORST-CASE SPARE TIME
                    </Text>
                    <Text selectable style={[styles.verdictBigText, { color: palette.crimsonInk }]}>
                      Not processed
                    </Text>
                    <Text style={[styles.verdictSub, { color: palette.crimsonInk }]}>
                      Leg 1 train starts after Leg 2 journey commits
                    </Text>
                  </View>

                  <View style={styles.metricsRow}>
                    <View
                      style={[
                        styles.metricBox,
                        { backgroundColor: palette.surfaceTint, borderColor: palette.border },
                      ]}
                    >
                      <Text style={[styles.metricLabel, { color: palette.muted }]}>
                        FIRST TRAIN ARRIVES
                      </Text>
                      <Text selectable style={[styles.metricValue, { color: palette.ink }]}>
                        {formatIstTime(trip.leg1.scheduledArrivalIso)}
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.metricBox,
                        { backgroundColor: palette.surfaceTint, borderColor: palette.border },
                      ]}
                    >
                      <Text style={[styles.metricLabel, { color: palette.muted }]}>
                        SECOND TRAIN LEAVES
                      </Text>
                      <Text selectable style={[styles.metricValue, { color: palette.ink }]}>
                        {formatIstTime(trip.leg2.scheduledDepartureIso)}
                      </Text>
                    </View>
                  </View>
                </View>
              ) : !activeEval ? (
                <SkeletonCard palette={palette} />
              ) : (
                <View style={styles.heroStack}>
                  {showSecuredBanner && (
                    <View
                      style={[
                        styles.securedBanner,
                        { backgroundColor: palette.emerald, borderColor: palette.border },
                      ]}
                    >
                      <Text style={styles.securedBannerText}>
                        ✓ CONNECTION SECURED · COMFORTABLE TRANSFER SLACK
                      </Text>
                    </View>
                  )}

                  {/* Oversized Slack Block */}
                  <View
                    style={[
                      styles.verdictBlock,
                      { backgroundColor: heroColorBlockBg, borderColor: palette.border },
                    ]}
                  >
                    <Text style={[styles.verdictKicker, { color: heroColorBlockInk }]}>
                      {hasLiveForTrip
                        ? `CONSERVATIVE TRANSFER SLACK AT ${trip.interchange}`
                        : 'LIVE CONNECTION CHECK'}
                    </Text>
                    <Text selectable style={[styles.verdictHeroNumber, { color: heroColorBlockInk }]}>
                      {hasLiveForTrip
                        ? formatDurationMinutes(activeEval.conservativeSlackMinutes, {
                            shortUnit: false,
                          })
                        : isFetchingLive
                          ? 'Checking…'
                          : 'Waiting for live data'}
                    </Text>
                    <Text style={[styles.verdictSub, { color: heroColorBlockInk }]}>
                      {hasLiveForTrip
                        ? isSlightlyUncertain
                          ? `Train may be late by a little time — spare time could reach ${formatDurationMinutes(activeEval.optimisticSlackMinutes)}`
                          : activeEval.conservativeSlackMinutes < 0
                            ? `Short by ${formatDurationMinutes(Math.abs(activeEval.conservativeSlackMinutes))} if Leg 1 is as late as expected`
                            : `Up to ${formatDurationMinutes(activeEval.optimisticSlackMinutes)} if Leg 1 runs on time`
                        : `${trip.origin} → ${trip.interchange} → ${trip.destination} · Live telemetry updates automatically once connected.`}
                    </Text>
                  </View>

                  {/* Arrival, Departure, Speed */}
                  <View style={styles.metricsRow}>
                    <View
                      style={[
                        styles.metricBox,
                        { backgroundColor: palette.surfaceTint, borderColor: palette.border },
                      ]}
                    >
                      <Text style={[styles.metricLabel, { color: palette.muted }]}>
                        {hasLiveForTrip ? 'PREDICTED LEG 1 ARRIVAL' : 'SCHEDULED LEG 1 ARRIVAL'}
                      </Text>
                      <Text selectable style={[styles.metricValue, { color: palette.ink }]}>
                        {hasLiveForTrip
                          ? `${formatIstTime(activeEval.predictedLeg1Arrival.earliestIso)} – ${formatIstTime(activeEval.predictedLeg1Arrival.latestIso)}`
                          : formatIstTime(trip.leg1.scheduledArrivalIso)}
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.metricBox,
                        { backgroundColor: palette.surfaceTint, borderColor: palette.border },
                      ]}
                    >
                      <Text style={[styles.metricLabel, { color: palette.muted }]}>
                        LEG 2 DEPARTURE
                      </Text>
                      <Text selectable style={[styles.metricValue, { color: palette.ink }]}>
                        {hasLiveForTrip
                          ? formatIstTime(activeEval.leg2EffectiveDepartureIso)
                          : formatIstTime(trip.leg2.scheduledDepartureIso)}
                      </Text>
                    </View>
                  </View>

                  <View
                    style={[
                      styles.metricBoxFull,
                      { backgroundColor: palette.surfaceTint, borderColor: palette.border },
                    ]}
                  >
                    <Text style={[styles.metricLabel, { color: palette.muted }]}>AVERAGE SPEED</Text>
                    <Text selectable style={[styles.metricValue, { color: palette.ink }]}>
                      Leg 1 ({trip.leg1.trainNumber}):{' '}
                      {leg1Speed ? `${leg1Speed.speedKmh} km/h (${leg1Speed.sourceLabel})` : 'N/A'} ·
                      Leg 2 ({trip.leg2.trainNumber}):{' '}
                      {leg2Speed ? `${leg2Speed.speedKmh} km/h (${leg2Speed.sourceLabel})` : 'N/A'}
                    </Text>
                  </View>

                  {/* Route Summary Schematic (NDLS -> CNB -> LKO) */}
                  <View
                    style={[
                      styles.schematicBox,
                      { backgroundColor: palette.surfaceTint, borderColor: palette.border },
                    ]}
                  >
                    <View style={styles.schematicNodes}>
                      <View style={styles.schematicNode}>
                        <Text style={[styles.schematicCode, { color: palette.ink }]}>{trip.origin}</Text>
                        <Text style={[styles.schematicTime, { color: palette.muted }]}>
                          {formatIstTime(trip.leg1.scheduledDepartureIso, false)}
                        </Text>
                      </View>
                      <Text style={[styles.schematicArrow, { color: palette.ink }]}>━━▶</Text>
                      <View style={styles.schematicNode}>
                        <Text style={[styles.schematicCode, { color: palette.ink }]}>
                          {trip.interchange}
                        </Text>
                        <Text style={[styles.schematicTime, { color: palette.muted }]}>
                          {activeEval.minimumTransferMinutes}m + {activeEval.boardingCutoffMinutes}m
                        </Text>
                      </View>
                      <Text style={[styles.schematicArrow, { color: palette.ink }]}>╌╌▶</Text>
                      <View style={styles.schematicNode}>
                        <Text style={[styles.schematicCode, { color: palette.ink }]}>
                          {trip.destination}
                        </Text>
                        <Text style={[styles.schematicTime, { color: palette.muted }]}>
                          {formatIstTime(trip.leg2.scheduledArrivalIso, false)}
                        </Text>
                      </View>
                    </View>
                    {hasLiveForTrip && leg1ObservedDelay !== null && (
                      <View style={styles.schematicBadges}>
                        <BrutalBadge
                          palette={palette}
                          label={
                            leg1ObservedDelay > 0
                              ? `Leg 1 ${formatDurationMinutes(leg1ObservedDelay, { signed: true })}`
                              : 'Leg 1 ON TIME'
                          }
                          tone={leg1ObservedDelay > 0 ? 'warn' : 'safe'}
                          mono
                        />
                        {leg2ObservedDelay !== null && leg2ObservedDelay > 0 && (
                          <BrutalBadge
                            palette={palette}
                            label={`Leg 2 ${formatDurationMinutes(leg2ObservedDelay, { signed: true })}`}
                            tone="warn"
                            mono
                          />
                        )}
                      </View>
                    )}
                  </View>

                  {/* Integrated Horizontal Route & Margin Track */}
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
                    palette={palette}
                    cellPositionOverride={cellPositionOverride}
                  />

                  {hasLiveForTrip && (
                    <BrutalButton
                      palette={palette}
                      label={showDataDetails ? 'Hide data details' : 'Show data details'}
                      variant="toolbar"
                      size="sm"
                      accessibilityLabel="Toggle live telemetry provenance details"
                      onPress={() => setShowDataDetails((open) => !open)}
                    />
                  )}

                  {hasLiveForTrip && showDataDetails && (
                    <View
                      style={[
                        styles.telemetryFooter,
                        { backgroundColor: palette.surfaceTint, borderColor: palette.border },
                      ]}
                    >
                      <Text selectable style={[styles.telemetryLine, { color: palette.ink }]}>
                        Leg 1 source: {activeEval.leg1Provenance.provider} ({formatDataStateLabel(activeEval.leg1ObservationState)})
                      </Text>
                      <Text selectable style={[styles.telemetryLine, { color: palette.ink }]}>
                        Leg 2 source: {activeEval.leg2Provenance.provider} ({formatDataStateLabel(activeEval.leg2ObservationState)})
                      </Text>
                      <Text selectable style={[styles.telemetryLine, { color: palette.muted }]}>
                        Confidence: {Math.round(activeEval.leg1Provenance.confidenceScore * 100)}% · Observed:{' '}
                        {activeEval.leg1Provenance.observationTime
                          ? formatIstTime(activeEval.leg1Provenance.observationTime, false)
                          : 'N/A'}
                      </Text>
                    </View>
                  )}
                </View>
              )}
            </View>
          </BrutalCard>
            </>
          )}

          {activeView === 'details' && (
            <>
              {/* Fallback Services Card */}
              <BrutalCard palette={palette}>
            <View
              style={[
                styles.cardHeaderStrip,
                { backgroundColor: palette.surfaceTint, borderBottomColor: palette.border },
              ]}
            >
              <Text style={[styles.cardHeaderTitle, { color: palette.ink }]}>
                Fallback Services from {interchange || 'Interchange'}
              </Text>
              <BrutalBadge
                palette={palette}
                label={`${fallbackOptions.length} options`}
                tone="neutral"
                mono
              />
            </View>

            <View style={styles.cardBody}>
              {isLoadingShards || isLoadingCatalog ? (
                <SkeletonCard palette={palette} />
              ) : !trip ? (
                <View
                  style={[
                    styles.emptyBox,
                    { borderColor: palette.border, backgroundColor: palette.surfaceTint },
                  ]}
                >
                  <Text style={[styles.emptyText, { color: palette.muted }]}>
                    Select start station, change station, destination, and both trains above to rank later trains.
                  </Text>
                </View>
              ) : isLeg1AfterLeg2 ? (
                <View
                  style={[
                    styles.emptyBox,
                    { borderColor: palette.border, backgroundColor: palette.surfaceTint },
                  ]}
                >
                  <Text style={[styles.emptyText, { color: palette.muted }]}>
                    Leg 1 train starts after Leg 2 journey commits, so fallback ranking is paused.
                  </Text>
                </View>
              ) : !activeEval || !hasLiveForTrip ? (
                <View
                  style={[
                    styles.emptyBox,
                    { borderColor: palette.border, backgroundColor: palette.surfaceTint },
                  ]}
                >
                  <Text style={[styles.emptyText, { color: palette.muted }]}>
                    Waiting for live telemetry before ranking fallback trains from {interchange} to{' '}
                    {destination}.
                  </Text>
                </View>
              ) : fallbackOptions.length === 0 ? (
                <View
                  style={[
                    styles.emptyBox,
                    { borderColor: palette.border, backgroundColor: palette.surfaceTint },
                  ]}
                >
                  <Text style={[styles.emptyText, { color: palette.muted }]}>
                    No later services from {trip.interchange} to {trip.destination} were found in the timetable.
                  </Text>
                </View>
              ) : (
                <ScrollView
                  nestedScrollEnabled
                  showsVerticalScrollIndicator
                  style={styles.fallbackScrollList}
                  contentContainerStyle={styles.fallbackList}
                >
                  {fallbackOptions.map((fb) => (
                    <View
                      key={fb.trainNumber}
                      style={[
                        styles.ticketCard,
                        { backgroundColor: palette.surfaceTint, borderColor: palette.border },
                      ]}
                    >
                      <View style={styles.ticketHead}>
                        <View style={styles.ticketTitleWrap}>
                          <Text selectable style={[styles.ticketTrainNo, { color: palette.ink }]}>
                            {fb.trainNumber}
                          </Text>
                          <Text numberOfLines={2} style={[styles.ticketTrainName, { color: palette.ink }]}>
                            {fb.trainName}
                          </Text>
                        </View>
                        <BrutalBadge
                          palette={palette}
                          label={fb.liveStatusAvailable ? 'Live' : 'Timetable'}
                          tone={stateBadgeTone(fb.dataState)}
                        />
                      </View>

                      <View style={styles.ticketTimesRow}>
                        <View>
                          <Text selectable style={[styles.ticketTimeMain, { color: palette.ink }]}>
                            {formatIstTime(fb.scheduledDepartureIso)}
                          </Text>
                          <Text style={[styles.ticketSubStation, { color: palette.muted }]}>
                            {fb.departureStation} · PF {fb.platform ?? 'TBD'}
                          </Text>
                        </View>
                        <Text style={[styles.ticketArrow, { color: palette.muted }]}>→</Text>
                        <View style={styles.ticketArrCol}>
                          <Text selectable style={[styles.ticketTimeMain, { color: palette.ink }]}>
                            {formatIstTime(fb.scheduledArrivalIso)}
                          </Text>
                          <Text style={[styles.ticketSubStation, { color: palette.muted }]}>
                            {fb.arrivalStation}
                          </Text>
                        </View>
                      </View>

                      <View style={styles.ticketActionsRow}>
                        {leg2TrainOptions.some((t) => t.trainNumber === fb.trainNumber) && (
                          <BrutalButton
                            palette={palette}
                            label="Use as Leg 2"
                            variant={isConnectionThreatened ? 'primary' : 'secondary'}
                            size="sm"
                            accessibilityLabel={`Use train ${fb.trainNumber} as Leg 2`}
                            onPress={() => {
                              setLeg2TrainNo(fb.trainNumber);
                              setOpenDropdown(null);
                              setActiveView('timing');
                            }}
                          />
                        )}
                        {!isNetworkOffline &&
                          hasLiveFeedSource(liveConfig) &&
                          !fb.liveStatusAvailable && (
                            <BrutalButton
                              palette={palette}
                              label={checkingFallbackTrain === fb.trainNumber ? 'Checking…' : 'Check live'}
                              variant="toolbar"
                              size="sm"
                              disabled={checkingFallbackTrain !== null}
                              accessibilityLabel={`Check live status for ${fb.trainNumber}`}
                              onPress={() => void handleCheckFallbackLive(fb.trainNumber)}
                            />
                          )}
                      </View>
                    </View>
                  ))}
                </ScrollView>
              )}
            </View>
          </BrutalCard>

          {/* Connection alerts quick access */}
          <BrutalCard palette={palette}>
            <View
              style={[
                styles.cardHeaderStrip,
                { backgroundColor: palette.surfaceTint, borderBottomColor: palette.border },
              ]}
            >
              <Text style={[styles.cardHeaderTitle, { color: palette.ink }]}>
                Connection alerts
              </Text>
              <BrutalBadge
                palette={palette}
                label={alertHistory.length > 0 ? `${alertHistory.length} logged` : 'In-app'}
                tone="neutral"
                mono
              />
            </View>

            <View style={styles.cardBody}>
              <Text style={[styles.verdictSub, { color: palette.muted }]}>{monitoringLine}</Text>
              <View style={styles.controlsRow}>
                <BrutalButton
                  palette={palette}
                  label="Open alerts"
                  variant="secondary"
                  size="sm"
                  accessibilityLabel="Open connection alerts"
                  onPress={() => setActiveTopbarPanel('alerts')}
                />
                <BrutalButton
                  palette={palette}
                  label="Alert history"
                  variant="toolbar"
                  size="sm"
                  accessibilityLabel="Open alert history"
                  onPress={() => setActiveTopbarPanel('history')}
                />
                <BrutalButton
                  palette={palette}
                  label="Check alert now"
                  variant="primary"
                  size="sm"
                  disabled={!hasLiveForTrip || isLeg1AfterLeg2}
                  accessibilityLabel="Check alert policy now"
                  onPress={handleEvaluateAlertNow}
                />
              </View>
            </View>
          </BrutalCard>
            </>
          )}
        </Animated.View>
      </ScrollView>

      {/* Dual-Side Reanimated Celebration Overlay */}
      <CelebrationBurst ref={celebrationRef} />

      {/* Searchable Neo-Brutalist Picker Modals */}
      <StationPickerModal
        visible={activePickerModal === 'origin'}
        title="Start Station"
        itemNoun="station"
        selectedCode={origin}
        options={stationPickerOptions}
        emptyMessage="No stations loaded."
        placeholder="Type code or city (e.g. NDLS, Delhi)…"
        palette={palette}
        allowGpsAction
        onSelect={setOrigin}
        onClose={() => setActivePickerModal(null)}
      />

      <StationPickerModal
        visible={activePickerModal === 'interchange'}
        title="Change Station"
        itemNoun="station"
        selectedCode={interchange}
        options={stationPickerOptions}
        emptyMessage="No stations loaded."
        placeholder="Type code or city (e.g. CNB, Kanpur)…"
        palette={palette}
        allowGpsAction
        onSelect={setInterchange}
        onClose={() => setActivePickerModal(null)}
      />

      <StationPickerModal
        visible={activePickerModal === 'destination'}
        title="Destination Station"
        itemNoun="station"
        selectedCode={destination}
        options={stationPickerOptions}
        emptyMessage="No stations loaded."
        placeholder="Type code or city (e.g. LKO, Lucknow)…"
        palette={palette}
        onSelect={setDestination}
        onClose={() => setActivePickerModal(null)}
      />

      <StationPickerModal
        visible={activePickerModal === 'leg1'}
        title="First Train Number"
        itemNoun="train"
        selectedCode={leg1TrainNo}
        options={leg1PickerOptions}
        emptyMessage={
          isLoadingLeg1Corridor
            ? 'Loading forward trains…'
            : origin && interchange && origin !== interchange
              ? `No direct forward trains from ${origin} to ${interchange}.`
              : origin
                ? `No trains found departing ${origin}.`
                : 'No trains available.'
        }
        placeholder="Type train no. or name (e.g. 12004)…"
        palette={palette}
        onSelect={setLeg1TrainNo}
        onClose={() => setActivePickerModal(null)}
      />

      <StationPickerModal
        visible={activePickerModal === 'leg2'}
        title="Second Train Number"
        itemNoun="train"
        selectedCode={leg2TrainNo}
        options={leg2PickerOptions}
        emptyMessage={
          isLoadingLeg2Corridor
            ? 'Loading forward trains…'
            : interchange && destination && interchange !== destination
              ? `No direct forward trains from ${interchange} to ${destination}.`
              : interchange
                ? `No trains found departing ${interchange}.`
                : 'No trains available.'
        }
        placeholder="Type train no. or name (e.g. 12420)…"
        palette={palette}
        onSelect={setLeg2TrainNo}
        onClose={() => setActivePickerModal(null)}
      />

      <HomeMenuDrawer
        visible={menuVisible}
        palette={palette}
        theme={theme}
        alertHistoryCount={alertHistory.length}
        pendingActionsCount={pendingActions.length}
        serverHealthy={serverHealthy}
        onToggleTheme={handleToggleTheme}
        onOpenAlerts={() => {
          setMenuVisible(false);
          setActiveTopbarPanel('alerts');
        }}
        onOpenHistory={() => {
          setMenuVisible(false);
          setActiveTopbarPanel('history');
        }}
        onOpenCellLocator={() => {
          setMenuVisible(false);
          setActiveTopbarPanel('cell');
        }}
        onClose={() => setMenuVisible(false)}
      />

      <ConnectionAlertsModal
        visible={activeTopbarPanel === 'alerts'}
        palette={palette}
        onClose={() => setActiveTopbarPanel(null)}
        monitoringLine={monitoringLine}
        alertStatusMessage={alertStatusMessage}
        dynamicPolicy={dynamicPolicy}
        interchangeCode={interchange}
        isInsideAlertWindow={isInsideAlertWindow}
        isConnectionThreatened={isConnectionThreatened}
        nextFallback={activeFallbacks[0] ?? null}
        hasLiveForTrip={hasLiveForTrip && !isLeg1AfterLeg2}
        serverHealthy={serverHealthy}
        serverPackTripId={serverPack?.trip?.tripId ?? null}
        serverTripActive={serverPack?.trip?.status === 'ACTIVE'}
        isNetworkOffline={isNetworkOffline}
        pendingActions={pendingActions}
        smsEnabled={smsEnabled}
        smsBusy={smsBusy}
        smsMessage={smsMessage}
        phone={phone}
        rememberPhone={rememberPhone}
        onPhoneChange={setPhone}
        onRememberPhoneChange={setRememberPhone}
        onToggleSms={handleToggleSms}
        onSaveSms={handleSaveSms}
        onForgetPhone={handleForgetPhone}
        onEndServerTrip={handleEndServerTrip}
        onSendTestAlert={handleSendTestAlert}
        onEvaluateNow={handleEvaluateAlertNow}
      />

      <AlertHistoryModal
        visible={activeTopbarPanel === 'history'}
        palette={palette}
        alertHistory={alertHistory}
        onClearHistory={() => {
          setAlertHistory([]);
          void saveAlertHistory([]);
        }}
        onClose={() => setActiveTopbarPanel(null)}
      />

      <CellLocatorModal
        visible={activeTopbarPanel === 'cell'}
        palette={palette}
        devModeEnabled={devModeEnabled}
        onToggleDevMode={(next) => {
          setDevModeEnabled(next);
          void saveDevModeEnabled(next);
        }}
        onClose={() => setActiveTopbarPanel(null)}
      />

      <CellTowerFeedModal
        visible={cellFeedVisible}
        palette={palette}
        updates={cellUpdates}
        secondsUntilNextScan={secondsUntilNextScan}
        isScanning={isScanningCell}
        permissionDenied={cellPermissionDenied}
        onRequestPermissions={() => void runCellPoll({ manual: true, requestPerms: true })}
        onScanNow={() => void runCellPoll({ manual: true })}
        onOpenNativeDevPanel={() => setActiveTopbarPanel('cell')}
        onClose={() => setCellFeedVisible(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screenRoot: {
    flex: 1,
  },
  redFlashLayer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 0,
  },
  topNavbarWrap: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xs,
  },
  stickyControlOuter: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
    borderBottomWidth: borderWidths.control,
    zIndex: 50,
    elevation: 8,
  },
  themeBtnInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  groupLegendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingBottom: 4,
    borderBottomWidth: 1.5,
  },
  groupLegendText: {
    ...typography.monoBold,
    fontSize: 11,
    letterSpacing: 0.6,
  },
  fallbackScrollList: {
    maxHeight: 316,
  },
  stickyTopbarWrap: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xs,
    zIndex: 30,
  },
  topbarInner: {
    padding: spacing.md,
    gap: spacing.sm,
  },
  brandGroup: {
    gap: spacing.xs,
  },
  brandRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
  },
  brandTitle: {
    ...typography.titleXL,
    letterSpacing: -0.6,
  },
  lastConnectedPill: {
    ...typography.mono,
    fontSize: 11,
  },
  brandSubtitle: {
    ...typography.caption,
    fontSize: 11,
  },
  stickySubBar: {
    marginTop: spacing.xs,
    flexDirection: 'row',
    borderWidth: borderWidths.control,
    borderRadius: radius.sm,
    overflow: 'hidden',
    shadowOffset: { width: shadowOffsets.xs, height: shadowOffsets.xs },
    shadowOpacity: 1,
    shadowRadius: 0,
  },
  subBarBtn: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRightWidth: borderWidths.thin,
    paddingHorizontal: spacing.xs,
  },
  subBarBtnText: {
    ...typography.label,
    fontSize: 12,
  },
  subBarBellBtn: {
    width: 52,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  bellBadge: {
    position: 'absolute',
    top: 4,
    right: 6,
    minWidth: 16,
    height: 16,
    borderRadius: 999,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  bellBadgeText: {
    fontFamily: fonts.monoBold,
    fontSize: 9,
    color: '#ffffff',
  },
  securedBanner: {
    borderWidth: borderWidths.control,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  securedBannerText: {
    ...typography.monoBold,
    fontSize: 11,
    color: '#111111',
    letterSpacing: 0.4,
  },
  topbarActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    alignItems: 'center',
  },
  scrollView: {
    flex: 1,
    zIndex: 1,
  },
  scrollContent: {
    paddingTop: 0,
  },
  mainColumn: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    gap: spacing.lg,
  },
  errorBanner: {
    padding: spacing.md,
    borderWidth: borderWidths.control,
    borderRadius: radius.md,
  },
  errorBannerText: {
    ...typography.bodyMedium,
    color: '#111111',
  },
  cardHeaderStrip: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: borderWidths.thin,
    gap: spacing.sm,
  },
  cardHeaderTitle: {
    ...typography.titleLG,
  },
  controlsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
  },
  cardBody: {
    padding: spacing.lg,
    gap: spacing.md,
  },
  groupLegend: {
    fontFamily: fonts.monoBold,
    fontSize: 11,
    letterSpacing: 0.7,
    paddingBottom: spacing.xs,
    borderBottomWidth: 1.5,
    marginTop: spacing.xs,
  },
  fieldWrap: {
    gap: spacing.xs,
  },
  fieldLabel: {
    ...typography.label,
  },
  fieldButton: {
    minHeight: 46,
    borderWidth: borderWidths.control,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  fieldValue: {
    flex: 1,
    fontFamily: fonts.sansMedium,
    fontSize: 14,
  },
  fieldChevron: {
    fontSize: 11,
  },
  timesRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  timeCol: {
    flex: 1,
  },
  inlineBanner: {
    borderWidth: borderWidths.thin,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  inlineBannerText: {
    ...typography.bodyMedium,
    fontSize: 13,
    color: '#111111',
  },
  perforation: {
    borderBottomWidth: 2,
    borderStyle: 'dashed',
  },
  emptyBox: {
    borderWidth: borderWidths.thin,
    borderStyle: 'dashed',
    borderRadius: radius.md,
    padding: spacing.lg,
  },
  emptyText: {
    ...typography.bodyMedium,
    fontSize: 13,
    textAlign: 'center',
  },
  heroStack: {
    gap: spacing.md,
  },
  verdictBlock: {
    borderWidth: borderWidths.control,
    borderRadius: radius.md,
    padding: spacing.lg,
    gap: spacing.xs,
  },
  verdictKicker: {
    fontFamily: fonts.monoBold,
    fontSize: 11,
    letterSpacing: 0.6,
  },
  verdictHeroNumber: {
    ...typography.heroNumber,
  },
  verdictBigText: {
    fontFamily: fonts.displayExtraBold,
    fontSize: 28,
    lineHeight: 32,
  },
  verdictSub: {
    ...typography.bodyMedium,
    fontSize: 13,
  },
  metricsRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  metricBox: {
    flex: 1,
    borderWidth: borderWidths.thin,
    borderRadius: radius.sm,
    padding: spacing.sm,
    gap: 2,
  },
  metricBoxFull: {
    borderWidth: borderWidths.thin,
    borderRadius: radius.sm,
    padding: spacing.sm,
    gap: 2,
  },
  metricLabel: {
    fontFamily: fonts.monoBold,
    fontSize: 10,
    letterSpacing: 0.4,
  },
  metricValue: {
    ...typography.monoBold,
    fontSize: 12,
  },
  schematicBox: {
    borderWidth: borderWidths.thin,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: spacing.sm,
  },
  schematicNodes: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.xs,
  },
  schematicNode: {
    alignItems: 'center',
    gap: 2,
    flex: 1,
  },
  schematicCode: {
    ...typography.monoBold,
    fontSize: 14,
  },
  schematicTime: {
    ...typography.mono,
    fontSize: 11,
    textAlign: 'center',
  },
  schematicArrow: {
    fontFamily: fonts.monoBold,
    fontSize: 12,
  },
  schematicBadges: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  telemetryFooter: {
    borderWidth: borderWidths.thin,
    borderRadius: radius.sm,
    padding: spacing.md,
    gap: 4,
  },
  telemetryLine: {
    ...typography.mono,
    fontSize: 11,
  },
  fallbackList: {
    gap: spacing.md,
  },
  ticketCard: {
    borderWidth: borderWidths.thin,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: spacing.sm,
  },
  ticketHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  ticketTitleWrap: {
    flex: 1,
    gap: 2,
  },
  ticketTrainNo: {
    ...typography.monoBold,
    fontSize: 14,
  },
  ticketTrainName: {
    ...typography.headline,
    fontSize: 14,
  },
  ticketTimesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  ticketArrCol: {
    alignItems: 'flex-end',
  },
  ticketTimeMain: {
    ...typography.monoBold,
    fontSize: 13,
  },
  ticketSubStation: {
    ...typography.mono,
    fontSize: 11,
  },
  ticketArrow: {
    fontFamily: fonts.monoBold,
    fontSize: 16,
  },
  ticketActionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.xs,
    marginBottom: shadowOffsets.xs,
  },
});
