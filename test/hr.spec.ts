import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { hashPassword } from '../src/auth/password';
import { PrismaService } from '../src/prisma/prisma.service';
import { resetRoles } from './reset-roles';

const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(200, 32)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from('JFIF'), Buffer.alloc(40, 1)]);
const iso = (daysFromToday: number) => new Date(Date.now() + daysFromToday * 86_400_000).toISOString().slice(0, 10);

describe('employee HR details', () => {
  let app: INestApplication; let prisma: PrismaService; let orgId: string;
  const ids: Record<string, string> = {}; const cookies: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const get = (url: string, who: string) => http().get(`/api/v1${url}`).set('Cookie', cookies[who]);
  const send = (m: 'put' | 'patch' | 'post' | 'delete', url: string, who: string) => http()[m](`/api/v1${url}`).set('X-Requested-With', 'akela').set('Cookie', cookies[who]);
  const person = async (key: string, roleName: string, mobile: string) => {
    const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
    const e = await prisma.employee.create({ data: { organizationId: orgId, code: key.toUpperCase(), name: `Person ${key}`, mobile, user: { create: { roleId: role.id, passwordHash: await hashPassword('password-for-tests'), mustChangePassword: false } } } });
    const res = await http().post('/api/v1/auth/login').set('X-Requested-With', 'akela').send({ identifier: mobile, password: 'password-for-tests' }).expect(204);
    cookies[key] = String(res.headers['set-cookie'][0]).split(';')[0]; ids[key] = e.id;
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication(); configureApp(app); await app.init();
    prisma = app.get(PrismaService); await resetRoles(prisma);
    orgId = (await prisma.organization.create({ data: { code: 'HRX', name: 'Hr Co', stateCode: '09', address: 'x' } })).id;
    await person('owner', 'Owner', '9870000001'); await person('se', 'Sales Executive', '9870000002'); await person('se2', 'Sales Executive', '9870000003'); await person('boss', 'Sales Head', '9870000004');
  });
  afterAll(async () => { await app.close(); }, 30000);

  it('lets a person save their own personal, bank and emergency details, with checks', async () => {
    const url = `/employees/${ids.se}/details`;
    await send('patch', url, 'se').send({ uan: '12345' }).expect(400);
    await send('patch', url, 'se').send({ bankIfsc: 'BAD' }).expect(400);
    await send('patch', url, 'se').send({ bloodGroup: 'C+' }).expect(400);
    await send('patch', url, 'se').send({ emergencyPhone: '12345' }).expect(400);
    await send('patch', url, 'se').send({ dateOfBirth: iso(-365 * 10) }).expect(400); // 10 years old
    await send('patch', url, 'se').send({ dateOfBirth: iso(1) }).expect(400);
    const r = await send('patch', url, 'se').send({
      dateOfBirth: '1992-03-15', gender: 'FEMALE', bloodGroup: 'O+', uan: '101234567890', esiNumber: '1234567890',
      currentAddress: '12 Mill Road, Lucknow', permanentAddress: 'Village Rampur', emergencyName: 'Ravi', emergencyRelation: 'Brother', emergencyPhone: '9811111111',
      bankHolder: 'Person se', bankAccount: '123456789012', bankIfsc: 'sbin0001234',
    }).expect(200);
    expect(r.body).toMatchObject({ dateOfBirth: '1992-03-15', gender: 'FEMALE', bankIfsc: 'SBIN0001234', uan: '101234567890', emergencyPhone: '9811111111' });
    expect((await get(url, 'se').expect(200)).body.bloodGroup).toBe('O+');
    // clearing a box stores "not given"
    expect((await send('patch', url, 'se').send({ permanentAddress: '' }).expect(200)).body.permanentAddress).toBe('');
  });

  it('keeps one person from opening another person\'s details, and masks the bank account in the audit trail', async () => {
    await get(`/employees/${ids.se}/details`, 'se2').expect(403);
    await get(`/employees/${ids.se}/nominees`, 'se2').expect(403);
    await get(`/employees/${ids.se}/documents`, 'se2').expect(403);
    expect((await get(`/employees/${ids.se}/details`, 'owner').expect(200)).body.bankAccount).toBe('123456789012');
    expect(await prisma.auditLog.count({ where: { action: 'HR_DETAILS_VIEWED', entityId: ids.se } })).toBe(1);
    const logs = JSON.stringify(await prisma.auditLog.findMany({ where: { action: 'HR_DETAILS_UPDATED' } }), (_k, v) => (typeof v === 'bigint' ? String(v) : v));
    expect(logs).not.toContain('123456789012'); expect(logs).toContain('XXXX9012');
  });

  it('rejects a UAN that is already recorded for someone else', async () => {
    await send('patch', `/employees/${ids.se2}/details`, 'se2').send({ uan: '101234567890' }).expect(400);
    await send('patch', `/employees/${ids.se2}/details`, 'se2').send({ uan: '101234567891' }).expect(200);
  });

  it('lets only people who manage records change joining date, stage, manager and exit', async () => {
    const url = `/employees/${ids.se}/details`;
    await send('patch', url, 'se').send({ joiningDate: '2024-04-01' }).expect(403);
    await send('patch', url, 'se').send({ reportingManagerId: ids.boss }).expect(403);
    await send('patch', url, 'owner').send({ joiningDate: '1990-01-01' }).expect(400); // before birth
    const ok = await send('patch', url, 'owner').send({ joiningDate: '2024-04-01', stage: 'PROBATION', reportingManagerId: ids.boss }).expect(200);
    expect(ok.body).toMatchObject({ joiningDate: '2024-04-01', stage: 'PROBATION', reportingManagerId: ids.boss });
    // loops and self-reporting are refused
    await send('patch', `/employees/${ids.boss}/details`, 'owner').send({ reportingManagerId: ids.boss }).expect(400);
    await send('patch', `/employees/${ids.boss}/details`, 'owner').send({ reportingManagerId: ids.se }).expect(400);
    expect((await get('/employees', 'owner')).body.find((e: { id: string }) => e.id === ids.se)).toMatchObject({ stage: 'PROBATION', reportingManagerId: ids.boss });
  });

  it('needs a last working day when someone leaves, ends their sessions, and clears it if they return', async () => {
    const url = `/employees/${ids.se2}/details`;
    await send('patch', url, 'owner').send({ status: 'LEFT' }).expect(400);
    await send('patch', url, 'owner').send({ joiningDate: '2024-04-01' }).expect(200);
    await send('patch', url, 'owner').send({ status: 'LEFT', exitDate: '2024-03-01' }).expect(400); // before joining
    await send('patch', url, 'owner').send({ status: 'LEFT', exitDate: '2025-06-30', exitReason: 'Resigned' }).expect(200);
    await get('/profile', 'se2').expect(401);
    const back = await send('patch', url, 'owner').send({ status: 'ACTIVE' }).expect(200);
    expect(back.body).toMatchObject({ status: 'ACTIVE', exitDate: '', exitReason: '' });
    await send('patch', `/employees/${ids.owner}/details`, 'owner').send({ status: 'LEFT', exitDate: '2025-06-30' }).expect(400);
    const res = await http().post('/api/v1/auth/login').set('X-Requested-With', 'akela').send({ identifier: '9870000003', password: 'password-for-tests' }).expect(204);
    cookies.se2 = String(res.headers['set-cookie'][0]).split(';')[0];
  });

  it('checks that nominee shares add up to 100% for PF and for gratuity', async () => {
    const url = `/employees/${ids.se}/nominees`;
    const n = (name: string, purpose: string, sharePercent: number) => ({ name, relationship: 'Spouse', purpose, sharePercent });
    await send('put', url, 'se').send({ nominees: [n('A', 'PF', 60), n('B', 'PF', 30)] }).expect(400);
    await send('put', url, 'se').send({ nominees: [n('A', 'BOTH', 100), n('B', 'GRATUITY', 10)] }).expect(400);
    await send('put', url, 'se').send({ nominees: [n('A', 'PF', 0)] }).expect(400);
    const r = await send('put', url, 'se').send({ nominees: [n('Asha', 'BOTH', 50), n('Bina', 'BOTH', 33.33), n('Chitra', 'BOTH', 16.67)] }).expect(200);
    expect(r.body.map((x: { name: string }) => x.name)).toEqual(['Asha', 'Bina', 'Chitra']);
    expect((await get(url, 'owner').expect(200)).body).toHaveLength(3);
    await send('put', url, 'se').send({ nominees: [] }).expect(200);
    expect((await get(url, 'se')).body).toEqual([]);
    expect(await prisma.auditLog.count({ where: { action: 'NOMINEES_UPDATED', entityId: ids.se } })).toBe(2);
  });

  it('stores documents after checking what they really are, and serves them only to the owner of the record and HR', async () => {
    const url = `/employees/${ids.se}/documents`;
    const doc = (file: Buffer, extra = {}) => ({ kind: 'DRIVING_LICENCE', title: 'Licence', file: 'data:application/pdf;base64,' + file.toString('base64'), ...extra });
    await send('post', url, 'se').send(doc(Buffer.from('not a real file '.repeat(10)))).expect(400);
    await send('post', url, 'se').send(doc(Buffer.concat([PDF, Buffer.alloc(1024 * 1024)]))).expect(400); // over 1 MB
    await send('post', url, 'se').send({ ...doc(PDF), kind: 'SELFIE' }).expect(400);
    await send('post', url, 'se2').send(doc(PDF)).expect(403);
    const soon = (await send('post', url, 'se').send(doc(PDF, { expiryDate: iso(10) })).expect(201)).body;
    const gone = (await send('post', url, 'se').send(doc(JPEG, { kind: 'PAN', title: 'PAN card', expiryDate: iso(-5) })).expect(201)).body;
    await send('post', url, 'se').send(doc(PDF, { kind: 'OFFER_LETTER', title: 'Offer letter' })).expect(201);
    expect(soon).toMatchObject({ status: 'EXPIRING', contentType: 'application/pdf' }); expect(gone.status).toBe('EXPIRED');
    const list = (await get(url, 'se').expect(200)).body;
    expect(list).toHaveLength(3); expect(JSON.stringify(list)).not.toContain('"data"');

    const file = await get(`/documents/${soon.id}/file`, 'se').expect(200);
    expect(file.headers['content-disposition']).toContain('attachment'); expect(file.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.from(file.body).subarray(0, 5).toString()).toBe('%PDF-');
    await get(`/documents/${soon.id}/file`, 'se2').expect(403);
    expect(await prisma.auditLog.count({ where: { action: 'DOCUMENT_VIEWED' } })).toBe(0);
    await get(`/documents/${soon.id}/file`, 'owner').expect(200);
    expect(await prisma.auditLog.count({ where: { action: 'DOCUMENT_VIEWED' } })).toBe(1);

    // reminders: HR sees everyone's, others only their own
    const all = (await get('/hr/reminders', 'owner').expect(200)).body;
    expect(all.map((r: { title: string; status: string }) => `${r.title}:${r.status}`)).toEqual(['PAN card:EXPIRED', 'Licence:EXPIRING']);
    expect((await get('/hr/reminders', 'se2').expect(200)).body).toEqual([]);
    expect((await get('/hr/reminders', 'se').expect(200)).body).toHaveLength(2);

    await send('delete', `/documents/${gone.id}`, 'se2').expect(403);
    await send('delete', `/documents/${gone.id}`, 'se').expect(204);
    await get(`/documents/${gone.id}/file`, 'se').expect(404);
    expect((await get('/hr/reminders', 'owner')).body).toHaveLength(1);
  });

  it('stops at 20 documents per person', async () => {
    const url = `/employees/${ids.boss}/documents`; const file = 'data:application/pdf;base64,' + PDF.toString('base64');
    for (let i = 0; i < 20; i++) await send('post', url, 'boss').send({ kind: 'OTHER', title: `Doc ${i}`, file }).expect(201);
    await send('post', url, 'boss').send({ kind: 'OTHER', title: 'One more', file }).expect(400);
  });

  it('shows UAN, ESI and bank details from the profile on the payroll salary screen', async () => {
    const row = (await get('/payroll/salaries', 'owner').expect(200)).body.find((r: { id: string }) => r.id === ids.se);
    expect(row).toMatchObject({ uan: '101234567890', esiNumber: '1234567890', bankAccount: '123456789012', ifsc: 'SBIN0001234' });
  });
});
