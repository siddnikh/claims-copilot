import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream } from "pdf-lib";

const ALLOWED_COLOR_SPACES = new Set(["/DeviceRGB", "/DeviceGray"]);
const MAX_CONTENT_BYTES = 4096;
const NUMBER = /^-?(\d+\.?\d*|\.\d+)$/;

type Matrix = [number, number, number, number, number, number];
// PDF concatenation: the new matrix applies before the current one.
const multiply = ([a, b, c, d, e, f]: Matrix, [A, B, C, D, E, F]: Matrix): Matrix => [
  a * A + b * C,
  a * B + b * D,
  c * A + d * C,
  c * B + d * D,
  e * A + f * C + E,
  e * B + f * D + F,
];

// The only page content allowed: `q`, any number of `a b c d e f cm`, `/Name Do`, `Q`. Returns the image name and the
// composed transform, or null for any other operator.
function parseSingleDraw(ops: string): { name: string; matrix: Matrix } | null {
  const tokens = ops.trim().split(/\s+/);
  if (tokens.shift() !== "q" || tokens.pop() !== "Q" || tokens.pop() !== "Do") return null;
  const name = tokens.pop();
  if (!name?.startsWith("/") || tokens.length % 7 !== 0) return null;
  let matrix: Matrix = [1, 0, 0, 1, 0, 0];
  for (let i = 0; i < tokens.length; i += 7) {
    const nums = tokens.slice(i, i + 6);
    if (tokens[i + 6] !== "cm" || !nums.every((t) => NUMBER.test(t))) return null;
    matrix = multiply(nums.map(Number) as Matrix, matrix);
  }
  return { name, matrix };
}

const close = (a: number, b: number, tolerance: number) => Math.abs(a - b) <= tolerance;

// Returns the JPEG bytes of a scanned page when the page is exactly one full-page DCT image and nothing else, so the
// scan can go to the model as an image block. Null for anything else (text, vectors, overlays, masks, rotation, CMYK):
// those pages must be sent as the PDF itself, or edits drawn over a scan would be lost.
export async function embeddedPageJpeg(pdfBytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true, updateMetadata: false });
    if (doc.getPageCount() !== 1) return null;
    const page = doc.getPage(0);
    if (page.getRotation().angle % 360 !== 0) return null;
    const node = page.node;
    const annots = node.lookup(PDFName.of("Annots"));
    if (annots && !(annots instanceof PDFArray && annots.size() === 0)) return null;

    const resources = node.Resources();
    if (!resources) return null;
    const fonts = resources.lookup(PDFName.of("Font"));
    if (fonts && !(fonts instanceof PDFDict && fonts.keys().length === 0)) return null;
    const xobjects = resources.lookup(PDFName.of("XObject"), PDFDict);
    if (!xobjects || xobjects.keys().length !== 1) return null;
    const [name] = xobjects.keys();
    const image = doc.context.lookup(xobjects.get(name));
    if (!(image instanceof PDFRawStream)) return null;

    const dict = image.dict;
    if (dict.get(PDFName.of("Subtype"))?.toString() !== "/Image") return null;
    const filter = dict.lookup(PDFName.of("Filter"));
    const filterName = filter instanceof PDFArray ? (filter.size() === 1 ? filter.get(0)?.toString() : null) : filter?.toString();
    if (filterName !== "/DCTDecode") return null;
    if (!ALLOWED_COLOR_SPACES.has(dict.lookup(PDFName.of("ColorSpace"))?.toString() ?? "")) return null;
    if (dict.get(PDFName.of("Decode")) || dict.get(PDFName.of("SMask")) || dict.get(PDFName.of("Mask"))) return null;

    const contents = node.Contents();
    const streams =
      contents instanceof PDFRawStream
        ? [contents]
        : contents instanceof PDFArray
          ? contents.asArray().map((ref) => doc.context.lookup(ref))
          : [];
    if (!streams.length || !streams.every((s) => s instanceof PDFRawStream)) return null;
    let ops = "";
    for (const s of streams as PDFRawStream[]) {
      if (s.contents.byteLength > MAX_CONTENT_BYTES) return null;
      ops += Buffer.from(decodePDFRawStream(s).decode()).toString("latin1");
      if (ops.length > MAX_CONTENT_BYTES) return null;
    }
    const draw = parseSingleDraw(ops);
    if (!draw || draw.name !== name.toString()) return null;

    const box = page.getMediaBox();
    const [a, b, c, d, e, f] = draw.matrix;
    const covers = [close(a, box.width, 1), close(b, 0, 0.01), close(c, 0, 0.01), close(d, box.height, 1), close(e, box.x, 1), close(f, box.y, 1)];
    if (!covers.every(Boolean)) return null;

    const bytes = image.contents;
    const declared = dict.lookup(PDFName.of("Length"));
    if (declared instanceof PDFNumber && declared.asNumber() !== bytes.byteLength) return null;
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    return bytes;
  } catch {
    return null;
  }
}
