import type { TrainObservation } from '../../domain/index.ts';

export interface CrowdsourcedReportInput {
  trainNumber: string;
  travelDate: string;
  stationCode: string;
  estimatedDelayMinutes: number;
  observedAtIso: string;
  userConsentGranted: boolean;
  signalContext: 'gps_consented' | 'cell_tower_experimental';
}

/**
 * Normalizes optional user-consented observations into a strictly separated
 * `crowdsourced_experimental` provenance record. Rejects submissions without consent.
 */
export function normalizeCrowdsourcedObservation(input: CrowdsourcedReportInput): TrainObservation {
  if (!input.userConsentGranted) {
    throw new Error('Explicit user consent is required before recording location/cell observations.');
  }

  return {
    trainNumber: input.trainNumber,
    travelDate: input.travelDate,
    currentStationCode: input.stationCode,
    delayMinutes: input.estimatedDelayMinutes,
    provenance: {
      provider: `user_${input.signalContext}`,
      providerClass: 'crowdsourced_experimental',
      observationTime: input.observedAtIso,
      retrievalTime: new Date().toISOString(),
      dataState: 'predicted',
      confidenceScore: input.signalContext === 'gps_consented' ? 0.55 : 0.4,
      note: 'Experimental user-consented estimate; never treated as official railway status.',
    },
  };
}
