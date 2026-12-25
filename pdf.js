import { AnnotationMode, GlobalWorkerOptions, getDocument } from "./vendor/pdfjs/build/pdf.min.mjs";

const assets = new URL("./vendor/pdfjs/", import.meta.url);
GlobalWorkerOptions.workerSrc = new URL("build/pdf.worker.min.mjs", assets).href;
const maxFileSize = 100 * 1024 * 1024;
const maxCanvasSide = 4096;
const readableTarget = 20;

export async function readPdf(file) {
  if (file.size > maxFileSize) throw Error("This PDF exceeds the 100 MB import limit.");

  const loading = getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: new URL("cmaps/", assets).href,
    standardFontDataUrl: new URL("standard_fonts/", assets).href,
    iccUrl: new URL("iccs/", assets).href,
    wasmUrl: new URL("wasm/", assets).href,
    useWorkerFetch: true
  });

  try {
    const pdf = await loading.promise;
    const metadata = await pdf.getMetadata().catch(() => null);
    const title = metadata?.info?.Title?.trim() || file.name.replace(/\.pdf$/i, "") || "Untitled PDF";
    const sizes = new Array(pdf.numPages).fill(null);

    async function pageSize(index) {
      if (sizes[index]) return sizes[index];
      const page = await pdf.getPage(index + 1);
      const viewport = page.getViewport({ scale: 1 });
      page.cleanup();
      return sizes[index] = { width: viewport.width, height: viewport.height };
    }

    async function renderAt(index, scale, density = devicePixelRatio) {
      const page = await pdf.getPage(index + 1);
      const viewport = page.getViewport({ scale });
      const pixelScale = Math.min(density, maxCanvasSide / Math.max(viewport.width, viewport.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.ceil(viewport.width * pixelScale));
      canvas.height = Math.max(1, Math.ceil(viewport.height * pixelScale));
      canvas.style.width = viewport.width + "px";
      canvas.style.height = viewport.height + "px";
      canvas.setAttribute("role", "img");
      canvas.setAttribute("aria-label", `PDF page ${index + 1} of ${pdf.numPages}`);
      try {
        await page.render({
          canvas,
          viewport,
          transform: [pixelScale, 0, 0, pixelScale, 0, 0],
          background: "#ffffff",
          annotationMode: AnnotationMode.DISABLE
        }).promise;
        return canvas;
      } finally {
        page.cleanup();
      }
    }

    async function textExtent(index) {
      const page = await pdf.getPage(index + 1);
      const content = await page.getTextContent();
      const viewport = page.getViewport({ scale: 1 });
      page.cleanup();
      if (viewport.rotation) return null;
      const items = [];
      let left = Infinity;
      let right = 0;
      for (const item of content.items) {
        if (!item.str?.trim() || Math.abs(item.transform[1]) > .01) continue;
        const [x] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
        left = Math.min(left, x);
        right = Math.max(right, x + item.width);
        items.push({ size: Math.abs(item.transform[0]), weight: item.str.length });
      }
      left = Math.max(0, left);
      right = Math.min(viewport.width, right);
      return right > left ? { index, items, left, right, width: viewport.width } : null;
    }

    // Where the body text sits, sampled across the document. Left and right pages are
    // kept apart because their margins often differ. Null without extractable text.
    async function textLayout() {
      const sampled = new Set();
      for (let step = 0; step < 8; step++) {
        const index = Math.round(step * Math.max(0, pdf.numPages - 2) / 7);
        sampled.add(index);
        if (index + 1 < pdf.numPages) sampled.add(index + 1);
      }
      const pages = [];
      for (const index of sampled) {
        const extent = await textExtent(index).catch(() => null);
        if (extent) pages.push(extent);
      }
      if (!pages.length) return null;
      const quantile = (values, part) => values.sort((a, b) => a - b)[Math.round((values.length - 1) * part)];
      const width = quantile(pages.map(page => page.width), .5);
      const usual = pages.filter(page => Math.abs(page.width - width) < width * .05);
      const sides = [0, 1].map(side => {
        const own = usual.filter(page => page.index % 2 === side);
        const from = own.length ? own : usual;
        const left = quantile(from.map(page => page.left), .2);
        const right = quantile(from.map(page => page.right), .8);
        return right > left ? { left, right } : { left: 0, right: width };
      });
      const items = usual.flatMap(page => page.items).sort((a, b) => a.size - b.size);
      const half = items.reduce((sum, item) => sum + item.weight, 0) / 2;
      let seen = 0;
      const body = items.find(item => (seen += item.weight) >= half);
      return { width, sides, readable: readableTarget / body.size };
    }

    async function cover() {
      const size = await pageSize(0);
      const thumbnail = await renderAt(0, Math.min(160 / size.width, 240 / size.height), 1);
      return new Promise(resolve => thumbnail.toBlob(resolve, "image/webp", .85));
    }

    return {
      format: "pdf",
      title,
      pages: pdf.numPages,
      pageSize,
      renderAt,
      textLayout,
      cover,
      close: () => loading.destroy()
    };
  } catch (error) {
    await loading.destroy().catch(() => {});
    if (error?.name === "PasswordException") throw Error("This PDF requires a password.");
    throw error;
  }
}
