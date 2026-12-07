(() => {
  'use strict';

  // ---------- helpers ----------
  const $ = (s, el = document) => el.querySelector(s);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get(k, d) { try { const v = localStorage.getItem('feh.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('feh.' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
  };
  const AH_CUT = 0.05;
  const PAGE = 150;
  const TIERS = { 75: 'Journeyman', 125: 'Expert', 200: 'Artisan' };

  function money(c) {
    if (c == null || !isFinite(c)) return '<span class="muted">n/a</span>';
    const neg = c < 0;
    c = Math.round(Math.abs(c));
    const g = Math.floor(c / 10000), s = Math.floor((c % 10000) / 100), k = c % 100;
    let h = '';
    if (g) h += `${g.toLocaleString('en-GB')}<i class="g">g</i>`;
    if (g || s) h += `${s}<i class="s">s</i>`;
    if (!g) h += `${k}<i class="c">c</i>`;
    return `<span class="money">${neg ? '−' : ''}${h}</span>`;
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
  let G = null;            // game data
  let H = null;            // houses index
  let P = {};              // prices of the selected house: id -> [min, market, qty]
  let D = {};              // deals of the selected house: id -> [units, cost]
  let ITEMS = {};          // every item seen on an auction house
  let WATCH = [];          // watchlist status from the last run
  const HIST = {};         // house id -> history (undefined = not asked, null = failed)
  const OTHER = {};        // house id -> prices, for comparing houses
  let priceError = null;
  const byOut = new Map(); // item id -> recipes that make it
  let memo = new Map();

  const state = {
    tool: store.get('tool', 'craft'),
    realm: store.get('realm', null),
    faction: store.get('faction', 'Horde'),
    prof: store.get('prof', 0),
    q: '',
    priced: store.get('priced', true),
    sort: { craft: ['y', 1], crates: ['perFav', 1], writs: ['perRep', 1], under: ['profit', -1], vend: ['profit', -1], de: ['profit', -1], gap: ['profit', -1] },
    liquid: store.get('liquid', true),
    minProfit: store.get('minProfit', 1000),
    limit: PAGE,
    open: null,
    crafts: 1,
    withCrate: store.get('withCrate', true),
    withWrit: store.get('withWrit', true),
    repTarget: store.get('repTarget', 0),
    amounts: store.get('amounts', null),
  };

  const info = id => G.items[id] || ITEMS[id] || null;
  const itemName = id => (info(id) ? info(id)[0] : `Item ${id}`);
  function itemHtml(id, count) {
    const it = info(id) || [`Item ${id}`, 0, 1, 0];
    const img = it[1] ? `<img loading="lazy" alt="" onerror="this.style.visibility='hidden'" src="https://render.worldofwarcraft.com/forever-eu/icons/56/${it[1]}.jpg">` : '<img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==">';
    return `<span class="item">${img}${count != null ? `<span class="x">${count}×</span>` : ''}<span class="q${it[2]}">${esc(it[0])}</span></span>`;
  }

  const ahMarket = id => (P[id] ? P[id][1] : null);
  const ahMin = id => (P[id] ? P[id][0] : null);
  const ahQty = id => (P[id] ? P[id][2] : 0);
  const usual = id => (P[id] ? (P[id][4] || P[id][1]) : null);
  const soldPerDay = id => (P[id] && P[id][5] >= 0 ? P[id][5] : null);
  const fmtSold = v => v == null ? '<span class="muted">n/a</span>' : v >= 10 ? Math.round(v).toLocaleString('en-GB') : v.toFixed(1);
  function moneyText(c) {
    c = Math.round(c);
    const g = Math.floor(c / 10000), sv = Math.floor((c % 10000) / 100), k = c % 100;
    return (g ? `${g.toLocaleString('en-GB')}g ` : '') + (g || sv ? `${sv}s` : '') + (g ? '' : ` ${k}c`);
  }

  // expected value of disenchanting an item (Classic table), priced on the selected house
  function deValue(id) {
    const it = info(id), T = G.disenchant;
    if (!it || !T || !T.green) return null;
    const q = it[2], ilvl = it[4], cls = it[5];
    if (!it[6] || q < 2 || q > 4 || ilvl < 5 || (cls !== 2 && cls !== 4)) return null;
    const band = t => t.find(b => ilvl >= b[0] && ilvl <= b[1]);
    let outs;
    if (q === 2) {
      const b = band(T.green);
      if (!b) return null;
      const weapon = cls === 2;
      outs = [
        { id: b[2][0], ch: weapon ? b[3][3] : b[2][3], lo: b[2][1], hi: b[2][2] },
        { id: b[3][0], ch: weapon ? b[2][3] : b[3][3], lo: b[3][1], hi: b[3][2] },
      ];
      if (b[4]) outs.push({ id: b[4][0], ch: b[4][3], lo: b[4][1], hi: b[4][2] });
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

  function buy(id) {
    const v = G.vendor[id], a = ahMarket(id);
    if (v != null && (a == null || v <= a)) return { c: v, src: 'vendor' };
    return a != null ? { c: a, src: 'ah' } : null;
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
    if (!stack.has(id)) {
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
      auctionator: `${name.replace(/\^/g, ' ')}^` + ahRows.map(r => `"${itemName(r.id)}";;0;0;0;0;0;0;0;0;;#;;${Math.ceil(r.n)}`).join('^'),
      text: rows.map(r => `${Math.ceil(r.n)} x ${itemName(r.id)}${r.src === 'vendor' ? ' (vendor)' : ''}`).join('\n'),
    };
  }
  const srcTag = u => !u ? '<span class="tag warn">no price</span>'
    : u.src === 'craft' ? '<span class="tag craft">craft</span>'
    : u.src === 'vendor' ? '<span class="tag">vendor</span>' : '<span class="tag">AH</span>';

  // ---------- loading ----------
  async function getJson(url) {
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return r.json();
  }
  function currentHouse() {
    return H && H.houses.find(h => h.realm === state.realm && h.faction === state.faction);
  }
  async function loadPrices() {
    const h = currentHouse();
    P = {}; D = {}; memo = new Map(); priceError = null;
    const scan = $('#scan');
    if (!h) { priceError = 'No price data for this auction house yet.'; scan.textContent = 'No data'; render(); return; }
    scan.textContent = 'Loading prices…'; scan.classList.remove('stale');
    try {
      const d = await getJson(`data/prices/${h.id}.json`);
      if (currentHouse() !== h) return;
      P = d.p; D = d.d || {};
      const hours = (Date.now() / 1000 - d.t) / 3600;
      scan.textContent = `Prices from ${ago(d.t)}`;
      scan.title = `${Object.keys(P).length.toLocaleString('en-GB')} items, scanned ${new Date(d.t * 1000).toLocaleString()}`;
      scan.classList.toggle('stale', hours > 3);
    } catch (e) {
      priceError = 'Prices could not be loaded. Try again in a few minutes.';
      scan.textContent = 'Prices unavailable';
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
    const sel = $('#realm');
    sel.innerHTML = H.realms.filter(r => H.houses.some(h => h.realm === r.key))
      .map(r => `<option value="${esc(r.key)}">${esc(r.name)}</option>`).join('');
    if (!H.houses.some(h => h.realm === state.realm)) state.realm = (H.realms.find(r => H.houses.some(h => h.realm === r.key)) || {}).key;
    sel.value = state.realm;
    const seg = $('#faction');
    const factions = ['Alliance', 'Horde', 'Blackwater'].filter(f => H.houses.some(h => h.realm === state.realm && h.faction === f));
    if (!factions.includes(state.faction)) state.faction = factions[0];
    seg.innerHTML = factions.map(f => `<button role="radio" aria-checked="${f === state.faction}" data-f="${f}">${f}</button>`).join('');
  }
  async function init() {
    try {
      G = await getJson('data/gamedata.json');
    } catch (e) {
      $('#main').innerHTML = '<p class="state err">Game data could not be loaded. Reload the page to try again.</p>';
      return;
    }
    for (const r of G.recipes) if (r.o) { if (!byOut.has(r.o)) byOut.set(r.o, []); byOut.get(r.o).push(r); }
    try {
      H = await getJson('data/prices/houses.json');
    } catch (e) {
      H = { realms: [], houses: [] };
    }
    buildPickers();
    setTool(state.tool, true);
    getJson('data/items.json').then(d => { ITEMS = d; render(); }).catch(() => {});
    getJson('data/watch.json').then(d => { WATCH = d; render(); }).catch(() => {});
    await loadPrices();
  }

  // ---------- rendering ----------
  function setTool(t, quiet) {
    if (!['craft', 'crates', 'consum', 'deals', 'watch'].includes(t)) t = 'craft';
    state.tool = t; state.open = null; state.limit = PAGE;
    store.set('tool', t);
    document.querySelectorAll('#tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.tool === t));
    if (!quiet) render();
  }
  function sortRows(rows, [key, dir]) {
    return rows.sort((a, b) => {
      const x = a[key], y = b[key];
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return (typeof x === 'string' ? x.localeCompare(y) : x - y) * dir;
    });
  }
  function th(tool, key, label, num) {
    const [k, d] = state.sort[tool];
    const a = k === key ? ` aria-sort="${d > 0 ? 'ascending' : 'descending'}"` : '';
    return `<th class="sort${num ? ' num' : ''}" data-sort="${tool}:${key}"${a} tabindex="0">${label}</th>`;
  }
  function render() {
    if (!G) return;
    const keep = document.activeElement && document.activeElement.id;
    const pos = keep && document.activeElement.selectionStart;
    const main = $('#main');
    const banner = priceError ? `<p class="state err">${esc(priceError)}</p>` : '';
    const views = { craft: viewCraft, crates: viewCrates, consum: viewConsum, deals: viewDeals, watch: viewWatch };
    main.innerHTML = banner + views[state.tool]();
    if (keep && $('#' + keep)) {
      const el = $('#' + keep);
      el.focus();
      if (pos != null && el.setSelectionRange && el.type !== 'number') { try { el.setSelectionRange(pos, pos); } catch (e) { /* not a text field */ } }
    }
  }

  // ----- crafting -----
  function craftRows() {
    const q = state.q.trim().toLowerCase();
    const rows = [];
    for (const r of G.recipes) {
      if (state.prof && r.p !== state.prof) continue;
      if (q && !r.n.toLowerCase().includes(q)) continue;
      const rc = recipeCost(r, new Set(r.o ? [r.o] : []));
      const cost = rc.cost == null ? null : rc.cost / r.q;
      const ah = r.o ? ahMarket(r.o) : null;
      const min = r.o ? ahMin(r.o) : null;
      if (state.priced && (cost == null || (r.o && ah == null))) continue;
      rows.push({
        r, rc, name: r.n, y: r.y, cost, ah, sold: r.o ? soldPerDay(r.o) : null,
        diff: cost != null && ah != null ? ah - cost : null,
        profit: cost != null && min != null ? min * (1 - AH_CUT) - cost : null,
      });
    }
    return sortRows(rows, state.sort.craft);
  }
  function viewCraft() {
    const rows = craftRows();
    const both = rows.filter(x => x.diff != null);
    const figures = `<div class="figures">
      <div class="figure"><div class="k">Recipes shown</div><div class="v">${rows.length.toLocaleString('en-GB')}</div><div class="s">of ${G.recipes.length.toLocaleString('en-GB')} in the game data</div></div>
      <div class="figure"><div class="k">Cheaper to craft than buy</div><div class="v">${both.filter(x => x.diff > 0).length.toLocaleString('en-GB')}</div><div class="s">of ${both.length.toLocaleString('en-GB')} with both prices</div></div>
      <div class="figure"><div class="k">Sell for more than they cost</div><div class="v">${rows.filter(x => x.profit > 0).length.toLocaleString('en-GB')}</div><div class="s">at the lowest listing, after the AH cut</div></div>
    </div>`;
    const chips = [[0, 'All'], ...Object.entries(G.profs).map(([id, n]) => [+id, n]).sort((a, b) => a[1].localeCompare(b[1]))]
      .map(([id, n]) => `<button class="chip" data-prof="${id}" aria-pressed="${state.prof === id}">${esc(n)}</button>`).join('');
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
        <td class="num">${r.o ? money(x.ah) : '<span class="muted">n/a</span>'}</td>
        <td>${verdict}</td>
        <td class="num">${x.profit == null ? '<span class="muted">n/a</span>' : `<span class="${x.profit > 0 ? 'pos' : 'neg'}">${money(x.profit)}</span>`}</td>
        <td class="num">${fmtSold(x.sold)}</td>
      </tr>${open ? craftDetail(x) : ''}`;
    }).join('');
    return `<h2>Crafting prices</h2>
      <p class="lede">What each recipe costs to craft from the auction house, against buying the finished item. Click a recipe for its materials and a shopping list.</p>
      ${figures}
      <div class="bar">
        <input type="search" id="q" placeholder="Search recipes (press /)" value="${esc(state.q)}" aria-label="Search recipes">
        <label class="check"><input type="checkbox" id="priced" ${state.priced ? 'checked' : ''}> Only recipes with prices</label>
      </div>
      <div class="chips" role="group" aria-label="Profession">${chips}</div>
      <div class="bar"></div>
      ${rows.length ? `<div class="tablewrap"><table>
        <thead><tr>${th('craft', 'name', 'Recipe')}${th('craft', 'y', 'Skill', 1)}${th('craft', 'cost', 'Craft cost', 1)}${th('craft', 'ah', 'AH price', 1)}${th('craft', 'diff', 'Cheaper to')}${th('craft', 'profit', 'Profit if sold', 1)}${th('craft', 'sold', 'Sold / day', 1)}</tr></thead>
        <tbody>${body}</tbody></table></div>
        ${rows.length > state.limit ? `<button class="btn more" id="more">Show ${Math.min(PAGE, rows.length - state.limit)} more of ${(rows.length - state.limit).toLocaleString('en-GB')}</button>` : ''}
        <p class="note">Skill shows where the recipe turns yellow and grey. Prices are per item made. "AH price" is the market price; profit uses the lowest listing. "Sold / day" counts listings that left the auction house early, so it includes cancelled ones: read it as an upper estimate.</p>`
        : `<p class="state">No recipes match. ${state.priced ? 'Untick "Only recipes with prices" to see recipes without auction data.' : 'Try a different search.'}</p>`}`;
  }
  function craftDetail(x) {
    const r = x.r, n = Math.max(1, state.crafts | 0);
    const rowsHtml = x.rc.parts.map(p => `<tr>
      <td class="name">${itemHtml(p.id)}</td>
      <td class="num">${(p.n * n).toLocaleString('en-GB')}</td>
      <td class="num">${money(p.u && p.u.c)}</td>
      <td>${srcTag(p.u)}</td>
      <td class="num">${money(p.u && p.u.c * p.n * n)}</td></tr>`).join('');
    const made = r.q * n;
    const extra = r.o && P[r.o] ? `<p class="note">On the AH now: ${ahQty(r.o).toLocaleString('en-GB')} for sale, lowest ${money(ahMin(r.o))}, market ${money(ahMarket(r.o))}.</p>` : '';
    return `<tr class="detail"><td colspan="7"><div class="detail-grid">
      <div><table>
        <thead><tr><th>Material</th><th class="num">Need</th><th class="num">Each</th><th>Cheapest from</th><th class="num">Total</th></tr></thead>
        <tbody>${rowsHtml}<tr class="total"><td>${n} craft${n > 1 ? 's' : ''}, makes ${made.toLocaleString('en-GB')}</td><td></td><td></td><td></td><td class="num">${money(x.rc.cost == null ? null : x.rc.cost * n)}</td></tr></tbody>
      </table>${extra}
      <p class="note">Materials tagged "craft" are cheaper to make yourself; the shopping list replaces them with their own materials.</p>
      ${r.o ? deHtml(r.o) + chartHtml(r.o) : ''}</div>
      <div class="side">
        <label>Number of crafts <input type="number" id="crafts" min="1" max="10000" value="${n}"></label>
        <button class="btn primary" data-copy="auctionator">Copy Auctionator list</button>
        <button class="btn" data-copy="text">Copy as plain text</button>
      </div></div></td></tr>`;
  }

  // ----- crates and writs -----
  function crateRows() {
    return G.crates.crates.map(c => {
      const rw = G.crates.rewards[c.t] || { fav: [0, 0], money: [0, 0], sure: [] };
      const opts = c.f.map(([n, id]) => { const u = unit(id); return { n, id, u, total: u ? u.c * n : null }; });
      const best = opts.filter(o => o.total != null).sort((a, b) => a.total - b.total)[0] || null;
      const fav = rw.fav[c.q - 1], coin = rw.money[c.q - 1];
      const cratePrice = ahMarket(c.id);
      const net = best ? best.total - coin + (state.withCrate ? (cratePrice || 0) : 0) : null;
      return {
        c, opts, best, fav, coin, cratePrice, name: c.n, lvl: c.lvl, fill: best && best.total,
        sure: !!(rw.sure && rw.sure[c.q - 1]), net, perFav: net != null && fav ? net / fav : null,
      };
    });
  }
  function writRows() {
    return G.writs.map(w => {
      const u = unit(w.item);
      const itemCost = u ? u.c * w.q : null;
      const writPrice = ahMarket(w.id);
      const net = itemCost == null ? null : itemCost + (state.withWrit ? (writPrice || 0) : 0);
      return { w, u, name: w.n, rep: w.rep, itemCost, writPrice, net, perRep: net != null ? net / w.rep : null };
    });
  }
  function viewCrates() {
    const crates = sortRows(crateRows(), state.sort.crates);
    const writs = sortRows(writRows(), state.sort.writs);
    const bestCrate = crates.filter(x => x.perFav != null).sort((a, b) => a.perFav - b.perFav)[0];
    // rep planner: cheapest writs first, each order once
    const picked = new Set();
    let planRep = 0, planCost = 0;
    if (state.repTarget > 0) {
      for (const x of writs.filter(x => x.perRep != null).sort((a, b) => a.perRep - b.perRep)) {
        if (planRep >= state.repTarget) break;
        picked.add(x.w.id); planRep += x.rep; planCost += x.net;
      }
    }
    const receipt = bestCrate ? bestCrate.perFav * 15 : null;
    const figures = `<div class="figures">
      <div class="figure"><div class="k">Cheapest Merchant's Favor</div><div class="v">${bestCrate ? money(bestCrate.perFav) + ' each' : 'n/a'}</div><div class="s">${bestCrate ? esc(bestCrate.c.n) + ', filled with ' + esc(itemName(bestCrate.best.id)) : 'No prices yet'}</div></div>
      <div class="figure"><div class="k">Forged Delivery Receipt</div><div class="v">${receipt != null ? money(receipt * 2) + ' per 100 rep' : 'n/a'}</div><div class="s">15 Favor for 50 rep, plus an empty crate</div></div>
      <div class="figure"><div class="k">Reputation plan</div><div class="v">${state.repTarget > 0 ? (picked.size ? money(planCost) : 'n/a') : 'Set a target below'}</div><div class="s">${state.repTarget > 0 && picked.size ? `${picked.size} writ${picked.size > 1 ? 's' : ''} for ${planRep.toLocaleString('en-GB')} rep${planRep < state.repTarget ? ' (not enough priced writs)' : ''}` : 'Cheapest writs to reach a rep amount'}</div></div>
    </div>`;
    const crateBody = crates.map(x => {
      const open = state.open === 'c' + x.c.id;
      return `<tr class="row${open ? ' open' : ''}" data-open="c${x.c.id}" tabindex="0" aria-expanded="${open}">
        <td class="name">${itemHtml(x.c.id)}<span class="tag">${x.c.q === 2 ? 'green' : 'white'}</span></td>
        <td class="num">${x.c.lvl}</td>
        <td class="name">${x.best ? itemHtml(x.best.id, x.best.n) + srcTag(x.best.u) : '<span class="muted">No prices</span>'}</td>
        <td class="num">${money(x.fill)}</td>
        <td class="num">${money(x.cratePrice)}</td>
        <td class="num">${money(x.coin)}</td>
        <td class="num">${x.sure ? '' : '<span class="muted" title="Reward not yet confirmed in game">~</span>'}${x.fav}</td>
        <td class="num">${money(x.perFav)}</td></tr>${open ? `<tr class="detail"><td colspan="8"><table>
          <thead><tr><th>Fill option</th><th class="num">Each</th><th>Cheapest from</th><th class="num">Total</th></tr></thead>
          <tbody>${x.opts.map(o => `<tr><td class="name">${itemHtml(o.id, o.n)}</td><td class="num">${money(o.u && o.u.c)}</td><td>${srcTag(o.u)}</td><td class="num">${money(o.total)}</td></tr>`).join('')}</tbody></table>
          <p class="note">Any one option fills the crate.${x.cratePrice != null ? ` The crate itself is ${money(x.cratePrice)} on the AH.` : ''}</p></td></tr>` : ''}`;
    }).join('');
    const writBody = writs.map(x => `<tr class="${picked.has(x.w.id) ? 'picked' : ''}">
        <td class="name">${itemHtml(x.w.item, x.w.q > 1 ? x.w.q : null)}${picked.has(x.w.id) ? '<span class="tag craft">in plan</span>' : ''}</td>
        <td>${TIERS[x.rep] || ''}</td>
        <td class="num">${money(x.itemCost)}${srcTag(x.u)}</td>
        <td class="num">${money(x.writPrice)}</td>
        <td class="num">${x.rep}</td>
        <td class="num">${money(x.perRep)}</td></tr>`).join('');
    return `<h2>Crates &amp; Writs</h2>
      <p class="lede">The cheapest way to fill each Waylaid Crate for Merchant's Favor, and what each Craftsman's Writ costs per point of reputation.</p>
      ${figures}
      <h3>Waylaid Crates</h3>
      <div class="bar"><label class="check"><input type="checkbox" id="withCrate" ${state.withCrate ? 'checked' : ''}> Add the price of buying the crate on the AH</label></div>
      <div class="tablewrap"><table>
        <thead><tr>${th('crates', 'name', 'Crate')}${th('crates', 'lvl', 'Level', 1)}<th>Cheapest fill</th>${th('crates', 'fill', 'Fill cost', 1)}${th('crates', 'cratePrice', 'Crate on AH', 1)}${th('crates', 'coin', 'Coin back', 1)}${th('crates', 'fav', 'Favor', 1)}${th('crates', 'perFav', 'Cost per Favor', 1)}</tr></thead>
        <tbody>${crateBody}</tbody></table></div>
      <p class="note">Cost per Favor is the fill cost (plus the crate, if ticked) minus the coin reward, divided by the Favor. Rewards marked ~ are not yet confirmed in game. Click a crate for every fill option.</p>
      <h3>Craftsman's Writs</h3>
      <div class="bar">
        <label class="field"><span>Reputation needed</span><input type="number" id="repTarget" min="0" max="100000" step="25" value="${state.repTarget || ''}" placeholder="e.g. 3000"></label>
        <label class="check"><input type="checkbox" id="withWrit" ${state.withWrit ? 'checked' : ''}> Add the price of buying the writ on the AH</label>
      </div>
      <div class="tablewrap"><table>
        <thead><tr>${th('writs', 'name', 'Item to hand in')}<th>Tier</th>${th('writs', 'itemCost', 'Item cost', 1)}${th('writs', 'writPrice', 'Writ on AH', 1)}${th('writs', 'rep', 'Rep', 1)}${th('writs', 'perRep', 'Cost per rep', 1)}</tr></thead>
        <tbody>${writBody}</tbody></table></div>
      <p class="note">Item cost is the cheaper of buying the item or crafting it. The plan picks the cheapest writs first and uses each order once; coin rewards from writs are not counted.</p>`;
  }

  // ----- consumables -----
  function amounts() {
    if (!state.amounts) state.amounts = { ...((G.consumables.presets[0] || {}).items || {}) };
    return state.amounts;
  }
  function consumList() {
    const list = new Map();
    for (const [id, n] of Object.entries(amounts())) if (n > 0) shopping(+id, n, list);
    return list;
  }
  function viewConsum() {
    const am = amounts();
    let total = 0, unpriced = 0;
    const body = G.consumables.groups.map(g => `<tr class="group"><td colspan="6">${esc(g.name)}</td></tr>` + g.items.map(id => {
      const u = unit(id), n = am[id] || 0;
      const craft = (byOut.get(id) || []).filter(r => !r.cd).map(r => { const c = recipeCost(r, new Set([id])); return c.cost == null ? null : c.cost / r.q; }).filter(c => c != null).sort((a, b) => a - b)[0];
      if (n > 0) { if (u) total += u.c * n; else unpriced++; }
      return `<tr><td class="name">${itemHtml(id)}</td>
        <td class="num">${money(ahMarket(id))}</td>
        <td class="num">${money(craft)}</td>
        <td class="num">${money(u && u.c)}${srcTag(u)}</td>
        <td class="num"><input class="qty" type="number" min="0" max="999" value="${n || ''}" placeholder="0" data-amount="${id}" id="am${id}" aria-label="Amount of ${esc(itemName(id))}"></td>
        <td class="num">${n > 0 ? money(u && u.c * n) : '<span class="muted">·</span>'}</td></tr>`;
    }).join('')).join('');
    const presets = G.consumables.presets.map((p, i) => `<button class="chip" data-preset="${i}">${esc(p.name)}</button>`).join('');
    return `<h2>Raid consumables</h2>
      <p class="lede">What a raid night costs at today's prices. Start from a role, then set your own amounts; they are remembered on this device.</p>
      <div class="figures">
        <div class="figure"><div class="k">Your list costs</div><div class="v">${money(total)}</div><div class="s">${unpriced ? `${unpriced} item${unpriced > 1 ? 's' : ''} without a price not counted` : 'using the cheaper of buying or crafting'}</div></div>
      </div>
      <div class="bar"><span class="muted">Start from</span><div class="chips">${presets}</div>
        <button class="chip" data-preset="-1">Clear</button></div>
      <div class="tablewrap"><table>
        <thead><tr><th>Consumable</th><th class="num">AH price</th><th class="num">Craft cost</th><th class="num">Cheapest</th><th class="num">Amount</th><th class="num">Total</th></tr></thead>
        <tbody>${body}<tr class="total"><td>Total</td><td></td><td></td><td></td><td></td><td class="num">${money(total)}</td></tr></tbody></table></div>
      <div class="bar"><button class="btn primary" data-copy="auctionator">Copy Auctionator list</button><button class="btn" data-copy="text">Copy as plain text</button></div>
      <p class="note">${esc(G.consumables.note || '')} The shopping list buys materials where crafting is cheaper.</p>`;
  }

  // ----- deals -----
  function dealTable(key, cols, rows, empty) {
    const shown = sortRows(rows, state.sort[key]).slice(0, 60);
    if (!shown.length) return `<p class="state">${empty}</p>`;
    const head = cols.map(c => c.key ? th(key, c.key, c.label, c.num) : `<th${c.num ? ' class="num"' : ''}>${c.label}</th>`).join('');
    const body = shown.map(x => {
      const open = state.open === key + x.id;
      return `<tr class="row${open ? ' open' : ''}" data-open="${key}${x.id}" tabindex="0" aria-expanded="${open}">${cols.map(c => `<td class="${c.num ? 'num' : 'name'}">${c.cell(x)}</td>`).join('')}</tr>` +
        (open ? `<tr class="detail"><td colspan="${cols.length}">${P[x.id] ? `<p class="note">On the AH now: ${ahQty(x.id).toLocaleString('en-GB')} for sale, lowest ${money(ahMin(x.id))}, market ${money(ahMarket(x.id))}, median ${money(P[x.id][3])}${P[x.id][4] ? `, 7-day average ${money(P[x.id][4])}` : ''}.</p>` : ''}${deHtml(x.id)}${chartHtml(x.id)}</td></tr>` : '');
    }).join('');
    return `<div class="tablewrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>${rows.length > 60 ? `<p class="note">Showing the best 60 of ${rows.length.toLocaleString('en-GB')}.</p>` : ''}`;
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
      under.push({ ...base(id), units, each: cost / units, ref, cost, profit: units * ref * (1 - AH_CUT) - cost });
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
    if (!oh) gapHtml = '<p class="state">Pick Alliance or Horde above to compare it with Blackwater on the same realm.</p>';
    else if (OTHER[oh.id] === undefined) { loadOther(oh.id); gapHtml = '<p class="state">Loading Blackwater prices…</p>'; }
    else if (!OTHER[oh.id]) gapHtml = '<p class="state err">Blackwater prices could not be loaded.</p>';
    else {
      const O = OTHER[oh.id], gap = [];
      for (const id of Object.keys(P)) {
        const a = P[id], b = O[id];
        if (!b) continue;
        // sell at the lower of the lowest listing and the median, so one odd listing cannot fake a gap
        const sellHere = Math.min(a[0], a[3]) * (1 - AH_CUT) - b[0];
        const sellThere = Math.min(b[0], b[3]) * (1 - AH_CUT) - a[0];
        // until sales data exists for the selling side, drop gaps over 4x: they are stray listings, not a market
        const wild = (sell, buyMedian, sold) => sold < 0 && sell > 4 * buyMedian;
        if (wild(Math.min(a[0], a[3]), b[3], a[5]) && wild(Math.min(b[0], b[3]), a[3], b[5])) continue;
        if (sellHere > 0 && a[2] >= 5 && !wild(Math.min(a[0], a[3]), b[3], a[5])) gap.push({ ...base(id), dir: `Blackwater → ${state.faction}`, buy: b[0], sellAt: Math.min(a[0], a[3]), profit: sellHere });
        else if (sellThere > 0 && b[2] >= 5 && !wild(Math.min(b[0], b[3]), a[3], b[5])) gap.push({ ...base(id), sold: b[5] >= 0 ? b[5] : null, dir: `${state.faction} → Blackwater`, buy: a[0], sellAt: Math.min(b[0], b[3]), profit: sellThere });
      }
      gapHtml = dealTable('gap', [nameCol, { label: 'Buy on → sell on', cell: x => esc(x.dir) },
        { key: 'buy', label: 'Buy at', num: 1, cell: x => money(x.buy) }, { key: 'sellAt', label: 'Sells at', num: 1, cell: x => money(x.sellAt) },
        soldCol, profitCol('Gap each')], gap.filter(keep), 'No price gaps above your minimum right now.');
    }
    const opts = [[100, '1s'], [1000, '10s'], [10000, '1g'], [50000, '5g'], [200000, '20g']]
      .map(([v, l]) => `<option value="${v}"${state.minProfit === v ? ' selected' : ''}>${l}</option>`).join('');
    const noHistory = Object.values(P).every(r => !r[4]);
    return `<h2>Deals</h2>
      <p class="lede">Listings worth buying right now on the selected auction house. Click an item for its price history.</p>
      <div class="bar">
        <label class="field"><span>Minimum profit</span><select id="minProfit">${opts}</select></label>
        <label class="check"><input type="checkbox" id="liquid" ${state.liquid ? 'checked' : ''}> Hide items that sell less than once a day</label>
      </div>
      ${noHistory ? '<p class="note">Price history started on 7 December 2026. Until a week has built up, "usual price" is today\'s market price, not a 7-day average, and "Sold / day" is based on a few scans.</p>' : ''}
      <h3>Listed under the usual price</h3>
      <p class="lede">Units listed at 70% or less of the usual price (the 7-day average market price). Profit is what reselling them at the usual price would make after the AH cut.</p>
      ${dealTable('under', [nameCol, { key: 'units', label: 'Units', num: 1, cell: x => x.units.toLocaleString('en-GB') },
        { key: 'each', label: 'Buy at (avg)', num: 1, cell: x => money(x.each) }, { key: 'ref', label: 'Usual price', num: 1, cell: x => money(x.ref) },
        { key: 'cost', label: 'Cost for all', num: 1, cell: x => money(x.cost) }, soldCol, profitCol('Profit')], under.filter(keep), 'Nothing listed far enough under its usual price right now.')}
      <h3>Cheaper on one house than the other</h3>
      <p class="lede">Items whose lowest listing on one house is under the going price on the other, on the same realm.</p>
      ${gapHtml}
      <h3>Worth more disenchanted</h3>
      <p class="lede">Gear whose lowest listing costs less than the materials it disenchants into. Needs Enchanting.</p>
      ${dealTable('de', [nameCol, { key: 'min', label: 'Lowest listing', num: 1, cell: x => money(x.min) },
        { key: 'value', label: 'Disenchant value', num: 1, cell: x => money(x.value) }, profitCol('Gain each')], de.filter(x => x.profit >= state.minProfit), 'No gear is listed under its disenchant value right now.')}
      <h3>Sells to a vendor for more</h3>
      <p class="lede">Items whose lowest listing is under the vendor sell price. Only the lowest listing is known, so there may be just one.</p>
      ${dealTable('vend', [nameCol, { key: 'min', label: 'Lowest listing', num: 1, cell: x => money(x.min) },
        { key: 'sell', label: 'Vendor pays', num: 1, cell: x => money(x.sell) }, profitCol('Gain each')], vend.filter(x => x.profit >= state.minProfit), 'Nothing is listed under its vendor price right now.')}
      <p class="note">Profits assume a 5% auction house cut. The disenchant table is the Classic one and is not yet confirmed for Forever.</p>`;
  }

  // ----- watchlist -----
  function viewWatch() {
    const realmName = k => ((H.realms.find(r => r.key === k) || {}).name || k);
    const rows = WATCH.map(w => `<tr class="${w.hit ? 'picked' : ''}">
      <td class="name">${itemHtml(w.item)}${w.hit ? '<span class="tag craft">under your limit</span>' : ''}</td>
      <td>${esc(realmName(w.realm))} ${esc(w.faction)}</td>
      <td class="num">${money(w.min)}</td><td class="num">${money(w.below)}</td></tr>`).join('');
    return `<h2>Watchlist</h2>
      <p class="lede">Items you want to hear about when they drop below a price. Each scan checks them and posts to your Discord channel the first time one goes under its limit.</p>
      ${WATCH.length ? `<div class="tablewrap"><table><thead><tr><th>Item</th><th>Auction house</th><th class="num">Lowest listing</th><th class="num">Your limit</th></tr></thead><tbody>${rows}</tbody></table></div>`
        : '<p class="state">The watchlist is empty.</p>'}
      <p class="note">The list lives in <code>data/watchlist.json</code> in the repository. Discord messages need a webhook address saved as the repository secret <code>DISCORD_WEBHOOK_URL</code>.</p>`;
  }

  // ---------- events ----------
  const main = $('#main');
  main.addEventListener('click', e => {
    const t = e.target;
    const sortTh = t.closest('th[data-sort]');
    if (sortTh) {
      const [tool, key] = sortTh.dataset.sort.split(':');
      const cur = state.sort[tool];
      state.sort[tool] = cur[0] === key ? [key, -cur[1]] : [key, ['name', 'y', 'perFav', 'perRep', 'cost', 'lvl', 'buy', 'each', 'min'].includes(key) ? 1 : -1];
      return render();
    }
    const chip = t.closest('[data-prof]');
    if (chip) { state.prof = +chip.dataset.prof; store.set('prof', state.prof); state.limit = PAGE; state.open = null; return render(); }
    const preset = t.closest('[data-preset]');
    if (preset) {
      const i = +preset.dataset.preset;
      state.amounts = i < 0 ? {} : { ...G.consumables.presets[i].items };
      store.set('amounts', state.amounts);
      return render();
    }
    if (t.id === 'more') { state.limit += PAGE; return render(); }
    const cp = t.closest('[data-copy]');
    if (cp) {
      let name, list;
      if (state.tool === 'consum') { name = 'Raid consumables'; list = consumList(); }
      else {
        const r = G.recipes.find(r => r.s === state.open);
        if (!r) return;
        name = r.n; list = new Map();
        const n = Math.max(1, state.crafts | 0);
        for (const [id, cnt] of r.r) shopping(id, cnt * n, list);
      }
      if (!list.size) return toast('Nothing to copy yet');
      const s = listStrings(name, list);
      return copy(cp.dataset.copy === 'text' ? s.text : s.auctionator, cp.dataset.copy === 'text' ? 'Shopping list' : 'Auctionator list');
    }
    if (t.closest('.detail')) return;
    const row = t.closest('tr[data-open]');
    if (row) {
      const id = /^\d+$/.test(row.dataset.open) ? +row.dataset.open : row.dataset.open;
      state.open = state.open === id ? null : id;
      state.crafts = 1;
      render();
    }
  });
  main.addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('tr[data-open], th[data-sort]')) { e.preventDefault(); e.target.click(); }
    if (e.key === 'Escape' && e.target.id === 'q' && state.q) { state.q = ''; render(); }
  });
  main.addEventListener('input', e => {
    const t = e.target;
    if (t.id === 'q') { state.q = t.value; state.limit = PAGE; state.open = null; render(); }
    else if (t.id === 'crafts') { state.crafts = Math.min(10000, Math.max(1, +t.value || 1)); render(); }
    else if (t.id === 'repTarget') { state.repTarget = Math.max(0, +t.value || 0); store.set('repTarget', state.repTarget); render(); }
    else if (t.dataset.amount) {
      const n = Math.min(999, Math.max(0, Math.floor(+t.value || 0)));
      if (n) amounts()[t.dataset.amount] = n; else delete amounts()[t.dataset.amount];
      store.set('amounts', state.amounts);
      render();
    }
  });
  main.addEventListener('change', e => {
    const t = e.target;
    if (['priced', 'withCrate', 'withWrit', 'liquid'].includes(t.id)) { state[t.id] = t.checked; store.set(t.id, t.checked); state.limit = PAGE; render(); }
    else if (t.id === 'minProfit') { state.minProfit = +t.value; store.set('minProfit', state.minProfit); render(); }
  });
  $('#tabs').addEventListener('click', e => { const b = e.target.closest('button[data-tool]'); if (b) setTool(b.dataset.tool); });
  $('#realm').addEventListener('change', e => { state.realm = e.target.value; store.set('realm', state.realm); buildPickers(); loadPrices(); });
  $('#faction').addEventListener('click', e => {
    const b = e.target.closest('button[data-f]');
    if (!b) return;
    state.faction = b.dataset.f; store.set('faction', state.faction); buildPickers(); loadPrices();
  });
  document.addEventListener('keydown', e => {
    if (e.target.matches('input, select, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
    const tool = { 1: 'craft', 2: 'crates', 3: 'consum', 4: 'deals', 5: 'watch' }[e.key];
    if (tool) setTool(tool);
    else if (e.key === '/' && $('#q')) { e.preventDefault(); $('#q').focus(); }
  });

  init();
})();
