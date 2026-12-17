import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIstIsoTimestamp, type TrainSchedule } from '../../backend/domain/index.ts';
import { findFallbackServices } from '../../backend/connection-engine/fallback-search.ts';

test('findFallbackServices returns only later interchange trains and flags missing live status', () => {
  const schedules: TrainSchedule[] = [
    {
      trainNumber: '12420',
      trainName: 'Gomti Express',
      stops: [
        { stationCode: 'CNB', scheduledArrival: null, scheduledDeparture: '12:10', dayOffset: 0, platform: '7' },
        { stationCode: 'LKO', scheduledArrival: '13:45', scheduledDeparture: null, dayOffset: 0, platform: '3' },
      ],
    },
    {
      trainNumber: '12180',
      trainName: 'Agra - Lucknow Intercity',
      stops: [
        { stationCode: 'CNB', scheduledArrival: null, scheduledDeparture: '13:05', dayOffset: 0, platform: '5' },
        { stationCode: 'LKO', scheduledArrival: '14:35', scheduledDeparture: null, dayOffset: 0, platform: '1' },
      ],
    },
  ];

  const options = findFallbackServices({
    interchangeStation: 'CNB',
    destinationStation: 'LKO',
    travelDate: '2026-12-18',
    earliestDepartureIso: buildIstIsoTimestamp('2026-12-18', '12:20'),
    excludeTrainNumber: '12420',
    schedules,
  });

  assert.equal(options.length, 1);
  assert.equal(options[0].trainNumber, '12180');
  assert.equal(options[0].liveStatusAvailable, false);
  assert.equal(options[0].dataState, 'unavailable');
  assert.match(options[0].provenanceNote, /static timetable/i);
});
