import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import Decimal from 'decimal.js';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class ClientBalanceService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Compute a client's outstanding balance.
   *
   * CONSTRAINT 15: balance is ALWAYS computed on-the-fly from accounting
   * documents — never read from a stored column.
   *
   * balance = Σ invoice.total (status ∉ {draft, cancelled})
   *         + Σ StockExit.amount (exitType = 'client_bags_fill', amount NOT NULL)
   *         + ClientOpeningBalance.amount (at most one, signed; 0 if none)
   *         − Σ payment.amount
   *
   * The opening balance is the go-live carry-forward the owner enters once
   * (see the ClientOpeningBalance model) — applies to normal and Fill Clients.
   *
   * Stock exits are operational records, not accounting documents, and are
   * excluded from balance — EXCEPT exitType='client_bags_fill' rows that carry
   * an explicit amount. Those specifically represent a Fill Client's pickup
   * confirmation (see StockExitsService MODE C / FillJobsService — a fill
   * client never receives an Invoice, so this is the ONLY debit source for
   * that client type). This term is a no-op for every other client: normal
   * clients are never given exitType='client_bags_fill' rows by any existing
   * flow, and this query is additionally scoped to amount NOT NULL, which
   * also excludes the amount-less client_bags_fill rows FillJobsService
   * writes for raw charcoal consumption (an internal production record, not
   * a charge — see FillClientLedger audit). Cancelled and draft invoices are
   * excluded because they represent void or uncommitted charges.
   *
   * @param clientId - Client UUID
   * @param tx - Optional Prisma transaction client
   * @param asOf - Full Day Report audit (2026-09): optional point-in-time
   *   upper bound, so the SAME formula above can compute a client's balance
   *   "as of end of day X" (opening/closing receivable roll-forward) instead
   *   of only "right now" — never a second, divergent balance calculation.
   *   `lte` bounds the @db.Date-typed `payment.date` / `stockExit.date`
   *   columns (no time-of-day to truncate); `businessLt` bounds the genuine
   *   DateTime `invoice.issuedAt` column using the same Asia/Beirut
   *   zoned-midnight boundary ReportsService's buildDateFilter() already
   *   produces for its `to` bound — pass that function's output directly.
   *   Omitted (the default) computes the live, current balance exactly as
   *   before this parameter existed.
   *   `byEntryTime` (weekly balances, 2026-11-28): bound payments, fill
   *   pickups and the opening balance by when they were ENTERED (createdAt <
   *   businessLt) instead of their user-chosen `date`. Invoices can't be
   *   backdated (issuedAt = time of entry), so a payment backdated to before
   *   its invoice would otherwise show a false credit at that week's end.
   *   This gives "the balance as the app showed it at that moment".
   * @returns Decimal where positive = client owes money, negative = credit
   */
  async computeBalance(
    clientId: string,
    tx?: Prisma.TransactionClient,
    asOf?: { lte: Date; businessLt: Date; byEntryTime?: boolean },
  ): Promise<Decimal> {
    const db = tx ?? this.prisma;
    // Bound for the user-dated rows (payments, fill pickups, opening balance).
    const datedBound = !asOf ? {}
      : asOf.byEntryTime ? { createdAt: { lt: asOf.businessLt } }
      : { date: { lte: asOf.lte } };

    const [invoices, fillPickups, payments, opening] = await Promise.all([
      (db as any).invoice.findMany({
        where: {
          clientId,
          status: { notIn: ['draft', 'cancelled'] },
          ...(asOf ? { issuedAt: { lt: asOf.businessLt } } : {}),
        },
        select: { total: true },
      }),
      (db as any).stockExit.findMany({
        where: {
          clientId,
          exitType: 'client_bags_fill',
          amount: { not: null },
          ...datedBound,
        },
        select: { amount: true },
      }),
      (db as any).payment.findMany({
        where: { clientId, ...datedBound },
        select: { amount: true },
      }),
      (db as any).clientOpeningBalance.findFirst({
        where: { clientId, ...datedBound },
        select: { amount: true },
      }),
    ]);

    const openingAmount = new Decimal(opening?.amount?.toString() ?? '0');

    const invoiceSum = invoices.reduce(
      (sum: Decimal, inv: any) => sum.plus(new Decimal(inv.total.toString())),
      new Decimal(0),
    );

    const fillPickupSum = fillPickups.reduce(
      (sum: Decimal, exit: any) => sum.plus(new Decimal(exit.amount.toString())),
      new Decimal(0),
    );

    const paymentSum = payments.reduce(
      (sum: Decimal, pmt: any) =>
        sum.plus(new Decimal(pmt.amount.toString())),
      new Decimal(0),
    );

    return invoiceSum.plus(fillPickupSum).plus(openingAmount).minus(paymentSum);
  }
}
