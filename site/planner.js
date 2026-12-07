// Raid consumables planner: pure logic, no page access. Works on the "consumables" block of gamedata.json.
// Rules (as on the cheatsheet's planner):
//   flask               one per 2 hours, counted only when "count the flask" is on
//   elixirs, weapon     one per duration for the length of the night
//   attack power, opt   listed but optional (0 by default)
//   food, potions       one per boss; multiplied by the wipe preset
//   extras              optional, for the night
(function (root) {
  'use strict';

  function create(C) {
    const cat = new Map(C.catalog.map(([id, name, kind, group, lasts]) => [id, { id, name, kind, group, lasts }]));
    const first = e => (Array.isArray(e) ? e[0] : e);
    const item = id => cat.get(id) || null;
    const raid = key => C.raids.find(r => r.key === key) || C.raids[C.raids.length - 1];
    const spec = key => C.specs.find(s => s.key === key) || C.specs.find(s => s.key === 'warrior-dps');

    // the picks for one slot: the S-tier list, or the budget list laid over it
    function slot(sp, name, tier) {
      const sheet = sp.sheet, base = sheet[name] || [];
      if (tier !== 'budget') return base;
      if (name === 'flask') return [];
      const over = (sheet.budget || {})[name];
      if (!over || !over.length) return base;
      const out = base.slice(), extra = [];
      over.forEach((e, i) => {
        if (name !== 'elixirs') { if (i < out.length) out[i] = e; else extra.push(e); return; }
        // a budget elixir replaces the S-tier elixir of the same kind
        const g = (item(first(e)) || {}).group;
        const at = out.findIndex(x => (item(first(x)) || {}).group === g);
        if (at >= 0) out[at] = e; else extra.push(e);
      });
      return out.concat(extra);
    }

    function lines(sp, rd, tier) {
      const sheet = sp.sheet;
      const L = (list, per, optional) => list.map(e => (optional ? { id: first(e), per, x: 1, optional: true } : { id: first(e), per, x: 1 }));
      const out = [
        ...L(slot(sp, 'flask', tier), 'time', true),
        ...L(slot(sp, 'elixirs', tier), 'time'),
        ...(sheet.ap && sheet.ap.length ? L([sheet.ap[0]], 'time', true) : []),
        ...L(sheet.opt || [], 'time', true),
        ...L(slot(sp, 'food', tier), 'boss'),
        ...L(slot(sp, 'potions', tier), 'boss'),
        ...L(slot(sp, 'weapon', tier), 'time'),
        ...L(sheet.extras || [], 'fixed', true),
      ];
      const have = new Set(out.map(l => l.id));
      return out.concat(rd.extra.filter(e => !have.has(e.id)).map(e => ({ ...e })));
    }

    function baseQty(line, rd, hours, countFlask) {
      const it = item(line.id);
      if (line.optional && !(countFlask && it && it.kind === 'flask')) return 0;
      if (line.per === 'boss') return rd.bosses * line.x;
      if (line.per === 'fixed') return line.x;
      return Math.max(1, Math.ceil(60 * Math.max(0.25, hours) / ((it && it.lasts) || 60))) * line.x;
    }
    function qty(line, rd, hours, countFlask, preset) {
      if (line.qty != null) return Math.max(0, Math.round(line.qty));
      const base = baseQty(line, rd, hours, countFlask);
      const mult = (C.presets.find(p => p.key === preset) || { mult: 1 }).mult;
      const kind = (item(line.id) || {}).kind;
      return kind === 'potion' || kind === 'food' ? Math.ceil(base * mult) : base;
    }
    function cadence(line) {
      if (line.per === 'boss') return line.x > 1 ? `${line.x} per boss` : 'one per boss';
      if (line.per === 'fixed') return 'for the night';
      const lasts = (item(line.id) || {}).lasts || 60;
      return `${line.x > 1 ? `${line.x} weapons, ` : ''}one per ${lasts >= 60 ? `${lasts / 60} hr` : `${lasts} min`}`;
    }
    function priced(list, rd, hours, countFlask, preset, price) {
      return list.map(l => {
        const q = qty(l, rd, hours, countFlask, preset), each = price(l.id);
        return { id: l.id, qty: q, each, cost: each != null ? q * each : 0 };
      });
    }
    const total = rows => rows.reduce((a, r) => a + r.cost, 0);
    // what a spec's bare minimum costs
    function specCost(sp, rd, hours, countFlask, price, tier) {
      return total(priced(lines(sp, rd, tier), rd, hours, countFlask, 'min', price));
    }
    // a typical raid: each role's average spec cost times the head count
    function wholeRaid(rd, hours, countFlask, price, tier) {
      const mix = C.mix[rd.size] || C.mix[20];
      return Object.keys(mix).map(role => {
        const specs = C.specs.filter(s => s.role === role);
        const avg = specs.reduce((a, s) => a + specCost(s, rd, hours, countFlask, price, tier), 0) / Math.max(1, specs.length);
        return { role, count: mix[role], cost: Math.round(avg * mix[role]) };
      });
    }
    // what an item can be swapped for: the same kind of consumable, plus the cheatsheet's alternatives for it
    function swaps(id, sp, price) {
      const it = item(id);
      if (!it) return [];
      const sh = sp ? sp.sheet : null, b = (sh && sh.budget) || {};
      const alt = new Set(sh ? [sh.elixirs, sh.ap, sh.opt, sh.food, sh.potions, sh.weapon, b.elixirs, b.food, b.potions, b.weapon]
        .flatMap(x => x || []).filter(x => Array.isArray(x) && x.includes(id)).flat() : []);
      const p = x => { const v = price(x); return v != null ? v : Infinity; };
      return C.catalog.map(c => item(c[0])).filter(x => x.id !== id && (x.group === it.group || alt.has(x.id)))
        .sort((a, b2) => p(a.id) - p(b2.id) || a.name.localeCompare(b2.name));
    }
    function swapLine(line, id) { return { ...line, id, qty: null, optional: false }; }
    function addLine(id) {
      const it = item(id);
      if (!it) return null;
      return { id, per: it.kind === 'food' ? 'boss' : it.kind === 'potion' ? 'fixed' : 'time', x: 1, qty: it.kind === 'potion' ? 1 : null };
    }
    return { item, raid, spec, slot, lines, qty, cadence, priced, total, specCost, wholeRaid, swaps, swapLine, addLine, first };
  }

  root.ForeverPlanner = { create };
})(typeof window !== 'undefined' ? window : globalThis);
