import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { WalkInSalesService, computeSaleFingerprint } from './walk-in-sales.service';
import { PrismaService } from '../prisma/prisma.service';
import { InvoiceCalculatorService } from '../invoices/invoice-calculator.service';
import { PaymentAllocationService } from '../invoices/payment-allocation.service';
import { SettingsService } from '../settings/settings.service';
import { LedgerWriteService } from '../ledger/ledger-write.service';
import { UsersService } from '../users/users.service';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function fn(): any { return jest.fn(); }

/**
 * BUG-3 (P3 — missing canonical ledger record) + BUG-4 (currency / missing rate).
 * A walk-in sale to a registered client must, in ONE transaction, create the stock exit,
 * an *issued* invoice, and a payment in the CLIENT's currency — never a payment with no
 * invoice, never a $0 movement from a missing rate.
 */
describe('WalkInSalesService (BUG-3 + BUG-4)', () => {
  let service: WalkInSalesService;

  const mockPrisma = {
    user: { findUnique: fn() },
    client: { findUnique: fn() },
    // invoice.findFirst is only ever called by the idempotency check/recovery
    // path (see "create() — idempotency" below) — every other test in this
    // file never sets dto.idempotencyKey, so that path is never reached and
    // this mock stays untouched for them.
    invoice: { findFirst: fn() },
    $transaction: fn(),
  } as any;
  // Real-ish calculator: handles both BAG (qty × pricePerBag) and KG (kgQuantity × pricePerKg).
  const calculator = {
    computeLines: (lines: any[]) => {
      let subtotal = 0;
      const enriched = lines.map((l) => {
        if (l.saleUnit === 'KG') {
          const lineTotal = parseFloat(l.kgQuantity) * parseFloat(l.pricePerKg);
          subtotal += lineTotal;
          return { saleUnit: 'KG', kgQuantity: parseFloat(l.kgQuantity).toFixed(3), description: l.description, pricePerKg: l.pricePerKg, lineTotal: lineTotal.toFixed(2) };
        }
        const lineTotal = parseFloat(l.pricePerBag) * l.qty;
        subtotal += lineTotal;
        return { saleUnit: 'BAG', ...l, pricePerBag: parseFloat(l.pricePerBag).toFixed(2), lineTotal: lineTotal.toFixed(2) };
      });
      return { lines: enriched, subtotal: subtotal.toFixed(2) };
    },
    computeTotal: (s: string) => parseFloat(s).toFixed(2),
    // recomputeStatus is no longer called directly by WalkInSalesService (it now
    // delegates to PaymentAllocationService.allocateDirect, mocked below) — kept
    // here only so pre-existing per-test mockResolvedValue() calls stay harmless.
    recomputeStatus: fn(),
  } as any;
  const settings = { getExchangeRate: fn() } as any;
  const mockPaymentAllocationService = { allocateDirect: fn(), allocateFifo: fn() };

  // PR 4: WalkInSalesService now delegates ledger writes to LedgerWriteService
  // instead of importing creditAccount directly. Mocked here (not the real
  // service) because these tests assert WalkInSalesService's own delegation
  // behavior in isolation — LedgerWriteService's own logic is covered by
  // ledger-write.service.spec.ts.
  const mockLedgerWriteService = { creditAccount: fn(), debitAccount: fn() };

  // PR 6b: WalkInSalesService now calls UsersService.validateCashCapable directly,
  // before tx.payment.create(), in addition to LedgerWriteService.creditAccount()'s
  // own (unchanged) internal call to the same method. Defaults to "always valid" so
  // every pre-existing test below is unaffected.
  const mockUsersService = { validateCashCapable: fn() };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockUsersService.validateCashCapable.mockResolvedValue(undefined);
    mockPaymentAllocationService.allocateDirect.mockResolvedValue(undefined);
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WalkInSalesService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: InvoiceCalculatorService, useValue: calculator },
        { provide: PaymentAllocationService, useValue: mockPaymentAllocationService },
        { provide: SettingsService, useValue: settings },
        { provide: LedgerWriteService, useValue: mockLedgerWriteService },
        { provide: UsersService, useValue: mockUsersService },
      ],
    }).compile();
    service = module.get<WalkInSalesService>(WalkInSalesService);
  });

  const clerkId = 'clerk-1';
  const clientId = 'client-1';
  const bagTypeId = 'bag-1';
  const packedStockId = 'ps-1';

  const lotId = 'lot-1';

  function makeTx() {
    return {
      _invoice: null as any,
      _payment: null as any,
      $queryRaw: fn().mockResolvedValue([]),
      packedStock: {
        findUnique: fn().mockResolvedValue({
          id: packedStockId, quantity: 100, reservedQuantity: 0,
          lot: { charcoalType: 'BBQ Hardwood', grade: 'A' },
        }),
        update: fn().mockResolvedValue({}),
      },
      stockLot: {
        findUnique: fn().mockResolvedValue({
          id: lotId, kgRemaining: { toString: () => '1000.000' },
          charcoalType: 'BBQ Hardwood', grade: 'A',
        }),
        update: fn().mockResolvedValue({}),
      },
      stockExit: { create: fn().mockResolvedValue({ id: 'exit-1' }) },
      invoice: {
        create: fn().mockImplementation(async (args: any) => { const inv = { id: 'inv-1', ...args.data }; return inv; }),
        update: fn().mockResolvedValue({}),
        findUnique: fn().mockResolvedValue({ id: 'inv-1', payments: [] }),
      },
      payment: { create: fn().mockImplementation(async (args: any) => ({ id: 'pay-1', ...args.data })) },
      user: { findUnique: fn().mockResolvedValue({ name: 'Test Receiver' }) },
      userAccount: { upsert: fn(), update: fn() },
      accountEntry: { create: fn() },
    };
  }

  function baseDto(over: Partial<any> = {}) {
    return {
      clientId,
      date: '2026-06-03',
      bags: [{ packedStockId, bagTypeId, bagTypeName: '25kg', quantity: 10, pricePerBag: '12.00', currency: 'USD' }],
      method: 'cash',
      recipient: 'Acme',
      ...over,
    } as any;
  }

  function kgDto(over: Partial<any> = {}) {
    return {
      clientId,
      date: '2026-06-03',
      kgLines: [{ lotId, kgQuantity: '500.000', description: 'BBQ Hardwood Grade A', pricePerKg: '2.50', currency: 'USD' }],
      method: 'cash',
      recipient: 'Acme',
      ...over,
    } as any;
  }

  it('BUG-3: creates exit + ISSUED invoice + payment in one tx; balance = invoices − payments (≥0)', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
    mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
    settings.getExchangeRate.mockResolvedValue(89550);
    calculator.recomputeStatus.mockResolvedValue({ paidAmount: '120.00', status: 'paid' });
    const tx = makeTx();
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    // Sale 10 × $12 = $120; received exactly $120.
    await service.create(baseDto({ receivedUsd: '120.00', receiverId: 'receiver-1' }), clerkId);

    // Stock exit written (canonical ledger record present — BUG-3 fixed).
    expect(tx.stockExit.create).toHaveBeenCalledTimes(1);
    // Invoice created as ISSUED for the full sale total.
    const invArg = tx.invoice.create.mock.calls[0][0].data;
    expect(invArg.status).toBe('issued');
    expect(invArg.total).toBe('120.00');
    // Phase 2: walk-in invoices are always WAREHOUSE_SALE, never ORDER.
    expect(invArg.source).toBe('WAREHOUSE_SALE');
    // BUG-J (P5): the issue-time rate is snapshotted on the walk-in invoice too.
    expect(invArg.exchangeRateSnapshot).toBe('89550');
    // Payment created and linked to the invoice.
    const payArg = tx.payment.create.mock.calls[0][0].data;
    expect(payArg.invoiceId).toBe('inv-1');
    expect(payArg.amount).toBe('120.00');
    // Balance = invoices(120) − payments(120) = 0, never negative.
    const balance = 120 - parseFloat(payArg.amount);
    expect(balance).toBeGreaterThanOrEqual(0);

    // Invoice paidAmount/status now come from PaymentAllocationService, not a
    // direct recomputeStatus + invoice.update call in this service.
    expect(mockPaymentAllocationService.allocateDirect).toHaveBeenCalledTimes(1);
    const [calledTx, calledPaymentId, calledInvoiceId, calledAmount] =
      mockPaymentAllocationService.allocateDirect.mock.calls[0];
    expect(calledTx).toBe(tx);
    expect(calledPaymentId).toBe('pay-1');
    expect(calledInvoiceId).toBe('inv-1');
    expect(calledAmount.toString()).toBe('120');
  });

  it('does not call PaymentAllocationService.allocateDirect when nothing was collected (received = 0)', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
    mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
    settings.getExchangeRate.mockResolvedValue(89550);
    const tx = makeTx();
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    await service.create(baseDto({ receivedUsd: '0.00' }), clerkId);

    expect(tx.payment.create).not.toHaveBeenCalled();
    expect(mockPaymentAllocationService.allocateDirect).not.toHaveBeenCalled();
  });

  it('BUG-4: payment & invoice are stored in the CLIENT currency (LBP), not hardcoded USD', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
    mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'LBP' });
    settings.getExchangeRate.mockResolvedValue(90000); // 90,000 LBP per USD
    calculator.recomputeStatus.mockResolvedValue({ paidAmount: '0.00', status: 'issued' });
    const tx = makeTx();
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    // Price quoted in USD ($12); client currency is LBP → invoice line converts to 1,080,000 LBP/bag.
    await service.create(baseDto({ receivedLbp: '10800000', receiverId: 'receiver-1' }), clerkId);

    const invArg = tx.invoice.create.mock.calls[0][0].data;
    expect(invArg.currency).toBe('LBP');
    // 12 USD × 90000 = 1,080,000 LBP per bag × 10 = 10,800,000 total.
    expect(invArg.total).toBe('10800000.00');
    // BUG-J (P5): snapshot captures the 90000 rate used at issue time.
    expect(invArg.exchangeRateSnapshot).toBe('90000');

    const payArg = tx.payment.create.mock.calls[0][0].data;
    expect(payArg.currency).toBe('LBP');
    expect(payArg.amount).toBe('10800000.00');
  });

  it('BUG-4: rejects the sale when a conversion is required but the rate is zero (no $0 movement)', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
    mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'LBP' });
    settings.getExchangeRate.mockResolvedValue(0); // missing / zero rate
    const tx = makeTx();
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    // USD-priced line into an LBP client requires conversion → must reject, write nothing.
    await expect(service.create(baseDto({ receivedUsd: '50' }), clerkId)).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.invoice.create).not.toHaveBeenCalled();
    expect(tx.payment.create).not.toHaveBeenCalled();
  });

  it('zero received: issued invoice is created but NO payment movement (balance = full invoice, owed)', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
    mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
    settings.getExchangeRate.mockResolvedValue(89550);
    const tx = makeTx();
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    await service.create(baseDto({}), clerkId); // nothing received

    expect(tx.invoice.create).toHaveBeenCalledTimes(1);
    expect(tx.invoice.create.mock.calls[0][0].data.status).toBe('issued');
    expect(tx.payment.create).not.toHaveBeenCalled(); // no $0 payment
  });

  // ── TEST A1 ─────────────────────────────────────────────────────────────────
  // Verifies the null-amount invariant: a walk-in exit linked to an invoice
  // must have amount=null so it is excluded from the walk-in P&L aggregate
  // (which only sums non-null amounts for anonymous exits).
  it('A1: WalkInSalesService.create sets amount=null on the created StockExit', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
    mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
    settings.getExchangeRate.mockResolvedValue(89550);
    calculator.recomputeStatus.mockResolvedValue({ paidAmount: '120.00', status: 'paid' });
    const tx = makeTx();
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    await service.create(baseDto({ receivedUsd: '120.00', receiverId: 'receiver-1' }), clerkId);

    expect(tx.stockExit.create).toHaveBeenCalledTimes(1);
    const stockExitData = tx.stockExit.create.mock.calls[0][0].data;
    // Must be exactly null — not undefined and not a numeric value.
    // undefined would be a missing field (accidental), a number would break
    // the P&L filter (amount: { not: null }) and double-count revenue.
    expect(stockExitData.amount).toBeNull();
    expect(stockExitData.amount).not.toBeUndefined();
    expect(typeof stockExitData.amount).not.toBe('number');
    expect(typeof stockExitData.amount).not.toBe('string');
  });

  // ---------------------------------------------------------------------------
  // Required-location audit, 2026-09 — Warehouse/Walk-in Sales must remain
  // completely unaffected by the multi-location requirement now enforced on
  // normal ClientOrder creation (OrdersService.create()). This walk-in sale
  // never sets Invoice.orderId (confirmed by this whole file), so it never
  // has a ClientOrder to attach a location to in the first place — the
  // requirement is structurally out of reach here, not merely untriggered.
  // mockPrisma above has no `clientLocation` key at all: if this code path
  // ever tried to touch it, the call would throw synchronously rather than
  // silently pass.
  // ---------------------------------------------------------------------------
  it('a client enabled for multiple locations (multiLocationEnabled: true) still completes a walk-in sale with no location field, and never touches ClientLocation', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
    mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD', multiLocationEnabled: true });
    settings.getExchangeRate.mockResolvedValue(89550);
    calculator.recomputeStatus.mockResolvedValue({ paidAmount: '120.00', status: 'paid' });
    const tx = makeTx();
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    const result = await service.create(baseDto({ receivedUsd: '120.00', receiverId: 'receiver-1' }), clerkId);

    expect(result).toBeDefined();
    expect(tx.invoice.create).toHaveBeenCalledTimes(1);
    const invoiceData = tx.invoice.create.mock.calls[0][0].data;
    // Never orderId, never locationId — a walk-in sale's invoice has no
    // ClientOrder behind it at all.
    expect(invoiceData).not.toHaveProperty('orderId');
    expect(invoiceData).not.toHaveProperty('locationId');
  });

  it('throws NOT_FOUND when the client does not exist', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
    mockPrisma.client.findUnique.mockResolvedValue(null);
    await expect(service.create(baseDto({}), clerkId)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects when packed stock would go negative', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
    mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
    settings.getExchangeRate.mockResolvedValue(89550);
    const tx = makeTx();
    tx.packedStock.findUnique.mockResolvedValue({ id: packedStockId, quantity: 3, reservedQuantity: 0 }); // only 3, need 10
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    await expect(service.create(baseDto({}), clerkId)).rejects.toBeInstanceOf(BadRequestException);
  });

  // ── BUG-E (P2): reserved-stock protection ────────────────────────────────────
  // A walk-in sale must draw against FREE quantity (quantity − reservedQuantity).
  // Here 100 bags exist but 95 are reserved for a pending shipment → only 5 free;
  // a request for 10 must be rejected and write nothing, even though raw quantity ≥ 10.
  it('BUG-E: cannot consume bags reserved for a pending shipment (draws free quantity only)', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
    mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
    settings.getExchangeRate.mockResolvedValue(89550);
    const tx = makeTx();
    tx.packedStock.findUnique.mockResolvedValue({ id: packedStockId, quantity: 100, reservedQuantity: 95 });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    await expect(service.create(baseDto({}), clerkId)).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.packedStock.update).not.toHaveBeenCalled();
    expect(tx.stockExit.create).not.toHaveBeenCalled();
  });

  // ── Phase 4: KG warehouse sale ───────────────────────────────────────────────

  it('Phase 4 — KG sale: creates stockExit + issued invoice with KG lines, amount=null', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
    mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
    settings.getExchangeRate.mockResolvedValue(89550);
    const tx = makeTx();
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    // 500 kg × $2.50 = $1,250 total; nothing received yet.
    await service.create(kgDto({}), clerkId);

    // StockExit created with kgQuantity, lotId, amount=null.
    expect(tx.stockExit.create).toHaveBeenCalledTimes(1);
    const exitData = tx.stockExit.create.mock.calls[0][0].data;
    expect(exitData.lotId).toBe(lotId);
    expect(exitData.kgQuantity).toBe('500.000');
    expect(exitData.exitType).toBe('walk_in');
    expect(exitData.amount).toBeNull();

    // Lot kgRemaining decremented.
    expect(tx.stockLot.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: lotId },
        data:  { kgRemaining: '500.000' }, // 1000 − 500
      }),
    );

    // Invoice created as ISSUED with correct KG line.
    expect(tx.invoice.create).toHaveBeenCalledTimes(1);
    const invData = tx.invoice.create.mock.calls[0][0].data;
    expect(invData.status).toBe('issued');
    expect(invData.source).toBe('WAREHOUSE_SALE');
    expect(invData.total).toBe('1250.00');
    const lines = invData.lines as any[];
    expect(lines).toHaveLength(1);
    expect(lines[0].saleUnit).toBe('KG');
    expect(lines[0].kgQuantity).toBe('500.000');
    expect(lines[0].description).toBe('BBQ Hardwood Grade A');
    expect(lines[0].pricePerKg).toBe('2.50');
    expect(lines[0].lineTotal).toBe('1250.00');

    // No payment when nothing received.
    expect(tx.payment.create).not.toHaveBeenCalled();
  });

  it('Phase 4 — KG sale with payment: invoice paid and payment linked', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
    mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
    settings.getExchangeRate.mockResolvedValue(89550);
    calculator.recomputeStatus.mockResolvedValue({ paidAmount: '1250.00', status: 'paid' });
    const tx = makeTx();
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    await service.create(kgDto({ receivedUsd: '1250.00', receiverId: 'receiver-1' }), clerkId);

    const payData = tx.payment.create.mock.calls[0][0].data;
    expect(payData.invoiceId).toBe('inv-1');
    expect(payData.amount).toBe('1250.00');
    expect(payData.currency).toBe('USD');
  });

  it('Phase 4 — KG sale: rejects when kgQuantity exceeds lot.kgRemaining', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
    mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
    settings.getExchangeRate.mockResolvedValue(89550);
    const tx = makeTx();
    // Only 100 kg available, 500 requested.
    tx.stockLot.findUnique.mockResolvedValue({ id: lotId, kgRemaining: { toString: () => '100.000' } });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    await expect(service.create(kgDto({}), clerkId)).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.stockLot.update).not.toHaveBeenCalled();
    expect(tx.stockExit.create).not.toHaveBeenCalled();
    expect(tx.invoice.create).not.toHaveBeenCalled();
  });

  // =========================================================================
  // Regression: WalkInKgLineDto.kgQuantity is @IsNumberString() with no
  // positivity bound. A negative value passes the `.gt(available)`
  // insufficient-stock check below (a negative number is never greater than
  // a positive one) and would then flip `available.minus(requested)` into an
  // INCREASE of kgRemaining — fabricating raw stock from a "sale" while also
  // producing a negative invoice line (kgQuantity × pricePerKg).
  // =========================================================================

  it('Phase 4 — KG sale: rejects a negative kgQuantity (would otherwise INCREASE lot.kgRemaining)', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
    mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
    settings.getExchangeRate.mockResolvedValue(89550);
    const tx = makeTx();
    tx.stockLot.findUnique.mockResolvedValue({ id: lotId, kgRemaining: { toString: () => '100.000' } });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    await expect(
      service.create(kgDto({ kgLines: [{ lotId, kgQuantity: '-50.000', description: 'x', pricePerKg: '2.50', currency: 'USD' }] }), clerkId),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CONSTRAINT_VIOLATION' }),
    });
    expect(tx.stockLot.update).not.toHaveBeenCalled();
    expect(tx.stockExit.create).not.toHaveBeenCalled();
    expect(tx.invoice.create).not.toHaveBeenCalled();
  });

  it('Phase 4 — KG sale: amount=null so P&L walk-in aggregate does not double-count', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
    mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
    settings.getExchangeRate.mockResolvedValue(89550);
    calculator.recomputeStatus.mockResolvedValue({ paidAmount: '1250.00', status: 'paid' });
    const tx = makeTx();
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    await service.create(kgDto({ receivedUsd: '1250.00', receiverId: 'receiver-1' }), clerkId);

    const exitData = tx.stockExit.create.mock.calls[0][0].data;
    // Must be exactly null — a number would feed P&L walkInRevenue and double-count.
    expect(exitData.amount).toBeNull();
  });

  it('Phase 4 — KG sale with LBP client: price converted from USD to LBP', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
    mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'LBP' });
    settings.getExchangeRate.mockResolvedValue(90000); // 90,000 LBP per USD
    const tx = makeTx();
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    // pricePerKg: $2.50 USD → 225,000 LBP; 500 kg × 225,000 = 112,500,000 LBP total
    await service.create(kgDto({}), clerkId);

    const invData = tx.invoice.create.mock.calls[0][0].data;
    expect(invData.currency).toBe('LBP');
    expect(invData.total).toBe('112500000.00');
    const lines = invData.lines as any[];
    expect(lines[0].pricePerKg).toBe('225000.00'); // 2.50 × 90000
  });

  it('a price in LBP is not rounded to cents before multiplying (500 kg x 12,000 LL = $67.00, not $65.00)', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
    mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
    settings.getExchangeRate.mockResolvedValue(89550);
    const tx = makeTx();
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
    await service.create(kgDto({ kgLines: [{ lotId, kgQuantity: '500.000', description: 'x', pricePerKg: '12000.00', currency: 'LBP' }] }), clerkId);
    const inv = tx.invoice.create.mock.calls[0][0].data;
    expect(inv).toMatchObject({ currency: 'USD', total: '67.00' });
    expect((inv.lines as any[])[0]).toMatchObject({ pricePerKg: '0.134003', lineTotal: '67.00' });
  });

  it('Phase 4 — rejects when both bags and kgLines are absent/empty', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
    mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
    settings.getExchangeRate.mockResolvedValue(89550);
    const dto = { clientId, date: '2026-06-03', method: 'cash', bags: [], kgLines: [] } as any;
    await expect(service.create(dto, clerkId)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('Phase 4 — mixed BAG + KG sale: single invoice with both line types', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
    mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
    settings.getExchangeRate.mockResolvedValue(89550);
    const tx = makeTx();
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    // BAG: 10 × $12 = $120; KG: 500 × $2.50 = $1,250; total = $1,370
    await service.create(
      { ...baseDto({}), kgLines: [{ lotId, kgQuantity: '500.000', description: 'BBQ Hardwood Grade A', pricePerKg: '2.50', currency: 'USD' }] } as any,
      clerkId,
    );

    // Both a bag exit and a kg exit created.
    expect(tx.stockExit.create).toHaveBeenCalledTimes(2);
    // Packed stock decremented for bags.
    expect(tx.packedStock.update).toHaveBeenCalledTimes(1);
    // Lot kgRemaining decremented for kg.
    expect(tx.stockLot.update).toHaveBeenCalledTimes(1);
    // Single invoice with both line types.
    const invData = tx.invoice.create.mock.calls[0][0].data;
    const lines = invData.lines as any[];
    expect(lines).toHaveLength(2);
    expect(lines[0].saleUnit).toBe('BAG');
    expect(lines[1].saleUnit).toBe('KG');
    expect(invData.total).toBe('1370.00');
  });

  // Revenue-by-charcoal-type foundation: each enriched line must carry the
  // charcoal type/grade of the stock it actually drew from, positionally
  // matched — not just copied from one shared value — so a bag line and a kg
  // line from two DIFFERENT lots in the same sale land in the correct buckets.
  it('Phase 4 — stamps charcoalType/grade onto each line from its own stock, not a shared value', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
    mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
    settings.getExchangeRate.mockResolvedValue(89550);
    const tx = makeTx();
    tx.packedStock.findUnique.mockResolvedValue({
      id: packedStockId, quantity: 100, reservedQuantity: 0,
      lot: { charcoalType: 'BBQ Hardwood', grade: 'A' },
    });
    tx.stockLot.findUnique.mockResolvedValue({
      id: lotId, kgRemaining: { toString: () => '1000.000' },
      charcoalType: 'Shisha', grade: 'B',
    });
    mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    await service.create(
      { ...baseDto({}), kgLines: [{ lotId, kgQuantity: '500.000', description: 'Shisha Grade B', pricePerKg: '2.50', currency: 'USD' }] } as any,
      clerkId,
    );

    const lines = tx.invoice.create.mock.calls[0][0].data.lines as any[];
    expect(lines[0].saleUnit).toBe('BAG');
    expect(lines[0].charcoalType).toBe('BBQ Hardwood');
    expect(lines[0].grade).toBe('A');
    expect(lines[1].saleUnit).toBe('KG');
    expect(lines[1].charcoalType).toBe('Shisha');
    expect(lines[1].grade).toBe('B');
  });

  // =========================================================================
  // PR 4 — ledger delegation via LedgerWriteService
  // =========================================================================

  describe('create() — ledger delegation (PR 4 regression)', () => {
    const receiverId = 'receiver-uuid-1';

    it('credits the receiver via LedgerWriteService.creditAccount when receiverId is provided and something was received', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      calculator.recomputeStatus.mockResolvedValue({ paidAmount: '120.00', status: 'paid' });
      const tx = makeTx();
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.create(baseDto({ receivedUsd: '120.00', receiverId }), clerkId);

      expect(mockLedgerWriteService.creditAccount).toHaveBeenCalledTimes(1);
      const [calledTx, calledUserId, calledAmount, calledType, calledRefId, calledDesc, calledDate] =
        mockLedgerWriteService.creditAccount.mock.calls[0];
      expect(calledTx).toBe(tx); // same transaction as invoice/payment.create — not a separate one
      expect(calledUserId).toBe(receiverId);
      expect(calledAmount.toString()).toBe('120');
      expect(calledType).toBe('payment_received');
      expect(calledRefId).toBe('pay-1');
      expect(calledDesc).toBe('Walk-in sale — Acme');
      expect(calledDate).toEqual(new Date('2026-06-03'));
    });

    // ── Forensic audit finding (2026-08-27): "Warehouse sale created twice +
    // receiver account not credited" ───────────────────────────────────────
    // This test used to assert the BUG itself — a cash sale with no receiverId
    // silently succeeded, recorded a payment, and never credited anyone's
    // ledger (LedgerWriteService.creditAccount() only runs when receiverId is
    // set, and nothing upstream stopped a receiverless cash payment from being
    // created). Reproduced live against the dev DB: a cash payment posted with
    // no receiver → invoice marked paid, Payment row created, zero
    // AccountEntry rows, zero UserAccount balance change. WalkInSalesService
    // never had PaymentsService's RECEIVER_REQUIRED_METHODS enforcement
    // applied to it. Fixed by reusing that exact same constant/rule (not a
    // new one) — this test now asserts the FIXED behavior: rejected before
    // the transaction even opens, so nothing is ever written.
    it('rejects a cash sale with no receiverId — RECEIVER_REQUIRED, same rule as PaymentsService, nothing written', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      const tx = makeTx();
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await expect(
        service.create(baseDto({ receivedUsd: '120.00' }), clerkId), // no receiverId
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'RECEIVER_REQUIRED' }),
      });

      // Rejected before the transaction opens — no invoice, no stock exit, no
      // payment, no ledger credit. Not a partial write rolled back; nothing
      // was ever attempted.
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(tx.invoice.create).not.toHaveBeenCalled();
      expect(tx.payment.create).not.toHaveBeenCalled();
      expect(mockLedgerWriteService.creditAccount).not.toHaveBeenCalled();
    });

    it('whish and omt also require a receiver (same as cash) — bank_transfer does not', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      calculator.recomputeStatus.mockResolvedValue({ paidAmount: '120.00', status: 'paid' });

      for (const method of ['whish', 'omt']) {
        const tx = makeTx();
        mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
        await expect(
          service.create(baseDto({ receivedUsd: '120.00', method }), clerkId),
        ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'RECEIVER_REQUIRED' }) });
      }

      // bank_transfer is exempt — same exemption PaymentsService applies
      // (CASH_MANAGEMENT_FINAL_BLUEPRINT.md §2: no person holds custody of a
      // bank transfer, so there's nothing to attribute).
      const tx = makeTx();
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
      await service.create(baseDto({ receivedUsd: '120.00', method: 'bank_transfer' }), clerkId);
      expect(tx.payment.create).toHaveBeenCalledTimes(1);
    });

    it('cheque is exempt too (same as bank_transfer) — full payment-method matrix', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      calculator.recomputeStatus.mockResolvedValue({ paidAmount: '120.00', status: 'paid' });
      const tx = makeTx();
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.create(baseDto({ receivedUsd: '120.00', method: 'cheque' }), clerkId);

      expect(tx.payment.create).toHaveBeenCalledTimes(1);
    });

    it('does not call LedgerWriteService when receiverId is provided but nothing was received', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      const tx = makeTx();
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.create(baseDto({ receiverId }), clerkId); // nothing received

      expect(tx.payment.create).not.toHaveBeenCalled();
      expect(mockLedgerWriteService.creditAccount).not.toHaveBeenCalled();
    });

    it('credits the receiver for KG sales too, using the same delegation path as bag sales', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      calculator.recomputeStatus.mockResolvedValue({ paidAmount: '1250.00', status: 'paid' });
      const tx = makeTx();
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.create(kgDto({ receivedUsd: '1250.00', receiverId }), clerkId);

      expect(mockLedgerWriteService.creditAccount).toHaveBeenCalledTimes(1);
      expect(mockLedgerWriteService.creditAccount.mock.calls[0][1]).toBe(receiverId);
      expect(mockLedgerWriteService.creditAccount.mock.calls[0][2].toString()).toBe('1250');
    });

    it('propagates a LedgerWriteService failure — the sale is not silently completed if the ledger credit fails', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      calculator.recomputeStatus.mockResolvedValue({ paidAmount: '120.00', status: 'paid' });
      const tx = makeTx();
      mockLedgerWriteService.creditAccount.mockRejectedValue(new Error('ledger write failed'));
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await expect(
        service.create(baseDto({ receivedUsd: '120.00', receiverId }), clerkId),
      ).rejects.toThrow('ledger write failed');
    });
  });

  // =========================================================================
  // Receiver-name fallback — Warehouse Sales "charbel azzi / Omar Khalil" bug fix.
  // A picked name that can't resolve to a real User.id (e.g. a Worker) must be
  // preserved on the payment instead of being silently dropped, mirroring
  // PaymentsService's receiverId/receiverName resolution exactly.
  // =========================================================================

  describe('create() — receiverName fallback', () => {
    const receiverId = 'receiver-uuid-name-fallback';

    it('sets both receiverId and receiverName (looked up from the user) when receiverId is provided', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      calculator.recomputeStatus.mockResolvedValue({ paidAmount: '120.00', status: 'paid' });
      mockLedgerWriteService.creditAccount.mockResolvedValue(undefined);
      const tx = makeTx();
      tx.user.findUnique.mockResolvedValue({ name: 'Jane Receiver' });
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.create(baseDto({ receivedUsd: '120.00', receiverId }), clerkId);

      expect(tx.user.findUnique).toHaveBeenCalledWith({ where: { id: receiverId }, select: { name: true } });
      const payArg = tx.payment.create.mock.calls[0][0].data;
      expect(payArg.receiverId).toBe(receiverId);
      expect(payArg.receiverName).toBe('Jane Receiver');
    });

    // method changed to bank_transfer (was the default 'cash') — since the
    // RECEIVER_REQUIRED fix, a real receiverId is mandatory for cash/whish/omt,
    // so "no receiverId, just a name" is no longer reachable for those methods
    // (see the RECEIVER_REQUIRED_METHODS regression tests above). bank_transfer
    // is exempt, so it's still the right vehicle for testing the receiverName-
    // fallback STORAGE mechanism on its own, independent of that gate.
    it('falls back to receiverName (no receiverId) when the picked name cannot resolve to a real User — e.g. a Worker', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      calculator.recomputeStatus.mockResolvedValue({ paidAmount: '120.00', status: 'paid' });
      const tx = makeTx();
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      // No receiverId — the frontend couldn't resolve "Omar Khalil" (a Worker) to a User.id.
      await service.create(baseDto({ receivedUsd: '120.00', method: 'bank_transfer', receiverName: 'Omar Khalil' }), clerkId);

      const payArg = tx.payment.create.mock.calls[0][0].data;
      expect(payArg.receiverId).toBeUndefined();
      expect(payArg.receiverName).toBe('Omar Khalil');
      // No real ledger holder — nothing to credit.
      expect(mockLedgerWriteService.creditAccount).not.toHaveBeenCalled();
      expect(mockUsersService.validateCashCapable).not.toHaveBeenCalled();
    });

    it('records neither field when no receiver was picked at all', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      calculator.recomputeStatus.mockResolvedValue({ paidAmount: '120.00', status: 'paid' });
      const tx = makeTx();
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.create(baseDto({ receivedUsd: '120.00', method: 'bank_transfer' }), clerkId);

      const payArg = tx.payment.create.mock.calls[0][0].data;
      expect(payArg.receiverId).toBeUndefined();
      expect(payArg.receiverName).toBeUndefined();
    });

    it('receiverId still takes priority over receiverName when both are somehow provided', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      calculator.recomputeStatus.mockResolvedValue({ paidAmount: '120.00', status: 'paid' });
      mockLedgerWriteService.creditAccount.mockResolvedValue(undefined);
      const tx = makeTx();
      tx.user.findUnique.mockResolvedValue({ name: 'Resolved Name' });
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.create(baseDto({ receivedUsd: '120.00', receiverId, receiverName: 'Stale Name' }), clerkId);

      const payArg = tx.payment.create.mock.calls[0][0].data;
      expect(payArg.receiverId).toBe(receiverId);
      expect(payArg.receiverName).toBe('Resolved Name'); // looked-up name wins over the stale client-sent one
      expect(mockLedgerWriteService.creditAccount).toHaveBeenCalledTimes(1);
    });
  });

  // =========================================================================
  // PR 6b — validate the holder before the FK-constrained write
  // =========================================================================

  describe('create() — pre-write holder validation (PR 6b regression)', () => {
    const receiverId = 'receiver-uuid-6b';

    it('1) rejects a nonexistent receiverId with NotFoundException BEFORE tx.payment.create()', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      const tx = makeTx();
      mockUsersService.validateCashCapable.mockRejectedValue(
        new NotFoundException({ error: 'Receiver not found', code: 'NOT_FOUND' }),
      );
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await expect(
        service.create(baseDto({ receivedUsd: '120.00', receiverId }), clerkId),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(mockUsersService.validateCashCapable).toHaveBeenCalledWith(receiverId);
      expect(tx.payment.create).not.toHaveBeenCalled();
      expect(mockLedgerWriteService.creditAccount).not.toHaveBeenCalled();
    });

    it('4) leaves no side effects when validation fails — invoice and stock exit already written this transaction are rolled back with it', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      const tx = makeTx();
      mockUsersService.validateCashCapable.mockRejectedValue(
        new NotFoundException({ error: 'Receiver not found', code: 'NOT_FOUND' }),
      );
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      // In production, invoice.create/stockExit.create already ran earlier in this
      // same transaction (steps 1-2) before the payment step is ever reached — real
      // Postgres rolls all of it back together when the callback throws. This test
      // asserts the payment step itself never completes, and that the mocked "writes"
      // that DID already happen (invoice/stockExit) are exactly what a real rollback
      // would discard.
      await expect(
        service.create(baseDto({ receivedUsd: '120.00', receiverId }), clerkId),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(tx.payment.create).not.toHaveBeenCalled();
    });

    it("2) does not bypass LedgerWriteService's own check — if the pre-write check somehow passes, creditAccount's independent rejection still propagates", async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      calculator.recomputeStatus.mockResolvedValue({ paidAmount: '120.00', status: 'paid' });
      const tx = makeTx();
      mockUsersService.validateCashCapable.mockResolvedValue(undefined); // pre-write check passes
      mockLedgerWriteService.creditAccount.mockRejectedValue(
        new NotFoundException({ error: 'Receiver not found', code: 'NOT_FOUND' }), // PR 6's own check rejects
      );
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await expect(
        service.create(baseDto({ receivedUsd: '120.00', receiverId }), clerkId),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(mockLedgerWriteService.creditAccount).toHaveBeenCalledTimes(1);
    });

    it('3) happy path: validates, then writes the payment, then credits the ledger, in that order', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      calculator.recomputeStatus.mockResolvedValue({ paidAmount: '120.00', status: 'paid' });
      const tx = makeTx();
      const callOrder: string[] = [];
      mockUsersService.validateCashCapable.mockImplementation(async () => { callOrder.push('validate'); });
      const originalPaymentCreate = tx.payment.create;
      tx.payment.create = fn().mockImplementation(async (args: any) => {
        callOrder.push('payment.create');
        return originalPaymentCreate(args);
      });
      mockLedgerWriteService.creditAccount.mockImplementation(async () => { callOrder.push('creditAccount'); });
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.create(baseDto({ receivedUsd: '120.00', receiverId }), clerkId);

      expect(callOrder).toEqual(['validate', 'payment.create', 'creditAccount']);
    });
  });

  // =========================================================================
  // Concurrency safety — SELECT ... FOR UPDATE locking on the stock rows this
  // service reads/writes, mirroring stock-exits.service.ts's already-fixed
  // pattern (see that file's own "concurrency safety" describe block) which
  // this service did NOT previously share, despite mutating the exact same
  // StockLot.kgRemaining / PackedStock.quantity rows.
  //
  // These are unit tests against a mocked tx, so — like stock-exits.service
  // .spec.ts's own concurrency tests — they cannot spin up two real
  // concurrent Postgres transactions. They prove:
  //   1) the lock is issued before the corresponding read,
  //   2) multiple distinct target ids are deduplicated, sorted, and locked
  //      in ONE statement (not one-by-one in DTO order), and
  //   3) packed_stocks is always locked before stock_lots in a mixed sale,
  //      so every transaction in the codebase that can lock both tables
  //      does so in the same order.
  // Real concurrent-transaction proof requires a Postgres integration test —
  // see test/stock-concurrency.integration-spec.ts.
  // =========================================================================

  describe('create() — concurrency safety (FOR UPDATE locking)', () => {
    it('locks the packed_stocks row via FOR UPDATE before reading packedStock (bag-only sale)', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      const tx = makeTx();
      const callOrder: string[] = [];
      tx.$queryRaw.mockImplementation(async () => { callOrder.push('lock'); return []; });
      const originalFindUnique = tx.packedStock.findUnique;
      tx.packedStock.findUnique = fn().mockImplementation(async (args: any) => {
        callOrder.push('read');
        return originalFindUnique(args);
      });
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.create(baseDto({}), clerkId);

      expect(callOrder).toEqual(['lock', 'read']);
      const lockCall = tx.$queryRaw.mock.calls[0][0] as any;
      expect(lockCall.sql).toContain('FOR UPDATE');
      expect(lockCall.sql).toContain('packed_stocks');
      expect(lockCall.values).toEqual([packedStockId]);
    });

    it('locks the stock_lots row via FOR UPDATE before reading stockLot (kg-only sale)', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      const tx = makeTx();
      const callOrder: string[] = [];
      tx.$queryRaw.mockImplementation(async () => { callOrder.push('lock'); return []; });
      const originalFindUnique = tx.stockLot.findUnique;
      tx.stockLot.findUnique = fn().mockImplementation(async (args: any) => {
        callOrder.push('read');
        return originalFindUnique(args);
      });
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.create(kgDto({}), clerkId);

      expect(callOrder).toEqual(['lock', 'read']);
      const lockCall = tx.$queryRaw.mock.calls[0][0] as any;
      expect(lockCall.sql).toContain('FOR UPDATE');
      expect(lockCall.sql).toContain('stock_lots');
      expect(lockCall.values).toEqual([lotId]);
    });

    it('does not issue a stock_lots lock when the sale has no kg lines, and vice versa', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      const tx = makeTx();
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.create(baseDto({}), clerkId); // bag-only

      // Exactly one lock statement (packed_stocks) — no second call for the
      // (empty) kg-line set.
      expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
      const lockCall = tx.$queryRaw.mock.calls[0][0] as any;
      expect(lockCall.sql).toContain('packed_stocks');
    });

    it('mixed BAG + KG sale locks packed_stocks BEFORE stock_lots, in that fixed order', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      const tx = makeTx();
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.create(
        { ...baseDto({}), kgLines: [{ lotId, kgQuantity: '500.000', description: 'BBQ Hardwood Grade A', pricePerKg: '2.50', currency: 'USD' }] } as any,
        clerkId,
      );

      expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
      const firstLock = tx.$queryRaw.mock.calls[0][0] as any;
      const secondLock = tx.$queryRaw.mock.calls[1][0] as any;
      expect(firstLock.sql).toContain('packed_stocks');
      expect(secondLock.sql).toContain('stock_lots');
    });

    it('deduplicates and sorts multiple distinct packedStockIds into one lock statement, ascending by id', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      const tx = makeTx();
      tx.packedStock.findUnique = fn().mockImplementation(async ({ where }: any) => ({
        id: where.id, quantity: 100, reservedQuantity: 0,
        lot: { charcoalType: 'BBQ Hardwood', grade: 'A' },
      }));
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      // Deliberately unsorted, with a duplicate id — 'ps-z', 'ps-a', 'ps-z' again.
      await service.create(
        {
          ...baseDto({}),
          bags: [
            { packedStockId: 'ps-z', bagTypeId, bagTypeName: '25kg', quantity: 1, pricePerBag: '12.00', currency: 'USD' },
            { packedStockId: 'ps-a', bagTypeId, bagTypeName: '25kg', quantity: 1, pricePerBag: '12.00', currency: 'USD' },
            { packedStockId: 'ps-z', bagTypeId, bagTypeName: '25kg', quantity: 1, pricePerBag: '12.00', currency: 'USD' },
          ],
        } as any,
        clerkId,
      );

      expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
      const lockCall = tx.$queryRaw.mock.calls[0][0] as any;
      // Deduplicated (2 distinct ids, not 3) and sorted ascending — never DTO order.
      expect(lockCall.values).toEqual(['ps-a', 'ps-z']);
    });

    it('insufficient-stock rejection is unchanged: the lock is taken, but validation still rejects and nothing is written', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      const tx = makeTx();
      tx.packedStock.findUnique.mockResolvedValue({ id: packedStockId, quantity: 3, reservedQuantity: 0 }); // only 3, need 10
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await expect(service.create(baseDto({}), clerkId)).rejects.toBeInstanceOf(BadRequestException);

      expect(tx.$queryRaw).toHaveBeenCalledTimes(1); // lock still acquired before the (failed) validation
      expect(tx.packedStock.update).not.toHaveBeenCalled();
      expect(tx.invoice.create).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // Idempotency (forensic audit, 2026-08-27): a double-click, a slow-network
  // retry, or two near-simultaneous identical requests must never create two
  // independent sales. Mirrors InvoicesService.createFromOrder()'s existing
  // check-then-act + P2002-recovery pattern exactly (see
  // invoices.service.spec.ts's own "concurrent-delivery race" tests) — this
  // block is the same shape, applied to the idempotencyKey column instead of
  // orderId. Real cross-transaction concurrency proof (two genuine overlapping
  // Postgres transactions) lives in
  // test/walk-in-sale-idempotency.integration-spec.ts — these are the
  // mocked-Prisma unit tests for the surrounding logic (short-circuit, what
  // gets stored, P2002 recovery, non-race errors still throw).
  // =========================================================================
  describe('create() — idempotency (forensic audit regression)', () => {
    function p2002() {
      return new Prisma.PrismaClientKnownRequestError(
        'Unique constraint failed on the fields: (`idempotencyKey`)',
        { code: 'P2002', clientVersion: 'test' },
      );
    }

    it('returns the existing invoice immediately when idempotencyKey AND requestFingerprint both match — no re-validation, no transaction', async () => {
      const dto = baseDto({ idempotencyKey: 'key-1' });
      const existing = { id: 'existing-inv', idempotencyKey: 'key-1', status: 'paid', requestFingerprint: computeSaleFingerprint(dto) };
      mockPrisma.invoice.findFirst.mockResolvedValue(existing);

      const result = await service.create(dto, clerkId);

      expect(result).toBe(existing);
      expect(mockPrisma.invoice.findFirst).toHaveBeenCalledWith({
        where: { idempotencyKey: 'key-1', status: { not: 'cancelled' } },
        include: { client: { select: { id: true, name: true } }, payments: true },
      });
      // Fail-fast: none of the normal validation/creation work ever ran.
      expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
      expect(mockPrisma.client.findUnique).not.toHaveBeenCalled();
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('proceeds normally (no short-circuit) when idempotencyKey is provided but no existing invoice has it yet', async () => {
      mockPrisma.invoice.findFirst.mockResolvedValue(null);
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      const tx = makeTx();
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.create(baseDto({ idempotencyKey: 'key-2' }), clerkId);

      expect(tx.invoice.create).toHaveBeenCalledTimes(1);
    });

    it('stores idempotencyKey on the created invoice when provided', async () => {
      mockPrisma.invoice.findFirst.mockResolvedValue(null);
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      const tx = makeTx();
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.create(baseDto({ idempotencyKey: 'key-3' }), clerkId);

      expect(tx.invoice.create.mock.calls[0][0].data.idempotencyKey).toBe('key-3');
    });

    it('omits idempotencyKey cleanly (no crash, no lookup) when the caller does not provide one — backward compatible', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      const tx = makeTx();
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.create(baseDto({}), clerkId); // no idempotencyKey — matches every other test in this file

      expect(mockPrisma.invoice.findFirst).not.toHaveBeenCalled();
      expect(tx.invoice.create.mock.calls[0][0].data.idempotencyKey).toBeUndefined();
    });

    it('concurrent-submission race: create() hits P2002 on idempotencyKey → returns the winner\'s invoice instead of throwing', async () => {
      const dto = baseDto({ idempotencyKey: 'key-race' });
      const winner = { id: 'winner-inv', idempotencyKey: 'key-race', status: 'paid', requestFingerprint: computeSaleFingerprint(dto) };
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      // First findFirst (the `existing` idempotency check) races and loses: null.
      // Second findFirst (the post-P2002 recovery lookup) finds the winner.
      mockPrisma.invoice.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(winner);
      mockPrisma.$transaction.mockRejectedValue(p2002());

      const result = await service.create(dto, clerkId);

      expect(result).toBe(winner);
      expect(mockPrisma.invoice.findFirst).toHaveBeenCalledTimes(2);
    });

    it('P2002 with no matching invoice actually found (not the idempotency race) is rethrown, not swallowed', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      mockPrisma.invoice.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      const err = p2002();
      mockPrisma.$transaction.mockRejectedValue(err);

      await expect(service.create(baseDto({ idempotencyKey: 'key-4' }), clerkId)).rejects.toBe(err);
    });

    it('a P2002 with no idempotencyKey on the request is never treated as the race (nothing to recover) — rethrown', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      const err = p2002();
      mockPrisma.$transaction.mockRejectedValue(err);

      await expect(service.create(baseDto({}), clerkId)).rejects.toBe(err);
      // No idempotencyKey on the request → no recovery lookup even attempted.
      expect(mockPrisma.invoice.findFirst).not.toHaveBeenCalled();
    });

    it('a non-P2002 error from the transaction is never swallowed — unexpected failures still throw', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
      mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
      settings.getExchangeRate.mockResolvedValue(89550);
      mockPrisma.invoice.findFirst.mockResolvedValue(null);
      mockPrisma.$transaction.mockRejectedValue(new Error('DB connection lost'));

      await expect(service.create(baseDto({ idempotencyKey: 'key-5' }), clerkId)).rejects.toThrow('DB connection lost');
      // Only the one `existing` check — no second findFirst for a non-P2002 error.
      expect(mockPrisma.invoice.findFirst).toHaveBeenCalledTimes(1);
    });

    // =======================================================================
    // Phase 3 (2026-08-27 follow-up audit) — SAME idempotencyKey reused with
    // DIFFERENT sale data. The naive "return whatever invoice has this key"
    // guard would silently hand the second caller the FIRST caller's sale —
    // wrong amount, wrong goods, no error. requestFingerprint exists
    // specifically to catch this and reject cleanly instead.
    // =======================================================================
    describe('same idempotencyKey, different request data (IDEMPOTENCY_KEY_REUSED)', () => {
      it('rejects with 409 IDEMPOTENCY_KEY_REUSED when the key matches but the amount differs — zero side effects', async () => {
        const firstDto = baseDto({ idempotencyKey: 'key-reused', receivedUsd: '10.00', receiverId: 'r1' });
        const existing = {
          id: 'existing-inv', idempotencyKey: 'key-reused', status: 'paid',
          requestFingerprint: computeSaleFingerprint(firstDto),
        };
        mockPrisma.invoice.findFirst.mockResolvedValue(existing);

        // Second request: SAME key, DIFFERENT amount ($50, not $10).
        const secondDto = baseDto({ idempotencyKey: 'key-reused', receivedUsd: '50.00', receiverId: 'r1' });

        await expect(service.create(secondDto, clerkId)).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'IDEMPOTENCY_KEY_REUSED' }),
        });
        // No re-validation, no transaction, no write of any kind — the
        // mismatch is caught before any side effect is even attempted.
        expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
        expect(mockPrisma.client.findUnique).not.toHaveBeenCalled();
        expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      });

      it('rejects with 409 IDEMPOTENCY_KEY_REUSED when the key matches but the bags differ', async () => {
        const firstDto = baseDto({ idempotencyKey: 'key-reused-2' });
        const existing = {
          id: 'existing-inv-2', idempotencyKey: 'key-reused-2', status: 'issued',
          requestFingerprint: computeSaleFingerprint(firstDto),
        };
        mockPrisma.invoice.findFirst.mockResolvedValue(existing);

        const secondDto = baseDto({
          idempotencyKey: 'key-reused-2',
          bags: [{ packedStockId: 'DIFFERENT-ps', bagTypeId, bagTypeName: '25kg', quantity: 999, pricePerBag: '12.00', currency: 'USD' }],
        });

        await expect(service.create(secondDto, clerkId)).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'IDEMPOTENCY_KEY_REUSED' }),
        });
      });

      it('the SAME request replayed (identical data) is never mistaken for reuse — returns the original, no error', async () => {
        const dto = baseDto({ idempotencyKey: 'key-genuine-retry', receivedUsd: '10.00', receiverId: 'r1' });
        const existing = {
          id: 'existing-inv-3', idempotencyKey: 'key-genuine-retry', status: 'paid',
          requestFingerprint: computeSaleFingerprint(dto),
        };
        mockPrisma.invoice.findFirst.mockResolvedValue(existing);

        // Exact same DTO object re-sent — a genuine retry, not reuse.
        const result = await service.create({ ...dto }, clerkId);

        expect(result).toBe(existing);
      });

      it('applies the SAME mismatch check on the post-P2002 recovery path (concurrent requests, same key, different data)', async () => {
        const firstDto = baseDto({ idempotencyKey: 'key-race-mismatch', receivedUsd: '10.00', receiverId: 'r1' });
        const winner = {
          id: 'winner-inv', idempotencyKey: 'key-race-mismatch', status: 'issued',
          requestFingerprint: computeSaleFingerprint(firstDto),
        };
        mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
        mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
        settings.getExchangeRate.mockResolvedValue(89550);
        mockPrisma.invoice.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(winner);
        mockPrisma.$transaction.mockRejectedValue(p2002());

        // This call's own data ($50) differs from what actually won the race ($10)
        // — same receiver, so it clears the RECEIVER_REQUIRED gate and actually
        // reaches the transaction/P2002 path this test exists to exercise.
        const secondDto = baseDto({ idempotencyKey: 'key-race-mismatch', receivedUsd: '50.00', receiverId: 'r1' });

        await expect(service.create(secondDto, clerkId)).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'IDEMPOTENCY_KEY_REUSED' }),
        });
      });
    });

    // =======================================================================
    // Confirmed bug fix (forensic audit, 2026-08-27): a cancelled invoice
    // must never be returned by an idempotency-key lookup, and must never
    // permanently block that key from a fresh live sale. The bug was: a
    // zero-payment walk-in sale gets cancelled (InvoicesService.cancel()),
    // then a retry with the same key silently got the cancelled invoice back
    // instead of creating a new valid sale. Real-Postgres proof of the full
    // create→cancel→retry sequence lives in
    // walk-in-sale-idempotency.integration-spec.ts; these are the
    // mocked-Prisma unit tests for the surrounding application logic.
    // =======================================================================
    describe('cancelled invoices are excluded from idempotency matching', () => {
      it('existing invoice under this key is CANCELLED → treated as not found, proceeds to create a fresh sale', async () => {
        // findFirst is called with status:{not:'cancelled'} — a real Postgres
        // query with that filter would never return a cancelled row in the
        // first place, so the correct mock behavior here is simply "nothing
        // matched" (null), exactly like the "no existing invoice" case.
        mockPrisma.invoice.findFirst.mockResolvedValue(null);
        mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
        mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
        settings.getExchangeRate.mockResolvedValue(89550);
        const tx = makeTx();
        mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

        await service.create(baseDto({ idempotencyKey: 'key-was-cancelled' }), clerkId);

        // Proves the query itself asks Postgres to exclude cancelled rows —
        // this is the actual fix, not just "mock returns null so it works".
        expect(mockPrisma.invoice.findFirst).toHaveBeenCalledWith({
          where: { idempotencyKey: 'key-was-cancelled', status: { not: 'cancelled' } },
          include: { client: { select: { id: true, name: true } }, payments: true },
        });
        expect(tx.invoice.create).toHaveBeenCalledTimes(1);
        expect(tx.invoice.create.mock.calls[0][0].data.idempotencyKey).toBe('key-was-cancelled');
      });

      it('the post-P2002 recovery lookup also excludes cancelled invoices (same filter, same reasoning)', async () => {
        mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', clerkId });
        mockPrisma.client.findUnique.mockResolvedValue({ id: clientId, name: 'Acme', currency: 'USD' });
        settings.getExchangeRate.mockResolvedValue(89550);
        // Pre-transaction check: nothing live found (null) — proceeds.
        // A P2002 fires anyway (simulating some other genuine race) —
        // the recovery lookup must ALSO filter cancelled rows.
        mockPrisma.invoice.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
        mockPrisma.$transaction.mockRejectedValue(p2002());

        await expect(
          service.create(baseDto({ idempotencyKey: 'key-recovery-cancelled' }), clerkId),
        ).rejects.toBeInstanceOf(Prisma.PrismaClientKnownRequestError);

        expect(mockPrisma.invoice.findFirst).toHaveBeenNthCalledWith(2, {
          where: { idempotencyKey: 'key-recovery-cancelled', status: { not: 'cancelled' } },
          include: { client: { select: { id: true, name: true } }, payments: true },
        });
      });

      it('two LIVE (non-cancelled) invoices sharing a key remain impossible — the app-level check still rejects a live duplicate before ever reaching the DB', async () => {
        // Whatever is found by the status-filtered query is, by definition,
        // live — so a match here always goes through the normal
        // match/mismatch comparison (return existing on match, 409 on
        // mismatch), never a silent "two live rows" outcome. This documents
        // the invariant explicitly: only a CANCELLED existing row is ever
        // treated as absent; a LIVE one is always either returned (same
        // fingerprint) or rejected (different fingerprint) — never ignored.
        const dto = baseDto({ idempotencyKey: 'key-live' });
        const existing = { id: 'live-inv', idempotencyKey: 'key-live', status: 'paid', requestFingerprint: computeSaleFingerprint(dto) };
        mockPrisma.invoice.findFirst.mockResolvedValue(existing);

        const result = await service.create(dto, clerkId);

        expect(result).toBe(existing);
        expect(mockPrisma.$transaction).not.toHaveBeenCalled(); // never even attempts a second live create
      });
    });
  });

  // ===========================================================================
  // computeSaleFingerprint() — pure function, tested directly (determinism,
  // sort-independence, sensitivity to every field that actually matters).
  // UNCHANGED by the cancelled-invoice fix above — same algorithm, same
  // fields, same sort rules (see forensic audit report item "fingerprint
  // algorithm remains unchanged").
  // ===========================================================================
  describe('computeSaleFingerprint()', () => {
    it('is deterministic — same input always produces the same fingerprint', () => {
      const dto = baseDto({ idempotencyKey: 'k', receivedUsd: '10.00', receiverId: 'r1' });
      expect(computeSaleFingerprint(dto)).toBe(computeSaleFingerprint({ ...dto }));
    });

    it('is independent of the order of bags in the array', () => {
      const bagA = { packedStockId: 'ps-a', bagTypeId, bagTypeName: '25kg', quantity: 1, pricePerBag: '12.00', currency: 'USD' as const };
      const bagB = { packedStockId: 'ps-b', bagTypeId, bagTypeName: '25kg', quantity: 2, pricePerBag: '12.00', currency: 'USD' as const };
      const dto1 = baseDto({ bags: [bagA, bagB] });
      const dto2 = baseDto({ bags: [bagB, bagA] });
      expect(computeSaleFingerprint(dto1)).toBe(computeSaleFingerprint(dto2));
    });

    it('changes when the received amount changes', () => {
      const dto1 = baseDto({ receivedUsd: '10.00' });
      const dto2 = baseDto({ receivedUsd: '50.00' });
      expect(computeSaleFingerprint(dto1)).not.toBe(computeSaleFingerprint(dto2));
    });

    it('changes when the bag quantity changes', () => {
      const dto1 = baseDto({ bags: [{ packedStockId, bagTypeId, bagTypeName: '25kg', quantity: 1, pricePerBag: '12.00', currency: 'USD' }] });
      const dto2 = baseDto({ bags: [{ packedStockId, bagTypeId, bagTypeName: '25kg', quantity: 99, pricePerBag: '12.00', currency: 'USD' }] });
      expect(computeSaleFingerprint(dto1)).not.toBe(computeSaleFingerprint(dto2));
    });

    it('changes when the receiver changes', () => {
      const dto1 = baseDto({ receiverId: 'receiver-a' });
      const dto2 = baseDto({ receiverId: 'receiver-b' });
      expect(computeSaleFingerprint(dto1)).not.toBe(computeSaleFingerprint(dto2));
    });

    it('is unaffected by display-only fields (notes, recipient)', () => {
      const dto1 = baseDto({ notes: 'first note', recipient: 'Alice' });
      const dto2 = baseDto({ notes: 'a completely different note', recipient: 'Bob' });
      expect(computeSaleFingerprint(dto1)).toBe(computeSaleFingerprint(dto2));
    });

    it('ignores receiverName when receiverId is set (receiverId is what actually determines the ledger credit)', () => {
      const dto1 = baseDto({ receiverId: 'r1', receiverName: 'Stale Name A' });
      const dto2 = baseDto({ receiverId: 'r1', receiverName: 'Stale Name B' });
      expect(computeSaleFingerprint(dto1)).toBe(computeSaleFingerprint(dto2));
    });
  });
});
