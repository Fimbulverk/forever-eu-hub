"""Build site/data/gamedata.json from WoW Forever client tables (wago.tools CSV exports).

Usage: build_gamedata.py [csv_dir]
Without csv_dir the tables for the newest Forever build are downloaded from wago.tools.
Game facts only: recipes, reagents, item names, icons and vendor sell prices.
"""
import csv, time
import io
import json
import os
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "site", "data", "gamedata.json")
STATIC = os.path.join(ROOT, "data")
TABLES = ["SkillLineAbility", "SpellReagents", "SpellEffect", "SpellName", "ItemSparse", "Item", "SpellCooldowns",
          "ItemXItemEffect", "ItemEffect", "SpellMisc", "SpellDuration"]
# Blizzard changes recipes, items and durations between builds with hotfixes. wago.tools applies the ones it has
# seen when asked to, so the tables are the game as it is today, not as the build shipped.
HOTFIXES = "&useHotfixes=true"
PROFS = {
    171: "Alchemy", 164: "Blacksmithing", 333: "Enchanting", 202: "Engineering",
    165: "Leatherworking", 197: "Tailoring", 185: "Cooking", 129: "First Aid", 186: "Mining",
}
CREATE_ITEM = 24
UA = {"User-Agent": "forever-eu-hub (github.com/Fimbulverk/forever-eu-hub)"}

csv.field_size_limit(10 ** 9)


def http(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=180) as r:
        return r.read()


def load_tables(csv_dir):
    build = None
    if csv_dir:
        p = os.path.join(csv_dir, "build.txt")
        if os.path.exists(p):
            build = open(p, encoding="utf-8-sig").read().strip()
        read = lambda t: open(os.path.join(csv_dir, t + ".csv"), encoding="utf-8-sig", newline="").read()
    else:
        builds = json.loads(http("https://wago.tools/api/builds"))["wowf"]
        build = sorted(builds, key=lambda b: b["created_at"])[-1]["version"]
        read = lambda t: http(f"https://wago.tools/db2/{t}/csv?build={build}{HOTFIXES}").decode("utf-8-sig")
    return build, {t: list(csv.DictReader(io.StringIO(read(t)))) for t in TABLES}


def newer_build():
    """The newest WoW Forever build on wago.tools when the site's game data is from an older one, else None."""
    builds = json.loads(http("https://wago.tools/api/builds"))["wowf"]
    latest = sorted(builds, key=lambda b: b["created_at"])[-1]["version"]
    have = json.load(open(OUT, encoding="utf-8")).get("build") if os.path.exists(OUT) else None
    print(f"game data is from build {have}; newest build is {latest}")
    return latest if latest != have else None


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if "--if-new" in sys.argv and not newer_build() and "--force" not in sys.argv:
        return
    build, T = load_tables(args[0] if args else None)
    names = {int(r["ID"]): r["Display_lang"] for r in T["ItemSparse"]}
    sparse = {int(r["ID"]): r for r in T["ItemSparse"]}
    icons = {int(r["ID"]): int(r["IconFileDataID"] or 0) for r in T["Item"]}
    # every item the client knows, for naming auction house items: [name, icon, quality, sell, ilvl, class, equippable, required level, slot]
    itemdb = {}
    for r in T["Item"]:
        i = int(r["ID"])
        sp = sparse.get(i)
        equip = int(r["InventoryType"] or 0) not in (0, 18, 24, 27)
        itemdb[i] = [
            sp["Display_lang"] if sp else "", int(r["IconFileDataID"] or 0),
            int(sp["OverallQualityID"]) if sp else 1, int(sp["SellPrice"]) if sp else 0,
            int(sp["ItemLevel"]) if sp else 0, int(r["ClassID"] or 0), 1 if equip else 0,
            int(sp["RequiredLevel"]) if sp else 0, int(r["InventoryType"] or 0),
        ]
    # items the client ships without a name: what this PC's game cache has been sent (scripts/read_dbcache.py)
    hidden_path = os.path.join(STATIC, "hidden_items.json")
    hidden = json.load(open(hidden_path, encoding="utf-8")) if os.path.exists(hidden_path) else {}
    for k, (name, quality, sell, ilvl, req, inv, *_) in hidden.items():
        row = itemdb.get(int(k))
        if row and not row[0]:
            row[0], row[2], row[3], row[4], row[7] = name, quality, sell, ilvl, req
            names[int(k)] = name
    spell_names = {int(r["ID"]): r["Name_lang"] for r in T["SpellName"]}
    reagents = {}
    for r in T["SpellReagents"]:
        rs = [(int(r[f"Reagent_{i}"]), int(r[f"ReagentCount_{i}"])) for i in range(8)]
        rs = [(a, b) for a, b in rs if a > 0 and b > 0]
        if rs:
            reagents[int(r["SpellID"])] = rs
    creates = {}
    for r in T["SpellEffect"]:
        if int(r["Effect"]) == CREATE_ITEM and int(r["EffectItemType"] or 0) > 0:
            sid = int(r["SpellID"])
            if sid not in creates or int(r["EffectIndex"]) < creates[sid][2]:
                creates[sid] = (int(r["EffectItemType"]), max(1, round(float(r["EffectBasePointsF"] or 1))), int(r["EffectIndex"]))
    cooldown = {}
    for r in T["SpellCooldowns"]:
        cd = max(int(r.get("RecoveryTime") or 0), int(r.get("CategoryRecoveryTime") or 0))
        if cd >= 3600_000:
            cooldown[int(r["SpellID"])] = cd // 1000

    recipes, seen, used = [], set(), set()
    for r in T["SkillLineAbility"]:
        prof = int(r["SkillLine"])
        sid = int(r["Spell"])
        if prof not in PROFS or sid in seen or sid not in reagents:
            continue
        seen.add(sid)
        out, qty = (creates[sid][0], creates[sid][1]) if sid in creates else (0, 1)
        if not out and prof != 333:
            continue
        name = spell_names.get(sid) or names.get(out) or f"Spell {sid}"
        rec = {
            "s": sid, "n": name, "p": prof,
            "y": int(r["TrivialSkillLineRankLow"] or 0), "g": int(r["TrivialSkillLineRankHigh"] or 0),
            "o": out, "q": qty, "r": [list(x) for x in reagents[sid]],
        }
        if sid in cooldown:
            rec["cd"] = cooldown[sid]
        recipes.append(rec)
        used.update(i for i, _ in reagents[sid])
        if out:
            used.add(out)
            if out not in names:
                names[out] = name

    def load(name, default):
        p = os.path.join(STATIC, name)
        return json.load(open(p, encoding="utf-8")) if os.path.exists(p) else default

    vendor = {int(k): v for k, v in load("vendor.json", {}).items()}
    crates = load("crates.json", {"crates": [], "rewards": {}})
    writs = load("writs.json", [])
    consumables = load("consumables.json", {"catalog": [], "specs": []})
    for c in crates["crates"]:
        used.add(c["id"])
        used.update(i for _, i in c["f"])
    for w in writs:
        used.update([w["id"], w["item"]])
    used.update(load("disenchant.json", {}).get("mats", []))
    learn = load("professions.json", {"recipes": {}, "profs": {}, "zones": {}})
    for rec in learn["recipes"].values():
        if rec.get("ri"):
            used.add(rec["ri"])
    # recipes the trade camps sell for Merchant's Favor: the game's gold price on them is not what they cost
    favor = load("favor.json", {"rows": [], "other": []})
    fav_by_item = {r[0]: r for r in favor["rows"]}
    for rec in learn["recipes"].values():
        fr = fav_by_item.get(rec.get("ri"))
        if fr:
            rec["fv"], rec["fr"], rec["ft"] = fr[4], fr[5], fr[6]
            rec.pop("rp", None)
    for r in favor["rows"] + favor["other"]:
        used.add(r[0])
        if not names.get(r[0]):
            names[r[0]] = r[1]
    for pr in learn["profs"].values():
        used.update(k["item"] for k in pr["ranks"] if k.get("item"))
    # How long each elixir and flask lasts, from the game itself: the item's use spell, or the aura that spell
    # triggers. The cheatsheet's own figure stays for anything the tables don't answer (weapon oils, stones).
    use_spells = {}
    effect_spell = {int(r["ID"]): int(r["SpellID"] or 0) for r in T["ItemEffect"]}
    for r in T["ItemXItemEffect"]:
        use_spells.setdefault(int(r["ItemID"]), []).append(effect_spell.get(int(r["ItemEffectID"]), 0))
    duration_ms = {int(r["ID"]): int(r["Duration"] or 0) for r in T["SpellDuration"]}
    spell_duration = {int(r["SpellID"]): duration_ms.get(int(r["DurationIndex"] or 0), 0) for r in T["SpellMisc"] if int(r.get("DifficultyID") or 0) == 0}
    triggers = {}
    for r in T["SpellEffect"]:
        if int(r["EffectTriggerSpell"] or 0):
            triggers.setdefault(int(r["SpellID"]), []).append(int(r["EffectTriggerSpell"]))
    for row in consumables["catalog"]:
        if row[2] not in ("elixir", "flask"):
            continue
        spells = [s for u in use_spells.get(row[0], []) for s in [u] + triggers.get(u, [])]
        minutes = max((spell_duration.get(s, 0) for s in spells), default=0) // 60000
        if minutes and minutes != row[4]:
            print(f"  {row[1]}: lasts {minutes} min in the game (the cheatsheet said {row[4]})")
            row[4] = minutes
    for cid, cname, *_ in consumables["catalog"]:
        used.add(cid)
        if not names.get(cid):
            names[cid] = cname   # the client hides this item: use the cheatsheet's name
    used.update(vendor)

    items = {}
    for i in sorted(used):
        sp = sparse.get(i)
        row = itemdb.get(i) or ["", 0, 1, 0, 0, 0, 0, 0, 0]
        items[i] = [names.get(i) or f"Item {i}", icons.get(i, 0), *row[2:]]
    recipes.sort(key=lambda x: (x["p"], x["y"], x["n"]))
    out = {
        "build": build, "profs": PROFS, "items": items, "recipes": recipes, "vendor": vendor,
        "crates": crates, "writs": writs, "consumables": consumables, "disenchant": load("disenchant.json", {}),
        "learn": learn, "favor": favor,
    }
    if len(recipes) < 2000 or len(items) < 4000 or sum(1 for v in itemdb.values() if v[0]) < 15000:
        sys.exit(f"build {build} gave {len(recipes)} recipes and {len(items)} items: that looks broken, keeping the old data")
    # "updated" is the day the game data last changed, so a rebuild that finds nothing new writes the same file
    old = json.load(open(OUT, encoding="utf-8")) if os.path.exists(OUT) else {}
    was = old.pop("updated", None)
    same = json.dumps(old, sort_keys=True) == json.dumps(json.loads(json.dumps(out)), sort_keys=True)
    out["updated"] = was if same and was else time.strftime("%Y-%m-%d", time.gmtime())
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    json.dump(itemdb, open(os.path.join(STATIC, "itemdb.json"), "w", encoding="utf-8"), separators=(",", ":"), ensure_ascii=False)
    json.dump(out, open(OUT, "w", encoding="utf-8"), separators=(",", ":"), ensure_ascii=False)
    print("game data " + ("unchanged since " if same else "changed, dated ") + out["updated"])
    print(f"build {build}: {len(recipes)} recipes, {len(items)} items, {os.path.getsize(OUT)//1024} KB")
    by = {}
    for r in recipes:
        by[PROFS[r['p']]] = by.get(PROFS[r['p']], 0) + 1
    print(by)


if __name__ == "__main__":
    main()
