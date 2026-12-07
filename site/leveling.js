// Profession leveling planner: the cheapest way from one skill to another, from the recipes the character can
// learn and today's auction house prices. Pure logic, no page access.
//
// Skill-up chance at skill s for a recipe (game rule): 100% below its yellow skill, then (grey - s) / (grey - yellow),
// none from grey on. Each step is one recipe crafted over a range of skill; its expected crafts are the sum of
// 1 / chance over that range. The route is the cheapest chain of steps (dynamic programming over skill), where a
// step costs its recipe once plus its materials, minus what the results sell for.
(function (root) {
  'use strict';

  const TIME_COST = 10;          // copper per craft added in the fastest route, so a cheaper but much slower recipe has to earn it
  const PROFIT_MIN_CHANCE = 0.25; // the profit route still needs this skill-up chance on every point
  const PREV_CAP = [75, 150, 225]; // the skill each rank lifts the cap from

  function chance(r, s) {
    if (s < r.y) return 1;
    if (r.g <= r.y || s >= r.g) return 0;
    return (r.g - s) / (r.g - r.y);
  }

  // How the character gets a recipe: { cost, kind, label } or null when they cannot.
  function acquisition(learn, faction, opts, price) {
    const both = s => !s || s === 'AH' || s.includes(faction);
    if (learn.src === 'start') return { cost: 0, kind: 'start' };
    if (learn.src === 'trainer' || learn.src === 'teacher') {
      if (learn.tf && !both(learn.tf)) return null;
      return { cost: learn.tc || 0, kind: 'trainer' };
    }
    if (!learn.ri) return null;
    const ways = [];
    if (learn.fv) {
      // sold for Merchant's Favor: only when asked for, priced at what the Favor costs to earn
      if (opts.useFavor && learn.v && learn.v.some(v => both(v[1]))) ways.push({ cost: learn.fv * (opts.favorValue || 0), kind: 'favor', favor: learn.fv });
    } else if (!opts.skipVendor && learn.v && learn.v.some(v => both(v[1])) && learn.rp) ways.push({ cost: learn.rp, kind: 'vendor' });
    const ah = price.ahMin(learn.ri);
    if (ah != null) ways.push({ cost: ah, kind: 'ah' });
    ways.sort((a, b) => a.cost - b.cost);
    return ways[0] || null;
  }

  function candidates(G, opts, price) {
    const out = [];
    for (const r of G.recipes) {
      if (r.p !== opts.prof) continue;
      const learn = G.learn.recipes[r.s];
      if (!learn || learn.spec || r.cd || opts.skip.has(r.s)) continue;
      const acq = acquisition(learn, opts.faction, opts, price);
      if (!acq) continue;
      let mats = 0, ok = true;
      const parts = r.r.map(([id, n]) => {
        const u = price.unit(id);
        if (!u) ok = false; else mats += u.c * n;
        return { id, n, u };
      });
      if (!ok) continue;
      let resale = 0;
      if (r.o) {
        const it = G.items[r.o] || [];
        const vendor = it[3] || 0;
        let ah = 0;
        if (opts.sellAH) {
          const lo = price.ahMin(r.o), med = price.ahMedian(r.o);
          if (lo != null) ah = Math.min(lo, med != null ? med : lo) * (1 - opts.ahCut);
        }
        resale = r.q * Math.max(vendor, ah);
      }
      const L = Math.max(1, learn.L || 1);
      out.push({ r, learn, acq, L, y: Math.max(r.y, L), g: r.g, mats, resale, net: mats - resale, parts, n: learn.n || 1 });
    }
    return out;
  }

  function plan(G, opts, price) {
    const from = Math.max(1, Math.min(299, opts.from | 0)), to = Math.max(from + 1, Math.min(300, opts.to | 0));
    const profit = opts.mode === 'profit';
    const cands = candidates(G, opts, price);
    const N = to - from;
    const dp = new Float64Array(N + 1).fill(Infinity);
    const choice = new Array(N + 1);
    dp[N] = 0;
    for (let i = N - 1; i >= 0; i--) {
      const s = from + i;
      for (const c of cands) {
        if (c.L > s) continue;
        const per = profit ? c.net : Math.max(c.net, 0) + TIME_COST;
        let acc = c.acq.cost;
        for (let t = s; t < to; t++) {
          const p = chance(c, t);
          if (p <= 0 || (profit && p < PROFIT_MIN_CHANCE)) break;
          acc += per / (p * c.n);
          const v = acc + dp[t + 1 - from];
          if (v < dp[i]) { dp[i] = v; choice[i] = { c, t: t + 1 }; }
        }
      }
      if (dp[i] === Infinity) break;   // nothing can be crafted here: the plan stops
    }
    // follow the choices
    const steps = [], paid = new Set();
    let i = 0;
    while (i < N && choice[i] && dp[i] < Infinity) {
      const { c, t } = choice[i], s = from + i;
      let expected = 0;
      for (let k = s; k < t; k++) expected += 1 / (chance(c, k) * c.n);
      const crafts = Math.ceil(expected - 1e-9);
      const acqCost = paid.has(c.r.s) ? 0 : c.acq.cost;
      paid.add(c.r.s);
      const last = steps[steps.length - 1];
      if (last && last.c === c) {   // the same recipe twice in a row: one step
        last.to = t; last.expected += expected; last.crafts = Math.ceil(last.expected - 1e-9);
      } else {
        steps.push({ c, from: s, to: t, expected, crafts, acqCost });
      }
      i = t - from;
    }
    for (const st of steps) {
      st.matCost = st.c.mats * st.crafts;
      st.resale = st.c.resale * st.crafts;
      st.net = st.matCost - st.resale;
    }
    const reached = steps.length ? steps[steps.length - 1].to : from;
    const ranks = ((G.learn.profs[opts.prof] || {}).ranks || []).map((k, idx) => ({ ...k, prevCap: PREV_CAP[idx] }))
      .filter(k => from <= k.prevCap && k.prevCap < Math.max(to, reached));
    const training = ranks.reduce((a, k) => a + (k.cost || 0), 0);
    const totals = {
      materials: steps.reduce((a, s) => a + s.matCost, 0),
      recipes: steps.reduce((a, s) => a + s.acqCost, 0),
      training,
      resale: steps.reduce((a, s) => a + s.resale, 0),
      crafts: steps.reduce((a, s) => a + s.crafts, 0),
    };
    totals.total = totals.materials + totals.recipes + totals.training - totals.resale;
    // shopping list: materials by item, and the recipes to buy on the auction house
    const shop = new Map();
    const add = (id, n, src, each) => { const x = shop.get(id) || { id, n: 0, src, each }; x.n += n; shop.set(id, x); };
    for (const st of steps) {
      for (const p of st.c.parts) add(p.id, p.n * st.crafts, p.u.src, p.u.c);
      if (st.acqCost && st.c.acq.kind === 'ah') add(st.c.learn.ri, 1, 'ah', st.c.acq.cost);
    }
    return { from, to, reached, complete: reached >= to, steps, ranks, totals, shop: [...shop.values()].sort((a, b) => b.n * b.each - a.n * a.each), candidates: cands.length };
  }

  root.ForeverLeveling = { plan, chance, acquisition, TIME_COST, PROFIT_MIN_CHANCE };
})(typeof window !== 'undefined' ? window : globalThis);
