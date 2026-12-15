// jupyterlite-exosphere-drive: the course works without an account (browser storage, JupyterLite's own), and a
// student who signs in to Exosphere Workspace keeps their work in their Workspace files, ~/Data8 (README.md here).
//
// Two plugins:
// - `:drive` replaces JupyterLite's default drive (`@jupyterlite/services-extension:default-drive`, disabled by
//   package.json) with a SwitchDrive: browser storage, or the student's files once signed in. In a browser that
//   signed in before, it loads puter.js before the app starts, so the student starts on their files; any other
//   browser contacts Exosphere Workspace only when the student goes to sign in.
// - `:sign-in` puts the control in the top bar: "Sign in to save your work", then where work is being saved.
import { PageConfig } from '@jupyterlab/coreutils';
import { IDefaultDrive } from '@jupyterlab/services';
import { ILocalForage } from '@jupyterlite/localforage';
import { BrowserStorageDrive } from '@jupyterlite/services';
import { Widget } from '@lumino/widgets';

import { PUTER_JS, connect, loadPuter } from './connect.js';
import { SwitchDrive } from './switch-drive.js';

const shared = { drive: null, puter: null, hooks: {}, ready: null };

const option = (key, fallback) => PageConfig.getOption(key) || fallback;
const FOLDER = () => option('exosphereDriveFolder', 'Data8');

// Set while this browser is signed in, so the next visit loads puter.js at start-up; the Workspace can be asleep, and
// a visitor who never signs in shouldn't wake it or wait for it.
const SIGNED_IN_KEY = 'exosphere-drive:signed-in';
function rememberSignIn(on) {
  try {
    if (on) localStorage.setItem(SIGNED_IN_KEY, '1');
    else localStorage.removeItem(SIGNED_IN_KEY);
  } catch { /* storage off: puter.js then loads at the first click */ }
}
const signedInBefore = () => { try { return localStorage.getItem(SIGNED_IN_KEY) === '1'; } catch { return false; } };

/** puter.js, with the origins a test instance names in jupyter-lite.json (the Workspace's puter.js knows its own).
 * puter.js reads them from these globals, which must be set before it loads. */
async function getPuter() {
  if (shared.puter) return shared.puter;
  const api = PageConfig.getOption('exosphereApiOrigin'), gui = PageConfig.getOption('exosphereGuiOrigin');
  if (gui) globalThis.PUTER_ORIGIN = gui;
  if (api) globalThis.PUTER_API_ORIGIN = api;
  const puter = await loadPuter(option('exospherePuterJs', PUTER_JS), Number(option('exosphereLoadTimeoutMs', '10000')));
  shared.puter = puter;
  return puter;
}

async function start(drive, interactive) {
  drive.setState({ busy: true, error: '' });
  let puter = null;
  try {
    puter = await getPuter();
    const progress = (note) => drive.setState({ note });
    const got = await connect(drive, { puter, folder: FOLDER(), interactive, hooks: shared.hooks, progress });
    drive.setState({ busy: false, step: got });
  } catch (e) {
    drive.setState({ busy: false, step: drive.state.mode === 'workspace' ? 'workspace' : 'signed-out', error: e?.message ?? 'something went wrong' });
  } finally {
    // Whether an account is signed in here, whatever step it got to: Sign out shows for it.
    if (puter) {
      rememberSignIn(puter.auth.isSignedIn());
      drive.setState({ signedIn: puter.auth.isSignedIn(), env: puter.env });
    }
  }
}

const drivePlugin = {
  id: 'jupyterlite-exosphere-drive:drive',
  description: 'The default drive: browser storage, or the signed-in student\'s Exosphere Workspace files.',
  autoStart: true,
  provides: IDefaultDrive,
  requires: [ILocalForage],
  activate: async (_, forage) => {
    // The same storage JupyterLite's own default drive uses, so work kept in this browser stays where it was.
    const baseUrl = PageConfig.getOption('baseUrl');
    const browser = new BrowserStorageDrive({
      storageName: PageConfig.getOption('contentsStorageName') || `JupyterLite Storage - ${baseUrl}`,
      storageDrivers: JSON.parse(PageConfig.getOption('contentsStorageDrivers') || 'null'),
      localforage: forage.localforage,
    });
    const drive = new SwitchDrive(browser);
    shared.drive = drive;
    if (!signedInBefore()) return drive;
    // Don't hold the course up for long when Exosphere Workspace is slow or out of reach: browser storage it is.
    shared.ready = start(drive, false);
    await Promise.race([shared.ready, new Promise((r) => setTimeout(r, Number(option('exosphereStartWaitMs', '8000'))))]);
    return drive;
  },
};

const LABELS = {
  'signed-out': 'Sign in to save your work',
  'needs-permission': 'Save my work in ~/',
};

class ExosphereStatus extends Widget {
  constructor(drive) {
    super();
    this.drive = drive;
    this.addClass('exosphere-drive-status');
    this.node.innerHTML = '<span class="exosphere-drive-text" aria-live="polite"></span>' +
      '<button type="button" class="exosphere-drive-button jp-mod-styled jp-mod-accept"></button>' +
      '<button type="button" class="exosphere-drive-signout jp-mod-styled">Sign out</button>';
    this.text = this.node.querySelector('.exosphere-drive-text');
    this.button = this.node.querySelector('.exosphere-drive-button');
    this.signout = this.node.querySelector('.exosphere-drive-signout');
    this.button.addEventListener('click', () => void start(drive, true));
    // Start loading puter.js as the pointer or focus reaches the button: the sign-in popup must open soon after the click.
    const warm = () => void getPuter().catch(() => {});
    this.button.addEventListener('pointerenter', warm, { once: true });
    this.button.addEventListener('focus', warm, { once: true });
    this.signout.addEventListener('click', () => void this.signOut());
    drive.stateChanged.connect(this.render, this);
    this.render();
  }

  async signOut() {
    try { await shared.puter?.auth.signOut(); } catch { /* signed out here either way */ }
    rememberSignIn(false);
    this.drive.useBrowser('Signed out: your work is kept in this browser.');
    this.drive.setState({ step: 'signed-out', signedIn: false });
    await shared.hooks.afterSwitch?.();
  }

  render() {
    const s = this.drive.state;
    const folder = `~/${FOLDER()}`;
    let text, label = '';
    if (s.busy) text = s.note || 'Connecting to Exosphere Workspace…';
    else if (s.mode === 'workspace') text = `Saving to your Exosphere Workspace files: ${folder}${s.user ? ` (${s.user})` : ''}`;
    else if (s.mode === 'offline') text = s.note || 'Exosphere Workspace is out of reach: saving in this browser for now';
    else if (s.step === 'needs-permission') {
      // Exosphere Workspace names a website by its address in the permission popup, never by a name the site gives.
      text = `Signed in${s.user ? ` as ${s.user}` : ''}. Exosphere Workspace will ask you to let ${location.host} (this course) use ${folder}.`;
      label = LABELS['needs-permission'] + FOLDER();
    } else {
      text = 'Your work is kept in this browser only.';
      label = LABELS['signed-out'];
    }
    if (s.error) text = `${text} (${s.error})`;
    if (s.note && s.mode === 'workspace' && !s.busy) text = `${text}. ${s.note}`;
    this.text.textContent = text;
    this.button.textContent = label;
    this.button.hidden = !label || !!s.busy;
    // Also before the folder is allowed, so a student signed in as the wrong account can sign out and pick another.
    this.signout.hidden = !((s.mode !== 'browser' || s.signedIn) && s.env === 'web' && !s.busy);
    this.node.dataset.mode = s.mode;
    this.node.dataset.step = s.step ?? '';
    this.node.dataset.busy = s.busy ? 'true' : 'false';
  }
}

const signInPlugin = {
  id: 'jupyterlite-exosphere-drive:sign-in',
  description: 'The "Sign in to save your work" control in the top bar.',
  autoStart: true,
  activate: (app) => {
    const drive = shared.drive;
    if (!drive) return; // the drive plugin was disabled
    const docWidgets = () => [...app.shell.widgets('main')].filter((w) => w.context?.path !== undefined);
    shared.hooks = {
      // Keep unsaved edits: save open documents where they came from before switching (they're copied over).
      beforeSwitch: async () => {
        for (const w of docWidgets()) if (w.context.model.dirty) await w.context.save().catch(() => {});
      },
      // Open documents now read from where work is saved, so their next save doesn't look like a conflict.
      afterSwitch: async () => {
        for (const w of docWidgets()) await w.context.revert().catch(() => {});
        await app.commands.execute('filebrowser:refresh').catch(() => {});
      },
    };
    const status = new ExosphereStatus(drive);
    status.id = 'exosphere-drive-status';
    // Sign in, or out, as the control's buttons do. Sign-in must run from a click (it opens popups).
    app.commands.addCommand('exosphere-drive:sign-in', {
      label: 'Sign in to save your work',
      isEnabled: () => drive.state.mode !== 'workspace' && !drive.state.busy,
      execute: async () => { await start(drive, true); return drive.state.mode; },
    });
    app.commands.addCommand('exosphere-drive:sign-out', {
      label: 'Sign out of Exosphere Workspace',
      isEnabled: () => (drive.state.mode !== 'browser' || drive.state.signedIn) && drive.state.env === 'web' && !drive.state.busy,
      execute: async () => { await status.signOut(); return drive.state.mode; },
    });
    drive.stateChanged.connect(() => app.commands.notifyCommandChanged());
    app.shell.add(status, 'top', { rank: 1000 });
    // The start-up connection may still be under way (a slow Exosphere Workspace): refresh the files when it lands.
    shared.ready?.then(() => { if (drive.state.mode === 'workspace') void shared.hooks.afterSwitch(); });
  },
};

export default [drivePlugin, signInPlugin];
