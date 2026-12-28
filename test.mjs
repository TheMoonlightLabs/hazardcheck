import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { computeVerdicts, handleBriefing, handleFeed } from './worker.mjs';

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

test('GET /feed.xml returns valid RSS 2.0 XML with mocked fetcher', async () => {
  const mockFetcher = async (u) => {
    if (u.includes('geocoding-api')) return { results: [{ name: 'Miami', admin1: 'Florida', country_code: 'US', latitude: 25.77, longitude: -80.19 }] };
    if (u.includes('api.open-meteo.com')) return { current: { temperature_2m: 25, wind_speed_10m: 10, wind_gusts_10m: 18, precipitation: 0 }, hourly: { wind_gusts_10m: [20], precipitation: [0] } };
    if (u.includes('air-quality-api')) return { current: { us_aqi: 30, pm2_5: 6 } };
    return { features: [] };
  };
  const res = await handleFeed(new URL('https://app-hazardcheck.sorcora.com/feed.xml?q=Miami'), mockFetcher);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /application\/rss\+xml/);
  const xml = await res.text();
  assert.match(xml, /<rss version="2\.0">/);
  assert.match(xml, /Miami, Florida, US/);
});
