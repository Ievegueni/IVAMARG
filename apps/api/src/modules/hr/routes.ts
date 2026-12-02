import multipart from '@fastify/multipart';
import { attendanceSheetSchema, biometricImportSchema, loanDecisionSchema, salaryPaymentSchema, employeeSchema, leaveSchema, listQuerySchema, salaryLoanSchema, MAX_UPLOAD_MB, payslipUpdateSchema } from '@ivamarg/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit, ctxOf } from '../../lib/audit';
import { readUpload } from '../documents/routes';
import { notFound } from '../../lib/errors';
import { toPdf, toXlsx } from '../reports/render';
import { payslipFromToken, sendPayslips } from './alerts';
import { payslipsPdf } from './pdf';
import * as hr from './service';

type Id = { Params: { id: string } };
const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mês inválido (AAAA-MM)');

export async function hrRoutes(app: FastifyInstance) {
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: 1 }, throwFileSizeLimit: false });
  const view = { preHandler: app.guard('hr.view') };
  const create = { preHandler: app.guard('hr.create') };
  const edit = { preHandler: app.guard('hr.edit') };
  const approve = { preHandler: app.guard('hr.approve') };

  app.get('/employees', view, (req) => hr.listEmployees(listQuerySchema.extend({ status: z.string().optional(), department: z.string().optional() }).parse(req.query)));
  app.get<Id>('/employees/:id', view, (req) => hr.getEmployee(req.params.id));
  app.post('/employees', create, (req) => hr.createEmployee(ctxOf(req), employeeSchema.parse(req.body)));
  app.patch<Id>('/employees/:id', edit, (req) => hr.updateEmployee(ctxOf(req), req.params.id, employeeSchema.partial().parse(req.body)));
  app.delete<Id>('/employees/:id', { preHandler: app.guard('hr.delete') }, async (req, reply) => {
    await hr.deleteEmployee(ctxOf(req), req.params.id);
    return reply.code(204).send();
  });

  // Coordenadas bancárias para pagamentos (lista, PDF ou Excel).
  const bankQuery = z.object({ period: period.optional().or(z.literal('').transform(() => undefined)), department: z.string().optional(), bank: z.string().optional() });
  app.get('/bank-details', view, (req) => hr.bankDetails(bankQuery.parse(req.query)));
  app.get<{ Querystring: unknown }>('/bank-details/export', { preHandler: app.guard('hr.export') }, async (req, reply) => {
    const q = bankQuery.extend({ format: z.enum(['pdf', 'xlsx']).default('pdf') }).parse(req.query);
    const data = await hr.bankDetailsReport(q);
    await audit(ctxOf(req), { entity: 'Employee', action: 'export_bank_details', after: q });
    const name = `coordenadas-bancarias${data.period ? `-${data.period}` : ''}.${q.format}`;
    return q.format === 'pdf'
      ? reply.type('application/pdf').header('Content-Disposition', `inline; filename="${name}"`).send(await toPdf(data.report, data.company))
      : reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('Content-Disposition', `attachment; filename="${name}"`).send(await toXlsx(data.report));
  });

  app.get('/attendance', view, (req) => hr.attendanceSheet(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse(req.query).date));
  app.put('/attendance', edit, (req) => hr.saveAttendance(ctxOf(req), attendanceSheetSchema.parse(req.body)));
  // Marcações já lidas no browser (CSV/Excel do relógio); ficheiros de vários meses passam do limite padrão de 1 MB.
  app.post('/attendance/import', { ...edit, bodyLimit: 30 * 1024 * 1024 }, (req) => hr.importBiometric(ctxOf(req), biometricImportSchema.parse(req.body)));
  // Assiduidade de um trabalhador num período, em PDF ou Excel.
  app.get<Id & { Querystring: unknown }>('/employees/:id/attendance', { preHandler: app.guard('hr.export') }, async (req, reply) => {
    const q = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), format: z.enum(['pdf', 'xlsx']).default('pdf') }).parse(req.query);
    const data = await hr.employeeAttendanceReport(req.params.id, q.from, q.to);
    await audit(ctxOf(req), { entity: 'Employee', entityId: req.params.id, action: 'export_attendance', after: q });
    const name = `assiduidade-${data.number}-${q.from}-${q.to}.${q.format}`;
    return q.format === 'pdf'
      ? reply.type('application/pdf').header('Content-Disposition', `inline; filename="${name}"`).send(await toPdf(data.report, data.company))
      : reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('Content-Disposition', `attachment; filename="${name}"`).send(await toXlsx(data.report));
  });
  app.get('/attendance/month', view, (req) => hr.attendanceMonth(z.object({ period }).parse(req.query).period));

  app.get('/leaves', view, (req) => hr.listLeaves(listQuerySchema.extend({ status: z.string().optional(), employeeId: z.string().optional() }).parse(req.query)));
  app.post('/leaves', create, (req) => hr.createLeave(ctxOf(req), leaveSchema.parse(req.body)));
  app.post<Id>('/leaves/:id/decision', approve, (req) => {
    const b = z.object({ status: z.enum(['APPROVED', 'REJECTED', 'CANCELLED']), comment: z.string().trim().optional().nullable().transform((v) => v || null) }).parse(req.body);
    return hr.decideLeave(ctxOf(req), req.params.id, b.status, b.comment);
  });

  app.post<Id>('/leaves/:id/attachment', { ...create, bodyLimit: (MAX_UPLOAD_MB + 1) * 1024 * 1024 }, async (req) => hr.attachLeaveFile(ctxOf(req), req.params.id, (await readUpload(req)).file));
  app.get<Id>('/leaves/:id/attachment', view, (req) => hr.leaveFileUrl(ctxOf(req), req.params.id));

  app.get('/payroll', view, () => hr.listRuns());
  app.get<Id>('/payroll/:id', view, (req) => hr.getRun(req.params.id));
  app.post('/payroll', edit, (req) => hr.generateRun(ctxOf(req), z.object({ period }).parse(req.body).period));
  app.get('/loans', view, (req) => hr.listAllLoans(listQuerySchema.extend({ status: z.string().optional() }).parse(req.query)));
  app.post('/loans', create, (req) => hr.createLoan(ctxOf(req), salaryLoanSchema.parse(req.body)));
  app.post<Id>('/loans/:id/decision', approve, (req) => hr.decideLoan(ctxOf(req), req.params.id, loanDecisionSchema.parse(req.body)));
  app.post<Id>('/loans/:id/cancel', approve, (req) => hr.cancelLoan(ctxOf(req), req.params.id));
  app.patch<Id>('/payslips/:id', edit, (req) => hr.updatePayslip(ctxOf(req), req.params.id, payslipUpdateSchema.parse(req.body)));
  app.post<Id>('/payroll/:id/status', approve, (req) => hr.setRunStatus(ctxOf(req), req.params.id, z.object({ status: z.enum(['APPROVED', 'DRAFT']) }).parse(req.body).status));
  app.post<Id>('/payroll/:id/payments', approve, (req) => hr.paySalaries(ctxOf(req), req.params.id, salaryPaymentSchema.parse(req.body)));
  app.post<Id>('/salary-payments/:id/cancel', approve, (req) => hr.cancelSalaryPayment(ctxOf(req), req.params.id));
  app.post<Id>('/payroll/:id/send', approve, async (req) => {
    const { payslipIds } = z.object({ payslipIds: z.array(z.string().min(1)).min(1, 'Seleccione pelo menos um trabalhador') }).parse(req.body);
    const r = await sendPayslips(req.params.id, payslipIds);
    await audit(ctxOf(req), { entity: 'PayrollRun', entityId: req.params.id, action: 'send_payslips', after: { payslipIds, ...r } });
    return r;
  });
  // Link enviado ao trabalhador por SMS/email: sem login, token assinado e temporário.
  app.get<{ Params: { token: string } }>('/recibo/:token', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const id = payslipFromToken(req.params.token);
    const slip = id && (await hr.payslipRun(id));
    if (!slip) throw notFound('Recibo (link expirado ou inválido)');
    await audit({ ip: req.ip }, { entity: 'Payslip', entityId: slip.payslipId, action: 'view_link' });
    return reply.type('application/pdf').header('Content-Disposition', `inline; filename="recibo-${slip.run.period}.pdf"`).send(await payslipsPdf(slip.run, slip.employeeId));
  });
  app.get<Id & { Querystring: { employeeId?: string } }>('/payroll/:id/pdf', { preHandler: app.guard('hr.export') }, async (req, reply) => {
    const run = await hr.getRun(req.params.id);
    await audit(ctxOf(req), { entity: 'PayrollRun', entityId: run.id, action: 'pdf', after: { employeeId: req.query.employeeId } });
    return reply.type('application/pdf').header('Content-Disposition', `inline; filename="recibos-${run.period}.pdf"`).send(await payslipsPdf(run, req.query.employeeId));
  });
}
