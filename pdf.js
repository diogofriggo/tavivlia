import { AnnotationMode, GlobalWorkerOptions, getDocument } from "./vendor/pdfjs/build/pdf.min.mjs";

const assets = new URL("./vendor/pdfjs/", import.meta.url);
GlobalWorkerOptions.workerSrc = new URL("build/pdf.worker.min.mjs", assets).href;
const maxFileSize = 100 * 1024 * 1024;
const maxCanvasSide = 4096;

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

    async function render(index, width, height, zoom = 1, density = devicePixelRatio) {
      const page = await pdf.getPage(index + 1);
      const natural = page.getViewport({ scale: 1 });
      const scale = Math.min(width / natural.width, height / natural.height) * zoom;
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

    async function cover() {
      const thumbnail = await render(0, 160, 240, 1, 1);
      return new Promise(resolve => thumbnail.toBlob(resolve, "image/webp", .85));
    }

    return { format: "pdf", title, pages: pdf.numPages, render, cover, close: () => loading.destroy() };
  } catch (error) {
    await loading.destroy().catch(() => {});
    if (error?.name === "PasswordException") throw Error("This PDF requires a password.");
    throw error;
  }
}
