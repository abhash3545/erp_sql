import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { audit } from '../audit/audit';
import { CurrentUser, type Principal } from '../auth/decorators';
import { mobile } from '../common/schemas';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { dateOrBlank as d } from '../common/util';

const MAX_DOC = 1024 * 1024;
const MAX_DOCS = 20;
const DAY = 86_400_000;
const KINDS = ['AADHAAR', 'PAN', 'OFFER_LETTER', 'DRIVING_LICENCE', 'CANCELLED_CHEQUE', 'OTHER'] as const;

/** Empty text boxes arrive as '' and are stored as "not given". */
const opt = <T extends z.ZodType>(s: T) => z.union([z.literal('').transform(() => null), s]).nullable().optional();
const text = (max: number) => opt(z.string().trim().min(1).max(max));
const date = opt(z.iso.date());

const personal = z.strictObject({
  dateOfBirth: date,
  gender: opt(z.enum(['MALE', 'FEMALE', 'OTHER'])),
  bloodGroup: opt(z.enum(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'])),
  uan: opt(z.string().trim().regex(/^\d{12}$/, 'must be 12 digits')),
  esiNumber: opt(z.string().trim().regex(/^\d{10,17}$/, 'must be 10 to 17 digits')),
  currentAddress: text(500), permanentAddress: text(500),
  emergencyName: text(100), emergencyRelation: text(50), emergencyPhone: opt(mobile),
  bankHolder: text(100),
  bankAccount: opt(z.string().trim().regex(/^[A-Za-z0-9]{6,30}$/, 'must be 6 to 30 letters or digits, no spaces')),
  bankIfsc: opt(z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'is not a valid IFSC'))),
});
/** Only people who manage employee records may change these. */
const managed = z.strictObject({
  joiningDate: date,
  stage: z.enum(['PROBATION', 'CONFIRMED', 'NOTICE_PERIOD']).optional(),
  status: z.enum(['ACTIVE', 'ON_LEAVE', 'LEFT']).optional(),
  reportingManagerId: z.union([z.literal('').transform(() => null), z.uuid()]).nullable().optional(),
  exitDate: date,
  exitReason: text(300),
});
const body = personal.extend(managed.shape);
const nominees = z.strictObject({
  nominees: z.array(z.strictObject({
    name: z.string().trim().min(1).max(100), relationship: z.string().trim().min(1).max(50), dateOfBirth: date,
    purpose: z.enum(['PF', 'GRATUITY', 'BOTH']), sharePercent: z.number().gt(0).lte(100).multipleOf(0.01),
  })).max(10),
});
const upload = z.strictObject({
  kind: z.enum(KINDS), title: z.string().trim().min(1).max(100), expiryDate: date,
  file: z.string().min(20).max(Math.ceil((MAX_DOC * 4) / 3) + 64),
});

const last4 = (v: string | null | undefined) => (v ? `XXXX${v.slice(-4)}` : null);
const today = () => { const t = new Date(); return new Date(Date.UTC(t.getFullYear(), t.getMonth(), t.getDate())); };

function fileType(b: Buffer): 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (b.length > 8 && b.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}
const EXT = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const;
const docStatus = (e: Date | null) => {
  if (!e) return null;
  const left = Math.round((e.getTime() - today().getTime()) / DAY);
  return left < 0 ? 'EXPIRED' : left <= 30 ? 'EXPIRING' : 'OK';
};

@Controller()
export class HrController {
  constructor(private readonly prisma: PrismaService) {}

  private editor = (me: Principal) => me.isOwner || me.permissions.includes('employees.edit');

  /** A person may open their own record. Someone with employee-edit rights may open anyone's. */
  private async target(id: string, me: Principal) {
    const self = id === me.employeeId;
    if (!self && !this.editor(me)) throw new ForbiddenException('You can only open your own details');
    const emp = await this.prisma.employee.findFirst({ where: { id, organizationId: me.organizationId }, include: { user: { include: { role: true } } } });
    if (!emp) throw new NotFoundException('Employee not found');
    return { emp, self };
  }

  private shape(e: Awaited<ReturnType<HrController['target']>>['emp']) {
    return {
      id: e.id, code: e.code, name: e.name,
      dateOfBirth: d(e.dateOfBirth), gender: e.gender ?? '', bloodGroup: e.bloodGroup ?? '', uan: e.uan ?? '', esiNumber: e.esiNumber ?? '',
      currentAddress: e.currentAddress ?? '', permanentAddress: e.permanentAddress ?? '',
      emergencyName: e.emergencyName ?? '', emergencyRelation: e.emergencyRelation ?? '', emergencyPhone: e.emergencyPhone ?? '',
      bankHolder: e.bankHolder ?? '', bankAccount: e.bankAccount ?? '', bankIfsc: e.bankIfsc ?? '',
      joiningDate: d(e.joiningDate), stage: e.stage, status: e.status, reportingManagerId: e.reportingManagerId ?? '', exitDate: d(e.exitDate), exitReason: e.exitReason ?? '',
    };
  }

  @Get('employees/:id/details')
  async details(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal, @Req() req: Request) {
    const { emp, self } = await this.target(id, me);
    if (!self) await audit(this.prisma, { userId: me.userId, action: 'HR_DETAILS_VIEWED', entity: 'employee', entityId: id, ip: req.ip });
    return this.shape(emp);
  }

  @Patch('employees/:id/details')
  async save(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(body)) b: z.infer<typeof body>, @CurrentUser() me: Principal, @Req() req: Request) {
    const { emp, self } = await this.target(id, me);
    const editor = this.editor(me);
    const hrKeys = Object.keys(managed.shape).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
    if (hrKeys.length && !editor) throw new ForbiddenException(`Only people who manage employee records can change: ${hrKeys.join(', ')}`);
    if (hrKeys.length && emp.user?.role.isSuperAdmin && !me.isOwner) throw new ForbiddenException('Owner only');

    const dob = b.dateOfBirth !== undefined ? b.dateOfBirth : d(emp.dateOfBirth) || null;
    const join = b.joiningDate !== undefined ? b.joiningDate : d(emp.joiningDate) || null;
    if (b.dateOfBirth) {
      const t = today(); const born = new Date(b.dateOfBirth);
      const age = t.getUTCFullYear() - born.getUTCFullYear() - (t < new Date(Date.UTC(t.getUTCFullYear(), born.getUTCMonth(), born.getUTCDate())) ? 1 : 0);
      if (age < 14 || age > 90) throw new BadRequestException('dateOfBirth: check the date, the age would be below 14 or above 90');
    }
    if (dob && join && dob >= join) throw new BadRequestException('joiningDate: must be after the date of birth');
    const status = b.status ?? emp.status;
    const exit = b.exitDate !== undefined ? b.exitDate : d(emp.exitDate) || null;
    if (b.status === 'LEFT' && !exit) throw new BadRequestException('exitDate: enter the last working day for someone who has left');
    if (exit && join && exit < join) throw new BadRequestException('exitDate: cannot be before the joining date');
    if (self && b.status === 'LEFT') throw new BadRequestException('You cannot deactivate yourself');
    if (b.uan && await this.prisma.employee.findFirst({ where: { organizationId: me.organizationId, uan: b.uan, id: { not: id } } })) throw new BadRequestException('uan: this UAN is already recorded for another employee');

    if (b.reportingManagerId) {
      if (b.reportingManagerId === id) throw new BadRequestException('reportingManagerId: a person cannot report to themselves');
      let cur: string | null = b.reportingManagerId; const seen = new Set<string>();
      while (cur) {
        if (cur === id) throw new BadRequestException('reportingManagerId: this would make a reporting loop');
        if (seen.has(cur)) break; seen.add(cur);
        const m: { reportingManagerId: string | null } | null = await this.prisma.employee.findFirst({ where: { id: cur, organizationId: me.organizationId }, select: { reportingManagerId: true } });
        if (!m) throw new BadRequestException('reportingManagerId: unknown employee');
        cur = m.reportingManagerId;
      }
    }

    const data: Record<string, unknown> = {};
    for (const k of [...Object.keys(personal.shape), 'stage', 'status', 'reportingManagerId', 'exitReason'] as const) if ((b as Record<string, unknown>)[k] !== undefined) data[k] = (b as Record<string, unknown>)[k];
    for (const k of ['dateOfBirth', 'joiningDate', 'exitDate'] as const) if (b[k] !== undefined) data[k] = b[k] ? new Date(b[k]!) : null;
    // Coming back clears the old leaving details, unless new ones were sent.
    if (emp.status === 'LEFT' && status !== 'LEFT') { if (b.exitDate === undefined) data.exitDate = null; if (b.exitReason === undefined) data.exitReason = null; }

    await this.prisma.$transaction(async (tx) => {
      await tx.employee.update({ where: { id }, data });
      // Leaving ends access immediately.
      if (b.status === 'LEFT' && emp.user) await tx.session.deleteMany({ where: { userId: emp.user.id } });
      const mask = (v: Record<string, unknown>) => ({ ...v, bankAccount: last4(v.bankAccount as string | null) });
      const fresh = await tx.employee.findUniqueOrThrow({ where: { id }, include: { user: { include: { role: true } } } });
      await audit(tx, { userId: me.userId, action: 'HR_DETAILS_UPDATED', entity: 'employee', entityId: id, oldValue: mask(this.shape(emp)), newValue: mask(this.shape(fresh)), ip: req.ip });
    });
    return this.shape((await this.target(id, me)).emp);
  }

  // ───────── Nominees ─────────
  private nomineeRows(id: string) { return this.prisma.employeeNominee.findMany({ where: { employeeId: id }, orderBy: [{ createdAt: 'asc' }, { name: 'asc' }] }); }
  private nomineeShape = (n: Awaited<ReturnType<HrController['nomineeRows']>>[number]) => ({ id: n.id, name: n.name, relationship: n.relationship, dateOfBirth: d(n.dateOfBirth), purpose: n.purpose, sharePercent: Number(n.sharePercent) });

  @Get('employees/:id/nominees')
  async getNominees(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal) {
    await this.target(id, me);
    return (await this.nomineeRows(id)).map(this.nomineeShape);
  }

  /** The whole list is replaced at once so the shares can be checked together. */
  @Put('employees/:id/nominees')
  async putNominees(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(nominees)) b: z.infer<typeof nominees>, @CurrentUser() me: Principal, @Req() req: Request) {
    await this.target(id, me);
    for (const [label, match] of [['PF', ['PF', 'BOTH']], ['gratuity', ['GRATUITY', 'BOTH']]] as const) {
      const rows = b.nominees.filter((n) => match.includes(n.purpose as never));
      const total = rows.reduce((s, n) => s + Math.round(n.sharePercent * 100), 0);
      if (rows.length && total !== 10000) throw new BadRequestException(`nominees: ${label} shares add up to ${total / 100}%, they must add up to 100%`);
    }
    const before = await this.nomineeRows(id);
    await this.prisma.$transaction(async (tx) => {
      await tx.employeeNominee.deleteMany({ where: { employeeId: id } });
      if (b.nominees.length) await tx.employeeNominee.createMany({ data: b.nominees.map((n, i) => ({ employeeId: id, ...n, dateOfBirth: n.dateOfBirth ? new Date(n.dateOfBirth) : null, createdAt: new Date(Date.now() + i) })) });
      await audit(tx, { userId: me.userId, action: 'NOMINEES_UPDATED', entity: 'employee', entityId: id, oldValue: before.map(this.nomineeShape), newValue: b.nominees, ip: req.ip });
    });
    return (await this.nomineeRows(id)).map(this.nomineeShape);
  }

  // ───────── Documents ─────────
  private docShape = (x: { id: string; kind: string; title: string; expiryDate: Date | null; contentType: string; sizeBytes: number; createdAt: Date }) => ({
    id: x.id, kind: x.kind, title: x.title, expiryDate: d(x.expiryDate), contentType: x.contentType, sizeBytes: x.sizeBytes, uploadedAt: x.createdAt, status: docStatus(x.expiryDate),
  });
  private docSelect = { id: true, kind: true, title: true, expiryDate: true, contentType: true, sizeBytes: true, createdAt: true } as const;

  @Get('employees/:id/documents')
  async documents(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal) {
    await this.target(id, me);
    return (await this.prisma.employeeDocument.findMany({ where: { employeeId: id }, select: this.docSelect, orderBy: { createdAt: 'desc' } })).map(this.docShape);
  }

  /** Body: { kind, title, expiryDate?, file: "data:...;base64,..." or plain base64 }. PDF, JPEG, PNG or WebP, up to 1 MB. */
  @Post('employees/:id/documents')
  async addDocument(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(upload)) b: z.infer<typeof upload>, @CurrentUser() me: Principal, @Req() req: Request) {
    await this.target(id, me);
    const raw = b.file.replace(/^data:[^;]+;base64,/, '');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw new BadRequestException('file: not a valid file');
    const buf = Buffer.from(raw, 'base64');
    if (buf.length > MAX_DOC) throw new BadRequestException('file: too large, the limit is 1 MB. Scan at a lower resolution or send a PDF.');
    const type = fileType(buf);
    if (!type) throw new BadRequestException('file: use a PDF, JPEG, PNG or WebP file');
    if (await this.prisma.employeeDocument.count({ where: { employeeId: id } }) >= MAX_DOCS) throw new BadRequestException(`You can keep up to ${MAX_DOCS} documents. Delete an old one first.`);
    const row = await this.prisma.employeeDocument.create({ data: { employeeId: id, kind: b.kind, title: b.title, expiryDate: b.expiryDate ? new Date(b.expiryDate) : null, contentType: type, sizeBytes: buf.length, data: Uint8Array.from(buf), uploadedBy: me.userId }, select: this.docSelect });
    await audit(this.prisma, { userId: me.userId, action: 'DOCUMENT_ADDED', entity: 'employee', entityId: id, newValue: { kind: b.kind, title: b.title, expiryDate: b.expiryDate ?? null }, ip: req.ip });
    return this.docShape(row);
  }

  private async docFor(docId: string, me: Principal) {
    const doc = await this.prisma.employeeDocument.findFirst({ where: { id: docId, employee: { organizationId: me.organizationId } } });
    if (!doc) throw new NotFoundException('Document not found');
    await this.target(doc.employeeId, me);
    return doc;
  }

  @Get('documents/:docId/file')
  async file(@Param('docId', ParseUUIDPipe) docId: string, @CurrentUser() me: Principal, @Req() req: Request, @Res() res: Response) {
    const doc = await this.docFor(docId, me);
    if (doc.employeeId !== me.employeeId) await audit(this.prisma, { userId: me.userId, action: 'DOCUMENT_VIEWED', entity: 'employee', entityId: doc.employeeId, newValue: { title: doc.title }, ip: req.ip });
    const name = `${doc.title.replace(/[^A-Za-z0-9 ._-]/g, '').trim() || 'document'}.${EXT[doc.contentType as keyof typeof EXT]}`;
    res.set({ 'Content-Type': doc.contentType, 'Content-Disposition': `attachment; filename="${name}"`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store', 'Content-Length': String(doc.data.length) }).end(Buffer.from(doc.data));
  }

  @Delete('documents/:docId')
  @HttpCode(204)
  async removeDocument(@Param('docId', ParseUUIDPipe) docId: string, @CurrentUser() me: Principal, @Req() req: Request) {
    const doc = await this.docFor(docId, me);
    await this.prisma.$transaction(async (tx) => {
      await tx.employeeDocument.delete({ where: { id: docId } });
      await audit(tx, { userId: me.userId, action: 'DOCUMENT_DELETED', entity: 'employee', entityId: doc.employeeId, oldValue: { kind: doc.kind, title: doc.title }, ip: req.ip });
    });
  }

  /** Documents that have expired or expire within 30 days: everyone's for HR, only your own for others. */
  @Get('hr/reminders')
  async reminders(@CurrentUser() me: Principal) {
    const limit = new Date(today().getTime() + 30 * DAY);
    const rows = await this.prisma.employeeDocument.findMany({
      where: { expiryDate: { not: null, lte: limit }, employee: { organizationId: me.organizationId, status: { not: 'LEFT' }, ...(this.editor(me) ? {} : { id: me.employeeId }) } },
      select: { id: true, kind: true, title: true, expiryDate: true, employee: { select: { id: true, name: true, code: true } } }, orderBy: { expiryDate: 'asc' },
    });
    return rows.map((r) => ({ id: r.id, employeeId: r.employee.id, employee: r.employee.name, code: r.employee.code, kind: r.kind, title: r.title, expiryDate: d(r.expiryDate), daysLeft: Math.round((r.expiryDate!.getTime() - today().getTime()) / DAY), status: docStatus(r.expiryDate) }));
  }
}
