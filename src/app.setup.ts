import { INestApplication } from '@nestjs/common';
import express from 'express';
import helmet from 'helmet';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { AllExceptionsFilter } from './common/all-exceptions.filter';

const WEB_DIR = path.resolve(__dirname, '..', 'web', 'out');

/** The exported pages contain inline scripts; allow exactly those by hash. */
function inlineScriptHashes(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const hashes = new Set<string>();
  for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.html')) continue;
    const html = readFileSync(path.join(dir, file), 'utf8');
    for (const [, code] of html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
      hashes.add(`'sha256-${createHash('sha256').update(code).digest('base64')}'`);
    }
  }
  return [...hashes];
}

/** Shared by main.ts and tests so both run the same pipeline. */
export function configureApp(app: INestApplication) {
  const production = process.env.NODE_ENV === 'production';
  if (production) app.getHttpAdapter().getInstance().set('trust proxy', 1);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          // The invoice PDF is loaded into a hidden frame so the print dialog can open straight after creation.
          'frame-src': ["'self'", 'blob:'],
          'object-src': ["'self'", 'blob:'],
          'script-src': ["'self'", ...inlineScriptHashes(WEB_DIR)],
          // Would break plain-http testing on a local machine.
          'upgrade-insecure-requests': production ? [] : null,
        },
      },
    }),
  );
  app.use('/api', (_req: unknown, res: express.Response, next: express.NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(express.static(WEB_DIR));
  // Employee document and delivery-proof uploads (up to 1 MB as base64) need more room than the default JSON limit.
  // Wrapped in an arrow function: Nest skips its own body parser when it sees a middleware named jsonParser.
  const bigJson = express.json({ limit: '1500kb' });
  app.use(/^\/api\/v1\/(employees\/[^/]+\/documents|dispatches\/[^/]+\/pod|company\/logo)\/?$/, (req: express.Request, res: express.Response, next: express.NextFunction) => bigJson(req, res, next));
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableShutdownHooks();
}
