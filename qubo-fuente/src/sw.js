/* QUBO · modo sin conexión y avisos con la app cerrada.
   Red primero (siempre la versión más nueva); si no hay red, la copia guardada.
   Los avisos leen un resumen que la app deja en caché (sched.json); nunca ven tus movimientos completos. */
const CACHE = 'qubo-v2';
const DATA = 'qubo-data';
const SHELL = ['./', 'manifest.webmanifest', 'icon-192.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== DATA).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const fonts = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (url.origin !== location.origin && !fonts) return;
  if (fonts) {   // las tipografías no cambian: primero la copia
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => {
      const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); return res;
    })));
    return;
  }
  e.respondWith(fetch(req).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true }).then(hit => hit || caches.match('./'))));
});

/* ---------- Avisos ---------- */

const DAY = 86400000;
const dayNum = iso => { const [y, m, d] = iso.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / DAY); };
function nowIn(tz) {
  const p = {};
  for (const x of new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date())) p[x.type] = x.value;
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24 };
}
const money = c => '$' + String(Math.trunc(c / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (c % 100 ? '.' + String(c % 100).padStart(2, '0') : '');
const whenTxt = d => d < 0 ? 'ya venció' : d === 0 ? 'vence hoy' : d === 1 ? 'vence mañana' : `vence en ${d} días`;

async function readJSON(name) {
  try { const r = await (await caches.open(DATA)).match(name); return r ? await r.json() : null; } catch (e) { return null; }
}
async function writeJSON(name, obj) {
  const c = await caches.open(DATA);
  await c.put(name, new Response(JSON.stringify(obj), { headers: { 'content-type': 'application/json' } }));
}

async function check() {
  const s = await readJSON('sched.json');
  if (!s || !s.notif || !s.notif.phone || self.Notification === undefined || Notification.permission !== 'granted') return;
  const { day, hour } = nowIn(s.tz), N = s.notif, d = s.dismissed || {}, out = [];
  const off = k => d[k] === day || (k.startsWith('due:') && k in d);
  if (N.income && s.daily > 0 && hour >= N.hour && s.incomeDay !== day && !off('in:' + day)) {
    out.push({ key: 'in:' + day, title: `¿Hoy recibiste ${money(s.daily)}?`, body: 'Toca para escribir la cantidad.', hash: 'ingreso' });
  }
  if (N.expected) for (const f of s.expected || []) {
    if (f.date <= day && !off(f.key)) out.push({ key: f.key, title: `¿Llegó ${f.concept || 'tu ingreso'}?`, body: `${money(f.amount)} esperados.`, hash: 'avisos' });
  }
  if (N.due) for (const o of s.dues || []) {
    const days = dayNum(o.due) - dayNum(day);
    if (days <= N.dueDays && !off(o.key)) out.push({ key: o.key, title: `${o.name} ${whenTxt(days)}`, body: `${money(o.pending)} pendientes.`, hash: 'pagos' });
  }
  if (!out.length) return;
  const sent = (await readJSON('pushed.json')) || {};
  for (const k of Object.keys(sent)) if (dayNum(day) - dayNum(sent[k]) > 60) delete sent[k];
  for (const n of out) {
    if (sent[n.key]) continue;
    await self.registration.showNotification(n.title, { body: n.body, tag: n.key, icon: 'icon-192.png', badge: 'icon-192.png', data: { hash: n.hash } });
    sent[n.key] = day;
  }
  await writeJSON('pushed.json', sent);
}

self.addEventListener('periodicsync', e => { if (e.tag === 'qubo-avisos') e.waitUntil(check()); });
self.addEventListener('message', e => { if (e.data && e.data.type === 'qubo-check') e.waitUntil(check()); });
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const hash = (e.notification.data && e.notification.data.hash) || '';
  const target = new URL('./' + (hash ? '#' + hash : ''), self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) {
      if (c.url.startsWith(self.registration.scope) && 'focus' in c) { c.postMessage({ type: 'qubo-open', hash }); return c.focus(); }
    }
    return self.clients.openWindow(target);
  }));
});
