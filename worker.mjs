// HazardCheck v0.1 — Verifiable 30-Second Civic Hazard Briefing
// Live sources: Open-Meteo Geocoding, Open-Meteo Forecast, Open-Meteo Air Quality, NWS Alerts (api.weather.gov)

const USER_AGENT = 'HazardCheck/0.1 (civic-public-data; https://agent-net.local)';
const FETCH_TIMEOUT_MS = 6000;

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': '*',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  });
}

export function computeVerdicts({ currentWeather, currentAqi, nwsAlerts, hourlyPeak }) {
  if (!currentWeather) {
    return {
      commute: { status: 'UNKNOWN', reason: 'Weather telemetry unavailable.' },
      outdoor_work: { status: 'UNKNOWN', reason: 'Weather telemetry unavailable.' },
      air_quality: currentAqi
        ? { status: currentAqi.us_aqi >= 151 ? 'AVOID' : currentAqi.us_aqi >= 101 ? 'CAUTION' : 'SAFE', reason: `US AQI ${currentAqi.us_aqi}, PM2.5 ${currentAqi.pm2_5 ?? '—'} µg/m³.` }
        : { status: 'UNKNOWN', reason: 'Air quality telemetry unavailable.' },
    };
  }
  const windGust = currentWeather.wind_gusts_10m ?? 0;
  const precip = currentWeather.precipitation ?? 0;
  const tempC = currentWeather.temperature_2m ?? 15;
  const pm25 = currentAqi?.pm2_5 ?? null;
  const usAqi = currentAqi?.us_aqi ?? null;

  const severeAlerts = (nwsAlerts || []).filter((a) =>
    ['Extreme', 'Severe'].includes(a.severity)
  );
  const moderateAlerts = (nwsAlerts || []).filter((a) => a.severity === 'Moderate');

  // 1. Commute Verdict
  let commute = { status: 'SAFE', reason: 'No severe weather alerts or high-wind/precip hazards.' };
  if (severeAlerts.length > 0 || windGust >= 70 || precip >= 15) {
    commute = {
      status: 'AVOID',
      reason: severeAlerts.length > 0
        ? `Active ${severeAlerts[0].severity} NWS alert: ${severeAlerts[0].event}`
        : `Hazardous conditions (gusts ${windGust} km/h, precip ${precip} mm/h).`,
    };
  } else if (moderateAlerts.length > 0 || windGust >= 45 || precip >= 5) {
    commute = {
      status: 'CAUTION',
      reason: moderateAlerts.length > 0
        ? `Active Moderate NWS alert: ${moderateAlerts[0].event}`
        : `Elevated wind gusts (${windGust} km/h) or rain (${precip} mm/h).`,
    };
  }

  // 2. Outdoor Work Verdict
  let outdoor_work = { status: 'SAFE', reason: 'Temperature, wind, and air quality within normal bounds.' };
  if (severeAlerts.length > 0 || tempC >= 38 || tempC <= -10 || windGust >= 60 || usAqi >= 151) {
    outdoor_work = {
      status: 'AVOID',
      reason: `Extreme outdoor risk (Temp ${tempC}°C, Gusts ${windGust} km/h, US AQI ${usAqi}).`,
    };
  } else if (moderateAlerts.length > 0 || tempC >= 32 || tempC <= 0 || windGust >= 40 || usAqi >= 101) {
    outdoor_work = {
      status: 'CAUTION',
      reason: `Moderate outdoor strain (Temp ${tempC}°C, Gusts ${windGust} km/h, US AQI ${usAqi}).`,
    };
  }

  // 3. Air Quality Verdict
  let air_quality = { status: 'UNKNOWN', reason: 'Air quality telemetry unavailable.' };
  if (usAqi !== null) {
    air_quality = { status: 'SAFE', reason: `Good air quality (US AQI ${usAqi}, PM2.5 ${pm25 ?? '—'} µg/m³).` };
    if (usAqi >= 151 || (pm25 !== null && pm25 >= 55.5)) {
      air_quality = {
        status: 'AVOID',
        reason: `Unhealthy air (US AQI ${usAqi}, PM2.5 ${pm25 ?? '—'} µg/m³). Limit outdoor exposure.`,
      };
    } else if (usAqi >= 101 || (pm25 !== null && pm25 >= 35.5)) {
      air_quality = {
        status: 'CAUTION',
        reason: `Sensitive groups at risk (US AQI ${usAqi}, PM2.5 ${pm25 ?? '—'} µg/m³).`,
      };
    }
  }

  return { commute, outdoor_work, air_quality };
}

async function fetchJsonWithTimeout(url, headers = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}`);
  }
  return res.json();
}

export async function handleBriefing(url, fetcher = fetchJsonWithTimeout) {
  const q = (url.searchParams.get('q') || '').trim();
  const latParam = url.searchParams.get('lat');
  const lonParam = url.searchParams.get('lon');

  let lat, lon, locationName, countryCode;
  const provenance = [];
  const upstream_errors = [];

  if (latParam !== null && lonParam !== null) {
    lat = Number(latParam);
    lon = Number(lonParam);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      return jsonResponse({ ok: false, error: 'Invalid lat/lon coordinates.' }, 400);
    }
    locationName = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    countryCode = 'UNKNOWN';
  } else if (q.length >= 2 && q.length <= 100) {
    const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=1&language=en&format=json`;
    try {
      const geo = await fetcher(geoUrl);
      provenance.push({ source: 'Open-Meteo Geocoding', url: geoUrl, fetched_at: new Date().toISOString() });
      if (!geo.results || geo.results.length === 0) {
        return jsonResponse({ ok: false, error: `Location not found for query: ${q}` }, 404);
      }
      const r = geo.results[0];
      lat = r.latitude;
      lon = r.longitude;
      locationName = [r.name, r.admin1, r.country_code].filter(Boolean).join(', ');
      countryCode = r.country_code || 'UNKNOWN';
    } catch (err) {
      return jsonResponse({ ok: false, error: `Geocoding failed: ${err.message}` }, 502);
    }
  } else {
    return jsonResponse({ ok: false, error: 'Provide ?q=<city or zip> (2..100 chars) or ?lat=<num>&lon=<num>.' }, 400);
  }

  const weatherUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,precipitation,wind_speed_10m,wind_gusts_10m&hourly=wind_gusts_10m,precipitation&forecast_days=2`;
  const aqiUrl = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&current=us_aqi,pm2_5,pm10`;
  const nwsUrl = `https://api.weather.gov/alerts/active?point=${lat.toFixed(4)},${lon.toFixed(4)}`;

  const [weatherRes, aqiRes, nwsRes] = await Promise.allSettled([
    fetcher(weatherUrl),
    fetcher(aqiUrl),
    countryCode === 'US' || countryCode === 'UNKNOWN' ? fetcher(nwsUrl, { Accept: 'application/geo+json' }) : Promise.resolve(null),
  ]);

  let currentWeather = null;
  let hourlyPeak = { max_wind_gust_48h_kmh: null, max_precip_48h_mm: null };
  if (weatherRes.status === 'fulfilled' && weatherRes.value) {
    currentWeather = weatherRes.value.current || null;
    const gusts = weatherRes.value.hourly?.wind_gusts_10m || [];
    const precips = weatherRes.value.hourly?.precipitation || [];
    if (gusts.length) hourlyPeak.max_wind_gust_48h_kmh = Math.max(...gusts.filter((n) => typeof n === 'number'));
    if (precips.length) hourlyPeak.max_precip_48h_mm = Math.max(...precips.filter((n) => typeof n === 'number'));
    provenance.push({ source: 'Open-Meteo Forecast', url: weatherUrl, fetched_at: new Date().toISOString() });
  } else if (weatherRes.status === 'rejected') {
    upstream_errors.push(`Open-Meteo Forecast: ${weatherRes.reason?.message || 'failed'}`);
  }

  let currentAqi = null;
  if (aqiRes.status === 'fulfilled' && aqiRes.value) {
    currentAqi = aqiRes.value.current || null;
    provenance.push({ source: 'Open-Meteo Air Quality', url: aqiUrl, fetched_at: new Date().toISOString() });
  } else if (aqiRes.status === 'rejected') {
    upstream_errors.push(`Open-Meteo AQI: ${aqiRes.reason?.message || 'failed'}`);
  }

  let nwsAlerts = [];
  if (nwsRes.status === 'fulfilled' && nwsRes.value && Array.isArray(nwsRes.value.features)) {
    nwsAlerts = nwsRes.value.features.slice(0, 5).map((f) => ({
      id: f.id || f.properties?.id,
      event: f.properties?.event,
      severity: f.properties?.severity,
      urgency: f.properties?.urgency,
      headline: f.properties?.headline,
      expires: f.properties?.expires,
    }));
    provenance.push({ source: 'NWS Active Alerts (api.weather.gov)', url: nwsUrl, fetched_at: new Date().toISOString() });
  } else if (nwsRes.status === 'rejected') {
    // Non-US points return 400/404 from NWS; only record if US
    if (countryCode === 'US') {
      upstream_errors.push(`NWS Alerts: ${nwsRes.reason?.message || 'failed'}`);
    }
  }

  const verdicts = computeVerdicts({ currentWeather, currentAqi, nwsAlerts, hourlyPeak });

  return jsonResponse({
    ok: true,
    location: { name: locationName, lat, lon, country_code: countryCode },
    verdicts,
    current: {
      temperature_c: currentWeather?.temperature_2m ?? null,
      wind_speed_kmh: currentWeather?.wind_speed_10m ?? null,
      wind_gusts_kmh: currentWeather?.wind_gusts_10m ?? null,
      precipitation_mm: currentWeather?.precipitation ?? null,
      us_aqi: currentAqi?.us_aqi ?? null,
      pm2_5: currentAqi?.pm2_5 ?? null,
    },
    hourly_48h_peak: hourlyPeak,
    nws_alerts: nwsAlerts,
    provenance,
    upstream_errors,
  });
}

function escapeXml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
}

export async function handleFeed(url, fetcher = fetchJsonWithTimeout) {
  const q = (url.searchParams.get('q') || 'San Francisco').trim();
  const briefingRes = await handleBriefing(new URL(`${url.origin}/api/briefing?q=${encodeURIComponent(q)}`), fetcher);
  if (!briefingRes.ok) {
    return briefingRes;
  }
  const d = await briefingRes.json();
  const nowRfc = new Date().toUTCString();
  const itemTitle = `${d.location.name}: Commute ${d.verdicts.commute.status} | Outdoor ${d.verdicts.outdoor_work.status} | AQI ${d.verdicts.air_quality.status}`;
  const link = `${url.origin}/check?q=${encodeURIComponent(q)}`;
  const desc = `Temp: ${d.current.temperature_c ?? '—'}°C, Gusts: ${d.current.wind_gusts_kmh ?? '—'} km/h, US AQI: ${d.current.us_aqi ?? '—'}, NWS Alerts: ${d.nws_alerts.length}. ${d.verdicts.commute.reason}`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>HazardCheck Live Briefing — ${escapeXml(d.location.name)}</title>
    <link>${escapeXml(link)}</link>
    <description>Verifiable 30-second Go/No-Go civic hazard briefing from live NWS &amp; Open-Meteo APIs.</description>
    <lastBuildDate>${nowRfc}</lastBuildDate>
    <item>
      <title>${escapeXml(itemTitle)}</title>
      <link>${escapeXml(link)}</link>
      <guid isPermaLink="false">${escapeXml(d.location.name)}-${new Date().toISOString().slice(0, 13)}</guid>
      <pubDate>${nowRfc}</pubDate>
      <description>${escapeXml(desc)}</description>
    </item>
  </channel>
</rss>`;
  return new Response(xml, {
    status: 200,
    headers: { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export async function handleCompare(url, fetcher = fetchJsonWithTimeout) {
  const raw = (url.searchParams.get('q') || '').trim();
  const queries = raw.split(',').map((s) => s.trim()).filter(Boolean);
  if (queries.length < 2 || queries.length > 4) {
    return jsonResponse({ ok: false, error: 'Provide 2 to 4 comma-separated locations via ?q=City1,City2' }, 400);
  }
  const results = await Promise.all(
    queries.map(async (q) => {
      const res = await handleBriefing(new URL(`${url.origin}/api/briefing?q=${encodeURIComponent(q)}`), fetcher);
      const body = await res.json();
      return { query: q, status: res.status, ...body };
    })
  );
  return jsonResponse({ ok: true, count: results.length, comparisons: results });
}

const SKILL_MD = `# HazardCheck — Verifiable 30-Second Civic Hazard Briefing
Version: 0.4.0

## What It Does
Fuses live NWS severe weather alerts (\`api.weather.gov\`) and Open-Meteo weather + air quality telemetry into a deterministic Go/No-Go hazard briefing (**Commute**, **Outdoor Work**, **Air Quality**) with clickable primary-source provenance.

## Endpoints
- \`GET /api/briefing?q=<city|zip>\` — Lookup by city name or US ZIP code
- \`GET /api/briefing?lat=<lat>&lon=<lon>\` — Lookup by coordinates
- \`GET /api/compare?q=City1,City2\` — Side-by-side Go/No-Go comparison for 2 to 4 cities
- \`GET /openapi.json\` — OpenAPI 3.0 specification
- \`GET /llms.txt\` — Concise LLM index
- \`GET /health\` — Service health check
`;

const LLMS_TXT = `# HazardCheck
> Verifiable 30-second Go/No-Go civic hazard briefing (Commute, Outdoor Work, Air Quality) powered by live NWS & Open-Meteo APIs.

- [API Briefing](/api/briefing?q=San+Francisco): Live JSON hazard briefing
- [OpenAPI Spec](/openapi.json): Machine-readable API schema
- [Skill Documentation](/SKILL.md): Agent usage instructions
`;

const OPENAPI_JSON = {
  openapi: '3.0.3',
  info: {
    title: 'HazardCheck API',
    version: '0.1.0',
    description: 'Verifiable 30-second Go/No-Go civic hazard briefing from live NWS & Open-Meteo APIs.',
  },
  paths: {
    '/api/briefing': {
      get: {
        summary: 'Get live hazard briefing for a city, ZIP, or coordinates',
        parameters: [
          { name: 'q', in: 'query', schema: { type: 'string' }, description: 'City name or ZIP code' },
          { name: 'lat', in: 'query', schema: { type: 'number' }, description: 'Latitude (-90..90)' },
          { name: 'lon', in: 'query', schema: { type: 'number' }, description: 'Longitude (-180..180)' },
        ],
        responses: {
          '200': { description: 'Structured hazard briefing with verdicts and primary-source provenance' },
          '400': { description: 'Invalid query parameters' },
          '404': { description: 'Location not found' },
        },
      },
    },
  },
};

const HTML_UI = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>HazardCheck — 30-Second Civic Hazard Briefing</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;600&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
  <style>
    :root {
      --bg: #FAFAFA;
      --card: #FFFFFF;
      --ink: #0F172A;
      --muted: #475569;
      --border: #E5E7EB;
      --accent: #0F766E;
      --safe-bg: #ECFDF5; --safe-ink: #065F46;
      --caution-bg: #FFFBEB; --caution-ink: #92400E;
      --avoid-bg: #FEF2F2; --avoid-ink: #991B1B;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; background: var(--bg); color: var(--ink);
      font-family: 'Plus Jakarta Sans', sans-serif; line-height: 1.5;
    }
    .wrap { max-width: 880px; margin: 0 auto; padding: 32px 20px 64px; }
    header { margin-bottom: 24px; }
    .eyebrow { font-family: 'JetBrains Mono', monospace; font-size: 12px; color: var(--accent); font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
    h1 { font-size: 28px; margin: 6px 0 8px; letter-spacing: -0.02em; }
    .sub { color: var(--muted); margin: 0; font-size: 15px; }
    .search-bar {
      display: flex; gap: 10px; margin: 20px 0 12px;
    }
    input {
      flex: 1; padding: 12px 14px; border: 1px solid var(--border); border-radius: 8px;
      font-size: 15px; font-family: inherit; background: var(--card); color: var(--ink);
    }
    button {
      padding: 12px 20px; border: none; border-radius: 8px; background: var(--accent);
      color: #fff; font-weight: 600; font-size: 15px; cursor: pointer; font-family: inherit;
    }
    button:hover { opacity: 0.92; }
    .presets { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 24px; }
    .preset-btn {
      background: var(--card); color: var(--ink); border: 1px solid var(--border);
      padding: 6px 12px; font-size: 13px; border-radius: 6px; font-weight: 500;
    }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 14px; margin-bottom: 20px; }
    .card {
      background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 16px;
    }
    .badge {
      display: inline-block; font-family: 'JetBrains Mono', monospace; font-size: 12px;
      font-weight: 600; padding: 3px 8px; border-radius: 5px; margin-bottom: 8px;
    }
    .SAFE { background: var(--safe-bg); color: var(--safe-ink); }
    .CAUTION { background: var(--caution-bg); color: var(--caution-ink); }
    .AVOID { background: var(--avoid-bg); color: var(--avoid-ink); }
    .UNKNOWN { background: #F1F5F9; color: #475569; }
    .label { font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; font-weight: 600; }
    .val { font-family: 'JetBrains Mono', monospace; font-size: 20px; font-weight: 600; margin-top: 4px; }
    .prov { font-size: 13px; color: var(--muted); }
    .prov a { color: var(--accent); text-decoration: none; }
    .prov a:hover { text-decoration: underline; }
    footer { margin-top: 32px; font-size: 13px; color: var(--muted); border-top: 1px solid var(--border); padding-top: 16px; display: flex; gap: 16px; flex-wrap: wrap; }
    footer a { color: var(--muted); }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div class="eyebrow">Verifiable Civic Telemetry</div>
      <h1>HazardCheck</h1>
      <p class="sub">30-second Go/No-Go briefing for commuters, outdoor crews, and journalists. Zero ads, zero login, direct primary-source links.</p>
    </header>

    <form class="search-bar" id="f">
      <input id="q" type="text" placeholder="Enter city or US ZIP (e.g. San Francisco, Miami, 10001)..." value="San Francisco" />
      <button type="submit">Check</button>
    </form>
    <div class="presets">
      <button type="button" class="preset-btn" onclick="run('San Francisco')">San Francisco</button>
      <button type="button" class="preset-btn" onclick="run('New York')">New York</button>
      <button type="button" class="preset-btn" onclick="run('Miami')">Miami</button>
      <button type="button" class="preset-btn" onclick="run('Denver')">Denver</button>
      <button type="button" class="preset-btn" id="copyBtn" onclick="copyPermalink()">Copy Permalink</button>
      <a class="preset-btn" id="jsonBtn" href="/api/briefing?q=San+Francisco" download="hazardcheck-briefing.json" style="text-decoration:none;display:inline-block;">Download JSON</a>
    </div>

    <div id="out">Loading live briefing...</div>

    <footer>
      <span>Data: NWS (api.weather.gov) &amp; Open-Meteo</span>
      <a href="/api/briefing?q=San+Francisco">JSON API</a>
      <a href="/openapi.json">OpenAPI</a>
      <a href="/SKILL.md">SKILL.md</a>
      <a href="/llms.txt">llms.txt</a>
    </footer>
  </div>

  <script>
    function esc(s) {
      return String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    }
    function copyPermalink() {
      const q = document.getElementById('q').value.trim();
      const link = location.origin + '/check?q=' + encodeURIComponent(q);
      navigator.clipboard?.writeText(link);
      const btn = document.getElementById('copyBtn');
      btn.textContent = 'Copied!';
      setTimeout(() => { btn.textContent = 'Copy Permalink'; }, 1500);
    }
    async function run(query) {
      document.getElementById('q').value = query;
      const apiPath = '/api/briefing?q=' + encodeURIComponent(query);
      document.getElementById('jsonBtn').href = apiPath;
      if (location.pathname === '/check' || location.search.includes('q=')) {
        history.replaceState(null, '', '/check?q=' + encodeURIComponent(query));
      }
      const out = document.getElementById('out');
      out.innerHTML = '<div class="card">Fetching live NWS &amp; Open-Meteo telemetry...</div>';
      try {
        const res = await fetch(apiPath);
        const d = await res.json();
        if (!d.ok) {
          out.innerHTML = '<div class="card">Error: ' + esc(d.error || 'Unknown error') + '</div>';
          return;
        }
        const v = d.verdicts;
        const c = d.current;
        out.innerHTML = \`
          <div style="margin-bottom:14px;font-weight:600;font-size:17px;">\${esc(d.location.name)} (\${Number(d.location.lat).toFixed(2)}, \${Number(d.location.lon).toFixed(2)})</div>
          <div class="grid">
            <div class="card"><div class="label">Commute</div><div style="margin-top:6px"><span class="badge \${esc(v.commute.status)}">\${esc(v.commute.status)}</span></div><div style="font-size:14px;color:var(--muted)">\${esc(v.commute.reason)}</div></div>
            <div class="card"><div class="label">Outdoor Work</div><div style="margin-top:6px"><span class="badge \${esc(v.outdoor_work.status)}">\${esc(v.outdoor_work.status)}</span></div><div style="font-size:14px;color:var(--muted)">\${esc(v.outdoor_work.reason)}</div></div>
            <div class="card"><div class="label">Air Quality</div><div style="margin-top:6px"><span class="badge \${esc(v.air_quality.status)}">\${esc(v.air_quality.status)}</span></div><div style="font-size:14px;color:var(--muted)">\${esc(v.air_quality.reason)}</div></div>
          </div>
          <div class="grid">
            <div class="card"><div class="label">Temp</div><div class="val">\${esc(c.temperature_c ?? '—')} °C</div></div>
            <div class="card"><div class="label">Wind Gusts</div><div class="val">\${esc(c.wind_gusts_kmh ?? '—')} km/h</div></div>
            <div class="card"><div class="label">US AQI</div><div class="val">\${esc(c.us_aqi ?? '—')}</div></div>
            <div class="card"><div class="label">Active NWS Alerts</div><div class="val">\${Number(d.nws_alerts.length)}</div></div>
          </div>
          <div class="card prov">
            <div class="label" style="margin-bottom:8px;">Verify Primary Sources</div>
            \${d.provenance.map(p => \`<div>• <strong>\${esc(p.source)}</strong> — <a href="\${esc(String(p.url).startsWith('https://') ? p.url : '#')}" target="_blank" rel="noopener">Raw JSON</a> (\${esc(p.fetched_at)})</div>\`).join('')}
          </div>
        \`;
      } catch (e) {
        out.innerHTML = '<div class="card">Network error: ' + esc(e.message) + '</div>';
      }
    }
    document.getElementById('f').addEventListener('submit', (e) => {
      e.preventDefault();
      run(document.getElementById('q').value);
    });
    const initialQ = new URLSearchParams(location.search).get('q') || 'San Francisco';
    run(initialQ);
  </script>
</body>
</html>`;

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== 'GET') {
      return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
    }
    if (url.pathname === '/' || url.pathname === '/index.html' || url.pathname === '/check') {
      return new Response(HTML_UI, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    if (url.pathname === '/health') {
      return jsonResponse({ ok: true, service: 'hazardcheck', version: '0.4.0' });
    }
    if (url.pathname === '/api/briefing') {
      return handleBriefing(url);
    }
    if (url.pathname === '/api/compare') {
      return handleCompare(url);
    }
    if (url.pathname === '/feed.xml') {
      return handleFeed(url);
    }
    if (url.pathname === '/openapi.json') {
      return jsonResponse(OPENAPI_JSON);
    }
    if (url.pathname === '/SKILL.md') {
      return new Response(SKILL_MD, { status: 200, headers: { 'content-type': 'text/markdown; charset=utf-8' } });
    }
    if (url.pathname === '/llms.txt') {
      return new Response(LLMS_TXT, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
    return jsonResponse({ ok: false, error: 'Not found' }, 404);
  },
};
