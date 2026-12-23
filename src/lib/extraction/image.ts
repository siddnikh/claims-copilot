import sharp, { type Metadata } from "sharp";

export const MAX_LONG_EDGE = 2000;
// Base64 inflates by 4/3, so 3.5 MB of JPEG stays well under the API's 5 MB image limit.
export const MAX_IMAGE_BYTES = 3_500_000;
// A small PNG or WebP can declare a huge canvas; 40 MP (about 160 MB of RGBA) is far above any phone photo or scan.
export const MAX_INPUT_PIXELS = 40_000_000;
const QUALITY_STEPS = [85, 75, 65, 55];

// libvips caches decoded images and spins a thread per core; neither helps one-shot work in a small serverless box.
sharp.cache(false);
if (process.env.VERCEL) sharp.concurrency(1);

export type PreparedImage = { bytes: Buffer; mediaType: "image/jpeg"; width: number; height: number; passthrough: boolean };

export class ImageRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageRejectedError";
  }
}

const decoder = (input: Uint8Array) => sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error", sequentialRead: true });

// Applies EXIF orientation, bounds the long edge, and re-encodes as JPEG for the vision model. A JPEG that is already
// upright and within the size limits is sent as is: re-encoding it costs time and a second lossy pass over handwriting.
export async function prepareImage(input: Uint8Array): Promise<PreparedImage> {
  let meta: Metadata;
  try {
    meta = await decoder(input).metadata();
  } catch (err) {
    throw new ImageRejectedError(`unreadable image: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!meta.width || !meta.height) throw new ImageRejectedError("image has no dimensions");
  if (meta.width * meta.height > MAX_INPUT_PIXELS) throw new ImageRejectedError(`image is ${meta.width}x${meta.height}, above the pixel limit`);

  const upright = (meta.orientation ?? 1) === 1;
  if (
    meta.format === "jpeg" &&
    upright &&
    Math.max(meta.width, meta.height) <= MAX_LONG_EDGE &&
    input.byteLength <= MAX_IMAGE_BYTES &&
    (meta.space === "srgb" || meta.space === "b-w")
  ) {
    return { bytes: Buffer.from(input), mediaType: "image/jpeg", width: meta.width, height: meta.height, passthrough: true };
  }

  for (const quality of QUALITY_STEPS) {
    const { data, info } = await decoder(input)
      .rotate()
      .resize({ width: MAX_LONG_EDGE, height: MAX_LONG_EDGE, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    if (data.byteLength <= MAX_IMAGE_BYTES || quality === QUALITY_STEPS.at(-1)) {
      return { bytes: data, mediaType: "image/jpeg", width: info.width, height: info.height, passthrough: false };
    }
  }
  throw new Error("unreachable");
}
