// End-to-end test of the built course site against a real Exosphere Workspace, as a test account (README.md here).
// Prints one PASS/FAIL line per step and exits non-zero if any fails.
//   signed-out       nobody signed in: "kept in this browser only", nothing sent to Exosphere Workspace while the
//                    course loads, an edit survives a reload, no Data8 folder appears
//   web-sign-in      sign in through the popup and allow the Data8 folder; small course files are copied, large ones not.
//                    Before the permission popup the course names the address it will show, and offers Sign out
//   edit-save        an edit saved in lab01 lands in Data8/lab/lab01/lab01.ipynb
//   large-file       a large course file is listed and read from the course site; deleting it is refused
//   python-drive     the xeus kernel reads the large file and a copied one, and writes a file into the Data8 folder
//   reload           the same browser starts on the Data8 folder by itself
//   sign-out-in      sign out; a sign-in popup closed unfinished says so; the next one shows the account picker and
//                    stays open untouched (IDLE_MS, default 60 s) with nothing signed in; picking the account signs in
//   unconfirmed      an account that must still confirm its email (its whoami, as the course sees it) is told what to
//                    do at Exosphere Workspace and signed out again, before any file call
//   second-browser   another browser profile, same account: one click, and the edit is there
// Env: SITE (the built site, default http://127.0.0.1:4180), GUI (https://ws.exosphere.app), SESSION_FILE (a
// session token of the test account), OUT (screenshots), CHROME (Chromium's path), KEEP_DATA8=1 (don't delete the
// account's Data8 folder first). Needs playwright-core.
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';

const SITE = process.env.SITE || 'http://127.0.0.1:4180';
const GUI = process.env.GUI || 'https://ws.exosphere.app';
const OUT = process.env.OUT || '/out';
const token = readFileSync(process.env.SESSION_FILE || '/run/session', 'utf8').trim();
const NB = 'lab/lab01/lab01.ipynb';
const BIG = 'lab/lab01/harley.png';
const MARK = `exosphere-drive-check-${Date.now().toString(36)}`;
// Cloudflare's browser check turns away a "HeadlessChrome" user agent.
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const t0 = Date.now(), say = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
const scrub = (s) => String(s).replaceAll(token, '<token>').replaceAll(encodeURIComponent(token), '<token>')
  .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '<jwt>');
const results = {};
let shotPage = null;
const step = async (name, fn) => {
  try { results[name] = (await fn()) || 'PASS'; } catch (e) { results[name] = `FAIL (${scrub(e.message.split('\n')[0])})`; }
  if (results[name] !== 'PASS') await shotPage?.screenshot({ path: `${OUT}/fail-${name}.png` }).catch(() => {});
  say(`${name}: ${results[name]}`);
  return results[name] === 'PASS';
};
const poll = async (fn, ms, every = 500, label = '') => {
  const end = Date.now() + ms;
  for (;;) {
    let last = '';
    const v = await fn().catch((e) => { last = e.message.split('\n')[0]; return null; });
    if (v) return v;
    if (Date.now() > end) throw new Error(`${label} timed out after ${ms / 1000}s${last ? ` (last: ${scrub(last)})` : ''}`);
    await new Promise((r) => setTimeout(r, every));
  }
};

const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ['--no-sandbox'] });
const hosts = new Set();
async function newCtx() {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, userAgent: UA });
  ctx.on('request', (r) => { try { hosts.add(new URL(r.url()).host); } catch { /* data: and blob: */ } });
  // window.jupyterapp, for the checks: the site's jupyter-lite.json with exposeAppInBrowser, as the browser fetches it
  // (a context route also sees the service worker's fetches).
  await ctx.route(/\/jupyter-lite\.json(\?.*)?$/, async (route) => {
    const r = await route.fetch();
    let body = await r.text();
    try {
      const j = JSON.parse(body);
      if (j['jupyter-config-data']) { j['jupyter-config-data'].exposeAppInBrowser = true; body = JSON.stringify(j); }
    } catch { /* not JSON: as it came */ }
    await route.fulfill({ response: r, body });
  });
  return ctx;
}

/** A browser profile signed in to Exosphere Workspace (its own page, given the session token). */
async function signedInContext() {
  const ctx = await newCtx();
  const page = await ctx.newPage();
  await page.goto(`${GUI}/?auth_token=${encodeURIComponent(token)}`, { waitUntil: 'load', timeout: 300_000 })
    .catch((e) => { throw new Error(scrub(e.message)); });
  // A token in the URL asks "Continue as <user>?"; only then is the session stored, where the sign-in popup finds it.
  const cont = page.getByRole('button', { name: /^continue$/i }).first();
  await poll(async () => {
    if (await page.evaluate(() => !!window.is_auth?.() && !!window.user)) return true;
    if (await cont.isVisible().catch(() => false)) await cont.click().catch(() => {});
    return false;
  }, 300_000, 1000, 'signing in to the Workspace');
  return { ctx, page };
}

const status = (frame) => frame.evaluate(() => {
  const n = document.querySelector('.exosphere-drive-status');
  const b = n?.querySelector('.exosphere-drive-button');
  return n && { mode: n.dataset.mode, step: n.dataset.step, busy: n.dataset.busy === 'true', text: n.querySelector('.exosphere-drive-text')?.textContent,
    button: b?.hidden ? null : b?.textContent };
});
const waitStatus = (frame, ok, ms = 60_000) => poll(async () => { const s = await status(frame); return s && ok(s) && s; },
  ms, 500, 'status');
const appReady = (page) => page.waitForFunction(() => !!window.jupyterapp?.commands, null, { timeout: 120_000 });
const openNotebook = async (page, path) => {
  await appReady(page);
  await page.evaluate((p) => window.jupyterapp.commands.execute('docmanager:open', { path: p }), path);
  await page.locator('.jp-Notebook .jp-Cell').first().waitFor({ timeout: 60_000 });
  await page.locator('.jp-Dialog .jp-mod-accept').click({ timeout: 4_000 }).catch(() => {}); // a kernel picker
};
const notebookHas = (page, text) => page.evaluate((t) => {
  const w = window.jupyterapp.shell.currentWidget;
  return !!w?.content?.model && JSON.stringify(w.content.model.sharedModel.toJSON()).includes(t);
}, text);
const dialogs = (page) => page.evaluate(() => [...document.querySelectorAll('.jp-Dialog-header')].map((d) => d.textContent));
/** Adds a code cell at the end of the open notebook, types into it and saves with Ctrl+S. */
async function addCellAndSave(page, code) {
  const cells = page.locator('.jp-Notebook .jp-Cell');
  const n = await cells.count();
  await cells.nth(n - 1).locator('.jp-InputPrompt, .jp-MarkdownCell .jp-InputArea').first().click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('b');
  await poll(async () => (await cells.count()) === n + 1 || null, 10_000, 200, 'new cell');
  await cells.nth(n).locator('.cm-content').click();
  await page.keyboard.insertText(code);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+s');
  return n;
}
/** Clicks the course's button and returns the popup it opens. */
async function openPopup(ctx, page) {
  const button = page.locator('.exosphere-drive-button');
  await button.hover();
  const [popup] = await Promise.all([ctx.waitForEvent('page', { timeout: 60_000 }), button.click()]);
  await popup.waitForLoadState('load').catch(() => {});
  return popup;
}
const pickerShown = (popup) => poll(async () => popup.isClosed() ? 'closed'
  : (await popup.getByText(user, { exact: true }).first().isVisible().catch(() => false)) && 'picker', 30_000, 500, 'account picker');
const signOutShown = (page) => page.locator('.exosphere-drive-signout').isVisible();

/** Signs in from the course's top bar: the sign-in popup, then (a second click) the permission popup. */
async function signInOnSite(ctx, page) {
  const button = page.locator('.exosphere-drive-button');
  const popup = await openPopup(ctx, page);
  // The popup lists the accounts signed in in this browser, then may ask to confirm: pick ours, accept, until it closes.
  for (let i = 0; i < 60 && !popup.isClosed(); i++) {
    if (i === 5) await popup.screenshot({ path: `${OUT}/popup-sign-in.png` }).catch(() => {});
    const pick = popup.getByText(user, { exact: true }).first();
    const ok = popup.getByRole('button', { name: /^(continue|allow|sign in|yes)$/i }).first();
    if (await ok.isVisible().catch(() => false)) await ok.click().catch(() => {});
    else if (await pick.isVisible().catch(() => false)) await pick.click().catch(() => {});
    await new Promise((r) => setTimeout(r, 1000));
  }
  let s = await waitStatus(page, (s) => !s.busy && (s.mode === 'workspace' || s.step === 'needs-permission'), 120_000);
  if (s.mode !== 'workspace') {
    // The permission popup names the site by its address: the course says so first, and a wrong account can sign out.
    const host = new URL(SITE).host;
    if (!s.text.includes(`let ${host} (this course) use`)) throw new Error(`the status doesn't name ${host}: "${s.text}"`);
    if (!(await signOutShown(page))) throw new Error('no Sign out before the folder is allowed');
    const [p2] = await Promise.all([ctx.waitForEvent('page', { timeout: 60_000 }), button.click()]);
    await p2.waitForLoadState('load').catch(() => {});
    const allow = p2.locator('.perm-dialog-allow');
    await allow.waitFor({ timeout: 60_000 });
    await p2.screenshot({ path: `${OUT}/popup-permission.png` }).catch(() => {});
    say(`the permission popup asks: ${JSON.stringify((await p2.locator('body').innerText()).slice(0, 200))}`);
    await allow.click();
    s = await waitStatus(page, (s) => s.mode === 'workspace' && !s.busy, 300_000);
  }
  return s;
}

// The test account's own desktop session: reads its files to check what the course wrote.
const admin = await signedInContext();
const user = await admin.page.evaluate(() => puter.auth.getUser().then((u) => u.username));
const ROOT = `/${user}/Data8`;
const fsText = (p) => admin.page.evaluate((p) => puter.fs.read(p).then((b) => b.text()), p);
const fsExists = (p) => admin.page.evaluate((p) => puter.fs.stat(p).then(() => true, () => false), p);
if (process.env.KEEP_DATA8 !== '1' && await fsExists(ROOT)) {
  await admin.page.evaluate((p) => puter.fs.delete(p, { recursive: true }), ROOT);
}
say(`signed in to ${GUI} as ${user}; ${ROOT} exists: ${await fsExists(ROOT)}; marker ${MARK}`);

// -- signed out -------------------------------------------------------------------------------------------------
await step('signed-out', async () => {
  const ctx = await newCtx();
  const seen = [];
  ctx.on('request', (r) => seen.push(new URL(r.url()).host));
  const page = await ctx.newPage();
  shotPage = page;
  await page.goto(`${SITE}/lab/index.html`, { waitUntil: 'load' });
  const s = await waitStatus(page, (s) => s.mode === 'browser' && s.button);
  if (!/browser only/.test(s.text) || s.button !== 'Sign in to save your work') return `FAIL (status ${JSON.stringify(s)})`;
  await page.waitForTimeout(3000);
  const exo = [...new Set(seen.filter((h) => /exosphere\.app$/.test(h)))];
  if (exo.length) return `FAIL (loading the course contacted ${exo.join(', ')})`;
  await openNotebook(page, NB);
  await addCellAndSave(page, `# offline ${MARK}`);
  await page.waitForTimeout(1500);
  await page.reload({ waitUntil: 'load' });
  await waitStatus(page, (s) => s.mode === 'browser');
  await appReady(page);
  const kept = await page.evaluate(({ NB, MARK }) => window.jupyterapp.serviceManager.contents.get(NB, { content: true })
    .then((m) => JSON.stringify(m.content).includes(`offline ${MARK}`)), { NB, MARK });
  if (!kept) return 'FAIL (the edit is gone after a reload)';
  if (await fsExists(ROOT)) return `FAIL (${ROOT} appeared without signing in)`;
  await page.screenshot({ path: `${OUT}/signed-out.png` });
  await ctx.close();
});

// -- signed in on the course site --------------------------------------------------------------------------------
const main = await signedInContext();
const page = await main.ctx.newPage();
shotPage = page;
const ok = await step('web-sign-in', async () => {
  await page.goto(`${SITE}/lab/index.html`, { waitUntil: 'load' });
  const s0 = await waitStatus(page, (s) => s.mode === 'browser' && s.button);
  say(`web-sign-in: before: "${s0.text}" [${s0.button}]`);
  const s = await signInOnSite(main.ctx, page);
  say(`web-sign-in: after: "${s.text}"`);
  const record = JSON.parse(await fsText(`${ROOT}/.course-files.json`)).copied;
  const there = await Promise.all([`${ROOT}/README.md`, `${ROOT}/${NB}`, `${ROOT}/${BIG}`].map(fsExists));
  say(`web-sign-in: ${record.length} course files copied; README, lab01, harley.png there: ${there}`);
  if (!there[0] || !there[1]) return 'FAIL (course not copied)';
  if (there[2] || record.includes(BIG)) return `FAIL (${BIG} was copied)`;
  // Nothing of 1 MiB or more in the Data8 folder.
  const big = await admin.page.evaluate(async (root) => {
    const out = [];
    const walk = async (d) => { for (const i of await puter.fs.readdir(d)) { if (i.is_dir) await walk(i.path); else if (i.size >= 1 << 20) out.push(i.path); } };
    await walk(root);
    return out;
  }, ROOT);
  if (big.length) return `FAIL (large files copied: ${big.join(', ')})`;
  await page.screenshot({ path: `${OUT}/signed-in.png` });
});

ok && await step('edit-save', async () => {
  await openNotebook(page, NB);
  await addCellAndSave(page, `# signed in ${MARK}`);
  const text = await poll(async () => { const t = await fsText(`${ROOT}/${NB}`); return t.includes(`signed in ${MARK}`) && t; },
    30_000, 1000, 'saved notebook').catch(() => null);
  const d = await dialogs(page);
  if (d.length) return `FAIL (dialog: ${d.join(' | ')})`;
  if (!text) return `FAIL (${ROOT}/${NB} doesn't have the edit)`;
});

ok && await step('large-file', async () => {
  const r = await page.evaluate(async (BIG) => {
    const c = window.jupyterapp.serviceManager.contents;
    const dir = await c.get(BIG.slice(0, BIG.lastIndexOf('/')), { content: true });
    const listed = dir.content.some((i) => i.path === BIG);
    const m = await c.get(BIG, { content: true });
    const del = await c.delete(BIG).then(() => 'deleted', (e) => e.message);
    return { listed, size: m.size, format: m.format, del };
  }, BIG);
  say(`large-file: ${JSON.stringify(r)}`);
  if (!r.listed || !(r.size > 1 << 20) || r.format !== 'base64') return 'FAIL (not listed or not read)';
  if (!/comes with the course/.test(r.del)) return `FAIL (delete: ${r.del})`;
});

ok && await step('python-drive', async () => {
  const cells = page.locator('.jp-Notebook .jp-Cell');
  const i = await addCellAndSave(page,
    `import os\nprint('CWD', os.getcwd())\nprint('BIG', len(open('harley.png', 'rb').read()) > 1048576)\n` +
    `print('README', len(open('/drive/README.md').read()) > 0)\n` +
    `open('from-python.txt', 'w').write('py ${MARK}')\nprint('WROTE')`);
  await cells.nth(i).locator('.cm-content').click();
  await page.keyboard.press('Shift+Enter');
  const out = await poll(async () => {
    const t = await cells.nth(i).locator('.jp-OutputArea').innerText().catch(() => '');
    return /WROTE|Error/.test(t) && t;
  }, 300_000, 2000, 'python output');
  say(`python-drive: ${JSON.stringify(out.slice(0, 300))}`);
  if (!/BIG True/.test(out) || !/README True/.test(out) || !/WROTE/.test(out)) return 'FAIL (unexpected output)';
  const t = await poll(() => fsText(`${ROOT}/lab/lab01/from-python.txt`).then((t) => t.includes(MARK) && t), 30_000, 1000,
    'from-python.txt').catch(() => null);
  if (!t) return 'FAIL (from-python.txt is not in Data8/lab/lab01)';
});

ok && await step('reload', async () => {
  await page.reload({ waitUntil: 'load' });
  const s = await waitStatus(page, (s) => !s.busy && (s.mode === 'workspace' || (s.mode === 'browser' && s.button)), 120_000);
  if (s.mode !== 'workspace') return `FAIL (didn't start on the Data8 folder: "${s.text}")`;
});

ok && await step('sign-out-in', async () => {
  await page.locator('.exosphere-drive-signout').click();
  await waitStatus(page, (s) => s.mode === 'browser' && s.button === 'Sign in to save your work');
  if (await signOutShown(page)) return 'FAIL (Sign out still shown after signing out)';
  // A popup closed before an account is picked.
  const first = await openPopup(main.ctx, page);
  await pickerShown(first);
  await first.close();
  let s = await waitStatus(page, (s) => !s.busy);
  if (s.mode !== 'browser' || !/sign-in window closed before you finished/.test(s.text)) return `FAIL (after closing the popup: "${s.text}")`;
  // The next one shows the picker again and waits for it, however long.
  const popup = await openPopup(main.ctx, page);
  if (await pickerShown(popup) !== 'picker') return 'FAIL (the popup closed without showing the account picker)';
  const idle = Number(process.env.IDLE_MS || 60_000);
  await page.waitForTimeout(idle);
  if (popup.isClosed()) return `FAIL (the untouched popup closed within ${idle / 1000}s)`;
  s = await status(page);
  if (s.mode !== 'browser' || !s.busy || !/Signing in/.test(s.text)) return `FAIL (signed in without a pick: "${s.text}")`;
  await popup.getByText(user, { exact: true }).first().click();
  s = await waitStatus(page, (s) => s.mode === 'workspace' && !s.busy, 120_000);
  if (!s.text.includes(`(${user})`)) return `FAIL (signed in as someone else: "${s.text}")`;
});

ok && await step('unconfirmed', async () => {
  const b = await signedInContext();
  const p = await b.ctx.newPage();
  shotPage = p;
  // What a new account's whoami says until its email is confirmed, for the course's calls only (the popup's own
  // whoami stays real). Exosphere Workspace refuses such an account's file calls with 403. The course page's requests
  // reach the network through its service worker (JupyterLite's), which is where a route sees them.
  const fromCourse = (r) => {
    try { return r.frame().page() === p; } catch { return !!r.serviceWorker()?.url().startsWith(new URL(SITE).origin); }
  };
  const writes = [];
  await b.ctx.route(/\/whoami(\?.*)?$/, async (route) => {
    const r = await route.fetch();
    if (!fromCourse(route.request())) return route.fulfill({ response: r });
    const j = await r.json();
    await route.fulfill({ response: r, json: { ...j, requires_email_confirmation: true, email_confirmed: false } });
  });
  // The course's own file calls (the popup's desktop makes its own).
  b.ctx.on('request', (r) => {
    const u = new URL(r.url());
    if (fromCourse(r) && (/r2\.cloudflarestorage\.com$/.test(u.host) ||
      (/^api\./.test(u.host) && /^\/(stat|readdir|read|write|up|mkdir|batch|delete|move|copy)\b/.test(u.pathname)))) writes.push(u.pathname);
  });
  await p.goto(`${SITE}/lab/index.html`, { waitUntil: 'load' });
  await waitStatus(p, (s) => s.mode === 'browser' && s.button);
  const popup = await openPopup(b.ctx, p);
  await pickerShown(popup);
  await popup.getByText(user, { exact: true }).first().click();
  const s = await waitStatus(p, (s) => !s.busy, 120_000);
  say(`unconfirmed: "${s.text}"`);
  if (s.mode !== 'browser' || !/account isn't ready: confirm your email address at ws\.exosphere\.app/.test(s.text)) {
    return `FAIL (status: "${s.text}")`;
  }
  if (await signOutShown(p)) return 'FAIL (still signed in)';
  if (writes.length) return `FAIL (file calls to the Workspace: ${[...new Set(writes)].join(" ")})`;
  await b.ctx.close();
});

ok && await step('second-browser', async () => {
  const b = await signedInContext();
  const p = await b.ctx.newPage();
  shotPage = p;
  await p.goto(`${SITE}/lab/index.html`, { waitUntil: 'load' });
  await waitStatus(p, (s) => s.mode === 'browser' && s.button);
  await signInOnSite(b.ctx, p);
  await openNotebook(p, NB);
  const seen = await poll(() => notebookHas(p, `signed in ${MARK}`), 30_000, 1000, 'the edit').catch(() => false);
  await p.screenshot({ path: `${OUT}/second-browser.png` });
  if (!seen) return 'FAIL (the edit is not in the second profile)';
  await b.ctx.close();
});

say(`hosts contacted: ${[...hosts].sort().join(' ')}`);
for (const [k, v] of Object.entries(results)) console.log(`${v.startsWith('PASS') ? 'PASS' : 'FAIL'} ${k}${v === 'PASS' ? '' : `: ${v}`}`);
await browser.close();
process.exit(Object.values(results).every((v) => v === 'PASS') ? 0 : 1);
