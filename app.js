/* Material Farming – data and formulas from wasmegg-carpet/egg (artifact-explorer), MIT licence; see README.md and LICENSE-wasmegg. */
'use strict';

const CLIENT_VERSION = 72;
const APP_VERSION = '1.35.7';
const APP_BUILD = '111343';
const PLATFORM_STRING = 'IOS';
const PLATFORM_IOS = 1;
const DAY = 86400;
const ICON = (file, size = 64) => `https://eggincassets.pages.dev/${size}/egginc/${file}`;
const STATUS_EXPLORING = 10;
const LAUNCH_POINTS = { 0: 1.0, 1: 1.4, 2: 1.8 }; // per duration type, as in artifact-explorer
const STATIC_HOST = location.hostname.endsWith('github.io') || new URLSearchParams(location.search).has('static');
const STORE_KEY = 'material-farming-v1';

const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let DATA = null;  // data/materials.json
let ROOT = null;  // protobuf root
let ITEM = null;  // item id -> { family, tier }
let SETTINGS = null;
let PLAYER = null; // { name, launched:Set<ship>, inventory: Map<itemId, count> }

// ---------- settings ----------
function defaultSettings() {
  return {
    ftl: 0, zerog: 0,
    levels: Object.fromEntries(DATA.ships.map(s => [s.value, 0])),
    family: 'gold-meteorite', tier: 3, need: '', slots: 3, delay: 0, sleep: false, sleepFrom: 23, sleepTo: 7,
    fShip: '', fDur: '', fTarget: 'all', fSample: '30', sort: 'day', bestOnly: true, onlyLaunched: true, useInv: true,
  };
}
function loadSettings() {
  const def = defaultSettings();
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (saved && typeof saved === 'object') return { ...def, ...saved, levels: { ...def.levels, ...(saved.levels || {}) } };
  } catch {}
  return def;
}
function saveSettings() { try { localStorage.setItem(STORE_KEY, JSON.stringify(SETTINGS)); } catch {} }

// ---------- mission maths (as lib/missions.ts in wasmegg-carpet) ----------
const clampInt = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(v) || 0)));
const maxLevel = ship => ship.levelReqs.length;
const capacity = (d, stars, zerog) => Math.floor((d.capacity + d.levelCapacityBump * stars) * (1 + 0.05 * zerog));
const durationSeconds = (ship, d, ftl) => (ship.ftl ? d.seconds * (1 - 0.01 * ftl) : d.seconds);

function levelFromLaunchPoints(ship, points) {
  let sum = 0, level = 0;
  for (const req of ship.levelReqs) { sum += req; if (points >= sum) level++; else break; }
  return level;
}

// How many of `tier` one item of `fromTier` is worth, using the family's own crafting chain.
function tierUnits(family) {
  const units = {}; // in T1 units
  let acc = 1;
  for (const t of family.tiers) {
    if (t.tier > 1) {
      const own = t.recipe.find(r => r.id.startsWith(family.id + '-'));
      acc *= own ? own.count : 1;
    }
    units[t.tier] = acc;
  }
  return units;
}

// ---------- launch rhythm ----------
// Expected launches per day for one slot, given the mission time, the average delay before a
// returned mission is relaunched, and an optional daily offline period (no launches while asleep).
// Simulated launch by launch over 4 weeks after a week's warm-up, starting at wake-up time.
const SIM_WARMUP = 7, SIM_DAYS = 28;
const launchCache = new Map();
function launchesPerDay(secs) {
  const delay = (Number(SETTINGS.delay) || 0) * 60;
  const sleep = SETTINGS.sleep && SETTINGS.sleepFrom !== SETTINGS.sleepTo;
  if (!sleep) return DAY / (secs + delay);
  const from = SETTINGS.sleepFrom * 3600, to = SETTINGS.sleepTo * 3600;
  const key = `${secs}|${delay}|${from}|${to}`;
  if (launchCache.has(key)) return launchCache.get(key);
  const asleep = t => { const h = ((t % DAY) + DAY) % DAY; return from < to ? h >= from && h < to : h >= from || h < to; };
  const wakeAfter = t => { const day = Math.floor(t / DAY) * DAY; let w = day + to; while (w <= t) w += DAY; return w; };
  // the day starts at wake-up time
  let t = to + delay, n = 0;
  const start = to + SIM_WARMUP * DAY, end = start + SIM_DAYS * DAY;
  while (t < end) {
    if (asleep(t)) t = wakeAfter(t) + delay; // came back (or the delay ran) into the night: wait for the morning
    if (asleep(t)) t = wakeAfter(t);
    if (t >= start && t < end) n++;
    t += secs + delay;
  }
  const result = n / SIM_DAYS;
  launchCache.set(key, result);
  return result;
}

// ---------- analysis ----------
function analyze() {
  const fam = DATA.families.find(f => f.id === SETTINGS.family);
  const units = tierUnits(fam);
  const target = SETTINGS.tier;
  const factor = {}; // item index -> value in target-tier units
  fam.tiers.forEach(t => { factor[DATA.items.indexOf(t.id)] = units[t.tier] / units[target]; });
  const tierOfIdx = Object.fromEntries(fam.tiers.map(t => [DATA.items.indexOf(t.id), t.tier]));

  const rows = [];
  for (const m of DATA.missions) {
    const ship = DATA.ships[m.ship];
    const dur = ship.durations.find(d => d.type === m.duration);
    if (!dur) continue;
    if (SETTINGS.fShip !== '' && String(ship.value) !== SETTINGS.fShip) continue;
    if (SETTINGS.fDur !== '' && String(dur.type) !== SETTINGS.fDur) continue;
    if (PLAYER && SETTINGS.onlyLaunched && !PLAYER.launched.has(ship.value)) continue;
    const stars = SETTINGS.levels[ship.value] ?? 0;
    const lvl = m.levels.find(l => l.level === stars);
    if (!lvl) continue;
    const cap = capacity(dur, stars, SETTINGS.zerog);
    const secs = durationSeconds(ship, dur, SETTINGS.ftl);
    const perDayLaunches = launchesPerDay(secs);
    for (const [tgt, [total, drops]] of Object.entries(lvl.targets)) {
      // only FTL rockets can carry a sensor target (stray targeted records for others are ignored, as in artifact-explorer)
      if ((SETTINGS.fTarget === 'untargeted' || !ship.ftl) && Number(tgt) !== DATA.untargeted) continue;
      let value = 0, sample = 0;
      const byTier = {};
      for (const [idx, n] of Object.entries(drops)) {
        if (!(idx in factor)) continue;
        value += (n / total) * factor[idx];
        sample += n;
        const t = tierOfIdx[idx];
        byTier[t] = (byTier[t] || 0) + (n / total) * cap; // expected count per launch, in that tier
      }
      if (sample === 0) continue;
      const perMission = value * cap;
      rows.push({
        ship, dur, stars, target: Number(tgt), cap, secs, total, sample, byTier,
        perMission, perDay: perMission * perDayLaunches, launches: perDayLaunches, ideal: DAY / secs,
        rel: 1.96 / Math.sqrt(sample), // rough 95% range of a Poisson count
      });
    }
  }
  const minSample = Number(SETTINGS.fSample) || 0;
  let shown = rows.filter(r => r.sample >= minSample);
  const key = SETTINGS.sort === 'mission' ? 'perMission' : 'perDay';
  shown.sort((a, b) => b[key] - a[key]);
  if (SETTINGS.bestOnly) {
    const seen = new Set();
    shown = shown.filter(r => { const k = r.ship.value + ':' + r.dur.type; if (seen.has(k)) return false; seen.add(k); return true; });
  }
  return { fam, units, rows: shown, hidden: rows.length - rows.filter(r => r.sample >= minSample).length, key };
}

// ---------- rendering ----------
const fmt = (n, d = 2) => {
  if (!isFinite(n)) return '–';
  if (Number.isInteger(n)) return n.toLocaleString('en-US');
  if (n >= 100) return Math.round(n).toLocaleString('en-US');
  if (n >= 10) return n.toFixed(1);
  if (n >= 0.01) return n.toFixed(d);
  return n === 0 ? '0' : n.toPrecision(2);
};
function fmtDuration(s) {
  const d = Math.floor(s / DAY), h = Math.floor((s % DAY) / 3600), m = Math.round((s % 3600) / 60);
  return [d && `${d}d`, h && `${h}h`, m && `${m}m`].filter(Boolean).join(' ') || '0m';
}
function fmtDays(days) {
  if (!isFinite(days)) return '–';
  if (days < 1) return `${Math.max(1, Math.round(days * 24))} h`;
  if (days < 60) return `${days.toFixed(1)} days`;
  return `${Math.round(days)} days`;
}
const starStr = (n, max) => '★'.repeat(n) + '<span class="muted">' + '☆'.repeat(Math.max(0, max - n)) + '</span>';

function tierName(fam, tier) { return fam.tiers.find(t => t.tier === tier)?.name ?? `T${tier}`; }

function renderMaterials() {
  const groups = [['Ingredient', 'Ingredients'], ['Stone', 'Stones']];
  $('#mats').innerHTML = groups.map(([type, label]) => `<div class="small-text muted">${label}</div><div class="mats">` +
    DATA.families.filter(f => f.type === type).map(f => {
      const top = f.tiers[Math.min(2, f.tiers.length - 1)];
      return `<button type="button" class="mat${f.id === SETTINGS.family ? ' sel' : ''}" data-family="${esc(f.id)}"><img src="${ICON(top.icon)}" alt="" loading="lazy">${esc(f.name)}</button>`;
    }).join('') + '</div>').join('');
  const fam = DATA.families.find(f => f.id === SETTINGS.family);
  if (!fam.tiers.some(t => t.tier === SETTINGS.tier)) SETTINGS.tier = Math.min(3, fam.tiers.length);
  $('#tiers').innerHTML = fam.tiers.map(t =>
    `<button type="button" data-tier="${t.tier}" class="${t.tier === SETTINGS.tier ? 'sel' : ''}" title="${esc(t.name)}"><img src="${ICON(t.icon)}" alt="">T${t.tier}</button>`).join('');

  const units = tierUnits(fam);
  const chain = fam.tiers.slice(1).map(t => {
    const own = t.recipe.find(r => r.id.startsWith(fam.id + '-'));
    const other = t.recipe.filter(r => r !== own).map(r => `${r.count}× ${esc(nameOf(r.id))}`);
    return `1 ${esc(t.name)} = ${own ? own.count : '?'}× ${esc(tierName(fam, t.tier - 1))}${other.length ? ` <b>+ ${other.join(' + ')}</b>` : ''}`;
  });
  const t1 = tierName(fam, 1);
  $('#recipe').innerHTML = chain.join('<br>') +
    `<br>So 1 ${esc(tierName(fam, SETTINGS.tier))} = ${fmt(units[SETTINGS.tier])} ${esc(t1)}.`;
}

function nameOf(itemId) {
  const it = ITEM.get(itemId);
  if (it) return it.tier.name;
  return itemId.replace(/-(\d)$/, ' T$1').replace(/-/g, ' ');
}

function renderShips() {
  $('#ships').innerHTML = DATA.ships.map(s => {
    const max = maxLevel(s);
    const lv = SETTINGS.levels[s.value] ?? 0;
    const off = PLAYER && SETTINGS.onlyLaunched && !PLAYER.launched.has(s.value);
    const opts = Array.from({ length: max + 1 }, (_, i) => `<option value="${i}"${i === lv ? ' selected' : ''}>${i}★</option>`).join('');
    return `<div class="ship${off ? ' off' : ''}" title="${esc(s.name)}${off ? ' – not launched yet' : ''}"><img src="${ICON(s.icon)}" alt="" loading="lazy"><span class="nm">${esc(s.name)}</span><select data-ship="${s.value}" aria-label="${esc(s.name)} stars">${opts}</select></div>`;
  }).join('');
  $('#f-ship').innerHTML = '<option value="">all</option>' + DATA.ships.map(s => `<option value="${s.value}">${esc(s.name)}</option>`).join('');
  $('#f-ship').value = SETTINGS.fShip;
}

function inventoryIn(fam, units, tier) {
  if (!PLAYER) return null;
  let total = 0;
  const parts = [];
  for (const t of fam.tiers) {
    const n = PLAYER.inventory.get(t.id) || 0;
    if (n) parts.push(`${fmt(n, 0)}× T${t.tier}`);
    total += n * units[t.tier] / units[tier];
  }
  return { total, parts };
}

function render() {
  if (!DATA) return;
  renderMaterials();
  const { fam, units, rows, hidden, key } = analyze();
  const tier = SETTINGS.tier;
  const tName = tierName(fam, tier);
  const slots = clampInt(SETTINGS.slots, 1, 3);

  // inventory and remaining need
  const inv = inventoryIn(fam, units, tier);
  $('#use-inv-wrap').hidden = !inv;
  $('#have').innerHTML = inv
    ? `You have <b>${fmt(inv.total)}</b> ${esc(tName)} worth${inv.parts.length ? ` (${inv.parts.join(', ')})` : ''}.`
    : '';
  const need = Number(SETTINGS.need) || 0;
  const missing = Math.max(0, need - (inv && SETTINGS.useInv ? inv.total : 0));

  // summary
  const best = rows[0];
  const sum = [];
  if (best) {
    sum.push(`<div class="stat"><span>Best: ${esc(best.ship.name)}</span><b>${esc(best.dur.name)}, ${esc(DATA.targets[best.target] || '?')}</b></div>`);
    sum.push(`<div class="stat"><span>${esc(tName)} per day, ${slots} slot${slots > 1 ? 's' : ''}</span><b>${fmt(best.perDay * slots)}</b></div>`);
    sum.push(`<div class="stat"><span>${esc(tName)} per launch</span><b>${fmt(best.perMission)}</b></div>`);
    if (need) {
      const launches = missing / best.perMission;
      sum.push(`<div class="stat"><span>Still missing</span><b>${fmt(missing)}</b></div>`);
      sum.push(`<div class="stat"><span>Expected time (${slots} slot${slots > 1 ? 's' : ''})</span><b>${missing ? fmtDays(missing / (best.perDay * slots)) : 'done ✓'}</b></div>`);
      if (missing) sum.push(`<div class="stat"><span>Launches</span><b>${fmt(Math.ceil(launches), 0)}</b></div>`);
    }
  }
  $('#summary').innerHTML = sum.join('');

  if (!rows.length) {
    $('#results').innerHTML = `<div class="empty">No rocket in the data drops ${esc(fam.name)} with these settings${hidden ? ` (${hidden} hidden by the minimum sample)` : ''}.</div>`;
    return;
  }
  const maxVal = rows[0][key];
  const tierCols = fam.tiers.map(t => t.tier);
  const head = `<tr><th>#</th><th>Rocket</th><th>Duration</th><th>Target</th><th class="num" title="Drops per launch">Cap.</th><th class="num">Time</th>
    <th class="num sortable${key === 'perMission' ? ' sorted' : ''}" data-sort="mission" title="${esc(tName)} per launch">T${tier} / launch</th>
    <th class="num sortable${key === 'perDay' ? ' sorted' : ''}" data-sort="day" title="${esc(tName)} per day for one slot">T${tier} / day</th>
    ${need ? `<th class="num" title="Expected time for what is missing, ${slots} slot(s)">Time for ${fmt(missing)}</th>` : ''}<th class="num">Sample</th></tr>`;
  const body = rows.slice(0, 200).map((r, i) => {
    const tgtIcon = r.target === DATA.untargeted ? '' : targetIcon(r.target);
    // bar split by how much of the value each tier contributes
    const contrib = tierCols.map(t => (r.byTier[t] || 0) * units[t] / units[tier]);
    const totalC = contrib.reduce((a, b) => a + b, 0) || 1;
    const width = 60 * r[key] / maxVal;
    const bar = `<span class="bar" style="width:60px"><span style="display:flex;width:${width.toFixed(1)}px">` +
      contrib.map((c, j) => `<i class="${tierClass(tierCols[j], tierCols)}" style="width:${(100 * c / totalC).toFixed(1)}%"></i>`).join('') + '</span></span>';
    const breakdown = tierCols.filter(t => r.byTier[t]).map(t => `${fmt(r.byTier[t])}× T${t}`).join(' · ');
    const timeNeed = need ? `<td class="num">${missing ? fmtDays(missing / (r.perDay * slots)) : '✓'}</td>` : '';
    return `<tr class="${i === 0 ? 'best' : ''}"><td class="muted">${i + 1}</td>
      <td><img src="${ICON(r.ship.icon)}" alt="" loading="lazy">${esc(r.ship.name)} <span class="stars">${starStr(r.stars, maxLevel(r.ship))}</span></td>
      <td>${esc(r.dur.name)}</td>
      <td>${tgtIcon}${esc(DATA.targets[r.target] || 'Unknown')}</td>
      <td class="num">${r.cap}</td>
      <td class="num">${fmtDuration(r.secs)}<span class="tierbreak" title="Expected launches per day per slot${r.launches < r.ideal * 0.999 ? ` (${fmt(r.ideal)} without delays)` : ''}">${fmt(r.launches)} / day</span></td>
      <td class="num">${fmt(r.perMission)}<span class="tierbreak">${breakdown}</span></td>
      <td class="num">${fmt(r.perDay)}${bar}</td>
${timeNeed}
      <td class="num" title="${r.sample.toLocaleString('en-US')} ${esc(fam.name)} drops out of ${r.total.toLocaleString('en-US')} drops in the data">${r.sample.toLocaleString('en-US')}
        <span class="${r.rel > 0.25 ? 'low' : 'muted'}">±${Math.round(Math.min(r.rel, 9.99) * 100)}%</span></td></tr>`;
  }).join('');
  $('#results').innerHTML = `<table><thead>${head}</thead><tbody>${body}</tbody></table>` +
    (hidden ? `<div class="empty small-text">${hidden} result${hidden > 1 ? 's' : ''} with a smaller sample hidden.</div>` : '');
}

function tierClass(t, all) {
  const rank = all.length - 1 - all.indexOf(t);
  return rank === 0 ? 't-hi' : rank === 1 ? 't-mid' : 't-lo';
}

const TARGET_ICON = new Map();
function targetIcon(afxId) {
  if (!TARGET_ICON.size) {
    for (const f of DATA.families) for (const t of f.tiers) if (!TARGET_ICON.has(t.afxId)) TARGET_ICON.set(t.afxId, t.icon);
  }
  const icon = TARGET_ICON.get(afxId);
  return icon ? `<img src="${ICON(icon)}" alt="" loading="lazy">` : '';
}

// ---------- protobuf / API (as in egg-missing-contracts) ----------
const b64ToBytes = s => Uint8Array.from(atob(s.trim()), c => c.charCodeAt(0));
function bytesToB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const toObj = (T, msg) => T.toObject(msg, { longs: Number, enums: Number, defaults: false, arrays: true });
function encode(typeName, obj) {
  const T = ROOT.lookupType(typeName);
  return bytesToB64(T.encode(T.fromObject(obj)).finish());
}
async function fetchBackup(eid) {
  const payload = encode('ei.EggIncFirstContactRequest', {
    rinfo: { eiUserId: '', clientVersion: CLIENT_VERSION, version: APP_VERSION, build: APP_BUILD, platform: PLATFORM_STRING },
    eiUserId: eid, deviceId: 'material-farming', clientVersion: CLIENT_VERSION, platform: PLATFORM_IOS,
  });
  const resp = await fetch('api/ei/bot_first_contact', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(payload),
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`HTTP ${resp.status} ${text.slice(0, 200)}`);
  const T = ROOT.lookupType('ei.EggIncFirstContactResponse');
  const r = toObj(T, T.decode(b64ToBytes(text)));
  if (r.errorCode || !r.backup) throw new Error(r.errorMessage || 'No backup found for this ID.');
  return r.backup;
}

// Epic research, ship stars (from launch points, as artifact-explorer) and material inventory.
function applyBackup(backup) {
  const epic = backup.game?.epicResearch || [];
  SETTINGS.ftl = epic.find(r => r.id === 'afx_mission_time')?.level ?? 0;
  SETTINGS.zerog = epic.find(r => r.id === 'afx_mission_capacity')?.level ?? 0;
  const adb = backup.artifactsDb || {};
  const missions = (adb.missionArchive || []).concat(adb.missionInfos || []).filter(m => (m.status ?? 0) >= STATUS_EXPLORING);
  const points = {};
  const launched = new Set([0]);
  for (const m of missions) {
    const ship = m.ship ?? 0;
    points[ship] = (points[ship] || 0) + (LAUNCH_POINTS[m.durationType ?? 0] ?? 1);
    launched.add(ship);
  }
  for (const s of DATA.ships) SETTINGS.levels[s.value] = levelFromLaunchPoints(s, points[s.value] || 0);
  const byAfx = new Map();
  for (const f of DATA.families) for (const t of f.tiers) byAfx.set(`${t.afxId}:${t.afxLevel}`, t.id);
  const inventory = new Map();
  for (const it of adb.inventoryItems || []) {
    const spec = it.artifact?.spec;
    const id = spec && byAfx.get(`${spec.name ?? 0}:${spec.level ?? 0}`);
    if (id) inventory.set(id, (inventory.get(id) || 0) + (it.quantity || 0));
  }
  PLAYER = { name: backup.userName || '', launched, inventory };
}

async function lookup(e) {
  e?.preventDefault();
  const eid = $('#eid').value.trim();
  if (!/^EI\d{16}$/.test(eid)) return setStatus('Enter a valid Egg, Inc. ID (EI followed by 16 digits).', true);
  try { localStorage.setItem('eid', eid); } catch {}
  $('#go').disabled = true;
  try {
    setStatus('Fetching player data…');
    if (!ROOT) ROOT = await protobuf.load('ei.proto');
    applyBackup(await fetchBackup(eid));
    saveSettings();
    syncInputs();
    renderShips();
    $('#only-launched-wrap').hidden = false;
    setStatus(`${PLAYER.name ? esc(PLAYER.name) + ' – ' : ''}FTL Drive Upgrades ${SETTINGS.ftl}/60, Zero-G ${SETTINGS.zerog}/10, ship stars and inventory loaded.`);
    render();
  } catch (err) {
    console.error(err);
    setStatus(`Error: ${esc(err.message)}`, true);
  } finally {
    $('#go').disabled = false;
  }
}

function setStatus(html, isError = false) { const s = $('#status'); s.innerHTML = html; s.classList.toggle('error', isError); }

function syncInputs() {
  $('#ftl').value = SETTINGS.ftl; $('#zerog').value = SETTINGS.zerog;
  $('#need').value = SETTINGS.need; $('#slots').value = SETTINGS.slots; $('#delay').value = SETTINGS.delay; $('#sleep').checked = SETTINGS.sleep; $('#sleep-from').value = SETTINGS.sleepFrom; $('#sleep-to').value = SETTINGS.sleepTo;
  $('#f-ship').value = SETTINGS.fShip; $('#f-dur').value = SETTINGS.fDur; $('#f-target').value = SETTINGS.fTarget;
  $('#f-sample').value = SETTINGS.fSample; $('#sort').value = SETTINGS.sort;
  $('#best-only').checked = SETTINGS.bestOnly; $('#only-launched').checked = SETTINGS.onlyLaunched; $('#use-inv').checked = SETTINGS.useInv;
}

function update() { saveSettings(); render(); }

document.addEventListener('DOMContentLoaded', async () => {
  try {
    DATA = await (await fetch('data/materials.json')).json();
  } catch (err) {
    return setStatus(`Could not load the drop data: ${esc(err.message)}`, true);
  }
  ITEM = new Map(DATA.families.flatMap(f => f.tiers.map(t => [t.id, { family: f, tier: t }])));
  $('#generated').textContent = new Date(DATA.generated).toLocaleDateString('en-GB', { dateStyle: 'medium' });
  SETTINGS = loadSettings();
  if (!DATA.families.some(f => f.id === SETTINGS.family)) SETTINGS.family = DATA.families[0].id;
  renderShips();
  syncInputs();
  render();

  if (STATIC_HOST) { $('#form').hidden = true; $('#demo-note').hidden = false; }
  else {
    try { const saved = localStorage.getItem('eid'); if (saved) $('#eid').value = saved; } catch {}
    $('#form').addEventListener('submit', lookup);
  }

  $('#mats').addEventListener('click', e => {
    const b = e.target.closest('[data-family]'); if (!b) return;
    SETTINGS.family = b.dataset.family; update();
  });
  $('#tiers').addEventListener('click', e => {
    const b = e.target.closest('[data-tier]'); if (!b) return;
    SETTINGS.tier = Number(b.dataset.tier); update();
  });
  $('#ships').addEventListener('change', e => {
    const s = e.target.closest('[data-ship]'); if (!s) return;
    SETTINGS.levels[s.dataset.ship] = Number(s.value); update();
  });
  $('#max-all').addEventListener('click', () => {
    SETTINGS.ftl = 60; SETTINGS.zerog = 10;
    for (const s of DATA.ships) SETTINGS.levels[s.value] = maxLevel(s);
    syncInputs(); renderShips(); update();
  });
  const bind = (sel, prop, parse = v => v, ev = 'change') => $(sel).addEventListener(ev, e => {
    SETTINGS[prop] = parse(e.target.type === 'checkbox' ? e.target.checked : e.target.value); update();
  });
  bind('#ftl', 'ftl', v => clampInt(v, 0, 60), 'input');
  bind('#zerog', 'zerog', v => clampInt(v, 0, 10), 'input');
  bind('#need', 'need', v => (v === '' ? '' : Math.max(0, Number(v) || 0)), 'input');
  bind('#slots', 'slots', v => clampInt(v, 1, 3), 'input');
  bind('#delay', 'delay', v => Math.min(1440, Math.max(0, Number(v) || 0)), 'input');
  bind('#sleep', 'sleep');
  bind('#sleep-from', 'sleepFrom', v => clampInt(v, 0, 23), 'input');
  bind('#sleep-to', 'sleepTo', v => clampInt(v, 0, 23), 'input');
  bind('#f-ship', 'fShip'); bind('#f-dur', 'fDur'); bind('#f-target', 'fTarget'); bind('#f-sample', 'fSample'); bind('#sort', 'sort');
  bind('#best-only', 'bestOnly'); bind('#use-inv', 'useInv');
  $('#only-launched').addEventListener('change', e => { SETTINGS.onlyLaunched = e.target.checked; renderShips(); update(); });
  $('#results').addEventListener('click', e => {
    const th = e.target.closest('[data-sort]'); if (!th) return;
    SETTINGS.sort = th.dataset.sort; $('#sort').value = SETTINGS.sort; update();
  });
});
