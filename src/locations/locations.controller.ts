import { BadRequestException, Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { audit } from '../audit/audit';
import { CurrentUser, OwnerOnly, type Principal } from '../auth/decorators';
import { assertGstinMatchesState, json } from '../common/json';
import { nextCode } from '../common/codes';
import { optionalCode, gstin, required, stateCode } from '../common/schemas';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';

const fields = {
  name: required(200),
  address: required(500),
  district: z.string().trim().max(100).nullable().optional(),
  stateCode,
  gstin: gstin.nullable().optional(),
};
const createBody = z.strictObject({ ...fields, code: optionalCode, type: z.enum(['CENTRAL_WAREHOUSE', 'GODOWN', 'OUTLET']) });
const updateBody = z.strictObject({ ...fields, isActive: z.boolean() }).partial();
const companyBody = z.strictObject({ name: required(200), address: required(500), stateCode, gstin: gstin.nullable().optional(),
  phone: z.string().trim().max(20).nullable().optional(), email: z.string().trim().max(200).nullable().optional(), bankName: z.string().trim().max(100).nullable().optional(), bankAccount: z.string().trim().max(30).nullable().optional(),
  bankIfsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'is not a valid IFSC code').nullable().optional(), bankBranch: z.string().trim().max(100).nullable().optional(), invoiceTerms: z.string().trim().max(1000).nullable().optional(), autoInvoice: z.boolean().optional(), autoDownloadInvoice: z.boolean().optional() });

@Controller()
export class LocationsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('company')
  async company(@CurrentUser() me: Principal) {
    const { logo, logoType, ...rest } = await this.prisma.organization.findUniqueOrThrow({ where: { id: me.organizationId } });
    void logoType;
    return { ...rest, hasLogo: !!logo };
  }

  @Get('company/logo')
  async logo(@CurrentUser() me: Principal, @Res() res: Response) {
    const o = await this.prisma.organization.findUniqueOrThrow({ where: { id: me.organizationId }, select: { logo: true, logoType: true } });
    if (!o.logo) { res.status(404).json({ message: 'No logo has been uploaded' }); return; }
    res.set({ 'Content-Type': o.logoType ?? 'image/png', 'Cache-Control': 'private, max-age=60', 'X-Content-Type-Options': 'nosniff' }).end(Buffer.from(o.logo));
  }

  /** The logo is printed on invoices: a PNG or JPEG up to 300 KB, sent as a data URL. */
  @Put('company/logo')
  @OwnerOnly()
  async setLogo(@Body() body: { image?: string }, @CurrentUser() me: Principal, @Req() req: Request) {
    const m = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(body?.image ?? '');
    if (!m) throw new BadRequestException('image: choose a PNG or JPEG picture');
    const buf = Buffer.from(m[2]!, 'base64');
    if (buf.length > 300 * 1024) throw new BadRequestException('image: the logo must be 300 KB or smaller');
    const png = buf.length > 8 && buf.subarray(1, 4).toString('latin1') === 'PNG', jpg = buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    if ((m[1] === 'image/png' && !png) || (m[1] === 'image/jpeg' && !jpg)) throw new BadRequestException('image: the file is not a real PNG or JPEG');
    await this.prisma.organization.update({ where: { id: me.organizationId }, data: { logo: buf, logoType: m[1] } });
    await audit(this.prisma, { userId: me.userId, action: 'COMPANY_LOGO_SET', entity: 'organization', entityId: me.organizationId, ip: req.ip });
    return { ok: true };
  }

  @Delete('company/logo')
  @OwnerOnly()
  async removeLogo(@CurrentUser() me: Principal, @Req() req: Request) {
    await this.prisma.organization.update({ where: { id: me.organizationId }, data: { logo: null, logoType: null } });
    await audit(this.prisma, { userId: me.userId, action: 'COMPANY_LOGO_REMOVED', entity: 'organization', entityId: me.organizationId, ip: req.ip });
    return { ok: true };
  }

  @Patch('company')
  @OwnerOnly()
  async updateCompany(@Body(new ZodPipe(companyBody)) body: z.infer<typeof companyBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    assertGstinMatchesState(body.gstin, body.stateCode);
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.organization.findUniqueOrThrow({ where: { id: me.organizationId }, omit: { logo: true } });
      const after = await tx.organization.update({ where: { id: me.organizationId }, data: body, omit: { logo: true } });
      await audit(tx, { userId: me.userId, action: 'COMPANY_UPDATED', entity: 'organization', entityId: after.id, oldValue: json(before), newValue: json(after), ip: req.ip });
      return after;
    });
  }

  /** Any signed-in user needs location names for drop-down lists. */
  @Get('locations')
  list(@CurrentUser() me: Principal) {
    return this.prisma.location.findMany({ where: { organizationId: me.organizationId }, orderBy: { code: 'asc' } });
  }

  @Post('locations')
  @OwnerOnly()
  async create(@Body(new ZodPipe(createBody)) body: z.infer<typeof createBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    assertGstinMatchesState(body.gstin, body.stateCode);
    return this.prisma.$transaction(async (tx) => {
      const gen = body.code || await nextCode(tx, body.type === 'CENTRAL_WAREHOUSE' ? 'warehouse' : body.type === 'GODOWN' ? 'godown' : 'outlet', me.organizationId);
      const row = await tx.location.create({ data: { ...body, code: gen, organizationId: me.organizationId } });
      await audit(tx, { userId: me.userId, action: 'LOCATION_CREATED', entity: 'location', entityId: row.id, newValue: json(row), ip: req.ip });
      return row;
    });
  }

  @Patch('locations/:id')
  @OwnerOnly()
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateBody)) body: z.infer<typeof updateBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.location.findFirstOrThrow({ where: { id, organizationId: me.organizationId } });
      assertGstinMatchesState(body.gstin === undefined ? before.gstin : body.gstin, body.stateCode ?? before.stateCode);
      const after = await tx.location.update({ where: { id }, data: body });
      await audit(tx, { userId: me.userId, action: 'LOCATION_UPDATED', entity: 'location', entityId: id, oldValue: json(before), newValue: json(after), ip: req.ip });
      return after;
    });
  }
}
