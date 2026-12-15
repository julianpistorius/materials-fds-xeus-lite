#!/usr/bin/env bash
# Builds jupyterlite-exosphere-drive (README.md here) as a prebuilt JupyterLab extension into dist/, where the repo's
# jupyter_lite_config.json points `jupyter lite build`. Runs the unit tests first. Needs node 24 with corepack (pnpm is
# pinned in package.json) and python3; the deploy workflow runs it, and the root README says how to run it locally.
set -euo pipefail; cd "$(dirname "$0")"
# JupyterLab inside jupyterlite-core 0.8.8. The builder reads its core package.json for the packages the host shares.
JUPYTERLAB=4.6.7
core=$(mktemp -d); trap 'rm -rf "$core"' EXIT
python3 -I - "$JUPYTERLAB" "$core" <<'PY'
import hashlib, io, json, sys, urllib.request, zipfile
version, out = sys.argv[1:]
release = json.load(urllib.request.urlopen(f"https://pypi.org/pypi/jupyterlab/{version}/json"))
wheel = next(f for f in release["urls"] if f["packagetype"] == "bdist_wheel")
body = urllib.request.urlopen(wheel["url"]).read()
if hashlib.sha256(body).hexdigest() != wheel["digests"]["sha256"]:
    sys.exit(f"{wheel['filename']}: sha256 differs from PyPI's")
with open(f"{out}/package.json", "wb") as f:
    f.write(zipfile.ZipFile(io.BytesIO(body)).read("jupyterlab/staging/package.json"))
PY
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm install --frozen-lockfile --ignore-scripts
node --test test/*.test.mjs
rm -rf dist
node node_modules/@jupyterlab/builder/lib/build-labextension.js --core-path "$core" .
echo "built $PWD/dist/jupyterlite-exosphere-drive"
