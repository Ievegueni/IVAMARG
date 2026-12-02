import { ATTENDANCE_STATUS, attendanceFromPunches, formatDate, businessDays, computePay, DEFAULT_SCHEDULE, loanDeductions, salaryInstalment, thirteenthOf, type loanDecisionSchema, type salaryLoanSchema, type salaryPaymentSchema, type Shift, type ListQuery, type PayrollRules, type WorkSchedule, attendanceSheetSchema, biometricImportSchema, employeeSchema, leaveSchema } from '@ivamarg/shared';
import { Prisma } from '@prisma/client';
import type { z } from 'zod';
import { audit, type Ctx } from '../../lib/audit';
import { AppError, notFound } from '../../lib/errors';
import { pageArgs, pageResult } from '../../lib/pagination';
import { prisma } from '../../lib/prisma';
import { nextNumber } from '../../lib/sequence';
import { getSetting } from '../../lib/settings';
import { putFile, signedUrl } from '../../lib/storage';
import type { ReportData } from '../reports/data';

const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
/** Limites do mês AAAA-MM em hora de Luanda (UTC+1, sem horário de verão). */
const monthRange = (period: string) => {
  const [y, m] = period.split('-').map(Number);
  return { from: new Date(Date.UTC(y, m - 1, 1, -1)), to: new Date(Date.UTC(y, m, 1, -1)), first: day(`${period}-01`), next: new Date(Date.UTC(y, m, 1)) };
};
const holidays = () => getSetting<string[]>('hr.holidays', []);

// ── Trabalhadores ──

type EmployeeData = z.output<typeof employeeSchema>;

export async function listEmployees(q: ListQuery & { status?: string; department?: string }) {
  const where = {
    deletedAt: null,
    ...(q.status && { status: q.status }),
    ...(q.department && { department: q.department }),
    ...(q.search && { OR: ['name', 'number', 'bi', 'nif', 'position'].map((f) => ({ [f]: { contains: q.search, mode: 'insensitive' as const } })) }),
  };
  const [items, total] = await Promise.all([
    prisma.employee.findMany({ where, include: { operator: { select: { id: true, code: true, name: true } }, biometrics: { select: { device: true, code: true } } }, ...pageArgs(q, ['name', 'number', 'hireDate', 'baseSalary'], { name: 'asc' }) }),
    prisma.employee.count({ where }),
  ]);
  return pageResult(items, total, q);
}

export async function getEmployee(id: string) {
  const e = await prisma.employee.findFirst({ where: { id, deletedAt: null }, include: { operator: { select: { id: true, code: true, name: true } }, biometrics: { select: { device: true, code: true } } } });
  if (!e) throw notFound('Trabalhador');
  const year = new Date().getUTCFullYear();
  const [leaves, payslips, loans] = await Promise.all([
    prisma.leave.findMany({ where: { employeeId: id }, orderBy: { startDate: 'desc' }, take: 20 }),
    prisma.payslip.findMany({ where: { employeeId: id }, include: { run: { select: { id: true, period: true, status: true } } }, orderBy: { run: { period: 'desc' } }, take: 12 }),
    listLoans(id),
  ]);
  return { ...e, leaves, payslips, loans, vacation: await vacationBalance(id, year, e.vacationDays) };
}

/** Um n.º por relógio: não pode estar atribuído a outro trabalhador nem repetido na ficha. */
async function checkBiometric(list: EmployeeData['biometrics'] | undefined, employeeId?: string) {
  if (!list?.length) return;
  const keys = list.map((b) => `${b.device}|${b.code}`);
  if (new Set(keys).size !== keys.length) throw new AppError(422, 'BIOMETRIC_DUPLICATE', 'O mesmo n.º está repetido no mesmo relógio');
  const taken = await prisma.employeeBiometric.findFirst({ where: { OR: list.map((b) => ({ device: b.device, code: b.code })), ...(employeeId && { employeeId: { not: employeeId } }) }, include: { employee: { select: { name: true } } } });
  if (taken) throw new AppError(409, 'BIOMETRIC_TAKEN', `O n.º ${taken.code} do relógio ${taken.device} já está atribuído a ${taken.employee.name}`);
}

async function checkOperator(operatorId: string | null, employeeId?: string) {
  if (!operatorId) return;
  const taken = await prisma.employee.findFirst({ where: { operatorId, deletedAt: null, ...(employeeId && { id: { not: employeeId } }) } });
  if (taken) throw new AppError(409, 'OPERATOR_TAKEN', `Este operador já está ligado a ${taken.name}`);
}

export async function createEmployee(ctx: Ctx, d: EmployeeData) {
  await checkOperator(d.operatorId);
  await checkBiometric(d.biometrics);
  const { biometrics, ...data } = d;
  return prisma.$transaction(async (tx) => {
    const e = await tx.employee.create({ data: { ...data, number: await nextNumber(tx, 'FUN'), createdById: ctx.userId, biometrics: { create: biometrics ?? [] } }, include: { biometrics: true } });
    await audit(ctx, { entity: 'Employee', entityId: e.id, action: 'create', after: e }, tx);
    return e;
  });
}

export async function updateEmployee(ctx: Ctx, id: string, d: Partial<EmployeeData>) {
  const before = await prisma.employee.findFirst({ where: { id, deletedAt: null }, include: { biometrics: true } });
  if (!before) throw notFound('Trabalhador');
  if (d.operatorId !== undefined) await checkOperator(d.operatorId, id);
  await checkBiometric(d.biometrics, id);
  const { biometrics, ...data } = d;
  const e = await prisma.employee.update({ where: { id }, data: { ...data, ...(biometrics && { biometrics: { deleteMany: {}, create: biometrics } }) }, include: { biometrics: true } });
  await audit(ctx, { entity: 'Employee', entityId: id, action: 'update', before, after: e });
  return e;
}

export async function deleteEmployee(ctx: Ctx, id: string) {
  const before = await prisma.employee.findFirst({ where: { id, deletedAt: null } });
  if (!before) throw notFound('Trabalhador');
  // Liberta o operador para poder ser ligado a outro trabalhador; o histórico fica.
  await prisma.employee.update({ where: { id }, data: { deletedAt: new Date(), operatorId: null, status: 'TERMINATED', biometrics: { deleteMany: {} } } });
  await audit(ctx, { entity: 'Employee', entityId: id, action: 'delete', before });
}

// ── Assiduidade ──

export async function attendanceSheet(date: string) {
  const [employees, records] = await Promise.all([
    prisma.employee.findMany({ where: { deletedAt: null, status: 'ACTIVE' }, select: { id: true, number: true, name: true, position: true, department: true }, orderBy: { name: 'asc' } }),
    prisma.attendance.findMany({ where: { date: day(date) } }),
  ]);
  const byId = new Map(records.map((r) => [r.employeeId, r]));
  return { date, isHoliday: (await holidays()).includes(date), rows: employees.map((e) => ({ employee: e, record: byId.get(e.id) ?? null })) };
}

export async function saveAttendance(ctx: Ctx, d: z.output<typeof attendanceSheetSchema>) {
  const date = day(d.date);
  await prisma.$transaction(
    d.rows.map(({ employeeId, ...r }) =>
      prisma.attendance.upsert({
        where: { employeeId_date: { employeeId, date } },
        create: { employeeId, date, ...r, updatedById: ctx.userId },
        update: { ...r, updatedById: ctx.userId },
      }),
    ),
  );
  await audit(ctx, { entity: 'Attendance', action: 'save', after: { date: d.date, rows: d.rows.length } });
  return attendanceSheet(d.date);
}

/**
 * Importação do relógio biométrico. Substitui no período os registos Presente/Atraso/Falta dos trabalhadores
 * com n.º biométrico; justificações, férias, doença e feriados (manuais ou de pedidos) ficam intactos.
 */
export async function importBiometric(ctx: Ctx, d: z.output<typeof biometricImportSchema>) {
  const devices = [...new Set(d.punches.map((p) => p.device))];
  const [employees, schedule, shifts, hol] = await Promise.all([
    prisma.employee.findMany({ where: { deletedAt: null, status: { not: 'TERMINATED' }, biometrics: { some: { device: { in: devices } } } }, select: { id: true, name: true, number: true, hireDate: true, shift: true, biometrics: { where: { device: { in: devices } }, select: { device: true, code: true } } } }),
    getSetting<WorkSchedule>('hr.schedule', DEFAULT_SCHEDULE),
    getSetting<Shift[]>('hr.shifts', []),
    holidays(),
  ]);
  const range = { from: d.from, to: d.to };
  // Cada relógio tem a sua numeração: traduz (relógio, n.º) → trabalhador antes de calcular (marcações de vários relógios juntam-se).
  const owner = new Map(employees.flatMap((e) => e.biometrics.map((b) => [`${b.device}|${b.code}`, e.id] as const)));
  const punches = d.punches.map((p) => ({ ...p, id: owner.get(`${p.device}|${p.id}`) ?? (devices.length > 1 ? `${p.device}: ${p.id}` : p.id) }));
  const shiftOf = new Map(shifts.map((s) => [s.code, { ...schedule, start: s.start, end: s.end }]));
  const { rows, unmatched } = attendanceFromPunches(punches, employees.map((e) => ({ id: e.id, biometricId: e.id, hireDate: iso(e.hireDate), schedule: e.shift ? shiftOf.get(e.shift) : undefined })), range, schedule, hol);
  const protectedDays = new Set(
    (await prisma.attendance.findMany({ where: { employeeId: { in: employees.map((e) => e.id) }, date: { gte: day(d.from), lte: day(d.to) }, OR: [{ leaveId: { not: null } }, { status: { notIn: ['PRESENT', 'LATE', 'ABSENT'] } }] }, select: { employeeId: true, date: true } }))
      .map((a) => `${a.employeeId}|${iso(a.date)}`),
  );
  const toSave = rows.filter((r) => !protectedDays.has(`${r.employeeId}|${r.date}`));
  const summary = employees
    .map((e) => {
      const mine = toSave.filter((r) => r.employeeId === e.id);
      return { employee: { id: e.id, number: e.number, name: e.name, biometricId: e.biometrics.map((b) => (devices.length > 1 ? `${b.device}: ${b.code}` : b.code)).join(', ') }, present: mine.filter((r) => r.status === 'PRESENT').length, late: mine.filter((r) => r.status === 'LATE').length, absent: mine.filter((r) => r.status === 'ABSENT').length, incomplete: mine.filter((r) => r.incomplete).length, overtimeHours: mine.reduce((s, r) => s + r.overtimeHours, 0) };
    })
    .sort((a, b) => a.employee.name.localeCompare(b.employee.name));
  const result = { from: d.from, to: d.to, punches: d.punches.length, records: toSave.length, kept: rows.length - toSave.length, employees: summary, unmatched };
  if (d.dryRun) return result;
  await prisma.$transaction([
    prisma.attendance.deleteMany({ where: { employeeId: { in: employees.map((e) => e.id) }, date: { gte: day(d.from), lte: day(d.to) }, leaveId: null, status: { in: ['PRESENT', 'LATE', 'ABSENT'] } } }),
    prisma.attendance.createMany({ data: toSave.map(({ incomplete: _i, ...r }) => ({ ...r, date: day(r.date), updatedById: ctx.userId })), skipDuplicates: true }),
  ]);
  await audit(ctx, { entity: 'Attendance', action: 'import_biometric', after: { from: d.from, to: d.to, punches: d.punches.length, records: toSave.length, unmatched: unmatched.map((u) => u.id) } });
  return result;
}

/** Folha completa de um recibo (para o PDF do link enviado ao trabalhador). */
export async function payslipRun(payslipId: string) {
  const p = await prisma.payslip.findUnique({ where: { id: payslipId }, select: { runId: true, employeeId: true } });
  return p && { payslipId, employeeId: p.employeeId, run: await getRun(p.runId) };
}

/** Assiduidade de um trabalhador num período, no formato dos relatórios (PDF/Excel). */
export async function employeeAttendanceReport(id: string, from: string, to: string) {
  const e = await prisma.employee.findFirst({ where: { id, deletedAt: null } });
  if (!e) throw notFound('Trabalhador');
  const [rows, company] = await Promise.all([
    prisma.attendance.findMany({ where: { employeeId: id, date: { gte: day(from), lte: day(to) } }, orderBy: { date: 'asc' } }),
    getSetting('company.name', ''),
  ]);
  const counts = Object.entries(ATTENDANCE_STATUS).map(([k, label]) => ({ estado: label, dias: rows.filter((r) => r.status === k).length })).filter((c) => c.dias);
  const report: ReportData = {
    title: `Assiduidade - ${e.name}`,
    subtitle: `${e.number} · ${[e.position, e.department].filter(Boolean).join(' / ')} · ${formatDate(from)} a ${formatDate(to)}`,
    sections: [
      { title: 'Resumo', columns: [{ key: 'estado', label: 'Estado', type: 'text' as const }, { key: 'dias', label: 'Dias', type: 'num' as const }], rows: counts, totals: { dias: rows.length } },
      {
        title: 'Registos diários',
        columns: [{ key: 'date', label: 'Data', type: 'date' as const }, { key: 'status', label: 'Estado', type: 'text' as const }, { key: 'checkIn', label: 'Entrada', type: 'text' as const }, { key: 'checkOut', label: 'Saída', type: 'text' as const }, { key: 'overtimeHours', label: 'Horas extra', type: 'num' as const }, { key: 'notes', label: 'Notas', type: 'text' as const }],
        rows: rows.map((r) => ({ date: iso(r.date), status: ATTENDANCE_STATUS[r.status as keyof typeof ATTENDANCE_STATUS] ?? r.status, checkIn: r.checkIn, checkOut: r.checkOut, overtimeHours: r.overtimeHours, notes: r.notes })),
        totals: { overtimeHours: rows.reduce((s, r) => s + r.overtimeHours, 0) },
      },
    ],
  };
  return { number: e.number, company, report };
}

/** Resumo do mês por trabalhador: contagem por estado e horas extra. */
export async function attendanceMonth(period: string) {
  const { first, next } = monthRange(period);
  const [employees, records] = await Promise.all([
    prisma.employee.findMany({ where: { deletedAt: null, status: { not: 'TERMINATED' } }, select: { id: true, number: true, name: true, department: true }, orderBy: { name: 'asc' } }),
    prisma.attendance.findMany({ where: { date: { gte: first, lt: next } } }),
  ]);
  return employees.map((e) => {
    const mine = records.filter((r) => r.employeeId === e.id);
    const counts: Record<string, number> = {};
    for (const r of mine) counts[r.status] = (counts[r.status] ?? 0) + 1;
    return { employee: e, counts, overtimeHours: mine.reduce((s, r) => s + r.overtimeHours, 0), days: mine.length };
  });
}

// ── Férias e ausências ──

export async function vacationBalance(employeeId: string, year: number, entitled?: number) {
  entitled ??= (await prisma.employee.findUniqueOrThrow({ where: { id: employeeId } })).vacationDays;
  const leaves = await prisma.leave.findMany({ where: { employeeId, type: 'VACATION', status: { in: ['APPROVED', 'PENDING'] }, startDate: { gte: day(`${year}-01-01`), lt: day(`${year + 1}-01-01`) } } });
  const used = leaves.filter((l) => l.status === 'APPROVED').reduce((s, l) => s + l.days, 0);
  const pending = leaves.filter((l) => l.status === 'PENDING').reduce((s, l) => s + l.days, 0);
  return { year, entitled, used, pending, available: entitled - used - pending };
}

export async function listLeaves(q: ListQuery & { status?: string; employeeId?: string }) {
  const where = { ...(q.status && { status: q.status }), ...(q.employeeId && { employeeId: q.employeeId }), ...(q.search && { employee: { name: { contains: q.search, mode: 'insensitive' as const } } }) };
  const [items, total] = await Promise.all([
    prisma.leave.findMany({ where, include: { employee: { select: { id: true, number: true, name: true } } }, ...pageArgs(q, ['startDate', 'createdAt'], { startDate: 'desc' }) }),
    prisma.leave.count({ where }),
  ]);
  return pageResult(items, total, q);
}

export async function createLeave(ctx: Ctx, d: z.output<typeof leaveSchema>) {
  const emp = await prisma.employee.findFirst({ where: { id: d.employeeId, deletedAt: null } });
  if (!emp) throw notFound('Trabalhador');
  const days = businessDays(d.startDate, d.endDate, await holidays()).length;
  if (!days) throw new AppError(422, 'NO_WORKING_DAYS', 'O período não tem dias úteis');
  const overlap = await prisma.leave.findFirst({ where: { employeeId: d.employeeId, status: { in: ['PENDING', 'APPROVED'] }, startDate: { lte: day(d.endDate) }, endDate: { gte: day(d.startDate) } } });
  if (overlap) throw new AppError(409, 'LEAVE_OVERLAP', 'Já existe um pedido neste período');
  if (d.type === 'VACATION') {
    const b = await vacationBalance(d.employeeId, Number(d.startDate.slice(0, 4)), emp.vacationDays);
    if (days > b.available) throw new AppError(422, 'VACATION_BALANCE', `Saldo de férias insuficiente: ${b.available} dia(s) disponíveis, pedidos ${days}`);
  }
  const l = await prisma.leave.create({ data: { ...d, startDate: day(d.startDate), endDate: day(d.endDate), days, createdById: ctx.userId } });
  await audit(ctx, { entity: 'Leave', entityId: l.id, action: 'create', after: l });
  return l;
}

const LEAVE_ATTENDANCE: Record<string, string> = { VACATION: 'VACATION', SICK: 'SICK', JUSTIFIED: 'JUSTIFIED', OTHER: 'JUSTIFIED' };

/** Aprovar marca a assiduidade dos dias úteis do período; rejeitar/cancelar só muda o estado. */
export async function decideLeave(ctx: Ctx, id: string, status: 'APPROVED' | 'REJECTED' | 'CANCELLED', comment: string | null) {
  const l = await prisma.leave.findUnique({ where: { id } });
  if (!l) throw notFound('Pedido');
  const allowed = status === 'CANCELLED' ? ['PENDING', 'APPROVED'] : ['PENDING'];
  if (!allowed.includes(l.status)) throw new AppError(409, 'INVALID_STATE', 'O pedido já foi decidido');
  const dates = businessDays(iso(l.startDate), iso(l.endDate), await holidays());
  return prisma.$transaction(async (tx) => {
    const after = await tx.leave.update({ where: { id }, data: { status, comment, decidedById: ctx.userId, decidedAt: new Date() } });
    if (status === 'APPROVED') {
      for (const d of dates) {
        const data = { status: LEAVE_ATTENDANCE[l.type], leaveId: id, updatedById: ctx.userId };
        await tx.attendance.upsert({ where: { employeeId_date: { employeeId: l.employeeId, date: day(d) } }, create: { employeeId: l.employeeId, date: day(d), ...data }, update: data });
      }
    } else if (l.status === 'APPROVED') {
      await tx.attendance.deleteMany({ where: { leaveId: id } });
    }
    await audit(ctx, { entity: 'Leave', entityId: id, action: status.toLowerCase(), before: l, after }, tx);
    return after;
  });
}

/** Documento justificativo (atestado, declaração…) anexado ao pedido; um novo envio substitui o anterior. */
export async function attachLeaveFile(ctx: Ctx, id: string, file: { buffer: Buffer; filename: string; mime: string }) {
  const l = await prisma.leave.findUnique({ where: { id } });
  if (!l) throw notFound('Pedido');
  const key = await putFile(file.buffer, 'hr', file.filename);
  const after = await prisma.leave.update({ where: { id }, data: { attachmentKey: key, attachmentName: file.filename, attachmentMime: file.mime } });
  await audit(ctx, { entity: 'Leave', entityId: id, action: 'attach', before: { attachmentName: l.attachmentName }, after: { attachmentName: file.filename, size: file.buffer.length } });
  return after;
}

export async function leaveFileUrl(ctx: Ctx, id: string) {
  const l = await prisma.leave.findUnique({ where: { id } });
  if (!l?.attachmentKey) throw notFound('Documento');
  await audit(ctx, { entity: 'Leave', entityId: id, action: 'view_attachment' });
  return { url: signedUrl(l.attachmentKey, 300), mime: l.attachmentMime, filename: l.attachmentName };
}

// ── Salários ──

const rules = () => getSetting<PayrollRules | null>('hr.payroll', null).then((r) => {
  if (!r) throw new AppError(422, 'PAYROLL_RULES', 'Regras de salário não configuradas (backoffice)');
  return r;
});

export const listRuns = () =>
  prisma.payrollRun.findMany({ orderBy: { period: 'desc' }, include: { payslips: { select: { gross: true, net: true, paid: true, inssEmployee: true, inssEmployer: true, irt: true } } } }).then((runs) =>
    runs.map(({ payslips, ...r }) => ({ ...r, count: payslips.length, ...sum(payslips) })),
  );

const sum = (ps: { gross: number; net: number; paid: number; inssEmployee: number; inssEmployer: number; irt: number }[]) => ({
  gross: ps.reduce((s, p) => s + p.gross, 0),
  net: ps.reduce((s, p) => s + p.net, 0),
  paid: ps.reduce((s, p) => s + p.paid, 0),
  inss: ps.reduce((s, p) => s + p.inssEmployee + p.inssEmployer, 0),
  irt: ps.reduce((s, p) => s + p.irt, 0),
  employerCost: ps.reduce((s, p) => s + p.gross + p.inssEmployer, 0),
});

export async function getRun(id: string) {
  const run = await prisma.payrollRun.findUnique({ where: { id }, include: { payslips: { include: { employee: { select: { id: true, number: true, name: true, position: true, department: true, nif: true, inssNumber: true, iban: true, bank: true } }, payments: { orderBy: { createdAt: 'asc' } } }, orderBy: { employee: { name: 'asc' } } } } });
  if (!run) throw notFound('Folha de salários');
  return { ...run, totals: sum(run.payslips) };
}

/** Gera (ou recalcula, enquanto rascunho) a folha do mês a partir da ficha, assiduidade e produção à peça. */
export async function generateRun(ctx: Ctx, period: string) {
  const existing = await prisma.payrollRun.findUnique({ where: { period }, include: { payslips: true } });
  if (existing && existing.status !== 'DRAFT') throw new AppError(409, 'INVALID_STATE', 'A folha deste mês já foi aprovada');
  const r = await rules();
  const { from, to, first, next } = monthRange(period);
  const [employees, attendance, logs] = await Promise.all([
    prisma.employee.findMany({ where: { deletedAt: null, status: { not: 'TERMINATED' }, hireDate: { lt: next } } }),
    prisma.attendance.findMany({ where: { date: { gte: first, lt: next } } }),
    prisma.stageLog.findMany({ where: { finishedAt: { gte: from, lt: to }, operatorId: { not: null } }, select: { operatorId: true, labourCost: true } }),
  ]);
  const kept = new Map(existing?.payslips.map((p) => [p.employeeId, p]));
  const loans = await openLoans(period, existing?.id);
  return prisma.$transaction(async (tx) => {
    const run = existing
      ? await tx.payrollRun.update({ where: { id: existing.id }, data: { rules: r } })
      : await tx.payrollRun.create({ data: { period, rules: r, createdById: ctx.userId } });
    await tx.payslip.deleteMany({ where: { runId: run.id } });
    for (const e of employees) {
      const mine = attendance.filter((a) => a.employeeId === e.id);
      const prev = kept.get(e.id);
      const input = {
        baseSalary: e.baseSalary,
        mealAllowance: e.mealAllowance,
        transportAllowance: e.transportAllowance,
        otherAllowances: e.otherAllowances,
        headAllowance: e.headAllowance,
        thirteenth: thirteenthOf(e.baseSalary, prev?.thirteenthPercent ?? 0),
        thirteenthPercent: prev?.thirteenthPercent ?? 0,
        overtimeHours: mine.reduce((s, a) => s + a.overtimeHours, 0),
        unjustifiedAbsences: mine.filter((a) => a.status === 'ABSENT').length,
        piecePay: e.operatorId ? logs.filter((l) => l.operatorId === e.operatorId).reduce((s, l) => s + l.labourCost, 0) : 0,
        bonus: prev?.bonus ?? 0,
        otherDeductions: prev?.otherDeductions ?? 0,
      };
      const deductions = loanDeductions(loans.filter((l) => l.employeeId === e.id), computePay(input, r).net);
      const loanDeduction = deductions.reduce((s, x) => s + x.amount, 0);
      const p = computePay({ ...input, loanDeduction }, r);
      const { unjustifiedAbsences, ...fields } = input;
      await tx.payslip.create({
        data: {
          runId: run.id, employeeId: e.id, notes: prev?.notes, ...fields, loanDeduction, loanDeductions: { create: deductions }, absences: unjustifiedAbsences,
          overtimePay: p.overtimePay, absenceDeduction: p.absenceDeduction, gross: p.gross, inssEmployee: p.inssEmployee, inssEmployer: p.inssEmployer, irt: p.irt, net: p.net,
        },
      });
    }
    await audit(ctx, { entity: 'PayrollRun', entityId: run.id, action: existing ? 'recalculate' : 'create', after: { period, employees: employees.length } }, tx);
    return run;
  }).then((run) => getRun(run.id));
}

// ── Vales e empréstimos ──

/** Vales/empréstimos activos com saldo, a descontar na folha do período (ignora descontos da própria folha, que vai ser recalculada). */
async function openLoans(period: string, runId?: string) {
  const loans = await prisma.salaryLoan.findMany({
    where: { status: 'APPROVED', cancelledAt: null, startPeriod: { lte: period } },
    include: { deductions: { where: runId ? { payslip: { runId: { not: runId } } } : {}, select: { amount: true } } },
    orderBy: { createdAt: 'asc' },
  });
  return loans.map((l) => ({ id: l.id, employeeId: l.employeeId, instalment: l.instalment, balance: l.amount - l.deductions.reduce((s, x) => s + x.amount, 0) })).filter((l) => l.balance > 0);
}

export async function listLoans(employeeId: string) {
  const loans = await prisma.salaryLoan.findMany({ where: { employeeId }, include: { deductions: { include: { payslip: { select: { run: { select: { period: true } } } } } } }, orderBy: { date: 'desc' } });
  return loans.map(({ deductions, ...l }) => {
    const repaid = deductions.reduce((s, x) => s + x.amount, 0);
    return { ...l, repaid, balance: l.amount - repaid, deductions: deductions.map((x) => ({ period: x.payslip.run.period, amount: x.amount })) };
  });
}

/** Lista de pedidos de vales/empréstimos de todos os trabalhadores (página Vales e empréstimos). */
export async function listAllLoans(q: ListQuery & { status?: string }) {
  const where = { ...(q.status && { status: q.status }), ...(q.search && { employee: { name: { contains: q.search, mode: 'insensitive' as const } } }) };
  const [items, total] = await Promise.all([
    prisma.salaryLoan.findMany({ where, include: { employee: { select: { id: true, number: true, name: true, department: true } }, deductions: { select: { amount: true } } }, ...pageArgs(q, ['date', 'createdAt'], { createdAt: 'desc' }) }),
    prisma.salaryLoan.count({ where }),
  ]);
  return pageResult(items.map(({ deductions, ...l }) => { const repaid = deductions.reduce((s, x) => s + x.amount, 0); return { ...l, repaid, balance: l.amount - repaid }; }), total, q);
}

/** Pedido de vale/empréstimo: fica pendente até ser aprovado; só então é entregue (despesa) e descontado na folha. */
export async function createLoan(ctx: Ctx, d: z.output<typeof salaryLoanSchema>) {
  const e = await prisma.employee.findFirst({ where: { id: d.employeeId, deletedAt: null } });
  if (!e) throw notFound('Trabalhador');
  const loan = await prisma.salaryLoan.create({ data: { ...d, status: 'PENDING', createdById: ctx.userId } });
  await audit(ctx, { entity: 'SalaryLoan', entityId: loan.id, action: 'create', after: loan });
  return loan;
}

/** Aprovar lança a entrega como despesa "Adiantamentos a trabalhadores" e passa a descontar; rejeitar só muda o estado. */
export async function decideLoan(ctx: Ctx, id: string, d: z.output<typeof loanDecisionSchema>) {
  const loan = await prisma.salaryLoan.findUnique({ where: { id }, include: { employee: { select: { name: true } } } });
  if (!loan) throw notFound('Vale');
  if (loan.status !== 'PENDING') throw new AppError(409, 'INVALID_STATE', 'O pedido já foi decidido');
  const decided = { comment: d.comment, decidedById: ctx.userId, decidedAt: new Date() };
  return prisma.$transaction(async (tx) => {
    const { employee, ...before } = loan;
    if (d.status === 'REJECTED') {
      const after = await tx.salaryLoan.update({ where: { id }, data: { status: 'REJECTED', ...decided } });
      await audit(ctx, { entity: 'SalaryLoan', entityId: id, action: 'reject', before, after }, tx);
      return after;
    }
    const after = await tx.salaryLoan.update({ where: { id }, data: { status: 'APPROVED', date: d.date, method: d.method, ...decided } });
    const cat = await tx.entryCategory.upsert({ where: { name_type: { name: 'Adiantamentos a trabalhadores', type: 'EXPENSE' } }, create: { name: 'Adiantamentos a trabalhadores', type: 'EXPENSE' }, update: {} });
    await tx.financialEntry.create({ data: { type: 'EXPENSE', categoryId: cat.id, amount: loan.amount, date: d.date, description: `${loan.kind === 'LOAN' ? 'Empréstimo' : 'Vale'} - ${employee.name} (${d.method})`, salaryLoanId: id, createdById: ctx.userId } });
    await audit(ctx, { entity: 'SalaryLoan', entityId: id, action: 'approve', before, after }, tx);
    return after;
  });
}

/** Anular (pedido pendente ou erro de registo): só sem descontos já feitos; remove a despesa, se houver. */
export async function cancelLoan(ctx: Ctx, id: string) {
  const loan = await prisma.salaryLoan.findUnique({ where: { id }, include: { _count: { select: { deductions: true } } } });
  if (!loan || loan.cancelledAt || !['PENDING', 'APPROVED'].includes(loan.status)) throw notFound('Vale');
  if (loan._count.deductions) throw new AppError(409, 'LOAN_IN_USE', 'Já foi descontado numa folha; recalcule ou reabra a folha primeiro');
  await prisma.$transaction([
    prisma.salaryLoan.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date() } }),
    prisma.financialEntry.updateMany({ where: { salaryLoanId: id }, data: { deletedAt: new Date() } }),
  ]);
  await audit(ctx, { entity: 'SalaryLoan', entityId: id, action: 'cancel', before: loan });
  return { ok: true };
}

export async function updatePayslip(ctx: Ctx, id: string, d: { bonus?: number; otherDeductions?: number; thirteenthPercent?: number; notes?: string | null }) {
  const before = await prisma.payslip.findUnique({ where: { id }, include: { run: true } });
  if (!before) throw notFound('Recibo');
  if (before.run.status !== 'DRAFT') throw new AppError(409, 'INVALID_STATE', 'A folha já foi aprovada');
  const merged = { ...before, ...d, ...(d.thirteenthPercent !== undefined && { thirteenth: thirteenthOf(before.baseSalary, d.thirteenthPercent) }) };
  const p = computePay({ ...merged, unjustifiedAbsences: merged.absences }, before.run.rules as PayrollRules);
  const after = await prisma.payslip.update({ where: { id }, data: { ...d, thirteenth: merged.thirteenth, gross: p.gross, inssEmployee: p.inssEmployee, inssEmployer: p.inssEmployer, irt: p.irt, net: p.net } });
  await audit(ctx, { entity: 'Payslip', entityId: id, action: 'update', before, after });
  return after;
}

/** Aprovar (rascunho → aprovada) ou reabrir (aprovada sem pagamentos → rascunho). Pagar = paySalaries. */
export async function setRunStatus(ctx: Ctx, id: string, status: 'APPROVED' | 'DRAFT') {
  const run = await prisma.payrollRun.findUnique({ where: { id } });
  if (!run) throw notFound('Folha de salários');
  const from = { APPROVED: 'DRAFT', DRAFT: 'APPROVED' }[status];
  if (run.status !== from) throw new AppError(409, 'INVALID_STATE', 'Transição de estado inválida');
  const after = await prisma.payrollRun.update({
    where: { id },
    data: status === 'APPROVED' ? { status, approvedById: ctx.userId, approvedAt: new Date() } : { status, approvedById: null, approvedAt: null },
  });
  await audit(ctx, { entity: 'PayrollRun', entityId: id, action: status.toLowerCase(), before: run, after });
  return after;
}

// ── Pagamento dos salários (por trabalhador / departamento, total ou parcial) ──

/** Estado da folha a partir dos recibos: todos pagos → paga; algum pagamento → parcialmente paga. */
async function syncRunStatus(tx: Prisma.TransactionClient, runId: string) {
  const slips = await tx.payslip.findMany({ where: { runId }, select: { net: true, paid: true } });
  const status = slips.every((s) => s.paid >= s.net) ? 'PAID' : slips.some((s) => s.paid > 0) ? 'PARTIAL' : 'APPROVED';
  await tx.payrollRun.update({ where: { id: runId }, data: { status, paidAt: status === 'PAID' ? new Date() : null } });
  return status;
}

/** Paga os recibos seleccionados (% do líquido ou valor fixo) e lança cada pagamento como despesa "Salários". */
export async function paySalaries(ctx: Ctx, runId: string, d: z.output<typeof salaryPaymentSchema>) {
  if (d.amount !== undefined && d.payslipIds.length > 1) throw new AppError(422, 'AMOUNT_SINGLE', 'Valor fixo só para um trabalhador; para vários use a percentagem');
  return prisma.$transaction(async (tx) => {
    const run = await tx.payrollRun.findUnique({ where: { id: runId } });
    if (!run) throw notFound('Folha de salários');
    if (!['APPROVED', 'PARTIAL'].includes(run.status)) throw new AppError(409, 'INVALID_STATE', 'Só folhas aprovadas podem ser pagas');
    await tx.$queryRaw`SELECT id FROM "Payslip" WHERE id IN (${Prisma.join(d.payslipIds)}) FOR UPDATE`;
    const slips = await tx.payslip.findMany({ where: { id: { in: d.payslipIds }, runId }, include: { employee: { select: { name: true } } } });
    const cat = await tx.entryCategory.upsert({ where: { name_type: { name: 'Salários', type: 'EXPENSE' } }, create: { name: 'Salários', type: 'EXPENSE' }, update: {} });
    let total = 0;
    let count = 0;
    for (const s of slips) {
      const amount = salaryInstalment(s.net, s.paid, d.percent, d.amount);
      if (!amount) continue;
      const p = await tx.salaryPayment.create({ data: { payslipId: s.id, amount, method: d.method, paidAt: d.paidAt, reference: d.reference, userId: ctx.userId } });
      await tx.payslip.update({ where: { id: s.id }, data: { paid: s.paid + amount } });
      await tx.financialEntry.create({ data: { type: 'EXPENSE', categoryId: cat.id, amount, date: d.paidAt, description: `Salário ${run.period} - ${s.employee.name}`, salaryPaymentId: p.id, createdById: ctx.userId } });
      total += amount;
      count++;
    }
    if (!count) throw new AppError(422, 'NOTHING_TO_PAY', 'Os recibos seleccionados já estão pagos');
    const status = await syncRunStatus(tx, runId);
    await audit(ctx, { entity: 'PayrollRun', entityId: runId, action: 'pay', after: { payslips: count, total, percent: d.percent, amount: d.amount, status } }, tx);
    return { count, total, status };
  });
}

/** Anular um pagamento (erro de registo): repõe o valor em falta e remove a despesa. */
export async function cancelSalaryPayment(ctx: Ctx, id: string) {
  return prisma.$transaction(async (tx) => {
    const p = await tx.salaryPayment.findUnique({ where: { id }, include: { payslip: true } });
    if (!p || p.cancelledAt) throw notFound('Pagamento');
    await tx.salaryPayment.update({ where: { id }, data: { cancelledAt: new Date() } });
    await tx.payslip.update({ where: { id: p.payslipId }, data: { paid: { decrement: p.amount } } });
    await tx.financialEntry.updateMany({ where: { salaryPaymentId: id }, data: { deletedAt: new Date() } });
    await syncRunStatus(tx, p.payslip.runId);
    await audit(ctx, { entity: 'SalaryPayment', entityId: id, action: 'cancel', before: p }, tx);
    return { ok: true };
  });
}

// ── Coordenadas bancárias ──

/** IBAN sem espaços, pontos nem traços, em maiúsculas. */
export const compactIban = (v: string | null) => (v ?? '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
/** IBAN angolano: AO + 2 dígitos de controlo + 21 dígitos (25 caracteres). */
const ibanOk = (v: string) => /^AO\d{23}$/.test(v);

/**
 * Lista de coordenadas bancárias para pagamentos. Com `period` (folha existente) lista só quem está nessa folha,
 * com o líquido e o que falta pagar; sem folha, todos os trabalhadores não demitidos.
 */
export async function bankDetails(q: { period?: string; department?: string; bank?: string }) {
  const run = q.period ? await prisma.payrollRun.findUnique({ where: { period: q.period }, include: { payslips: { select: { employeeId: true, net: true, paid: true } } } }) : null;
  const slips = new Map(run?.payslips.map((p) => [p.employeeId, p]));
  const employees = await prisma.employee.findMany({
    where: { deletedAt: null, ...(run ? { id: { in: [...slips.keys()] } } : { status: { not: 'TERMINATED' } }) },
    select: { id: true, number: true, name: true, position: true, department: true, bank: true, iban: true, status: true },
    orderBy: { name: 'asc' },
  });
  const all = employees.map((e) => {
    const iban = compactIban(e.iban);
    const s = slips.get(e.id);
    return { ...e, bank: e.bank?.trim() || null, iban: iban || null, ibanOk: !iban || ibanOk(iban), net: s?.net ?? null, due: s ? Math.max(0, s.net - s.paid) : null };
  });
  const banks = [...new Set(all.map((r) => r.bank ?? '-'))].sort((a, b) => Number(a === '-') - Number(b === '-') || a.localeCompare(b));
  const departments = [...new Set(all.map((r) => r.department?.trim() || '-'))].sort();
  const rows = all
    .filter((r) => (!q.bank || (r.bank ?? '-') === q.bank) && (!q.department || (r.department?.trim() || '-') === q.department))
    // por banco (sem banco no fim) e depois por nome
    .sort((a, b) => Number(!a.bank) - Number(!b.bank) || (a.bank ?? '').localeCompare(b.bank ?? '') || a.name.localeCompare(b.name));
  return {
    period: run?.period ?? null,
    runStatus: run?.status ?? null,
    banks,
    departments,
    rows,
    totals: { count: rows.length, withoutIban: rows.filter((r) => !r.iban).length, invalidIban: rows.filter((r) => !r.ibanOk).length, net: rows.reduce((s, r) => s + (r.net ?? 0), 0), due: rows.reduce((s, r) => s + (r.due ?? 0), 0) },
  };
}

/** A mesma lista no formato dos relatórios (PDF/Excel). */
export async function bankDetailsReport(q: { period?: string; department?: string; bank?: string }) {
  const [d, company] = await Promise.all([bankDetails(q), getSetting('company.name', '')]);
  const withPay = !!d.period;
  const filters = [d.period ? `Folha ${d.period}` : 'Todos os trabalhadores', q.department, q.bank && `Banco ${q.bank}`].filter(Boolean).join(' · ');
  const report: ReportData = {
    title: 'Coordenadas bancárias',
    subtitle: `${filters} · ${d.rows.length} trabalhador(es)`,
    sections: [{
      title: 'Coordenadas bancárias',
      columns: [
        { key: 'number', label: 'N.º', type: 'text' as const },
        { key: 'name', label: 'Trabalhador', type: 'text' as const },
        { key: 'department', label: 'Departamento', type: 'text' as const },
        { key: 'bank', label: 'Banco', type: 'text' as const },
        { key: 'iban', label: 'IBAN', type: 'text' as const },
        ...(withPay ? [{ key: 'net', label: 'Líquido', type: 'kz' as const }, { key: 'due', label: 'A pagar', type: 'kz' as const }] : []),
      ],
      rows: d.rows.map((r) => ({ number: r.number, name: r.name, department: r.department, bank: r.bank, iban: r.iban ? (r.ibanOk ? r.iban : `${r.iban} (verificar)`) : 'SEM IBAN', net: r.net, due: r.due })),
      ...(withPay && { totals: { net: d.totals.net, due: d.totals.due } }),
    }],
  };
  return { company, report, period: d.period };
}
