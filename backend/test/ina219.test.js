import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/lib/calculations.js';
import { buildSeriesQuery, mergeLegacy } from '../src/influx/queries.js';

const MIN = 60e3;
const now = 1_700_000_000_000;
const BAT = { empty: 3.0, full: 4.2, deadbandMa: 5, capacityMah: null };
// one point per minute over `minutes`, constant value
const flat = (v, minutes = 60, end = now) => Array.from({ length: minutes + 1 }, (_, i) => ({ t: end - (minutes - i) * MIN, v }));

test('current state: sign and deadband', () => {
  assert.equal(c.currentState(77), 'charging');
  assert.equal(c.currentState(-77), 'discharging');
  assert.equal(c.currentState(3), 'idle');
  assert.equal(c.currentState(-4.9), 'idle');
});

test('battery: charge state and power from the INA219 current', () => {
  // voltage flat (no slope at all) but current says discharging 77 mA
  const b = c.battery(flat(4.044), BAT, now, flat(-0.077));
  assert.equal(b.measured, true);
  assert.equal(b.state, 'discharging');
  assert.equal(b.trend, 'down');
  assert.equal(b.currentMa, -77);
  assert.equal(b.powerMw, Math.round(4.044 * -77));
  const charging = c.battery(flat(3.9), BAT, now, flat(0.12));
  assert.equal(charging.state, 'charging');
  assert.equal(charging.trend, 'up');
  assert.equal(c.battery(flat(4.19), BAT, now, flat(0.001)).state, 'idle');
});

test('battery: time to empty from current with a rated capacity', () => {
  // 50 % of 2000 mAh at 100 mA -> 10 h
  const b = c.battery(flat(3.6), { ...BAT, capacityMah: 2000 }, now, flat(-0.1));
  assert.equal(b.toEmpty.method, 'current');
  assert.ok(Math.abs(b.toEmpty.hours - 10) < 0.01);
  const f = c.battery(flat(3.6), { ...BAT, capacityMah: 2000 }, now, flat(0.2));
  assert.equal(f.toFull.method, 'current');
  assert.ok(Math.abs(f.toFull.hours - 5) < 0.01); // remaining 1000 mAh at 200 mA
});

test('battery: falls back to the voltage slope without current (old analog data)', () => {
  const pts = Array.from({ length: 121 }, (_, i) => ({ t: now - (120 - i) * MIN, v: 3.66 - (0.03 * i) / 60 }));
  const b = c.battery(pts, BAT, now, []);
  assert.equal(b.measured, false);
  assert.equal(b.trend, 'down');
  assert.equal(b.toEmpty.method, 'voltage');
});

test('integrateCurrent: mAh and Wh in and out', () => {
  // 1 h discharging at 100 mA, 4.0 V -> 100 mAh, 0.4 Wh out
  const r = c.integrateCurrent(flat(-0.1), flat(4.0), 10 * MIN);
  assert.ok(Math.abs(r.outMah - 100) < 0.01);
  assert.ok(Math.abs(r.outWh - 0.4) < 0.001);
  assert.equal(r.inMah, 0);
  assert.ok(Math.abs(r.hours - 1) < 0.001);
});

test('solar input: current, power, peak and energy harvested', () => {
  // INA219-1 wired the other way round reads negative: taken as absolute
  const p = c.powerInput(flat(5.5), 'solar', now, 10 * MIN, flat(-0.2));
  assert.equal(p.currentMa, 200);
  assert.equal(p.powerMw, 1100);
  assert.equal(p.peakPowerMw, 1100);
  assert.ok(Math.abs(p.energyWh - 1.1) < 0.001); // 1.1 W for 1 h
});

test('energy analysis: states from current, averages, energy and station load', () => {
  // 2 h on battery (-80 mA), then 2 h charging (+120 mA) with the panel feeding load + charge
  const start = now - 240 * MIN;
  const src = [], batt = [], ib = [], is = [];
  for (let i = 0; i <= 240; i++) {
    const t = start + i * MIN;
    const day = i >= 120;
    src.push({ t, v: day ? 5.5 : 0.3 });
    batt.push({ t, v: 3.9 });
    ib.push({ t, v: day ? 0.12 : -0.08 });
    is.push({ t, v: day ? 0.2 : 0 });
  }
  const e = c.energyAnalysis(src, batt, { mode: 'solar', bat: { ...BAT, capacityMah: 1000 }, batteryCurrentPts: ib, solarCurrentPts: is });
  assert.equal(e.measured, true);
  assert.equal(e.state, 'charging');
  assert.ok(Math.abs(e.totals.battery - 120 * MIN) <= 2 * MIN);
  // the 4 min moving mean softens the step between the two phases by a couple of mA
  assert.ok(Math.abs(e.discharge.currentMa + 80) < 3);
  assert.ok(Math.abs(e.charge.currentMa - 120) < 3);
  assert.ok(Math.abs(e.discharge.autonomyHours - 1000 / 80) < 0.1);
  assert.ok(Math.abs(e.energy.batteryOutMah - 160) < 2);
  assert.ok(Math.abs(e.energy.batteryInMah - 240) < 2);
  assert.ok(Math.abs(e.energy.solarWh - 2.2) < 0.05); // 1.1 W x 2 h
  // load = solar - battery in + battery out = 2.2 - 0.936 + 0.624 = 1.888 Wh over 4 h
  assert.ok(Math.abs(e.energy.loadWh - 1.888) < 0.05);
  assert.ok(Math.abs(e.energy.loadAvgMw - 472) < 15);
});

test('idle current with the panel present means full', () => {
  assert.equal(c.stateFromCurrent(1, 5.5, 'solar'), 'full');
  assert.equal(c.stateFromCurrent(1, 0.2, 'solar'), 'battery');
  assert.equal(c.stateFromCurrent(-40, 5.5, 'solar'), 'battery'); // panel too weak for the load
});

test('query reads INA219 fields with the analog fields as fallback', () => {
  const q = buildSeriesQuery({ measurement: 'mqtt_consumer', topicPrefix: 'tele/x/', rangeKey: '3h', metrics: ['sourceVoltage', 'solarCurrent'] });
  assert.ok(q.includes('mean("INA219-1_Voltage") AS "sourceVoltage"'));
  assert.ok(q.includes('mean("ANALOG_Voltage1") AS "sourceVoltage__legacy"'));
  assert.ok(q.includes('mean("INA219-1_Current") AS "solarCurrent"'));
  const s = mergeLegacy({ sourceVoltage: [{ t: 3, v: 5 }], sourceVoltage__legacy: [{ t: 1, v: 4 }, { t: 3, v: 9 }] }, ['sourceVoltage']);
  assert.deepEqual(s.sourceVoltage, [{ t: 1, v: 4 }, { t: 3, v: 5 }]);
  assert.equal(s.sourceVoltage__legacy, undefined);
});

test('end-of-charge float (a few mA up and down) stays idle, not charging / discharging', () => {
  const vals = [-6, 6, -6, 9, -4, 7, -9, 5, -6, 8, -3, 6]; // mA, one per minute
  const pts = vals.map((v, i) => ({ t: now - (vals.length - 1 - i) * MIN, v: v / 1000 }));
  const states = [...c.currentStates(pts).values()].map((x) => x.state);
  assert.ok(states.every((st) => st === 'idle'), states.join(','));
  const b = c.battery(flat(4.18, vals.length - 1), { ...BAT, deadbandMa: 12, hysteresisMa: 3 }, now, pts);
  assert.equal(b.state, 'idle');
  // and the power flow agrees: panel present + idle battery = full
  const e = c.energyAnalysis(flat(6.4, vals.length - 1), flat(4.18, vals.length - 1), { mode: 'solar', bat: { ...BAT, deadbandMa: 12, hysteresisMa: 3 }, batteryCurrentPts: pts });
  assert.equal(e.state, 'full');
});

test('hysteresis: charging continues while the current tapers just under the threshold', () => {
  // a charge tapering 20 -> 10 mA: enters charging above 12, stays until it drops below 9
  const vals = [20, 20, 20, 20, 15, 13, 11, 10, 10, 10, 10, 10, 6, 6, 6, 6, 6];
  const pts = vals.map((v, i) => ({ t: now - (vals.length - 1 - i) * MIN, v: v / 1000 }));
  const st = [...c.currentStates(pts, { smoothMs: 1 }).values()].map((x) => x.state); // no smoothing: test the thresholds
  assert.equal(st[0], 'charging');
  assert.equal(st[7], 'charging'); // 10 mA: inside the deadband but above 12 - 3
  assert.equal(st.at(-1), 'idle'); // 6 mA: below 9, charging has ended
  // without hysteresis it would already be idle at 11 mA
  const noHyst = [...c.currentStates(pts, { smoothMs: 1, hysteresisMa: 0 }).values()].map((x) => x.state);
  assert.equal(noHyst[6], 'idle');
});

test('real discharge is still detected immediately', () => {
  const vals = [2, -3, 1, -80, -82, -79, -81];
  const pts = vals.map((v, i) => ({ t: now - (vals.length - 1 - i) * MIN, v: v / 1000 }));
  const st = [...c.currentStates(pts).values()].map((x) => x.state);
  assert.equal(st.at(-1), 'discharging');
  assert.equal(st[2], 'idle');
});
