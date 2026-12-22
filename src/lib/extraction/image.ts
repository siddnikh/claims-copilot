import sharp from "sharp";

export const MAX_LONG_EDGE = 2000;
// Base64 inflates by 4/3, so 3.5 MB of JPEG stays well under the API's 5 MB image limit.
export const MAX_IMAGE_BYTES = 3_500_000;
const QUALITY_STEPS = [85, 75, 65, 55];

export type PreparedImage = { bytes: Buffer; mediaType: "image/jpeg"; width: number; height: number };

// Applies EXIF orientation, bounds the long edge, and re-encodes as JPEG for the vision model.
export async function prepareImage(input: Uint8Array): Promise<PreparedImage> {
  for (const quality of QUALITY_STEPS) {
    const { data, info } = await sharp(input, { failOn: "none" })
      .rotate()
      .resize({ width: MAX_LONG_EDGE, height: MAX_LONG_EDGE, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    if (data.byteLength <= MAX_IMAGE_BYTES || quality === QUALITY_STEPS.at(-1)) {
      return { bytes: data, mediaType: "image/jpeg", width: info.width, height: info.height };
    }
  }
  throw new Error("unreachable");
}
