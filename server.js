'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const DATA = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const PUB = __dirname;
const ALLOWED = { '/': 'index.html', '/index.html': 'index.html', '/three.min.js': 'three.min.js' };

/* ---------- storage (JSON file). On Render's free plan the disk is wiped on every restart/deploy, so accounts do not survive. ---------- */
let db = { users: {} };
try { db = JSON.parse(fs.readFileSync(DATA, 'utf8')); } catch (e) {}
let saveT = null;
function save() { clearTimeout(saveT); saveT = setTimeout(() => { try { fs.writeFileSync(DATA, JSON.stringify(db)); } catch (e) {} }, 500); }
const key = n => String(n).toLowerCase();
function hashPw(pw, salt) { return crypto.scryptSync(pw, salt, 32).toString('hex'); }

/* ---------- static files ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  if (url === '/healthz') { res.writeHead(200); return res.end('ok'); }
  if (!ALLOWED[url]) { res.writeHead(404); return res.end('Not found'); }
  const f = path.join(PUB, ALLOWED[url]);
  fs.readFile(f, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
    res.end(buf);
  });
});

/* ---------- state ---------- */
const online = {};      // key(name) -> client
const lobbies = {};     // host key -> lobby
const invites = {};     // key(name) -> Set of host names
let queue = [];         // {lobby, mode, since}
const MAXP = 8;

function send(c, o) { if (c && c.ws.readyState === 1) c.ws.send(JSON.stringify(o)); }
function lobbyView(l) { return { t: 'lobby', host: l.host, members: l.members.map(m => m.name), mode: l.mode, live: l.live }; }
function pushLobby(l) { const v = lobbyView(l); l.members.forEach(m => send(m, v)); }
function friendsView(u) {
  return {
    t: 'friends',
    list: u.friends.map(n => { const f = db.users[key(n)]; return { n: f ? f.name : n, on: !!online[key(n)] }; }),
    reqs: u.reqs.slice()
  };
}
function pushFriends(name) { const c = online[key(name)]; if (c) send(c, friendsView(db.users[key(name)])); }
function pushPresence(name) { const u = db.users[key(name)]; if (u) u.friends.forEach(pushFriends); }

function newLobby(c) {
  const l = { host: c.name, members: [c], mode: 'ffa', live: false, ids: {}, kt: 15 };
  lobbies[key(c.name)] = l; c.lobby = l; return l;
}
function dropQueue(l) { queue = queue.filter(q => q.lobby !== l); }
function leaveLobby(c) {
  const l = c.lobby; if (!l) return;
  l.members = l.members.filter(m => m !== c);
  c.lobby = null;
  dropQueue(l);
  if (!l.members.length) { delete lobbies[key(l.host)]; return; }
  if (l.host === c.name) { delete lobbies[key(l.host)]; l.host = l.members[0].name; lobbies[key(l.host)] = l; }
  if (l.live && l.members.length < 2) l.live = false;
  pushLobby(l);
}
function startLobby(l) {
  l.live = true; l.ids = {}; l.idByName = {};
  l.members.forEach((m, i) => { l.ids[m.name] = i + 1; });
  l.kt = l.mode === '1v1' ? 10 : 15;
  l.members.forEach(m => send(m, { t: 'go', kt: l.kt, ids: l.ids }));
  pushLobby(l);
}

/* ---------- quick match ---------- */
function sendQ(l, on) { l.members.forEach(m => send(m, { t: 'q', on, n: queue.filter(q => q.mode === l.mode).reduce((a, q) => a + q.lobby.members.length, 0) })); }
setInterval(() => {
  ['ffa', '1v1'].forEach(mode => {
    const es = queue.filter(q => q.mode === mode).sort((a, b) => a.since - b.since);
    if (!es.length) return;
    const cap = mode === '1v1' ? 2 : MAXP;
    const pick = []; let total = 0;
    for (const e of es) { const n = e.lobby.members.length; if (total + n <= cap) { pick.push(e); total += n; } }
    const waited = Date.now() - es[0].since;
    const ready = total >= cap || (mode === 'ffa' && total >= 2 && waited >= 10000);
    if (!ready || total < 2) { es.forEach(e => sendQ(e.lobby, true)); return; }
    const target = pick[0].lobby;
    pick.slice(1).forEach(e => {
      const o = e.lobby; delete lobbies[key(o.host)];
      o.members.forEach(m => { m.lobby = target; target.members.push(m); });
    });
    queue = queue.filter(q => !pick.includes(q));
    target.mode = mode; target.live = false;
    target.members.forEach(m => send(m, { t: 'q', on: false, n: 0 }));
    startLobby(target);
  });
}, 1000);

/* ---------- websocket ---------- */
const wss = new WebSocketServer({ server, maxPayload: 4096 });
const loginTries = {};
function tooManyTries(ip) {
  const n = Date.now(), a = (loginTries[ip] = (loginTries[ip] || []).filter(t => n - t < 60000));
  a.push(n); return a.length > 12;
}
const num = (v, lo, hi) => Math.max(lo, Math.min(hi, +v || 0));

wss.on('connection', (ws, req) => {
  const c = { ws, name: null, lobby: null, alive: true, bucket: 100, last: Date.now(), ip: (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim() };
  ws.isAlive = true; ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', raw => {
    const now = Date.now(); c.bucket = Math.min(100, c.bucket + (now - c.last) / 10); c.last = now;
    if (--c.bucket < 0) return;
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;
    try { handle(c, m); } catch (e) { console.error(e); }
  });
  ws.on('close', () => {
    if (c.name && online[key(c.name)] === c) {
      leaveLobby(c); queue = queue.filter(q => q.lobby.members.length);
      delete online[key(c.name)]; pushPresence(c.name);
    }
  });
});
setInterval(() => { wss.clients.forEach(w => { if (w.isAlive === false) return w.terminate(); w.isAlive = false; try { w.ping(); } catch (e) {} }); }, 25000);

function handle(c, m) {
  if (m.t === 'login' || m.t === 'register') {
    if (c.name) return;
    if (tooManyTries(c.ip)) return send(c, { t: 'err', msg: 'Too many tries, wait a minute' });
    const name = String(m.name || '').trim(), pw = String(m.pass || '');
    if (!/^[\w ]{1,10}$/.test(name) || pw.length < 6 || pw.length > 40) return send(c, { t: 'err', msg: 'Username 1-10 letters/numbers, password 6+ characters' });
    let u = db.users[key(name)];
    if (m.t === 'register') {
      if (u) return send(c, { t: 'err', msg: 'That name is taken' });
      const salt = crypto.randomBytes(16).toString('hex');
      u = db.users[key(name)] = { name, salt, hash: hashPw(pw, salt), friends: [], reqs: [], stats: { k: 0, d: 0 } };
      save();
    } else {
      if (!u) return send(c, { t: 'err', msg: 'No account with that name' });
      const a = Buffer.from(hashPw(pw, u.salt)), b = Buffer.from(u.hash);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return send(c, { t: 'err', msg: 'Wrong password' });
    }
    const old = online[key(u.name)];
    if (old) { leaveLobby(old); old.name = null; try { old.ws.close(); } catch (e) {} }
    c.name = u.name; online[key(u.name)] = c;
    const l = newLobby(c);
    send(c, { t: 'me', name: u.name, token: crypto.randomBytes(8).toString('hex') });
    send(c, friendsView(u)); send(c, lobbyView(l)); pushPresence(u.name);
    return;
  }
  if (!c.name) return;
  const u = db.users[key(c.name)];
  switch (m.t) {
    case 'fadd': {
      const to = db.users[key(String(m.to || '').trim())];
      if (!to || to === u) return send(c, { t: 'err', msg: 'Player not found' });
      if (u.friends.includes(to.name)) return send(c, { t: 'err', msg: 'Already friends' });
      if (u.reqs.includes(to.name)) { acceptFriend(u, to); return; }
      if (!to.reqs.includes(u.name)) to.reqs.push(u.name);
      save(); pushFriends(to.name); send(c, { t: 'err', msg: 'Request sent to ' + to.name });
      return;
    }
    case 'facc': {
      const from = db.users[key(String(m.from || ''))];
      if (from && u.reqs.includes(from.name)) acceptFriend(u, from);
      return;
    }
    case 'invite': {
      const to = String(m.to || ''), t = online[key(to)];
      if (!t || !u.friends.map(key).includes(key(to)) || !c.lobby) return;
      (invites[key(to)] = invites[key(to)] || new Set()).add(c.lobby.host);
      send(t, { t: 'inv', from: c.name, lobby: c.lobby.host });
      return;
    }
    case 'join': {
      const hs = String(m.lobby || ''), l = lobbies[key(hs)];
      if (!l || l.live || !invites[key(c.name)] || !invites[key(c.name)].has(l.host)) return send(c, { t: 'err', msg: 'Invite expired' });
      if (l.members.length >= (l.mode === '1v1' ? 2 : MAXP)) return send(c, { t: 'err', msg: 'Lobby is full' });
      invites[key(c.name)].delete(l.host);
      leaveLobby(c); l.members.push(c); c.lobby = l; pushLobby(l);
      return;
    }
    case 'mode': {
      const l = c.lobby; if (!l || l.host !== c.name || l.live) return;
      if (m.mode === '1v1' && l.members.length > 2) return send(c, { t: 'err', msg: '1v1 needs 2 players' });
      if (m.mode !== 'ffa' && m.mode !== '1v1') return;
      l.mode = m.mode; pushLobby(l); return;
    }
    case 'start': {
      const l = c.lobby; if (!l || l.host !== c.name || l.live) return;
      if (l.members.length < 2) return send(c, { t: 'err', msg: 'Need at least 2 players (or tap QUICK MATCH)' });
      if (l.mode === '1v1' && l.members.length !== 2) return send(c, { t: 'err', msg: '1v1 needs exactly 2 players' });
      dropQueue(l); startLobby(l); return;
    }
    case 'queue': {
      const l = c.lobby; if (!l || l.host !== c.name || l.live) return send(c, { t: 'err', msg: 'Only the lobby host can search' });
      const mode = l.mode;
      if (mode === '1v1' && l.members.length > 2) return;
      dropQueue(l); queue.push({ lobby: l, mode, since: Date.now() });
      send(c, { t: 'err', msg: 'Searching for players...' }); sendQ(l, true); return;
    }
    case 'unq': { const l = c.lobby; if (l) { dropQueue(l); l.members.forEach(x => send(x, { t: 'q', on: false, n: 0 })); } return; }
    case 'g': return relay(c, m.m);
  }
}
function acceptFriend(u, other) {
  u.reqs = u.reqs.filter(n => n !== other.name); other.reqs = other.reqs.filter(n => n !== u.name);
  if (!u.friends.includes(other.name)) u.friends.push(other.name);
  if (!other.friends.includes(u.name)) other.friends.push(u.name);
  save(); pushFriends(u.name); pushFriends(other.name);
}

/* relay in-match messages; the server stamps the sender and caps values so nobody can fake someone else or deal absurd damage */
function relay(c, g) {
  const l = c.lobby; if (!l || !l.live || !g || typeof g !== 'object') return;
  const me = l.ids[c.name]; if (!me) return;
  let out = null;
  if (g.t === 's') {
    const a = Array.isArray(g.a) ? g.a : [];
    out = { t: 's', i: me, n: c.name, a: [num(a[0], -400, 400), num(a[1], -400, 400), num(a[2], -50, 50), num(a[3], -5, 10), a[4] ? 1 : 0] };
  } else if (g.t === 'h') {
    const to = +g.to; if (!Object.values(l.ids).includes(to) || to === me) return;
    c.hitB = (c.hitB === undefined ? 30 : c.hitB) + (Date.now() - (c.hitT || Date.now())) / 40; c.hitT = Date.now();
    c.hitB = Math.min(30, c.hitB); if (--c.hitB < 0) return;
    out = { t: 'h', to, d: num(g.d, 0, 150), by: me };
  } else if (g.t === 'k') {
    const by = +g.by; if (!Object.values(l.ids).includes(by) || by === me) return;
    out = { t: 'k', by, id: me };
    const killer = Object.keys(l.ids).find(n => l.ids[n] === by);
    if (killer && db.users[key(killer)]) db.users[key(killer)].stats.k++;
    u2(c).stats.d++; save();
  } else if (g.t === 'f') {
    out = { t: 'f', i: me };
  } else return;
  l.members.forEach(m => { if (m !== c) send(m, { t: 'g', m: out }); });
}
function u2(c) { return db.users[key(c.name)]; }

server.listen(PORT, () => console.log('Killswitch server on :' + PORT));
