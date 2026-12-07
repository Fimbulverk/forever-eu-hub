"""One-off probe of Blizzard's WoW Forever EU auction API.

Prints the shape of each response (never the token or the secrets).
"""
import base64
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

REGION = "eu"
HOST = f"https://{REGION}.api.blizzard.com"
NS = f"dynamic-forever-{REGION}"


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


def get(tok, path, ns=NS):
    url = f"{HOST}{path}?namespace={ns}&locale=en_GB"
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {tok}"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            body = r.read()
            return r.status, dict(r.headers), json.loads(body), len(body)
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), None, 0


def shape(v, depth=0):
    if isinstance(v, dict):
        if depth > 3:
            return "{...}"
        return {k: shape(x, depth + 1) for k, x in list(v.items())[:12]}
    if isinstance(v, list):
        return [shape(v[0], depth + 1), f"... x{len(v)}"] if v else []
    return v if not isinstance(v, str) or len(v) < 80 else v[:77] + "..."


def main():
    tok = token()
    print("token ok")
    st, _, idx, _ = get(tok, "/data/wow/ruleset/index")
    print("ruleset index", st, json.dumps(shape(idx))[:1500])
    rulesets = [r["id"] for r in (idx or {}).get("rulesets", [])] or [1, 2, 3, 15]
    houses = {}
    for rid in rulesets:
        st, _, d, _ = get(tok, f"/data/wow/ruleset/{rid}")
        print("ruleset", rid, st, json.dumps(shape(d))[:600])
        st, _, d, _ = get(tok, f"/data/wow/ruleset/{rid}/auctions/")
        print("ruleset", rid, "auction index", st, json.dumps(d)[:1500] if d else None)
        for a in (d or {}).get("auctions", []):
            houses[a["id"]] = a.get("name")
    rid = 2 if 2 in rulesets else rulesets[0]
    for hid in sorted(houses):
        st, h, d, n = get(tok, f"/data/wow/ruleset/{rid}/auctions/{hid}")
        au = (d or {}).get("auctions") or []
        print(f"house {hid} {houses[hid]!r}: status {st}, {n} bytes, {len(au)} auctions, last-modified {h.get('Last-Modified')}")
        if hid == sorted(houses)[0] or (au and not getattr(main, "shown", False)):
            print("  keys", list((d or {}).keys()))
            if au:
                print("  sample", json.dumps(au[:3]))
                main.shown = True
        st, h, d, n = get(tok, f"/data/wow/ruleset/{rid}/auctions/{hid}/commodities")
        au = (d or {}).get("auctions") or []
        print(f"  commodities: status {st}, {n} bytes, {len(au)} rows, last-modified {h.get('Last-Modified')}")
        if au and not getattr(main, "cshown", False):
            print("  sample", json.dumps(au[:3]))
            main.cshown = True
    # item lookup shape, for names and icons
    for ns in (f"static-forever-{REGION}",):
        st, _, d, _ = get(tok, "/data/wow/item/2589", ns)
        print("item 2589", ns, st, json.dumps(shape(d))[:1200])
        st, _, d, _ = get(tok, "/data/wow/media/item/2589", ns)
        print("item media", st, json.dumps(d)[:400] if d else None)


if __name__ == "__main__":
    sys.exit(main())
