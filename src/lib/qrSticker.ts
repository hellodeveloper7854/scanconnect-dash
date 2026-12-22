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

const STICKER_TEXT: Record<StickerLang, {
  headline: string;
  /** 0-based word index where the headline's underline begins; runs to the last word. */
  headlineUnderlineFrom: number;
  subline: string;
  iconCaption: string;
}> = {
  en: {
    headline: 'Scan to connect with the vehicle owner',
    headlineUnderlineFrom: 2, // underlines "connect with the vehicle owner"
    subline: 'SCAN USING PHONE CAMERA, GOOGLE LENS OR ANY QR SCANNER APP. VISIT SCANCONNECT.CO.IN FOR MORE',
    iconCaption: 'Wrong Parking, Emergency Contact, any issue with the vehicle, Scan the QR',
  },
  hi: {
    headline: 'वाहन मालिक से संपर्क करने के लिए कोड स्कैन करें।',
    headlineUnderlineFrom: 3, // underlines "संपर्क करने के लिए कोड स्कैन करें।"
    subline: 'फ़ोन कैमरा, गूगल लेंस या किसी भी QR स्कैनर ऐप से स्कैन करें। अधिक जानकारी के लिए SCANCONNECT.CO.IN पर जाएं।',
    iconCaption: 'गलत पार्किंग, आपातकालीन संपर्क, वाहन संबंधी कोई भी समस्या, QR स्कैन करें',
  },
};

const STICKER_YELLOW = '#FFED00';

/** Transport tag: the QR's outer frame width as a share of the tag's width. */
const QR_WIDTH_RATIO = 0.65;

/**
 * Draws the "SCAN CONNECT" wordmark as text (no logo image) with a
 * "CONNECTING SOLUTION" subtitle beneath it, so the sticker doesn't depend on
 * loading/decoding an external image asset. "CONNECT" is black text with a
 * rough brand-yellow marker-stroke drawn behind it for emphasis. Returns the
 * total rendered height so callers can lay out the headline beneath it.
 */
function drawWordmark(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  maxWidth: number,
  sizeScale = 1,
  centerWithin?: number,
): number {
  const wordmarkFontFamily = "'Roboto Condensed', sans-serif";
  const fontSize = fitFontSize(ctx, 'SCAN CONNECT', maxWidth, maxWidth * 0.25 * sizeScale, '700', wordmarkFontFamily);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  const scanText = 'SCAN ';
  const connectText = 'CONNECT';
  const baselineY = y + fontSize * 0.85;

  ctx.font = `700 ${fontSize}px ${wordmarkFontFamily}`;
  const scanWidth = ctx.measureText(scanText).width;
  const connectWidth = ctx.measureText(connectText).width;

  // When centerWithin is given, re-anchor x so the wordmark's actual
  // rendered width sits centered in that span instead of starting flush left.
  if (centerWithin !== undefined) {
    x += (centerWithin - (scanWidth + connectWidth)) / 2;
  }

  // Rough yellow zigzag marker-stroke behind "CONNECT", drawn as a thick
  // hand-drawn-style zigzag ribbon rather than a clean box, for emphasis.
  ctx.save();
  const strokeX = x + scanWidth - fontSize * 0.05;
  const strokeY = baselineY - fontSize * 0.42;
  const strokeW = connectWidth + fontSize * 0.1;
  const strokeAmplitude = fontSize * 0.13;
  const zigzagCount = 6;
  ctx.strokeStyle = STICKER_YELLOW;
  ctx.lineWidth = fontSize * 0.32;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let i = 0; i <= zigzagCount; i++) {
    const px = strokeX + (strokeW / zigzagCount) * i;
    const py = strokeY + (i % 2 === 0 ? -strokeAmplitude : strokeAmplitude);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
  ctx.restore();

  ctx.font = `700 ${fontSize}px ${wordmarkFontFamily}`;
  ctx.fillStyle = '#0F0F0F';
  ctx.fillText(scanText, x, baselineY);
  ctx.fillText(connectText, x + scanWidth, baselineY);

  const subtitleFontSize = Math.round(fontSize * 0.32);
  const subtitleY = baselineY + subtitleFontSize * 1.4;
  ctx.font = `500 ${subtitleFontSize}px ${wordmarkFontFamily}`;
  ctx.fillStyle = '#0F0F0F';
  // Letter-spaced manually since canvas has no tracking/letter-spacing property;
  // total width is measured first so the whole line can be centered under the wordmark.
  const subtitleText = 'CONNECTING SOLUTIONS';
  const subtitleLetterGap = subtitleFontSize * 0.12;
  let subtitleTotalWidth = -subtitleLetterGap;
  for (const ch of subtitleText) {
    subtitleTotalWidth += ctx.measureText(ch).width + subtitleLetterGap;
  }
  const wordmarkTotalWidth = scanWidth + connectWidth;
  let cursorX = x + (wordmarkTotalWidth - subtitleTotalWidth) / 2;
  for (const ch of subtitleText) {
    ctx.fillText(ch, cursorX, subtitleY);
    cursorX += ctx.measureText(ch).width + subtitleLetterGap;
  }

  return subtitleY - y;
}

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

/** Wraps `text` to fit within `maxWidth` at the given font, splitting on spaces; returns each line. */
function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  return wrapTextWithWordIndex(ctx, text, maxWidth).map((line) => line.text);
}

/** Same wrapping as `wrapText`, but each line also reports the word-index range it covers (for partial-headline underlining). */
function wrapTextWithWordIndex(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): { text: string; startWordIndex: number; wordCount: number }[] {
  const words = text.split(' ');
  const lines: { text: string; startWordIndex: number; wordCount: number }[] = [];
  let current = '';
  let lineStartIndex = 0;
  let wordCountInLine = 0;
  words.forEach((word, i) => {
    const attempt = current ? `${current} ${word}` : word;
    if (ctx.measureText(attempt).width > maxWidth && current) {
      lines.push({ text: current, startWordIndex: lineStartIndex, wordCount: wordCountInLine });
      current = word;
      lineStartIndex = i;
      wordCountInLine = 1;
    } else {
      current = attempt;
      wordCountInLine += 1;
    }
  });
  if (current) lines.push({ text: current, startWordIndex: lineStartIndex, wordCount: wordCountInLine });
  return lines;
}

// Raw path data straight from lucide-react (24x24 viewBox, stroke-based icons),
// so the sticker's icons are pixel-faithful to the ones used across the rest
// of the app instead of hand-drawn approximations.
const LUCIDE_ICON_PATHS: { paths: string[]; stroke: string }[] = [
  {
    // Siren
    stroke: '#1B1C1C',
    paths: [
      'M7 18v-6a5 5 0 1 1 10 0v6',
      'M5 21a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-1a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2z',
      'M21 12h1',
      'M18.5 4.5 18 5',
      'M2 12h1',
      'M12 2v1',
      'm4.929 4.929.707.707',
      'M12 12v6',
    ],
  },
  {
    // TriangleAlert
    stroke: '#1B1C1C',
    paths: [
      'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3',
      'M12 9v4',
      'M12 17h.01',
    ],
  },
  {
    // Phone
    stroke: '#1B1C1C',
    paths: [
      'M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384',
    ],
  },
];

/** Draws a filled red circular "SOS" badge (matching the 🆘 emoji style), rather than a stroked lucide icon. */
function drawSosBadge(ctx: CanvasRenderingContext2D, cx: number, cy: number, s: number) {
  ctx.save();
  ctx.fillStyle = '#D6272C';
  ctx.beginPath();
  ctx.arc(cx, cy, s / 2, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.font = `800 ${Math.round(s * 0.42)}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('SOS', cx, cy + s * 0.02);
  ctx.restore();
}

/** Raw path data for lucide-react's "Car" icon (24x24 viewBox), reused to draw a white car silhouette inside the no-parking badge below. */
const CAR_ICON_PATHS = [
  'M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2',
  'M9 17h6',
];
const CAR_ICON_WHEELS: { cx: number; cy: number; r: number }[] = [
  { cx: 7, cy: 17, r: 2 },
  { cx: 17, cy: 17, r: 2 },
];

/** Draws a white-filled "No Parking" badge with a red circle border — a bold black "P" with a red diagonal slash through it, matching the standard no-parking road-sign style. */
function drawNoParkingBadge(ctx: CanvasRenderingContext2D, cx: number, cy: number, s: number) {
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(cx, cy, s / 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#D6272C';
  ctx.lineWidth = Math.max(2, s * 0.09);
  ctx.stroke();

  ctx.fillStyle = '#1B1C1C';
  ctx.font = `800 ${Math.round(s * 0.52)}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('P', cx, cy + s * 0.02);

  const slashR = s * 0.44;
  const angle = -Math.PI / 4;
  ctx.strokeStyle = '#D6272C';
  ctx.lineWidth = Math.max(2, s * 0.09);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx + slashR * Math.cos(angle), cy + slashR * Math.sin(angle));
  ctx.lineTo(cx - slashR * Math.cos(angle), cy - slashR * Math.sin(angle));
  ctx.stroke();
  ctx.restore();
}

/** Draws one lucide-react icon (by its raw 24x24 path data) centered at (cx, cy), scaled to size `s`. */
function drawLucideIcon(
  ctx: CanvasRenderingContext2D,
  icon: { paths: string[]; stroke: string },
  cx: number,
  cy: number,
  s: number,
) {
  ctx.save();
  ctx.translate(cx - s / 2, cy - s / 2);
  ctx.scale(s / 24, s / 24);
  ctx.strokeStyle = icon.stroke;
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const d of icon.paths) {
    ctx.stroke(new Path2D(d));
  }
  ctx.restore();
}

const STICKER_ICONS: ((ctx: CanvasRenderingContext2D, cx: number, cy: number, s: number) => void)[] = [
  (ctx, cx, cy, s) => drawLucideIcon(ctx, LUCIDE_ICON_PATHS[0], cx, cy, s), // Siren
  drawNoParkingBadge,
  (ctx, cx, cy, s) => drawLucideIcon(ctx, LUCIDE_ICON_PATHS[1], cx, cy, s), // TriangleAlert
  (ctx, cx, cy, s) => drawLucideIcon(ctx, LUCIDE_ICON_PATHS[2], cx, cy, s), // Phone
  drawSosBadge,
];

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
function drawCardIcons(ctx: CanvasRenderingContext2D) {
  const y = 433;
  const black = '#111111';
  const red = '#D9252B';
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // SOS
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

  // Siren: dome, base and light rays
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

  // Phone handset (solid)
  ctx.save();
  ctx.translate(218 - 21, y - 21);
  ctx.scale(42 / 24, 42 / 24);
  ctx.fill(new Path2D(LUCIDE_ICON_PATHS[2].paths[0]));
  ctx.restore();

  // Warning triangle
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

  // Car inside a red "no" sign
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

/**
 * Stacked top-to-bottom layout used for the transport tag: white top section
 * (wordmark, headline, subline, display ID), yellow bottom section (QR in a
 * white frame, icon row, caption) — matches the tall portrait 5.8x8in tag
 * shape, which a side-by-side panel layout doesn't suit.
 */
function drawBrandedQrCanvasStacked(
  qrImage: ImageBitmap,
  opts: { lang: StickerLang; size: StickerSize; displayId?: string },
): HTMLCanvasElement {
  const { width, height } = STICKER_DIMENSIONS_PX[opts.size];
  const text = STICKER_TEXT[opts.lang];

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const pad = Math.round(width * 0.07);

  const isHindi = opts.lang === 'hi';
  const sublineFontSizeFitted = Math.round(width * 0.05 * (isHindi ? 0.5 : 0.6));
  // The subline is set a touch smaller than the caption under the QR (which keeps
  // sublineFontSizeFitted), freeing room for a slightly larger headline.
  const sublineBaseSize = Math.round(sublineFontSizeFitted * 0.88);

  // The QR is a fixed share of the tag's width, so the yellow section is sized
  // bottom-up: QR + the icon row and caption beneath it (kept small and tightly
  // packed) + margins. The white top section gets whatever height remains for
  // the wordmark, headline and subline.
  const captionFontSize = sublineFontSizeFitted;
  const iconSize = width * 0.06;
  ctx.font = `bold ${captionFontSize}px sans-serif`;
  const captionLines = wrapText(ctx, text.iconCaption, width - pad);
  const captionBlockHeight = (captionLines.length - 1) * captionFontSize * 1.3 + captionFontSize * 0.3;
  // Distance from the QR frame's bottom edge to the icon row's center, and from
  // the icon row's center to the caption's first baseline — both kept tight.
  const iconCenterOffset = pad * 0.25 + iconSize / 2;
  // Extra breathing room between the icons and the caption's first line.
  const captionBaselineOffset = iconSize / 2 + captionFontSize * 1.9;
  const belowQrReservedHeight = pad * 0.1 + iconCenterOffset + captionBaselineOffset + captionBlockHeight + pad * 0.35;
  const qrTopMargin = pad * 0.5;
  const qrOuterSize = width * QR_WIDTH_RATIO;
  const topHeight = Math.round(height - qrTopMargin - qrOuterSize - belowQrReservedHeight);

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, topHeight);

  const contentMaxWidth = width - pad * 2;
  // Smaller than the side-by-side layout's logo — the transport tag's tall
  // portrait canvas otherwise renders the wordmark oversized relative to the
  // headline below it. Kept compact so the freed vertical room goes to a
  // bigger headline.
  const wordmarkHeight = drawWordmark(ctx, pad, pad * 0.55, contentMaxWidth, 0.42, contentMaxWidth);

  ctx.textAlign = 'center';
  const headlineTextColor = '#000000';
  // Same gap below the logo regardless of language — wordmarkHeight is
  // already the logo's actual rendered pixel height, so there's no reason
  // for English and Hindi to leave a different amount of space beneath it.
  // Devanagari glyphs (shirorekha + matras) reach well above the line's box, so
  // Hindi needs extra clearance or it collides with the logo's tagline.
  const headlineTop = pad * 0.55 + wordmarkHeight * (isHindi ? 1.35 : 1.1);

  const displayIdFontSizeEstimate = sublineBaseSize;
  const displayIdReservedHeight = opts.displayId ? displayIdFontSizeEstimate * 1.35 : 0;
  ctx.font = `normal ${sublineBaseSize}px sans-serif`;
  const sublineLineCountEstimate = wrapText(ctx, text.subline, contentMaxWidth).length;
  const headlineMaxHeight =
    topHeight - headlineTop - pad * 0.3 - sublineBaseSize * 1.35 * sublineLineCountEstimate -
    displayIdReservedHeight;

  const headlineFontFamily = isHindi ? 'sans-serif' : "'Poppins', sans-serif";
  const headlineFontWeight = isHindi ? '900' : '800';
  const headlineLineHeightMult = isHindi ? 1.25 : 1.15;
  let headlineFontSize = Math.round(width * (isHindi ? 0.115 : 0.138));
  let headlineLines: { text: string; startWordIndex: number; wordCount: number }[] = [];
  let headlineLineHeight = 0;
  while (headlineFontSize > 10) {
    ctx.font = `${headlineFontWeight} ${headlineFontSize}px ${headlineFontFamily}`;
    headlineLines = wrapTextWithWordIndex(ctx, text.headline, contentMaxWidth);
    headlineLineHeight = headlineFontSize * headlineLineHeightMult;
    if ((headlineLines.length + 0.85) * headlineLineHeight <= headlineMaxHeight) break;
    headlineFontSize -= 2;
  }
  ctx.font = `${headlineFontWeight} ${headlineFontSize}px ${headlineFontFamily}`;
  ctx.fillStyle = headlineTextColor;
  ctx.textAlign = 'center';
  let headlineY = headlineTop + headlineLineHeight * 0.85;
  const underlineFrom = text.headlineUnderlineFrom;
  for (const line of headlineLines) {
    ctx.fillText(line.text, width / 2, headlineY);
    if (isHindi) {
      // A thin same-colour outline makes the Hindi headline slightly bolder.
      ctx.lineWidth = headlineFontSize * 0.018;
      ctx.strokeStyle = headlineTextColor;
      ctx.lineJoin = 'round';
      ctx.strokeText(line.text, width / 2, headlineY);
    }

    const lineEndWordIndex = line.startWordIndex + line.wordCount;
    if (lineEndWordIndex > underlineFrom) {
      const underlineStartInLine = Math.max(0, underlineFrom - line.startWordIndex);
      const words = line.text.split(' ');
      const beforeUnderline = words.slice(0, underlineStartInLine).join(' ');
      const underlinedPart = words.slice(underlineStartInLine).join(' ');
      const lineWidth = ctx.measureText(line.text).width;
      const lineStartX = width / 2 - lineWidth / 2;
      const startX = lineStartX + (beforeUnderline ? ctx.measureText(beforeUnderline + ' ').width : 0);
      const underlineWidth = ctx.measureText(underlinedPart).width;
      const underlineY = headlineY + headlineFontSize * 0.12;
      ctx.beginPath();
      ctx.moveTo(startX, underlineY);
      ctx.lineTo(startX + underlineWidth, underlineY);
      ctx.lineWidth = Math.max(2, headlineFontSize * 0.05);
      ctx.strokeStyle = headlineTextColor;
      ctx.stroke();
    }

    headlineY += headlineLineHeight;
  }

  const sublineAvailableHeight = topHeight - pad * 0.3 - headlineY;
  let sublineFontSize = sublineBaseSize;
  let sublineLines = wrapText(ctx, text.subline, contentMaxWidth);
  while (sublineFontSize > 8) {
    ctx.font = `normal ${sublineFontSize}px sans-serif`;
    sublineLines = wrapText(ctx, text.subline, contentMaxWidth);
    if (sublineLines.length * sublineFontSize * 1.35 <= sublineAvailableHeight) break;
    sublineFontSize -= 1;
  }
  ctx.font = `normal ${sublineFontSize}px sans-serif`;
  ctx.fillStyle = '#5F5E5E';
  let sublineY = headlineY + sublineFontSize * (isHindi ? 1.4 : 0.7);
  for (const line of sublineLines) {
    ctx.fillText(line, width / 2, sublineY);
    sublineY += sublineFontSize * 1.35;
  }

  if (opts.displayId) {
    ctx.font = `bold ${sublineFontSize}px sans-serif`;
    ctx.fillStyle = '#5F5E5E';
    ctx.fillText(opts.displayId, width / 2, sublineY);
  }

  // Bottom section (brand yellow) — QR code + icon row + caption. The QR box
  // is sized to fit whatever vertical space is left in this section *after*
  // reserving room for the icon row and (possibly multi-line) caption below
  // it, rather than being sized off the full width — a full-width square QR
  // box would overflow past the bottom of a portrait canvas like this one,
  // pushing the icon row and caption off-canvas entirely.
  const bottomHeight = height - topHeight;
  ctx.fillStyle = STICKER_YELLOW;
  ctx.fillRect(0, topHeight, width, bottomHeight);

  const qrFramePad = qrOuterSize * 0.018;
  const qrBoxSize = qrOuterSize - qrFramePad * 2;
  const qrX = (width - qrOuterSize) / 2 + qrFramePad;
  const qrY = topHeight + qrTopMargin + qrFramePad;
  const qrFrameRadius = qrOuterSize * 0.04;

  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.roundRect(qrX - qrFramePad, qrY - qrFramePad, qrBoxSize + qrFramePad * 2, qrBoxSize + qrFramePad * 2, qrFrameRadius);
  ctx.fill();

  ctx.strokeStyle = '#1B1C1C';
  ctx.lineWidth = Math.max(3, qrBoxSize * 0.015);
  ctx.beginPath();
  ctx.roundRect(qrX - qrFramePad, qrY - qrFramePad, qrBoxSize + qrFramePad * 2, qrBoxSize + qrFramePad * 2, qrFrameRadius);
  ctx.stroke();

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(qrX, qrY, qrBoxSize, qrBoxSize, qrFrameRadius * 0.6);
  ctx.clip();
  ctx.drawImage(qrImage, qrX, qrY, qrBoxSize, qrBoxSize);
  ctx.restore();

  const iconRowY = qrY + qrBoxSize + qrFramePad * 2 + iconCenterOffset;
  // Spread evenly across the full canvas width (as bike/car/helmet do) left
  // large gaps between icons on the transport tag's much wider canvas — a
  // fixed, compact gap keeps them clustered together instead.
  const iconGap = iconSize * 1.5;
  const iconRowWidth = iconGap * (STICKER_ICONS.length - 1);
  const iconRowStartX = (width - iconRowWidth) / 2;
  STICKER_ICONS.forEach((draw, i) => {
    const cx = iconRowStartX + iconGap * i;
    draw(ctx, cx, iconRowY, iconSize);
  });

  ctx.fillStyle = '#1B1C1C';
  ctx.textAlign = 'center';
  ctx.font = `bold ${captionFontSize}px sans-serif`;
  let captionY = iconRowY + captionBaselineOffset;
  for (const line of captionLines) {
    ctx.fillText(line, width / 2, captionY);
    captionY += captionFontSize * 1.3;
  }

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
