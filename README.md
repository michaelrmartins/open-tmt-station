# Open TMT Station

Public web page for an ESP32 (Tasmota) weather station. Data comes from InfluxDB, where Telegraf's `mqtt_consumer` stores the station's MQTT telemetry. The page shows the same readings and calculations as the private Grafana dashboard (`grafana-dashboard-reference.json`).

```
ESP32 (Tasmota) ── MQTT ──> Telegraf ──> InfluxDB 1.x
                                            │  InfluxQL (read-only)
                                   ┌────────┴────────┐
                                   │  api  (Node.js) │  cache, rate limit, calculations
                                   └────────┬────────┘
                                   ┌────────┴────────┐
 visitors ── HTTP ───────────────> │  web  (nginx)   │  React + Tailwind build, proxies /api
                                   └─────────────────┘
```

| Folder      | Stack                                                    |
| ----------- | -------------------------------------------------------- |
| `backend/`  | Node.js 22, Express 5, plain HTTP client for InfluxQL     |
| `frontend/` | React 19, Vite, Tailwind CSS 4, Apache ECharts, Lucide icons |

## Quick start

```bash
cp .env.example .env
```

Edit `.env`: set `INFLUX_URL`, `INFLUX_DB`, credentials and `DEVICE_TOPIC_PREFIX`. Then:

```bash
docker compose up -d --build
```

The page is served at `http://<server>:8080` (change it with `WEB_PORT`).

To try it without a database, set `MOCK_DATA=true` in `.env`. The API then serves synthetic data with a day/night cycle.

> Inside a container, `localhost` points to the container itself. If InfluxDB runs on the same host outside Docker, use the host IP or enable `extra_hosts` in `docker-compose.yml` and set `INFLUX_URL=http://host.docker.internal:8086`. If InfluxDB runs in another compose project, attach the `api` service to that network.

### Read-only InfluxDB user (recommended)

```sql
CREATE USER "public_api" WITH PASSWORD '...';
GRANT READ ON "telegraf" TO "public_api";
```

## Local development

```bash
cd backend && npm install && MOCK_DATA=true npm run dev
```

```bash
cd frontend && npm install && npm run dev
```

Vite runs on `http://localhost:5173` and proxies `/api` to `http://localhost:3001`. Backend tests:

```bash
cd backend && npm test
```

## Data source

Measurement `mqtt_consumer`, filtered with `"topic" =~ /^tele\/esp32_varanda\//`, which matches both Tasmota `SENSOR` and `STATE` messages.

| API metric            | InfluxDB field       | Unit | Sensor            |
| --------------------- | -------------------- | ---- | ----------------- |
| `temperature`         | `AM2301_Temperature` | °C   | AM2301            |
| `humidity`            | `AM2301_Humidity`    | %    | AM2301            |
| `dewPoint`            | `AM2301_DewPoint`    | °C   | AM2301 (Tasmota)  |
| `pressure`            | `BMP280_Pressure`    | hPa  | BMP280            |
| `internalTemperature` | `BMP280_Temperature` | °C   | BMP280 (enclosure)|
| `illuminance`         | `BH1750_Illuminance` | lx   | BH1750            |
| `sourceVoltage`       | `INA219-1_Voltage` (fallback `ANALOG_Voltage1`) | V | Solar panel output, before the CN3065 |
| `solarCurrent`        | `INA219-1_Current`   | A    | Solar panel output (taken as absolute) |
| `batteryVoltage`      | `INA219-2_Voltage` (fallback `ANALOG_Voltage2`) | V | Li-ion battery |
| `batteryCurrent`      | `INA219-2_Current`   | A    | Battery: > 0 charging, < 0 discharging |
| `wifiSignal`          | `Wifi_Signal`        | dBm  | Tasmota STATE     |
| `loadAvg`             | `LoadAvg`            | %    | Tasmota STATE     |
| `uptime`              | `UptimeSec`          | s    | Tasmota STATE     |
| `deepSleep`           | `DeepSleepTime`      | s    | Tasmota SENSOR (configured sleep interval, 0 = disabled) |

Power is measured by two INA219 modules (Tasmota `INA219-1` and `INA219-2`). For time buckets without INA219 data (before the upgrade) the old analog fields are used, so long ranges keep their history; set `LEGACY_ANALOG_FIELDS=false` to turn that off. Any field name can be overridden in `.env` with `FIELD_<METRIC>` (for example `FIELD_BATTERY_CURRENT=INA219-2_Current`). The INA219 `Power` field is not used: Tasmota sends it rounded to whole watts (`-0` for about −0.3 W), so power is computed as voltage × current.

The API runs one aggregated InfluxQL query per request type, for example (range `24h`):

```sql
SELECT mean("AM2301_Temperature") AS "temperature", mean("AM2301_Humidity") AS "humidity",
       mean("BMP280_Pressure") AS "pressure", ..., last("UptimeSec") AS "uptime"
FROM "mqtt_consumer"
WHERE "topic" =~ /^tele\/esp32_varanda\// AND time > now() - 24h
GROUP BY time(5m) fill(none)
```

Ranges and bucket sizes: `1h`/`3h` → 1m, `6h` → 2m, `12h`/`24h` → 5m, `7d` → 30m, `30d` → 2h. Only values from this fixed list reach the query, so user input is never interpolated.

## API

All endpoints are `GET` and return JSON. Full reference with response examples: [`docs/api.md`](docs/api.md).

| Endpoint                         | Description                                                                                  |
| -------------------------------- | -------------------------------------------------------------------------------------------- |
| `/api/health`                    | API and InfluxDB status                                                                      |
| `/api/meta`                      | Station info, metrics, ranges and every threshold used by the calculations                   |
| `/api/snapshot?mode=`            | Current values with levels, trends and rates, plus battery, DC input, power flow and system    |
| `/api/history?range=&metrics=`   | Chart series (block-averaged to `maxPoints`) and min/max/avg per metric                       |
| `/api/metrics/:metric?range=`    | One metric: series and derived values over the range                                        |
| `/api/energy?range=&mode=`       | Energy over the range: time on battery and on source, discharge and charge rates, autonomy   |
| `/api/outside`                   | External weather from OpenWeather (served from memory, refreshed hourly)                     |

`range`: `1h`, `3h`, `6h`, `12h`, `24h` (default), `7d`, `30d`. `mode`: `solar` or `psu` (default from `POWER_MODE`).

Responses are cached in memory (15 s for the snapshot, 60 s for ranges). Concurrent identical requests share one InfluxDB query. A rate limit of `RATE_LIMIT_PER_MINUTE` requests per IP applies.

## External weather (OpenWeather)

The banner at the top of the page shows outside conditions from OpenWeather: temperature, feels-like, condition, humidity, pressure, wind with direction, sunrise and sunset, and the next 24 h forecast. It uses the free *Current weather* and *5 day / 3 hour forecast* APIs.

Set these in `.env` (leave the key empty to hide the outside weather):

```
OPENWEATHER_API_KEY=your_key
OPENWEATHER_LAT=-22.9056
OPENWEATHER_LON=-47.0608
# or, without coordinates: OPENWEATHER_CITY=Campinas,BR
OPENWEATHER_LOCATION_NAME=Campinas
OPENWEATHER_LANG=en
OPENWEATHER_REFRESH_MINUTES=60
```

How the free-plan rate limit is respected:

- Only a background scheduler in the API calls OpenWeather: 2 requests per refresh, every 60 min by default (about 48 requests per day; the minimum interval is 10 min).
- Visitors never trigger a request. `/api/outside` only returns the copy held in memory.
- The last response is saved to the `api-data` Docker volume (`/app/data/openweather.json`). After a restart the API reuses it and waits for the remaining time instead of calling again.
- When a refresh fails, the previous data stays on the page. Network and server errors retry after 15 min. An invalid key or location (401 / 404) waits for the next regular interval.
- The API key is never logged or sent to the browser.

## Calculations

Ported from the dashboard's HTML Graphics panels (`backend/src/lib/calculations.js`, covered by `backend/test/`). Rates come from least-squares linear regression over a recent window.

| Item | Method |
| --- | --- |
| Temperature trend | Slope over the last 30 min in °C/h. Rising / falling above ±0.3 °C/h |
| Humidity trend | Slope over 30 min in %/h, threshold ±1 %/h. Comfort band 40–60 % |
| Dew point | Comfort bands: below 10 °C dry, 10–16 comfortable, 16–21 noticeably humid, above 21 muggy/oppressive (with health notes). Spread = air − dew point. Fog/dew risk by spread (≤ 1 °C forming, ≤ 2.5 high, ≤ 4 moderate), plus time until the air reaches the dew point at the current cooling rate (30 min slopes, shown up to 12 h). Frost only with a dew point below 0 °C (possible / likely / forming as the air approaches 0 °C). Night low floor ≈ dew point. Storm moisture: < 13 °C very low, 13–18 low, 18–21 moderate, ≥ 21 high, flagged as rising when pressure is falling. Absolute humidity in g/m³. If `AM2301_DewPoint` is missing it is computed from temperature and humidity (Magnus formula) |
| Pressure tendency | Slope over 3 h × 3, in hPa/3h. Threshold ±0.5 hPa/3h. Barometer levels (stormy … very dry) |
| Light trend | Current value vs. mean of the 5 previous readings, threshold max(1 lx, 5 %). Also a 30 min slope in lx/h |
| Battery level | `(V − BAT_EMPTY) / (BAT_MAX − BAT_EMPTY) × 100`, clamped to 0–100 |
| Battery rate | Slope over 30 min in mV/h (and %/h). Charging / discharging above ±20 mV/h |
| Time to empty | Remaining mV divided by the discharge slope over 2 h (at least 10 points). Capped at 30 days |
| Time to full | Remaining mV divided by the current charge slope (linear estimate) |
| Power state | From the INA219-2 battery current, smoothed over 4 min: above +`BAT_CURRENT_DEADBAND_MA` (default 12 mA) **charging**, below −12 mA **battery** (discharging, also when the panel is too weak for the load), in between **full** if the panel is present. The deadband absorbs the charger's end-of-charge float (a few mA up and down with the battery full). Hysteresis (`BAT_CURRENT_HYSTERESIS_MA`, default 3 mA): once charging or discharging, the state only ends below 12 − 3 = 9 mA, so a current hovering at the threshold does not flip. The battery card and the power flow use the same rules. Without current (old analog data): source below 4.0 V (solar) or 4.5 V (PSU) **battery**, battery rising above 8 mV/h **charging**, at or above 4.06 V **full** |
| Battery current and power | Latest current = mean of the last 4 min (smooths INA219 noise); power = voltage × current |
| Time to empty / full | With `BAT_CAPACITY_MAH`: remaining (or missing) capacity, from the voltage-based percentage, divided by the measured current. Without it: voltage slope, as before |
| Solar power and energy | Panel power = voltage × \|current\|; peak power over the range; energy harvested = power integrated over time (gaps longer than 10 min, or 2.5 buckets, are skipped) |
| Battery energy | Current integrated over time: mAh and Wh in (charging) and out (discharging), and net |
| Station consumption | Solar energy − energy into the battery + energy out of the battery, over the covered time. The CN3065 is a linear charger, so this includes its losses. Live value on the power flow: solar power − battery power |
| Time in current state | Since the last state change. Shown as "for over" if no change happened inside the window |
| Time on battery / on source | Each interval between consecutive readings is assigned to the earlier state. Gaps longer than 10 min, or 2.5 buckets, are ignored |
| Consumption while discharging | With the INA219: average discharge current and power, weighted by time. Also (and for old data) the slope of every continuous battery-only segment (≥ 10 min, ≥ 3 points), weighted by duration, in mV/h and %/h |
| Charge rate | Same method on charging segments |
| Autonomy / full recharge | With `BAT_CAPACITY_MAH`: capacity divided by the average discharge / charge current. Otherwise the voltage span (`BAT_MAX − BAT_EMPTY`, in mV) divided by the average discharge / charge rate |
| DC input | Solar: charger active ≥ 4.3 V, limit ≥ 4.0 V, sun levels. PSU: USB spec 4.75–5.25 V. Ripple is the peak-to-peak value over 30 min. The charge window is the time spent at or above 4.3 V |
| Wi-Fi quality | `2 × (dBm + 100)`, clamped to 0–100 % |
| Uptime | Boot time = last report time − `UptimeSec`. A restart is counted when the counter drops by more than 5 s |
| Deep sleep | Configured interval (`DeepSleepTime`, 0 = off). Next wake-up = last report + interval. Configuration changes inside the window are reported |
| Connection status | **Live** (green): last reading within `LIVE_WINDOW_SECONDS` (default 300). **Sleeping** (amber): past that window, deep sleep is on and the expected wake-up (last reading + interval + `DEEP_SLEEP_GRACE_SECONDS`, default 90, for boot, Wi-Fi and MQTT) has not been missed. **Offline** (red): otherwise. With deep sleep on, Offline never comes before the expected wake-up |

### Local outlook (rain chance and sky)

`backend/src/lib/nowcast.js`. A rule-based short-range estimate from the station's own sensors, in the spirit of barometer forecasting (Zambretti), not a scientific forecast. Every rule adds or removes evidence (log-odds) for rain; the total becomes a probability for the next 1, 3 and 6 hours (pressure weighs more at longer horizons, humidity and light at shorter ones). All weights are in `NOWCAST` and can be tuned.

| Signal | Effect |
| --- | --- |
| Pressure tendency (hPa/3h) | falling fast / falling / falling slowly raise the chance; rising lowers it |
| Pressure level | below 1008 hPa raises, above 1016 hPa lowers |
| Spread (air − dew point) | ≤ 1 °C saturated, ≤ 2.5 near saturation, ≤ 4 moist raise; ≥ 10 dry air lowers |
| Spread closing fast, humidity rising fast | raise |
| Dew point | ≥ 18 °C moist air mass raises (storm fuel); < 8 °C lowers |
| Daytime cloud cover from light | light compared with a clear-sky curve learned from the last 7 days (brightest reading per half hour, interpolated); overcast raises, bright sky lowers; only estimated with the sun high enough |
| Sky darkening fast, sudden cooling with rising humidity | raise (shower nearby or a storm outflow) |

Scenario: storm approaching, rain likely, showers possible, fog or low clouds, sunny, clearing up, partly cloudy, cloudy, clear night, cloudy night. Storm risk needs a moist air mass (dew point ≥ 18 °C) plus a trigger (pressure falling fast, darkening, sudden cooling). Confidence depends on how much data is available. When OpenWeather is configured, its probability of precipitation is shown for comparison.

The charge level is estimated linearly from voltage, as in Grafana. Treat autonomy figures as approximations.
