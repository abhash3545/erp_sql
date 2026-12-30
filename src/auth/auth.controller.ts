import { Body, Controller, Get, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { CookieOptions, Request, Response } from 'express';
import { z } from 'zod';
import { password } from '../common/schemas';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService, SESSION_COOKIE, SESSION_MAX_MS } from './auth.service';
import { AllowTemporaryPassword, CurrentUser, type Principal, Public } from './decorators';
import { LoginRateLimit } from './rate-limit.guard';

const loginBody = z.strictObject({ identifier: z.string().min(3).max(200), password: z.string().min(1).max(128) });
const changeBody = z.strictObject({ currentPassword: z.string().min(1).max(128), newPassword: password });

const cookie = (): CookieOptions => ({
  httpOnly: true,
  sameSite: 'strict',
  secure: process.env.NODE_ENV === 'production',
  path: '/',
});

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly prisma: PrismaService) {}

  @Public()
  @UseGuards(LoginRateLimit)
  @Post('login')
  @HttpCode(204)
  async login(
    @Body(new ZodPipe(loginBody)) body: z.infer<typeof loginBody>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const token = await this.auth.login(body.identifier, body.password, req.ip);
    res.cookie(SESSION_COOKIE, token, { ...cookie(), maxAge: SESSION_MAX_MS });
  }

  @AllowTemporaryPassword()
  @Get('me')
  async me(@CurrentUser() { name, role, isOwner, mustChangePassword, permissions, employeeId }: Principal) {
    const photo = await this.prisma.employeePhoto.findUnique({ where: { employeeId }, select: { updatedAt: true } });
    return { name, role, isOwner, mustChangePassword, permissions, employeeId, photoVersion: photo?.updatedAt.getTime() ?? null };
  }

  @AllowTemporaryPassword()
  @Post('logout')
  @HttpCode(204)
  async logout(@CurrentUser() user: Principal, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(user, req.ip);
    res.clearCookie(SESSION_COOKIE, cookie());
  }

  @AllowTemporaryPassword()
  @Post('change-password')
  @HttpCode(204)
  async change(
    @Body(new ZodPipe(changeBody)) body: z.infer<typeof changeBody>,
    @CurrentUser() user: Principal,
    @Req() req: Request,
  ) {
    await this.auth.changePassword(user, body.currentPassword, body.newPassword, req.ip);
  }
}
