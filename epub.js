import { unzipSync, strFromU8 } from "./vendor/fflate.js";

const maxBookSize = 100 * 1024 * 1024;
const maxExpandedSize = 250 * 1024 * 1024;
const imageTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);
const textElements = new Set("a abbr b blockquote br caption cite code dd del div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i li ol p pre q rp rt ruby s section small span strong sub sup table tbody td th thead tr u ul".split(" "));

function xml(data) {
  const doc = new DOMParser().parseFromString(strFromU8(data), "application/xml");
  if (doc.documentElement.localName === "parsererror") throw Error("The EPUB contains invalid XML.");
  return doc;
}

const elements = (node, name) => [...node.getElementsByTagNameNS("*", name)];

function resolve(base, reference) {
  if (!reference) return null;
  try {
    const encodedBase = base.split("/").map(encodeURIComponent).join("/");
    const url = new URL(reference, "https://epub.invalid/" + encodedBase);
    if (url.origin !== "https://epub.invalid" || /^(\/\/|[a-z][a-z\d+.-]*:)/i.test(reference.trim())) return null;
    return { path: decodeURIComponent(url.pathname.slice(1)), fragment: decodeURIComponent(url.hash.slice(1)) };
  } catch {
    return null;
  }
}

export async function readEpub(file) {
  if (file.size > maxBookSize) throw Error("This EPUB exceeds the 100 MB import limit.");
  let expandedSize = 0;
  let files;
  try {
    files = unzipSync(new Uint8Array(await file.arrayBuffer()), {
      filter(entry) {
        expandedSize += entry.originalSize;
        if (expandedSize > maxExpandedSize) throw Error("The EPUB expands beyond the 250 MB limit.");
        return true;
      }
    });
  } catch (error) {
    throw Error(error instanceof Error && error.message.includes("limit")
      ? error.message : "The file could not be opened as an EPUB archive.");
  }
  const parse = path => {
    if (!Object.hasOwn(files, path)) throw Error("The EPUB is missing a required document.");
    return xml(files[path]);
  };
  const container = parse("META-INF/container.xml");
  const packagePath = elements(container, "rootfile")[0]?.getAttribute("full-path");
  const book = parse(packagePath);
  const title = elements(book, "title")[0]?.textContent.trim() || file.name?.replace(/\.epub$/i, "") || "Untitled book";
  const items = elements(book, "item").map(node => ({
    id: node.getAttribute("id"),
    path: resolve(packagePath, node.getAttribute("href"))?.path,
    type: node.getAttribute("media-type"),
    properties: (node.getAttribute("properties") || "").split(/\s+/)
  })).filter(item => item.path && Object.hasOwn(files, item.path));
  const byId = new Map(items.map(item => [item.id, item]));
  const byPath = new Map(items.map(item => [item.path, item]));
  const spine = elements(book, "spine")[0];
  const chapters = elements(spine || book, "itemref")
    .map(node => byId.get(node.getAttribute("idref")))
    .filter(item => item && ["application/xhtml+xml", "text/html"].includes(item.type));
  if (!chapters.length) throw Error("No readable chapters were found. Use a reflowable, DRM-free EPUB.");

  // The uncompressed content sizes weight long and short chapters differently.
  const offsets = [0];
  for (const chapter of chapters) offsets.push(offsets.at(-1) + files[chapter.path].byteLength);

  function percentAt(index, fraction) {
    const start = offsets[index];
    const end = offsets[index + 1];
    const amount = start + (end - start) * Math.max(0, Math.min(1, fraction));
    return Math.min(99, Math.floor(100 * amount / offsets.at(-1)));
  }

  const image = path => {
    const type = byPath.get(path)?.type;
    return imageTypes.has(type) ? new Blob([files[path]], { type }) : null;
  };
  const legacyCoverId = elements(book, "meta").find(node => node.getAttribute("name") === "cover")?.getAttribute("content");
  const coverItem = items.find(item => item.properties.includes("cover-image")) || byId.get(legacyCoverId);
  const cover = image(coverItem?.path);

  const toc = [];
  const nav = items.find(item => item.properties.includes("nav"));
  const ncx = byId.get(spine?.getAttribute("toc"));
  const addEntry = (base, href, label) => {
    const target = resolve(base, href);
    const index = chapters.findIndex(chapter => chapter.path === target?.path);
    if (index >= 0 && label?.trim()) toc.push({ index, fragment: target.fragment, label: label.trim() });
  };
  try {
    if (nav) {
      const landmark = elements(parse(nav.path), "nav").find(node =>
        (node.getAttributeNS("http://www.idpf.org/2007/ops", "type") || "").split(/\s+/).includes("toc"));
      if (landmark) for (const link of elements(landmark, "a")) {
        addEntry(nav.path, link.getAttribute("href"), link.textContent);
      }
    } else if (ncx) {
      for (const point of elements(parse(ncx.path), "navPoint")) {
        const children = [...point.children];
        addEntry(ncx.path, children.find(node => node.localName === "content")?.getAttribute("src"),
          children.find(node => node.localName === "navLabel")?.textContent);
      }
    }
  } catch {
    // The spine still supplies navigation if the optional contents document is malformed.
  }
  chapters.forEach((chapter, index) => {
    if (!toc.some(entry => entry.index === index)) toc.push({ index, fragment: "", label: "Section " + (index + 1) });
  });
  toc.sort((a, b) => a.index - b.index);

  function render(index, onLink, urls) {
    const { path } = chapters[index];
    const body = elements(parse(path), "body")[0];
    if (!body) throw Error("This chapter has no readable text.");
    const output = document.createDocumentFragment();

    function copy(node, parent) {
      if (node.nodeType === Node.TEXT_NODE) {
        parent.append(document.createTextNode(node.data));
        return;
      }
      const tag = node.localName;
      if (node.nodeType !== Node.ELEMENT_NODE || node.namespaceURI !== "http://www.w3.org/1999/xhtml") return;
      if (tag === "img") {
        const blob = image(resolve(path, node.getAttribute("src"))?.path);
        if (!blob) return;
        const img = document.createElement("img");
        img.alt = node.getAttribute("alt") || "";
        img.src = URL.createObjectURL(blob);
        urls.push(img.src);
        parent.append(img);
        return;
      }
      if (!textElements.has(tag)) {
        if (!["script", "style", "iframe", "object", "form", "template"].includes(tag)) {
          for (const child of node.childNodes) copy(child, parent);
        }
        return;
      }
      const element = document.createElement(tag);
      const id = node.getAttribute("id");
      if (id) element.dataset.epubId = id;
      const direction = node.getAttribute("dir");
      if (["ltr", "rtl", "auto"].includes(direction)) element.dir = direction;
      if (tag === "a") {
        const target = resolve(path, node.getAttribute("href"));
        const destination = chapters.findIndex(chapter => chapter.path === target?.path);
        if (destination >= 0) {
          element.href = "#";
          element.addEventListener("click", event => {
            event.preventDefault();
            onLink(destination, target.fragment);
          });
        }
      }
      for (const child of node.childNodes) copy(child, element);
      parent.append(element);
    }

    for (const child of body.childNodes) copy(child, output);
    return output;
  }

  return { title, cover, chapters, toc, render, percentAt };
}
