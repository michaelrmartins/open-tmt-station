// InfluxQL query builders.
//
// No user-supplied value is ever interpolated: the time range and the
// "GROUP BY time()" come from a closed list (RANGES) and field names from
// FIELDS. The topic prefix comes from server configuration and is escaped.

// Optional field-name override from the environment: FIELD_<METRIC_IN_UPPER_SNAKE_CASE>,
// e.g. FIELD_BATTERY_CURRENT="INA219-2_Current". Useful if Telegraf names the fields differently.
const envField = (metric, fallback) => process.env[`FIELD_${metric.replace(/([A-Z])/g, '_$1').toUpperCase()}`] || fallback;

// Fields of the "mqtt_consumer" measurement (Telegraf + Tasmota).
// Power is measured by two INA219 modules (Tasmota JSON "INA219-1" / "INA219-2", flattened by
// Telegraf as "INA219-1_Voltage" ...): INA219-1 on the solar panel output (before the CN3065),
// INA219-2 on the battery (current > 0 while charging, < 0 while discharging).
// legacyField: the old analog reading, used for periods before the INA219 upgrade so long ranges
// keep their history.
export const FIELDS = {
  temperature: { field: 'AM2301_Temperature', agg: 'mean', unit: '°C', label: 'Temperature' },
  humidity: { field: 'AM2301_Humidity', agg: 'mean', unit: '%', label: 'Humidity' },
  dewPoint: { field: 'AM2301_DewPoint', agg: 'mean', unit: '°C', label: 'Dew point' },
  pressure: { field: 'BMP280_Pressure', agg: 'mean', unit: 'hPa', label: 'Pressure' },
  internalTemperature: { field: 'BMP280_Temperature', agg: 'mean', unit: '°C', label: 'Internal temperature' },
  illuminance: { field: 'BH1750_Illuminance', agg: 'mean', unit: 'lx', label: 'Illuminance' },
  sourceVoltage: { field: envField('sourceVoltage', 'INA219-1_Voltage'), legacyField: 'ANALOG_Voltage1', agg: 'mean', unit: 'V', label: 'Solar voltage' },
  solarCurrent: { field: envField('solarCurrent', 'INA219-1_Current'), agg: 'mean', unit: 'A', label: 'Solar current' },
  batteryVoltage: { field: envField('batteryVoltage', 'INA219-2_Voltage'), legacyField: 'ANALOG_Voltage2', agg: 'mean', unit: 'V', label: 'Battery' },
  batteryCurrent: { field: envField('batteryCurrent', 'INA219-2_Current'), agg: 'mean', unit: 'A', label: 'Battery current' },
  wifiSignal: { field: 'Wifi_Signal', agg: 'mean', unit: 'dBm', label: 'Wi-Fi signal' },
  loadAvg: { field: 'LoadAvg', agg: 'mean', unit: '%', label: 'CPU load' },
  uptime: { field: 'UptimeSec', agg: 'last', unit: 's', label: 'Uptime' },
  deepSleep: { field: 'DeepSleepTime', agg: 'last', unit: 's', label: 'Deep sleep' },
};

export const METRIC_KEYS = Object.keys(FIELDS);

// Ranges accepted by the API and the bucket resolution used for each.
export const RANGES = {
  '1h': { ms: 1 * 3600e3, interval: '1m', intervalMs: 60e3 },
  '3h': { ms: 3 * 3600e3, interval: '1m', intervalMs: 60e3 },
  '6h': { ms: 6 * 3600e3, interval: '2m', intervalMs: 120e3 },
  '12h': { ms: 12 * 3600e3, interval: '5m', intervalMs: 300e3 },
  '24h': { ms: 24 * 3600e3, interval: '5m', intervalMs: 300e3 },
  '7d': { ms: 7 * 86400e3, interval: '30m', intervalMs: 1800e3 },
  '30d': { ms: 30 * 86400e3, interval: '2h', intervalMs: 7200e3 },
};

export const DEFAULT_RANGE = '24h';

export const LEGACY_SUFFIX = '__legacy';

/**
 * Merges the legacy (analog) columns into the main series: a legacy point is used only for
 * buckets that have no reading from the new sensor.
 */
export function mergeLegacy(series, metrics = METRIC_KEYS) {
  for (const m of metrics) {
    const old = series[m + LEGACY_SUFFIX];
    if (!old) continue;
    const cur = series[m] || [];
    const have = new Set(cur.map((p) => p.t));
    series[m] = [...cur, ...old.filter((p) => !have.has(p.t))].sort((a, b) => a.t - b.t);
    delete series[m + LEGACY_SUFFIX];
  }
  return series;
}

const quoteIdent = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** Device filter: "topic" =~ /^tele\/esp32_varanda\// */
export const topicFilter = (prefix) => `"topic" =~ /^${escapeRegex(prefix)}/`;

/**
 * Single SELECT with every field aggregated per time bucket.
 * Generated example (range 3h):
 *
 *   SELECT mean("AM2301_Temperature") AS "temperature", ..., last("UptimeSec") AS "uptime"
 *   FROM "mqtt_consumer"
 *   WHERE "topic" =~ /^tele\/esp32_varanda\// AND time > now() - 3h
 *   GROUP BY time(1m) fill(none)
 */
export function buildSeriesQuery({ measurement, topicPrefix, rangeKey, metrics = METRIC_KEYS }) {
  const range = RANGES[rangeKey];
  if (!range) throw new Error(`invalid range: ${rangeKey}`);
  const legacy = process.env.LEGACY_ANALOG_FIELDS !== 'false';
  const select = metrics
    .filter((m) => FIELDS[m])
    .flatMap((m) => {
      const f = FIELDS[m];
      const cols = [`${f.agg}(${quoteIdent(f.field)}) AS ${quoteIdent(m)}`];
      if (legacy && f.legacyField) cols.push(`${f.agg}(${quoteIdent(f.legacyField)}) AS ${quoteIdent(m + LEGACY_SUFFIX)}`);
      return cols;
    })
    .join(', ');
  if (!select) throw new Error('no valid metric');
  return (
    `SELECT ${select} FROM ${quoteIdent(measurement)} ` +
    `WHERE ${topicFilter(topicPrefix)} AND time > now() - ${rangeKey} ` +
    `GROUP BY time(${range.interval}) fill(none)`
  );
}

/** Latest raw reading of each field (no aggregation). */
export function buildLatestQuery({ measurement, topicPrefix, metrics = METRIC_KEYS, lookback = '30d' }) {
  return metrics
    .filter((m) => FIELDS[m])
    .map(
      (m) =>
        `SELECT last(${quoteIdent(FIELDS[m].field)}) AS "value" FROM ${quoteIdent(measurement)} ` +
        `WHERE ${topicFilter(topicPrefix)} AND time > now() - ${lookback}`
    )
    .join('; ');
}
