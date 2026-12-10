// Browser-only. Builds the "marked copy" the region-edit route sends to the
// provider: the image with the user's brush mask painted over it in
// translucent red, downscaled and JPEG-encoded to keep the request small.

const MAX_SIDE = 2048;
const MARK_RGB = [255, 0, 0] as const;
const MARK_ALPHA = 0.6;
// Mask pixels brighter than this count as marked; the mask is black with the
// brush strokes painted in a light colour.
const MASK_THRESHOLD = 40;

export class MarkedCopyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MarkedCopyError";
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new MarkedCopyError(`Could not load image for marking: ${src.slice(0, 80)}`));
    image.src = src;
  });
}

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext("2d");
  if (!context) throw new MarkedCopyError("Canvas 2D context is unavailable");
  return context;
}

// `imageSrc` must be same-origin or a blob/data URL so the canvas stays
// readable; `maskDataUrl` is the editor's mask at the image's full size.
export async function buildMarkedCopy(imageSrc: string, maskDataUrl: string): Promise<string> {
  const [image, mask] = await Promise.all([loadImage(imageSrc), loadImage(maskDataUrl)]);
  const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.round(image.naturalWidth * scale);
  const height = Math.round(image.naturalHeight * scale);

  const maskCanvas = document.createElement("canvas");
  maskCanvas.width = width;
  maskCanvas.height = height;
  const maskContext = context2d(maskCanvas);
  maskContext.drawImage(mask, 0, 0, width, height);
  const maskPixels = maskContext.getImageData(0, 0, width, height);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = context2d(canvas);
  context.drawImage(image, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height);

  let marked = 0;
  for (let i = 0; i < pixels.data.length; i += 4) {
    const brightness = Math.max(maskPixels.data[i], maskPixels.data[i + 1], maskPixels.data[i + 2]);
    if (brightness <= MASK_THRESHOLD) continue;
    marked++;
    for (let channel = 0; channel < 3; channel++) {
      pixels.data[i + channel] = Math.round(
        pixels.data[i + channel] * (1 - MARK_ALPHA) + MARK_RGB[channel] * MARK_ALPHA,
      );
    }
    pixels.data[i + 3] = 255;
  }
  if (marked === 0) throw new MarkedCopyError("Paint over the object first");
  context.putImageData(pixels, 0, 0);
  return canvas.toDataURL("image/jpeg", 0.88);
}

// Default output tier for an image: the smallest whose pixel area covers it.
// Tier names follow the 1K/2K/4K/8K convention; unknown names are skipped.
const TIER_SIDE: Record<string, number> = { "1K": 1024, "2K": 2048, "4K": 4096, "8K": 8192 };

export function resolutionForImage(width: number, height: number, options: string[]): string {
  const area = width * height;
  const known = options.filter((option) => TIER_SIDE[option] !== undefined);
  const fitting = known.find((option) => TIER_SIDE[option] ** 2 >= area * 0.8);
  return fitting ?? known[known.length - 1] ?? options[0];
}
