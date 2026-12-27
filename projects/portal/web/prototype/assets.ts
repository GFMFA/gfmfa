const width = 320;
const height = 200;
const word = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

function chunk(type: string, bytes: number[]) {
  const data = [...Array.from(type, (c) => c.charCodeAt(0)), ...bytes];
  let crc = -1;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return [...word(bytes.length), ...data, ...word(~crc)];
}

function png(pixel: (x: number, y: number) => number) {
  const raw: number[] = [];
  let a = 1;
  let b = 0;
  for (let y = 0; y < height; y++) {
    raw.push(0);
    for (let x = 0; x < width; x++) {
      const rgb = pixel(x, y);
      raw.push(rgb >>> 16, (rgb >>> 8) & 255, rgb & 255);
    }
  }
  for (const byte of raw) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  const z = [0x78, 1];
  for (let i = 0; i < raw.length; i += 32768) {
    const block = raw.slice(i, i + 32768);
    const n = block.length;
    z.push(Number(i + n === raw.length), n & 255, n >> 8, ~n & 255, (~n >> 8) & 255, ...block);
  }
  z.push(...word((b << 16) | a));
  const bytes = [
    137,
    80,
    78,
    71,
    13,
    10,
    26,
    10,
    ...chunk("IHDR", [...word(width), ...word(height), 8, 2, 0, 0, 0]),
    ...chunk("IDAT", z),
    ...chunk("IEND", []),
  ];
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.slice(i, i + 8192));
  return { url: `data:image/png;base64,${btoa(binary)}`, sizeBytes: bytes.length };
}

type Paint = (color: number, light?: number) => number;
function scene(view: "east" | "west" | "hall" | "poster" | "arch") {
  let seed = 73;
  return png((x, y) => {
    seed = (seed * 16807) % 2147483647;
    const grain = (seed / 2147483647) * 9 - 4.5;
    const paint = (color: number, light = 0) => {
      const channel = (shift: number) =>
        Math.min(255, Math.max(0, ((color >> shift) & 255) + light + grain)) | 0;
      return (channel(16) << 16) | (channel(8) << 8) | channel(0);
    };
    if (view === "east" || view === "west") return facade(x, y, paint, view === "west");
    return interior(x, y, paint, view);
  });
}
function facade(x: number, y: number, paint: Paint, warm: boolean) {
  const dx = warm ? 204 - x : x - 92;
  const distance = Math.abs(dx);
  const scale = 1 - distance * (dx < 0 ? 0.004 : 0.0017);
  const v = (y - 129) / scale + (warm ? 89 : 112);
  const u = distance / scale;
  if (y > 159)
    return paint(
      warm ? 0x92776a : 0xa9b4b8,
      (y - 159) % 12 === 0 || (x + 2 * y) % 64 === 0 ? -25 : x * 0.12,
    );
  if (v < 0 || u > 345) return paint(warm ? 0xea9466 : 0x719abc, y * 0.68);
  const shade = dx < 0 ? -68 : 12;
  if (v < 9 || u % 42 < 7 || v % 35 < 9)
    return paint(warm ? 0xe6b486 : 0xe5e4dc, shade - (v % 35) * 0.9);
  if (u % 21 < 2 || v % 35 < 12) return paint(0x23303c);
  return paint(warm ? 0x775248 : 0x416378, shade / 2 + 38 * Math.sin(u / 70) + (v % 35));
}
function interior(x: number, y: number, paint: Paint, view: "hall" | "poster" | "arch") {
  const depth = Math.max(1, Math.abs(y - 96));
  const ray = (x - 160) / depth;
  const seam = Math.abs(ray * 2) % 1 < 0.025 || (1600 / depth) % 5 < 0.14;
  if (view === "hall") {
    if (y > 132)
      return paint(seam ? 0x705f54 : (x + y * 1.6) % 84 < 48 ? 0xeac99d : 0x967561, depth * 0.26);
    if (y < 60 && Math.abs(ray) < 2.6) return paint(seam ? 0x554339 : 0xb39072, -depth * 0.4);
    const column = Math.abs(x - 160);
    if (column > 85 && column % 44 < 13) return paint(0x604338, (column % 44) * 6);
    return paint(x % 23 < 3 || y % 31 < 3 ? 0x423e38 : 0xffefcc, -column * 0.24);
  }
  return booth(x, y, paint, view === "poster", seam);
}
function booth(x: number, y: number, paint: Paint, winter: boolean, seam: boolean) {
  const accent = winter ? 0x146c99 : 0xc45129;
  if (y > 155) return paint(seam ? 0x676767 : 0xaca598, x - y * 0.55 < 142 ? -43 : 8);
  if (y < 32 || x < 24 || x > 295)
    return paint((x % 41 < 3 && y < 27) || y % 58 < 2 ? 0x656368 : 0x292930);
  if (y < 38) return paint(0xffecc4);
  if (x > 185 && x < 280 && y > 114)
    return paint(y < 120 ? 0xfff8de : x > 256 ? 0x82786d : 0xd4cdbf);
  return panel(x, y, paint, winter, accent);
}
function panel(x: number, y: number, paint: Paint, winter: boolean, accent: number) {
  const radius = Math.hypot(x - (winter ? 107 : 202), y - 91);
  if (winter ? radius < 43 : radius < 55 && radius > 36) return paint(accent, 20 - y / 5);
  if (winter && Math.abs(x - 107) < 2) return paint(0xf2ffff);
  if ((winter ? x > 179 : x < 123) && y > 66 && y < 100 && y % 9 < 3) return paint(0x303943);
  return paint(
    x % 68 === 24 ? 0xa99c88 : winter ? 0xd6e6ed : 0xffddab,
    22 * Math.cos(x / 19) - y * 0.21,
  );
}

function image(fileName: string, view: Parameters<typeof scene>[0]) {
  return { fileName, mimeType: "image/png", ...scene(view) };
}
function pdf(fileName: string, pages: { heading: string; lines: string[] }[]) {
  return { fileName, mimeType: "application/pdf", sizeBytes: pages.length * 48320, pages };
}
export const assets = {
  "img-east": image("DSC_0412_主楼东侧.png", "east"),
  "img-west": image("DSC_0412_主楼西侧.png", "west"),
  "img-hall": image("DSC_0413_门厅光影.png", "hall"),
  "img-poster": image("冬季主视觉场勘参考.png", "poster"),
  "img-arch": image("2025秋季展台实拍.png", "arch"),
  "pdf-board": pdf("展板打样尺寸说明.pdf", [
    { heading: "01　成品规格", lines: ["入口展板　900 × 1800 mm", "四边各留 3 mm 出血。"] },
    { heading: "02　打样验收", lines: ["按原尺寸输出局部色样。", "在门厅自然光下确认蓝色色阶。"] },
  ]),
  "pdf-book": pdf("手册排版稿_v3.pdf", [
    { heading: "冬季线下展", lines: ["观展手册 · 第三稿", "从主楼东侧进入门厅。"] },
    { heading: "参观路线", lines: ["第一站　光影装置", "第二站　摄影展台", "第三站　交流区"] },
  ]),
  svg: {
    fileName: "主视觉矢量稿.svg",
    mimeType: "image/svg+xml",
    sizeBytes: 34710,
    downloadOnly: true,
  },
  zip: {
    fileName: "字体许可包.zip",
    mimeType: "application/zip",
    sizeBytes: 217064,
    downloadOnly: true,
  },
} as const;
export type AssetKey = keyof typeof assets;
