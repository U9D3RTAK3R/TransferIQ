import { useEffect, useMemo, useRef, useState } from 'react';
import {
  formatDurationMinutes,
  type ConnectionEvaluation,
  type StationMetadata,
  type TrainObservation,
  type TrainSchedule,
  type Trip,
} from '../../../backend/domain/index.ts';
import type { LiveTrainRouteSnapshot } from '../api/client';
import {
  buildUnifiedRouteModel,
  getSegmentColor,
  type RouteSegment,
  type RouteStopPoint,
} from '../utils/route-gauge';

interface UnifiedRouteGaugeProps {
  trip: Trip;
  evaluation: ConnectionEvaluation;
  stations: StationMetadata[];
  leg1Schedule: TrainSchedule | null;
  leg2Schedule: TrainSchedule | null;
  leg1Observation: TrainObservation | null;
  leg2Observation: TrainObservation | null;
  leg1Snapshot: LiveTrainRouteSnapshot | null;
  leg2Snapshot: LiveTrainRouteSnapshot | null;
  nowMs: number;
  showAllStations: boolean;
  onShowAllStationsChange: (showAll: boolean) => void;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatMsIst(ms: number | null): string {
  if (ms === null) return '—';
  const ist = new Date(ms + 330 * 60_000);
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const mm = String(ist.getUTCMinutes()).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const mon = SHORT_MONTHS[ist.getUTCMonth()] ?? '';
  return `${hh}:${mm} IST, ${dd} ${mon}`;
}

function formatStopDelayText(stop: RouteStopPoint): string | null {
  if (stop.liveDelayMinutes === null) return null;
  if (stop.liveDelayMinutes <= 0) return 'On time';
  return `${formatDurationMinutes(stop.liveDelayMinutes, { signed: true })} late`;
}

function formatShortTime(ms: number | null): string {
  if (ms === null) return '';
  const ist = new Date(ms + 330 * 60_000);
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const mm = String(ist.getUTCMinutes()).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const mon = SHORT_MONTHS[ist.getUTCMonth()] ?? '';
  return `${hh}:${mm} · ${dd} ${mon}`;
}

interface LegTrackProps {
  ariaLabel: string;
  stops: RouteStopPoint[];
  segments: RouteSegment[];
  trainPercent: number | null;
  positionConfirmed: boolean;
  positionLabel: string;
  selectedStopId: string | null;
  onSelectStop: (id: string) => void;
  sliderId: string;
  tripKey: string;
}

function LegRouteTrack({
  ariaLabel,
  stops,
  segments,
  trainPercent,
  positionConfirmed,
  positionLabel,
  selectedStopId,
  onSelectStop,
  sliderId,
  tripKey,
}: LegTrackProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [scrollLeftPx, setScrollLeftPx] = useState(0);
  const [maxScrollPx, setMaxScrollPx] = useState(0);

  const stopCount = stops.length;
  const minTrackWidthPx = Math.max(320, Math.max(1, stopCount - 1) * 184 + 176);
  const canScrollHorizontally = maxScrollPx > 4;

  useEffect(() => {
    const el = scrollerRef.current;
    const stage = stageRef.current;
    if (!el || !stage || el.scrollWidth <= el.clientWidth + 1 || trainPercent === null) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const stageRect = stage.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const stageLeftInContent = stageRect.left - elRect.left + el.scrollLeft;
    const markerCenterPx = stageLeftInContent + (trainPercent / 100) * stageRect.width;
    const desiredLeft = Math.max(
      0,
      Math.min(maxScroll, markerCenterPx - el.clientWidth / 2)
    );
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollTo({
      left: desiredLeft,
      behavior: reducedMotion ? 'auto' : 'smooth',
    });
  }, [trainPercent, stopCount, tripKey]);

  const syncScrollState = () => {
    const el = scrollerRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, Math.round(el.scrollWidth - el.clientWidth));
    setMaxScrollPx(maxScroll);
    setScrollLeftPx(Math.max(0, Math.min(maxScroll, Math.round(el.scrollLeft))));
  };

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    syncScrollState();
    const rafId = window.requestAnimationFrame(syncScrollState);
    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => syncScrollState())
        : null;
    observer?.observe(el);
    window.addEventListener('resize', syncScrollState);
    return () => {
      window.cancelAnimationFrame(rafId);
      observer?.disconnect();
      window.removeEventListener('resize', syncScrollState);
    };
  }, [stopCount, minTrackWidthPx, tripKey]);

  return (
    <>
      <div
        ref={scrollerRef}
        className={canScrollHorizontally ? 'route-gauge-scroller has-slider' : 'route-gauge-scroller'}
        role="region"
        tabIndex={0}
        aria-label={ariaLabel}
        onScroll={syncScrollState}
      >
        <div
          className="route-gauge-inner"
          style={{ minWidth: stopCount > 3 ? `${minTrackWidthPx}px` : '100%' }}
        >
          {/* Top Alternating Station Labels (even = station + official time; odd = opposite actual time) */}
          <div className="route-labels-band is-top">
            {stops.map((stop, idx) => {
              const pct = stopCount > 1 ? (idx / (stopCount - 1)) * 100 : 0;
              if (idx % 2 !== 0) {
                const schedFallback = stop.scheduledArrivalMs ?? stop.scheduledDepartureMs;
                const liveMs =
                  stop.actualOrPredictedArrivalMs ??
                  stop.actualOrPredictedDepartureMs ??
                  (schedFallback !== null && stop.liveDelayMinutes !== null
                    ? schedFallback + stop.liveDelayMinutes * 60_000
                    : null);
                const delayTxt = formatStopDelayText(stop);
                if (liveMs === null && !delayTxt) return null;
                return (
                  <div
                    key={`top-live-${stop.id}`}
                    className={[
                      'route-opposite-pill',
                      'is-top',
                      `dot-${stop.dotStatus.status}`,
                      stop.isPredicted ? 'is-predicted' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    style={{ left: `${pct}%` }}
                  >
                    <span className="route-opposite-time tabular-nums">
                      {liveMs !== null
                        ? `${stop.isPredicted || !positionConfirmed ? 'EST ~' : 'Live '}${formatShortTime(liveMs)}`
                        : stop.isPredicted || !positionConfirmed
                          ? 'EST'
                          : 'Live'}
                    </span>
                    {delayTxt && (
                      <span className={`route-stop-delay dot-${stop.dotStatus.status} tabular-nums`}>
                        {delayTxt}
                      </span>
                    )}
                  </div>
                );
              }
              const isSelected = selectedStopId === stop.id;
              const officialTime = formatShortTime(
                stop.scheduledArrivalMs ?? stop.scheduledDepartureMs
              );
              return (
                <button
                  key={`top-${stop.id}`}
                  type="button"
                  className={[
                    'route-stop-label',
                    stop.leg === 'interchange' ? 'is-interchange' : '',
                    isSelected ? 'is-selected' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  style={{ left: `${pct}%` }}
                  aria-expanded={isSelected}
                  onClick={() => onSelectStop(stop.id)}
                >
                  <span className="route-stop-code tabular-nums">
                    {stop.stationCode}
                    {stop.leg === 'interchange' ? ' ⇄' : ''}
                  </span>
                  <span className="route-stop-name">{stop.stationName}</span>
                  <span className="route-stop-time tabular-nums">
                    {officialTime ? `SCH ${officialTime}` : 'Pass'}
                    {stop.haltMinutes ? ` · ${stop.haltMinutes}m` : ''}
                    {stop.platform ? ` · Platform ${stop.platform}` : ''}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Segmented Horizontal Track + Dots + White Square Train Marker */}
          <div className="route-track-stage" ref={stageRef}>
            <div className="route-track" aria-hidden="true">
              {segments.map((seg) => (
                <div
                  key={seg.id}
                  className={[
                    'route-segment',
                    `seg-${seg.colorInfo.status}`,
                    seg.isUpcoming ? 'is-upcoming' : 'is-passed',
                  ].join(' ')}
                  title={`${seg.fromStop.stationCode} → ${seg.toStop.stationCode}: ${seg.colorInfo.label}${seg.extraMinutes !== null ? ` (${formatDurationMinutes(seg.extraMinutes, { signed: true })})` : ''}`}
                />
              ))}
            </div>

            {/* Station Dots */}
            {stops.map((stop, idx) => {
              const pct = stopCount > 1 ? (idx / (stopCount - 1)) * 100 : 0;
              const isMajor =
                idx === 0 || idx === stopCount - 1 || stop.leg === 'interchange';
              const isSelected = selectedStopId === stop.id;
              const schedDisplay = formatMsIst(
                stop.scheduledArrivalMs ?? stop.scheduledDepartureMs
              );
              const liveDisplay = formatMsIst(
                stop.actualOrPredictedArrivalMs ?? stop.actualOrPredictedDepartureMs
              );

              return (
                <button
                  key={`dot-${stop.id}`}
                  type="button"
                  className={[
                    'route-station-dot',
                    `dot-${stop.dotStatus.status}`,
                    isMajor ? 'is-major' : '',
                    stop.leg === 'interchange' ? 'is-interchange' : '',
                    isSelected ? 'is-selected' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  style={{ left: `${pct}%` }}
                  aria-label={`${stop.stationName} (${stop.stationCode}), ${stop.roleLabel}, scheduled ${schedDisplay}${liveDisplay !== '—' ? `, live or predicted ${liveDisplay}` : ''}, status: ${stop.dotStatus.label}`}
                  aria-expanded={isSelected}
                  onClick={() => onSelectStop(stop.id)}
                />
              );
            })}

            {/* White Square Block (Current Train Position) */}
            {trainPercent !== null && (
              <div
                className="route-train-carrier"
                style={{ left: `${trainPercent}%` }}
                aria-hidden="true"
              >
                <div
                  className={
                    positionConfirmed
                      ? 'route-train-square'
                      : 'route-train-square is-muted'
                  }
                  title={positionLabel}
                />
              </div>
            )}
          </div>

          {/* Bottom Alternating Station Labels (odd = station + official time; even = opposite actual time) */}
          <div className="route-labels-band is-bottom">
            {stops.map((stop, idx) => {
              const pct = stopCount > 1 ? (idx / (stopCount - 1)) * 100 : 0;
              if (idx % 2 === 0) {
                const schedFallback = stop.scheduledArrivalMs ?? stop.scheduledDepartureMs;
                const liveMs =
                  stop.actualOrPredictedArrivalMs ??
                  stop.actualOrPredictedDepartureMs ??
                  (schedFallback !== null && stop.liveDelayMinutes !== null
                    ? schedFallback + stop.liveDelayMinutes * 60_000
                    : null);
                const delayTxt = formatStopDelayText(stop);
                if (liveMs === null && !delayTxt) return null;
                return (
                  <div
                    key={`bot-live-${stop.id}`}
                    className={[
                      'route-opposite-pill',
                      'is-bottom',
                      `dot-${stop.dotStatus.status}`,
                      stop.isPredicted ? 'is-predicted' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    style={{ left: `${pct}%` }}
                  >
                    <span className="route-opposite-time tabular-nums">
                      {liveMs !== null
                        ? `${stop.isPredicted || !positionConfirmed ? 'EST ~' : 'Live '}${formatShortTime(liveMs)}`
                        : stop.isPredicted || !positionConfirmed
                          ? 'EST'
                          : 'Live'}
                    </span>
                    {delayTxt && (
                      <span className={`route-stop-delay dot-${stop.dotStatus.status} tabular-nums`}>
                        {delayTxt}
                      </span>
                    )}
                  </div>
                );
              }
              const isSelected = selectedStopId === stop.id;
              const officialTime = formatShortTime(
                stop.scheduledArrivalMs ?? stop.scheduledDepartureMs
              );
              return (
                <button
                  key={`bot-${stop.id}`}
                  type="button"
                  className={[
                    'route-stop-label',
                    stop.leg === 'interchange' ? 'is-interchange' : '',
                    isSelected ? 'is-selected' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  style={{ left: `${pct}%` }}
                  aria-expanded={isSelected}
                  onClick={() => onSelectStop(stop.id)}
                >
                  <span className="route-stop-code tabular-nums">
                    {stop.stationCode}
                    {stop.leg === 'interchange' ? ' ⇄' : ''}
                  </span>
                  <span className="route-stop-name">{stop.stationName}</span>
                  <span className="route-stop-time tabular-nums">
                    {officialTime ? `SCH ${officialTime}` : 'Pass'}
                    {stop.haltMinutes ? ` · ${stop.haltMinutes}m` : ''}
                    {stop.platform ? ` · Platform ${stop.platform}` : ''}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {(canScrollHorizontally || stopCount > 2) && (
        <div className="route-slider-row">
          <label className="route-slider-label" htmlFor={sliderId}>
            Slide stations ({stopCount})
          </label>
          <input
            id={sliderId}
            type="range"
            min={0}
            max={Math.max(1, maxScrollPx)}
            step={1}
            disabled={!canScrollHorizontally}
            value={canScrollHorizontally ? Math.min(scrollLeftPx, maxScrollPx) : 0}
            className="route-slider-input"
            aria-label={`Slide across ${stopCount} route stations`}
            onChange={(e) => {
              const next = Math.max(0, Math.min(maxScrollPx, Number(e.target.value)));
              setScrollLeftPx(next);
              const el = scrollerRef.current;
              if (el) {
                el.scrollLeft = next;
              }
            }}
          />
        </div>
      )}
    </>
  );
}

export function UnifiedRouteGauge({
  trip,
  evaluation,
  stations,
  leg1Schedule,
  leg2Schedule,
  leg1Observation,
  leg2Observation,
  leg1Snapshot,
  leg2Snapshot,
  nowMs,
  showAllStations,
  onShowAllStationsChange,
}: UnifiedRouteGaugeProps) {
  const [selectedStopId, setSelectedStopId] = useState<string | null>(null);
  const [activeLeg, setActiveLeg] = useState<'leg1' | 'leg2'>('leg1');

  const model = useMemo(
    () =>
      buildUnifiedRouteModel({
        trip,
        evaluation,
        stations,
        leg1Schedule,
        leg2Schedule,
        leg1Observation,
        leg2Observation,
        leg1Snapshot,
        leg2Snapshot,
        showAllStops: showAllStations,
        nowMs,
      }),
    [
      trip,
      evaluation,
      stations,
      leg1Schedule,
      leg2Schedule,
      leg1Observation,
      leg2Observation,
      leg1Snapshot,
      leg2Snapshot,
      showAllStations,
      nowMs,
    ]
  );
  const keyStopCount = useMemo(
    () => model.allStops.filter((s) => s.isKeyStop).length,
    [model.allStops]
  );

  // Split visible stops & segments into two separate journeys:
  // 1) Origin -> Interchange (Leg 1 stops at interchange)
  // 2) Interchange -> Destination (Leg 2 starts at interchange)
  const { leg1Stops, leg1Segments, leg1TrainPct, leg2Stops, leg2Segments, leg2TrainPct } =
    useMemo(() => {
      const interIdx = model.visibleStops.findIndex((s) => s.leg === 'interchange');
      if (interIdx === -1) {
        return {
          leg1Stops: model.visibleStops,
          leg1Segments: model.segments,
          leg1TrainPct: model.trainPercent,
          leg2Stops: [] as RouteStopPoint[],
          leg2Segments: [] as RouteSegment[],
          leg2TrainPct: null as number | null,
        };
      }

      const interStop = model.visibleStops[interIdx];
      const leg1EndStop: RouteStopPoint = {
        ...interStop,
        id: `${interStop.id}-leg1-end`,
        roleLabel: 'Change station (Leg 1 arrival)',
      };
      const nextLeg2Stop = model.visibleStops[interIdx + 1];
      const leg2HasOwnLive =
        evaluation.leg2ObservationState !== 'unavailable' ||
        (nextLeg2Stop !== undefined && nextLeg2Stop.liveDelayMinutes !== null);
      const leg2InterDelay = leg2HasOwnLive
        ? (leg2Observation?.delayMinutes ?? nextLeg2Stop?.liveDelayMinutes ?? null)
        : null;
      const leg2InterDepMs =
        leg2InterDelay !== null && interStop.scheduledDepartureMs !== null
          ? interStop.scheduledDepartureMs + leg2InterDelay * 60_000
          : null;

      const leg2StartStop: RouteStopPoint = {
        ...interStop,
        id: `${interStop.id}-leg2-start`,
        roleLabel: 'Change station (Leg 2 departure)',
        scheduledArrivalMs: null,
        actualOrPredictedArrivalMs: null,
        actualOrPredictedDepartureMs: leg2InterDepMs,
        liveDelayMinutes: leg2InterDelay,
        isPredicted: leg2InterDelay !== null,
        dotStatus: getSegmentColor(leg2InterDelay),
      };

      const l1Stops = [...model.visibleStops.slice(0, interIdx), leg1EndStop];
      const l2Stops = [leg2StartStop, ...model.visibleStops.slice(interIdx + 1)];

      const l1Segs = model.segments
        .filter((s) => s.leg === 'leg1')
        .map((s) => (s.toStop.id === interStop.id ? { ...s, toStop: leg1EndStop } : s));
      const l2Segs = model.segments
        .filter((s) => s.leg === 'leg2')
        .map((s) => (s.fromStop.id === interStop.id ? { ...s, fromStop: leg2StartStop } : s));

      const totalCount = model.visibleStops.length;
      const interPct = totalCount > 1 ? (interIdx / (totalCount - 1)) * 100 : 50;

      let l1Pct: number | null = null;
      let l2Pct: number | null = null;
      if (model.trainPercent <= interPct && interPct > 0) {
        l1Pct = Math.max(0, Math.min(100, (model.trainPercent / interPct) * 100));
      } else if (interPct < 100) {
        l2Pct = Math.max(0, Math.min(100, ((model.trainPercent - interPct) / (100 - interPct)) * 100));
      }

      return {
        leg1Stops: l1Stops,
        leg1Segments: l1Segs,
        leg1TrainPct: l1Pct,
        leg2Stops: l2Stops,
        leg2Segments: l2Segs,
        leg2TrainPct: l2Pct,
      };
    }, [model]);

  const allSplitStops = useMemo(() => [...leg1Stops, ...leg2Stops], [leg1Stops, leg2Stops]);
  const allSplitSegments = useMemo(
    () => [...leg1Segments, ...leg2Segments],
    [leg1Segments, leg2Segments]
  );

  const selectedStop: RouteStopPoint | null = useMemo(() => {
    if (!selectedStopId) return null;
    return allSplitStops.find((s) => s.id === selectedStopId) ?? null;
  }, [allSplitStops, selectedStopId]);

  const selectedSegment = useMemo(() => {
    if (!selectedStop) return null;
    return allSplitSegments.find((seg) => seg.toStop.id === selectedStop.id) ?? null;
  }, [allSplitSegments, selectedStop]);

  const handleToggleStop = (id: string) => {
    setSelectedStopId((curr) => (curr === id ? null : id));
  };

  return (
    <div className="margin-gauge" aria-live="polite">
      <div className="margin-gauge-head">
        <span>
          Worst-case spare time{' '}
          <strong className="tabular-nums">
            {formatDurationMinutes(evaluation.conservativeSlackMinutes)}
          </strong>{' '}
          · alert limit{' '}
          <strong className="tabular-nums">
            {formatDurationMinutes(trip.alertThresholdMinutes)}
          </strong>
        </span>
        <div className="controls-row">
          <span
            className={
              model.positionConfirmed
                ? 'route-pos-pill tabular-nums'
                : 'route-pos-pill is-muted tabular-nums'
            }
          >
            {model.positionLabel}
          </span>
        </div>
      </div>

      {/* Concise Status Legend */}
      <div className="route-legend" aria-label="Route segment color legend">
        <span className="legend-chip legend-on-time">Green: On time</span>
        <span className="legend-chip legend-little-late">Yellow: Slight delay (1–30m)</span>
        <span className="legend-chip legend-very-late">Red: Very late (over 30m)</span>
        {model.hasUnfetchedStops && (
          <span className="legend-chip legend-no-data">No live data</span>
        )}
        <span className="legend-chip legend-train">■ Train position</span>
      </div>

      {/* Sliding Leg 1 / Leg 2 switcher above station window */}
      {leg2Stops.length >= 2 && (
        <div className="leg-switch-row">
          <div className="leg-switch-wrap" role="tablist" aria-label="Choose journey leg">
            <div
              className={activeLeg === 'leg2' ? 'leg-switch-thumb is-leg2' : 'leg-switch-thumb'}
              aria-hidden="true"
            />
            <button
              type="button"
              role="tab"
              aria-selected={activeLeg === 'leg1'}
              className={activeLeg === 'leg1' ? 'leg-switch-btn is-active' : 'leg-switch-btn'}
              onClick={() => setActiveLeg('leg1')}
            >
              Leg 1 · {trip.origin} → {trip.interchange}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeLeg === 'leg2'}
              className={activeLeg === 'leg2' ? 'leg-switch-btn is-active' : 'leg-switch-btn'}
              onClick={() => setActiveLeg('leg2')}
            >
              Leg 2 · {trip.interchange} → {trip.destination}
            </button>
          </div>
          {model.hasKeyStopReduction && (
            <button
              type="button"
              className="btn-toolbar station-scope-toggle"
              aria-pressed={showAllStations}
              title={
                showAllStations
                  ? 'Switch to key stations on the route'
                  : 'Switch to all stations on the route'
              }
              onClick={() => onShowAllStationsChange(!showAllStations)}
            >
              {showAllStations
                ? `All stations (${model.allStops.length.toLocaleString()})`
                : `Key stations (${keyStopCount.toLocaleString()})`}
            </button>
          )}
        </div>
      )}

      {/* Active Leg Station Window with pixel-accurate slider */}
      {activeLeg === 'leg1' || leg2Stops.length < 2 ? (
        <LegRouteTrack
          key="leg1"
          ariaLabel={`First train route from ${trip.origin} to ${trip.interchange}.`}
          stops={leg1Stops}
          segments={leg1Segments}
          trainPercent={leg1TrainPct}
          positionConfirmed={model.positionConfirmed}
          positionLabel={model.positionLabel}
          selectedStopId={selectedStopId}
          onSelectStop={handleToggleStop}
          sliderId="route-station-slider-leg1"
          tripKey={`${trip.tripId}-leg1`}
        />
      ) : (
        <LegRouteTrack
          key="leg2"
          ariaLabel={`Second train route from ${trip.interchange} to ${trip.destination}.`}
          stops={leg2Stops}
          segments={leg2Segments}
          trainPercent={leg2TrainPct}
          positionConfirmed={model.positionConfirmed}
          positionLabel={model.positionLabel}
          selectedStopId={selectedStopId}
          onSelectStop={handleToggleStop}
          sliderId="route-station-slider-leg2"
          tripKey={`${trip.tripId}-leg2`}
        />
      )}

      {/* Interchange Transfer Summary & Missing Intermediate Stops Note */}
      <div className="route-gauge-footnotes">
        <span className="tabular-nums">
          Change at <strong>{trip.interchange}</strong>: {evaluation.minimumTransferMinutes}m walk
          + {evaluation.boardingCutoffMinutes}m cutoff
        </span>
        {!model.hasFetchedApiStops ? (
          <span>
            Showing start ({trip.origin}) and destination ({trip.destination}) until live data is
            available.
          </span>
        ) : !model.hasIntermediateStops ? (
          <span>
            Intermediate stop details are not available for this trip; showing main route stops.
          </span>
        ) : (
          <span>Tap any station dot or name for stop details.</span>
        )}
      </div>

      {/* Compact Station Detail Panel */}
      {selectedStop && (
        <div
          className="station-detail-card"
          role="region"
          aria-label={`Details for ${selectedStop.stationName}`}
        >
          <div className="station-detail-head">
            <div className="controls-row">
              <strong className="mono">{selectedStop.stationCode}</strong>
              <span>{selectedStop.stationName}</span>
              <span
                className={`legend-chip legend-${
                  selectedStop.dotStatus.status === 'on_time'
                    ? 'on-time'
                    : selectedStop.dotStatus.status === 'little_late'
                      ? 'little-late'
                      : selectedStop.dotStatus.status === 'very_late'
                        ? 'very-late'
                        : 'no-data'
                }`}
              >
                {selectedStop.dotStatus.label}
              </span>
            </div>
            <button
              type="button"
              className="btn-ghost station-detail-close"
              aria-label="Close station details"
              onClick={() => setSelectedStopId(null)}
            >
              ×
            </button>
          </div>

          <div className="station-detail-grid tabular-nums">
            <div>
              <span className="detail-k">Stop type</span>
              <span className="detail-v">{selectedStop.roleLabel}</span>
            </div>
            <div>
              <span className="detail-k">Scheduled arrival / departure</span>
              <span className="detail-v">
                {formatMsIst(selectedStop.scheduledArrivalMs)} /{' '}
                {formatMsIst(selectedStop.scheduledDepartureMs)}
              </span>
            </div>
            <div>
              <span className="detail-k">Expected arrival</span>
              <span className="detail-v">
                {formatMsIst(selectedStop.actualOrPredictedArrivalMs)}
              </span>
            </div>
            <div>
              <span className="detail-k">Extra time on this stretch</span>
              <span className="detail-v">
                {selectedSegment && selectedSegment.extraMinutes !== null
                  ? formatDurationMinutes(selectedSegment.extraMinutes, { signed: true })
                  : selectedStop.liveDelayMinutes !== null
                    ? formatDurationMinutes(selectedStop.liveDelayMinutes, { signed: true })
                    : 'No live data'}
              </span>
            </div>
            <div>
              <span className="detail-k">Stop time / platform</span>
              <span className="detail-v">
                {selectedStop.haltMinutes !== null ? `${selectedStop.haltMinutes}m stop` : '—'}
                {selectedStop.platform ? ` · Platform ${selectedStop.platform}` : ''}
              </span>
            </div>
            <div>
              <span className="detail-k">Data source</span>
              <span className="detail-v">{selectedStop.sourceNote}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
