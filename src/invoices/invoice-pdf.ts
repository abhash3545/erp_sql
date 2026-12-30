import type PDFKit from 'pdfkit';
import { stateName } from '../common/states';
import { amountInWords } from './gst';

export type InvoicePdfData = {
  docType: string; status: string; cancelReason?: string | null; number: string; date: string; dueDate: string; order: string; intraState: boolean; placeOfSupply: string;
  company: { name: string; address: string; gstin: string | null; stateCode: string; phone?: string | null; email?: string | null; bankName?: string | null; bankAccount?: string | null; bankIfsc?: string | null; bankBranch?: string | null; terms?: string | null; logo?: Buffer | null };
  customer: { name: string; address: string; gstin: string | null };
  transport: { vehicle: string; driver: string; driverMobile?: string | null; transporter?: string | null; transporterGstin?: string | null; eway?: string | null };
  lines: { description: string; hsn: string; bags: number; rate: number; gstRate: number; taxable: number; cgst: number; sgst: number; igst: number }[];
  taxable: number; cgst: number; sgst: number; igst: number; roundOff: number; total: number; amountInWords: string; narration?: string | null;
  extra?: { lrNo: string; buyerOrderNo: string; destination: string; buyerStateCode: string; dispatchNo: string; dispatchDate: string; creditDays: number };
  irn?: { irn: string; ackNo: string | null; ackDate: string } | null;
};

const L = 36, W = 523, R = L + W, TOP = 40, BOTTOM = 790, FRAME_END = BOTTOM - 20;
const inr = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dmy = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8)}-${MON[Number(iso.slice(5, 7)) - 1]}-${iso.slice(2, 4)}` : iso);
const GREY = '#44403c';

type Row = { sl?: string; desc: string; hsn?: string; qty?: string; rate?: string; per?: string; amount?: string; bold?: boolean; italicRight?: boolean };

/**
 * Tax invoice in the familiar Indian accounting-software layout: framed page, seller / consignee / buyer on the left,
 * invoice references on the right, item grid with tax lines, HSN summary, bank details, declaration and signature.
 * Every position is explicit so pdfkit never adds a page on its own. Long item lists continue on further pages.
 */
export function renderInvoicePage(doc: PDFKit.PDFDocument, d: InvoicePdfData, copyLabel: string, showNarration: boolean) {
  const bos = d.docType !== 'TAX_INVOICE';
  const txt = (s: string, x: number, y: number, o: { w?: number; size?: number; bold?: boolean; italic?: boolean; color?: string; align?: 'left' | 'right' | 'center' } = {}) => {
    doc.font(o.bold ? (o.italic ? 'Helvetica-BoldOblique' : 'Helvetica-Bold') : o.italic ? 'Helvetica-Oblique' : 'Helvetica').fontSize(o.size ?? 8.5).fillColor(o.color ?? '#000').text(s, x, y, { width: o.w ?? W, align: o.align ?? 'left', lineBreak: false, ellipsis: true });
  };
  const wrap = (s: string, x: number, y: number, w: number, size = 8.5, maxLines = 4) => {
    doc.font('Helvetica').fontSize(size).fillColor('#000'); const lh = doc.currentLineHeight(); const h = Math.min(doc.heightOfString(s, { width: w }), lh * maxLines);
    doc.text(s, x, y, { width: w, height: h, ellipsis: true }); return h;
  };
  const line = (x1: number, y1: number, x2: number, y2: number, w = 0.6) => { doc.save().lineWidth(w).strokeColor('#000').moveTo(x1, y1).lineTo(x2, y2).stroke().restore(); };
  const rect = (x: number, y: number, w: number, h: number) => { doc.save().lineWidth(0.8).strokeColor('#000').rect(x, y, w, h).stroke().restore(); };
  const stateLine = (code: string) => `State Name : ${stateName(code) || '-'}, Code : ${code}`;

  const co = d.company; const ex = d.extra; const t = d.transport; const cu = d.customer;
  const copy = copyLabel.replace(/\s*\(.*\)/, '');
  txt(bos ? 'Bill of Supply' : 'Tax Invoice', L, 20, { w: W, size: 12, bold: true, align: 'center' });
  txt(copy, R - 200, 24, { w: 200, size: 7, color: GREY, align: 'right' });
  if (d.status === 'CANCELLED') txt('CANCELLED', L, 20, { w: 160, size: 12, bold: true, color: '#b91c1c' });

  // ── Header: left stack (seller, consignee, buyer) and right grid of references ──
  const LW = 262, gx = L + LW, gw = W - LW;
  const sellerH = 86, partyH = 92;
  const y1 = TOP, y2 = y1 + sellerH, y3 = y2 + partyH, y4 = y3 + partyH;
  rect(L, TOP, W, FRAME_END - TOP);
  line(L, y2, gx, y2); line(L, y3, gx, y3); line(L, y4, R, y4); line(gx, TOP, gx, y4);

  let hx = L + 6;
  if (co.logo) { try { doc.image(co.logo, L + 5, y1 + 6, { fit: [52, 52] }); hx = L + 64; } catch { hx = L + 6; } }
  txt(co.name, hx, y1 + 7, { w: LW - (hx - L) - 6, size: 9.5, bold: true });
  let cy = y1 + 20; cy += wrap(co.address, hx, cy, LW - (hx - L) - 6, 8.5, 3) + 1;
  txt(`GSTIN/UIN: ${co.gstin ?? 'Not registered'}`, hx, cy, { w: LW - (hx - L) - 6 }); cy += 11;
  txt(stateLine(co.stateCode), hx, cy, { w: LW - (hx - L) - 6 }); cy += 11;
  const contact = [co.phone && `Ph: ${co.phone}`, co.email].filter(Boolean).join('  ');
  if (contact && cy < y2 - 9) txt(contact, hx, cy, { w: LW - (hx - L) - 6, size: 7.5, color: GREY });

  const party = (label: string, top: number) => {
    txt(label, L + 6, top + 4, { w: LW - 12, size: 7.5 });
    txt(cu.name, L + 6, top + 14, { w: LW - 12, size: 9, bold: true });
    const h = wrap(cu.address, L + 6, top + 26, LW - 12, 8.5, 3);
    const gy = top + 28 + h;
    txt(`GSTIN/UIN    : ${cu.gstin ?? 'Unregistered'}`, L + 6, gy, { w: LW - 12 });
    txt(stateLine(d.placeOfSupply), L + 6, gy + 11, { w: LW - 12 });
  };
  party('Consignee (Ship to)', y2); party('Buyer (Bill to)', y3);

  // Right grid: 3 cells in the first row, 2 cells in the rest.
  const rowH = (y4 - TOP) / 8;
  const cell = (label: string, value: string, x: number, y: number, w: number, bold = true) => {
    txt(label, x + 4, y + 3, { w: w - 8, size: 7.5, color: GREY });
    if (value) txt(value, x + 4, y + 14, { w: w - 8, size: 8.5, bold });
  };
  const w3 = gw / 3, w2 = gw / 2;
  cell('Invoice No.', d.number, gx, TOP, w3); cell('e-Way Bill No.', t.eway ?? '', gx + w3, TOP, w3); cell('Dated', dmy(d.date), gx + 2 * w3, TOP, w3);
  line(gx, TOP + rowH, R, TOP + rowH); line(gx + w3, TOP, gx + w3, TOP + rowH); line(gx + 2 * w3, TOP, gx + 2 * w3, TOP + rowH);
  const pairs: [string, string, string, string][] = [
    ['Delivery Note', ex?.dispatchNo ?? '', 'Mode/Terms of Payment', ex?.creditDays ? `${ex.creditDays} days (due ${dmy(d.dueDate)})` : 'Immediate'],
    ['Reference No. & Date.', `${d.order}  ${dmy(d.date)}`, 'Other References', ''],
    ["Buyer's Order No.", ex?.buyerOrderNo ?? '', 'Dated', ''],
    ['Dispatch Doc No.', ex?.dispatchNo ?? '', 'Delivery Note Date', ex?.dispatchDate ? dmy(ex.dispatchDate) : ''],
    ['Dispatched through', t.transporter ?? '', 'Destination', ex?.destination ?? ''],
    ['Bill of Lading/LR-RR No.', ex?.lrNo ?? '', 'Motor Vehicle No.', t.vehicle],
  ];
  pairs.forEach(([a, av, b, bv], n) => { const yy = TOP + rowH * (n + 1); cell(a, av, gx, yy, w2); cell(b, bv, gx + w2, yy, w2); line(gx, yy + rowH, R, yy + rowH); line(gx + w2, yy, gx + w2, yy + rowH); });
  const tdy = TOP + rowH * 7;
  txt('Terms of Delivery', gx + 4, tdy + 3, { w: gw - 8, size: 7.5, color: GREY });
  const tod = [t.driver && t.driver !== '-' ? `Driver: ${t.driver}${t.driverMobile ? ` (${t.driverMobile})` : ''}` : '', t.transporterGstin ? `Transporter GSTIN: ${t.transporterGstin}` : ''].filter(Boolean).join('   ');
  if (tod) txt(tod, gx + 4, tdy + 14, { w: gw - 8, size: 8 });

  // ── Item grid ──
  const colX = [L, L + 26, L + 232, L + 290, L + 352, L + 412, L + 440, R];
  const heads = ['Sl No.', 'Description of Goods', 'HSN/SAC', 'Quantity', 'Rate', 'per', 'Amount'];
  const gridTop = y4;
  const headH = 22;
  const rows: Row[] = [];
  d.lines.forEach((l, n) => rows.push({ sl: String(n + 1), desc: l.description, hsn: l.hsn, qty: `${l.bags} BAG`, rate: inr(l.rate), per: 'BAG', amount: inr(l.taxable), bold: true }));
  const taxed = d.cgst + d.sgst + d.igst > 0;
  if (taxed) {
    const rates = [...new Set(d.lines.filter((l) => l.cgst + l.sgst + l.igst > 0).map((l) => l.gstRate))].sort((a, b) => a - b);
    for (const rt of rates) {
      const ls = d.lines.filter((l) => l.gstRate === rt);
      const sum = (k: 'cgst' | 'sgst' | 'igst') => ls.reduce((a, l) => a + l[k], 0);
      if (d.intraState) { rows.push({ desc: 'CGST', rate: String(rt / 2), per: '%', amount: inr(sum('cgst')), italicRight: true }, { desc: 'SGST', rate: String(rt / 2), per: '%', amount: inr(sum('sgst')), italicRight: true }); }
      else rows.push({ desc: 'IGST', rate: String(rt), per: '%', amount: inr(sum('igst')), italicRight: true });
    }
  }
  if (d.roundOff) rows.push({ desc: 'Less :  ROUND OFF', amount: d.roundOff < 0 ? `(-)${inr(Math.abs(d.roundOff))}` : inr(d.roundOff), italicRight: true });

  const RH = 15, SECTION_TOP = 548; // totals and summaries start here on the last page
  const cap = (bottomY: number, top: number) => Math.floor((bottomY - top - headH - 20) / RH);
  const drawGrid = (top: number, bottomY: number, set: Row[], more: boolean) => {
    line(L, top, R, top); line(L, top + headH, R, top + headH);
    heads.forEach((h, k) => txt(h, colX[k]! + 3, top + (h === 'Sl No.' ? 3 : 7), { w: colX[k + 1]! - colX[k]! - 6, size: 8, align: k === 0 ? 'left' : k >= 3 && k !== 5 ? 'right' : 'center' }));
    for (let k = 1; k < colX.length - 1; k++) line(colX[k]!, top, colX[k]!, bottomY);
    let yy = top + headH + 6;
    for (const r of set) {
      const a = (k: number) => ({ x: colX[k]! + 3, w: colX[k + 1]! - colX[k]! - 6 });
      if (r.sl) txt(r.sl, a(0).x, yy, { w: a(0).w, size: 8.5 });
      if (r.italicRight) txt(r.desc, a(1).x, yy, { w: a(1).w, size: 8.5, bold: true, italic: true, align: 'right' }); else txt(r.desc, a(1).x, yy, { w: a(1).w, size: 8.5, bold: r.bold });
      if (r.hsn) txt(r.hsn, a(2).x, yy, { w: a(2).w, size: 8.5 });
      if (r.qty) txt(r.qty, a(3).x, yy, { w: a(3).w, size: 8.5, bold: true, align: 'right' });
      if (r.rate) txt(r.rate, a(4).x, yy, { w: a(4).w, size: 8.5, italic: r.italicRight, align: 'right' });
      if (r.per) txt(r.per, a(5).x, yy, { w: a(5).w, size: 8.5, italic: r.italicRight, align: 'center' });
      if (r.amount) txt(r.amount, a(6).x, yy, { w: a(6).w, size: 8.5, bold: !r.italicRight, align: 'right' });
      yy += RH + (r.italicRight ? 4 : 6);
    }
    if (more) txt('continued ...', colX[5]! - 60, bottomY - 22, { w: 120, size: 8.5, italic: true, align: 'right' });
  };

  let rest = rows; let top = gridTop; let page = 1;
  const lastCap = cap(SECTION_TOP, top);
  const weight = (r: Row) => (r.italicRight ? 19 : 21) / RH;
  const fits = (set: Row[], capacity: number) => set.reduce((a, r) => a + weight(r), 0) <= capacity;
  while (!fits(rest, lastCap)) {
    const fullCap = cap(FRAME_END, top); const take: Row[] = []; let used = 0;
    for (const r of rest) { if (used + weight(r) > fullCap) break; take.push(r); used += weight(r); }
    drawGrid(top, FRAME_END, take, true);
    txt('This is a Computer Generated Invoice', L, FRAME_END + 5, { w: W, size: 7.5, align: 'center' });
    rest = rest.slice(take.length); page++;
    doc.addPage(); txt(`${bos ? 'Bill of Supply' : 'Tax Invoice'} (Page ${page})`, L, 20, { w: W, size: 12, bold: true, align: 'center' }); rect(L, TOP, W, FRAME_END - TOP); top = TOP;
    if (!rest.length) break;
  }
  drawGrid(top, SECTION_TOP, rest, false);

  // ── Total row ──
  let y = SECTION_TOP;
  line(L, y, R, y);
  const totalBags = d.lines.reduce((a, l) => a + l.bags, 0);
  txt('Total', colX[1]! + 3, y + 6, { w: 100, size: 9, bold: true, align: 'right' });
  txt(`${totalBags} BAG`, colX[3]! + 3, y + 6, { w: colX[4]! - colX[3]! - 6, size: 8.5, bold: true, align: 'right' });
  txt(`Rs. ${inr(d.total)}`, colX[6]! - 40, y + 5, { w: R - colX[6]! + 37, size: 10.5, bold: true, align: 'right' });
  y += 22; line(L, y, R, y);
  txt('Amount Chargeable (in words)', L + 4, y + 3, { w: 300, size: 7.5, color: GREY }); txt('E. & O.E', R - 70, y + 3, { w: 66, size: 7.5, align: 'right' });
  y += 13; y += wrap(`INR ${d.amountInWords}`, L + 4, y, W - 12, 9, 2) + 6;
  if (d.narration && showNarration) y += wrap(`Narration: ${d.narration}`, L + 4, y, W - 12, 8, 2) + 4;

  // ── HSN summary ──
  if (taxed) {
    const groups = new Map<string, { taxable: number; cgst: number; sgst: number; igst: number; rate: number }>();
    for (const l of d.lines) { const k = `${l.hsn}|${l.gstRate}`; const g = groups.get(k) ?? { taxable: 0, cgst: 0, sgst: 0, igst: 0, rate: l.gstRate }; g.taxable += l.taxable; g.cgst += l.cgst; g.sgst += l.sgst; g.igst += l.igst; groups.set(k, g); }
    const hx0 = [L, L + 150, L + 250, L + 300, L + 385, L + 435, R];
    const cols = d.intraState ? [L, L + 130, L + 215, L + 260, L + 320, L + 365, L + 425, R] : hx0;
    const hd = d.intraState ? ['HSN/SAC', 'Taxable Value', 'CGST Rate', 'CGST Amt', 'SGST Rate', 'SGST Amt', 'Total Tax Amount'] : ['HSN/SAC', 'Taxable Value', 'IGST Rate', 'IGST Amount', '', 'Total Tax Amount'];
    const heads2 = d.intraState ? hd : ['HSN/SAC', 'Taxable Value', 'IGST Rate', 'IGST Amount', 'Total Tax Amount'];
    const cx = d.intraState ? cols : [L, L + 170, L + 270, L + 340, L + 430, R];
    line(L, y, R, y); const hy = y; line(L, y + 18, R, y + 18);
    heads2.forEach((h, k) => txt(h, cx[k]! + 3, hy + 5, { w: cx[k + 1]! - cx[k]! - 6, size: 7.5, align: k === 0 ? 'left' : 'right' }));
    y += 18; let sT = 0, sTax = 0;
    for (const [k, g] of groups) {
      const tax = g.cgst + g.sgst + g.igst; sT += g.taxable; sTax += tax;
      const vals = d.intraState ? [k.split('|')[0]!, inr(g.taxable), `${g.rate / 2}%`, inr(g.cgst), `${g.rate / 2}%`, inr(g.sgst), inr(tax)] : [k.split('|')[0]!, inr(g.taxable), `${g.rate}%`, inr(g.igst), inr(tax)];
      vals.forEach((v, n) => txt(v, cx[n]! + 3, y + 4, { w: cx[n + 1]! - cx[n]! - 6, size: 8, align: n === 0 ? 'left' : 'right' })); y += 15;
    }
    line(L, y, R, y);
    txt('Total', cx[0]! + 3, y + 4, { w: 140, size: 8, bold: true, align: 'right' }); txt(inr(sT), cx[1]! + 3, y + 4, { w: cx[2]! - cx[1]! - 6, size: 8, bold: true, align: 'right' });
    const lastI = cx.length - 2; txt(inr(sTax), cx[lastI]! + 3, y + 4, { w: cx[lastI + 1]! - cx[lastI]! - 6, size: 8, bold: true, align: 'right' });
    if (d.intraState) { txt(inr(d.cgst), cx[3]! + 3, y + 4, { w: cx[4]! - cx[3]! - 6, size: 8, bold: true, align: 'right' }); txt(inr(d.sgst), cx[5]! + 3, y + 4, { w: cx[6]! - cx[5]! - 6, size: 8, bold: true, align: 'right' }); }
    else txt(inr(d.igst), cx[3]! + 3, y + 4, { w: cx[4]! - cx[3]! - 6, size: 8, bold: true, align: 'right' });
    y += 16; line(L, y, R, y);
    txt('Tax Amount (in words) :', L + 4, y + 5, { w: 110, size: 8 }); y += wrap(`INR ${amountInWords(Math.round(sTax * 100))}`, L + 112, y + 5, W - 120, 8.5, 2) + 8;
  }

  // ── Bank, declaration, signature ──
  const by = Math.max(y + 4, 664);
  line(L, by - 2, R, by - 2);
  if (co.bankName || co.bankAccount) {
    const bx = L + 268;
    txt("Company's Bank Details", bx, by + 2, { w: 250, size: 8, bold: true });
    txt('Bank Name', bx, by + 14, { w: 60, size: 8 }); txt(`: ${co.bankName ?? ''}`, bx + 70, by + 14, { w: 190, size: 8, bold: true });
    txt('A/c No.', bx, by + 25, { w: 60, size: 8 }); txt(`: ${co.bankAccount ?? ''}`, bx + 70, by + 25, { w: 190, size: 8, bold: true });
    txt('Branch & IFS Code', bx, by + 36, { w: 70, size: 8 }); txt(`: ${[co.bankBranch, co.bankIfsc].filter(Boolean).join(' & ')}`, bx + 70, by + 36, { w: 190, size: 8, bold: true });
  }
  txt('Declaration', L + 4, by + 2, { w: 200, size: 8, bold: true, });
  wrap(co.terms?.trim() ? co.terms : 'We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.', L + 4, by + 13, 245, 7.5, 5);
  const sy = by + 44; line(L + 262, sy, R, sy); line(L + 262, by - 2, L + 262, FRAME_END);
  txt(`for ${co.name}`, L + 266, sy + 5, { w: LW - 8, size: 8.5, bold: true, align: 'right' });
  txt('Authorised Signatory', L + 266, sy + 22, { w: LW - 8, size: 8, align: 'right' });
  if (copy.includes('TRANSPORTER')) txt('Goods received in good condition. Driver sign: ________________', L + 4, sy + 14, { w: 255, size: 7.5 });
  if (copy.includes('RECIPIENT')) txt('Received in good condition. Sign and stamp: ________________', L + 4, sy + 14, { w: 255, size: 7.5 });
  let ny = by + 54;
  if (d.status === 'CANCELLED' && ny < FRAME_END - 14) { txt(`Cancelled: ${d.cancelReason ?? ''}`, L + 4, ny, { w: W - 8, size: 8, color: '#b91c1c' }); ny += 11; }
  if (d.irn && ny < FRAME_END - 12) { txt(`IRN: ${d.irn.irn}   Ack no: ${d.irn.ackNo ?? ''}   Ack date: ${d.irn.ackDate}`, L + 4, ny, { w: W - 8, size: 7 }); }
  txt('This is a Computer Generated Invoice', L, FRAME_END + 5, { w: W, size: 7.5, align: 'center' });
}
