import type { TrainObservation } from '../../domain/index.ts';

export interface FeedQuery {
  trainNumber: string;
  travelDate: string;
}

export interface TrainStatusAdapter {
  readonly adapterName: string;
  fetchObservation(query: FeedQuery): Promise<TrainObservation>;
}
