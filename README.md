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
  number of launches. "Relaunch every … h" stops short missions from looking better than they
  are when you can't relaunch the moment they return.

## Run locally

```bash
python3 server.py        # then open http://localhost:8000
```

Only the Python standard library is used. The server serves the static files and
forwards one Egg, Inc. API call (`/ei/bot_first_contact`) to auxbrain.com, because the
browser can't call it directly (CORS). Without the server – for example on GitHub Pages
or with `?static` – everything works except loading settings from a player ID.

Hosting it for others works like in
[egg-missing-contracts](https://github.com/Fywqdk/egg-missing-contracts): `python3 server.py [port] [host]`
or the environment variables `PORT`, `HOST` and `TRUST_PROXY`. API calls are limited to 30 per
visitor and 300 in total per 10 minutes; Egg, Inc. IDs pass through the server but are not
stored or logged.

## Data

`data/materials.json` is built by `tools/build_data.py` from
[wasmegg-carpet/egg](https://github.com/wasmegg-carpet/egg):

- `wasmegg/artifact-explorer/data/loot.json` – drop counts per rocket, duration, star level
  and target (the Artifact Explorer's data, ~85 MB),
- `lib/artifacts/data.json` – tiers and crafting recipes,
- `lib/eiafx-config.json` – mission durations, capacities and star requirements.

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
- Per launch = capacity × value per drop; per day = per launch × 24 h ÷ max(mission time,
  relaunch interval), for one slot.
- Sample = the number of drops of the material in the data for that rocket, star level and
  target; the ± is a rough 95% range (1.96/√n). Results under the minimum sample are hidden.
- Only FTL rockets can carry a target; for the others only untargeted data is used.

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
