/* ==========================================================================
   QUBO · PERSISTENCIA
   Un solo adaptador. Hoy guarda en localStorage; para sincronizar con un
   servidor basta con sustituir read() y write() por llamadas a tu API.
   ========================================================================== */
const Store = (() => {
  const KEY = 'qubo.v1';
  let mem = null, ok = true;
  const fromMem = () => (mem ? JSON.parse(mem) : null);
  return {
    get ok() { return ok; },
    read() {
      if (!ok && mem) return fromMem();
      try { const raw = localStorage.getItem(KEY); return raw ? JSON.parse(raw) : fromMem(); }
      catch (e) { ok = false; return fromMem(); }
    },
    write(state) {
      mem = JSON.stringify(state);
      try { localStorage.setItem(KEY, mem); ok = true; } catch (e) { ok = false; }
    },
    // Si lo guardado no se puede leer, se aparta una copia antes de seguir: nunca se pisa a ciegas.
    quarantine() {
      try { const raw = localStorage.getItem(KEY); if (raw) localStorage.setItem(KEY + '.copia-' + Date.now(), raw); } catch (e) { /* sin almacenamiento */ }
    },
    onExternalChange(fn) { window.addEventListener('storage', e => { if (e.key === KEY) fn(); }); },
  };
})();

/* ==========================================================================
   QUBO · INTERFAZ
   Solo dibuja lo que calcula el núcleo y traduce toques en operaciones.
   ========================================================================== */
(() => {
  'use strict';
  const HOSTED = false;   // el empaquetado para publicar lo cambia a true (descarga de respaldo, modo sin conexión, notificaciones)

  const $ = (sel, root) => (root || document).querySelector(sel);
  const view = $('#view'), sheet = $('#sheet'), toastEl = $('#toast');
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Montos: centavos chicos en lo grande; sin ".00" en lo demás.
  const M = c => { const p = Core.moneyParts(c); return `<span class="m">${p.sign}$${p.whole}<i>.${p.frac}</i></span>`; };
  const S$ = c => { const p = Core.moneyParts(c); return `${p.sign}$${p.whole}${p.frac === '00' ? '' : '.' + p.frac}`; };
  const T = Core.money;

  const dfDay = new Intl.DateTimeFormat('es-MX', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const dfShort = new Intl.DateTimeFormat('es-MX', { weekday: 'short', day: 'numeric', timeZone: 'UTC' });
  const dayLabel = iso => dfDay.format(new Date(iso + 'T12:00:00Z')).replace(/[.,]/g, '');
  const dayShort = iso => dfShort.format(new Date(iso + 'T12:00:00Z')).replace(/[.,]/g, '');
  const stamp = ts => new Intl.DateTimeFormat('es-MX', { timeZone: state.settings.tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(ts)).replace(/\./g, '');
  function when(days, iso) {
    if (days < -1) return `Venció hace ${-days} d`;
    if (days === -1) return 'Venció ayer';
    if (days === 0) return 'Hoy';
    if (days === 1) return 'Mañana';
    if (days <= 6) return `En ${days} días`;
    return dayShort(iso);
  }

  const ICON = {
    x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
    up: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 17l6-6 4 4 6-7M14 8h6v6"/></svg>',
  };
  const DEV_LABEL = ['Nada', 'Poco', 'Algo', 'Medio', 'Mucho', 'Total'];
  const SEV_SHORT = { critica: 'Crítica', alta: 'Alta', media: 'Media', baja: 'Baja' };
  const SEV_K = { critica: 'k-pay', alta: 'k-res', media: 'k-rent', baja: 'k-keep' };

  /* ---------- Estado y guardado ---------- */

  let state = boot(), lastPlan = null, cur = null, undoFn = null, toastTimer = 0, askOther = false;

  function boot() {
    const raw = Store.read(), s = Core.normalize(raw);
    if (s) return s;
    if (raw) Store.quarantine();
    return Core.demo(new Date());
  }
  const today = () => Core.dayIn(state.settings.tz, new Date());

  // Cada cambio parte de lo último guardado (otra pestaña pudo escribir) y sube la revisión.
  function commit(fn) {
    const fresh = Core.normalize(Store.read()) || JSON.parse(JSON.stringify(state));
    const res = fn(fresh, Core.dayIn(fresh.settings.tz, new Date()), new Date().toISOString()) || { ok: true };
    if (res.ok) { fresh.rev += 1; Store.write(fresh); state = fresh; }
    else state = Core.normalize(Store.read()) || state;
    render();
    return res;
  }
  const undoEntry = id => commit((s, day, ts) => Core.ops.void(s, { id: 'anula:' + id, ref: id, ts }, day));

  /* ---------- Pantalla principal ---------- */

  function render() {
    const now = new Date();
    const p = lastPlan = Core.plan(state, now);
    const notes = Core.notices(state, now);
    $('#today').textContent = dayLabel(p.today);
    view.innerHTML = banner() + ask(notes) + hero(p) + nextDue(p) + planBlock(p) + alerts(p, notes);
    Phone.sync(notes);
  }

  function banner() {
    if (!state.demo) return '';
    return `<div class="banner"><span>Datos de ejemplo</span>
      <button class="link" type="button" data-act="demo-clear">Borrar y usar los míos</button></div>`;
  }

  // Aviso principal: ¿hoy recibiste tu ingreso?
  function ask(notes) {
    const n = notes.find(x => x.kind === 'income');
    if (!n) return '';
    return `<section class="card ask" id="ask" aria-label="Ingreso de hoy">
      <p>¿Hoy recibiste ${S$(n.amount)}?</p>
      ${askOther ? `<form data-form="ask" novalidate>
          <span class="money"><input type="text" inputmode="decimal" autocomplete="off" id="ask-amount" name="amount" placeholder="¿Cuánto?" aria-label="Cantidad recibida hoy"></span>
          <button class="btn tint k-keep" type="submit">Guardar</button>
        </form><p class="err" role="alert"></p>`
      : `<div class="acts">
          <button class="btn tint k-keep" type="button" data-act="ask-yes" data-amount="${n.amount}" data-key="${esc(n.key)}" data-rev="${state.rev}">Sí, ${S$(n.amount)}</button>
          <button class="btn" type="button" data-act="ask-other">Otra cantidad</button>
          <button class="btn" type="button" data-act="dismiss" data-key="${esc(n.key)}">Nada hoy</button>
        </div>`}
    </section>`;
  }

  function hero(p) {
    return `<section class="hero">
      <p class="label">Disponible</p>
      <p class="big${p.free < 0 ? ' neg' : ''}">${M(p.free)}</p>
      <p class="minis"><span class="k-res"><i class="dot"></i>Apartado <b>${S$(p.reservedTotal)}</b></span>
        <span><i class="dot k-ink"></i>En mano <b>${S$(p.cash)}</b></span></p>
    </section>`;
  }

  function impactTags(o, it) {
    const imp = it ? it.imp : Core.impact(o), out = [];
    if (o.sev === 'critica') out.push('<span class="tag k-pay">Crítica</span>');
    if (o.ret > 0) out.push(`<span class="tag k-rent" title="Rentabilidad">${ICON.up}${S$(o.ret)}</span>`);
    const pips = (k, label, title, n) => n > 0 ? `<span class="tag ${k}" title="${title}">${label} <span class="pips">${'●'.repeat(n)}${'○'.repeat(5 - n)}</span></span>` : '';
    out.push(pips('k-dev', 'Personal', 'Desarrollo personal', imp.dev), pips('k-rel', 'Relación', 'Relaciones', imp.rel), pips('k-prod', 'Productivo', 'Productividad', imp.prod));
    return out.join('');
  }

  function nextDue(p) {
    if (!p.next) return '';
    const it = p.next.it;
    const rest = Math.max(0, it.pending - it.reserved - it.now - it.future - it.short);
    const seg = [['k-res', '', 'Apartado', it.reserved], ['k-ink', '', 'De hoy', it.now],
      ['', 'b-fut', 'Por llegar', it.future], ['k-pay', '', 'Falta', it.short], ['', 'b-rest', '', rest]];
    const bar = seg.filter(s => s[3] > 0).map(s => `<span class="${s[0]} ${s[1]}" style="flex:${s[3]}"></span>`).join('');
    const legend = seg.filter(s => s[3] > 0 && s[2]).map(s => `<span class="${s[0] || 'l-fut'}">${s[2]} ${S$(s[3])}</span>`).join('');
    return `<section class="card next">
      <div class="row"><p class="label">Próximo pago</p><span class="tag${it.days <= 1 ? ' k-pay' : ''}">${when(it.days, it.o.due)}</span></div>
      <div class="row"><h2>${esc(it.o.name)}</h2><p class="amt">${S$(it.pending)}</p></div>
      <div class="bar" role="img" aria-label="Cobertura del pago">${bar}</div><p class="legend">${legend}</p>
    </section>`;
  }

  function item(a, kind) {
    const it = a.it, o = it.o;
    let note = '';
    if (kind === 'pay') {
      if (!a.full) note = `Parcial · quedan ${S$(it.pending - a.amount)}`;
      else if (a.fromReserve > 0) note = `Usa ${S$(a.fromReserve)} ya apartados`;
    } else if (a.incomplete) {
      note = `Faltan ${S$((o.partial ? (it.minEff || 1) : it.pending) - it.reserved - it.now)} para pagarlo`;
    } else if (it.short > 0) note = `No se completa a tiempo`;
    const due = `<span class="tag when${it.days <= 1 ? ' hot' : ''}">${when(it.days, o.due)}</span>`;
    const btn = kind === 'pay' ? 'Pagar' : 'Apartar';
    return `<li><strong>${esc(o.name)}</strong><span class="it-amt">${S$(a.amount)}</span>
      <span class="tags">${due}${impactTags(o, it)}</span>
      <button class="go" type="button" data-act="move" data-kind="${kind}" data-ob="${esc(o.id)}" data-amount="${a.amount}" data-key="r:${kind}:${esc(o.id)}:${state.rev}">${btn}</button>
      ${note ? `<p class="note">${note}</p>` : ''}</li>`;
  }

  function planBlock(p) {
    if (!state.obligations.length) {
      return `<section class="card plan" id="plan"><p class="label">Reparto</p>
        <p class="none">Agrega lo que tienes que pagar y te diré qué hacer con cada ingreso.</p>
        <button class="btn primary" type="button" data-act="ob-new">Agregar pago</button></section>`;
    }
    const split = p.free > 0 ? `<div class="bar" role="img" aria-label="Reparto del disponible">
        ${[['k-pay', p.payFree], ['k-res', p.reserveTotal], ['k-keep', p.keep]].filter(s => s[1] > 0).map(s => `<span class="${s[0]}" style="flex:${s[1]}"></span>`).join('')}</div>` : '';
    const keepRows = [];
    if (p.safety > 0) keepRows.push(`<p class="kv"><span>Seguridad</span><span>${S$(p.cushion)}</span></p>`);
    if (p.keepExtra > 0 || !p.safety) keepRows.push(`<p class="kv"><span>Libre</span><span>${S$(p.keepExtra)}</span></p>`);
    return `<section class="plan" id="plan">
      <div class="plan-head"><p class="label">Reparte hoy</p><p class="mid">${S$(p.distribute)}</p></div>
      ${split}
      <div class="cube k-pay"><header><h3>Pagar</h3><span class="tot">${S$(p.payTotal)}</span></header>
        ${p.pay.length ? `<ul class="items">${p.pay.map(a => item(a, 'pay')).join('')}</ul>` : '<p class="none">Nada por pagar.</p>'}</div>
      <div class="cube k-res"><header><h3>Reservar</h3><span class="tot">${S$(p.reserveTotal)}</span></header>
        ${p.reserve.length ? `<ul class="items">${p.reserve.map(a => item(a, 'reserve')).join('')}</ul>` : '<p class="none">Nada por apartar.</p>'}</div>
      <div class="cube k-keep"><header><h3>Conservar</h3><span class="tot">${S$(p.keep)}</span></header>${keepRows.join('')}</div>
    </section>`;
  }

  function alerts(p, notes) {
    const out = [];
    const line = (k, html, btn) => `<div class="alert ${k}"><i class="dot"></i><p>${html}</p>${btn || '<span></span>'}</div>`;
    if (!Store.ok) out.push(line('k-pay', 'Este navegador no está guardando. Copia un respaldo.'));
    if (p.free < 0) out.push(line('k-pay', `Apartaste ${S$(-p.free)} de más.`, '<button class="btn" type="button" data-act="open-history">Revisar</button>'));
    for (const it of p.shorts) {
      out.push(line('k-pay', `<b>${esc(it.o.name)}</b>: faltan ${S$(it.short)}${it.lateDate ? ` · completo hacia el ${dayShort(it.lateDate)}` : ''}`,
        `<button class="btn" type="button" data-act="ob-edit" data-ob="${esc(it.o.id)}">Ver</button>`));
    }
    for (const r of p.releases) {
      out.push(line('k-res', `Pasa ${S$(r.amount)} de <b>${esc(r.from.o.name)}</b> a <b>${esc(r.for.o.name)}</b>`,
        `<button class="btn" type="button" data-act="move" data-kind="release" data-ob="${esc(r.from.o.id)}" data-amount="${r.amount}" data-key="r:release:${esc(r.from.o.id)}:${state.rev}">Liberar</button>`));
    }
    const inPlan = new Set([...p.pay, ...p.reserve].map(a => a.it.o.id).concat(p.shorts.map(i => i.o.id)));
    for (const n of notes) {
      const x = `<button class="icon" type="button" data-act="dismiss" data-key="${esc(n.key)}" aria-label="Descartar">${ICON.x}</button>`;
      if (n.kind === 'expected') {
        out.push(`<div class="alert k-keep"><i class="dot"></i><p>¿Llegó <b>${esc(n.f.concept || 'tu ingreso')}</b>? ${S$(n.f.amount)}</p>
          <button class="btn" type="button" data-act="fut-received" data-fid="${esc(n.f.id)}">Sí</button></div>`);
      } else if (n.kind === 'due' && !inPlan.has(n.o.id)) {
        out.push(`<div class="alert k-pay"><i class="dot"></i><p><b>${esc(n.o.name)}</b> · ${when(n.days, n.o.due).toLowerCase()} · ${S$(n.pending)}</p>${x}</div>`);
      } else if (n.kind === 'backup') {
        out.push(`<div class="alert k-rent"><i class="dot"></i><p>${n.days == null ? 'Aún no tienes respaldo' : `Último respaldo hace ${n.days} días`}</p>
          <button class="btn" type="button" data-act="open-backup">Respaldar</button></div>`);
      }
    }
    return out.length ? `<section class="alerts" id="avisos"><p class="label">Avisos</p>${out.join('')}</section>` : '';
  }

  /* ---------- Paneles ---------- */

  const head = (title, back) => `<div class="sh-top">${back ? `<button class="icon" type="button" data-act="back" aria-label="Volver">${ICON.back}</button>` : ''}
    <h2>${title}</h2><button class="icon" type="button" data-act="close" aria-label="Cerrar">${ICON.x}</button></div>`;
  const moneyField = (id, label, cents, opt) => `<label class="field"><span>${label}</span>
    <span class="money"><input type="text" inputmode="decimal" autocomplete="off" id="${id}" name="${id}" value="${cents == null ? '' : Core.moneyInput(cents)}" placeholder="0"${opt && opt.readonly ? ' readonly' : ''}></span>
    ${opt && opt.help ? `<small>${opt.help}</small>` : ''}</label>`;
  const seg = (name, opts, sel) => `<div class="seg">${opts.map(([v, t, k]) =>
    `<label class="${k || ''}"><input type="radio" name="${name}" value="${v}"${String(v) === String(sel) ? ' checked' : ''}><span>${t}</span></label>`).join('')}</div>`;

  function openSheet(name, params) {
    cur = { name, params: params || {} };
    drawSheet();
    if (!sheet.open) sheet.showModal();
    sheet.scrollTop = 0;
    const first = $('[data-focus]', sheet);
    if (first) { first.focus(); if (first.select) first.select(); }
  }
  function drawSheet() {
    if (!cur) return;
    const keep = toastEl.parentNode === sheet && !toastEl.hidden;
    sheet.innerHTML = `<div class="sh">${SHEETS[cur.name](cur.params)}</div>`;
    if (keep) sheet.appendChild(toastEl); else document.body.appendChild(toastEl);
  }
  function closeSheet() {
    document.body.appendChild(toastEl);
    if (sheet.open) sheet.close();
    cur = null; sheet.innerHTML = '';
  }
  sheet.addEventListener('close', () => { if (!sheet.open) { document.body.appendChild(toastEl); cur = null; } });
  sheet.addEventListener('click', e => { if (e.target === sheet) closeSheet(); });

  const SHEETS = {
    income(q) {
      return `${head('Registrar ingreso')}
        <form data-form="income" novalidate>
          <label class="field"><span>¿Cuánto recibiste?</span>
            <span class="money xl"><input type="text" inputmode="decimal" autocomplete="off" id="in-amount" name="amount" placeholder="0" value="${q.amount ? Core.moneyInput(q.amount) : ''}" data-focus></span></label>
          <label class="field"><span>Concepto</span>
            <input type="text" id="in-concept" name="concept" maxlength="120" autocomplete="off" placeholder="Opcional"></label>
          <p class="err" role="alert"></p>
          <button class="btn primary" type="submit">Guardar</button>
        </form>`;
    },

    move(q) {
      const o = state.obligations.find(x => x.id === q.ob);
      if (!o) return `${head('Movimiento')}<p class="none">Ya no existe.</p>`;
      const acc = Core.account(state, today()), b = acc.by.get(o.id), free = Math.max(0, acc.free);
      const title = { pay: 'Pagar', reserve: 'Apartar', release: 'Liberar apartado' }[q.kind];
      const cta = { pay: 'Ya pagué', reserve: 'Apartar', release: 'Liberar' }[q.kind];
      const k = { pay: 'k-pay', reserve: 'k-res', release: 'k-ink' }[q.kind];
      let def = q.amount, info = '', fixed = false;
      if (q.kind === 'pay') {
        fixed = !o.partial;
        if (def == null) def = o.partial ? Math.min(b.pending, free + b.reserved) : b.pending;
        const minR = Core.minRemaining(o, b);
        info = `Debes ${S$(b.pending)}` + (b.reserved ? ` · apartado ${S$(b.reserved)}` : '') +
          (fixed ? ' · pago completo' : o.min ? (minR ? ` · mínimo ${S$(minR)}` : ' · mínimo cubierto') : '');
      } else if (q.kind === 'reserve') {
        if (def == null) def = Math.min(Math.max(0, b.pending - b.reserved), free);
        info = `Faltan ${S$(Math.max(0, b.pending - b.reserved))} · disponible ${S$(free)}`;
      } else {
        if (def == null) def = b.reserved;
        info = `Apartado ${S$(b.reserved)}. Vuelve a tu disponible.`;
      }
      return `${head(title, !!q.back)}
        <form data-form="move" novalidate>
          <p class="headline">${esc(o.name)}</p>
          ${q.kind === 'pay' && o.dest ? `<p class="cap">${esc(o.dest)}</p>` : ''}
          ${moneyField('mv-amount', 'Cantidad', def, { readonly: fixed })}
          <p class="cap">${info}</p>
          <p class="err" role="alert"></p>
          <button class="btn tint ${k}" type="submit">${cta}</button>
        </form>`;
    },

    config(q) {
      const tab = q.tab || 'ob';
      const tabs = [['ob', 'Pagos'], ['in', 'Ingresos'], ['aj', 'Ajustes']].map(t =>
        `<button type="button" role="tab" aria-selected="${t[0] === tab}" data-act="tab" data-tab="${t[0]}">${t[1]}</button>`).join('');
      return `${head('Configuración')}<div class="tabs" role="tablist">${tabs}</div>${{ ob: cfgOb, in: cfgIn, aj: cfgAj }[tab]()}`;
    },

    ob(q) {
      const o = q.id ? state.obligations.find(x => x.id === q.id) : null;
      if (q.id && !o) return `${head('Pago', true)}<p class="none">Ya no existe.</p>`;
      const b = o ? Core.account(state, today()).by.get(o.id) : null;
      const opt = (v, t, sel) => `<option value="${v}"${String(v) === String(sel) ? ' selected' : ''}>${t}</option>`;
      return `${head(o ? 'Editar pago' : 'Nuevo pago', true)}
        <form data-form="ob" novalidate>
          <label class="field"><span>Nombre</span><input type="text" id="ob-name" name="name" maxlength="80" autocomplete="off" value="${esc(o ? o.name : '')}" placeholder="Renta, luz, corte de cabello"${o ? '' : ' data-focus'}></label>
          <div class="two">
            ${moneyField('ob-amount', 'Monto', o ? o.amount : null)}
            <label class="field"><span>Vence</span><input type="date" id="ob-due" name="due" value="${o ? o.due : Core.addDays(today(), 7)}"></label>
          </div>
          <fieldset class="field"><legend>Si no pago</legend>
            ${seg('sev', [['critica', 'Crítico', 'k-pay'], ['alta', 'Grave', 'k-res'], ['media', 'Leve', 'k-rent'], ['baja', 'Nada', 'k-keep']], o ? o.sev : 'alta')}
            <small>Crítico: corte, desalojo o embargo. Siempre va primero.</small></fieldset>
          <div class="field k-rent">${moneyField('ob-ret', 'Rentabilidad: ¿cuánto te deja a futuro?', o && o.ret ? o.ret : null, { help: 'Ej.: pagar $100 de anuncio que te deja $3,000. Vacío si no deja dinero.' })}</div>
          <fieldset class="field"><legend>Desarrollo personal</legend>
            ${seg('dev', DEV_LABEL.map((t, i) => [i, i ? String(i) : '0', 'k-dev']), o ? o.dev : 0)}
            <small>Cuánto te ayuda a ti: salud, imagen, estudio.</small></fieldset>
          <fieldset class="field"><legend>Relaciones</legend>
            ${seg('rel', DEV_LABEL.map((t, i) => [i, String(i), 'k-rel']), o ? o.rel : 0)}
            <small>¿Cuida tu relación con esa persona? 0 si no cambia nada.</small></fieldset>
          <fieldset class="field"><legend>Productividad</legend>
            ${seg('prod', DEV_LABEL.map((t, i) => [i, String(i), 'k-prod']), o ? o.prod : 0)}
            <small>¿Te hace más productivo? Internet, herramientas, transporte. 0 si no.</small></fieldset>
          <label class="check"><input type="checkbox" id="ob-partial" name="partial"${o && o.partial ? ' checked' : ''}> Acepta pagos parciales</label>
          <div id="ob-min-wrap"${o && o.partial ? '' : ' hidden'}>${moneyField('ob-min', 'Pago mínimo', o && o.min ? o.min : null, { help: 'Vacío si no hay mínimo.' })}</div>
          <details><summary>Más opciones</summary><div class="more">
            ${moneyField('ob-pending', 'Pendiente', b ? b.pending : null, { help: 'Vacío = todo el monto' })}
            <div class="two">
              <label class="field"><span>Prioridad</span><select id="ob-prio" name="prio">
                ${[1, 2, 3, 4, 5].map(n => opt(n, n === 1 ? '1 · alta' : n === 5 ? '5 · baja' : n, o ? o.prio : 3)).join('')}</select></label>
              <label class="field"><span>Estado</span><select id="ob-status" name="status">
                ${opt('activa', 'Activo', o ? o.status : 'activa')}${opt('pausa', 'En pausa', o ? o.status : 'activa')}</select></label>
            </div>
            <label class="field"><span>Destino</span><input type="text" id="ob-dest" name="dest" maxlength="120" autocomplete="off" value="${esc(o ? o.dest : '')}" placeholder="Cuenta, tienda o persona"></label>
          </div></details>
          <p class="err" role="alert"></p>
          <button class="btn primary" type="submit">Guardar</button>
        </form>
        ${o ? `<p class="sub">Pagado ${S$(o.amount - b.pending)} de ${S$(o.amount)}${b.reserved ? ` · apartado ${S$(b.reserved)}` : ''}</p>
          <div class="acts">
            ${b.pending > 0 ? `<button class="btn sm" type="button" data-act="move" data-kind="pay" data-ob="${esc(o.id)}" data-back="1">Pagar</button>
            <button class="btn sm" type="button" data-act="move" data-kind="reserve" data-ob="${esc(o.id)}" data-back="1">Apartar</button>` : ''}
            ${b.reserved > 0 ? `<button class="btn sm" type="button" data-act="move" data-kind="release" data-ob="${esc(o.id)}" data-back="1">Liberar</button>` : ''}
            <button class="btn sm danger" type="button" data-act="ob-delete" data-ob="${esc(o.id)}">Eliminar</button>
          </div>` : ''}`;
    },

    history() {
      const acc = Core.account(state, today());
      const rows = state.ledger.slice().reverse().map(e => {
        const off = acc.voided.has(e.id);
        let t = '', a = '', cls = '';
        if (e.type === 'income') { t = 'Ingreso' + (e.concept ? ' · ' + esc(e.concept) : ''); a = '+' + S$(e.amount); cls = 'plus'; }
        else if (e.type === 'payment') { t = 'Pago · ' + esc(e.label || ''); a = '−' + S$(e.amount); cls = 'minus'; }
        else if (e.type === 'reserve') { t = 'Apartado · ' + esc(e.label || ''); a = S$(e.amount); }
        else if (e.type === 'release') { t = 'Liberado · ' + esc(e.label || ''); a = S$(e.amount); }
        else if (e.type === 'void') { t = 'Anulación' + (e.label ? ' · ' + esc(e.label) : ''); }
        else { t = esc(e.concept || 'Ajuste'); a = (e.amount < 0 ? '' : '+') + S$(e.amount); cls = e.amount < 0 ? 'minus' : 'plus'; }
        const can = !off && e.type !== 'void' && e.type !== 'release';
        return `<li class="${off ? 'off' : ''}"><span class="t">${t}${off ? '<span class="chip">Anulado</span>' : ''}</span>
          <span class="a ${off ? '' : cls}">${a}</span><span class="s">${stamp(e.ts)}${e.auto ? ' · automático' : ''}</span>
          ${can ? `<span class="acts"><button class="link" type="button" data-act="void" data-ref="${esc(e.id)}">Anular</button></span>` : ''}</li>`;
      }).join('');
      return `${head('Movimientos')}
        <p class="cap">En mano ${S$(acc.cash)} · apartado ${S$(acc.reservedTotal)} · disponible ${S$(acc.free)}</p>
        <details><summary>Mi dinero real no coincide</summary>
          <form data-form="adjust" novalidate>
            ${moneyField('adj-target', '¿Cuánto tienes en realidad?', acc.cash, { help: 'Se registra la diferencia como corrección.' })}
            <p class="err" role="alert"></p>
            <button class="btn" type="submit">Corregir</button>
          </form></details>
        ${rows ? `<ul class="list">${rows}</ul>` : '<p class="none">Sin movimientos.</p>'}`;
    },

    backup() {
      return `${head('Respaldo', true)}
        <div class="stack">
          <p class="cap">Tus datos viven solo en este teléfono. Guarda una copia.</p>
          <textarea id="bk-out" readonly aria-label="Respaldo">${esc(JSON.stringify(state))}</textarea>
          <div class="acts">
            <button class="btn sm" type="button" data-act="bk-copy">Copiar</button>
            ${HOSTED ? '<button class="btn sm" type="button" data-act="bk-download">Descargar archivo</button>' : ''}
          </div>
          <p class="sub">Restaurar</p>
          <label class="field"><span>Archivo de respaldo</span><input type="file" id="bk-file" accept=".json,application/json,text/plain"></label>
          <label class="field"><span>o pega el texto</span><textarea id="bk-in" spellcheck="false" autocomplete="off"></textarea></label>
          <p class="err" role="alert"></p>
          <button class="btn danger" type="button" data-act="bk-restore">Reemplazar mis datos</button>
        </div>`;
    },
  };

  function cfgOb() {
    const acc = Core.account(state, today()), day = today();
    const rows = state.obligations.slice().sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0)).map(o => {
      const b = acc.by.get(o.id), d = Core.diffDays(o.due, day);
      const st = b.pending <= 0 ? '<span class="tag k-keep">Pagado</span>' : o.status === 'pausa' ? '<span class="tag">En pausa</span>'
        : `<span class="tag${d <= 1 ? ' k-pay' : ''}">${when(d, o.due)}</span>`;
      return `<li><button class="rowb" type="button" data-act="ob-edit" data-ob="${esc(o.id)}">
        <span class="t">${esc(o.name)}</span><span class="a">${S$(b.pending)}${b.reserved > 0 ? `<small>apartado ${S$(b.reserved)}</small>` : ''}</span>
        <span class="tags">${st}<span class="tag ${SEV_K[o.sev]}">${SEV_SHORT[o.sev]}</span>${impactTags(o).replace('<span class="tag k-pay">Crítica</span>', '')}</span></button></li>`;
    }).join('');
    return `${rows ? `<ul class="list">${rows}</ul>` : '<p class="none">Sin pagos todavía.</p>'}
      <button class="btn primary" type="button" data-act="ob-new">Nuevo pago</button>`;
  }

  function cfgIn() {
    const acc = Core.account(state, today()), S = state.settings;
    const fut = state.future.slice().sort((a, b) => (a.date < b.date ? -1 : 1)).map(f => `<li>
      <span class="t">${esc(f.concept || 'Ingreso')}${f.received ? '<span class="chip k-keep">Recibido</span>' : ''}</span>
      <span class="a">${S$(f.amount)}</span><span class="s">${dayLabel(f.date)}</span>
      ${f.received ? '' : `<span class="acts"><button class="link" type="button" data-act="fut-received" data-fid="${esc(f.id)}">Ya llegó</button>
        <button class="link" type="button" data-act="fut-delete" data-fid="${esc(f.id)}">Quitar</button></span>`}</li>`).join('');
    return `<form data-form="settings" novalidate>
        ${moneyField('st-daily', 'Ingreso diario esperado', S.daily, { help: 'Solo para proyectar y para preguntarte cada día.' })}
        <div class="two">
          ${moneyField('st-opening', 'Saldo inicial', acc.opening)}
          ${moneyField('st-safety', 'Reserva de seguridad', S.safety)}
        </div>
        <p class="err" role="alert"></p>
        <button class="btn primary" type="submit">Guardar</button>
      </form>
      <p class="sub">Ingresos que van a llegar</p>
      ${fut ? `<ul class="list">${fut}</ul>` : ''}
      <form data-form="future" novalidate>
        <div class="two">${moneyField('fu-amount', 'Cantidad', null)}
          <label class="field"><span>Llega el</span><input type="date" id="fu-date" name="date" value="${Core.addDays(today(), 1)}"></label></div>
        <label class="field"><span>Concepto</span><input type="text" id="fu-concept" name="concept" maxlength="80" autocomplete="off" placeholder="Cobro, sueldo, depósito"></label>
        <p class="err" role="alert"></p>
        <button class="btn" type="submit">Agregar</button>
      </form>`;
  }

  function cfgAj() {
    const S = state.settings, N = S.notif;
    let zones = [];
    try { zones = Intl.supportedValuesOf('timeZone'); } catch (e) { zones = []; }
    if (!zones.includes(S.tz)) zones.unshift(S.tz);
    const hours = Array.from({ length: 24 }, (_, h) => `<option value="${h}"${h === N.hour ? ' selected' : ''}>${String(h).padStart(2, '0')}:00</option>`).join('');
    const tg = (id, on, title, sub, extra) => `<label class="toggle"><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}
      <input class="sw" type="checkbox" role="switch" id="nt-${id}" data-notif="${id}"${on ? ' checked' : ''}>${extra || ''}</label>`;
    const phone = Phone.status();
    return `<p class="sub" style="border:0;padding-top:0">Avisos</p>
      <div class="toggles">
        ${tg('income', N.income, '¿Hoy recibiste tu ingreso?', S.daily ? `Te pregunto por ${S$(S.daily)} si no registraste nada` : 'Primero pon tu ingreso diario en Ingresos',
          `<span class="opt">A partir de las <select id="nt-hour" data-notif-v="hour" aria-label="Hora">${hours}</select></span>`)}
        ${tg('due', N.due, 'Pagos por vencer', null,
          `<span class="opt"><select id="nt-days" data-notif-v="dueDays" aria-label="Días antes">${[0, 1, 2, 3, 5, 7].map(d => `<option value="${d}"${d === N.dueDays ? ' selected' : ''}>${d === 0 ? 'El mismo día' : d === 1 ? '1 día antes' : d + ' días antes'}</option>`).join('')}</select></span>`)}
        ${tg('expected', N.expected, '¿Llegó un ingreso esperado?', 'El día que debía llegar')}
        ${tg('backup', N.backup, 'Recordar respaldo', 'Cada 2 semanas')}
        ${tg('phone', N.phone && phone.granted, 'En el teléfono', phone.note)}
      </div>
      ${N.phone && phone.granted ? '<button class="btn sm" type="button" data-act="phone-test">Probar notificación</button>' : ''}
      <p class="sub">Reglas</p>
      <form data-form="rules" novalidate>
        <div class="two">
          <label class="field"><span>Pagar si faltan</span><input type="number" inputmode="numeric" id="st-pay" name="payDays" min="0" max="30" value="${S.payDays}"><small>días o menos</small></label>
          <label class="field"><span>Apartar si faltan</span><input type="number" inputmode="numeric" id="st-hor" name="horizon" min="0" max="365" value="${S.horizon}"><small>días o menos</small></label>
        </div>
        <label class="field"><span>Zona horaria</span><select id="st-tz" name="tz">${zones.map(z => `<option${z === S.tz ? ' selected' : ''}>${esc(z)}</option>`).join('')}</select></label>
        <p class="err" role="alert"></p>
        <button class="btn primary" type="submit">Guardar</button>
      </form>
      <details><summary>Cómo decide QUBO</summary><ol class="rules">
        <li>Solo reparte dinero real: en mano, menos apartado, menos tu reserva de seguridad.</li>
        <li>Lo crítico (corte, desalojo, embargo) siempre va primero.</li>
        <li>Lo demás se ordena por puntaje: consecuencia × 2.5 + desarrollo personal × 1.15 + relaciones × 1.1 + productividad × 1.05 + rentabilidad × 1 + prioridad. Lo personal va un poco arriba del dinero.</li>
        <li>Rentabilidad: cuántas veces regresa lo que pagas. $100 que deja $3,000 vale 4.9 de 5; $800 que deja $1,500 vale 1.5.</li>
        <li>Proyecta tus ingresos día por día; lo que no alcanza a cubrirse a tiempo se aparta desde hoy.</li>
        <li>PAGAR cuando falta poco para vencer y alcanza; si no, RESERVAR.</li>
      </ol></details>
      <div class="acts">
        <button class="btn sm" type="button" data-act="open-backup">Respaldo</button>
        <button class="btn sm danger" type="button" data-act="reset">Borrar todo</button>
      </div>`;
  }

  /* ---------- Notificaciones del teléfono ----------
     Solo en la app instalada (versión publicada). Mientras la app está abierta o en segundo plano reciente se
     revisa cada minuto; con la app cerrada, Android puede despertarla unas veces al día (sincronización periódica).
     iPhone no despierta apps web cerradas sin un servidor de notificaciones. */
  const Phone = (() => {
    const can = HOSTED && 'Notification' in window && 'serviceWorker' in navigator && 'caches' in window;
    const DATA = 'qubo-data';
    async function cachePut(name, obj) { const c = await caches.open(DATA); await c.put(name, new Response(JSON.stringify(obj), { headers: { 'content-type': 'application/json' } })); }
    async function cacheGet(name) { try { const r = await (await caches.open(DATA)).match(name); return r ? r.json() : null; } catch (e) { return null; } }
    function schedule() {
      const S = state.settings, day = today(), acc = Core.account(state, day);
      return {
        tz: S.tz, notif: S.notif, daily: S.daily, incomeDay: acc.incomeToday > 0 ? day : '', dismissed: state.dismissed,
        dues: state.obligations.filter(o => o.status === 'activa' && acc.by.get(o.id).pending > 0)
          .map(o => ({ key: `due:${o.id}:${o.due}`, name: o.name, due: o.due, pending: acc.by.get(o.id).pending })),
        expected: state.future.filter(f => !f.received).map(f => ({ key: 'fi:' + f.id, concept: f.concept, amount: f.amount, date: f.date })),
      };
    }
    let lastSched = '';
    return {
      get can() { return can; },
      status() {
        if (!can) return { granted: false, note: HOSTED ? 'Este navegador no las permite. Instala QUBO en tu pantalla de inicio.' : 'Disponible en la app instalada en tu teléfono.' };
        if (Notification.permission === 'denied') return { granted: false, note: 'Bloqueadas. Actívalas en los ajustes del teléfono.' };
        return { granted: Notification.permission === 'granted', note: 'Aunque no tengas QUBO abierto, cuando el teléfono lo permita' };
      },
      async enable() {
        if (!can) return 'unsupported';
        try { return await Notification.requestPermission(); } catch (e) { return 'denied'; }
      },
      // Guarda lo que el service worker necesita para avisar con la app cerrada y le pide revisar.
      sync(notes) {
        if (!can || !state.settings.notif.phone || Notification.permission !== 'granted') return;
        const sched = schedule(), txt = JSON.stringify(sched);
        if (txt !== lastSched) { lastSched = txt; cachePut('sched.json', sched).catch(() => {}); }
        navigator.serviceWorker.ready.then(reg => {
          if (reg.periodicSync && navigator.permissions) {
            navigator.permissions.query({ name: 'periodic-background-sync' })
              .then(p => { if (p.state === 'granted') return reg.periodicSync.register('qubo-avisos', { minInterval: 3 * 3600 * 1000 }); })
              .catch(() => {});
          }
        }).catch(() => {});
      },
      check() {
        if (!can || !state.settings.notif.phone || Notification.permission !== 'granted') return;
        navigator.serviceWorker.ready.then(reg => reg.active && reg.active.postMessage({ type: 'qubo-check' })).catch(() => {});
      },
      async test() {
        const reg = await navigator.serviceWorker.ready;
        await reg.showNotification('QUBO', { body: 'Así te llegarán los avisos.', tag: 'qubo-prueba', icon: 'icon-192.png', badge: 'icon-192.png' });
      },
      cacheGet,
    };
  })();

  /* ---------- Avisos breves ---------- */

  function toast(msg, undo) {
    toastEl.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button type="button" data-act="undo">Deshacer</button>' : ''}`;
    undoFn = undo || null;
    (sheet.open ? sheet : document.body).appendChild(toastEl);
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; undoFn = null; }, undo ? 7000 : 3200);
  }
  // Las acciones que destruyen piden un segundo toque (aquí no existen los diálogos del navegador).
  function armed(el) {
    if (el.dataset.armed) return true;
    el.dataset.armed = '1'; el.dataset.label = el.textContent; el.textContent = '¿Seguro? Toca otra vez';
    setTimeout(() => { if (el.isConnected && el.dataset.armed) { delete el.dataset.armed; el.textContent = el.dataset.label; } }, 3500);
    return false;
  }
  const setErr = (form, msg) => { const e = $('.err', form) || (form.nextElementSibling && form.nextElementSibling.classList.contains('err') ? form.nextElementSibling : null); if (e) e.textContent = msg || ''; return false; };
  const cents = (form, name) => Core.parseMoney(form.elements[name].value);
  // Campo de dinero opcional: vacío vale el valor por omisión; inválido devuelve NaN.
  const centsOr = (form, name, fallback) => { const v = form.elements[name].value.trim(); if (!v) return fallback; const c = Core.parseMoney(v); return c == null ? NaN : c; };
  // El id viene de quien llama: el mismo toque repetido no registra dos ingresos.
  function saveIncome(amount, concept, id) {
    const res = commit((s, day, ts) => Core.ops.income(s, { id, amount, concept, ts }));
    if (res.ok) toast(`Ingreso de ${S$(amount)} guardado`, () => undoEntry(id));
    return res.dup ? { ok: true } : res;
  }

  /* ---------- Acciones ---------- */

  const ACT = {
    'open-income'() { openSheet('income', { id: Core.uid() }); },
    'open-config'() { openSheet('config', { tab: 'ob' }); },
    'open-history'() { openSheet('history'); },
    'open-backup'() { openSheet('backup', { back: 'aj' }); },
    'tab'(el) { cur.params.tab = el.dataset.tab; drawSheet(); },
    'close'() { closeSheet(); },
    'back'() {
      if (cur.name === 'move' && cur.params.back) return openSheet('ob', { id: cur.params.ob, entry: Core.uid() });
      openSheet('config', { tab: cur.params.back || 'ob' });
    },
    'refresh'() {
      state = Core.normalize(Store.read()) || state;
      askOther = false; render(); window.scrollTo({ top: 0, behavior: 'smooth' });
      toast('Estado al día');
    },
    'ask-yes'(el) { askOther = false; saveIncome(Number(el.dataset.amount), 'Ingreso del día', `ask:${el.dataset.key}:${el.dataset.rev}`); },
    'ask-other'() { askOther = true; render(); const i = $('#ask-amount'); if (i) i.focus(); },
    'dismiss'(el) {
      askOther = false;
      commit((s, day) => Core.ops.dismiss(s, { key: el.dataset.key }, day));
    },
    'move'(el) {
      openSheet('move', { kind: el.dataset.kind, ob: el.dataset.ob, id: el.dataset.key || Core.uid(),
        amount: el.dataset.amount ? Number(el.dataset.amount) : null, back: el.dataset.back || '' });
    },
    'ob-new'() { openSheet('ob', { id: null, newId: Core.uid(), entry: Core.uid() }); },
    'ob-edit'(el) { openSheet('ob', { id: el.dataset.ob, entry: Core.uid() }); },
    'ob-delete'(el) {
      if (!armed(el)) return;
      const res = commit((s, day, ts) => Core.ops.deleteObligation(s, { id: Core.uid(), ob: el.dataset.ob, ts }, day));
      openSheet('config', { tab: 'ob' });
      toast(res.ok ? 'Eliminado' : res.msg);
    },
    'fut-received'(el) {
      const fid = el.dataset.fid;
      const res = commit((s, day, ts) => Core.ops.receiveFuture(s, { fid, ts }));
      if (cur) drawSheet();
      toast(res.ok ? 'Ingreso sumado a tu saldo' : res.msg, res.ok ? () => { undoEntry(res.id); if (cur) drawSheet(); } : null);
    },
    'fut-delete'(el) {
      if (!armed(el)) return;
      const res = commit(s => Core.ops.deleteFuture(s, { fid: el.dataset.fid }));
      drawSheet(); if (!res.ok) toast(res.msg);
    },
    'void'(el) {
      if (!armed(el)) return;
      const res = undoEntry(el.dataset.ref);
      drawSheet(); toast(res.ok ? 'Anulado' : res.msg);
    },
    'undo'() { const fn = undoFn; undoFn = null; toastEl.hidden = true; if (fn) { fn(); toast('Deshecho'); } },
    'demo-clear'(el) {
      if (!armed(el)) return;
      Store.write(Object.assign(Core.blank(state.settings.tz), { rev: state.rev + 1 }));
      state = Core.normalize(Store.read()); render();
      openSheet('config', { tab: 'in' });
    },
    'reset'(el) {
      if (!armed(el)) return;
      Store.write(Object.assign(Core.blank(state.settings.tz), { rev: state.rev + 1 }));
      state = Core.normalize(Store.read()); render(); closeSheet(); toast('Datos borrados');
    },
    'phone-test'() { Phone.test().then(() => toast('Notificación enviada'), () => toast('No se pudo mostrar')); },
    'bk-copy'() {
      const ta = $('#bk-out', sheet);
      const done = () => { commit((s, day, ts) => Core.ops.markBackup(s, { ts })); toast('Respaldo copiado'); };
      const fallback = () => { ta.focus(); ta.select(); toast('Texto seleccionado: cópialo'); };
      try { navigator.clipboard.writeText(ta.value).then(done, fallback); } catch (e) { fallback(); }
    },
    /*SOLO-HOSTINGER*/
    'bk-download'() {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(state)], { type: 'application/json' }));
      a.download = `qubo-respaldo-${today()}.json`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      commit((s, day, ts) => Core.ops.markBackup(s, { ts }));
    },
    /*FIN-SOLO-HOSTINGER*/
    'bk-restore'(el) {
      const box = el.closest('.stack');
      let parsed = null;
      try { parsed = Core.normalize(JSON.parse($('#bk-in', sheet).value)); } catch (e) { parsed = null; }
      if (!parsed) return setErr(box, 'Ese texto no es un respaldo de QUBO.');
      setErr(box, '');
      if (!armed(el)) return;
      parsed.rev = Math.max(parsed.rev, state.rev) + 1;
      Store.write(parsed); state = Core.normalize(Store.read()) || parsed;
      render(); closeSheet(); toast('Respaldo restaurado');
    },
  };

  const FORMS = {
    income(f) {
      const amount = cents(f, 'amount');
      if (amount == null || amount <= 0) return setErr(f, 'Escribe la cantidad, por ejemplo 1250.50');
      const res = saveIncome(amount, f.elements.concept.value, cur.params.id);
      if (!res.ok) return setErr(f, res.msg);
      closeSheet();
      const el = $('#plan'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    ask(f) {
      const amount = cents(f, 'amount');
      if (amount == null || amount <= 0) return setErr(f, 'Escribe la cantidad.');
      askOther = false;
      saveIncome(amount, 'Ingreso del día', `ask:in:${today()}:otra:${state.rev}`);
    },
    move(f) {
      const q = cur.params, amount = cents(f, 'mv-amount');
      if (amount == null || amount <= 0) return setErr(f, 'Escribe una cantidad mayor a cero.');
      const res = commit((s, day, ts) => Core.ops[q.kind](s, { id: q.id, ob: q.ob, amount, ts }, day));
      if (!res.ok && !res.dup) return setErr(f, res.msg);
      if (q.back) openSheet('ob', { id: q.ob, entry: Core.uid() }); else closeSheet();
      const done = { pay: 'Pagado', reserve: 'Apartado', release: 'Liberado' }[q.kind];
      if (res.ok) toast(`${done}: ${S$(amount)}`, q.kind === 'release' ? null : () => { undoEntry(q.id); if (cur) drawSheet(); });
    },
    ob(f) {
      const q = cur.params, E = f.elements;
      // Si no tocaste "Pendiente" al editar, se recalcula a partir del monto y de lo ya pagado.
      const pEl = E['ob-pending'], untouched = q.id && pEl.value === pEl.defaultValue;
      const amount = cents(f, 'ob-amount'), pending = untouched ? null : centsOr(f, 'ob-pending', null);
      const min = centsOr(f, 'ob-min', 0), ret = centsOr(f, 'ob-ret', 0);
      if (amount == null) return setErr(f, 'Escribe el monto.');
      if ([pending, min, ret].some(Number.isNaN)) return setErr(f, 'Revisa los montos: usa números como 1250.50');
      const res = commit((s, day, ts) => Core.ops.saveObligation(s, {
        id: q.id, newId: q.newId, entry: q.entry, ts, name: E.name.value, amount, pending, due: E.due.value, sev: E.sev.value,
        prio: Number(E.prio.value), partial: E.partial.checked, min, dest: E.dest.value, status: E.status.value,
        ret, dev: Number(E.dev.value), rel: Number(E.rel.value), prod: Number(E.prod.value) }, day));
      if (!res.ok && !res.dup) return setErr(f, res.msg);
      openSheet('config', { tab: 'ob' }); toast('Guardado');
    },
    settings(f) {
      const S = state.settings, opening = cents(f, 'st-opening'), safety = cents(f, 'st-safety'), daily = cents(f, 'st-daily');
      if (opening == null || safety == null || daily == null) return setErr(f, 'Revisa los montos (0 si no aplica).');
      const res = commit((s, day, ts) => Core.ops.saveSettings(s, { id: Core.uid(), ts, opening, safety, daily, payDays: S.payDays, horizon: S.horizon, tz: S.tz }, day));
      if (!res.ok) return setErr(f, res.msg);
      drawSheet(); toast('Guardado');
    },
    rules(f) {
      const E = f.elements, S = state.settings, opening = Core.account(state, today()).opening;
      const res = commit((s, day, ts) => Core.ops.saveSettings(s, { id: Core.uid(), ts, opening, safety: S.safety, daily: S.daily,
        payDays: Number(E.payDays.value), horizon: Number(E.horizon.value), tz: E.tz.value }, day));
      if (!res.ok) return setErr(f, res.msg);
      drawSheet(); toast('Guardado');
    },
    future(f) {
      const amount = cents(f, 'fu-amount');
      if (amount == null || amount <= 0) return setErr(f, 'Escribe la cantidad.');
      const res = commit((s, day) => Core.ops.addFuture(s, { id: Core.uid(), amount, date: f.elements.date.value, concept: f.elements.concept.value }, day));
      if (!res.ok) return setErr(f, res.msg);
      drawSheet(); toast('Agregado');
    },
    adjust(f) {
      const target = cents(f, 'adj-target');
      if (target == null) return setErr(f, 'Escribe cuánto tienes.');
      const res = commit((s, day, ts) => Core.ops.adjustCash(s, { id: Core.uid(), target, ts }, day));
      if (!res.ok) return setErr(f, res.msg);
      drawSheet(); toast('Saldo corregido');
    },
  };

  async function setNotif(el) {
    const k = el.dataset.notif;
    if (k === 'phone' && el.checked) {
      const p = await Phone.enable();
      if (p !== 'granted') {
        el.checked = false;
        toast(p === 'unsupported' ? 'Instala QUBO en tu pantalla de inicio para activarlas' : 'Permiso negado en el teléfono');
        return;
      }
    }
    commit(s => Core.ops.saveNotif(s, { [k]: el.checked }));
    drawSheet(); toast(el.checked ? 'Aviso activado' : 'Aviso desactivado');
    if (k === 'phone' && el.checked) Phone.test().catch(() => {});
  }

  document.addEventListener('click', e => {
    const el = e.target.closest('[data-act]');
    if (el && ACT[el.dataset.act]) ACT[el.dataset.act](el);
  });
  document.addEventListener('submit', e => {
    e.preventDefault();
    const f = e.target, h = FORMS[f.dataset.form];
    if (!h || f.dataset.busy) return;
    f.dataset.busy = '1';                       // un envío a la vez: el doble toque no pasa de aquí
    try { h(f); } finally { delete f.dataset.busy; }
  });
  document.addEventListener('change', e => {
    const t = e.target;
    if (t.id === 'ob-partial') $('#ob-min-wrap', sheet).hidden = !t.checked;
    if (t.dataset.notif) setNotif(t);
    if (t.dataset.notifV) { commit(s => Core.ops.saveNotif(s, { [t.dataset.notifV]: Number(t.value) })); drawSheet(); toast('Guardado'); }
    if (t.id === 'bk-file' && t.files[0]) {
      const r = new FileReader();
      r.onload = () => { const ta = $('#bk-in', sheet); if (ta) ta.value = String(r.result || ''); };
      r.readAsText(t.files[0]);
    }
  });

  /* ---------- Mantenerse al día ---------- */

  const resync = () => { state = Core.normalize(Store.read()) || state; render(); };
  Store.onExternalChange(() => { resync(); if (cur && (cur.name === 'config' || cur.name === 'history')) drawSheet(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !cur) resync(); });
  // Cada minuto: si cambió el día o llegó la hora de un aviso, se vuelve a dibujar; en segundo plano, el teléfono avisa.
  let lastKeys = '';
  setInterval(() => {
    const keys = Core.notices(state, new Date()).map(n => n.key).join();
    if (lastPlan && (today() !== lastPlan.today || keys !== lastKeys) && !cur && !askOther) render();
    lastKeys = keys;
    if (document.hidden) Phone.check();
  }, 60000);

  // Al tocar una notificación se abre la app en la acción correspondiente.
  function route() {
    const h = location.hash.replace('#', '');
    if (!h) return;
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* sin historial */ }
    if (h === 'ingreso') openSheet('income', { id: Core.uid(), amount: state.settings.daily || null });
    else if (h === 'avisos' || h === 'pagos') { const el = $(h === 'pagos' ? '#plan' : '#avisos'); if (el) el.scrollIntoView({ block: 'start' }); }
  }
  window.addEventListener('hashchange', route);

  if (HOSTED && 'serviceWorker' in navigator && location.protocol === 'https:') {
    window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => {}); });
    navigator.serviceWorker.addEventListener('message', e => { if (e.data && e.data.type === 'qubo-open') { location.hash = e.data.hash; } });
  }

  render();
  lastKeys = Core.notices(state, new Date()).map(n => n.key).join();
  route();
})();
