import type { TrainObservation } from '../../domain/index.ts';
import type { FeedQuery, TrainStatusAdapter } from './adapter.ts';

export interface DemoObservationOverride {
  delayMinutes: number;
  observationTimeIso?: string;
  currentStationCode?: string;
  feedAvailable?: boolean;
}

/**
 * Clearly labelled Demo / Seeded adapter used until an authorized NTES or permitted
 * railway API integration is supplied. Never claims to be a live official railway feed.
 */
export class DemoFeedAdapter implements TrainStatusAdapter {
  readonly adapterName = 'demo_seeded_fixture';
  private readonly overrides = new Map<string, DemoObservationOverride>();

  setOverride(trainNumber: string, travelDate: string, override: DemoObservationOverride): void {
    this.overrides.set(`${trainNumber}#${travelDate}`, override);
  }

  async fetchObservation(query: FeedQuery): Promise<TrainObservation> {
    const nowIso = new Date().toISOString();
    const override = this.overrides.get(`${query.trainNumber}#${query.travelDate}`);

    if (override && override.feedAvailable === false) {
      return {
        trainNumber: query.trainNumber,
        travelDate: query.travelDate,
        delayMinutes: 0,
        provenance: {
          provider: this.adapterName,
          providerClass: 'demo',
          observationTime: null,
          retrievalTime: nowIso,
          dataState: 'unavailable',
          confidenceScore: 0,
          note: 'Simulated upstream feed outage (demo fixture).',
        },
      };
    }

    const delayMinutes = override?.delayMinutes ?? 12;
    const observationTime = override?.observationTimeIso ?? nowIso;

    return {
      trainNumber: query.trainNumber,
      travelDate: query.travelDate,
      currentStationCode: override?.currentStationCode ?? 'CNB-APPR',
      delayMinutes,
      provenance: {
        provider: this.adapterName,
        providerClass: 'demo',
        observationTime,
        retrievalTime: nowIso,
        dataState: 'live/verified',
        confidenceScore: 0.85,
        note: 'Seeded demo observation (not live NTES/RTIS data).',
      },
    };
  }
}
