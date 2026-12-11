// Temporary: furniture picks for the unlisted page at /picks-o7817z.
// Delete this file, the picks-o7817z/ folder, and picks-o7817z/picks.json on
// the `attempts` branch to remove it entirely.
//
//   GET /api/picks-o7817z   -> { picks: { "<name>": { "<item id>": "L"|"D"|"N" } } }
//   PUT /api/picks-o7817z   body { name, picks: { "<item id>": "L"|"D"|"N" } }
//                           replaces that one person's picks
//
// Storage follows api/attempts.mjs: one JSON file on the `attempts` branch
// (which Vercel does not deploy), written through the GitHub contents API with
// its sha check standing in for a lock. No dependencies.

const REPO = process.env.GITHUB_REPO || 'rsumit123/skdev-one';
const BRANCH = process.env.ATTEMPTS_BRANCH || 'attempts';
const FILE = 'picks-o7817z/picks.json';
const API = 'https://api.github.com';

const MAX_BODY = 4 * 1024;
const MAX_NAME = 30;
const MAX_PEOPLE = 6;
const WRITE_ATTEMPTS = 4;

export const ITEM_IDS = new Set([
  'kiki', 'olympia', 'quartz', 'winster', 'marriott', 'astonishing', 'petra',
  'kairav', 'vedic', 'varnik', 'solace',
  'walken', 'adolph', 'lotus', 'brixton', 'wildon', 'iransh', 'kesarth',
  'andreas', 'orren', 'clemency',
]);
const VALUES = new Set(['L', 'D', 'N']);

// ----------------------------------------------------------------- validation

export function cleanName(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, MAX_NAME).trim() : null;
}

export function validatePut(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('expected a JSON object');
  const name = cleanName(body.name);
  if (!name) throw new Error('a name is required');
  const p = body.picks;
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('bad picks');
  const picks = {};
  for (const [id, v] of Object.entries(p)) {
    if (!ITEM_IDS.has(id)) throw new Error(`unknown item ${String(id).slice(0, 40)}`);
    if (!VALUES.has(v)) throw new Error(`bad value for ${id}`);
    picks[id] = v;
  }
  return { name, picks };
}

// Keep only well-formed data from whatever is stored.
export function sanitise(data) {
  const out = {};
  if (!data || typeof data !== 'object' || Array.isArray(data)) return out;
  for (const [rawName, picks] of Object.entries(data)) {
    const name = cleanName(rawName);
    if (!name || !picks || typeof picks !== 'object') continue;
    const clean = {};
    for (const [id, v] of Object.entries(picks)) if (ITEM_IDS.has(id) && VALUES.has(v)) clean[id] = v;
    out[name] = clean;
  }
  return out;
}

// Same person regardless of case; keeps the spelling already stored.
export function applyPut(all, name, picks) {
  const existing = Object.keys(all).find((k) => k.toLowerCase() === name.toLowerCase());
  const key = existing || name;
  const next = { ...all };
  delete next[key];
  // Clearing every pick removes the person, so a mistyped name frees its slot.
  if (!Object.keys(picks).length) return { key, next };
  if (!existing && Object.keys(all).length >= MAX_PEOPLE) throw new Error(`at most ${MAX_PEOPLE} people`);
  next[key] = picks;
  return { key, next };
}

// -------------------------------------------------------------------- storage

async function gh(path, init = {}) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error('not configured');
  return fetch(`${API}/repos/${REPO}/contents/${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'skdev-picks',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
    },
  });
}

async function readAll() {
  const res = await gh(`${FILE}?ref=${encodeURIComponent(BRANCH)}`);
  if (res.status === 404) return { all: {}, sha: undefined };
  if (!res.ok) throw new Error(`storage read ${res.status}`);
  const got = await res.json();
  let data = {};
  try { data = JSON.parse(Buffer.from(got.content, 'base64').toString('utf8')); } catch { /* start clean */ }
  return { all: sanitise(data), sha: got.sha };
}

async function writePerson(name, picks) {
  let last;
  for (let i = 0; i < WRITE_ATTEMPTS; i++) {
    const { all, sha } = await readAll();
    const { key, next } = applyPut(all, name, picks);
    const res = await gh(FILE, {
      method: 'PUT',
      body: JSON.stringify({
        message: `Picks: ${key}`,
        content: Buffer.from(`${JSON.stringify(next, null, 2)}\n`, 'utf8').toString('base64'),
        branch: BRANCH,
        ...(sha ? { sha } : {}),
      }),
    });
    if (res.ok) return { name: key, picks: next };
    if (res.status === 409 || res.status === 422) { last = res.status; continue; }
    throw new Error(`storage write ${res.status}`);
  }
  throw new Error(`storage busy (${last}), try again`);
}

// ------------------------------------------------------------------- handler

async function readBody(req) {
  if (req.body !== undefined && req.body !== null && typeof req.body !== 'string') {
    if (JSON.stringify(req.body).length > MAX_BODY) throw new Error('payload too large');
    return req.body;
  }
  let raw = typeof req.body === 'string' ? req.body : '';
  if (!raw) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) throw new Error('payload too large');
      chunks.push(c);
    }
    raw = Buffer.concat(chunks).toString('utf8');
  }
  if (raw.length > MAX_BODY) throw new Error('payload too large');
  return JSON.parse(raw || '{}');
}

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-robots-tag', 'noindex');
  try {
    if (req.method === 'GET') {
      const { all } = await readAll();
      return res.status(200).json({ picks: all });
    }
    if (req.method === 'PUT') {
      let parsed;
      try {
        parsed = validatePut(await readBody(req));
      } catch (err) {
        return res.status(/too large/.test(err.message) ? 413 : 400).json({ error: err.message });
      }
      try {
        const out = await writePerson(parsed.name, parsed.picks);
        return res.status(200).json(out);
      } catch (err) {
        if (/at most/.test(err.message)) return res.status(409).json({ error: err.message });
        throw err;
      }
    }
    res.setHeader('allow', 'GET, PUT');
    return res.status(405).json({ error: 'method not allowed' });
  } catch (err) {
    return res.status(/not configured/.test(err.message) ? 503 : 500).json({ error: err.message });
  }
}
