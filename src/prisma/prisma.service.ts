import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '@prisma/client';
import { loadEnv } from '../config/env';
import { dbConfig } from './db-config';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor() {
    super({ adapter: new PrismaMariaDb(dbConfig(loadEnv().DATABASE_URL)) });
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
