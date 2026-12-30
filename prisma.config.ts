import 'dotenv/config';
import path from 'node:path';
import { defineConfig } from 'prisma/config';

// Tables are created by scripts/apply-migrations.js (npm run db:migrate); Prisma is used only for the client.
export default defineConfig({ schema: path.join('prisma', 'schema.prisma') });
