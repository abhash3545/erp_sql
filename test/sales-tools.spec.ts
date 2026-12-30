import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { hashPassword } from '../src/auth/password';
import { PrismaService } from '../src/prisma/prisma.service';
import { resetRoles } from './reset-roles';
import { truncate } from './db-helpers';

describe('sales tools and raw materials', () => {
  let app: INestApplication; let prisma: PrismaService; let orgId: string; let cust: string, supp: string, prod: string, loc: string, exec: string;
  const cookies: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const get = (url: string, who: string) => http().get(`/api/v1${url}`).set('Cookie', cookies[who]);
  const send = (m: 'post' | 'put' | 'patch', url: string, who: string) => http()[m](`/api/v1${url}`).set('X-Requested-With', 'akela').set('Cookie', cookies[who]);
  const D = (off: number) => new Date(Date.now() + 5.5 * 3600_000 - off * 86400000).toISOString().slice(0, 10);
  const person = async (key: string, roleName: string, mobile: string) => {
    const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
    const e = await prisma.employee.create({ data: { organizationId: orgId, code: key, name: `P ${key}`, mobile, user: { create: { roleId: role.id, passwordHash: await hashPassword('password-for-tests'), mustChangePassword: false } } } });
    const res = await http().post('/api/v1/auth/login').set('X-Requested-With', 'akela').send({ identifier: mobile, password: 'password-for-tests' }).expect(204);
    cookies[key] = String(res.headers['set-cookie'][0]).split(';')[0];
    return e.id;
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication(); configureApp(app); await app.init();
    prisma = app.get(PrismaService); await resetRoles(prisma);
    await truncate(prisma, 'journal_lines, journal_entries, number_series, financial_years, cheques, raw_material_movements, goods_receipt_lines, goods_receipts, purchase_order_lines, purchase_orders, raw_materials, product_costs, sales_targets, incentive_rules');
    orgId = (await prisma.organization.create({ data: { code: 'SLT', name: 'Tools Co', stateCode: '09', address: 'x' } })).id;
    await prisma.financialYear.create({ data: { organizationId: orgId, label: '2026-27', startDate: new Date('2026-04-01'), endDate: new Date('2027-03-31') } });
    await person('owner', 'Owner', '9900000001'); await person('pm', 'Purchase Manager', '9900000002'); await person('se', 'Sales Executive', '9900000004');
    await person('sh', 'Sales Head', '9900000005');
    exec = (await prisma.employee.findFirstOrThrow({ where: { code: 'se', organizationId: orgId } })).id;
    cust = (await prisma.customer.create({ data: { organizationId: orgId, name: 'T', businessName: 'Tools Cust', mobile: '9900000090', category: 'DEALER', address: 'x', district: 'x', stateCode: '09', creditLimit: 1000, creditDays: 10, assignedExecutiveId: exec } })).id;
    supp = (await prisma.supplier.create({ data: { organizationId: orgId, name: 'Maize Co', address: 'x', stateCode: '09', pan: 'ABCDE1234F' } })).id;
    loc = (await prisma.location.create({ data: { organizationId: orgId, code: 'STW', name: 'Tools Warehouse', type: 'CENTRAL_WAREHOUSE', stateCode: '09', address: 'x' } })).id;
    const grade = await prisma.grade.findFirstOrThrow(); const type = await prisma.feedType.findFirstOrThrow();
    prod = (await prisma.product.create({ data: { sku: 'STL-P', name: 'STL-P', gradeId: grade.id, feedTypeId: type.id, weightPerBagG: 50000, hsnCode: '2309', gstRate: 0 } })).id;
  });
  afterAll(async () => { await app.close(); });

  it('stores a manual cost per bag, one per product per date', async () => {
    await send('post', '/costs', 'se').send({ productId: prod, costPerBag: 900, effectiveFrom: D(5) }).expect(403);
    await send('post', '/costs', 'owner').send({ productId: prod, costPerBag: 900, effectiveFrom: D(-3) }).expect(400);
    await send('post', '/costs', 'owner').send({ productId: prod, costPerBag: 900, effectiveFrom: D(5) }).expect(201);
    await send('post', '/costs', 'owner').send({ productId: prod, costPerBag: 950, effectiveFrom: D(5) }).expect(201);
    const l = (await get('/costs', 'owner').expect(200)).body;
    expect(l).toHaveLength(1); expect(l[0].costPerBag).toBe(950);
  });

  it('sets targets with collections, an incentive rule, and calculates the board', async () => {
    const m = D(0).slice(0, 7);
    await send('post', '/team/targets', 'sh').send({ employeeId: exec, month: m, bags: 100, collections: 50000 }).expect(201);
    await send('put', '/team/incentive-rule', 'se').send({ perBag: 5, collectionPct: 1, minAchievementPct: 50 }).expect(403);
    await send('put', '/team/incentive-rule', 'sh').send({ perBag: 5, collectionPct: 1, minAchievementPct: 50 }).expect(200);
    expect((await get('/team/incentive-rule', 'sh').expect(200)).body).toEqual({ perBag: 5, collectionPct: 1, minAchievementPct: 50 });
    const b = (await get(`/team/board?month=${m}`, 'sh').expect(200)).body;
    const r = b.rows.find((x: { id: string }) => x.id === exec);
    expect(r).toMatchObject({ targetBags: 100, targetCollections: 50000, bags: 0, incentive: 0, eligible: false });
    const own = (await get(`/team/board?month=${m}`, 'se').expect(200)).body.rows;
    expect(own).toHaveLength(1);
  });

  it('scores customer risk, forecasts cash and gives a snapshot', async () => {
    const recv = (await prisma.account.findUniqueOrThrow({ where: { systemKey: 'RECEIVABLE' } })).id, sales = (await prisma.account.findUniqueOrThrow({ where: { systemKey: 'SALES' } })).id;
    const fy = await prisma.financialYear.findFirstOrThrow({ where: { organizationId: orgId } });
    const u = (await prisma.user.findFirstOrThrow({})).id;
    const e = await prisma.journalEntry.create({ data: { financialYearId: fy.id, number: 'JV-T1', type: 'JOURNAL', entryDate: new Date(D(40)), narration: 't', createdById: u, lines: { create: [{ accountId: recv, customerId: cust, debit: 1200, dueDate: new Date(D(30)) }, { accountId: sales, credit: 1200 }] } } });
    expect(e.id).toBeTruthy();
    const risk = (await get('/customers/risk', 'sh').expect(200)).body;
    expect(risk).toHaveLength(0); // no invoice yet, so no history to score
    const snap = (await get(`/customers/${cust}/snapshot`, 'se').expect(200)).body;
    expect(snap).toMatchObject({ customer: 'Tools Cust', balance: 1200, overdue: 1200, available: 0 });
    await send('post', '/costs', 'owner'); // no-op to keep helper used
    const cf = (await get('/reports/cash-flow?days=30', 'owner').expect(200)).body;
    expect(cf.rows).toHaveLength(5); expect(cf.overdueReceivables).toBe(1200); expect(cf.rows[0].collections).toBe(600);
    await get('/reports/cash-flow', 'se').expect(403);
  });

  it('stores the company logo, rejects fakes, and keeps the picture out of the company details', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const url = (b: Buffer, t = 'image/png') => `data:${t};base64,${b.toString('base64')}`;
    await send('put', '/company/logo', 'pm').send({ image: url(png) }).expect(403);
    await send('put', '/company/logo', 'owner').send({ image: url(Buffer.from('not an image at all, just text')) }).expect(400);
    await send('put', '/company/logo', 'owner').send({ image: 'hello' }).expect(400);
    await send('put', '/company/logo', 'owner').send({ image: url(png) }).expect(200);
    const co = (await get('/company', 'owner').expect(200)).body; expect(co.hasLogo).toBe(true); expect(co.logo).toBeUndefined();
    const img = await get('/company/logo', 'owner').buffer(true).expect(200); expect(img.headers['content-type']).toMatch(/image\/png/); expect(img.body.length).toBe(png.length);
    await http().delete('/api/v1/company/logo').set('X-Requested-With', 'akela').set('Cookie', cookies.owner).expect(200);
    await get('/company/logo', 'owner').expect(404);
  });

  it('runs raw materials: PO, goods received with deduction, issue, no negative stock, rate comparison', async () => {
    const mid = (await send('post', '/materials', 'pm').send({ code: 'maize', name: 'Maize', reorderKg: 500 }).expect(201)).body.id;
    await send('post', '/materials', 'pm').send({ code: 'MAIZE', name: 'Dup' }).expect(400);
    const po = (await send('post', '/purchase-orders', 'pm').send({ supplierId: supp, orderDate: D(3), lines: [{ materialId: mid, qtyKg: 1000, ratePerKg: 22.5 }] }).expect(201)).body;
    expect(po.number).toMatch(/^PO-\d{5}$/);
    await send('post', '/goods-receipts', 'pm').send({ purchaseOrderId: po.id, locationId: loc, receiptDate: D(0), lines: [{ materialId: mid, receivedKg: 600, deductionKg: 600 }] }).expect(400);
    const g1 = (await send('post', '/goods-receipts', 'pm').send({ purchaseOrderId: po.id, locationId: loc, receiptDate: D(2), vehicleNo: 'UP32AB1234', lines: [{ materialId: mid, receivedKg: 620, deductionKg: 20, moisturePct: 14 }] }).expect(201)).body;
    expect(g1.number).toMatch(/^GRN-/);
    let p = (await get('/purchase-orders', 'pm').expect(200)).body[0];
    expect(p).toMatchObject({ status: 'PARTIAL', receivedKg: 600, pendingKg: 400 });
    await send('post', '/goods-receipts', 'pm').send({ purchaseOrderId: po.id, locationId: loc, receiptDate: D(1), lines: [{ materialId: mid, receivedKg: 900 }] }).expect(400); // >110%
    await send('post', '/goods-receipts', 'pm').send({ purchaseOrderId: po.id, locationId: loc, receiptDate: D(1), lines: [{ materialId: mid, receivedKg: 400, ratePerKg: 24.5 }] }).expect(201);
    p = (await get('/purchase-orders', 'pm').expect(200)).body[0]; expect(p.status).toBe('RECEIVED');
    const st = (await get('/materials/stock', 'pm').expect(200)).body[0];
    expect(st.stockKg).toBe(1000); expect(st.avgRatePerKg).toBeCloseTo(23.3, 1);
    await send('post', '/materials/issue', 'pm').send({ materialId: mid, locationId: loc, qtyKg: 1500, date: D(0) }).expect(400);
    expect((await send('post', '/materials/issue', 'pm').send({ materialId: mid, locationId: loc, qtyKg: 400, date: D(0) }).expect(201)).body.balanceKg).toBe(600);
    await send('post', '/materials/adjust', 'pm').send({ materialId: mid, locationId: loc, qtyKg: -10, date: D(0), reason: 'spillage' }).expect(403);
    await send('post', '/materials/adjust', 'owner').send({ materialId: mid, locationId: loc, qtyKg: -700, date: D(0), reason: 'spillage' }).expect(400);
    const ml = (await get('/materials', 'pm').expect(200)).body[0]; expect(ml).toMatchObject({ stockKg: 600, low: '' });
    const rates = (await get('/materials/rates', 'pm').expect(200)).body[0];
    expect(rates).toMatchObject({ supplier: 'Maize Co', lastRate: 24.5, minRate: 22.5, maxRate: 24.5, totalKg: 1000 });
    const monthly = (await get('/materials/rates?view=monthly', 'pm').expect(200)).body; expect(monthly.length).toBeGreaterThan(0);
    await expect(prisma.$executeRawUnsafe('DELETE FROM raw_material_movements')).rejects.toThrow();
    await get('/materials', 'se').expect(403);
  });
});
