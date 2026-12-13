"""Read the hidden items this PC has been shown out of the game's hotfix cache.

WoW Forever ships about 12,600 items without a name or stats in the client; the server sends each one the
first time the game needs it and the client keeps it in Cache/ADB/enUS/DBCache.bin. This reads those rows
(layout: wowdev/WoWDBDefs, ItemSparse, 1.60.1 builds), checks the decoder against the items the client does
know, and adds what is new to data/hidden_items.json:

    python scripts/read_dbcache.py "<WoW>/_forever_/Cache/ADB/enUS/DBCache.bin" <folder with ItemSparse.csv>

Rows: id -> [name, quality, vendor sell, item level, required level, inventory type, bonding]
"""
import csv, json, os, struct, sys


T=[0x486E26EE,0xDCAA16B3,0xE1918EEF,0x202DAFDB,0x341C7DC7,0x1C365303,0x40EF2D37,0x65FD5E49,
   0xD6057177,0x904ECE93,0x1C38024F,0x98FD323B,0xE3061AE7,0xA39B0FA1,0x9797F25F,0xE4444563]
def sstrhash(s, seed=0x7FED7FED):
    shift=0xEEEEEEEE
    for ch in s.upper():
        c=ord(ch)
        seed=((T[c>>4]-T[c&0xF])&0xffffffff)^((shift+seed)&0xffffffff)
        shift=(c+seed+33*shift+3)&0xffffffff
    return seed or 1

# (name, struct code, count) in record order after the 5 strings
L=[("ExpansionID","i",1),("DmgVariance","f",1),("LimitCategory","i",1),("DurationInInventory","I",1),("QualityModifier","f",1),
("BagFamily","I",1),("StartQuestID","i",1),("LanguageID","i",1),("ItemRange","f",1),("StatPercentageOfSocket","f",10),
("StatPercentEditor","i",10),("StatModifier_bonusStat","i",10),("Stackable","i",1),("MaxCount","i",1),("MinReputation","i",1),
("RequiredAbility","I",1),("AllowableRace","i",2),("SellPrice","I",1),("BuyPrice","I",1),("VendorStackCount","I",1),
("PriceVariance","f",1),("PriceRandomValue","f",1),("Flags","i",5),("OppositeFactionItemID","i",1),
("ModifiedCraftingReagentItemID","i",1),("ContentTuningID","i",1),("PlayerLevelToItemLevelCurveID","i",1),
("ItemLevelOffsetCurveID","i",1),("ItemLevelOffsetItemLevel","i",1),("ItemSquishEraID","i",1),
("ItemNameDescriptionID","H",1),("RequiredTransmogHoliday","H",1),("RequiredHoliday","H",1),("Gem_properties","H",1),
("Socket_match_enchantment_ID","H",1),("TotemCategoryID","H",1),("InstanceBound","H",1),("ZoneBound","H",2),("ItemSet","H",1),
("LockID","H",1),("PageID","H",1),("ItemDelay","H",1),("MinFactionID","H",1),("RequiredSkillRank","H",1),("RequiredSkill","H",1),
("ItemLevel","H",1),("AllowableClass","h",1),("ArtifactID","B",1),("SpellWeight","B",1),("SpellWeightCategory","B",1),
("SocketType","B",3),("SheatheType","B",1),("Material","B",1),("PageMaterialID","B",1),("Bonding","B",1),("DamageType","B",1),
("ContainerSlots","B",1),("RequiredPVPMedal","B",1),("RequiredPVPRank","b",1),("RequiredLevel","b",1),("InventoryType","b",1),
("OverallQualityID","b",1),("AmmunitionType","B",1)]
FMT="<"+"".join(f"{n}{c}" for _,c,n in L); SIZE=struct.calcsize(FMT)

def records(path):
    b=open(path,'rb').read(); p=44
    while p+32<=len(b):
        _,region,push,uniq,th,rid,size=struct.unpack_from('<4s6I',b,p)
        yield push,th,rid,b[p+28],b[p+32:p+32+size]
        p+=32+size

def sparse(data):
    strs=[]; p=0
    for _ in range(5):
        e=data.index(b'\0',p); strs.append(data[p:e].decode('utf-8','replace')); p=e+1
    rest=data[p:]
    if len(rest)!=SIZE: return None, len(rest)
    vals=struct.unpack(FMT,rest); out={"Description":strs[0],"Name":strs[4]}; i=0
    for n,c,k in L:
        out[n]=vals[i] if k==1 else list(vals[i:i+k]); i+=k
    return out, len(rest)


if __name__ == "__main__":
    path, csv_dir = sys.argv[1], sys.argv[2]
    H = sstrhash("ItemSparse")
    rows, bad = {}, 0
    for push, th, rid, status, data in records(path):
        if th != H or status != 1:
            continue
        r, n = sparse(data)
        if r is None:
            bad += 1
        elif rid not in rows or push >= rows[rid][0]:
            rows[rid] = (push, r)
    known = {int(r["ID"]): r for r in csv.DictReader(open(os.path.join(csv_dir, "ItemSparse.csv"), encoding="utf-8-sig"))}
    check = ["SellPrice", "ItemLevel", "RequiredLevel", "InventoryType", "OverallQualityID", "Bonding", "Stackable"]
    both = [i for i in rows if i in known]
    wrong = sum(1 for i in both if rows[i][1]["Name"] != known[i]["Display_lang"] or any(int(known[i][c]) != rows[i][1][c] for c in check))
    print(f"{len(rows)} valid rows, {bad} of another size; {len(both)} also in the client table, {wrong} of them decode differently")
    # A few known rows differ on purpose (hotfixes). A wrong layout makes nearly all of them differ.
    if bad or len(both) < 100 or wrong > len(both) * 0.2:
        sys.exit("the layout no longer matches this build: nothing written")
    out = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "hidden_items.json")
    have = json.load(open(out, encoding="utf-8")) if os.path.exists(out) else {}
    before = len(have)
    for i, (_, r) in rows.items():
        if i not in known and r["Name"]:
            have[str(i)] = [r["Name"], r["OverallQualityID"], r["SellPrice"], r["ItemLevel"], r["RequiredLevel"], r["InventoryType"], r["Bonding"]]
    have = dict(sorted(have.items(), key=lambda kv: int(kv[0])))
    json.dump(have, open(out, "w", encoding="utf-8"), separators=(",", ":"), ensure_ascii=False)
    print(f"{len(have)} hidden items known ({len(have) - before} new)")
