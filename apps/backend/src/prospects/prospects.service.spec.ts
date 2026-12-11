import { nameKeys } from './prospects.service';

describe('nameKeys (spotting the same place twice)', () => {
  const same = (a: string, b: string) => nameKeys(a).some(k => nameKeys(b).includes(k));

  it('ignores case, punctuation and words like restaurant / al', () => {
    expect(same('Mashawi Al-Hara', 'mashawi al hara')).toBe(true);
    expect(same('Naher Rachiine Restaurant', 'NAHER RACHIINE')).toBe(true);
    expect(same('Al Salamanki', 'salamanki')).toBe(true);
  });

  it('matches on the Arabic name in brackets too', () => {
    expect(same('Khawaja Butcher (ملحمة الخواجة)', 'ملحمة الخواجة')).toBe(true);
  });

  it('keeps different places apart', () => {
    expect(same('Malak Al Tawouk', 'Zaghloul Restaurant')).toBe(false);
    expect(same('koura express', 'koura market')).toBe(false);
  });

  it('gives no key for a name made only of generic words', () => {
    expect(nameKeys('Restaurant')).toEqual([]);
  });
});
