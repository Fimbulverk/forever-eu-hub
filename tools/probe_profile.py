"""One-off probe: what does the Forever character API expose? Prints shapes only."""
import base64, json, os, sys, urllib.error, urllib.request

HOST = "https://eu.api.blizzard.com"
NS = "profile-forever-eu"


def token():
    cid, sec = os.environ["BLIZZARD_CLIENT_ID"].strip(), os.environ["BLIZZARD_CLIENT_SECRET"].strip()
    req = urllib.request.Request("https://oauth.battle.net/token", data=b"grant_type=client_credentials",
                                 headers={"Authorization": "Basic " + base64.b64encode(f"{cid}:{sec}".encode()).decode()})
    return json.load(urllib.request.urlopen(req, timeout=30))["access_token"]


def get(tok, path):
    req = urllib.request.Request(f"{HOST}{path}?namespace={NS}&locale=en_GB", headers={"Authorization": f"Bearer {tok}"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        return e.code, None


def shape(v, depth=0):
    if isinstance(v, dict):
        return "{...}" if depth > 2 else {k: shape(x, depth + 1) for k, x in list(v.items())[:25]}
    if isinstance(v, list):
        return [shape(v[0], depth + 1), f"x{len(v)}"] if v else []
    return v if not isinstance(v, str) or len(v) < 60 else v[:57] + "..."


tok = token()
name = sys.argv[1] if len(sys.argv) > 1 else "joe-gun"
st, d = get(tok, f"/profile/wow/character/{name}")
print("character", st, json.dumps(shape(d))[:2500])
for sub in ("professions", "equipment", "specializations", "statistics", "achievements", "pvp-summary", "character-media", "status"):
    st, d = get(tok, f"/profile/wow/character/{name}/{sub}")
    print(sub, st, json.dumps(shape(d))[:1200] if d else "")
