# materials-fds-xeus-lite

[![lite-badge](https://jupyterlite.rtfd.io/en/latest/_static/badge.svg)](https://data-8.github.io/materials-fds-xeus-lite/)

Browser-based Data 8-style environment powered by JupyterLite + Xeus Python.

## What is included

- Full public course materials from [`data-8/materials-fds`](https://github.com/data-8/materials-fds)
- Labs: `lab/`
- Homework: `hw/`
- Projects: `project/`
- Lecture notebooks: `lectures/`
- Local filesystem access via `jupyterlab-filesystem-access` (sidebar folder icon; Chromium-based browsers only)
- Optional sign-in to [Exosphere Workspace](https://ws.exosphere.app), so a student's work is kept in their Workspace
  files and opens on any computer ([`jupyterlite-puter-drive`](https://pypi.org/project/jupyterlite-puter-drive/))

## Where to start

- Open the deployed site and use the homepage calendar to jump into notebooks.
- In Lab, use the file browser to navigate under `lab/`, `hw/`, `project/`, and `lectures/`.
- For a quick local test notebook, open `demo.ipynb` at the root.

## Run locally

From the repo root, in an environment made from `.github/build-environment.yml`:

```bash
jupyter lite build --contents content --output-dir dist
cp landing/index.html dist/index.html
cp landing/data8logo.png dist/data8logo.png
jupyter lite serve --output-dir dist --port 8000
```

Then visit `http://127.0.0.1:8000/`.

## Frontend extensions

Frontend (JupyterLab) extensions are declared in `.github/build-environment.yml`, the conda
environment CI builds the site from. `jupyter lite build` vendors every prebuilt extension it finds
in that environment's `{sys.prefix}/share/jupyter/labextensions` into `dist/extensions/`, so adding
one is a one-line change to that file — no `jupyter-lite.json` and no code required.

Currently included:

- [`jupyterlab-filesystem-access`](https://github.com/jupyterlab-contrib/jupyterlab-filesystem-access)
  — mounts a folder from the user's real hard drive into the Lab file browser using the browser
  File System Access API, so students can open and save notebooks and data files directly instead of
  uploading/downloading. Frontend-only, so it does not affect `environment.yml` (the xeus kernel
  environment). **Chromium-based browsers only** (Chrome, Edge, Brave): on Firefox and Safari the
  sidebar tab still appears but logs `The File System Access API is not supported in this browser.`
  and does nothing.

When building locally, use a clean environment created from `.github/build-environment.yml` rather
than a general-purpose Jupyter environment — otherwise every unrelated labextension installed there
is copied into `dist/` too, and the local site will not match what CI deploys.

## Exosphere Workspace sign-in

Students can keep their work in [Exosphere Workspace](https://ws.exosphere.app) instead of only in their browser. The
course works as before without an account. A student who clicks **Sign in to save your work** in the top bar and
signs in gets their work saved in a `Data8` folder in their Workspace files, so it opens on any computer. Words used
for these things: [GLOSSARY.md](GLOSSARY.md).

- The extension is [`jupyterlite-puter-drive`](https://pypi.org/project/jupyterlite-puter-drive/) 0.1.0 from PyPI
  (source and how it works: [gitlab.com/julianpistorius/jupyterlite-puter-drive](https://gitlab.com/julianpistorius/jupyterlite-puter-drive)),
  the drive extension the js2.cloud course (data8.js2.dev) uses too. It is AGPL-3.0-or-later. It is a pip line in
  `.github/build-environment.yml`, and `jupyter-lite.json` points it at Exosphere Workspace and the `Data8` folder.
  `jupyterlite-core` is pinned to 0.8, the version it is built against.
- First sign-in copies course files under 1 MiB (19 MiB) into the Data8 folder. The 21 larger data files and images
  stay on the course site and are read from there.
- A browser signed in under the course's earlier copy of the extension (`extensions/exosphere-drive`, until
  2026-12-17) starts signed out once, on its older browser copies: the package keeps its sign-in in `localStorage`
  `puter-drive:signed-in`, not `exosphere-drive:signed-in`. Clicking Sign in brings it back to the Data8 folder.
  Browser storage itself is the same (JupyterLite's own).
- Nothing is set up on the Exosphere Workspace side: puter.js gives an outside site its own app entry the first time
  someone signs in from it.

## Upstream references

- Source materials: [github.com/data-8/materials-fds](https://github.com/data-8/materials-fds)
- Textbook: [inferentialthinking.com](https://www.inferentialthinking.com/)

## Notes on READMEs

- Root `README.md` (this file) is repo-focused.
- `content/README.md` is student-facing and is what opens inside JupyterLite.
