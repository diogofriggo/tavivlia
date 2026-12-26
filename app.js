import { readEpub } from "./epub.js";
import { built } from "./build.js";

const get = id => document.getElementById(id);
const reader = get("reader");
const chapter = get("chapter");
const pdfSheet = get("pdf-sheet");
const pdfNavigation = get("pdf-navigation");
const pdfPage = get("pdf-page");
const flow = get("chapter-flow");
const contents = get("contents");
const search = get("book-search");
const shelf = get("books");
const readerControls = get("reader-controls");
const readerMenu = get("reader-menu");
const readingChapter = get("reading-chapter");
const readingPages = get("reading-pages");
const readingStatus = get("reading-pages-label");
const pdfVerticalButton = get("pdf-vertical");
const storage = localStorage;
const database = new Promise((resolve, reject) => {
  const request = indexedDB.open("leaf-reader", 1);
  request.onupgradeneeded = () => request.result.createObjectStore("books", { keyPath: "id" });
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
let current;
let coverUrls = [];
let chapterUrls = [];
let fontSize = Number(storage.getItem("fontSize")) || 19;
let pdfVertical = storage.getItem("pdfVertical") === "1";
let busy = false;
let resizedWhileBusy = false;
let pinch = null;
let pdfMotion = null;

function status(message = "") {
  get("status").textContent = message;
}

async function books(mode, operation) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("books", mode);
    const request = operation(transaction.objectStore("books"));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

function release(urls) {
  for (const url of urls) URL.revokeObjectURL(url);
  urls.length = 0;
}

function syncStatusBar() {
  const color = getComputedStyle(root).getPropertyValue(current ? "--surface" : "--paper").trim();
  document.querySelector('meta[name="theme-color"]').content = color;
}

async function showLibrary() {
  savePosition();
  const pdf = current?.pdf;
  current = null;
  syncStatusBar();
  storage.removeItem("openBook");
  flow.replaceChildren();
  pdfSheet.replaceChildren();
  if (pdf) await pdf.close().catch(() => {});
  release(chapterUrls);
  readerControls.close();
  reader.hidden = true;
  get("library").hidden = false;
  const records = await books("readonly", store => store.getAll());
  release(coverUrls);
  shelf.replaceChildren();
  const legacy = [];
  const openedAt = record => Number(storage.getItem("opened:" + record.id)) || 0;
  const addedAt = record => record.addedAt ?? record.file.lastModified ?? 0;
  records.sort((a, b) => {
    const first = openedAt(a);
    const second = openedAt(b);
    if (first || second) return second - first || a.title.localeCompare(b.title);
    return addedAt(b) - addedAt(a) || a.title.localeCompare(b.title);
  });
  for (const record of records) {
    const row = document.createElement("li");
    row.dataset.title = record.title;
    const open = document.createElement("button");
    open.type = "button";
    open.className = "book-open";
    const poster = document.createElement("span");
    poster.className = "book-cover";
    poster.setAttribute("aria-hidden", "true");
    if (record.cover) {
      const cover = document.createElement("img");
      cover.src = URL.createObjectURL(record.cover);
      cover.alt = "";
      coverUrls.push(cover.src);
      poster.append(cover);
    } else {
      poster.classList.add("book-cover-placeholder");
      poster.textContent = record.title;
    }
    const title = document.createElement("span");
    title.className = "book-name";
    title.textContent = record.title;
    const progress = document.createElement("span");
    progress.className = "book-progress";
    const saved = storage.getItem("position:" + record.id);
    const location = decodePosition(saved);
    progress.textContent = progressLabel(location?.percent ?? (location ? null : 0));
    if (location && !Number.isInteger(location.percent)) legacy.push({ record, progress, saved, location });
    open.append(poster, title, progress);
    open.onclick = () => run(async () => openBook(record, await readBook(record.file)));

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "book-remove";
    remove.setAttribute("aria-label", "Remove " + record.title);
    const removeIcon = document.createElement("span");
    removeIcon.setAttribute("aria-hidden", "true");
    remove.append(removeIcon);
    remove.onclick = () => run(async () => {
      await books("readwrite", store => store.delete(record.id));
      storage.removeItem("position:" + record.id);
      storage.removeItem("opened:" + record.id);
      await showLibrary();
    });
    row.append(open, remove);
    shelf.append(row);
  }
  filterBooks();
  if (legacy.length) void backfillProgress(legacy);
}

function decodePosition(saved) {
  try {
    return JSON.parse(saved);
  } catch {
    return null;
  }
}

function progressLabel(percent) {
  return percent === null ? "In progress" : `${percent}% read`;
}

async function backfillProgress(entries) {
  for (const { record, progress, saved, location } of entries) {
    const key = "position:" + record.id;
    if (!progress.isConnected || storage.getItem(key) !== saved) continue;
    const urls = [];
    try {
      const epub = await readEpub(record.file);
      const section = location.section;
      if (!Number.isInteger(section) || section < 0 || section >= epub.chapters.length) continue;
      const content = epub.render(section, () => {}, urls);
      const fraction = ((location.index || 0) + (location.fraction || 0)) / (content.childElementCount || 1);
      const percent = epub.percentAt(section, fraction);
      if (progress.isConnected && storage.getItem(key) === saved) {
        storage.setItem(key, JSON.stringify({ ...location, percent }));
        progress.textContent = progressLabel(percent);
      }
    } catch {
      // The book remains available if an older position cannot be estimated.
    } finally {
      release(urls);
    }
  }
}

function searchText(text) {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

function filterBooks() {
  const query = searchText(search.value.trim());
  let matches = 0;
  for (const book of shelf.children) {
    book.hidden = !searchText(book.dataset.title).includes(query);
    if (!book.hidden) matches++;
  }
  const empty = get("empty");
  empty.hidden = matches > 0;
  empty.textContent = shelf.childElementCount ? "No books match your search." : "Open an EPUB or PDF to start reading.";
}

search.addEventListener("input", filterBooks);

function pageWidth() {
  return chapter.getBoundingClientRect().width;
}

function lastPage() {
  return Math.max(0, Math.round((flow.scrollWidth - flow.getBoundingClientRect().width) / pageWidth()));
}

function pageFor(rect) {
  return Math.floor((rect.left - flow.getBoundingClientRect().left + 0.5) / pageWidth());
}

function position() {
  for (const [index, block] of [...flow.children].entries()) {
    const rects = [...block.getClientRects()];
    const fragment = rects.findIndex(rect => pageFor(rect) === current.page);
    if (fragment >= 0) return { section: current.index, page: current.page, index,
      fraction: fragment / rects.length };
  }
  return { section: current.index, page: current.page };
}

function savePosition(finished = false) {
  if (!current) return;
  const { index, page, last, epub, pdf, zoom } = current;
  if (pdf) {
    trackPdfCentre();
    const views = { ...current.views, [current.orientation]: { zoom, centre: current.centre } };
    if (current.vertical && current._layout && current._wraps) {
      const anchor = pdfScrollAnchor();
      const complete = anchor.page === pdf.pages - 1 &&
        chapter.scrollTop + chapter.clientHeight >= chapter.scrollHeight - 8;
      const percent = complete ? 100 :
        Math.min(99, Math.round(100 * chapter.scrollTop / Math.max(1, current._layout.total)));
      current.location = { page: anchor.page, views, percent, vertical: true, fraction: anchor.fraction };
    } else {
      const complete = page === pdf.pages - 1 && (page > 0 || finished || current.location?.percent === 100);
      const percent = complete ? 100 : Math.floor(100 * page / pdf.pages);
      current.location = { page, views, percent };
    }
    storage.setItem("position:" + current.id, JSON.stringify(current.location));
    return;
  }
  const atEnd = index === epub.chapters.length - 1 && page === last;
  const complete = atEnd && (finished || index > 0 || page > 0 || current.location?.percent === 100);
  const percent = complete ? 100 : epub.percentAt(index, page / (last + 1));
  current.location = { ...position(), percent };
  storage.setItem("position:" + current.id, JSON.stringify(current.location));
}

function showPage(page, animate = false) {
  const last = lastPage();
  current.last = last;
  current.page = Math.max(0, Math.min(page, last));
  flow.toggleAttribute("data-turning", animate);
  flow.style.setProperty("--page-offset", -current.page * pageWidth() + "px");
  updatePageCounter(current.page, last);
}

function updatePageCounter(page, last) {
  const pages = `${page + 1}/${last + 1}`;
  if (readingPages.textContent !== pages) readingPages.textContent = pages;
  const announcement = `${readingChapter.textContent}, page ${page + 1} of ${last + 1}`;
  if (readingStatus.textContent !== announcement) readingStatus.textContent = announcement;
}

function pdfViewport() {
  const style = getComputedStyle(chapter);
  const width = chapter.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const height = chapter.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  return { width: Math.max(1, width), height: Math.max(1, height) };
}

function pdfPageElement(y) {
  if (!current.vertical) return pdfSheet.firstElementChild;
  if (y === undefined) return current._layout && current._wraps?.[pdfPageAtScroll()];
  return current._wraps?.find(wrap => wrap.getBoundingClientRect().bottom > y) || current._wraps?.at(-1);
}

const landscape = matchMedia("(orientation: landscape)");
const pdfOrientation = () => landscape.matches ? "landscape" : "portrait";

// Each document keeps one zoom and sideways position per orientation.
function pdfView(views, orientation) {
  const { zoom, centre } = views?.[orientation] || {};
  return { zoom: Math.min(3, Math.max(1, zoom || 1)), centre: centre ?? .5 };
}

function followPdfOrientation() {
  const orientation = pdfOrientation();
  if (orientation === current.orientation) return;
  current.views = { ...current.views, [current.orientation]: { zoom: current.zoom, centre: current.centre } };
  Object.assign(current, { orientation }, pdfView(current.views, orientation));
  applyFont();
}

// `centre` is the point across the page, from 0 to 1, in the middle of the screen. It is
// kept when turning pages and saved with the zoom.
function trackPdfCentre() {
  if (pinch || pdfMotion) return; // The page is not where it will end up.
  if (pdfOrientation() !== current.orientation) return; // Rotated, but not laid out again yet.
  const page = pdfPageElement()?.getBoundingClientRect();
  if (!page?.width) return;
  const view = chapter.getBoundingClientRect();
  current.centre = Math.min(1, Math.max(0, (view.left + view.width / 2 - page.left) / page.width));
}

function applyPdfCentre() {
  const page = pdfPageElement()?.getBoundingClientRect();
  if (!page) return;
  const view = chapter.getBoundingClientRect();
  chapter.scrollLeft += page.left + current.centre * page.width - (view.left + view.width / 2);
}

// Remembers what is under a point on the screen, to put it back there after zooming.
function pdfFocus(x, y) {
  const element = pdfPageElement(y);
  if (!element) return null;
  const page = element.getBoundingClientRect();
  return { index: current._wraps?.indexOf(element), x, y,
    across: (x - page.left) / page.width, down: (y - page.top) / page.height };
}

function applyPdfFocus({ index, x, y, across, down }) {
  const page = pdfZoomRect(index);
  chapter.scrollLeft += page.left + across * page.width - x;
  chapter.scrollTop += page.top + down * page.height - y;
}

function invalidatePdfLayout() {
  if (!current) return;
  stopPdfRenders();
  current._layout = null;
  current._wraps = null;
  current._canvases = [];
}

function stopPdfRenders() {
  for (const { abort } of current?._pending?.values() || []) abort.abort();
  current?._pending?.clear();
}

// Draws a page at a scale. A page already on screen keeps its element and its old
// picture until the new one is ready, so it sharpens without going blank.
function drawPdfPage(index, scale, existing, place) {
  const book = current;
  const pending = book._pending.get(index);
  if (pending?.scale === scale) return pending.promise;
  pending?.abort.abort();
  const abort = new AbortController();
  const entry = { scale, abort };
  entry.promise = book.pdf.renderAt(index, scale, { signal: abort.signal }).then(canvas => {
    if (abort.signal.aborted) return;
    if (existing) {
      existing.width = canvas.width;
      existing.height = canvas.height;
      existing.getContext("2d").drawImage(canvas, 0, 0);
      existing.drawnScale = scale;
      canvas.width = 0;
    } else {
      canvas.drawnScale = scale;
      place(canvas);
    }
  }).catch(() => {}).finally(() => {
    if (book._pending.get(index) === entry) book._pending.delete(index);
  });
  book._pending.set(index, entry);
  return entry.promise;
}

async function showPdfBookPage(index) {
  const page = Math.max(0, Math.min(index, current.pdf.pages - 1));
  const viewport = pdfViewport();
  const size = await current.pdf.pageSize(page);
  const base = Math.min(viewport.width / size.width, viewport.height / size.height);
  current._viewport = viewport;
  stopPdfRenders();
  const canvas = await current.pdf.renderAt(page, base * current.zoom);
  stopPdfMotion();
  canvas.drawnScale = base * current.zoom;
  current._book = { size, base };
  pdfSheet.replaceChildren(canvas);
  chapter.scrollTop = 0;
  applyPdfCentre();
  current.page = page;
  pdfPage.value = String(page + 1);
  reader.toggleAttribute("data-pdf-zoomed", current.zoom > 1);
  updatePageCounter(page, current.pdf.pages - 1);
  savePosition();
}

async function ensurePdfLayout() {
  if (current._layout) return current._layout;
  const viewport = pdfViewport();
  const sizes = [];
  for (let index = 0; index < current.pdf.pages; index++) {
    sizes.push(await current.pdf.pageSize(index));
  }
  current._layout = pdfColumn(viewport, sizes, current.zoom);
  return current._layout;
}

// Everything, gaps included, grows in proportion to the zoom, as it does under a pinch.
function pdfColumn(viewport, sizes, zoom) {
  let top = 0;
  const entries = sizes.map(size => {
    const scale = viewport.width / size.width * zoom;
    const entry = { scale, width: size.width * scale, height: Math.max(1, size.height * scale) + 16 * zoom, top };
    top += entry.height;
    return entry;
  });
  return { viewport, sizes, entries, total: top };
}

function buildPdfWrappers() {
  const layout = current._layout;
  current._wraps = layout.entries.map((entry, index) => {
    const wrap = document.createElement("div");
    wrap.className = "pdf-page";
    wrap.style.height = entry.height + "px";
    wrap.style.width = entry.width + "px";
    wrap.dataset.page = String(index);
    return wrap;
  });
  current._canvases = layout.entries.map(() => null);
  pdfSheet.replaceChildren(...current._wraps);
}

function pdfPageAtScroll() {
  const layout = current._layout;
  const anchor = chapter.scrollTop + Math.min(chapter.clientHeight * .25, 48);
  let page = 0;
  for (let index = 0; index < layout.entries.length; index++) {
    if (layout.entries[index].top <= anchor) page = index;
    else break;
  }
  return page;
}

function pdfScrollAnchor() {
  const layout = current._layout;
  const page = pdfPageAtScroll();
  const entry = layout.entries[page];
  const fraction = entry.height > 0 ? (chapter.scrollTop - entry.top) / entry.height : 0;
  return { page, fraction: Math.max(0, Math.min(1, fraction)) };
}

function pdfVisibleRange() {
  const layout = current._layout;
  const start = chapter.scrollTop - chapter.clientHeight * 2;
  const end = chapter.scrollTop + chapter.clientHeight * 3;
  const range = [];
  for (let index = 0; index < layout.entries.length; index++) {
    const entry = layout.entries[index];
    if (entry.top < end && entry.top + entry.height > start) range.push(index);
  }
  return range;
}

async function renderPdfWindow() {
  const layout = current._layout;
  if (!layout || !current._wraps || pinch) return;
  const visible = new Set(pdfVisibleRange());
  for (let index = 0; index < layout.entries.length; index++) {
    if (visible.has(index)) continue;
    current._pending.get(index)?.abort.abort();
    current._pending.delete(index);
    if (current._canvases[index]) {
      current._wraps[index].replaceChildren();
      current._canvases[index] = null;
    }
  }
  const { _wraps: wraps, _canvases: canvases } = current;
  // Pages on screen first, then their neighbours.
  const near = index => Math.abs(layout.entries[index].top + layout.entries[index].height / 2 -
    chapter.scrollTop - chapter.clientHeight / 2);
  await Promise.all([...visible].sort((a, b) => near(a) - near(b)).map(index => {
    const { scale } = layout.entries[index];
    const existing = canvases[index];
    if (existing?.drawnScale === scale) return;
    return drawPdfPage(index, scale, existing, canvas => {
      canvases[index] = canvas;
      wraps[index].replaceChildren(canvas);
    });
  }));
}

function updatePdfScrollPage() {
  const page = pdfPageAtScroll();
  if (page === current.page) return;
  current.page = page;
  pdfPage.value = String(page + 1);
  updatePageCounter(page, current.pdf.pages - 1);
}

function scrollPdfToPage(page) {
  if (!current?._layout) return;
  const target = current._layout.entries[Math.max(0, Math.min(page, current.pdf.pages - 1))].top;
  chapter.scrollTo({ top: target, behavior: "smooth" });
}

async function showPdfVertical(anchor) {
  const resolved = anchor || (current._layout ? pdfScrollAnchor() : {
    page: Number.isInteger(current.location?.page) ? current.location.page : current.page || 0,
    fraction: Number.isFinite(current.location?.fraction) ? current.location.fraction : 0
  });
  const layout = await ensurePdfLayout();
  stopPdfMotion();
  if (!current._wraps || current._wraps.length !== layout.entries.length) buildPdfWrappers();
  const entry = layout.entries[Math.max(0, Math.min(resolved.page, layout.entries.length - 1))];
  const target = entry.top + entry.height * Math.max(0, Math.min(1, resolved.fraction));
  const maxScroll = Math.max(0, layout.total - chapter.clientHeight);
  chapter.scrollTop = Math.max(0, Math.min(target, maxScroll));
  applyPdfCentre();
  await renderPdfWindow();
  current.page = null; // Refreshes the counter even if the page is unchanged.
  updatePdfScrollPage();
  reader.toggleAttribute("data-pdf-zoomed", false);
  savePosition();
}

async function showPdfPage(index) {
  if (current.vertical) {
    if (Number.isInteger(index)) {
      const page = Math.max(0, Math.min(index, current.pdf.pages - 1));
      await showPdfVertical({ page, fraction: 0 });
    } else {
      await showPdfVertical();
    }
    return;
  }
  await showPdfBookPage(index);
}


function restorePosition(location) {
  const block = flow.children[location?.index];
  const rects = block?.getClientRects();
  const rect = rects?.[Math.floor((location?.fraction || 0) * (rects.length || 1))];
  showPage(rect ? pageFor(rect) : location?.page || 0);
}

async function showChapter(index, fragment = "", location) {
  const urls = [];
  let rendered;
  try {
    rendered = current.epub.render(index, (destination, id) => run(() => showChapter(destination, id)), urls);
  } catch (error) {
    release(urls);
    throw error;
  }
  release(chapterUrls);
  chapterUrls = urls;
  current.index = index;
  const title = current.epub.toc.find(entry => entry.index === index)?.label || `Chapter ${index + 1}`;
  if (readingChapter.textContent !== title) readingChapter.textContent = title;
  flow.replaceChildren(rendered);
  showPage(0);
  let active = current.epub.toc.findIndex(entry => entry.index === index &&
    (!fragment || entry.fragment === fragment));
  if (active < 0) active = current.epub.toc.findIndex(entry => entry.index === index);
  contents.querySelector('[aria-current]')?.removeAttribute("aria-current");
  contents.children[active]?.firstElementChild.setAttribute("aria-current", "location");
  await Promise.all([...flow.querySelectorAll("img")].map(image => image.decode().catch(() => {})));
  if (fragment) {
    const anchor = [...flow.querySelectorAll("[data-epub-id]")].find(node => node.dataset.epubId === fragment);
    showPage(anchor ? pageFor(anchor.getClientRects()[0] || anchor.getBoundingClientRect()) : 0);
  } else if (location === "end") {
    showPage(lastPage());
  } else {
    restorePosition(location);
  }
  savePosition();
}

async function readBook(file) {
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
    const { readPdf } = await import("./pdf.js");
    return readPdf(file);
  }
  return readEpub(file);
}

async function openBook(record, book) {
  const location = decodePosition(storage.getItem("position:" + record.id));
  const pdf = book.format === "pdf";
  // Positions saved before views existed have a single zoom, used for both orientations.
  const views = location?.views || { portrait: location, landscape: location };
  const orientation = pdfOrientation();
  const index = !pdf && location?.section >= 0 && location.section < book.chapters.length ? location.section : 0;
  current = pdf
    ? { id: record.id, pdf: book, views, orientation, ...pdfView(views, orientation), location,
        page: location?.page || 0, vertical: pdfVertical,
        _layout: null, _wraps: null, _canvases: [], _pending: new Map() }
    : { id: record.id, epub: book, index, location };
  reader.dataset.format = pdf ? "pdf" : "epub";
  reader.toggleAttribute("data-pdf-zoomed", false);
  reader.toggleAttribute("data-pdf-vertical", pdf && pdfVertical);
  pdfVerticalButton.hidden = !pdf;
  updatePdfToggles();
  flow.hidden = pdf;
  pdfSheet.hidden = !pdf;
  get("contents-title").hidden = pdf;
  contents.hidden = pdf;
  pdfNavigation.hidden = !pdf;
  if (pdf) {
    pdfPage.max = String(book.pages);
    readingChapter.textContent = record.title;
    contents.replaceChildren();
  } else {
    contents.replaceChildren(...book.toc.map(entry => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = entry.label;
      button.onclick = () => run(async () => {
        readerControls.close();
        await showChapter(entry.index, entry.fragment);
        chapter.focus({ preventScroll: true });
      });
      item.append(button);
      return item;
    }));
  }
  get("book-title").textContent = record.title;
  reader.hidden = false;
  get("library").hidden = true;
  applyFont();
  syncStatusBar();
  try {
    if (pdf) {
      if (current.vertical) await showPdfVertical();
      else await showPdfPage(location?.page || 0);
    } else await showChapter(index, "", location);
  } catch (error) {
    if (pdf) await book.close().catch(() => {});
    current = null;
    await showLibrary();
    throw error;
  }
  storage.setItem("openBook", record.id);
  storage.setItem("opened:" + record.id, String(Date.now()));
}

async function run(operation) {
  if (busy) return;
  busy = true;
  status();
  try {
    await operation();
  } catch (error) {
    status(error?.message || "The reader could not complete that action.");
  } finally {
    busy = false;
    if (resizedWhileBusy) {
      resizedWhileBusy = false;
      if (current?.pdf) relayoutPdf();
    }
    applyUpdate();
  }
}

// A new version downloads in the background and waits. It takes over when the app is next
// started, or here, by reloading the library when that interrupts nothing.
let registration;
let choosingFile = false;
let applyingUpdate = false;
function applyUpdate() {
  if (!registration?.waiting || applyingUpdate || current || busy || choosingFile || document.hidden ||
    search.value || get("status").textContent) return;
  applyingUpdate = true;
  navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), { once: true });
  registration.waiting.postMessage("activate");
}
function checkForUpdate() {
  if (document.hidden) return;
  applyUpdate();
  registration?.update().catch(() => {}); // Offline: try again next time.
}
navigator.serviceWorker?.ready.then(ready => {
  registration = ready;
  const follow = worker => worker?.addEventListener("statechange", applyUpdate);
  follow(registration.installing);
  registration.addEventListener("updatefound", () => follow(registration.installing));
  checkForUpdate(); // Chrome's own check at launch can come many seconds later.
});
document.addEventListener("visibilitychange", checkForUpdate);
get("file").addEventListener("click", () => { choosingFile = true; });
get("file").addEventListener("cancel", () => { choosingFile = false; });

get("file").onchange = event => {
  choosingFile = false;
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;
  run(async () => {
    status("Opening " + file.name + "…");
    const book = await readBook(file);
    const pdf = book.format === "pdf";
    const cover = pdf ? await book.cover().catch(() => null) : book.cover;
    const record = { id: crypto.randomUUID(), file, title: book.title, cover, addedAt: Date.now() };
    await openBook(record, book);
    try {
      await books("readwrite", store => store.put(record));
    } catch (error) {
      await showLibrary();
      storage.removeItem("position:" + record.id);
      storage.removeItem("opened:" + record.id);
      throw error;
    }
    status();
  });
};
get("shelf-button").onclick = () => run(async () => {
  await showLibrary();
  get("file").focus();
});
pdfNavigation.onsubmit = event => {
  event.preventDefault();
  run(async () => {
    readerControls.close();
    await showPdfPage(pdfPage.valueAsNumber - 1);
    chapter.focus({ preventScroll: true });
  });
};

function openReaderControls() {
  if (readerControls.open) return;
  chapter.focus({ preventScroll: true });
  readerControls.append(readerMenu);
  readerMenu.setAttribute("aria-expanded", "true");
  readerControls.showModal();
  const active = contents.querySelector('[aria-current="location"]');
  if (active) {
    const listBounds = contents.getBoundingClientRect();
    const itemBounds = active.getBoundingClientRect();
    contents.scrollTop += itemBounds.top - listBounds.top + (itemBounds.height - listBounds.height) / 2;
  }
}

readerMenu.onclick = () => {
  if (readerControls.open) readerControls.close();
  else {
    openReaderControls();
    readerMenu.focus({ preventScroll: true });
  }
};

readerControls.addEventListener("close", () => {
  readerControls.before(readerMenu);
  readerMenu.setAttribute("aria-expanded", "false");
});

let backdropPointer;
readerControls.addEventListener("pointerdown", event => {
  backdropPointer = event.target === readerControls ? event.pointerId : null;
});
readerControls.addEventListener("pointerup", event => {
  if (event.target === readerControls && backdropPointer === event.pointerId) {
    event.preventDefault();
    readerControls.close();
  }
  backdropPointer = null;
});
readerControls.addEventListener("pointercancel", () => { backdropPointer = null; });

function turnPage(direction) {
  return run(async () => {
    if (!current) return;
    const target = current.page + direction;
    if (current.pdf) {
      if (current.vertical) return;
      if (target >= 0 && target < current.pdf.pages) await showPdfPage(target);
      else if (direction > 0) savePosition(true);
      return;
    }
    if (target >= 0 && target <= lastPage()) {
      showPage(target, true);
      savePosition();
      return;
    }
    const section = current.index + direction;
    if (section >= 0 && section < current.epub.chapters.length) {
      await showChapter(section, "", direction < 0 ? "end" : undefined);
    } else if (direction > 0) {
      savePosition(true);
    }
  });
}

const touchSpan = ([a, b]) => ({
  x: (a.clientX + b.clientX) / 2,
  y: (a.clientY + b.clientY) / 2,
  distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
});
chapter.addEventListener("touchstart", event => {
  if (!current?.pdf || event.touches.length < 2) return;
  if (event.cancelable) event.preventDefault();
  if (event.touches.length > 2) {
    endPinch();
    return;
  }
  const span = touchSpan(event.touches);
  if (busy || pinch || !span.distance) return;
  stopPdfMotion();
  const focus = pdfFocus(span.x, span.y);
  if (!focus) return;
  stopPdfRenders(); // Leaves the whole frame budget to the gesture.
  const sheet = pdfSheet.getBoundingClientRect();
  pinch = { start: span, end: span, zoom: current.zoom, ratio: 1, focus,
    sheet: { left: sheet.left, top: sheet.top }, scroll: { left: chapter.scrollLeft, top: chapter.scrollTop } };
  keepPdfScrollRange();
  pdfSheet.style.willChange = "transform";
}, { passive: false });
chapter.addEventListener("touchmove", event => {
  if (!pinch || event.touches.length !== 2) return;
  if (event.cancelable) event.preventDefault();
  pinch.end = touchSpan(event.touches);
  pinch.frame ??= requestAnimationFrame(drawPinch);
}, { passive: false });
chapter.addEventListener("touchend", endPinch);
chapter.addEventListener("touchcancel", endPinch);

function drawPinch() {
  if (!pinch) return;
  pinch.frame = null;
  const { start, end, zoom, sheet, scroll } = pinch;
  const ratio = Math.min(3 / zoom, Math.max(1 / zoom, end.distance / start.distance));
  pinch.ratio = ratio;
  // Keeps the point first pinched under the fingers, even if the browser scrolls meanwhile.
  const x = end.x - sheet.left - ratio * (start.x - sheet.left) + chapter.scrollLeft - scroll.left;
  const y = end.y - sheet.top - ratio * (start.y - sheet.top) + chapter.scrollTop - scroll.top;
  pdfSheet.style.transform = `translate(${x}px, ${y}px) scale(${ratio})`;
}

function endPinch() {
  if (!pinch) return;
  cancelAnimationFrame(pinch.frame);
  if (!current?.pdf || busy) {
    pinch = null;
    stopPdfMotion();
    return;
  }
  drawPinch();
  const { zoom, ratio, focus, end } = pinch;
  const before = pdfZoomRect(focus.index);
  pinch = null;
  commitPdfZoom(zoom * ratio, { ...focus, x: end.x, y: end.y }, before);
}

// Holds the scrollable area at its present size, so that shrinking the page for a moment
// does not make the browser scroll.
const scrollKeeper = document.createElement("div");
scrollKeeper.className = "pdf-scroll-keeper";
function keepPdfScrollRange() {
  scrollKeeper.remove();
  scrollKeeper.style.width = chapter.scrollWidth + "px";
  scrollKeeper.style.height = chapter.scrollHeight + "px";
  chapter.append(scrollKeeper);
}

function stopPdfMotion() {
  pdfMotion?.cancel();
  pdfMotion = null;
  scrollKeeper.remove();
  pdfSheet.style.transform = pdfSheet.style.willChange = "";
}

function pdfZoomRect(index) {
  return (current.vertical ? current._wraps[index] : pdfSheet.firstElementChild).getBoundingClientRect();
}

// Lays the page out at a new zoom at once, reusing its picture, then glides from where it
// was on screen to where it belongs and redraws it sharply.
function commitPdfZoom(zoom, focus, before) {
  stopPdfMotion();
  current.zoom = Math.min(3, Math.max(1, zoom));
  if (current.vertical) {
    const layout = current._layout = pdfColumn(current._layout.viewport, current._layout.sizes, current.zoom);
    layout.entries.forEach((entry, index) => {
      const wrap = current._wraps[index];
      wrap.style.width = entry.width + "px";
      wrap.style.height = entry.height + "px";
      const canvas = current._canvases[index];
      if (!canvas) return;
      canvas.style.width = entry.width + "px";
      canvas.style.height = layout.sizes[index].height * entry.scale + "px";
    });
  } else {
    const { size, base } = current._book;
    const canvas = pdfSheet.firstElementChild;
    canvas.style.width = size.width * base * current.zoom + "px";
    canvas.style.height = size.height * base * current.zoom + "px";
    reader.toggleAttribute("data-pdf-zoomed", current.zoom > 1);
  }
  applyPdfFocus(focus);
  if (current.vertical) updatePdfScrollPage();
  applyFont();
  savePosition();

  const after = pdfZoomRect(focus.index);
  const sheet = pdfSheet.getBoundingClientRect();
  const ratio = before.width / after.width;
  const x = before.left - ratio * after.left - sheet.left * (1 - ratio);
  const y = before.top - ratio * after.top - sheet.top * (1 - ratio);
  if ((Math.abs(ratio - 1) > .001 || Math.hypot(x, y) > 1) &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    keepPdfScrollRange();
    const motion = pdfMotion = pdfSheet.animate(
      [{ transform: `translate(${x}px, ${y}px) scale(${ratio})` }, { transform: "none" }],
      { duration: 180, easing: "ease-out" });
    motion.onfinish = () => {
      if (pdfMotion !== motion) return;
      stopPdfMotion();
      redrawPdf();
    };
  } else redrawPdf();
}

function redrawPdf() {
  if (!current?.pdf || busy || pinch) return;
  if (current.vertical) {
    renderPdfWindow();
    return;
  }
  const canvas = pdfSheet.firstElementChild;
  const scale = current._book.base * current.zoom;
  if (canvas.drawnScale !== scale) drawPdfPage(current.page, scale, canvas);
}

let contact;
let lastTap = null;
let suppressClick = false;
chapter.addEventListener("pointerdown", event => {
  if (current?.pdf && current.vertical) {
    suppressClick = false;
    contact = event.isPrimary && event.button === 0 && !readerControls.open
      ? { id: event.pointerId, x: event.clientX, y: event.clientY, time: performance.now() }
      : null;
    return;
  }
  suppressClick = false;
  contact = event.isPrimary && event.button === 0 && !readerControls.open
    ? { id: event.pointerId, x: event.clientX, y: event.clientY, time: performance.now() }
    : null;
});
chapter.addEventListener("pointermove", event => {
  if (current?.pdf && current.vertical) return;
  if (contact?.id !== event.pointerId || !current?.pdf || current.zoom <= 1) return;
  const dx = event.clientX - contact.x;
  const dy = event.clientY - contact.y;
  if (!contact.pan && Math.hypot(dx, dy) >= 8) {
    contact.pan = { left: chapter.scrollLeft, top: chapter.scrollTop };
    chapter.setPointerCapture(event.pointerId);
    suppressClick = true;
  }
  if (contact.pan) chapter.scrollTo(contact.pan.left - dx, contact.pan.top - dy);
});
chapter.addEventListener("pointercancel", event => {
  contact = null;
});
chapter.addEventListener("contextmenu", event => {
  if (current?.pdf && !current.vertical && current.zoom > 1) event.preventDefault();
});
chapter.addEventListener("pointerup", event => {
  if (contact?.id !== event.pointerId) return;
  const { x, y, time, pan } = contact;
  contact = null;
  if (pan) {
    lastTap = null;
    return;
  }
  const dx = event.clientX - x;
  const dy = event.clientY - y;
  if (!getSelection().isCollapsed) return;
  const bounds = chapter.getBoundingClientRect();
  const down = (y - bounds.top) / bounds.height;
  const moved = Math.hypot(dx, dy);
  if (moved >= 10) lastTap = null;
  if (current?.pdf && current.vertical) {
    if (moved < 10 && performance.now() - time < 350 && !event.target.closest("a[href]")) {
      handleTap(x, y, bounds);
    }
    return;
  }
  if (Math.abs(dx) >= 42 && Math.abs(dx) > Math.abs(dy) * 1.4) {
    suppressClick = true;
    if (!current?.pdf || current.zoom <= 1) turnPage(dx < 0 ? 1 : -1);
  } else if (down < .18 && dy >= 48 && dy > Math.abs(dx) * 1.4) {
    suppressClick = true;
    openReaderControls();
  } else if (moved < 10 && performance.now() - time < 350 &&
    !event.target.closest("a[href]")) {
    handleTap(x, y, bounds);
  }
});
chapter.addEventListener("click", event => {
  if (!suppressClick) return;
  suppressClick = false;
  event.preventDefault();
  event.stopPropagation();
}, true);

function pdfZoomed() {
  return Boolean(current?.pdf && current.zoom > 1);
}

function handleTap(x, y, bounds) {
  const across = (x - bounds.left) / bounds.width;
  if (across >= .22 && across <= .78) {
    const now = performance.now();
    if (pdfZoomed() && lastTap && now - lastTap.time < 350 &&
      Math.hypot(x - lastTap.x, y - lastTap.y) < 64) {
      suppressClick = true;
      lastTap = null;
      setPdfZoom(1, x, y);
      return;
    }
    lastTap = pdfZoomed() ? { time: now, x, y } : null;
    return;
  }
  if (current?.pdf && current.vertical) return;
  lastTap = null;
  if (across < .22) turnPage(-1);
  else if (across > .78) turnPage(1);
}

chapter.addEventListener("keydown", event => {
  if (event.key === "Enter" && event.target === chapter) {
    event.preventDefault();
    openReaderControls();
    return;
  }
  if (!["ArrowLeft", "ArrowRight", "PageUp", "PageDown"].includes(event.key)) return;
  event.preventDefault();
  if (current?.pdf && current.vertical) {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      scrollPdfToPage(current.page + (event.key === "ArrowRight" ? 1 : -1));
    } else {
      chapter.scrollBy({ top: (event.key === "PageDown" ? 1 : -1) * chapter.clientHeight * .9 });
    }
    return;
  }
  turnPage(["ArrowLeft", "PageUp"].includes(event.key) ? -1 : 1);
});
flow.addEventListener("focusin", event => {
  if (busy || !current) return;
  const page = pageFor(event.target.getBoundingClientRect());
  if (page !== current.page) {
    showPage(page);
    savePosition();
  }
});
function relayoutPdf() {
  const viewport = pdfViewport();
  const rotated = pdfOrientation() !== current.orientation;
  if (current.vertical) {
    if (!rotated && current._layout && Math.abs(viewport.width - current._layout.viewport.width) < 1) {
      renderPdfWindow();
      return;
    }
    const anchor = current._layout ? pdfScrollAnchor() : null;
    run(() => {
      followPdfOrientation();
      invalidatePdfLayout();
      return showPdfVertical(anchor);
    });
    return;
  }
  const last = current._viewport;
  if (!rotated && last?.width === viewport.width && last.height === viewport.height) return;
  run(() => {
    followPdfOrientation();
    return showPdfBookPage(current.page);
  });
}
new ResizeObserver(() => {
  if (!current) return;
  if (busy) {
    resizedWhileBusy = true;
    return;
  }
  if (current.pdf) {
    relayoutPdf();
    return;
  }
  restorePosition(current.location);
  savePosition();
}).observe(chapter);

let pdfScrollTick = 0;
let pdfScrollSave = 0;
chapter.addEventListener("scroll", () => {
  if (!current?.pdf) return;
  if (!busy) trackPdfCentre(); // While redrawing, the old page would overwrite a restored position.
  if (current.vertical) {
    cancelAnimationFrame(pdfScrollTick);
    pdfScrollTick = requestAnimationFrame(() => {
      if (!current?.pdf || !current.vertical || busy) return;
      renderPdfWindow();
      updatePdfScrollPage();
    });
  }
  clearTimeout(pdfScrollSave);
  pdfScrollSave = setTimeout(() => {
    if (current?.pdf && !busy) savePosition();
  }, 600);
}, { passive: true });
document.addEventListener("visibilitychange", () => {
  if (document.hidden && !busy) savePosition();
});

function applyFont() {
  document.documentElement.style.setProperty("--reading-size", fontSize + "px");
  const smaller = get("smaller");
  const larger = get("larger");
  const zoom = current?.pdf ? current.zoom : null;
  smaller.textContent = zoom ? "−" : "A−";
  larger.textContent = zoom ? "+" : "A+";
  smaller.setAttribute("aria-label", zoom ? "Zoom out" : "Decrease font size");
  larger.setAttribute("aria-label", zoom ? "Zoom in" : "Increase font size");
  smaller.disabled = zoom ? zoom <= 1 : fontSize <= 14;
  larger.disabled = zoom ? zoom >= 3 : fontSize >= 32;
}

function setPdfZoom(zoom, x, y) {
  if (busy || pinch || !current?.pdf) return;
  const view = chapter.getBoundingClientRect();
  x ??= view.left + view.width / 2;
  y ??= view.top + view.height / 2;
  // Measured mid-glide if need be, so repeated taps on + flow into each other.
  const index = current.vertical ? current._wraps.findIndex(wrap => wrap.getBoundingClientRect().bottom > y) : undefined;
  if (index === -1) return;
  const before = pdfZoomRect(index);
  stopPdfMotion();
  stopPdfRenders();
  const page = pdfZoomRect(index);
  commitPdfZoom(zoom, { index, x, y,
    across: (x - page.left) / page.width, down: (y - page.top) / page.height }, before);
}

function resize(amount) {
  if (!current || busy) return;
  if (current.pdf) return setPdfZoom(current.zoom + amount * .25);
  const location = position();
  fontSize = Math.min(32, Math.max(14, fontSize + amount));
  storage.setItem("fontSize", fontSize);
  applyFont();
  restorePosition(location);
  savePosition();
}
get("smaller").onclick = () => resize(-1);
get("larger").onclick = () => resize(1);

function updatePdfToggles() {
  pdfVerticalButton.setAttribute("aria-pressed", String(pdfVertical));
}
pdfVerticalButton.onclick = () => run(async () => {
  if (!current?.pdf) return;
  const anchor = current.vertical && current._layout ? pdfScrollAnchor() : null;
  pdfVertical = !pdfVertical;
  storage.setItem("pdfVertical", pdfVertical ? "1" : "0");
  current.vertical = pdfVertical;
  reader.toggleAttribute("data-pdf-vertical", pdfVertical);
  invalidatePdfLayout();
  updatePdfToggles();
  applyFont();
  if (pdfVertical) await showPdfVertical(anchor);
  else await showPdfBookPage(current.page);
});
updatePdfToggles();
applyFont();

const root = document.documentElement;
root.dataset.theme = storage.getItem("theme") ||
  (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
const rotation = get("rotation-lock");
const orientation = screen.orientation;
rotation.disabled = typeof orientation?.lock !== "function";
rotation.onclick = async () => {
  const message = get("rotation-status");
  message.hidden = true;
  rotation.disabled = true;
  try {
    const locked = rotation.getAttribute("aria-pressed") === "true";
    if (locked) orientation.unlock();
    else await orientation.lock(orientation.type);
    rotation.setAttribute("aria-pressed", String(!locked));
  } catch {
    message.hidden = false;
  } finally {
    rotation.disabled = false;
  }
};

const themeButtons = [get("theme"), get("reader-theme")];
function updateThemeButtons() {
  for (const button of themeButtons) {
    button.setAttribute("aria-pressed", String(root.dataset.theme === "dark"));
  }
}
function toggleTheme() {
  root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark";
  storage.setItem("theme", root.dataset.theme);
  updateThemeButtons();
  syncStatusBar();
}
for (const button of themeButtons) button.onclick = toggleTheme;
updateThemeButtons();
syncStatusBar();
// "sv" formats as YYYY-MM-DD HH:MM:SS, in the reader's own time zone.
get("built").textContent = "Built " + new Date(built).toLocaleString("sv");

run(async () => {
  const id = storage.getItem("openBook");
  const record = id && await books("readonly", store => store.get(id));
  if (record) {
    try {
      await openBook(record, await readBook(record.file));
    } catch (error) {
      await showLibrary();
      throw error;
    }
  } else await showLibrary();
});

