"""Build BinDown for Chrome and Firefox into dist/chrome and dist/firefox. Standard library only.

    python scripts/build.py          # builds both, plus icons
    python scripts/build.py --zip    # also writes dist/bindown-chrome.zip and dist/bindown-firefox.zip
"""
import json, shutil, struct, sys, zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC, DIST = ROOT / "src", ROOT / "dist"
VERSION = "0.1.0"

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


# ---------------------------------------------------------------- icons
def png(size):
    """Teal rounded square with a white download arrow, 3x3 supersampled."""
    def coverage(px, py):
        x, y = px / size, py / size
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
    return m


def build(browser):
    out = DIST / browser
    if out.exists():
        shutil.rmtree(out)
    shutil.copytree(SRC, out)
    (out / "manifest.json").write_text(json.dumps(manifest(browser), indent=2), encoding="utf-8")
    print("built", out)
    if "--zip" in sys.argv:
        shutil.make_archive(str(DIST / f"bindown-{browser}"), "zip", out)


if __name__ == "__main__":
    make_icons()
    for b in ("chrome", "firefox"):
        build(b)
