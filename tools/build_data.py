#!/usr/bin/env python3
"""Build data/materials.json from Wasmegg-Carpet's data.

Reads three files from wasmegg-carpet/egg (fetched from GitHub by default, or
local paths given with --loot / --artifacts / --eiafx):

  wasmegg/artifact-explorer/data/loot.json   drop counts per mission, ship level and target
  wasmegg/_common/eiafx/eiafx-data.json      artifact families, tiers and recipes
  wasmegg/_common/eiafx/eiafx-config.json    mission durations, capacities and ship levels

and keeps only what this app needs: the drops of ingredients and stones (all
tiers), the total number of drops per mission/level/target, and the mission
parameters. loot.json is ~85 MB; the result is a few hundred KB.

Uses only the standard library:  python3 tools/build_data.py [--loot PATH] ...
"""
import argparse
import json
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

RAW = "https://raw.githubusercontent.com/wasmegg-carpet/egg/main/"
SOURCES = {
    "loot": RAW + "wasmegg/artifact-explorer/data/loot.json",
    "artifacts": RAW + "wasmegg/_common/eiafx/eiafx-data.json",
    "eiafx": RAW + "wasmegg/_common/eiafx/eiafx-config.json",
}
OUT = Path(__file__).resolve().parent.parent / "data" / "materials.json"

SHIPS = [  # enum value order (ei.MissionInfo.Spaceship)
    ("CHICKEN_ONE", "Chicken One", "afx_ship_chicken_1.png"),
    ("CHICKEN_NINE", "Chicken Nine", "afx_ship_chicken_9.png"),
    ("CHICKEN_HEAVY", "Chicken Heavy", "afx_ship_chicken_heavy.png"),
    ("BCR", "BCR", "afx_ship_bcr.png"),
    ("MILLENIUM_CHICKEN", "Quintillion Chicken", "afx_ship_millenium_chicken.png"),
    ("CORELLIHEN_CORVETTE", "Cornish-Hen Corvette", "afx_ship_corellihen_corvette.png"),
    ("GALEGGTICA", "Galeggtica", "afx_ship_galeggtica.png"),
    ("CHICKFIANT", "Defihent", "afx_ship_defihent.png"),
    ("VOYEGGER", "Voyegger", "afx_ship_voyegger.png"),
    ("HENERPRISE", "Henerprise", "afx_ship_henerprise.png"),
    ("ATREGGIES", "Atreggies Henliner", "afx_ship_atreggies.png"),
]
DURATIONS = {"SHORT": (0, "Short"), "LONG": (1, "Standard"), "EPIC": (2, "Extended")}
MATERIAL_TYPES = {"Ingredient", "Stone"}
UNTARGETED = 10000


def load(source: str) -> object:
    if source.startswith("https://"):
        print(f"Downloading {source}", file=sys.stderr)
        with urllib.request.urlopen(source, timeout=300) as r:
            return json.load(r)
    with open(source, encoding="utf-8") as f:
        return json.load(f)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    for key, url in SOURCES.items():
        ap.add_argument(f"--{key}", default=url, help=f"path or URL (default {url})")
    ap.add_argument("--out", default=str(OUT))
    args = ap.parse_args()

    loot = load(args.loot)
    afx = load(args.artifacts)
    eiafx = load(args.eiafx)

    # --- materials: ingredient and stone families with their tiers and recipes ---
    families = []
    item_ids = []  # index -> item id, used in the compact drop lists
    item_index = {}
    target_names = {UNTARGETED: "Untargeted"}
    for fam in afx["artifact_families"]:
        for t in fam["tiers"]:
            # a target is named by its family, except stone fragments, which are their own target
            if t["afx_id"] not in target_names:
                target_names[t["afx_id"]] = t["name"] if t["tier_number"] == 1 and fam["type"] == "Stone" else fam["name"]
        if fam["type"] not in MATERIAL_TYPES:
            continue
        tiers = []
        for t in fam["tiers"]:
            item_index[t["id"]] = len(item_ids)
            item_ids.append(t["id"])
            tiers.append({
                "id": t["id"],
                "tier": t["tier_number"],
                "name": t["name"],
                "afxId": t["afx_id"],
                "afxLevel": t["afx_level"],
                "icon": t["icon_filename"],
                "recipe": [{"id": i["id"], "count": i["count"]} for i in (t.get("recipe") or {}).get("ingredients", [])],
            })
        families.append({"id": fam["id"], "name": fam["name"], "type": fam["type"], "afxId": fam["afx_id"], "tiers": tiers})

    # --- ships and mission types ---
    params = {mp["ship"]: mp for mp in eiafx["missionParameters"]}
    ships = []
    for value, (key, name, icon) in enumerate(SHIPS):
        mp = params[key]
        durations = []
        for d in mp["durations"]:
            if d["durationType"] not in DURATIONS:
                continue  # tutorial
            dv, dname = DURATIONS[d["durationType"]]
            durations.append({
                "type": dv, "name": dname, "seconds": d["seconds"], "capacity": d["capacity"],
                "levelCapacityBump": d["levelCapacityBump"],
            })
        durations.sort(key=lambda d: d["type"])
        ships.append({
            "value": value, "key": key, "name": name, "icon": icon, "ftl": value >= 4,
            "levelReqs": mp["levelMissionRequirements"], "durations": durations,
        })

    # --- drops: per mission, level and target: total drops and material drops ---
    missions = []
    used_targets = set()
    for m in loot["missions"]:
        if m["afxDurationType"] not in (0, 1, 2):
            continue
        levels = []
        for lvl in m["levels"]:
            targets = {}
            for t in lvl["targets"]:
                if not t["totalDrops"]:
                    continue
                drops = {}
                for it in t["items"]:
                    idx = item_index.get(it["itemId"])
                    n = sum(it["counts"])
                    if idx is not None and n:
                        drops[str(idx)] = n
                targets[str(t["targetAfxId"])] = [t["totalDrops"], drops]
                used_targets.add(t["targetAfxId"])
            levels.append({"level": lvl["level"], "targets": targets})
        missions.append({"ship": m["afxShip"], "duration": m["afxDurationType"], "levels": levels})
    missions.sort(key=lambda m: (m["ship"], m["duration"]))

    out = {
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "wasmegg-carpet/egg (artifact-explorer loot data, artifacts/data.json, eiafx-config.json)",
        "untargeted": UNTARGETED,
        "families": families,
        "items": item_ids,
        "targets": {str(k): v for k, v in sorted(target_names.items()) if k in used_targets},
        "ships": ships,
        "missions": missions,
    }
    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"))
    print(f"Wrote {args.out} ({Path(args.out).stat().st_size // 1024} KB)", file=sys.stderr)


if __name__ == "__main__":
    main()
