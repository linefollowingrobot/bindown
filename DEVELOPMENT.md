# Building BinDown

Plain JavaScript (Manifest V3), no dependencies. The build script needs Python 3.10 or newer and nothing else.

```bash
python scripts/build.py          # dist/chrome and dist/firefox: for trying things out
python scripts/build.py --site   # dist/site: the full version, as offered on the page
python scripts/build.py --store  # dist/store: the smaller version for Firefox Add-ons
```

- **Chrome, Edge:** `chrome://extensions`, Developer mode, *Load unpacked*, `dist/chrome`
- **Firefox:** `about:debugging#/runtime/this-firefox`, *Load Temporary Add-on*, `dist/firefox/manifest.json`

Reload the extension and refresh the tab after every build.

In `src/`, lines between `//#full` and `//#end` are left out of the smaller version, and lines after `//#store` take their place. In the full version from the page, deleting copies and the free proxies start switched off (`SITE_DEFAULTS` in `build.py`).

## Tests

```bash
python scripts/dev_server.py 8765
```

Then open `http://localhost:8765/test/test.html`, `test/background.html` and `test/generic.html`. The title says whether everything passed.

## Publishing a new version

1. Raise `VERSION` in `scripts/build.py`, then build with `--site` and `--store`.
2. **Firefox, full version:** upload `dist/site/bindown-firefox.zip` in Mozilla's Developer Hub ("On your own"), with the source: a zip of `src/`, `scripts/build.py` and a README made from `store/source-README.md`. Mozilla returns a signed .xpi.
3. **The page:** put the .xpi (as `bindown-firefox.xpi`), `dist/site/bindown-chrome.zip` and a new `updates.json` (version and sha256 of the .xpi) in `docs/`.
4. **Firefox Add-ons:** upload `dist/store/bindown-<version>-firefox.zip`, with the source in the same way.

Never change `HAND_KEY` or the add-on ids in `build.py`: they keep people's settings when they update.

## Layout

```
docs/                       the web page and both downloads
src/background.js           downloads queue, "already downloaded" list, requests to other servers
src/record.js               the record: one row for every file, in the browser's database
src/jobs.js, src/grab/      streamed videos, put together in the background
src/repair.js               tries failed downloads again
src/content/core.js         the button, the panel, progress, downloading many posts
src/content/common/         finding copies, telling what a file really is, reading stream playlists
src/content/sites/          one file per site; generic.js is for every other website
src/clean/                  the "Check my downloads" page
src/player/, src/popup/     the preview player, and the settings
store/                      texts and pictures for the add-on stores
test/                       test pages
```
