import { useEffect, useMemo, useState } from 'react';
import { SearchableCombobox } from './components/StationCombobox';
import { UnifiedRouteGauge } from './components/UnifiedRouteGauge';
import type { TripPackViewModel } from './contracts';
import {
  completeTrip,
  createTrip,
  getCorridorTrains,
  getRememberedPhone,
  getStations,
  getTripPack,
  optInSms,
  optOutSms,
  setRememberedPhone,
  updateTripPreferences,
  type CorridorTrain,
  type StationOption,
} from './api/server-client';
import { clearAction, enqueueAction, loadPendingActions, savePendingActions, type PendingAction } from './offline-queue';

const PACK_CACHE_KEY = 'transferiq:last_pack_v2';

function formatIso(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', day: '2-digit', month: 'short' });
}

function riskTone(risk: string): string {
  if (risk === 'SAFE') return 'status-safe';
  if (risk === 'AT_RISK') return 'status-risk';
  if (risk === 'LIKELY_MISSED') return 'status-missed';
  return 'status-unknown';
}

function loadCachedPack(): TripPackViewModel | null {
  try {
    const raw = localStorage.getItem(PACK_CACHE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as TripPackViewModel;
  } catch { return null; }
}
function saveCachedPack(pack: TripPackViewModel) {
  try { localStorage.setItem(PACK_CACHE_KEY, JSON.stringify(pack)); } catch { /* ignore */ }
}
function clearCachedPack() {
  try { localStorage.removeItem(PACK_CACHE_KEY); } catch { /* ignore */ }
}

export function App() {
  const today = new Date().toISOString().slice(0, 10);
  const [stations, setStations] = useState<StationOption[]>([]);
  const [origin, setOrigin] = useState('');
  const [interchange, setInterchange] = useState('');
  const [destination, setDestination] = useState('');
  const [travelDate, setTravelDate] = useState(today);
  const [leg1Options, setLeg1Options] = useState<CorridorTrain[]>([]);
  const [leg2Options, setLeg2Options] = useState<CorridorTrain[]>([]);
  const [leg1TrainNumber, setLeg1TrainNumber] = useState('');
  const [leg2TrainNumber, setLeg2TrainNumber] = useState('');
  const [minTransferMinutes, setMinTransferMinutes] = useState(20);
  const [alertThresholdMinutes, setAlertThresholdMinutes] = useState(15);

  const [pack, setPack] = useState<TripPackViewModel | null>(() => loadCachedPack());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(!navigator.onLine);

  // SMS / offline notification state (UI only; logic on server)
  const [smsEnabled, setSmsEnabled] = useState<boolean>(false);
  const [phone, setPhone] = useState<string>(() => getRememberedPhone());
  const [rememberPhone, setRememberPhone] = useState<boolean>(() => Boolean(getRememberedPhone()));
  const [smsBusy, setSmsBusy] = useState(false);
  const [smsMessage, setSmsMessage] = useState<string | null>(null);
  const [pendingActions, setPendingActions] = useState<PendingAction[]>(() => loadPendingActions());

  useEffect(() => {
    const on = () => setOffline(false);
    const off = () => setOffline(true);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);

  useEffect(() => {
    getStations().then(setStations).catch((e) => setError(`Could not load stations: ${e.message}`));
  }, []);

  useEffect(() => {
    setLeg1TrainNumber('');
    setLeg1Options([]);
    if (!origin || !interchange || origin === interchange) return;
    getCorridorTrains(origin, interchange).then(setLeg1Options).catch(() => setLeg1Options([]));
  }, [origin, interchange]);

  useEffect(() => {
    setLeg2TrainNumber('');
    setLeg2Options([]);
    if (!interchange || !destination || interchange === destination) return;
    getCorridorTrains(interchange, destination).then(setLeg2Options).catch(() => setLeg2Options([]));
  }, [interchange, destination]);

  // poll pack when we have an active trip
  useEffect(() => {
    if (!pack?.trip?.tripId || offline) return;
    if (pack.trip.status !== 'ACTIVE') return;
    const id = window.setInterval(async () => {
      try {
        const next = await getTripPack(pack.trip.tripId, { refresh: true });
        setPack(next);
        saveCachedPack(next);
        setSmsEnabled(next.notificationState.enabled);
      } catch {
        // keep last pack
      }
    }, 30000);
    return () => window.clearInterval(id);
  }, [pack?.trip?.tripId, pack?.trip?.status, offline]);

  useEffect(() => {
    if (pack) setSmsEnabled(pack.notificationState.enabled);
  }, [pack?.notificationState.enabled]);

  const canCreate = origin && interchange && destination && leg1TrainNumber && leg2TrainNumber && origin !== interchange && interchange !== destination && origin !== destination;

  async function handleCreateTrip() {
    if (!canCreate) return;
    setLoading(true); setError(null); setSmsMessage(null);
    try {
      const res = await createTrip({
        origin, interchange, destination, travelDate,
        leg1TrainNumber, leg2TrainNumber,
        minTransferMinutes, alertThresholdMinutes,
      });
      setPack(res.pack);
      saveCachedPack(res.pack);
      setSmsEnabled(res.pack.notificationState.enabled);
    } catch (e: any) {
      setError(e.message ?? 'Failed to create trip');
    } finally {
      setLoading(false);
    }
  }

  async function handleRefresh() {
    if (!pack?.trip?.tripId) return;
    setLoading(true); setError(null);
    try {
      const next = await getTripPack(pack.trip.tripId, { refresh: true });
      setPack(next);
      saveCachedPack(next);
    } catch (e: any) {
      const msg = e.message ?? String(e);
      if (/not found|expired/i.test(msg)) {
        setError('Trip not found on server (ended/expired). Showing local cached copy if available.');
      } else {
        setError(`Refresh failed: ${msg}`);
      }
    } finally { setLoading(false); }
  }

  async function flushPendingActions() {
    if (offline) return;
    const actions = loadPendingActions();
    if (actions.length === 0) return;
    const remaining: PendingAction[] = [];
    let didComplete = false;
    for (const action of actions) {
      try {
        if (action.type === 'sms_opt_in') await optInSms(action.tripId, action.phoneE164);
        if (action.type === 'sms_opt_out') await optOutSms(action.tripId);
        if (action.type === 'complete_trip') { await completeTrip(action.tripId); didComplete = true; }
      } catch {
        remaining.push(action);
      }
    }
    savePendingActionsLocal(remaining);
    if (pack?.trip?.tripId && remaining.length !== actions.length && !didComplete) {
      try {
        const next = await getTripPack(pack.trip.tripId, { refresh: false });
        setPack(next); saveCachedPack(next); setSmsEnabled(next.notificationState.enabled);
      } catch {
        // ignore (may have been deleted/expired)
      }
    }
  }

  function savePendingActionsLocal(actions: PendingAction[]) {
    setPendingActions(actions);
    savePendingActions(actions);
  }

  useEffect(() => {
    if (!offline) { void flushPendingActions(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offline]);

  async function handleSmsToggle(nextEnabled: boolean) {
    if (!pack?.trip?.tripId) { setSmsMessage('Create a trip first.'); return; }
    setSmsMessage(null);
    if (!nextEnabled) {
      if (offline) {
        savePendingActionsLocal(enqueueAction({ type: 'sms_opt_out', tripId: pack.trip.tripId }));
        setSmsEnabled(false);
        setSmsMessage('Offline: SMS opt-out queued and will sync when online.');
        return;
      }
      setSmsBusy(true);
      try {
        await optOutSms(pack.trip.tripId);
        const next = await getTripPack(pack.trip.tripId);
        setPack(next); saveCachedPack(next); setSmsEnabled(false);
        setSmsMessage('Offline SMS alerts disabled for this trip. Server contact removed.');
      } catch (e: any) { setSmsMessage(e.message); }
      finally { setSmsBusy(false); }
      return;
    }
    // enabling
    setSmsEnabled(true);
  }

  async function handleSaveSms() {
    if (!pack?.trip?.tripId) return;
    const normalized = phone.trim();
    if (!normalized) { setSmsMessage('Enter a phone number (E.164, e.g. +919876543210).'); return; }
    if (rememberPhone) setRememberedPhone(normalized); else setRememberedPhone('');
    if (offline) {
      savePendingActionsLocal(enqueueAction({ type: 'sms_opt_in', tripId: pack.trip.tripId, phoneE164: normalized }));
      setSmsEnabled(true);
      setSmsMessage('Offline: SMS opt-in queued. It will be sent to server when online (number stored locally only for this device).');
      return;
    }
    setSmsBusy(true); setSmsMessage(null);
    try {
      const res = await optInSms(pack.trip.tripId, normalized);
      const next = res.pack ?? await getTripPack(pack.trip.tripId);
      setPack(next); saveCachedPack(next); setSmsEnabled(true);
      setSmsMessage(`Offline SMS alerts enabled for this trip. ${res.notificationState.maskedPhone ? `Number: ${res.notificationState.maskedPhone}` : ''}`);
      savePendingActionsLocal(clearAction({ type: 'sms_opt_in', tripId: pack.trip.tripId, phoneE164: normalized }));
    } catch (e: any) {
      setSmsMessage(e.message ?? 'Failed to enable SMS alerts');
    } finally { setSmsBusy(false); }
  }

  function handleForgetPhone() {
    setRememberedPhone('');
    setRememberPhone(false);
    setPhone('');
    setSmsMessage('Saved phone number removed from this device.');
  }

  async function handleEndTrip() {
    if (!pack?.trip?.tripId) return;
    if (offline) {
      const ended: TripPackViewModel = { ...pack, trip: { ...pack.trip, status: 'COMPLETED' }, notificationState: { enabled: false, maskedPhone: null, consentAtIso: null } };
      setPack(ended); saveCachedPack(ended); setSmsEnabled(false);
      savePendingActionsLocal(enqueueAction({ type: 'complete_trip', tripId: pack.trip.tripId }));
      setSmsMessage('Offline: trip end queued. Server records will be deleted when online. Local copy kept on this device.');
      return;
    }
    setLoading(true); setError(null);
    try {
      await completeTrip(pack.trip.tripId);
      const ended: TripPackViewModel = {
        ...pack,
        trip: { ...pack.trip, status: 'COMPLETED' },
        notificationState: { enabled: false, maskedPhone: null, consentAtIso: null },
      };
      setPack(ended);
      saveCachedPack(ended); // keep local copy for reference (server deleted)
      setSmsEnabled(false);
      setSmsMessage('Trip ended. Server-side trip/contact records deleted. Local copy kept on this device.');
      savePendingActionsLocal(clearAction({ type: 'complete_trip', tripId: pack.trip.tripId }));
    } catch (e: any) {
      setError(e.message ?? 'Failed to end trip');
    } finally { setLoading(false); }
  }

  const stationOptions = useMemo(() => stations.map((s) => ({ code: s.code, name: s.name })), [stations]);
  const leg1Combo = useMemo(() => leg1Options.map((t) => ({ code: t.trainNumber, name: `${t.trainName} (${t.departure ?? '—'} → ${t.arrival ?? '—'})` })), [leg1Options]);
  const leg2Combo = useMemo(() => leg2Options.map((t) => ({ code: t.trainNumber, name: `${t.trainName} (${t.departure ?? '—'} → ${t.arrival ?? '—'})` })), [leg2Options]);

  const evaln = pack?.latestEvaluation;
  const trip = pack?.trip;

  return (
    <main className="app-shell">
      <header className="hero">
        <div>
          <p className="eyebrow">TransferIQ / Fog Mode</p>
          <h1>Connection Risk Monitor</h1>
          <p className="subtle">Server-computed risk, timeline, and offline SMS alerts. UI renders server data only.</p>
        </div>
        <div className={`network-pill ${offline ? 'offline' : 'online'}`}>
          {offline ? 'Offline (showing last server snapshot)' : 'Online'}
        </div>
      </header>

      {error ? <div className="banner banner-error" role="alert">{error}</div> : null}
      {offline ? <div className="banner banner-warn">You are offline. Showing the last server-computed trip snapshot. No client-side recomputation. Actions like SMS opt-in/end trip will be queued and synced when online.</div> : null}
      {pendingActions.length > 0 ? <div className="banner banner-info">Pending sync actions: {pendingActions.length} (will retry when online).</div> : null}

      <section className="panel">
        <h2>Plan connection</h2>
        <div className="form-grid">
          <SearchableCombobox id="origin" label="Origin station" value={origin} options={stationOptions} placeholder="Type origin code/name" onChange={setOrigin} />
          <SearchableCombobox id="interchange" label="Interchange station" value={interchange} options={stationOptions} placeholder="Type interchange code/name" onChange={setInterchange} />
          <SearchableCombobox id="destination" label="Destination station" value={destination} options={stationOptions} placeholder="Type destination code/name" onChange={setDestination} />
          <label className="field">
            <span>Travel date</span>
            <input type="date" value={travelDate} onChange={(e) => setTravelDate(e.target.value)} />
          </label>
          <SearchableCombobox id="leg1" label="Leg 1 train (origin → interchange)" value={leg1TrainNumber} options={leg1Combo} placeholder={origin && interchange ? 'Select leg 1 train' : 'Pick origin & interchange first'} onChange={setLeg1TrainNumber} disabled={!origin || !interchange} />
          <SearchableCombobox id="leg2" label="Leg 2 train (interchange → destination)" value={leg2TrainNumber} options={leg2Combo} placeholder={interchange && destination ? 'Select leg 2 train' : 'Pick interchange & destination first'} onChange={setLeg2TrainNumber} disabled={!interchange || !destination} />
          <label className="field">
            <span>Min transfer (min)</span>
            <input type="number" min={5} max={120} value={minTransferMinutes} onChange={(e) => setMinTransferMinutes(Number(e.target.value || 20))} />
          </label>
          <label className="field">
            <span>Alert threshold (min slack)</span>
            <input type="number" min={0} max={120} value={alertThresholdMinutes} onChange={(e) => setAlertThresholdMinutes(Number(e.target.value || 15))} />
          </label>
        </div>
        <div className="actions">
          <button className="btn primary" onClick={handleCreateTrip} disabled={!canCreate || loading}>
            {loading ? 'Working…' : 'Create / Update trip (server)'}
          </button>
          <button className="btn" onClick={handleRefresh} disabled={!pack?.trip?.tripId || loading || offline || pack.trip.status !== 'ACTIVE'}>Refresh from server</button>
          {pack?.trip?.tripId && pack.trip.status === 'ACTIVE' ? <button className="btn danger" onClick={handleEndTrip} disabled={loading}>{offline ? 'End trip (queue delete)' : 'End trip (delete server records)'}</button> : null}
          {pack?.trip?.tripId && pack.trip.status === 'ACTIVE' ? <button className="btn" disabled={loading || offline} onClick={async () => {
            if (!pack?.trip?.tripId) return;
            setLoading(true); setError(null);
            try {
              const res = await updateTripPreferences(pack.trip.tripId, { minTransferMinutes, alertThresholdMinutes });
              setPack(res.pack); saveCachedPack(res.pack);
            } catch (e: any) { setError(e.message ?? 'Failed to update preferences'); }
            finally { setLoading(false); }
          }}>Apply preferences to active trip</button> : null}
        </div>
        <p className="subtle">No business logic runs in the UI. The server computes risk, gauge, fallbacks, and SMS eligibility.</p>
      </section>

      {pack && trip && evaln ? (
        <>
          <section className="panel">
            <div className="panel-header">
              <h2>Live trip status (server-computed)</h2>
              <div style={{display:'flex', gap:8, alignItems:'center'}}>
                <span className={`status-pill status-neutral`}>{trip.status}</span>
                <span className={`status-pill ${riskTone(evaln.riskLevel)}`}>{evaln.riskLevel}</span>
              </div>
            </div>
            <p className="subtle">{pack.dataFreshnessNote}</p>
            <div className="summary-grid">
              <div className="summary-item"><span className="label">Trip</span><span className="value">{trip.origin} → {trip.interchange} → {trip.destination}</span></div>
              <div className="summary-item"><span className="label">Travel date</span><span className="value">{trip.travelDate}</span></div>
              <div className="summary-item"><span className="label">Leg 1</span><span className="value">{trip.leg1.trainNumber} {trip.leg1.trainName}</span></div>
              <div className="summary-item"><span className="label">Leg 2</span><span className="value">{trip.leg2.trainNumber} {trip.leg2.trainName}</span></div>
              <div className="summary-item"><span className="label">Predicted leg 1 arrival</span><span className="value">{formatIso(evaln.predictedLeg1Arrival.expectedIso)}</span></div>
              <div className="summary-item"><span className="label">Leg 2 effective departure</span><span className="value">{formatIso(evaln.leg2EffectiveDepartureIso)}</span></div>
              <div className="summary-item"><span className="label">Conservative slack</span><span className="value">{evaln.conservativeSlackMinutes ?? '—'} min</span></div>
              <div className="summary-item"><span className="label">Server time</span><span className="value">{formatIso(pack.serverTimeIso)}</span></div>
              <div className="summary-item"><span className="label">Trip expires</span><span className="value">{formatIso(trip.expiresAtIso)}</span></div>
            </div>
            <div className="explain-box">
              <strong>What this means:</strong>
              <p>{evaln.explanation}</p>
              <p className="subtle"><strong>Recommended:</strong> {evaln.recommendedAction}</p>
            </div>
          </section>

          <section className="panel">
            <div className="panel-header">
              <h2>Tracking view</h2>
              <span className="status-pill status-neutral">{pack.gauge.phaseLabel}</span>
            </div>
            <UnifiedRouteGauge gauge={pack.gauge} />
          </section>

          <section className="panel">
            <div className="panel-header">
              <h2>Offline SMS alerts (server-sent)</h2>
              <span className={`status-pill ${smsEnabled ? 'status-safe' : 'status-neutral'}`}>{smsEnabled ? 'Enabled for this trip' : 'Off'}</span>
            </div>
            <p className="subtle">
              When enabled, the server sends SMS alerts for this trip only (when policy triggers). No SMS is sent just because your network is choppy.
              Phone number is stored on the server only for the active trip and deleted when the trip ends/expires. “Remember on this device” stores it locally only.
            </p>
            <label className="toggle-row">
              <input type="checkbox" checked={smsEnabled} onChange={(e) => handleSmsToggle(e.target.checked)} disabled={smsBusy || !pack.trip.tripId} />
              <span>Enable offline SMS alerts for this trip</span>
            </label>

            {smsEnabled ? (
              <div className="sms-box">
                <label className="field">
                  <span>Mobile number (E.164)</span>
                  <input type="tel" placeholder="+919876543210" value={phone} onChange={(e) => setPhone(e.target.value)} />
                </label>
                <label className="toggle-row">
                  <input type="checkbox" checked={rememberPhone} onChange={(e) => setRememberPhone(e.target.checked)} />
                  <span>Remember on this device for future trips (local only)</span>
                </label>
                <div className="actions">
                  <button className="btn primary" onClick={handleSaveSms} disabled={smsBusy}>{smsBusy ? 'Saving…' : offline ? 'Queue SMS opt-in (sync when online)' : 'Save SMS opt-in (server)'}</button>
                  <button className="btn" onClick={handleForgetPhone} type="button">Forget saved number (this device)</button>
                </div>
                <p className="subtle">Current server status: {pack.notificationState.enabled ? `enabled (${pack.notificationState.maskedPhone ?? 'masked'})` : 'not enabled'}</p>
              </div>
            ) : null}
            {smsMessage ? <div className="banner banner-info">{smsMessage}</div> : null}
          </section>

          <section className="panel">
            <h2>Fallback options (server-computed)</h2>
            {pack.fallbackOptions.length === 0 ? <p className="subtle">No fallback options found.</p> : (
              <div className="fallback-list">
                {pack.fallbackOptions.map((f) => (
                  <div key={`${f.trainNumber}-${f.departureIso}`} className="fallback-item">
                    <div className="fallback-main">
                      <strong>{f.trainNumber}</strong> {f.trainName}
                    </div>
                    <div className="fallback-meta">
                      <span>Dep {formatIso(f.departureIso)}</span>
                      <span>Arr {formatIso(f.arrivalIso)}</span>
                      <span className="muted">{f.note}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      ) : (
        <section className="panel">
          <h2>No trip loaded</h2>
          <p className="subtle">Create a trip to get a server-computed plan. If you were offline, the last cached server snapshot will appear here.</p>
        </section>
      )}
    </main>
  );
}
