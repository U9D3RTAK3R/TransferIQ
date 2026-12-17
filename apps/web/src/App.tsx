import { useEffect, useMemo, useState } from 'react';
import {
  ADVISORY_DISCLAIMER,
  buildIstIsoTimestamp,
  evaluateConnection,
  type AlertDecision,
  type CellEstimate,
  type DataState,
  type OfflineJourneyPack,
  type TrainObservation,
  type Trip,
} from '@transferiq/domain';
import { findFallbackServices } from '@transferiq/connection-engine/fallback';
import { evaluateAlertPolicy, type PreviousAlertRecord } from '@transferiq/notifications/policy';
import {
  DEMO_SCENARIOS,
  DEMO_SCHEDULES,
  DEMO_STATIONS,
  DEMO_TIMETABLE_VERSION,
  findStation,
} from './data/demo-catalog';
import {
  clearPendingMutation,
  enqueueOfflineMutation,
  listPendingMutations,
  loadJourneyPackOffline,
  saveJourneyPackOffline,
} from './offline/journey-pack-store';
import { reconcilePendingMutation } from './api/client';

function formatIstTime(iso: string): string {
  const date = new Date(Date.parse(iso) + 330 * 60_000);
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm} IST`;
}

function stateBadgeClass(state: DataState): string {
  if (state === 'live/verified') return 'badge state-live';
  if (state === 'delayed/stale') return 'badge state-stale';
  if (state === 'predicted') return 'badge state-predicted';
  return 'badge state-unavailable';
}

interface AlertLogEntry extends AlertDecision {
  timestampIso: string;
}

export function App() {
  const [travelDate, setTravelDate] = useState('2026-12-18');
  const [origin, setOrigin] = useState('NDLS');
  const [interchange, setInterchange] = useState('CNB');
  const [destination, setDestination] = useState('LKO');
  const [leg1TrainNo, setLeg1TrainNo] = useState('12004');
  const [leg2TrainNo, setLeg2TrainNo] = useState('12420');
  const [minTransferMinutes, setMinTransferMinutes] = useState(20);
  const [alertThresholdMinutes, setAlertThresholdMinutes] = useState(15);
  const [quietHoursEnabled, setQuietHoursEnabled] = useState(false);

  // Simulation & connectivity controls
  const [simulatedDelayMinutes, setSimulatedDelayMinutes] = useState(12);
  const [observationAgeMinutes, setObservationAgeMinutes] = useState(3);
  const [feedAvailable, setFeedAvailable] = useState(true);
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [deviceSyncVersion, setDeviceSyncVersion] = useState(1);

  // Experimental consented Journey Mode (off by default)
  const [journeyModeConsent, setJourneyModeConsent] = useState(false);
  const [cachedPack, setCachedPack] = useState<OfflineJourneyPack | null>(null);
  const [alertHistory, setAlertHistory] = useState<AlertLogEntry[]>([]);
  const [previousAlert, setPreviousAlert] = useState<PreviousAlertRecord | null>(null);

  const interchangeMeta = useMemo(() => findStation(interchange), [interchange]);

  // Build canonical Trip object from selections
  const trip: Trip = useMemo(() => {
    const leg1Train =
      DEMO_SCHEDULES.find((t) => t.trainNumber === leg1TrainNo) ?? DEMO_SCHEDULES[0];
    const leg2Train =
      DEMO_SCHEDULES.find((t) => t.trainNumber === leg2TrainNo) ?? DEMO_SCHEDULES[4];

    const l1Board = leg1Train.stops.find((s) => s.stationCode === origin) ?? leg1Train.stops[0];
    const l1Alight =
      leg1Train.stops.find((s) => s.stationCode === interchange) ??
      leg1Train.stops[leg1Train.stops.length - 1];

    const l2Board =
      leg2Train.stops.find((s) => s.stationCode === interchange) ?? leg2Train.stops[0];
    const l2Alight =
      leg2Train.stops.find((s) => s.stationCode === destination) ??
      leg2Train.stops[leg2Train.stops.length - 1];

    return {
      tripId: `trip-${origin}-${interchange}-${destination}-${travelDate}`,
      origin,
      interchange,
      destination,
      travelDate,
      leg1: {
        trainNumber: leg1Train.trainNumber,
        trainName: leg1Train.trainName,
        boardingStation: l1Board.stationCode,
        alightingStation: l1Alight.stationCode,
        scheduledDepartureIso: buildIstIsoTimestamp(
          travelDate,
          l1Board.scheduledDeparture ?? '06:00',
          l1Board.dayOffset
        ),
        scheduledArrivalIso: buildIstIsoTimestamp(
          travelDate,
          l1Alight.scheduledArrival ?? '11:20',
          l1Alight.dayOffset
        ),
        platform: l1Alight.platform,
      },
      leg2: {
        trainNumber: leg2Train.trainNumber,
        trainName: leg2Train.trainName,
        boardingStation: l2Board.stationCode,
        alightingStation: l2Alight.stationCode,
        scheduledDepartureIso: buildIstIsoTimestamp(
          travelDate,
          l2Board.scheduledDeparture ?? '12:10',
          l2Board.dayOffset
        ),
        scheduledArrivalIso: buildIstIsoTimestamp(
          travelDate,
          l2Alight.scheduledArrival ?? '13:45',
          l2Alight.dayOffset
        ),
        platform: l2Board.platform,
      },
      minTransferMinutes,
      transferTimeSource: interchangeMeta.transferTimeSource,
      boardingCutoffMinutes: interchangeMeta.boardingCutoffMinutes,
      alertThresholdMinutes,
      quietHours: {
        enabled: quietHoursEnabled,
        startHourLocal: 23,
        endHourLocal: 6,
        allowCriticalOverride: true,
      },
      updatedAt: new Date().toISOString(),
      deviceSyncVersion,
    };
  }, [
    origin,
    interchange,
    destination,
    travelDate,
    leg1TrainNo,
    leg2TrainNo,
    minTransferMinutes,
    alertThresholdMinutes,
    quietHoursEnabled,
    interchangeMeta,
    deviceSyncVersion,
  ]);

  const nowIso = useMemo(() => buildIstIsoTimestamp(travelDate, '10:30'), [travelDate]);

  const leg1Observation: TrainObservation | null = useMemo(() => {
    if (!feedAvailable) return null;
    const obsTimeMs = Date.parse(nowIso) - observationAgeMinutes * 60_000;
    return {
      trainNumber: trip.leg1.trainNumber,
      travelDate,
      currentStationCode: 'CNB-APPR',
      delayMinutes: simulatedDelayMinutes,
      provenance: {
        provider: 'demo_ntes_fixture',
        providerClass: 'demo',
        observationTime: new Date(obsTimeMs).toISOString(),
        retrievalTime: nowIso,
        dataState: 'live/verified',
        confidenceScore: 0.88,
        note: 'Seeded demo fixture (replace with authorized NTES adapter in production).',
      },
    };
  }, [feedAvailable, nowIso, observationAgeMinutes, simulatedDelayMinutes, trip.leg1.trainNumber, travelDate]);

  const evaluation = useMemo(
    () => evaluateConnection(trip, leg1Observation, null, { nowIso }),
    [trip, leg1Observation, nowIso]
  );

  const fallbackOptions = useMemo(
    () =>
      findFallbackServices({
        interchangeStation: trip.interchange,
        destinationStation: trip.destination,
        travelDate: trip.travelDate,
        earliestDepartureIso: evaluation.predictedLeg1Arrival.latestIso,
        excludeTrainNumber: trip.leg2.trainNumber,
        schedules: DEMO_SCHEDULES,
      }),
    [trip, evaluation.predictedLeg1Arrival.latestIso]
  );

  const experimentalCellEstimate: CellEstimate | null = useMemo(() => {
    if (!journeyModeConsent) return null;
    return {
      estimatedStationCode: 'CNB-OUTER',
      estimatedAt: nowIso,
      confidenceLabel: 'experimental_low',
      towerCount: 2,
      disclaimer:
        'Experimental cell-context estimate (requires validated tower dataset). Never shown as official railway status.',
    };
  }, [journeyModeConsent, nowIso]);

  // Listen to browser online/offline transitions and reconcile queued edits
  useEffect(() => {
    const onOnline = async () => {
      setIsOffline(false);
      const pending = await listPendingMutations();
      for (const item of pending) {
        const ok = await reconcilePendingMutation(item);
        if (ok) await clearPendingMutation(item.id);
      }
      setPendingSyncCount((await listPendingMutations()).length);
    };
    const onOffline = () => setIsOffline(true);

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Persist Offline Trip Pack whenever online evaluation updates
  useEffect(() => {
    if (isOffline) {
      loadJourneyPackOffline(trip.tripId).then((pack) => {
        if (pack) setCachedPack(pack);
      });
      return;
    }

    const pack: OfflineJourneyPack = {
      packVersion: '1.0.0',
      generatedAt: new Date().toISOString(),
      trip,
      interchangeStation: interchangeMeta,
      latestEvaluation: evaluation,
      fallbackOptions,
      timetableVersion: DEMO_TIMETABLE_VERSION,
    };
    setCachedPack(pack);
    void saveJourneyPackOffline(pack);
  }, [isOffline, trip, interchangeMeta, evaluation, fallbackOptions]);

  const handleEvaluateAlert = () => {
    const decision = evaluateAlertPolicy(
      trip,
      evaluation,
      fallbackOptions,
      previousAlert,
      { nowIso }
    );
    setAlertHistory((prev) => [{ ...decision, timestampIso: nowIso }, ...prev.slice(0, 7)]);
    if (decision.shouldNotify) {
      setPreviousAlert({
        lastSentAtIso: nowIso,
        lastRiskLevel: evaluation.riskLevel,
        lastConservativeSlackMinutes: evaluation.conservativeSlackMinutes,
      });
    }
  };

  const handleTransferMinutesChange = async (nextMinutes: number) => {
    setMinTransferMinutes(nextMinutes);
    const nextVer = deviceSyncVersion + 1;
    setDeviceSyncVersion(nextVer);
    if (isOffline) {
      await enqueueOfflineMutation({
        id: `mut-${Date.now()}`,
        tripId: trip.tripId,
        minTransferMinutes: nextMinutes,
        alertThresholdMinutes,
        deviceSyncVersion: nextVer,
        queuedAtIso: new Date().toISOString(),
      });
      setPendingSyncCount((await listPendingMutations()).length);
    }
  };

  const applyScenarioStep = (scenarioId: string, stepIndex: number) => {
    const scenario = DEMO_SCENARIOS.find((s) => s.id === scenarioId);
    if (!scenario) return;
    const step = scenario.timeline[stepIndex];
    if (!step) return;
    setOrigin(scenario.sampleTrip.origin);
    setInterchange(scenario.sampleTrip.interchange);
    setDestination(scenario.sampleTrip.destination);
    setLeg1TrainNo(scenario.sampleTrip.leg1TrainNumber);
    setLeg2TrainNo(scenario.sampleTrip.leg2TrainNumber);
    setMinTransferMinutes(scenario.sampleTrip.minTransferMinutes);
    setAlertThresholdMinutes(scenario.sampleTrip.alertThresholdMinutes);
    setSimulatedDelayMinutes(step.leg1DelayMinutes);
    setObservationAgeMinutes(step.offsetMinutesFromObservation);
    setFeedAvailable(step.feedAvailable);
  };

  const activeEval = isOffline && cachedPack ? cachedPack.latestEvaluation : evaluation;
  const activeFallbacks = isOffline && cachedPack ? cachedPack.fallbackOptions : fallbackOptions;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <h1>TransferIQ · Fog Mode</h1>
          <p>
            Resilient train-connection risk alerts &amp; offline journey packs (Demo Adapter Mode)
          </p>
        </div>
        <div className="controls-row">
          <button onClick={() => setIsOffline((v) => !v)}>
            {isOffline ? 'Simulate Reconnect (Online)' : 'Simulate Tunnel / Offline'}
          </button>
          <button className="primary" onClick={handleEvaluateAlert}>
            Run Alert Policy Check
          </button>
        </div>
      </header>

      {isOffline && (
        <div className="banner offline">
          <strong>Offline Mode Active:</strong> Displaying cached Offline Trip Pack (generated{' '}
          {cachedPack ? new Date(cachedPack.generatedAt).toLocaleTimeString() : 'locally'},
          timetable {DEMO_TIMETABLE_VERSION}). Pending preference edits queued for sync:{' '}
          <strong>{pendingSyncCount}</strong>.
        </div>
      )}

      <div className="banner advisory">{ADVISORY_DISCLAIMER}</div>

      <section className="card" style={{ marginBottom: 16 }}>
        <h2>
          Scenario Replay Simulator (Demo / Outage Testing)
          <span className="muted">Clearly labelled seeded fixtures</span>
        </h2>
        <div className="controls-row">
          {DEMO_SCENARIOS[0].timeline.map((s, idx) => (
            <button key={s.step} onClick={() => applyScenarioStep(DEMO_SCENARIOS[0].id, idx)}>
              Fog Step {s.step}: +{s.leg1DelayMinutes}m
            </button>
          ))}
          {DEMO_SCENARIOS[1].timeline.map((s, idx) => (
            <button key={`out-${s.step}`} onClick={() => applyScenarioStep(DEMO_SCENARIOS[1].id, idx)}>
              Outage Step {s.step}: {s.feedAvailable ? `${s.offsetMinutesFromObservation}m old` : 'Offline Feed'}
            </button>
          ))}
        </div>
      </section>

      <div className="grid">
        {/* 1. Two-Leg Trip Builder */}
        <section className="card">
          <h2>Two-Leg Trip Builder</h2>
          <div className="field-grid">
            <label>
              Origin
              <select value={origin} onChange={(e) => setOrigin(e.target.value)}>
                {DEMO_STATIONS.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.code} — {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Interchange
              <select value={interchange} onChange={(e) => setInterchange(e.target.value)}>
                {DEMO_STATIONS.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.code} — {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Destination
              <select value={destination} onChange={(e) => setDestination(e.target.value)}>
                {DEMO_STATIONS.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.code} — {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Travel Date
              <input
                type="date"
                value={travelDate}
                onChange={(e) => setTravelDate(e.target.value)}
              />
            </label>
            <label>
              Leg 1 Train
              <select value={leg1TrainNo} onChange={(e) => setLeg1TrainNo(e.target.value)}>
                {DEMO_SCHEDULES.map((t) => (
                  <option key={t.trainNumber} value={t.trainNumber}>
                    {t.trainNumber} — {t.trainName}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Leg 2 Train
              <select value={leg2TrainNo} onChange={(e) => setLeg2TrainNo(e.target.value)}>
                {DEMO_SCHEDULES.map((t) => (
                  <option key={t.trainNumber} value={t.trainNumber}>
                    {t.trainNumber} — {t.trainName}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Min Transfer (min) [{trip.transferTimeSource === 'user_configurable_estimate' ? 'User Estimate' : 'Verified'}]
              <input
                type="number"
                min={5}
                max={90}
                value={minTransferMinutes}
                onChange={(e) => void handleTransferMinutesChange(Number(e.target.value))}
              />
            </label>
            <label>
              Alert Threshold Slack (min)
              <input
                type="number"
                min={0}
                max={60}
                value={alertThresholdMinutes}
                onChange={(e) => setAlertThresholdMinutes(Number(e.target.value))}
              />
            </label>
            <label>
              Simulated Leg 1 Delay (min)
              <input
                type="number"
                min={0}
                max={240}
                value={simulatedDelayMinutes}
                onChange={(e) => setSimulatedDelayMinutes(Number(e.target.value))}
              />
            </label>
            <label>
              Observation Age (min)
              <input
                type="number"
                min={0}
                max={120}
                value={observationAgeMinutes}
                onChange={(e) => setObservationAgeMinutes(Number(e.target.value))}
              />
            </label>
          </div>
          <div style={{ marginTop: 10, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <label style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <input
                type="checkbox"
                checked={feedAvailable}
                onChange={(e) => setFeedAvailable(e.target.checked)}
              />
              Live/Demo Feed Available
            </label>
            <label style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <input
                type="checkbox"
                checked={quietHoursEnabled}
                onChange={(e) => setQuietHoursEnabled(e.target.checked)}
              />
              Quiet Hours (23:00–06:00)
            </label>
          </div>
        </section>

        {/* 2. Connection Risk Panel */}
        <section className="card">
          <h2>
            Connection Risk Panel
            <span className={`badge badge-${activeEval.riskLevel}`}>{activeEval.riskLevel}</span>
          </h2>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
            <span className={stateBadgeClass(activeEval.leg1ObservationState)}>
              Leg 1: {activeEval.leg1ObservationState}
            </span>
            <span className="badge state-unavailable">
              Transfer: {activeEval.transferTimeSource === 'user_configurable_estimate' ? 'User-Configurable Estimate' : 'Verified'}
            </span>
          </div>

          <div className="metric-row">
            <div className="metric-box">
              <div className="label">Conservative Slack</div>
              <div className="value">{activeEval.conservativeSlackMinutes} min</div>
            </div>
            <div className="metric-box">
              <div className="label">Predicted Arrival Window</div>
              <div className="value" style={{ fontSize: '0.9rem' }}>
                {formatIstTime(activeEval.predictedLeg1Arrival.earliestIso)} –{' '}
                {formatIstTime(activeEval.predictedLeg1Arrival.latestIso)}
              </div>
            </div>
            <div className="metric-box">
              <div className="label">Leg 2 Departure</div>
              <div className="value">{formatIstTime(activeEval.leg2EffectiveDepartureIso)}</div>
            </div>
          </div>

          <p className="muted" style={{ margin: '8px 0' }}>
            {activeEval.explanation}
          </p>

          <div className="provenance-box">
            <strong>Data Provenance:</strong> Provider <code>{activeEval.leg1Provenance.provider}</code> (
            {activeEval.leg1Provenance.providerClass}) · Observed:{' '}
            {activeEval.leg1Provenance.observationTime
              ? formatIstTime(activeEval.leg1Provenance.observationTime)
              : 'N/A'}{' '}
            · Retrieved: {formatIstTime(activeEval.leg1Provenance.retrievalTime)} · Confidence:{' '}
            {Math.round(activeEval.leg1Provenance.confidenceScore * 100)}%
          </div>
        </section>

        {/* 3. Fallback Service Suggestions */}
        <section className="card">
          <h2>
            Fallback Services from {trip.interchange}
            <span className="muted">{activeFallbacks.length} found</span>
          </h2>
          {activeFallbacks.length === 0 ? (
            <p className="muted">
              No later services from {trip.interchange} to {trip.destination} found in cached timetable.
            </p>
          ) : (
            activeFallbacks.map((fb) => (
              <div key={fb.trainNumber} className="list-item">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong>
                    {fb.trainNumber} · {fb.trainName}
                  </strong>
                  <span className={stateBadgeClass(fb.dataState)}>
                    {fb.liveStatusAvailable ? 'Live Status' : 'Timetable Only'}
                  </span>
                </div>
                <div className="muted" style={{ marginTop: 4 }}>
                  Departs {fb.departureStation} {formatIstTime(fb.scheduledDepartureIso)} (PF{' '}
                  {fb.platform ?? 'TBD'}) → Arrives {fb.arrivalStation}{' '}
                  {formatIstTime(fb.scheduledArrivalIso)}
                </div>
                <div className="muted" style={{ fontSize: '0.75rem', marginTop: 2 }}>
                  {fb.provenanceNote}
                </div>
              </div>
            ))
          )}
        </section>

        {/* 4. Alert Policy Log & Experimental Journey Mode */}
        <section className="card">
          <h2>Alert Policy &amp; Optional Journey Mode</h2>
          <div className="list-item">
            <label style={{ flexDirection: 'row', alignItems: 'center', gap: 8, color: 'var(--text)' }}>
              <input
                type="checkbox"
                checked={journeyModeConsent}
                onChange={(e) => setJourneyModeConsent(e.target.checked)}
              />
              Enable Experimental Journey Mode (Explicit Consent Required)
            </label>
            {experimentalCellEstimate ? (
              <div style={{ marginTop: 8 }}>
                <span className="badge state-predicted">Experimental Local Estimate</span>
                <p className="muted" style={{ margin: '6px 0 0' }}>
                  Estimated segment: <strong>{experimentalCellEstimate.estimatedStationCode}</strong> (
                  {experimentalCellEstimate.towerCount} cell towers). {experimentalCellEstimate.disclaimer}
                </p>
              </div>
            ) : (
              <p className="muted" style={{ margin: '6px 0 0' }}>
                Off by default. No location or cellular identifiers are sampled unless explicitly enabled.
              </p>
            )}
          </div>

          <h3 style={{ fontSize: '0.92rem', margin: '12px 0 8px' }}>Alert Evaluation History</h3>
          {alertHistory.length === 0 ? (
            <p className="muted">Click &ldquo;Run Alert Policy Check&rdquo; above to test SNS alert &amp; deduplication rules.</p>
          ) : (
            alertHistory.map((a, idx) => (
              <div key={idx} className="list-item">
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <strong>{a.shouldNotify ? `SENT · ${a.alertType}` : 'SUPPRESSED'}</strong>
                  <span className="muted">{formatIstTime(a.timestampIso)}</span>
                </div>
                <div className="muted" style={{ marginTop: 4 }}>
                  {a.shouldNotify ? a.body : a.suppressedReason}
                </div>
              </div>
            ))
          )}
        </section>
      </div>
    </div>
  );
}
