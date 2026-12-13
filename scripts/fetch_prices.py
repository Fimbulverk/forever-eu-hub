"""Fetch every WoW Forever EU auction house from Blizzard's Game Data API, keep price
history and sales estimates, and write the data files the site reads.

Site output (site/data/):
  prices/houses.json     index: scan time and size of each house
  prices/<house>.json    {"t": epoch, "p": {itemId: [min, market, qty, median, avg7, soldPerDay, auctions]},
                          "d": {itemId: [units, cost]}}            (copper per unit)
  hist/<house>.json      {"days": [...], "m": {itemId: [...]}, "s": {itemId: [...]}}  last 30 days
  items.json             {itemId: [name, iconFileId, quality, vendorSell, itemLevel, classId, equippable]}

  market      average unit price of the cheapest 15% of the quantity on sale
  median      quantity-weighted median unit price
  avg7        average daily market price over the last 7 full days (0 = no history yet)
  soldPerDay  units that left the house per day (-1 = not enough scans yet). A listing that
              disappears with more than two hours left counts as sold, so cancelled listings
              are included: read it as an upper estimate.
  d           units listed at or below 70% of the usual price (avg7, or today's market price
              while there is no history), and what buying them all costs

State (STATE_DIR, kept between runs in the Actions cache, backed up daily to the data branch):
  snap/<house>.json.gz   the previous scan's listings, to see what sold
  hist/<house>.json.gz   daily history, 60 days
  names2.json            names of items the game client hides, from the item API (Forever, then Classic Era)
  alerts.json            which watchlist alerts are currently active
  effects.json           Blizzard's tooltip text for the raid planner's consumables
"""
import base64
import concurrent.futures
import datetime
import email.utils
import gzip
import json
import os
import sys
import time
import urllib.error
import urllib.request

REGION = "eu"
HOST = f"https://{REGION}.api.blizzard.com"
NS = f"dynamic-forever-{REGION}"
NS_STATIC = f"static-forever-{REGION}"
NS_CLASSIC = f"static-classic1x-{REGION}"   # Classic Era: names the Forever namespace hides
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = os.path.join(ROOT, "site", "data")
STATE = os.environ.get("STATE_DIR") or os.path.join(ROOT, "state")
HOUSES = json.load(open(os.path.join(ROOT, "data", "houses.json"), encoding="utf-8"))
MARKET_SHARE = 0.15
DEAL_AT = 0.70
UNLISTED_DAYS = 14        # an item not listed now keeps its usual price for this many days
KEEP_DAYS = 60
SHOW_DAYS = 30
MAX_GAP = 3 * 3600
TL = {"SHORT": 0, "MEDIUM": 1, "LONG": 2, "VERY_LONG": 3}
QUALITY = {"POOR": 0, "COMMON": 1, "UNCOMMON": 2, "RARE": 3, "EPIC": 4, "LEGENDARY": 5}


# ---------- small helpers ----------
def read_json(path, default=None):
    try:
        opener = gzip.open if path.endswith(".gz") else open
        with opener(path, "rt", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError, EOFError):
        return default


def write_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    opener = gzip.open if path.endswith(".gz") else open
    with opener(tmp, "wt", encoding="utf-8") as f:
        json.dump(data, f, separators=(",", ":"), ensure_ascii=False)
    os.replace(tmp, path)


def day_of(ts):
    return datetime.datetime.fromtimestamp(ts, datetime.timezone.utc).strftime("%Y-%m-%d")


def token():
    cid = os.environ["BLIZZARD_CLIENT_ID"].strip()
    sec = os.environ["BLIZZARD_CLIENT_SECRET"].strip()
    req = urllib.request.Request(
        "https://oauth.battle.net/token",
        data=b"grant_type=client_credentials",
        headers={"Authorization": "Basic " + base64.b64encode(f"{cid}:{sec}".encode()).decode()},
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)["access_token"]


def get(tok, path, ns=NS, tries=3, extra=""):
    url = f"{HOST}{path}?namespace={ns}{extra}"
    last = None
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers={"Authorization": f"Bearer {tok}"})
            with urllib.request.urlopen(req, timeout=180) as r:
                lm = r.headers.get("Last-Modified")
                ts = int(email.utils.parsedate_to_datetime(lm).timestamp()) if lm else None
                return json.load(r), ts
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None, None
            last = e
        except (urllib.error.URLError, TimeoutError, ValueError) as e:
            last = e
        time.sleep(3 * (attempt + 1))
    raise RuntimeError(f"{path}: {last}")


# ---------- one house ----------
def read_house(tok, hid):
    """-> listings {item: [(unit_price, qty)]}, snapshot {key: [item, qty, time_left]}, scan time"""
    a, ts_a = get(tok, f"/data/wow/ruleset/{HOUSES['ruleset']}/auctions/{hid}")
    c, ts_c = get(tok, f"/data/wow/ruleset/{HOUSES['ruleset']}/auctions/{hid}/commodities")
    listings, snap = {}, {}
    for row in (a or {}).get("auctions") or []:
        item, qty = row["item"]["id"], row.get("quantity") or 1
        snap[f"a{row['id']}"] = [item, qty, TL.get(row.get("time_left"), 0)]
        buyout = row.get("buyout") or 0
        if buyout > 0:
            listings.setdefault(item, []).append((buyout // qty, qty))
    for row in (c or {}).get("auctions") or []:
        item, qty = row["item"]["id"], row.get("quantity") or 1
        snap[f"c{row['id']}"] = [item, qty, TL.get(row.get("time_left"), 0)]
        price = row.get("unit_price") or 0
        if price > 0:
            listings.setdefault(item, []).append((price, qty))
    ts = max([t for t in (ts_a, ts_c) if t] or [int(time.time())])
    return listings, snap, ts


def sold_since(prev, snap):
    """Units per item that left the house between two scans with over two hours left."""
    sold = {}
    for key, (item, qty, tl) in prev.items():
        if tl < TL["LONG"]:
            continue
        now = snap.get(key)
        gone = qty if now is None else max(0, qty - now[1])
        if gone:
            sold[item] = sold.get(item, 0) + gone
    return sold


def update_history(hist, ts, listings, sold, covered):
    """Add this scan to the house's history. Returns True when a day was closed."""
    closed = False
    today = hist.setdefault("today", {"date": day_of(ts), "acc": {}, "sold": {}, "cov": 0})
    if today["date"] != day_of(ts):
        n = len(hist["days"])
        hist["days"].append(today["date"])
        hist["cov"].append(round(today["cov"] / 3600, 2))
        for table, values in (("m", {k: round(v[0] / v[1]) for k, v in today["acc"].items() if v[1]}), ("s", today["sold"])):
            series = hist[table]
            for k, v in values.items():
                series.setdefault(k, [0] * n).append(v)
            for k, arr in series.items():
                if len(arr) <= n:
                    arr.append(0)
        if len(hist["days"]) > KEEP_DAYS:
            cut = len(hist["days"]) - KEEP_DAYS
            hist["days"], hist["cov"] = hist["days"][cut:], hist["cov"][cut:]
            for table in ("m", "s"):
                hist[table] = {k: a[cut:] for k, a in hist[table].items() if any(a[cut:])}
        today = hist["today"] = {"date": day_of(ts), "acc": {}, "sold": {}, "cov": 0}
        closed = True
    for item, rows in listings.items():
        acc = today["acc"].setdefault(str(item), [0, 0])
        acc[0] += market_price(rows)
        acc[1] += 1
    for item, n in sold.items():
        today["sold"][str(item)] = today["sold"].get(str(item), 0) + n
    today["cov"] += covered
    hist["lastTs"] = ts
    return closed


def market_price(rows):
    total = sum(q for _, q in rows)
    want = max(1, int(total * MARKET_SHARE))
    got = cost = 0
    for price, q in rows:
        take = min(q, want - got)
        cost += take * price
        got += take
        if got >= want:
            break
    return round(cost / got)


def summarise(listings, hist):
    days = len(hist["days"])
    recent = slice(max(0, days - 7), days)
    cov_days = (sum(hist["cov"][recent]) + hist["today"]["cov"] / 3600) / 24
    prices, deals = {}, {}
    for item, rows in listings.items():
        key = str(item)
        total = sum(q for _, q in rows)
        half, run, median = total / 2, 0, rows[-1][0]
        for price, q in rows:
            run += q
            if run >= half:
                median = price
                break
        past = [v for v in hist["m"].get(key, [])[recent] if v]
        avg7 = round(sum(past) / len(past)) if past else 0
        if cov_days * 24 >= 3:
            sold = sum(hist["s"].get(key, [])[recent]) + hist["today"]["sold"].get(key, 0)
            per_day = round(sold / cov_days, 1)
        else:
            per_day = -1
        market = market_price(rows)
        prices[item] = [rows[0][0], market, total, median, avg7, per_day, len(rows)]
        if len(rows) >= 5:
            limit = (avg7 or market) * DEAL_AT
            units = cost = 0
            for price, q in rows:
                if price > limit:
                    break
                units += q
                cost += price * q
            if units and units <= total * 0.4:
                deals[item] = [units, cost]
    # sold out right now: what it usually went for the last times it was listed, and how many days ago that was
    usual = {}
    acc = hist["today"].get("acc", {})
    for key, arr in hist["m"].items():
        if int(key) in listings:
            continue
        if acc.get(key) and acc[key][1]:
            usual[key] = [round(acc[key][0] / acc[key][1]), 0]
            continue
        back = [(days - n, v) for n, v in enumerate(arr) if v and days - n <= UNLISTED_DAYS]
        if back:
            last = sorted(back)[:7]
            usual[key] = [round(sum(v for _, v in last) / len(last)), last[0][0]]
    for key, a in acc.items():
        if int(key) not in listings and key not in usual and a[1]:
            usual[key] = [round(a[0] / a[1]), 0]
    return prices, deals, usual


def export_history(hist):
    days = hist["days"][-SHOW_DAYS:] + [hist["today"]["date"]]
    cut = max(0, len(hist["days"]) - SHOW_DAYS)
    today = hist["today"]
    out = {"days": days, "m": {}, "s": {}}
    for key in set(hist["m"]) | set(today["acc"]):
        acc = today["acc"].get(key)
        arr = hist["m"].get(key, [0] * len(hist["days"]))[cut:] + [round(acc[0] / acc[1]) if acc and acc[1] else 0]
        if any(arr):
            out["m"][key] = arr
    for key in set(hist["s"]) | set(today["sold"]):
        arr = hist["s"].get(key, [0] * len(hist["days"]))[cut:] + [today["sold"].get(key, 0)]
        if any(arr):
            out["s"][key] = arr
    return out


# ---------- item names ----------
def item_table(tok, seen):
    """Names, icons and levels for every item seen on an auction house."""
    db = read_json(os.path.join(ROOT, "data", "itemdb.json"), {})
    names_path = os.path.join(STATE, "names2.json")
    cache = read_json(names_path, {})
    need = [i for i in seen if not (db.get(str(i)) or [""])[0] and str(i) not in cache][:6000]

    def lookup(i):
        d = None
        try:
            for ns in (NS_STATIC, NS_CLASSIC):
                d, _ = get(tok, f"/data/wow/item/{i}", ns, tries=2, extra="&locale=en_GB")
                if d:
                    break
        except RuntimeError:
            return i, None
        if not d:
            return i, ["", 1, 0, 0, 0, 0]
        equip = (d.get("inventory_type") or {}).get("type") not in (None, "NON_EQUIP", "BAG", "QUIVER", "AMMO")
        return i, [
            d.get("name") or "", QUALITY.get((d.get("quality") or {}).get("type"), 1), d.get("sell_price") or 0,
            d.get("level") or 0, (d.get("item_class") or {}).get("id") or 0, 1 if equip else 0,
        ]

    if need:
        with concurrent.futures.ThreadPoolExecutor(8) as pool:
            for i, row in pool.map(lookup, need):
                if row:
                    cache[str(i)] = row
        write_json(names_path, cache)
        open(os.path.join(STATE, "changed"), "w").close()
        if len(need) > 100:
            open(os.path.join(STATE, "backup_needed"), "w").close()
        print(f"item names: looked up {len(need)}, {sum(1 for i in need if (cache.get(str(i)) or [''])[0])} found")
    out = {}
    for i in seen:
        row = db.get(str(i)) or ["", 0, 1, 0, 0, 0, 0]
        if not row[0] and str(i) in cache:
            n = cache[str(i)]
            row = [n[0], row[1], n[1], n[2], n[3], n[4], n[5]]
        out[i] = [row[0] or f"Item {i}"] + row[1:]
    return out


# ---------- consumable effects ----------
def item_effects(tok):
    """Blizzard's own tooltip text for every consumable on the raid planner."""
    catalog = (read_json(os.path.join(ROOT, "data", "consumables.json"), {}) or {}).get("catalog", [])
    path = os.path.join(STATE, "effects.json")
    cache = read_json(path, {})
    today = time.strftime("%Y-%m-%d", time.gmtime())
    old = cache if cache.get("_day") == today else {}   # hotfixes change these texts: look them all up again each day
    need = [c[0] for c in catalog if str(c[0]) not in old]
    for i in need:
        try:
            d, _ = get(tok, f"/data/wow/item/{i}", NS_STATIC, tries=2, extra="&locale=en_GB")
        except RuntimeError:
            continue
        spells = ((d or {}).get("preview_item") or {}).get("spells") or []
        text = " ".join(sp.get("description") or "" for sp in spells).strip() or (d or {}).get("description") or ""
        if text or not cache.get(str(i)):   # an empty answer never wipes a text we already have
            cache[str(i)] = text
    cache["_day"] = today
    if need:
        write_json(path, cache)
        open(os.path.join(STATE, "changed"), "w").close()
        found = [i for i in need if cache.get(str(i))]
        print(f"effects: looked up {len(need)}, {len(found)} with text")
        for i in found[:4]:
            print(f"  {i}: {cache[str(i)][:160]}")
    write_json(os.path.join(SITE, "effects.json"), {k: v for k, v in cache.items() if v and k != "_day"})


# ---------- watchlist alerts ----------
def money(c):
    g, s, k = c // 10000, c % 10000 // 100, c % 100
    return (f"{g}g " if g else "") + (f"{s}s " if g or s else "") + ("" if g else f"{k}c")


def send_alerts(all_prices, items):
    watch = read_json(os.path.join(ROOT, "data", "watchlist.json"), [])
    path = os.path.join(STATE, "alerts.json")
    active = read_json(path, {})
    lines, status = [], []
    realm_names = {r["key"]: r["name"] for r in HOUSES["realms"]}
    for w in watch:
        house = next((h for h in HOUSES["houses"] if h["realm"] == w.get("realm") and h["faction"] == w.get("faction")), None)
        if not house or house["id"] not in all_prices:
            continue
        key = f"{house['id']}:{w['item']}"
        p = all_prices[house["id"]].get(w["item"])
        hit = bool(p and p[0] <= w["below"])
        status.append({**w, "min": p[0] if p else None, "hit": hit})
        if hit and not active.get(key):
            name = (items.get(w["item"]) or [f"Item {w['item']}"])[0]
            lines.append(f"**{name}** is at {money(p[0]).strip()} on {realm_names.get(w['realm'], w['realm'])} {w['faction']} (your limit: {money(w['below']).strip()}, {p[2]} for sale)")
            active[key] = True
        elif not p or p[0] > w["below"] * 1.05:
            active.pop(key, None)
    write_json(os.path.join(SITE, "watch.json"), status)
    url = (os.environ.get("DISCORD_WEBHOOK_URL") or "").strip()
    if lines and url:
        body = json.dumps({"content": "\n".join(lines)[:1900], "username": "Forever EU Hub"}).encode()
        req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json", "User-Agent": "forever-eu-hub"})
        try:
            urllib.request.urlopen(req, timeout=30).close()
            print(f"alerts: sent {len(lines)}")
        except (urllib.error.URLError, TimeoutError) as e:
            print(f"alerts: Discord refused the message ({e}); will retry next run")
            return
    elif lines:
        print(f"alerts: {len(lines)} triggered, no DISCORD_WEBHOOK_URL secret set")
        return
    write_json(path, active)


# ---------- main ----------
def main():
    tok = token()
    index, all_prices, seen, failed, closed_any = [], {}, set(), 0, False
    for h in HOUSES["houses"]:
        hid = h["id"]
        try:
            listings, snap, ts = read_house(tok, hid)
        except RuntimeError as e:
            print(f"house {hid}: FAILED {e}")
            failed += 1
            continue
        for rows in listings.values():
            rows.sort()
        hist_path = os.path.join(STATE, "hist", f"{hid}.json.gz")
        snap_path = os.path.join(STATE, "snap", f"{hid}.json.gz")
        hist = read_json(hist_path) or {"days": [], "cov": [], "m": {}, "s": {}}
        note = "same scan as last run"
        if hist.get("lastTs") != ts:
            prev = read_json(snap_path)
            sold, covered = {}, 0
            if prev and 0 < ts - prev["ts"] <= MAX_GAP:
                sold, covered = sold_since(prev["l"], snap), ts - prev["ts"]
            closed_any |= update_history(hist, ts, listings, sold, covered)
            write_json(hist_path, hist)
            write_json(snap_path, {"ts": ts, "l": snap})
            open(os.path.join(STATE, "changed"), "w").close()
            note = f"{sum(sold.values())} units left since the last scan" if covered else "no earlier scan to compare"
        prices, deals, usual = summarise(listings, hist)
        write_json(os.path.join(SITE, "prices", f"{hid}.json"), {"t": ts, "p": prices, "d": deals, "u": usual})
        write_json(os.path.join(SITE, "hist", f"{hid}.json"), export_history(hist))
        all_prices[hid] = prices
        seen.update(listings)
        seen.update(int(k) for k in usual)
        index.append({**h, "t": ts, "items": len(prices), "listings": len(snap), "days": len(hist["days"])})
        print(f"house {hid} {h['realm']} {h['faction']}: {len(snap)} listings, {len(prices)} items, {len(deals)} deals, "
              f"scanned {time.strftime('%Y-%m-%d %H:%M', time.gmtime(ts))} UTC, {note}")
    if not index:
        sys.exit("no house could be fetched")
    write_json(os.path.join(SITE, "prices", "houses.json"), {"fetched": int(time.time()), "realms": HOUSES["realms"], "cut": HOUSES.get("cut", {}), "houses": index})
    items = item_table(tok, seen)
    write_json(os.path.join(SITE, "items.json"), items)
    item_effects(tok)
    send_alerts(all_prices, items)
    if closed_any:
        open(os.path.join(STATE, "backup_needed"), "w").close()
    if failed:
        print(f"{failed} house(s) failed; the site keeps showing the others")


if __name__ == "__main__":
    main()
