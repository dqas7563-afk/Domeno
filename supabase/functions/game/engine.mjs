// Domino rules engine. Pure functions, no I/O. Meant to run on the server (Edge Function)
// so every move is validated there. Variant "international" is implemented.
// Variant "iraqi" is intentionally NOT implemented until the rules are specified.

export function makeRng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const allTiles = () => { const r = []; for (let a = 0; a <= 6; a++) for (let b = a; b <= 6; b++) r.push([a, b]); return r; };
const pips = t => t[0] + t[1];
const same = (x, y) => x[0] === y[0] && x[1] === y[1];
const team = (rules, p) => rules.teams ? p % 2 : p;

export function defaultRules(o = {}) {
  const r = { variant: 'international', players: 2, teams: false, draw: true, target: 100, ...o };
  if (r.variant !== 'international') throw new Error('variant_not_implemented');
  if (![2, 4].includes(r.players)) throw new Error('bad_players');
  if (r.teams && r.players !== 4) throw new Error('teams_need_4');
  if (r.players === 4) r.draw = false; // all 28 tiles dealt, nothing to draw
  return r;
}

export function newMatch(rules, seed) {
  rules = defaultRules(rules);
  const s = { rules, seed, rngCalls: 0, scores: rules.teams ? [0, 0] : Array(rules.players).fill(0),
    round: 0, status: 'playing', matchWinner: null, lastRound: null };
  return startRound(s, 0);
}

function shuffle(arr, rng) { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; }

export function startRound(prev, roundStarterHint) {
  const rules = prev.rules, n = rules.players;
  const rng = makeRng(prev.seed + prev.round * 7919);
  const tiles = shuffle(allTiles(), rng);
  const hands = Array.from({ length: n }, (_, i) => tiles.slice(i * 7, i * 7 + 7));
  const boneyard = tiles.slice(n * 7);
  // opener: holder of highest double, else highest tile (first round); later rounds: previous winner
  let starter = roundStarterHint, opening = null;
  if (prev.round === 0) {
    let best = -1;
    hands.forEach((h, p) => h.forEach(t => { const k = (t[0] === t[1] ? 100 : 0) + pips(t); if (k > best) { best = k; starter = p; opening = t; } }));
  }
  const s = { ...prev, round: prev.round + 1, hands, boneyard, chain: [], ends: null, turn: starter,
    passes: 0, status: 'playing', lastRound: prev.lastRound };
  if (opening) return applyMove(s, starter, { type: 'play', tile: opening, end: 'left' }, true);
  return s;
}

export function legalMoves(s, p) {
  if (s.status !== 'playing' || s.turn !== p) return [];
  const hand = s.hands[p], out = [];
  if (s.chain.length === 0) { hand.forEach(t => out.push({ type: 'play', tile: t, end: 'left' })); return out; }
  hand.forEach(t => {
    if (t[0] === s.ends[0] || t[1] === s.ends[0]) out.push({ type: 'play', tile: t, end: 'left' });
    if (s.ends[0] !== s.ends[1] || true) if (t[0] === s.ends[1] || t[1] === s.ends[1]) out.push({ type: 'play', tile: t, end: 'right' });
  });
  if (out.length) return out;
  if (s.rules.draw && s.boneyard.length) return [{ type: 'draw' }];
  return [{ type: 'pass' }];
}

export function applyMove(s, p, m, internal = false) {
  if (s.status !== 'playing') throw new Error('not_playing');
  if (s.turn !== p) throw new Error('not_your_turn');
  if (!internal) {
    const ok = legalMoves(s, p).some(x => x.type === m.type && (m.type !== 'play' || (same(x.tile, m.tile) && x.end === m.end)));
    if (!ok) throw new Error('illegal_move');
  }
  const n = { ...s, hands: s.hands.map(h => h.slice()), boneyard: s.boneyard.slice(), chain: s.chain.slice() };
  if (m.type === 'draw') { n.hands[p].push(n.boneyard.pop()); return n; } // same player continues
  if (m.type === 'pass') n.passes++;
  else {
    const i = n.hands[p].findIndex(t => same(t, m.tile)); if (i < 0) throw new Error('no_such_tile');
    const t = n.hands[p].splice(i, 1)[0]; n.passes = 0;
    if (n.chain.length === 0) { n.chain.push({ tile: t, by: p, a: t[0], b: t[1] }); n.ends = [t[0], t[1]]; }
    else if (m.end === 'left') { const open = n.ends[0], a = t[0] === open ? t[1] : t[0]; n.chain.unshift({ tile: t, by: p, a: a, b: open }); n.ends = [a, n.ends[1]]; }
    else { const open = n.ends[1], b = t[0] === open ? t[1] : t[0]; n.chain.push({ tile: t, by: p, a: open, b: b }); n.ends = [n.ends[0], b]; }
    if (n.hands[p].length === 0) return endRound(n, p, 'domino');
  }
  if (n.passes >= n.rules.players) return endRound(n, null, 'blocked');
  n.turn = (p + 1) % n.rules.players;
  return n;
}

function endRound(s, winner, reason) {
  const R = s.rules, tot = s.hands.map(h => h.reduce((a, t) => a + pips(t), 0));
  let gain = 0, wTeam;
  if (reason === 'blocked') { // lowest pip total wins; ties = no score
    const low = Math.min(...tot), cands = tot.map((v, i) => v === low ? i : -1).filter(i => i >= 0);
    if (R.teams) { const ts = new Set(cands.map(c => c % 2)); if (ts.size === 1) winner = cands[0]; }
    else if (cands.length === 1) winner = cands[0];
  }
  const sc = s.scores.slice();
  if (winner !== null) {
    wTeam = team(R, winner);
    gain = tot.reduce((a, v, i) => a + (team(R, i) !== wTeam ? v : 0), 0);
    if (reason === 'blocked' && !R.teams) gain -= tot[winner] * 0; // blocked: opponents' pips only
    sc[wTeam] += gain;
  }
  const out = { ...s, scores: sc, lastRound: { reason, winner, gain, pips: tot }, status: 'round_over', turn: winner };
  const top = Math.max(...sc);
  if (top >= R.target) { out.status = 'match_over'; out.matchWinner = sc.indexOf(top); }
  return out;
}
export const nextRound = s => { if (s.status !== 'round_over') throw new Error('bad_state'); return startRound(s, s.turn ?? 0); };
export const tilesInPlay = s => s.hands.reduce((a, h) => a + h.length, 0) + s.boneyard.length + s.chain.length;
