# Texts and pictures for the extension stores

Firefox: 1.0.0 submitted on 30 December 2026, https://addons.mozilla.org/firefox/addon/bindown/ (manage: https://addons.mozilla.org/developers/addon/bindown/edit). Mozilla wants the source with every version, because build.py leaves lines out: a zip of `src/`, `scripts/build.py` and `store/source-README.md` as `README.md`.

Packages: `python scripts/build.py --store` -> `dist/store/bindown-<version>-chrome.zip` (Chrome, Edge, Opera) and `-firefox.zip`.
`dist/store/bindown-chrome.zip` is the one people install by hand from the web page (its manifest has a `key`, which stores refuse).

| | |
|---|---|
| Name | BinDown |
| Page | https://linefollowingrobot.github.io/bindown/ |
| Privacy policy | https://linefollowingrobot.github.io/bindown/privacy.html |
| Support | https://github.com/linefollowingrobot/bindown/issues |
| Licence | All rights reserved |
| Language | English |
| Category | Chrome: Tools. Edge: Productivity. Firefox: Download Management; Photos, Music & Videos. Opera: Productivity |
| Mature content | no |

## Short description (at most 132 characters)

Save pictures and videos from the page you are on with one click. Skips what you already have. No account, no ads, no tracking.

## Description

BinDown puts a small button on the picture or video under your mouse. Click it, and the file is saved in your Downloads folder.

What you can do with it:

• Save a picture in the largest size the page offers.
• Save a video. When there are several qualities, choose one from a list. Type a start and end time to keep only a part.
• Keep browsing while long videos download in the background. A small box shows the progress.
• Right-click a picture, video or sound and choose "Download with BinDown".
• On Instagram, Facebook, Pinterest, Reddit and X, open the panel to save all the media of a profile, board or subreddit that you can see. Run it again later and it only fetches what is new.

It keeps your folder tidy:

• A file that is already in the folder is not downloaded again.
• Downloads that were cut off are tried again by themselves.
• "Check my downloads" finds copies, broken files and videos with the wrong ending among files you saved earlier. It changes nothing until you say so.

Private by design: BinDown has no server, no account, no ads and no statistics. Your settings and your list of downloads stay in your browser. It only contacts the websites you use it on.

What it does not do: BinDown does not work on YouTube. It cannot save copy-protected (DRM) video, and it does not get around paywalls or logins.

Please save only what is yours or what you have permission to keep. BinDown is not connected with any of the websites named here.

## Single purpose

BinDown saves pictures and videos from the web page the user is viewing to their Downloads folder.

## Why each permission is needed

- **downloads**: Saves the picture or video the user clicked. Also used to see whether that file is already in the folder, and whether a download was cut off, so it is not saved twice and can be tried again.
- **storage**: Keeps the user's settings and the list of posts already saved, on the user's computer.
- **unlimitedStorage**: The record of saved files, which prevents repeat downloads, can grow past the normal limit for people with many thousands of files. It never leaves the browser.
- **webRequest**: Many video players hide the address of the video. BinDown notes the address of video files and playlists while the page loads them, so the button can offer them. It only observes, blocks nothing, and forgets the list when the tab is closed.
- **declarativeNetRequestWithHostAccess**: Some servers only send a video when the request names the page that shows it. BinDown sets the Referer header on its own requests for the file the user asked for. Requests made by web pages are not changed.
- **scripting**: Shows the button in tabs that were already open when BinDown was installed, so the user does not have to refresh them.
- **contextMenus**: Adds "Download with BinDown" when right-clicking a picture, video or audio file.
- **alarms**: Tries failed downloads again later, at growing intervals.
- **offscreen**: Streamed videos arrive in many pieces. The offscreen page puts them together into one file in the background, which the service worker cannot do, and is closed when nothing is left to do.
- **Access to all websites**: The button has to appear on the picture or video under the mouse on whatever page the user is viewing, and pictures and videos are often on another server than the page.
- **Remote code**: none. All code is in the package.

## Data

Nothing is collected or sent to the developer or to third parties. What BinDown reads (page content, addresses of media) is used on the user's computer to find and save the file.

## Notes for reviewers

No account is needed. To try it: open any page with pictures, move the mouse over one and click the round teal button at its top right corner. The file is saved in Downloads/BinDown.

The JavaScript in the package is hand-written and not minified, bundled or obfuscated. There are no libraries. A small build script (Python, standard library) copies the files, writes manifest.json, and leaves out the parts that belong to another edition; it changes nothing else.

BinDown does nothing on YouTube, including YouTube players inside other pages: see exclude_matches in manifest.json and the first lines of content/sites/generic.js. DRM-protected video is detected and refused.
