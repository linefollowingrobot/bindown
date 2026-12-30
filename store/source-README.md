# Building BinDown for Firefox

Requirements: any system with Python 3.10 or newer (Windows, macOS or Linux). To install it, use the installer from
https://www.python.org/downloads/ or your system's package manager. Only Python's standard library is used; npm,
node and other packages are not needed. Tested on Windows 11 with Python 3.11.9. On some systems the command is python3.

1. Unpack this archive.
2. In its folder, run: python scripts/build.py --store
3. The result is dist/store/bindown-1.0.0-firefox.zip (unpacked: dist/store/firefox).

All JavaScript in src/ is hand-written. There are no libraries, and nothing is minified, bundled or obfuscated.

What the script does: it copies the files from src/, writes manifest.json, draws the icons, and leaves out the parts
that belong to another edition, which is not published. Those parts are marked in the source: lines between //#full
and //#end (in HTML <!--#full--> and <!--#end-->) are left out, and lines after //#store that start with //~ are
used in their place. The files in FULL_ONLY at the top of build.py are left out as a whole.
