import { getDocument, PDFDataRangeTransport } from "pdfjs-dist";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";

function element<T extends HTMLElement>(selector: string) {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`Missing PDF control ${selector}`);
  return node;
}
const status = element("output");
const page = element<HTMLCanvasElement>("canvas");
const previous = element<HTMLButtonElement>("#previous");
const next = element<HTMLButtonElement>("#next");

function unavailable() {
  status.textContent = "暂时无法预览，请下载原件查看。";
  previous.disabled = true;
  next.disabled = true;
}

async function preview(port: MessagePort, size: number) {
  // The opaque frame has no credentials or network access. Grant it only byte
  // ranges from this document. It cannot choose a different URL.
  class Ranges extends PDFDataRangeTransport {
    override requestDataRange(begin: number, end: number) {
      port.postMessage({ begin, end });
    }
  }
  const range = new Ranges(size, null, true);
  port.onmessage = ({ data }) => {
    if (!data.buffer) {
      unavailable();
      return;
    }
    range.onDataRange(data.begin, new Uint8Array(data.buffer));
  };
  // Run the parser inside this sandbox. No worker with application privileges.
  await import(/* @vite-ignore */ new URL(worker, location.href).href);
  const doc = await getDocument({
    range,
    rangeChunkSize: 262144,
    disableAutoFetch: true,
    disableStream: true,
    useWasm: false,
    useWorkerFetch: false,
    maxImageSize: 16777216,
  }).promise;
  let number = 1;
  async function render(at: number) {
    previous.disabled = true;
    next.disabled = true;
    const sheet = await doc.getPage(at);
    const base = sheet.getViewport({ scale: 1 });
    const scale = Math.min(2, 2400 / Math.max(base.width, base.height));
    const viewport = sheet.getViewport({ scale });
    page.width = Math.floor(viewport.width);
    page.height = Math.floor(viewport.height);
    await sheet.render({ canvas: page, viewport }).promise;
    sheet.cleanup();
    number = at;
    status.textContent = `${number} / ${doc.numPages}`;
    previous.disabled = number === 1;
    next.disabled = number === doc.numPages;
  }
  previous.onclick = () => render(number - 1).catch(unavailable);
  next.onclick = () => render(number + 1).catch(unavailable);
  await render(1);
}

addEventListener(
  "message",
  (event) => {
    if (event.source !== parent || !event.ports[0] || !Number.isSafeInteger(event.data)) return;
    preview(event.ports[0], event.data).catch(unavailable);
  },
  { once: true },
);
