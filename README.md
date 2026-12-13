# Forever EU Hub

Auction house tools for World of Warcraft: Forever, EU region.
Live site: **https://foreverhubeu.vercel.app** (also at https://fimbulverk.github.io/forever-eu-hub/)

- **Home, search and item pages:** one search for every item and recipe; each item has its own page with prices on all three houses of the realm, history, how it is made and what uses it. Hovering an item anywhere shows its prices.
- **Profit right now:** the crafts that sell for more than their materials cost this hour, after the cut.
- **Recipe collection:** where each of the 2,187 WoW Forever recipes comes from: trainer, vendor, Merchant's Favor, drop or quest.
- **Favor shop:** everything Merchant's Favor buys, what it costs in gold through the cheapest crate, and which recipes pay for themselves.
- **Market:** every item on the selected auction house with its lowest and usual price, amount for sale, number of auctions and sales per day, plus movers.
- **Professions:** the cheapest leveling path for each crafting profession, from any skill to any skill: what to craft, where to learn each recipe, rank training, totals and a shopping list. Fastest or most profitable route, faction-aware, optional selling on the auction house, skip vendor patterns or single recipes.
- **Crafting prices:** craft cost against the auction house price for every recipe, with a shopping list.
- **Crates & Writs:** the cheapest fill for each Waylaid Crate, cost per Merchant's Favor, and cost per reputation for each Craftsman's Writ.
- **Raid consumables:** a planner for every class and spec: pick a raid and night length, S-tier or budget picks, wipe multipliers, change amounts, swap or add items, and see the cost for one player and for the whole raid. The picks are from the WoW Forever NA raid consumables cheatsheet by Synthez (v1.4), as published on wowforeverna.gg.
- **Deals:** listings under their usual price, price gaps between a faction house and Blackwater, gear worth more disenchanted, and items that sell to a vendor for more.
- **Watchlist:** a Discord message when an item drops below your price (`data/watchlist.json`, secret `DISCORD_WEBHOOK_URL`).

Every item has a daily price history and an estimate of how many sell per day.

## How it works

| Part | What it does |
| --- | --- |
| `.github/workflows/prices.yml` | Runs twice an hour (Blizzard refreshes the data hourly): fetches every EU auction house and publishes the site to GitHub Pages. |
| `scripts/fetch_prices.py` | Reads Blizzard's Game Data API (`dynamic-forever-eu`, `/data/wow/ruleset/{id}/auctions/{house}` and `/commodities`), compares each scan with the previous one, keeps 60 days of daily history, and writes the price, history and item files. |
| State | The previous scan and the history live in the Actions cache between runs and are backed up once a day to the `data` branch. |
| `scripts/build_gamedata.py` | Builds `site/data/gamedata.json` (recipes, item names, icons, elixir durations) from the game's client tables on wago.tools, with Blizzard's hotfixes applied. The workflow runs it once a day and commits the result when something changed. |
| `scripts/build_professions.py` | Builds `data/professions.json` (where each Forever recipe is learned, at what skill and for how much) from the game's tables, the Naowh Forever: Professions addon and the Forever Profiteer addon. Run by hand after a patch. |
| `scripts/read_dbcache.py` | Reads the names and stats of items the client hides out of the game's own hotfix cache (`Cache/ADB/enUS/DBCache.bin`) into `data/hidden_items.json`. Run it now and then: the cache grows as you play. |
| `data/` | Auction house list and cuts, crates, writs, Favor shop, the disenchant table, vendor prices, hidden item names and the consumables list. Each file says where its numbers come from. |
| `site/` | The static site (plain HTML, CSS and JavaScript, no build step). |
| `site/vercel.json` | Vercel serves `site/` at foreverhubeu.vercel.app and redeploys on every push. The hourly prices are not in the repository, so it fetches `/data/*` from the GitHub Pages copy that the workflow publishes. |

Auction houses (EU): Normal 111 / 114 / 117, PvP 110 / 113 / 116 (Alliance / Horde / Blackwater).
The two smaller groups (119-121 and 123-125) are the roleplay rulesets; which is which is not confirmed.

## Setup

Two repository secrets are needed: `BLIZZARD_CLIENT_ID` and `BLIZZARD_CLIENT_SECRET`, from a client created at https://develop.battle.net.

A community project, not affiliated with or endorsed by Blizzard Entertainment.
