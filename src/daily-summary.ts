/**
 * Prints the owner's daily summary and, only if SMTP_HOST, SMTP_USER, SMTP_PASS, MAIL_FROM and MAIL_TO are all set, emails it.
 * Run it from a scheduler (Render cron job): `node dist/daily-summary.js [YYYY-MM-DD]`. Sending has not been tested against a real mail server.
 */
import 'reflect-metadata';
import 'dotenv/config';
import { JournalService } from './accounting/journal.service';
import { InsightsController } from './reports/insights.controller';
import { PrismaService } from './prisma/prisma.service';

async function main() {
  const prisma = new PrismaService();
  const org = await prisma.organization.findFirstOrThrow();
  const date = process.argv[2] ?? new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
  const s = await new InsightsController(prisma, new JournalService()).summary(org.id, date);
  const inr = (n: number) => `Rs ${n.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
  const text = [`${org.name} daily summary for ${date}`, '', `Invoices: ${s.invoices}`, `Sales: ${inr(s.sales)}`, `Collections: ${inr(s.collections)}`, `Payments and expenses: ${inr(s.payments)}`,
    `Cash and bank: ${inr(s.cashAndBank)}`, `Customers owe: ${inr(s.customersOwe)} (overdue ${inr(s.overdue)})`, `Orders waiting for approval: ${s.ordersAwaitingApproval}`, `Products below reorder level: ${s.belowReorderLevel}`].join('\n');
  console.log(text);
  const { SMTP_HOST, SMTP_USER, SMTP_PASS, MAIL_FROM, MAIL_TO } = process.env;
  if (SMTP_HOST && SMTP_USER && SMTP_PASS && MAIL_FROM && MAIL_TO) {
    const nodemailer = await import('nodemailer');
    await nodemailer.createTransport({ host: SMTP_HOST, port: Number(process.env.SMTP_PORT ?? 587), auth: { user: SMTP_USER, pass: SMTP_PASS } }).sendMail({ from: MAIL_FROM, to: MAIL_TO, subject: `Daily summary ${date}`, text });
    console.log('Email sent.');
  } else console.log('\n(Email not configured, printed only.)');
  await prisma.$disconnect();
}
main().catch((e) => { console.error(e.message); process.exit(1); });
