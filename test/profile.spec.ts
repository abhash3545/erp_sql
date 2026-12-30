import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { hashPassword } from '../src/auth/password';
import { aadhaarChecksumOk, withAadhaarCheckDigit } from '../src/employees/identity';
import { PrismaService } from '../src/prisma/prisma.service';
import { resetRoles } from './reset-roles';

// A 1x1 JPEG, enough for the format check.
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from('JFIF'), Buffer.alloc(40, 1)]);

describe('Aadhaar check digit', () => {
  it('accepts numbers with a correct check digit and rejects a changed digit', () => {
    const ok = withAadhaarCheckDigit('23456789012');
    expect(aadhaarChecksumOk(ok)).toBe(true);
    const bad = ok.slice(0, 11) + ((Number(ok[11]) + 1) % 10);
    expect(aadhaarChecksumOk(bad)).toBe(false);
  });
});

describe('profile', () => {
  let app: INestApplication; let prisma: PrismaService; let orgId: string; let seId: string, ownerId: string;
  const cookies: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const get = (url: string, who: string) => http().get(`/api/v1${url}`).set('Cookie', cookies[who]);
  const send = (m: 'put' | 'patch' | 'delete', url: string, who: string) => http()[m](`/api/v1${url}`).set('X-Requested-With', 'akela').set('Cookie', cookies[who]);
  const person = async (key: string, roleName: string, mobile: string) => {
    const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
    const e = await prisma.employee.create({ data: { organizationId: orgId, code: key, name: `Person ${key}`, mobile, user: { create: { roleId: role.id, passwordHash: await hashPassword('password-for-tests'), mustChangePassword: false } } } });
    const res = await http().post('/api/v1/auth/login').set('X-Requested-With', 'akela').send({ identifier: mobile, password: 'password-for-tests' }).expect(204);
    cookies[key] = String(res.headers['set-cookie'][0]).split(';')[0];
    return e.id;
  };
  const A1 = withAadhaarCheckDigit('23456789012'), A2 = withAadhaarCheckDigit('34567890123');

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication(); configureApp(app); await app.init();
    prisma = app.get(PrismaService); await resetRoles(prisma);
    orgId = (await prisma.organization.create({ data: { code: 'PRF', name: 'Prf Co', stateCode: '09', address: 'x' } })).id;
    ownerId = await person('owner', 'Owner', '9860000001'); seId = await person('se', 'Sales Executive', '9860000002'); await person('se2', 'Sales Executive', '9860000003');
  });
  afterAll(async () => { await app.close(); }, 30000);

  it('lets a person save their own Aadhaar and PAN, with validation', async () => {
    await send('patch', '/profile', 'se').send({ aadhaarNumber: '123456789012' }).expect(400); // starts with 1
    await send('patch', '/profile', 'se').send({ aadhaarNumber: A1.slice(0, 11) + ((Number(A1[11]) + 1) % 10) }).expect(400); // bad check digit
    await send('patch', '/profile', 'se').send({ panNumber: 'ABC' }).expect(400);
    const r = await send('patch', '/profile', 'se').send({ aadhaarNumber: `${A1.slice(0, 4)} ${A1.slice(4, 8)} ${A1.slice(8)}`, panNumber: 'abcde1234f' }).expect(200);
    expect(r.body).toMatchObject({ aadhaarNumber: `${A1.slice(0, 4)} ${A1.slice(4, 8)} ${A1.slice(8)}`, panNumber: 'ABCDE1234F' });
    expect((await get('/profile', 'se').expect(200)).body.panNumber).toBe('ABCDE1234F');
  });

  it('will not record the same Aadhaar or PAN for two people', async () => {
    await send('patch', '/profile', 'se2').send({ aadhaarNumber: A1 }).expect(400);
    await send('patch', '/profile', 'se2').send({ panNumber: 'ABCDE1234F' }).expect(400);
    await send('patch', '/profile', 'se2').send({ aadhaarNumber: A2 }).expect(200);
  });

  it('shows others only a masked Aadhaar and logs full views', async () => {
    const list = (await get('/employees', 'owner').expect(200)).body.find((e: { id: string }) => e.id === seId);
    expect(list.aadhaarMasked).toBe(`XXXX XXXX ${A1.slice(8)}`); expect(JSON.stringify(list)).not.toContain(A1);
    await get(`/employees/${seId}/identity`, 'se2').expect(403);
    const full = (await get(`/employees/${seId}/identity`, 'owner').expect(200)).body;
    expect(full.aadhaarNumber.replace(/ /g, '')).toBe(A1);
    expect(await prisma.auditLog.count({ where: { action: 'IDENTITY_VIEWED', entityId: seId } })).toBe(1);
    await send('patch', `/employees/${seId}/identity`, 'owner').send({ panNumber: '' }).expect(200);
    expect((await get('/profile', 'se')).body.panNumber).toBe('');
    // the audit trail keeps no full Aadhaar number
    const logs = await prisma.auditLog.findMany({ where: { action: 'IDENTITY_UPDATED' } });
    expect(JSON.stringify(logs, (_k, v) => (typeof v === 'bigint' ? String(v) : v))).not.toContain(A1); expect(JSON.stringify(logs, (_k, v) => (typeof v === 'bigint' ? String(v) : v))).not.toContain(A2);
  });

  it('stores a profile picture, checks what it really is, and serves it to colleagues', async () => {
    await send('put', '/profile/photo', 'se').send({ image: 'data:image/jpeg;base64,' + Buffer.from('this is not a picture, just text '.repeat(10)).toString('base64') }).expect(400);
    await send('put', '/profile/photo', 'se').send({ image: Buffer.concat([JPEG, Buffer.alloc(70000, 1)]).toString('base64') }).expect(400); // too big
    expect((await get('/auth/me', 'se')).body.photoVersion).toBeNull();
    await send('put', '/profile/photo', 'se').send({ image: 'data:image/jpeg;base64,' + JPEG.toString('base64') }).expect(200);
    expect((await get('/auth/me', 'se')).body.photoVersion).toEqual(expect.any(Number));
    const img = await get(`/employees/${seId}/photo`, 'se2').expect(200);
    expect(img.headers['content-type']).toBe('image/jpeg'); expect(img.headers['x-content-type-options']).toBe('nosniff');
    await http().get(`/api/v1/employees/${seId}/photo`).expect(401);
    await get(`/employees/${ownerId}/photo`, 'se').expect(404);
    await send('delete', '/profile/photo', 'se').expect(204);
    await get(`/employees/${seId}/photo`, 'se2').expect(404);
  });
});
