import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { computeVerdicts, handleBriefing } from './worker.mjs';

test('computeVerdicts returns SAFE for benign conditions', () => {
  const v = computeVerdicts({
    currentWeather: { temperature_2m: 20, wind_gusts_10m: 15, precipitation: 0 },
    currentAqi: { us_aqi: 25, pm2_5: 5 },
    nwsAlerts: [],
  });
  assert.equal(v.commute.status, 'SAFE');
  assert.equal(v.outdoor_work.status, 'SAFE');
  assert.equal(v.air_quality.status, 'SAFE');
});

test('computeVerdicts returns AVOID on severe NWS alert and unhealthy AQI', () => {
  const v = computeVerdicts({
    currentWeather: { temperature_2m: 22, wind_gusts_10m: 20, precipitation: 0 },
    currentAqi: { us_aqi: 175, pm2_5: 80 },
    nwsAlerts: [{ severity: 'Severe', event: 'Flash Flood Warning' }],
  });
  assert.equal(v.commute.status, 'AVOID');
  assert.equal(v.outdoor_work.status, 'AVOID');
  assert.equal(v.air_quality.status, 'AVOID');
});

test('GET /api/briefing without query returns 400 JSON', async () => {
  const res = await handleBriefing(new URL('https://example.com/api/briefing'));
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.ok, false);
});

test('GET /unknown returns 404 JSON', async () => {
  const res = await worker.fetch(new Request('https://example.com/unknown'));
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.equal(body.ok, false);
});
