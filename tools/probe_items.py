"""One-off probe: can the item API name items that the game client hides?"""
import base64, json, os, urllib.error, urllib.parse, urllib.request

HOST = "https://eu.api.blizzard.com"


def token():
    cid, sec = os.environ["BLIZZARD_CLIENT_ID"].strip(), os.environ["BLIZZARD_CLIENT_SECRET"].strip()
    req = urllib.request.Request("https://oauth.battle.net/token", data=b"grant_type=client_credentials",
                                 headers={"Authorization": "Basic " + base64.b64encode(f"{cid}:{sec}".encode()).decode()})
    return json.load(urllib.request.urlopen(req, timeout=30))["access_token"]


def get(tok, path, query):
    req = urllib.request.Request(f"{HOST}{path}?{query}", headers={"Authorization": f"Bearer {tok}"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        return e.code, e.read()[:200].decode("utf-8", "replace")


tok = token()
for item in (2589, 871, 15310, 647, 12987, 10203, 264070):
    for ns in ("static-forever-eu", "static-1.60.1_70399-forever-eu", "static-eu", "static-classic1x-eu", "static-classic-eu"):
        st, d = get(tok, f"/data/wow/item/{item}", f"namespace={ns}&locale=en_GB")
        print(item, ns, st, (d.get("name"), (d.get("quality") or {}).get("type"), d.get("level"), d.get("sell_price"), (d.get("inventory_type") or {}).get("type")) if isinstance(d, dict) else d[:120])
st, d = get(tok, "/data/wow/search/item", "namespace=static-forever-eu&id=871&_pageSize=1")
print("search", st, json.dumps(d)[:600] if isinstance(d, dict) else d)
