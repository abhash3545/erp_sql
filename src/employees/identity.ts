import { z } from 'zod';

const D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
const INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9];

/** Aadhaar numbers end in a Verhoeff check digit, so most typing mistakes are caught. */
export function aadhaarChecksumOk(n: string) {
  let c = 0;
  [...n].reverse().forEach((ch, i) => { c = D[c][P[i % 8][Number(ch)]]; });
  return c === 0;
}
/** Used by tests to make valid numbers. */
export function withAadhaarCheckDigit(first11: string) {
  let c = 0;
  [...first11].reverse().forEach((ch, i) => { c = D[c][P[(i + 1) % 8][Number(ch)]]; });
  return first11 + INV[c];
}

export const aadhaar = z.string().trim().transform((v) => v.replace(/[\s-]/g, '')).pipe(
  z.string().regex(/^[2-9]\d{11}$/, 'must be 12 digits and cannot start with 0 or 1').refine(aadhaarChecksumOk, 'is not a valid Aadhaar number (check the digits)'));
export const pan = z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'is not a valid PAN format'));
export const maskAadhaar = (n: string | null) => (n ? `XXXX XXXX ${n.slice(8)}` : null);
export const spaceAadhaar = (n: string | null) => (n ? `${n.slice(0, 4)} ${n.slice(4, 8)} ${n.slice(8)}` : null);

/** Recognises the three formats we accept by their first bytes, so a file's claimed type is not trusted. */
export function imageType(buf: Buffer): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (buf.length > 12 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}
