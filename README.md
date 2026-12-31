# BinDown

Browser extension (Chrome and Firefox, Manifest V3) that puts a download button on the picture or video under the mouse. It works on most websites, with extras for Instagram, Facebook, Pinterest, Reddit, X, WhatsApp Web, RedGIFs and bdsmlr.
Plain JavaScript, no dependencies. There is no BinDown server: it talks to the sites themselves, and to the free proxies only where this file says so.

**This repository is private and holds the full source.** The code is not open source; see [LICENSE](LICENSE).

| | |
|---|---|
| Public page | https://linefollowingrobot.github.io/bindown/ (repository `bindown-extension`, public, no source code) |
| Chrome, Edge, Brave, Opera, Vivaldi | installed by hand from the zip on that page (the full version) |
| Firefox | full version: signed by Mozilla, on that page. Smaller version: https://addons.mozilla.org/firefox/addon/bindown-app/ |
| Store texts and pictures | [store/](store/) |

## Build and install (debug mode)

```bash
python scripts/build.py          # -> dist/chrome and dist/firefox: the full edition
python scripts/build.py --store  # -> dist/store: the public edition for the extension stores, with its zips
```

- **Chrome / Edge:** `chrome://extensions` -> Developer mode -> *Load unpacked* -> `dist/chrome`
- **Firefox:** `about:debugging#/runtime/this-firefox` -> *Load Temporary Add-on* -> `dist/firefox/manifest.json`

Reload the extension and refresh the site tab after every rebuild. Log in to the sites in the same browser; BinDown uses your session.

### Two editions

The extension stores do not accept everything in here. `--store` builds an edition without recording on YouTube (it does nothing on YouTube at all), without the RedGIFs and bdsmlr modules, and without the free proxies. The code for these is not in its files. There, deleting exact copies when a folder is used again is off until you switch it on, and it does not run in private windows. In `src/` the lines are marked `//#full` ... `//#store` ... `//#end`; see `scripts/build.py`. The store edition has its own add-on id in Firefox.

### Publishing a new version

1. Raise `VERSION` in `scripts/build.py`. Run `python scripts/build.py --site` (the full version, for the page) and `python scripts/build.py --store` (the smaller one, for Firefox Add-ons).
2. **Firefox, full version:** upload `dist/site/bindown-firefox.zip` in the Developer Hub ("On your own"), with the source: a zip of `src/`, `scripts/build.py` and a README made from `store/source-README.md`. Mozilla returns a signed .xpi.
3. **The page:** put the .xpi (as `bindown-firefox.xpi`), `dist/site/bindown-chrome.zip` and a new `updates.json` (version and sha256 of the .xpi) in `public/docs/`.
4. **Firefox Add-ons:** upload `dist/store/bindown-<version>-firefox.zip`, with the source in the same way.

Never change `HAND_KEY` or the add-on ids in `build.py`: they keep people's settings when they update.

## Using it

- **One item:** hover over a post / reel / story / pin / video and click the round teal button (top-right of the item).
- **Panel:** the teal button at the bottom-right of every supported page opens the BinDown panel with options for the current page.
- **Download all (Instagram and Facebook):** open a profile -> panel -> *Download all*. A progress bar shows posts done, files saved, skipped, failed; you can pause or cancel.
  Files go to `Downloads/BinDown/<username>/`. Run it again any time: posts already downloaded are skipped, and so is every file that is
  already in the folder (see *No repeats, and cleaning up old ones*). The "already downloaded" list lives in the extension (toolbar icon -> *Download history*, where you can clear a profile to force a full re-download).
- Toolbar icon -> settings: root folder name, parallel downloads, delay between Instagram pages.

## What works, and how

| Site | Single item | Download all | Method |
|---|---|---|---|
| Instagram | posts, carousels, reels, stories | yes (whole profile, paged, rate-limit aware) | watches the data Instagram's own page loads (a small page-world hook), falls back to the post's embed page, and pages a profile by replaying the page's own GraphQL request with each new cursor. Nothing here depends on Instagram's rotating query ids. |
| Facebook | photos, videos, reels, posts, stories | yes, experimental (scrolls the page) | a page-world hook learns the media addresses from Facebook's own GraphQL responses, and repeats the page's own photo/video request for other ids. Facebook changes often, so this is the most likely thing to need updates. |
| Pinterest | images, GIFs, video pins, idea pins | - | PinResource API, falls back to `og:image` upgraded to `/originals/` |
| Reddit | images, galleries, GIFs, v.redd.it videos, RedGIFs links | - | the post's `.json` |
| RedGIFs | videos (HD) | - | RedGIFs API via the background script |

## Any other website

Hover any picture or video, including videos in embedded players, and click the round button. Files go to `Downloads/<root>/web/<site>/`.

- **Pictures:** `<img>` (the largest `srcset` / linked original), CSS backgrounds, canvas and inline SVG.
- **Videos:** plain files, HLS (`.m3u8`) and DASH (`.mpd`) streams. When there are several qualities you get a list to pick from. Streams are downloaded and put together in the background: no tab is opened. A small box at the bottom left of the page shows the progress, with *Cancel*; the toolbar popup lists them too. You can go on browsing or close the page. If the browser is closed in the middle, the download starts again when it is back.
- **Output:** MP4 where the stream is MP4-based (separate video and audio are joined). Older MPEG-TS streams save as `.ts` (plays in VLC), and their separate audio, if any, as a second file.
- **Part of a video:** type *From* / *To* times in the list (HLS, DASH and the helper). Cuts fall on segment edges, a few seconds apart. Plain files can't be cut.
- **Live streams (HLS / DASH):** choose how many seconds before now (limited to what the server still keeps) and after now. They are recorded in the background; *Stop now and save* in the progress box ends early. (Closing the browser loses a live recording.)
- **Record it while it plays:** the fallback for any unprotected video, including WebRTC streams. Real time only, and some cross-site videos refuse it.
- **Not supported:** DRM-protected video (Netflix, Prime Video, Disney+, Spotify and the like).

## Right-click

Right-click a picture, video or audio file and choose **Download with BinDown**. This works even before website access is allowed. Videos whose player hides the address (streams) need the hover button instead.

## No button anywhere? (Firefox)

Firefox keeps access to websites switched off, always so after updating or reloading an older BinDown. A red **!** then shows on the toolbar icon, and a page opens with an **Allow on all websites** button.

## YouTube

Hover the video, click the button and choose **Record it while it plays**. It records at normal speed, in the quality now playing; *From* / *To* jump to that part first. Keep the tab visible and skip no ads into it (whatever plays is recorded). BinDown does not fetch YouTube's streams directly: that needs outside tools, and this extension installs nothing.
Downloading from YouTube is against its terms (use it for your own or permitted videos), and extension stores reject add-ons that do it.

## No repeats, and cleaning up old ones

- **Already in the folder:** before every save, a single click included, BinDown looks at what is really in the folder. A file that is there is not downloaded again and the message says *Already downloaded*. It doesn't matter which browser saved it, or whether BinDown's own list was cleared. A file you deleted can be downloaded again, and a broken-off one is replaced. (Firefox can only tell by the `.part` file beside it. An empty file without one counts as there until *Check my downloads* repairs it.)
- **Any website:** names there come from the page's title, so the same name can be another picture. What is already saved is recognised by its content (its size and first 64 KB) instead, but only if this browser saved it with this version or later; a different picture is saved with a number, e.g. `name (1).jpg`.
- **Reposts and retweets:** "Download all" (Reddit, X, Pinterest, RedGIFs) saves the same picture or video only once, even when many posts contain it. It recognises the media itself (the site's media id, or the content), remembers across runs, and still marks the repeat post as done. Toggle it, or clear the memory, in the toolbar popup.
- **Copies from earlier runs** are deleted by themselves when a folder is used again. Switch this off in the popup (*When a folder is used again, delete exact copies in it*). How much it can do depends on the browser:
  - Chrome with a chosen folder: every copy in that folder, after comparing every byte.
  - Chrome saving to Downloads: copies that are in Chrome's own download history.
  - Firefox: only what was saved since Firefox started. For older ones use the button below.
- **Check my downloads** (toolbar icon) does it for all folders at once, whichever browser saved the files; see the next section.
- Only copies in the **same folder** with exactly the same bytes are deleted; one always stays. A copy with another size or quality is kept. Deleted copies do not go to the Recycle Bin.

## Failed downloads: the record, retries and repairs

- **The record:** BinDown keeps a list of every file it saves and how that went, in the browser's own database (nothing is sent anywhere). It survives closing the browser. Each browser has its own. The first time, it is filled from the browser's download history: Chrome keeps all of it, Firefox shows an extension only what was downloaded since Firefox started.
- **In the background**, a minute after the browser starts and then every 15 minutes, what was cut off or failed is tried again: after 5 minutes, then 10, 20 and so on, six times. Switch it off in the popup (*Try failed downloads again by itself*). What you cancelled or deleted yourself is not brought back.
- **Dead addresses:** the addresses of Instagram, bdsmlr and other files expire. A new one can only come from the site, so those files wait until you have a page of that site open (logged in, if it needs that); BinDown then fetches them there, a few posts at a time. This works for Instagram, X, Reddit, Pinterest, bdsmlr and RedGIFs, not for Facebook, WhatsApp and ordinary websites. After four refusals, or when the post is gone, the file is given up and listed with the reason.
- **Check my downloads** (toolbar icon) is for what is already on your disk. Choose the BinDown folder in your Downloads (Firefox asks whether to "upload" it; that is only its wording for reading it, and nothing leaves your computer). It reads every file, notes it in the record, and lists what is wrong. Nothing changes until you tick what you want and click *Fix*:
  - exact copies: deleted;
  - videos named `.gif`, and other wrong endings: the real GIF is fetched from the site in a tab BinDown opens; where there is none, the file gets the ending that fits;
  - empty files and error pages saved as pictures: downloaded again; deleted if the site no longer has them;
  - short silent bdsmlr videos: made into GIFs on your computer, and the `.mp4` deleted once its GIF is saved (or kept, if you tick that). Not ticked at first, because GIFs take several times the space of the video; the page says how much. You can stop and go on later.
- If the site limits how much you may ask, the rest waits and is done while you use the site.
- **File names tell the truth:** each file's first bytes are looked at before it is saved, so a video sent under a `.gif` address (Reddit galleries do that) is saved as `.mp4` and opens in Windows. The real GIF is taken whenever the site has it.

## X (Twitter)

- Hover a post's photo/video -> round button on that photo/video, which saves all of the post's media (original-size photos, best-quality mp4 for videos/GIFs). A retweet saves the original's media; a quoted post's photo saves the quoted post's media. Works on X's rebuilt page (late 2026, no `data-testid` labels) and on the old one. BinDown learns posts from the data X's page loads, including what X's server streams in with a page opened directly. If a post's data still wasn't seen, what the page shows is used: photos at full size, GIFs from their file, and videos from the stream X's player loaded, which are joined in the background (a video that hasn't played yet has no stream: play it for a moment, then click again). A video whose best quality is refused falls back to the next one.
- Profile -> **Download all media**: scans the Media tab (or the Posts tab, optionally including retweets) by scrolling for you; you must be logged in, and X only exposes roughly the latest 3,000 posts of a timeline.
- Profile -> **Public timeline (no login needed)**: X's public embedded timeline, the latest ~100 posts with media; if X is blocked/geo-restricted for you it retries via the free proxies. Single posts the page can't load use the same public route.
- Proxies are used **only for public, login-free requests**. Your logged-in X session is never sent through a proxy, so it can't leak. Free proxies are unreliable (on my test network every default one failed), so you can edit the list in the popup.

## Two buttons on videos: Download and Preview

On videos / GIFs / RedGIFs posts a purple **play** button sits next to the teal **download** button. *Download* only downloads (the quality set in the toolbar popup, HD by default). *Preview* opens BinDown's own player (an extension page, so the site's security rules can't block the video): it plays with sound, shows HD/SD, tells you why a video can't load if it can't, has a **Load through a free proxy** button, and downloads the quality you pick.

## Firefox: allow the sites

Firefox keeps access to new sites switched off until you allow it. After loading/reloading the add-on: `about:addons` -> BinDown -> **Permissions** tab -> turn on "Access your data for sites in the x.com domain" (and twitter.com, plus any other site that shows no button).

## RedGIFs: sound, and when RedGIFs is blocked

- The preview now plays with sound and says whether the clip has an audio track. If one quality is silent, try the other (HD is the full file).
- If RedGIFs can't be reached, BinDown falls back to **Reddit's own copy** of the video (hosted by Reddit): it works when only RedGIFs is blocked, but is usually lower quality and silent, and it tells you when it used it.
- Reddit-hosted videos (v.redd.it) still come as a video file plus a separate `_audio` file; merge them with ffmpeg for one file with sound.

## The corner button

It sits where it covers the least on each site (Instagram/Pinterest: right edge, mid-height; Facebook/Reddit: bottom-left; WhatsApp: under the chat header). **Drag it anywhere** and it remembers; **double-click it** to put it back.

## RedGIFs blocked on your network?

Toolbar icon -> **Open the RedGIFs link downloader**: paste a link, preview, save HD or SD. It talks to RedGIFs' API directly (often reachable even when the website is blocked) and falls back to the free proxies in the settings.

## More features

- **Instagram stories:** open a story, then *Download this story* or *Download all stories from @user* (saves every story the viewer has loaded).
- **Facebook:** *Download all posts* walks every post on a profile/page one by one; stories: *Download this story*, or *Auto-save every story as it plays*.
- **WhatsApp Web (web.whatsapp.com):** hover a status/photo/video, or turn on *Auto-save every status as it plays*. Untested against a real account.
- **Pinterest:** open a board -> *Download whole board* (original size, resumes, skips what you have).
- **Reddit:** the panel has a form: subreddits and/or profiles (several at once, done one by one), sort (hot/new/top/rising/controversial), time range for top/controversial, how many posts (`100`, `10%` of the listing, or `all`), minimum score. Posts with no media are ignored. Reddit lists at most ~1000 posts per sort.
- **RedGIFs** (also inside Reddit posts): a player previews the video and you pick **HD or SD** (tick *Remember my choice*, or set it in the toolbar popup). In bulk Reddit jobs RedGIFs use HD (or SD if you set that). If RedGIFs can't be reached directly, BinDown retries through the **free proxies** listed in the popup (they see the RedGIFs address you request, not your accounts; free proxies are unreliable and may not pass the API's auth header).

## Limits to know about

- **Folder choice:** browser extensions can only write inside the browser's Downloads folder, so BinDown creates `Downloads/<root>/<username>/`. To change where that is, change the browser's download location (Chrome: Settings -> Downloads; Firefox: Settings -> Files and Applications).
- **Reddit videos** are served as separate video and audio streams. BinDown saves both (`name.mp4` and `name_audio.mp4`); merge with `ffmpeg -i v.mp4 -i v_audio.mp4 -c copy out.mp4` if you want one file.
- **Download all** runs from the open tab: closing it stops the job, but re-running resumes where it left off. Keep the Facebook tab visible while it scrolls.
- Instagram may rate-limit large profiles (HTTP 429). BinDown backs off and retries; if it stops, run it again later.
- Bulk-downloading other people's content may breach the sites' terms and the owners' copyright; use it for your own or permitted content.

## Layout

```
src/background.js        downloads queue, "already downloaded" store, cross-origin fetch
src/record.js            the record: one row for every file, in the browser's database
src/jobs.js              videos that have to be put together (streams), in the background
src/grab/                does that work: in Firefox's background, in Chrome in an invisible page
src/repair.js            keeps the record, tries failed downloads again in the background
src/content/core.js      hover button, panel UI, progress, bulk runner
src/content/common/same.js  finds files with the same content, tells what a file really is, deletes a download for good
src/content/common/clip.js  short silent .mp4 -> GIF (gif-encoder.js writes it, gif-worker.js / gif-pool.js run it aside)
src/content/sites/*.js   one file per site (detectTarget / resolve / context)
src/clean/               the "Check my downloads" page
src/popup/               settings + history
scripts/build.py         makes dist/chrome and dist/firefox, and with --store the public edition and its zips
public/                  the web page, its guide and both downloads: exactly what the public repository `bindown` holds
store/                   texts, pictures and reviewer notes for the extension stores
test/test.html           open via any static server; runs the parser and bulk-runner checks
```
