import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Delete, HttpCode } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { audit } from '../audit/audit';
import { JournalService } from '../accounting/journal.service';
import { CurrentUser, type Principal, Require } from '../auth/decorators';
import { fmtDate, isoDate, toDate } from '../common/dates';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { locationScope } from './inventory.controller';
import { StockService } from './stock.service';

const level = z.strictObject({ locationId: z.uuid(), productId: z.uuid(), levelBags: z.coerce.number().int().min(0).max(1_000_000) });
const countLines = z.array(z.strictObject({ productId: z.uuid(), countedBags: z.coerce.number().int().min(0).max(1_000_000) })).min(1).max(200);
const countBody = z.strictObject({ locationId: z.uuid(), countDate: isoDate, note: z.string().trim().max(300).optional(), lines: countLines });
const range = z.object({ from: isoDate.optional(), to: isoDate.optional() });
const pad = (n: number) => `CNT-${String(n).padStart(5, '0')}`;

/** Reorder levels and physical-count sheets (many products counted together, one approval). */
@Controller('stock')
export class StockOpsController {
  constructor(private readonly prisma: PrismaService, private readonly stock: StockService, private readonly books: JournalService) {}

  private async place(id: string, me: Principal) {
    if (me.role === 'Outlet Manager' && id !== me.locationId) throw new ForbiddenException('You can only work on your own outlet');
    const l = await this.prisma.location.findFirst({ where: { id, organizationId: me.organizationId, isActive: true } });
    if (!l) throw new BadRequestException('locationId: unknown location');
    return l;
  }

  // ───────── Reorder levels ─────────
  @Get('reorder')
  @Require('inventory', 'view')
  async reorder(@CurrentUser() me: Principal) {
    const scope = locationScope(me);
    const levels = await this.prisma.reorderLevel.findMany({ where: { ...scope } });
    const [locs, prods, bal] = await Promise.all([
      this.prisma.location.findMany({ where: { organizationId: me.organizationId } }),
      this.prisma.product.findMany({ select: { id: true, sku: true, name: true } }),
      this.prisma.stockBalance.findMany({ where: { ...scope } }),
    ]);
    return levels.map((l) => {
      const have = bal.find((b) => b.locationId === l.locationId && b.productId === l.productId)?.bags ?? 0;
      const p = prods.find((x) => x.id === l.productId);
      return { id: `${l.locationId}:${l.productId}`, locationId: l.locationId, productId: l.productId, location: locs.find((x) => x.id === l.locationId)?.name ?? '', sku: p?.sku ?? '', product: p?.name ?? '', bags: have, levelBags: l.levelBags, status: have <= l.levelBags ? 'Low' : 'OK', toOrder: Math.max(0, l.levelBags - have) };
    }).sort((a, b) => (a.status === b.status ? a.location.localeCompare(b.location) : a.status === 'Low' ? -1 : 1));
  }

  @Put('reorder')
  @Require('inventory', 'edit')
  async setLevel(@Body(new ZodPipe(level)) b: z.infer<typeof level>, @CurrentUser() me: Principal, @Req() req: Request) {
    await this.place(b.locationId, me);
    await this.prisma.product.findFirstOrThrow({ where: { id: b.productId } });
    await this.prisma.reorderLevel.upsert({ where: { locationId_productId: { locationId: b.locationId, productId: b.productId } }, create: b, update: { levelBags: b.levelBags } });
    await audit(this.prisma, { userId: me.userId, action: 'REORDER_LEVEL_SET', entity: 'location', entityId: b.locationId, newValue: b, ip: req.ip });
    return { ok: true };
  }

  // ───────── Count sheets ─────────
  @Get('counts')
  @Require('inventory', 'view')
  async counts(@CurrentUser() me: Principal) {
    const rows = await this.prisma.stockCount.findMany({ where: { ...locationScope(me), location: { organizationId: me.organizationId } }, include: { lines: true }, orderBy: { number: 'desc' }, take: 200 });
    const locs = new Map((await this.prisma.location.findMany({ where: { organizationId: me.organizationId } })).map((l) => [l.id, l.name]));
    return rows.map((c) => ({ id: c.id, number: pad(c.number), date: fmtDate(c.countDate), location: locs.get(c.locationId) ?? '', products: c.lines.length, difference: c.status === 'POSTED' ? c.lines.reduce((s, l) => s + l.countedBags - l.bookBags, 0) : null, status: c.status, note: c.note ?? '' }));
  }

  @Get('counts/variances')
  @Require('inventory', 'view')
  async variances(@Query(new ZodPipe(range)) q: z.infer<typeof range>, @CurrentUser() me: Principal) {
    const lines = await this.prisma.stockCountLine.findMany({ where: { count: { status: 'POSTED', ...locationScope(me), location: { organizationId: me.organizationId }, ...(q.from || q.to ? { countDate: { ...(q.from ? { gte: toDate(q.from) } : {}), ...(q.to ? { lte: toDate(q.to) } : {}) } } : {}) } }, include: { count: true } });
    const prods = new Map((await this.prisma.product.findMany()).map((p) => [p.id, p]));
    const locs = new Map((await this.prisma.location.findMany({ where: { organizationId: me.organizationId } })).map((l) => [l.id, l.name]));
    return lines.filter((l) => l.countedBags !== l.bookBags).sort((a, b) => b.count.countDate.getTime() - a.count.countDate.getTime())
      .map((l) => ({ id: l.id, date: fmtDate(l.count.countDate), count: pad(l.count.number), location: locs.get(l.count.locationId) ?? '', sku: prods.get(l.productId)?.sku ?? '', product: prods.get(l.productId)?.name ?? '', bookBags: l.bookBags, countedBags: l.countedBags, difference: l.countedBags - l.bookBags }));
  }

  @Get('counts/:id')
  @Require('inventory', 'view')
  async count(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal) {
    const c = await this.prisma.stockCount.findFirst({ where: { id, ...locationScope(me), location: { organizationId: me.organizationId } }, include: { lines: true } });
    if (!c) throw new NotFoundException('Count sheet not found');
    const prods = new Map((await this.prisma.product.findMany()).map((p) => [p.id, p]));
    return { id: c.id, number: pad(c.number), date: fmtDate(c.countDate), locationId: c.locationId, status: c.status, note: c.note ?? '', lines: c.lines.map((l) => ({ productId: l.productId, sku: prods.get(l.productId)?.sku ?? '', product: prods.get(l.productId)?.name ?? '', bookBags: l.bookBags, countedBags: l.countedBags })) };
  }

  private async checkLines(lines: z.infer<typeof countLines>) {
    if (new Set(lines.map((l) => l.productId)).size !== lines.length) throw new BadRequestException('lines: each product can appear once');
    if ((await this.prisma.product.count({ where: { id: { in: lines.map((l) => l.productId) } } })) !== lines.length) throw new BadRequestException('lines: unknown product');
  }

  @Post('counts')
  @Require('inventory', 'create')
  async createCount(@Body(new ZodPipe(countBody)) b: z.infer<typeof countBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    await this.place(b.locationId, me); await this.checkLines(b.lines);
    if (b.countDate > new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10)) throw new BadRequestException('countDate: cannot be in the future');
    const c = await this.prisma.stockCount.create({ data: { locationId: b.locationId, countDate: toDate(b.countDate), note: b.note ?? null, createdBy: me.userId, lines: { create: b.lines } } });
    await audit(this.prisma, { userId: me.userId, action: 'STOCK_COUNT_CREATED', entity: 'stock_count', entityId: c.id, ip: req.ip });
    return { id: c.id, number: pad(c.number) };
  }

  @Put('counts/:id')
  @Require('inventory', 'edit')
  async editCount(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(z.strictObject({ lines: countLines }))) b: { lines: z.infer<typeof countLines> }, @CurrentUser() me: Principal) {
    const c = await this.prisma.stockCount.findFirst({ where: { id, ...locationScope(me), location: { organizationId: me.organizationId } } });
    if (!c) throw new NotFoundException('Count sheet not found');
    if (c.status !== 'DRAFT') throw new BadRequestException('A posted count cannot be changed');
    await this.checkLines(b.lines);
    await this.prisma.$transaction([this.prisma.stockCountLine.deleteMany({ where: { countId: id } }), this.prisma.stockCountLine.createMany({ data: b.lines.map((l) => ({ countId: id, ...l })) })]);
    return { id };
  }

  @Delete('counts/:id')
  @Require('inventory', 'edit')
  @HttpCode(204)
  async dropCount(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal) {
    const c = await this.prisma.stockCount.findFirst({ where: { id, ...locationScope(me), location: { organizationId: me.organizationId } } });
    if (!c) throw new NotFoundException('Count sheet not found');
    if (c.status !== 'DRAFT') throw new BadRequestException('A posted count cannot be deleted');
    await this.prisma.stockCount.delete({ where: { id } });
  }

  /** Compares each counted figure with the book balance at this moment, and corrects stock and its value together. */
  @Post('counts/:id/post')
  @Require('inventory', 'approve')
  post(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal, @Req() req: Request) {
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.stockCount.findFirst({ where: { id, ...locationScope(me), location: { organizationId: me.organizationId } }, include: { lines: true } });
      if (!c) throw new NotFoundException('Count sheet not found');
      if (c.status !== 'DRAFT') throw new BadRequestException('This count is already posted');
      let net = 0;
      for (const l of c.lines) {
        const book = await this.stock.lockedBalance(tx, c.locationId, l.productId);
        const diff = l.countedBags - book;
        await tx.stockCountLine.update({ where: { id: l.id }, data: { bookBags: book } });
        if (diff === 0) continue;
        net += diff;
        await this.stock.post(tx, { locationId: c.locationId, productId: l.productId, bags: diff, type: 'COUNT_ADJUSTMENT', postingDate: c.countDate, refType: 'STOCK_COUNT', refId: c.id, userId: me.userId, note: `Count ${pad(c.number)}` });
        await this.books.stockValue(tx, { productId: l.productId, bags: diff, kind: 'COUNT', date: c.countDate, userId: me.userId, locationId: c.locationId, refType: 'STOCK_COUNT', refId: c.id, narration: `Physical count ${pad(c.number)}` });
      }
      await tx.stockCount.update({ where: { id }, data: { status: 'POSTED', postedBy: me.userId, postedAt: new Date() } });
      await audit(tx, { userId: me.userId, action: 'STOCK_COUNT_POSTED', entity: 'stock_count', entityId: id, newValue: { netBags: net }, ip: req.ip });
      return { netBags: net };
    });
  }
}
