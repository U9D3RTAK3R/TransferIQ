export type DataState =
  | 'live/verified'
  | 'delayed/stale'
  | 'predicted'
  | 'unavailable';

export type ProviderClass =
  | 'official_feed'
  | 'timetable'
  | 'demo'
  | 'crowdsourced_experimental';

export type TransferTimeSource =
  | 'verified_station_data'
  | 'user_configurable_estimate';

export type RiskLevel =
  | 'SAFE'
  | 'AT_RISK'
  | 'MISSED_LIKELY'
  | 'TIMETABLE_ONLY';

export interface Provenance {
  provider: string;
  providerClass: ProviderClass;
  observationTime: string | null;
  retrievalTime: string;
  dataState: DataState;
  confidenceScore: number; // 0..1
  note?: string;
}

export interface TrainObservation {
  trainNumber: string;
  travelDate: string; // YYYY-MM-DD
  currentStationCode?: string;
  currentLocation?: string;
  locationStatus?: string;
  totalDistanceKm?: number;
  stops?: unknown[];
  delayMinutes: number;
  provenance: Provenance;
  ttlEpochSeconds?: number;
}

export interface StationMetadata {
  code: string;
  name: string;
  platforms: number;
  defaultMinTransferMinutes: number;
  transferTimeSource: TransferTimeSource;
  accessibilityBufferMinutes: number;
  boardingCutoffMinutes: number;
  notes?: string;
}

export interface TrainStop {
  stationCode: string;
  scheduledArrival: string | null; // HH:mm
  scheduledDeparture: string | null; // HH:mm
  dayOffset: number;
  platform?: string;
}

export interface TrainSchedule {
  trainNumber: string;
  trainName: string;
  stops: TrainStop[];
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

export interface QuietHours {
  enabled: boolean;
  startHourLocal: number; // 0..23
  endHourLocal: number; // 0..23
  allowCriticalOverride: boolean;
}

export interface Trip {
  tripId: string;
  userId?: string;
  origin: string;
  interchange: string;
  destination: string;
  travelDate: string;
  leg1: TripLeg;
  leg2: TripLeg;
  minTransferMinutes: number;
  transferTimeSource: TransferTimeSource;
  boardingCutoffMinutes: number;
  alertThresholdMinutes: number;
  quietHours: QuietHours;
  updatedAt: string;
  deviceSyncVersion: number;
}

export interface ArrivalInterval {
  earliestIso: string;
  expectedIso: string;
  latestIso: string;
  uncertaintyMarginMinutes: number;
}

export interface ConnectionEvaluation {
  tripId: string;
  evaluatedAt: string;
  leg1ObservationState: DataState;
  leg2ObservationState: DataState;
  leg1Provenance: Provenance;
  leg2Provenance: Provenance;
  predictedLeg1Arrival: ArrivalInterval;
  leg2EffectiveDepartureIso: string;
  minimumTransferMinutes: number;
  transferTimeSource: TransferTimeSource;
  boardingCutoffMinutes: number;
  optimisticSlackMinutes: number;
  conservativeSlackMinutes: number;
  riskLevel: RiskLevel;
  timetableOnlyMode: boolean;
  explanation: string;
}

export interface FallbackOption {
  trainNumber: string;
  trainName: string;
  departureStation: string;
  arrivalStation: string;
  scheduledDepartureIso: string;
  scheduledArrivalIso: string;
  platform?: string;
  liveStatusAvailable: boolean;
  dataState: DataState;
  provenanceNote: string;
  estimatedSlackMinutes?: number;
}

export interface OfflineJourneyPack {
  packVersion: string;
  generatedAt: string;
  trip: Trip;
  interchangeStation: StationMetadata;
  latestEvaluation: ConnectionEvaluation;
  fallbackOptions: FallbackOption[];
  timetableVersion: string;
}

export interface CellEstimate {
  estimatedStationCode: string;
  estimatedAt: string;
  confidenceLabel: 'experimental_low' | 'experimental_medium';
  towerCount: number;
  disclaimer: string;
}

export interface AlertDecision {
  shouldNotify: boolean;
  suppressedReason?: string;
  alertType: 'RISK_THRESHOLD_CROSSED' | 'RISK_ESCALATED' | 'TIMETABLE_ONLY_ADVISORY';
  riskLevel: RiskLevel;
  headline: string;
  body: string;
  advisoryDisclaimer: string;
}
