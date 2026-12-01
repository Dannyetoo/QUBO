// Recorrido de humo por la interfaz (requiere Playwright). node test/ui.smoke.js <carpeta-capturas>
let pw; try { pw = require('playwright'); } catch (e) { pw = require('/opt/npm-tools/node_modules/playwright'); }
const { chromium } = pw;
const path = require('path'), fs = require('fs'), assert = require('assert');
const out = process.argv[2] || '.';
const PAGE = 'file://' + path.resolve(__dirname, '../dist/hostinger/index.html');
const NIGHT = new Date('2026-12-02T02:30:00Z');      // 1 dic, 20:30 en Ciudad de México
const MORNING = new Date('2026-12-01T16:00:00Z');    // 1 dic, 10:00

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  async function open(opts) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, timezoneId: 'America/Mexico_City', locale: 'es-MX', colorScheme: opts.dark ? 'dark' : 'light' });
    const page = await ctx.newPage();
    page.on('console', m => { if (m.type() === 'error' && !/fonts\.g|ERR_|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    page.on('pageerror', e => errors.push(String(e)));
    await page.clock.setFixedTime(opts.time);
    if (opts.data) await page.addInitScript(d => { if (!localStorage.getItem('qubo.v1')) localStorage.setItem('qubo.v1', d); }, opts.data);
    await page.goto(PAGE);
    return page;
  }
  const noOverflow = async (page, tag) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'desborde horizontal: ' + tag);
  const shot = async (page, name, full) => { await page.waitForTimeout(350); await page.screenshot({ path: path.join(out, name + '.png'), fullPage: !!full }); };
  const txt = (page, sel) => page.locator(sel).first().innerText();

  // 1) Ejemplo de noche: aparece la pregunta del ingreso del día
  let page = await open({ time: NIGHT });
  assert.strictEqual(await txt(page, '.big'), '$3,200.00');
  assert.ok((await txt(page, '#ask')).includes('¿Hoy recibiste $900?'));
  await noOverflow(page, 'inicio'); await shot(page, '1-inicio', true);
  // "Sí" registra una sola vez y la pregunta desaparece
  await page.click('[data-act="ask-yes"]');
  assert.strictEqual(await page.locator('#ask').count(), 0);
  assert.strictEqual(await txt(page, '.big'), '$4,100.00');
  await page.click('#toast [data-act="undo"]');
  assert.strictEqual(await txt(page, '.big'), '$3,200.00');
  assert.strictEqual(await page.locator('#ask').count(), 1);
  // Otra cantidad
  await page.click('[data-act="ask-other"]'); await page.fill('#ask-amount', '1,250.50'); await page.click('#ask button[type="submit"]');
  assert.strictEqual(await txt(page, '.big'), '$4,450.50');
  await shot(page, '2-tras-ingreso', true);

  // Pagar desde el reparto
  await page.click('.cube.k-pay [data-act="move"]'); await shot(page, '3-pagar');
  await page.click('#sheet button[type="submit"]');
  await page.click('.cube.k-res [data-act="move"]'); await page.click('#sheet button[type="submit"]');
  await noOverflow(page, 'reparto');

  // Nuevo pago con rentabilidad y desarrollo
  await page.click('[data-act="open-config"]'); await shot(page, '4-pagos');
  await page.click('#sheet [data-act="ob-new"]');
  await page.fill('#ob-name', 'Curso de ventas'); await page.fill('#ob-amount', '500'); await page.fill('#ob-ret', '4000');
  await page.click('#sheet .seg label:has(input[name="sev"][value="baja"])');
  await page.click('#sheet .seg label:has(input[name="dev"][value="3"])');
  await page.click('#sheet .seg label:has(input[name="rel"][value="2"])');
  await page.click('#sheet .seg label:has(input[name="prod"][value="5"])');
  await shot(page, '5-nuevo-pago');
  await page.click('#sheet form[data-form="ob"] button[type="submit"]');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('qubo.v1')).obligations.find(o => o.name === 'Curso de ventas'));
  assert.deepStrictEqual([saved.amount, saved.ret, saved.dev, saved.rel, saved.prod, saved.sev], [50000, 400000, 3, 2, 5, 'baja']);
  await page.click('#sheet [data-act="ob-edit"]:has-text("Curso de ventas")'); await shot(page, '5b-editar-curso');
  await page.click('#sheet [data-act="back"]');

  // Ajustes: avisos
  await page.click('#sheet [data-tab="aj"]'); await shot(page, '6-ajustes', false);
  await page.click('#sheet label.toggle:has(#nt-income)');
  assert.strictEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('qubo.v1')).settings.notif.income), false);
  await page.selectOption('#nt-days', '3');
  assert.strictEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('qubo.v1')).settings.notif.dueDays), 3);
  await page.click('#sheet label.toggle:has(#nt-phone)'); await page.waitForTimeout(600);   // sin permiso: se queda apagado y explica
  assert.strictEqual(await page.isChecked('#nt-phone'), false);
  await page.click('#sheet [data-act="close"]');
  await noOverflow(page, 'final'); await shot(page, '7-final', true);
  await page.setViewportSize({ width: 320, height: 640 }); await noOverflow(page, '320');

  // 2) Tus datos de la versión anterior abren igual, en la mañana (sin pregunta todavía)
  const old = fs.readFileSync(path.join(__dirname, 'fixture-v1.json'), 'utf8');
  page = await open({ time: MORNING, data: old, dark: true });
  const expect = await page.evaluate(() => JSON.parse(localStorage.getItem('qubo.v1')).ledger.length);
  assert.strictEqual(expect, JSON.parse(old).ledger.length);
  assert.strictEqual(await page.locator('.banner').count(), 0);
  assert.strictEqual(await page.locator('#ask').count(), 0);
  assert.notStrictEqual(await txt(page, '.big'), '$3,200.00');
  await noOverflow(page, 'datos viejos'); await shot(page, '8-oscuro-datos-viejos', true);
  await page.click('[data-act="open-config"]'); await page.click('#sheet [data-act="ob-edit"] >> nth=0'); await shot(page, '9-editar-oscuro');

  assert.deepStrictEqual(errors, []);
  console.log('recorrido de interfaz correcto');
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
