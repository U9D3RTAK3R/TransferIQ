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
  delayMinutes: number;
  provenance: Provenance;
  ttlEpochSeconds?: number;
}

export interface StationMetadata {
  code: string;
  name: string;
  state?: string | null;
  zone?: string | null;
  platforms?: number;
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
  startHourLocal: number;
  endHourLocal: number;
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

export interface LiveStopSnapshot {
  stationCode?: string;
  stationName?: string;
  actualOrPredictedArrivalIso?: string;
  actualOrPredictedDepartureIso?: string;
  delayMinutes: number | null;
  status?: 'passed' | 'current' | 'upcoming';
  platform?: string;
  distanceKm?: number;
}

export interface LiveTrainRouteSnapshot {
  trainNumber: string;
  travelDate: string;
  currentLocation?: string;
  locationStatus?: string;
  totalDistanceKm?: number;
  stops: LiveStopSnapshot[];
}
