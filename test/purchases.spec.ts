import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { hashPassword } from '../src/auth/password';
import { setOff } from '../src/invoices/gst';
import { PrismaService } from '../src/prisma/prisma.service';
import { StockService } from '../src/stock/stock.service';
import { resetRoles } from './reset-roles';
import { truncate } from './db-helpers';

describe('GST set-off', () => {
  it('uses IGST credit first, then CGST and SGST credit against their own head and then IGST', () => {
    const r = setOff({ cgst: 1000, sgst: 1000, igst: 500 }, { cgst: 200, sgst: 5000, igst: 1800 });
    // IGST credit 1800: 500 vs IGST, then 1000 vs CGST, then 300 vs SGST. CGST credit 200 -> CGST (already 0) then IGST (0).
    expect(r.payInCash).toEqual({ cgst: 0, sgst: 0, igst: 0 });
    expect(r.creditLeft).toEqual({ cgst: 200, sgst: 4300, igst: 0 });
  });
  it('never makes a head negative', () => {
    const r = setOff({ cgst: 100, sgst: 100, igst: 0 }, { cgst: 0, sgst: 0, igst: 0 });
    expect(r.payInCash).toEqual({ cgst: 100, sgst: 100, igst: 0 });
  });
});

describe('purchases', () => {
  let app: INestApplication; let prisma: PrismaService; let orgId: string;
  let cw: string, pA: string, sInt: string, sInter: string, sUnreg: string, transport: string, bank: string, cash: string;
  const cookies: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const get = (url: string, who: string) => http().get(`/api/v1${url}`).set('Cookie', cookies[who]);
  const post = (url: string, who: string) => http().post(`/api/v1${url}`).set('X-Requested-With', 'akela').set('Cookie', cookies[who]);
  const D = (offset = 0) => new Date(Date.now() + 5.5 * 3600_000 - offset * 86400000).toISOString().slice(0, 10);
  const person = async (key: string, roleName: string, mobile: string) => {
    const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
    await prisma.employee.create({ data: { organizationId: orgId, code: key, name: key, mobile, user: { create: { roleId: role.id, passwordHash: await hashPassword('password-for-tests'), mustChangePassword: false } } } });
    const res = await http().post('/api/v1/auth/login').set('X-Requested-With', 'akela').send({ identifier: mobile, password: 'password-for-tests' }).expect(204);
    cookies[key] = String(res.headers['set-cookie'][0]).split(';')[0];
  };
  const bal = async (key: string) => { const a = await prisma.account.findUniqueOrThrow({ where: { systemKey: key } }); const r = await prisma.journalLine.aggregate({ where: { accountId: a.id }, _sum: { debit: true, credit: true } }); return Math.round((Number(r._sum.debit ?? 0) - Number(r._sum.credit ?? 0)) * 100) / 100; };
  const bags = async () => (await prisma.stockBalance.findUnique({ where: { locationId_productId: { locationId: cw, productId: pA } } }))?.bags ?? 0;
  const bill = (supplierId: string, no: string, lines: object[], extra: Record<string, unknown> = {}) => ({ supplierId, supplierInvoiceNo: no, supplierInvoiceDate: D(5), billDate: D(4), locationId: cw, lines, ...extra });
  const goods = (qty: number, rate: number, gstRate = 5, extra: Record<string, unknown> = {}) => ({ kind: 'PRODUCT', productId: pA, qty, rate, gstRate, ...extra });
  const freight = (rate: number, gstRate = 18, extra: Record<string, unknown> = {}) => ({ kind: 'ACCOUNT', accountId: transport, description: 'Freight inward', hsnCode: '9965', qty: 1, rate, gstRate, ...extra });

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication(); configureApp(app); await app.init();
    prisma = app.get(PrismaService); await resetRoles(prisma);
    await truncate(prisma, 'journal_lines, journal_entries, number_series, financial_years, invoices, invoice_lines, credit_notes, credit_note_lines, price_rules');
    orgId = (await prisma.organization.create({ data: { code: 'PUR', name: 'Pur Co', stateCode: '09', gstin: '09AAAAA0000A1Z5', address: 'x' } })).id;
    cw = (await prisma.location.create({ data: { organizationId: orgId, code: 'PCW', name: 'PCW', type: 'CENTRAL_WAREHOUSE', stateCode: '09', address: 'x' } })).id;
    await prisma.financialYear.create({ data: { organizationId: orgId, label: '2026-27', startDate: new Date('2026-04-01'), endDate: new Date('2027-03-31') } });
    const grade = await prisma.grade.findFirstOrThrow(); const type = await prisma.feedType.findFirstOrThrow();
    pA = (await prisma.product.create({ data: { sku: 'PUR-A', name: 'PUR-A', gradeId: grade.id, feedTypeId: type.id, weightPerBagG: 50000, hsnCode: '2309', gstRate: 5 } })).id;
    transport = (await prisma.account.findUniqueOrThrow({ where: { code: '6300' } })).id;
    bank = (await prisma.account.findUniqueOrThrow({ where: { systemKey: 'BANK' } })).id; cash = (await prisma.account.findUniqueOrThrow({ where: { systemKey: 'CASH' } })).id;
    await person('owner', 'Owner', '9830000001'); await person('pm', 'Purchase Manager', '9830000002'); await person('acc', 'Accounts Manager', '9830000003');
    await person('accountant', 'Accountant', '9830000004'); await person('se', 'Sales Executive', '9830000005');
  });
  afterAll(async () => { await app.close(); }, 30000);

  it('lets the purchase manager add suppliers and validates GSTIN, PAN and state', async () => {
    const s = (name: string, extra: Record<string, unknown>) => ({ name, address: 'Mandi road', stateCode: '09', ...extra });
    sInt = (await post('/suppliers', 'pm').send(s('Maize Traders', { gstin: '09BBBBB1111B1Z5', paymentDays: 15 })).expect(201)).body.id;
    sInter = (await post('/suppliers', 'pm').send(s('Soya Mills Maharashtra', { stateCode: '27', gstin: '27CCCCC2222C1Z5' })).expect(201)).body.id;
    sUnreg = (await post('/suppliers', 'pm').send(s('Village Farmer', {})).expect(201)).body.id;
    await post('/suppliers', 'pm').send(s('Wrong State', { gstin: '27DDDDD3333D1Z5' })).expect(400);
    await post('/suppliers', 'pm').send(s('Wrong PAN', { gstin: '09EEEEE4444E1Z5', pan: 'ZZZZZ9999Z' })).expect(400);
    await post('/suppliers', 'pm').send(s('Dup', { gstin: '09BBBBB1111B1Z5' })).expect(409);
    await post('/suppliers', 'se').send(s('Nope', {})).expect(403);
    expect((await get('/suppliers', 'pm').expect(200)).body).toHaveLength(3);
  });

  it('books an intra-state bill: stock in, input CGST and SGST, payable, balanced ledger', async () => {
    const r = await post('/purchases/bills', 'pm').send(bill(sInt, 'MT/001', [goods(100, 1500), freight(1000)])).expect(201);
    expect(r.body.total).toBe(158680); // 150000 + 1000 taxable, 7500 + 180 tax
    const b = (await get(`/purchases/bills/${r.body.id}`, 'pm').expect(200)).body;
    expect(b).toMatchObject({ taxable: 151000, cgst: 3840, sgst: 3840, igst: 0, intraState: true, status: 'POSTED' });
    expect(b.dueDate).toBe(new Date(new Date(D(4)).getTime() + 15 * 86400000).toISOString().slice(0, 10)); // bill date + 15 days
    expect(await bags()).toBe(100);
    expect(await bal('INVENTORY')).toBe(150000); expect(await bal('CGST_IN')).toBe(3840); expect(await bal('SGST_IN')).toBe(3840); expect(await bal('PAYABLE')).toBe(-158680);
    const movement = await prisma.stockMovement.findFirstOrThrow({ where: { refType: 'PURCHASE_BILL', refId: r.body.id } });
    expect(Number(movement.unitCost)).toBe(1500); expect(movement.type).toBe('PURCHASE');
    const list = (await get('/suppliers', 'pm')).body.find((x: { id: string }) => x.id === sInt);
    expect(list.outstanding).toBe(158680);
  });

  it('charges IGST on inter-state bills and keeps tax we cannot claim in the cost', async () => {
    const r = await post('/purchases/bills', 'pm').send(bill(sInter, 'SM/77', [goods(10, 1600, 5, { itcEligible: false }), freight(2000, 18)])).expect(201);
    const b = (await get(`/purchases/bills/${r.body.id}`, 'pm')).body;
    expect(b).toMatchObject({ cgst: 0, sgst: 0, igst: 800 + 360, intraState: false });
    expect(await bal('IGST_IN')).toBe(360); // only the freight tax is claimable
    expect(await bal('INVENTORY')).toBe(150000 + 16000 + 800); // blocked tax is part of stock cost
    const m = await prisma.stockMovement.findFirstOrThrow({ where: { refId: r.body.id } });
    expect(Number(m.unitCost)).toBe(1680);
  });

  it('refuses bad bills', async () => {
    await post('/purchases/bills', 'pm').send(bill(sInt, 'mt/001', [goods(1, 100)])).expect(409); // same invoice number, any case
    await post('/purchases/bills', 'pm').send(bill(sUnreg, 'F/1', [freight(500, 18)])).expect(400); // GST from an unregistered supplier
    await post('/purchases/bills', 'pm').send(bill(sInt, 'X/1', [goods(1.5, 100)])).expect(400); // part bags
    await post('/purchases/bills', 'pm').send(bill(sInt, 'X/2', [goods(1, 100)], { billDate: D(-3) })).expect(400); // future
    await post('/purchases/bills', 'pm').send(bill(sInt, 'X/3', [goods(1, 100)], { supplierInvoiceDate: D(0), billDate: D(2) })).expect(400);
    await post('/purchases/bills', 'pm').send(bill(sInt, 'X/4', [{ kind: 'ACCOUNT', accountId: bank, description: 'x', qty: 1, rate: 10, gstRate: 0 }])).expect(400); // bank is not an expense
    await post('/purchases/bills', 'se').send(bill(sInt, 'X/5', [goods(1, 100)])).expect(403);
  });

  it('books an unregistered supplier with no tax to the purchases account', async () => {
    const accounts = (await get('/purchases/lookups', 'pm').expect(200)).body.accounts as { id: string; isDefault: boolean }[];
    const def = accounts.find((a) => a.isDefault)!;
    await post('/purchases/bills', 'pm').send(bill(sUnreg, 'F/2', [{ kind: 'ACCOUNT', accountId: def.id, description: 'Maize 5 t', hsnCode: '1005', qty: 5000, unit: 'KG', rate: 22.5, gstRate: 0 }])).expect(201);
    expect(await bal('PURCHASES')).toBe(112500);
  });

  it('records supplier payments, settles oldest first, and the statement agrees with ageing', async () => {
    await post('/suppliers/payments', 'pm').send({ supplierId: sInt, date: D(1), amount: 1, mode: 'Cash', cashBankId: cash }).expect(403);
    await post('/suppliers/payments', 'accountant').send({ supplierId: sInt, date: D(1), amount: 58680, mode: 'Cash', cashBankId: bank }).expect(400); // cash mode needs the cash account
    await post('/suppliers/payments', 'accountant').send({ supplierId: sInt, date: D(1), amount: 58680, mode: 'Bank transfer', cashBankId: bank, reference: 'UTR1' }).expect(201);
    const ageing = (await get('/suppliers/ageing', 'acc').expect(200)).body.find((x: { id: string }) => x.id === sInt);
    expect(ageing.balance).toBe(100000);
    const st = (await get(`/suppliers/${sInt}/statement?from=${D(30)}&to=${D(0)}`, 'acc').expect(200)).body;
    expect(st.closing).toBe(100000); expect(st.rows).toHaveLength(2);
    const pays = (await get('/suppliers/payments', 'accountant').expect(200)).body;
    expect(pays[0]).toMatchObject({ supplier: 'Maize Traders', amount: 58680, mode: 'Bank transfer' });
  });

  it('returns goods with a debit note that reverses stock, tax and the payable in proportion', async () => {
    const b = (await get('/purchases/bills', 'pm')).body.find((x: { invoiceNo: string }) => x.invoiceNo === 'MT/001');
    const full = (await get(`/purchases/bills/${b.id}`, 'pm')).body;
    const line = full.lines.find((l: { kind: string }) => l.kind === 'PRODUCT');
    await post('/purchases/returns', 'pm').send({ billId: b.id, returnDate: D(2), reason: 'Damaged bags', lines: [{ billLineId: line.id, qty: 10 }] }).expect(403);
    const r = await post('/purchases/returns', 'acc').send({ billId: b.id, returnDate: D(2), reason: 'Damaged bags', lines: [{ billLineId: line.id, qty: 10 }] }).expect(201);
    expect(r.body.total).toBe(15750);
    expect(await bags()).toBe(100); // 100 + 10 bought, 10 returned
    expect(await bal('CGST_IN')).toBe(3840 - 375); expect(await bal('SGST_IN')).toBe(3840 - 375);
    expect(await bal('PAYABLE')).toBe(-(158680 + 19160 + 112500 - 58680 - 15750));
    await post('/purchases/returns', 'acc').send({ billId: b.id, returnDate: D(2), reason: 'Too many back', lines: [{ billLineId: line.id, qty: 91 }] }).expect(400);
    await post(`/purchases/bills/${b.id}/cancel`, 'acc').send({ reason: 'Entered by mistake' }).expect(400); // a debit note exists
    expect((await get(`/purchases/bills/${b.id}`, 'pm')).body.lines.find((l: { kind: string }) => l.kind === 'PRODUCT').returned).toBe(10);
    // returning the whole rest leaves exactly zero on the line, with no rounding drift
    await post('/purchases/returns', 'acc').send({ billId: b.id, returnDate: D(1), reason: 'Rest of the lot', lines: [{ billLineId: line.id, qty: 90 }] }).expect(201);
    const done = await prisma.purchaseReturnLine.aggregate({ where: { billLineId: line.id }, _sum: { taxable: true, cgst: true } });
    expect(Number(done._sum.taxable)).toBe(150000); expect(Number(done._sum.cgst)).toBe(3750);
  });

  it('cancels a bill with a reversing entry and takes the stock back out', async () => {
    const r = await post('/purchases/bills', 'pm').send(bill(sInt, 'MT/002', [goods(20, 1500)])).expect(201);
    const before = { bags: await bags(), payable: await bal('PAYABLE') };
    await post(`/purchases/bills/${r.body.id}/cancel`, 'pm').send({ reason: 'Entered twice' }).expect(403);
    await post(`/purchases/bills/${r.body.id}/cancel`, 'acc').send({ reason: 'no' }).expect(400);
    await post(`/purchases/bills/${r.body.id}/cancel`, 'acc').send({ reason: 'Entered twice' }).expect(201);
    await post(`/purchases/bills/${r.body.id}/cancel`, 'acc').send({ reason: 'Entered twice' }).expect(400);
    expect(await bags()).toBe(before.bags - 20);
    expect(await bal('PAYABLE')).toBe(before.payable + 31500);
    // the same supplier invoice number can be booked again after a cancellation
    await post('/purchases/bills', 'pm').send(bill(sInt, 'MT/002', [goods(20, 1500)])).expect(201);
  });

  it('will not cancel a purchase when the stock has already gone', async () => {
    const r = await post('/purchases/bills', 'pm').send(bill(sInt, 'MT/003', [goods(5, 1500)])).expect(201);
    const uid = (await prisma.user.findFirstOrThrow({ where: { employee: { code: 'owner', organizationId: orgId } } })).id;
    const now = await bags();
    // the goods are written off through the real stock service, so the ledger stays consistent
    await prisma.$transaction((tx) => app.get(StockService).post(tx, { locationId: cw, productId: pA, bags: -now, type: 'DAMAGE', postingDate: new Date(), refType: 'TEST', refId: 'x', userId: uid }));
    await post(`/purchases/bills/${r.body.id}/cancel`, 'acc').send({ reason: 'Wrong supplier' }).expect(409);
  });

  it('reports the purchase register and input credit, and they agree with the ledger', async () => {
    const q = `from=${D(10)}&to=${D(0)}`;
    const reg = (await get(`/purchases/reports/register?${q}`, 'pm').expect(200)).body;
    expect(reg.rows.some((x: { type: string; invoiceNo: string }) => x.type === 'Debit note' && x.invoiceNo === 'MT/001')).toBe(true);
    expect(reg.rows.some((x: { invoiceNo: string }) => x.invoiceNo === 'MT/003')).toBe(true);
    const itc = (await get(`/purchases/reports/itc?${q}`, 'pm').expect(200)).body;
    expect(itc.totals.igst).toBe(360); expect(itc.totals.blocked).toBe(800);
    const sum = (await get(`/purchases/reports/gst-summary?${q}`, 'acc').expect(200)).body;
    expect(sum.ledgerCheck.agrees).toBe(true);
    expect(sum.inputCredit.igst).toBe(360); expect(sum.payInCash).toEqual({ cgst: 0, sgst: 0, igst: 0 });
    expect(sum.creditCarriedForward.cgst).toBe(sum.inputCredit.cgst);
    await get(`/purchases/reports/gst-summary?${q}`, 'pm').expect(403); // needs accounts rights
  });

  it('keeps the books balanced and shows purchases in profit and loss', async () => {
    const bs = (await get(`/accounting/reports/balance-sheet?to=${D(0)}`, 'owner').expect(200)).body;
    expect(bs.difference).toBe(0);
    const pl = (await get(`/accounting/reports/profit-loss?from=${D(30)}&to=${D(0)}`, 'owner').expect(200)).body;
    const row = (code: string) => pl.expense.find((x: { code: string }) => x.code === code);
    expect(row('5100').amount).toBe(112500); // raw material bought from the unregistered supplier
    const tb = (await get(`/accounting/reports/trial-balance?to=${D(0)}`, 'owner').expect(200)).body;
    expect(tb.totalDebit).toBe(tb.totalCredit);
  });

  it('shows purchase people their own dashboard', async () => {
    const d = (await get('/dashboard', 'pm').expect(200)).body;
    expect(d.tiles.map((t: { label: string }) => t.label)).toContain('We owe suppliers');
    const owed = d.tiles.find((t: { label: string }) => t.label === 'We owe suppliers').value;
    expect(owed).toBeGreaterThan(0);
  });

  it('links goods received to the bill that covers them, and frees them when the bill is cancelled', async () => {
    const accounts = (await get('/purchases/lookups', 'pm').expect(200)).body.accounts as { id: string; isDefault: boolean }[];
    const def = accounts.find((a) => a.isDefault)!;
    const mid = (await post('/materials', 'pm').send({ code: 'SOYA', name: 'Soya' }).expect(201)).body.id;
    const grn = (n: number) => post('/goods-receipts', 'pm').send({ supplierId: sUnreg, locationId: cw, receiptDate: D(4), lines: [{ materialId: mid, receivedKg: n, ratePerKg: 40 }] }).expect(201);
    const g1 = (await grn(1000)).body.id; const g2 = (await grn(500)).body.id;
    const un = (await get(`/goods-receipts/unbilled?supplierId=${sUnreg}`, 'pm').expect(200)).body;
    expect(un.map((x: { id: string }) => x.id).sort()).toEqual([g1, g2].sort()); expect(un[0].value).toBeGreaterThan(0);
    const line = { kind: 'ACCOUNT', accountId: def.id, description: 'Soya', hsnCode: '1201', qty: 1500, unit: 'KG', rate: 40, gstRate: 0 };
    await post('/purchases/bills', 'pm').send(bill(sInt, 'G/0', [line], { goodsReceiptIds: [g1] })).expect(400); // other supplier's receipt
    const b = (await post('/purchases/bills', 'pm').send(bill(sUnreg, 'G/1', [line], { goodsReceiptIds: [g1, g2] })).expect(201)).body;
    expect((await get(`/goods-receipts/unbilled?supplierId=${sUnreg}`, 'pm').expect(200)).body).toHaveLength(0);
    expect((await get('/goods-receipts', 'pm').expect(200)).body.find((x: { id: string }) => x.id === g1).billed).toMatch(/^Bill \d+/);
    await post('/purchases/bills', 'pm').send(bill(sUnreg, 'G/2', [line], { goodsReceiptIds: [g1] })).expect(400); // already billed
    await post(`/purchases/bills/${b.id}/cancel`, 'acc').send({ reason: 'Entered twice by mistake' }).expect(201);
    expect((await get(`/goods-receipts/unbilled?supplierId=${sUnreg}`, 'pm').expect(200)).body).toHaveLength(2);
  });

  it('refuses to change or delete a posted bill in the database', async () => {
    const b = await prisma.purchaseBill.findFirstOrThrow({ where: { status: 'POSTED' } });
    await expect(prisma.$executeRaw`UPDATE purchase_bills SET total = 1 WHERE id = ${b.id}`).rejects.toThrow();
    await expect(prisma.$executeRaw`DELETE FROM purchase_bills WHERE id = ${b.id}`).rejects.toThrow();
    await expect(prisma.$executeRaw`DELETE FROM purchase_bill_lines WHERE bill_id = ${b.id}`).rejects.toThrow();
  });
});
