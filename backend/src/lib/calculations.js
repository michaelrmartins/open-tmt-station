// Derived calculations, ported from the "HTML Graphics" panels of the Grafana dashboard
// (grafana-dashboard-reference.json). Pure functions: they take time-ordered points
// { t (ms), v } and return numbers / state keys.
//
// Level keys are slugs; the frontend maps them to labels and colors.

const H = 3600e3;
const MIN = 60e3;

// ---------------------------------------------------------------------------
// Thresholds (same as in Grafana)
// ---------------------------------------------------------------------------
export const THRESHOLDS = {
  staleMs: 5 * MIN,
  staleInternalMs: 15 * MIN,
  temperature: { rateWindowMs: 30 * MIN, rateThreshold: 0.3 }, // °C/h
  humidity: { rateWindowMs: 30 * MIN, rateThreshold: 1, comfortMin: 40, comfortMax: 60 }, // %/h
  pressure: { rateWindowMs: 3 * H, rateThreshold: 0.5, standard: 1013.25 }, // hPa/3h
  illuminance: { rateWindowMs: 30 * MIN, deltaSamples: 5, deltaRelThreshold: 0.05 },
  internalTemperature: { rateWindowMs: 30 * MIN, rateThreshold: 0.3 },
  dewPoint: { rateWindowMs: 30 * MIN, rateThreshold: 0.3 }, // °C/h
  battery: {
    rateWindowMs: 30 * MIN,
    rateThreshold: 20, // mV/h needed to leave "flat"
    etaWindowMs: 2 * H,
    etaMinPoints: 10,
    etaMaxDays: 30,
    low: 3.3,
    recharge: 4.06, // CN3065 restarts charging below this
  },
  flow: {
    sourceOn: { solar: 4.0, psu: 4.5 },
    chargeSlope: 8, // mV/h rise that counts as charging
    slopeWindowMs: 20 * MIN,
  },
  power: {
    solar: { min: 0, max: 7.5, chargerMin: 4.0, chargerOk: 4.3, nightBelow: 1.0 },
    psu: { min: 4.0, max: 6.0, nominal: 5.0, specLo: 4.75, specHi: 5.25, offBelow: 1.0 },
    rippleWindowMs: 30 * MIN,
    gapMs: 10 * MIN, // longer gaps don't count as time
  },
  uptime: { recentBootS: 3600 },
  // Time allowed after the deep sleep interval for boot + Wi-Fi + MQTT before the station counts as offline
  deepSleep: { graceMs: 90e3 },
};

// Level scales: { max } => first level where value < max.
const LEVELS = {
  temperature: [[0, 'freezing'], [10, 'cold'], [18, 'cool'], [24, 'comfortable'], [28, 'warm'], [33, 'hot'], [Infinity, 'very_hot']],
  humidity: [[25, 'very_dry'], [40, 'dry'], [60, 'comfortable'], [70, 'humid'], [85, 'very_humid'], [Infinity, 'saturated']],
  pressure: [[970, 'stormy'], [990, 'rain'], [1010, 'change'], [1030, 'fair'], [Infinity, 'very_dry']],
  illuminance: [[1, 'darkness'], [10, 'very_dark'], [50, 'dim'], [200, 'low_light'], [500, 'indoor'], [1000, 'well_lit'], [10000, 'daylight'], [Infinity, 'direct_sun']],
  internalTemperature: [[0, 'too_cold_to_charge'], [10, 'cold'], [35, 'normal'], [45, 'warm'], [55, 'hot'], [Infinity, 'critical']],
  loadAvg: [[25, 'idle'], [50, 'light'], [75, 'moderate'], [90, 'heavy'], [Infinity, 'critical']],
  solar: [[1.0, 'night'], [4.0, 'low_light'], [4.6, 'weak_sun'], [5.6, 'partial_sun'], [6.3, 'good_sun'], [Infinity, 'full_sun']],
  psu: [[1.0, 'disconnected'], [4.75, 'undervoltage'], [5.25, 'stable'], [5.6, 'high'], [Infinity, 'overvoltage']],
};

// Minimum-based scales (value >= min).
const LEVELS_MIN = {
  battery: [[90, 'full'], [60, 'good'], [35, 'moderate'], [15, 'low'], [-Infinity, 'critical']],
  wifi: [[-50, 'excellent', 3], [-60, 'very_good', 3], [-67, 'good', 2], [-70, 'fair', 2], [-80, 'weak', 1], [-Infinity, 'unusable', 0]],
};

export const levelOf = (scale, v) => (v == null ? null : (LEVELS[scale].find(([max]) => v < max) || [])[1] ?? null);
const levelMinOf = (scale, v) => LEVELS_MIN[scale].find(([min]) => v >= min);

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------
const round = (v, d = 2) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Slope per hour via least-squares linear regression. */
export function slopePerHour(points, scale = 1) {
  if (points.length < 2) return 0;
  const t0 = points[0].t;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const p of points) {
    const x = (p.t - t0) / H;
    const y = p.v * scale;
    sx += x; sy += y; sxx += x * x; sxy += x * y;
  }
  const n = points.length;
  const den = n * sxx - sx * sx;
  return den ? (n * sxy - sx * sy) / den : 0;
}

/** Points inside the window [last.t - ms, last.t]. */
export const lastWindow = (points, ms) => {
  if (!points.length) return [];
  const end = points[points.length - 1].t;
  return points.filter((p) => p.t >= end - ms);
};

/** Rate over the recent window (requires >= minPoints, as in Grafana). */
export function windowRate(points, ms, { scale = 1, minPoints = 3 } = {}) {
  const win = lastWindow(points, ms);
  return win.length >= minPoints ? slopePerHour(win, scale) : 0;
}

export const trendOf = (rate, threshold) => (rate > threshold ? 'up' : rate < -threshold ? 'down' : 'flat');

export function summarize(points, now = Date.now(), staleMs = THRESHOLDS.staleMs) {
  if (!points.length) return { current: null, min: null, max: null, avg: null, time: null, count: 0, stale: true };
  const vals = points.map((p) => p.v);
  const last = points[points.length - 1];
  let min = Infinity, max = -Infinity, sum = 0;
  for (const v of vals) { if (v < min) min = v; if (v > max) max = v; sum += v; }
  return { current: last.v, min, max, avg: sum / vals.length, time: last.t, count: vals.length, stale: now - last.t > staleMs };
}

const clean = (points, lo, hi) => points.filter((p) => p.v >= lo && p.v <= hi);

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------
function rated(points, scale, cfg, now, decimals = 2) {
  const s = summarize(points, now);
  const rate = windowRate(points, cfg.rateWindowMs);
  return {
    value: round(s.current, decimals),
    min: round(s.min, decimals),
    max: round(s.max, decimals),
    avg: round(s.avg, decimals),
    time: s.time,
    stale: s.stale,
    level: levelOf(scale, s.current),
    rate: round(rate, 2),
    trend: s.count ? trendOf(rate, cfg.rateThreshold) : null,
  };
}

/** Temperature (AM2301): rate in °C/h, regression over the last 30 min. */
export const temperature = (pts, now) => ({ unit: '°C', rateUnit: '°C/h', ...rated(clean(pts, -40, 80), 'temperature', THRESHOLDS.temperature, now, 1) });

/** Humidity (AM2301): rate in %/h over 30 min, comfort band 40-60 %. */
export function humidity(pts, now) {
  const { comfortMin, comfortMax } = THRESHOLDS.humidity;
  const r = rated(clean(pts, 0, 100), 'humidity', THRESHOLDS.humidity, now, 1);
  return { unit: '%', rateUnit: '%/h', ...r, comfort: { min: comfortMin, max: comfortMax, inside: r.value != null && r.value >= comfortMin && r.value <= comfortMax } };
}

/** Pressure (BMP280): barometric tendency in hPa/3h (slope/h x 3, 3 h window). */
export function pressure(pts, now) {
  const cfg = THRESHOLDS.pressure;
  const p = clean(pts, 300, 1100);
  const s = summarize(p, now);
  const rate3h = windowRate(p, cfg.rateWindowMs) * 3;
  return {
    unit: 'hPa',
    rateUnit: 'hPa/3h',
    value: round(s.current, 1),
    min: round(s.min, 1),
    max: round(s.max, 1),
    avg: round(s.avg, 1),
    time: s.time,
    stale: s.stale,
    level: levelOf('pressure', s.current),
    rate: round(rate3h, 2),
    trend: s.count ? trendOf(rate3h, cfg.rateThreshold) : null,
    standard: cfg.standard,
  };
}

/**
 * Illuminance (BH1750). Trend as in Grafana: current value vs. mean of the
 * 5 previous readings, threshold max(1 lx, 5 %). Also includes the rate in lx/h.
 */
export function illuminance(pts, now) {
  const cfg = THRESHOLDS.illuminance;
  const p = clean(pts, 0, 200000);
  const s = summarize(p, now);
  let delta = 0, trend = null;
  if (p.length) {
    trend = 'flat';
    const prev = p.slice(-(cfg.deltaSamples + 1), -1).map((x) => x.v);
    if (prev.length) {
      const ref = prev.reduce((a, b) => a + b, 0) / prev.length;
      delta = s.current - ref;
      const thr = Math.max(1, ref * cfg.deltaRelThreshold);
      trend = delta > thr ? 'up' : delta < -thr ? 'down' : 'flat';
    }
  }
  return {
    unit: 'lx',
    rateUnit: 'lx/h',
    value: round(s.current, 1),
    min: round(s.min, 1),
    max: round(s.max, 1),
    avg: round(s.avg, 1),
    time: s.time,
    stale: s.stale,
    level: levelOf('illuminance', s.current),
    delta: round(delta, 1),
    rate: round(windowRate(p, cfg.rateWindowMs), 1),
    trend,
    // Log scale 0..1 (0 lx .. 100 000 lx), used by the gauge
    scale: s.current == null ? null : round(clamp(Math.log10(s.current + 1) / 5, 0, 1), 3),
  };
}

/** Internal temperature (BMP280, inside the enclosure) with Li-ion ranges. */
export function internalTemperature(pts, now) {
  const cfg = THRESHOLDS.internalTemperature;
  const p = clean(pts, -40, 125);
  const s = summarize(p, now, THRESHOLDS.staleInternalMs);
  const rate = windowRate(p, cfg.rateWindowMs);
  return {
    unit: '°C', rateUnit: '°C/h',
    value: round(s.current, 1), min: round(s.min, 1), max: round(s.max, 1), avg: round(s.avg, 1),
    time: s.time, stale: s.stale, level: levelOf('internalTemperature', s.current),
    rate: round(rate, 2), trend: s.count ? trendOf(rate, cfg.rateThreshold) : null,
  };
}

// ---------------------------------------------------------------------------
// Dew point
// ---------------------------------------------------------------------------

/** Dew point (°C) from temperature and relative humidity, Magnus formula. */
export function magnusDewPoint(t, rh) {
  if (t == null || rh == null || rh <= 0) return null;
  const a = 17.62, b = 243.12;
  const g = Math.log(Math.min(rh, 100) / 100) + (a * t) / (b + t);
  return (b * g) / (a - g);
}

/** Absolute humidity (g of water vapour per m³ of air). */
export function absoluteHumidity(t, rh) {
  if (t == null || rh == null) return null;
  return (6.112 * Math.exp((17.67 * t) / (t + 243.5)) * rh * 2.1674) / (273.15 + t);
}

/** Comfort bands by dew point (°C). */
export const DEW_COMFORT = [
  [10, 'dry'], // below 10: dry air, sweat evaporates fast, skin and airways dry out
  [16, 'comfortable'], // 10-16: ideal range
  [21, 'humid'], // 16-21: noticeable humidity, air feels heavy and slightly sticky
  [Infinity, 'oppressive'], // above 21: muggy, sweat barely evaporates, heat exhaustion risk
];

/** Moisture available for thunderstorms, by dew point (°C). */
const STORM_MOISTURE = [[13, 'very_low'], [18, 'low'], [21, 'moderate'], [Infinity, 'high']];

/**
 * Dew point analysis.
 * - comfort / health band from the dew point;
 * - spread (temperature - dew point): how far the air is from saturation;
 * - fog / dew risk from the spread, with an estimate of when the air reaches the
 *   dew point if it keeps cooling at the current rate;
 * - frost risk (needs a dew point below 0 °C);
 * - overnight low "floor": air rarely cools much below the dew point;
 * - moisture available for storms (higher with falling pressure);
 * - absolute humidity.
 * Uses AM2301_DewPoint; if missing, computes it from temperature and humidity.
 */
export function dewPoint(dewPts, tempPts = [], humPts = [], pressureNow = null, now = Date.now()) {
  const cfg = THRESHOLDS.dewPoint;
  let pts = clean(dewPts, -60, 50);
  let computed = false;
  if (!pts.length && tempPts.length && humPts.length) {
    // Fallback: pair temperature and humidity readings from the same buckets
    const hum = new Map(humPts.map((p) => [p.t, p.v]));
    pts = tempPts.filter((p) => hum.has(p.t)).map((p) => ({ t: p.t, v: magnusDewPoint(p.v, hum.get(p.t)) })).filter((p) => p.v != null);
    computed = true;
  }
  const s = summarize(pts, now);
  if (!pts.length) return { unit: '°C', value: null, level: null, time: null, stale: true };

  const td = s.current;
  const rate = windowRate(pts, cfg.rateWindowMs);
  const t = tempPts.length ? tempPts[tempPts.length - 1].v : null;
  const rh = humPts.length ? humPts[humPts.length - 1].v : null;
  const tRate = windowRate(tempPts, cfg.rateWindowMs);
  const spread = t == null ? null : Math.max(0, t - td);

  // Fog / dew
  let fog = null;
  if (spread != null) {
    const level = spread <= 1 ? 'forming' : spread <= 2.5 ? 'high' : spread <= 4 ? 'moderate' : 'low';
    // Hours until the air reaches the dew point at the current cooling rate
    const closing = -(tRate - rate); // °C/h the spread shrinks by
    const hours = spread > 0 && closing > 0.05 ? spread / closing : null;
    fog = { level, saturationInHours: hours != null && hours <= 12 ? round(hours, 1) : null };
  }

  // Frost: water vapour turns straight into ice only with a dew point below 0 °C
  let frost;
  if (td >= 0) frost = 'unlikely';
  else if (t != null && t <= 0 && spread <= 1) frost = 'forming';
  else if (t != null && t <= 3) frost = 'likely';
  else if (t != null && t <= 6) frost = 'possible';
  else frost = 'low';

  const storm = (STORM_MOISTURE.find(([max]) => td < max) || [])[1];
  const pressureFalling = pressureNow?.trend === 'down';

  return {
    unit: '°C',
    rateUnit: '°C/h',
    value: round(td, 1),
    min: round(s.min, 1),
    max: round(s.max, 1),
    avg: round(s.avg, 1),
    time: s.time,
    stale: s.stale,
    computed,
    level: (DEW_COMFORT.find(([max]) => td < max) || [])[1],
    rate: round(rate, 2),
    trend: trendOf(rate, cfg.rateThreshold),
    temperature: round(t, 1),
    humidity: round(rh, 1),
    spread: round(spread, 1),
    fog,
    frost,
    nightLowFloor: round(td, 1),
    storm: { level: storm, pressureFalling, elevated: pressureFalling && (storm === 'moderate' || storm === 'high') },
    absoluteHumidity: round(absoluteHumidity(t, rh), 1),
  };
}

// ---------------------------------------------------------------------------
// System
// ---------------------------------------------------------------------------
export const wifiQuality = (dbm) => clamp(2 * (dbm + 100), 0, 100);

export function wifi(pts, now) {
  const p = clean(pts, -120, 0);
  const s = summarize(p, now);
  if (!p.length) return { unit: 'dBm', value: null, quality: null, level: null, bars: null, time: null, stale: true };
  const [, level, bars] = levelMinOf('wifi', s.current);
  return { unit: 'dBm', value: round(s.current, 0), min: round(s.min, 0), max: round(s.max, 0), avg: round(s.avg, 1), quality: round(wifiQuality(s.current), 0), level, bars, time: s.time, stale: s.stale };
}

export function loadAvg(pts, now) {
  const s = summarize(pts, now);
  return { unit: '%', value: round(s.current, 0), min: round(s.min, 0), max: round(s.max, 0), avg: round(s.avg, 1), level: levelOf('loadAvg', s.current), time: s.time, stale: s.stale };
}

/** Uptime (UptimeSec): boot time and restarts (counter drops > 5 s). */
export function uptime(pts, now = Date.now()) {
  const p = pts.filter((x) => x.v >= 0);
  if (!p.length) return { value: null, bootTime: null, restarts: 0, recentBoot: false, time: null, stale: true };
  const last = p[p.length - 1];
  let restarts = 0;
  for (let i = 1; i < p.length; i++) if (p[i].v < p[i - 1].v - 5) restarts++;
  const stale = now - last.t > THRESHOLDS.staleMs;
  const live = stale ? last.v : last.v + Math.max(0, (now - last.t) / 1000);
  return { unit: 's', value: Math.round(live), reported: last.v, bootTime: last.t - last.v * 1000, restarts, recentBoot: last.v < THRESHOLDS.uptime.recentBootS, time: last.t, stale };
}

/**
 * Deep sleep (DeepSleepTime, seconds): configured sleep interval between wake-ups.
 * 0 means deep sleep is disabled (Tasmota). While enabled, the next report is expected
 * around last report + interval; it only counts as stale once that wake-up is missed.
 */
export function deepSleep(pts, now = Date.now()) {
  const p = pts.filter((x) => x.v >= 0);
  if (!p.length) return { unit: 's', value: null, enabled: null, nextWakeAt: null, changedAt: null, previous: null, time: null, stale: true };
  const last = p[p.length - 1];
  const enabled = last.v > 0;
  // Most recent configuration change inside the window
  let changedAt = null, previous = null;
  for (let i = p.length - 1; i > 0; i--) {
    if (p[i - 1].v !== p[i].v) { changedAt = p[i].t; previous = p[i - 1].v; break; }
  }
  const staleMs = enabled ? Math.max(THRESHOLDS.staleMs, last.v * 1000 + THRESHOLDS.deepSleep.graceMs) : THRESHOLDS.staleMs;
  return {
    unit: 's',
    value: Math.round(last.v),
    enabled,
    nextWakeAt: enabled ? last.t + last.v * 1000 : null,
    changedAt,
    previous,
    time: last.t,
    stale: now - last.t > staleMs,
  };
}

/**
 * Connection status of the station.
 *  - online:   last reading within the live window (LIVE_WINDOW_SECONDS, default 5 min);
 *  - sleeping: past the live window, deep sleep is on and the expected wake-up
 *              (last reading + interval + grace) has not been missed yet;
 *  - offline:  otherwise.
 * With deep sleep on, "offline" never comes before the expected wake-up, whatever the
 * interval is compared with the live window, so the indicator does not flash red each cycle.
 * Returns the instants of each transition so a client can switch states between polls.
 */
export function connectionStatus(lastUpdate, sleep, now = Date.now(), { liveWindowMs = THRESHOLDS.staleMs, graceMs = THRESHOLDS.deepSleep.graceMs } = {}) {
  if (lastUpdate == null) return { status: 'offline', sleepingAt: null, offlineAt: null };
  const sleepingAt = lastUpdate + liveWindowMs;
  const wakeDeadline = sleep?.enabled ? lastUpdate + sleep.value * 1000 + graceMs : null;
  const offlineAt = wakeDeadline !== null && wakeDeadline > sleepingAt ? wakeDeadline : sleepingAt;
  const status = now <= sleepingAt ? 'online' : now <= offlineAt ? 'sleeping' : 'offline';
  return { status, sleepingAt: offlineAt > sleepingAt ? sleepingAt : null, offlineAt };
}

// ---------------------------------------------------------------------------
// Energy
// ---------------------------------------------------------------------------
/** Readings of a series indexed by timestamp (series from the same query share bucket times). */
const byTime = (pts) => new Map(pts.map((p) => [p.t, p.v]));
const cleanCurrent = (pts) => (pts || []).filter((x) => Number.isFinite(x.v) && Math.abs(x.v) <= 10);
/** Latest current in mA: mean of the last few minutes (smooths INA219 noise), or null if stale. */
function latestCurrentMa(pts, refTime, windowMs = 4 * MIN) {
  const p = cleanCurrent(pts);
  if (!p.length) return null;
  const last = p[p.length - 1];
  if (refTime != null && Math.abs(refTime - last.t) > 15 * MIN) return null; // no recent current reading
  const win = lastWindow(p, windowMs);
  return (win.reduce((a, x) => a + x.v, 0) / win.length) * 1000;
}
/** Battery state from a single current value (mA): > deadband charging, < -deadband discharging, else idle. */
export const currentState = (ma, deadband = 12) => (ma > deadband ? 'charging' : ma < -deadband ? 'discharging' : 'idle');

/**
 * Charge states along the battery current series, robust to the charger's end-of-charge
 * "float" (small +/- swings of a few mA with the battery full):
 *  - the current is smoothed with a moving mean over smoothMs;
 *  - deadband: within +/- deadbandMa the battery is idle (neither charging nor discharging);
 *  - hysteresis: entering charging needs > +deadbandMa, but it only stops once the current drops
 *    below +(deadbandMa - hysteresisMa) (same on the discharge side), so a current hovering at
 *    the threshold does not flip the state back and forth.
 * Returns Map(t -> { ma: smoothed mA, state: 'charging' | 'discharging' | 'idle' }).
 * Used by both the battery card and the power-flow timeline, so they always agree.
 */
export function currentStates(currentPts, { deadbandMa = 12, hysteresisMa = 3, smoothMs = 4 * MIN } = {}) {
  const p = cleanCurrent(currentPts);
  const out = new Map();
  const exitMa = Math.max(0, deadbandMa - hysteresisMa);
  let j = 0, sum = 0, state = 'idle';
  for (let i = 0; i < p.length; i++) {
    sum += p[i].v;
    while (p[i].t - p[j].t >= smoothMs) { sum -= p[j].v; j++; } // window (t - smoothMs, t]
    const ma = (sum / (i - j + 1)) * 1000;
    if (state === 'charging') state = ma > exitMa ? 'charging' : ma < -deadbandMa ? 'discharging' : 'idle';
    else if (state === 'discharging') state = ma < -exitMa ? 'discharging' : ma > deadbandMa ? 'charging' : 'idle';
    else state = ma > deadbandMa ? 'charging' : ma < -deadbandMa ? 'discharging' : 'idle';
    out.set(p[i].t, { ma, state });
  }
  return out;
}
const currentOpts = (bat) => ({ deadbandMa: bat?.deadbandMa ?? 12, hysteresisMa: bat?.hysteresisMa ?? 3 });

/**
 * Integrates current (and power, with the paired voltage) over time.
 * Returns mAh / Wh in and out (positive and negative current) and the covered hours.
 * Intervals longer than gapMs (missing data) are skipped.
 */
export function integrateCurrent(currentPts, voltagePts, gapMs, { abs = false } = {}) {
  const c = cleanCurrent(currentPts);
  const v = byTime(voltagePts || []);
  let inMah = 0, outMah = 0, inWh = 0, outWh = 0, ms = 0, lastV = null;
  for (let i = 1; i < c.length; i++) {
    const a = c[i - 1], b = c[i], dt = b.t - a.t;
    if (dt <= 0 || dt > gapMs) continue;
    const h = dt / H;
    const ia = abs ? Math.abs(a.v) : a.v, ib = abs ? Math.abs(b.v) : b.v;
    const va = v.get(a.t) ?? lastV, vb = v.get(b.t) ?? va;
    if (vb != null) lastV = vb;
    const iAvg = (ia + ib) / 2; // A
    const pAvg = va != null && vb != null ? (va * ia + vb * ib) / 2 : null; // W
    if (iAvg >= 0) { inMah += iAvg * 1000 * h; if (pAvg != null) inWh += pAvg * h; }
    else { outMah += -iAvg * 1000 * h; if (pAvg != null) outWh += -pAvg * h; }
    ms += dt;
  }
  return { inMah, outMah, inWh, outWh, hours: ms / H };
}

export const batteryPercent = (v, { empty, full }) => clamp(((v - empty) / (full - empty)) * 100, 0, 100);
/** Converts mV/h to %/h using the same linear voltage scale as Grafana. */
const mvhToPctH = (mvh, { empty, full }) => (mvh / ((full - empty) * 1000)) * 100;

/**
 * Battery (INA219-2, or the old analog reading). Linear percentage between BAT_EMPTY and BAT_MAX,
 * voltage rate in mV/h (30 min regression).
 * With the INA219 current: charging / discharging / idle comes straight from the current sign,
 * plus current (mA) and power (mW); with BAT_CAPACITY_MAH, time to empty / full uses the current.
 * Without current (old data): trend from the voltage slope (20 mV/h threshold) and time to empty
 * from a 2 h regression (>= 10 points, capped at 30 days), as before.
 */
export function battery(pts, bat, now = Date.now(), currentPts = []) {
  const cfg = THRESHOLDS.battery;
  const p = pts.filter((x) => x.v > 2.5 && x.v < 5);
  const s = summarize(p, now);
  if (!p.length) return { unit: 'V', voltage: null, percent: null, level: null, trend: null, rate: null, eta: null, time: null, stale: true };

  const voltage = s.current;
  const percent = batteryPercent(voltage, bat);
  const rate = windowRate(p, cfg.rateWindowMs, { scale: 1000 });
  // Measured current (INA219-2): positive = charging, negative = discharging.
  // Smoothed, with deadband and hysteresis (same rules as the power-flow timeline).
  const cs = currentStates(currentPts, currentOpts(bat));
  const lastC = cleanCurrent(currentPts).at(-1);
  const fresh = lastC && Math.abs(s.time - lastC.t) <= 15 * MIN ? cs.get(lastC.t) : null;
  const currentMa = fresh ? fresh.ma : null;
  const measured = currentMa != null;
  const state = measured ? fresh.state : null;
  const trend = measured ? (state === 'charging' ? 'up' : state === 'discharging' ? 'down' : 'flat') : trendOf(rate, cfg.rateThreshold);
  const cap = (hours) => hours / 24 > cfg.etaMaxDays;

  // Time to empty
  let toEmpty = null;
  if (trend === 'down' && voltage > bat.empty) {
    if (measured && bat.capacityMah) {
      const hours = ((bat.capacityMah * percent) / 100) / -currentMa;
      toEmpty = { hours: cap(hours) ? null : round(hours, 2), overMaxDays: cap(hours) ? cfg.etaMaxDays : null, at: cap(hours) ? null : Math.round(s.time + hours * H), method: 'current', currentMa: round(currentMa, 1) };
    } else {
      const longWin = lastWindow(p, cfg.etaWindowMs);
      const longRate = longWin.length >= cfg.etaMinPoints ? slopePerHour(longWin, 1000) : null;
      const etaRate = longRate !== null && longRate < 0 ? longRate : rate;
      if (etaRate < 0) {
        const hours = ((voltage - bat.empty) * 1000) / -etaRate;
        toEmpty = { hours: cap(hours) ? null : round(hours, 2), overMaxDays: cap(hours) ? cfg.etaMaxDays : null, at: cap(hours) ? null : Math.round(s.time + hours * H), method: 'voltage', rateMvH: round(etaRate, 1) };
      }
    }
  }

  // Time to full (linear estimate; CC/CV charging slows down near the end)
  let toFull = null;
  if (trend === 'up' && voltage < bat.full) {
    if (measured && bat.capacityMah) {
      const hours = ((bat.capacityMah * (100 - percent)) / 100) / currentMa;
      toFull = { hours: round(hours, 2), at: Math.round(s.time + hours * H), method: 'current', currentMa: round(currentMa, 1) };
    } else if (rate > 0) {
      const hours = ((bat.full - voltage) * 1000) / rate;
      toFull = { hours: round(hours, 2), at: Math.round(s.time + hours * H), method: 'voltage', rateMvH: round(rate, 1) };
    }
  }

  return {
    unit: 'V',
    voltage: round(voltage, 3),
    percent: round(percent, 1),
    level: levelMinOf('battery', percent)[1],
    low: voltage < cfg.low,
    min: round(s.min, 3),
    max: round(s.max, 3),
    rate: round(rate, 1), // mV/h
    ratePercent: round(mvhToPctH(rate, bat), 2), // %/h
    trend, // up = charging, down = discharging, flat = stable / idle
    state, // charging | discharging | idle (from the INA219 current), null without current
    currentMa: measured ? round(currentMa, 1) : null,
    powerMw: measured ? round(voltage * currentMa, 0) : null,
    measured, // true when charge state comes from the measured current
    toEmpty,
    toFull,
    empty: bat.empty,
    full: bat.full,
    capacityMah: bat.capacityMah ?? null,
    time: s.time,
    stale: s.stale,
  };
}

/**
 * DC input (INA219-1 on the solar panel output, or the old analog reading) - solar panel or USB supply.
 * Level, charger status, ripple (peak-to-peak over 30 min, mV) and
 * "charge window": time with voltage >= 4.3 V (gaps > 10 min ignored).
 * With the INA219 current: current (mA), power (mW), peak power and energy harvested (Wh).
 * The panel current is taken as an absolute value (it cannot flow back through the charger).
 */
export function powerInput(pts, mode = 'solar', now = Date.now(), gapMs = THRESHOLDS.power.gapMs, currentPts = []) {
  const P = THRESHOLDS.power;
  const p = pts.filter((x) => x.v >= 0 && x.v <= 15);
  const s = summarize(p, now);
  if (!p.length) return { mode, unit: 'V', voltage: null, level: null, status: null, time: null, stale: true };

  const cur = s.current;
  const rip = lastWindow(p, P.rippleWindowMs).map((x) => x.v);
  const rippleMv = rip.length > 1 ? (Math.max(...rip) - Math.min(...rip)) * 1000 : 0;

  let chargeMs = 0;
  for (let i = 1; i < p.length; i++) {
    const a = p[i - 1], b = p[i], dt = b.t - a.t;
    if (dt > 0 && dt <= gapMs && a.v >= P.solar.chargerOk && b.v >= P.solar.chargerOk) chargeMs += dt;
  }

  let status;
  if (mode === 'solar') {
    status = cur >= P.solar.chargerOk ? 'charger_active' : cur >= P.solar.chargerMin ? 'charger_limit' : 'below_minimum';
  } else {
    status = cur < P.psu.offBelow ? 'no_input' : cur >= P.psu.specLo && cur <= P.psu.specHi ? 'usb_spec_ok' : 'usb_spec_out';
  }
  const sun = clamp((cur - P.solar.nightBelow) / (6.5 - P.solar.nightBelow), 0, 1);

  // Current and power from the INA219
  const ma = latestCurrentMa(currentPts, s.time);
  const currentMa = ma == null ? null : Math.abs(ma);
  const vAt = byTime(p);
  let peakPowerMw = null, peakAt = null;
  for (const c of cleanCurrent(currentPts)) {
    const v = vAt.get(c.t);
    if (v == null) continue;
    const mw = v * Math.abs(c.v) * 1000;
    if (peakPowerMw == null || mw > peakPowerMw) { peakPowerMw = mw; peakAt = c.t; }
  }
  const harvested = currentPts.length ? integrateCurrent(currentPts, p, gapMs, { abs: true }) : null;

  return {
    mode,
    unit: 'V',
    voltage: round(cur, 2),
    currentMa: currentMa == null ? null : round(currentMa, 1),
    powerMw: currentMa == null ? null : round(cur * currentMa, 0),
    peakPowerMw: round(peakPowerMw, 0),
    peakPowerAt: peakAt,
    energyWh: harvested ? round(harvested.inWh, 3) : null,
    chargeMah: harvested ? round(harvested.inMah, 1) : null,
    measured: currentMa != null,
    level: levelOf(mode, cur),
    status,
    min: round(s.min, 2),
    max: round(s.max, 2),
    avg: round(s.avg, 2),
    rippleMv: Math.round(rippleMv),
    chargeWindowMs: chargeMs,
    sunIntensity: mode === 'solar' ? round(sun, 3) : null,
    limits: P[mode],
    time: s.time,
    stale: s.stale,
  };
}

/** Current reading (INA219, amperes in) summarised in mA. */
export function currentSummary(pts, now = Date.now()) {
  const p = pts.filter((x) => Math.abs(x.v) <= 10).map((x) => ({ t: x.t, v: x.v * 1000 }));
  const s = summarize(p, now);
  return { unit: 'mA', value: round(s.current, 1), min: round(s.min, 1), max: round(s.max, 1), avg: round(s.avg, 1), time: s.time, stale: s.stale };
}

// ---------------------------------------------------------------------------
// Power flow: source -> CN3065 -> ESP32 + battery
// ---------------------------------------------------------------------------

/** Instant state, identical to the Grafana "flow" panel. */
export function stateOf(src, bat, slope, mode) {
  const F = THRESHOLDS.flow;
  if (src < F.sourceOn[mode]) return 'battery'; // no source: running on battery
  if (slope > F.chargeSlope) return 'charging';
  if (bat >= THRESHOLDS.battery.recharge) return 'full'; // source present, battery full
  return 'charging';
}

/** Battery slope (mV/h) at each point, 20 min moving window. */
export function batterySlopes(batPts, windowMs = THRESHOLDS.flow.slopeWindowMs) {
  return batPts.map((p, i) => {
    let j = i;
    while (j > 0 && p.t - batPts[j - 1].t <= windowMs) j--;
    const win = batPts.slice(j, i + 1);
    return win.length >= 3 ? slopePerHour(win, 1000) : 0;
  });
}

/**
 * State from the measured battery current (mA): charging above the deadband, on battery below
 * minus the deadband; idle means the charger is done ("full") if the source is present.
 */
export function stateFromCurrent(ma, src, mode, deadband = 12) {
  if (ma > deadband) return 'charging';
  if (ma < -deadband) return 'battery';
  return src >= THRESHOLDS.flow.sourceOn[mode] ? 'full' : 'battery';
}

/**
 * State timeline built from the source and battery series.
 * Uses the battery current when there is a reading for the bucket (INA219), otherwise the
 * voltage-slope rules (old analog data).
 * Returns ordered events { t, state, src, bat, ma }.
 */
export function stateTimeline(srcPts, batPts, mode, { slopeWindowMs, currentPts = [], deadbandMa = 12, hysteresisMa = 3 } = {}) {
  const src = srcPts.filter((p) => p.v >= 0 && p.v < 15);
  const batt = batPts.filter((p) => p.v > 2.5 && p.v < 5);
  const slopes = batterySlopes(batt, slopeWindowMs);
  const cur = currentStates(currentPts, { deadbandMa, hysteresisMa });
  const merged = [
    ...src.map((p) => ({ t: p.t, k: 's', v: p.v })),
    ...batt.map((p, i) => ({ t: p.t, k: 'b', v: p.v, sl: slopes[i] })),
  ].sort((a, b) => a.t - b.t || (a.k === 's' ? -1 : 1));

  const events = [];
  let s = null, b = null, sl = 0, ma = null, cstate = null;
  for (const e of merged) {
    if (e.k === 's') s = e.v;
    else {
      b = e.v;
      sl = e.sl;
      const c = cur.get(e.t);
      ma = c ? c.ma : null;
      cstate = c ? c.state : null;
    }
    if (s === null || b === null) continue;
    let state;
    if (cstate === 'charging') state = 'charging';
    else if (cstate === 'discharging') state = 'battery';
    else if (cstate === 'idle') state = s >= THRESHOLDS.flow.sourceOn[mode] ? 'full' : 'battery';
    else state = stateOf(s, b, sl, mode); // no current for this bucket (old analog data)
    events.push({ t: e.t, state, src: s, bat: b, slope: sl, ma, cstate, k: e.k });
  }
  return events;
}

/**
 * Energy analysis over the range:
 *  - time on battery, time on source (charging + full) and per state;
 *  - current state and how long it has lasted;
 *  - average consumption while discharging (mV/h and %/h) and estimated autonomy;
 *  - average charging rate (mV/h and %/h) and estimated full recharge time.
 *
 * Average rates are regressions per continuous state segment, weighted by
 * segment duration (segments < 10 min or with < 3 points are ignored).
 */
export function energyAnalysis(
  srcPts,
  batPts,
  { mode = 'solar', bat, gapMs = THRESHOLDS.power.gapMs, slopeWindowMs, minSegmentMs = 10 * MIN, batteryCurrentPts = [], solarCurrentPts = [] } = {}
) {
  const events = stateTimeline(srcPts, batPts, mode, { slopeWindowMs, currentPts: batteryCurrentPts, ...currentOpts(bat) });
  const totals = { battery: 0, charging: 0, full: 0 };
  if (!events.length) {
    return { mode, state: null, stateSinceMs: null, stateSinceAtLeast: false, totals: { ...totals, source: 0, covered: 0 }, shares: null, discharge: null, charge: null, transitions: 0 };
  }

  // Duration: each interval between consecutive events goes to the earlier state.
  let transitions = 0;
  for (let i = 1; i < events.length; i++) {
    const a = events[i - 1], b = events[i], dt = b.t - a.t;
    if (dt > 0 && dt <= gapMs) totals[a.state] += dt;
    if (b.state !== a.state) transitions++;
  }

  // Current state and since when (same logic as Grafana).
  const last = events[events.length - 1];
  let changeT = null;
  for (let i = events.length - 1; i > 0; i--) {
    if (events[i - 1].state !== last.state) { changeT = events[i].t; break; }
  }
  const since = changeT ?? events[0].t;

  // Continuous segments per state, using battery readings only.
  const segments = [];
  let seg = null;
  for (const e of events) {
    if (e.k !== 'b') continue;
    const st = e.state === 'battery' ? 'battery' : e.state === 'charging' ? 'charging' : 'full';
    if (!seg || seg.state !== st || e.t - seg.pts[seg.pts.length - 1].t > gapMs) {
      seg = { state: st, pts: [] };
      segments.push(seg);
    }
    seg.pts.push({ t: e.t, v: e.bat });
  }

  const avgRate = (state) => {
    let wsum = 0, acc = 0, n = 0;
    for (const sg of segments) {
      if (sg.state !== state || sg.pts.length < 3) continue;
      const dur = sg.pts[sg.pts.length - 1].t - sg.pts[0].t;
      if (dur < minSegmentMs) continue;
      acc += slopePerHour(sg.pts, 1000) * dur;
      wsum += dur;
      n++;
    }
    return wsum ? { rateMvH: acc / wsum, sampledMs: wsum, segments: n } : null;
  };

  const capacityMv = (bat.full - bat.empty) * 1000;
  const d = avgRate('battery');
  const discharge = d && d.rateMvH < 0
    ? {
        rateMvH: round(d.rateMvH, 1),
        ratePercentH: round(mvhToPctH(d.rateMvH, bat), 2),
        // Autonomy from 100 % to 0 % at the observed average consumption
        autonomyHours: round(capacityMv / -d.rateMvH, 1),
        sampledMs: d.sampledMs,
        segments: d.segments,
      }
    : d ? { rateMvH: round(d.rateMvH, 1), ratePercentH: round(mvhToPctH(d.rateMvH, bat), 2), autonomyHours: null, sampledMs: d.sampledMs, segments: d.segments } : null;

  const c = avgRate('charging');
  const charge = c && c.rateMvH > 0
    ? {
        rateMvH: round(c.rateMvH, 1),
        ratePercentH: round(mvhToPctH(c.rateMvH, bat), 2),
        // Time from 0 % to 100 % at the observed average charging rate
        fullChargeHours: round(capacityMv / c.rateMvH, 1),
        sampledMs: c.sampledMs,
        segments: c.segments,
      }
    : c ? { rateMvH: round(c.rateMvH, 1), ratePercentH: round(mvhToPctH(c.rateMvH, bat), 2), fullChargeHours: null, sampledMs: c.sampledMs, segments: c.segments } : null;

  // Measured currents (INA219): average charge / discharge current, weighted by time
  const avgCurrent = (sign) => {
    let acc = 0, w = 0, accMw = 0;
    for (let i = 1; i < events.length; i++) {
      const a = events[i - 1], dt = events[i].t - a.t;
      if (a.k !== 'b' || a.ma == null || dt <= 0 || dt > gapMs) continue;
      if (a.cstate === (sign > 0 ? 'charging' : 'discharging')) { acc += a.ma * dt; accMw += a.ma * a.bat * dt; w += dt; }
    }
    return w ? { currentMa: acc / w, powerMw: accMw / w, sampledMs: w } : null;
  };
  const dI = avgCurrent(-1);
  const cI = avgCurrent(1);
  const cap = bat.capacityMah;
  const merge = (base, m, hoursKey) => {
    if (!m) return base;
    const out = { ...(base || {}), currentMa: round(m.currentMa, 1), powerMw: round(m.powerMw, 0), currentSampledMs: m.sampledMs, method: 'current' };
    // With a rated capacity, autonomy / full recharge come from the measured current
    if (cap) out[hoursKey] = round(cap / Math.abs(m.currentMa), 1);
    return out;
  };
  const dischargeOut = merge(discharge, dI, 'autonomyHours');
  const chargeOut = merge(charge, cI, 'fullChargeHours');

  // Energy over the range: solar harvested, battery in / out, station consumption
  let energy = null;
  if (cleanCurrent(batteryCurrentPts).length > 1) {
    const b = integrateCurrent(batteryCurrentPts, batPts, gapMs);
    const sol = cleanCurrent(solarCurrentPts).length > 1 ? integrateCurrent(solarCurrentPts, srcPts, gapMs, { abs: true }) : null;
    // Whatever the panel delivered and did not go into the battery, plus what the battery gave,
    // was used by the station (the CN3065 is linear, so this includes the charger's losses).
    const loadWh = sol ? sol.inWh - b.inWh + b.outWh : null;
    energy = {
      solarWh: sol ? round(sol.inWh, 3) : null,
      solarMah: sol ? round(sol.inMah, 1) : null,
      batteryInMah: round(b.inMah, 1),
      batteryOutMah: round(b.outMah, 1),
      batteryInWh: round(b.inWh, 3),
      batteryOutWh: round(b.outWh, 3),
      batteryNetMah: round(b.inMah - b.outMah, 1),
      loadWh: loadWh == null ? null : round(Math.max(0, loadWh), 3),
      loadAvgMw: loadWh != null && b.hours > 0 ? round((Math.max(0, loadWh) / b.hours) * 1000, 0) : null,
      hours: round(b.hours, 2),
    };
  }

  const source = totals.charging + totals.full;
  const covered = source + totals.battery;
  return {
    mode,
    state: last.state,
    stateSince: since,
    stateSinceMs: last.t - since,
    stateSinceAtLeast: changeT === null, // state did not change within the range
    sourceOn: last.src >= THRESHOLDS.flow.sourceOn[mode],
    totals: { ...totals, source, covered },
    shares: covered ? { battery: round(totals.battery / covered, 4), source: round(source / covered, 4) } : null,
    discharge: dischargeOut,
    charge: chargeOut,
    energy,
    measured: last.ma != null, // current state comes from the INA219 current
    batteryCurrentMa: last.ma == null ? null : round(last.ma, 1),
    transitions,
  };
}
