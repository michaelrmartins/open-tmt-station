import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BatteryCharging, BatteryFull, BatteryLow, BatteryMedium, CircuitBoard, Clock, Cpu, Hourglass, Plug, PlugZap, Sun, TrendingDown, TrendingUp, Zap } from 'lucide-react';
import { ScaleBar } from './charts.jsx';
import { Card, CardHeader, Divider, IconChip, Pill, Skeleton, Stat, TrendPill, ICON_STROKE } from './ui.jsx';
import { FLOW_STATE, TONES, batteryTone, label } from '../lib/labels.js';
import { fmtCurrent, fmtDateTime, fmtDuration, fmtEnergy, fmtHours, fmtNum, fmtPower, fmtSigned, fmtTime } from '../lib/format.js';

// ---------------------------------------------------------------------------
// Battery
// ---------------------------------------------------------------------------
function BatteryGlyph({ percent, tone, charging }) {
  const t = TONES[tone];
  const p = Math.max(0, Math.min(100, percent ?? 0));
  return (
    <div className="relative flex items-center" aria-hidden="true">
      <div className="relative h-[72px] w-[150px] rounded-[22px] border-[2.5px] p-[5px]" style={{ borderColor: 'var(--track-strong)' }}>
        <div className="h-full rounded-[15px] transition-[width] duration-1000 ease-out" style={{ width: `${Math.max(p, 4)}%`, background: `linear-gradient(180deg, ${t.line}, ${t.fg})`, opacity: 0.85 }} />
        {charging && (
          <span className="absolute inset-0 flex items-center justify-center text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.15)]">
            <Zap size={26} strokeWidth={ICON_STROKE} fill="currentColor" />
          </span>
        )}
      </div>
      <div className="ml-[3px] h-6 w-[6px] rounded-r-[4px]" style={{ background: 'var(--track-strong)' }} />
    </div>
  );
}

function BatteryCard({ battery }) {
  if (!battery) return <Card><Skeleton className="h-64" /></Card>;
  const tone = batteryTone(battery.percent);
  const charging = battery.trend === 'up';
  const Icon = charging ? BatteryCharging : battery.percent >= 60 ? BatteryFull : battery.percent >= 20 ? BatteryMedium : BatteryLow;
  // With the INA219 the label shows the measured current; without it, the voltage slope
  const trendLabel = battery.measured
    ? battery.state === 'charging'
      ? `Charging ${fmtCurrent(battery.currentMa)}`
      : battery.state === 'discharging'
        ? `Discharging ${fmtCurrent(battery.currentMa)}`
        : 'Idle'
    : battery.trend === 'up'
      ? `Charging ${fmtSigned(battery.rate, 0)} mV/h`
      : battery.trend === 'down'
        ? `Discharging ${fmtSigned(battery.rate, 0)} mV/h`
        : 'Stable';
  const etaHow = (e) => (e?.method === 'current' ? `at ${fmtCurrent(Math.abs(e.currentMa), false)}` : 'from the voltage trend');

  let eta = null;
  if (battery.toEmpty) {
    eta = battery.toEmpty.overMaxDays
      ? { title: 'Empty in', value: `More than ${battery.toEmpty.overMaxDays} days`, at: null }
      : { title: 'Empty in', value: fmtHours(battery.toEmpty.hours), at: battery.toEmpty.at, how: etaHow(battery.toEmpty) };
  } else if (battery.toFull) {
    eta = { title: 'Full in', value: fmtHours(battery.toFull.hours), at: battery.toFull.at, how: etaHow(battery.toFull) };
  }

  return (
    <Card className="flex flex-col">
      <CardHeader icon={Icon} tone={tone} title="Battery" subtitle={`Li-ion cell · ${label(battery.level)}`} right={<TrendPill trend={battery.trend} text={trendLabel} tone={charging ? 'sage' : 'apricot'} />} />

      <div className="mt-6 flex flex-wrap items-center justify-between gap-5">
        <div>
          <div className="flex items-baseline gap-1">
            <span className="tabular text-[52px] font-semibold leading-none tracking-[-0.03em]">{fmtNum(battery.percent, 0)}</span>
            <span className="text-[20px] font-medium text-ink-2">%</span>
          </div>
          <div className="mt-1.5 text-[14px] font-medium" style={{ color: TONES[tone].fg }}>
            {label(battery.level)} · <span className="tabular">{fmtNum(battery.voltage, 3)} V</span>
          </div>
        </div>
        <BatteryGlyph percent={battery.percent} tone={tone} charging={charging} />
      </div>

      <div className="mt-5 min-h-[52px] rounded-2xl bg-white/[0.08] px-4 py-3 ring-1 ring-white/15">
        {eta ? (
          <div className="flex items-center gap-3">
            <Hourglass size={18} strokeWidth={ICON_STROKE} className="text-ink-2" aria-hidden="true" />
            <div className="text-[14px] text-ink-2">
              {eta.title} <span className="tabular font-semibold text-ink">{eta.value}</span>
              {eta.at && <span className="text-ink-3"> · around {fmtDateTime(eta.at)}</span>}
              {eta.how && <span className="text-ink-3"> · {eta.how}</span>}
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-3 text-[14px] text-ink-2">
            <Clock size={18} strokeWidth={ICON_STROKE} aria-hidden="true" />
            Voltage is steady, no estimate needed
          </div>
        )}
      </div>

      <Divider />
      <div className="grid grid-cols-3 gap-2">
        {battery.measured ? (
          <>
            <Stat label="Current" value={fmtCurrent(battery.currentMa)} hint={battery.state === 'charging' ? 'Into the battery' : battery.state === 'discharging' ? 'Out of the battery' : 'Charger idle'} />
            <Stat label="Power" value={fmtPower(battery.powerMw, true)} />
            <Stat label="Range · 3 h" value={`${fmtNum(battery.min, 2)}–${fmtNum(battery.max, 2)}`} unit="V" />
          </>
        ) : (
          <>
            <Stat label="Min · 3 h" value={fmtNum(battery.min, 3)} unit="V" />
            <Stat label="Max · 3 h" value={fmtNum(battery.max, 3)} unit="V" />
            <Stat label="Rate" value={fmtSigned(battery.ratePercent, 1)} unit="%/h" />
          </>
        )}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Power flow: source -> CN3065 -> ESP32, battery attached to the charger
// ---------------------------------------------------------------------------
/** Sliding dashes and two glowing dots along an active connector (direction follows is-reverse). */
function FlowDots() {
  return (
    <>
      <span className="flow-dash" aria-hidden="true" />
      <span className="flow-dot" aria-hidden="true" />
      <span className="flow-dot" aria-hidden="true" />
    </>
  );
}

function FlowNode({ icon, tone, title, value, dim }) {
  return (
    <div className={`flex flex-col items-center gap-1.5 text-center transition-opacity ${dim ? 'opacity-45' : ''}`}>
      <IconChip icon={icon} tone={tone} size="lg" />
      <div className="text-[12px] font-semibold text-ink">{title}</div>
      <div className="tabular -mt-1 text-[11px] text-ink-2">{value}</div>
    </div>
  );
}

function PowerFlowCard({ snapshot }) {
  // Pause the flow animations while the card is off screen
  const cardRef = useRef(null);
  const [onScreen, setOnScreen] = useState(true);
  const ready = snapshot != null;
  useEffect(() => {
    if (!ready || !cardRef.current || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setOnScreen(e.isIntersecting));
    io.observe(cardRef.current);
    return () => io.disconnect();
  }, [ready]);
  if (!snapshot) return <Card><Skeleton className="h-64" /></Card>;
  const { flow, mode, metrics } = snapshot;
  const solar = mode === 'solar';
  const srcTone = solar ? 'apricot' : 'sky';
  const state = FLOW_STATE[flow.state] || { title: 'Unknown', tone: 'slate' };
  const srcOn = !!flow.sourceOn;
  const bat = metrics.batteryVoltage;
  const charging = flow.state === 'charging';
  const onBattery = flow.state === 'battery';
  const loadTone = srcOn ? srcTone : 'apricot';
  const srcName = solar ? 'Solar' : 'PSU';
  const route = charging
    ? `${srcName} powers the ESP32 and charges the battery`
    : onBattery
      ? srcOn
        ? `${srcName} too weak for the load · battery covers the rest`
        : `Battery powers the ESP32 · ${solar ? 'solar' : 'PSU'} offline`
      : `${srcName} powers the ESP32 · battery full`;
  const measured = flow.measured;
  const srcValue = `${fmtNum(metrics.sourceVoltage.voltage, 2)} V${measured && metrics.sourceVoltage.powerMw != null ? ` · ${fmtPower(metrics.sourceVoltage.powerMw)}` : ''}`;
  const batValue = measured && flow.batteryCurrentMa != null ? `${fmtNum(bat.voltage, 2)} V · ${fmtCurrent(flow.batteryCurrentMa)}` : `${fmtNum(bat.voltage, 2)} V · ${fmtNum(bat.percent, 0)}%`;
  const espValue =
    snapshot.status === 'sleeping' ? 'Sleeping' : !snapshot.online ? 'No recent data' : measured && flow.loadMw != null ? `≈ ${fmtPower(flow.loadMw)}` : 'Running';

  return (
    <Card ref={cardRef} className={`flex flex-col ${onScreen ? '' : 'flow-paused'}`}>
      <CardHeader icon={onBattery ? BatteryMedium : solar ? Sun : Plug} tone={state.tone} title="Power flow" subtitle={route} />

      <div className="mt-5 flex items-baseline justify-between gap-3">
        <div className="text-[26px] font-semibold tracking-tight" style={{ color: TONES[state.tone].fg }}>{state.title}</div>
        <div className="tabular text-right text-[13px] text-ink-2">
          {flow.atLeast ? 'for over ' : 'for '}
          <span className="font-semibold text-ink">{fmtDuration(flow.durationMs)}</span>
        </div>
      </div>

      {/* Diagram: 3 columns x 3 rows */}
      <div className="mt-6 grid grid-cols-[auto_1fr_auto_1fr_auto] grid-rows-[auto_36px_auto] items-center">
        <FlowNode icon={solar ? Sun : PlugZap} tone={srcOn ? srcTone : 'slate'} title={srcName} value={srcValue} dim={!srcOn} />
        <div className={`flow-h mx-2 mb-9 h-[3px] ${srcOn ? 'is-active' : ''}`} style={{ color: TONES[srcTone].line }}>
          {srcOn && <FlowDots />}
        </div>
        <FlowNode icon={CircuitBoard} tone={state.tone} title="CN3065" value={charging ? 'Charging' : onBattery ? 'Bypass' : 'Complete'} />
        <div className="flow-h is-active mx-2 mb-9 h-[3px]" style={{ color: TONES[loadTone].line }}>
          <FlowDots />
        </div>
        <FlowNode icon={Cpu} tone={loadTone} title="ESP32" value={espValue} />

        <div />
        <div />
        <div className={`flow-v mx-auto h-full w-[3px] ${flow.state !== 'full' ? 'is-active' : ''} ${charging ? '' : 'is-reverse'}`} style={{ color: TONES[charging ? 'sage' : 'apricot'].line }}>
          {flow.state !== 'full' && <FlowDots />}
        </div>
        <div />
        <div />

        <div />
        <div />
        <FlowNode icon={charging ? BatteryCharging : BatteryMedium} tone={batteryTone(bat.percent)} title="Battery" value={batValue} />
        <div />
        <div />
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// DC input
// ---------------------------------------------------------------------------
const STATUS_TONE = { charger_active: 'sage', usb_spec_ok: 'sage', charger_limit: 'apricot', usb_spec_out: 'apricot', below_minimum: 'slate', no_input: 'coral' };

function PowerInputCard({ power, rangeLabel }) {
  const solarMode = power?.mode !== 'psu';
  const lim = power?.limits;
  const zoneCfg = useMemo(
    () => (lim ? (solarMode ? { from: lim.chargerOk, to: lim.max, tone: 'sage', label: 'Charger active' } : { from: lim.specLo, to: lim.specHi, tone: 'sage', label: 'USB spec' }) : null),
    [lim, solarMode]
  );
  const ticksCfg = useMemo(
    () =>
      lim
        ? solarMode
          ? [{ value: lim.min, label: `${fmtNum(lim.min, 1)} V` }, { value: lim.chargerMin, label: `${fmtNum(lim.chargerMin, 1)} V min` }, { value: lim.max, label: `${fmtNum(lim.max, 1)} V` }]
          : [{ value: lim.min, label: `${fmtNum(lim.min, 1)} V` }, { value: lim.nominal, label: '5 V' }, { value: lim.max, label: `${fmtNum(lim.max, 1)} V` }]
        : [],
    [lim, solarMode]
  );
  const v = power?.voltage;
  const scaleTooltip = useCallback(
    (t) =>
      t.kind === 'zone'
        ? `<b>${t.label}</b><br/>${fmtNum(t.from, 2)} to ${fmtNum(t.to, 2)} V`
        : `Input <b>${fmtNum(v, 2)} V</b>${solarMode && lim ? `<br/><span style="opacity:.75">Charger needs at least ${fmtNum(lim.chargerMin, 1)} V</span>` : ''}`,
    [v, solarMode, lim]
  );
  if (!power) return <Card><Skeleton className="h-64" /></Card>;
  const solar = power.mode === 'solar';
  const tone = solar ? 'apricot' : 'sky';
  const L = power.limits || {};

  return (
    <Card className="flex flex-col">
      <CardHeader icon={solar ? Sun : Plug} tone={tone} title={solar ? 'Solar panel' : 'USB supply'} subtitle={power.measured ? 'Panel output · INA219' : 'DC input voltage'} right={<Pill tone={STATUS_TONE[power.status] || 'slate'}>{label(power.status)}</Pill>} />

      <div className="mt-5 flex items-baseline gap-1.5">
        <span className="tabular text-[44px] font-semibold leading-none tracking-[-0.03em]">{fmtNum(power.voltage, 2)}</span>
        <span className="text-[17px] font-medium text-ink-2">V</span>
      </div>
      <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3 text-[14px] font-medium">
        <span style={{ color: TONES[tone].fg }}>{label(power.level)}</span>
        {power.measured && (
          <span className="tabular text-ink-2">
            {fmtCurrent(power.currentMa, false)} · {fmtPower(power.powerMw)}
          </span>
        )}
      </div>

      {/* Scale with the charger / USB-spec zone */}
      <div className="mt-5">
        <ScaleBar
          min={L.min}
          max={L.max}
          value={power.voltage}
          marker={power.voltage}
          tone={tone}
          zone={zoneCfg}
          ticks={ticksCfg}
          tooltip={scaleTooltip}
          ariaLabel={`Input voltage ${fmtNum(power.voltage, 2)} volts`}
        />
      </div>

      <Divider />
      <div className="grid grid-cols-3 gap-2">
        {solar ? (
          <>
            {power.measured ? (
              <>
                <Stat label={`Peak power · ${rangeLabel}`} value={fmtPower(power.peakPowerMw)} hint={power.peakPowerAt ? `at ${fmtTime(power.peakPowerAt)}` : null} />
                <Stat label="Harvested" value={fmtEnergy(power.energyWh)} hint={power.chargeMah != null ? `${fmtNum(power.chargeMah, 0)} mAh` : null} />
              </>
            ) : (
              <>
                <Stat label={`Peak · ${rangeLabel}`} value={fmtNum(power.max, 2)} unit="V" />
                <Stat label="Average" value={fmtNum(power.avg, 2)} unit="V" />
              </>
            )}
            <Stat label="Charge window" value={fmtDuration(power.chargeWindowMs)} hint="Time above 4.3 V" />
          </>
        ) : (
          <>
            <Stat label={`Min · ${rangeLabel}`} value={fmtNum(power.min, 2)} unit="V" />
            <Stat label="Max" value={fmtNum(power.max, 2)} unit="V" />
            <Stat label="Ripple · 30 min" value={fmtNum(power.rippleMv, 0)} unit="mV" />
          </>
        )}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Energy statistics over the selected range
// ---------------------------------------------------------------------------
function StatTile({ icon, tone, title, value, unit, hint }) {
  return (
    <div className="rounded-[20px] bg-white/[0.08] p-4 ring-1 ring-white/15">
      <div className="flex items-center gap-2 text-[12px] font-medium text-ink-2">
        <IconChip icon={icon} tone={tone} size="sm" />
        {title}
      </div>
      <div className="tabular mt-3 text-[22px] font-semibold tracking-tight text-ink">
        {value}
        {unit && <span className="ml-1 text-[13px] font-medium text-ink-2">{unit}</span>}
      </div>
      {hint && <div className="mt-0.5 text-[12px] text-ink-3">{hint}</div>}
    </div>
  );
}

function EnergyStatsCard({ energy, rangeLabel }) {
  const sharesKey = energy ? `${energy.shares?.source}-${energy.shares?.battery}-${energy.mode}` : '';
  const shareSegments = useMemo(() => {
    if (!energy?.shares) return [];
    const src = energy.shares.source * 100;
    const isSolar = energy.mode === 'solar';
    return [
      { from: 0, to: src, tone: isSolar ? 'apricot' : 'sky', label: `On ${isSolar ? 'solar' : 'PSU'}`, ms: energy.totals.source },
      { from: src, to: 100, tone: 'sage', label: 'On battery', ms: energy.totals.battery },
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharesKey]);
  const shareTooltip = useCallback((t) => (t.kind === 'segment' ? `<b>${t.label}</b><br/>${fmtNum(t.to - t.from, 0)}% · ${fmtDuration(t.ms)}` : ''), []);
  if (!energy) return <Card><Skeleton className="h-48" /></Card>;
  const { totals, shares, discharge, charge } = energy;
  const solar = energy.mode === 'solar';
  const batPct = shares ? shares.battery * 100 : 0;
  const srcPct = shares ? shares.source * 100 : 0;

  return (
    <Card>
      <CardHeader icon={Zap} tone="sage" title="Energy balance" subtitle={`Last ${rangeLabel} · ${energy.transitions} state changes`} />

      {/* Share of time on source vs battery */}
      <div className="mt-5">
        <ScaleBar min={0} max={100} segments={shareSegments} thickness={12} tooltip={shareTooltip} ariaLabel={`On ${solar ? 'solar' : 'PSU'} ${fmtNum(srcPct, 0)} percent, on battery ${fmtNum(batPct, 0)} percent`} />
        <div className="mt-2 flex flex-wrap justify-between gap-2 text-[12px] text-ink-2">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full" style={{ background: TONES[solar ? 'apricot' : 'sky'].line }} />
            On {solar ? 'solar' : 'PSU'} <span className="tabular font-semibold text-ink">{fmtNum(srcPct, 0)}%</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full" style={{ background: TONES.sage.line }} />
            On battery <span className="tabular font-semibold text-ink">{fmtNum(batPct, 0)}%</span>
          </span>
        </div>
      </div>

      <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatTile icon={solar ? Sun : Plug} tone={solar ? 'apricot' : 'sky'} title={`Time on ${solar ? 'solar' : 'PSU'}`} value={fmtDuration(totals.source)} hint={`Charging ${fmtDuration(totals.charging)}`} />
        <StatTile icon={BatteryMedium} tone="sage" title="Time on battery" value={fmtDuration(totals.battery)} hint={`Full ${fmtDuration(totals.full)}`} />
        {discharge?.currentMa != null ? (
          <StatTile icon={TrendingDown} tone="apricot" title="Discharge current" value={fmtCurrent(discharge.currentMa)} hint={`${fmtPower(discharge.powerMw, true)} average`} />
        ) : (
          <StatTile icon={TrendingDown} tone="apricot" title="Discharge rate" value={discharge ? fmtSigned(discharge.rateMvH, 1) : '--'} unit="mV/h" hint={discharge ? `${fmtSigned(discharge.ratePercentH, 2)} %/h` : 'Not enough data'} />
        )}
        {charge?.currentMa != null ? (
          <StatTile icon={TrendingUp} tone="sage" title="Charge current" value={fmtCurrent(charge.currentMa)} hint={`${fmtPower(charge.powerMw, true)} average`} />
        ) : (
          <StatTile icon={TrendingUp} tone="sage" title="Charge rate" value={charge ? fmtSigned(charge.rateMvH, 1) : '--'} unit="mV/h" hint={charge ? `${fmtSigned(charge.ratePercentH, 2)} %/h` : 'Not enough data'} />
        )}
        <StatTile
          icon={Hourglass}
          tone="lilac"
          title="Autonomy"
          value={fmtHours(discharge?.autonomyHours)}
          hint={discharge?.method === 'current' && energy.battery?.capacityMah ? `Full to empty at the average draw (${fmtNum(energy.battery.capacityMah, 0)} mAh)` : 'Full to empty, from the voltage trend'}
        />
        <StatTile
          icon={BatteryCharging}
          tone="teal"
          title="Full recharge"
          value={fmtHours(charge?.fullChargeHours)}
          hint={charge?.method === 'current' && energy.battery?.capacityMah ? 'Empty to full at the average charge current' : 'Empty to full, from the voltage trend'}
        />
      </div>

      {energy.energy && (
        <div className="mt-3 grid grid-cols-2 gap-3 xl:grid-cols-4">
          <StatTile icon={Sun} tone="apricot" title="Solar harvested" value={fmtEnergy(energy.energy.solarWh)} hint={energy.energy.solarMah != null ? `${fmtNum(energy.energy.solarMah, 0)} mAh from the panel` : 'No panel current data'} />
          <StatTile icon={TrendingUp} tone="sage" title="Into the battery" value={`${fmtNum(energy.energy.batteryInMah, 0)} mAh`} hint={fmtEnergy(energy.energy.batteryInWh)} />
          <StatTile icon={TrendingDown} tone="apricot" title="Out of the battery" value={`${fmtNum(energy.energy.batteryOutMah, 0)} mAh`} hint={`${fmtEnergy(energy.energy.batteryOutWh)} · net ${fmtSigned(energy.energy.batteryNetMah, 0)} mAh`} />
          <StatTile icon={Cpu} tone="rose" title="Station consumption" value={fmtPower(energy.energy.loadAvgMw)} hint={energy.energy.loadWh != null ? `${fmtEnergy(energy.energy.loadWh)} total, incl. charger losses` : 'Needs the panel current'} />
        </div>
      )}
      <p className="mt-4 text-[12px] text-ink-3">
        {energy.measured
          ? 'Charge state, currents and energy are measured by the INA219 modules (panel output and battery); energy is current integrated over time. '
          : 'Rates come from linear regressions over each continuous charging or discharging segment, weighted by duration. '}
        Charge level is estimated linearly from voltage{energy.battery?.capacityMah ? '' : ', so treat autonomy figures as approximations (set BAT_CAPACITY_MAH for current-based estimates)'}. Last
        reading {fmtTime(energy.battery?.time)}.
      </p>
    </Card>
  );
}

export function EnergySection({ snapshot, energy, rangeLabel }) {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      <BatteryCard battery={snapshot?.metrics?.batteryVoltage} />
      <PowerFlowCard snapshot={snapshot} />
      <PowerInputCard power={energy?.power} rangeLabel={rangeLabel} />
      <div className="lg:col-span-3">
        <EnergyStatsCard energy={energy} rangeLabel={rangeLabel} />
      </div>
    </div>
  );
}
