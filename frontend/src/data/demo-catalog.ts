import stationsJson from '../../../data/demo/stations/stations.json';
import corridorsJson from '../../../data/demo/timetables/corridors.json';
import scenariosJson from '../../../data/demo/scenarios/fog-delay-and-outages.json';
import type { StationMetadata, TrainSchedule } from '../../../backend/domain/index.ts';

export const DEMO_STATIONS = stationsJson.stations as StationMetadata[];
export const DEMO_SCHEDULES = corridorsJson.trains as TrainSchedule[];
export const DEMO_TIMETABLE_VERSION = corridorsJson.version;
export const DEMO_SCENARIOS = scenariosJson.scenarios;

export function findStation(code: string): StationMetadata {
  return (
    DEMO_STATIONS.find((s) => s.code === code) ?? {
      code,
      name: code,
      platforms: 6,
      defaultMinTransferMinutes: 20,
      transferTimeSource: 'user_configurable_estimate',
      accessibilityBufferMinutes: 8,
      boardingCutoffMinutes: 5,
    }
  );
}
