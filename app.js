/* QuokkaFit — a free weight, body-measurement and workout tracker.
 * Data lives in this browser's localStorage, and on the server only if the person syncs it.
 * (kg, cm) and converted for display, so switching units never loses precision.
 */
(() => {
  'use strict';

  // Storage: an index of profiles, plus one data record per profile.
  const INDEX_KEY = 'fittrack.profiles';
  const LEGACY_KEY = 'fittrack.v1'; // single-user data from before profiles existed
  const dataKey = id => `fittrack.p.${id}`;
  const AVATARS = ['🏋️', '🏃', '🚴', '🧘', '💪', '🔥', '⚡', '🌟', '🦁', '🐻', '🦊', '🐼'];
  const KG_PER_LB = 0.45359237;
  const CM_PER_IN = 2.54;

  const SITES = [
    { key: 'neck', label: 'Neck' },
    { key: 'shoulders', label: 'Shoulders' },
    { key: 'chest', label: 'Chest' },
    { key: 'waist', label: 'Waist' },
    { key: 'belly', label: 'Belly (navel)' },
    { key: 'hips', label: 'Hips' },
    { key: 'armL', label: 'Left arm' },
    { key: 'armR', label: 'Right arm' },
    { key: 'forearm', label: 'Forearm' },
    { key: 'thighL', label: 'Left thigh' },
    { key: 'thighR', label: 'Right thigh' },
    { key: 'calf', label: 'Calf' },
    { key: 'bodyFat', label: 'Body fat', pct: true },
  ];
  const SITE_BY_KEY = Object.fromEntries(SITES.map(s => [s.key, s]));

  // ---------- State ----------
  const defaultState = () => ({
    settings: { weightUnit: 'kg', lengthUnit: 'cm', heightCm: null, goalKg: null, sex: '', birth: '', repRanges: {},
      rest: { sec: 90, sound: true, vibrate: true, wake: true },
      weekGoal: 1, remind: { weighDays: [], weighTime: '07:00', trainDays: [], trainTime: '18:00' } },
    weights: [],       // { id, date: 'YYYY-MM-DD', kg, note }
    measurements: [],  // { id, date, values: { site: cm | % }, note }
    workouts: [],      // { id, date, name, note, exercises: [{ name, sets: [{ reps, kg }] }] }
    templates: [],     // { id, name, days: [0-6], exercises: [{ type, name, sets } | { type: 'cardio', name, min }] }
    // When each entry/setting last changed, so two devices' copies can be merged when syncing.
    clock: { e: {}, del: {}, s: 0, p: 0 },
  });

  function load(id) {
    try {
      const raw = localStorage.getItem(dataKey(id));
      if (!raw) return defaultState();
      return normalize(JSON.parse(raw));
    } catch (e) {
      console.error('Could not read saved data', e);
      return defaultState();
    }
  }

  function normalize(data) {
    const base = defaultState();
    if (!data || typeof data !== 'object') throw new Error('Not a QuokkaFit backup');
    const s = Object.assign(base.settings, data.settings || {});
    if (!['kg', 'lb'].includes(s.weightUnit)) s.weightUnit = 'kg';
    if (!['cm', 'in'].includes(s.lengthUnit)) s.lengthUnit = 'cm';
    s.heightCm = +s.heightCm > 0 ? +s.heightCm : null;
    s.goalKg = +s.goalKg > 0 ? +s.goalKg : null;
    if (!['male', 'female'].includes(s.sex)) s.sex = '';
    const r = s.rest && typeof s.rest === 'object' ? s.rest : {};
    s.rest = {
      sec: Number.isInteger(r.sec) && r.sec >= 10 && r.sec <= 900 ? r.sec : 90,
      sound: r.sound !== false, vibrate: r.vibrate !== false, wake: r.wake !== false,
    };
    s.weekGoal = Number.isInteger(s.weekGoal) && s.weekGoal >= 1 && s.weekGoal <= 7 ? s.weekGoal : 1;
    const rm = s.remind && typeof s.remind === 'object' ? s.remind : {};
    const dayList = v => (Array.isArray(v) ? [...new Set(v.filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : []);
    const hhmm = (v, d) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : d);
    s.remind = { weighDays: dayList(rm.weighDays), weighTime: hhmm(rm.weighTime, '07:00'), trainDays: dayList(rm.trainDays), trainTime: hhmm(rm.trainTime, '18:00') };
    const rr = {};
    if (s.repRanges && typeof s.repRanges === 'object') {
      for (const [k, v] of Object.entries(s.repRanges)) {
        if (Array.isArray(v) && v.length === 2 && Number.isInteger(v[0]) && Number.isInteger(v[1]) && v[0] > 0 && v[1] >= v[0] && v[1] <= 100) rr[String(k).slice(0, 60)] = [v[0], v[1]];
      }
    }
    s.repRanges = rr;
    if (!(typeof s.birth === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.birth))) s.birth = '';
    const safeId = id => (typeof id === 'string' && /^[a-z0-9]{1,40}$/i.test(id) ? id : uid());
    const isDate = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
    const weights = (Array.isArray(data.weights) ? data.weights : [])
      .filter(w => w && isDate(w.date) && Number.isFinite(+w.kg) && +w.kg > 0)
      .map(w => ({ id: safeId(w.id), date: w.date, kg: +w.kg, note: String(w.note || '') }));
    const measurements = (Array.isArray(data.measurements) ? data.measurements : [])
      .filter(m => m && isDate(m.date) && m.values && typeof m.values === 'object')
      .map(m => {
        const values = {};
        for (const [k, v] of Object.entries(m.values)) {
          if (SITE_BY_KEY[k] && Number.isFinite(+v) && +v > 0) values[k] = +v;
        }
        return { id: safeId(m.id), date: m.date, values, note: String(m.note || '') };
      })
      .filter(m => Object.keys(m.values).length);
    const workouts = (Array.isArray(data.workouts) ? data.workouts : [])
      .filter(w => w && isDate(w.date) && Array.isArray(w.exercises))
      .map(w => ({
        id: safeId(w.id), date: w.date, name: String(w.name || '').slice(0, 60), note: String(w.note || ''),
        exercises: w.exercises
          .filter(e => e && typeof e.name === 'string' && e.name.trim())
          .map(e => {
            const name = e.name.trim().slice(0, 60);
            const pos = v => (Number.isFinite(+v) && +v > 0 ? +v : 0);
            if (e.type === 'cardio') return { type: 'cardio', name, min: pos(e.min), km: pos(e.km), kcal: Math.round(pos(e.kcal)) };
            return {
              type: 'strength', name,
              sets: (Array.isArray(e.sets) ? e.sets : [])
                .filter(x => x && pos(x.reps))
                .map(x => ({ reps: Math.round(+x.reps), kg: pos(x.kg) })),
            };
          })
          .filter(e => (e.type === 'cardio' ? e.min > 0 : e.sets.length)),
      }))
      .filter(w => w.exercises.length);
    const templates = (Array.isArray(data.templates) ? data.templates : [])
      .filter(t => t && typeof t.name === 'string' && t.name.trim() && Array.isArray(t.exercises))
      .map(t => ({
        id: safeId(t.id), name: t.name.trim().slice(0, 40),
        days: Array.isArray(t.days) ? [...new Set(t.days.filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : [],
        exercises: t.exercises
          .filter(e => e && typeof e.name === 'string' && e.name.trim())
          .slice(0, 30)
          .map(e => (e.type === 'cardio'
            ? { type: 'cardio', name: e.name.trim().slice(0, 60), min: Number.isFinite(+e.min) && +e.min > 0 ? +e.min : 0 }
            : { type: 'strength', name: e.name.trim().slice(0, 60), sets: Number.isInteger(e.sets) && e.sets > 0 && e.sets <= 20 ? e.sets : 3 })),
      }))
      .filter(t => t.exercises.length);
    const ck = data.clock && typeof data.clock === 'object' ? data.clock : {};
    const stamps = o => {
      const r = {};
      if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) if (/^[a-z0-9]{1,40}$/i.test(k) && Number.isFinite(v) && v > 0) r[k] = v;
      return r;
    };
    const clock = { e: stamps(ck.e), del: stamps(ck.del), s: Number.isFinite(ck.s) ? ck.s : 0, p: Number.isFinite(ck.p) ? ck.p : 0 };
    return { settings: s, weights: sortByDate(weights), measurements: sortByDate(measurements), workouts: sortByDate(workouts), templates, clock };
  }

  // ---------- Profiles index ----------
  const okId = id => typeof id === 'string' && /^[a-z0-9]{1,40}$/i.test(id);
  const cleanName = n => String(n || '').trim().slice(0, 30);

  function loadIndex() {
    try {
      const idx = JSON.parse(localStorage.getItem(INDEX_KEY));
      if (idx && Array.isArray(idx.list)) {
        const list = idx.list.filter(p => p && okId(p.id)).map(p => {
          const out = { id: p.id, name: cleanName(p.name) || 'Me', avatar: AVATARS.includes(p.avatar) ? p.avatar : AVATARS[0] };
          if (p.sync && typeof p.sync.code === 'string' && /^[A-Z2-9]{20}$/.test(p.sync.code)) {
            out.sync = { code: p.sync.code, rev: Number.isInteger(p.sync.rev) ? p.sync.rev : 0, at: +p.sync.at || 0 };
          }
          if (p.account && typeof p.account.email === 'string' && p.account.email.length <= 254) {
            const t = p.account.token;
            out.account = { email: p.account.email, token: typeof t === 'string' && /^[A-Za-z0-9_-]{20,100}$/.test(t) ? t : null, rev: Number.isInteger(p.account.rev) ? p.account.rev : 0, at: +p.account.at || 0 };
            if (p.account.needsConsent === true) out.account.needsConsent = true;
          }
          return out;
        });
        if (list.length) return { active: list.some(p => p.id === idx.active) ? idx.active : list[0].id, list };
      }
    } catch (e) { /* fall through to a fresh index */ }
    // First run, or upgrading from the single-user version: move existing data into a "Me" profile.
    const id = uid();
    const idx = { active: id, list: [{ id, name: 'Me', avatar: AVATARS[0] }] };
    try {
      const legacy = localStorage.getItem(LEGACY_KEY);
      if (legacy) localStorage.setItem(dataKey(id), legacy);
      localStorage.setItem(INDEX_KEY, JSON.stringify(idx));
      if (legacy) localStorage.removeItem(LEGACY_KEY);
    } catch (e) { console.error('Could not set up profiles', e); }
    return idx;
  }

  let profiles = loadIndex();
  let state = load(profiles.active);
  rescueLegacyData();

  // If an outdated copy of the app ran after profiles were set up, it saved to the old
  // single-user key. Merge anything found there into the current profile, then remove it.
  function rescueLegacyData() {
    let legacy;
    try {
      const raw = localStorage.getItem(LEGACY_KEY);
      if (!raw) return;
      legacy = normalize(JSON.parse(raw));
    } catch (e) { return; }
    let added = 0;
    const byDate = (list, item) => list.some(x => x.date === item.date);
    for (const w of legacy.weights) if (!byDate(state.weights, w)) { state.weights.push(w); added++; }
    for (const m of legacy.measurements) {
      const same = state.measurements.find(x => x.date === m.date);
      if (!same) { state.measurements.push(m); added++; }
    }
    const sig = w => w.date + JSON.stringify(w.exercises);
    const have = new Set(state.workouts.map(sig));
    for (const w of legacy.workouts) if (!have.has(sig(w))) { state.workouts.push(w); added++; }
    sortByDate(state.weights); sortByDate(state.measurements); sortByDate(state.workouts);
    try {
      localStorage.setItem(dataKey(profiles.active), JSON.stringify(state));
      localStorage.removeItem(LEGACY_KEY);
    } catch (e) { return; }
    if (added) setTimeout(() => toast(`Recovered ${added} entr${added === 1 ? 'y' : 'ies'} into ${activeProfile().name}`), 300);
  }
  const ui = { ranges: { dash: 90, weight: 90, measure: 0 }, site: 'waist', editWeight: null, editMeasure: null };
  const activeProfile = () => profiles.list.find(p => p.id === profiles.active);

  function saveIndex() {
    try { localStorage.setItem(INDEX_KEY, JSON.stringify(profiles)); } catch (e) { toast('Could not save profiles'); }
  }

  // Change tracking for sync: compare with the last saved copy and timestamp what changed.
  const COLLS = ['weights', 'measurements', 'workouts', 'templates'];
  function snapshot() {
    const m = new Map(), p = activeProfile();
    for (const k of COLLS) for (const x of state[k]) m.set(x.id, JSON.stringify(x));
    return { pid: profiles.active, m, s: JSON.stringify(state.settings), p: p.name + '|' + p.avatar };
  }
  let snap = snapshot();
  function stamp() {
    if (!snap || snap.pid !== profiles.active) { snap = snapshot(); return; }
    const now = Date.now(), c = state.clock, cur = snapshot();
    for (const [id, j] of cur.m) if (snap.m.get(id) !== j) { c.e[id] = now; delete c.del[id]; }
    for (const id of snap.m.keys()) if (!cur.m.has(id)) { c.del[id] = now; delete c.e[id]; }
    if (cur.s !== snap.s) c.s = now;
    if (cur.p !== snap.p) c.p = now;
    snap = cur;
  }
  function persist() {
    try {
      localStorage.setItem(dataKey(profiles.active), JSON.stringify(state));
      return true;
    } catch (e) {
      toast('Could not save — storage may be full or blocked');
      return false;
    }
  }
  function save() {
    stamp();
    if (persist()) scheduleSync();
  }

  // ---------- Helpers ----------
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function sortByDate(arr) { return arr.sort((a, b) => a.date.localeCompare(b.date)); }
  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  function parseDate(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
  function fmtDate(s, opts = { day: 'numeric', month: 'short', year: 'numeric' }) {
    return parseDate(s).toLocaleDateString(undefined, opts);
  }
  function ageOf(birth) {
    if (!birth) return null;
    const b = parseDate(birth), now = new Date();
    let a = now.getFullYear() - b.getFullYear();
    if (now.getMonth() < b.getMonth() || (now.getMonth() === b.getMonth() && now.getDate() < b.getDate())) a--;
    return a > 0 && a < 120 ? a : null;
  }
  function daysBetween(a, b) { return Math.round((parseDate(b) - parseDate(a)) / 86400000); }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  // Units
  const wU = () => state.settings.weightUnit;
  const lU = () => state.settings.lengthUnit;
  const toW = kg => (wU() === 'lb' ? kg / KG_PER_LB : kg);
  const fromW = v => (wU() === 'lb' ? v * KG_PER_LB : v);
  const toL = cm => (lU() === 'in' ? cm / CM_PER_IN : cm);
  const fromL = v => (lU() === 'in' ? v * CM_PER_IN : v);
  const round1 = n => Math.round(n * 10) / 10;
  const fmt1 = n => round1(n).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const fmtW = kg => `${fmt1(toW(kg))} ${wU()}`;
  const siteToDisplay = (key, v) => (SITE_BY_KEY[key].pct ? v : toL(v));
  const siteFromDisplay = (key, v) => (SITE_BY_KEY[key].pct ? v : fromL(v));
  const siteUnit = key => (SITE_BY_KEY[key].pct ? '%' : lU());

  function deltaHtml(diff, unit, lowerIsGood = true) {
    const r = round1(diff);
    if (r === 0) return `<span class="flat">±0 ${unit}</span>`;
    const cls = (r < 0) === lowerIsGood ? 'down' : 'up';
    return `<span class="${cls}">${r > 0 ? '+' : '−'}${fmt1(Math.abs(r))} ${unit}</span>`;
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('show'), 2200);
  }

  function inRange(list, days) {
    if (!days) return list;
    const cutoff = new Date();
    cutoff.setHours(0, 0, 0, 0);
    cutoff.setDate(cutoff.getDate() - days);
    return list.filter(x => parseDate(x.date) >= cutoff);
  }

  // 7-day trailing average (by calendar time, not entry count)
  function movingAvg(points, windowDays = 7) {
    return points.map((p, i) => {
      let sum = 0, n = 0;
      for (let j = i; j >= 0 && (p.t - points[j].t) / 86400000 < windowDays; j--) { sum += points[j].v; n++; }
      return { t: p.t, v: sum / n };
    });
  }

  // ---------- Chart (dependency-free SVG) ----------
  function lineChart(el, series, { goal = null, unit = '' } = {}) {
    const all = series.flatMap(s => s.points);
    if (all.length < 1) { el.innerHTML = '<div class="empty">No entries in this period yet.</div>'; return; }
    // Draw at the element's real pixel width so text stays readable on phones.
    const W = Math.max(300, Math.round(el.clientWidth || 640)), H = Math.round(Math.min(280, Math.max(200, W * 0.5)));
    const pl = 44, pr = 12, pt = 14, pb = 28;
    const ts = all.map(p => p.t);
    let t0 = Math.min(...ts), t1 = Math.max(...ts);
    if (t0 === t1) { t0 -= 86400000 * 3; t1 += 86400000 * 3; }
    const vs = all.map(p => p.v).concat(goal != null ? [goal] : []);
    let v0 = Math.min(...vs), v1 = Math.max(...vs);
    const pad = Math.max((v1 - v0) * 0.12, 0.5);
    v0 -= pad; v1 += pad;
    const x = t => pl + ((t - t0) / (t1 - t0)) * (W - pl - pr);
    const y = v => pt + (1 - (v - v0) / (v1 - v0)) * (H - pt - pb);

    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Progress chart">`;
    // grid + y labels
    for (let i = 0; i <= 4; i++) {
      const v = v0 + ((v1 - v0) * i) / 4, yy = y(v);
      svg += `<line x1="${pl}" x2="${W - pr}" y1="${yy}" y2="${yy}" stroke="#4a3b31" stroke-width="1"/>`;
      svg += `<text x="${pl - 6}" y="${yy + 4}" fill="#b9a596" font-size="12" text-anchor="end">${fmt1(v)}</text>`;
    }
    // x labels
    const xl = [t0, (t0 + t1) / 2, t1];
    xl.forEach((t, i) => {
      const anchor = i === 0 ? 'start' : i === 2 ? 'end' : 'middle';
      const label = new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
      svg += `<text x="${x(t)}" y="${H - 8}" fill="#b9a596" font-size="12" text-anchor="${anchor}">${label}</text>`;
    });
    if (goal != null) {
      svg += `<line x1="${pl}" x2="${W - pr}" y1="${y(goal)}" y2="${y(goal)}" stroke="#f4a7b9" stroke-width="1.5" stroke-dasharray="6 5"/>`;
      svg += `<text x="${W - pr - 4}" y="${y(goal) - 5}" fill="#f4a7b9" font-size="12" text-anchor="end">Goal ${fmt1(goal)}</text>`;
    }
    for (const s of series) {
      if (!s.points.length) continue;
      const d = s.points.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
      svg += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width || 2}" stroke-linejoin="round" stroke-linecap="round" ${s.dash ? `stroke-dasharray="${s.dash}"` : ''}/>`;
      if (s.dots && s.points.length <= 120) {
        for (const p of s.points) {
          const label = `${new Date(p.t).toLocaleDateString()}: ${fmt1(p.v)} ${unit}`;
          svg += `<circle cx="${x(p.t).toFixed(1)}" cy="${y(p.v).toFixed(1)}" r="3.5" fill="${s.color}"><title>${esc(label)}</title></circle>`;
        }
      }
    }
    el.innerHTML = svg + '</svg>';
  }

  function renderWeightChart(el, days) {
    const list = inRange(state.weights, days);
    const pts = list.map(w => ({ t: parseDate(w.date).getTime(), v: toW(w.kg) }));
    // compute the average over full history so the first points in a range are still accurate
    const allPts = state.weights.map(w => ({ t: parseDate(w.date).getTime(), v: toW(w.kg) }));
    const avgAll = movingAvg(allPts);
    const tMin = pts.length ? pts[0].t : Infinity;
    const avg = avgAll.filter(p => p.t >= tMin);
    const goal = state.settings.goalKg ? toW(state.settings.goalKg) : null;
    lineChart(el, [
      { points: pts, color: '#7fc8a9', dots: true, width: 1.5 },
      { points: pts.length > 2 ? avg : [], color: '#e9a35f', width: 3 },
    ], { goal, unit: wU() });
  }

  // ---------- Rendering ----------
  function renderUnits() {
    $$('.u-weight').forEach(e => (e.textContent = wU()));
    $$('.u-length').forEach(e => (e.textContent = lU()));
  }

  function renderStats() {
    const W = state.weights, s = state.settings;
    const cards = [];
    $('#welcome').classList.toggle('hidden', W.length > 0 || state.measurements.length > 0 || state.workouts.length > 0);
    if (W.length) {
      const first = W[0], last = W[W.length - 1];
      cards.push(`<div class="stat"><div class="label">Current weight</div><div class="value">${fmtW(last.kg)}</div><div class="sub">${fmtDate(last.date)}</div></div>`);
      if (W.length > 1) {
        cards.push(`<div class="stat"><div class="label">Total change</div><div class="value">${deltaHtml(toW(last.kg - first.kg), wU(), lowerIsGoodForGoal())}</div><div class="sub">since ${fmtDate(first.date)}</div></div>`);
        // change over the last ~30 days
        const ref = [...W].reverse().find(w => daysBetween(w.date, last.date) >= 28) || null;
        if (ref) {
          const weeks = daysBetween(ref.date, last.date) / 7;
          const perWeek = toW(last.kg - ref.kg) / weeks;
          cards.push(`<div class="stat"><div class="label">Last ~30 days</div><div class="value">${deltaHtml(toW(last.kg - ref.kg), wU(), lowerIsGoodForGoal())}</div><div class="sub">${perWeek >= 0 ? '+' : '−'}${fmt1(Math.abs(perWeek))} ${wU()}/week</div></div>`);
        }
      }
      if (s.goalKg) {
        const start = first.kg, goal = s.goalKg, cur = last.kg;
        const total = Math.abs(start - goal);
        const done = total > 0 ? Math.min(Math.max((start - cur) / (start - goal), 0), 1) : 1;
        const left = Math.abs(cur - goal);
        const reached = (start >= goal && cur <= goal) || (start < goal && cur >= goal);
        cards.push(`<div class="stat"><div class="label">Goal ${fmtW(goal)}</div><div class="value">${reached ? '🎉 Reached' : fmtW(left)}</div><div class="sub">${reached ? 'Nice work!' : 'to go'} · ${Math.round(done * 100)}%</div><div class="progress"><div style="width:${done * 100}%"></div></div></div>`);
      }
      if (s.heightCm) {
        const bmi = last.kg / Math.pow(s.heightCm / 100, 2);
        const cat = bmi < 18.5 ? 'Underweight' : bmi < 25 ? 'Healthy range' : bmi < 30 ? 'Overweight' : 'Obese range';
        cards.push(`<div class="stat"><div class="label">BMI</div><div class="value">${fmt1(bmi)}</div><div class="sub">${cat}</div></div>`);
        const age = ageOf(s.birth);
        if (s.sex && age) {
          // Mifflin–St Jeor resting metabolic rate
          const bmr = 10 * last.kg + 6.25 * s.heightCm - 5 * age + (s.sex === 'male' ? 5 : -161);
          cards.push(`<div class="stat"><div class="label">Resting calories</div><div class="value">${Math.round(bmr).toLocaleString()}</div><div class="sub">kcal/day at rest (estimate)</div></div>`);
        }
      }
    }
    const lastM = state.measurements[state.measurements.length - 1];
    if (lastM && lastM.values.waist && s.heightCm) {
      const ratio = lastM.values.waist / s.heightCm;
      cards.push(`<div class="stat"><div class="label">Waist ÷ height</div><div class="value">${ratio.toFixed(2)}</div><div class="sub">${ratio < 0.5 ? 'Under 0.5 — good' : 'Aim for under 0.5'}</div></div>`);
    }
    if (state.workouts.length) {
      const week = inRange(state.workouts, 6).length, month = inRange(state.workouts, 29).length; // today + previous days
      cards.push(streakCard());
      cards.push(`<div class="stat"><div class="label">Workouts, last 7 days</div><div class="value">${week}</div><div class="sub">${month} in the last 30 days</div></div>`);
      const cardio = inRange(state.workouts, 6).flatMap(w => w.exercises.filter(e => e.type === 'cardio'));
      if (state.workouts.some(w => w.exercises.some(e => e.type === 'cardio'))) {
        const min = cardio.reduce((m, e) => m + e.min, 0), km = cardio.reduce((d, e) => d + e.km, 0);
        cards.push(`<div class="stat"><div class="label">Cardio, last 7 days</div><div class="value">${Math.round(min)} min</div><div class="sub">${km ? fmtD(km) + ' · ' : ''}${cardio.length} session${cardio.length === 1 ? '' : 's'}</div></div>`);
      }
    }
    $('#stats').innerHTML = cards.join('');
  }

  // If the goal is above the starting weight (bulking), gaining is "good".
  function lowerIsGoodForGoal() {
    const g = state.settings.goalKg, W = state.weights;
    if (!g || !W.length) return true;
    return g <= W[0].kg;
  }

  // Latest value for each site, and its change vs. the first time it was measured
  function siteSummary() {
    const out = [];
    for (const site of SITES) {
      const hist = state.measurements.filter(m => m.values[site.key] != null);
      if (!hist.length) continue;
      const first = hist[0], last = hist[hist.length - 1];
      out.push({ site, first: first.values[site.key], last: last.values[site.key], lastDate: last.date, n: hist.length });
    }
    return out;
  }

  function renderDashMeasure() {
    const rows = siteSummary();
    if (!rows.length) { $('#dash-measure').innerHTML = '<p class="empty-msg">No measurements logged yet.</p>'; return; }
    $('#dash-measure').innerHTML = '<div class="mgrid">' + rows.map(r => {
      const u = siteUnit(r.site.key);
      const delta = r.n > 1 ? deltaHtml(siteToDisplay(r.site.key, r.last - r.first), u) + ' since start' : '<span class="flat">first entry</span>';
      return `<div class="mcell"><div class="label">${esc(r.site.label)}</div><div class="value">${fmt1(siteToDisplay(r.site.key, r.last))} ${u}</div><div class="delta">${delta}</div></div>`;
    }).join('') + '</div>';
  }

  function renderWeightList() {
    const W = state.weights;
    if (!W.length) { $('#weight-list').innerHTML = '<p class="empty-msg">No weigh-ins yet.</p>'; return; }
    const items = [];
    for (let i = W.length - 1; i >= 0; i--) {
      const w = W[i], prev = W[i - 1];
      items.push(`<li>
        <span class="date">${fmtDate(w.date)}</span>
        <span class="val">${fmtW(w.kg)}</span>
        <span class="delta">${prev ? deltaHtml(toW(w.kg - prev.kg), wU(), lowerIsGoodForGoal()) : ''}</span>
        <span class="note">${esc(w.note)}</span>
        <span class="actions">
          <button class="btn small" data-edit-weight="${w.id}" aria-label="Edit weigh-in from ${fmtDate(w.date)}">Edit</button>
          <button class="btn small danger" data-del-weight="${w.id}" aria-label="Delete weigh-in from ${fmtDate(w.date)}">✕</button>
        </span></li>`);
    }
    $('#weight-list').innerHTML = `<ul class="entries">${items.join('')}</ul>`;
  }

  function renderMeasureFields() {
    $('#measure-fields').innerHTML = SITES.map(s => `
      <label><span>${esc(s.label)} (${siteUnit(s.key)})</span>
        <input type="number" name="${s.key}" step="0.1" min="0" inputmode="decimal">
      </label>`).join('');
  }

  function renderMeasureSelect() {
    const used = new Set(state.measurements.flatMap(m => Object.keys(m.values)));
    const opts = SITES.filter(s => used.has(s.key));
    const sel = $('#measure-site');
    if (!opts.length) { sel.innerHTML = '<option>—</option>'; sel.disabled = true; return; }
    sel.disabled = false;
    if (!used.has(ui.site)) ui.site = opts[0].key;
    sel.innerHTML = opts.map(s => `<option value="${s.key}" ${s.key === ui.site ? 'selected' : ''}>${esc(s.label)}</option>`).join('');
  }

  function renderMeasureChart() {
    const el = $('#measure-chart');
    if (!state.measurements.length) { el.innerHTML = '<div class="empty">Log your first measurements to see a chart.</div>'; return; }
    const key = ui.site;
    const pts = inRange(state.measurements, ui.ranges.measure)
      .filter(m => m.values[key] != null)
      .map(m => ({ t: parseDate(m.date).getTime(), v: siteToDisplay(key, m.values[key]) }));
    lineChart(el, [{ points: pts, color: '#e9a35f', dots: true, width: 2.5 }], { unit: siteUnit(key) });
  }

  function renderMeasureList() {
    const M = state.measurements;
    if (!M.length) { $('#measure-list').innerHTML = '<p class="empty-msg">No measurements yet.</p>'; return; }
    const used = SITES.filter(s => M.some(m => m.values[s.key] != null));
    const head = `<tr><th>Date</th>${used.map(s => `<th>${esc(s.label)}<br><small>${siteUnit(s.key)}</small></th>`).join('')}<th><span class="sr-only">Actions</span></th></tr>`;
    const body = [...M].reverse().map(m => `<tr>
      <td>${fmtDate(m.date)}${m.note ? `<br><small class="flat">${esc(m.note)}</small>` : ''}</td>
      ${used.map(s => `<td>${m.values[s.key] != null ? fmt1(siteToDisplay(s.key, m.values[s.key])) : '<span class="flat">—</span>'}</td>`).join('')}
      <td class="actions"><button class="btn small" data-edit-measure="${m.id}" aria-label="Edit measurements from ${fmtDate(m.date)}">Edit</button> <button class="btn small danger" data-del-measure="${m.id}" aria-label="Delete measurements from ${fmtDate(m.date)}">✕</button></td>
    </tr>`).join('');
    $('#measure-list').innerHTML = `<table><thead>${head}</thead><tbody>${body}</tbody></table>`;
  }

  function renderSettings() {
    const f = $('#settings-form'), s = state.settings, p = activeProfile();
    f.pname.value = p.name;
    $$('input[name=avatar]', f).forEach(r => (r.checked = r.value === p.avatar));
    f.sex.value = s.sex;
    f.birth.value = s.birth;
    f.birth.max = todayStr();
    renderRestSettings();
    renderRemindSettings();
    renderSync();
    f.weightUnit.value = s.weightUnit;
    f.lengthUnit.value = s.lengthUnit;
    f.height.value = s.heightCm ? round1(toL(s.heightCm)) : '';
    f.goal.value = s.goalKg ? round1(toW(s.goalKg)) : '';
  }

  const RANGE_NAMES = { 30: 'Last month', 90: 'Last 3 months', 365: 'Last year', 0: 'All time' };
  function renderRanges() {
    $$('[data-range-for]').forEach(seg => {
      const which = seg.dataset.rangeFor;
      $$('button', seg).forEach(b => {
        const on = +b.dataset.range === ui.ranges[which];
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        b.setAttribute('aria-label', RANGE_NAMES[b.dataset.range] || b.textContent);
      });
    });
  }

  function renderAll() {
    ui.records = computeRecords();
    renderUnits();
    renderNudges();
    renderStats();
    renderWeekly();
    renderWeightChart($('#dash-chart'), ui.ranges.dash);
    renderDashMeasure();
    renderWeightChart($('#weight-chart'), ui.ranges.weight);
    renderWeightList();
    renderMeasureSelect();
    renderMeasureChart();
    renderMeasureList();
    renderWorkouts();
    renderRanges();
  }

  // ---------- Navigation ----------
  function go(view) {
    $$('.tab').forEach(t => {
      t.classList.toggle('active', t.dataset.view === view);
      if (t.dataset.view === view) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
    });
    $$('.view').forEach(v => v.classList.toggle('active', v.id === `view-${view}`));
    if (view === 'settings') renderSettings();
    renderAll();
    window.scrollTo({ top: 0 });
    history.replaceState(null, '', `#${view}`);
  }
  $$('.tab').forEach(t => t.addEventListener('click', () => go(t.dataset.view)));
  document.addEventListener('click', e => {
    const g = e.target.closest('[data-goto]');
    if (g) { e.preventDefault(); go(g.dataset.goto); }
  });

  // ---------- Weight form ----------
  const wf = $('#weight-form');
  // After saving a new entry, forms keep the date that was used (handy when catching up on past
  // days); anything else (cancel, finishing an edit, first load) goes back to today.
  const dateOr = keep => (typeof keep === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(keep) ? keep : todayStr());

  function resetWeightForm(keepDate) {
    ui.editWeight = null;
    wf.reset();
    wf.date.value = dateOr(keepDate);
    $('#weight-form-title').textContent = 'Log weight';
    $('[data-cancel]', wf).classList.add('hidden');
  }
  wf.addEventListener('submit', e => {
    e.preventDefault();
    const date = wf.date.value, val = parseFloat(wf.weight.value);
    if (!date || !(val > 0)) return;
    const kg = fromW(val), note = wf.note.value.trim();
    const editing = ui.editWeight;
    // one weigh-in per day: ask before overwriting a different entry on that date
    const clash = state.weights.find(w => w.date === date && w.id !== editing);
    if (clash && !confirm(`You already have ${fmtW(clash.kg)} logged on ${fmtDate(date)}. Replace it with ${fmtW(kg)}?`)) return;
    if (editing) state.weights = state.weights.filter(w => w.id !== editing);
    const existing = state.weights.find(w => w.date === date);
    if (existing) Object.assign(existing, { kg, note });
    else state.weights.push({ id: uid(), date, kg, note });
    sortByDate(state.weights);
    save();
    toast(existing || editing ? 'Entry updated' : 'Weight saved');
    resetWeightForm(editing ? null : date);
    renderAll();
  });
  $('[data-cancel]', wf).addEventListener('click', () => resetWeightForm());

  // ---------- Measurement form ----------
  const mf = $('#measure-form');
  function resetMeasureForm(keepDate) {
    ui.editMeasure = null;
    mf.reset();
    mf.date.value = dateOr(keepDate);
    $('#measure-form-title').textContent = 'Log measurements';
    $('[data-cancel]', mf).classList.add('hidden');
  }
  mf.addEventListener('submit', e => {
    e.preventDefault();
    const date = mf.date.value;
    const values = {};
    for (const s of SITES) {
      const v = parseFloat(mf[s.key].value);
      if (v > 0) values[s.key] = siteFromDisplay(s.key, v);
    }
    if (!Object.keys(values).length) { toast('Enter at least one measurement'); return; }
    const note = mf.note.value.trim();
    const editing = ui.editMeasure;
    if (ui.editMeasure) state.measurements = state.measurements.filter(m => m.id !== ui.editMeasure);
    const existing = state.measurements.find(m => m.date === date);
    if (existing) {
      Object.assign(existing.values, values);
      if (note) existing.note = note;
    } else {
      state.measurements.push({ id: uid(), date, values, note });
    }
    sortByDate(state.measurements);
    save();
    toast(existing ? 'Measurements merged into that day' : editing ? 'Measurements updated' : 'Measurements saved');
    resetMeasureForm(editing ? null : date);
    renderAll();
  });
  $('[data-cancel]', mf).addEventListener('click', () => resetMeasureForm());

  // ---------- Edit / delete (delegated) ----------
  document.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (d.editWeight) {
      const w = state.weights.find(x => x.id === d.editWeight);
      if (!w) return;
      ui.editWeight = w.id;
      wf.date.value = w.date;
      wf.weight.value = round1(toW(w.kg));
      wf.note.value = w.note;
      $('#weight-form-title').textContent = `Edit ${fmtDate(w.date)}`;
      $('[data-cancel]', wf).classList.remove('hidden');
      wf.scrollIntoView({ behavior: 'smooth' });
      wf.weight.focus({ preventScroll: true });
    } else if (d.delWeight) {
      if (!confirm('Delete this weigh-in?')) return;
      state.weights = state.weights.filter(x => x.id !== d.delWeight);
      save(); renderAll(); toast('Deleted');
    } else if (d.editMeasure) {
      const m = state.measurements.find(x => x.id === d.editMeasure);
      if (!m) return;
      ui.editMeasure = m.id;
      mf.reset();
      mf.date.value = m.date;
      mf.note.value = m.note;
      for (const s of SITES) mf[s.key].value = m.values[s.key] != null ? round1(siteToDisplay(s.key, m.values[s.key])) : '';
      $('#measure-form-title').textContent = `Edit ${fmtDate(m.date)}`;
      $('[data-cancel]', mf).classList.remove('hidden');
      mf.scrollIntoView({ behavior: 'smooth' });
    } else if (d.delMeasure) {
      if (!confirm('Delete this set of measurements?')) return;
      state.measurements = state.measurements.filter(x => x.id !== d.delMeasure);
      save(); renderAll(); toast('Deleted');
    } else if (d.range != null) {
      const seg = b.closest('[data-range-for]');
      ui.ranges[seg.dataset.rangeFor] = +d.range;
      renderAll();
    }
  });

  $('#measure-site').addEventListener('change', e => { ui.site = e.target.value; renderMeasureChart(); });

  // ---------- Settings ----------
  const sf = $('#settings-form');
  sf.addEventListener('submit', e => {
    e.preventDefault();
    // The height/goal fields are always shown in the units selected in this form.
    state.settings.weightUnit = sf.weightUnit.value;
    state.settings.lengthUnit = sf.lengthUnit.value;
    const h = parseFloat(sf.height.value), g = parseFloat(sf.goal.value);
    state.settings.heightCm = h > 0 ? fromL(h) : null;
    state.settings.goalKg = g > 0 ? fromW(g) : null;
    state.settings.sex = sf.sex.value;
    state.settings.birth = sf.birth.value && sf.birth.value <= todayStr() ? sf.birth.value : '';
    const p = activeProfile();
    p.name = cleanName(sf.pname.value) || p.name;
    const av = $('input[name=avatar]:checked', sf);
    if (av && AVATARS.includes(av.value)) p.avatar = av.value;
    saveIndex();
    renderProfiles();
    save();
    renderMeasureFields();
    renderDraft();
    renderAll();
    renderSettings();
    toast('Profile saved');
  });
  // Re-label height/goal immediately when units are switched, converting the typed value.
  sf.weightUnit.addEventListener('change', () => {
    const v = parseFloat(sf.goal.value);
    const kg = v > 0 ? fromW(v) : null;
    $$('.u-weight', sf).forEach(e => (e.textContent = sf.weightUnit.value));
    if (kg) sf.goal.value = round1(sf.weightUnit.value === 'lb' ? kg / KG_PER_LB : kg);
  });
  sf.lengthUnit.addEventListener('change', () => {
    const v = parseFloat(sf.height.value);
    const cm = v > 0 ? fromL(v) : null;
    $$('.u-length', sf).forEach(e => (e.textContent = sf.lengthUnit.value));
    if (cm) sf.height.value = round1(sf.lengthUnit.value === 'in' ? cm / CM_PER_IN : cm);
  });

  // ---------- Workouts ----------
  // A workout: { id, date, name, note, exercises: [Exercise] }
  //   strength: { type: 'strength', name, sets: [{ reps, kg }] }   (kg = 0 → bodyweight)
  //   cardio:   { type: 'cardio', name, min, km, kcal }             (km / kcal = 0 → not recorded)
  const EXERCISES = [
    'Bench press', 'Incline bench press', 'Dumbbell bench press', 'Overhead press', 'Dumbbell shoulder press',
    'Push-up', 'Dips', 'Chest fly', 'Pull-up', 'Chin-up', 'Lat pulldown', 'Barbell row', 'Dumbbell row',
    'Seated cable row', 'Face pull', 'Lateral raise', 'Rear delt fly', 'Shrug', 'Squat', 'Front squat',
    'Goblet squat', 'Deadlift', 'Romanian deadlift', 'Leg press', 'Lunge', 'Bulgarian split squat',
    'Leg curl', 'Leg extension', 'Hip thrust', 'Calf raise', 'Bicep curl', 'Hammer curl',
    'Tricep pushdown', 'Skull crusher', 'Overhead tricep extension', 'Crunch', 'Hanging leg raise',
    'Russian twist', 'Kettlebell swing', 'Burpee',
  ];
  const CARDIO = [
    'Running', 'Treadmill', 'Walking', 'Incline walk', 'Hiking', 'Cycling', 'Stationary bike', 'Spin class',
    'Rowing', 'Elliptical', 'Stair climber', 'Swimming', 'Jump rope', 'HIIT', 'Boxing', 'Dancing',
  ];
  const KM_PER_MI = 1.609344;
  const dU = () => (lU() === 'in' ? 'mi' : 'km');
  const toD = km => (dU() === 'mi' ? km / KM_PER_MI : km);
  const fromD = v => (dU() === 'mi' ? v * KM_PER_MI : v);
  const fmtD = km => `${toD(km).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 2 })} ${dU()}`;
  function fmtMin(min) {
    const total = Math.round(min * 60), h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
    if (h) return `${h} h ${m} min`;
    return s ? `${m}:${String(s).padStart(2, '0')} min` : `${m} min`;
  }
  // pace in minutes per km/mi, shown as m:ss
  function fmtPace(min, km) {
    const p = min / toD(km), total = Math.round(p * 60);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')} /${dU()}`;
  }

  const exKey = n => n.trim().toLowerCase();
  const blankSet = () => ({ reps: '', w: '' });
  const blankExercise = () => ({ type: 'strength', name: '', sets: [blankSet(), blankSet(), blankSet()] });
  const blankCardio = () => ({ type: 'cardio', name: '', min: '', dist: '', kcal: '' });
  ui.draft = [blankExercise()];
  ui.editWorkout = null;
  ui.exercise = null;
  ui.ranges.workout = 0;

  // Epley estimate of a one-rep max
  const e1rm = (kg, reps) => (reps === 1 ? kg : kg * (1 + reps / 30));

  // Strength: "3 × 10 @ 50 kg, 1 × 8 @ 55 kg" (identical consecutive sets grouped)
  // Cardio:   "30 min · 5.0 km · 6:00 /km · 300 kcal"
  function exSummary(ex) {
    if (ex.type === 'cardio') {
      const parts = [fmtMin(ex.min)];
      if (ex.km) parts.push(fmtD(ex.km), fmtPace(ex.min, ex.km));
      if (ex.kcal) parts.push(`${ex.kcal} kcal`);
      return parts.join(' · ');
    }
    const groups = [];
    for (const s of ex.sets) {
      const g = groups[groups.length - 1];
      if (g && g.reps === s.reps && g.kg === s.kg) g.n++;
      else groups.push({ n: 1, reps: s.reps, kg: s.kg });
    }
    return groups.map(g => `${g.n} × ${g.reps}${g.kg ? ` @ ${fmtW(g.kg)}` : ''}`).join(', ');
  }

  // Every session of one exercise, oldest first: [{ date, ex, workoutId }]
  function exerciseHistory(name, type) {
    const k = exKey(name), out = [];
    for (const w of state.workouts) {
      for (const ex of w.exercises) {
        if (exKey(ex.name) === k && (!type || ex.type === type)) out.push({ date: w.date, ex, workoutId: w.id });
      }
    }
    return out;
  }

  // Distinct exercises used, most recently used first: [{ name, type }]
  function usedExercises(type) {
    const seen = new Map();
    for (let i = state.workouts.length - 1; i >= 0; i--) {
      for (const ex of state.workouts[i].exercises) {
        const k = ex.type + ':' + exKey(ex.name);
        if ((!type || ex.type === type) && !seen.has(k)) seen.set(k, { name: ex.name, type: ex.type });
      }
    }
    return [...seen.values()];
  }

  function lastTimeHint(ex) {
    if (!ex.name.trim()) return '';
    const hist = exerciseHistory(ex.name, ex.type).filter(h => h.workoutId !== ui.editWorkout);
    if (!hist.length) return '';
    const last = hist[hist.length - 1];
    return `Last time (${fmtDate(last.date, { day: 'numeric', month: 'short' })}): ${esc(exSummary(last.ex))}`;
  }

  // ---------- Progression coach (double progression) ----------
  // Each strength exercise has a rep range. Hit the top of the range on every working set →
  // go up in weight and start again at the bottom. Otherwise add reps at the same weight.
  // Below the bottom of the range two sessions running at the same weight → drop ~10%.
  const REP_RANGES = [[3, 5], [5, 8], [6, 10], [8, 12], [10, 15], [12, 20], [15, 25]];
  const LOWER = /squat|deadlift|leg press|lunge|hip thrust|step[- ]?up|good morning|\brdl\b|romanian|sled/i;
  const SMALL = /curl|raise|fly|flye|extension|pushdown|push-down|kickback|face pull|dumbbell|\bdb\b|lateral|rear delt/i;

  function repRange(name, bodyweight) {
    const r = state.settings.repRanges && state.settings.repRanges[exKey(name)];
    return r || (bodyweight ? [10, 20] : [8, 12]);
  }

  // Weight jump in the current display unit
  function increment(name) {
    const lb = wU() === 'lb';
    if (LOWER.test(name)) return lb ? 10 : 5;
    if (SMALL.test(name)) return lb ? 5 : 2;
    return lb ? 5 : 2.5;
  }
  const roundTo = (v, step) => Math.round(v / step) * step;
  const fmtNum = v => (Math.round(v * 10) / 10).toLocaleString(undefined, { maximumFractionDigits: 1 });

  // Returns null (no history) or { kind: 'up' | 'stay' | 'down' | 'bw-up' | 'bw-stay', w (display unit), reps: [..], why }
  function suggestion(name, excludeWorkoutId) {
    if (!name || !name.trim()) return null;
    const hist = exerciseHistory(name, 'strength').filter(h => h.workoutId !== excludeWorkoutId);
    if (!hist.length) return null;
    const last = hist[hist.length - 1].ex.sets;
    const topKg = Math.max(...last.map(s => s.kg));
    const work = last.filter(s => s.kg === topKg); // working sets = sets at the top weight
    const n = work.length, bodyweight = topKg === 0;
    const [lo, hi] = repRange(name, bodyweight);
    const allTop = work.every(s => s.reps >= hi);
    const plus1 = work.map(s => Math.min(hi, Math.max(lo, s.reps + 1)));

    if (bodyweight) {
      return allTop
        ? { kind: 'bw-up', w: 0, reps: work.map(() => lo), why: `You hit ${hi}+ reps on all ${n} set${n > 1 ? 's' : ''}. Make it harder: add a little weight (belt, vest or a dumbbell) or a tougher variation.` }
        : { kind: 'bw-stay', w: 0, reps: plus1, why: `Aim for one more rep per set. Once you hit ${hi} on every set, make it harder.` };
    }
    const W = toW(topKg), step = wU() === 'lb' ? 1 : 0.5;
    if (allTop) {
      const next = roundTo(W + increment(name), step);
      return { kind: 'up', w: next, reps: work.map(() => lo), why: `You hit ${hi}+ reps on all ${n} set${n > 1 ? 's' : ''} at ${fmtNum(W)} ${wU()} last time.` };
    }
    // struggling: below the range at this same weight two sessions in a row
    const prev = hist.length > 1 ? hist[hist.length - 2].ex.sets : null;
    const under = sets => sets && sets.some(s => s.kg === topKg) && Math.min(...sets.filter(s => s.kg === topKg).map(s => s.reps)) < lo;
    if (under(last) && under(prev)) {
      const down = roundTo(W * 0.9, wU() === 'lb' ? 5 : 2.5);
      if (down > 0 && down < W) return { kind: 'down', w: down, reps: work.map(() => lo), why: `You've been under ${lo} reps at ${fmtNum(W)} ${wU()} two sessions running. Dropping about 10% and building back up usually works better than grinding.` };
    }
    return { kind: 'stay', w: W, reps: plus1, why: `Go up once you hit ${hi} reps on every set (range ${lo}–${hi}).` };
  }

  function suggestionText(sg) {
    const reps = sg.reps.every(r => r === sg.reps[0]) ? `${sg.reps.length} × ${sg.reps[0]}` : sg.reps.join(', ') + ' reps';
    switch (sg.kind) {
      case 'up': return `<b>↑ Go up to ${fmtNum(sg.w)} ${wU()}</b> · aim for ${reps}`;
      case 'down': return `<b>↓ Drop to ${fmtNum(sg.w)} ${wU()}</b> · aim for ${reps}`;
      case 'stay': return `<b>→ Stay at ${fmtNum(sg.w)} ${wU()}</b> · aim for ${reps}`;
      case 'bw-up': return `<b>↑ Ready for more</b> · add weight or a harder variation`;
      default: return `<b>→ Bodyweight</b> · aim for ${reps}`;
    }
  }

  function suggestHtml(ex) {
    if (ex.type !== 'strength') return '';
    const sg = suggestion(ex.name, ui.editWorkout);
    if (!sg) return '';
    return `<div class="suggest sg-${sg.kind.replace("bw-", "")}">
      <span class="sg-text">${suggestionText(sg)}<span class="sg-why">${esc(sg.why)}</span></span>
      <button type="button" class="btn small" data-use-suggest title="Fill in these sets">Use</button>
    </div>`;
  }

  // Overview: exercises ready to go up
  function renderReady() {
    const ready = usedExercises('strength')
      .map(e => ({ e, sg: suggestion(e.name) }))
      .filter(x => x.sg && (x.sg.kind === 'up' || x.sg.kind === 'bw-up'));
    const el = $('#dash-ready');
    if (!ready.length) { el.innerHTML = ''; el.classList.add('hidden'); return; }
    el.classList.remove('hidden');
    el.innerHTML = `<h2>Ready to go up 💪</h2>
      <ul class="ready-list">${ready.map(({ e, sg }) => `<li><span>${esc(e.name)}</span><span class="ready-up">${sg.kind === 'up' ? `${fmtNum(sg.w)} ${wU()} × ${sg.reps[0]}` : 'add weight / harder variation'}</span></li>`).join('')}</ul>
      <p class="hint">You hit the top of your rep range on every set last time. The suggestion appears when you log that exercise.</p>`;
  }

  function renderDatalist() {
    const opts = (used, builtIn) => [...new Map([...used, ...builtIn].map(n => [exKey(n), n])).values()]
      .map(n => `<option value="${esc(n)}">`).join('');
    $('#ex-names').innerHTML = opts(usedExercises('strength').map(e => e.name), EXERCISES);
    $('#cardio-names').innerHTML = opts(usedExercises('cardio').map(e => e.name), CARDIO);
  }

  function draftHead(ex, i, placeholder, list) {
    return `
      <div class="ex-head">
        <span class="ex-num">${i + 1}</span>
        <input class="ex-name" list="${list}" data-f="name" maxlength="60" placeholder="${placeholder}" value="${esc(ex.name)}" aria-label="Exercise name">
        <button type="button" class="btn small danger" data-rm-ex aria-label="Remove exercise">✕</button>
      </div>
      <div class="ex-last">${lastTimeHint(ex)}</div>
      <div class="ex-suggest">${suggestHtml(ex)}</div>`;
  }

  function renderDraft() {
    $('#ex-list').innerHTML = ui.draft.map((ex, i) => {
      if (ex.type === 'cardio') {
        return `<div class="ex cardio" data-ex="${i}">
          <span class="ex-tag">Cardio</span>
          ${draftHead(ex, i, 'Activity, e.g. Running', 'cardio-names')}
          <div class="cardio-row">
            <label><span>Time (min)</span><input type="number" data-f="min" min="0" step="any" inputmode="decimal" placeholder="30" value="${esc(ex.min)}"></label>
            <label><span>Distance (${dU()})</span><input type="number" data-f="dist" min="0" step="any" inputmode="decimal" placeholder="optional" value="${esc(ex.dist)}"></label>
            <label><span>Calories</span><input type="number" data-f="kcal" min="0" step="1" inputmode="numeric" placeholder="optional" value="${esc(ex.kcal)}"></label>
          </div>
        </div>`;
      }
      return `<div class="ex" data-ex="${i}">
        <span class="ex-tag">Strength</span>
        ${draftHead(ex, i, 'Exercise, e.g. Bench press', 'ex-names')}
        <div class="set-row set-head"><span>Set</span><span>Reps</span><span>Weight (${wU()})</span><span></span><span title="Tap ✓ when you finish a set to start the rest timer">Done</span></div>
        ${ex.sets.map((s, j) => `
          <div class="set-row" data-set="${j}">
            <span class="set-n">${j + 1}</span>
            <input type="number" data-f="reps" min="0" step="1" inputmode="numeric" placeholder="reps" value="${esc(s.reps)}" aria-label="Reps, set ${j + 1}">
            <input type="number" data-f="w" min="0" step="any" inputmode="decimal" placeholder="—" value="${esc(s.w)}" aria-label="Weight, set ${j + 1}">
            <button type="button" class="btn small" data-rm-set aria-label="Remove set ${j + 1}">−</button>
            <button type="button" class="btn small set-done ${s.done ? 'on' : ''}" data-done-set aria-pressed="${s.done ? 'true' : 'false'}" aria-label="Set ${j + 1} done, start rest timer">✓</button>
          </div>`).join('')}
        <button type="button" class="btn small" data-add-set>+ Add set</button>
      </div>`;
    }).join('');
  }

  function renderWorkoutList() {
    const W = state.workouts;
    if (!W.length) { $('#workout-list').innerHTML = '<p class="empty-msg">No workouts logged yet.</p>'; return; }
    $('#workout-list').innerHTML = [...W].reverse().map(w => {
      const strength = w.exercises.filter(e => e.type === 'strength'), cardio = w.exercises.filter(e => e.type === 'cardio');
      const sets = strength.reduce((n, e) => n + e.sets.length, 0);
      const vol = strength.reduce((v, e) => v + e.sets.reduce((a, s) => a + s.reps * s.kg, 0), 0);
      const cmin = cardio.reduce((m, e) => m + e.min, 0);
      const foot = [`${w.exercises.length} exercise${w.exercises.length === 1 ? '' : 's'}`];
      if (sets) foot.push(`${sets} set${sets === 1 ? "" : "s"}`);
      if (vol) foot.push(`${Math.round(toW(vol)).toLocaleString()} ${wU()} lifted`);
      if (cmin) foot.push(`${fmtMin(cmin)} cardio`);
      if (w.note) foot.push(esc(w.note));
      return `<div class="wo">
        <div class="wo-head">
          <div><strong>${esc(w.name || (strength.length ? 'Workout' : 'Cardio'))}</strong> <span class="flat">· ${fmtDate(w.date)}</span></div>
          <div class="actions">
            <button class="btn small" data-repeat-workout="${w.id}" title="Start a new workout with these exercises">Repeat</button>
            <button class="btn small" data-edit-workout="${w.id}">Edit</button>
            <button class="btn small danger" data-del-workout="${w.id}" aria-label="Delete workout from ${fmtDate(w.date)}">✕</button>
          </div>
        </div>
        <ul class="wo-ex">${w.exercises.map(e => `<li><span>${e.type === 'cardio' ? '<span class="dot-cardio" title="Cardio"></span>' : ''}${esc(e.name)}</span><span class="flat">${esc(exSummary(e))}</span></li>`).join('')}</ul>
        ${(ui.records.get(w.id) || []).map(r => `<div class="wo-pr">🏆 ${recordLine(r)}</div>`).join('')}
        <div class="wo-foot flat">${foot.join(' · ')}</div>
      </div>`;
    }).join('');
  }

  function renderExerciseProgress() {
    const used = usedExercises();
    const sel = $('#ex-select');
    const empty = () => {
      $('#ex-stats').innerHTML = '';
      $('#ex-chart').innerHTML = '<div class="empty">Log a workout to see your progress per exercise.</div>';
      $('#ex-legend').textContent = '';
    };
    if (!used.length) { sel.innerHTML = '<option>—</option>'; sel.disabled = true; empty(); return; }
    sel.disabled = false;
    const id = e => `${e.type}:${e.name}`;
    if (!ui.exercise || !used.some(e => e.type === ui.exercise.type && exKey(e.name) === exKey(ui.exercise.name))) ui.exercise = used[0];
    const byName = (a, b) => a.name.localeCompare(b.name);
    const group = (label, list) => (list.length ? `<optgroup label="${label}">${list.sort(byName).map(e =>
      `<option value="${esc(id(e))}" ${e.type === ui.exercise.type && exKey(e.name) === exKey(ui.exercise.name) ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</optgroup>` : '');
    sel.innerHTML = group('Strength', used.filter(e => e.type === 'strength')) + group('Cardio', used.filter(e => e.type === 'cardio'));

    const hist = exerciseHistory(ui.exercise.name, ui.exercise.type);
    const cell = (label, value, sub = '') => `<div class="mcell"><div class="label">${label}</div><div class="value">${value}</div>${sub ? `<div class="delta flat">${sub}</div>` : ''}</div>`;
    const cells = [cell('Sessions', hist.length)];
    let pts, unit, legend;
    const inR = inRange(hist, ui.ranges.workout);

    if (ui.exercise.type === 'cardio') {
      const xs = hist.map(h => h.ex);
      const withDist = xs.filter(x => x.km > 0);
      cells.push(cell('Total time', fmtMin(xs.reduce((a, x) => a + x.min, 0))));
      cells.push(cell('Longest session', fmtMin(Math.max(...xs.map(x => x.min)))));
      if (withDist.length) {
        const fastest = withDist.reduce((b, x) => (x.min / x.km < b.min / b.km ? x : b));
        cells.push(cell('Total distance', fmtD(withDist.reduce((a, x) => a + x.km, 0))));
        cells.push(cell('Longest distance', fmtD(Math.max(...withDist.map(x => x.km)))));
        cells.push(cell('Best pace', fmtPace(fastest.min, fastest.km), `over ${fmtD(fastest.km)}`));
      }
      if (withDist.length) {
        pts = inR.filter(h => h.ex.km > 0).map(h => ({ t: parseDate(h.date).getTime(), v: toD(h.ex.km) }));
        unit = dU(); legend = `Distance each session (${dU()})`;
      } else {
        pts = inR.map(h => ({ t: parseDate(h.date).getTime(), v: h.ex.min }));
        unit = 'min'; legend = 'Time each session (minutes)';
      }
    } else {
      const all = hist.flatMap(h => h.ex.sets);
      const weighted = all.some(s => s.kg > 0);
      if (weighted) {
        const heaviest = all.reduce((b, s) => (s.kg > b.kg || (s.kg === b.kg && s.reps > b.reps) ? s : b));
        const best1rm = Math.max(...all.filter(s => s.kg > 0).map(s => e1rm(s.kg, s.reps)));
        cells.push(cell('Heaviest set', fmtW(heaviest.kg), `× ${heaviest.reps} reps`));
        cells.push(cell('Est. 1-rep max', fmtW(best1rm), 'from your best set'));
      }
      cells.push(cell('Most reps in a set', Math.max(...all.map(s => s.reps))));
      pts = inR.map(h => ({
        t: parseDate(h.date).getTime(),
        v: weighted ? toW(Math.max(...h.ex.sets.map(s => s.kg))) : Math.max(...h.ex.sets.map(s => s.reps)),
      }));
      unit = weighted ? wU() : 'reps';
      legend = weighted ? `Heaviest weight lifted each session (${wU()})` : 'Most reps in a set each session';
    }
    let next = '';
    if (ui.exercise.type === 'strength') {
      const sg = suggestion(ui.exercise.name);
      const bw = !hist.flatMap(h => h.ex.sets).some(s => s.kg > 0);
      const [lo, hi] = repRange(ui.exercise.name, bw);
      const ranges = REP_RANGES.some(([a, b]) => a === lo && b === hi) ? REP_RANGES : [...REP_RANGES, [lo, hi]];
      next = `<div class="next-box">
        <div class="next-head"><strong>Next session</strong>
          <label class="range-pick">Rep range
            <select id="rep-range">${ranges.map(([a, b]) => `<option value="${a}-${b}" ${a === lo && b === hi ? 'selected' : ''}>${a}–${b}</option>`).join('')}</select>
          </label>
        </div>
        ${sg ? `<div class="suggest sg-${sg.kind.replace("bw-", "")}"><span class="sg-text">${suggestionText(sg)}<span class="sg-why">${esc(sg.why)}</span></span></div>` : ''}
      </div>`;
    }
    $('#ex-stats').innerHTML = `<div class="mgrid">${cells.join('')}</div>${next}`;
    lineChart($('#ex-chart'), [{ points: pts, color: ui.exercise.type === 'cardio' ? '#7fc8a9' : '#e9a35f', dots: true, width: 2.5 }], { unit });
    $('#ex-legend').textContent = legend;
  }

  function renderWorkouts() {
    renderPlan();
    renderReady();
    renderDatalist();
    renderWorkoutList();
    renderExerciseProgress();
  }

  // Draft editing: typing updates the draft without re-rendering (keeps focus)
  $('#ex-list').addEventListener('input', e => {
    const exEl = e.target.closest('[data-ex]');
    if (!exEl) return;
    const ex = ui.draft[+exEl.dataset.ex], f = e.target.dataset.f;
    if (!f) return;
    if (f === 'name') {
      ex.name = e.target.value;
      $('.ex-last', exEl).innerHTML = lastTimeHint(ex);
      $('.ex-suggest', exEl).innerHTML = suggestHtml(ex);
    } else if (ex.type === 'cardio') {
      ex[f] = e.target.value;
    } else {
      ex.sets[+e.target.closest('[data-set]').dataset.set][f] = e.target.value;
    }
  });

  $('#ex-list').addEventListener('click', e => {
    const b = e.target.closest('button');
    const exEl = e.target.closest('[data-ex]');
    if (!b || !exEl) return;
    const i = +exEl.dataset.ex, ex = ui.draft[i];
    if ('doneSet' in b.dataset) {
      const j = +b.closest('[data-set]').dataset.set, set = ex.sets[j];
      set.done = !set.done;
      b.classList.toggle('on', set.done);
      b.setAttribute('aria-pressed', String(set.done));
      if (set.done) startRest(`${ex.name.trim() || 'Exercise'} · set ${j + 1} done`);
      else if (timer.end) stopRest();
    } else if ('useSuggest' in b.dataset) {
      const sg = suggestion(ex.name, ui.editWorkout);
      if (!sg) return;
      ex.sets = sg.reps.map(r => ({ reps: String(r), w: sg.w ? String(sg.w) : '' }));
      renderDraft();
      toast('Sets filled in. Adjust if needed');
    } else if ('addSet' in b.dataset) {
      // new set copies the previous one, since most sets repeat
      const prev = ex.sets[ex.sets.length - 1];
      ex.sets.push(prev ? { ...prev, done: false } : blankSet());
      renderDraft();
      const inputs = $$(`[data-ex="${i}"] [data-f="reps"]`);
      inputs[inputs.length - 1].focus();
    } else if ('rmSet' in b.dataset) {
      ex.sets.splice(+b.closest('[data-set]').dataset.set, 1);
      if (!ex.sets.length) ex.sets.push(blankSet());
      renderDraft();
    } else if ('rmEx' in b.dataset) {
      ui.draft.splice(i, 1);
      if (!ui.draft.length) ui.draft.push(blankExercise());
      renderDraft();
    }
  });

  function addToDraft(item) {
    // replace a single untouched strength block (e.g. when logging a cardio-only session)
    const untouched = ex => ex.type === 'strength' && !ex.name.trim() && ex.sets.every(s => !s.reps && !s.w);
    if (ui.draft.length === 1 && untouched(ui.draft[0]) && item.type === 'cardio') ui.draft = [item];
    else ui.draft.push(item);
    renderDraft();
    const names = $$('#ex-list .ex-name');
    names[names.length - 1].focus();
  }
  $('#add-ex').addEventListener('click', () => addToDraft(blankExercise()));
  $('#add-cardio').addEventListener('click', () => addToDraft(blankCardio()));

  const wkf = $('#workout-form');
  function resetWorkoutForm(keepDate) {
    ui.editWorkout = null;
    ui.draft = [blankExercise()];
    wkf.reset();
    wkf.date.value = dateOr(keepDate);
    $('#workout-form-title').textContent = 'Log workout';
    $('[data-cancel]', wkf).classList.add('hidden');
    renderDraft();
  }

  function loadWorkoutIntoForm(w, editing) {
    ui.editWorkout = editing ? w.id : null;
    wkf.reset();
    wkf.date.value = editing ? w.date : todayStr();
    wkf.wname.value = w.name;
    wkf.note.value = editing ? w.note : '';
    const num = v => (v ? String(Math.round(v * 100) / 100) : '');
    ui.draft = w.exercises.map(e => (e.type === 'cardio'
      ? { type: 'cardio', name: e.name, min: num(e.min), dist: num(e.km && toD(e.km)), kcal: num(e.kcal) }
      : { type: 'strength', name: e.name, sets: e.sets.map(s => ({ reps: String(s.reps), w: s.kg ? String(round1(toW(s.kg))) : '' })) }));
    $('#workout-form-title').textContent = editing ? `Edit workout · ${fmtDate(w.date)}` : `Repeat: ${w.name || 'workout'}`;
    $('[data-cancel]', wkf).classList.remove('hidden');
    renderDraft();
    wkf.scrollIntoView({ behavior: 'smooth' });
  }

  wkf.addEventListener('submit', e => {
    e.preventDefault();
    const pos = v => { const n = parseFloat(v); return n > 0 ? n : 0; };
    const exercises = [];
    for (const ex of ui.draft) {
      const name = ex.name.trim().slice(0, 60);
      if (ex.type === 'cardio') {
        const min = pos(ex.min), dist = pos(ex.dist), kcal = Math.round(pos(ex.kcal));
        if (!name && !min && !dist && !kcal) continue; // untouched block
        if (!name) { toast('Give each activity a name'); return; }
        if (!min) { toast(`Enter how many minutes of ${name}`); return; }
        exercises.push({ type: 'cardio', name, min, km: dist ? fromD(dist) : 0, kcal });
      } else {
        const sets = ex.sets.map(s => ({ reps: Math.round(pos(s.reps)), kg: pos(s.w) ? fromW(pos(s.w)) : 0 })).filter(s => s.reps > 0);
        if (!name && !sets.length) continue;
        if (!name) { toast('Give each exercise a name'); return; }
        if (!sets.length) { toast(`Enter reps for ${name}`); return; }
        exercises.push({ type: 'strength', name, sets });
      }
    }
    if (!exercises.length) { toast('Add an exercise or cardio activity first'); return; }
    const w = { date: wkf.date.value, name: wkf.wname.value.trim(), note: wkf.note.value.trim(), exercises };
    const existing = ui.editWorkout && state.workouts.find(x => x.id === ui.editWorkout);
    const streakBefore = streakInfo();
    const newId = uid();
    if (existing) Object.assign(existing, w);
    else state.workouts.push({ id: newId, ...w });
    sortByDate(state.workouts);
    ui.exercise = { name: exercises[0].name, type: exercises[0].type };
    save();
    resetWorkoutForm(existing ? null : w.date);
    renderAll();
    const nRec = existing ? 0 : (ui.records.get(newId) || []).length;
    if (!existing) celebrate(newId, streakBefore);
    toast(existing ? 'Workout updated' : nRec ? `Workout saved 💪 ${plural(nRec, 'new record')}!` : 'Workout saved 💪');
  });
  $('[data-cancel]', wkf).addEventListener('click', () => resetWorkoutForm());

  $('#workout-list').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    const find = id => state.workouts.find(x => x.id === id);
    if (d.repeatWorkout && find(d.repeatWorkout)) loadWorkoutIntoForm(find(d.repeatWorkout), false);
    else if (d.editWorkout && find(d.editWorkout)) loadWorkoutIntoForm(find(d.editWorkout), true);
    else if (d.delWorkout) {
      if (!confirm('Delete this workout?')) return;
      state.workouts = state.workouts.filter(x => x.id !== d.delWorkout);
      if (ui.editWorkout === d.delWorkout) resetWorkoutForm();
      save(); renderAll(); toast('Deleted');
    }
  });

  $('#ex-stats').addEventListener('change', e => {
    if (e.target.id !== 'rep-range') return;
    const [lo, hi] = e.target.value.split('-').map(Number);
    state.settings.repRanges = { ...(state.settings.repRanges || {}), [exKey(ui.exercise.name)]: [lo, hi] };
    save();
    renderAll();
    renderDraft();
    toast(`Rep range for ${ui.exercise.name}: ${lo}–${hi}`);
  });

  $('#ex-select').addEventListener('change', e => {
    const v = e.target.value, i = v.indexOf(':');
    ui.exercise = { type: v.slice(0, i), name: v.slice(i + 1) };
    renderExerciseProgress();
  });

  $('#export-workouts-csv').addEventListener('click', () => {
    const q = v => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const rows = [['date', 'workout', 'type', 'exercise', 'set', 'reps', `weight_${wU()}`, 'minutes', `distance_${dU()}`, 'calories', 'note'].join(',')];
    for (const w of state.workouts) {
      for (const ex of w.exercises) {
        if (ex.type === 'cardio') {
          rows.push([w.date, q(w.name), 'cardio', q(ex.name), '', '', '', Math.round(ex.min * 100) / 100, ex.km ? Math.round(toD(ex.km) * 100) / 100 : '', ex.kcal || '', q(w.note)].join(','));
        } else {
          ex.sets.forEach((s, i) => rows.push([w.date, q(w.name), 'strength', q(ex.name), i + 1, s.reps, s.kg ? round1(toW(s.kg)) : '', '', '', '', q(w.note)].join(',')));
        }
      }
    }
    download(`quokkafit-${fileSlug()}-workouts-${todayStr()}.csv`, rows.join('\n'), 'text/csv');
  });

  // ---------- Personal records ----------
  // Goes through workouts oldest first and notes each exercise that beat its own earlier best.
  // Returns a Map from workout id to [{ name, what, kind }]. A first-ever session doesn't count as a record.
  function computeRecords() {
    const best = new Map(), out = new Map(), EPS = 1e-9;
    for (const w of state.workouts) {
      const recs = [];
      for (const ex of w.exercises) {
        const k = ex.type + ':' + exKey(ex.name), b = best.get(k), name = ex.name;
        if (ex.type === 'cardio') {
          const pace = ex.km >= 1 ? ex.min / ex.km : Infinity;
          if (b) {
            if (ex.km > 0 && b.km > 0 && ex.km > b.km + EPS) recs.push({ name, what: fmtD(ex.km), kind: 'longest distance' });
            else if (pace < Infinity && b.pace < Infinity && pace < b.pace - EPS) recs.push({ name, what: fmtPace(ex.min, ex.km), kind: 'fastest pace' });
            else if (ex.min > b.min + EPS) recs.push({ name, what: fmtMin(ex.min), kind: 'longest session' });
          }
          best.set(k, { km: Math.max(b ? b.km : 0, ex.km), min: Math.max(b ? b.min : 0, ex.min), pace: Math.min(b ? b.pace : Infinity, pace) });
        } else {
          let top = null, topE = null, reps = 0;
          for (const s of ex.sets) {
            if (!s.kg) { reps = Math.max(reps, s.reps); continue; }
            if (!top || s.kg > top.kg || (s.kg === top.kg && s.reps > top.reps)) top = s;
            if (!topE || e1rm(s.kg, s.reps) > e1rm(topE.kg, topE.reps)) topE = s;
          }
          const e = topE ? e1rm(topE.kg, topE.reps) : 0;
          if (b) {
            if (top && b.kg > 0 && top.kg > b.kg + EPS) recs.push({ name, what: `${fmtW(top.kg)} × ${top.reps}`, kind: 'heaviest ever' });
            else if (topE && b.e > 0 && e > b.e + EPS) recs.push({ name, what: `${fmtW(topE.kg)} × ${topE.reps}`, kind: 'best set' });
            else if (!top && b.reps > 0 && reps > b.reps) recs.push({ name, what: `${reps} reps`, kind: 'most reps' });
          }
          best.set(k, { kg: Math.max(b ? b.kg : 0, top ? top.kg : 0), e: Math.max(b ? b.e : 0, e), reps: Math.max(b ? b.reps : 0, reps) });
        }
      }
      if (recs.length) out.set(w.id, recs);
    }
    return out;
  }
  ui.records = new Map();
  const recordLine = r => `<strong>${esc(r.name)}</strong> ${esc(r.what)} <span class="flat">(${r.kind})</span>`;

  // ---------- Weeks and streaks (weeks start on Monday) ----------
  const dstr = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  function weekStart(d) {
    const x = new Date(d);
    x.setHours(0, 0, 0, 0);
    x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
    return x;
  }
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  function streakInfo() {
    const goal = state.settings.weekGoal;
    const counts = new Map();
    for (const w of state.workouts) {
      const k = dstr(weekStart(parseDate(w.date)));
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    const n = d => counts.get(dstr(d)) || 0;
    const thisWk = weekStart(new Date());
    const thisCount = n(thisWk), thisDone = thisCount >= goal;
    // The current week only counts once it's done; until then the streak runs up to last week.
    let cur = thisDone ? 1 : 0;
    for (let d = addDays(thisWk, -7); n(d) >= goal; d = addDays(d, -7)) cur++;
    let best = 0, run = 0;
    if (state.workouts.length) {
      for (let d = weekStart(parseDate(state.workouts[0].date)); d <= thisWk; d = addDays(d, 7)) {
        if (n(d) >= goal) best = Math.max(best, ++run);
        else if (+d !== +thisWk) run = 0;
      }
    }
    const daysLeft = 7 - ((new Date().getDay() + 6) % 7); // today included
    return { cur, best, goal, thisCount, thisDone, daysLeft };
  }

  function streakCard() {
    const s = streakInfo();
    const left = s.goal - s.thisCount;
    const sub = s.thisDone
      ? `This week done ✓ · best ${plural(s.best, 'week')}`
      : `${s.thisCount} of ${s.goal} this week · ${left} more by Sunday${s.cur ? ` makes it ${s.cur + 1}` : ''}`;
    return `<div class="stat"><div class="label">Workout streak</div><div class="value">${s.cur ? `🔥 ${plural(s.cur, 'week')}` : 'No streak yet'}</div><div class="sub">${sub}</div></div>`;
  }

  // ---------- Weekly summary ----------
  function weekTotals(from, to) { // from/to are 'YYYY-MM-DD', to exclusive
    const inWk = x => x.date >= from && x.date < to;
    const ws = state.workouts.filter(inWk), weights = state.weights.filter(inWk);
    let vol = 0, cmin = 0, recs = [];
    for (const w of ws) {
      for (const e of w.exercises) {
        if (e.type === 'cardio') cmin += e.min;
        else vol += e.sets.reduce((a, s) => a + s.reps * s.kg, 0);
      }
      recs = recs.concat(ui.records.get(w.id) || []);
    }
    return {
      workouts: ws.length, vol, cmin, recs,
      avgKg: weights.length ? weights.reduce((a, w) => a + w.kg, 0) / weights.length : null,
      weighIns: weights.length,
    };
  }

  function renderWeekly() {
    const el = $('#dash-week');
    const thisWk = weekStart(new Date()), lastWk = addDays(thisWk, -7);
    const T = weekTotals(dstr(thisWk), dstr(addDays(thisWk, 7))), L = weekTotals(dstr(lastWk), dstr(thisWk));
    const any = x => x.workouts || x.weighIns;
    if (!any(T) && !any(L)) { el.classList.add('hidden'); el.innerHTML = ''; return; }
    el.classList.remove('hidden');
    const num = v => Math.round(v).toLocaleString();
    // more is better for everything except weight, which follows the goal
    const change = (t, l, unit = '') => {
      const d = Math.round(t) - Math.round(l);
      if (!d) return '<span class="flat">same</span>';
      // a drop is shown in grey, not red, because this week isn't over yet
      return `<span class="${d > 0 ? 'down' : 'flat'}">${d > 0 ? '+' : '−'}${num(Math.abs(d))}${unit}</span>`;
    };
    const rows = [];
    const wt = v => (v == null ? '<span class="flat">—</span>' : fmtW(v));
    rows.push(['Avg. weight', wt(L.avgKg), wt(T.avgKg), L.avgKg != null && T.avgKg != null ? deltaHtml(toW(T.avgKg - L.avgKg), wU(), lowerIsGoodForGoal()) : '<span class="flat">—</span>']);
    rows.push(['Workouts', L.workouts, `${T.workouts}<span class="flat"> / ${state.settings.weekGoal}</span>`, change(T.workouts, L.workouts)]);
    if (T.vol || L.vol) rows.push([`Weight lifted`, `${num(toW(L.vol))} ${wU()}`, `${num(toW(T.vol))} ${wU()}`, change(toW(T.vol), toW(L.vol), ` ${wU()}`)]);
    if (T.cmin || L.cmin) rows.push(['Cardio', `${num(L.cmin)} min`, `${num(T.cmin)} min`, change(T.cmin, L.cmin, ' min')]);
    rows.push(['Records 🏆', L.recs.length, T.recs.length, change(T.recs.length, L.recs.length)]);
    const short = d => fmtDate(dstr(d), { day: 'numeric', month: 'short' });
    el.innerHTML = `<div class="card-head"><h2>This week</h2><span class="flat small">${short(thisWk)} – ${short(addDays(thisWk, 6))}</span></div>
      <table class="week-table">
        <thead><tr><th><span class="sr-only">Measure</span></th><th>Last week</th><th>This week</th><th><span class="sr-only">Change</span></th></tr></thead>
        <tbody>${rows.map(r => `<tr><th>${r[0]}</th><td>${r[1]}</td><td><strong>${r[2]}</strong></td><td>${r[3]}</td></tr>`).join('')}</tbody>
      </table>
      ${T.recs.length ? `<ul class="pr-list">${T.recs.map(r => `<li>🏆 ${recordLine(r)}</li>`).join('')}</ul>` : ''}
      <p class="hint">This week is so far (Monday to today), so it can look low early in the week.</p>`;
  }

  // ---------- Nudges (shown on the Overview) ----------
  const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function renderNudges() {
    const el = $('#dash-nudge'), r = state.settings.remind, today = todayStr(), dow = new Date().getDay();
    const items = [];
    const weighedToday = state.weights.some(w => w.date === today);
    const trainedToday = state.workouts.some(w => w.date === today);
    const lastW = state.weights[state.weights.length - 1];
    if (r.weighDays.includes(dow) && !weighedToday) {
      items.push(`<li><span>⚖️ Weigh-in day today.</span><button class="btn small primary" data-goto="weight">Log weight</button></li>`);
    } else if (!r.weighDays.length && lastW && !weighedToday && daysBetween(lastW.date, today) >= 7) {
      items.push(`<li><span>⚖️ It's been ${daysBetween(lastW.date, today)} days since your last weigh-in.</span><button class="btn small" data-goto="weight">Log weight</button></li>`);
    }
    const plan = templatesToday();
    if (plan.length && !trainedToday) {
      items.push(`<li><span>🏋️ Today: ${esc(plan.map(t => t.name).join(' + '))}</span><button class="btn small primary" data-start-template="${plan[0].id}">Start</button></li>`);
    } else if (r.trainDays.includes(dow) && !trainedToday) {
      items.push(`<li><span>🏋️ Training day today.</span><button class="btn small primary" data-goto="workout">Log workout</button></li>`);
    }
    const s = streakInfo();
    if (s.cur && !s.thisDone && s.goal - s.thisCount >= s.daysLeft - 1 && !trainedToday) {
      const left = s.goal - s.thisCount;
      items.push(`<li><span>🔥 ${plural(left, 'more workout')} by Sunday keeps your ${plural(s.cur, 'week')} streak going.</span>${r.trainDays.includes(dow) ? '' : '<button class="btn small" data-goto="workout">Log workout</button>'}</li>`);
    }
    el.innerHTML = items.length ? `<ul class="nudge-list">${items.join('')}</ul>` : '';
    el.classList.toggle('hidden', !items.length);
  }

  // ---------- Celebration after saving a workout ----------
  function celebrate(workoutId, streakBefore) {
    const lines = (ui.records.get(workoutId) || []).map(r => `<li>🏆 New best: ${recordLine(r)}</li>`);
    const after = streakInfo();
    if (after.thisDone && !streakBefore.thisDone) {
      lines.push(after.cur > 1
        ? `<li>🔥 ${after.cur} weeks in a row!${after.cur >= after.best ? ' Your best streak yet.' : ''}</li>`
        : `<li>🔥 Weekly goal reached. That's week 1 of a new streak.</li>`);
    }
    const el = $('#celebrate');
    if (!lines.length) { el.classList.add('hidden'); return 0; }
    el.innerHTML = `<div class="card-head"><h2>Nice work! 🎉</h2><button type="button" class="btn small" data-close-celebrate aria-label="Close">✕</button></div><ul class="pr-list">${lines.join('')}</ul>`;
    el.classList.remove('hidden');
    el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
    window.scrollTo({ top: 0, behavior: 'smooth' }); // it sits at the top of the Workouts tab
    return lines.length;
  }
  $('#celebrate').addEventListener('click', e => {
    if (e.target.closest('[data-close-celebrate]')) $('#celebrate').classList.add('hidden');
  });

  // ---------- Reminders (settings + calendar file) ----------
  const mf2 = $('#remind-form');
  const dayPicker = (name) => [1, 2, 3, 4, 5, 6, 0].map(d => `<label class="day"><input type="checkbox" name="${name}" value="${d}"><span>${DAY_NAMES[d].slice(0, 2)}</span></label>`).join('');
  $('#weigh-days').innerHTML = dayPicker('weighDay');
  $('#train-days').innerHTML = dayPicker('trainDay');
  function renderRemindSettings() {
    const s = state.settings, r = s.remind;
    mf2.weekGoal.value = String(s.weekGoal);
    $$('[name=weighDay]', mf2).forEach(c => (c.checked = r.weighDays.includes(+c.value)));
    $$('[name=trainDay]', mf2).forEach(c => (c.checked = r.trainDays.includes(+c.value)));
    mf2.weighTime.value = r.weighTime;
    mf2.trainTime.value = r.trainTime;
  }
  mf2.addEventListener('change', () => {
    const days = n => $$(`[name=${n}]:checked`, mf2).map(c => +c.value).sort();
    const okTime = (v, d) => (/^\d{2}:\d{2}$/.test(v) ? v : d);
    state.settings.weekGoal = +mf2.weekGoal.value;
    state.settings.remind = {
      weighDays: days('weighDay'), weighTime: okTime(mf2.weighTime.value, '07:00'),
      trainDays: days('trainDay'), trainTime: okTime(mf2.trainTime.value, '18:00'),
    };
    save();
    renderAll();
    toast('Saved');
  });
  mf2.addEventListener('submit', e => e.preventDefault());

  const ICS_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
  function icsEvent(key, title, desc, days, time) {
    const [hh, mm] = time.split(':');
    let d = new Date(); d.setHours(0, 0, 0, 0);
    while (!days.includes(d.getDay())) d = addDays(d, 1); // first time must be one of the chosen days
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const url = location.origin + location.pathname;
    return [
      'BEGIN:VEVENT',
      `UID:fittrack-${key}-${profiles.active}@fittrack`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${dstr(d).replace(/-/g, '')}T${hh}${mm}00`,
      'DURATION:PT15M',
      `RRULE:FREQ=WEEKLY;BYDAY=${days.map(i => ICS_DAYS[i]).join(',')}`,
      `SUMMARY:${title}`,
      `DESCRIPTION:${desc} ${url}`,
      `URL:${url}`,
      'TRANSP:TRANSPARENT',
      'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${title}`, 'TRIGGER:PT0M', 'END:VALARM',
      'END:VEVENT',
    ];
  }
  $('#remind-ics').addEventListener('click', () => {
    const r = { ...state.settings.remind };
    if (!r.trainDays.length) r.trainDays = [...new Set(state.templates.flatMap(t => t.days))].sort();
    if (!r.weighDays.length && !r.trainDays.length) { toast('Pick at least one weigh-in or training day first'); return; }
    let lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//QuokkaFit//Reminders//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
    if (r.weighDays.length) lines = lines.concat(icsEvent('weigh', 'Weigh in - QuokkaFit', 'Time to log your weight in QuokkaFit.', r.weighDays, r.weighTime));
    if (r.trainDays.length) lines = lines.concat(icsEvent('train', 'Workout - QuokkaFit', 'Training day! Log your workout in QuokkaFit.', r.trainDays, r.trainTime));
    lines.push('END:VCALENDAR');
    download(`quokkafit-reminders-${fileSlug()}.ics`, lines.join('\r\n') + '\r\n', 'text/calendar');
    toast('Open the file to add the reminders to your calendar');
  });

  // ---------- Rest timer ----------
  // Uses an end timestamp (not a counter), so it stays correct even if the browser
  // throttles timers in the background. Survives a reload via sessionStorage.
  const REST_OPTIONS = [30, 45, 60, 90, 120, 150, 180, 240, 300];
  const REST_KEY = 'fittrack.rest';
  const restCfg = () => state.settings.rest;
  const timer = { end: 0, total: 0, tick: null, doneTimer: null, wake: null };
  const restBar = $('#rest-bar');
  const fmtClock = sec => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  const fmtRestOpt = s => (s < 60 ? `${s} s` : s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`);

  let audioCtx = null;
  function unlockAudio() {
    // Browsers only allow sound after a tap, so the audio is prepared when a timer is started.
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch (e) { audioCtx = null; }
  }
  function beep() {
    if (!audioCtx) return;
    const t0 = audioCtx.currentTime;
    [0, 0.28, 0.56].forEach((d, i) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = 'sine';
      o.frequency.value = i === 2 ? 1320 : 880;
      g.gain.setValueAtTime(0.0001, t0 + d);
      g.gain.exponentialRampToValueAtTime(0.5, t0 + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + (i === 2 ? 0.45 : 0.2));
      o.connect(g).connect(audioCtx.destination);
      o.start(t0 + d);
      o.stop(t0 + d + 0.5);
    });
  }

  async function keepAwake(on) {
    try {
      if (on && restCfg().wake && 'wakeLock' in navigator && !timer.wake && !document.hidden) {
        timer.wake = await navigator.wakeLock.request('screen');
        timer.wake.addEventListener('release', () => { timer.wake = null; });
      } else if (!on && timer.wake) {
        const w = timer.wake; timer.wake = null; await w.release();
      }
    } catch (e) { /* not supported or not allowed: the timer still works */ }
  }

  function persistRest(label) {
    try {
      if (timer.end) sessionStorage.setItem(REST_KEY, JSON.stringify({ end: timer.end, total: timer.total, label }));
      else sessionStorage.removeItem(REST_KEY);
    } catch (e) { /* ignore */ }
  }

  function showRest(label) {
    $('#rest-label').textContent = label;
    restBar.classList.remove('hidden', 'done');
    document.body.classList.add('resting');
  }

  function startRest(label, sec) {
    unlockAudio();
    clearTimeout(timer.doneTimer);
    timer.total = (sec || restCfg().sec) * 1000;
    timer.end = Date.now() + timer.total;
    showRest(label || 'Resting');
    persistRest(label || 'Resting');
    keepAwake(true);
    clearInterval(timer.tick);
    timer.tick = setInterval(updateRest, 250);
    updateRest();
  }

  function updateRest() {
    if (!timer.end) return;
    const left = timer.end - Date.now();
    if (left <= 0) { finishRest(); return; }
    $('#rest-time').textContent = fmtClock(Math.ceil(left / 1000));
    $('#rest-fill').style.width = `${Math.min(100, (left / timer.total) * 100)}%`;
  }

  function adjustRest(deltaSec) {
    if (!timer.end) return;
    timer.end += deltaSec * 1000;
    timer.total = Math.max(1000, timer.total + deltaSec * 1000);
    persistRest($('#rest-label').textContent);
    updateRest();
  }

  function finishRest() {
    clearInterval(timer.tick);
    timer.end = 0;
    persistRest();
    $('#rest-time').textContent = '0:00';
    $('#rest-fill').style.width = '0%';
    $('#rest-label').textContent = 'Rest over. Next set!';
    restBar.classList.add('done');
    const c = restCfg();
    if (c.sound) beep();
    if (c.vibrate && navigator.vibrate) navigator.vibrate([300, 120, 300, 120, 500]);
    keepAwake(false);
    timer.doneTimer = setTimeout(stopRest, 8000);
  }

  function stopRest() {
    clearInterval(timer.tick);
    clearTimeout(timer.doneTimer);
    timer.end = 0;
    persistRest();
    restBar.classList.add('hidden');
    restBar.classList.remove('done');
    document.body.classList.remove('resting');
    keepAwake(false);
  }

  restBar.addEventListener('click', e => {
    const b = e.target.closest('[data-rest]');
    if (!b) { if (restBar.classList.contains('done')) stopRest(); return; }
    const v = b.dataset.rest;
    if (v === 'skip') stopRest();
    else adjustRest(+v);
  });
  $('#start-rest').addEventListener('click', () => startRest('Resting'));

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    updateRest();                // catch up straight away when coming back to the app
    if (timer.end) keepAwake(true); // the screen lock is dropped when the page is hidden
  });

  function resumeRest() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(REST_KEY));
      if (!saved || !(saved.end > Date.now())) { sessionStorage.removeItem(REST_KEY); return; }
      timer.end = saved.end;
      timer.total = saved.total;
      showRest(saved.label || 'Resting');
      timer.tick = setInterval(updateRest, 250);
      updateRest();
      keepAwake(true);
      // After a reload the browser blocks sound until the next tap, so get it ready then.
      document.addEventListener('pointerdown', unlockAudio, { once: true });
    } catch (e) { /* ignore */ }
  }

  // Settings card (saved per profile as soon as something changes)
  const rf = $('#rest-form');
  rf.sec.innerHTML = REST_OPTIONS.map(s => `<option value="${s}">${fmtRestOpt(s)}</option>`).join('');
  function renderRestSettings() {
    const c = restCfg();
    rf.sec.value = String(c.sec);
    rf.sound.checked = c.sound;
    rf.vibrate.checked = c.vibrate;
    rf.wake.checked = c.wake;
  }
  rf.addEventListener('change', () => {
    state.settings.rest = { sec: +rf.sec.value, sound: rf.sound.checked, vibrate: rf.vibrate.checked, wake: rf.wake.checked };
    save();
    toast('Rest timer settings saved');
  });
  rf.addEventListener('submit', e => e.preventDefault());
  $('#rest-test').addEventListener('click', () => {
    unlockAudio();
    if (restCfg().sound) beep();
    if (restCfg().vibrate && navigator.vibrate) navigator.vibrate([300, 120, 300]);
  });

  // ---------- Templates & weekly plan ----------
  const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
  const draftIsEmpty = () => ui.draft.every(ex => !ex.name.trim() && (ex.type === 'cardio' ? !ex.min && !ex.dist && !ex.kcal : ex.sets.every(s => !s.reps && !s.w)));
  function templatesToday() { const d = new Date().getDay(); return state.templates.filter(t => t.days.includes(d)); }

  function renderPlan() {
    const el = $('#plan-list'), T = state.templates, dow = new Date().getDay();
    if (!T.length) {
      el.innerHTML = '<p class="hint">Build a workout below, then tap <b>💾 Save as template</b>. Next time you can start it with one tap, with the weights filled in from your progress. Give templates days of the week to turn them into a weekly plan.</p>';
      return;
    }
    const week = WEEK_ORDER.map(d => {
      const names = T.filter(t => t.days.includes(d)).map(t => t.name);
      return names.length ? `<span class="${d === dow ? 'today' : ''}"><b>${DAY_NAMES[d]}</b> ${esc(names.join(' + '))}</span>` : '';
    }).filter(Boolean);
    const sorted = [...T].sort((a, b) => b.days.includes(dow) - a.days.includes(dow));
    el.innerHTML = (week.length ? `<div class="week-plan">${week.join('')}</div>` : '<p class="hint">Tap the days under a template to plan your week.</p>') +
      sorted.map(t => {
        const today = t.days.includes(dow);
        const sum = t.exercises.map(e => (e.type === 'cardio' ? e.name : `${e.name} ×${e.sets}`)).join(' · ');
        return `<div class="tpl ${today ? 'is-today' : ''}" data-tpl="${t.id}">
          <div class="tpl-top">
            <div class="tpl-main"><div class="tpl-name">${today ? '<span class="badge">Today</span>' : ''}${esc(t.name)}</div><div class="tpl-ex flat">${esc(sum)}</div></div>
            <div class="tpl-actions">
              <button type="button" class="btn small ${today ? 'primary' : ''}" data-start-template="${t.id}">Start</button>
              <button type="button" class="btn small" data-rename-template aria-label="Rename ${esc(t.name)}">✎</button>
              <button type="button" class="btn small danger" data-del-template aria-label="Delete ${esc(t.name)}">✕</button>
            </div>
          </div>
          <div class="tpl-days" role="group" aria-label="Days for ${esc(t.name)}">${WEEK_ORDER.map(d => `<button type="button" class="tday ${t.days.includes(d) ? 'on' : ''}" data-tday="${d}" aria-pressed="${t.days.includes(d)}" aria-label="${DAY_NAMES[d]}">${DAY_NAMES[d].slice(0, 2)}</button>`).join('')}</div>
        </div>`;
      }).join('');
  }

  // A template becomes a draft: strength sets use the progression suggestion when there is one.
  function draftFromTemplate(t) {
    let suggested = 0;
    const draft = t.exercises.map(e => {
      if (e.type === 'cardio') {
        const h = exerciseHistory(e.name, 'cardio');
        const min = e.min || (h.length ? h[h.length - 1].ex.min : 0);
        return { type: 'cardio', name: e.name, min: min ? String(Math.round(min * 10) / 10) : '', dist: '', kcal: '' };
      }
      const sg = suggestion(e.name), n = e.sets || 3;
      if (sg) suggested++;
      const sets = Array.from({ length: n }, (_, i) => (sg
        ? { reps: String(sg.reps[Math.min(i, sg.reps.length - 1)]), w: sg.w ? String(sg.w) : '' }
        : blankSet()));
      return { type: 'strength', name: e.name, sets };
    });
    return { draft, suggested };
  }

  function startTemplate(t) {
    if (!$('#view-workout').classList.contains('active')) go('workout');
    if (!draftIsEmpty() && !confirm(`Replace the exercises you've entered with "${t.name}"?`)) return;
    const keepDate = wkf.date.value;
    ui.editWorkout = null;
    wkf.reset();
    wkf.date.value = dateOr(keepDate);
    wkf.wname.value = t.name;
    $('#workout-form-title').textContent = `Log workout · ${t.name}`;
    $('[data-cancel]', wkf).classList.remove('hidden');
    const { draft, suggested } = draftFromTemplate(t);
    ui.draft = draft;
    renderDraft();
    wkf.scrollIntoView({ behavior: 'smooth' });
    toast(suggested ? 'Weights filled in from your progress. Adjust as you go' : `${t.name} is ready to log`);
  }
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-start-template]');
    if (!b) return;
    const t = state.templates.find(x => x.id === b.dataset.startTemplate);
    if (t) startTemplate(t);
  });

  $('#plan-list').addEventListener('click', e => {
    const b = e.target.closest('button'), row = e.target.closest('[data-tpl]');
    if (!b || !row) return;
    const t = state.templates.find(x => x.id === row.dataset.tpl);
    if (!t) return;
    if (b.dataset.tday) {
      const d = +b.dataset.tday;
      t.days = t.days.includes(d) ? t.days.filter(x => x !== d) : [...t.days, d].sort();
    } else if ('renameTemplate' in b.dataset) {
      const name = (prompt('Rename template', t.name) || '').trim().slice(0, 40);
      if (!name) return;
      t.name = name;
    } else if ('delTemplate' in b.dataset) {
      if (!confirm(`Delete the template "${t.name}"? Workouts you logged with it are kept.`)) return;
      state.templates = state.templates.filter(x => x !== t);
    } else return;
    save();
    renderAll();
  });

  $('#save-template').addEventListener('click', () => {
    const exercises = ui.draft.filter(e => e.name.trim()).map(e => (e.type === 'cardio'
      ? { type: 'cardio', name: e.name.trim().slice(0, 60), min: parseFloat(e.min) > 0 ? parseFloat(e.min) : 0 }
      : { type: 'strength', name: e.name.trim().slice(0, 60), sets: Math.min(20, Math.max(1, e.sets.length)) }));
    if (!exercises.length) { toast('Add at least one exercise with a name first'); return; }
    const name = (prompt('Name this template, e.g. Push day or Legs', wkf.wname.value.trim()) || '').trim().slice(0, 40);
    if (!name) return;
    const same = state.templates.find(t => t.name.toLowerCase() === name.toLowerCase());
    if (same) {
      if (!confirm(`Replace the exercises in your template "${same.name}"? Its days stay the same.`)) return;
      Object.assign(same, { name, exercises });
    } else {
      state.templates.push({ id: uid(), name, days: [], exercises });
    }
    save();
    renderAll();
    toast(same ? `Template "${name}" updated` : `Saved "${name}". Tap its days to plan your week`);
    $('#plan-card').scrollIntoView({ behavior: 'smooth' });
  });

  // ---------- Sync between devices ----------
  // Each synced profile has a private 20-character code. The code is turned into two things:
  // an ID for the server to file the data under, and an encryption key that never leaves
  // the device. The data is encrypted (AES-GCM) before upload, so the server can't read it.
  const SYNC_API = 'api/sync/';
  const CODE_CHARS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // no 0/O or 1/I to mix up
  const cleanCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const fmtCode = c => c.match(/.{1,5}/g).join('-');
  const newCode = () => [...crypto.getRandomValues(new Uint8Array(20))].map(x => CODE_CHARS[x & 31]).join('');
  const te = new TextEncoder(), td = new TextDecoder();
  const toB64 = buf => {
    const a = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode.apply(null, a.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const keyCache = new Map();
  async function syncKeys(code) {
    if (keyCache.has(code)) return keyCache.get(code);
    const base = await crypto.subtle.importKey('raw', te.encode(code), 'HKDF', false, ['deriveBits', 'deriveKey']);
    const salt = te.encode('fittrack-sync-v1');
    const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: te.encode('space-id') }, base, 256);
    const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: te.encode('encryption-key') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const k = { id: [...new Uint8Array(bits)].map(b => b.toString(16).padStart(2, '0')).join(''), key };
    keyCache.set(code, k);
    return k;
  }
  async function seal(key, obj) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(obj)));
    return { iv: toB64(iv), ct: toB64(ct) };
  }
  async function unseal(key, j) {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(j.iv) }, key, fromB64(j.ct));
    return JSON.parse(td.decode(pt));
  }
  async function fetchSpace(id) {
    const r = await fetch(SYNC_API + id, { cache: 'no-store' });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`Server error ${r.status}`);
    return r.json();
  }

  const cleanProfile = pr => ({
    name: cleanName(pr && pr.name) || 'Me',
    avatar: pr && AVATARS.includes(pr.avatar) ? pr.avatar : AVATARS[0],
  });
  const payloadOf = p => ({ v: 1, profile: { name: p.name, avatar: p.avatar }, data: p.id === profiles.active ? state : load(p.id) });
  const canon = x => JSON.stringify({ profile: cleanProfile(x.profile), data: normalize(x.data) });

  // Merge two copies of a profile (L = this device, R = the server's copy). Per entry the most
  // recent change wins, and deletions win over older edits. Settings and name/avatar go to
  // whichever changed last. On a tie the server's copy wins, so every device ends up the same.
  function mergePayload(L, R) {
    const a = L.data, b = R.data, ca = a.clock, cb = b.clock;
    const del = { ...cb.del };
    for (const [k, v] of Object.entries(ca.del)) del[k] = Math.max(del[k] || 0, v);
    const e = {};
    const out = { clock: { e, del, s: Math.max(ca.s, cb.s), p: Math.max(ca.p, cb.p) } };
    for (const k of COLLS) {
      const map = new Map();
      for (const x of b[k]) map.set(x.id, { x, t: cb.e[x.id] || 0 });
      for (const x of a[k]) {
        const t = ca.e[x.id] || 0, o = map.get(x.id);
        if (!o || t > o.t) map.set(x.id, { x, t });
      }
      let list = [];
      for (const [id, { x, t }] of map) {
        if ((del[id] || 0) > t) continue;
        if (t) e[id] = t;
        if (del[id]) delete del[id]; // edited again after it was deleted elsewhere
        list.push(x);
      }
      if (k === 'weights') { // keep one weigh-in per day
        const byDate = new Map();
        for (const w of list) {
          const o = byDate.get(w.date);
          if (!o || (e[w.id] || 0) > (e[o.id] || 0) || ((e[w.id] || 0) === (e[o.id] || 0) && w.id > o.id)) byDate.set(w.date, w);
        }
        list = [...byDate.values()];
      }
      out[k] = k === 'templates' ? list.sort((x, y) => x.id.localeCompare(y.id)) : sortByDate(list.sort((x, y) => x.id.localeCompare(y.id)));
    }
    out.settings = ca.s > cb.s ? a.settings : b.settings;
    return { v: 1, profile: ca.p > cb.p ? L.profile : R.profile, data: out };
  }

  // Put merged data into a profile, keeping anything changed on this device while syncing.
  function applyPayload(p, payload) {
    if (p.id !== profiles.active) {
      const prof = cleanProfile(payload.profile);
      p.name = prof.name; p.avatar = prof.avatar;
      try { localStorage.setItem(dataKey(p.id), JSON.stringify(normalize(payload.data))); } catch (e) { /* ignore */ }
      saveIndex();
      return payload;
    }
    const latest = mergePayload(payloadOf(p), payload);
    const nd = normalize(latest.data), prof = cleanProfile(latest.profile);
    const profChanged = p.name !== prof.name || p.avatar !== prof.avatar;
    const settingsChanged = JSON.stringify(nd.settings) !== JSON.stringify(state.settings);
    if (profChanged || JSON.stringify(nd) !== JSON.stringify(normalize(state))) {
      p.name = prof.name; p.avatar = prof.avatar;
      state = nd;
      persist();
      saveIndex();
      snap = snapshot();
      renderAll();
      renderProfiles();
      if (settingsChanged || profChanged) { renderSettings(); renderMeasureFields(); renderDraft(); }
    }
    return { v: 1, profile: prof, data: nd };
  }

  let syncBusy = null, syncQueued = false, syncTimer = null, syncMsg = { text: '', err: false };
  // A profile syncs through its account when signed in, otherwise through a sync code (older method).
  const linkOf = p => (p && p.account && p.account.token ? p.account : p && p.sync ? p.sync : null);
  function scheduleSync(delay = 2000) {
    if (!linkOf(activeProfile())) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncNow, delay);
  }
  function setSyncMsg(text, err = false) {
    syncMsg = { text, err };
    const el = $('#sync-status');
    if (el) { el.textContent = text; el.classList.toggle('err', err); }
  }

  // Calls the server's account API. Throws an Error with .status and a readable message.
  async function api(method, path, body, token) {
    const headers = {};
    if (body !== undefined && body !== null) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    let res;
    try {
      res = await fetch(`api/${path}`, { method, headers, body: body == null ? undefined : JSON.stringify(body), cache: 'no-store' });
    } catch (e) {
      throw Object.assign(new Error('Couldn\'t reach the server. Check your connection.'), { status: 0 });
    }
    let out = {};
    try { out = await res.json(); } catch (e) { /* not JSON */ }
    if (!res.ok) throw Object.assign(new Error(out.error || `Server error (${res.status})`), { status: res.status, body: out });
    return out;
  }

  async function remoteGet(p) {
    if (p.account && p.account.token) {
      const r = await api('GET', 'account/data', null, p.account.token);
      return r.doc ? { rev: r.rev, payload: r.doc } : null;
    }
    const { id, key } = await syncKeys(p.sync.code);
    const remote = await fetchSpace(id);
    return remote ? { rev: remote.rev, payload: await unseal(key, remote) } : null;
  }
  // Returns the new revision, or null if another device saved first.
  async function remotePut(p, base, payload) {
    if (p.account && p.account.token) {
      try { return (await api('PUT', 'account/data', { base, doc: payload }, p.account.token)).rev; } catch (e) { if (e.status === 409) return null; throw e; }
    }
    const { id, key } = await syncKeys(p.sync.code);
    const res = await fetch(SYNC_API + id, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base, ...(await seal(key, payload)) }),
    });
    if (res.status === 409) return null;
    if (!res.ok) throw new Error(`Server error ${res.status}`);
    return (await res.json()).rev;
  }

  function syncNow() {
    const p = activeProfile(), link = linkOf(p);
    if (!link) return Promise.resolve(false);
    if (syncBusy) { syncQueued = true; return syncBusy; }
    syncBusy = (async () => {
      setSyncMsg('Syncing…');
      try {
        if (p.sync && !p.account && (!window.crypto || !crypto.subtle)) throw new Error('insecure');
        for (let tries = 0; ; tries++) {
          if (tries > 4) throw new Error('busy');
          const remote = await remoteGet(p);
          let rev = 0, merged = payloadOf(p);
          if (remote) {
            rev = remote.rev;
            const rp = { profile: cleanProfile(remote.payload.profile), data: normalize(remote.payload.data || {}) };
            merged = applyPayload(p, mergePayload(merged, rp));
            if (canon(merged) === canon(rp)) { link.rev = rev; break; } // nothing new to upload
          }
          const next = await remotePut(p, rev, merged);
          if (next === null) continue; // another device synced in between: merge again
          link.rev = next;
          break;
        }
        link.at = Date.now();
        saveIndex();
        setSyncMsg(`Last synced ${new Date(link.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
        return true;
      } catch (e) {
        console.warn('Sync failed', e);
        if (e.status === 403 && e.body && e.body.needsConsent && p.account) {
          // the account hasn't agreed to the current Privacy Policy / Terms yet
          p.account.needsConsent = true;
          saveIndex();
          setSyncMsg('Paused: please agree to the updated Privacy Policy and Terms below.', true);
          renderSync();
        } else if (e.status === 401 && p.account) {
          // session ended (password changed, logged out everywhere, or expired)
          p.account.token = null;
          saveIndex();
          setSyncMsg('You were logged out. Log in again to keep syncing.', true);
          renderSync();
        } else {
          setSyncMsg(navigator.onLine === false ? 'Offline. Changes will sync when you\'re back online.' : (e.status === 413 ? e.message : 'Couldn\'t sync just now. It will try again.'), true);
        }
        return false;
      } finally {
        syncBusy = null;
        if (syncQueued) { syncQueued = false; scheduleSync(300); }
      }
    })();
    return syncBusy;
  }
  window.addEventListener('online', () => scheduleSync(300));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleSync(300); });
  setInterval(() => { if (!document.hidden) scheduleSync(0); }, 60 * 1000);

  async function joinSync(raw) {
    const code = cleanCode(raw);
    if (!/^[A-Z2-9]{20}$/.test(code)) { toast('That code doesn\'t look right. It has 20 letters and numbers'); return; }
    if (!window.crypto || !crypto.subtle) { toast('Sync needs a secure (https) connection'); return; }
    const existing = profiles.list.find(p => p.sync && p.sync.code === code);
    if (existing) { if (existing.id !== profiles.active) switchProfile(existing.id); renderSync(); toast(`Already synced as ${existing.name}`); return; }
    const btn = $('#sync-join');
    if (btn) { btn.disabled = true; btn.textContent = 'Joining…'; }
    try {
      const { id, key } = await syncKeys(code);
      const remote = await fetchSpace(id);
      if (!remote) { toast('Nothing found for that code. Check it, and that sync is on on your other device'); return; }
      let payload;
      try { payload = await unseal(key, remote); } catch (e) { toast('That code didn\'t work. Check it and try again'); return; }
      const data = normalize(payload.data), prof = cleanProfile(payload.profile);
      const cur = activeProfile();
      const curEmpty = !cur.sync && COLLS.every(k => !state[k].length);
      const sync = { code, rev: remote.rev, at: Date.now() };
      if (curEmpty) {
        // a fresh device: use the synced profile in place of the empty one
        Object.assign(cur, prof, { sync });
        state = data;
        persist();
        saveIndex();
        afterDataChange();
      } else {
        createProfile(prof.name, prof.avatar, data);
        activeProfile().sync = sync;
        saveIndex();
      }
      renderSync();
      setSyncMsg('Last synced just now');
      toast(`Synced! ${prof.name}'s data is on this device`);
    } catch (e) {
      toast('Couldn\'t reach the server. Check your connection and try again');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Join'; }
    }
  }

  const syncLink = code => `${location.origin}${location.pathname}#sync=${fmtCode(code)}`;
  let showCode = false;
  function renderCodeSync() {
    const el = $('#sync-card'), p = activeProfile();
    if (!el) return;
    const join = `<div class="field-label mt">${p.sync ? 'Add another synced profile to this device' : 'Already syncing on another device? Enter its code'}</div>
      <div class="row"><input id="sync-join-code" placeholder="XXXXX-XXXXX-XXXXX-XXXXX" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="40"><button type="button" class="btn" id="sync-join">Join</button></div>`;
    if (!p.sync) {
      el.innerHTML = `<h2>Sync between devices</h2>
        <p class="hint">Use <b>${esc(p.name)}</b> on your phone and computer, and keep a copy safe if you lose your phone. Your data is encrypted on this device with a private sync code before it's uploaded, so the server can't read it.</p>
        <div class="row"><button type="button" class="btn primary" id="sync-on">Turn on sync for ${esc(p.name)}</button></div>
        <p class="hint">By turning on sync you agree to the <a href="terms" target="_blank" rel="noopener">Terms</a> and <a href="privacy" target="_blank" rel="noopener">Privacy Policy</a>.</p>
        ${join}`;
      return;
    }
    const code = fmtCode(p.sync.code);
    const status = syncMsg.text || (p.sync.at ? `Last synced ${new Date(p.sync.at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : '');
    el.innerHTML = `<div class="card-head"><h2>Sync between devices</h2><span class="sync-on-badge">On</span></div>
      <p class="hint"><b>${esc(p.name)}</b> syncs automatically. <span id="sync-status" class="${syncMsg.err ? 'err' : ''}">${esc(status)}</span></p>
      <div class="field-label">Sync code</div>
      <div class="sync-code"><code id="sync-code-text">${showCode ? code : '•••••-•••••-•••••-•••••'}</code>
        <button type="button" class="btn small" id="sync-show">${showCode ? 'Hide' : 'Show'}</button>
        <button type="button" class="btn small" id="sync-copy">Copy</button>
        <button type="button" class="btn small" id="sync-share">Share link</button></div>
      <p class="hint">On your other device, open QuokkaFit, go to <b>Settings → Sync</b> and enter this code, or open the link. <b>Keep the code private:</b> anyone who has it can see and change this profile.</p>
      <div class="row wrap"><button type="button" class="btn small" id="sync-now">Sync now</button><button type="button" class="btn small" id="sync-off">Turn off on this device</button><button type="button" class="btn small danger" id="sync-delete">Delete from server</button></div>
      ${join}`;
  }

  async function copyText(text, what) {
    try { await navigator.clipboard.writeText(text); toast(`${what} copied`); } catch (e) { prompt(`Copy the ${what.toLowerCase()}:`, text); }
  }
  $('#sync-card').addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    const p = activeProfile();
    if (serverCfg.accounts && b.id !== 'sync-now') return; // the account screen handles its own buttons
    switch (b.id) {
      case 'sync-on':
        if (!window.crypto || !crypto.subtle) { toast('Sync needs a secure (https) connection'); return; }
        p.sync = { code: newCode(), rev: 0, at: 0 };
        saveIndex();
        showCode = true;
        renderSync();
        toast((await syncNow()) ? 'Sync is on. Enter the code on your other device' : 'Sync is on, but the first upload didn\'t work. It will try again');
        renderSync();
        break;
      case 'sync-show': showCode = !showCode; renderSync(); break;
      case 'sync-copy': copyText(fmtCode(p.sync.code), 'Sync code'); break;
      case 'sync-share':
        if (navigator.share) { try { await navigator.share({ title: 'QuokkaFit sync link', text: `Open this to sync ${p.name}'s QuokkaFit data`, url: syncLink(p.sync.code) }); } catch (err) { /* cancelled */ } }
        else copyText(syncLink(p.sync.code), 'Link');
        break;
      case 'sync-now': await syncNow(); renderSync(); break;
      case 'sync-off':
        if (!confirm(`Turn off sync for ${p.name} on this device? The data stays here, and other devices keep their copies.`)) return;
        delete p.sync; saveIndex(); syncMsg = { text: '', err: false }; renderSync(); toast('Sync turned off on this device');
        break;
      case 'sync-delete': {
        if (!confirm(`Delete ${p.name}'s synced copy from the server and turn off sync here? Data on your devices is kept. Turn sync off on your other devices too, or they will upload it again.`)) return;
        try {
          const { id } = await syncKeys(p.sync.code);
          const r = await fetch(SYNC_API + id, { method: 'DELETE' });
          if (!r.ok) throw new Error();
        } catch (err) { toast('Couldn\'t reach the server. Try again when online'); return; }
        delete p.sync; saveIndex(); syncMsg = { text: '', err: false }; renderSync(); toast('Deleted from the server');
        break;
      }
      case 'sync-join': joinSync($('#sync-join-code').value); break;
      default:
    }
  });
  $('#sync-card').addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.id === 'sync-join-code') { e.preventDefault(); joinSync(e.target.value); }
  });

  // A shared link looks like …/#sync=ABCDE-…: offer to join it.
  function handleSyncLink() {
    const m = location.hash.match(/^#sync=([A-Za-z0-9-]{20,40})$/);
    if (!m) return;
    history.replaceState(null, '', location.pathname + location.search + '#settings');
    go('settings');
    const code = cleanCode(m[1]);
    const input = $('#sync-join-code');
    if (input) input.value = fmtCode(code);
    setTimeout(() => { if (confirm('Add the synced QuokkaFit profile from this link to this device?')) joinSync(code); }, 200);
  }

  // ---------- Accounts ----------
  // What this server supports. Remembered so the right screen shows when offline.
  const CFG_KEY = 'fittrack.server';
  let serverCfg = { accounts: false, passwordReset: false };
  try { serverCfg = { ...serverCfg, ...JSON.parse(localStorage.getItem(CFG_KEY)) }; } catch (e) { /* defaults */ }
  async function loadServerConfig() {
    try {
      const r = await fetch('api/config', { cache: 'no-store' });
      if (!r.ok) throw new Error();
      const c = await r.json();
      serverCfg = { accounts: !!c.accounts, passwordReset: !!c.passwordReset };
    } catch (e) {
      if (navigator.onLine !== false) serverCfg = { accounts: false, passwordReset: false }; // static hosting: no server
    }
    try { localStorage.setItem(CFG_KEY, JSON.stringify(serverCfg)); } catch (e) { /* ignore */ }
    renderSync();
  }

  const acctUi = { mode: 'signup', error: '', info: '', resetToken: null, busy: false, pending: null };
  // The agreement shown when creating an account (and to older accounts after a policy update).
  // Weight, measurements and workouts count as health data, so the consent to store them is explicit.
  const consentBox = (name, text) => `<label class="consent"><input type="checkbox" name="${name}" required>
    <span>${text || 'I agree to the <a href="terms" target="_blank" rel="noopener">Terms &amp; Conditions</a> and the <a href="privacy" target="_blank" rel="noopener">Privacy Policy</a>, and I consent to QuokkaFit storing my health data (weight, body measurements and workouts) on its server so it can be synced. I can withdraw this by deleting my account.'}</span></label>`;
  const profileIsEmpty = () => COLLS.every(k => !state[k].length);

  function renderSync() {
    const p = activeProfile();
    if (!serverCfg.accounts) { renderCodeSync(); return; }
    const el = $('#sync-card');
    if (!el) return;
    const status = syncMsg.text || (p.account && p.account.at ? `Last synced ${new Date(p.account.at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : '');
    const msg = `${acctUi.error ? `<p class="form-error" role="alert">${esc(acctUi.error)}</p>` : ''}${acctUi.info ? `<p class="form-info" role="status">${esc(acctUi.info)}</p>` : ''}`;

    if (p.account && p.account.token) {
      el.innerHTML = `<div class="card-head"><h2>Account</h2><span class="sync-on-badge">Signed in</span></div>
        <p class="hint">Signed in as <b>${esc(p.account.email)}</b>. ${esc(p.name)}'s data is saved to your account and syncs to every device you log in on. <span id="sync-status" class="${syncMsg.err ? 'err' : ''}">${esc(status)}</span></p>
        ${p.account.needsConsent ? `<form id="consent-form" class="form notice mt" novalidate>
          <p><b>We've updated our Privacy Policy and Terms.</b> Syncing is paused until you agree. Your data on this device is safe either way.</p>
          ${consentBox('consent')}
          <div class="row"><button type="submit" class="btn primary small">Agree and keep syncing</button></div>
        </form>` : ''}
        <div class="row wrap"><button type="button" class="btn small" id="sync-now">Sync now</button><button type="button" class="btn small" id="acct-logout">Log out</button></div>
        ${msg}
        <details class="acct-more"${acctUi.open ? ' open' : ''}><summary>Account settings</summary>
          <form id="pw-form" class="form mt" autocomplete="off">
            <input type="email" name="username" autocomplete="username" value="${esc(p.account.email)}" hidden>
            <label><span>Current password</span><input type="password" name="current" autocomplete="current-password" required></label>
            <label><span>New password</span><input type="password" name="next" autocomplete="new-password" minlength="8" required></label>
            <div class="row"><button type="submit" class="btn small">Change password</button></div>
            <p class="hint">Changing your password logs you out on your other devices.</p>
          </form>
          <div class="row wrap"><button type="button" class="btn small" id="acct-logout-all">Log out on all devices</button></div>
          <form id="del-form" class="form mt" autocomplete="off">
            <div class="field-label">Delete account</div>
            <p class="hint">Deletes your account and everything saved in it from the server. ${esc(p.name)}'s data stays on this device until you delete the profile.</p>
            <input type="email" name="username" autocomplete="username" value="${esc(p.account.email)}" hidden>
            <label><span>Password</span><input type="password" name="password" autocomplete="current-password" required></label>
            <div class="row"><button type="submit" class="btn small danger">Delete my account</button></div>
          </form>
        </details>`;
      return;
    }

    if (acctUi.pending) {
      el.innerHTML = `<h2>One more step</h2>
        <form id="pending-consent-form" class="form" novalidate>
          <p class="hint">You're logged in as <b>${esc(acctUi.pending.r.user.email)}</b>. We've updated our Privacy Policy and Terms since you created your account. Please read and agree to them to sync your data.</p>
          ${consentBox('consent')}
          ${msg}
          <div class="row wrap"><button type="submit" class="btn primary" ${acctUi.busy ? 'disabled' : ''}>Agree and continue</button><button type="button" class="btn" id="pending-cancel">Cancel and log out</button></div>
        </form>`;
      return;
    }

    if (acctUi.resetToken) {
      el.innerHTML = `<h2>Choose a new password</h2>
        <form id="reset-form" class="form" autocomplete="off">
          <label><span>New password</span><input type="password" name="password" autocomplete="new-password" minlength="8" required></label>
          <p class="hint">At least 8 characters. You'll be logged in afterwards, and logged out everywhere else.</p>
          ${msg}
          <div class="row"><button type="submit" class="btn primary" ${acctUi.busy ? 'disabled' : ''}>Save new password</button><button type="button" class="btn" id="reset-cancel">Cancel</button></div>
        </form>`;
      return;
    }

    const expired = p.account && !p.account.token;
    const mode = expired ? 'login' : acctUi.mode;
    const forgot = mode === 'forgot';
    el.innerHTML = `<h2>Account</h2>
      <p class="hint">${expired
        ? `You were logged out of <b>${esc(p.account.email)}</b>. Log in again to keep ${esc(p.name)}'s data in sync.`
        : `Create a free account to keep <b>${esc(p.name)}</b>'s data safe if you lose your phone, and to use it on any phone or computer. Each person should have their own account. Each profile on this device can log in separately.`}</p>
      ${forgot ? '' : `<div class="seg acct-seg" role="tablist">
        <button type="button" data-acct-mode="signup" class="${mode === 'signup' ? 'on' : ''}" role="tab" aria-selected="${mode === 'signup'}">Create account</button>
        <button type="button" data-acct-mode="login" class="${mode === 'login' ? 'on' : ''}" role="tab" aria-selected="${mode === 'login'}">Log in</button></div>`}
      <form id="acct-form" class="form mt" data-mode="${mode}" novalidate>
        <label><span>Email</span><input type="email" name="email" autocomplete="${mode === 'signup' ? 'email' : 'username'}" required value="${esc(expired ? p.account.email : acctUi.email || '')}"></label>
        ${forgot ? '' : `<label><span>Password</span><input type="password" name="password" autocomplete="${mode === 'signup' ? 'new-password' : 'current-password'}" minlength="8" required></label>`}
        ${mode === 'signup' ? `<p class="hint">At least 8 characters. Your current data on this device is saved to the new account.</p>${consentBox('consent')}` : ''}
        ${forgot ? '<p class="hint">We\'ll email you a link to choose a new password.</p>' : ''}
        ${msg}
        <div class="row wrap">
          <button type="submit" class="btn primary" ${acctUi.busy ? 'disabled' : ''}>${acctUi.busy ? 'Please wait…' : forgot ? 'Send reset link' : mode === 'signup' ? 'Create account' : 'Log in'}</button>
          ${mode === 'login' && serverCfg.passwordReset ? '<button type="button" class="linkish" data-acct-mode="forgot">Forgot password?</button>' : ''}
          ${forgot ? '<button type="button" class="btn" data-acct-mode="login">Back</button>' : ''}
        </div>
        ${mode === 'login' && !serverCfg.passwordReset ? '<p class="hint">Password reset by email isn\'t available yet. If you\'ve forgotten your password, ask whoever runs this QuokkaFit to set it up.</p>' : ''}
      </form>
      ${p.sync ? '<p class="hint mt">This profile also syncs with a sync code (the older way). Creating an account or logging in replaces it.</p>' : ''}`;
  }

  // After signing up / logging in: decide which profile on this device the account belongs to.
  async function attachAccount(mode, r) {
    const acct = { email: r.user.email, token: r.token, rev: 0, at: 0 };
    let p = activeProfile();
    const sameAcct = profiles.list.find(x => x.account && x.account.email === acct.email);
    if (mode === 'signup') {
      Object.assign(p, { account: acct }); delete p.sync;
    } else if (sameAcct) {
      // this account already has a profile here: just log it back in
      sameAcct.account.token = acct.token;
      if (sameAcct.id !== profiles.active) { saveIndex(); switchProfile(sameAcct.id); }
      p = sameAcct;
    } else if (!p.account && (profileIsEmpty() || confirm(`${p.name} already has data on this device. Add it to this account?\n\nOK: merge it into the account.\nCancel: keep it separate (the account opens as a new profile).`))) {
      Object.assign(p, { account: acct }); delete p.sync;
    } else {
      const d = await api('GET', 'account/data', null, acct.token);
      const prof = cleanProfile(d.doc ? d.doc.profile : { name: acct.email.split('@')[0] });
      createProfile(prof.name, prof.avatar, d.doc ? normalize(d.doc.data || {}) : defaultState());
      p = activeProfile();
      p.account = acct;
    }
    saveIndex();
    renderProfiles();
    const ok = await syncNow();
    renderSync();
    return { p, ok };
  }

  async function submitAccountForm(form) {
    const mode = form.dataset.mode, email = form.email.value.trim();
    acctUi.email = email;
    acctUi.error = acctUi.info = '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { acctUi.error = 'Enter a valid email address.'; renderSync(); return; }
    if (mode !== 'forgot' && form.password.value.length < 8) { acctUi.error = mode === 'signup' ? 'Use at least 8 characters for your password.' : 'Wrong email or password.'; renderSync(); return; }
    if (mode === 'signup' && !form.consent.checked) { acctUi.error = 'Please tick the box to agree to the Privacy Policy and Terms.'; renderSync(); return; }
    acctUi.busy = true; renderSync();
    try {
      if (mode === 'forgot') {
        await api('POST', 'auth/forgot', { email });
        acctUi.mode = 'login';
        acctUi.info = 'If there\'s an account for that email, a reset link is on its way. Check your inbox (and spam folder).';
      } else {
        const r = await api('POST', `auth/${mode}`, mode === 'signup' ? { email, password: form.password.value, consent: true } : { email, password: form.password.value });
        acctUi.busy = false;
        if (r.needsConsent) { acctUi.pending = { mode, r }; return; }
        const { p, ok } = await attachAccount(mode, r);
        toast(mode === 'signup' ? `Account created. ${p.name}'s data is saved` : ok ? `Logged in. ${p.name}'s data is up to date` : 'Logged in');
      }
    } catch (e) {
      acctUi.error = e.message;
    } finally {
      acctUi.busy = false;
      renderSync();
    }
  }

  function logoutHere(p) {
    delete p.account;
    saveIndex();
    syncMsg = { text: '', err: false };
    acctUi.mode = 'login';
    renderSync();
  }

  $('#sync-card').addEventListener('submit', async e => {
    const f = e.target, p = activeProfile();
    if (!serverCfg.accounts) return;
    e.preventDefault();
    acctUi.error = acctUi.info = '';
    if (f.id === 'acct-form') { submitAccountForm(f); return; }
    if ((f.id === 'consent-form' || f.id === 'pending-consent-form') && !f.consent.checked) {
      acctUi.error = 'Please tick the box to agree.'; renderSync(); return;
    }
    try {
      if (f.id === 'consent-form') {
        await api('POST', 'account/consent', { consent: true }, p.account.token);
        delete p.account.needsConsent; saveIndex();
        syncMsg = { text: '', err: false };
        await syncNow();
        toast('Thanks! Syncing again');
        return;
      }
      if (f.id === 'pending-consent-form') {
        const { mode, r } = acctUi.pending;
        acctUi.busy = true; renderSync();
        await api('POST', 'account/consent', { consent: true }, r.token);
        acctUi.pending = null; acctUi.busy = false;
        const { p: q, ok } = await attachAccount(mode, r);
        toast(ok ? `Logged in. ${q.name}'s data is up to date` : 'Logged in');
        return;
      }
      if (f.id === 'pw-form') {
        await api('POST', 'account/password', { current: f.current.value, next: f.next.value }, p.account.token);
        acctUi.info = 'Password changed. Your other devices will ask you to log in again.';
        acctUi.open = true;
      } else if (f.id === 'del-form') {
        if (!confirm(`Permanently delete the account ${p.account.email} and all data saved in it? This can't be undone.`)) return;
        await api('DELETE', 'account', { password: f.password.value }, p.account.token);
        logoutHere(p);
        acctUi.mode = 'signup';
        toast('Account deleted');
      } else if (f.id === 'reset-form') {
        acctUi.busy = true; renderSync();
        const r = await api('POST', 'auth/reset', { token: acctUi.resetToken, password: f.password.value });
        acctUi.resetToken = null; acctUi.busy = false;
        const info = await api('GET', 'account', null, r.token);
        if (info.needsConsent) { acctUi.pending = { mode: 'login', r }; toast('Password changed'); return; }
        await attachAccount('login', r);
        toast('Password changed. You\'re logged in');
      }
    } catch (err) {
      acctUi.error = err.message;
      if (f.id === 'pw-form' || f.id === 'del-form') acctUi.open = true;
    } finally {
      acctUi.busy = false;
      renderSync();
    }
  });

  $('#sync-card').addEventListener('click', async e => {
    if (!serverCfg.accounts) return;
    const b = e.target.closest('button');
    if (!b) return;
    const p = activeProfile();
    if (b.dataset.acctMode) {
      acctUi.mode = b.dataset.acctMode;
      acctUi.error = acctUi.info = '';
      const f = $('#acct-form');
      if (f) acctUi.email = f.email.value.trim();
      renderSync();
      const first = $('#acct-form input[name=email]');
      if (first) first.focus();
    } else if (b.id === 'acct-logout') {
      if (!confirm(`Log out of ${p.account.email}? ${p.name}'s data stays on this device but stops syncing. To remove it from this device, delete the profile under Profiles.`)) return;
      api('POST', 'auth/logout', {}, p.account.token).catch(() => {});
      logoutHere(p);
      toast('Logged out');
    } else if (b.id === 'acct-logout-all') {
      if (!confirm('Log out on every device, including this one?')) return;
      try { await api('POST', 'auth/logout-all', {}, p.account.token); } catch (err) { if (err.status !== 401) { toast(err.message); return; } }
      logoutHere(p);
      toast('Logged out everywhere');
    } else if (b.id === 'pending-cancel') {
      api('POST', 'auth/logout', {}, acctUi.pending.r.token).catch(() => {});
      acctUi.pending = null; acctUi.error = ''; acctUi.mode = 'login'; renderSync();
    } else if (b.id === 'reset-cancel') {
      acctUi.resetToken = null; acctUi.error = ''; renderSync();
    }
  }, true);

  // A reset link from the email looks like …/#reset=<token>
  function handleResetLink() {
    const m = location.hash.match(/^#reset=([A-Za-z0-9_-]{20,100})$/);
    if (!m) return;
    history.replaceState(null, '', location.pathname + location.search + '#settings');
    acctUi.resetToken = m[1];
    go('settings');
    setTimeout(() => { const el = $('#sync-card'); if (el) el.scrollIntoView({ behavior: 'smooth' }); }, 100);
  }

  // ---------- Backup / export ----------
  function download(name, text, type) {
    const blob = new Blob([text], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  }

  const fileSlug = () => (activeProfile().name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'profile');

  $('#export-json').addEventListener('click', () => {
    const p = activeProfile();
    const backup = { app: 'QuokkaFit', version: 2, exported: new Date().toISOString(), profile: { name: p.name, avatar: p.avatar }, ...state };
    download(`quokkafit-${fileSlug()}-backup-${todayStr()}.json`, JSON.stringify(backup, null, 2), 'application/json');
  });

  $('#export-csv').addEventListener('click', () => {
    const dates = [...new Set([...state.weights.map(w => w.date), ...state.measurements.map(m => m.date)])].sort();
    const used = SITES.filter(s => state.measurements.some(m => m.values[s.key] != null));
    const header = ['date', `weight_${wU()}`, ...used.map(s => `${s.key}_${siteUnit(s.key)}`), 'notes'];
    const q = v => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const rows = dates.map(d => {
      const w = state.weights.find(x => x.date === d);
      const m = state.measurements.find(x => x.date === d);
      const notes = [w && w.note, m && m.note].filter(Boolean).join(' / ');
      return [d, w ? round1(toW(w.kg)) : '', ...used.map(s => (m && m.values[s.key] != null ? round1(siteToDisplay(s.key, m.values[s.key])) : '')), q(notes)].join(',');
    });
    download(`quokkafit-${fileSlug()}-body-${todayStr()}.csv`, [header.join(','), ...rows].join('\n'), 'text/csv');
  });

  // Restore a backup into the current profile, or import it as a new profile.
  async function readBackup(input) {
    const file = input.files[0];
    input.value = '';
    if (!file) return null;
    try {
      const raw = JSON.parse(await file.text());
      return { raw, data: normalize(raw) };
    } catch (err) {
      alert('That file could not be read as a QuokkaFit backup.');
      return null;
    }
  }
  const countText = d => `${d.weights.length} weigh-ins, ${d.measurements.length} measurement entries and ${d.workouts.length} workouts`;

  $('#import-json').addEventListener('change', async e => {
    const b = await readBackup(e.target);
    if (!b) return;
    if (!confirm(`Restore ${countText(b.data)} into the profile "${activeProfile().name}"? This replaces this profile's current data.`)) return;
    state = b.data;
    save();
    afterDataChange();
    toast('Backup restored');
  });

  $('#import-new').addEventListener('change', async e => {
    const b = await readBackup(e.target);
    if (!b) return;
    const fromFile = b.raw.profile || {};
    const name = cleanName(fromFile.name) || 'Imported';
    if (!confirm(`Add a new profile "${name}" with ${countText(b.data)}?`)) return;
    createProfile(name, AVATARS.includes(fromFile.avatar) ? fromFile.avatar : AVATARS[0], b.data);
  });

  $('#clear-all').addEventListener('click', () => {
    const name = activeProfile().name;
    if (!confirm(`Delete ALL weigh-ins, measurements, workouts and settings for "${name}"? Other profiles are not affected. Download a backup first if you might want them later.`)) return;
    if (!confirm('Are you sure? This cannot be undone.')) return;
    state = defaultState();
    save();
    afterDataChange();
    toast(`${name}'s data deleted`);
  });

  // ---------- Profile switching ----------
  // Re-render everything after the current profile's data was replaced.
  function afterDataChange() {
    snap = snapshot();
    syncMsg = { text: '', err: false };
    acctUi.error = acctUi.info = '';
    scheduleSync(500);
    ui.editWeight = ui.editMeasure = null;
    ui.exercise = null;
    ui.site = 'waist';
    renderMeasureFields();
    resetWeightForm();
    resetMeasureForm();
    resetWorkoutForm();
    renderAll();
    renderSettings();
    renderProfiles();
  }

  function switchProfile(id) {
    if (!profiles.list.some(p => p.id === id)) return;
    profiles.active = id;
    saveIndex();
    state = load(id);
    afterDataChange();
    closeProfileMenu();
    toast(`Switched to ${activeProfile().name}`);
  }

  function createProfile(name, avatar, data) {
    const id = uid();
    profiles.list.push({ id, name, avatar });
    try {
      localStorage.setItem(dataKey(id), JSON.stringify(data || defaultState()));
    } catch (e) {
      profiles.list.pop();
      toast('Could not create profile — storage may be full');
      return;
    }
    switchProfile(id);
  }

  function deleteProfile(id) {
    const p = profiles.list.find(x => x.id === id);
    if (!p || profiles.list.length < 2) return;
    if (!confirm(`Delete the profile "${p.name}" and all of its data? This cannot be undone.`)) return;
    profiles.list = profiles.list.filter(x => x.id !== id);
    try { localStorage.removeItem(dataKey(id)); } catch (e) { /* ignore */ }
    if (profiles.active === id) switchProfile(profiles.list[0].id);
    else { saveIndex(); renderProfiles(); }
    toast(`Deleted ${p.name}`);
  }

  function avatarPicker(selected) {
    return AVATARS.map(a => `<label class="av"><input type="radio" name="avatar" value="${a}" ${a === selected ? 'checked' : ''}><span>${a}</span></label>`).join('');
  }

  function renderProfiles() {
    const p = activeProfile();
    $('#pb-avatar').textContent = p.avatar;
    $('#pb-name').textContent = p.name;
    $('#profile-menu').innerHTML = profiles.list.map(x => `
      <button class="pm-item ${x.id === p.id ? 'on' : ''}" data-switch-profile="${x.id}" role="menuitem">
        <span class="avatar">${x.avatar}</span><span class="pm-name">${esc(x.name)}</span>${x.id === p.id ? '<span class="check">✓</span>' : ''}
      </button>`).join('') + `
      <div class="pm-sep"></div>
      <button class="pm-item" data-new-profile role="menuitem"><span class="avatar">＋</span>Add profile</button>
      <button class="pm-item" data-goto="settings" role="menuitem"><span class="avatar">✎</span>Edit profile</button>`;
    $('#profile-list').innerHTML = profiles.list.map(x => `
      <li>
        <span class="avatar">${x.avatar}</span>
        <span class="pm-name">${esc(x.name)}${x.id === p.id ? ' <small class="flat">(current)</small>' : ''}</span>
        <span class="actions">
          ${x.id === p.id ? '' : `<button class="btn small" data-switch-profile="${x.id}">Switch</button>`}
          <button class="btn small danger" data-del-profile="${x.id}" ${profiles.list.length < 2 ? 'disabled title="You need at least one profile"' : ''} aria-label="Delete profile ${esc(x.name)}">✕</button>
        </span>
      </li>`).join('');
    $('#data-owner').textContent = p.name;
    if (!$('#settings-avatars').children.length) $('#settings-avatars').innerHTML = avatarPicker(p.avatar);
  }

  // Header menu
  const pbtn = $('#profile-btn'), pmenu = $('#profile-menu');
  function closeProfileMenu() { pmenu.classList.add('hidden'); pbtn.setAttribute('aria-expanded', 'false'); }
  pbtn.addEventListener('click', e => {
    e.stopPropagation();
    const open = pmenu.classList.toggle('hidden') === false;
    pbtn.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', e => {
    if (!e.target.closest('#profile-menu') && !e.target.closest('#profile-btn')) closeProfileMenu();
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.switchProfile) switchProfile(b.dataset.switchProfile);
    else if (b.dataset.delProfile) deleteProfile(b.dataset.delProfile);
    else if ('newProfile' in b.dataset) { closeProfileMenu(); openNewProfile(); }
    else if (b.dataset.goto) closeProfileMenu();
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeProfileMenu(); });

  // New-profile dialog
  const dlg = $('#profile-dialog'), dlgForm = $('#profile-dialog-form');
  function openNewProfile() {
    dlgForm.reset();
    $('#new-avatars').innerHTML = avatarPicker(AVATARS[profiles.list.length % AVATARS.length]);
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
    dlgForm.pname.focus();
  }
  function closeDialog() { if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); }
  dlgForm.addEventListener('submit', e => {
    e.preventDefault();
    const name = cleanName(dlgForm.pname.value);
    if (!name) { dlgForm.pname.focus(); return; }
    const av = $('input[name=avatar]:checked', dlgForm);
    closeDialog();
    createProfile(name, av ? av.value : AVATARS[0]);
  });
  $('[data-close-dialog]', dlg).addEventListener('click', closeDialog);
  $('#add-profile').addEventListener('click', openNewProfile);

  // Charts are drawn at real pixel size, so redraw when the width changes.
  let lastWidth = window.innerWidth;
  window.addEventListener('resize', () => {
    if (window.innerWidth === lastWidth) return;
    lastWidth = window.innerWidth;
    clearTimeout(renderAll._t);
    renderAll._t = setTimeout(renderAll, 150);
  });

  // ---------- Privacy choices & anonymous visit count ----------
  // No cookies are used. The only optional thing is an anonymous daily "the app was opened"
  // count, which is sent only if the person chose Accept (or turned it on in Settings).
  const CONSENT_KEY = 'fittrack.consent', VISIT_KEY = 'fittrack.visit';
  const gpc = navigator.globalPrivacyControl === true;
  function getConsent() {
    try { const c = JSON.parse(localStorage.getItem(CONSENT_KEY)); return c && typeof c.analytics === 'boolean' ? c : null; } catch (e) { return null; }
  }
  function setConsent(analytics) {
    try {
      localStorage.setItem(CONSENT_KEY, JSON.stringify({ analytics, at: new Date().toISOString() }));
      if (!analytics) localStorage.setItem(VISIT_KEY, '');
    } catch (e) { /* ignore */ }
    renderPrivacy();
    countVisit();
  }
  function renderPrivacy() {
    const c = getConsent();
    // With Global Privacy Control on and no choice made, we treat it as "no" and don't ask.
    $('#consent-banner').classList.toggle('hidden', !!c || gpc);
    $('#analytics-toggle').checked = !!(c && c.analytics);
    $('#gpc-note').classList.toggle('hidden', !gpc);
  }
  function countVisit() {
    const c = getConsent();
    if (!c || !c.analytics || !location.protocol.startsWith('http') || navigator.onLine === false) return;
    const day = todayStr();
    if (localStorage.getItem(VISIT_KEY) === day) return; // once a day per browser
    fetch('api/visit', { method: 'POST', keepalive: true, cache: 'no-store', credentials: 'omit' })
      .then(r => { if (r.ok) try { localStorage.setItem(VISIT_KEY, day); } catch (e) { /* ignore */ } })
      .catch(() => {});
  }
  $('#consent-banner').addEventListener('click', e => {
    const b = e.target.closest('[data-consent]');
    if (!b) return;
    setConsent(b.dataset.consent === 'yes');
    toast(b.dataset.consent === 'yes' ? 'Thanks! You can change this in Settings' : 'No problem. You can change this in Settings');
  });
  $('#analytics-toggle').addEventListener('change', e => setConsent(e.target.checked));
  renderPrivacy();
  countVisit();

  // ---------- Boot ----------
  resumeRest();
  renderMeasureFields();
  resetWeightForm();
  resetMeasureForm();
  resetWorkoutForm();
  renderAll();
  renderProfiles();
  renderSettings();
  const start = location.hash.slice(1);
  if (['dashboard', 'weight', 'measure', 'workout', 'settings'].includes(start)) go(start);
  handleSyncLink();
  handleResetLink();
  loadServerConfig();
  scheduleSync(500);

  // Ask the browser to keep our storage, and enable offline use where supported.
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    // When an updated version takes over, reload once so page, styles and code all match.
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !reloaded) { reloaded = true; location.reload(); }
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
  }
})();
