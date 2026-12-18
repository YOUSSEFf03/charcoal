import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { StockLotsService } from './stock-lots.service';
import { PrismaService } from '../prisma/prisma.service';

// ---------------------------------------------------------------------------
// Shared mock factory helpers
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function fn(): any {
  return jest.fn();
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe('StockLotsService', () => {
  let service: StockLotsService;

  const mockPrisma = {
    stockLot: { findUnique: fn(), findMany: fn(), create: fn(), count: fn(), update: fn() },
    user: { findUnique: fn() },
    supplier: { findUnique: fn() },
    $transaction: fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        StockLotsService,
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    service = module.get<StockLotsService>(StockLotsService);
  });

  // =========================================================================
  // Test 10: CONSTRAINT 12 — sales_rep response has no costPerKg
  // =========================================================================

  describe('findOne()', () => {
    const lotWithCost = {
      id: 'lot-uuid-1',
      charcoalType: 'BBQ',
      grade: 'A',
      kgReceived: '8400.000',
      kgRemaining: '8400.000',
      costPerKg: { toString: () => '0.8100' },
      source: 'container',
      supplier: { id: 'supplier-1', name: 'Test Supplier' },
    };

    it('Test 10: sales_rep response does NOT include costPerKg', async () => {
      mockPrisma.stockLot.findUnique.mockResolvedValue(lotWithCost);

      const result = await service.findOne('lot-uuid-1', 'sales_rep');

      expect(result).not.toHaveProperty('costPerKg');
    });

    // =========================================================================
    // Test 11: CONSTRAINT 12 — worker response has no costPerKg
    // =========================================================================

    it('Test 11: worker response does NOT include costPerKg', async () => {
      mockPrisma.stockLot.findUnique.mockResolvedValue(lotWithCost);

      const result = await service.findOne('lot-uuid-1', 'worker');

      expect(result).not.toHaveProperty('costPerKg');
    });

    // =========================================================================
    // Test 12: owner/accountant response DOES include costPerKg
    // =========================================================================

    it('Test 12: owner response DOES include costPerKg', async () => {
      mockPrisma.stockLot.findUnique.mockResolvedValue(lotWithCost);

      const result = await service.findOne('lot-uuid-1', 'owner');

      expect(result).toHaveProperty('costPerKg');
    });

    it('Test 12b: accountant response DOES include costPerKg', async () => {
      mockPrisma.stockLot.findUnique.mockResolvedValue(lotWithCost);

      const result = await service.findOne('lot-uuid-1', 'accountant');

      expect(result).toHaveProperty('costPerKg');
    });

    it('Test 12c: no role specified — costPerKg is preserved (not stripped)', async () => {
      mockPrisma.stockLot.findUnique.mockResolvedValue(lotWithCost);

      const result = await service.findOne('lot-uuid-1');

      expect(result).toHaveProperty('costPerKg');
    });

    it('throws NotFoundException when lot does not exist', async () => {
      mockPrisma.stockLot.findUnique.mockResolvedValue(null);

      await expect(service.findOne('nonexistent-id', 'owner')).rejects.toThrow(NotFoundException);
    });

    it('stripping does not mutate the original DB object', async () => {
      const original = { ...lotWithCost };
      mockPrisma.stockLot.findUnique.mockResolvedValue(original);

      await service.findOne('lot-uuid-1', 'sales_rep');

      // Original DB record should not have been mutated
      expect(original).toHaveProperty('costPerKg');
    });

    // =========================================================================
    // Real leak found during the Warehouse forensic audit: the nested
    // `supplier` relation was `include: { supplier: true }` — the FULL
    // Supplier record (bankDetails/contactPersons/paymentTerms included) was
    // returned to every role that can reach GET /stock-lots, including
    // sales_rep/worker (GET /suppliers itself is owner/accountant-only —
    // this bypassed that boundary entirely). Only id/name are ever needed
    // (StockLot.supplier's own declared type, and the only fields Warehouse.tsx
    // reads) — the query is now scoped at the Prisma level, for every role.
    // =========================================================================

    it('the supplier relation is queried with a scoped select — only id/name — never the full record', async () => {
      mockPrisma.stockLot.findUnique.mockResolvedValue(lotWithCost);
      await service.findOne('lot-uuid-1', 'owner');
      const args = mockPrisma.stockLot.findUnique.mock.calls[0][0];
      expect(args.include).toEqual({ supplier: { select: { id: true, name: true } } });
    });
  });

  // =========================================================================
  // findAll() — CONSTRAINT 12 applied to list results
  // =========================================================================

  describe('findAll()', () => {
    it('strips costPerKg from all lots for sales_rep', async () => {
      const lots = [
        { id: 'lot-1', costPerKg: { toString: () => '0.8100' }, supplier: null },
        { id: 'lot-2', costPerKg: { toString: () => '0.9100' }, supplier: null },
      ];
      mockPrisma.$transaction.mockResolvedValue([lots, 2]);

      const result = await service.findAll(1, 20, undefined, undefined, undefined, undefined, undefined, 'sales_rep');

      for (const lot of result.data) {
        expect(lot).not.toHaveProperty('costPerKg');
      }
    });

    it('includes costPerKg in all lots for owner', async () => {
      const lots = [
        { id: 'lot-1', costPerKg: { toString: () => '0.8100' }, supplier: null },
        { id: 'lot-2', costPerKg: { toString: () => '0.9100' }, supplier: null },
      ];
      mockPrisma.$transaction.mockResolvedValue([lots, 2]);

      const result = await service.findAll(1, 20, undefined, undefined, undefined, undefined, undefined, 'owner');

      for (const lot of result.data) {
        expect(lot).toHaveProperty('costPerKg');
      }
    });

    it('the supplier relation is queried with a scoped select — only id/name — regardless of role (real leak found live: worker/sales_rep received the supplier\'s bank IBAN/SWIFT/account number verbatim)', async () => {
      mockPrisma.$transaction.mockResolvedValue([[], 0]);
      await service.findAll(1, 20, undefined, undefined, undefined, undefined, undefined, 'worker');
      const findManyArgs = mockPrisma.stockLot.findMany.mock.calls[0][0];
      expect(findManyArgs.include).toEqual({ supplier: { select: { id: true, name: true } } });
    });
  });

  // =========================================================================
  // findAvailable() — unbounded list of lots with kgRemaining > 0, for the
  // warehouse-sale KG lot selector (WarehouseSales.tsx). Replaces relying on
  // findAll()'s paginated limit:100 fetch, which could hide an older lot
  // with real stock beyond the 100 most-recently-received.
  //
  // NOTE on test scope: unlike the packed-stock FIFO draw fix
  // (PackedStockService.getFifoDraw()), tracing the KG-sale flow confirmed
  // there is no automatic multi-lot consumption/FIFO-split here — a KG sale
  // always draws from exactly ONE StockLot, manually chosen by the user, and
  // StockLot has no reservedQuantity column. So "FIFO ordering" here means
  // preserving the existing createdAt-desc list order (same as findAll()),
  // "reserved/zero-available" means a kgRemaining=0 lot is correctly
  // excluded, and "no duplicate consumption" means no lot appears twice in
  // the result — this is a read-only listing endpoint, it does not decrement
  // or reserve anything.
  // =========================================================================

  describe('findAvailable()', () => {
    function makeLots(count: number, kgRemainingEach = 100) {
      return Array.from({ length: count }, (_, i) => ({
        id: `lot-${i + 1}`,
        charcoalType: 'BBQ',
        grade: 'A',
        kgRemaining: { toString: () => kgRemainingEach.toString() },
        costPerKg: { toString: () => '0.8100' },
        supplier: null,
      }));
    }

    it('scalability: a lot beyond record #100 is still returned — not capped at any page size', async () => {
      mockPrisma.stockLot.findMany.mockResolvedValue(makeLots(150));
      const result = await service.findAvailable('owner');
      expect(result).toHaveLength(150);
      expect(result.find((l: any) => l.id === 'lot-150')).toBeDefined();
      expect(result.find((l: any) => l.id === 'lot-101')).toBeDefined();
    });

    it('the query itself is unbounded — no take/skip passed to findMany', async () => {
      mockPrisma.stockLot.findMany.mockResolvedValue([]);
      await service.findAvailable('owner');
      const args = mockPrisma.stockLot.findMany.mock.calls[0][0];
      expect(args.take).toBeUndefined();
      expect(args.skip).toBeUndefined();
    });

    it('existing order preserved: createdAt descending, same as findAll()', async () => {
      mockPrisma.stockLot.findMany.mockResolvedValue([]);
      await service.findAvailable('owner');
      const args = mockPrisma.stockLot.findMany.mock.calls[0][0];
      expect(args.orderBy).toEqual({ createdAt: 'desc' });
    });

    it('scoped to kgRemaining > 0 — a zero-remaining lot is excluded via the where clause (the "reserved/zero-available" case for StockLot)', async () => {
      mockPrisma.stockLot.findMany.mockResolvedValue([]);
      await service.findAvailable('owner');
      const args = mockPrisma.stockLot.findMany.mock.calls[0][0];
      expect(args.where).toEqual({ kgRemaining: { gt: 0 } });
    });

    it('multiple lots: all are returned, each exactly once — no duplicate rows', async () => {
      mockPrisma.stockLot.findMany.mockResolvedValue(makeLots(5));
      const result = await service.findAvailable('owner');
      const ids = result.map((l: any) => l.id);
      expect(ids).toEqual(['lot-1', 'lot-2', 'lot-3', 'lot-4', 'lot-5']);
      expect(new Set(ids).size).toBe(5);
    });

    it('small (≤100-lot) case still resolves identically to before — existing behavior unchanged', async () => {
      mockPrisma.stockLot.findMany.mockResolvedValue(makeLots(3, 250));
      const result = await service.findAvailable('owner');
      expect(result).toHaveLength(3);
      expect(result.every((l: any) => l.kgRemaining.toString() === '250')).toBe(true);
    });

    it('CONSTRAINT 12: strips costPerKg for sales_rep, same as findAll()', async () => {
      mockPrisma.stockLot.findMany.mockResolvedValue(makeLots(2));
      const result = await service.findAvailable('sales_rep');
      for (const lot of result) {
        expect(lot).not.toHaveProperty('costPerKg');
      }
    });

    it('CONSTRAINT 12: strips costPerKg for worker, same as findAll()', async () => {
      mockPrisma.stockLot.findMany.mockResolvedValue(makeLots(2));
      const result = await service.findAvailable('worker');
      for (const lot of result) {
        expect(lot).not.toHaveProperty('costPerKg');
      }
    });

    it('includes costPerKg for owner, same as findAll()', async () => {
      mockPrisma.stockLot.findMany.mockResolvedValue(makeLots(2));
      const result = await service.findAvailable('owner');
      for (const lot of result) {
        expect(lot).toHaveProperty('costPerKg');
      }
    });

    it('zero lots with stock returns an empty array without throwing', async () => {
      mockPrisma.stockLot.findMany.mockResolvedValue([]);
      const result = await service.findAvailable('owner');
      expect(result).toEqual([]);
    });

    it('the supplier relation is queried with a scoped select — only id/name — same fix as findAll()/findOne()', async () => {
      mockPrisma.stockLot.findMany.mockResolvedValue([]);
      await service.findAvailable('worker');
      const args = mockPrisma.stockLot.findMany.mock.calls[0][0];
      expect(args.include).toEqual({ supplier: { select: { id: true, name: true } } });
    });
  });

  // =========================================================================
  // create() — direct (local) purchase, no container
  // =========================================================================
  describe('create()', () => {
    const dto = {
      supplierId: 'sup-1', charcoalType: 'BBQ Hardwood', grade: 'A',
      kgRemaining: '500', costPerKg: '0.8', dateReceived: '2026-11-05', notes: 'Local purchase',
    };

    beforeEach(() => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1' });
      mockPrisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      mockPrisma.stockLot.create.mockImplementation(async (args: any) => ({ id: 'lot-1', ...args.data }));
    });

    it('creates a direct lot with no container, kgReceived = kgRemaining', async () => {
      await service.create(dto, 'clerk-1');
      const data = mockPrisma.stockLot.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        source: 'direct', containerId: null, supplierId: 'sup-1',
        kgReceived: '500', kgRemaining: '500', costPerKg: '0.8', notes: 'Local purchase',
      });
      expect(data.dateReceived).toEqual(new Date('2026-11-05'));
    });

    it('allows a zero cost (free goods)', async () => {
      await expect(service.create({ ...dto, costPerKg: '0' }, 'clerk-1')).resolves.toBeDefined();
    });

    it.each(['0', '-5'])('rejects kg = %s without writing', async (kg) => {
      await expect(service.create({ ...dto, kgRemaining: kg }, 'clerk-1')).rejects.toBeInstanceOf(BadRequestException);
      expect(mockPrisma.stockLot.create).not.toHaveBeenCalled();
    });

    it('rejects a negative cost per kg without writing', async () => {
      await expect(service.create({ ...dto, costPerKg: '-0.1' }, 'clerk-1')).rejects.toBeInstanceOf(BadRequestException);
      expect(mockPrisma.stockLot.create).not.toHaveBeenCalled();
    });

    it('throws NotFound for an unknown supplier', async () => {
      mockPrisma.supplier.findUnique.mockResolvedValue(null);
      await expect(service.create(dto, 'clerk-1')).rejects.toBeInstanceOf(NotFoundException);
      expect(mockPrisma.stockLot.create).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // update() / remove() — correcting a local purchase
  // =========================================================================
  describe('update() and remove() — local purchase corrections', () => {
    const noUse = { sessionLots: 0, fillJobLots: 0, packedStocks: 0, rawExits: 0, stockAdjustments: 0 };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    function lot(overrides: Record<string, any> = {}) {
      return {
        id: 'lot-1', source: 'direct', charcoalType: 'Oak', grade: 'A', supplierId: 'sup-1',
        kgReceived: '500.000', kgRemaining: '500.000', costPerKg: '0.8000', _count: { ...noUse },
        ...overrides,
      };
    }
    const tx = {
      $queryRaw: fn(),
      stockLot: { findUnique: fn(), update: fn(), delete: fn(), count: fn() },
      stockExit: { findMany: fn() },
      invoice: { findUniqueOrThrow: fn(), update: fn() },
      clientOrder: { updateMany: fn() },
    };

    beforeEach(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      mockPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
      tx.$queryRaw.mockResolvedValue([]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      tx.stockLot.update.mockImplementation(async (args: any) => ({ id: 'lot-1', costPerKg: '0.9', ...args.data }));
      tx.stockLot.delete.mockResolvedValue({ id: 'lot-1' });
      tx.stockLot.count.mockResolvedValue(0);
      tx.stockExit.findMany.mockResolvedValue([]);
      mockPrisma.supplier.findUnique.mockResolvedValue({ id: 'sup-2' });
    });

    it('locks the row FOR UPDATE before reading it', async () => {
      tx.stockLot.findUnique.mockResolvedValue(lot());
      await service.update('lot-1', { notes: 'x' });
      const sql = tx.$queryRaw.mock.calls[0][0] as { strings: string[] };
      expect(sql.strings.join('?')).toContain('FOR UPDATE');
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.stockLot.findUnique.mock.invocationCallOrder[0]);
    });

    it('raising kg on a partly used lot moves remaining by the same difference', async () => {
      tx.stockLot.findUnique.mockResolvedValue(lot({ kgRemaining: '200.000', _count: { ...noUse, sessionLots: 1 } }));
      await service.update('lot-1', { kgReceived: '550' });
      expect(tx.stockLot.update.mock.calls[0][0].data).toMatchObject({ kgReceived: '550.000', kgRemaining: '250.000' });
    });

    it('rejects lowering kg below what is already used', async () => {
      tx.stockLot.findUnique.mockResolvedValue(lot({ kgRemaining: '200.000' })); // 300 used
      await expect(service.update('lot-1', { kgReceived: '299' })).rejects.toMatchObject({
        response: { error: expect.stringMatching(/^300 kg of this lot is already used/) },
      });
      expect(tx.stockLot.update).not.toHaveBeenCalled();
    });

    it('allows lowering kg to exactly what is used (remaining becomes 0)', async () => {
      tx.stockLot.findUnique.mockResolvedValue(lot({ kgRemaining: '200.000' }));
      await service.update('lot-1', { kgReceived: '300' });
      expect(tx.stockLot.update.mock.calls[0][0].data).toMatchObject({ kgReceived: '300.000', kgRemaining: '0.000' });
    });

    it('changes type/grade, supplier, cost, date and notes on an unused lot', async () => {
      tx.stockLot.findUnique.mockResolvedValue(lot());
      await service.update('lot-1', {
        charcoalType: ' Lemon wood ', grade: 'B', supplierId: 'sup-2', costPerKg: '0.9', dateReceived: '2026-11-01', notes: '  ',
      });
      const data = tx.stockLot.update.mock.calls[0][0].data;
      expect(data).toMatchObject({ charcoalType: 'Lemon wood', grade: 'B', supplier: { connect: { id: 'sup-2' } }, costPerKg: '0.9', notes: null });
      expect(data.dateReceived).toEqual(new Date('2026-11-01'));
    });

    it('renames a used lot, and undelivered kg orders follow when no other stock has the old name', async () => {
      tx.stockLot.findUnique.mockResolvedValue(lot({ kgRemaining: '200.000', _count: { ...noUse, rawExits: 1 } }));
      await service.update('lot-1', { charcoalType: ' Lemon ' });
      expect(tx.stockLot.update.mock.calls[0][0].data).toEqual({ charcoalType: 'Lemon' });
      expect(tx.clientOrder.updateMany).toHaveBeenCalledTimes(1);
      const call = tx.clientOrder.updateMany.mock.calls[0][0];
      expect(call.where).toMatchObject({ status: { in: ['draft', 'confirmed'] }, charcoalType: { equals: 'Oak' }, grade: { equals: 'A' } });
      expect(call.data).toEqual({ charcoalType: 'Lemon', grade: 'A' });
    });

    it('leaves undelivered orders alone while another lot still has the old name', async () => {
      tx.stockLot.findUnique.mockResolvedValue(lot());
      tx.stockLot.count.mockResolvedValue(1);
      await service.update('lot-1', { charcoalType: 'Lemon' });
      expect(tx.clientOrder.updateMany).not.toHaveBeenCalled();
    });

    it('moves the report tag of this lot\'s warehouse-sale lines only, keeping the printed text and price', async () => {
      tx.stockLot.findUnique.mockResolvedValue(lot({ _count: { ...noUse, rawExits: 1 } }));
      tx.stockExit.findMany.mockResolvedValue([{ invoiceId: 'inv-1', lotId: 'lot-1', bagTypeId: null }]);
      const mine = { saleUnit: 'KG', charcoalType: 'Oak', grade: 'A', description: 'Oak Grade A', lineTotal: '10.00' };
      const other = { saleUnit: 'KG', charcoalType: 'Waste', grade: 'Mixed', description: 'Waste charcoal', lineTotal: '5.00' };
      const bag = { saleUnit: 'BAG', bagTypeId: 'bag-1', charcoalType: 'Oak', grade: 'A', lineTotal: '7.00' };
      tx.invoice.findUniqueOrThrow.mockResolvedValue({ lines: [mine, other, bag] });
      await service.update('lot-1', { charcoalType: 'Lemon' });
      expect(tx.invoice.update).toHaveBeenCalledTimes(1);
      expect(tx.invoice.update.mock.calls[0][0]).toEqual({
        where: { id: 'inv-1' },
        data: { lines: [{ ...mine, charcoalType: 'Lemon' }, other, bag] },
      });
    });

    it('rejects a blank name', async () => {
      tx.stockLot.findUnique.mockResolvedValue(lot());
      await expect(service.update('lot-1', { charcoalType: '   ' })).rejects.toBeInstanceOf(BadRequestException);
      expect(tx.stockLot.update).not.toHaveBeenCalled();
    });

    it('rejects a grade change once the lot has been used, but still allows a cost fix', async () => {
      tx.stockLot.findUnique.mockResolvedValue(lot({ _count: { ...noUse, rawExits: 1 } }));
      await expect(service.update('lot-1', { grade: 'B' })).rejects.toBeInstanceOf(ConflictException);
      expect(tx.stockLot.update).not.toHaveBeenCalled();
      await service.update('lot-1', { costPerKg: '0.9', grade: 'A', charcoalType: 'Oak' }); // unchanged type/grade is fine
      expect(tx.stockLot.update).toHaveBeenCalledTimes(1);
    });

    it('refuses container lots', async () => {
      tx.stockLot.findUnique.mockResolvedValue(lot({ source: 'container' }));
      await expect(service.update('lot-1', { notes: 'x' })).rejects.toMatchObject({ response: { code: 'NOT_DIRECT_LOT' } });
      await expect(service.remove('lot-1')).rejects.toMatchObject({ response: { code: 'NOT_DIRECT_LOT' } });
      expect(tx.stockLot.update).not.toHaveBeenCalled();
      expect(tx.stockLot.delete).not.toHaveBeenCalled();
    });

    it('rejects 0 kg and negative cost before opening a transaction', async () => {
      await expect(service.update('lot-1', { kgReceived: '0' })).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.update('lot-1', { costPerKg: '-1' })).rejects.toBeInstanceOf(BadRequestException);
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('deletes an unused local purchase', async () => {
      tx.stockLot.findUnique.mockResolvedValue(lot());
      await expect(service.remove('lot-1')).resolves.toEqual({ id: 'lot-1', deleted: true });
      expect(tx.stockLot.delete).toHaveBeenCalledWith({ where: { id: 'lot-1' } });
    });

    it.each([
      ['packed', { _count: { ...noUse, sessionLots: 1 } }],
      ['used in a fill job', { _count: { ...noUse, fillJobLots: 1 } }],
      ['sold raw', { _count: { ...noUse, rawExits: 1 } }],
      ['adjusted', { _count: { ...noUse, stockAdjustments: 1 } }],
      ['partly consumed', { kgRemaining: '499.000' }],
    ])('refuses to delete a lot that was %s', async (_label, overrides) => {
      tx.stockLot.findUnique.mockResolvedValue(lot(overrides));
      await expect(service.remove('lot-1')).rejects.toMatchObject({ response: { code: 'LOT_IN_USE' } });
      expect(tx.stockLot.delete).not.toHaveBeenCalled();
    });

    it('404s for an unknown lot', async () => {
      tx.stockLot.findUnique.mockResolvedValue(null);
      await expect(service.remove('nope')).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
