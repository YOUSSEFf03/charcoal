import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { OrderStatus, Prisma } from '@prisma/client';
import { OrdersService } from './orders.service';
import { PrismaService } from '../prisma/prisma.service';
import { InvoicesService } from '../invoices/invoices.service';
import { ShipmentsService } from '../shipments/shipments.service';
import { WeeklyBalancesService } from '../clients/weekly-balances.service';
import { CreateOrderDto } from './dto/create-order.dto';
import { UpdateOrderDto } from './dto/update-order.dto';

// ---------------------------------------------------------------------------
// Shared mock factory helpers
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function fn(): any {
  return jest.fn();
}

function foreignKeyError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Foreign key constraint failed', {
    code: 'P2003',
    clientVersion: 'test',
  });
}

// ---------------------------------------------------------------------------
// markDelivered() stock-drain fixtures
//
// A real ShipmentsService instance (not a mock) is used for these tests so
// markDelivered() exercises ShipmentsService.drainShipment()'s actual logic —
// the same method ShipmentsService.confirmDelivery() uses — rather than
// asserting it was merely "called". drainShipment() only ever touches the
// `tx` argument passed to it, so ShipmentsService's other constructor
// dependencies (InvoicesService, PaymentAllocationService, LedgerWriteService,
// UsersService) are never invoked here and can stay unused stubs.
// ---------------------------------------------------------------------------

interface PsRow {
  id: string;
  bagTypeId: string;
  quantity: number;
  reservedQuantity: number;
  createdAt: Date;
}
interface ResRow {
  id: string;
  shipmentId: string;
  packedStockId: string;
  quantity: number;
}
interface ShipRow {
  id: string;
  orderId: string;
  status: string;
}

/**
 * Minimal in-transaction store covering exactly what
 * OrdersService.markDelivered() + ShipmentsService.drainShipment() touch:
 * packed_stocks, shipment_reservations, stock_exits, shipments, and the
 * order-status write. Modelled on shipments.service.spec.ts's makeStore().
 */
function makeDeliveryTx(
  packedRows: PsRow[],
  shipRows: ShipRow[],
  resRows: ResRow[],
  // Optional fixture for the no-shipment direct-deduction path's inside-tx
  // re-fetch (tx.clientOrder.findUnique) — only needed by tests that exercise
  // that branch (activeShipments.length === 0).
  orderFixture?: { id: string; bagTypeId: string | null; totalKgRequested: string; bagType: { nominalKg: string } | null },
) {
  const packed: PsRow[] = packedRows.map((r) => ({ ...r }));
  const reservations: ResRow[] = resRows.map((r) => ({ ...r }));
  const shipments = new Map<string, ShipRow>(shipRows.map((s) => [s.id, { ...s }]));

  const tx: any = {
    _packed: packed,
    _reservations: reservations,
    _shipments: shipments,
    $queryRaw: fn().mockResolvedValue([]),
    packedStock: {
      update: fn().mockImplementation(async (args: any) => {
        const row = packed.find((r) => r.id === args.where.id)!;
        if (args.data.quantity?.decrement != null) row.quantity -= args.data.quantity.decrement;
        if (args.data.reservedQuantity?.decrement != null) row.reservedQuantity -= args.data.reservedQuantity.decrement;
        return row;
      }),
    },
    shipmentReservation: {
      delete: fn().mockImplementation(async (args: any) => {
        const idx = reservations.findIndex((r) => r.id === args.where.id);
        if (idx >= 0) reservations.splice(idx, 1);
        return {};
      }),
    },
    stockExit: { create: fn().mockResolvedValue({}) },
    shipment: {
      findUnique: fn().mockImplementation(async (args: any) => {
        const s = shipments.get(args.where.id);
        if (!s) return null;
        const myRes = reservations
          .filter((r) => r.shipmentId === s.id)
          .map((r) => ({ ...r, packedStock: packed.find((p) => p.id === r.packedStockId)! }));
        return { ...s, reservations: myRes };
      }),
      update: fn().mockImplementation(async (args: any) => {
        const s = shipments.get(args.where.id);
        if (s) Object.assign(s, args.data);
        return s;
      }),
    },
    clientOrder: {
      update: fn().mockResolvedValue({ id: 'updated-order', status: 'delivered' }),
      // markDelivered()'s lock+recheck read passes `include` (needs status/
      // shipments/bagType); its "already delivered by a concurrent caller"
      // scalar-only re-fetch does not (`include` absent) — distinguish the two
      // so both call shapes get a fixture matching what the real query returns.
      findUnique: fn().mockImplementation(async (args: any) => {
        if (args?.include) {
          return {
            id: orderFixture?.id ?? args.where.id,
            status: 'confirmed', // not yet delivered — every fixture above except the dedicated "already delivered" test
            bagTypeId: orderFixture?.bagTypeId ?? null,
            totalKgRequested: orderFixture?.totalKgRequested ?? '0',
            bagType: orderFixture?.bagType ?? null,
            charcoalType: (orderFixture as any)?.charcoalType ?? 'Oak',
            grade: (orderFixture as any)?.grade ?? 'A',
            clientId: (orderFixture as any)?.clientId ?? 'client-1',
            shipments: shipRows.map((s) => ({ id: s.id, status: s.status })),
          };
        }
        return orderFixture ? { ...orderFixture, status: 'delivered' } : null;
      }),
    },
    // Resolves the human-readable name for drainPackedStockDirect()'s
    // insufficient-stock error message. These markDelivered() tests only
    // assert on `code`/side effects, never the message text (that's covered
    // directly in shipments.service.spec.ts) — a generic fixture name is enough
    // to keep the call from throwing on `tx.bagType` being undefined.
    bagType: {
      findUnique: fn().mockImplementation(async (args: any) => ({ id: args.where.id, name: 'Test Bag Type' })),
    },
  };
  return tx;
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe('OrdersService', () => {
  let service: OrdersService;

  const mockPrisma = {
    user: { findUnique: fn() },
    client: { findUnique: fn(), update: fn() },
    clientOrder: {
      findUnique: fn(),
      create: fn(),
      update: fn(),
      delete: fn(),
      findMany: fn(),
      count: fn(),
    },
    clientLocation: { findUnique: fn() },
    shipment: { updateMany: fn() },
    $transaction: fn(),
  };

  const mockWeekly = { refreshClientWeeks: fn() };

  const mockInvoices = {
    createFromOrder: jest.fn() as any,
  };

  // Real ShipmentsService — see the "markDelivered() stock-drain fixtures"
  // comment above makeDeliveryTx() for why this isn't a mock. Its own
  // constructor dependencies are never exercised by drainShipment(); only
  // drainPackedStockDirect() (the no-shipment path) touches packedStockService,
  // via getFifoDraw() — mocked here so its plan can be controlled per test
  // without re-deriving PackedStockService's own FIFO logic (already covered
  // by packed-stock.service.spec.ts).
  const mockPackedStockService = { getFifoDraw: jest.fn() as any };
  const realShipmentsService = new ShipmentsService(
    {} as any, // PrismaService — unused by drainShipment()/drainPackedStockDirect(), which only touch their `tx` arg
    {} as any, // InvoicesService
    {} as any, // PaymentAllocationService
    {} as any, // LedgerWriteService
    {} as any, // UsersService
    mockPackedStockService as any, // PackedStockService
  );

  beforeEach(async () => {
    jest.clearAllMocks();
    // Models Prisma's array-form $transaction: submits every operation
    // together and, like a real transaction, rejects (rolling back) as soon
    // as any one of them rejects — mirrored here via Promise.all. markDelivered()
    // tests override this per-test with a callback-form implementation (see
    // makeDeliveryTx() usage below), matching the callback-form $transaction it
    // actually uses.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    mockPrisma.$transaction.mockImplementation((ops: any[]) => Promise.all(ops));

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrdersService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: InvoicesService, useValue: mockInvoices },
        { provide: ShipmentsService, useValue: realShipmentsService },
        { provide: WeeklyBalancesService, useValue: mockWeekly },
      ],
    }).compile();

    service = module.get<OrdersService>(OrdersService);
  });

  // =========================================================================
  // markDelivered() — owner override delivery path
  // =========================================================================

  describe('markDelivered()', () => {
    const orderId = 'order-uuid-md';
    const clerkUserId = 'clerk-owner-1';
    const internalUserId = 'db-user-owner-1';

    beforeEach(() => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: internalUserId, clerkId: clerkUserId });
      mockInvoices.createFromOrder.mockResolvedValue({ id: 'inv-1', status: 'issued' });
    });

    function orderWith(shipments: Array<{ id: string; status: string }>) {
      return {
        id: orderId,
        status: 'confirmed',
        shipments,
        client: {},
        orderBagLines: [],
        bagType: null,
      };
    }

    // No-shipment order fixture — bagTypeId + totalKgRequested + bagType.nominalKg
    // drive the same qty formula InvoicesService.createFromOrder() uses.
    function noShipOrder(bagTypeId: string, totalKgRequested: string, nominalKg: string, status = 'confirmed') {
      return {
        id: orderId,
        status,
        shipments: [] as Array<{ id: string; status: string }>,
        client: {},
        orderBagLines: [],
        bagTypeId,
        totalKgRequested,
        bagType: { nominalKg },
      };
    }

    it('an order dated earlier gets its stock exit and invoice moved to that day', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-11-30T12:00:00Z'));
      try {
        mockPrisma.clientOrder.findUnique.mockResolvedValue({
          ...noShipOrder('bt-1', '100', '10', 'delivered'), displayId: 'SO-9', createdAt: new Date('2026-11-20T08:00:00Z'),
        });
        // already delivered → fast path, then still no re-dating (nothing new was stamped)
        const spy = jest.spyOn(service, 'changeDate').mockResolvedValue({ id: orderId } as any);
        await service.markDelivered(orderId, clerkUserId);
        expect(spy).not.toHaveBeenCalled();

        mockPrisma.clientOrder.findUnique.mockResolvedValue({
          ...noShipOrder('bt-1', '100', '10'), displayId: 'SO-9', createdAt: new Date('2026-11-20T08:00:00Z'),
        });
        const tx = makeDeliveryTx(
          [{ id: 'ps-1', bagTypeId: 'bt-1', quantity: 100, reservedQuantity: 0, createdAt: new Date('2024-01-01') }], [], [],
        );
        mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
        await service.markDelivered(orderId, clerkUserId);
        expect(mockInvoices.createFromOrder).toHaveBeenCalledWith(orderId, undefined, true);
        expect(spy).toHaveBeenCalledWith(orderId, '2026-11-20', clerkUserId);
        spy.mockRestore();
      } finally {
        jest.useRealTimers();
      }
    });

    // -----------------------------------------------------------------------
    // BUG fix (Order→Sale stock desync): markDelivered() must actually drain
    // packed stock through ShipmentsService.drainShipment() — the same logic
    // ShipmentsService.confirmDelivery() uses — not just flip status columns.
    // -----------------------------------------------------------------------

    it('[edge case A] single shipment, single reservation: decrements PackedStock.quantity/reservedQuantity exactly once, consumes the reservation, creates one StockExit, and still issues the invoice', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(orderWith([{ id: 'ship-1', status: 'pending' }]));
      const tx = makeDeliveryTx(
        [{ id: 'ps-1', bagTypeId: 'bt-1', quantity: 100, reservedQuantity: 20, createdAt: new Date('2024-01-01') }],
        [{ id: 'ship-1', orderId, status: 'pending' }],
        [{ id: 'res-1', shipmentId: 'ship-1', packedStockId: 'ps-1', quantity: 20 }],
      );
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.markDelivered(orderId, clerkUserId);

      // 1) PackedStock.quantity decremented exactly once, by the reserved amount.
      expect(tx.packedStock.update).toHaveBeenCalledTimes(1);
      expect(tx._packed[0]).toMatchObject({ quantity: 80, reservedQuantity: 0 });
      // 2) ShipmentReservation consumed.
      expect(tx._reservations).toHaveLength(0);
      // 3) reservedQuantity decremented correctly (asserted above: 20 → 0).
      // 4) StockExit created with the required fields.
      expect(tx.stockExit.create).toHaveBeenCalledTimes(1);
      expect(tx.stockExit.create.mock.calls[0][0].data).toMatchObject({
        exitType: 'order',
        packedStockId: 'ps-1',
        quantity: 20,
        orderId,
        loggedById: internalUserId,
      });
      // Shipment and order both finalized as delivered.
      expect(tx._shipments.get('ship-1')?.status).toBe('delivered');
      expect(tx.clientOrder.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: orderId }, data: { status: 'delivered' } }),
      );
      // 5) Invoice still created/issued after successful physical delivery.
      expect(mockInvoices.createFromOrder).toHaveBeenCalledWith(orderId, undefined, true);
    });

    it('[edge case B / task 7] multiple reservations across multiple PackedStock rows are each drained exactly once, each with its own StockExit', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(orderWith([{ id: 'ship-1', status: 'loaded' }]));
      const tx = makeDeliveryTx(
        [
          { id: 'ps-a', bagTypeId: 'bt-a', quantity: 100, reservedQuantity: 30, createdAt: new Date('2024-01-01') },
          { id: 'ps-b', bagTypeId: 'bt-b', quantity: 50, reservedQuantity: 10, createdAt: new Date('2024-01-02') },
        ],
        [{ id: 'ship-1', orderId, status: 'loaded' }],
        [
          { id: 'res-a', shipmentId: 'ship-1', packedStockId: 'ps-a', quantity: 30 },
          { id: 'res-b', shipmentId: 'ship-1', packedStockId: 'ps-b', quantity: 10 },
        ],
      );
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.markDelivered(orderId, clerkUserId);

      expect(tx._packed.find((p: PsRow) => p.id === 'ps-a')).toMatchObject({ quantity: 70, reservedQuantity: 0 });
      expect(tx._packed.find((p: PsRow) => p.id === 'ps-b')).toMatchObject({ quantity: 40, reservedQuantity: 0 });
      expect(tx._reservations).toHaveLength(0);
      expect(tx.stockExit.create).toHaveBeenCalledTimes(2);
      const exitedIds = tx.stockExit.create.mock.calls.map((c: any) => c[0].data.packedStockId).sort();
      expect(exitedIds).toEqual(['ps-a', 'ps-b']);
    });

    it('[edge case C] multiple shipments on one order: every eligible shipment is processed exactly once', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(
        orderWith([{ id: 'ship-1', status: 'pending' }, { id: 'ship-2', status: 'pending' }]),
      );
      const tx = makeDeliveryTx(
        [
          { id: 'ps-1', bagTypeId: 'bt-1', quantity: 50, reservedQuantity: 10, createdAt: new Date('2024-01-01') },
          { id: 'ps-2', bagTypeId: 'bt-2', quantity: 30, reservedQuantity: 5, createdAt: new Date('2024-01-01') },
        ],
        [{ id: 'ship-1', orderId, status: 'pending' }, { id: 'ship-2', orderId, status: 'pending' }],
        [
          { id: 'res-1', shipmentId: 'ship-1', packedStockId: 'ps-1', quantity: 10 },
          { id: 'res-2', shipmentId: 'ship-2', packedStockId: 'ps-2', quantity: 5 },
        ],
      );
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.markDelivered(orderId, clerkUserId);

      expect(tx._shipments.get('ship-1')?.status).toBe('delivered');
      expect(tx._shipments.get('ship-2')?.status).toBe('delivered');
      expect(tx._packed.find((p: PsRow) => p.id === 'ps-1')).toMatchObject({ quantity: 40, reservedQuantity: 0 });
      expect(tx._packed.find((p: PsRow) => p.id === 'ps-2')).toMatchObject({ quantity: 25, reservedQuantity: 0 });
      expect(tx.stockExit.create).toHaveBeenCalledTimes(2);
      expect(tx.clientOrder.update).toHaveBeenCalledTimes(1);
    });

    it('[edge case D / task 8] a cancelled shipment is never fetched or drained', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(
        orderWith([{ id: 'ship-cancelled', status: 'cancelled' }, { id: 'ship-active', status: 'pending' }]),
      );
      const tx = makeDeliveryTx(
        [{ id: 'ps-1', bagTypeId: 'bt-1', quantity: 50, reservedQuantity: 10, createdAt: new Date('2024-01-01') }],
        [{ id: 'ship-cancelled', orderId, status: 'cancelled' }, { id: 'ship-active', orderId, status: 'pending' }],
        [{ id: 'res-1', shipmentId: 'ship-active', packedStockId: 'ps-1', quantity: 10 }],
      );
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.markDelivered(orderId, clerkUserId);

      // The cancelled shipment was excluded before the transaction even opened —
      // the only shipment.findUnique call inside tx is for the active one.
      expect(tx.shipment.findUnique).toHaveBeenCalledTimes(1);
      expect(tx.shipment.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'ship-active' } }));
      expect(tx._shipments.get('ship-cancelled')?.status).toBe('cancelled');
      expect(tx._packed[0]).toMatchObject({ quantity: 40, reservedQuantity: 0 });
    });

    it('[edge case E / task 6] insufficient/inconsistent stock fails the transaction safely — no invoice issued, order not advanced, no partial drain', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(orderWith([{ id: 'ship-1', status: 'pending' }]));
      // Corrupted state: reservation asks for more than the row physically has.
      const tx = makeDeliveryTx(
        [{ id: 'ps-1', bagTypeId: 'bt-1', quantity: 5, reservedQuantity: 5, createdAt: new Date('2024-01-01') }],
        [{ id: 'ship-1', orderId, status: 'pending' }],
        [{ id: 'res-1', shipmentId: 'ship-1', packedStockId: 'ps-1', quantity: 20 }],
      );
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await expect(service.markDelivered(orderId, clerkUserId)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'CONSTRAINT_VIOLATION' }),
      });

      // Nothing was drained, the shipment/order were never finalized, and the
      // invoice — which would otherwise auto-issue — is never reached.
      expect(tx.packedStock.update).not.toHaveBeenCalled();
      expect(tx.stockExit.create).not.toHaveBeenCalled();
      expect(tx.clientOrder.update).not.toHaveBeenCalled();
      expect(mockInvoices.createFromOrder).not.toHaveBeenCalled();
    });

    it('[edge case F / task 9] an already-delivered shipment is skipped entirely — no double deduction', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(orderWith([{ id: 'ship-1', status: 'delivered' }]));
      const tx = makeDeliveryTx(
        [{ id: 'ps-1', bagTypeId: 'bt-1', quantity: 80, reservedQuantity: 0, createdAt: new Date('2024-01-01') }],
        [{ id: 'ship-1', orderId, status: 'delivered' }],
        [], // reservation already consumed by the original delivery
      );
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.markDelivered(orderId, clerkUserId);

      // Already-delivered shipments are filtered out before any tx read/write.
      expect(tx.shipment.findUnique).not.toHaveBeenCalled();
      expect(tx.packedStock.update).not.toHaveBeenCalled();
      expect(tx.stockExit.create).not.toHaveBeenCalled();
      expect(tx._packed[0].quantity).toBe(80); // unchanged
      // The order is still finalized / invoice still (idempotently) generated.
      expect(tx.clientOrder.update).toHaveBeenCalled();
      expect(mockInvoices.createFromOrder).toHaveBeenCalledWith(orderId, undefined, true);
    });

    it('still returns the updated order even if createFromOrder() rejects (best-effort invoice) — stock is already correctly drained by then', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(orderWith([{ id: 'ship-1', status: 'pending' }]));
      const tx = makeDeliveryTx(
        [{ id: 'ps-1', bagTypeId: 'bt-1', quantity: 40, reservedQuantity: 10, createdAt: new Date('2024-01-01') }],
        [{ id: 'ship-1', orderId, status: 'pending' }],
        [{ id: 'res-1', shipmentId: 'ship-1', packedStockId: 'ps-1', quantity: 10 }],
      );
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
      // Simulate transient invoice creation failure
      mockInvoices.createFromOrder.mockRejectedValue(new Error('DB timeout'));

      // markDelivered propagates the error from createFromOrder — callers
      // should handle it and the owner can use POST /orders/:id/invoice
      await expect(service.markDelivered(orderId, clerkUserId)).rejects.toThrow('DB timeout');
      // But the stock WAS drained and the order WAS marked delivered before the failure.
      expect(tx._packed[0]).toMatchObject({ quantity: 30, reservedQuantity: 0 });
      expect(tx.clientOrder.update).toHaveBeenCalled();
    });

    it('throws NotFoundException when order does not exist', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(null);

      await expect(service.markDelivered('no-such-order', clerkUserId)).rejects.toThrow(NotFoundException);
      expect(mockInvoices.createFromOrder).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when the caller user does not exist, before opening a transaction', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(orderWith([{ id: 'ship-1', status: 'pending' }]));
      mockPrisma.user.findUnique.mockResolvedValue(null);

      await expect(service.markDelivered(orderId, 'no-such-clerk-user')).rejects.toThrow(NotFoundException);
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(mockInvoices.createFromOrder).not.toHaveBeenCalled();
    });

    // -----------------------------------------------------------------------
    // No-shipment direct deduction (shipments are no longer required to mark
    // an order delivered). An order with zero active shipments now succeeds
    // via ShipmentsService.drainPackedStockDirect() instead of the old
    // NO_SHIPMENT rejection — reusing PackedStockService.getFifoDraw() for
    // the FIFO plan (mocked here per-test) and the real decrement/StockExit
    // write path.
    // -----------------------------------------------------------------------

    it('order with 10kg bags, no shipment: mark delivered decreases PackedStock correctly and creates StockExit(exitType:order)', async () => {
      const orderFixture = { id: orderId, bagTypeId: 'bt-10', totalKgRequested: '100', bagType: { nominalKg: '10' } };
      // zero shipments — used to be NO_SHIPMENT; outer fixture needs bagTypeId
      // set so markDelivered() takes the direct-deduction branch.
      mockPrisma.clientOrder.findUnique.mockResolvedValue(noShipOrder('bt-10', '100', '10'));
      const tx = makeDeliveryTx(
        [{ id: 'ps-1', bagTypeId: 'bt-10', quantity: 50, reservedQuantity: 0, createdAt: new Date('2024-01-01') }],
        [], [],
        orderFixture,
      );
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
      // 100kg / 10kg-per-bag = 10 bags — same formula createFromOrder() uses.
      mockPackedStockService.getFifoDraw.mockResolvedValue({
        draws: [{ packedStockId: 'ps-1', quantity: 10 }], fulfilled: true, requested: 10, available: 50,
      });

      await service.markDelivered(orderId, clerkUserId);

      expect(mockPackedStockService.getFifoDraw).toHaveBeenCalledWith('bt-10', 10, expect.anything());
      expect(tx._packed[0]).toMatchObject({ quantity: 40 });
      expect(tx.stockExit.create).toHaveBeenCalledTimes(1);
      expect(tx.stockExit.create.mock.calls[0][0].data).toMatchObject({
        exitType: 'order', packedStockId: 'ps-1', bagTypeId: 'bt-10', quantity: 10, orderId, loggedById: internalUserId,
      });
      // No Shipment or ShipmentReservation is touched or required for this path.
      expect(tx.shipment.findUnique).not.toHaveBeenCalled();
      expect(tx.clientOrder.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: orderId }, data: { status: 'delivered' } }),
      );
      expect(mockInvoices.createFromOrder).toHaveBeenCalledWith(orderId, undefined, true);
    });

    it('direct-deduction path locks the order row via FOR UPDATE before reading it, closing the race with a concurrent PATCH /orders/:id', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(noShipOrder('bt-10', '100', '10'));
      const orderFixture = { id: orderId, bagTypeId: 'bt-10', totalKgRequested: '100', bagType: { nominalKg: '10' } };
      const tx = makeDeliveryTx(
        [{ id: 'ps-1', bagTypeId: 'bt-10', quantity: 50, reservedQuantity: 0, createdAt: new Date('2024-01-01') }],
        [], [],
        orderFixture,
      );
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
      mockPackedStockService.getFifoDraw.mockResolvedValue({
        draws: [{ packedStockId: 'ps-1', quantity: 10 }], fulfilled: true, requested: 10, available: 50,
      });

      const callOrder: string[] = [];
      const originalQueryRaw = tx.$queryRaw;
      tx.$queryRaw = fn().mockImplementation(async (...args: any[]) => { callOrder.push('lock'); return originalQueryRaw(...args); });
      const originalFindUnique = tx.clientOrder.findUnique;
      tx.clientOrder.findUnique = fn().mockImplementation(async (...args: any[]) => { callOrder.push('read'); return originalFindUnique(...args); });

      await service.markDelivered(orderId, clerkUserId);

      // First two events prove the order-row lock precedes the order read.
      // (A third 'lock' event follows — drainPackedStockDirect()'s own
      // separate PackedStock-row lock — already covered by its own tests.)
      expect(callOrder.slice(0, 2)).toEqual(['lock', 'read']);
      const lockCall = tx.$queryRaw.mock.calls[0][0] as any;
      expect(lockCall.sql).toContain('FOR UPDATE');
      expect(lockCall.sql).toContain('client_orders');
    });

    it.each([
      ['bt-2', '16', '2', 8],
      ['bt-5', '20', '5', 4],
      ['bt-10', '20', '10', 2],
    ])('order with %s-kg bags (nominalKg=%s, totalKg=%s): correct quantity (%i bags) deducted', async (bagTypeId, totalKg, nominalKg, expectedQty) => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(noShipOrder(bagTypeId, totalKg, nominalKg));
      const orderFixture = { id: orderId, bagTypeId, totalKgRequested: totalKg, bagType: { nominalKg } };
      const tx = makeDeliveryTx(
        [{ id: 'ps-1', bagTypeId, quantity: 100, reservedQuantity: 0, createdAt: new Date('2024-01-01') }],
        [], [],
        orderFixture,
      );
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
      mockPackedStockService.getFifoDraw.mockResolvedValue({
        draws: [{ packedStockId: 'ps-1', quantity: expectedQty }], fulfilled: true, requested: expectedQty, available: 100,
      });

      await service.markDelivered(orderId, clerkUserId);

      expect(mockPackedStockService.getFifoDraw).toHaveBeenCalledWith(bagTypeId, expectedQty, expect.anything());
      expect(tx._packed[0]).toMatchObject({ quantity: 100 - expectedQty });
    });

    it('insufficient stock, no shipment: fails safely — no invoice issued, order status not advanced, nothing partially deducted', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(noShipOrder('bt-10', '100', '10'));
      const orderFixture = { id: orderId, bagTypeId: 'bt-10', totalKgRequested: '100', bagType: { nominalKg: '10' } };
      const tx = makeDeliveryTx(
        [{ id: 'ps-1', bagTypeId: 'bt-10', quantity: 3, reservedQuantity: 0, createdAt: new Date('2024-01-01') }],
        [], [],
        orderFixture,
      );
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
      mockPackedStockService.getFifoDraw.mockResolvedValue({
        draws: [{ packedStockId: 'ps-1', quantity: 3 }], fulfilled: false, requested: 10, available: 3,
      });

      await expect(service.markDelivered(orderId, clerkUserId)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'CONSTRAINT_VIOLATION' }),
      });

      expect(tx.packedStock.update).not.toHaveBeenCalled();
      expect(tx.stockExit.create).not.toHaveBeenCalled();
      expect(tx.clientOrder.update).not.toHaveBeenCalled();
      expect(mockInvoices.createFromOrder).not.toHaveBeenCalled();
    });

    it('second delivery attempt on an already-delivered order: idempotent no-op, no second deduction', async () => {
      // order.status is already 'delivered' — the idempotency guard returns
      // before opening a transaction at all, so a second click can never
      // deduct stock twice.
      const deliveredFixture = orderWith([]);
      deliveredFixture.status = 'delivered';
      mockPrisma.clientOrder.findUnique.mockResolvedValue(deliveredFixture);

      const result = await service.markDelivered(orderId, clerkUserId);

      // findOne() aliases orderBagLines → bagLines on its way out, so compare
      // by contained fields rather than deep-equal against the raw fixture.
      expect(result).toMatchObject({ id: orderId, status: 'delivered' });
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(mockPackedStockService.getFifoDraw).not.toHaveBeenCalled();
      expect(mockInvoices.createFromOrder).not.toHaveBeenCalled();
    });

    // -----------------------------------------------------------------------
    // CONCURRENCY: the outer idempotency check above reads a snapshot taken
    // BEFORE the transaction opens — two near-simultaneous calls can both
    // pass it (both see "not yet delivered"). This is the race a mocked unit
    // test *can* prove deterministically: simulate the in-transaction,
    // lock-protected re-read landing on "already delivered" (as it would for
    // the second of two concurrent callers, once unblocked from the row lock
    // behind the first caller's now-committed transaction) and assert the
    // drain/write path is never reached a second time. The real-Postgres
    // proof that two ACTUAL concurrent transactions serialize on the lock
    // this depends on lives in
    // test/order-delivery-concurrency.integration-spec.ts.
    // -----------------------------------------------------------------------
    it('CONCURRENT RACE (direct-drain path): if the lock-protected in-tx re-read finds the order already delivered, nothing is drained or written a second time', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(noShipOrder('bt-10', '100', '10'));
      const tx = makeDeliveryTx(
        [{ id: 'ps-1', bagTypeId: 'bt-10', quantity: 50, reservedQuantity: 0, createdAt: new Date('2024-01-01') }],
        [], [],
      );
      // Override the default makeDeliveryTx fixture: the in-tx re-read (the
      // `include`-shaped call) returns 'delivered' — as if a concurrent call
      // already committed while this call was blocked on the row lock — and
      // the scalar-only re-fetch that follows returns the finalized row.
      const finalOrder = { id: orderId, status: 'delivered', bagTypeId: 'bt-10', totalKgRequested: '100', bagType: { nominalKg: '10' } };
      tx.clientOrder.findUnique = fn().mockImplementation(async (args: any) => (args?.include ? { ...finalOrder } : finalOrder));
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      const result = await service.markDelivered(orderId, clerkUserId);

      expect(result).toMatchObject({ id: orderId, status: 'delivered' });
      expect(mockPackedStockService.getFifoDraw).not.toHaveBeenCalled();
      expect(tx.stockExit.create).not.toHaveBeenCalled();
      expect(tx.clientOrder.update).not.toHaveBeenCalled(); // no second status write
      expect(tx._packed[0].quantity).toBe(50); // unchanged — no drain
      // Invoice creation is still attempted after the transaction settles —
      // createFromOrder() is independently idempotent/race-safe (see its own tests).
      expect(mockInvoices.createFromOrder).toHaveBeenCalledWith(orderId, undefined, true);
    });

    // KG order (no bagTypeId), no shipment → raw StockLot deduction, FIFO.
    function kgDeliveryTx(totalKg: string, lots: { id: string; kgRemaining: string }[]) {
      const kgOrder = orderWith([]);
      (kgOrder as any).bagTypeId = null;
      mockPrisma.clientOrder.findUnique.mockResolvedValue(kgOrder);
      const tx = makeDeliveryTx([], [], [], {
        id: orderId, bagTypeId: null, totalKgRequested: totalKg, bagType: null,
        charcoalType: 'Picking Ayin', grade: 'B', clientId: 'client-1',
      } as any);
      tx.$queryRaw = fn().mockImplementation(async (sql: any) =>
        String(sql?.strings?.join('') ?? '').includes('stock_lots') ? lots : [],
      );
      tx.stockLot = { update: fn().mockResolvedValue({}) };
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
      return tx;
    }

    it('KG order, no shipment: deducts raw stock FIFO across matching lots and logs StockExit per lot', async () => {
      const tx = kgDeliveryTx('534', [
        { id: 'lot-old', kgRemaining: '500.000' },
        { id: 'lot-new', kgRemaining: '1000.000' },
      ]);

      await service.markDelivered(orderId, clerkUserId);

      expect(mockPackedStockService.getFifoDraw).not.toHaveBeenCalled();
      expect(tx.stockLot.update).toHaveBeenCalledTimes(2);
      expect(tx.stockLot.update.mock.calls[0][0]).toEqual({ where: { id: 'lot-old' }, data: { kgRemaining: { decrement: '500.000' } } });
      expect(tx.stockLot.update.mock.calls[1][0]).toEqual({ where: { id: 'lot-new' }, data: { kgRemaining: { decrement: '34.000' } } });
      expect(tx.stockExit.create).toHaveBeenCalledTimes(2);
      expect(tx.stockExit.create.mock.calls[0][0].data).toMatchObject({
        lotId: 'lot-old', kgQuantity: '500.000', exitType: 'order', orderId, clientId: 'client-1', loggedById: internalUserId,
      });
      expect(tx.stockExit.create.mock.calls[1][0].data).toMatchObject({ lotId: 'lot-new', kgQuantity: '34.000' });
      expect(tx.clientOrder.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: orderId }, data: { status: 'delivered' } }),
      );
      expect(mockInvoices.createFromOrder).toHaveBeenCalledWith(orderId, undefined, true);
    });

    it('KG order, insufficient raw stock: rejects with CONSTRAINT_VIOLATION, nothing written, no invoice', async () => {
      const tx = kgDeliveryTx('600', [{ id: 'lot-1', kgRemaining: '500.000' }]);

      await expect(service.markDelivered(orderId, clerkUserId)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'CONSTRAINT_VIOLATION' }),
      });
      expect(tx.stockLot.update).not.toHaveBeenCalled();
      expect(tx.stockExit.create).not.toHaveBeenCalled();
      expect(tx.clientOrder.update).not.toHaveBeenCalled();
      expect(mockInvoices.createFromOrder).not.toHaveBeenCalled();
    });

    it('succeeds when at least one shipment is non-cancelled, even if others on the order are cancelled', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(
        orderWith([{ id: 'ship-cancelled', status: 'cancelled' }, { id: 'ship-active', status: 'pending' }]),
      );
      const tx = makeDeliveryTx(
        [{ id: 'ps-1', bagTypeId: 'bt-1', quantity: 20, reservedQuantity: 5, createdAt: new Date('2024-01-01') }],
        [{ id: 'ship-cancelled', orderId, status: 'cancelled' }, { id: 'ship-active', orderId, status: 'pending' }],
        [{ id: 'res-1', shipmentId: 'ship-active', packedStockId: 'ps-1', quantity: 5 }],
      );
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.markDelivered(orderId, clerkUserId);

      expect(tx.clientOrder.update).toHaveBeenCalled();
      expect(mockInvoices.createFromOrder).toHaveBeenCalledTimes(1);
      expect(tx._packed[0]).toMatchObject({ quantity: 15, reservedQuantity: 0 });
    });

    it('invoice creation runs exactly once, after the transaction settles, with the same (id, undefined, true) signature as before', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(orderWith([{ id: 'ship-1', status: 'pending' }]));
      const tx = makeDeliveryTx(
        [{ id: 'ps-1', bagTypeId: 'bt-1', quantity: 20, reservedQuantity: 5, createdAt: new Date('2024-01-01') }],
        [{ id: 'ship-1', orderId, status: 'pending' }],
        [{ id: 'res-1', shipmentId: 'ship-1', packedStockId: 'ps-1', quantity: 5 }],
      );
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

      await service.markDelivered(orderId, clerkUserId);

      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
      expect(mockInvoices.createFromOrder).toHaveBeenCalledTimes(1);
      expect(mockInvoices.createFromOrder).toHaveBeenCalledWith(orderId, undefined, true);
    });
  });

  // =========================================================================
  // createInvoiceForOrder() — manual invoice generation endpoint
  // =========================================================================

  describe('createInvoiceForOrder()', () => {
    it('delegates to invoices.createFromOrder(id)', async () => {
      const orderId = 'order-manual-inv';
      const invoice = { id: 'inv-manual', status: 'draft', orderId };
      mockInvoices.createFromOrder.mockResolvedValue(invoice);

      const result = await service.createInvoiceForOrder(orderId);

      expect(mockInvoices.createFromOrder).toHaveBeenCalledWith(orderId);
      expect(result).toBe(invoice);
    });

    it('propagates NotFoundException from createFromOrder when order missing', async () => {
      mockInvoices.createFromOrder.mockRejectedValue(
        new NotFoundException({ error: 'Order not found', code: 'NOT_FOUND' }),
      );

      await expect(service.createInvoiceForOrder('bad-id')).rejects.toThrow(NotFoundException);
    });

    it('propagates BadRequestException from createFromOrder when order not delivered', async () => {
      mockInvoices.createFromOrder.mockRejectedValue(
        new BadRequestException({ error: 'Invoice can only be generated for delivered orders', code: 'CONSTRAINT_VIOLATION' }),
      );

      await expect(service.createInvoiceForOrder('confirmed-order')).rejects.toThrow(BadRequestException);
    });
  });

  // =========================================================================
  // create() — order creation + client.lastOrderDate/avgOrderDays side-effects
  // =========================================================================

  describe('create()', () => {
    const userId = 'clerk-user-1';
    const dbUser = { id: 'db-user-1', clerkId: userId };
    const baseDto = {
      clientId: 'client-1',
      charcoalType: 'coconut',
      grade: 'A',
      totalKgRequested: '500.000',
      pricePerBag: '850.00',
      currency: 'USD',
    };

    describe('orderDate', () => {
      beforeEach(() => {
        jest.useFakeTimers().setSystemTime(new Date('2026-11-30T12:00:00Z')); // 14:00 Beirut
        mockPrisma.user.findUnique.mockResolvedValue(dbUser);
        mockPrisma.client.findUnique.mockResolvedValue({
          id: 'client-1', currency: 'USD', lastOrderDate: new Date('2026-11-28T10:00:00Z'), avgOrderDays: null,
        });
        mockPrisma.clientOrder.create.mockResolvedValue({ id: 'o' });
        mockPrisma.client.update.mockResolvedValue({});
      });
      afterEach(() => { jest.useRealTimers(); });

      it('saves an earlier order date on that day, at the current time of day', async () => {
        await service.create({ ...baseDto, orderDate: '2026-11-20' } as CreateOrderDto, userId);
        expect(mockPrisma.clientOrder.create.mock.calls[0][0].data.createdAt).toEqual(new Date('2026-11-20T12:00:00Z'));
        // Older than the client's last order: lastOrderDate / avgOrderDays untouched.
        expect(mockPrisma.client.update.mock.calls[0][0].data).toEqual({});
      });

      it("today's date is saved as now", async () => {
        await service.create({ ...baseDto, orderDate: '2026-11-30' } as CreateOrderDto, userId);
        expect(mockPrisma.clientOrder.create.mock.calls[0][0].data.createdAt).toEqual(new Date('2026-11-30T12:00:00Z'));
        expect(mockPrisma.client.update.mock.calls[0][0].data.lastOrderDate).toEqual(new Date('2026-11-30T12:00:00Z'));
      });

      it.each(['2026-12-01', '2026-02-31', '2020-01-01'])('rejects order date "%s"', async (orderDate) => {
        await expect(service.create({ ...baseDto, orderDate } as CreateOrderDto, userId)).rejects.toThrow(BadRequestException);
        expect(mockPrisma.clientOrder.create).not.toHaveBeenCalled();
      });
    });

    it('successful creation: passes through all provided fields and returns the created order', async () => {
      mockPrisma.user.findUnique.mockResolvedValue(dbUser);
      mockPrisma.client.findUnique.mockResolvedValue({ id: 'client-1', currency: 'USD', lastOrderDate: null, avgOrderDays: null });
      const createdOrder = { id: 'order-new-1', ...baseDto };
      mockPrisma.clientOrder.create.mockResolvedValue(createdOrder);
      mockPrisma.client.update.mockResolvedValue({ id: 'client-1' });

      const dto = {
        ...baseDto,
        bagTypeId: 'bagtype-1',
        notes: 'urgent',
        driverId: 'driver-1',
        supplierName: 'Acme Charcoal',
      };

      const result = await service.create(dto as CreateOrderDto, userId);

      expect(mockPrisma.clientOrder.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            clientId: 'client-1',
            charcoalType: 'coconut',
            grade: 'A',
            totalKgRequested: '500.000',
            bagTypeId: 'bagtype-1',
            pricePerBag: '850.00',
            currency: 'USD',
            createdById: 'db-user-1',
            notes: 'urgent',
            driverId: 'driver-1',
            supplierName: 'Acme Charcoal',
          }),
        }),
      );
      expect(result).toBe(createdOrder);
    });

    it('client not found: throws NotFoundException and never opens a transaction', async () => {
      mockPrisma.user.findUnique.mockResolvedValue(dbUser);
      mockPrisma.client.findUnique.mockResolvedValue(null);

      await expect(service.create(baseDto as CreateOrderDto, userId)).rejects.toBeInstanceOf(NotFoundException);
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(mockPrisma.clientOrder.create).not.toHaveBeenCalled();
    });

    it('currency mismatch: rejects with CONSTRAINT_VIOLATION when dto.currency differs from the client\'s own currency, and never opens a transaction', async () => {
      // baseDto.currency is 'USD'; the client is LBP — every downstream balance
      // calculation assumes an order's (and its eventual invoice's) currency
      // always matches the client's, since Payment.amount is always stored in
      // the client's own currency (PaymentsService).
      mockPrisma.user.findUnique.mockResolvedValue(dbUser);
      mockPrisma.client.findUnique.mockResolvedValue({ id: 'client-1', currency: 'LBP', lastOrderDate: null, avgOrderDays: null });

      await expect(service.create(baseDto as CreateOrderDto, userId)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'CONSTRAINT_VIOLATION' }),
      });
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(mockPrisma.clientOrder.create).not.toHaveBeenCalled();
    });

    it('authenticated user not found: throws NotFoundException before ever checking the client', async () => {
      mockPrisma.user.findUnique.mockResolvedValue(null);

      await expect(service.create(baseDto as CreateOrderDto, userId)).rejects.toBeInstanceOf(NotFoundException);
      expect(mockPrisma.client.findUnique).not.toHaveBeenCalled();
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    // -------------------------------------------------------------------------
    // Multiple-locations audit, 2026-08-31 — CASE 4/5: Normal Order can select
    // Location A / Location B. Required-location audit, 2026-09 — once a
    // client is enabled for multiple locations, a NEW order MUST have one.
    // -------------------------------------------------------------------------
    describe('locationId (forensic audit, 2026-08-31 / required-location audit, 2026-09)', () => {
      it('CASE 4 — multi-location client + valid active Location A → accepted', async () => {
        mockPrisma.user.findUnique.mockResolvedValue(dbUser);
        mockPrisma.client.findUnique.mockResolvedValue({ id: 'client-1', currency: 'USD', lastOrderDate: null, avgOrderDays: null, multiLocationEnabled: true });
        mockPrisma.clientLocation.findUnique.mockResolvedValue({ id: 'loc-a', clientId: 'client-1', name: 'Hamra Branch', isActive: true });
        mockPrisma.clientOrder.create.mockResolvedValue({ id: 'order-loc-a' });
        mockPrisma.client.update.mockResolvedValue({ id: 'client-1' });

        await service.create({ ...baseDto, locationId: 'loc-a' } as CreateOrderDto, userId);

        expect(mockPrisma.clientOrder.create).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ locationId: 'loc-a' }) }),
        );
      });

      it('CASE 5 — multi-location client + valid active Location B (a different location than CASE 4) → accepted', async () => {
        mockPrisma.user.findUnique.mockResolvedValue(dbUser);
        mockPrisma.client.findUnique.mockResolvedValue({ id: 'client-1', currency: 'USD', lastOrderDate: null, avgOrderDays: null, multiLocationEnabled: true });
        mockPrisma.clientLocation.findUnique.mockResolvedValue({ id: 'loc-b', clientId: 'client-1', name: 'Jounieh Branch', isActive: true });
        mockPrisma.clientOrder.create.mockResolvedValue({ id: 'order-loc-b' });
        mockPrisma.client.update.mockResolvedValue({ id: 'client-1' });

        await service.create({ ...baseDto, locationId: 'loc-b' } as CreateOrderDto, userId);

        expect(mockPrisma.clientOrder.create).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ locationId: 'loc-b' }) }),
        );
      });

      it('multi-location client + NO location → rejected with CONSTRAINT_VIOLATION, never reaches the transaction', async () => {
        mockPrisma.user.findUnique.mockResolvedValue(dbUser);
        mockPrisma.client.findUnique.mockResolvedValue({ id: 'client-1', currency: 'USD', lastOrderDate: null, avgOrderDays: null, multiLocationEnabled: true });

        await expect(service.create(baseDto as CreateOrderDto, userId)).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'CONSTRAINT_VIOLATION' }),
        });
        expect(mockPrisma.clientLocation.findUnique).not.toHaveBeenCalled();
        expect(mockPrisma.clientOrder.create).not.toHaveBeenCalled();
        expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      });

      it('multi-location client + a NONEXISTENT location → rejected (NotFoundException)', async () => {
        mockPrisma.user.findUnique.mockResolvedValue(dbUser);
        mockPrisma.client.findUnique.mockResolvedValue({ id: 'client-1', currency: 'USD', lastOrderDate: null, avgOrderDays: null, multiLocationEnabled: true });
        mockPrisma.clientLocation.findUnique.mockResolvedValue(null);

        await expect(service.create({ ...baseDto, locationId: 'loc-ghost' } as CreateOrderDto, userId)).rejects.toBeInstanceOf(NotFoundException);
        expect(mockPrisma.clientOrder.create).not.toHaveBeenCalled();
      });

      it('multi-location client + a location belonging to a DIFFERENT client → rejected — never silently attaches another client\'s branch', async () => {
        mockPrisma.user.findUnique.mockResolvedValue(dbUser);
        mockPrisma.client.findUnique.mockResolvedValue({ id: 'client-1', currency: 'USD', lastOrderDate: null, avgOrderDays: null, multiLocationEnabled: true });
        mockPrisma.clientLocation.findUnique.mockResolvedValue({ id: 'loc-x', clientId: 'other-client', name: 'Foreign Branch', isActive: true });

        await expect(service.create({ ...baseDto, locationId: 'loc-x' } as CreateOrderDto, userId)).rejects.toBeInstanceOf(NotFoundException);
        expect(mockPrisma.clientOrder.create).not.toHaveBeenCalled();
      });

      it('multi-location client + a DEACTIVATED location → rejected', async () => {
        mockPrisma.user.findUnique.mockResolvedValue(dbUser);
        mockPrisma.client.findUnique.mockResolvedValue({ id: 'client-1', currency: 'USD', lastOrderDate: null, avgOrderDays: null, multiLocationEnabled: true });
        mockPrisma.clientLocation.findUnique.mockResolvedValue({ id: 'loc-a', clientId: 'client-1', name: 'Hamra Branch', isActive: false });

        await expect(service.create({ ...baseDto, locationId: 'loc-a' } as CreateOrderDto, userId)).rejects.toBeInstanceOf(BadRequestException);
        expect(mockPrisma.clientOrder.create).not.toHaveBeenCalled();
      });

      it('single-location client (multiLocationEnabled: false/undefined) + NO locationId → accepted, locationId omitted from the write', async () => {
        mockPrisma.user.findUnique.mockResolvedValue(dbUser);
        mockPrisma.client.findUnique.mockResolvedValue({ id: 'client-1', currency: 'USD', lastOrderDate: null, avgOrderDays: null });
        mockPrisma.clientOrder.create.mockResolvedValue({ id: 'order-no-loc' });
        mockPrisma.client.update.mockResolvedValue({ id: 'client-1' });

        await service.create(baseDto as CreateOrderDto, userId);

        expect(mockPrisma.clientLocation.findUnique).not.toHaveBeenCalled();
        const call = mockPrisma.clientOrder.create.mock.calls[0][0];
        expect(call.data.locationId).toBeUndefined();
      });
    });

    it('first order: client has no lastOrderDate — avgOrderDays is not written, only lastOrderDate', async () => {
      mockPrisma.user.findUnique.mockResolvedValue(dbUser);
      mockPrisma.client.findUnique.mockResolvedValue({ id: 'client-1', currency: 'USD', lastOrderDate: null, avgOrderDays: null });
      mockPrisma.clientOrder.create.mockResolvedValue({ id: 'order-new-2' });
      mockPrisma.client.update.mockResolvedValue({ id: 'client-1' });

      await service.create(baseDto as CreateOrderDto, userId);

      const clientUpdateCall = mockPrisma.client.update.mock.calls[0][0];
      expect(clientUpdateCall.data).toHaveProperty('lastOrderDate');
      expect(clientUpdateCall.data).not.toHaveProperty('avgOrderDays');
    });

    it('rolling average: blends the prior avgOrderDays with the new gap since lastOrderDate', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-07-06T00:00:00.000Z'));
      try {
        // lastOrderDate was 10 days before "now"; prior rolling average was 6 days.
        const lastOrderDate = new Date('2026-06-26T00:00:00.000Z');
        mockPrisma.user.findUnique.mockResolvedValue(dbUser);
        mockPrisma.client.findUnique.mockResolvedValue({ id: 'client-1', currency: 'USD', lastOrderDate, avgOrderDays: 6 });
        mockPrisma.clientOrder.create.mockResolvedValue({ id: 'order-new-3' });
        mockPrisma.client.update.mockResolvedValue({ id: 'client-1' });

        await service.create(baseDto as CreateOrderDto, userId);

        // daysDiff = 10, oldAvg = 6 → newAvg = (6 + 10) / 2 = 8.00
        const clientUpdateCall = mockPrisma.client.update.mock.calls[0][0];
        expect(clientUpdateCall.data.avgOrderDays).toBe('8.00');
        expect(clientUpdateCall.data.lastOrderDate).toEqual(new Date('2026-07-06T00:00:00.000Z'));
      } finally {
        jest.useRealTimers();
      }
    });

    it('transaction: creates the order and updates the client together in one $transaction call', async () => {
      mockPrisma.user.findUnique.mockResolvedValue(dbUser);
      mockPrisma.client.findUnique.mockResolvedValue({ id: 'client-1', currency: 'USD', lastOrderDate: null, avgOrderDays: null });
      mockPrisma.clientOrder.create.mockResolvedValue({ id: 'order-new-4' });
      mockPrisma.client.update.mockResolvedValue({ id: 'client-1' });

      await service.create(baseDto as CreateOrderDto, userId);

      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
      const submittedOps = mockPrisma.$transaction.mock.calls[0][0];
      expect(Array.isArray(submittedOps)).toBe(true);
      expect(submittedOps).toHaveLength(2);
    });

    it('transaction: if the client-update half fails, create() rejects (order creation does not stand alone)', async () => {
      mockPrisma.user.findUnique.mockResolvedValue(dbUser);
      mockPrisma.client.findUnique.mockResolvedValue({ id: 'client-1', currency: 'USD', lastOrderDate: null, avgOrderDays: null });
      mockPrisma.clientOrder.create.mockResolvedValue({ id: 'order-new-5' });
      mockPrisma.client.update.mockRejectedValue(new Error('DB write failed'));

      await expect(service.create(baseDto as CreateOrderDto, userId)).rejects.toThrow('DB write failed');
    });
  });

  // =========================================================================
  // findAll() — paginated, filterable order listing
  // =========================================================================

  describe('findAll()', () => {
    beforeEach(() => {
      mockPrisma.clientOrder.findMany.mockResolvedValue([]);
      mockPrisma.clientOrder.count.mockResolvedValue(0);
    });

    it('pagination: page 2 with limit 10 skips the first 10 rows', async () => {
      await service.findAll(2, 10);

      expect(mockPrisma.clientOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 10, take: 10 }),
      );
    });

    it('sorting: orders by createdAt descending (newest first), a @@index-backed field — stable across pages', async () => {
      await service.findAll(1, 20);

      expect(mockPrisma.clientOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: { createdAt: 'desc' } }),
      );
    });

    it('list query stays lightweight: only client (id/name), bagType (id/name/nominalKg), and location (id/name) are included — no shipments/invoices/driver/bagLines on the list endpoint', async () => {
      await service.findAll(1, 20);

      const call = mockPrisma.clientOrder.findMany.mock.calls[0][0];
      expect(call.include).toEqual({
        client: { select: { id: true, name: true } },
        bagType: { select: { id: true, name: true, nominalKg: true } },
        location: { select: { id: true, name: true } },
        _count: { select: { returns: true } },
      });
    });

    it('count() always runs with the SAME where filter as findMany() — total reflects the filtered set, not the whole table', async () => {
      mockPrisma.clientOrder.findMany.mockResolvedValue([{ id: 'o1' }]);
      mockPrisma.clientOrder.count.mockResolvedValue(1);

      await service.findAll(1, 20, undefined, 'confirmed' as OrderStatus);

      expect(mockPrisma.clientOrder.count).toHaveBeenCalledWith({ where: { status: 'confirmed' } });
    });

    it('client filter: adds clientId to the where clause', async () => {
      await service.findAll(1, 20, 'client-42');

      expect(mockPrisma.clientOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { clientId: 'client-42' } }),
      );
    });

    it('status filter: adds status to the where clause', async () => {
      await service.findAll(1, 20, undefined, 'confirmed' as OrderStatus);

      expect(mockPrisma.clientOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { status: 'confirmed' } }),
      );
    });

    it('search filter: adds a case-insensitive client-name contains clause', async () => {
      await service.findAll(1, 20, undefined, undefined, 'acme');

      expect(mockPrisma.clientOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { client: { name: { contains: 'acme', mode: 'insensitive' } } },
        }),
      );
    });

    it('date filter: dateFrom/dateTo are whole calendar days (dateTo included), on createdAt', async () => {
      await service.findAll(1, 20, undefined, undefined, undefined, { dateFrom: '2026-12-05', dateTo: '2026-12-11' });

      const where = mockPrisma.clientOrder.findMany.mock.calls[0][0].where;
      expect(where.createdAt.gte).toEqual(new Date('2026-12-05T00:00:00'));
      expect(where.createdAt.lt).toEqual(new Date('2026-12-12T00:00:00'));
      expect(mockPrisma.clientOrder.count).toHaveBeenCalledWith({ where });
    });

    it('date filter: a malformed date is ignored, not passed to Prisma', async () => {
      await service.findAll(1, 20, undefined, undefined, undefined, { dateFrom: 'yesterday' });

      expect(mockPrisma.clientOrder.findMany.mock.calls[0][0].where).toEqual({});
    });

    it('withInvoices: adds the live (non-cancelled) invoices with lines/total/status', async () => {
      await service.findAll(1, 20, undefined, undefined, undefined, { withInvoices: true });

      expect(mockPrisma.clientOrder.findMany.mock.calls[0][0].include.invoices).toEqual({
        where: { status: { not: 'cancelled' } },
        select: { id: true, displayId: true, total: true, paidAmount: true, status: true, lines: true },
      });
    });

    it('combined filters: clientId + status + search all apply together', async () => {
      const data = [{ id: 'o1' }];
      mockPrisma.clientOrder.findMany.mockResolvedValue(data);
      mockPrisma.clientOrder.count.mockResolvedValue(1);

      const result = await service.findAll(1, 20, 'client-42', 'draft' as OrderStatus, 'acme');

      expect(mockPrisma.clientOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            clientId: 'client-42',
            status: 'draft',
            client: { name: { contains: 'acme', mode: 'insensitive' } },
          },
        }),
      );
      expect(result).toEqual({ data, total: 1, page: 1, limit: 20 });
    });

    it('empty results: returns an empty data array with total 0', async () => {
      const result = await service.findAll(1, 20);

      expect(result).toEqual({ data: [], total: 0, page: 1, limit: 20 });
    });
  });

  // =========================================================================
  // findDeliveryQueue() — its OWN pagination/search/filter/sort, entirely
  // independent of findAll()'s order-history listing.
  // =========================================================================

  describe('findDeliveryQueue()', () => {
    beforeEach(() => {
      mockPrisma.clientOrder.findMany.mockResolvedValue([]);
      mockPrisma.clientOrder.count.mockResolvedValue(0);
    });

    it('pagination: page 2 with limit 10 skips the first 10 rows, independent of any other query', async () => {
      await service.findDeliveryQueue(2, 10);

      expect(mockPrisma.clientOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 10, take: 10 }),
      );
    });

    it('default status filter: draft, confirmed, and partially_delivered ONLY — never delivered/invoiced/paid', async () => {
      await service.findDeliveryQueue(1, 10);

      expect(mockPrisma.clientOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { status: { in: ['draft', 'confirmed', 'partially_delivered'] } },
        }),
      );
      expect(mockPrisma.clientOrder.count).toHaveBeenCalledWith({
        where: { status: { in: ['draft', 'confirmed', 'partially_delivered'] } },
      });
    });

    it('status filter: narrows to a single queue-eligible status when given', async () => {
      await service.findDeliveryQueue(1, 10, undefined, undefined, 'partially_delivered' as OrderStatus);

      expect(mockPrisma.clientOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { status: { in: ['partially_delivered'] } } }),
      );
    });

    it('status filter: a non-queue status (e.g. delivered) is ignored — falls back to the full queue set rather than ever returning delivered orders', async () => {
      await service.findDeliveryQueue(1, 10, undefined, undefined, 'delivered' as OrderStatus);

      expect(mockPrisma.clientOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { status: { in: ['draft', 'confirmed', 'partially_delivered'] } },
        }),
      );
    });

    it('driver filter: adds driverId to the where clause', async () => {
      await service.findDeliveryQueue(1, 10, undefined, 'driver-1');

      expect(mockPrisma.clientOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: { in: ['draft', 'confirmed', 'partially_delivered'] },
            driverId: 'driver-1',
          },
        }),
      );
    });

    it('search filter: case-insensitive client-name contains clause, same pattern as findAll()', async () => {
      await service.findDeliveryQueue(1, 10, 'acme');

      expect(mockPrisma.clientOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            client: { name: { contains: 'acme', mode: 'insensitive' } },
          }),
        }),
      );
    });

    it('default sort: createdAt ascending (oldest waiting first) — no priority field exists, so this is the queue default', async () => {
      await service.findDeliveryQueue(1, 10);

      expect(mockPrisma.clientOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: { createdAt: 'asc' } }),
      );
    });

    it('sortBy=createdAt, sortOrder=desc: newest order first', async () => {
      await service.findDeliveryQueue(1, 10, undefined, undefined, undefined, 'createdAt', 'desc');

      expect(mockPrisma.clientOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: { createdAt: 'desc' } }),
      );
    });

    it('sortBy=client: sorts by the related client name', async () => {
      await service.findDeliveryQueue(1, 10, undefined, undefined, undefined, 'client');

      expect(mockPrisma.clientOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: { client: { name: 'asc' } } }),
      );
    });

    it('sortBy=weight: sorts by totalKgRequested', async () => {
      await service.findDeliveryQueue(1, 10, undefined, undefined, undefined, 'weight', 'desc');

      expect(mockPrisma.clientOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: { totalKgRequested: 'desc' } }),
      );
    });

    it('sortBy=status: sorts by the status column', async () => {
      await service.findDeliveryQueue(1, 10, undefined, undefined, undefined, 'status');

      expect(mockPrisma.clientOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: { status: 'asc' } }),
      );
    });

    it('an unrecognized sortBy value falls back to the default (createdAt asc)', async () => {
      await service.findDeliveryQueue(1, 10, undefined, undefined, undefined, 'priority');

      expect(mockPrisma.clientOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: { createdAt: 'asc' } }),
      );
    });

    it('select stays minimal: no shipments/invoices/bagLines/orderBagLines — only what a delivery card needs, driver included', async () => {
      await service.findDeliveryQueue(1, 10);

      const call = mockPrisma.clientOrder.findMany.mock.calls[0][0];
      expect(call.select).toEqual({
        id: true,
        displayId: true,
        clientId: true,
        client: { select: { id: true, name: true } },
        charcoalType: true,
        grade: true,
        totalKgRequested: true,
        bagTypeId: true,
        bagType: { select: { id: true, name: true, nominalKg: true } },
        status: true,
        createdAt: true,
        driverId: true,
        driver: { select: { id: true, name: true } },
        locationId: true,
        location: { select: { id: true, name: true } },
      });
    });

    it('count() always runs with the SAME where filter as findMany() — total reflects the filtered queue, not the whole table', async () => {
      mockPrisma.clientOrder.findMany.mockResolvedValue([{ id: 'o1' }]);
      mockPrisma.clientOrder.count.mockResolvedValue(1);

      const result = await service.findDeliveryQueue(1, 10, undefined, 'driver-1');

      expect(result.total).toBe(1);
      expect(mockPrisma.clientOrder.count).toHaveBeenCalledWith({
        where: {
          status: { in: ['draft', 'confirmed', 'partially_delivered'] },
          driverId: 'driver-1',
        },
      });
    });

    it('combined filters: driverId + status + search all apply together', async () => {
      const data = [{ id: 'o1' }];
      mockPrisma.clientOrder.findMany.mockResolvedValue(data);
      mockPrisma.clientOrder.count.mockResolvedValue(1);

      const result = await service.findDeliveryQueue(1, 10, 'acme', 'driver-1', 'draft' as OrderStatus);

      expect(mockPrisma.clientOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: { in: ['draft'] },
            driverId: 'driver-1',
            client: { name: { contains: 'acme', mode: 'insensitive' } },
          },
        }),
      );
      expect(result).toEqual({ data, total: 1, page: 1, limit: 10 });
    });

    it('empty results: returns an empty data array with total 0 — the "all caught up" case', async () => {
      const result = await service.findDeliveryQueue(1, 10);

      expect(result).toEqual({ data: [], total: 0, page: 1, limit: 10 });
    });
  });

  // =========================================================================
  // findOne() — single order with client/driver/shipments/bagLines/invoices
  // =========================================================================

  describe('findOne()', () => {
    it('success: returns the order with the bagLines alias set from orderBagLines', async () => {
      const bagLines = [{ id: 'obl-1', bagTypeId: 'bt-1', quantity: 5 }];
      mockPrisma.clientOrder.findUnique.mockResolvedValue({
        id: 'order-1',
        status: 'draft',
        orderBagLines: bagLines,
      });

      const result = await service.findOne('order-1');

      expect(result.orderBagLines).toBe(bagLines);
      expect(result.bagLines).toBe(bagLines);
    });

    it('not found: throws NotFoundException with code NOT_FOUND', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(null);

      await expect(service.findOne('missing-order')).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'NOT_FOUND' }),
      });
    });

    it('verifies the exact set of included relations requested from Prisma', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue({ id: 'order-1', orderBagLines: [] });

      await service.findOne('order-1');

      expect(mockPrisma.clientOrder.findUnique).toHaveBeenCalledWith({
        where: { id: 'order-1' },
        include: {
          client: true,
          driver: { select: { id: true, name: true } },
          bagType: { select: { id: true, name: true, nominalKg: true } },
          location: { select: { id: true, name: true, address: true } },
          shipments: { include: { bags: { include: { bagType: true } } } },
          orderBagLines: { include: { bagType: true } },
          invoices: true,
          returns: {
            orderBy: { createdAt: 'desc' },
            include: {
              createdBy: { select: { id: true, name: true } },
              replacementOrder: { select: { id: true, displayId: true } },
            },
          },
          replacementFor: { select: { id: true, order: { select: { id: true, displayId: true } } } },
        },
      });
    });

    it('bagLines alias: an empty orderBagLines array is aliased to an empty bagLines array, not omitted', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue({ id: 'order-1', orderBagLines: [] });

      const result = await service.findOne('order-1');

      expect(result.bagLines).toEqual([]);
      expect('bagLines' in result).toBe(true);
    });
  });

  // =========================================================================
  // update() — protected-field lock once an order leaves 'draft'
  // (Finding #1 remediation: clientId, pricePerBag, currency,
  // totalKgRequested, bagTypeId may only change while status === 'draft')
  // =========================================================================

  describe('update()', () => {
    function orderWith(status: string) {
      return {
        id: 'order-uuid-upd',
        status,
        shipments: [],
        client: {},
        orderBagLines: [],
        bagType: null,
      };
    }

    it('draft order: a protected field (pricePerBag) updates successfully', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(orderWith('draft'));
      mockPrisma.clientOrder.update.mockResolvedValue({ id: 'order-uuid-upd', pricePerBag: '900.00' });

      await service.update('order-uuid-upd', { pricePerBag: '900.00' } as UpdateOrderDto);

      expect(mockPrisma.clientOrder.update).toHaveBeenCalledWith({
        where: { id: 'order-uuid-upd' },
        data: { pricePerBag: '900.00' },
      });
    });

    it.each(['confirmed', 'partially_delivered', 'delivered', 'invoiced'])(
      '%s order: rejects a protected field change with ConflictException(code CONFLICT)',
      async (status) => {
        mockPrisma.clientOrder.findUnique.mockResolvedValue(orderWith(status));

        await expect(
          service.update('order-uuid-upd', { pricePerBag: '900.00' } as UpdateOrderDto),
        ).rejects.toBeInstanceOf(ConflictException);
        await expect(
          service.update('order-uuid-upd', { pricePerBag: '900.00' } as UpdateOrderDto),
        ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'CONFLICT' }) });

        expect(mockPrisma.clientOrder.update).not.toHaveBeenCalled();
      },
    );

    it.each(['clientId', 'pricePerBag', 'currency', 'totalKgRequested', 'bagTypeId'])(
      'confirmed order: rejects when %s alone is included',
      async (field) => {
        mockPrisma.clientOrder.findUnique.mockResolvedValue(orderWith('confirmed'));

        await expect(
          service.update('order-uuid-upd', { [field]: 'x' } as unknown as UpdateOrderDto),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(mockPrisma.clientOrder.update).not.toHaveBeenCalled();
      },
    );

    it('confirmed order: mixing a protected field with an allowed field rejects the whole update', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(orderWith('confirmed'));

      await expect(
        service.update('order-uuid-upd', { notes: 'urgent', currency: 'LBP' } as UpdateOrderDto),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(mockPrisma.clientOrder.update).not.toHaveBeenCalled();
    });

    it('confirmed order: allowed fields (notes, driverId, supplierName, charcoalType, grade) still update successfully', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(orderWith('confirmed'));
      mockPrisma.clientOrder.update.mockResolvedValue({ id: 'order-uuid-upd', notes: 'urgent' });

      await service.update('order-uuid-upd', {
        notes: 'urgent',
        driverId: 'driver-uuid-1',
        supplierName: 'Acme Charcoal',
        charcoalType: 'coconut',
        grade: 'B',
      } as UpdateOrderDto);

      expect(mockPrisma.clientOrder.update).toHaveBeenCalledWith({
        where: { id: 'order-uuid-upd' },
        data: {
          charcoalType: 'coconut',
          grade: 'B',
          notes: 'urgent',
          driverId: 'driver-uuid-1',
          supplierName: 'Acme Charcoal',
        },
      });
    });

    it('delivered order: an empty/no-op update (no protected fields present) still succeeds', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(orderWith('delivered'));
      mockPrisma.clientOrder.update.mockResolvedValue({ id: 'order-uuid-upd' });

      await expect(service.update('order-uuid-upd', {} as UpdateOrderDto)).resolves.toBeDefined();
      expect(mockPrisma.clientOrder.update).toHaveBeenCalledWith({
        where: { id: 'order-uuid-upd' },
        data: {},
      });
    });

    // -----------------------------------------------------------------------
    // Finding #4 remediation: partial-update whitelisting behavior
    // -----------------------------------------------------------------------

    it('partial update: only the single provided field (grade) is written, nothing else', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(orderWith('draft'));
      mockPrisma.clientOrder.update.mockResolvedValue({ id: 'order-uuid-upd', grade: 'C' });

      await service.update('order-uuid-upd', { grade: 'C' } as UpdateOrderDto);

      expect(mockPrisma.clientOrder.update).toHaveBeenCalledWith({
        where: { id: 'order-uuid-upd' },
        data: { grade: 'C' },
      });
    });

    it('explicit null clearing: notes: null is written as null, not omitted', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(orderWith('confirmed'));
      mockPrisma.clientOrder.update.mockResolvedValue({ id: 'order-uuid-upd', notes: null });

      await service.update('order-uuid-upd', { notes: null } as unknown as UpdateOrderDto);

      expect(mockPrisma.clientOrder.update).toHaveBeenCalledWith({
        where: { id: 'order-uuid-upd' },
        data: { notes: null },
      });
    });

    it('explicit null clearing: bagTypeId: null on a draft order clears the bag-type reference', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(orderWith('draft'));
      mockPrisma.clientOrder.update.mockResolvedValue({ id: 'order-uuid-upd', bagTypeId: null });

      await service.update('order-uuid-upd', { bagTypeId: null } as unknown as UpdateOrderDto);

      expect(mockPrisma.clientOrder.update).toHaveBeenCalledWith({
        where: { id: 'order-uuid-upd' },
        data: { bagTypeId: null },
      });
    });

    it('unchanged fields: fields absent from the DTO never appear in the write payload', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(orderWith('draft'));
      mockPrisma.clientOrder.update.mockResolvedValue({ id: 'order-uuid-upd' });

      await service.update('order-uuid-upd', { grade: 'B', notes: 'hello' } as UpdateOrderDto);

      const writtenData = mockPrisma.clientOrder.update.mock.calls[0][0].data;
      expect(Object.keys(writtenData).sort()).toEqual(['grade', 'notes']);
      expect(writtenData).not.toHaveProperty('clientId');
      expect(writtenData).not.toHaveProperty('pricePerBag');
      expect(writtenData).not.toHaveProperty('currency');
      expect(writtenData).not.toHaveProperty('totalKgRequested');
      expect(writtenData).not.toHaveProperty('bagTypeId');
      expect(writtenData).not.toHaveProperty('driverId');
      expect(writtenData).not.toHaveProperty('supplierName');
      expect(writtenData).not.toHaveProperty('charcoalType');
    });

    it('draft order: every allowed and protected field can be updated together in a single call', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue(orderWith('draft'));
      mockPrisma.client.findUnique.mockResolvedValue({ id: 'client-2', currency: 'LBP' });
      const fullDto = {
        clientId: 'client-2',
        charcoalType: 'hardwood',
        grade: 'B',
        totalKgRequested: '750.000',
        bagTypeId: 'bagtype-2',
        pricePerBag: '920.00',
        currency: 'LBP',
        notes: 'rush order',
        driverId: 'driver-2',
        supplierName: 'New Supplier',
      };
      mockPrisma.clientOrder.update.mockResolvedValue({ id: 'order-uuid-upd', ...fullDto });

      await service.update('order-uuid-upd', fullDto as UpdateOrderDto);

      expect(mockPrisma.clientOrder.update).toHaveBeenCalledWith({
        where: { id: 'order-uuid-upd' },
        data: fullDto,
      });
    });

    it('draft order: switching clientId to a client with a different currency, without also updating currency, is rejected', async () => {
      // orderWith('draft')'s currency defaults to undefined (i.e. stays whatever
      // the fixture's currency field is) — set it explicitly to 'USD' so the
      // mismatch against the new client (LBP) is the only thing under test.
      mockPrisma.clientOrder.findUnique.mockResolvedValue({ ...orderWith('draft'), currency: 'USD' });
      mockPrisma.client.findUnique.mockResolvedValue({ id: 'client-lbp', currency: 'LBP' });

      await expect(
        service.update('order-uuid-upd', { clientId: 'client-lbp' } as UpdateOrderDto),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'CONSTRAINT_VIOLATION' }),
      });
      expect(mockPrisma.clientOrder.update).not.toHaveBeenCalled();
    });

    it('draft order: changing currency alone to something other than the order\'s own client currency is rejected', async () => {
      mockPrisma.clientOrder.findUnique.mockResolvedValue({
        ...orderWith('draft'),
        currency: 'USD',
        client: { id: 'client-uuid-upd', currency: 'USD' },
      });

      await expect(
        service.update('order-uuid-upd', { currency: 'LBP' } as UpdateOrderDto),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'CONSTRAINT_VIOLATION' }),
      });
      expect(mockPrisma.clientOrder.update).not.toHaveBeenCalled();
    });

    // -------------------------------------------------------------------------
    // Multiple-locations audit, 2026-08-31 — locationId is editable in any
    // order status (informational provenance, like notes/driverId/supplierName).
    // Required-location audit, 2026-09, decision B — updating an OLD order
    // never retroactively requires a location just because the client is
    // currently multi-location; the ONE thing blocked is explicitly clearing
    // a location an order already has, while that client is multi-location.
    // -------------------------------------------------------------------------
    describe('locationId (forensic audit, 2026-08-31 / required-location audit, 2026-09)', () => {
      it('a non-draft order can still have its locationId changed (never a protected/locked field)', async () => {
        mockPrisma.clientOrder.findUnique.mockResolvedValue({ ...orderWith('delivered'), clientId: 'client-1' });
        mockPrisma.clientLocation.findUnique.mockResolvedValue({ id: 'loc-a', clientId: 'client-1', name: 'Hamra Branch', isActive: true });
        mockPrisma.clientOrder.update.mockResolvedValue({ id: 'order-uuid-upd', locationId: 'loc-a' });

        await service.update('order-uuid-upd', { locationId: 'loc-a' } as UpdateOrderDto);

        expect(mockPrisma.clientOrder.update).toHaveBeenCalledWith({
          where: { id: 'order-uuid-upd' },
          data: { locationId: 'loc-a' },
        });
      });

      it('explicitly clearing locationId (null) writes null, skipping location validation, when the order never had one', async () => {
        mockPrisma.clientOrder.findUnique.mockResolvedValue({ ...orderWith('draft'), clientId: 'client-1' });
        mockPrisma.clientOrder.update.mockResolvedValue({ id: 'order-uuid-upd', locationId: null });

        await service.update('order-uuid-upd', { locationId: null } as unknown as UpdateOrderDto);

        expect(mockPrisma.clientLocation.findUnique).not.toHaveBeenCalled();
        expect(mockPrisma.clientOrder.update).toHaveBeenCalledWith({
          where: { id: 'order-uuid-upd' },
          data: { locationId: null },
        });
      });

      it('rejects a location that does not belong to the order\'s client', async () => {
        mockPrisma.clientOrder.findUnique.mockResolvedValue({ ...orderWith('draft'), clientId: 'client-1' });
        mockPrisma.clientLocation.findUnique.mockResolvedValue({ id: 'loc-x', clientId: 'other-client', name: 'Foreign Branch', isActive: true });

        await expect(
          service.update('order-uuid-upd', { locationId: 'loc-x' } as UpdateOrderDto),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(mockPrisma.clientOrder.update).not.toHaveBeenCalled();
      });

      it('rejects a DEACTIVATED location', async () => {
        mockPrisma.clientOrder.findUnique.mockResolvedValue({ ...orderWith('draft'), clientId: 'client-1' });
        mockPrisma.clientLocation.findUnique.mockResolvedValue({ id: 'loc-a', clientId: 'client-1', name: 'Hamra Branch', isActive: false });

        await expect(
          service.update('order-uuid-upd', { locationId: 'loc-a' } as UpdateOrderDto),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(mockPrisma.clientOrder.update).not.toHaveBeenCalled();
      });

      it('historical order (locationId: null) + client now multi-location → an UNRELATED update (notes) succeeds without any location', async () => {
        mockPrisma.clientOrder.findUnique.mockResolvedValue({
          ...orderWith('delivered'), clientId: 'client-1', locationId: null,
          client: { id: 'client-1', multiLocationEnabled: true },
        });
        mockPrisma.clientOrder.update.mockResolvedValue({ id: 'order-uuid-upd', notes: 'urgent' });

        await service.update('order-uuid-upd', { notes: 'urgent' } as UpdateOrderDto);

        expect(mockPrisma.clientLocation.findUnique).not.toHaveBeenCalled();
        expect(mockPrisma.clientOrder.update).toHaveBeenCalledWith({
          where: { id: 'order-uuid-upd' },
          data: { notes: 'urgent' },
        });
      });

      it('historical order (locationId: null) + client now multi-location → stays null when the DTO never mentions locationId (no fabrication)', async () => {
        mockPrisma.clientOrder.findUnique.mockResolvedValue({
          ...orderWith('confirmed'), clientId: 'client-1', locationId: null,
          client: { id: 'client-1', multiLocationEnabled: true },
        });
        mockPrisma.clientOrder.update.mockResolvedValue({ id: 'order-uuid-upd', driverId: 'driver-9' });

        await service.update('order-uuid-upd', { driverId: 'driver-9' } as UpdateOrderDto);

        const writtenData = mockPrisma.clientOrder.update.mock.calls[0][0].data;
        expect(writtenData).not.toHaveProperty('locationId');
      });

      it('order already has a location + an UNRELATED update (notes) succeeds and leaves the location untouched', async () => {
        mockPrisma.clientOrder.findUnique.mockResolvedValue({
          ...orderWith('delivered'), clientId: 'client-1', locationId: 'loc-a',
          client: { id: 'client-1', multiLocationEnabled: true },
        });
        mockPrisma.clientOrder.update.mockResolvedValue({ id: 'order-uuid-upd', notes: 'urgent' });

        await service.update('order-uuid-upd', { notes: 'urgent' } as UpdateOrderDto);

        const writtenData = mockPrisma.clientOrder.update.mock.calls[0][0].data;
        expect(writtenData).not.toHaveProperty('locationId');
      });

      it('order already has a location + client is multi-location + explicit clear to null → REJECTED', async () => {
        mockPrisma.clientOrder.findUnique.mockResolvedValue({
          ...orderWith('draft'), clientId: 'client-1', locationId: 'loc-a',
          client: { id: 'client-1', multiLocationEnabled: true },
        });

        await expect(
          service.update('order-uuid-upd', { locationId: null } as unknown as UpdateOrderDto),
        ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'CONSTRAINT_VIOLATION' }) });
        expect(mockPrisma.clientOrder.update).not.toHaveBeenCalled();
      });

      it('order already has a location + client is NOT (or no longer) multi-location + explicit clear to null → ALLOWED', async () => {
        mockPrisma.clientOrder.findUnique.mockResolvedValue({
          ...orderWith('draft'), clientId: 'client-1', locationId: 'loc-a',
          client: { id: 'client-1', multiLocationEnabled: false },
        });
        mockPrisma.clientOrder.update.mockResolvedValue({ id: 'order-uuid-upd', locationId: null });

        await service.update('order-uuid-upd', { locationId: null } as unknown as UpdateOrderDto);

        expect(mockPrisma.clientOrder.update).toHaveBeenCalledWith({
          where: { id: 'order-uuid-upd' },
          data: { locationId: null },
        });
      });

      it('order already has a location + change to a DIFFERENT valid active location belonging to the same client → ALLOWED', async () => {
        mockPrisma.clientOrder.findUnique.mockResolvedValue({
          ...orderWith('draft'), clientId: 'client-1', locationId: 'loc-a',
          client: { id: 'client-1', multiLocationEnabled: true },
        });
        mockPrisma.clientLocation.findUnique.mockResolvedValue({ id: 'loc-b', clientId: 'client-1', name: 'Jounieh Branch', isActive: true });
        mockPrisma.clientOrder.update.mockResolvedValue({ id: 'order-uuid-upd', locationId: 'loc-b' });

        await service.update('order-uuid-upd', { locationId: 'loc-b' } as UpdateOrderDto);

        expect(mockPrisma.clientOrder.update).toHaveBeenCalledWith({
          where: { id: 'order-uuid-upd' },
          data: { locationId: 'loc-b' },
        });
      });
    });
  });

  // =========================================================================
  // remove() — existing suite
  // =========================================================================

  describe('remove()', () => {

  // Test 1: order has shipments → throws ConflictException with code 'CONFLICT'
  // Note: OrdersService.remove checks status first, then shipments.

  it('throws ConflictException with code CONFLICT when order has linked shipments (draft status)', async () => {
    const orderId = 'order-uuid-has-shipments';

    // Order is draft but HAS shipments
    mockPrisma.clientOrder.findUnique.mockResolvedValue({
      id: orderId,
      status: 'draft',
      shipments: [{ id: 'shipment-uuid-1' }],
      client: {},
      orderBagLines: [],
    });

    await expect(service.remove(orderId)).rejects.toThrow(ConflictException);

    await expect(service.remove(orderId)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CONFLICT' }),
    });

    // delete must NOT be called
    expect(mockPrisma.clientOrder.delete).not.toHaveBeenCalled();
  });

  // =========================================================================
  // Test 2: order status is NOT 'draft' → throws ConflictException
  // =========================================================================

  it('throws ConflictException with code CONFLICT when order status is not draft', async () => {
    const orderId = 'order-uuid-not-draft';

    mockPrisma.clientOrder.findUnique.mockResolvedValue({
      id: orderId,
      status: 'confirmed',
      shipments: [],
      client: {},
      orderBagLines: [],
    });

    await expect(service.remove(orderId)).rejects.toThrow(ConflictException);

    await expect(service.remove(orderId)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CONFLICT' }),
    });

    expect(mockPrisma.clientOrder.delete).not.toHaveBeenCalled();
  });

  it('throws ConflictException for partially_delivered order status', async () => {
    const orderId = 'order-uuid-partial';

    mockPrisma.clientOrder.findUnique.mockResolvedValue({
      id: orderId,
      status: 'partially_delivered',
      shipments: [],
      client: {},
      orderBagLines: [],
    });

    await expect(service.remove(orderId)).rejects.toThrow(ConflictException);
  });

  it('throws ConflictException for delivered order status', async () => {
    const orderId = 'order-uuid-delivered';

    mockPrisma.clientOrder.findUnique.mockResolvedValue({
      id: orderId,
      status: 'delivered',
      shipments: [],
      client: {},
      orderBagLines: [],
    });

    await expect(service.remove(orderId)).rejects.toThrow(ConflictException);
  });

  // =========================================================================
  // Test 3: draft order with no shipments → calls clientOrder.delete
  // =========================================================================

  it('calls clientOrder.delete when order is draft with no shipments', async () => {
    const orderId = 'order-uuid-draft-clean';

    mockPrisma.clientOrder.findUnique.mockResolvedValue({
      id: orderId,
      status: 'draft',
      shipments: [],
      client: {},
      orderBagLines: [],
    });

    mockPrisma.clientOrder.delete.mockResolvedValue({ id: orderId });

    await service.remove(orderId);

    expect(mockPrisma.clientOrder.delete).toHaveBeenCalledTimes(1);
    expect(mockPrisma.clientOrder.delete).toHaveBeenCalledWith({
      where: { id: orderId },
    });
  });

  // =========================================================================
  // Finding #3 remediation: a raw P2003 from delete() itself — e.g. a
  // shipment/stock-exit/invoice created in the narrow window between the
  // status/shipments checks above and the delete call — is now translated
  // into the same clean 409 instead of leaking as an unhandled 500.
  // =========================================================================

  it('defense in depth: converts a raw P2003 from delete() into a 409, not an unhandled error', async () => {
    const orderId = 'order-uuid-race';

    // Checks pass: draft status, no shipments known at check time...
    mockPrisma.clientOrder.findUnique.mockResolvedValue({
      id: orderId,
      status: 'draft',
      shipments: [],
      client: {},
      orderBagLines: [],
    });
    // ...but the delete itself still hits a foreign-key constraint, e.g. a
    // shipment/stock-exit/invoice created for this order after the checks ran.
    mockPrisma.clientOrder.delete.mockRejectedValue(foreignKeyError());

    await expect(service.remove(orderId)).rejects.toThrow(ConflictException);
    await expect(service.remove(orderId)).rejects.toMatchObject({
      response: { error: 'Order has linked shipments and cannot be deleted', code: 'CONFLICT' },
    });
  });

  it('re-throws a non-P2003 error from delete() unchanged (not swallowed as a 409)', async () => {
    const orderId = 'order-uuid-db-error';

    mockPrisma.clientOrder.findUnique.mockResolvedValue({
      id: orderId,
      status: 'draft',
      shipments: [],
      client: {},
      orderBagLines: [],
    });
    const otherError = new Error('connection lost');
    mockPrisma.clientOrder.delete.mockRejectedValue(otherError);

    await expect(service.remove(orderId)).rejects.toBe(otherError);
  });

  }); // end describe('remove()')

  describe('changeDate()', () => {
    function makeTx(status: string | null, issuedAt: Date | null = new Date('2026-11-29T15:18:08.329Z')) {
      const tx: any = {
        $queryRaw: fn().mockResolvedValue([]),
        clientOrder: {
          findUnique: fn().mockResolvedValue(status && {
            id: 'o1', displayId: 'SO-1', clientId: 'c1', status,
            createdAt: new Date('2026-11-29T15:18:06.088Z'), invoices: [{ id: 'i1', issuedAt }],
          }),
          update: fn().mockImplementation(async (a: any) => ({ id: 'o1', ...a.data })),
          aggregate: fn().mockResolvedValue({ _max: { createdAt: new Date('2026-11-28T10:00:00Z') } }),
        },
        stockExit: { updateMany: fn().mockResolvedValue({ count: 1 }) },
        invoice: { update: fn().mockResolvedValue({}) },
        client: { update: fn().mockResolvedValue({}) },
      };
      mockPrisma.$transaction.mockImplementation((cb: any) => cb(tx));
      return tx;
    }
    beforeEach(() => { jest.useFakeTimers().setSystemTime(new Date('2026-11-30T12:00:00Z')); });
    afterEach(() => { jest.useRealTimers(); });

    it('moves order, invoice and stock exits to the day, keeping the time, and touches nothing else', async () => {
      const tx = makeTx('delivered');
      await service.changeDate('o1', '2026-11-26', 'u');
      expect(tx.clientOrder.update.mock.calls[0][0].data).toEqual({ createdAt: new Date('2026-11-26T15:18:06.088Z') });
      expect(tx.invoice.update.mock.calls[0][0].data).toEqual({ issuedAt: new Date('2026-11-26T15:18:08.329Z') });
      expect(tx.stockExit.updateMany).toHaveBeenCalledWith({
        where: { orderId: 'o1', exitType: 'order' }, data: { date: new Date('2026-11-26T00:00:00Z') },
      });
      expect(mockWeekly.refreshClientWeeks).toHaveBeenCalledWith(tx, 'c1', '2026-11-29', '2026-11-26');
      expect(tx.client.update.mock.calls[0][0].data).toEqual({ lastOrderDate: new Date('2026-11-28T10:00:00Z') });
    });

    it('keeps the Beirut wall-clock time across a DST change', async () => {
      const tx = makeTx('delivered', new Date('2026-11-29T15:00:00Z')); // 17:00 winter (+2)
      await service.changeDate('o1', '2026-10-01', 'u'); // summer (+3)
      expect(tx.invoice.update.mock.calls[0][0].data).toEqual({ issuedAt: new Date('2026-10-01T14:00:00Z') });
    });

    it('never produces a time in the future', async () => {
      const tx = makeTx('delivered');
      await service.changeDate('o1', '2026-11-30', 'u');
      expect(tx.invoice.update.mock.calls[0][0].data.issuedAt).toEqual(new Date('2026-11-30T12:00:00Z'));
    });

    it('leaves a draft invoice undated', async () => {
      const tx = makeTx('delivered', null);
      await service.changeDate('o1', '2026-11-26', 'u');
      expect(tx.invoice.update).not.toHaveBeenCalled();
      expect(mockWeekly.refreshClientWeeks).not.toHaveBeenCalled();
    });

    it.each(['draft', 'confirmed', 'partially_delivered'])('also changes the date of a %s order', async (status) => {
      const tx = makeTx(status);
      await service.changeDate('o1', '2026-11-26', 'u');
      expect(tx.clientOrder.update.mock.calls[0][0].data).toEqual({ createdAt: new Date('2026-11-26T15:18:06.088Z') });
    });

    it('rejects an unknown order', async () => {
      makeTx(null);
      await expect(service.changeDate('o1', '2026-11-26', 'u')).rejects.toThrow(NotFoundException);
    });

    it.each(['2026-12-01', '2026-02-31', '2006-11-26', ''])('rejects date "%s"', async (date) => {
      makeTx('delivered');
      await expect(service.changeDate('o1', date, 'u')).rejects.toThrow(BadRequestException);
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });
  });
}); // end describe('OrdersService')
