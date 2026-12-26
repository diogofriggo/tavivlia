# τα βιβλία / ta vivlia

τα βιβλία is a static progressive web app for DRM-free, reflowable EPUBs and PDFs. Imported books and covers live in IndexedDB. Reading position, font size, and theme are saved in local browser storage. There is no account or backend.

## Hosted app

[Open τα βιβλία on GitHub Pages](https://diogofriggo.github.io/tavivlia/).

## Run locally

From this directory, run:

```sh
python3 -m http.server 8765 --bind 127.0.0.1
```

Open `http://127.0.0.1:8765/` in a browser. For an Android phone connected through ADB, run `adb reverse tcp:8765 tcp:8765` and open the same URL in Chrome on the phone.

## Publish

Run `./publish.sh "What changed"`. It stamps the current time into `build.js` and the cache name in `sw.js`, then pushes this directory to GitHub Pages. The library shows that time at the bottom, so you can tell which version is running. An installed app checks for a new version whenever it is opened or returned to, and downloads it in the background. It switches by itself while the library is showing; while a book is open, it waits until you go back to the library or restart the app.

## Install on Android

Serve this directory over HTTPS for ongoing use. Open its URL in Android Chrome, tap **Install app**, then confirm the Chrome prompt. If the prompt is unavailable, the button shows how to install from the Chrome menu. Launch τα βιβλία from the home screen to access the library and reader. Open the installed app online once and import a book before going offline.

Chrome launches the installed app in full screen. Older installations may keep showing the system bars until Chrome updates their display mode.

The library is tied to the browser profile and site address. Keep the original EPUBs and PDFs so you can reimport them if Chrome clears the site's data or the app moves to a different address.

## Turn pages

Swipe left or tap the right edge to advance. Swipe right or tap the left edge to go back. On a keyboard, use the left and right arrow keys while the reading page is focused. Tap the chapter and page counter, swipe down from near the top of the reading page, or press Enter while the page is focused to open the reading controls. Tap a chapter in the table of contents to jump to it, or tap the counter again or outside the panel to dismiss it. In a PDF, double-tap the center of the page to undo zoom.

## EPUB support

The reader follows the EPUB spine and uses the EPUB 3 navigation document or EPUB 2 NCX for the table of contents when available. It displays text, common XHTML formatting, supported raster images, and links between sections. It applies its own reading styles and skips scripts, publisher stylesheets, and remote resources. Fixed-layout books and DRM are outside the supported scope. Imports are limited to 100 MB compressed and 250 MB expanded.

The ZIP reader is fflate 0.8.2, vendored with its license in `vendor/`.

## PDF support

PDFs retain their original page layout. Use the reading controls to zoom or jump to a page. Each document remembers its page separately, along with one zoom and sideways position for portrait and another for landscape. Turn on vertical scroll (the ↕ button) to read the whole document as one continuously scrolling column instead of turning one page at a time. It is off by default. Pinch to zoom in either mode. Files up to 100 MB can be opened locally, including offline after the app has cached its resources.

PDF rendering uses PDF.js 6.5.438, vendored with its licenses in `vendor/pdfjs/`.
