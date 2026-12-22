Moved to sub-site under https://ei-tools.bjerkvig-jolnas.dk/materials/

# Material Farming (Egg, Inc.)

Pick an ingredient or stone you are missing and see which rocket, duration and
sensor target farms it fastest. Every tier the material drops in (T1, T2, T3, T4)
is converted with the in-game crafting recipes into the tier you choose (T3 by
default), so e.g. a Tiny gold meteorite counts as 1/99 of a Solid gold meteorite.

- **Materials:** Gold meteorite, Tau Ceti geode, Solar titanium and all ten stones
  (fragments included).
- **Your settings:** ship star levels, FTL Drive Upgrades and Zero-G Quantum Containment,
  either set by hand or loaded from your Egg, Inc. ID (epic research, star levels from your
  launch history and your current material inventory, as the Artifact Explorer does).
- **Results:** expected amount per launch and per day (per mission slot) for every rocket and
  duration at your star level, with the best target for each, the split per tier, the sample
  size behind each estimate, and – if you enter how many you need – the expected time and
  number of launches.
- **Your launch rhythm:** an average delay before a returned mission is relaunched, and an
  optional offline period (e.g. 23–07) where nothing is launched. Short missions lose the most
  from both, so the ranking reflects how you actually play rather than relaunching instantly.

## Demo

**[Open the app](https://fywqdk.github.io/egg-material-farming/)** – a static copy on GitHub Pages.
Everything works there except loading settings from a player ID, because the Egg, Inc. API
can't be called directly from a browser (CORS): set your ship stars and epic research by hand
(or press *Max everything*). Settings are saved in your browser. Looking up your own ID needs
the local server below.

## Run locally

```bash
python3 server.py        # then open http://localhost:8000
```

Only the Python standard library is used. The server serves the static files and
forwards one Egg, Inc. API call (`/ei/bot_first_contact`) to auxbrain.com, because the
browser can't call it directly (CORS). Without the server – for example on GitHub Pages
or with `?static` – everything works except loading settings from a player ID.

### Hosting it for others

`python3 server.py [port] [host]`, or the environment variables `PORT`, `HOST` and
`TRUST_PROXY`. In a Debian container on port 8000 (add `--network <name>` to put it on the
reverse proxy's Docker network, or `-p 8000:8000` to reach it from the host):

```bash
docker run -d --name egg-material-farming --restart unless-stopped -e HOST=0.0.0.0 -e TRUST_PROXY=1 debian:trixie bash -c "apt-get update && apt-get install -y --no-install-recommends python3 curl ca-certificates && mkdir -p /opt/emf && curl -fsSL https://github.com/Fywqdk/egg-material-farming/archive/refs/heads/main.tar.gz | tar -xz --strip-components=1 -C /opt/emf && exec python3 -u /opt/emf/server.py"
```

The container downloads the latest version, including the drop data, each time it starts,
so restart it now and then (`docker restart egg-material-farming`) to pick up new data.

Behind a reverse proxy (Pangolin/Newt, Traefik, nginx) that terminates HTTPS:

- Set `TRUST_PROXY` to the number of proxies that add `X-Forwarded-For` (1 for Pangolin), so
  rate limits and the access log use the visitor's IP. Leave it at 0 when the server is
  reached directly, or visitors could fake their IP.
- Calls to the Egg, Inc. API are limited to 30 per visitor and 300 in total per 10 minutes
  (one lookup is one call), so the server can't be used to flood auxbrain.com from your IP.
- Only the page's own files, the drop data and the one API call are served; requests are
  capped at 64 KB, idle connections close after 30 seconds and at most 64 requests are
  handled at once. Responses carry a Content-Security-Policy and other security headers, and
  protobufjs is loaded with a Subresource Integrity hash.
- Visitors' Egg, Inc. IDs pass through the server to auxbrain.com. They are not stored or
  logged (the log has the path, not the request body), but visitors have to trust whoever
  runs the server.

## Data

`data/materials.json` is built by `tools/build_data.py` from
[wasmegg-carpet/egg](https://github.com/wasmegg-carpet/egg):

- `wasmegg/artifact-explorer/data/loot.json` – drop counts per rocket, duration, star level
  and target (the Artifact Explorer's data, ~85 MB),
- `wasmegg/_common/eiafx/eiafx-data.json` – tiers and crafting recipes,
- `wasmegg/_common/eiafx/eiafx-config.json` – mission durations, capacities and star requirements.

It keeps only the ingredient and stone drops (under 1 MB). A GitHub Action rebuilds it
every day after Wasmegg-Carpet updates its loot data. To rebuild by hand:

```bash
python3 tools/build_data.py
```

## How it is calculated

- Capacity = ⌊(base + bump per star × stars) × (1 + 5% × Zero-G level)⌋; FTL rockets
  (Quintillion Chicken and up) take 1% less time per FTL Drive Upgrades level – the same
  formulas as `lib/missions.ts` in Wasmegg-Carpet.
- Value per drop = Σ over the material's tiers of (drops of that tier ÷ all drops) × what the
  tier is worth in the chosen tier. Only the material's own crafting chain is used; where a
  recipe also needs another stone (e.g. Radiant prophecy stone needs Radiant soul stones),
  the app says so. Tiers above the chosen one count as what they are worth in it.
- Per launch = capacity × value per drop; per day = per launch × launches per day, for one slot.
- Launches per day = 24 h ÷ (mission time + average delay). With an offline period it is
  simulated launch by launch over four weeks (after a week's warm-up), starting at wake-up:
  a mission that returns – or whose delay runs – into the offline period waits until wake-up
  plus the delay. E.g. 3 h missions offline 23–07 give 6 launches a day (7, 10, 13, 16, 19, 22).
- Sample = the number of drops of the material in the data for that rocket, star level and
  target; the ± is a rough 95% range (1.96/√n). Results under the minimum sample are hidden.
- Only FTL rockets can carry a target; for the others only untargeted data is used.

## Files

| File | What it is |
|---|---|
| `index.html`, `app.js` | the app (plain HTML and JavaScript, no build step) |
| `server.py` | local/hosting server: static files and the one API call |
| `data/materials.json` | the drop data, built by `tools/build_data.py` |
| `tools/build_data.py` | builds the drop data from wasmegg-carpet/egg |
| `.github/workflows/update-data.yml` | rebuilds the drop data daily and commits it if it changed |
| `ei.proto` | Egg, Inc. protobuf definitions (from wasmegg-carpet/egg) |

## Credits

- **[Wasmegg-Carpet](https://wasmegg-carpet.netlify.app/)** by
  [CarpetSage](https://github.com/carpetsage) ([wasmegg-carpet/egg](https://github.com/wasmegg-carpet/egg)),
  which builds on [wasmegg](https://github.com/fanaticscripter/egg) by
  [@mk2 (fanaticscripter)](https://github.com/fanaticscripter): the drop data, the recipes,
  the mission parameters and formulas, the way star levels are read from the launch history,
  and `ei.proto` all come from there. Drop rates are user contributions collected through the
  Rockets Tracker. Icons are loaded from the asset host Wasmegg-Carpet uses (`eggincassets.pages.dev`).
  Wasmegg-Carpet is released under the MIT licence; the licence text is in
  [`LICENSE-wasmegg`](LICENSE-wasmegg).

Not affiliated with Auxbrain. Egg, Inc. is a trademark of Auxbrain Inc.
