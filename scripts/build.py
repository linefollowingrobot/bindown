"""Build BinDown for Chrome and Firefox into dist/chrome and dist/firefox. Standard library only.

    python scripts/build.py          # builds both, plus icons
    python scripts/build.py --zip    # also writes dist/bindown-chrome.zip and dist/bindown-firefox.zip
    python scripts/build.py --store  # the edition for Firefox Add-ons instead: dist/store/chrome, dist/store/firefox, and their zips
    python scripts/build.py --site   # what people download from the web page: dist/site/chrome, dist/site/firefox, and their zips

The store edition leaves out what the extension stores do not accept: recording on YouTube, the modules for adult sites
and the free proxies. The code for these is not in its files at all. In src/ the lines are marked:
    //#full  ...not in the store edition...  //#store  //~ ...only in the store edition...  //#end      (HTML: <!--#full--> <!--#end-->)

The site edition is the full one, for other people's computers: see SITE_DEFAULTS. Its Firefox zip has to be signed by Mozilla
("On your own" in the Developer Hub) before Firefox installs it.
"""
import json, re, shutil, struct, sys, zipfile, zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC, DIST = ROOT / "src", ROOT / "dist"
VERSION = "1.1.1"
STORE = "--store" in sys.argv
SITE = "--site" in sys.argv
PUBLIC = STORE or SITE
HOMEPAGE = "https://linefollowingrobot.github.io/bindown/"
# Only in the site edition's Chrome zip, which people install by hand: with it Chrome gives BinDown the same id in every folder, so a newer version
# unpacked somewhere else keeps its settings and record. (A public key; stores want a package without it.)
HAND_KEY = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAxQYMyust9QL3BPjsdmBJ67gesIGDarHPaj61VbGA/jvtLjxkxPBoXBl/0Bya+NOYIskQ4UfYZ7fqldkXSJ4QcuknaJy87Hm+8eeTcfZU3Rb2iTz8wogOoq21Eexf81Xa62djGBt0Zv0HB5MvQEvD7hgSDrms/3kIiFy0CZLUYhIAeeYgvUUFT5wspI6+uUoP47BC0tT5c6Ifw6Lc4hv4Wj4WEBqOMpuNJdJ1PAasYfw+aT16Tav3Ow5wzUl4KRnsTcL99xlPy91oR+6aYC+Nm34RGs3BMEiSPqYNvon1SKC1sj1XrtEhHgE2LvlLybXYUL/qV6aMgYgmN+vCJz5JzwIDAQAB"

PINTEREST = ["com", "co.uk", "ca", "de", "fr", "es", "it", "in", "com.au"]
X_MATCHES = ["*://x.com/*", "*://*.x.com/*", "*://twitter.com/*", "*://*.twitter.com/*"]
CORE = ["content/common/same.js", "content/core.js", "content/fs.js", "content/phash.js"]
GROUPS = [
    (["*://*.instagram.com/*"], CORE + ["content/sites/instagram-extract.js", "content/sites/instagram.js"]),
    (["*://*.facebook.com/*"], CORE + ["content/sites/facebook-extract.js", "content/sites/facebook.js"]),
    ([f"*://*.pinterest.{t}/*" for t in PINTEREST], CORE + ["content/sites/pinterest.js"]),
    (["*://*.reddit.com/*"], CORE + ["content/common/redgifs.js", "content/sites/reddit.js"]),
    (["*://*.redgifs.com/*"], CORE + ["content/common/redgifs.js", "content/sites/redgifs.js"]),
    (["*://web.whatsapp.com/*"], CORE + ["content/sites/whatsapp.js"]),
    (X_MATCHES, CORE + ["content/sites/twitter-extract.js", "content/sites/twitter.js"]),
    (["*://bdsmlr.com/*", "*://*.bdsmlr.com/*"], CORE + ["content/common/gif-encoder.js", "content/common/clip.js", "content/common/gifify.js", "content/sites/bdsmlr.js"]),
]
# not in the store edition
FULL_ONLY = ["content/common/redgifs.js", "content/common/gifify.js", "content/common/clip.js", "content/common/gif-encoder.js", "content/common/gif-pool.js",
             "content/common/gif-worker.js", "content/sites/redgifs.js", "content/sites/bdsmlr.js", "redgifs"]
# In the site edition these start switched off: deleting files, and sending addresses through other people's servers, are
# for each person to switch on in the popup. (file: how often the text is in it)
SITE_DEFAULTS = [
    ("removeCopies: true", "removeCopies: false", {"background.js": 1, "content/core.js": 1, "popup/popup.js": 1}),
    ("useProxy: true", "useProxy: false", {"background.js": 1, "content/core.js": 1, "popup/popup.js": 1, "redgifs/redgifs.js": 1}),
    ("s.useProxy === false ?", "!s.useProxy ?", {"player/player.js": 1}),
]
YOUTUBE = ["*://*.youtube.com/*", "*://*.youtube-nocookie.com/*", "*://youtu.be/*"]
if STORE:
    GROUPS = [(m, [f for f in js if f not in FULL_ONLY]) for m, js in GROUPS if not any("redgifs.com" in x or "bdsmlr.com" in x for x in m)]
# api.redgifs.com: RedGIFs API. cdn.syndication.twimg.com / syndication.twitter.com: X's public (login-free) embed data.
# corsproxy.io / api.codetabs.com: the default free fallback proxies (public endpoints only, never your logged-in requests).
# Every other website, and embedded players in any frame. generic.js stands aside where a site module above is running.
ANY = ["content/common/same.js", "content/core.js", "content/fs.js", "content/common/streams.js", "content/sites/generic.js"]
HOSTS = ["<all_urls>"] + sorted(
    {m for matches, _ in GROUPS for m in matches}
    | {
        "https://api.redgifs.com/*",
        "https://cdn.syndication.twimg.com/*",
        "https://syndication.twitter.com/*",
        "https://corsproxy.io/*",
        "https://api.codetabs.com/*",
    }
)
if STORE:
    HOSTS = ["<all_urls>"]


# ---------------------------------------------------------------- icons
def png(size, pad=0):
    """Teal rounded square with a white download arrow, 3x3 supersampled. pad: empty pixels on each side."""
    def coverage(px, py):
        x, y = (px - pad) / (size - 2 * pad), (py - pad) / (size - 2 * pad)
        if not (0 <= x <= 1 and 0 <= y <= 1):
            return None
        r = 0.22
        cx, cy = min(max(x, r), 1 - r), min(max(y, r), 1 - r)
        if (x - cx) ** 2 + (y - cy) ** 2 > r * r:
            return None  # outside the rounded square
        white = (
            (0.43 <= x <= 0.57 and 0.17 <= y <= 0.50)
            or (0.24 <= y <= 0.75 and abs(x - 0.5) <= (0.70 - y) * 0.9 and y >= 0.46 and y <= 0.70)
            or (0.22 <= x <= 0.78 and 0.77 <= y <= 0.84)
        )
        t = (x + y) / 2
        base = (int(20 + (15 - 20) * t), int(184 + (118 - 184) * t), int(166 + (110 - 166) * t))
        return (255, 255, 255) if white else base

    rows = []
    for j in range(size):
        row = bytearray([0])
        for i in range(size):
            acc, a, n = [0, 0, 0], 0, 0
            for sj in range(3):
                for si in range(3):
                    c = coverage(i + (si + 0.5) / 3, j + (sj + 0.5) / 3)
                    n += 1
                    if c:
                        a += 1
                        for k in range(3):
                            acc[k] += c[k]
            if a:
                row += bytes([acc[0] // a, acc[1] // a, acc[2] // a, int(255 * a / n)])
            else:
                row += bytes(4)
        rows.append(bytes(row))

    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(b"".join(rows), 9))
        + chunk(b"IEND", b"")
    )


def make_icons():
    d = SRC / "icons"
    d.mkdir(exist_ok=True)
    for s in (16, 32, 48, 128):
        (d / f"icon{s}.png").write_bytes(png(s))


# ------------------------------------------------------------- manifests
def manifest(browser):
    icons = {str(s): f"icons/icon{s}.png" for s in (16, 32, 48, 128)}
    m = {
        "manifest_version": 3,
        "name": "BinDown",
        "version": VERSION,
        "description": "Download pictures and videos from any website, plus reels and whole profiles from Instagram, Facebook, Pinterest, Reddit and more.",
        "icons": icons,
        "action": {"default_title": "BinDown", "default_popup": "popup/popup.html", "default_icon": icons},
        "permissions": ["downloads", "storage", "unlimitedStorage", "webRequest", "declarativeNetRequestWithHostAccess", "scripting", "contextMenus", "alarms"],
        "host_permissions": HOSTS,
        # the extension-owned video player is shown inside the sites' pages (see content/core.js previewVideo)
        "web_accessible_resources": [
            {"resources": ["player/player.html", "player/player.js"], "matches": sorted({m for matches, _ in GROUPS for m in matches})}
        ],
        "content_scripts": [
            # Instagram's page-world hook: watches the data the page loads (runs before the page's own scripts)
            {
                "matches": ["*://*.instagram.com/*"],
                "js": ["content/sites/instagram-extract.js", "content/sites/instagram-hook.js"],
                "run_at": "document_start",
                "world": "MAIN",
                "all_frames": False,
            },
            # X / Twitter's page-world hook: learns tweets from the timelines the page itself loads
            {
                "matches": X_MATCHES,
                "js": ["content/sites/twitter-extract.js", "content/sites/twitter-hook.js"],
                "run_at": "document_start",
                "world": "MAIN",
                "all_frames": False,
            },
            # Facebook's page-world hook: same idea (its pages no longer embed media addresses in the HTML)
            {
                "matches": ["*://*.facebook.com/*"],
                "js": ["content/sites/facebook-extract.js", "content/sites/facebook-hook.js"],
                "run_at": "document_start",
                "world": "MAIN",
                "all_frames": False,
            },
        ]
        + [{"matches": matches, "js": js, "run_at": "document_idle", "all_frames": False} for matches, js in GROUPS]
        + [{"matches": ["<all_urls>"], "js": ANY, "run_at": "document_idle", "all_frames": True, "match_about_blank": True, "match_origin_as_fallback": True}],
    }
    if PUBLIC:
        m["description"] = "Save pictures and videos from the page you are on with one click. Skips what you already have. No account, no ads, no tracking."
        m["homepage_url"] = HOMEPAGE
        m["incognito"] = "not_allowed"  # its record of downloads must never hold anything from a private window (Mozilla's rule)
    if SITE and browser == "chrome":
        m["key"] = HAND_KEY
    if STORE:
        m["content_scripts"][-1]["exclude_matches"] = YOUTUBE
    if browser == "chrome":
        m["background"] = {"service_worker": "background.js"}
        m["permissions"].append("offscreen")  # the invisible page that puts videos together (src/jobs.js)
    else:
        m["background"] = {"scripts": ["content/common/same.js", "record.js", "content/common/gif-pool.js", "content/common/streams.js", "grab/grab.js", "background.js", "repair.js", "jobs.js"]}
        m["browser_specific_settings"] = {
            "gecko": {
                "id": "bindown@bindown.local",
                "strict_min_version": "128.0",
                "data_collection_permissions": {"required": ["none"]},
            }
        }
        if STORE:  # its own id, for good: Mozilla ties the listing to it (and it can be installed beside the full edition)
            m["background"]["scripts"] = [f for f in m["background"]["scripts"] if f not in FULL_ONLY]
            m["browser_specific_settings"]["gecko"].update({"id": "bindown@linefollowingrobot", "strict_min_version": "140.0"})
        if SITE:  # an id of its own: under the store edition's, Firefox would replace it with that one at the next update
            m["browser_specific_settings"]["gecko"].update({"id": "bindown-full@linefollowingrobot", "strict_min_version": "140.0", "update_url": HOMEPAGE + "updates.json"})
    return m


def edition(text, name):
    """Keep the lines meant for this edition, drop the others and all marks."""
    out, mode = [], None
    for line in text.splitlines(keepends=True):
        mark = re.fullmatch(r"\s*(?://#|<!--#)(full|store|end)(?:-->)?\s*", line)
        if mark:
            now = mark[1]
            assert (now == "end") == (mode is not None) or (now == "store" and mode == "full"), f"{name}: unexpected #{now}"
            mode = None if now == "end" else now
        elif mode is None or (mode == "full") != STORE:
            out.append(line if mode != "store" else re.sub(r"^(\s*)//~ ?", r"\1", line))
    assert mode is None, f"{name}: #end is missing"
    return re.sub(r"<!--#full-->(.*?)<!--#end-->", "" if STORE else r"\1", "".join(out))


def build(browser):
    out = (DIST / "store" if STORE else DIST / "site" if SITE else DIST) / browser
    if out.exists():
        shutil.rmtree(out)
    shutil.copytree(SRC, out)
    for f in FULL_ONLY if STORE else []:
        shutil.rmtree(out / f) if (out / f).is_dir() else (out / f).unlink()
    for f in [*out.rglob("*.js"), *out.rglob("*.html")]:
        old = f.read_bytes().decode("utf-8")
        new = edition(old, f.name)
        if new != old:
            f.write_bytes(new.encode("utf-8"))
    for old, new, files in SITE_DEFAULTS if SITE else []:
        for f, n in files.items():
            text = (out / f).read_bytes().decode("utf-8")
            assert text.count(old) == n, f"{f}: {old!r} is there {text.count(old)} times, not {n}"
            (out / f).write_bytes(text.replace(old, new).encode("utf-8"))
        left = [f.name for f in out.rglob("*.js") if old in f.read_text(encoding="utf-8")]
        assert not left, f"{old!r} is still in {left}"
    (out / "manifest.json").write_text(json.dumps(manifest(browser), indent=2), encoding="utf-8")
    print("built", out)
    if PUBLIC or "--zip" in sys.argv:
        name = f"bindown-{VERSION}-{browser}.zip" if STORE else f"bindown-{browser}.zip"
        with zipfile.ZipFile(out.parent / name, "w", zipfile.ZIP_DEFLATED) as z:
            for f in sorted(x for x in out.rglob("*") if x.is_file()):
                z.write(f, f.relative_to(out).as_posix())
        print("built", out.parent / name)


if __name__ == "__main__":
    make_icons()
    for b in ("chrome", "firefox"):
        build(b)
