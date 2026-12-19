import type { TrainObservation, Trip } from '../domain/index.ts';
import type { TripContactRecord, TripRecord } from './types.ts';

export interface AppStore {
  trips: Map<string, TripRecord>;
  observations: Map<string, TrainObservation>; // key train#date
  contacts: Map<string, TripContactRecord>; // key tripId
  alertDedup: Map<string, { lastSentAtIso: string; lastRiskLevel: string; lastConservativeSlackMinutes: number }>;
}

export function createStore(): AppStore {
  return { trips: new Map(), observations: new Map(), contacts: new Map(), alertDedup: new Map() };
}

export function obsKey(trainNumber: string, travelDate: string): string {
  return `${trainNumber}#${travelDate}`;
}

export function getLatestObservation(store: AppStore, trainNumber: string, travelDate: string): TrainObservation | null {
  return store.observations.get(obsKey(trainNumber, travelDate)) ?? null;
}

export function putObservation(store: AppStore, obs: TrainObservation): void {
  store.observations.set(obsKey(obs.trainNumber, obs.travelDate), obs);
}

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length <= 4) return '****';
  return `${phone.slice(0, 3)}******${digits.slice(-2)}`;
}
