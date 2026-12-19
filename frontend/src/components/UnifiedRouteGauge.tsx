import type { GaugeViewModel } from '../contracts';

interface Props {
  gauge: GaugeViewModel;
}

export function UnifiedRouteGauge({ gauge }: Props) {
  const { stops, segments, trainPercent, phaseLabel, positionLabel } = gauge;
  return (
    <div className="gauge-card">
      <div className="gauge-header">
        <div>
          <div className="gauge-phase">{phaseLabel}</div>
          <div className="gauge-position">{positionLabel}</div>
        </div>
        <div className="gauge-percent">{Math.round(trainPercent)}%</div>
      </div>

      <div className="gauge-track" aria-label="Journey progress">
        <div className="gauge-track-base" />
        <div className="gauge-track-fill" style={{ width: `${trainPercent}%` }} />
        {stops.map((stop, i) => {
          const left = stops.length > 1 ? (i / (stops.length - 1)) * 100 : 0;
          return (
            <div
              key={stop.id}
              className={`gauge-stop gauge-stop-${stop.leg} ${stop.isCurrentTrain ? 'is-current' : ''}`}
              style={{ left: `${left}%` }}
              title={`${stop.stationCode} ${stop.stationName}`}
            >
              <span className={`gauge-dot dot-${stop.dotStatus.status}`} />
            </div>
          );
        })}
        <div className="gauge-train" style={{ left: `${trainPercent}%` }} aria-hidden="true">🚆</div>
      </div>

      <div className="gauge-stops">
        {stops.map((stop) => (
          <div key={stop.id} className={`gauge-stop-row ${stop.isCurrentTrain ? 'current' : ''}`}>
            <div className="gauge-stop-main">
              <span className="gauge-stop-code">{stop.stationCode}</span>
              <span className="gauge-stop-name">{stop.stationName}</span>
              <span className="gauge-stop-role">{stop.roleLabel}</span>
            </div>
            <div className="gauge-stop-meta">
              <span>{stop.scheduledArrivalIso ? new Date(stop.scheduledArrivalIso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '—'}</span>
              <span className={`pill pill-${stop.dotStatus.status}`}>{stop.dotStatus.label}</span>
            </div>
          </div>
        ))}
      </div>
      {segments.length === 0 ? <div className="muted">No segment data yet.</div> : null}
    </div>
  );
}
