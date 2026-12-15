# jupyterlite-exosphere-drive: sign in to keep your Data 8 work in Exosphere Workspace

A prebuilt JupyterLite 0.8 extension for this course site. The course stays usable without an account: work is
kept in browser storage, as before (JupyterLite's own storage, same database). A student who signs in to
[Exosphere Workspace](https://ws.exosphere.app) keeps their work in their Workspace files, in the `Data8` folder.
Terms: [GLOSSARY.md](../../GLOSSARY.md).

It is a copy of the js2.cloud course's `js2-drive` extension (data8.js2.dev), renamed and pointed at Exosphere
Workspace, with three changes: large course files stay on the course site, puter.js loads only when needed, and the
wording. AGPL-3.0-or-later ([LICENSE](LICENSE)), unlike the course materials.

## How it works

- `src/index.js`: two plugins. `:drive` replaces `@jupyterlite/services-extension:default-drive` (disabled through
  package.json's `disabledExtensions`) with a `SwitchDrive`. `:sign-in` puts the control in the top bar and
  registers the commands `exosphere-drive:sign-in` and `exosphere-drive:sign-out`.
- puter.js comes from `https://js.ws.exosphere.app/v2/`. A browser that signed in before (`localStorage`
  `exosphere-drive:signed-in`) loads it before the app starts and starts on the student's files; it waits at most 8 s,
  since the Workspace can be asleep. Any other browser loads it only when the pointer or focus reaches the Sign in
  button, so a visitor who never signs in sends nothing to Exosphere Workspace.
- `src/switch-drive.js`: browser storage until signed in, then the student's Workspace files. JupyterLab and the
  xeus Python kernel's `/drive` (through JupyterLite's service worker) both go through it. A save that can't reach the
  Workspace goes to browser storage and is sent on the next save that gets through, or when the browser is back online.
- `src/puter-drive.js`: a `Contents.IDrive` over `puter.fs`, rooted at `/<user>/Data8`, with one checkpoint per file
  (`.checkpoints/`).
- `src/connect.js`: signing in. On the course site, the first click opens Exosphere Workspace's sign-in popup and, if
  the permission isn't held yet, a second click asks for `fs:/<user>/Data8:write` (a popup needs a click of its own).
  Afterwards the course starts on the Data8 folder without asking. Before that second click the top bar names the
  address the permission popup will show, and offers Sign out in case the wrong account was picked. An account that
  still has to confirm its email (Exosphere Workspace refuses its file calls until then) is signed out again with
  what to do; a popup closed before an account was picked says so.
- `src/seed.js`: on first sign-in, course files under 1 MiB (with any edits made in this browser before signing in)
  are copied into the Data8 folder in one `puter.fs.upload` batch, never overwriting. `Data8/.course-files.json` records
  what was copied, so deleted files stay deleted and a new build of the course adds only its new files.
- Large course files (1 MiB or more: 21 files, 101 MiB of the 120 MiB) stay on the course site. While signed in, the
  drive lists them and reads them from there until the student saves a copy of their own, which then wins. Deleting,
  renaming or copying one the student has no copy of is refused with a message.
- Settings for tests in `jupyter-lite.json` (`jupyter-config-data`): `exospherePuterJs`, `exosphereGuiOrigin`,
  `exosphereApiOrigin` (set as `PUTER_ORIGIN`/`PUTER_API_ORIGIN` before puter.js loads), `exosphereDriveFolder`
  (default `Data8`), `exosphereStartWaitMs`, `exosphereLoadTimeoutMs`. The published site names none.

## Build and tests

`./build.sh` (node 24 with corepack, python3): fetches JupyterLab 4.6.7's core `package.json` from its PyPI wheel
(checked against PyPI's sha256), `pnpm install --frozen-lockfile`, the unit tests (`node --test test/*.test.mjs`),
then `@jupyterlab/builder` into `dist/`. The repo's `jupyter_lite_config.json` points `jupyter lite build` there. The
deploy workflow runs it before building the site.

The unit tests run the drive, the course copy, the switch and the large-file fallback against `test/fake-fs.mjs`.

`test/e2e.mjs` checks a built site against the real Exosphere Workspace in headless Chromium, as a test account. It
covers signed-out work, the sign-in and permission popups, the copy, a save, a large file, xeus Python reading and
writing through `/drive`, a reload, signing out and in again (a closed popup, an untouched one), an account that must
still confirm its email, and a second browser. It deletes the account's Data8 folder first. Run it with
playwright-core installed and a session token of a test account in a file:
`SITE=<site URL> SESSION_FILE=<file> CHROME=<chromium> OUT=<dir> node test/e2e.mjs`. Never use a real student's or your
own account.

## Known limits

- **The permission popup says "julianpistorius.com", not "Data 8":** Exosphere Workspace names a website by its
  address and ignores any name the site gives (so one site can't pose as another). Only an address of the course's
  own would change it. Every GitHub Pages project on julianpistorius.com is the same site to the browser and to the
  Workspace: they share the student's sign-in and the permission for the Data8 folder.
- **New accounts:** Exosphere Workspace has no guest accounts. A new account must confirm its email before the
  Workspace accepts any file call (403 `email_confirmation_required`). Signing up in the sign-in popup asks for the
  emailed code before the course gets the account; an account made elsewhere and not yet confirmed is signed out of
  the course with a message to confirm at ws.exosphere.app. Checked against Exosphere Workspace's code and with a
  faked `whoami` (`test/e2e.mjs`), not with a real new account.
- **One account at a time per browser, across tabs:** picking an account in the sign-in popup switches every
  Exosphere Workspace tab of that browser to it, and (by the Workspace's code; not tested with two accounts) the popup
  reloads if another tab switches accounts while it waits. A person using another account in the same browser can sign the course in as that account; the top bar
  shows the account name, and Sign out undoes it.
- **Free accounts hold 200 MiB.** The copied course takes 19 MiB.
- **Two tabs or devices:** whole-file writes, no conditional write. JupyterLab's own check before a save shows its
  "file changed" dialog when the other tab saved first; otherwise the last save wins.
- **Service worker:** without it (some private windows), Python can't see the files; JupyterLab still can.
- **Large files edited before signing in:** such an edit stays in this browser's storage only.
