// Generates the brand assets in public/: the logo (logo.svg), the favicon
// (favicon.ico) and the homepage hero background (hero-bg.avif).
// Run with: bun run generate:brand (then bun run generate:og, which uses the
// background).
import sharp from "sharp";
import { writeFileSync } from "fs";
import { join } from "path";

const INK = "#1a1a1a";
const CREAM = "#f0f0e8";
const MUTED = "#888888";
const GREEN = "#2d5a2d";
const GREEN_HOVER = "#3a6a3a";
const GREEN_DEEP = "#22442a";
const HIGHLIGHT = "#7cb87c";

const publicDir = join(process.cwd(), "public");

// Logo: two clips on a timeline, split by the playhead: a cut.
const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <rect width="64" height="64" fill="${INK}"/>
  <rect x="7" y="18" width="21" height="28" fill="${CREAM}"/>
  <rect x="36" y="18" width="21" height="28" fill="${CREAM}"/>
  <rect x="30" y="7" width="4" height="50" fill="${HIGHLIGHT}"/>
</svg>
`;

// Small deterministic PRNG so the background is reproducible.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function backgroundSvg(width: number, height: number): string {
  const rand = rng(42);
  const parts: string[] = [`<rect width="${width}" height="${height}" fill="${INK}"/>`];

  // Timecode ruler.
  // Leaves the top band empty so the page nav sits on plain ink.
  const rulerY = 190;
  for (let x = 0, i = 0; x <= width; x += 40, i++) {
    const major = i % 5 === 0;
    parts.push(
      `<rect x="${x}" y="${rulerY + (major ? 0 : 22)}" width="3" height="${major ? 50 : 28}" fill="${MUTED}" opacity="0.6"/>`,
    );
    if (major && i % 10 === 0) {
      const secs = i / 2;
      const tc = `00:00:${String(Math.floor(secs / 1) % 60).padStart(2, "0")}:00`;
      parts.push(
        `<text x="${x + 12}" y="${rulerY - 14}" font-family="monospace" font-size="30" font-weight="700" fill="${MUTED}" opacity="0.7">${tc}</text>`,
      );
    }
  }
  parts.push(
    `<rect x="0" y="${rulerY + 56}" width="${width}" height="4" fill="${MUTED}" opacity="0.4"/>`,
  );

  // Video tracks: clips with hard edges, separated by ink gaps.
  const trackTop = rulerY + 120;
  const trackH = 170;
  const gap = 22;
  const fills = [GREEN, GREEN_HOVER, GREEN_DEEP];
  for (let t = 0; t < 3; t++) {
    const y = trackTop + t * (trackH + gap);
    let x = -Math.floor(rand() * 300);
    while (x < width) {
      const w = 220 + Math.floor(rand() * 560);
      const fill = fills[Math.floor(rand() * fills.length)];
      parts.push(`<rect x="${x}" y="${y}" width="${w - 14}" height="${trackH}" fill="${fill}"/>`);
      // Thumbnail strip along the top of each clip.
      for (let fx = x + 16; fx < x + w - 60; fx += 70) {
        parts.push(
          `<rect x="${fx}" y="${y + 16}" width="54" height="34" fill="${INK}" opacity="0.35"/>`,
        );
      }
      x += w;
    }
  }

  // Two audio tracks: waveform bars.
  const audioH = 200;
  for (let a = 0; a < 2; a++) {
    const audioTop = trackTop + 3 * (trackH + gap) + 10 + a * (audioH + gap);
    const audioMid = audioTop + audioH / 2;
    parts.push(
      `<rect x="0" y="${audioTop}" width="${width}" height="${audioH}" fill="${GREEN_DEEP}" opacity="0.55"/>`,
    );
    for (let x = 6; x < width; x += 12) {
      const wave = Math.abs(Math.sin((x + a * 400) / 90) * 50 + (rand() - 0.5) * 80);
      const amp = Math.min(audioH / 2 - 12, 10 + Math.floor(wave));
      parts.push(
        `<rect x="${x}" y="${audioMid - amp}" width="6" height="${amp * 2}" fill="${HIGHLIGHT}" opacity="${a === 0 ? 0.75 : 0.5}"/>`,
      );
    }
  }

  // Comment markers on the ruler (frame-accurate feedback).
  for (const mx of [380, 910, 1330, 1980]) {
    parts.push(`<rect x="${mx}" y="${rulerY + 64}" width="34" height="34" fill="${CREAM}"/>`);
  }

  // Playhead.
  const px = Math.round(width * 0.64);
  parts.push(
    `<rect x="${px}" y="${rulerY - 10}" width="8" height="${height}" fill="${HIGHLIGHT}"/>`,
  );
  parts.push(
    `<polygon points="${px - 26},${rulerY - 40} ${px + 34},${rulerY - 40} ${px + 4},${rulerY + 4}" fill="${HIGHLIGHT}"/>`,
  );

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">${parts.join("")}</svg>`;
}

// Minimal ICO container holding PNG images (supported by every browser).
function buildIco(pngs: { size: number; data: Buffer }[]): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const entries: Buffer[] = [];
  let offset = 6 + 16 * pngs.length;
  for (const { size, data } of pngs) {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt8(0, 2);
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]);
}

async function main() {
  writeFileSync(join(publicDir, "logo.svg"), LOGO_SVG);
  console.log("Generated: public/logo.svg");

  const pngs = await Promise.all(
    [16, 32, 48, 64].map(async (size) => ({
      size,
      data: await sharp(Buffer.from(LOGO_SVG)).resize(size, size).png().toBuffer(),
    })),
  );
  writeFileSync(join(publicDir, "favicon.ico"), buildIco(pngs));
  console.log("Generated: public/favicon.ico");

  await sharp(Buffer.from(backgroundSvg(2400, 1350)))
    .avif({ quality: 55 })
    .toFile(join(publicDir, "hero-bg.avif"));
  console.log("Generated: public/hero-bg.avif");
}

await main();
