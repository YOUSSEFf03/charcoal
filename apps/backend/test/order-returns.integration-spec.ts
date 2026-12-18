/**
 * Real-Postgres integration test for returns / replacements on delivered
 * orders (OrderReturnsService). Needs DATABASE_URL pointing at a TEST database:
 * rows are left behind. Run with `npm run test:integration -- order-returns`.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { PrismaModule } from '../src/prisma/prisma.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { OrdersModule } from '../src/orders/orders.module';
import { OrdersService } from '../src/orders/orders.service';
import { OrderReturnsService } from '../src/orders/order-returns.service';
import { CreateOrderReturnDto } from '../src/orders/dto/create-order-return.dto';
import { PaymentsModule } from '../src/payments/payments.module';
import { PaymentsService } from '../src/payments/payments.service';
import { ClientBalanceService } from '../src/clients/client-balance.service';

const OWNER = 'user_test_owner';

describe('Order returns — real Postgres integration', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let orders: OrdersService;
  let returns: OrderReturnsService;
  let payments: PaymentsService;
  let balances: ClientBalanceService;
  let ownerId: string;
  let supplierId: string;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({ imports: [PrismaModule, OrdersModule, PaymentsModule] }).compile();
    prisma = moduleRef.get(PrismaService);
    orders = moduleRef.get(OrdersService, { strict: false });
    returns = moduleRef.get(OrderReturnsService, { strict: false });
    payments = moduleRef.get(PaymentsService, { strict: false });
    balances = moduleRef.get(ClientBalanceService, { strict: false });
    ownerId = (await prisma.user.findUniqueOrThrow({ where: { clerkId: OWNER } })).id;
    supplierId = (await prisma.supplier.findFirstOrThrow()).id;
  });
  afterAll(async () => { await moduleRef?.close(); });

  // ── helpers ──────────────────────────────────────────────────────────────
  const name = () => `RET_${randomUUID().slice(0, 8)}`;
  const n = (v: unknown) => Number(String(v));
  const client = () => prisma.client.create({ data: { name: name(), type: 'shop', currency: 'USD' } as any });
  const lot = (type: string, kg: number, daysAgo = 0) => prisma.stockLot.create({
    data: { charcoalType: type, grade: 'A', supplierId, kgReceived: kg, kgRemaining: kg, costPerKg: '0.5', source: 'direct', dateReceived: new Date(Date.now() - daysAgo * 864e5) },
  });
  async function bags(quantity: number, nominalKg = 10) {
    const l = await lot(name(), 1000);
    const bagType = await prisma.bagType.create({ data: { name: name(), nominalKg, costPerBag: 1, workerRate: 0.1 } as any });
    const session = await prisma.packingSession.create({
      data: { workerId: ownerId, mode: 'stock', kgConsumed: 0, kgOutputTotal: 0, varianceKg: 0, sessionEarnings: 0, date: new Date(), completedAt: new Date() } as any,
    });
    const stock = await prisma.packedStock.create({ data: { lotId: l.id, bagTypeId: bagType.id, quantity, sessionId: session.id } });
    return { bagType, stock };
  }
  async function sell(clientId: string, o: { type?: string; bagTypeId?: string; kg: number; price: string; orderDate?: string }) {
    const order = await orders.create({
      clientId, charcoalType: o.type ?? 'x', grade: 'A', totalKgRequested: String(o.kg), bagTypeId: o.bagTypeId, pricePerBag: o.price, currency: 'USD', orderDate: o.orderDate,
    } as any, OWNER);
    await orders.markDelivered(order.id, OWNER);
    return order.id;
  }
  const pay = (clientId: string, amount: string) =>
    payments.create({ clientId, amount, currency: 'USD', method: 'cash', date: new Date().toISOString().slice(0, 10), receiverId: ownerId } as any, OWNER);
  const give = (id: string, dto: Partial<CreateOrderReturnDto>) => returns.create(id, { idempotencyKey: randomUUID(), ...dto } as CreateOrderReturnDto, OWNER);
  const invoiceOf = (orderId: string) => prisma.invoice.findFirstOrThrow({ where: { orderId } });
  const balance = async (id: string) => n(await balances.computeBalance(id));
  const kgLeft = async (id: string) => n((await prisma.stockLot.findUniqueOrThrow({ where: { id } })).kgRemaining);
  const paymentSum = async (clientId: string) => n((await prisma.payment.aggregate({ where: { clientId }, _sum: { amount: true } }))._sum.amount ?? 0);
  const cashAccount = async () => n((await prisma.userAccount.findUnique({ where: { userId: ownerId } }))?.balance ?? 0);
  /** Every invoice of the client: paidAmount = its allocations; no payment is allocated beyond its amount. */
  async function expectConsistent(clientId: string) {
    for (const i of await prisma.invoice.findMany({ where: { clientId }, include: { allocations: true } })) {
      expect(n(i.paidAmount)).toBeCloseTo(i.allocations.reduce((s, a) => s + n(a.amount), 0), 2);
      if (i.status !== 'cancelled') expect(n(i.paidAmount)).toBeLessThanOrEqual(n(i.total));
    }
    for (const p of await prisma.payment.findMany({ where: { clientId }, include: { allocations: true } })) {
      expect(p.allocations.reduce((s, a) => s + n(a.amount), 0)).toBeLessThanOrEqual(n(p.amount) + 1e-9);
    }
  }
  async function kgSale(paid?: string) {
    const c = await client(); const type = name(); const l = await lot(type, 1000);
    const id = await sell(c.id, { type, kg: 100, price: '0.60' });
    if (paid) await pay(c.id, paid);
    return { c, type, l, id };
  }

  // ── plain return ─────────────────────────────────────────────────────────
  it('unpaid: 85 of 100 kg back, client owes only the 15 kg', async () => {
    const { c, l, id } = await kgSale();
    const r = await give(id, { quantity: '85' });
    expect(await kgLeft(l.id)).toBe(985);
    const inv = await invoiceOf(id);
    expect([n(inv.total), n(inv.subtotal), inv.status]).toEqual([9, 9, 'issued']);
    expect((inv.lines as any[])[0]).toMatchObject({ kgQuantity: '15.000', lineTotal: '9.00', pricePerKg: '0.60' });
    const o = await orders.findOne(id);
    expect([n(o.totalKgRequested), o.status, o.returns.length]).toEqual([15, 'delivered', 1]);
    expect(n((await prisma.stockExit.findFirstOrThrow({ where: { orderId: id } })).kgQuantity)).toBe(15);
    expect([n(r.goodsValue), n(r.moneyBack)]).toEqual([51, 0]);
    expect(n((r.before as any).invoice.total)).toBe(60);
    expect(await balance(c.id)).toBe(9);
  });

  it('paid: the payment goes down to 9, the receiver account is not touched', async () => {
    const { c, id } = await kgSale('60');
    const cash = await cashAccount();
    const r = await give(id, { quantity: '85' });
    expect(n(r.moneyBack)).toBe(51);
    expect(await paymentSum(c.id)).toBe(9);
    expect(await cashAccount()).toBe(cash);
    expect((await invoiceOf(id)).status).toBe('paid');
    expect(await balance(c.id)).toBe(0);
    await expectConsistent(c.id);
  });

  it('paid: money back can be typed, the rest stays as credit; too much is refused', async () => {
    const { c, id } = await kgSale('60');
    await expect(give(id, { quantity: '85', moneyBack: '51.01' })).rejects.toThrow(/cannot be more/);
    expect(await paymentSum(c.id)).toBe(60);
    await give(id, { quantity: '85', moneyBack: '20' });
    expect(await paymentSum(c.id)).toBe(40);
    expect(await balance(c.id)).toBe(-31);
    await expectConsistent(c.id);
  });

  it('part paid: the unpaid part goes first', async () => {
    const { c, id } = await kgSale('30');
    const r = await give(id, { quantity: '85' });
    expect(n(r.moneyBack)).toBe(21);
    expect([await paymentSum(c.id), await balance(c.id)]).toEqual([9, 0]);
    const b = await kgSale('30');
    expect(n((await give(b.id, { quantity: '20' })).moneyBack)).toBe(0);
    expect([await paymentSum(b.c.id), await balance(b.c.id)]).toEqual([30, 18]);
    expect((await invoiceOf(b.id)).status).toBe('partially_paid');
  });

  it('everything back: order returned, invoice cancelled, payment removed, no second return or delivery', async () => {
    const { c, l, id } = await kgSale('60');
    const r = await give(id, { quantity: '100' });
    expect(await kgLeft(l.id)).toBe(1000);
    expect((await orders.findOne(id)).status).toBe('returned');
    expect((await invoiceOf(id)).status).toBe('cancelled');
    expect(await prisma.payment.count({ where: { clientId: c.id } })).toBe(0);
    expect(n((r.before as any).allocations[0].payment.amount)).toBe(60);
    expect(await balance(c.id)).toBe(0);
    await expect(give(id, { quantity: '1' })).rejects.toThrow(/already returned/);
    await expect(orders.markDelivered(id, OWNER)).rejects.toThrow();
    await expectConsistent(c.id);
  });

  it('one payment over two orders: only the returned order is undone', async () => {
    const { c, type, id } = await kgSale();
    const second = await sell(c.id, { type, kg: 50, price: '1.00' });
    await pay(c.id, '110');
    await give(id, { quantity: '100' });
    expect(await paymentSum(c.id)).toBe(50);
    expect((await invoiceOf(second)).status).toBe('paid');
    expect(await balance(c.id)).toBe(0);
    await expectConsistent(c.id);
  });

  it('two returns on one order, then too much is refused', async () => {
    const { c, l, id } = await kgSale();
    await give(id, { quantity: '40' });
    await give(id, { quantity: '25.5' });
    expect([await kgLeft(l.id), await balance(c.id)]).toEqual([965.5, 20.7]);
    await expect(give(id, { quantity: '34.6' })).rejects.toThrow(/Only 34.5 kg/);
    await expect(give(id, { quantity: '0' })).rejects.toThrow(/how much/);
  });

  it('goods from two lots go back to the lots they came from', async () => {
    const c = await client(); const type = name();
    const older = await lot(type, 30, 5); const newer = await lot(type, 100, 1);
    const id = await sell(c.id, { type, kg: 80, price: '1.00' });
    expect([await kgLeft(older.id), await kgLeft(newer.id)]).toEqual([0, 50]);
    await give(id, { quantity: '60' });
    expect(await kgLeft(older.id) + await kgLeft(newer.id)).toBe(110);
    expect(await prisma.stockExit.aggregate({ where: { orderId: id }, _sum: { kgQuantity: true } }).then((x) => n(x._sum.kgQuantity))).toBe(20);
  });

  it('bags: whole bags only, back to the same bag row', async () => {
    const c = await client(); const { bagType, stock } = await bags(20);
    const id = await sell(c.id, { bagTypeId: bagType.id, kg: 100, price: '11.00' });
    await expect(give(id, { quantity: '1.5' })).rejects.toThrow(/whole number/);
    const r = await give(id, { quantity: '4' });
    expect([r.bags, n(r.kg)]).toEqual([4, 40]);
    expect((await prisma.packedStock.findUniqueOrThrow({ where: { id: stock.id } })).quantity).toBe(14);
    expect(((await invoiceOf(id)).lines as any[])[0]).toMatchObject({ qty: 6, lineTotal: '66.00' });
    expect(n((await orders.findOne(id)).totalKgRequested)).toBe(60);
    expect(await balance(c.id)).toBe(66);
  });

  it('damaged: to the waste pool, not to stock; the cost stays counted', async () => {
    const { c, l, id } = await kgSale();
    const pool = async () => n((await prisma.wasteStock.findFirst())?.kgOnHand ?? 0);
    const was = await pool();
    await give(id, { quantity: '85', damaged: true });
    expect([await kgLeft(l.id), await balance(c.id)]).toEqual([900, 9]);
    expect((await pool()) - was).toBeCloseTo(85, 3);
    expect(n((await prisma.stockExit.findFirstOrThrow({ where: { orderId: id } })).kgQuantity)).toBe(100);
    expect(n((await prisma.wasteEntry.aggregate({ _sum: { kg: true } }))._sum.kg)).toBeCloseTo(await pool(), 3);
  });

  it('double click: recorded once', async () => {
    const { c, l, id } = await kgSale('60');
    const dto = { idempotencyKey: randomUUID(), quantity: '40' };
    const [a, b] = await Promise.all([give(id, dto), give(id, dto)]);
    expect(a.id).toBe(b.id);
    expect([await kgLeft(l.id), await paymentSum(c.id)]).toEqual([940, 36]);
  });

  it('saved weekly balances since the sale are corrected', async () => {
    const c = await client(); const type = name(); await lot(type, 1000);
    const day = (d: number) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
    const id = await sell(c.id, { type, kg: 100, price: '0.60', orderDate: day(-20) });
    const week = (d: number, value: number) => prisma.clientWeeklyBalance.create({ data: { clientId: c.id, weekEnding: new Date(`${day(d)}T00:00:00Z`), balance: value, currency: 'USD' } });
    const old = await week(-27, 0); const a = await week(-13, 60); const b = await week(-6, 60);
    await give(id, { quantity: '85' });
    const value = async (w: { id: string }) => n((await prisma.clientWeeklyBalance.findUniqueOrThrow({ where: { id: w.id } })).balance);
    expect([await value(old), await value(a), await value(b)]).toEqual([0, 9, 9]);
  });

  // ── replacement ──────────────────────────────────────────────────────────
  async function replace(paid: string | undefined, quantity: string, price: string, extra: Partial<CreateOrderReturnDto> = {}) {
    const s = await kgSale(paid); const other = name(); const otherLot = await lot(other, 500);
    const r = await give(s.id, { quantity: '85', replacement: { charcoalType: other, grade: 'A', quantity, price }, ...extra });
    const invoice = await invoiceOf(r.replacementOrderId!);
    return { ...s, r, otherLot, invoice };
  }

  it('replace, paid, same price: new invoice fully paid', async () => {
    const x = await replace('60', '85', '0.60');
    expect([n(x.invoice.total), x.invoice.status, n(x.r.movedToReplacement)]).toEqual([51, 'paid', 51]);
    expect([await paymentSum(x.c.id), await balance(x.c.id), await kgLeft(x.otherLot.id), await kgLeft(x.l.id)]).toEqual([60, 0, 415, 985]);
    const fresh = await orders.findOne(x.r.replacementOrderId!);
    expect([fresh.status, fresh.replacementFor?.order.id]).toEqual(['delivered', x.id]);
    await expectConsistent(x.c.id);
  });

  it('replace, paid, 200 kg: client owes 69', async () => {
    const x = await replace('60', '200', '0.60');
    expect([x.invoice.status, n(x.invoice.paidAmount), await balance(x.c.id)]).toEqual(['partially_paid', 51, 69]);
    await expectConsistent(x.c.id);
  });

  it('replace, paid, cheaper: 8.50 stays as credit, or is given back when typed', async () => {
    const x = await replace('60', '85', '0.50');
    expect([x.invoice.status, n(x.r.moneyBack), await paymentSum(x.c.id), await balance(x.c.id)]).toEqual(['paid', 0, 60, -8.5]);
    const y = await replace('60', '85', '0.50', { moneyBack: '8.50' });
    expect([await paymentSum(y.c.id), await balance(y.c.id)]).toEqual([51.5, 0]);
    await expectConsistent(x.c.id); await expectConsistent(y.c.id);
  });

  it('replace, unpaid: client owes the 9 and the new invoice', async () => {
    const x = await replace(undefined, '85', '0.60');
    expect([x.invoice.status, await balance(x.c.id)]).toEqual(['issued', 60]);
  });

  it('replace everything after paying: the old invoice is cancelled, all money moves', async () => {
    const x = await replace('60', '100', '0.60', { quantity: '100' });
    expect([(await invoiceOf(x.id)).status, x.invoice.status, await paymentSum(x.c.id), await balance(x.c.id)]).toEqual(['cancelled', 'paid', 60, 0]);
    await expectConsistent(x.c.id);
  });

  it('replace with the same bags when the only stock is what just came back', async () => {
    const c = await client(); const { bagType } = await bags(10);
    const id = await sell(c.id, { bagTypeId: bagType.id, kg: 100, price: '11.00' });
    const r = await give(id, { quantity: '4', replacement: { charcoalType: 'x', grade: 'A', bagTypeId: bagType.id, quantity: '4', price: '10.00' } });
    expect(n((await invoiceOf(r.replacementOrderId!)).total)).toBe(40);
    expect(await balance(c.id)).toBe(106);
  });

  it('not enough stock for the replacement: nothing changes at all', async () => {
    const { c, l, id } = await kgSale('60'); const other = name(); await lot(other, 10);
    const count = await prisma.clientOrder.count();
    await expect(give(id, { quantity: '85', replacement: { charcoalType: other, grade: 'A', quantity: '85', price: '1' } })).rejects.toThrow();
    expect([await kgLeft(l.id), await paymentSum(c.id), await balance(c.id), n((await invoiceOf(id)).total)]).toEqual([900, 60, 0, 60]);
    expect(await prisma.clientOrder.count()).toBe(count);
    expect(await prisma.orderReturn.count({ where: { orderId: id } })).toBe(0);
  });

  it('an order that is not delivered cannot be returned', async () => {
    const c = await client();
    const o = await orders.create({ clientId: c.id, charcoalType: 'x', grade: 'A', totalKgRequested: '5', pricePerBag: '1', currency: 'USD' } as any, OWNER);
    await expect(give(o.id, { quantity: '1' })).rejects.toThrow(/delivered/);
  });
});
