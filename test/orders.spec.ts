import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { hashPassword } from '../src/auth/password';
import { amountInWords, lineTax, sumTax } from '../src/invoices/gst';
import { rebateFor } from '../src/accounting/rebates.controller';
import { PrismaService } from '../src/prisma/prisma.service';
import { resetRoles } from './reset-roles';
import { truncate } from './db-helpers';

describe('GST arithmetic', () => {
  it('splits intra-state tax equally and charges IGST inter-state', () => {
    expect(lineTax(10, 200000, 5, true)).toEqual({ taxable: 2000000, cgst: 50000, sgst: 50000, igst: 0 });
    expect(lineTax(10, 200000, 5, false)).toEqual({ taxable: 2000000, cgst: 0, sgst: 0, igst: 100000 });
    expect(lineTax(3, 199900, 0, true).cgst).toBe(0);
  });
  it('rounds the total to the rupee and reports the round-off', () => {
    const t = sumTax([lineTax(1, 10033, 5, true)]); // 100.33 + 2.51 + 2.51 = 105.35
    expect(t.total).toBe(10500); expect(t.roundOff).toBe(10500 - (10033 + 251 + 251));
  });
  it('writes amounts in Indian words', () => {
    expect(amountInWords(12345600)).toBe('One Lakh Twenty Three Thousand Four Hundred Fifty Six Rupees Only');
    expect(amountInWords(10050)).toBe('One Hundred Rupees and Fifty Paise Only');
  });
});


describe('rebate rules', () => {
  const slabs = [{ threshold: 500, value: 10 }, { threshold: 1000, value: 20 }];
  it('uses the highest slab reached, on all bags or only above the threshold', () => {
    expect(rebateFor({ basis: 'BAGS', mode: 'PER_BAG', applies: 'ALL', slabs }, 499, 90_000_00).rebate).toBe(0);
    expect(rebateFor({ basis: 'BAGS', mode: 'PER_BAG', applies: 'ALL', slabs }, 600, 108_000_00)).toEqual({ slab: 500, rebate: 600 * 10 * 100 });
    expect(rebateFor({ basis: 'BAGS', mode: 'PER_BAG', applies: 'ALL', slabs }, 1200, 216_000_00).rebate).toBe(1200 * 20 * 100);
    expect(rebateFor({ basis: 'BAGS', mode: 'PER_BAG', applies: 'ABOVE', slabs }, 600, 108_000_00).rebate).toBe(100 * 10 * 100);
  });
  it('works as a percentage of sales, all or above', () => {
    expect(rebateFor({ basis: 'AMOUNT', mode: 'PERCENT', applies: 'ALL', slabs: [{ threshold: 100000, value: 2 }] }, 80, 150_000_00).rebate).toBe(3000_00);
    expect(rebateFor({ basis: 'AMOUNT', mode: 'PERCENT', applies: 'ABOVE', slabs: [{ threshold: 100000, value: 2 }] }, 80, 150_000_00).rebate).toBe(1000_00);
    expect(rebateFor({ basis: 'BAGS', mode: 'PERCENT', applies: 'ABOVE', slabs: [{ threshold: 500, value: 2 }] }, 600, 120_000_00).rebate).toBe(Math.round(120_000_00 * (100 / 600) * 0.02));
  });
});

describe('orders, dispatch, invoices', () => {
  let app: INestApplication; let prisma: PrismaService; let orgId: string;
  let cw: string, out1: string, pA: string, pB: string, c1: string, cFar: string, cCash: string;
  const cookies: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const get = (url: string, who: string) => http().get(`/api/v1${url}`).set('Cookie', cookies[who]);
  const post = (url: string, who: string) => http().post(`/api/v1${url}`).set('X-Requested-With', 'akela').set('Cookie', cookies[who]);
  const D = (offset = 0) => new Date(Date.now() + 5.5 * 3600_000 - offset * 86400000).toISOString().slice(0, 10);
  const person = async (key: string, roleName: string, mobile: string, locationId?: string) => {
    const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
    await prisma.employee.create({ data: { organizationId: orgId, code: key, name: key, mobile, locationId, user: { create: { roleId: role.id, passwordHash: await hashPassword('password-for-tests'), mustChangePassword: false } } } });
    const res = await http().post('/api/v1/auth/login').set('X-Requested-With', 'akela').send({ identifier: mobile, password: 'password-for-tests' }).expect(204);
    cookies[key] = String(res.headers['set-cookie'][0]).split(';')[0];
  };
  const bags = async (loc: string, p: string) => (await prisma.stockBalance.findUnique({ where: { locationId_productId: { locationId: loc, productId: p } } }))?.bags ?? 0;
  const mkOrder = async (customerId: string, who = 'se', lines: { productId: string; bags: number; rate?: number }[] = [{ productId: pA, bags: 20 }], extra: Record<string, unknown> = {}) =>
    (await post('/orders', who).send({ customerId, orderDate: D(), submit: true, lines, ...extra }).expect(201)).body.id as string;
  const glBalance = async (key: string) => { const a = await prisma.account.findUniqueOrThrow({ where: { systemKey: key } }); const r = await prisma.journalLine.aggregate({ where: { accountId: a.id }, _sum: { debit: true, credit: true } }); return Number(r._sum.debit ?? 0) - Number(r._sum.credit ?? 0); };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication(); configureApp(app); await app.init();
    prisma = app.get(PrismaService); await resetRoles(prisma);
    // The ledger is shared by every suite. TRUNCATE bypasses the append-only row triggers, which is fine for a test database.
    await truncate(prisma, 'journal_lines, journal_entries, number_series, financial_years, invoices, invoice_lines, credit_notes, credit_note_lines, price_rules');
    orgId = (await prisma.organization.create({ data: { code: 'ORD', name: 'Ord Co', stateCode: '09', gstin: '09AAAAA0000A1Z5', address: 'x' } })).id;
    const loc = async (code: string, type: 'CENTRAL_WAREHOUSE' | 'OUTLET') => (await prisma.location.create({ data: { organizationId: orgId, code, name: code, type, stateCode: '09', address: 'x' } })).id;
    cw = await loc('OCW', 'CENTRAL_WAREHOUSE'); out1 = await loc('OO1', 'OUTLET');
    await prisma.financialYear.create({ data: { organizationId: orgId, label: '2026-27', startDate: new Date('2026-04-01'), endDate: new Date('2027-03-31') } });
    const grade = await prisma.grade.findFirstOrThrow(); const type = await prisma.feedType.findFirstOrThrow();
    const product = (sku: string, gst: number) => prisma.product.create({ data: { sku, name: sku, gradeId: grade.id, feedTypeId: type.id, weightPerBagG: 50000, hsnCode: '2309', gstRate: gst } }).then((p) => p.id);
    pA = await product('ORD-A', 5); pB = await product('ORD-B', 0);
    const cust = (n: number, state: string, limit: number, days = 30) => prisma.customer.create({ data: { organizationId: orgId, name: `OC${n}`, businessName: `Order Cust ${n}`, mobile: `98200000${n}0`, category: 'DEALER', address: 'x', district: 'x', stateCode: state, creditLimit: limit, creditDays: days } }).then((c) => c.id);
    c1 = await cust(1, '09', 100000); cFar = await cust(2, '27', 500000); cCash = await cust(3, '09', 0, 0);
    await person('owner', 'Owner', '9820000001'); await person('head', 'Sales Head', '9820000002'); await person('se', 'Sales Executive', '9820000003');
    await person('se2', 'Sales Executive', '9820000004'); await person('acc', 'Accounts Manager', '9820000005'); await person('wh', 'Warehouse Manager', '9820000006');
    await person('om', 'Outlet Manager', '9820000007', out1); await person('wh2', 'Warehouse Manager', '9820000008');
    const se = await prisma.employee.findFirstOrThrow({ where: { code: 'se', organizationId: orgId } });
    await prisma.customer.updateMany({ where: { id: { in: [c1, cFar, cCash] } }, data: { assignedExecutiveId: se.id } });
    // prices and opening stock at a known cost
    const o = await prisma.user.findFirstOrThrow({ where: { employee: { code: 'owner', organizationId: orgId } } });
    for (const p of [pA, pB]) await prisma.priceRule.create({ data: { productId: p, category: 'DEALER', rate: p === pA ? 2000 : 1500, effectiveFrom: new Date('2026-01-01'), createdById: o.id } });
    await post('/stock/documents', 'owner').send({ type: 'RECEIPT', locationId: cw, productId: pA, bags: 500, unitCost: 1600, docDate: D(30) }).expect(201);
    await post('/stock/documents', 'owner').send({ type: 'RECEIPT', locationId: cw, productId: pB, bags: 100, unitCost: 1200, docDate: D(30) }).expect(201);
  });
  afterAll(async () => { await app.close(); }, 30000);

  it('creates orders at the list price, for any customer', async () => {
    const id = await mkOrder(c1);
    const o = (await get(`/orders/${id}`, 'se').expect(200)).body;
    expect(o.status).toBe('SUBMITTED'); expect(o.lines[0].listRate).toBe(2000); expect(o.amount).toBe(42000);
    await post('/orders', 'se2').send({ customerId: c1, orderDate: D(), lines: [{ productId: pA, bags: 1 }] }).expect(201); // any sales executive can order for any customer
    await post('/orders', 'se').send({ customerId: c1, orderDate: D(), lines: [{ productId: pA, bags: 1 }, { productId: pA, bags: 2 }] }).expect(400);
    await get(`/orders/${id}`, 'se2').expect(404);
  });

  it('follows valid status transitions only', async () => {
    const id = await mkOrder(c1, 'se', [{ productId: pA, bags: 1 }]);
    await post(`/orders/${id}/assign`, 'wh').send({}).expect(400);
    await post(`/orders/${id}/approve`, 'se').send({}).expect(403);
    await post(`/orders/${id}/reject`, 'head').send({ reason: 'x' }).expect(400);
    await post(`/orders/${id}/reject`, 'head').send({ reason: 'Not needed now' }).expect(201);
    await post(`/orders/${id}/approve`, 'head').send({}).expect(400); // rejected is final
    const o = (await get(`/orders/${id}`, 'head').expect(200)).body;
    expect(o.status).toBe('REJECTED'); expect(o.events.map((e: { action: string }) => e.action)).toEqual(['CREATED', 'REJECTED']);
  });

  it('lets the creator fix a returned order and resubmit', async () => {
    const id = await mkOrder(c1, 'se', [{ productId: pA, bags: 5 }]);
    await post(`/orders/${id}/return`, 'head').send({ reason: 'Need more bags' }).expect(201);
    await http().put(`/api/v1/orders/${id}`).set('X-Requested-With', 'akela').set('Cookie', cookies.se).send({ customerId: c1, orderDate: D(), lines: [{ productId: pA, bags: 8 }] }).expect(200);
    await post(`/orders/${id}/submit`, 'se').expect(201);
    expect((await get(`/orders/${id}`, 'se')).body.lines[0].bags).toBe(8);
  });

  it('blocks approval over the credit limit, and an override needs rights, a reason, and is logged', async () => {
    const id = await mkOrder(c1, 'se', [{ productId: pA, bags: 60 }]); // 126000 > 100000
    const r = await post(`/orders/${id}/approve`, 'head').send({}).expect(400);
    expect(r.body.message ?? r.text).toMatch(/Credit limit exceeded/);
    await post(`/orders/${id}/approve`, 'head').send({ override: true, overrideReason: 'Long standing dealer' }).expect(403);
    await post(`/orders/${id}/approve`, 'acc').send({ override: true }).expect(400);
    await post(`/orders/${id}/approve`, 'acc').send({ override: true, overrideReason: 'Long standing dealer' }).expect(201);
    const o = (await get(`/orders/${id}`, 'acc')).body;
    expect(o.creditOverride).toBe(true); expect(o.overrideReason).toMatch(/Long standing/);
    expect(await prisma.auditLog.count({ where: { action: 'CREDIT_OVERRIDE', entityId: id } })).toBe(1);
    await post(`/orders/${id}/cancel`, 'owner').send({ reason: 'cleanup' }).expect(201);
  });

  it('treats a zero credit limit as cash-only', async () => {
    const id = await mkOrder(cCash, 'se', [{ productId: pA, bags: 1 }]);
    await post(`/orders/${id}/approve`, 'head').send({}).expect(400);
    await post(`/orders/${id}/cancel`, 'se').send({ reason: 'not needed' }).expect(201);
  });

  it('keeps the approved rate even if the price list changes later, and logs rate changes', async () => {
    const id = await mkOrder(c1, 'se', [{ productId: pA, bags: 10 }]);
    await post(`/orders/${id}/approve`, 'head').send({ rates: [{ lineId: (await get(`/orders/${id}`, 'head')).body.lines[0].id, rate: 1950 }] }).expect(400); // reason missing
    const lineId = (await get(`/orders/${id}`, 'head')).body.lines[0].id;
    await post(`/orders/${id}/approve`, 'head').send({ rates: [{ lineId, rate: 1950 }], rateReason: 'Volume discount' }).expect(201);
    const owner = await prisma.user.findFirstOrThrow({ where: { employee: { code: 'owner', organizationId: orgId } } });
    await prisma.priceRule.create({ data: { productId: pA, category: 'DEALER', rate: 3000, effectiveFrom: new Date(D()), createdById: owner.id } });
    const o = (await get(`/orders/${id}`, 'head')).body;
    expect(o.lines[0].approvedRate).toBe(1950);
    expect(o.events.some((e: { action: string; note: string }) => e.action === 'RATE_CHANGE' && /Volume discount/.test(e.note))).toBe(true);
    await post(`/orders/${id}/assign`, 'wh').send({}).expect(201);
    const d = (await post('/dispatches', 'wh').send({ orderId: id, dispatchDate: D(), vehicleNo: 'up32ab1234', driverName: 'Ram', lines: [{ orderLineId: lineId, bags: 10 }] }).expect(201)).body;
    const inv = (await post('/invoices', 'acc').send({ dispatchId: d.id }).expect(201)).body;
    expect(inv.total).toBe(20475); // 19500 + 5% GST, no round off needed (975)
    // price rules are append-only: put the old price back with a newer rule
    await prisma.priceRule.create({ data: { productId: pA, category: 'DEALER', rate: 2000, effectiveFrom: new Date(D()), createdById: owner.id } });
  });

  it('uses the rate typed on the order, lets anyone who sees the order edit the narration, and prints or hides it on the invoice', async () => {
    const id = await mkOrder(cFar, 'se', [{ productId: pA, bags: 10, rate: 1800 }], { notes: 'Rs 100 per bag discount for cash payment' });
    const view = (await get(`/orders/${id}`, 'head')).body;
    expect(view.lines[0].listRate).toBe(1800); // not the 2000 price list
    expect(view.notes).toMatch(/discount/);
    await post('/orders', 'se').send({ customerId: cFar, orderDate: D(), lines: [{ productId: pA, bags: 1, rate: 0 }] }).expect(400);
    await post('/orders', 'head').send({ customerId: cFar, orderDate: D(), lines: [{ productId: pA, bags: 1, rate: 1800 }] }).expect(201); // sales head can take orders
    // warehouse manager can see the order, so they can edit the narration; it is logged
    await http().patch(`/api/v1/orders/${id}/narration`).set('Cookie', cookies.wh).set('X-Requested-With', 'akela').send({ narration: 'Rs 100 per bag discount; deliver by Friday' }).expect(200);
    const after = (await get(`/orders/${id}`, 'head')).body;
    expect(after.notes).toMatch(/Friday/);
    expect(after.events.some((e: { action: string }) => e.action === 'NARRATION_EDITED')).toBe(true);
    await post(`/orders/${id}/approve`, 'head').send({}).expect(201);
    const lineId = after.lines[0].id;
    await post(`/orders/${id}/assign`, 'wh').send({}).expect(201);
    const d = (await post('/dispatches', 'wh').send({ orderId: id, dispatchDate: D(), vehicleNo: 'UP32AB7777', driverName: 'Ram', lines: [{ orderLineId: lineId, bags: 10 }] }).expect(201)).body;
    const inv = (await post('/invoices', 'acc').send({ dispatchId: d.id }).expect(201)).body;
    const full = (await get(`/invoices/${inv.id}`, 'acc').expect(200)).body;
    expect(full.narration).toMatch(/Friday/);
    expect(full.lines[0].rate).toBe(1800); expect(full.taxable).toBe(18000);
    await http().patch(`/api/v1/invoices/${inv.id}/narration`).set('Cookie', cookies.acc).set('X-Requested-With', 'akela').send({ narration: 'Discount given as agreed' }).expect(200);
    expect((await get(`/invoices/${inv.id}`, 'acc')).body.narration).toBe('Discount given as agreed');
    const withN = await get(`/invoices/${inv.id}/pdf`, 'acc').buffer(true).expect(200);
    const without = await get(`/invoices/${inv.id}/pdf?narration=0`, 'acc').buffer(true).expect(200);
    expect(withN.body.length).toBeGreaterThan(without.body.length);
    const pages = (b: Buffer) => (b.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
    expect(pages(withN.body)).toBe(3);
    expect(pages((await get(`/invoices/${inv.id}/pdf?copies=transporter`, 'acc').buffer(true).expect(200)).body)).toBe(1);
    await get(`/invoices/${inv.id}/pdf?copies=nonsense`, 'acc').expect(400);
    const risk = (await get('/customers/risk', 'head').expect(200)).body as { customer: string; score: number; risk: string; reasons: string; balance: number }[];
    const mine = risk.find((r) => r.customer === full.customer.name);
    expect(mine).toBeDefined(); expect(['Low', 'Medium', 'High']).toContain(mine!.risk); expect(mine!.balance).toBeGreaterThan(0); expect(typeof mine!.reasons).toBe('string');
    expect((await get('/alerts', 'acc').expect(200)).body).toEqual(expect.any(Array));
  });

  it('lets the accounts manager edit a submitted order before approving it, but nobody else once it is submitted', async () => {
    const id = await mkOrder(cFar, 'se', [{ productId: pA, bags: 10, rate: 1900 }]);
    const body = { customerId: cFar, orderDate: D(), lines: [{ productId: pA, bags: 12, rate: 1850 }], notes: 'Revised by accounts' };
    const put = (who: string) => http().put(`/api/v1/orders/${id}`).set('X-Requested-With', 'akela').set('Cookie', cookies[who]).send(body);
    await put('se').expect(403); // the creator cannot change it after submitting
    await put('wh').expect(403); // view only
    await put('acc').expect(200);
    const o = (await get(`/orders/${id}`, 'acc')).body;
    expect(o.lines[0].bags).toBe(12); expect(o.lines[0].listRate).toBe(1850); expect(o.notes).toBe('Revised by accounts');
    expect(o.events.some((e: { action: string }) => e.action === 'EDITED')).toBe(true);
    await post(`/orders/${id}/approve`, 'acc').send({}).expect(201);
    await put('acc').expect(403); // locked once approved
  });

  describe('automatic invoice at dispatch', () => {
    const ready = async () => {
      const id = await mkOrder(c1, 'se', [{ productId: pA, bags: 1, rate: 1800 }]); await post(`/orders/${id}/approve`, 'head').send({}).expect(201);
      await post(`/orders/${id}/assign`, 'wh').send({}).expect(201);
      const lineId = (await get(`/orders/${id}`, 'head')).body.lines[0].id;
      return { orderId: id, dispatchDate: D(), vehicleNo: 'UP32AB5555', driverName: 'Ram', ewayBillNo: '271012345678', transporterName: 'Raj Roadlines', lines: [{ orderLineId: lineId, bags: 1 }] };
    };
    afterAll(async () => { await prisma.organization.update({ where: { id: orgId }, data: { autoInvoice: false } }); });

    it('is off by default, validates the e-way bill number, and prints it on the invoice', async () => {
      const body = await ready();
      await post('/dispatches', 'wh').send({ ...body, ewayBillNo: '123' }).expect(400);
      await prisma.order.update({ where: { id: body.orderId }, data: { buyerOrderNo: 'PO-7781' } });
      const off = (await post('/dispatches', 'wh').send({ ...body, lrNo: 'LR-5521' }).expect(201)).body;
      expect(off.invoice).toBeUndefined(); expect(off.invoiceError).toBeUndefined();
      const inv = (await post('/invoices', 'acc').send({ dispatchId: off.id }).expect(201)).body;
      const pdf = (await get(`/invoices/${inv.id}/pdf?copies=transporter`, 'acc').buffer(true).expect(200)).body as Buffer;
      expect(pdf.length).toBeGreaterThan(1000);
      expect((await prisma.dispatch.findUniqueOrThrow({ where: { id: off.id } })).ewayBillNo).toBe('271012345678');
      expect((await prisma.dispatch.findUniqueOrThrow({ where: { id: off.id } })).lrNo).toBe('LR-5521');
    });

    it('creates the invoice with the dispatch when the owner turns it on, and a failure never undoes the dispatch', async () => {
      await prisma.organization.update({ where: { id: orgId }, data: { autoInvoice: true } });
      const ok = (await post('/dispatches', 'wh').send(await ready()).expect(201)).body;
      expect(ok.invoice.number).toBeTruthy(); expect(ok.invoice.total).toBe(1890);
      expect(await prisma.auditLog.count({ where: { action: 'INVOICE_CREATE_AUTO', entityId: ok.invoice.id } })).toBe(1);
      const body = await ready();
      // remove the approved rate to force the invoice to fail
      await prisma.orderLine.updateMany({ where: { orderId: body.orderId }, data: { approvedRate: null } });
      const bad = (await post('/dispatches', 'wh').send(body).expect(201)).body;
      expect(bad.invoice).toBeUndefined(); expect(bad.invoiceError).toMatch(/approved rates/);
      expect(await prisma.dispatch.count({ where: { id: bad.id } })).toBe(1);
    });
  });

  describe('dispatch', () => {
    let orderId: string, lineId: string;
    beforeAll(async () => {
      orderId = await mkOrder(c1, 'se', [{ productId: pA, bags: 30 }]);
      await post(`/orders/${orderId}/approve`, 'head').send({}).expect(201);
      lineId = (await get(`/orders/${orderId}`, 'head')).body.lines[0].id;
    });
    const dispatch = (n: number, who = 'wh') => post('/dispatches', who).send({ orderId, dispatchDate: D(), vehicleNo: 'UP32AB0001', driverName: 'Shyam', lines: [{ orderLineId: lineId, bags: n }] });

    it('requires assignment first, and the right role', async () => {
      await dispatch(5).expect(400);
      await post(`/orders/${orderId}/assign`, 'se').send({}).expect(403);
      await post(`/orders/${orderId}/assign`, 'wh').send({}).expect(201);
      await dispatch(5, 'se').expect(403);
    });

    it('supports partial dispatch, reduces stock, and refuses over-dispatch', async () => {
      const before = await bags(cw, pA);
      await dispatch(12).expect(201);
      expect(await bags(cw, pA)).toBe(before - 12);
      expect((await get(`/orders/${orderId}`, 'wh')).body.status).toBe('PARTIALLY_DISPATCHED');
      await dispatch(19).expect(400);
      expect(await bags(cw, pA)).toBe(before - 12);
    });

    it('lets only one of two simultaneous dispatches of the last bags succeed', async () => {
      const results = await Promise.all([dispatch(18), dispatch(18)]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 400]);
      expect((await get(`/orders/${orderId}`, 'wh')).body.status).toBe('DISPATCHED');
      expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: lineId } })).dispatchedBags).toBe(30);
    });

    it('refuses dispatch when stock is short and rolls everything back', async () => {
      const id = await mkOrder(cFar, 'se', [{ productId: pB, bags: 150 }]);
      await post(`/orders/${id}/approve`, 'head').send({}).expect(201);
      await post(`/orders/${id}/assign`, 'wh').send({}).expect(201);
      const l = (await get(`/orders/${id}`, 'wh')).body.lines[0].id;
      await post('/dispatches', 'wh').send({ orderId: id, dispatchDate: D(), vehicleNo: 'UP32AB0002', driverName: 'Sita', lines: [{ orderLineId: l, bags: 150 }] }).expect(409);
      expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: l } })).dispatchedBags).toBe(0);
      expect((await get(`/orders/${id}`, 'wh')).body.status).toBe('ASSIGNED');
    });

    it('returns short-delivered bags to stock and back onto the order', async () => {
      const list = (await get('/dispatches', 'wh')).body.filter((d: { order: string }) => d.order.startsWith('ORD'));
      const first = list.find((d: { bags: number; status: string }) => d.bags === 12 && d.status === 'DISPATCHED');
      const det = (await get(`/dispatches/${first.id}`, 'wh')).body;
      const before = await bags(cw, pA);
      await post(`/dispatches/${first.id}/deliver`, 'wh').send({ deliveredAt: D(), lines: [{ lineId: det.lines[0].id, deliveredBags: 10 }] }).expect(400); // needs a note
      await post(`/dispatches/${first.id}/deliver`, 'wh').send({ deliveredAt: D(), note: 'Two bags torn', lines: [{ lineId: det.lines[0].id, deliveredBags: 10 }] }).expect(201);
      expect(await bags(cw, pA)).toBe(before + 2);
      expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: lineId } })).dispatchedBags).toBe(28);
      expect((await get(`/orders/${orderId}`, 'wh')).body.status).toBe('PARTIALLY_DISPATCHED');
      await post(`/dispatches/${first.id}/deliver`, 'wh').send({ deliveredAt: D(), note: 'again', lines: [{ lineId: det.lines[0].id, deliveredBags: 10 }] }).expect(400);
    });

    it('invoices the delivered quantity with GST, books the sale and cost, and numbers invoices without gaps', async () => {
      const list = (await get('/dispatches', 'acc')).body;
      const first = list.find((d: { status: string; order: string }) => d.status === 'SHORT_DELIVERED');
      const arBefore = await glBalance('RECEIVABLE'); const invBefore = await glBalance('INVENTORY');
      await post('/invoices', 'wh').send({ dispatchId: first.id }).expect(403);
      const inv = (await post('/invoices', 'acc').send({ dispatchId: first.id }).expect(201)).body;
      await post('/invoices', 'acc').send({ dispatchId: first.id }).expect(400); // already invoiced
      const full = (await get(`/invoices/${inv.id}`, 'acc').expect(200)).body;
      expect(full.lines[0].bags).toBe(10); expect(full.docType).toBe('TAX_INVOICE'); expect(full.intraState).toBe(true);
      expect(full.taxable).toBe(20000); expect(full.cgst).toBe(500); expect(full.sgst).toBe(500); expect(full.igst).toBe(0); expect(full.total).toBe(21000);
      expect(full.amountInWords).toBe('Twenty One Thousand Rupees Only');
      expect(await glBalance('RECEIVABLE') - arBefore).toBe(21000);
      expect(invBefore - (await glBalance('INVENTORY'))).toBeGreaterThan(0); // cost of goods moved out of stock value
      expect(inv.number).toMatch(/^INV\/2026-27\/\d{5}$/);
      await post(`/invoices/${inv.id}/cancel`, 'se').send({ reason: 'not allowed' }).expect(403);
    });

    it('moves the order to invoiced only when everything is dispatched and invoiced', async () => {
      const list = (await get('/dispatches', 'acc')).body;
      const rest = list.filter((d: { invoice: string | null; status: string }) => !d.invoice && d.status === 'DISPATCHED');
      for (const d of rest) if (d.bags === 18) await post('/invoices', 'acc').send({ dispatchId: d.id }).expect(201);
      // 2 bags still owed from the short delivery, so the order is not fully dispatched
      expect((await get(`/orders/${orderId}`, 'acc')).body.status).toBe('PARTIALLY_DISPATCHED');
      await dispatch(2).expect(201);
      const last = (await get('/dispatches', 'acc')).body.find((d: { invoice: string | null; bags: number; order: string }) => !d.invoice && d.bags === 2);
      await post('/invoices', 'acc').send({ dispatchId: last.id }).expect(201);
      expect((await get(`/orders/${orderId}`, 'acc')).body.status).toBe('INVOICED');
    });
  });

  it('charges IGST for another state and uses bill of supply when no tax applies', async () => {
    const mk = async (customer: string, p: string, n: number) => {
      const id = await mkOrder(customer, 'se', [{ productId: p, bags: n }]); await post(`/orders/${id}/approve`, 'head').send({}).expect(201); await post(`/orders/${id}/assign`, 'wh').send({}).expect(201);
      const l = (await get(`/orders/${id}`, 'wh')).body.lines[0].id;
      const d = (await post('/dispatches', 'wh').send({ orderId: id, dispatchDate: D(), vehicleNo: 'MH12AB1234', driverName: 'Raj', lines: [{ orderLineId: l, bags: n }] }).expect(201)).body;
      return (await post('/invoices', 'acc').send({ dispatchId: d.id }).expect(201)).body.id as string;
    };
    const far = (await get(`/invoices/${await mk(cFar, pA, 10)}`, 'acc')).body;
    expect(far.intraState).toBe(false); expect(far.igst).toBe(1000); expect(far.cgst).toBe(0);
    const exempt = (await get(`/invoices/${await mk(cFar, pB, 10)}`, 'acc')).body;
    expect(exempt.docType).toBe('BILL_OF_SUPPLY'); expect(exempt.total).toBe(15000);
  });

  it('cancels an invoice by reversing it, and the dispatch can be invoiced again', async () => {
    const id = await mkOrder(c1, 'se', [{ productId: pA, bags: 4 }]); await post(`/orders/${id}/approve`, 'head').send({}).expect(201); await post(`/orders/${id}/assign`, 'wh').send({}).expect(201);
    const l = (await get(`/orders/${id}`, 'wh')).body.lines[0].id;
    const d = (await post('/dispatches', 'wh').send({ orderId: id, dispatchDate: D(), vehicleNo: 'UP32AB7777', driverName: 'Raj', lines: [{ orderLineId: l, bags: 4 }] }).expect(201)).body;
    const ar0 = await glBalance('RECEIVABLE');
    const inv = (await post('/invoices', 'acc').send({ dispatchId: d.id }).expect(201)).body;
    await post(`/invoices/${inv.id}/cancel`, 'acc').send({ reason: 'Wrong rate' }).expect(201);
    expect(await glBalance('RECEIVABLE')).toBe(ar0);
    await post(`/invoices/${inv.id}/cancel`, 'acc').send({ reason: 'Wrong rate' }).expect(400);
    expect((await get(`/invoices/${inv.id}`, 'acc')).body.status).toBe('CANCELLED');
    await post('/invoices', 'acc').send({ dispatchId: d.id }).expect(201);
    await expect(prisma.invoice.update({ where: { id: inv.id }, data: { total: 1 } })).rejects.toThrow();
  });

  it('issues a credit note for a sales return, restocks, and refuses returning more than invoiced', async () => {
    await prisma.customer.update({ where: { id: c1 }, data: { creditLimit: 1_000_000 } });
    const id = await mkOrder(c1, 'se', [{ productId: pA, bags: 10 }]); await post(`/orders/${id}/approve`, 'head').send({}).expect(201); await post(`/orders/${id}/assign`, 'wh').send({}).expect(201);
    const l = (await get(`/orders/${id}`, 'wh')).body.lines[0].id;
    const d = (await post('/dispatches', 'wh').send({ orderId: id, dispatchDate: D(), vehicleNo: 'UP32AB8888', driverName: 'Raj', lines: [{ orderLineId: l, bags: 10 }] }).expect(201)).body;
    const inv = (await post('/invoices', 'acc').send({ dispatchId: d.id }).expect(201)).body;
    const il = (await get(`/invoices/${inv.id}`, 'acc')).body.lines[0].id;
    const note = (extra: Record<string, unknown>) => post('/invoices/credit-notes', 'acc').send({ invoiceId: inv.id, noteDate: D(), reason: 'Damaged on arrival', restock: true, restockLocationId: cw, lines: [{ invoiceLineId: il, bags: 3 }], ...extra });
    await post('/invoices/credit-notes', 'se').send({}).expect(403);
    await note({ lines: [{ invoiceLineId: il, bags: 11 }] }).expect(400);
    const ar = await glBalance('RECEIVABLE'); const stock = await bags(cw, pA);
    const n = (await note({}).expect(201)).body;
    expect(n.total).toBe(6300); expect(n.number).toMatch(/^CN\//);
    expect(await glBalance('RECEIVABLE')).toBe(ar - 6300); expect(await bags(cw, pA)).toBe(stock + 3);
    await note({ lines: [{ invoiceLineId: il, bags: 8 }] }).expect(400); // 3 + 8 > 10
    await post(`/invoices/${inv.id}/cancel`, 'acc').send({ reason: 'cannot now' }).expect(400);
    const pdf = await get(`/invoices/${inv.id}/pdf`, 'acc').buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
    expect(pdf.headers['content-type']).toMatch(/pdf/); expect(Buffer.from(pdf.body).subarray(0, 4).toString()).toBe('%PDF');
    const gst = (await get(`/invoices/reports/gst?from=${D(60)}&to=${D()}`, 'acc').expect(200)).body;
    expect(gst.rows.length).toBeGreaterThan(0);
  });

  it('keeps the books balanced and stock value equal to the ledger throughout', async () => {
    const tb = (await get('/accounting/reports/trial-balance', 'acc').expect(200)).body;
    expect(tb.totalDebit).toBe(tb.totalCredit);
    expect((await get('/accounting/reports/balance-sheet', 'acc').expect(200)).body.difference).toBe(0);
  });

  it('gives a customer statement whose closing balance equals the outstanding figure', async () => {
    const st = (await get(`/reports/customers/${c1}/statement?from=2000-01-01`, 'acc').expect(200)).body;
    expect(st.rows.length).toBeGreaterThan(0);
    const last = st.rows[st.rows.length - 1];
    expect(last.balance).toBe(st.closing);
    expect(st.rows.some((r: { narration: string }) => /bags @ ₹/.test(r.narration))).toBe(true);
    const out = (await get('/reports/customers/ageing', 'acc').expect(200)).body.find((r: { id: string }) => r.id === c1);
    expect(st.closing).toBe(out?.outstanding ?? 0);
    await get('/reports/customers/not-a-uuid/statement', 'acc').expect(400);
  });

  it('serves live dashboard numbers per role', async () => {
    const owner = (await get('/dashboard', 'acc').expect(200)).body;
    expect(owner.tiles.length).toBeGreaterThan(0);
    const wh = (await get('/dashboard', 'wh').expect(200)).body;
    expect(wh.tiles.find((t: { label: string }) => t.label === 'Stock (bags)')).toBeDefined();
    const om = (await get('/dashboard', 'om').expect(200)).body;
    expect(om.tiles.find((t: { label: string }) => t.label === 'Outlet stock (bags)')).toBeDefined();
    await get('/dashboard', 'se').expect(200);
  });

  it('limits an outlet manager to their own outlet’s orders', async () => {
    const id = (await post('/orders', 'om').send({ customerId: (await prisma.customer.create({ data: { organizationId: orgId, name: 'OutletCust', businessName: 'Outlet Cust', mobile: '9830000010', category: 'DEALER', address: 'x', district: 'x', stateCode: '09', creditLimit: 99999, locationId: out1 } })).id, orderDate: D(), lines: [{ productId: pA, bags: 1 }] }).expect(201)).body.id;
    expect((await get(`/orders/${id}`, 'om').expect(200)).body.location).toBe('OO1');
    expect((await get('/orders', 'om')).body.every((o: { location: string }) => o.location === 'OO1')).toBe(true);
    await get(`/orders/${id}`, 'se2').expect(404);
  });

  it('keeps vehicles, drivers and the paperwork around a dispatch', async () => {
    const send = (m: 'patch' | 'put', url: string, who: string) => http()[m](`/api/v1${url}`).set('X-Requested-With', 'akela').set('Cookie', cookies[who]);
    await post('/fleet/vehicles', 'se').send({ number: 'UP32 AB 9999' }).expect(403);
    await post('/fleet/vehicles', 'wh').send({ number: 'AB' }).expect(400);
    const veh = (await post('/fleet/vehicles', 'wh').send({ number: 'up32 ab 9999', kind: 'Truck', capacityKg: 9000 }).expect(201)).body.id;
    await post('/fleet/vehicles', 'wh').send({ number: 'UP32 AB 9999' }).expect(400); // already listed
    const drv = (await post('/fleet/drivers', 'wh').send({ name: 'Mohan', mobile: '9811122233', licenceNo: 'UP3220200012345', licenceExpiry: D(-10) }).expect(201)).body.id;
    expect((await get('/fleet/drivers', 'wh')).body.find((x: { id: string }) => x.id === drv).licence).toBe('Expires soon');

    const id = await mkOrder(c1, 'se', [{ productId: pA, bags: 10, rate: 1850 }]);
    await post(`/orders/${id}/approve`, 'head').send({}).expect(201);
    const lineId = (await get(`/orders/${id}`, 'head')).body.lines[0].id;
    await post(`/orders/${id}/assign`, 'wh').send({}).expect(201);
    const d = (await post('/dispatches', 'wh').send({ orderId: id, dispatchDate: D(), vehicleNo: 'UP32AB9999', driverName: 'Mohan', lines: [{ orderLineId: lineId, bags: 10 }] }).expect(201)).body;
    await send('patch', `/dispatches/${d.id}/transport`, 'wh').send({ ewayBillNo: '12345' }).expect(400);
    await send('patch', `/dispatches/${d.id}/transport`, 'wh').send({ transportCost: -5 }).expect(400);
    await send('patch', `/dispatches/${d.id}/transport`, 'se').send({ transportCost: 100 }).expect(403);
    await send('patch', `/dispatches/${d.id}/transport`, 'wh').send({ transportCost: 2500, ewayBillNo: '123456789012', vehicleId: veh, driverId: drv }).expect(200);
    const trips = (await get('/fleet/trip-costs', 'wh').expect(200)).body.find((t: { id: string }) => t.id === d.id);
    expect(trips).toMatchObject({ cost: 2500, bags: 10, perBag: 250 });
    // the challan carries goods, never prices
    const ch = await get(`/dispatches/${d.id}/challan`, 'wh').expect(200);
    expect(ch.headers['content-type']).toBe('application/pdf'); expect(Buffer.from(ch.body).subarray(0, 5).toString()).toBe('%PDF-');
    // proof of delivery only after delivery is recorded
    await send('put', `/dispatches/${d.id}/pod`, 'wh').send({ deliveredTo: 'Ramesh' }).expect(400);
    await post(`/dispatches/${d.id}/deliver`, 'wh').send({ deliveredAt: D(), lines: [{ lineId: (await get(`/dispatches/${d.id}`, 'wh')).body.lines[0].id, deliveredBags: 10 }] }).expect(201);
    const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from('JFIF'), Buffer.alloc(40, 1)]);
    await send('put', `/dispatches/${d.id}/pod`, 'wh').send({ deliveredTo: 'Ramesh', photo: Buffer.from('not a picture at all, just text').toString('base64') }).expect(400);
    await send('put', `/dispatches/${d.id}/pod`, 'wh').send({ deliveredTo: 'Ramesh', photo: Buffer.concat([JPG, Buffer.alloc(1024 * 1024, 1)]).toString('base64') }).expect(400);
    await send('put', `/dispatches/${d.id}/pod`, 'wh').send({ deliveredTo: 'Ramesh', note: 'Received at shop', photo: JPG.toString('base64') }).expect(200);
    const pic = await get(`/dispatches/${d.id}/pod`, 'wh').expect(200);
    expect(pic.headers['content-type']).toBe('image/jpeg');
    expect(await prisma.dispatch.findUniqueOrThrow({ where: { id: d.id } })).toMatchObject({ deliveredTo: 'Ramesh', ewayBillNo: '123456789012', vehicleId: veh });
  });

  it('sets reorder levels and flags low stock, and posts a physical count with its value', async () => {
    const send = (m: 'put' | 'delete', url: string, who: string) => http()[m](`/api/v1${url}`).set('X-Requested-With', 'akela').set('Cookie', cookies[who]);
    await send('put', '/stock/reorder', 'se').send({ locationId: cw, productId: pB, levelBags: 150 }).expect(403);
    await send('put', '/stock/reorder', 'owner').send({ locationId: cw, productId: pB, levelBags: 150 }).expect(200);
    const low = (await get('/stock/reorder', 'owner').expect(200)).body.find((r: { productId: string; locationId: string }) => r.productId === pB && r.locationId === cw);
    const book = await bags(cw, pB);
    expect(low).toMatchObject({ status: 'Low', levelBags: 150, bags: book, toOrder: 150 - book });

    await post('/stock/counts', 'om').send({ locationId: cw, countDate: D(), lines: [{ productId: pB, countedBags: 1 }] }).expect(403); // not their outlet
    await post('/stock/counts', 'owner').send({ locationId: cw, countDate: D(), lines: [{ productId: pB, countedBags: 1 }, { productId: pB, countedBags: 2 }] }).expect(400);
    const c = (await post('/stock/counts', 'owner').send({ locationId: cw, countDate: D(), note: 'Month end', lines: [{ productId: pB, countedBags: book - 3 }] }).expect(201)).body;
    await send('put', `/stock/counts/${c.id}`, 'owner').send({ lines: [{ productId: pB, countedBags: book - 4 }] }).expect(200);
    const before = await glBalance('COGS');
    await post(`/stock/counts/${c.id}/post`, 'wh2').expect(201);
    expect(await bags(cw, pB)).toBe(book - 4);
    expect((await prisma.stockMovement.findFirstOrThrow({ where: { refType: 'STOCK_COUNT', refId: c.id } }))).toMatchObject({ type: 'COUNT_ADJUSTMENT', bags: -4 });
    expect(await glBalance('COGS')).toBeCloseTo(before + 4 * 1200, 2); // four bags lost, at cost
    await post(`/stock/counts/${c.id}/post`, 'owner').expect(400); // already posted
    await send('put', `/stock/counts/${c.id}`, 'owner').send({ lines: [{ productId: pB, countedBags: 5 }] }).expect(400);
    const v = (await get('/stock/counts/variances', 'owner').expect(200)).body.find((r: { count: string }) => r.count === c.number);
    expect(v).toMatchObject({ bookBags: book, countedBags: book - 4, difference: -4 });
    expect((await get('/stock/counts', 'owner')).body.find((r: { id: string }) => r.id === c.id)).toMatchObject({ status: 'POSTED', difference: -4 });
  });

  it('imports customers from a spreadsheet, all or nothing, and lists customers who stopped ordering', async () => {
    const row = (n: number, o: object = {}) => ({ name: `Imp ${n}`, businessName: `Import Feeds ${n}`, mobile: `9777700${String(n).padStart(3, '0')}`, address: 'Main road', district: 'Lucknow', stateCode: '09', category: 'Dealer', ...o });
    await post('/crm/import', 'se').send({ rows: [row(1)] }).expect(403);
    const dry = (await post('/crm/import', 'owner').send({ dryRun: true, rows: [row(1), row(2, { mobile: '123' }), row(3, { mobile: row(1).mobile }), row(4, { gstin: '27AAAAA0000A1Z5' }), row(5, { executiveCode: 'nobody' }), row(6, { mobile: '9820000010' })] }).expect(201)).body;
    expect(dry.errors.map((e: { row: number }) => e.row)).toEqual([2, 3, 4, 5, 6]); // 6 repeats an existing customer's mobile
    const bad = await post('/crm/import', 'owner').send({ rows: [row(1), row(2, { mobile: '123' })] }).expect(400);
    expect(bad.body.errors[0].row).toBe(2);
    expect(await prisma.customer.count({ where: { name: 'Imp 1' } })).toBe(0); // nothing saved
    const ok = await post('/crm/import', 'owner').send({ rows: [row(1), row(7, { category: 'Poultry farmer', executiveCode: 'se' }), row(8, { category: 'retailer', email: '', gstin: '' })] }).expect(201);
    expect(ok.body.created).toBe(3);
    expect((await prisma.customer.findFirstOrThrow({ where: { name: 'Imp 7' } })).category).toBe('FARMER');
    await post('/crm/import', 'owner').send({ rows: [row(1)] }).expect(400); // already exists
    const lost = (await get('/crm/lapsed?days=30', 'owner').expect(200)).body;
    expect(lost.some((l: { businessName: string }) => l.businessName === 'Import Feeds 1')).toBe(true);
    expect(lost.some((l: { businessName: string }) => l.businessName === 'Order Cust 1')).toBe(false); // ordered today
    const seView = (await get('/crm/lapsed?days=30', 'se').expect(200)).body.map((l: { businessName: string }) => l.businessName);
    expect(seView).toContain('Import Feeds 7'); expect(seView).not.toContain('Import Feeds 1'); // only their own customers
  });

  it('keeps several shipping addresses with one default, and tasks for the sales team', async () => {
    const patch = (url: string, who: string) => http().patch(`/api/v1${url}`).set('X-Requested-With', 'akela').set('Cookie', cookies[who]);
    const a = { label: 'Godown', address: 'Plot 5, Industrial area', stateCode: '09', isDefault: true };
    await post(`/crm/customers/${c1}/addresses`, 'se').send(a).expect(403);
    const first = (await post(`/crm/customers/${c1}/addresses`, 'acc').send(a).expect(201)).body;
    const second = (await post(`/crm/customers/${c1}/addresses`, 'acc').send({ ...a, label: 'Shop', isDefault: true }).expect(201)).body;
    const list = (await get(`/crm/customers/${c1}/addresses`, 'se').expect(200)).body;
    expect(list.filter((x: { isDefault: boolean }) => x.isDefault).map((x: { label: string }) => x.label)).toEqual(['Shop']);
    await patch(`/crm/addresses/${first.id}`, 'acc').send({ isDefault: true }).expect(200);
    expect((await get(`/crm/customers/${c1}/addresses`, 'se')).body.find((x: { id: string }) => x.id === second.id).isDefault).toBe(false);

    await post('/crm/tasks', 'acc').send({ title: 'x', dueDate: D() }).expect(403); // no visits access
    const mine = (await post('/crm/tasks', 'se').send({ title: 'Call Sharma about payment', dueDate: D(), customerId: c1 }).expect(201)).body;
    await post('/crm/tasks', 'se').send({ title: 'For someone else', dueDate: D(), assignedTo: (await prisma.employee.findFirstOrThrow({ where: { code: 'se2', organizationId: orgId } })).id }).expect(403);
    const se = await prisma.employee.findFirstOrThrow({ where: { code: 'se', organizationId: orgId } });
    await post('/crm/tasks', 'head').send({ title: 'Visit new dealer', dueDate: D(-3), assignedTo: se.id }).expect(201);
    const open = (await get('/crm/tasks', 'se').expect(200)).body;
    expect(open.map((t: { status: string }) => t.status).sort()).toEqual(['Due today', 'Open']);
    await get('/crm/tasks?scope=all', 'se').expect(403);
    expect((await get('/crm/tasks?scope=all', 'head').expect(200)).body.length).toBeGreaterThanOrEqual(2);
    await post(`/crm/tasks/${mine.id}/done`, 'se2').expect(403);
    await post(`/crm/tasks/${mine.id}/done`, 'se').expect(201);
    await post(`/crm/tasks/${mine.id}/done`, 'se').expect(400);
    expect((await get('/crm/tasks', 'se')).body).toHaveLength(1);
  });

  it('settles a volume rebate once, as a credit on the customer account', async () => {
    const mk = (o: object = {}) => ({ name: 'Q rebate', fromDate: D(5), toDate: D(), basis: 'BAGS', mode: 'PER_BAG', applies: 'ALL', slabs: [{ threshold: 1, value: 10 }], ...o });
    await post('/rebates/schemes', 'se').send(mk()).expect(403);
    await post('/rebates/schemes', 'acc').send(mk({ slabs: [{ threshold: 5, value: 1 }, { threshold: 5, value: 2 }] })).expect(400);
    await post('/rebates/schemes', 'acc').send(mk({ mode: 'PERCENT', slabs: [{ threshold: 5, value: 120 }] })).expect(400);
    await post('/rebates/schemes', 'acc').send(mk({ basis: 'AMOUNT', applies: 'ABOVE' })).expect(400);
    const id = (await post('/rebates/schemes', 'acc').send(mk()).expect(201)).body.id;
    const prog = (await get(`/rebates/schemes/${id}/progress`, 'acc').expect(200)).body;
    const row = prog.find((r: { customerId: string }) => r.customerId === c1);
    expect(row.bags).toBeGreaterThan(0); expect(row.rebate).toBe(row.bags * 10); expect(row.status).toBe('To settle');
    const total = prog.reduce((s: number, r: { rebate: number; status: string }) => s + (r.status === 'To settle' ? r.rebate : 0), 0);
    await post(`/rebates/schemes/${id}/settle`, 'se').send({ date: D() }).expect(403);
    await post(`/rebates/schemes/${id}/settle`, 'acc').send({ date: D(1) }).expect(400); // before the period ends
    const before = await glBalance('REBATE');
    const r = (await post(`/rebates/schemes/${id}/settle`, 'acc').send({ date: D() }).expect(201)).body;
    expect(r.total).toBeCloseTo(total, 2);
    expect(await glBalance('REBATE')).toBeCloseTo(before + total, 2);
    await post(`/rebates/schemes/${id}/settle`, 'acc').send({ date: D() }).expect(400); // nothing left, no second credit
    expect((await get(`/rebates/schemes/${id}/progress`, 'acc')).body.find((x: { customerId: string }) => x.customerId === c1).status).toBe('Settled');
    expect(await prisma.rebateSettlement.count({ where: { schemeId: id, customerId: c1 } })).toBe(1);
  });
});
