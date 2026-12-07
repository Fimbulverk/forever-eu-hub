"""Build data/professions.json: where each WoW Forever recipe is learned, at what skill and for how much.

Usage:
  build_professions.py <AddOns folder> <csv dir>

Sources, in order of trust:
  1. The game client's own tables (wago.tools CSV exports of the current Forever build):
       SkillLineAbility  AcquireMethod 1 = known as soon as the profession is learned
       ItemSparse        RequiredSkillRank of a recipe item = the skill it needs; BuyPrice = its vendor price
       Item, ItemXItemEffect, ItemEffect, SpellEffect: which item teaches which recipe
  2. Naowh Forever: Professions Data (RecipeData.lua): which recipes exist in Forever and how each is
     obtained (trainer, vendor, drop, quest), trainer costs, vendors, ranks and trainers. Compiled by hand
     from Wowhead Forever by its author.
  3. Forever Profiteer (Data/RecipeSkill.lua): the skill a trainer asks for, from Classic, used to check
     Naowh's trainer levels. Where the two disagree the higher one is used and both are kept.

Requires: pip install lupa
"""
import collections
import csv
import json
import os
import sys

from lupa import LuaRuntime, lua_type

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "professions.json")
PROFS = {171, 164, 333, 202, 165, 197, 185, 129, 186}
LEARN_SPELL = 36

csv.field_size_limit(10 ** 9)


def lua_table(path, prefix_from, prefix_to, ret):
    lua = LuaRuntime(unpack_returned_tuples=True)
    src = open(path, encoding="utf-8").read().replace(prefix_from, prefix_to) + "\nreturn " + ret

    def conv(v):
        if lua_type(v) == "table":
            ks = list(v.keys())
            if ks and all(isinstance(k, int) for k in ks) and sorted(ks) == list(range(1, len(ks) + 1)):
                return [conv(v[i]) for i in range(1, len(ks) + 1)]
            return {str(k): conv(v[k]) for k in ks}
        return v

    return conv(lua.execute(src))


def table(csv_dir, name):
    with open(os.path.join(csv_dir, name + ".csv"), encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def side(s):
    """Naowh's faction marks: A, H, AH (both), - (neutral, both)."""
    return "AH" if s in ("AH", "-", "", None) else s


def main(addons, csv_dir):
    naowh = lua_table(os.path.join(addons, "NaowhForever_ProfessionsData", "RecipeData.lua"),
                      "local ns = _G.NaowhForever", "local ns = {}", "ns.RecipeData")
    fp = lua_table(os.path.join(addons, "ForeverProfiteer", "Data", "RecipeSkill.lua"),
                   "local _, ns = ...", "local ns = {}", "ns.RecipeSkill")
    fp_r, fp_spec = fp["r"], fp.get("spec", {})

    sparse = {int(r["ID"]): r for r in table(csv_dir, "ItemSparse")}
    items = {int(r["ID"]): r for r in table(csv_dir, "Item")}
    effects = {int(r["ID"]): int(r["SpellID"]) for r in table(csv_dir, "ItemEffect")}
    sla = {int(r["Spell"]): r for r in table(csv_dir, "SkillLineAbility") if int(r["SkillLine"]) in PROFS}
    learn = collections.defaultdict(set)
    for r in table(csv_dir, "SpellEffect"):
        if int(r["Effect"]) == LEARN_SPELL and int(r["EffectTriggerSpell"] or 0):
            learn[int(r["SpellID"])].add(int(r["EffectTriggerSpell"]))
    zones = {int(r["ID"]): r["Name_lang"] for r in table(csv_dir, "UiMap")}
    build = open(os.path.join(csv_dir, "build.txt")).read().strip() if os.path.exists(os.path.join(csv_dir, "build.txt")) else ""

    # recipe spell -> items that teach it (game tables)
    teaches = collections.defaultdict(list)
    for r in table(csv_dir, "ItemXItemEffect"):
        item = int(r["ItemID"])
        if items.get(item, {}).get("ClassID") != "9":
            continue
        sid = effects.get(int(r["ItemEffectID"]))
        if sid is None:
            continue
        for s in ({sid} if sid in sla else learn.get(sid, set())):
            if s in sla:
                teaches[s].append(item)

    out_recipes, problems, used_zones = {}, collections.Counter(), set()
    notes = []
    for pid, prof in naowh.items():
        pid = int(pid)
        if pid not in PROFS:
            continue
        trainers = prof.get("trainers", [])
        for r in prof["recipes"]:
            s = int(r["spell"])
            g = sla.get(s)
            src = r.get("source")
            rec = {"p": pid}
            start = bool(g and g["AcquireMethod"] == "1")
            ritem = r.get("recipe")
            if not ritem and teaches.get(s):
                ritem = teaches[s][0]
            if start:
                rec["src"], rec["L"] = "start", 1
            elif src in ("trainer", "teacher"):
                n_skill = r.get("skill") or 0
                f = fp_r.get(str(s))
                f_skill = f[6] if f else 0
                rec["src"] = src
                rec["L"] = max(n_skill, f_skill)
                if f_skill and n_skill and f_skill != n_skill:
                    rec["Lx"] = [n_skill, f_skill]
                    problems["trainer level differs"] += 1
                rec["tc"] = r.get("cost") or 0
                # t: indexes into the profession's trainers, or the trainers themselves (specialization teachers)
                ts = [x if isinstance(x, list) else trainers[x - 1] for x in r.get("t", [])
                      if isinstance(x, list) or 0 < x <= len(trainers)]
                if ts:
                    rec["tf"] = "".join(sorted({c for t in ts for c in side(t[2])}))
                    if any(isinstance(x, list) for x in r.get("t", [])):
                        rec["tn"] = [[t[1], side(t[2]), t[3], t[4], t[5]] for t in ts]
                        used_zones.update(t[3] for t in ts)
            elif ritem:
                sp = sparse.get(ritem)
                rec["src"] = src if src in ("vendor", "drop", "quest") else "item"
                rec["ri"] = ritem
                if sp is not None:
                    game_skill = int(sp["RequiredSkillRank"] or 0)
                    rec["L"] = game_skill or (r.get("skill") or 1)
                    if r.get("skill") and game_skill and r["skill"] != game_skill:
                        rec["Lx"] = [r["skill"], game_skill]
                        problems["item level differs from Naowh"] += 1
                    rec["rp"] = int(sp["BuyPrice"] or 0)
                else:
                    rec["L"] = r.get("skill") or 1
                    problems["recipe item hidden in client"] += 1
            else:
                rec["src"], rec["L"] = "unknown", r.get("skill") or 1
                problems["no known source"] += 1
            vend = [[v[1], side(v[2]), v[3], v[4], v[5]] for v in (r.get("vendors") or [])]
            if vend:
                rec["v"] = vend
                used_zones.update(v[2] for v in vend)
            if r.get("bosses"):
                rec["bo"] = [[b[0], b[1]] for b in r["bosses"]][:6]
            if r.get("world"):
                rec["wd"] = r["world"]
            if r.get("quests"):
                rec["qu"] = [[q.get("name"), side(q.get("side")), q.get("level")] for q in r["quests"]][:4]
            if r.get("spec") or str(s) in fp_spec:
                rec["spec"] = 1
            if g:
                rec["n"] = int(g["NumSkillUps"] or 1)
            out_recipes[s] = rec

    out_profs = {}
    for pid, prof in naowh.items():
        pid = int(pid)
        if pid not in PROFS:
            continue
        ranks = []
        for r in prof.get("ranks", []):
            k = {"skill": r["skill"], "cap": r["cap"], "name": r.get("name") or ""}
            if r.get("cost"):
                k["cost"] = r["cost"]
            if r.get("item"):
                k["item"] = r["item"]
                sp = sparse.get(r["item"])
                k["cost"] = int(sp["BuyPrice"]) if sp else 0
            if r.get("quest"):
                k["quest"] = r.get("questName") or "a quest"
            if r.get("level"):
                k["level"] = r["level"]
            ranks.append(k)
        names = {"129": "First Aid", "185": "Cooking"}
        for k, nm in zip(ranks, ["Journeyman", "Expert", "Artisan"]):
            if not k["name"]:
                k["name"] = f"{nm} {names.get(str(pid), '')}".strip()
        trainers = [[t[1], side(t[2]), t[3], t[4], t[5]] for t in prof.get("trainers", [])]
        used_zones.update(t[2] for t in trainers)
        out_profs[pid] = {"ranks": ranks, "trainers": trainers}

    out = {
        "build": build,
        "credit": "Recipe sources, trainer levels and costs, vendors and ranks from the Naowh Forever: Professions addon "
                  "(compiled from Wowhead Forever), with trainer levels checked against the Forever Profiteer addon. "
                  "Skill levels of recipe items, starting recipes, vendor prices and skill-up colours are from the "
                  "game's own data.",
        "zones": {z: zones.get(z, "") for z in sorted(used_zones)},
        "profs": out_profs,
        "recipes": out_recipes,
    }
    json.dump(out, open(OUT, "w", encoding="utf-8"), separators=(",", ":"), ensure_ascii=False)
    print(f"{len(out_recipes)} recipes in Forever; {dict(problems)}")
    print(collections.Counter(r["src"] for r in out_recipes.values()))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
