import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import Decimal from 'decimal.js';
import { PrismaService } from '../prisma/prisma.service';
import { InvoicesService } from '../invoices/invoices.service';
import { EnrichedLine, InvoiceCalculatorService } from '../invoices/invoice-calculator.service';
import { ShipmentsService } from '../shipments/shipments.service';
import { WeeklyBalancesService, addDays, businessToday } from '../clients/weekly-balances.service';
import { WASTE_STOCK_ID } from '../common/inventory/waste-pool';
import { CreateOrderReturnDto, ReplacementDto } from './dto/create-order-return.dto';

/** Part of a payment that no longer belongs to the returned order's invoice. */
interface Released {
  paymentId: string;
  amount: Decimal;
}

const dec = (v: { toString(): string } | null | undefined) => new Decimal(v?.toString() ?? '0');

/**
 * Returns on delivered orders (2026-12-18), with or without a replacement.
 *
 * The original order, invoice and stock exits are corrected IN PLACE, as if
 * only the kept quantity had been sold, so balances, statements, profit and
 * stock reports need no "minus returns" anywhere. OrderReturn.before keeps the
 * old values.
 *
 * Money already paid on the returned goods: with a replacement it moves to the
 * new invoice first. Of what is left, `moneyBack` was handed back outside the
 * system (the payment goes down; the receiver's cash account is deliberately
 * NOT touched, user's decision) and the rest stays as the client's credit.
 */
@Injectable()
export class OrderReturnsService {
  private readonly logger = new Logger(OrderReturnsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly invoices: InvoicesService,
    private readonly calculator: InvoiceCalculatorService,
    private readonly shipments: ShipmentsService,
    private readonly weeklyBalances: WeeklyBalancesService,
  ) {}

  /**
   * Record a return. One transaction: if anything fails (for example not
   * enough stock for the replacement) nothing changes.
   *
   * @param orderId - the delivered order the goods come from
   * @param userId - Clerk user ID of the caller
   */
  async create(orderId: string, dto: CreateOrderReturnDto, userId: string) {
    const user = await this.prisma.user.findUnique({ where: { clerkId: userId } });
    if (!user) throw new NotFoundException({ error: 'User not found', code: 'NOT_FOUND' });

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "client_orders" WHERE id = ${orderId} FOR UPDATE`);

      // Double click / retry: the first request already did the work.
      const repeated = await tx.orderReturn.findUnique({ where: { idempotencyKey: dto.idempotencyKey } });
      if (repeated) {
        if (repeated.orderId === orderId) return repeated;
        throw new ConflictException({ error: 'This return was already used for another order', code: 'IDEMPOTENCY_KEY_REUSED' });
      }

      // Lock the invoice before reading it, so a payment being entered right
      // now is either fully counted or waits for us.
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "invoices" WHERE "orderId" = ${orderId} FOR UPDATE`);
      const order = await tx.clientOrder.findUnique({
        where: { id: orderId },
        include: {
          bagType: true,
          shipments: { where: { status: { not: 'cancelled' } }, select: { id: true } },
          invoices: { where: { status: { not: 'cancelled' } } },
          stockExits: { where: { exitType: 'order' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] },
        },
      });
      if (!order) throw new NotFoundException({ error: 'Order not found', code: 'NOT_FOUND' });
      if (!['delivered', 'invoiced', 'paid'].includes(order.status)) {
        throw this.invalid(order.status === 'returned' ? 'Everything in this order was already returned' : 'Only a delivered order can be returned');
      }
      if (order.shipments.length > 0) {
        throw this.invalid('This order was delivered with shipments; returns are not available for it');
      }
      const invoice = order.invoices[0];
      const line = (invoice?.lines as unknown as EnrichedLine[] | undefined)?.[0];
      if (!invoice || invoice.status === 'draft' || !line || (invoice.lines as unknown[]).length !== 1) {
        throw this.invalid('This order has no issued invoice to correct');
      }

      // ── How much comes back ──────────────────────────────────────────────
      const isBag = line.saleUnit === 'BAG';
      if (isBag && !order.bagType) throw this.invalid('The bag type of this order no longer exists');
      const unit = isBag ? 'bags' : 'kg';
      const sold = isBag ? new Decimal(line.qty) : new Decimal(line.kgQuantity);
      const quantity = new Decimal(dto.quantity);
      if (!quantity.gt(0)) throw this.invalid('Enter how much came back');
      if (isBag && !quantity.isInteger()) throw this.invalid('Bags must be a whole number');
      if (quantity.gt(sold)) throw this.invalid(`Only ${sold.toString()} ${unit} are left on this order`);
      const kept = sold.minus(quantity);
      const nominalKg = isBag ? dec(order.bagType!.nominalKg) : new Decimal(1);
      const full = kept.eq(0);

      const allocations = await tx.paymentAllocation.findMany({
        where: { invoiceId: invoice.id },
        include: { payment: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      const { shipments: _s, invoices: _i, stockExits, bagType: _b, ...orderRow } = order;
      const before = JSON.parse(JSON.stringify({ order: orderRow, invoice, stockExits, allocations }));

      // ── Goods ────────────────────────────────────────────────────────────
      if (dto.damaged) {
        // The exits stay: the goods did leave good stock, so their cost still
        // counts as a loss in the profit report.
        await this.addToWaste(tx, quantity.times(nominalKg), user.id, `Damaged goods returned from ${order.displayId ?? order.id}`);
      } else {
        await this.putBackInStock(tx, stockExits, quantity, isBag);
      }

      // ── Order and invoice ────────────────────────────────────────────────
      const oldTotal = dec(invoice.total);
      let newTotal = new Decimal(0);
      if (full) {
        // Quantities stay as the record of what was sold; a cancelled invoice
        // and a returned order count nowhere.
        await tx.clientOrder.update({ where: { id: orderId }, data: { status: 'returned' } });
      } else {
        const { lines, subtotal } = this.calculator.computeLines([
          isBag ? { ...line, qty: kept.toNumber() } : { ...line, kgQuantity: kept.toFixed(3) },
        ] as Parameters<InvoiceCalculatorService['computeLines']>[0]);
        newTotal = new Decimal(this.calculator.computeTotal(subtotal));
        await tx.invoice.update({
          where: { id: invoice.id },
          data: { lines: [{ ...line, ...lines[0] }] as unknown as Prisma.InputJsonValue, subtotal, total: newTotal.toFixed(2) },
        });
        await tx.clientOrder.update({
          where: { id: orderId },
          data: { totalKgRequested: kept.times(nominalKg).toFixed(3) },
        });
      }

      // ── Money already paid ───────────────────────────────────────────────
      const paid = allocations.reduce((sum, a) => sum.plus(dec(a.amount)), new Decimal(0));
      const released = await this.releaseAllocations(tx, allocations, Decimal.max(0, paid.minus(newTotal)));
      const settled = await this.calculator.recomputeStatus(invoice.id, tx);
      await tx.invoice.update({
        where: { id: invoice.id },
        data: full ? { status: 'cancelled', paidAmount: '0' } : settled,
      });

      let moved = new Decimal(0);
      let replacementOrderId: string | null = null;
      if (dto.replacement) {
        const created = await this.createReplacement(tx, order, dto.replacement, user.id);
        replacementOrderId = created.orderId;
        moved = await this.payInvoice(tx, created.invoiceId, created.total, released);
      }

      const leftOver = released.reduce((sum, r) => sum.plus(r.amount), new Decimal(0));
      const moneyBack = dto.moneyBack !== undefined ? new Decimal(dto.moneyBack) : dto.replacement ? new Decimal(0) : leftOver;
      if (moneyBack.gt(leftOver)) {
        throw this.invalid(`The money given back cannot be more than what is left over (${leftOver.toFixed(2)})`);
      }
      await this.lowerPayments(tx, released, moneyBack);

      const record = await tx.orderReturn.create({
        data: {
          orderId,
          replacementOrderId,
          kg: quantity.times(nominalKg).toFixed(3),
          bags: isBag ? quantity.toNumber() : null,
          damaged: !!dto.damaged,
          goodsValue: oldTotal.minus(newTotal).toFixed(2),
          moneyBack: moneyBack.toFixed(2),
          movedToReplacement: moved.toFixed(2),
          reason: dto.reason?.trim() || null,
          before,
          idempotencyKey: dto.idempotencyKey,
          createdById: user.id,
        },
      });

      // Stored weekly balances since the sale (or since an earlier payment
      // that went down). "Tomorrow" so that tonight's snapshot is included.
      const days = [invoice.issuedAt ?? invoice.createdAt, ...allocations.map((a) => a.payment.createdAt)].map(businessToday).sort();
      await this.weeklyBalances.refreshClientWeeks(tx, order.clientId, days[0], addDays(businessToday(new Date()), 1));

      this.logger.log(
        `Order ${order.displayId ?? orderId}: ${quantity.toString()} of ${sold.toString()} ${unit} returned by ${userId}` +
        `${dto.damaged ? ' (damaged)' : ''}, invoice ${oldTotal.toFixed(2)} -> ${newTotal.toFixed(2)}, money back ${moneyBack.toFixed(2)}` +
        `${replacementOrderId ? `, replaced by order ${replacementOrderId}` : ''}`,
      );
      return record;
    }, { timeout: 20_000, maxWait: 5_000 });
  }

  private invalid(message: string) {
    return new BadRequestException({ message, error: message, code: 'CONSTRAINT_VIOLATION' });
  }

  /** Undo the order's stock exits, newest first, into the exact lots/bag rows they came from. */
  private async putBackInStock(
    tx: Prisma.TransactionClient,
    exits: { id: string; lotId: string | null; packedStockId: string | null; kgQuantity: Prisma.Decimal | null; quantity: number | null }[],
    quantity: Decimal,
    isBag: boolean,
  ) {
    let remaining = quantity;
    for (const exit of exits) {
      if (!remaining.gt(0)) break;
      const out = isBag ? new Decimal(exit.quantity ?? 0) : dec(exit.kgQuantity);
      const take = Decimal.min(out, remaining);
      if (!take.gt(0)) continue;

      if (isBag && exit.packedStockId) {
        await tx.packedStock.update({ where: { id: exit.packedStockId }, data: { quantity: { increment: take.toNumber() } } });
      } else if (!isBag && exit.lotId) {
        await tx.stockLot.update({ where: { id: exit.lotId }, data: { kgRemaining: { increment: take.toFixed(3) } } });
      } else {
        continue;
      }

      const left = out.minus(take);
      if (left.eq(0)) await tx.stockExit.delete({ where: { id: exit.id } });
      else {
        await tx.stockExit.update({
          where: { id: exit.id },
          data: isBag ? { quantity: left.toNumber() } : { kgQuantity: left.toFixed(3) },
        });
      }
      remaining = remaining.minus(take);
    }
    if (remaining.gt(0)) {
      throw this.invalid('The stock record of this order does not cover that quantity, so it cannot be put back');
    }
  }

  /** Waste pool +kg with its matching ledger entry (Σ entries must equal the pool). */
  private async addToWaste(tx: Prisma.TransactionClient, kg: Decimal, createdById: string, note: string) {
    await tx.wasteStock.upsert({
      where: { id: WASTE_STOCK_ID },
      create: { id: WASTE_STOCK_ID, kgOnHand: kg.toFixed(3) },
      update: { kgOnHand: { increment: kg.toFixed(3) } },
    });
    await tx.wasteEntry.create({
      data: { type: 'adjustment', kg: kg.toFixed(3), date: new Date(`${businessToday(new Date())}T00:00:00Z`), createdById, note },
    });
  }

  /** Take `amount` off the invoice's allocations, newest first. */
  private async releaseAllocations(
    tx: Prisma.TransactionClient,
    allocations: { id: string; paymentId: string; amount: Prisma.Decimal }[],
    amount: Decimal,
  ): Promise<Released[]> {
    const released: Released[] = [];
    let remaining = amount;
    for (const a of allocations) {
      if (!remaining.gt(0)) break;
      const take = Decimal.min(dec(a.amount), remaining);
      if (take.eq(dec(a.amount))) await tx.paymentAllocation.delete({ where: { id: a.id } });
      else await tx.paymentAllocation.update({ where: { id: a.id }, data: { amount: dec(a.amount).minus(take).toFixed(2) } });
      released.push({ paymentId: a.paymentId, amount: take });
      remaining = remaining.minus(take);
    }
    return released;
  }

  /** A delivered order with its issued invoice, dated now, for the same client and branch. */
  private async createReplacement(
    tx: Prisma.TransactionClient,
    original: { clientId: string; currency: Prisma.ClientOrderUncheckedCreateInput['currency']; driverId: string | null; locationId: string | null; displayId: string | null },
    dto: ReplacementDto,
    userId: string,
  ) {
    const quantity = new Decimal(dto.quantity);
    if (!quantity.gt(0)) throw this.invalid('Enter the quantity of the replacement');
    const bagType = dto.bagTypeId ? await tx.bagType.findUnique({ where: { id: dto.bagTypeId } }) : null;
    if (dto.bagTypeId && !bagType) throw this.invalid('Bag type not found');
    if (bagType && !quantity.isInteger()) throw this.invalid('Bags must be a whole number');
    const kg = bagType ? quantity.times(dec(bagType.nominalKg)) : quantity;

    const order = await tx.clientOrder.create({
      data: {
        clientId: original.clientId,
        charcoalType: dto.charcoalType,
        grade: dto.grade,
        totalKgRequested: kg.toFixed(3),
        bagTypeId: bagType?.id ?? null,
        pricePerBag: dto.price,
        currency: original.currency,
        status: 'delivered',
        createdById: userId,
        driverId: original.driverId,
        locationId: original.locationId,
        supplierName: dto.supplierName || null,
        notes: original.displayId ? `Replacement for ${original.displayId}` : null,
      },
    });
    if (bagType) {
      await this.shipments.drainPackedStockDirect(tx, bagType.id, quantity.toNumber(), order.id, userId);
    } else {
      await this.shipments.drainRawLotsDirect(tx, {
        charcoalType: dto.charcoalType, grade: dto.grade, kg, orderId: order.id, clientId: original.clientId, userId,
      });
    }
    const invoice = await this.invoices.createFromOrder(order.id, tx, true);
    await tx.client.update({ where: { id: original.clientId }, data: { lastOrderDate: order.createdAt } });
    return { orderId: order.id, invoiceId: invoice.id, total: dec(invoice.total) };
  }

  /** Put released money on an invoice, up to its total. Reduces `released` in place; returns the amount used. */
  private async payInvoice(tx: Prisma.TransactionClient, invoiceId: string, total: Decimal, released: Released[]) {
    let due = total;
    for (const r of released) {
      const take = Decimal.min(due, r.amount);
      if (!take.gt(0)) continue;
      await tx.paymentAllocation.create({ data: { paymentId: r.paymentId, invoiceId, amount: take.toFixed(2) } });
      r.amount = r.amount.minus(take);
      due = due.minus(take);
    }
    const moved = total.minus(due);
    if (moved.gt(0)) {
      await tx.invoice.update({ where: { id: invoiceId }, data: await this.calculator.recomputeStatus(invoiceId, tx) });
    }
    return moved;
  }

  /** Money handed back outside the system: the payments themselves go down (removed at 0). */
  private async lowerPayments(tx: Prisma.TransactionClient, released: Released[], amount: Decimal) {
    let remaining = amount;
    for (const r of released) {
      const take = Decimal.min(remaining, r.amount);
      if (!take.gt(0)) continue;
      const payment = await tx.payment.update({ where: { id: r.paymentId }, data: { amount: { decrement: take.toFixed(2) } } });
      // Its allocations never exceed its amount, so at 0 none are left.
      if (dec(payment.amount).eq(0)) await tx.payment.delete({ where: { id: r.paymentId } });
      remaining = remaining.minus(take);
    }
  }
}
