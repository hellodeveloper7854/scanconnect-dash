import { appEnvHeaders } from './api';

export type StickerLang = 'en' | 'hi';
export type StickerSize = 'bike' | 'car' | 'transport' | 'helmet';

/** Lowercases and strips a batch name down to URL/print-safe [a-z0-9-] characters, for use in a display ID. Mirrors server/src/routes/qrCodes.ts. */
function slugifyBatchName(batchName: string): string {
  return (
    batchName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'batch'
  );
}

/** Formats a QR code's human-readable ID as SC-{BATCHNAME}-0001 (batchSeq is 1-indexed within its batch). Mirrors server/src/routes/qrCodes.ts. */
export function formatQrDisplayId(batchName: string, batchSeq: number): string {
  return `sc-${slugifyBatchName(batchName)}-${String(batchSeq).padStart(4, '0')}`.toUpperCase();
}

// Physical label sizes at 300 DPI — final sizes per product spec: Car
// 4x2.5in, Bike 3.5x2.2in, Helmet 2.5x1.5in, Transport 5.8x8in. Transport is
// a tall portrait tag, rendered with a different, stacked layout (see
// drawBrandedQrCanvasStacked) rather than the other three's side-by-side one,
// since a landscape two-panel layout doesn't fit a portrait tag.
export const STICKER_DIMENSIONS_PX: Record<StickerSize, { width: number; height: number }> = {
  car: { width: 1200, height: 750 }, // 4in x 2.5in
  bike: { width: 1050, height: 660 }, // 3.5in x 2.2in
  helmet: { width: 750, height: 450 }, // 2.5in x 1.5in
  transport: { width: 1740, height: 2400 }, // 5.8in x 8in
};

/**
 * Maps a vehicle's `vehicleType` (free-text field, one of the VEHICLE_TYPES
 * options: Car, Bike, Scooter, Truck, Bus, Other) to the sticker size that
 * matches what a customer would have actually bought for that vehicle —
 * trucks/buses get the transport tag, cars get the car tag, everything
 * two-wheeled or unset falls back to the bike-size tag.
 */
export function stickerSizeForVehicleType(vehicleType: string | null | undefined): StickerSize {
  if (vehicleType === 'Truck' || vehicleType === 'Bus') return 'transport';
  if (vehicleType === 'Car') return 'car';
  return 'bike';
}

/**
 * Maps a purchased product's name (e.g. "Scan Connect Car Tag (Pack of 2)",
 * "Scan Connect Bike Tag", "Scan Connect Transport Tag") to the sticker size
 * that matches what was actually bought, so an order's QR download reflects
 * the product's real physical tag size instead of always defaulting to one
 * size. Bike + Helmet combo orders still get the bike-size tag — the helmet
 * tag's own (smaller) size isn't offered as a separate sticker download yet.
 */
export function stickerSizeForProductName(productName: string | null | undefined): StickerSize {
  const name = productName?.toLowerCase() ?? '';
  if (name.includes('transport')) return 'transport';
  if (name.includes('car')) return 'car';
  return 'bike';
}

const STICKER_YELLOW = '#FFED00';

/** Shrinks the font size until `text` fits within `maxWidth` (single line), returning the fitted size. */
function fitFontSize(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  startFontSize: number,
  fontWeight: string,
  fontFamily = 'sans-serif',
): number {
  let fontSize = startFontSize;
  do {
    ctx.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
    fontSize -= 1;
  } while (ctx.measureText(text).width > maxWidth && fontSize > 8);
  return fontSize + 1;
}

/** lucide-react's "Phone" path (24x24 viewBox), filled to make the handset icon. */
const PHONE_ICON_PATH =
  'M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384';

/**
 * Composites a bare QR PNG into a print-ready branded vehicle tag. Sized in
 * real device pixels at 300 DPI for the requested physical label size.
 *
 * This is the single source of truth for sticker branding — every QR
 * download surface (admin single/ZIP download, admin print, user dashboard
 * vehicle/order QR download) should render through this function so a design
 * change here doesn't need to be repeated in multiple places.
 *
 * Bike/car/helmet use the diagonal white/yellow card layout,
 * which fits their landscape aspect ratio. Transport is a tall portrait tag,
 * so it uses a stacked top-to-bottom layout instead — see
 * drawBrandedQrCanvasStacked.
 */
export async function drawBrandedQrCanvas(
  qrBlob: Blob,
  opts: { lang: StickerLang; size: StickerSize; displayId?: string } = { lang: 'en', size: 'bike' },
): Promise<HTMLCanvasElement> {
  const [qrImage] = await Promise.all([
    createImageBitmap(qrBlob),
    document.fonts.load("800 100px 'Poppins'"),
    document.fonts.load("700 100px 'Roboto Condensed'"),
    document.fonts.load("500 100px 'Roboto Condensed'"),
  ]);

  const canvas =
    opts.size === 'transport'
      ? drawBrandedQrCanvasStacked(qrImage, opts)
      : drawBrandedQrCanvasSideBySide(qrImage, opts);
  qrImage.close();
  return canvas;
}

/**
 * Landscape card (bike / car / helmet). All numbers below are measured on the
 * approved 1052x660 artwork and scaled to the requested label size.
 */
const CARD_REF = { width: 1052, height: 660 };
const CARD_NAVY = '#0B2233';

const CARD_TEXT: Record<StickerLang, { headline: string[]; subline: string[] }> = {
  en: {
    headline: ['Scan to', 'connect with', 'the vehicle', 'owner'],
    subline: ['SCAN QR WITH PHONE CAMERA OR SCANNER.', 'VISIT SCANCONNECT.CO.IN FOR MORE.'],
  },
  hi: {
    headline: ['वाहन मालिक से', 'संपर्क करने के', 'लिए कोड', 'स्कैन करें।'],
    subline: ['फ़ोन कैमरा या स्कैनर से QR स्कैन करें।', 'अधिक जानकारी के लिए SCANCONNECT.CO.IN पर जाएं।'],
  },
};

/** The five icons under the headline: SOS, siren, phone, warning, no-parking car. */
function drawCardIcons(
  ctx: CanvasRenderingContext2D,
  centers: number[] = [58, 139, 218, 303, 396],
  centerY = 433,
  size = 1,
) {
  const y = 433;
  /** Moves icon `i` from its bike-card position to the requested one. */
  const place = (i: number, from: number) => {
    ctx.save();
    ctx.translate(centers[i], centerY);
    ctx.scale(size, size);
    ctx.translate(-from, -y);
  };
  const black = '#111111';
  const red = '#D9252B';
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // SOS
  place(0, 58);
  ctx.fillStyle = red;
  ctx.beginPath();
  ctx.arc(58, y, 23, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(58, y, 19.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 17px Arial, Helvetica, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('SOS', 58, y + 1);

  ctx.restore();

  // Siren: dome, base and light rays
  place(1, 139);
  ctx.fillStyle = black;
  ctx.strokeStyle = black;
  ctx.beginPath();
  ctx.moveTo(128, y + 14);
  ctx.lineTo(128, y + 1);
  ctx.arc(139, y + 1, 11, Math.PI, 0);
  ctx.lineTo(150, y + 14);
  ctx.closePath();
  ctx.fill();
  ctx.fillRect(120, y + 16, 38, 7);
  ctx.lineWidth = 3;
  ctx.beginPath();
  for (const [x1, y1, x2, y2] of [
    [139, -21, 139, -15],
    [124, -15, 128, -11],
    [154, -15, 150, -11],
    [117, 0, 123, 0],
    [155, 0, 161, 0],
  ]) {
    ctx.moveTo(x1, y + y1);
    ctx.lineTo(x2, y + y2);
  }
  ctx.stroke();

  ctx.restore();

  // Phone handset (solid)
  place(2, 218);
  ctx.fillStyle = black;
  ctx.save();
  ctx.translate(218 - 21, y - 21);
  ctx.scale(42 / 24, 42 / 24);
  ctx.fill(new Path2D(PHONE_ICON_PATH));
  ctx.restore();

  ctx.restore();

  // Warning triangle
  place(3, 303);
  ctx.fillStyle = black;
  ctx.strokeStyle = black;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(303, y - 21);
  ctx.lineTo(326, y + 19);
  ctx.lineTo(280, y + 19);
  ctx.closePath();
  ctx.stroke();
  ctx.fillRect(301.5, y - 7, 3, 15);
  ctx.beginPath();
  ctx.arc(303, y + 13, 2.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();

  // Car inside a red "no" sign
  place(4, 396);
  const cx = 396;
  const cy = y - 1;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(cx, cy, 22, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = black;
  ctx.beginPath(); // roof
  ctx.moveTo(cx - 11, cy);
  ctx.lineTo(cx - 7, cy - 8);
  ctx.lineTo(cx + 7, cy - 8);
  ctx.lineTo(cx + 11, cy);
  ctx.fill();
  ctx.beginPath(); // body
  ctx.roundRect(cx - 14, cy - 1, 28, 10, 3);
  ctx.fill();
  ctx.fillRect(cx - 12, cy + 8, 6, 5);
  ctx.fillRect(cx + 6, cy + 8, 6, 5);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(cx - 10, cy + 2, 5, 3);
  ctx.fillRect(cx + 5, cy + 2, 5, 3);
  ctx.strokeStyle = red;
  ctx.lineWidth = 4.5;
  ctx.beginPath();
  ctx.arc(cx, cy, 22, 0, Math.PI * 2);
  ctx.moveTo(cx - 15.5, cy - 15.5);
  ctx.lineTo(cx + 15.5, cy + 15.5);
  ctx.stroke();
  ctx.restore();
  ctx.restore();
}

/** Card layout used for bike/car/helmet: white/yellow diagonal, headline on the left, QR and brand on the right. */
function drawBrandedQrCanvasSideBySide(
  qrImage: ImageBitmap,
  opts: { lang: StickerLang; size: StickerSize; displayId?: string },
): HTMLCanvasElement {
  const { width, height } = STICKER_DIMENSIONS_PX[opts.size];
  const text = CARD_TEXT[opts.lang];

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const scale = Math.min(width / CARD_REF.width, height / CARD_REF.height);

  // Background: white, with a yellow triangle from bottom-left to top-right.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = STICKER_YELLOW;
  ctx.beginPath();
  ctx.moveTo(0, height);
  ctx.lineTo(width, 0);
  ctx.lineTo(width, height);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = CARD_NAVY;
  ctx.lineWidth = 3 * scale;
  ctx.strokeRect(1.5 * scale, 1.5 * scale, width - 3 * scale, height - 3 * scale);

  // Everything else is drawn in artwork coordinates, centred on the label.
  ctx.save();
  ctx.translate((width - CARD_REF.width * scale) / 2, (height - CARD_REF.height * scale) / 2);
  ctx.scale(scale, scale);

  // Headline, each line underlined in yellow. One size for all lines, shrunk until the widest fits.
  const headlineFamily = opts.lang === 'hi' ? 'sans-serif' : "'Poppins', sans-serif";
  const headlineSize = Math.min(
    ...text.headline.map((line) => fitFontSize(ctx, line, 512, opts.lang === 'hi' ? 66 : 82, '800', headlineFamily)),
  );
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `800 ${headlineSize}px ${headlineFamily}`;
  text.headline.forEach((line, i) => {
    const baseline = 98 + i * 85;
    ctx.fillStyle = '#000000';
    ctx.fillText(line, 20, baseline);
    ctx.fillStyle = STICKER_YELLOW;
    ctx.fillRect(20, baseline + (opts.lang === 'hi' ? 17 : 6), ctx.measureText(line).width, 5);
  });

  drawCardIcons(ctx);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#111111';
  const sublineSize = Math.min(
    ...text.subline.map((line) => fitFontSize(ctx, line, 476, 24, '400', 'Arial, Helvetica, sans-serif')),
  );
  ctx.font = `400 ${sublineSize}px Arial, Helvetica, sans-serif`;
  text.subline.forEach((line, i) => ctx.fillText(line, 32, 515 + i * 37));

  if (opts.displayId) {
    ctx.font = '700 22px Arial, Helvetica, sans-serif';
    fitFontSize(ctx, opts.displayId, 476, 22, '700', 'Arial, Helvetica, sans-serif');
    ctx.fillText(opts.displayId, 37, 619);
  }

  // QR frame and code.
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.roundRect(546, 33, 476, 476, 24);
  ctx.fill();
  // Drawn slightly larger than the frame and clipped: only the PNG's blank margin is cut off.
  ctx.clip();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(qrImage, 544, 30, 480, 480);
  ctx.restore();
  ctx.strokeStyle = CARD_NAVY;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.roundRect(546, 33, 476, 476, 24);
  ctx.stroke();

  // Brand wordmark with a rule either side of the tagline.
  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';
  fitFontSize(ctx, 'SCAN CONNECT', 468, 66, '700', 'Arial, Helvetica, sans-serif');
  ctx.fillText('SCAN CONNECT', 779, 578);
  const taglineFamily = "'Roboto Condensed', sans-serif";
  fitFontSize(ctx, 'CONNECTING SOLUTIONS', 252, 30, '700', taglineFamily);
  ctx.fillText('CONNECTING SOLUTIONS', 781, 615);
  ctx.fillRect(575, 606, 72, 2.5);
  ctx.fillRect(915, 606, 72, 2.5);

  ctx.restore();
  return canvas;
}

/** Transport tag artwork size; the numbers below are measured on the approved 531x730 design. */
const TAG_REF = { width: 531, height: 730, yellowTop: 253 };

const TAG_TEXT: Record<StickerLang, { headline: string[]; caption: string[] }> = {
  en: {
    headline: ['Scan to connect with the', 'vehicle owner'],
    caption: ['Blocked parking, urgent alert, or vehicle help? Scan to notify', 'owner.'],
  },
  hi: {
    headline: ['वाहन मालिक से संपर्क करने के लिए', 'कोड स्कैन करें।'],
    caption: ['गलत पार्किंग, ज़रूरी सूचना या वाहन से जुड़ी मदद? मालिक को', 'बताने के लिए स्कैन करें।'],
  },
};

/**
 * Stacked layout used for the tall 5.8x8in transport tag: white top (brand,
 * headline, instructions, display ID) and yellow bottom (QR, icons, caption).
 */
function drawBrandedQrCanvasStacked(
  qrImage: ImageBitmap,
  opts: { lang: StickerLang; size: StickerSize; displayId?: string },
): HTMLCanvasElement {
  const { width, height } = STICKER_DIMENSIONS_PX[opts.size];
  const text = TAG_TEXT[opts.lang];
  const arial = 'Arial, Helvetica, sans-serif';

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const scale = width / TAG_REF.width;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = STICKER_YELLOW;
  ctx.fillRect(0, TAG_REF.yellowTop * scale, width, height - TAG_REF.yellowTop * scale);
  ctx.strokeStyle = CARD_NAVY;
  ctx.lineWidth = 2 * scale;
  ctx.strokeRect(scale, scale, width - 2 * scale, height - 2 * scale);

  ctx.save();
  ctx.scale(scale, scale);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const centre = TAG_REF.width / 2;

  // Brand wordmark with a rule either side of the tagline.
  ctx.fillStyle = '#000000';
  fitFontSize(ctx, 'SCAN CONNECT', 416, 58, '700', arial);
  ctx.fillText('SCAN CONNECT', 265, 60);
  fitFontSize(ctx, 'CONNECTING SOLUTIONS', 224, 28, '500', "'Roboto Condensed', sans-serif");
  ctx.fillText('CONNECTING SOLUTIONS', 264, 90);
  ctx.fillRect(81, 82.5, 65, 1.8);
  ctx.fillRect(383, 82.5, 65, 1.8);

  // Headline, underlined in yellow.
  const headlineFamily = opts.lang === 'hi' ? 'sans-serif' : "'Poppins', sans-serif";
  const headlineSize = Math.min(
    ...text.headline.map((line) => fitFontSize(ctx, line, 428, 36, '700', headlineFamily)),
  );
  ctx.font = `700 ${headlineSize}px ${headlineFamily}`;
  text.headline.forEach((line, i) => {
    const baseline = 129 + i * 43;
    const lineWidth = ctx.measureText(line).width;
    ctx.fillStyle = STICKER_YELLOW;
    ctx.fillRect(centre - lineWidth / 2, baseline + (opts.lang === 'hi' ? 7 : 3), lineWidth, 3);
    ctx.fillStyle = '#000000';
    ctx.fillText(line, centre, baseline);
  });

  // Scanning instructions and display ID.
  ctx.fillStyle = '#111111';
  const subline = CARD_TEXT[opts.lang].subline;
  const sublineSize = Math.min(...subline.map((line) => fitFontSize(ctx, line, 300, 15, '400', arial)));
  ctx.font = `400 ${sublineSize}px ${arial}`;
  subline.forEach((line, i) => ctx.fillText(line, centre, 202 + i * 18));
  if (opts.displayId) {
    fitFontSize(ctx, opts.displayId, 428, 14, '700', arial);
    ctx.fillText(opts.displayId, centre, 243);
  }

  // QR frame and code.
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = CARD_NAVY;
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.roundRect(89, 265, 352, 352, 18);
  ctx.fill();
  ctx.stroke();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(qrImage, 98.5, 274.5, 333, 333);
  ctx.imageSmoothingEnabled = true;

  drawCardIcons(ctx, [164, 213, 259, 311, 365], 643, 0.6);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#000000';
  const captionSize = Math.min(...text.caption.map((line) => fitFontSize(ctx, line, 432, 16, '700', arial)));
  ctx.font = `700 ${captionSize}px ${arial}`;
  text.caption.forEach((line, i) => ctx.fillText(line, centre, 688 + i * 23));

  ctx.restore();
  return canvas;
}

/** Converts a canvas to a PNG Blob via the async canvas.toBlob API. */
export function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Failed to render PNG'))), 'image/png');
  });
}

/** Fetches a bare QR PNG from `url` (with an optional bearer token) and composites it into a branded sticker PNG blob. */
export async function fetchBrandedQrPngBlob(
  url: string,
  idToken: string | undefined,
  opts: { lang: StickerLang; size: StickerSize; displayId?: string },
): Promise<Blob> {
  const res = await fetch(url, { headers: { ...appEnvHeaders(), ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}) } });
  const rawBlob = await res.blob();
  const canvas = await drawBrandedQrCanvas(rawBlob, opts);
  return canvasToBlob(canvas);
}

/** Triggers a browser download of `blob` as `filename`. */
export function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
