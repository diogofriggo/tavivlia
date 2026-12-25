import { readEpub } from "./epub.js";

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
let busy = false;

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
    const complete = page === pdf.pages - 1 && (page > 0 || finished || current.location?.percent === 100);
    const percent = complete ? 100 : Math.floor(100 * page / pdf.pages);
    current.location = { page, zoom, percent };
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

async function showPdfPage(index) {
  const { pdf, zoom } = current;
  const page = Math.max(0, Math.min(index, pdf.pages - 1));
  const style = getComputedStyle(chapter);
  const width = chapter.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const height = chapter.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  const canvas = await pdf.render(page, Math.max(1, width), Math.max(1, height), zoom);
  pdfSheet.replaceChildren(canvas);
  chapter.scrollTo(0, 0);
  current.page = page;
  pdfPage.value = String(page + 1);
  updatePageCounter(page, pdf.pages - 1);
  savePosition();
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
  const index = !pdf && location?.section >= 0 && location.section < book.chapters.length ? location.section : 0;
  current = pdf
    ? { id: record.id, pdf: book, zoom: Math.min(3, Math.max(1, location?.zoom || 1)), location }
    : { id: record.id, epub: book, index, location };
  reader.dataset.format = pdf ? "pdf" : "epub";
  reader.toggleAttribute("data-pdf-zoomed", pdf && current.zoom > 1);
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
    if (pdf) await showPdfPage(location?.page || 0);
    else await showChapter(index, "", location);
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
  }
}

get("file").onchange = event => {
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

const pdfTouches = new Map();
let pinch;
const touchDistance = () => {
  const [a, b] = pdfTouches.values();
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
};
let contact;
let suppressClick = false;
chapter.addEventListener("pointerdown", event => {
  if (current?.pdf && event.pointerType === "touch") {
    pdfTouches.set(event.pointerId, event);
    if (pdfTouches.size === 2) {
      pinch = { start: touchDistance(), zoom: current.zoom };
      contact = null;
      suppressClick = true;
    }
    if (pinch) return;
  }
  suppressClick = false;
  contact = event.isPrimary && event.button === 0 && !readerControls.open
    ? { id: event.pointerId, x: event.clientX, y: event.clientY, time: performance.now() }
    : null;
});
chapter.addEventListener("pointermove", event => {
  if (pdfTouches.has(event.pointerId)) pdfTouches.set(event.pointerId, event);
  if (pinch) return;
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
  pdfTouches.delete(event.pointerId);
  pinch = null;
  contact = null;
});
chapter.addEventListener("contextmenu", event => {
  if (current?.pdf && current.zoom > 1) event.preventDefault();
});
chapter.addEventListener("pointerup", event => {
  if (pdfTouches.has(event.pointerId)) {
    const zoom = pinch && pdfTouches.size === 2 && pinch.start > 0
      ? pinch.zoom * touchDistance() / pinch.start
      : null;
    pdfTouches.delete(event.pointerId);
    if (pinch) {
      if (pdfTouches.size === 0) pinch = null;
      if (zoom) setPdfZoom(zoom);
      return;
    }
  }
  if (contact?.id !== event.pointerId) return;
  const { x, y, time, pan } = contact;
  contact = null;
  if (pan) return;
  const dx = event.clientX - x;
  const dy = event.clientY - y;
  if (!getSelection().isCollapsed) return;
  const bounds = chapter.getBoundingClientRect();
  const down = (y - bounds.top) / bounds.height;
  if (Math.abs(dx) >= 42 && Math.abs(dx) > Math.abs(dy) * 1.4) {
    suppressClick = true;
    if (!current?.pdf || current.zoom === 1) turnPage(dx < 0 ? 1 : -1);
  } else if (down < .18 && dy >= 48 && dy > Math.abs(dx) * 1.4) {
    suppressClick = true;
    openReaderControls();
  } else if (Math.hypot(dx, dy) < 10 && performance.now() - time < 350 &&
    !event.target.closest("a[href]")) {
    const across = (x - bounds.left) / bounds.width;
    if (across < .22) turnPage(-1);
    else if (across > .78) turnPage(1);
  }
});
chapter.addEventListener("click", event => {
  if (!suppressClick) return;
  suppressClick = false;
  event.preventDefault();
  event.stopPropagation();
}, true);
chapter.addEventListener("keydown", event => {
  if (event.key === "Enter" && event.target === chapter) {
    event.preventDefault();
    openReaderControls();
    return;
  }
  if (!["ArrowLeft", "ArrowRight", "PageUp", "PageDown"].includes(event.key)) return;
  event.preventDefault();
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
new ResizeObserver(() => {
  if (!current || busy) return;
  if (current.pdf) {
    run(() => showPdfPage(current.page));
    return;
  }
  restorePosition(current.location);
  savePosition();
}).observe(chapter);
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

function setPdfZoom(zoom) {
  return run(async () => {
    current.zoom = Math.min(3, Math.max(1, zoom));
    reader.toggleAttribute("data-pdf-zoomed", current.zoom > 1);
    applyFont();
    await showPdfPage(current.page);
  });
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

