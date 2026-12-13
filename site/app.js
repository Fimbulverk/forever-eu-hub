(() => {
  'use strict';

  // ---------- helpers ----------
  const $ = (s, el = document) => el.querySelector(s);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = n => Math.round(n).toLocaleString('en-GB');
  const store = {
    get(k, d) { try { const v = localStorage.getItem('feh.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('feh.' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
  };
  const PAGE = 100;
  // reputation per Craftsman's Writ since the 8 December 2026 hotfix (was 75 / 125 / 200), and the most its pouch pays
  const TIERS = { 175: 'Journeyman', 225: 'Expert', 300: 'Artisan' };
  const TOOLS = ['market', 'professions', 'crafting', 'profit', 'recipes', 'crates', 'consumables', 'deals', 'watchlist'];
  const PAGES = ['home', 'item', ...TOOLS];
  const TITLES = { home: 'Home', item: 'Item', profit: 'Profit right now', recipes: 'Recipe collection', market: 'Market', professions: 'Professions', crafting: 'Crafting prices', crates: 'Crates & Writs', consumables: 'Raid consumables', deals: 'Deals', watchlist: 'Watchlist' };
  const NA = '<span class="muted">n/a</span>';

  function money(c) {
    if (c == null || !isFinite(c)) return NA;
    const neg = c < 0;
    c = Math.round(Math.abs(c));
    const g = Math.floor(c / 10000), s = Math.floor((c % 10000) / 100), k = c % 100;
    let h = '';
    if (g) h += `${g.toLocaleString('en-GB')}<i class="g">g</i>`;
    if (g || s) h += `${s}<i class="s">s</i>`;
    if (!g) h += `${k}<i class="c">c</i>`;
    return `<span class="money">${neg ? '−' : ''}${h}</span>`;
  }
  function moneyText(c) {
    c = Math.round(c);
    const g = Math.floor(c / 10000), s = Math.floor((c % 10000) / 100), k = c % 100;
    return ((g ? `${g.toLocaleString('en-GB')}g ` : '') + (g || s ? `${s}s ` : '') + (g ? '' : `${k}c`)).trim();
  }
  function ago(ts) {
    const m = Math.max(0, Math.round((Date.now() / 1000 - ts) / 60));
    if (m < 60) return `${m} min ago`;
    const h = Math.floor(m / 60);
    return h < 48 ? `${h} h ${m % 60} min ago` : `${Math.floor(h / 24)} days ago`;
  }
  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 4000);
  }
  async function copy(text, what) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } finally { ta.remove(); }
    }
    toast(`${what} copied`);
  }

  // ---------- data ----------
  let G = null;             // game data
  let H = null;             // houses index
  let P = {};               // prices of the selected house: id -> [min, market, qty, median, avg7, soldPerDay, auctions]
  let U = {};               // items not listed right now: id -> [usual price, days since it was listed]
  let D = {};               // deals of the selected house: id -> [units, cost]
  let PT = 0;               // scan time of the selected house
  let ITEMS = {};           // every item seen on an auction house
  let WATCH = [];           // watchlist status from the last run
  const HIST = {};          // house id -> history (undefined = not asked, null = failed)
  const OTHER = {};         // house id -> prices, for comparing houses
  let priceError = null;
  const byOut = new Map();  // item id -> recipes that make it
  const usedIn = new Map(); // item id -> recipes that use it
  let memo = new Map();

  const state = {
    tool: 'home',
    item: 0,
    realm: store.get('realm', null),
    faction: store.get('faction', 'Horde'),
    prof: store.get('prof', 0),
    q: '',
    mq: '',
    onlyDeals: false,
    priced: store.get('priced', true),
    forever: store.get('forever', true),
    lvlMin: '', lvlMax: '', slot: store.get('slot', ''),
    noCraft: store.get('noCraft', false),
    sub: 'crates',
    sort: {
      market: ['qty', -1], craft: ['y', 1], writs: ['perRep', 1],
      profit: ['profit', -1], recipes: ['L', 1], favor: ['skill', 1],
      under: ['profit', -1], vend: ['profit', -1], de: ['profit', -1], gap: ['profit', -1],
    },
    liquid: store.get('liquid', true),
    minProfit: store.get('minProfit', 1000),
    limit: PAGE,
    open: null,
    crafts: 1,
    withWrit: store.get('withWrit', true),
    repTarget: store.get('repTarget', 0),
    charLevel: store.get('charLevel', 60),
    cart: store.get('cart', {}),
  };

  const info = id => G.items[id] || ITEMS[id] || null;
  const itemName = id => (info(id) ? info(id)[0] : `Item ${id}`);
  function itemHtml(id, count) {
    const it = info(id) || [`Item ${id}`, 0, 1, 0];
    const img = it[1]
      ? `<img loading="lazy" alt="" onerror="this.style.visibility='hidden'" src="https://render.worldofwarcraft.com/forever-eu/icons/56/${it[1]}.jpg">`
      : '<img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==">';
    return `<span class="item iq${it[2]}" data-tip="${id}">${img}${count != null ? `<span class="x">${count}×</span>` : ''}<span class="q${it[2]}">${esc(it[0])}</span></span>`;
  }

  const cut = (f = state.faction) => (H && H.cut && H.cut[f] != null ? H.cut[f] : 0.05);
  const ahMarket = id => (P[id] ? P[id][1] : null);
  const ahMin = id => (P[id] ? P[id][0] : null);
  const ahQty = id => (P[id] ? P[id][2] : 0);
  const usual = id => (P[id] ? (P[id][4] || P[id][1]) : null);
  const soldPerDay = id => (P[id] && P[id][5] >= 0 ? P[id][5] : null);
  const fmtSold = v => v == null ? NA : v >= 10 ? num(v) : v.toFixed(1);

  function buy(id) {
    const v = G.vendor[id], a = ahMarket(id);
    if (v != null && (a == null || v <= a)) return { c: v, src: 'vendor' };
    if (a != null) return { c: a, src: 'ah' };
    // sold out right now: price it at what it usually went for, and say so
    return U[id] ? { c: U[id][0], src: 'usual', days: U[id][1] } : null;
  }
  function recipeCost(r, stack) {
    let cost = 0;
    const missing = [];
    const parts = r.r.map(([id, n]) => {
      const u = unit(id, stack);
      if (u) cost += u.c * n; else missing.push(id);
      return { id, n, u };
    });
    return { cost: missing.length ? null : cost, parts, missing };
  }
  // cheapest way to get one of an item: buy it, or craft it from the cheapest materials
  function unit(id, stack = new Set()) {
    if (memo.has(id)) return memo.get(id);
    let best = buy(id);
    if (!state.noCraft && !stack.has(id)) {
      stack.add(id);
      for (const r of byOut.get(id) || []) {
        if (r.cd) continue;
        const rc = recipeCost(r, stack);
        if (rc.cost != null && (!best || rc.cost / r.q < best.c)) best = { c: rc.cost / r.q, src: 'craft', r };
      }
      stack.delete(id);
    }
    memo.set(id, best);
    return best;
  }
  // what to actually buy to end up with n of an item
  function shopping(id, n, list = new Map(), depth = 0) {
    const u = unit(id);
    if (u && u.src === 'craft' && depth < 6) {
      const crafts = Math.ceil(n / u.r.q);
      for (const [rid, cnt] of u.r.r) shopping(rid, cnt * crafts, list, depth + 1);
    } else {
      const cur = list.get(id) || { id, n: 0, src: u ? u.src : 'none' };
      cur.n += n;
      list.set(id, cur);
    }
    return list;
  }
  function listStrings(name, list) {
    const rows = [...list.values()].sort((a, b) => itemName(a.id).localeCompare(itemName(b.id)));
    const ahRows = rows.filter(r => r.src !== 'vendor');
    return {
      auctionator: `${name.replace(/\^/g, ' ')}^` + ahRows.map(r => `"${itemName(r.id).replace(/[\^"]/g, '')}";;;;;;;;;;;#;;${Math.ceil(r.n)}`).join('^'),
      // Forever Profiteer's own list format: "item;quantity" a line, the item by id so nothing depends on its name
      profiteer: [`# ${name.replace(/\s+/g, ' ')}`, ...ahRows.map(r => `${r.id};${Math.ceil(r.n)}`)].join('\n'),
      text: rows.map(r => `${Math.ceil(r.n)} x ${itemName(r.id)}${r.src === 'vendor' ? ' (vendor)' : ''}`).join('\n'),
    };
  }
  const COPY_LABEL = { auctionator: 'Auctionator list', profiteer: 'Forever Profiteer list', text: 'Shopping list' };
  const copyKind = b => (COPY_LABEL[b.dataset.copy] ? b.dataset.copy : 'text');
  const srcTag = u => !u ? '<span class="tag warn">no price</span>'
    : u.src === 'craft' ? '<span class="tag craft">craft</span>'
    : u.src === 'vendor' ? '<span class="tag">vendor</span>'
    : u.src === 'usual' ? '<span class="tag warn" title="Not listed right now: priced at what it usually went for">sold out</span>' : '';

  // ---------- shopping list ----------
  function updateCartBadge() {
    const n = Object.keys(state.cart).length, b = $('#cartCount');
    b.textContent = n;
    b.hidden = !n;
  }
  function saveCart() { store.set('cart', state.cart); updateCartBadge(); }
  function addToCart(list, what) {
    for (const r of list.values()) state.cart[r.id] = (state.cart[r.id] || 0) + Math.ceil(r.n);
    saveCart();
    toast(`${what} added to your shopping list`);
  }
  function cartList() {
    const list = new Map();
    for (const [id, n] of Object.entries(state.cart)) {
      const b = buy(+id);
      list.set(+id, { id: +id, n, src: b ? b.src : 'none' });
    }
    return list;
  }

  // expected value of disenchanting an item (Classic table), priced on the selected house
  function deValue(id) {
    const it = info(id), T = G.disenchant;
    if (!it || !T || !T.green) return null;
    const q = it[2], ilvl = it[4], cls = it[5];
    if (!it[6] || q < 2 || q > 4 || ilvl < 5 || (cls !== 2 && cls !== 4) || it[8] === 4 || it[8] === 19 || (T.exclude || []).includes(+id)) return null;
    const band = t => t.find(b => ilvl >= b[0] && ilvl <= b[1]);
    let outs;
    if (q === 2 || (q === 3 && ilvl <= (T.blueAsGreenTo || 0))) {
      const b = band(T.green);
      if (!b) return null;
      const weapon = cls === 2, dust = (weapon ? b[11] : b[9]) / 100, ess = (weapon ? b[12] : b[10]) / 100;
      outs = [{ id: b[2], ch: dust, lo: b[3], hi: b[4] }, { id: weapon && b[13] ? b[13] : b[5], ch: ess, lo: b[6], hi: b[7] }];
      if (b[8]) outs.push({ id: b[8], ch: Math.max(0, Math.round((1 - dust - ess) * 100) / 100), lo: 1, hi: 1 });
    } else if (q === 3) {
      const b = band(T.blue);
      if (!b) return null;
      outs = [{ id: b[2], ch: 1, lo: 1, hi: 1 }];
    } else {
      const b = band(T.epic);
      if (!b) return null;
      outs = [{ id: b[2], ch: 1, lo: b[3], hi: b[4] }];
    }
    let v = 0, missing = 0;
    for (const o of outs) {
      const price = ahMarket(o.id);
      if (price == null) missing++; else v += price * o.ch * (o.lo + o.hi) / 2;
    }
    return { v, outs, missing };
  }
  function deHtml(id) {
    const de = deValue(id);
    if (!de) return '';
    const parts = de.outs.map(o => `${esc(itemName(o.id))} ${Math.round(o.ch * 100)}% (${o.lo === o.hi ? o.lo : o.lo + '-' + o.hi})`).join(', ');
    return `<p class="note">Disenchants into about ${money(de.v)}: ${parts}.${de.missing ? ' Some materials have no price.' : ''}</p>`;
  }

  // price chart from the daily history of the selected house
  function chartHtml(id) {
    const h = currentHouse();
    if (!h) return '';
    const hist = HIST[h.id];
    if (hist === undefined) { loadHist(h.id); return '<p class="note">Loading price history…</p>'; }
    if (!hist) return '<p class="note">Price history could not be loaded.</p>';
    const series = (hist.m[id] || []).map((v, i) => ({ v, d: hist.days[i] })).filter(x => x.v);
    if (series.length < 2) return '<p class="note">Price history started on 7 December 2026; a chart appears here once there are two days of data.</p>';
    const W = 560, HT = 130, L = 8, R = 8, T = 10, B = 22;
    const lo = Math.min(...series.map(x => x.v)), hi = Math.max(...series.map(x => x.v));
    const x = i => L + (W - L - R) * i / (series.length - 1);
    const y = v => hi === lo ? (T + (HT - B)) / 2 : T + (HT - B - T) * (1 - (v - lo) / (hi - lo));
    const pts = series.map((s, i) => `${x(i).toFixed(1)},${y(s.v).toFixed(1)}`).join(' ');
    const last = series[series.length - 1];
    return `<figure class="chart"><svg viewBox="0 0 ${W} ${HT}" role="img" aria-label="Daily market price of ${esc(itemName(id))}, ${series.length} days, from ${moneyText(lo)} to ${moneyText(hi)}">
      <line x1="${L}" x2="${W - R}" y1="${y(lo)}" y2="${y(lo)}" class="grid"/><line x1="${L}" x2="${W - R}" y1="${y(hi)}" y2="${y(hi)}" class="grid"/>
      <polyline points="${pts}" class="line"/><circle cx="${x(series.length - 1)}" cy="${y(last.v)}" r="3" class="dot"/>
      <text x="${L}" y="${HT - 6}">${series[0].d}</text><text x="${W - R}" y="${HT - 6}" text-anchor="end">${last.d}</text>
      <text x="${L + 2}" y="${y(hi) - 3}">${moneyText(hi)}</text>${hi !== lo ? `<text x="${L + 2}" y="${y(lo) - 3}">${moneyText(lo)}</text>` : ''}
    </svg><figcaption>Daily market price, ${series.length} days. Latest ${money(last.v)}.</figcaption></figure>`;
  }

  // ---------- loading ----------
  async function getJson(url) {
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return r.json();
  }
  const realmName = k => ((H.realms.find(r => r.key === k) || {}).name || k);
  function currentHouse() {
    return H && H.houses.find(h => h.realm === state.realm && h.faction === state.faction);
  }
  function renderStatus() {
    const h = currentHouse(), el = $('#status');
    if (!h) { el.textContent = 'No price data for this auction house yet.'; return; }
    if (priceError) { el.innerHTML = `<span class="err">${esc(priceError)}</span>`; return; }
    if (!PT) { el.textContent = 'Loading prices…'; return; }
    const stale = (Date.now() / 1000 - PT) / 3600 > 3;
    const when = new Date(PT * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
    el.innerHTML = `<strong>Europe · ${esc(realmName(h.realm))} · ${esc(h.faction)}</strong> · updated ${when} UTC <span class="${stale ? 'stale' : ''}">(${ago(PT)})</span> · ${num(Object.keys(P).length)} items in ${num(h.listings)} auctions · from Blizzard${G && G.updated ? ` · <span title="Recipes, items and durations from game build ${esc(G.build)} with Blizzard's hotfixes. Checked every day.">recipes and items as of ${new Date(G.updated + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}</span>` : ''}`;
  }
  async function loadPrices() {
    const h = currentHouse();
    P = {}; D = {}; U = {}; PT = 0; memo = new Map(); priceError = null;
    renderStatus();
    if (!h) { priceError = 'No price data for this auction house yet.'; render(); return; }
    try {
      const d = await getJson(`data/prices/${h.id}.json`);
      if (currentHouse() !== h) return;
      P = d.p; D = d.d || {}; U = d.u || {}; PT = d.t;
      memo = new Map(); lv.cache.clear();   // anything priced while the prices were still loading is stale
    } catch (e) {
      priceError = 'Prices could not be loaded. Try again in a few minutes.';
    }
    render();
  }
  async function loadHist(id) {
    HIST[id] = null;
    try { HIST[id] = await getJson(`data/hist/${id}.json`); } catch (e) { /* stays null */ }
    render();
  }
  function otherHouse() {
    if (!H || state.faction === 'Blackwater') return null;
    return H.houses.find(h => h.realm === state.realm && h.faction === 'Blackwater') || null;
  }
  async function loadOther(id) {
    OTHER[id] = null;
    try { OTHER[id] = (await getJson(`data/prices/${id}.json`)).p; } catch (e) { /* stays null */ }
    render();
  }
  function buildPickers() {
    if (!H.houses.some(h => h.realm === state.realm)) state.realm = (H.realms.find(r => H.houses.some(h => h.realm === r.key)) || {}).key;
    if (!currentHouse()) state.faction = (H.houses.find(h => h.realm === state.realm) || {}).faction;
    const realms = H.realms.filter(r => H.houses.some(h => h.realm === r.key));
    const has = (realm, f) => H.houses.some(h => h.realm === realm && h.faction === f);
    $('#houses').innerHTML = `<div class="seg2" role="group" aria-label="Realm type">${realms.map(r => {
      const f = has(r.key, state.faction) ? state.faction : (H.houses.find(h => h.realm === r.key) || {}).faction;
      return `<button data-realm="${esc(r.key)}" data-f="${esc(f)}" aria-pressed="${r.key === state.realm}">${esc(r.name)}</button>`;
    }).join('')}</div><div class="seg2" role="group" aria-label="Auction house">${['Alliance', 'Horde', 'Blackwater'].filter(f => has(state.realm, f))
      .map(f => `<button data-realm="${esc(state.realm)}" data-f="${f}" class="f-${f.toLowerCase()}" aria-pressed="${f === state.faction}">${f}</button>`).join('')}</div>`;
  }
  async function init() {
    try {
      G = await getJson('data/gamedata.json');
    } catch (e) {
      $('#main').innerHTML = '<p class="state err">Game data could not be loaded. Reload the page to try again.</p>';
      return;
    }
    for (const r of G.recipes) {
      if (r.o) { if (!byOut.has(r.o)) byOut.set(r.o, []); byOut.get(r.o).push(r); }
      for (const [id] of r.r) { if (!usedIn.has(id)) usedIn.set(id, []); usedIn.get(id).push(r); }
    }
    G.favor = G.favor || { rows: [], other: [], vendors: {}, source: '' };
    buildLookups();
    try {
      H = await getJson('data/prices/houses.json');
    } catch (e) {
      H = { realms: [], houses: [] };
    }
    PL = window.ForeverPlanner.create(G.consumables);
    buildPickers();
    updateCartBadge();
    route(true);
    render();   // show the page at once; prices fill in when they arrive
    getJson('data/items.json').then(d => { ITEMS = d; render(); }).catch(() => {});
    getJson('data/effects.json').then(d => { EFFECTS = d; render(); }).catch(() => {});
    getJson('data/watch.json').then(d => { WATCH = d; render(); }).catch(() => {});
    await loadPrices();
  }

  // ---------- routing and rendering ----------
  function route(quiet) {
    const m = location.hash.match(/^#\/([a-z]+)(?:\/([a-z0-9]+))?/);
    const qs = new URLSearchParams(location.hash.split('?')[1] || '');
    let t = m && PAGES.includes(m[1]) ? m[1] : 'home';
    if (t === 'item' && !(+m[2] > 0)) t = 'market';
    if (t !== state.tool || (t === 'item' && +m[2] !== state.item)) { state.open = null; state.limit = PAGE; }
    state.tool = t;
    if (t === 'item') state.item = +m[2];
    if (t === 'crates') state.sub = m && ['crates', 'writs', 'rep', 'favor', 'list'].includes(m[2]) ? m[2] : 'crates';
    if (t === 'consumables') {
      cz.view = m && m[2] === 'cheatsheet' ? 'cheatsheet' : 'planner';
      if (G && G.consumables.raids.some(r => r.key === qs.get('raid'))) cz.raid = qs.get('raid');
      if (G && G.consumables.specs.some(x => x.key === qs.get('spec'))) cz.spec = qs.get('spec');
      cz.swap = null;
    }
    if (t === 'professions') {
      lv.prof = G && m && m[2] ? pidOf(m[2]) : null;
      lv.from = Math.max(1, Math.min(299, +qs.get('from') || 1));
      lv.to = Math.max(lv.from + 1, Math.min(300, +qs.get('to') || 300));
    }
    document.querySelectorAll('#nav a[data-tool]').forEach(a => a.setAttribute('aria-current', a.dataset.tool === t ? 'page' : 'false'));
    document.title = t === 'home' ? 'Forever EU Hub: the WoW Forever auction house for Europe'
      : `${t === 'professions' && lv.prof && G ? G.profs[lv.prof] + ' leveling' : t === 'item' && G ? itemName(state.item) : TITLES[t]} · Forever EU Hub`;
    hideTip();
    if (!quiet) { render(); window.scrollTo(0, 0); }
  }
  const go = path => { if (location.hash === '#/' + path) route(); else location.hash = '#/' + path; };

  function sortRows(rows, [key, dir]) {
    return rows.sort((a, b) => {
      const x = a[key], y = b[key];
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return (typeof x === 'string' ? x.localeCompare(y) : x - y) * dir;
    });
  }
  function th(tool, key, label, isNum) {
    const [k, d] = state.sort[tool];
    const a = k === key ? ` aria-sort="${d > 0 ? 'ascending' : 'descending'}"` : '';
    return `<th class="sort${isNum ? ' num' : ''}" data-sort="${tool}:${key}"${a} tabindex="0">${label}</th>`;
  }
  const hero = (title, lede) => `<header class="hero"><h1>${title}</h1><p>${lede}</p></header>`;
  function render() {
    if (!G) return;
    renderStatus();
    const keep = document.activeElement && document.activeElement.id;
    const pos = keep && document.activeElement.selectionStart;
    const views = { home: viewHome, item: viewItem, profit: viewProfit, recipes: viewRecipes, market: viewMarket, professions: viewProfessions, crafting: viewCraft, crates: viewCrates, consumables: viewConsum, deals: viewDeals, watchlist: viewWatch };
    $('#main').innerHTML = views[state.tool]();
    if (keep && $('#main #' + keep)) {
      const el = $('#' + keep);
      el.focus();
      if (pos != null && el.setSelectionRange && el.type !== 'number') { try { el.setSelectionRange(pos, pos); } catch (e) { /* not a text field */ } }
    }
  }

  // ----- market -----
  function movers() {
    const col = (title, hint, rows, cell) => `<div class="mover"><h3>${title}</h3><p class="hint">${hint}</p>${rows.length
      ? `<ul>${rows.map(r => `<li><button class="link" data-item="${r.id}">${itemHtml(r.id)}</button><span>${cell(r)}</span></li>`).join('')}</ul>`
      : '<p class="note">Not enough data yet.</p>'}</div>`;
    const all = Object.entries(P).map(([id, r]) => ({ id: +id, r }));
    const hasHistory = all.some(x => x.r[4]);
    const top = (rows, n = 6) => rows.sort((a, b) => b.v - a.v).slice(0, n);
    const out = [];
    if (hasHistory) {
      const moved = all.filter(x => x.r[4] && x.r[1] >= 500 && x.r[2] >= 20).map(x => ({ id: x.id, p: x.r[1], v: x.r[1] / x.r[4] - 1 }));
      out.push(col('↗ Rising', "today's market price against the 7-day average", top(moved.filter(x => x.v > 0)), r => `${money(r.p)} <b class="pos">+${Math.round(r.v * 100)}%</b>`));
      out.push(col('↘ Falling', "today's market price against the 7-day average", top(moved.filter(x => x.v < 0).map(x => ({ ...x, v: -x.v }))), r => `${money(r.p)} <b class="neg">−${Math.round(r.v * 100)}%</b>`));
    } else {
      const sold = all.filter(x => x.r[5] > 0).map(x => ({ id: x.id, v: x.r[5], p: x.r[0] }));
      out.push(col('Selling fastest', 'units leaving the auction house per day', top(sold), r => `${money(r.p)} <b>${num(r.v)} / day</b>`));
      const under = Object.entries(D).map(([id, [units, cost]]) => ({ id: +id, v: units * usual(id) * (1 - cut()) - cost, each: cost / units })).filter(x => x.v > 0);
      out.push(col('Under the usual price', 'listings at 70% or less of the usual price', top(under), r => `${money(r.each)} <b class="pos">+${moneyText(r.v)}</b>`));
    }
    out.push(col('Most listed', 'units for sale right now', top(all.map(x => ({ id: x.id, v: x.r[2], p: x.r[0] }))), r => `${money(r.p)} <b>${num(r.v)} listed</b>`));
    return `<section class="panel"><h2>${hasHistory ? 'This week on the market' : 'On the market today'}</h2><div class="mover-grid">${out.join('')}</div>
      ${hasHistory ? '' : '<p class="note">Rising and falling prices appear here once there is a week of price history. History started on 7 December 2026.</p>'}</section>`;
  }
  function itemPanel(id, cols) {
    const it = info(id) || [], r = P[id];
    const fact = (k, v) => `<div class="fact"><span>${k}</span>${v}</div>`;
    const bits = [];
    if (r) {
      bits.push(fact('Lowest', money(r[0])), fact('Market', money(r[1])), fact('Median', money(r[3])), fact('7-day average', r[4] ? money(r[4]) : NA),
        fact('For sale', `<b>${num(r[2])}</b>`), fact('Auctions', `<b>${r[6] != null ? num(r[6]) : 'n/a'}</b>`), fact('Sold / day', `<b>${fmtSold(soldPerDay(id))}</b>`));
    }
    if (it[3]) bits.push(fact('Vendor pays', money(it[3])));
    const made = (byOut.get(id) || [])[0];
    let craft = '';
    if (made) {
      const rc = recipeCost(made, new Set([+id]));
      const each = rc.cost == null ? null : rc.cost / made.q;
      craft = `<p class="note">Crafted with ${esc(G.profs[made.p])}${each != null ? ` for about ${money(each)} each` : ''}. <button class="link" data-craft="${made.s}">Open in Crafting prices →</button></p>`;
    }
    const uses = usedIn.get(+id) || [];
    const used = uses.length ? `<p class="note">Used in ${uses.length} recipe${uses.length > 1 ? 's' : ''}: ${uses.slice(0, 6).map(u => `<button class="link" data-craft="${u.s}">${esc(u.n)}</button>`).join(', ')}${uses.length > 6 ? ' and more' : ''}.</p>` : '';
    return `<tr class="detail"><td colspan="${cols}"><div class="facts">${bits.join('')}</div>${craft}${used}${deHtml(id)}${chartHtml(id)}
      <div class="bar"><button class="btn" data-cart-item="${id}">+ Add to shopping list</button><a class="btn" href="#/item/${id}">Open the item page →</a></div></td></tr>`;
  }
  function viewMarket() {
    const q = state.mq.trim().toLowerCase();
    const rows = [];
    for (const id of Object.keys(P)) {
      if (state.onlyDeals && !D[id]) continue;
      const name = itemName(id);
      if (q && !name.toLowerCase().includes(q) && id !== q) continue;
      const r = P[id], u = r[4] || r[1];
      rows.push({ id: +id, name, min: r[0], usual: u, under: r[0] < u ? 1 - r[0] / u : null, qty: r[2], auctions: r[6] != null ? r[6] : null, sold: r[5] >= 0 ? r[5] : null });
    }
    sortRows(rows, state.sort.market);
    const noHistory = Object.values(P).every(r => !r[4]);
    const body = rows.slice(0, state.limit).map(x => {
      const open = state.open === 'm' + x.id;
      return `<tr class="row${open ? ' open' : ''}" data-open="m${x.id}" tabindex="0" aria-expanded="${open}">
        <td class="name">${itemHtml(x.id)}</td>
        <td class="num">${money(x.min)}</td><td class="num">${money(x.usual)}</td>
        <td class="num">${x.under != null && x.under >= 0.005 ? `<span class="${x.under >= 0.3 ? 'pos' : ''}">−${Math.round(x.under * 100)}%</span>` : '<span class="muted">-</span>'}</td>
        <td class="num">${num(x.qty)}</td><td class="num">${x.auctions != null ? num(x.auctions) : NA}</td><td class="num">${fmtSold(x.sold)}</td></tr>${open ? itemPanel(x.id, 7) : ''}`;
    }).join('');
    return `${hero('Market', "What things sell for on Blizzard's WoW Forever auction houses in Europe, updated every hour, and what's listed under its usual price.")}
      ${priceError ? `<p class="state err">${esc(priceError)}</p>` : Object.keys(P).length ? movers() : ''}
      <div class="bar">
        <input type="search" id="mq" class="grow" placeholder="Search items, or an item id…" value="${esc(state.mq)}" aria-label="Search items">
        <label class="check"><input type="checkbox" id="onlyDeals" ${state.onlyDeals ? 'checked' : ''}> Only deals</label>
      </div>
      <p class="note">${num(rows.length)} item${rows.length === 1 ? '' : 's'}. Prices are per unit. "Usual" is the average market price over the last 7 days${noHistory ? " (today's market price until a day of history exists)" : ''}. "Sold / day" counts listings that left early, so it includes cancelled ones.</p>
      ${rows.length ? `<div class="tablewrap"><table>
        <thead><tr>${th('market', 'name', 'Item')}${th('market', 'min', 'Lowest', 1)}${th('market', 'usual', 'Usual', 1)}${th('market', 'under', 'Under usual', 1)}${th('market', 'qty', 'For sale', 1)}${th('market', 'auctions', 'Auctions', 1)}${th('market', 'sold', 'Sold / day', 1)}</tr></thead>
        <tbody>${body}</tbody></table></div>
        ${rows.length > state.limit ? `<button class="btn more" id="more">Show ${Math.min(PAGE, rows.length - state.limit)} more of ${num(rows.length - state.limit)}</button>` : ''}`
        : `<p class="state">${Object.keys(P).length ? 'No items match.' : priceError ? '' : 'Loading prices…'}</p>`}`;
  }

  // ----- professions: leveling guides -----
  const PROF_ORDER = [171, 164, 333, 202, 165, 197, 185, 129];
  const slugOf = pid => G.profs[pid].toLowerCase().replace(/[^a-z]/g, '');
  const pidOf = slug => PROF_ORDER.find(p => slugOf(p) === slug) || null;
  const lv = {
    prof: null,
    from: 1, to: 300,
    mode: store.get('lv.mode', 'fast'),
    sellAH: store.get('lv.sellAH', false),
    skipVendor: store.get('lv.skipVendor', false),
    useFavor: store.get('lv.useFavor', false),
    charFaction: store.get('lv.faction', 'Horde'),
    skip: store.get('lv.skip', {}),
    cache: new Map(),
  };
  const lvFaction = () => (state.faction === 'Alliance' || state.faction === 'Horde' ? state.faction : lv.charFaction);
  const lvPrice = {
    ahMin: id => ahMin(id),
    ahMedian: id => (P[id] ? P[id][3] : null),
    unit: id => unit(id),
  };
  function lvPlan(pid, from, to) {
    const key = [pid, from, to, lv.mode, lv.sellAH, lv.skipVendor, lv.useFavor, lvFaction(), state.noCraft, (lv.skip[pid] || []).join('.'), PT, state.realm, state.faction].join('|');
    if (!lv.cache.has(key)) {
      if (lv.cache.size > 60) lv.cache.clear();
      lv.cache.set(key, window.ForeverLeveling.plan(G, {
        prof: pid, from, to, faction: lvFaction()[0], mode: lv.mode, sellAH: lv.sellAH, skipVendor: lv.skipVendor,
        skip: new Set(lv.skip[pid] || []), ahCut: cut(), useFavor: lv.useFavor, favorValue: favorEach() || 0,
      }, lvPrice));
    }
    return lv.cache.get(key);
  }
  const zoneName = z => (G.learn.zones[z] || '');
  const sideOk = s => !s || s === 'AH' || s.includes(lvFaction()[0]);
  function sourceLine(st) {
    const c = st.c, l = c.learn, at = ` · learnable at ${c.L}`;
    const differs = l.Lx ? ` <span class="tag warn" title="Naowh Forever says ${l.Lx[0]}, the game or Forever Profiteer says ${l.Lx[1]}; the plan uses ${c.L}">sources differ</span>` : '';
    if (c.acq.kind === 'start') return 'Known from the start';
    if (c.acq.kind === 'trainer') return `Trainer, ${money(c.acq.cost)}${c.L > 1 ? at : ''}${differs}`;
    const rname = `<button class="link" data-item="${l.ri}">${esc(itemName(l.ri))}</button>`;
    if (c.acq.kind === 'favor') {
      const vs = (l.v || []).filter(v => sideOk(v[1])).slice(0, 2).map(v => `${esc(v[0])} (${esc(zoneName(v[2]))} ${v[3]}, ${v[4]})`).join('; ');
      return `Recipe for <b>${c.acq.favor} Merchant's Favor</b>${l.fr ? `, needs ${STANDING[l.fr]}` : ''} (about ${money(c.acq.cost)} in crates) · ${rname}${at}${vs ? `<br><span class="muted">Sold by ${vs}</span>` : ''}`;
    }
    if (c.acq.kind === 'vendor') {
      const vs = (l.v || []).filter(v => sideOk(v[1])).slice(0, 3).map(v => `${esc(v[0])} (${esc(zoneName(v[2]))} ${v[3]}, ${v[4]})`).join('; ');
      return `Recipe from a vendor, ${money(c.acq.cost)} · ${rname}${at}${differs}${vs ? `<br><span class="muted">Sold by ${vs}</span>` : ''}`;
    }
    const origin = l.src === 'drop' ? (l.bo ? `drops from ${l.bo.slice(0, 2).map(b => esc(b[0])).join(', ')}` : l.wd ? `a world drop (level ${l.wd}+)` : 'a drop')
      : l.src === 'quest' ? (l.qu ? `quest reward: ${l.qu.slice(0, 2).map(q => esc(q[0])).join(', ')}` : 'a quest reward')
      : l.src === 'vendor' ? 'sold by vendors of the other faction' : '';
    return `Recipe from the auction house, ${money(c.acq.cost)} · ${rname}${at}${differs}${origin ? `<br><span class="muted">Otherwise ${origin}</span>` : ''}`;
  }
  function lvShopping(plan) {
    const list = new Map();
    for (const st of plan.steps) {
      for (const p of st.c.parts) shopping(p.id, p.n * st.crafts, list);
      if (st.acqCost && st.c.acq.kind === 'ah') { const x = list.get(st.c.learn.ri) || { id: st.c.learn.ri, n: 0, src: 'ah' }; x.n += 1; list.set(st.c.learn.ri, x); }
    }
    return list;
  }
  function zoneBar(c, a, b) {
    // colours of the skill range a..b for one recipe: orange, yellow, green, grey
    const w = Math.max(1, b - a), seg = (lo, hi) => Math.max(0, Math.min(b, hi) - Math.max(a, lo)) / w * 100;
    const green = Math.floor((c.y + c.g) / 2);
    const o = seg(-1e9, c.y), y = seg(c.y, green), g = seg(green, c.g);
    return `linear-gradient(90deg, var(--sk-o) 0 ${o}%, var(--sk-y) ${o}% ${o + y}%, var(--sk-g) ${o + y}% ${o + y + g}%, var(--sk-x) ${o + y + g}% 100%)`;
  }
  function viewProfessions() {
    if (!Object.keys(P).length) return `${hero('Professions', 'The cheapest way to level each profession from 1 to 300, from the recipes and the auction house on your realm, every hour.')}<p class="state">${priceError ? esc(priceError) : 'Loading prices…'}</p>`;
    return lv.prof ? viewGuide(lv.prof) : viewProfCards();
  }
  function lvFactionPicker() {
    if (state.faction === 'Alliance' || state.faction === 'Horde') return '';
    return `<div class="seg" role="group" aria-label="Your faction">${['Alliance', 'Horde'].map(f => `<button data-lv-faction="${f}" aria-pressed="${lv.charFaction === f}">${f}</button>`).join('')}</div>`;
  }
  function viewProfCards() {
    const cards = PROF_ORDER.map(pid => {
      const pl = lvPlan(pid, 1, 300);
      return `<a class="card prof-card" href="#/professions/${slugOf(pid)}">
        <h3>${esc(G.profs[pid])}</h3>
        <div class="prof-total">${money(pl.totals.total)}</div>
        <p class="sub">1–${pl.reached} · ≈ ${num(pl.totals.crafts)} crafts${pl.complete ? '' : ' · <span class="neg">no route past ' + pl.reached + '</span>'}</p>
        <span class="link">Leveling guide →</span></a>`;
    }).join('');
    return `${hero('Professions', 'The cheapest way to level each profession from 1 to 300, worked out from the recipes and the auction house on your realm every hour.')}
      <div class="bar">${lvFactionPicker()}<span class="muted">Recipes and vendors for ${esc(lvFaction())}. Totals take off what a vendor pays for what you make.</span></div>
      <div class="cards prof-cards">${cards}</div>
      <p class="note">${esc(G.learn.credit)}</p>`;
  }
  function viewGuide(pid) {
    const pl = lvPlan(pid, lv.from, lv.to);
    const T = pl.totals, name = G.profs[pid], sellWord = lv.sellAH ? 'Sells for' : 'Vendors for';
    const favTotal = [...new Map(pl.steps.map(st => [st.c.r.s, st.c.acq.favor || 0])).values()].reduce((a, b) => a + b, 0);
    const routeSeg = `<div class="seg" role="group" aria-label="Route">
      <button data-lv-mode="fast" aria-pressed="${lv.mode === 'fast'}" title="The fewest crafts and the least money">Fastest &amp; cheapest</button>
      <button data-lv-mode="profit" aria-pressed="${lv.mode === 'profit'}" title="Crafts extra where the results sell for more than they cost">Slower, more profit</button></div>`;
    const controls = `<div class="bar">${routeSeg}
      <label class="check">Skill <input type="number" class="qty" id="lvFrom" min="1" max="299" value="${lv.from}"> → <input type="number" class="qty" id="lvTo" min="2" max="300" value="${lv.to}"></label>
      ${lvFactionPicker()}</div>
      <div class="bar">
      <label class="check"><input type="checkbox" id="lvSellAH" ${lv.sellAH ? 'checked' : ''}> Count selling what I make on the auction house</label>
      <label class="check" title="Leave out recipes whose pattern you would have to buy from a vendor: only trainer recipes and patterns sold on the auction house"><input type="checkbox" id="lvSkipVendor" ${lv.skipVendor ? 'checked' : ''}> Skip vendor patterns (no trips to buy recipes)</label>
      <label class="check" title="Recipes the trade camps sell for Merchant's Favor. They need Favor from Waylaid Crates and sometimes a standing, so they are left out unless you tick this."><input type="checkbox" id="lvUseFavor" ${lv.useFavor ? 'checked' : ''}> Use Merchant's Favor recipes</label>
      <label class="check"><input type="checkbox" id="noCraft" ${state.noCraft ? 'checked' : ''}> Buy every material (don't craft them)</label></div>`;
    const tabs = `<nav class="subtabs" aria-label="Profession">${PROF_ORDER.map(p => `<a href="#/professions/${slugOf(p)}" aria-current="${p === pid ? 'page' : 'false'}">${esc(G.profs[p])}</a>`).join('')}</nav>`;
    const figs = `<div class="figures lv-figs">
      <div class="figure lv-total"><div class="k">${T.total < 0 ? 'Earns' : 'Total'}, skill ${pl.from}–${pl.reached}</div><div class="v">${money(Math.abs(T.total))}</div></div>
      <div class="figure"><div class="k">Materials</div><div class="v">${money(T.materials)}</div></div>
      <div class="figure"><div class="k">Recipes</div><div class="v">${money(T.recipes)}</div></div>
      <div class="figure"><div class="k">Training</div><div class="v">${money(T.training)}</div></div>
      <div class="figure"><div class="k">${sellWord}</div><div class="v">${money(T.resale)}</div></div>
      ${favTotal ? `<div class="figure"><div class="k">Merchant's Favor</div><div class="v">${num(favTotal)}</div></div>` : ''}
      <div class="figure"><div class="k">Crafts</div><div class="v">≈ ${num(T.crafts)}</div></div></div>`;
    const span = Math.max(1, pl.to - pl.from);
    const bar = `<div class="lv-bar" aria-hidden="true">${pl.steps.map(s => `<a href="#step-${s.from}" class="lv-seg" style="left:${(s.from - pl.from) / span * 100}%;width:${(s.to - s.from) / span * 100}%;background:${zoneBar(s.c, s.from, s.to)}" title="${s.from}–${s.to}: ${esc(s.c.r.n)}, about ${s.crafts} crafts"></a>`).join('')}
      ${pl.ranks.map(k => `<span class="lv-rank" style="left:${(k.skill - pl.from) / span * 100}%" title="${esc(k.name)} at ${k.skill}"></span>`).join('')}</div>
      <div class="lv-ticks"><span>${pl.from}</span>${pl.ranks.map(k => `<span style="left:${(k.skill - pl.from) / span * 100}%">${k.skill} · ${esc(k.name.split(' ')[0])}${k.cost ? ' ' + moneyText(k.cost) : ''}</span>`).join('')}<span class="end">${pl.to}</span></div>`;
    const rankRow = k => `<li class="lv-rankrow"><b>${k.skill}</b> Learn ${esc(k.name)}${k.cost ? ` · ${money(k.cost)}` : ''}${k.item ? ` · from the book ${esc(itemName(k.item))}` : ''}${k.quest ? ` · from the quest ${esc(k.quest)}` : ''}${k.level ? ` · character level ${k.level}` : ''} · <span class="muted">needed to go past ${k.prevCap}</span></li>`;
    const ranksLeft = pl.ranks.slice();
    const steps = pl.steps.map(st => {
      let pre = '';
      while (ranksLeft.length && ranksLeft[0].prevCap < st.to) pre += rankRow(ranksLeft.shift());
      const c = st.c, r = c.r;
      const mats = c.parts.map(p => `<li>${itemHtml(p.id, num(p.n * st.crafts))}<span class="muted"> · ${money(p.u.c)} each${p.u.src === 'vendor' ? ' (vendor)' : p.u.src === 'craft' ? ' (craft it)' : ''}</span></li>`).join('');
      return `${pre}<li class="lv-step" id="step-${st.from}">
        <div class="lv-range"><b>${st.from}</b><span>to ${st.to}</span></div>
        <div class="lv-body">
          <div class="lv-head">${r.o ? itemHtml(r.o) : `<span class="item"><span>${esc(r.n)}</span></span>`}${r.q > 1 ? `<span class="tag">makes ${r.q}</span>` : ''}<span class="lv-crafts">≈ ${num(st.crafts)} crafts</span>
            <button class="btn small" data-lv-skip="${r.s}">Skip this recipe</button></div>
          <p class="lv-src">${sourceLine(st)} · <span class="muted">grey at ${c.g}</span></p>
          <ul class="lv-mats">${mats}</ul>
        </div>
        <div class="lv-money"><div><span>Cost</span>${money(st.matCost + st.acqCost)}</div><div><span>${sellWord}</span>${money(st.resale)}</div><div><span>Net</span>${money(st.net + st.acqCost)}</div></div>
      </li>`;
    }).join('') + ranksLeft.map(rankRow).join('');
    const skipped = (lv.skip[pid] || []);
    const shop = lvShopping(pl);
    const shopRows = [...shop.values()].map(x => ({ ...x, b: buy(x.id) })).sort((a, b) => (b.b ? b.b.c * b.n : 0) - (a.b ? a.b.c * a.n : 0));
    const shopHtml = shopRows.length ? `<div class="tablewrap"><table><thead><tr><th>Item</th><th class="num">How many</th><th class="num">Each</th><th>Where</th><th class="num">Total</th></tr></thead><tbody>
      ${shopRows.map(x => `<tr><td class="name">${itemHtml(x.id)}</td><td class="num">${num(x.n)}</td><td class="num">${money(x.b && x.b.c)}</td><td>${x.b ? (x.b.src === 'vendor' ? 'vendor' : 'auction house') : '<span class="neg">not available</span>'}</td><td class="num">${money(x.b && x.b.c * x.n)}</td></tr>`).join('')}</tbody></table></div>` : '';
    return `${hero(`${esc(name)} leveling`, 'What to craft at each skill, what to buy and what it all costs, priced from your auction house every hour.')}
      ${tabs}${controls}
      ${pl.complete ? '' : `<p class="state err">No recipe you can get covers skill ${pl.reached} onwards with today's prices. Try "Count selling", allow vendor patterns, or check another auction house.</p>`}
      ${figs}
      ${skipped.length ? `<p class="note">Skipped: ${skipped.map(s => `<button class="link" data-lv-unskip="${s}">${esc((G.recipes.find(r => r.s === s) || {}).n || s)} ✕</button>`).join(', ')}</p>` : ''}
      <h2 class="tier">Leveling path <small>${pl.steps.length} steps · ${esc(lvFaction())} recipes and vendors</small></h2>
      ${bar}
      <ol class="lv-steps">${steps}</ol>
      <h2 class="tier">Shopping list <small>${shopRows.filter(x => x.b && x.b.src !== 'vendor').length} to buy on the auction house, ${shopRows.filter(x => x.b && x.b.src === 'vendor').length} from vendors</small></h2>
      <div class="bar"><button class="btn primary" data-copy="auctionator">Copy for Auctionator</button><button class="btn" data-copy="profiteer" title="For the Shopping Lists window of the Forever Profiteer addon: Import, paste, Import">Copy for Forever Profiteer</button><button class="btn" data-copy="text">Copy as text</button><button class="btn" id="lvToCart">+ Add to shopping list</button></div>
      ${shopHtml}
      <details class="panel lv-how"><summary><h3>How the plan is worked out</h3></summary>
        <p>Each recipe gives a skill point every craft below its yellow skill, then with a chance of (grey − skill) ÷ (grey − yellow), and nothing from grey on. A step's crafts are the expected number over its range, rounded up. The plan is the cheapest chain of steps from your skill to your target: each step pays for its recipe once and for its materials, minus what the results sell for to a vendor${lv.sellAH ? ' or on the auction house (the lower of the lowest listing and the median, less the 5% cut), whichever pays more' : ''}.</p>
        <p>${lv.mode === 'fast' ? `"Fastest &amp; cheapest" counts every craft as ${window.ForeverLeveling.TIME_COST} copper of your time and never as a profit, so it avoids long stretches of low-chance crafting.` : `"Slower, more profit" counts what each craft earns, so it keeps crafting recipes that sell for more than they cost, as long as the skill-up chance stays at ${Math.round(window.ForeverLeveling.PROFIT_MIN_CHANCE * 100)}% or more. Whether the auction house buys that many is up to the market.`} Materials are bought at the market price, from a vendor where that is cheaper${state.noCraft ? '' : ', or crafted where that is cheaper still'}. Recipes come from a trainer, a vendor of your faction or the auction house, whichever is cheapest; specialization recipes and those with a cooldown are left out. Ranks are trained when the cap needs them.</p>
        <p>${esc(G.learn.credit)} Trainer prices can be lower with reputation.</p>
      </details>`;
  }
  function lvClick(t) {
    const el = sel => t.closest(sel);
    let b;
    const drop = () => { lv.cache.clear(); render(); };
    if ((b = el('[data-lv-mode]'))) { lv.mode = b.dataset.lvMode; store.set('lv.mode', lv.mode); render(); return true; }
    if ((b = el('[data-lv-faction]'))) { lv.charFaction = b.dataset.lvFaction; store.set('lv.faction', lv.charFaction); render(); return true; }
    if ((b = el('[data-lv-skip]'))) { const s = +b.dataset.lvSkip; (lv.skip[lv.prof] = lv.skip[lv.prof] || []).push(s); store.set('lv.skip', lv.skip); drop(); return true; }
    if ((b = el('[data-lv-unskip]'))) { const s = +b.dataset.lvUnskip; lv.skip[lv.prof] = (lv.skip[lv.prof] || []).filter(x => x !== s); store.set('lv.skip', lv.skip); drop(); return true; }
    if (t.id === 'lvToCart') { const pl = lvPlan(lv.prof, lv.from, lv.to); addToCart(lvShopping(pl), `${G.profs[lv.prof]} ${pl.from}–${pl.reached}`); return true; }
    if ((b = el('[data-copy]')) && lv.prof) {
      const pl = lvPlan(lv.prof, lv.from, lv.to), list = lvShopping(pl);
      for (const x of list.values()) { const u = buy(x.id); x.src = u ? u.src : 'none'; }
      const s = listStrings(`${G.profs[lv.prof]} ${pl.from}-${pl.reached}`, list);
      copy(s[copyKind(b)], COPY_LABEL[copyKind(b)]);
      return true;
    }
    return false;
  }
  function lvInput(t) {
    if (t.id !== 'lvFrom' && t.id !== 'lvTo') return false;
    clearTimeout(lvInput.timer);
    lvInput.timer = setTimeout(() => {
      const f = Math.max(1, Math.min(299, Math.floor(+$('#lvFrom').value || 1)));
      const to = Math.max(f + 1, Math.min(300, Math.floor(+$('#lvTo').value || 300)));
      lv.from = f; lv.to = to;
      history.replaceState(null, '', `#/professions/${slugOf(lv.prof)}${f > 1 || to < 300 ? `?from=${f}&to=${to}` : ''}`);
      render();
    }, 500);
    return true;
  }

  // ----- crafting -----
  const SLOTS = { head: [1], neck: [2], shoulder: [3], shirt: [4], chest: [5, 20], waist: [6], legs: [7], feet: [8], wrist: [9], hands: [10], finger: [11], trinket: [12], back: [16], 'one-hand': [13, 21, 22], 'two-hand': [17], shield: [14], 'off-hand': [23], ranged: [15, 25, 26], bag: [18], tabard: [19] };
  const SLOT_NAMES = { head: 'Head', neck: 'Neck', shoulder: 'Shoulder', shirt: 'Shirt', chest: 'Chest', waist: 'Waist', legs: 'Legs', feet: 'Feet', wrist: 'Wrist', hands: 'Hands', finger: 'Finger', trinket: 'Trinket', back: 'Back', 'one-hand': 'One-hand', 'two-hand': 'Two-hand', shield: 'Shield', 'off-hand': 'Held in off-hand', ranged: 'Ranged', bag: 'Bag', tabard: 'Tabard' };
  function learnText(r) {
    const l = G.learn.recipes[r.s];
    if (!l) return '<span class="muted">Not listed as a WoW Forever recipe.</span>';
    const at = l.L > 1 ? ` at skill ${l.L}` : '';
    if (l.src === 'start') return 'Known as soon as you learn the profession.';
    if (l.src === 'trainer' || l.src === 'teacher') return `From a trainer${at}, ${money(l.tc || 0)}${l.tf && l.tf !== 'AH' ? ` (${l.tf === 'A' ? 'Alliance' : 'Horde'} only)` : ''}${l.tn ? `: ${l.tn.map(t => `${esc(t[0])} (${esc(G.learn.zones[t[2]] || '')})`).join(', ')}` : ''}.${l.spec ? ' Needs the specialization.' : ''}`;
    const rn = l.ri ? `<button class="link" data-item="${l.ri}">${esc(itemName(l.ri))}</button>` : 'its recipe';
    const parts = [];
    if (l.v && l.v.length) parts.push(`sold by ${l.v.slice(0, 4).map(v => `${esc(v[0])} (${esc(G.learn.zones[v[2]] || '')}${v[1] === 'AH' ? '' : `, ${v[1] === 'A' ? 'Alliance' : 'Horde'}`})`).join(', ')} for ${l.fv ? `${l.fv} Merchant's Favor${l.fr ? ` (needs ${STANDING[l.fr]})` : ''}` : money(l.rp || 0)}`);
    if (l.bo) parts.push(`drops from ${l.bo.slice(0, 3).map(b => esc(b[0])).join(', ')}`);
    else if (l.wd) parts.push(`a world drop from level ${l.wd}`);
    if (l.qu) parts.push(`quest reward: ${l.qu.slice(0, 2).map(q => esc(q[0])).join(', ')}`);
    const ah = l.ri != null ? ahMin(l.ri) : null;
    if (ah != null) parts.push(`on the auction house now for ${money(ah)}`);
    return `Learned from ${rn}${at}${parts.length ? ': ' + parts.join('; ') : ''}.${l.spec ? ' Needs the specialization.' : ''}`;
  }
  function craftRows() {
    const q = state.q.trim().toLowerCase();
    const rows = [];
    for (const r of G.recipes) {
      if (state.prof && r.p !== state.prof) continue;
      if (q && !r.n.toLowerCase().includes(q)) continue;
      if (state.forever && !G.learn.recipes[r.s]) continue;
      const it = r.o ? G.items[r.o] || [] : [];
      if (state.slot && !(SLOTS[state.slot] || []).includes(it[8])) continue;
      if (state.lvlMin !== '' && (it[7] || 0) < +state.lvlMin) continue;
      if (state.lvlMax !== '' && (it[7] || 0) > +state.lvlMax) continue;
      const rc = recipeCost(r, new Set(r.o ? [r.o] : []));
      const cost = rc.cost == null ? null : rc.cost / r.q;
      const ah = r.o ? ahMarket(r.o) : null;
      const min = r.o ? ahMin(r.o) : null;
      if (state.priced && (cost == null || (r.o && ah == null))) continue;
      rows.push({
        r, rc, name: r.n, y: r.y, cost, ah, sold: r.o ? soldPerDay(r.o) : null,
        diff: cost != null && ah != null ? ah - cost : null,
        profit: cost != null && min != null ? min * (1 - cut()) - cost : null,
      });
    }
    return sortRows(rows, state.sort.craft);
  }
  function viewCraft() {
    const rows = craftRows();
    const chips = [[0, 'All professions'], ...Object.entries(G.profs).map(([id, n]) => [+id, n]).sort((a, b) => a[1].localeCompare(b[1]))]
      .map(([id, n]) => `<button class="pill" data-prof="${id}" aria-pressed="${state.prof === id}">${esc(n)}</button>`).join('');
    const body = rows.slice(0, state.limit).map(x => {
      const r = x.r;
      const verdict = x.cost == null ? `<span class="muted">Missing: ${esc(x.rc.missing.slice(0, 2).map(itemName).join(', '))}</span>`
        : !r.o ? '<span class="muted">Enchant</span>'
        : x.ah == null ? '<span class="muted">Not on the AH</span>'
        : x.diff > 0 ? `<span class="pos">Craft</span> <span class="muted">saves</span> ${money(x.diff)}`
        : `<span class="neg">Buy</span> <span class="muted">saves</span> ${money(-x.diff)}`;
      const open = state.open === r.s;
      return `<tr class="row${open ? ' open' : ''}" data-open="${r.s}" tabindex="0" aria-expanded="${open}">
        <td class="name">${r.o ? itemHtml(r.o) : `<span class="item"><span>${esc(r.n)}</span></span>`}${r.q > 1 ? `<span class="tag">makes ${r.q}</span>` : ''}${r.cd ? '<span class="tag warn">cooldown</span>' : ''}<span class="tag">${esc(G.profs[r.p])}</span></td>
        <td class="skill num"><span class="y">${r.y}</span> <span class="gr">${r.g}</span></td>
        <td class="num">${money(x.cost)}</td>
        <td class="num">${r.o ? money(x.ah) : NA}</td>
        <td>${verdict}</td>
        <td class="num">${x.profit == null ? NA : `<span class="${x.profit > 0 ? 'pos' : 'neg'}">${money(x.profit)}</span>`}</td>
        <td class="num">${fmtSold(x.sold)}</td>
      </tr>${open ? craftDetail(x) : ''}`;
    }).join('');
    return `${hero('Crafting prices', 'Is it cheaper to craft it or buy it? Every material, priced from your auction house, ready to copy into Auctionator.')}
      <div class="pills" role="group" aria-label="Profession">${chips}</div>
      <div class="bar">
        <input type="search" id="q" class="grow" placeholder="Search recipes, like Major Healing Potion (press /)" value="${esc(state.q)}" aria-label="Search recipes">
        <label class="check"><input type="checkbox" id="priced" ${state.priced ? 'checked' : ''}> Only recipes with prices</label>
        <label class="check"><input type="checkbox" id="noCraft" ${state.noCraft ? 'checked' : ''}> I don't craft materials</label>
      </div>
      <details class="lv-filter"${state.slot || state.lvlMin !== '' || state.lvlMax !== '' || !state.forever ? ' open' : ''}><summary>Filter by level &amp; gear slot <span class="muted">optional</span></summary>
        <div class="bar">
          <label class="field"><span>Gear slot</span><select id="slot"><option value="">Any</option>${Object.entries(SLOT_NAMES).map(([k, n]) => `<option value="${k}"${state.slot === k ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
          <label class="field"><span>Required level</span><span><input type="number" class="qty" id="lvlMin" min="0" max="60" placeholder="from" value="${esc(state.lvlMin)}"> – <input type="number" class="qty" id="lvlMax" min="0" max="60" placeholder="to" value="${esc(state.lvlMax)}"></span></label>
          <label class="check"><input type="checkbox" id="forever" ${state.forever ? 'checked' : ''}> Only recipes in WoW Forever</label>
        </div></details>
      <p class="note">${num(rows.length)} of ${num(state.forever ? Object.keys(G.learn.recipes).length : G.recipes.length)} recipes. Skill shows where the recipe turns yellow and grey. Prices are per item made; "AH price" is the market price and profit uses the lowest listing after a 5% cut.</p>
      ${rows.length ? `<div class="tablewrap"><table>
        <thead><tr>${th('craft', 'name', 'Recipe')}${th('craft', 'y', 'Skill', 1)}${th('craft', 'cost', 'Craft cost', 1)}${th('craft', 'ah', 'AH price', 1)}${th('craft', 'diff', 'Cheaper to')}${th('craft', 'profit', 'Profit if sold', 1)}${th('craft', 'sold', 'Sold / day', 1)}</tr></thead>
        <tbody>${body}</tbody></table></div>
        ${rows.length > state.limit ? `<button class="btn more" id="more">Show ${Math.min(PAGE, rows.length - state.limit)} more of ${num(rows.length - state.limit)}</button>` : ''}`
        : `<p class="state">No recipes match. ${state.priced ? 'Untick "Only recipes with prices" to see recipes without auction data.' : 'Try a different search.'}</p>`}`;
  }
  function craftDetail(x) {
    const r = x.r, n = Math.max(1, state.crafts | 0);
    const rowsHtml = x.rc.parts.map(p => `<tr>
      <td class="name">${itemHtml(p.id)}${srcTag(p.u)}</td>
      <td class="num">${num(p.n * n)}</td>
      <td class="num">${money(p.u && p.u.c)}</td>
      <td class="num">${money(p.u && p.u.c * p.n * n)}</td></tr>`).join('');
    const extra = r.o && P[r.o] ? `<p class="note">On the AH now: ${num(ahQty(r.o))} for sale, lowest ${money(ahMin(r.o))}, market ${money(ahMarket(r.o))}.</p>` : '';
    return `<tr class="detail"><td colspan="7"><div class="detail-grid">
      <div><table>
        <thead><tr><th>Material</th><th class="num">Need</th><th class="num">Each</th><th class="num">Total</th></tr></thead>
        <tbody>${rowsHtml}<tr class="total"><td>${n} craft${n > 1 ? 's' : ''}, makes ${num(r.q * n)}</td><td></td><td></td><td class="num">${money(x.rc.cost == null ? null : x.rc.cost * n)}</td></tr></tbody>
      </table>${extra}
      <p class="note">Materials tagged "craft" are cheaper to make yourself; the shopping list replaces them with their own materials.</p>
      <p class="note"><b>Where to learn it:</b> ${learnText(r)}</p>
      ${r.o ? deHtml(r.o) + chartHtml(r.o) : ''}</div>
      <div class="side">
        <label>Number of crafts <input type="number" id="crafts" min="1" max="10000" value="${n}"></label>
        <button class="btn primary" data-copy="auctionator">Copy for Auctionator</button><button class="btn" data-copy="profiteer" title="For the Shopping Lists window of the Forever Profiteer addon: Import, paste, Import">Copy for Forever Profiteer</button>
        <button class="btn" data-copy="text">Copy as text</button>
        <button class="btn" data-cart-recipe="${r.s}">+ Add to shopping list</button>
      </div></div></td></tr>`;
  }

  // ----- crates and writs -----
  function crateRows() {
    return G.crates.crates.map(c => {
      const rw = G.crates.rewards[c.t] || { fav: [0, 0], money: [0, 0], sure: [] };
      const opts = c.f.map(([n, id]) => { const u = unit(id); return { n, id, u, total: u ? u.c * n : null }; })
        .sort((a, b) => (a.total == null) - (b.total == null) || a.total - b.total);
      const best = opts[0] && opts[0].total != null ? opts[0] : null;
      const fav = rw.fav[c.q - 1], coin = rw.money[c.q - 1];
      const cratePrice = ahMin(c.id);
      const total = best ? best.total + (cratePrice || 0) : null;
      return { c, opts, best, fav, coin, cratePrice, total, sure: !!(rw.sure && rw.sure[c.q - 1]), perFav: total != null && fav ? (total - coin) / fav : null };
    });
  }
  function writRows() {
    return G.writs.map(w => {
      const u = unit(w.item);
      const itemCost = u ? u.c * w.q : null;
      const writPrice = ahMin(w.id);
      const net = itemCost == null ? null : itemCost + (state.withWrit ? (writPrice || 0) : 0);
      return { w, u, name: w.n, rep: w.rep, lvl: (info(w.id) || [])[7] || 0, itemCost, writPrice, net, perRep: net != null ? net / w.rep : null };
    });
  }
  function repPlan(writs) {
    const picked = [];
    let rep = 0, cost = 0;
    if (state.repTarget > 0) {
      for (const x of writs.filter(x => x.perRep != null && x.lvl <= state.charLevel).sort((a, b) => a.perRep - b.perRep)) {
        if (rep >= state.repTarget) break;
        picked.push(x); rep += x.rep; cost += x.net;
      }
    }
    return { picked, rep, cost };
  }
  function viewCrates() {
    const n = Object.keys(state.cart).length;
    const subs = [['crates', 'Crates'], ['writs', 'Writs'], ['rep', 'Rep planner'], ['favor', 'Favor shop'], ['list', `Shopping list${n ? ` (${n})` : ''}`]];
    const tabs = `<nav class="subtabs" aria-label="Crates and writs">${subs.map(([k, l]) => `<a href="#/crates/${k}" aria-current="${state.sub === k ? 'page' : 'false'}">${l}</a>`).join('')}</nav>`;
    const noCraft = `<label class="check"><input type="checkbox" id="noCraft" ${state.noCraft ? 'checked' : ''}> I don't craft: price everything as bought (no crafted materials)</label>`;
    const withWrit = label => `<label class="check"><input type="checkbox" id="withWrit" ${state.withWrit ? 'checked' : ''}> ${label}</label>`;
    let body;
    if (state.sub === 'crates') {
      const crates = crateRows();
      const tiers = [...new Set(G.crates.crates.map(c => c.t))];
      const best = crates.filter(x => x.perFav != null).sort((a, b) => a.perFav - b.perFav)[0];
      body = `<div class="bar">${noCraft}</div>
        <p class="note">Read a Waylaid Crate's label to see which crate it is, then fill it with any one bundle. Total is the crate on the auction house plus its cheapest bundle, each material bought or crafted, whichever costs less.${best ? ` The cheapest Merchant's Favor right now is ${money(best.perFav)} each, from ${esc(best.c.n)}.` : ''}</p>
        ${tiers.map(t => {
          const list = crates.filter(x => x.c.t === t).sort((a, b) => (a.total == null) - (b.total == null) || a.total - b.total);
          return `<h2 class="tier">${esc(t)} <small>level ${Math.min(...list.map(x => x.c.lvl))}+ · ${list.length} crates, cheapest first</small></h2>
          <div class="cards">${list.map(x => `<article class="card">
            <header><h3>${itemHtml(x.c.id).replace('Waylaid Crate: ', '')}</h3><div class="total"><span>Total</span>${money(x.total)}</div><button class="btn small" data-cart-crate="${x.c.id}"${x.best ? '' : ' disabled'}>+ list</button></header>
            <p class="sub">Crate ${money(x.cratePrice)} + cheapest mats ${money(x.best && x.best.total)} · ${x.sure ? '' : '~'}${x.fav} Favor${x.perFav != null ? ` at ${money(x.perFav)} each` : ''}</p>
            <ul class="opts">${x.opts.map((o, i) => `<li class="${i === 0 && o.total != null ? 'best' : ''}">${itemHtml(o.id, o.n)}${srcTag(o.u)}${i === 0 && o.total != null ? '<span class="cheapest">✓ Cheapest</span>' : ''}<span class="cost">${money(o.total)}</span></li>`).join('')}</ul>
          </article>`).join('')}</div>`;
        }).join('')}
        <p class="note">Favor amounts are from in-game turn-ins; ones marked ~ are not confirmed yet. The price per Favor takes off the coin the turn-in pays.</p>`;
    } else if (state.sub === 'writs') {
      const writs = sortRows(writRows(), state.sort.writs);
      body = `<div class="bar">${noCraft}${withWrit('Add the price of buying the writ on the AH')}</div>
        <div class="tablewrap"><table>
        <thead><tr>${th('writs', 'name', 'Item to hand in')}<th>Tier</th>${th('writs', 'lvl', 'Level', 1)}${th('writs', 'itemCost', 'Item cost', 1)}${th('writs', 'writPrice', 'Writ on AH', 1)}${th('writs', 'rep', 'Rep', 1)}${th('writs', 'perRep', 'Cost per rep', 1)}</tr></thead>
        <tbody>${writs.map(x => `<tr><td class="name">${itemHtml(x.w.item, x.w.q > 1 ? x.w.q : null)}${srcTag(x.u)}</td><td>${TIERS[x.rep] || ''}</td><td class="num">${x.lvl > 1 ? x.lvl : ''}</td>
          <td class="num">${money(x.itemCost)}</td><td class="num">${money(x.writPrice)}</td><td class="num">${x.rep}</td><td class="num">${money(x.perRep)}</td></tr>`).join('')}</tbody></table></div>
        <p class="note">Item cost is the cheaper of buying the item or crafting it. Since the 8 December hotfix each order can be done once per character, and gives 175, 225 or 300 reputation by tier (was 75, 125, 200). "Level" is the level the writ needs. The coin pouch, up to 1g, 2g 50s or 6g by tier, is not counted.</p>`;
    } else if (state.sub === 'rep') {
      const plan = repPlan(writRows());
      const cheapFav = crateRows().filter(x => x.perFav != null).sort((a, b) => a.perFav - b.perFav)[0];
      body = `<div class="bar">
          <label class="field"><span>Reputation needed</span><input type="number" id="repTarget" min="0" max="100000" step="25" value="${state.repTarget || ''}" placeholder="e.g. 3000"></label>
          <label class="field"><span>Your level</span><input type="number" id="charLevel" min="1" max="60" step="1" value="${state.charLevel}"></label>
          ${withWrit('Add the price of buying each writ on the AH')}
        </div>
        <p class="callout">Two one-time quests give 7,000 reputation on their own: <b>You're Hired!</b> (3,000 reputation and 25 Favor), then <b>Special Deliveries</b> for handing in 3 writs (4,000 reputation and 30 Favor). Take them off your target if you haven't done them.</p>
        <div class="figures">
          <div class="figure"><div class="k">Cheapest plan</div><div class="v">${state.repTarget > 0 ? (plan.picked.length ? money(plan.cost) : 'n/a') : 'Set a target'}</div><div class="s">${plan.picked.length ? `${plan.picked.length} writs for ${num(plan.rep)} rep${plan.rep < state.repTarget ? ' (not enough priced writs)' : ''}` : 'the cheapest writs first, each order once per character'}</div></div>
          <div class="figure"><div class="k">Average</div><div class="v">${plan.picked.length ? money(plan.cost / plan.rep) + ' per rep' : 'n/a'}</div><div class="s">across the plan</div></div>
          <div class="figure"><div class="k">Forged Delivery Receipt</div><div class="v">${cheapFav ? money(cheapFav.perFav * 30) + ' per 100 rep' : 'n/a'}</div><div class="s">15 Favor for 50 rep, plus an empty crate</div></div>
        </div>
        ${plan.picked.length ? `<div class="tablewrap"><table><thead><tr><th>Writ</th><th>Tier</th><th class="num">Cost</th><th class="num">Rep</th><th class="num">Cost per rep</th></tr></thead>
          <tbody>${plan.picked.map(x => `<tr><td class="name">${itemHtml(x.w.item, x.w.q > 1 ? x.w.q : null)}${srcTag(x.u)}</td><td>${TIERS[x.rep] || ''}</td><td class="num">${money(x.net)}</td><td class="num">${x.rep}</td><td class="num">${money(x.perRep)}</td></tr>`).join('')}
          <tr class="total"><td>Total</td><td></td><td class="num">${money(plan.cost)}</td><td class="num">${num(plan.rep)}</td><td></td></tr></tbody></table></div>
          <div class="bar"><button class="btn" id="planToCart">+ Add the plan's items to the shopping list</button></div>` : '<p class="state">Enter how much reputation you need to see the cheapest writs to hand in.</p>'}`;
    } else if (state.sub === 'favor') {
      body = viewFavor();
    } else {
      body = viewCart();
    }
    return `${hero('Crates, Writs &amp; Favor', "Fill Waylaid Crates and Craftsman's Writs the cheapest way, plan your supply reputation, see what Merchant's Favor buys, and keep one shopping list for the auction house.")}${tabs}${body}`;
  }
  function viewCart() {
    const rows = Object.entries(state.cart).map(([id, n]) => ({ id: +id, n, b: buy(+id) })).sort((a, b) => itemName(a.id).localeCompare(itemName(b.id)));
    if (!rows.length) return '<p class="state">Your shopping list is empty. Add crates, recipes or items with the "+ list" buttons.</p>';
    let total = 0;
    const body = rows.map(r => {
      if (r.b) total += r.b.c * r.n;
      return `<tr><td class="name">${itemHtml(r.id)}${r.b && r.b.src === 'vendor' ? '<span class="tag">vendor</span>' : ''}</td>
        <td class="num"><input class="qty" type="number" min="1" max="99999" value="${r.n}" data-cart-qty="${r.id}" id="cq${r.id}" aria-label="Amount of ${esc(itemName(r.id))}"></td>
        <td class="num">${money(r.b && r.b.c)}</td><td class="num">${money(r.b && r.b.c * r.n)}</td>
        <td class="num"><button class="btn small" data-cart-remove="${r.id}" aria-label="Remove ${esc(itemName(r.id))}">✕</button></td></tr>`;
    }).join('');
    return `<div class="tablewrap"><table><thead><tr><th>Item</th><th class="num">Amount</th><th class="num">Each</th><th class="num">Total</th><th></th></tr></thead>
      <tbody>${body}<tr class="total"><td>Total</td><td></td><td></td><td class="num">${money(total)}</td><td></td></tr></tbody></table></div>
      <div class="bar"><button class="btn primary" data-copy="auctionator">Copy for Auctionator</button><button class="btn" data-copy="profiteer" title="For the Shopping Lists window of the Forever Profiteer addon: Import, paste, Import">Copy for Forever Profiteer</button><button class="btn" data-copy="text">Copy as text</button><button class="btn" id="cartClear">Clear the list</button></div>
      <p class="note">Saved in this browser. Prices are the market price on the selected auction house, or the vendor price where a vendor is cheaper.</p>`;
  }

  // ----- raid consumables -----
  let PL = null;           // planner logic over G.consumables
  let EFFECTS = {};        // item id -> Blizzard's tooltip text
  const cz = {
    raid: store.get('cz.raid', 'hyjal'),
    spec: store.get('cz.spec', 'warrior-dps'),
    view: 'planner',
    prefs: store.get('cz.prefs', { flask: true, hours: {} }),
    swap: null,
    add: '',
  };
  const czPrice = id => ahMin(id);
  const czKey = () => `cz.v1.${cz.spec}.${cz.raid}`;
  const czDefault = tier => PL.lines(PL.spec(cz.spec), PL.raid(cz.raid), tier).map(l => ({ ...l, qty: null }));
  function czLoad() {
    const s = store.get(czKey(), null);
    const ok = s && Array.isArray(s.lines) && s.lines.length && s.lines.every(l => l && PL.item(l.id) && ['time', 'boss', 'fixed'].includes(l.per));
    const tier = ok && s.tier === 'budget' ? 'budget' : 'bis';
    return ok ? { lines: s.lines, preset: ['min', 'wipes', 'prog'].includes(s.preset) ? s.preset : 'min', tier } : { lines: czDefault('bis'), preset: 'min', tier: 'bis' };
  }
  function czSave(lines, preset, tier) { store.set(czKey(), { lines, preset, tier }); }
  function czHours() {
    const h = cz.prefs.hours[cz.raid];
    return typeof h === 'number' && h > 0 && h <= 12 ? h : PL.raid(cz.raid).hours;
  }
  function czRows() {
    const s = czLoad(), rd = PL.raid(cz.raid);
    return { ...s, rd, sp: PL.spec(cz.spec), hours: czHours(), rows: PL.priced(s.lines, rd, czHours(), cz.prefs.flask, s.preset, czPrice) };
  }
  const czTitle = sp => (sp.name === 'All specs' ? sp.cls : `${sp.name} ${sp.cls}`);
  // Blizzard's item texts can lag behind a hotfix. When a text names one duration and the game data
  // (which has the hotfix) says another, show the game's.
  const DUR = /(\d+) ?(sec|min|hrs?|hours?)\b/gi;
  const durMin = (n, unit) => /^s/i.test(unit) ? n / 60 : /^m/i.test(unit) ? +n : n * 60;
  const durText = m => m % 60 ? `${m} min` : m === 60 ? '1 hour' : `${m / 60} hrs`;
  function czEffect(id) {
    let t = (EFFECTS[id] || '').replace(/^(Use|Equip|Chance on hit):\s*/i, '').replace(/\s*\(\d+ (Sec|Min|Hrs?|Hour) Cooldown\)/gi, '').trim();
    const row = G && G.consumables.catalog.find(r => r[0] === +id);
    const lasts = row && (row[2] === 'elixir' || row[2] === 'flask') ? row[4] : 0;
    if (lasts) {
      const found = [...t.matchAll(DUR)];
      const mins = found.map(f => durMin(+f[1], f[2]));
      // the buff is the longest duration in the text (a shorter one is a side effect, like Gift of Arthas's disease)
      const k = mins.indexOf(Math.max(...mins));
      if (found.length && !mins.includes(lasts)) t = t.slice(0, found[k].index) + durText(lasts) + t.slice(found[k].index + found[k][0].length);
    }
    return t;
  }
  function czStrings(title, rows) {
    const clean = s => s.replace(/[\^"]/g, '').trim();
    const on = rows.filter(r => r.qty > 0);
    return {
      auctionator: [clean(title) || 'Raid consumables', ...on.map(r => `"${clean(itemName(r.id))}";;;;;;;;;;;#;;${r.qty}`)].join('^'),
      profiteer: [`# ${title.replace(/\s+/g, ' ')}`, ...on.map(r => `${r.id};${r.qty}`)].join('\n'),
      text: [title, ...on.map(r => `${r.qty} × ${itemName(r.id)}${r.each != null ? ` (${moneyText(r.cost)})` : ' (none listed)'}`), `Total: ${moneyText(PL.total(rows))}`].join('\n'),
    };
  }
  function viewConsum() {
    const C = G.consumables;
    const tabs = `<nav class="subtabs" aria-label="Raid consumables"><a href="#/consumables" aria-current="${cz.view === 'planner' ? 'page' : 'false'}">Planner</a><a href="#/consumables/cheatsheet" aria-current="${cz.view === 'cheatsheet' ? 'page' : 'false'}">Cheatsheet</a></nav>`;
    const head = `${hero('Raid consumables', "The S-tier picks and budget swaps for every class and spec, and what a raid night costs at today's auction house prices. Plan a night from the cheatsheet, then change any amount, swap an item, or add your own.")}${tabs}
      <p class="note">Prices are the lowest listing now on the selected auction house. An item with nothing listed shows "none listed" and is left out of the totals.</p>`;
    const credit = `<p class="note">${esc(C.source)} Effects are Blizzard's own tooltip text. Raid sizes and opening dates are Blizzard's; how long a night takes is an estimate until guilds clear the new raids.</p>`;
    return head + (cz.view === 'cheatsheet' ? czSheet() : czPlanner()) + credit;
  }
  function czPlanner() {
    const C = G.consumables, { lines, preset, tier, rd, sp, hours, rows } = czRows();
    const flask = cz.prefs.flask;
    const opens = r => (r.opens && Date.parse(`${r.opens}T00:00:00Z`) > Date.now() ? ` · Opens ${new Date(`${r.opens}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : '');
    const raids = `<div class="cz-raids">${C.raids.map(r => `<button class="cz-raid" data-cz-raid="${r.key}" aria-pressed="${r.key === rd.key}"><span>${esc(r.name)}</span><small>${r.size} players · ${r.bosses} boss${r.bosses > 1 ? 'es' : ''}${opens(r)}</small></button>`).join('')}</div>`;
    const night = `<div class="bar cz-night">
      <label class="check">Night length <input type="number" id="czHours" class="qty" min="0.5" max="12" step="0.5" value="${hours}"> hours</label>
      <span class="muted">${rd.bosses} boss fight${rd.bosses > 1 ? 's' : ''}</span>
      <label class="check"><input type="checkbox" id="czFlask" ${flask ? 'checked' : ''}> Count the flask</label></div>`;
    const classes = `<div class="cz-classes">${Object.keys(C.classes).map(cls => `<div class="cz-class" style="--cc:${C.classes[cls]}"><div class="cz-cname">${esc(cls)}</div>${C.specs.filter(s => s.cls === cls).map(s =>
      `<button class="cz-spec" data-cz-spec="${s.key}" aria-pressed="${s.key === sp.key}"><img alt="" loading="lazy" onerror="this.style.visibility='hidden'" src="https://render.worldofwarcraft.com/eu/icons/56/${s.icon}.jpg"><span>${esc(s.name)}</span>${money(PL.specCost(s, rd, hours, flask, czPrice, tier))}</button>`).join('')}</div>`).join('')}</div>`;
    const custom = lines.some(l => l.qty != null) || JSON.stringify(lines.map(l => l.id)) !== JSON.stringify(czDefault(tier).map(l => l.id));
    const tierName = tier === 'bis' ? 'S-tier' : 'budget';
    const body = lines.map((l, i) => {
      const it = PL.item(l.id), r = rows[i], base = PL.qty({ ...l, qty: null }, rd, hours, flask, preset), fx = czEffect(l.id);
      let menu = '';
      if (cz.swap === i) {
        menu = `<div class="cz-menu"><div class="cz-mh">Swap ${esc(it.name)} for…</div><ul>${PL.swaps(l.id, sp, czPrice).map(o => {
          const q = PL.qty(PL.swapLine(l, o.id), rd, hours, flask, preset), p = czPrice(o.id);
          return `<li><button data-cz-swapto="${i}:${o.id}">${itemHtml(o.id)}<span class="num">${p != null ? `${q} × ${money(p)} <small>${money(q * p)} a night</small>` : '<small>none listed</small>'}</span></button></li>`;
        }).join('')}<li><button data-cz-remove="${i}"><span>Skip it</span><span class="num muted">${r.cost ? `saves ${money(r.cost)}` : ''}</span></button></li></ul></div>`;
      }
      return `<tr class="${r.qty === 0 ? 'cz-off' : ''}">
        <td class="name"><div class="cz-item">${itemHtml(l.id)}<span class="cz-fx">${fx ? esc(fx) + ' · ' : ''}${PL.cadence(l)}</span></div>${menu}</td>
        <td class="cz-q"><span class="cz-stp"><button data-cz-step="${i}:-1" aria-label="One less ${esc(it.name)}">−</button><input type="number" min="0" max="999" value="${r.qty}" id="czq${i}" data-cz-qty="${i}" aria-label="${esc(it.name)} per night"><button data-cz-step="${i}:1" aria-label="One more ${esc(it.name)}">+</button></span>${l.qty != null && l.qty !== base ? `<small class="cz-was">${base ? `bare minimum ${base}` : 'optional'}</small>` : ''}</td>
        <td class="num">${r.each != null ? money(r.each) : '<span class="muted">none listed</span>'}</td>
        <td class="num">${r.each == null ? '<span class="muted">not on the AH</span>' : r.qty ? money(r.cost) : '<span class="muted">optional</span>'}</td>
        <td class="cz-act"><button class="btn small" data-cz-swap="${i}" aria-expanded="${cz.swap === i}">Swap ▾</button><button class="btn small" data-cz-remove="${i}" aria-label="Remove ${esc(it.name)}">✕</button></td></tr>`;
    }).join('');
    const q = cz.add.trim().toLowerCase();
    const found = q ? C.catalog.map(c => PL.item(c[0])).filter(x => !lines.some(l => l.id === x.id) && (x.name.toLowerCase().includes(q) || czEffect(x.id).toLowerCase().includes(q))) : [];
    const addRow = `<tr class="cz-add"><td colspan="5"><label class="check">＋ Add a consumable <input type="search" id="czAdd" placeholder="Search potions, elixirs, food…" value="${esc(cz.add)}"></label>
      ${q ? `<ul class="cz-found">${found.slice(0, 8).map(x => `<li><button data-cz-add="${x.id}">${itemHtml(x.id)}<span class="num">${czPrice(x.id) != null ? money(czPrice(x.id)) : '<small class="muted">none listed</small>'}</span></button></li>`).join('') || '<li class="muted">Nothing else matches.</li>'}</ul>` : ''}</td></tr>`;
    const total = PL.total(rows), whole = PL.wholeRaid(rd, hours, flask, czPrice, tier);
    const shop = rows.filter(r => r.qty > 0);
    return `${raids}${night}${classes}
      <div class="cz-cols">
        <section class="panel cz-main">
          <h2 class="cz-title" style="color:${C.classes[sp.cls]}">${esc(czTitle(sp))} · ${esc(rd.name)}</h2>
          <p class="note">The cheatsheet's ${tierName} picks, the bare minimum for about ${hours} hours without wipes. Change any amount, swap an item, or add your own.${sp.sheet.note ? `<br><span class="cz-note">${esc(sp.sheet.note)}</span>` : ''}</p>
          <div class="bar">
            <div class="seg" role="group" aria-label="Which list"><button data-cz-tier="bis" aria-pressed="${tier === 'bis'}">S tier</button><button data-cz-tier="budget" aria-pressed="${tier === 'budget'}">Budget</button></div>
            <div class="seg" role="group" aria-label="Amounts">${C.presets.map(p => `<button data-cz-preset="${p.key}" aria-pressed="${!custom && preset === p.key}">${esc(p.label)}</button>`).join('')}<span class="${custom ? 'on' : ''}">Custom</span></div>
            <span class="muted">Saved in this browser</span>
          </div>
          <div class="tablewrap"><table class="cz-table">
            <thead><tr><th>Consumable</th><th>Per night</th><th class="num">Each</th><th class="num">Cost</th><th><span class="sr">Swap or remove</span></th></tr></thead>
            <tbody>${body}</tbody>
            <tfoot>${addRow}<tr class="total"><td colspan="3">Your night</td><td class="num">${money(total)}</td><td></td></tr></tfoot>
          </table></div>
        </section>
        <aside class="cz-side">
          <section class="panel">
            <div class="k">Your shopping list</div><div class="cz-v">${money(total)}</div>
            <p class="note">The ${tierName} bare minimum would be ${money(PL.specCost(sp, rd, hours, flask, czPrice, tier))}</p>
            <ul class="cz-shop">${shop.map(r => `<li><span>${itemHtml(r.id, r.qty)}</span>${r.each != null ? money(r.cost) : '<span class="muted">none listed</span>'}</li>`).join('')}</ul>
            <div class="bar"><button class="btn primary" data-copy="auctionator">Copy for Auctionator</button><button class="btn" data-copy="profiteer" title="For the Shopping Lists window of the Forever Profiteer addon: Import, paste, Import">Copy for Forever Profiteer</button><button class="btn" data-copy="text">Copy as text</button><button class="btn" id="czReset">Reset</button><button class="btn" id="consumToCart">+ Add to shopping list</button></div>
          </section>
          <section class="panel">
            <div class="k">Whole raid (${rd.size} players)</div><div class="cz-v">${money(whole.reduce((a, r) => a + r.cost, 0))}</div>
            <p class="note">The ${tierName} bare minimum for a typical ${rd.size}-player mix, at each role's average:</p>
            <ul class="cz-shop">${whole.map(r => `<li><span>${r.count} × ${esc(C.roles[r.role])}</span>${money(r.cost)}</li>`).join('')}</ul>
          </section>
        </aside>
      </div>`;
  }
  function czSheet() {
    const C = G.consumables;
    const chip = id => `<span class="cz-chip">${itemHtml(id)}${czPrice(id) != null ? money(czPrice(id)) : '<small class="muted">none listed</small>'}</span>`;
    const cell = list => (list || []).map(e => (Array.isArray(e) ? e.map(chip).join('<span class="cz-or">or</span>') : chip(e))).join('') || '<span class="muted">-</span>';
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const slots = [['flask', 'Flask'], ['elixirs', 'Elixirs'], ['food', 'Food'], ['potions', 'Potions'], ['weapon', 'Weapon']];
    const rows = Object.keys(C.classes).map(cls => `<tr class="group"><td colspan="7" style="color:${C.classes[cls]}">${esc(cls)}</td></tr>` + C.specs.filter(s => s.cls === cls).map(s => {
      const bis = slots.map(([k]) => PL.slot(s, k, 'bis')), bud = slots.map(([k]) => PL.slot(s, k, 'budget'));
      const opt = [...(s.sheet.ap || []), ...(s.sheet.opt || []), ...(s.sheet.extras || [])];
      return `<tr><td class="name"><button class="link" data-cz-spec="${s.key}" data-cz-go="1">${esc(s.name)}</button><div class="muted">S tier</div></td>${bis.map(b => `<td class="cz-cell">${cell(b)}</td>`).join('')}<td class="cz-cell">${cell(opt)}</td></tr>
        <tr class="cz-bud"><td class="name"><div class="muted">Budget</div></td>${bud.map((b, i) => `<td class="cz-cell">${same(b, bis[i]) ? '<span class="muted">same</span>' : cell(b)}</td>`).join('')}<td></td></tr>`;
    }).join('')).join('');
    return `<div class="tablewrap"><table class="cz-sheet"><thead><tr><th>Spec</th>${slots.map(s => `<th>${s[1]}</th>`).join('')}<th>Optional</th></tr></thead><tbody>${rows}</tbody></table></div>
      ${sectionSituational(C, cell)}
      <p class="note">Click a spec to plan its night. "or" marks alternatives; the first one is used in the planner. Notes: ${C.specs.filter(s => s.sheet.note).map(s => `<b>${esc(czTitle(s))}</b>: ${esc(s.sheet.note)}`).join(' ')}</p>`;
  }
  function sectionSituational(C, cell) {
    return `<h2 class="tier">Situational <small>bring these when the fight calls for them</small></h2>
      <div class="tablewrap"><table><tbody>${C.situational.map(s => `<tr><td class="name">${esc(s.label)}</td><td class="cz-cell">${cell(s.picks)}</td></tr>`).join('')}</tbody></table></div>`;
  }
  function czClick(t) {
    const el = sel => t.closest(sel);
    let b;
    const s = () => czLoad();
    const put = (lines, preset, tier) => { czSave(lines, preset, tier); cz.swap = null; render(); };
    if ((b = el('[data-cz-raid]'))) { cz.raid = b.dataset.czRaid; store.set('cz.raid', cz.raid); cz.swap = null; czUrl(); render(); return true; }
    if ((b = el('[data-cz-spec]'))) {
      cz.spec = b.dataset.czSpec; store.set('cz.spec', cz.spec); cz.swap = null;
      if (b.dataset.czGo) { cz.view = 'planner'; location.hash = `#/consumables?raid=${cz.raid}&spec=${cz.spec}`; window.scrollTo(0, 0); } else czUrl();
      render(); return true;
    }
    if ((b = el('[data-cz-tier]'))) { put(czDefault(b.dataset.czTier), s().preset, b.dataset.czTier); return true; }
    if ((b = el('[data-cz-preset]'))) { const c = s(); put(c.lines.map(l => ({ ...l, qty: null })), b.dataset.czPreset, c.tier); return true; }
    if ((b = el('[data-cz-step]'))) {
      const [i, d] = b.dataset.czStep.split(':').map(Number), c = czRows();
      put(c.lines.map((l, k) => (k === i ? { ...l, qty: Math.max(0, Math.min(999, c.rows[i].qty + d)) } : l)), c.preset, c.tier); return true;
    }
    if ((b = el('[data-cz-swapto]'))) { const [i, id] = b.dataset.czSwapto.split(':').map(Number), c = s(); put(c.lines.map((l, k) => (k === i ? PL.swapLine(l, id) : l)), c.preset, c.tier); return true; }
    if ((b = el('[data-cz-remove]'))) { const i = +b.dataset.czRemove, c = s(); put(c.lines.filter((l, k) => k !== i), c.preset, c.tier); return true; }
    if ((b = el('[data-cz-swap]'))) { const i = +b.dataset.czSwap; cz.swap = cz.swap === i ? null : i; render(); return true; }
    if ((b = el('[data-cz-add]'))) { const c = s(), line = PL.addLine(+b.dataset.czAdd); cz.add = ''; if (line) put([...c.lines, line], c.preset, c.tier); return true; }
    if (t.id === 'czReset') { put(czDefault(s().tier), 'min', s().tier); return true; }
    return false;
  }
  function czUrl() {
    if (state.tool === 'consumables' && cz.view === 'planner') history.replaceState(null, '', `#/consumables?raid=${cz.raid}&spec=${cz.spec}`);
  }

  // ----- deals -----
  function dealTable(key, cols, rows, empty) {
    const shown = sortRows(rows, state.sort[key]).slice(0, 60);
    if (!shown.length) return `<p class="state">${empty}</p>`;
    const head = cols.map(c => c.key ? th(key, c.key, c.label, c.num) : `<th${c.num ? ' class="num"' : ''}>${c.label}</th>`).join('');
    const body = shown.map(x => {
      const open = state.open === key + x.id;
      return `<tr class="row${open ? ' open' : ''}" data-open="${key}${x.id}" tabindex="0" aria-expanded="${open}">${cols.map(c => `<td class="${c.num ? 'num' : 'name'}">${c.cell(x)}</td>`).join('')}</tr>` + (open ? itemPanel(x.id, cols.length) : '');
    }).join('');
    return `<div class="tablewrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>${rows.length > 60 ? `<p class="note">Showing the best 60 of ${num(rows.length)}.</p>` : ''}`;
  }
  function viewDeals() {
    const liquid = id => !state.liquid || soldPerDay(id) == null || soldPerDay(id) >= 1;
    const keep = x => x.profit >= state.minProfit && liquid(x.id);
    const nameCol = { key: 'name', label: 'Item', cell: x => itemHtml(x.id) };
    const soldCol = { key: 'sold', label: 'Sold / day', num: 1, cell: x => fmtSold(x.sold) };
    const profitCol = label => ({ key: 'profit', label, num: 1, cell: x => `<span class="pos">${money(x.profit)}</span>` });
    const base = id => ({ id: +id, name: itemName(id), sold: soldPerDay(id) });

    const under = [];
    for (const [id, [units, cost]] of Object.entries(D)) {
      const ref = usual(id);
      if (!ref) continue;
      under.push({ ...base(id), units, each: cost / units, ref, cost, profit: units * ref * (1 - cut()) - cost });
    }
    const vend = [], de = [];
    for (const id of Object.keys(P)) {
      const it = info(id), min = P[id][0];
      if (it && it[3] > min) vend.push({ ...base(id), min, sell: it[3], profit: it[3] - min });
      const d = deValue(id);
      if (d && !d.missing && d.v > min) de.push({ ...base(id), min, value: d.v, profit: d.v - min });
    }
    const oh = otherHouse();
    let gapHtml;
    if (!oh) gapHtml = '<p class="state">Pick an Alliance or Horde auction house above to compare it with Blackwater on the same realm.</p>';
    else if (OTHER[oh.id] === undefined) { loadOther(oh.id); gapHtml = '<p class="state">Loading Blackwater prices…</p>'; }
    else if (!OTHER[oh.id]) gapHtml = '<p class="state err">Blackwater prices could not be loaded.</p>';
    else {
      const O = OTHER[oh.id], gap = [];
      // until sales data exists for the selling side, drop gaps over 4x: they are stray listings, not a market
      const wild = (sell, buyMedian, sold) => sold < 0 && sell > 4 * buyMedian;
      for (const id of Object.keys(P)) {
        const a = P[id], b = O[id];
        if (!b) continue;
        // sell at the lower of the lowest listing and the median, so one odd listing cannot fake a gap
        const hereAt = Math.min(a[0], a[3]), thereAt = Math.min(b[0], b[3]);
        const sellHere = hereAt * (1 - cut()) - b[0], sellThere = thereAt * (1 - cut('Blackwater')) - a[0];
        if (sellHere > 0 && a[2] >= 5 && !wild(hereAt, b[3], a[5])) gap.push({ ...base(id), dir: `Blackwater → ${state.faction}`, buy: b[0], sellAt: hereAt, profit: sellHere });
        else if (sellThere > 0 && b[2] >= 5 && !wild(thereAt, a[3], b[5])) gap.push({ ...base(id), sold: b[5] >= 0 ? b[5] : null, dir: `${state.faction} → Blackwater`, buy: a[0], sellAt: thereAt, profit: sellThere });
      }
      gapHtml = dealTable('gap', [nameCol, { label: 'Buy on → sell on', cell: x => esc(x.dir) },
        { key: 'buy', label: 'Buy at', num: 1, cell: x => money(x.buy) }, { key: 'sellAt', label: 'Sells at', num: 1, cell: x => money(x.sellAt) },
        soldCol, profitCol('Gap each')], gap.filter(keep), 'No price gaps above your minimum right now.');
    }
    const opts = [[100, '1s'], [1000, '10s'], [10000, '1g'], [50000, '5g'], [200000, '20g']]
      .map(([v, l]) => `<option value="${v}"${state.minProfit === v ? ' selected' : ''}>${l}</option>`).join('');
    const noHistory = Object.values(P).every(r => !r[4]);
    return `${hero('Deals', 'Listings worth buying right now on the selected auction house. Click an item for its prices and history.')}
      <div class="bar">
        <label class="field"><span>Minimum profit</span><select id="minProfit">${opts}</select></label>
        <label class="check"><input type="checkbox" id="liquid" ${state.liquid ? 'checked' : ''}> Hide items that sell less than once a day</label>
      </div>
      ${noHistory ? '<p class="note">Price history started on 7 December 2026. Until a week has built up, "usual price" is today\'s market price, not a 7-day average, and "Sold / day" is based on a few scans.</p>' : ''}
      <h2 class="tier">Listed under the usual price <small>70% or less of the 7-day average market price</small></h2>
      ${dealTable('under', [nameCol, { key: 'units', label: 'Units', num: 1, cell: x => num(x.units) },
        { key: 'each', label: 'Buy at (avg)', num: 1, cell: x => money(x.each) }, { key: 'ref', label: 'Usual price', num: 1, cell: x => money(x.ref) },
        { key: 'cost', label: 'Cost for all', num: 1, cell: x => money(x.cost) }, soldCol, profitCol('Profit')], under.filter(keep), 'Nothing listed far enough under its usual price right now.')}
      <h2 class="tier">Cheaper on one house than the other <small>same realm, against Blackwater</small></h2>
      ${gapHtml}
      <h2 class="tier">Worth more disenchanted <small>needs Enchanting</small></h2>
      ${dealTable('de', [nameCol, { key: 'min', label: 'Lowest listing', num: 1, cell: x => money(x.min) },
        { key: 'value', label: 'Disenchant value', num: 1, cell: x => money(x.value) }, profitCol('Gain each')], de.filter(x => x.profit >= state.minProfit), 'No gear is listed under its disenchant value right now.')}
      <h2 class="tier">Sells to a vendor for more <small>only the lowest listing is known</small></h2>
      ${dealTable('vend', [nameCol, { key: 'min', label: 'Lowest listing', num: 1, cell: x => money(x.min) },
        { key: 'sell', label: 'Vendor pays', num: 1, cell: x => money(x.sell) }, profitCol('Gain each')], vend.filter(x => x.profit >= state.minProfit), 'Nothing is listed under its vendor price right now.')}
      <p class="note">Selling keeps ${Math.round((1 - cut()) * 100)}% on this house (the cut is 5% at a faction house and 15% at Blackwater). ${esc((G.disenchant.note || '').split('.').slice(0, 2).join('.'))}.</p>`;
  }

  // ----- watchlist -----
  function viewWatch() {
    const rows = WATCH.map(w => `<tr>
      <td class="name">${itemHtml(w.item)}${w.hit ? '<span class="tag craft">under your limit</span>' : ''}</td>
      <td>${esc(realmName(w.realm))} · ${esc(w.faction)}</td>
      <td class="num">${money(w.min)}</td><td class="num">${money(w.below)}</td></tr>`).join('');
    return `${hero('Watchlist', 'Items you want to hear about when they drop below a price. Each scan checks them and posts to your Discord channel the first time one goes under its limit.')}
      ${WATCH.length ? `<div class="tablewrap"><table><thead><tr><th>Item</th><th>Auction house</th><th class="num">Lowest listing</th><th class="num">Your limit</th></tr></thead><tbody>${rows}</tbody></table></div>`
        : '<p class="state">The watchlist is empty.</p>'}
      <p class="note">The list lives in <code>data/watchlist.json</code> in the repository. Discord messages need a webhook address saved as the repository secret <code>DISCORD_WEBHOOK_URL</code>.</p>`;
  }

  // ----- shared lookups for the item, recipe and Favor pages -----
  const INV = { 1: 'Head', 2: 'Neck', 3: 'Shoulder', 4: 'Shirt', 5: 'Chest', 6: 'Waist', 7: 'Legs', 8: 'Feet', 9: 'Wrist', 10: 'Hands', 11: 'Finger', 12: 'Trinket', 13: 'One-Hand', 14: 'Shield', 15: 'Ranged', 16: 'Back', 17: 'Two-Hand', 18: 'Bag', 19: 'Tabard', 20: 'Chest', 21: 'Main Hand', 22: 'Off Hand', 23: 'Held In Off-hand', 24: 'Ammo', 25: 'Thrown', 26: 'Ranged', 28: 'Relic' };
  const QUALITY = ['Poor', 'Common', 'Uncommon', 'Rare', 'Epic', 'Legendary'];
  const STANDING = ['', 'Friendly', 'Honored', 'Revered', 'Exalted'];
  const bySpell = new Map();   // spell id -> recipe
  const teaches = new Map();   // recipe item id -> spell id
  const favorBy = new Map();   // item id -> its row in the Favor shop
  function buildLookups() {
    for (const r of G.recipes) bySpell.set(r.s, r);
    for (const [s, l] of Object.entries(G.learn.recipes)) if (l.ri) teaches.set(l.ri, +s);
    for (const row of [...G.favor.rows, ...G.favor.other]) favorBy.set(row[0], row);
  }
  // gold for one Merchant's Favor: the cheapest crate to buy and fill right now
  function favorGold() {
    if (memo.has('favor')) return memo.get('favor');
    const best = crateRows().filter(x => x.perFav != null && x.perFav > 0).sort((a, b) => a.perFav - b.perFav)[0] || null;
    memo.set('favor', best);
    return best;
  }
  const favorEach = () => (favorGold() ? favorGold().perFav : null);
  // what selling one brings in after the auction house's cut
  const sellNet = id => (ahMin(id) != null ? ahMin(id) * (1 - cut()) : null);
  function itemMeta(id) {
    const it = info(id) || [];
    const bits = [];
    if (it[4] > 1) bits.push(`Item level ${it[4]}`);
    if (INV[it[8]]) bits.push(INV[it[8]]);
    if (it[7] > 1) bits.push(`Requires level ${it[7]}`);
    return bits;
  }

  // ----- home -----
  function viewHome() {
    const h = currentHouse(), n = Object.keys(P).length;
    const next = G.consumables.raids.filter(r => r.opens && Date.parse(r.opens) > Date.now()).sort((a, b) => Date.parse(a.opens) - Date.parse(b.opens))[0];
    const days = next ? Math.ceil((Date.parse(next.opens) - Date.now()) / 864e5) : 0;
    const fav = favorGold();
    const top = n ? profitRows().filter(x => x.profit > 0 && (x.sold == null || x.sold >= 1)).sort((a, b) => b.profit - a.profit)[0] : null;
    const cards = [
      ['market', 'Market', 'Every item on the auction house: lowest, usual price, stock and how fast it sells.', n ? `${num(n)} items priced` : ''],
      ['deals', 'Deals', 'Listings under their usual price, gaps against Blackwater, and gear worth more disenchanted.', n ? `${num(Object.keys(D).length)} listings under the usual price` : ''],
      ['profit', 'Profit right now', 'What is worth crafting this hour, after materials and the auction house cut.', top ? `Best now: ${esc(top.name)} <b class="pos">+${moneyText(top.profit)}</b>` : ''],
      ['professions', 'Professions', 'The cheapest route from 1 to 300 for every profession, priced from live materials.', '8 leveling guides'],
      ['crafting', 'Crafting prices', 'What each recipe costs to make, what it sells for, and a shopping list for any amount.', `${num(G.recipes.length)} recipes`],
      ['recipes', 'Recipe collection', 'Where every WoW Forever recipe comes from: trainer, vendor, Favor, drop or quest.', `${num(Object.keys(G.learn.recipes).length)} Forever recipes`],
      ['crates', 'Crates, Writs & Favor', "The cheapest Waylaid Crates and Craftsman's Writs, and everything Merchant's Favor buys.", fav ? `One Favor costs about ${moneyText(fav.perFav)}` : ''],
      ['consumables', 'Raid consumables', 'A shopping list for your spec and raid night, priced and ready for Auctionator.', next ? `${esc(next.name)} opens ${days <= 1 ? 'tomorrow' : `in ${days} days`}` : `${G.consumables.specs.length} specs`],
    ];
    const stat = (k, v, s) => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${s}</div></div>`;
    return `<header class="home-hero">
        <p class="eyebrow">${h ? `Europe · ${esc(realmName(h.realm))} · ${esc(h.faction)}` : 'Europe'}</p>
        <h1>The WoW Forever auction house, <em>for Europe.</em></h1>
        <p class="lede">Live prices from Blizzard every hour, on all twelve European auction houses. Find what to buy, what to craft and what it will cost, before you log in.</p>
        <button class="home-search" id="homeSearch"><span>Search ${num(searchIndex().length)} items and ${num(Object.keys(G.learn.recipes).length)} recipes…</span><kbd>/</kbd></button>
      </header>
      <div class="stats">
        ${stat('Items priced', n ? num(n) : '…', h ? `on ${esc(h.faction)} right now` : '')}
        ${stat('Auctions read', h && h.listings ? num(h.listings) : '…', 'in the last scan')}
        ${stat('Last scan', PT ? ago(PT).replace(' ago', '') : '…', 'ago · new one about every hour')}
        ${stat('Houses', H.houses.length, `${H.realms.length} realm types, 3 houses each`)}
      </div>
      <div class="tool-grid">${cards.map(([k, t, d, live], i) => `<a class="tool-card" href="#/${k}"><span class="idx">${i + 1}</span><h2>${t}</h2><p>${d}</p>${live ? `<p class="live">${live}</p>` : ''}</a>`).join('')}</div>
      ${priceError ? `<p class="state err">${esc(priceError)}</p>` : n ? movers() : '<p class="state">Loading prices…</p>'}`;

  }

  // ----- one item -----
  function viewItem() {
    const id = state.item, it = info(id), h = currentHouse();
    if (!it) return `${hero('Item ' + id, 'This item is not in the game data and has not been seen on a European auction house.')}<p><a href="#/market">← Back to the Market</a></p>`;
    const r = P[id], u = U[id];
    const fact = (k, v, s) => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div>${s ? `<div class="s">${s}</div>` : ''}</div>`;
    const facts = [];
    if (r) {
      const d = r[4] ? r[1] / r[4] - 1 : 0;
      facts.push(fact('Lowest listing', money(r[0])), fact('Market price', money(r[1]), r[4] && Math.abs(d) >= 0.01 ? `<span class="${d > 0 ? 'neg' : 'pos'}">${d > 0 ? '+' : '−'}${Math.round(Math.abs(d) * 100)}%</span> against the week` : 'cheapest 15% on sale'),
        fact('7-day average', r[4] ? money(r[4]) : NA, r[4] ? '' : 'needs a day of history'), fact('For sale', num(r[2]), `in ${r[6] != null ? num(r[6]) : '?'} auctions`), fact('Sold / day', fmtSold(soldPerDay(id)), 'includes cancelled listings'));
    } else if (u) {
      facts.push(fact('Usually', money(u[0]), u[1] ? `last listed ${u[1]} day${u[1] > 1 ? 's' : ''} ago` : 'listed earlier today'));
    }
    if (it[3]) facts.push(fact('Vendor pays', money(it[3])));
    const de = deValue(id);
    if (de && !de.missing) facts.push(fact('Disenchants into', money(de.v), 'on average'));
    // the same item on the realm's other houses
    const houses = H.houses.filter(x => x.realm === state.realm);
    const hrows = houses.map(x => {
      let p;
      if (x === h) p = P;
      else if (OTHER[x.id] === undefined) { loadOther(x.id); p = null; }
      else p = OTHER[x.id];
      const row = p && p[id];
      return `<tr${x === h ? ' class="here"' : ''}><td>${esc(x.faction)}${x === h ? ' <span class="tag">selected</span>' : ''}</td>${!p ? '<td colspan="4" class="muted">Loading…</td>'
        : row ? `<td class="num">${money(row[0])}</td><td class="num">${money(row[1])}</td><td class="num">${num(row[2])}</td><td class="num">${row[5] >= 0 ? fmtSold(row[5]) : NA}</td>`
          : '<td colspan="4" class="muted">Not listed</td>'}</tr>`;
    }).join('');
    // made by
    const made = (byOut.get(id) || []).map(rc0 => {
      const rc = recipeCost(rc0, new Set([id])), each = rc.cost == null ? null : rc.cost / rc0.q, net = sellNet(id);
      return `<tr><td class="name"><button class="link" data-craft="${rc0.s}">${esc(rc0.n)}</button></td><td>${esc(G.profs[rc0.p])} ${(G.learn.recipes[rc0.s] || {}).L || rc0.y || ''}</td>
        <td class="num">${money(each)}</td><td class="num">${each != null && net != null ? `<span class="${net - each > 0 ? 'pos' : 'neg'}">${money(net - each)}</span>` : NA}</td></tr>`;
    }).join('');
    const uses = usedIn.get(id) || [];
    const usedRows = uses.slice(0, state.limit === PAGE ? 10 : 500).map(x => {
      const n = (x.r.find(p => p[0] === id) || [0, 0])[1];
      return `<tr><td class="name"><button class="link" data-craft="${x.s}">${x.o ? itemHtml(x.o) : esc(x.n)}</button></td><td>${esc(G.profs[x.p])} ${(G.learn.recipes[x.s] || {}).L || x.y || ''}</td><td class="num">${n}×</td><td class="num">${x.o ? money(ahMin(x.o)) : NA}</td></tr>`;
    }).join('');
    const notes = [];
    const spell = teaches.get(id), tr = spell && bySpell.get(spell);
    if (tr) notes.push(`Teaches <button class="link" data-craft="${tr.s}">${esc(tr.n)}</button> (${esc(G.profs[tr.p])}). ${learnText(tr)}`);
    const fv = favorBy.get(id);
    if (fv) notes.push(`Sold at the trade camps for <b>${num(fv[4])} Merchant's Favor</b>${fv[5] ? `, needs ${STANDING[fv[5]]}` : ''}${favorEach() != null ? `: about ${money(fv[4] * favorEach())} at today's crate prices` : ''}. ${fv[6] ? 'Can be traded.' : 'Binds when picked up.'}`);
    if (de) notes.push(`Disenchants into ${de.outs.map(o => `${itemHtml(o.id)} <span class="muted">${Math.round(o.ch * 100)}%${o.lo === o.hi ? (o.lo > 1 ? `, ${o.lo}` : '') : `, ${o.lo}–${o.hi}`}</span>`).join(' · ')}.`);
    const img = it[1] ? `<img class="bigicon iq${it[2]}" alt="" src="https://render.worldofwarcraft.com/forever-eu/icons/56/${it[1]}.jpg" onerror="this.style.visibility='hidden'">` : '';
    const meta = [QUALITY[it[2]] || '', ...itemMeta(id), `Item ${id}`].filter(Boolean).join(' · ');
    return `<p class="crumb"><a href="#/market">Market</a> <span>›</span> ${esc(it[0])}</p>
      <header class="item-hero">${img}<div><h1 class="q${it[2]}">${esc(it[0])}</h1><p>${meta}</p></div>
        <div class="actions"><button class="btn primary" data-cart-item="${id}">+ Shopping list</button><button class="btn" id="copyLink">Copy link</button></div></header>
      ${!r ? `<p class="callout">${u ? 'Not listed on this auction house right now.' : priceError ? esc(priceError) : PT ? 'Not listed on this auction house, and not seen here in the last two weeks.' : 'Loading prices…'}</p>` : ''}
      ${facts.length ? `<div class="stats">${facts.join('')}</div>` : ''}
      <div class="item-cols">
        <section><h2 class="sec">Price history</h2>${chartHtml(id)}</section>
        <section><h2 class="sec">On this realm's houses</h2><div class="tablewrap"><table><thead><tr><th>House</th><th class="num">Lowest</th><th class="num">Market</th><th class="num">For sale</th><th class="num">Sold / day</th></tr></thead><tbody>${hrows}</tbody></table></div>
          <p class="note">Selling keeps ${Math.round((1 - cut('Horde')) * 100)}% at a faction house and ${Math.round((1 - cut('Blackwater')) * 100)}% at Blackwater.</p></section>
      </div>
      ${notes.length ? `<section><h2 class="sec">Good to know</h2><ul class="notes">${notes.map(x => `<li>${x}</li>`).join('')}</ul></section>` : ''}
      ${made ? `<section><h2 class="sec">How it is made</h2><div class="tablewrap"><table><thead><tr><th>Recipe</th><th>Profession, skill</th><th class="num">Cost each</th><th class="num">Profit each</th></tr></thead><tbody>${made}</tbody></table></div></section>` : ''}
      ${uses.length ? `<section><h2 class="sec">Used in ${uses.length} recipe${uses.length > 1 ? 's' : ''}</h2><div class="tablewrap"><table><thead><tr><th>Makes</th><th>Profession, skill</th><th class="num">Needs</th><th class="num">Result sells for</th></tr></thead><tbody>${usedRows}</tbody></table></div>
        ${uses.length > 10 && state.limit === PAGE ? `<button class="btn more" id="more">Show all ${uses.length}</button>` : ''}</section>` : ''}`;
  }

  // ----- profit right now -----
  const pf = { prof: store.get('pf.prof', 0), easy: store.get('pf.easy', false) };
  function profitRows() {
    if (memo.has('profit')) return memo.get('profit');
    const rows = [];
    for (const r of G.recipes) {
      const l = G.learn.recipes[r.s];
      if (!r.o || r.cd || !l) continue;
      const min = ahMin(r.o);
      if (min == null) continue;
      const rc = recipeCost(r, new Set([r.o]));
      if (rc.cost == null) continue;
      const cost = rc.cost / r.q, profit = min * (1 - cut()) - cost, sold = soldPerDay(r.o);
      rows.push({ r, l, name: r.n, y: r.y, cost, min, profit, margin: cost > 0 ? profit / cost : null, sold, day: sold != null ? profit * sold : null,
        soldOut: rc.parts.some(p => p.u && p.u.src === 'usual') });
    }
    memo.set('profit', rows);
    return rows;
  }
  function viewProfit() {
    const easy = l => ['start', 'trainer', 'teacher'].includes(l.src) || (l.src === 'vendor' && !l.fv);
    const rows = profitRows().filter(x => (!pf.prof || x.r.p === pf.prof) && x.profit >= state.minProfit && (!state.liquid || x.sold == null || x.sold >= 1) && (!pf.easy || easy(x.l)));
    sortRows(rows, state.sort.profit);
    const profs = [0, ...PROF_ORDER].map(p => `<button class="pill" data-pfprof="${p}" aria-pressed="${pf.prof === p}">${p ? esc(G.profs[p]) : 'All'}</button>`).join('');
    const opts = [[100, '1s'], [1000, '10s'], [10000, '1g'], [50000, '5g'], [200000, '20g']].map(([v, l]) => `<option value="${v}"${state.minProfit === v ? ' selected' : ''}>${l}</option>`).join('');
    const best = rows.slice().sort((a, b) => (b.day || 0) - (a.day || 0))[0];
    const body = rows.slice(0, state.limit).map(x => `<tr class="row" data-craft="${x.r.s}" tabindex="0">
      <td class="name">${itemHtml(x.r.o)}${x.soldOut ? '<span class="tag warn" title="A material is sold out right now: its usual price is used">mat sold out</span>' : ''}${x.l.fv ? '<span class="tag" title="The recipe is bought with Merchant\'s Favor">Favor recipe</span>' : ''}</td>
      <td>${esc(G.profs[x.r.p])} <span class="muted">${x.l.L || x.y || ''}</span></td>
      <td class="num">${money(x.cost)}</td><td class="num">${money(x.min)}</td>
      <td class="num"><span class="pos">${money(x.profit)}</span></td><td class="num">${x.margin != null ? Math.round(x.margin * 100) + '%' : NA}</td>
      <td class="num">${fmtSold(x.sold)}</td><td class="num">${x.day != null ? money(x.day) : NA}</td></tr>`).join('');
    return `${hero('Profit right now', 'Crafts that sell for more than their materials cost on the selected auction house, after the cut. Click one for its materials and a shopping list.')}
      <div class="pills">${profs}</div>
      <div class="bar">
        <label class="field"><span>Minimum profit each</span><select id="minProfit">${opts}</select></label>
        <label class="check"><input type="checkbox" id="liquid" ${state.liquid ? 'checked' : ''}> Hide items that sell less than once a day</label>
        <label class="check"><input type="checkbox" id="pfEasy" ${pf.easy ? 'checked' : ''}> Only recipes from a trainer or a gold vendor</label>
      </div>
      ${best && best.day > 0 ? `<p class="callout">Biggest market right now: <button class="link" data-craft="${best.r.s}">${esc(best.name)}</button> earns ${money(best.profit)} each and about ${fmtSold(best.sold)} sell per day.</p>` : ''}
      ${rows.length ? `<div class="tablewrap"><table><thead><tr>${th('profit', 'name', 'Makes')}<th>Profession</th>${th('profit', 'cost', 'Cost each', 1)}${th('profit', 'min', 'Lowest listing', 1)}${th('profit', 'profit', 'Profit each', 1)}${th('profit', 'margin', 'Margin', 1)}${th('profit', 'sold', 'Sold / day', 1)}${th('profit', 'day', 'If you made every sale', 1)}</tr></thead><tbody>${body}</tbody></table></div>
        ${rows.length > state.limit ? `<button class="btn more" id="more">Show ${Math.min(PAGE, rows.length - state.limit)} more of ${num(rows.length - state.limit)}</button>` : ''}`
        : `<p class="state">${Object.keys(P).length ? 'Nothing is profitable with these filters right now.' : priceError ? esc(priceError) : 'Loading prices…'}</p>`}
      <p class="note">Cost is the cheapest way to get every material: bought, from a vendor, or crafted. Profit is the lowest listing minus the ${Math.round(cut() * 100)}% cut and the cost; undercutting lowers it. "If you made every sale" is profit × sales per day, the ceiling of this market, not a promise. Recipes with a cooldown and recipes that are not in WoW Forever are left out.</p>`;
  }

  // ----- recipe collection -----
  const rcl = { prof: store.get('rc.prof', 0), src: '', q: '', mine: store.get('rc.mine', false) };
  const SRC_NAMES = { start: 'Known from the start', trainer: 'Trainer', vendor: 'Vendor', favor: "Merchant's Favor", drop: 'Drop', quest: 'Quest', item: 'Recipe item', unknown: 'Unknown' };
  const srcOf = l => (l.fv ? 'favor' : l.src === 'teacher' ? 'trainer' : l.src);
  function recipeRows() {
    const side = lvFaction()[0], q = rcl.q.trim().toLowerCase(), rows = [];
    const mine = s => !s || s === 'AH' || s.includes(side);
    for (const [s, l] of Object.entries(G.learn.recipes)) {
      const r = bySpell.get(+s);
      if (!r || (rcl.prof && l.p !== rcl.prof)) continue;
      const src = srcOf(l);
      if (rcl.src && src !== rcl.src) continue;
      if (q && !r.n.toLowerCase().includes(q)) continue;
      if (rcl.mine && ((src === 'trainer' && l.tf && !mine(l.tf)) || ((src === 'vendor' || src === 'favor') && l.v && !l.v.some(v => mine(v[1]))))) continue;
      const ah = l.ri ? ahMin(l.ri) : null;
      const cost = src === 'trainer' ? (l.tc || 0) : src === 'vendor' ? (l.rp || null) : src === 'start' ? 0 : src === 'favor' ? (favorEach() != null ? l.fv * favorEach() : null) : ah;
      rows.push({ s: +s, r, l, src, name: r.n, L: l.L || 1, cost, ah, prof: G.profs[l.p] });
    }
    return sortRows(rows, state.sort.recipes);
  }
  function recipeWhere(x) {
    const l = x.l, z = id => esc(G.learn.zones[id] || '');
    if (x.src === 'trainer') return l.tn ? l.tn.slice(0, 2).map(t => `${esc(t[0])}, ${z(t[2])}`).join(' · ') : `Any ${esc(x.prof)} trainer${l.tf && l.tf !== 'AH' ? ` (${l.tf === 'A' ? 'Alliance' : 'Horde'})` : ''}`;
    if (x.src === 'vendor' || x.src === 'favor') return (l.v || []).slice(0, 2).map(v => `${esc(v[0])}, ${z(v[2])}${v[1] === 'AH' ? '' : v[1] === 'A' ? ' (Alliance)' : ' (Horde)'}`).join(' · ') || 'A vendor';
    if (x.src === 'drop') return l.bo ? l.bo.slice(0, 2).map(b => esc(b[0])).join(' · ') : l.wd ? `World drop from level ${l.wd}` : 'Drop';
    if (x.src === 'quest') return l.qu ? l.qu.slice(0, 2).map(q => esc(q[0])).join(' · ') : 'Quest reward';
    if (x.src === 'start') return 'Learned with the profession';
    return 'Source not known yet';
  }
  function viewRecipes() {
    const rows = recipeRows();
    const counts = {};
    for (const l of Object.values(G.learn.recipes)) if (!rcl.prof || l.p === rcl.prof) counts[srcOf(l)] = (counts[srcOf(l)] || 0) + 1;
    const profs = [0, ...PROF_ORDER].map(p => `<button class="pill" data-rcprof="${p}" aria-pressed="${rcl.prof === p}">${p ? esc(G.profs[p]) : 'All'}</button>`).join('');
    const srcs = ['', 'trainer', 'vendor', 'favor', 'drop', 'quest', 'start', 'item', 'unknown'].filter(k => !k || counts[k])
      .map(k => `<button class="pill" data-rcsrc="${k}" aria-pressed="${rcl.src === k}">${k ? `${SRC_NAMES[k]} <span class="n">${num(counts[k])}</span>` : 'Every source'}</button>`).join('');
    const costCell = x => x.src === 'favor' ? `<b>${num(x.l.fv)}</b> Favor${x.l.fr ? ` <span class="muted">· ${STANDING[x.l.fr]}</span>` : ''}` : x.src === 'start' ? '<span class="muted">free</span>' : money(x.cost);
    const body = rows.slice(0, state.limit).map(x => {
      const open = state.open === 'r' + x.s;
      return `<tr class="row${open ? ' open' : ''}" data-open="r${x.s}" tabindex="0" aria-expanded="${open}">
        <td class="name">${x.r.o ? itemHtml(x.r.o) : esc(x.name)}</td><td>${esc(x.prof)}</td><td class="num">${x.L}</td>
        <td><span class="src src-${x.src}">${SRC_NAMES[x.src]}</span></td><td class="where">${recipeWhere(x)}</td>
        <td class="num">${costCell(x)}</td><td class="num">${x.ah != null ? money(x.ah) : '<span class="muted">-</span>'}</td></tr>
        ${open ? `<tr class="detail"><td colspan="7"><p>${learnText(x.r)}</p>
          ${(x.l.v || x.l.tn || []).length ? `<ul class="notes">${(x.l.v || x.l.tn).map(v => `<li>${esc(v[0])} · ${esc(G.learn.zones[v[2]] || '')} ${v[3] != null ? `${v[3]}, ${v[4]}` : ''}${v[1] && v[1] !== 'AH' ? ` · ${v[1] === 'A' ? 'Alliance' : 'Horde'}` : ''}</li>`).join('')}</ul>` : ''}
          <div class="bar"><button class="btn" data-craft="${x.s}">Materials and cost →</button>${x.l.ri ? `<button class="btn" data-item="${x.l.ri}">The recipe item →</button>` : ''}</div></td></tr>` : ''}`;
    }).join('');
    return `${hero('Recipe collection', 'Every recipe in WoW Forever and where it comes from: a trainer, a vendor, Merchant\'s Favor, a drop or a quest. Click one for who sells it and where they stand.')}
      <div class="pills">${profs}</div>
      <div class="pills srcpills">${srcs}</div>
      <div class="bar">
        <input type="search" id="rcq" class="grow" placeholder="Search recipes…" value="${esc(rcl.q)}" aria-label="Search recipes">
        <label class="check"><input type="checkbox" id="rcMine" ${rcl.mine ? 'checked' : ''}> Only what ${lvFaction()} can learn from a trainer or vendor</label>${state.faction === 'Blackwater' ? lvFactionPicker() : ''}
      </div>
      <p class="note">${num(rows.length)} recipe${rows.length === 1 ? '' : 's'}. "Cost" is the trainer's or vendor's price, the Favor price, or else the recipe's lowest auction listing. "Skill" is the skill needed to learn it.</p>
      ${rows.length ? `<div class="tablewrap"><table class="recipes"><thead><tr>${th('recipes', 'name', 'Recipe')}${th('recipes', 'prof', 'Profession')}${th('recipes', 'L', 'Skill', 1)}${th('recipes', 'src', 'Source')}<th>Where</th>${th('recipes', 'cost', 'Cost', 1)}${th('recipes', 'ah', 'Recipe on the AH', 1)}</tr></thead><tbody>${body}</tbody></table></div>
        ${rows.length > state.limit ? `<button class="btn more" id="more">Show ${Math.min(PAGE, rows.length - state.limit)} more of ${num(rows.length - state.limit)}</button>` : ''}` : '<p class="state">No recipes match.</p>'}
      <p class="note">${esc(G.learn.credit || '')} Favor prices: ${esc(G.favor.source)}</p>`;
  }

  // ----- what Merchant's Favor buys -----
  const fs = { prof: store.get('fs.prof', 0) };
  function viewFavor() {
    const best = favorGold(), each = best ? best.perFav : null;
    const rows = G.favor.rows.filter(x => !fs.prof || x[2] === fs.prof).map(x => {
      const spell = teaches.get(x[0]), r = spell && bySpell.get(spell);
      let profit = null;
      if (r && r.o && ahMin(r.o) != null) {
        const rc = recipeCost(r, new Set([r.o]));
        if (rc.cost != null) profit = ahMin(r.o) * (1 - cut()) - rc.cost / r.q;
      }
      const ah = x[6] ? ahMin(x[0]) : null;
      return { x, r, id: x[0], name: x[1], prof: G.profs[x[2]] || '', skill: x[3], fav: x[4], rep: x[5], gold: each != null ? x[4] * each : null, profit, ah, perFav: ah != null ? ah * (1 - cut()) / x[4] : null };
    });
    sortRows(rows, state.sort.favor);
    const profs = [0, 171, 164, 333, 202, 165, 197, 185].map(p => `<button class="pill" data-fsprof="${p}" aria-pressed="${fs.prof === p}">${p ? esc(G.profs[p]) : 'All'}</button>`).join('');
    const sellable = rows.filter(x => x.perFav != null).sort((a, b) => b.perFav - a.perFav)[0];
    const body = rows.map(x => `<tr>
      <td class="name">${x.r && x.r.o ? `<button class="link" data-craft="${x.r.s}">${itemHtml(x.r.o)}</button>` : `<button class="link" data-item="${x.id}">${itemHtml(x.id)}</button>`}${x.x[6] ? '<span class="tag craft" title="This recipe is not bound: it can be sold">tradeable</span>' : ''}${x.x[7] === 'cert' ? '<span class="tag">title</span>' : ''}</td>
      <td>${esc(x.prof)}</td><td class="num">${x.skill || ''}</td><td class="num"><b>${num(x.fav)}</b></td><td>${x.rep ? STANDING[x.rep] : '<span class="muted">-</span>'}</td>
      <td class="num">${money(x.gold)}</td><td class="num">${x.profit != null ? `<span class="${x.profit > 0 ? 'pos' : 'neg'}">${money(x.profit)}</span>` : '<span class="muted">-</span>'}</td>
      <td class="num">${x.ah != null ? `${money(x.ah)} <span class="muted">· ${moneyText(x.perFav)} / Favor</span>` : '<span class="muted">-</span>'}</td></tr>`).join('');
    const other = G.favor.other.map(o => `<tr><td class="name"><button class="link" data-item="${o[0]}">${itemHtml(o[0])}</button></td><td class="num"><b>${num(o[4])}</b></td><td>${STANDING[o[5]] || '<span class="muted">-</span>'}</td><td class="num">${each != null ? money(o[4] * each) : NA}</td><td>${esc(o[8] || '')}</td></tr>`).join('');
    return `<div class="stats">
        <div class="stat"><div class="k">One Favor costs</div><div class="v">${each != null ? money(each) : NA}</div><div class="s">${best ? `filling ${esc(best.c.n)}` : 'no crate can be priced right now'}</div></div>
        <div class="stat"><div class="k">Every recipe of a profession</div><div class="v">${fs.prof ? num(rows.reduce((a, x) => a + (x.x[7] === 'recipe' ? x.fav : 0), 0)) : num(G.favor.rows.reduce((a, x) => a + (x[7] === 'recipe' ? x[4] : 0), 0))} Favor</div><div class="s">${fs.prof ? esc(G.profs[fs.prof]) : 'all seven professions'}, without the title</div></div>
        ${sellable ? `<div class="stat"><div class="k">Best Favor to gold</div><div class="v">${money(sellable.perFav)}</div><div class="s">per Favor, selling ${esc(sellable.name)}</div></div>` : ''}
      </div>
      <div class="pills">${profs}</div>
      <div class="tablewrap"><table><thead><tr>${th('favor', 'name', 'Teaches')}${th('favor', 'prof', 'Profession')}${th('favor', 'skill', 'Skill', 1)}${th('favor', 'fav', 'Favor', 1)}${th('favor', 'rep', 'Standing')}${th('favor', 'gold', 'In gold today', 1)}${th('favor', 'profit', 'Profit per craft', 1)}${th('favor', 'ah', 'Recipe sells for', 1)}</tr></thead><tbody>${body}</tbody></table></div>
      <h2 class="tier">Tools and rewards <small>from the supply officer and the scribe</small></h2>
      <div class="tablewrap"><table><thead><tr><th>Item</th><th class="num">Favor</th><th>Standing</th><th class="num">In gold today</th><th>What it is</th></tr></thead><tbody>${other}</tbody></table></div>
      <p class="note">"In gold today" is the Favor price times what one Favor costs through the cheapest crate right now. Sold at ${esc(G.favor.vendors.H)} and ${esc(G.favor.vendors.A)}. ${esc(G.favor.source)}</p>`;
  }

  // ---------- events ----------
  const main = $('#main');
  function openRecipe(spell) {
    const r = G.recipes.find(r => r.s === spell);
    if (!r) return;
    state.q = r.n; state.prof = 0; state.priced = false; state.crafts = 1; state.limit = PAGE;
    state.tool = 'crafting'; state.open = r.s;
    if (location.hash === '#/crafting') render(); else location.hash = '#/crafting';
    window.scrollTo(0, 0);
  }
  main.addEventListener('click', e => {
    const t = e.target;
    const el = sel => t.closest(sel);
    let b;
    if ((b = el('th[data-sort]'))) {
      const [tool, key] = b.dataset.sort.split(':');
      const cur = state.sort[tool];
      state.sort[tool] = cur[0] === key ? [key, -cur[1]] : [key, ['name', 'y', 'perRep', 'cost', 'buy', 'each', 'min', 'L', 'skill', 'fav', 'prof', 'src', 'rep', 'lvl'].includes(key) ? 1 : -1];
      return render();
    }
    if (state.tool === 'consumables' && czClick(t)) return;
    if (state.tool === 'professions' && lvClick(t)) return;
    if ((b = el('[data-lv-faction]'))) { lv.charFaction = b.dataset.lvFaction; store.set('lv.faction', lv.charFaction); return render(); }
    if (el('#homeSearch')) { gs.focus(); return; }
    if (t.id === 'copyLink') return copy(location.href, 'Link');
    if ((b = el('[data-pfprof]'))) { pf.prof = +b.dataset.pfprof; store.set('pf.prof', pf.prof); state.limit = PAGE; return render(); }
    if ((b = el('[data-rcprof]'))) { rcl.prof = +b.dataset.rcprof; store.set('rc.prof', rcl.prof); rcl.src = ''; state.limit = PAGE; state.open = null; return render(); }
    if ((b = el('[data-rcsrc]'))) { rcl.src = b.dataset.rcsrc; state.limit = PAGE; state.open = null; return render(); }
    if ((b = el('[data-fsprof]'))) { fs.prof = +b.dataset.fsprof; store.set('fs.prof', fs.prof); return render(); }
    if ((b = el('[data-prof]'))) { state.prof = +b.dataset.prof; store.set('prof', state.prof); state.limit = PAGE; state.open = null; return render(); }
    if (t.id === 'more') { state.limit += PAGE; return render(); }
    if ((b = el('[data-item]'))) return go('item/' + b.dataset.item);
    if ((b = el('[data-craft]'))) return openRecipe(+b.dataset.craft);
    if ((b = el('[data-cart-item]'))) return addToCart(new Map([[+b.dataset.cartItem, { id: +b.dataset.cartItem, n: 1 }]]), itemName(+b.dataset.cartItem));
    if ((b = el('[data-cart-recipe]'))) {
      const r = G.recipes.find(r => r.s === +b.dataset.cartRecipe), list = new Map(), n = Math.max(1, state.crafts | 0);
      for (const [id, cnt] of r.r) shopping(id, cnt * n, list);
      return addToCart(list, `Materials for ${r.n}`);
    }
    if ((b = el('[data-cart-crate]'))) {
      const x = crateRows().find(x => x.c.id === +b.dataset.cartCrate);
      if (!x || !x.best) return;
      const list = shopping(x.best.id, x.best.n);
      list.set(x.c.id, { id: x.c.id, n: 1 });
      addToCart(list, x.c.n);
      return render();
    }
    if ((b = el('[data-cart-remove]'))) { delete state.cart[b.dataset.cartRemove]; saveCart(); return render(); }
    if (t.id === 'cartClear') { state.cart = {}; saveCart(); return render(); }
    if (t.id === 'consumToCart') {
      const c = czRows(), list = new Map();
      for (const r of c.rows) if (r.qty > 0) list.set(r.id, { id: r.id, n: r.qty });
      return addToCart(list, `${czTitle(c.sp)}, ${c.rd.name}`);
    }
    if (t.id === 'planToCart') {
      const list = new Map();
      for (const x of repPlan(writRows()).picked) { shopping(x.w.item, x.w.q, list); if (state.withWrit) list.set(x.w.id, { id: x.w.id, n: 1 }); }
      return addToCart(list, 'The rep plan');
    }
    if ((b = el('[data-copy]'))) {
      let name, list;
      if (state.tool === 'consumables') {
        const c = czRows(), str = czStrings(`${czTitle(c.sp)} · ${c.rd.name}`, c.rows);
        if (!c.rows.some(r => r.qty > 0)) return toast('Nothing to copy yet');
        return copy(str[copyKind(b)], COPY_LABEL[copyKind(b)]);
      } else if (state.tool === 'crates') { name = 'Shopping list'; list = cartList(); }
      else {
        const r = G.recipes.find(r => r.s === state.open);
        if (!r) return;
        name = r.n; list = new Map();
        const n = Math.max(1, state.crafts | 0);
        for (const [id, cnt] of r.r) shopping(id, cnt * n, list);
      }
      if (!list.size) return toast('Nothing to copy yet');
      const s = listStrings(name, list);
      return copy(s[copyKind(b)], COPY_LABEL[copyKind(b)]);
    }
    if (el('.detail')) return;
    if ((b = el('tr[data-open]'))) {
      const id = /^\d+$/.test(b.dataset.open) ? +b.dataset.open : b.dataset.open;
      state.open = state.open === id ? null : id;
      state.crafts = 1;
      render();
    }
  });
  main.addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('tr[data-open], tr[data-craft], th[data-sort]')) { e.preventDefault(); e.target.click(); }
    if (e.key === 'Escape' && e.target.id === 'q' && state.q) { state.q = ''; render(); }
    if (e.key === 'Escape' && e.target.id === 'mq' && state.mq) { state.mq = ''; render(); }
    if (e.key === 'Escape' && e.target.id === 'rcq' && rcl.q) { rcl.q = ''; render(); }
  });
  main.addEventListener('input', e => {
    const t = e.target;
    if (state.tool === 'professions' && lvInput(t)) return;
    if (t.id === 'lvlMin' || t.id === 'lvlMax') { state[t.id] = t.value === '' ? '' : String(Math.max(0, Math.min(60, Math.floor(+t.value || 0)))); state.limit = PAGE; state.open = null; render(); return; }
    if (t.id === 'rcq') { rcl.q = t.value; state.limit = PAGE; state.open = null; render(); return; }
    if (t.id === 'q') { state.q = t.value; state.limit = PAGE; state.open = null; render(); }
    else if (t.id === 'mq') { state.mq = t.value; state.limit = PAGE; state.open = null; render(); }
    else if (t.id === 'crafts') { state.crafts = Math.min(10000, Math.max(1, +t.value || 1)); render(); }
    else if (t.id === 'repTarget') { state.repTarget = Math.max(0, +t.value || 0); store.set('repTarget', state.repTarget); render(); }
    else if (t.id === 'charLevel') { state.charLevel = Math.min(60, Math.max(1, +t.value || 60)); store.set('charLevel', state.charLevel); render(); }
    else if (t.dataset.czQty) {
      const i = +t.dataset.czQty, c = czLoad();
      czSave(c.lines.map((l, k) => (k === i ? { ...l, qty: Math.max(0, Math.min(999, Math.round(+t.value || 0))) } : l)), c.preset, c.tier);
      render();
    } else if (t.id === 'czAdd') { cz.add = t.value; render(); }
    else if (t.dataset.cartQty) {
      state.cart[t.dataset.cartQty] = Math.min(99999, Math.max(1, Math.floor(+t.value || 1)));
      saveCart();
      render();
    }
  });
  main.addEventListener('change', e => {
    const t = e.target;
    if (t.id === 'pfEasy') { pf.easy = t.checked; store.set('pf.easy', t.checked); state.limit = PAGE; render(); return; }
    if (t.id === 'rcMine') { rcl.mine = t.checked; store.set('rc.mine', t.checked); state.limit = PAGE; render(); return; }
    if (t.id === 'lvUseFavor') { lv.useFavor = t.checked; store.set('lv.useFavor', t.checked); lv.cache.clear(); render(); return; }
    if (t.id === 'slot') { state.slot = t.value; store.set('slot', t.value); state.limit = PAGE; state.open = null; render(); return; }
    if (['priced', 'withWrit', 'liquid', 'noCraft', 'forever'].includes(t.id)) {
      state[t.id] = t.checked; store.set(t.id, t.checked); state.limit = PAGE;
      if (t.id === 'noCraft') memo = new Map();
      render();
    } else if (t.id === 'onlyDeals') { state.onlyDeals = t.checked; state.limit = PAGE; render(); }
    else if (t.id === 'lvSellAH' || t.id === 'lvSkipVendor') {
      const k = t.id === 'lvSellAH' ? 'sellAH' : 'skipVendor';
      lv[k] = t.checked; store.set('lv.' + k, t.checked); lv.cache.clear(); render();
    }
    else if (t.id === 'czFlask') { cz.prefs.flask = t.checked; store.set('cz.prefs', cz.prefs); render(); }
    else if (t.id === 'czHours') {
      cz.prefs.hours[cz.raid] = Math.max(0.5, Math.min(12, +t.value || PL.raid(cz.raid).hours));
      store.set('cz.prefs', cz.prefs); render();
    }
    else if (t.id === 'minProfit') { state.minProfit = +t.value; store.set('minProfit', state.minProfit); render(); }
  });
  $('#houses').addEventListener('click', e => {
    const b = e.target.closest('button[data-realm]');
    if (!b) return;
    state.realm = b.dataset.realm; state.faction = b.dataset.f;
    store.set('realm', state.realm); store.set('faction', state.faction);
    buildPickers(); loadPrices();
  });
  // ---------- header search ----------
  const gs = $('#gsearch'), pop = $('#gsPop');
  let gsIndex = null, gsFor = null, gsHits = [], gsActive = 0;
  function searchIndex() {
    if (gsIndex && gsFor === ITEMS) return gsIndex;
    const seen = new Map();
    for (const src of [ITEMS, G.items]) for (const id in src) if (src[id][0] && !/^Item \d+$/.test(src[id][0])) seen.set(+id, src[id][0].toLowerCase());
    gsFor = ITEMS;
    gsIndex = [...seen];
    return gsIndex;
  }
  function searchHits(text) {
    const q = text.trim().toLowerCase();
    if (q.length < 2) return [];
    const items = [];
    for (const [id, name] of searchIndex()) {
      const i = name.indexOf(q);
      if (i < 0 && String(id) !== q) continue;
      items.push({ id, s: String(id) === q ? 3 : i === 0 ? 2 : name[i - 1] === ' ' ? 1 : 0, listed: P[id] ? 1 : 0, qty: ahQty(id), len: name.length });
    }
    items.sort((a, b) => b.s - a.s || b.listed - a.listed || b.qty - a.qty || a.len - b.len);
    const recipes = G.recipes.filter(r => G.learn.recipes[r.s] && r.n.toLowerCase().includes(q)).sort((a, b) => a.n.length - b.n.length).slice(0, 3);
    return [...items.slice(0, 7).map(x => ({ item: x.id })), ...recipes.map(r => ({ recipe: r }))];
  }
  function closePop() { pop.hidden = true; gs.setAttribute('aria-expanded', 'false'); }
  function renderPop() {
    const q = gs.value.trim();
    gsHits = G ? searchHits(q) : [];
    gsActive = Math.min(gsActive, Math.max(0, gsHits.length - 1));
    if (q.length < 2) return closePop();
    pop.innerHTML = (gsHits.length ? gsHits.map((h, i) => h.item
      ? `<div class="hit${i === gsActive ? ' on' : ''}" role="option" aria-selected="${i === gsActive}" data-hit="${i}">${itemHtml(h.item)}<span>${P[h.item] ? money(ahMin(h.item)) : U[h.item] ? '<span class="muted">sold out</span>' : '<span class="muted">not listed</span>'}</span></div>`
      : `<div class="hit${i === gsActive ? ' on' : ''}" role="option" aria-selected="${i === gsActive}" data-hit="${i}"><span class="rname"><span class="tag">Recipe</span> ${esc(h.recipe.n)}</span><span class="muted">${esc(G.profs[h.recipe.p])}</span></div>`).join('')
      : '<p class="none">No item or recipe has that in its name.</p>')
      + `<div class="hit all" data-hit="all"><span>Show everything matching “${esc(q)}” on the Market</span><kbd>${gsHits.length ? 'Shift ↵' : '↵'}</kbd></div>`;
    pop.hidden = false;
    gs.setAttribute('aria-expanded', 'true');
  }
  function openHit(i) {
    const h = i === 'all' ? null : gsHits[i], q = gs.value;
    closePop(); hideTip(); gs.blur();
    if (h && h.item) { gs.value = ''; return go('item/' + h.item); }
    if (h && h.recipe) { gs.value = ''; return openRecipe(h.recipe.s); }
    state.mq = q; state.onlyDeals = false; state.open = null; state.limit = PAGE;
    gs.value = '';
    if (state.tool === 'market') render(); else go('market');
  }
  gs.addEventListener('input', () => { gsActive = 0; renderPop(); });
  gs.addEventListener('focus', () => { if (gs.value.trim().length >= 2) renderPop(); });
  gs.addEventListener('blur', () => setTimeout(closePop, 150));
  gs.addEventListener('keydown', e => {
    if (e.key === 'Escape') { gs.value = ''; closePop(); gs.blur(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!gsHits.length) return;
      gsActive = (gsActive + (e.key === 'ArrowDown' ? 1 : gsHits.length - 1)) % gsHits.length;
      renderPop();
    } else if (e.key === 'Enter' && gs.value.trim()) { e.preventDefault(); openHit(e.shiftKey || !gsHits.length ? 'all' : gsActive); }
  });
  pop.addEventListener('mousedown', e => {
    const b = e.target.closest('[data-hit]');
    if (!b) return;
    e.preventDefault();
    openHit(b.dataset.hit === 'all' ? 'all' : +b.dataset.hit);
  });

  // ---------- item tooltips ----------
  const tip = $('#tip');
  const canHover = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  let tipFor = null;
  function hideTip() { tip.hidden = true; tipFor = null; }
  function tipHtml(id) {
    const it = info(id);
    if (!it) return '';
    const r = P[id], u = U[id], line = (k, v) => `<div class="tl"><span>${k}</span><b>${v}</b></div>`;
    const rows = [];
    if (r) {
      rows.push(line('Lowest', money(r[0])), line('Usual', money(r[4] || r[1])), line('For sale', num(r[2])));
      if (r[5] >= 0) rows.push(line('Sold / day', fmtSold(r[5])));
    } else if (u) rows.push(line('Sold out, usually', money(u[0])));
    else if (PT) rows.push('<div class="tl"><span>Not on this auction house</span></div>');
    if (G.vendor[id] != null) rows.push(line('Vendor sells it for', money(G.vendor[id])));
    const made = (byOut.get(+id) || []).find(x => !x.cd);
    if (made) {
      const rc = recipeCost(made, new Set([+id]));
      if (rc.cost != null) rows.push(line(`${esc(G.profs[made.p])} makes it for`, money(rc.cost / made.q)));
    }
    if (it[3]) rows.push(line('Vendor pays', money(it[3])));
    const fv = favorBy.get(+id);
    if (fv) rows.push(line("Merchant's Favor", num(fv[4])));
    const meta = itemMeta(id);
    return `<div class="tn q${it[2]}">${esc(it[0])}</div>${meta.length ? `<div class="tm">${meta.join(' · ')}</div>` : ''}${rows.join('')}`;
  }
  if (canHover) {
    document.addEventListener('mouseover', e => {
      const el = e.target.closest ? e.target.closest('[data-tip]') : null;
      if (!el || !G) { if (tipFor) hideTip(); return; }
      if (el === tipFor) return;
      const html = tipHtml(+el.dataset.tip);
      if (!html) return hideTip();
      tipFor = el;
      tip.innerHTML = html;
      tip.hidden = false;
      const r = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
      const top = r.bottom + 8 + h > window.innerHeight ? Math.max(8, r.top - h - 8) : r.bottom + 8;
      tip.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 12)) + 'px';
      tip.style.top = top + 'px';
    });
    window.addEventListener('scroll', hideTip, { passive: true });
  }
  window.addEventListener('hashchange', () => route());
  document.addEventListener('keydown', e => {
    if (e.target.matches('input, select, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
    const i = +e.key;
    if (i >= 1 && i <= TOOLS.length) go(TOOLS[i - 1]);
    else if (e.key === 'h') go('home');
    else if (e.key === '/') { e.preventDefault(); ($('#q') || gs).focus(); }
  });

  init();
})();
