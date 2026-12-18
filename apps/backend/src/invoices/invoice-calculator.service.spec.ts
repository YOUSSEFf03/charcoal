import { InvoiceCalculatorService, unitPriceString } from './invoice-calculator.service';

describe('InvoiceCalculatorService unit prices', () => {
  const calc = new InvoiceCalculatorService({} as never);

  it('keeps at least 2 and at most 6 decimals', () => {
    expect(['2.5', '0.134', '225000', '0.13400335'].map((p) => unitPriceString(p))).toEqual(['2.50', '0.134', '225000.00', '0.134003']);
  });

  it('stores the price it multiplied by; totals stay in cents', () => {
    const { lines, subtotal } = calc.computeLines([
      { saleUnit: 'KG', kgQuantity: '50', description: 'Waste', pricePerKg: '0.134' },
      { saleUnit: 'BAG', bagTypeId: 'b', bagTypeName: '5kg', qty: 3, pricePerBag: '1.10' },
    ] as never);
    expect(lines).toMatchObject([{ pricePerKg: '0.134', lineTotal: '6.70' }, { pricePerBag: '1.10', lineTotal: '3.30' }]);
    expect(subtotal).toBe('10.00');
  });
});
