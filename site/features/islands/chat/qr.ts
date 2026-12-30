// QR Code generator backed by uqr (MIT). Keeps the original QrMatrix / qrSvg contract.
import { encode } from "uqr";

export type QrMatrix = { size: number; version: number; modules: boolean[][] };

export function makeQr(text: string): QrMatrix {
  const result = encode(text, { ecc: "M", border: 0 });
  return {
    size: result.size,
    version: result.version,
    modules: result.data,
  };
}

export function qrSvg(text: string, border = 4): { viewBox: string; path: string; size: number } {
  const m = makeQr(text);
  const dim = m.size + border * 2;
  let d = "";
  for (let y = 0; y < m.size; y++) {
    const row = m.modules[y];
    for (let x = 0; x < m.size; x++) {
      if (row[x]) d += "M" + (x + border) + " " + (y + border) + "h1v1h-1z";
    }
  }
  return { viewBox: "0 0 " + dim + " " + dim, path: d, size: dim };
}
