import { BadRequestException, Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { audit } from '../audit/audit';
import { CurrentUser, type Principal, Require } from '../auth/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { aadhaar, imageType, maskAadhaar, pan, spaceAadhaar } from './identity';

const MAX_PHOTO = 64 * 1024;
const identityBody = z.strictObject({ aadhaarNumber: aadhaar.nullable().optional().or(z.literal('').transform(() => null)), panNumber: pan.nullable().optional().or(z.literal('').transform(() => null)) });
const photoBody = z.strictObject({ image: z.string().min(20).max(Math.ceil((MAX_PHOTO * 4) / 3) + 16) });

@Controller()
export class ProfileController {
  constructor(private readonly prisma: PrismaService) {}

  private async identityOf(id: string, orgId: string) {
    const e = await this.prisma.employee.findFirst({ where: { id, organizationId: orgId }, select: { id: true, code: true, name: true, mobile: true, email: true, designation: true, department: true, aadhaarNumber: true, panNumber: true, photo: { select: { updatedAt: true } } } });
    if (!e) throw new NotFoundException('Employee not found');
    return e;
  }
  private shape(e: Awaited<ReturnType<ProfileController['identityOf']>>) {
    return { id: e.id, code: e.code, name: e.name, mobile: e.mobile, email: e.email, designation: e.designation, department: e.department, aadhaarNumber: spaceAadhaar(e.aadhaarNumber) ?? '', panNumber: e.panNumber ?? '', photoVersion: e.photo?.updatedAt.getTime() ?? null };
  }

  /** Every signed-in person can see and edit their own details. Their own Aadhaar is shown in full to them only. */
  @Get('profile')
  async mine(@CurrentUser() me: Principal) { return this.shape(await this.identityOf(me.employeeId, me.organizationId)); }

  @Patch('profile')
  async saveMine(@Body(new ZodPipe(identityBody)) b: z.infer<typeof identityBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    return this.save(me.employeeId, b, me, req);
  }

  /** Someone with employee-edit rights can complete or correct another person's details. Each full view is logged. */
  @Get('employees/:id/identity')
  @Require('employees', 'edit')
  async identity(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal, @Req() req: Request) {
    const e = await this.identityOf(id, me.organizationId);
    await audit(this.prisma, { userId: me.userId, action: 'IDENTITY_VIEWED', entity: 'employee', entityId: id, ip: req.ip });
    return this.shape(e);
  }

  @Patch('employees/:id/identity')
  @Require('employees', 'edit')
  async saveOther(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(identityBody)) b: z.infer<typeof identityBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    return this.save(id, b, me, req);
  }

  private async save(id: string, b: z.infer<typeof identityBody>, me: Principal, req: Request) {
    const before = await this.identityOf(id, me.organizationId);
    const data: { aadhaarNumber?: string | null; panNumber?: string | null } = {};
    if (b.aadhaarNumber !== undefined) data.aadhaarNumber = b.aadhaarNumber;
    if (b.panNumber !== undefined) data.panNumber = b.panNumber;
    for (const [k, col, label] of [['aadhaarNumber', 'aadhaarNumber', 'Aadhaar'], ['panNumber', 'panNumber', 'PAN']] as const) {
      const v = data[k];
      if (v && await this.prisma.employee.findFirst({ where: { organizationId: me.organizationId, [col]: v, id: { not: id } } })) throw new BadRequestException(`${k}: this ${label} number is already recorded for another employee`);
    }
    await this.prisma.employee.update({ where: { id }, data });
    // The audit trail records that it changed and the masked value, never the full Aadhaar number.
    await audit(this.prisma, { userId: me.userId, action: 'IDENTITY_UPDATED', entity: 'employee', entityId: id, oldValue: { aadhaar: maskAadhaar(before.aadhaarNumber), pan: before.panNumber }, newValue: { aadhaar: maskAadhaar(data.aadhaarNumber ?? before.aadhaarNumber), pan: data.panNumber ?? before.panNumber }, ip: req.ip });
    return this.shape(await this.identityOf(id, me.organizationId));
  }

  // ───────── Photo ─────────

  /** Body: { image: "data:image/jpeg;base64,..." } or plain base64. The page shrinks the picture first. */
  @Put('profile/photo')
  async setPhoto(@Body(new ZodPipe(photoBody)) b: z.infer<typeof photoBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    const raw = b.image.replace(/^data:[^;]+;base64,/, '');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw new BadRequestException('image: not a valid picture');
    const buf = Buffer.from(raw, 'base64');
    if (buf.length > MAX_PHOTO) throw new BadRequestException('image: too large. Use a smaller picture (under 64 KB).');
    const type = imageType(buf);
    if (!type) throw new BadRequestException('image: use a JPEG, PNG or WebP picture');
    const data = Uint8Array.from(buf);
    const row = await this.prisma.employeePhoto.upsert({ where: { employeeId: me.employeeId }, create: { employeeId: me.employeeId, contentType: type, data }, update: { contentType: type, data } });
    await audit(this.prisma, { userId: me.userId, action: 'PHOTO_CHANGED', entity: 'employee', entityId: me.employeeId, ip: req.ip });
    return { photoVersion: row.updatedAt.getTime() };
  }

  @Delete('profile/photo')
  @HttpCode(204)
  async removePhoto(@CurrentUser() me: Principal) { await this.prisma.employeePhoto.deleteMany({ where: { employeeId: me.employeeId } }); }

  /** Colleagues' pictures are visible to anyone signed in, like a staff directory. */
  @Get('employees/:id/photo')
  async photo(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal, @Res() res: Response) {
    const p = await this.prisma.employeePhoto.findFirst({ where: { employeeId: id, employee: { organizationId: me.organizationId } } });
    if (!p) throw new NotFoundException('No picture');
    res.set({ 'Content-Type': p.contentType, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Length': String(p.data.length) }).end(Buffer.from(p.data));
  }
}
