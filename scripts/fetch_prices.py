"""Fetch every WoW Forever EU auction house from Blizzard's Game Data API and write
compact price files for the site.

Output (site/data/prices/):
  houses.json          index: scan time and size of each house
  <houseId>.json       {"t": epoch, "p": {itemId: [min, market, quantity]}}  (copper per unit)

"market" is the average unit price of the cheapest 15% of the quantity on sale: what it
costs to buy a sensible amount, not just the single cheapest listing.
"""
import base64
import email.utils
import json
import os
import sys
import time
import urllib.error
import urllib.request

REGION = "eu"
HOST = f"https://{REGION}.api.blizzard.com"
NS = f"dynamic-forever-{REGION}"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "site", "data", "prices")
HOUSES = json.load(open(os.path.join(ROOT, "data", "houses.json"), encoding="utf-8"))
MARKET_SHARE = 0.15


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


def get(tok, path):
    url = f"{HOST}{path}?namespace={NS}"
    last = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"Authorization": f"Bearer {tok}"})
            with urllib.request.urlopen(req, timeout=180) as r:
                lm = r.headers.get("Last-Modified")
                ts = int(email.utils.parsedate_to_datetime(lm).timestamp()) if lm else None
                return json.load(r), ts
        except (urllib.error.URLError, TimeoutError, ValueError) as e:
            last = e
            time.sleep(5 * (attempt + 1))
    raise RuntimeError(f"{path}: {last}")


def summarise(listings):
    """listings: {itemId: [(unit_price, qty), ...]} -> {itemId: [min, market, qty]}"""
    out = {}
    for item, rows in listings.items():
        rows.sort()
        total = sum(q for _, q in rows)
        want = max(1, int(total * MARKET_SHARE))
        got = cost = 0
        for price, q in rows:
            take = min(q, want - got)
            cost += take * price
            got += take
            if got >= want:
                break
        out[item] = [rows[0][0], round(cost / got), total]
    return out


def main():
    tok = token()
    os.makedirs(OUT, exist_ok=True)
    index, failed = [], 0
    for h in HOUSES["houses"]:
        hid = h["id"]
        try:
            a, ts_a = get(tok, f"/data/wow/ruleset/{HOUSES['ruleset']}/auctions/{hid}")
            c, ts_c = get(tok, f"/data/wow/ruleset/{HOUSES['ruleset']}/auctions/{hid}/commodities")
        except RuntimeError as e:
            print(f"house {hid}: FAILED {e}")
            failed += 1
            continue
        listings = {}
        n = 0
        for row in a.get("auctions") or []:
            buyout, qty = row.get("buyout") or 0, row.get("quantity") or 1
            if buyout > 0:
                listings.setdefault(row["item"]["id"], []).append((buyout // qty, qty))
                n += 1
        for row in c.get("auctions") or []:
            price, qty = row.get("unit_price") or 0, row.get("quantity") or 1
            if price > 0:
                listings.setdefault(row["item"]["id"], []).append((price, qty))
                n += 1
        ts = max(t for t in (ts_a, ts_c, 0) if t is not None) or int(time.time())
        prices = summarise(listings)
        with open(os.path.join(OUT, f"{hid}.json"), "w", encoding="utf-8") as f:
            json.dump({"t": ts, "p": prices}, f, separators=(",", ":"))
        index.append({**h, "t": ts, "items": len(prices), "listings": n})
        print(f"house {hid} {h['realm']} {h['faction']}: {n} listings, {len(prices)} items, scanned {time.strftime('%Y-%m-%d %H:%M', time.gmtime(ts))} UTC")
    with open(os.path.join(OUT, "houses.json"), "w", encoding="utf-8") as f:
        json.dump({"fetched": int(time.time()), "realms": HOUSES["realms"], "houses": index}, f, separators=(",", ":"))
    if not index:
        sys.exit("no house could be fetched")
    if failed:
        print(f"{failed} house(s) failed; the site keeps showing the others")


if __name__ == "__main__":
    main()
