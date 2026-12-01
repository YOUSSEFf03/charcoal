import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { SettingsService } from './settings.service';
import { PrismaService } from '../prisma/prisma.service';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function fn(): any {
  return jest.fn();
}

describe('SettingsService — product Arabic names', () => {
  let service: SettingsService;
  let prisma: any;

  beforeEach(() => {
    prisma = {
      setting: { findMany: fn(), upsert: fn(), deleteMany: fn() },
      stockLot: { findMany: fn() },
      clientOrder: { findMany: fn() },
      containerProductLine: { findMany: fn() },
      $transaction: fn(),
    };
    prisma.setting.findMany.mockResolvedValue([]);
    prisma.stockLot.findMany.mockResolvedValue([]);
    prisma.clientOrder.findMany.mockResolvedValue([]);
    prisma.containerProductLine.findMany.mockResolvedValue([]);
    prisma.$transaction.mockImplementation((ops: unknown[]) => Promise.all(ops as Promise<unknown>[]));
    service = new SettingsService(prisma as unknown as PrismaService);
  });

  it('lists every product once (stock, orders, containers), ignoring case and extra spaces, sorted', async () => {
    prisma.stockLot.findMany.mockResolvedValue([{ charcoalType: 'de2' }, { charcoalType: 'BBQ Hardwood' }]);
    prisma.clientOrder.findMany.mockResolvedValue([{ charcoalType: 'bbq  hardwood ' }, { charcoalType: 'ayin white bag' }]);
    prisma.containerProductLine.findMany.mockResolvedValue([{ charcoalType: 'Acacia' }, { charcoalType: '  ' }]);
    prisma.setting.findMany.mockResolvedValue([{ key: 'product_ar:bbq hardwood', value: 'فحم' }]);

    expect(await service.getProductNames()).toEqual([
      { name: 'Acacia', nameAr: '' },
      { name: 'ayin white bag', nameAr: '' },
      { name: 'BBQ Hardwood', nameAr: 'فحم' },
      { name: 'de2', nameAr: '' },
    ]);
  });

  it('saves under the normalized name and trims the Arabic', async () => {
    await service.setProductNames([{ name: ' Ayin  White Bag', nameAr: ' عين ' }]);
    expect(prisma.setting.upsert).toHaveBeenCalledWith({
      where: { key: 'product_ar:ayin white bag' },
      update: { value: 'عين' },
      create: { key: 'product_ar:ayin white bag', value: 'عين' },
    });
    expect(prisma.setting.deleteMany).not.toHaveBeenCalled();
  });

  it('a blank Arabic name removes the saved one', async () => {
    await service.setProductNames([{ name: 'de2', nameAr: '  ' }]);
    expect(prisma.setting.deleteMany).toHaveBeenCalledWith({ where: { key: 'product_ar:de2' } });
    expect(prisma.setting.upsert).not.toHaveBeenCalled();
  });
});
