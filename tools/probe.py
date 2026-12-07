"""One-off probe: how do rulesets, realms and auction houses relate? Prints shapes only."""
import base64, json, os, urllib.error, urllib.request

HOST = "https://eu.api.blizzard.com"


def token():
    cid, sec = os.environ["BLIZZARD_CLIENT_ID"].strip(), os.environ["BLIZZARD_CLIENT_SECRET"].strip()
    req = urllib.request.Request("https://oauth.battle.net/token", data=b"grant_type=client_credentials",
                                 headers={"Authorization": "Basic " + base64.b64encode(f"{cid}:{sec}".encode()).decode()})
    return json.load(urllib.request.urlopen(req, timeout=30))["access_token"]


def get(tok, path, ns="dynamic-forever-eu"):
    req = urllib.request.Request(f"{HOST}{path}{'&' if '?' in path else '?'}namespace={ns}&locale=en_GB", headers={"Authorization": f"Bearer {tok}"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        return e.code, None


def strip(v, depth=0):
    if isinstance(v, dict):
        return {k: strip(x, depth + 1) for k, x in v.items() if k != "_links"} if depth < 6 else "{...}"
    if isinstance(v, list):
        return [strip(x, depth + 1) for x in v[:40]]
    return v


tok = token()
for path in ("/data/wow/ruleset/index", "/data/wow/ruleset/1", "/data/wow/ruleset/2", "/data/wow/ruleset/3", "/data/wow/ruleset/15",
             "/data/wow/ruleset/3/auctions/", "/data/wow/realm/index", "/data/wow/connected-realm/index", "/data/wow/region/index",
             "/data/wow/auction-house/index", "/data/wow/ruleset/3/realm/index"):
    st, d = get(tok, path)
    print("PROBE", path, st, json.dumps(strip(d))[:2500] if d else "")
st, d = get(tok, "/data/wow/realm/index")
for r in ((d or {}).get("realms") or [])[:12]:
    st2, x = get(tok, f"/data/wow/realm/{r.get('slug') or r.get('id')}")
    print("PROBE realm", r.get("slug"), st2, json.dumps(strip(x))[:900] if x else "")
