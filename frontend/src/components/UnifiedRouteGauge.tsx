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

function formatShortTime(ms: number | null): string {
  if (ms === null) return '';
  const ist = new Date(ms + 330 * 60_000);
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const mm = String(ist.getUTCMinutes()).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const mon = SHORT_MONTHS[ist.getUTCMonth()] ?? '';
  return `${hh}:${mm}, ${dd} ${mon}`;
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
}: UnifiedRouteGaugeProps) {
  const [showAllStops, setShowAllStops] = useState(false);
  const [selectedStopId, setSelectedStopId] = useState<string | null>(null);
  const [sliderValue, setSliderValue] = useState(0);
  const [canScrollHorizontally, setCanScrollHorizontally] = useState(false);
  const scrollerRef = useRef<HTMLDivElement | null>(null);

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
        showAllStops,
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
      showAllStops,
      nowMs,
    ]
  );

  // Auto-scroll horizontally toward the white square train marker when route or train position updates
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    const targetCenter = (model.trainPercent / 100) * el.scrollWidth;
    const desiredLeft = Math.max(0, targetCenter - el.clientWidth / 2);
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollTo({
      left: desiredLeft,
      behavior: reducedMotion ? 'auto' : 'smooth',
    });
  }, [model.trainPercent, model.visibleStops.length, trip.tripId]);

  const selectedStop: RouteStopPoint | null = useMemo(() => {
    if (!selectedStopId) return null;
    return model.visibleStops.find((s) => s.id === selectedStopId) ?? null;
  }, [model.visibleStops, selectedStopId]);

  const selectedSegment = useMemo(() => {
    if (!selectedStop) return null;
    return model.segments.find((seg) => seg.toStop.id === selectedStop.id) ?? null;
  }, [model.segments, selectedStop]);

  const stopCount = model.visibleStops.length;
  const minTrackWidthPx = Math.max(320, Math.max(1, stopCount - 1) * 136 + 124);
  const interchangeIndex = model.visibleStops.findIndex((s) => s.leg === 'interchange');
  const interchangePct =
    stopCount > 1 && interchangeIndex !== -1 ? (interchangeIndex / (stopCount - 1)) * 100 : null;

  const syncScrollState = () => {
    const el = scrollerRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const scrollable = maxScroll > 4;
    setCanScrollHorizontally(scrollable);
    setSliderValue(scrollable ? Math.round((el.scrollLeft / maxScroll) * 1000) : 0);
  };

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    syncScrollState();
    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => syncScrollState())
        : null;
    observer?.observe(el);
    window.addEventListener('resize', syncScrollState);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', syncScrollState);
    };
  }, [stopCount, minTrackWidthPx, showAllStops, model.hasFetchedApiStops, trip.tripId]);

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
          {model.hasKeyStopReduction && (
            <button
              type="button"
              className="btn-toolbar route-stops-toggle"
              aria-pressed={showAllStops}
              onClick={() => setShowAllStops((prev) => !prev)}
            >
              {showAllStops
                ? `Key stops (${model.allStops.filter((s) => s.isKeyStop).length})`
                : `All stops (${model.allStops.length})`}
            </button>
          )}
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

      {/* Horizontal Scrollable Integrated Route & Stoppage Track */}
      <div
        ref={scrollerRef}
        className={canScrollHorizontally ? 'route-gauge-scroller has-slider' : 'route-gauge-scroller'}
        role="region"
        tabIndex={0}
        aria-label={`Route stoppage bar from ${trip.origin} through ${trip.interchange} to ${trip.destination}. ${model.positionLabel}.`}
        onScroll={syncScrollState}
      >
        <div
          className="route-gauge-inner"
          style={{ minWidth: stopCount > 3 ? `${minTrackWidthPx}px` : '100%' }}
        >
          {/* Top Alternating Station Labels (even indices: 0, 2, 4...) */}
          <div className="route-labels-band is-top">
            {model.visibleStops.map((stop, idx) => {
              if (idx % 2 !== 0) return null;
              const pct = stopCount > 1 ? (idx / (stopCount - 1)) * 100 : 0;
              const isSelected = selectedStop?.id === stop.id;
              const timeDisplay = formatShortTime(
                stop.actualOrPredictedArrivalMs ??
                  stop.actualOrPredictedDepartureMs ??
                  stop.scheduledArrivalMs ??
                  stop.scheduledDepartureMs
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
                  onClick={() =>
                    setSelectedStopId((curr) => (curr === stop.id ? null : stop.id))
                  }
                >
                  <span className="route-stop-code tabular-nums">
                    {stop.stationCode}
                    {stop.leg === 'interchange' ? ' ⇄' : ''}
                  </span>
                  <span className="route-stop-name">{stop.stationName}</span>
                  <span className="route-stop-time tabular-nums">
                    {timeDisplay}
                    {stop.haltMinutes ? ` · ${stop.haltMinutes}m` : ''}
                    {stop.platform ? ` · Platform ${stop.platform}` : ''}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Segmented Horizontal Track + Dots + White Square Train Marker */}
          <div className="route-track-stage">
            <div className="route-track" aria-hidden="true">
              {model.segments.map((seg) => (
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

            {/* Prominent Interchange Boundary Marker */}
            {interchangePct !== null && (
              <div
                className="route-interchange-pin"
                style={{ left: `${interchangePct}%` }}
                aria-hidden="true"
              />
            )}

            {/* Station Dots */}
            {model.visibleStops.map((stop, idx) => {
              const pct = stopCount > 1 ? (idx / (stopCount - 1)) * 100 : 0;
              const isMajor =
                idx === 0 || idx === stopCount - 1 || stop.leg === 'interchange';
              const isSelected = selectedStop?.id === stop.id;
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
                  onClick={() =>
                    setSelectedStopId((curr) => (curr === stop.id ? null : stop.id))
                  }
                />
              );
            })}

            {/* White Square Block (Current Train Position) using compositor-only transform */}
            <div
              className="route-train-carrier"
              style={{ transform: `translateX(${model.trainPercent}%)` }}
              aria-hidden="true"
            >
              <div
                className={
                  model.positionConfirmed
                    ? 'route-train-square'
                    : 'route-train-square is-muted'
                }
                title={model.positionLabel}
              />
            </div>
          </div>

          {/* Bottom Alternating Station Labels (odd indices: 1, 3, 5...) */}
          <div className="route-labels-band is-bottom">
            {model.visibleStops.map((stop, idx) => {
              if (idx % 2 === 0) return null;
              const pct = stopCount > 1 ? (idx / (stopCount - 1)) * 100 : 0;
              const isSelected = selectedStop?.id === stop.id;
              const timeDisplay = formatShortTime(
                stop.actualOrPredictedArrivalMs ??
                  stop.actualOrPredictedDepartureMs ??
                  stop.scheduledArrivalMs ??
                  stop.scheduledDepartureMs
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
                  onClick={() =>
                    setSelectedStopId((curr) => (curr === stop.id ? null : stop.id))
                  }
                >
                  <span className="route-stop-code tabular-nums">
                    {stop.stationCode}
                    {stop.leg === 'interchange' ? ' ⇄' : ''}
                  </span>
                  <span className="route-stop-name">{stop.stationName}</span>
                  <span className="route-stop-time tabular-nums">
                    {timeDisplay}
                    {stop.haltMinutes ? ` · ${stop.haltMinutes}m` : ''}
                    {stop.platform ? ` · Platform ${stop.platform}` : ''}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Horizontal Station Slider when route overflows container */}
      {canScrollHorizontally && (
        <div className="route-slider-row">
          <label className="route-slider-label" htmlFor="route-station-slider">
            Slide stations ({stopCount})
          </label>
          <input
            id="route-station-slider"
            type="range"
            min={0}
            max={1000}
            step={1}
            value={sliderValue}
            className="route-slider-input"
            aria-label={`Slide across ${stopCount} route stations`}
            onChange={(e) => {
              const next = Number(e.target.value);
              setSliderValue(next);
              const el = scrollerRef.current;
              if (el) {
                const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
                el.scrollLeft = (next / 1000) * maxScroll;
              }
            }}
          />
        </div>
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
              <span className={`legend-chip legend-${selectedStop.dotStatus.status === 'on_time' ? 'on-time' : selectedStop.dotStatus.status === 'little_late' ? 'little-late' : selectedStop.dotStatus.status === 'very_late' ? 'very-late' : 'no-data'}`}>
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
