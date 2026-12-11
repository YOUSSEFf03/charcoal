import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { businessToday } from '../clients/weekly-balances.service';
import {
  AddSuggestionsDto, CreateProspectDto, CreateVisitDto, ResearchConfigDto, UpdateProspectDto,
} from './dto/prospect.dto';

export const RESEARCH_KEY = 'prospects_research';

export interface ResearchConfig {
  areas: string[];
  kinds: string;
  perDay: number;
}

export const DEFAULT_RESEARCH: ResearchConfig = {
  areas: [
    'Zgharta', 'Ehden', 'Koura (Amioun, Kousba, Bechmezzine)', 'Tripoli', 'Mina (Tripoli)', 'Batroun',
    'Chekka & Anfeh', 'Jbeil (Byblos)', 'Bsharri & Hadchit', 'Dinniyeh (Sir)', 'Bcharre road / Kfarsghab', 'Akkar (Halba)',
  ],
  kinds: 'Restaurants that grill on charcoal (machawi, grills, shawarma/chicken grills, lebanese restaurants), shisha / argileh cafés, butchers with grill, and shops or supermarkets that could resell bagged charcoal.',
  perDay: 10,
};

/** Statuses after which a prospect needs no more visits. */
const FINAL = new Set(['not_interested', 'became_client']);

const STOP_WORDS = new Set([
  'restaurant', 'resto', 'restaurants', 'snack', 'cafe', 'café', 'the', 'al', 'el', 'and',
  'مطعم', 'مشاوي', 'ملحمة', 'سناك', 'مقهى', 'و',
]);

/**
 * Loose name keys used to spot the same place twice: lower case, no accents
 * or punctuation, without words like "restaurant" / "al". A name like
 * "Mashawi Al-Hara (مشاوي الحارة)" gives a key for each part.
 */
export function nameKeys(name: string): string[] {
  const parts = String(name ?? '').split(/[()[\]\/|]/).map(s => s.trim()).filter(Boolean);
  const keys = parts.map(p => p
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9؀-ۿ]+/g, ' ')
    .split(' ')
    .map(w => w.replace(/^(al|el|ال)(?=.{3,})/, ''))
    .filter(w => w && !STOP_WORDS.has(w))
    .join(''))
    .filter(k => k.length >= 3);
  return [...new Set(keys)];
}

function toDate(day?: string | null): Date | null {
  return day ? new Date(`${day}T00:00:00Z`) : null;
}

function clean(s?: string | null): string | null {
  const t = (s ?? '').trim();
  return t ? t : null;
}

@Injectable()
export class ProspectsService {
  private readonly logger = new Logger(ProspectsService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ---- prospects -------------------------------------------------------

  list() {
    return this.prisma.prospect.findMany({
      orderBy: { name: 'asc' },
      include: { visits: { orderBy: [{ date: 'desc' }, { createdAt: 'desc' }] } },
    });
  }

  private async get(id: string) {
    const p = await this.prisma.prospect.findUnique({
      where: { id },
      include: { visits: { orderBy: [{ date: 'desc' }, { createdAt: 'desc' }] } },
    });
    if (!p) throw new NotFoundException('Prospect not found');
    return p;
  }

  create(dto: CreateProspectDto) {
    return this.prisma.prospect.create({
      data: {
        name: dto.name.trim(),
        type: clean(dto.type), area: clean(dto.area), contact: clean(dto.contact), phone: clean(dto.phone),
        assignedTo: clean(dto.assignedTo), status: dto.status ?? 'to_visit',
        nextVisit: toDate(dto.nextVisit), notes: clean(dto.notes),
      },
      include: { visits: true },
    });
  }

  async update(id: string, dto: UpdateProspectDto) {
    await this.get(id);
    const data: Record<string, unknown> = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    for (const k of ['type', 'area', 'contact', 'phone', 'assignedTo', 'notes'] as const) {
      if (dto[k] !== undefined) data[k] = clean(dto[k]);
    }
    if (dto.status !== undefined) data.status = dto.status;
    if (dto.nextVisit !== undefined) data.nextVisit = toDate(dto.nextVisit);
    await this.prisma.prospect.update({ where: { id }, data });
    return this.get(id);
  }

  async remove(id: string) {
    const p = await this.get(id);
    await this.prisma.$transaction([
      this.prisma.prospect.delete({ where: { id } }),
      // Its suggestion goes back to "new" so it can be decided again.
      ...(p.suggestionId
        ? [this.prisma.prospectSuggestion.update({ where: { id: p.suggestionId }, data: { state: 'new', decidedAt: null } })]
        : []),
    ]);
    this.logger.log(`Prospect deleted: ${p.name} (${id})`);
    return { deleted: id };
  }

  async addVisit(id: string, dto: CreateVisitDto) {
    const p = await this.get(id);
    const by = clean(dto.by);
    await this.prisma.$transaction([
      this.prisma.prospectVisit.create({
        data: { prospectId: id, date: toDate(dto.date)!, by, status: dto.status, notes: clean(dto.notes) },
      }),
      this.prisma.prospect.update({
        where: { id },
        data: {
          status: dto.status,
          nextVisit: FINAL.has(dto.status) ? null : toDate(dto.nextVisit),
          ...(by && !p.assignedTo ? { assignedTo: by } : {}),
        },
      }),
    ]);
    return this.get(id);
  }

  async removeVisit(visitId: string) {
    const v = await this.prisma.prospectVisit.findUnique({ where: { id: visitId } });
    if (!v) throw new NotFoundException('Visit not found');
    await this.prisma.prospectVisit.delete({ where: { id: visitId } });
    return this.get(v.prospectId);
  }

  // ---- daily suggestions ----------------------------------------------

  listSuggestions() {
    return this.prisma.prospectSuggestion.findMany({
      orderBy: [{ day: 'desc' }, { createdAt: 'asc' }],
      include: { prospect: { select: { id: true } } },
    });
  }

  async setSuggestionState(id: string, state: string) {
    const s = await this.prisma.prospectSuggestion.findUnique({ where: { id }, include: { prospect: true } });
    if (!s) throw new NotFoundException('Suggestion not found');
    return this.prisma.prospectSuggestion.update({
      where: { id },
      data: { state, decidedAt: state === 'new' ? null : new Date() },
      include: { prospect: { select: { id: true } } },
    });
  }

  /** "Add to prospects": a new prospect (to visit) from the suggestion. */
  async addSuggestionAsProspect(id: string) {
    const s = await this.prisma.prospectSuggestion.findUnique({ where: { id }, include: { prospect: true } });
    if (!s) throw new NotFoundException('Suggestion not found');
    if (s.prospect) return this.get(s.prospect.id);
    const notes = [s.why, s.address, s.mapsUrl].filter(Boolean).join('\n') || null;
    const [p] = await this.prisma.$transaction([
      this.prisma.prospect.create({
        data: { name: s.name, type: s.type, area: s.area, phone: s.phone, notes, status: 'to_visit', suggestionId: s.id },
      }),
      this.prisma.prospectSuggestion.update({ where: { id }, data: { state: 'added', decidedAt: new Date() } }),
    ]);
    return this.get(p.id);
  }

  /** Every name the research must not suggest again: clients, prospects, past suggestions. */
  private async takenKeys(): Promise<{ keys: Set<string>; names: string[] }> {
    const [clients, prospects, suggestions] = await Promise.all([
      this.prisma.client.findMany({ select: { name: true, nameAr: true } }),
      this.prisma.prospect.findMany({ select: { name: true } }),
      this.prisma.prospectSuggestion.findMany({ select: { name: true } }),
    ]);
    const names = [
      ...clients.flatMap(c => [c.name, c.nameAr ?? '']),
      ...prospects.map(p => p.name),
      ...suggestions.map(s => s.name),
    ].filter(Boolean);
    return { keys: new Set(names.flatMap(nameKeys)), names: [...new Set(names)].sort((a, b) => a.localeCompare(b)) };
  }

  /**
   * Saves places from the daily research. Anything whose name matches a client,
   * a prospect, an older suggestion or another item of the same batch is skipped.
   */
  async addSuggestions(dto: AddSuggestionsDto) {
    const { keys } = await this.takenKeys();
    const today = businessToday();
    const saved: string[] = [];
    const skipped: string[] = [];
    for (const it of dto.items) {
      const k = nameKeys(it.name);
      if (!k.length || k.some(x => keys.has(x))) { skipped.push(it.name); continue; }
      k.forEach(x => keys.add(x));
      const https = (u?: string) => (u && /^https:\/\//i.test(u.trim()) ? u.trim() : null);
      await this.prisma.prospectSuggestion.create({
        data: {
          name: it.name.trim(), type: clean(it.type), area: clean(it.area), address: clean(it.address),
          phone: clean(it.phone), mapsUrl: https(it.mapsUrl), source: https(it.source), why: clean(it.why),
          day: toDate(it.day ?? today)!, state: it.state ?? 'new',
        },
      });
      saved.push(it.name);
    }
    this.logger.log(`Suggestions saved: ${saved.length}, skipped as already known: ${skipped.length}${skipped.length ? ` (${skipped.join(', ')})` : ''}`);
    return { saved, skipped };
  }

  // ---- research settings ----------------------------------------------

  async getConfig(): Promise<ResearchConfig> {
    const row = await this.prisma.setting.findUnique({ where: { key: RESEARCH_KEY } });
    if (!row) return DEFAULT_RESEARCH;
    try {
      const v = JSON.parse(row.value) as Partial<ResearchConfig>;
      return {
        areas: Array.isArray(v.areas) ? v.areas : DEFAULT_RESEARCH.areas,
        kinds: typeof v.kinds === 'string' ? v.kinds : DEFAULT_RESEARCH.kinds,
        perDay: typeof v.perDay === 'number' ? v.perDay : DEFAULT_RESEARCH.perDay,
      };
    } catch {
      return DEFAULT_RESEARCH;
    }
  }

  async setConfig(dto: ResearchConfigDto): Promise<ResearchConfig> {
    const value: ResearchConfig = {
      areas: dto.areas.map(a => a.trim()).filter(Boolean),
      kinds: dto.kinds.trim(),
      perDay: Math.min(30, Math.max(1, Math.round(dto.perDay ?? DEFAULT_RESEARCH.perDay))),
    };
    const json = JSON.stringify(value);
    await this.prisma.setting.upsert({ where: { key: RESEARCH_KEY }, update: { value: json }, create: { key: RESEARCH_KEY, value: json } });
    return value;
  }

  /**
   * What the daily research needs: the areas, least recently searched first
   * (never searched first, in list order), what to look for, and the names
   * to skip.
   */
  async researchContext() {
    const cfg = await this.getConfig();
    const last = await this.prisma.prospectSuggestion.groupBy({ by: ['area'], _max: { day: true } });
    const lastDay = new Map(last.map(r => [r.area ?? '', r._max.day?.toISOString().slice(0, 10) ?? '']));
    const areaOrder = cfg.areas
      .map((a, i) => ({ area: a, i, last: lastDay.get(a) ?? '' }))
      .sort((x, y) => x.last.localeCompare(y.last) || x.i - y.i)
      .map(x => ({ area: x.area, lastSearched: x.last || null }));
    const { names } = await this.takenKeys();
    return { today: businessToday(), perDay: cfg.perDay, kinds: cfg.kinds, areaOrder, skipNames: names };
  }
}
