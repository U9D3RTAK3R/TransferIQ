import type {
  ConnectionEvaluation,
  FallbackOption,
  GaugeViewModel,
  StationMetadata,
  Trip,
} from '../domain/index.ts';

export type TripStatus = 'ACTIVE' | 'COMPLETED' | 'EXPIRED' | 'CANCELLED';

export interface TripRecord extends Trip {
  status: TripStatus;
  createdAtIso: string;
  journeyStartIso: string;
  journeyEndIso: string;
  expiresAtIso: string;
  smsAlertsEnabled: boolean;
}

export interface TripContactRecord {
  tripId: string;
  phoneE164: string;
  consentAtIso: string;
  channel: 'sms';
  status: 'ACTIVE' | 'DELETED';
  ttlEpochSeconds: number;
  createdAtIso: string;
}

export interface SmsNotificationState {
  enabled: boolean;
  maskedPhone: string | null;
  consentAtIso: string | null;
}

export interface TripPackViewModel {
  packVersion: string;
  generatedAtIso: string;
  serverTimeIso: string;
  trip: TripRecord;
  interchangeStation: StationMetadata;
  latestEvaluation: ConnectionEvaluation;
  fallbackOptions: FallbackOption[];
  gauge: GaugeViewModel;
  notificationState: SmsNotificationState;
  dataFreshnessNote: string;
}
