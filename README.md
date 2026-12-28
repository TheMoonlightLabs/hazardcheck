# HazardCheck

**Verifiable 30-second Go/No-Go civic hazard briefing** for commuters, outdoor crews, and journalists—powered by live **NWS (`api.weather.gov`)** and **Open-Meteo** APIs.

- **Live App:** https://app-hazardcheck.sorcora.com
- **Shareable Permalink:** https://app-hazardcheck.sorcora.com/check?q=Miami
- **JSON API:** `curl -sf "https://app-hazardcheck.sorcora.com/api/briefing?q=Miami"`
- **RSS 2.0 Feed:** https://app-hazardcheck.sorcora.com/feed.xml?q=Miami
- **Agent & Machine Surfaces:** `/SKILL.md`, `/openapi.json`, `/llms.txt`, `/health`

## Local Verification

```bash
node --check worker.mjs
node --test test.mjs
```
