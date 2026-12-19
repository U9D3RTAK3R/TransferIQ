export type RiskLevel = 'SAFE' | 'AT_RISK' | 'LIKELY_MISSED' | 'UNKNOWN';
export type DataState = 'live/verified' | 'live/unverified' | 'predicted' | 'timetable_only' | 'stale' | 'unavailable';
export type Confidence = 'HIGH' | 'MEDIUM' | 'LOW';

export interface Provenance {
  provider: string;
  providerClass: 'official' | 'authorized_3rd_party' | 'crowdsourced_experimental' | 'demo' | 'timetable';
  observationTime: string | null;
  retrievalTime: string;
  dataState: DataState;
  confidenceScore: number;
  note?: string;
}

export interface TripLeg {
  trainNumber: string;
  trainName: string;
  boardingStation: string;
  alightingStation: string;
  scheduledDepartureIso: string;
  scheduledArrivalIso: string;
  platform?: string;
}

export interface Trip {
  tripId: string;
  origin: string;
  interchange: string;
  destination: string;
  travelDate: string;
  leg1: TripLeg;
  leg2: TripLeg;
  minTransferMinutes: number;
  transferTimeSource: 'user_configurable_estimate' | 'station_default_estimate' | 'manual';
  boardingCutoffMinutes: number;
  alertThresholdMinutes: number;
  updatedAt: string;
  deviceSyncVersion: number;
}

export type TripStatus = 'ACTIVE' | 'COMPLETED' | 'EXPIRED' | 'CANCELLED';
export interface TripRecord extends Trip {
  status: TripStatus;
  createdAtIso: string;
  journeyStartIso: string;
  journeyEndIso: string;
  expiresAtIso: string;
  smsAlertsEnabled: boolean;
}

export interface ArrivalInterval {
  earliestIso?: string;
  expectedIso: string;
  latestIso?: string;
  optimisticIso?: string;
  pessimisticIso?: string;
  uncertaintyMarginMinutes?: number;
}
export interface ConnectionEvaluation {
  tripId: string;
  evaluatedAtIso?: string;
  evaluatedAt?: string;
  riskLevel: RiskLevel;
  confidence?: Confidence;
  reason?: string;
  explanation: string;
  predictedLeg1Arrival: ArrivalInterval;
  leg2EffectiveDepartureIso: string;
  minimumTransferMinutes: number;
  boardingCutoffMinutes: number;
  leg1DelayMinutes?: number | null;
  leg2DelayMinutes?: number | null;
  effectiveSlackMinutes?: number | null;
  optimisticSlackMinutes?: number | null;
  conservativeSlackMinutes: number | null;
  tightButPossible?: boolean;
  missedConnectionLikely?: boolean;
  shouldNotify?: boolean;
  alertType?: 'none' | 'connection_at_risk' | 'connection_missed_likely' | 'timetable_only_advisory';
  recommendedAction?: string;
  alternatives?: string[];
  leg1Provenance: Provenance;
  leg2Provenance: Provenance;
  leg1ObservationState: DataState;
  leg2ObservationState: DataState;
  staleData?: boolean;
  timetableOnlyMode: boolean;
}

export interface FallbackOption {
  trainNumber: string;
  trainName: string;
  departureStation?: string;
  arrivalStation?: string;
  scheduledDepartureIso?: string;
  scheduledArrivalIso?: string;
  departureIso?: string;
  arrivalIso?: string;
  platform?: string;
  liveStatusAvailable?: boolean;
  departureInMinutes?: number;
  estimatedSlackMinutes?: number;
  dataState: DataState;
  provenanceNote?: string;
  note?: string;
}

export type SegmentStatus = 'on_time' | 'little_late' | 'very_late' | 'no_data';
export interface SegmentColorInfo { status: SegmentStatus; label: string; }
export interface GaugeStopPoint {
  id: string; stationCode: string; stationName: string; leg: 'leg1' | 'interchange' | 'leg2'; roleLabel: string;
  scheduledArrivalIso: string | null; scheduledDepartureIso: string | null;
  actualOrPredictedArrivalIso: string | null; actualOrPredictedDepartureIso: string | null;
  liveDelayMinutes: number | null; haltMinutes: number | null; platform?: string;
  dataState: DataState; sourceNote: string; isCurrentTrain: boolean; isKeyStop: boolean; dotStatus: SegmentColorInfo;
}
export interface GaugeSegment { id: string; fromStopId: string; toStopId: string; leg: 'leg1' | 'leg2'; extraMinutes: number | null; colorInfo: SegmentColorInfo; isUpcoming: boolean; }
export type JourneyPhase = 'LEG_1' | 'AT_INTERCHANGE' | 'LEG_2' | 'ARRIVED' | 'UNKNOWN';
export interface GaugeViewModel {
  stops: GaugeStopPoint[]; segments: GaugeSegment[]; trainPercent: number; trainStopIndex: number;
  positionConfirmed: boolean; positionLabel: string; phase: JourneyPhase; phaseLabel: string;
  hasFetchedApiStops: boolean; hasUnfetchedStops: boolean;
}

export interface SmsNotificationState { enabled: boolean; maskedPhone: string | null; consentAtIso: string | null; }
export interface StationMetadata { code: string; name: string; defaultMinTransferMinutes?: number; }

export interface TripPackViewModel {
  packVersion: string; generatedAtIso: string; serverTimeIso: string;
  trip: TripRecord; interchangeStation: StationMetadata;
  latestEvaluation: ConnectionEvaluation; fallbackOptions: FallbackOption[];
  gauge: GaugeViewModel; notificationState: SmsNotificationState; dataFreshnessNote: string;
}
