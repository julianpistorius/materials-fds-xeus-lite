# Data 8 course site

A Data 8 course that runs entirely in the student's browser, with Python included, opened from a web page. A student may
sign in to Exosphere Workspace to keep their work there.

## Language

### The course

**Course site**:
This JupyterLite site with the Data 8 materials, published on GitHub Pages.
_Avoid_: app, JupyterLite app, the lab

**Course files**:
The notebooks, data and images the course site ships with.
_Avoid_: content, materials

### Where work lives

**Browser storage**:
Where a student's work is kept while they are not signed in: this browser on this computer only.
_Avoid_: local storage, IndexedDB, offline mode

**Workspace files**:
A signed-in student's own files in Exosphere Workspace.
_Avoid_: cloud drive, Puter drive, js2.cloud files, saved work

**Data8 folder**:
The folder in a student's Workspace files that holds their copy of the course files and their work.
_Avoid_: course folder, home folder

**Local folder**:
A folder on the student's own computer, opened in the course through the browser (Chromium-based browsers only).
_Avoid_: local filesystem, local files

### Exosphere Workspace

**Exosphere Workspace**:
The hosted workspace at ws.exosphere.app where a student has an account and Workspace files.
_Avoid_: Puter, js2.cloud, the desktop, Exosphere (on its own it names the Jetstream2 web client)
