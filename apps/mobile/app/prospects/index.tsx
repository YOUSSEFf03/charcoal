import { useMemo, useState } from 'react';
import { Linking, Pressable, RefreshControl, SectionList, StyleSheet, Text, TextInput, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppSwitch } from '../../src/components/AppSwitch';
import { Btn } from '../../src/components/Btn';
import { EmptyState, ErrorState, LoadingState } from '../../src/components/ScreenStates';
import { useAddSuggestion, useProspectSuggestions, useProspects, useSetSuggestionState } from '../../src/hooks/useProspects';
import { colors, monoFont } from '../../src/theme';
import {
  dayOf, fmtDay, groupByDue, httpsOnly, isActive, localDay, statusOf, telUrl,
} from '../../src/utils/prospects';
import type { ApiErrorShape } from '../../src/api/types';
import type { Prospect, ProspectSuggestion, SuggestionState } from '../../src/api/prospects';

type Tab = 'list' | 'suggestions';

export default function ProspectsScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const [tab, setTab] = useState<Tab>('list');
  const [q, setQ] = useState('');
  const prospects = useProspects();
  const sugs = useProspectSuggestions();
  const newCount = (sugs.data ?? []).filter((s) => s.state === 'new').length;
  const today = localDay();

  const all = prospects.data ?? [];
  const active = all.filter(isActive);
  const late = active.filter((p) => p.nextVisit && dayOf(p.nextVisit) < today).length;
  const dueToday = active.filter((p) => dayOf(p.nextVisit) === today).length;

  return (
    <View style={styles.screen}>
      <StatusBar style="light" />
      <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
        <AppSwitch current="prospects" />
        <View style={styles.titleRow}>
          <Text style={styles.title}>Prospects</Text>
          <Pressable style={styles.addBtn} onPress={() => router.push('/prospects/edit')} accessibilityLabel="Add prospect">
            <Text style={styles.addTxt}>+ Add</Text>
          </Pressable>
        </View>
        <View style={styles.searchBar}>
          <Text style={styles.searchIcon}>⌕</Text>
          <TextInput
            style={styles.searchInput}
            placeholder="Search name, area, phone…"
            placeholderTextColor="#9FB3BC"
            value={q}
            onChangeText={setQ}
            autoCorrect={false}
          />
        </View>
      </View>

      <View style={styles.summary}>
        <Stat n={late} label="late" color={late ? colors.danger : undefined} />
        <Stat n={dueToday} label="today" />
        <Stat n={active.length} label="to work" />
        <Stat n={newCount} label="new ideas" color={newCount ? colors.amber : undefined} />
      </View>

      <View style={styles.tabs}>
        <TabBtn sel={tab === 'list'} label="To visit" onPress={() => setTab('list')} />
        <TabBtn sel={tab === 'suggestions'} label={`Daily suggestions${newCount ? ` (${newCount})` : ''}`} onPress={() => setTab('suggestions')} />
      </View>

      {tab === 'list'
        ? <ProspectList query={prospects} q={q} today={today} />
        : <SuggestionList query={sugs} q={q} />}
    </View>
  );
}

function Stat({ n, label, color }: { n: number; label: string; color?: string }) {
  return (
    <View style={{ flex: 1 }}>
      <Text style={[styles.statNum, color ? { color } : null]}>{n}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

function TabBtn({ sel, label, onPress }: { sel: boolean; label: string; onPress: () => void }) {
  return (
    <Pressable style={[styles.tab, sel && styles.tabSel]} onPress={onPress} accessibilityRole="tab" accessibilityState={{ selected: sel }}>
      <Text style={[styles.tabTxt, sel && styles.tabTxtSel]}>{label}</Text>
    </Pressable>
  );
}

function matches(q: string, fields: (string | null)[]) {
  const n = q.trim().toLowerCase();
  return !n || fields.join(' ').toLowerCase().includes(n);
}

function ProspectList({ query, q, today }: { query: ReturnType<typeof useProspects>; q: string; today: string }) {
  const router = useRouter();
  const [showDone, setShowDone] = useState(false);
  const error = query.error as ApiErrorShape | null;
  const all = query.data ?? [];
  const list = all
    .filter((p) => (showDone ? !isActive(p) : isActive(p)))
    .filter((p) => matches(q, [p.name, p.area, p.phone, p.contact, p.type, p.notes]))
    .sort((a, b) => (dayOf(a.nextVisit) || '9999').localeCompare(dayOf(b.nextVisit) || '9999') || a.name.localeCompare(b.name));
  const sections = useMemo(() => {
    if (showDone) return list.length ? [{ title: 'Finished (not interested / became client)', data: list }] : [];
    const g = groupByDue(list, today);
    return [
      { title: 'Go today', data: g.due },
      { title: 'Coming up', data: g.soon },
      { title: 'No visit date yet', data: g.none },
    ].filter((s) => s.data.length);
  }, [list, showDone, today]);

  if (query.isLoading) return <LoadingState label="Loading prospects…" />;
  if (error && !all.length) {
    return <ErrorState label="Couldn't load prospects" detail={error.code === 'NETWORK_ERROR' ? 'Check Tailscale / your connection.' : error.error} />;
  }
  return (
    <SectionList
      sections={sections}
      keyExtractor={(p) => p.id}
      contentContainerStyle={{ paddingBottom: 32 }}
      refreshControl={<RefreshControl refreshing={query.isFetching && !query.isLoading} onRefresh={() => query.refetch()} tintColor={colors.teal} colors={[colors.teal]} />}
      renderSectionHeader={({ section }) => <Text style={styles.section}>{section.title} ({section.data.length})</Text>}
      renderItem={({ item }) => <ProspectRow p={item} today={today} onPress={() => router.push(`/prospects/${item.id}`)} />}
      ListEmptyComponent={
        <EmptyState label={all.length ? 'Nothing here.' : 'No prospects yet. Tap "+ Add", or add places from Daily suggestions.'} />
      }
      ListFooterComponent={
        <Pressable onPress={() => setShowDone((v) => !v)} style={styles.footerBtn}>
          <Text style={styles.footerTxt}>{showDone ? 'Show places still to work' : `Show finished places (${all.filter((p) => !isActive(p)).length})`}</Text>
        </Pressable>
      }
    />
  );
}

function ProspectRow({ p, today, onPress }: { p: Prospect; today: string; onPress: () => void }) {
  const st = statusOf(p.status);
  const d = dayOf(p.nextVisit);
  const due = !isActive(p) || !d ? null
    : d < today ? { t: `Late · ${fmtDay(d)}`, c: colors.danger }
      : d === today ? { t: 'Visit today', c: '#17663A' }
        : { t: `Next: ${fmtDay(d)}`, c: colors.inkSoft };
  const last = p.visits[0];
  return (
    <Pressable style={styles.card} onPress={onPress} accessibilityRole="button">
      <View style={styles.rowTop}>
        <Text style={styles.name} numberOfLines={2}>{p.name}</Text>
        <View style={[styles.badge, { backgroundColor: st.bg }]}><Text style={[styles.badgeTxt, { color: st.fg }]}>{st.label}</Text></View>
      </View>
      <Text style={styles.meta} numberOfLines={1}>{[p.type, p.area, p.contact].filter(Boolean).join(' · ') || '—'}</Text>
      <View style={styles.rowTop}>
        <Text style={styles.small}>{p.assignedTo ? `For ${p.assignedTo}` : 'Nobody assigned'} · {last ? `last visit ${fmtDay(dayOf(last.date))}` : 'never visited'}</Text>
        {due && <Text style={[styles.small, { color: due.c, fontWeight: '700' }]}>{due.t}</Text>}
      </View>
    </Pressable>
  );
}

const SUG_FILTERS: { v: SuggestionState; label: string }[] = [
  { v: 'new', label: 'New' }, { v: 'added', label: 'Added' }, { v: 'client', label: 'Client' }, { v: 'dismissed', label: 'Removed' },
];

function SuggestionList({ query, q }: { query: ReturnType<typeof useProspectSuggestions>; q: string }) {
  const [state, setState] = useState<SuggestionState>('new');
  const setS = useSetSuggestionState();
  const add = useAddSuggestion();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const error = query.error as ApiErrorShape | null;
  const all = query.data ?? [];
  const list = all.filter((s) => s.state === state).filter((s) => matches(q, [s.name, s.area, s.address, s.type]));
  const sections = [...new Set(list.map((s) => dayOf(s.day)))].map((d) => {
    const data = list.filter((s) => dayOf(s.day) === d);
    const areas = [...new Set(data.map((s) => s.area).filter(Boolean))].join(', ');
    return { title: `${fmtDay(d)}${areas ? ` · ${areas}` : ''}`, data };
  });

  const act = (s: ProspectSuggestion, what: 'add' | SuggestionState) => {
    setBusy(s.id);
    const done = { onSettled: () => setBusy(null), onError: () => setMsg('Could not save, try again.') };
    if (what === 'add') add.mutate(s.id, { ...done, onSuccess: () => setMsg(`${s.name} added to your list`) });
    else setS.mutate({ id: s.id, state: what }, { ...done, onSuccess: () => setMsg(what === 'client' ? 'Marked as already a client' : what === 'dismissed' ? 'Removed' : 'Moved back to New') });
  };

  if (query.isLoading) return <LoadingState label="Loading suggestions…" />;
  if (error && !all.length) return <ErrorState label="Couldn't load suggestions" detail={error.error} />;
  return (
    <View style={{ flex: 1 }}>
      <View style={styles.chips}>
        {SUG_FILTERS.map((f) => (
          <Pressable key={f.v} onPress={() => setState(f.v)} style={[styles.chip, state === f.v && styles.chipSel]}>
            <Text style={[styles.chipTxt, state === f.v && styles.chipTxtSel]}>{f.label} {all.filter((s) => s.state === f.v).length}</Text>
          </Pressable>
        ))}
      </View>
      {msg ? <Pressable onPress={() => setMsg('')}><Text style={styles.msg}>{msg}</Text></Pressable> : null}
      <SectionList
        sections={sections}
        keyExtractor={(s) => s.id}
        contentContainerStyle={{ paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={query.isFetching && !query.isLoading} onRefresh={() => query.refetch()} tintColor={colors.teal} colors={[colors.teal]} />}
        renderSectionHeader={({ section }) => <Text style={styles.section}>{section.title}</Text>}
        ListEmptyComponent={<EmptyState label={all.length ? 'Nothing here.' : 'No suggestions yet. New places arrive every morning.'} />}
        renderItem={({ item: s }) => {
          const maps = httpsOnly(s.mapsUrl);
          const src = httpsOnly(s.source);
          return (
            <View style={[styles.card, s.state !== 'new' && { opacity: 0.75 }]}>
              <Text style={styles.name}>{s.name}</Text>
              <Text style={styles.meta}>{[s.type, s.area, s.address].filter(Boolean).join(' · ')}</Text>
              {s.why ? <Text style={styles.why}>{s.why}</Text> : null}
              <View style={styles.links}>
                {s.phone ? <Text style={styles.link} onPress={() => Linking.openURL(telUrl(s.phone!))}>📞 {s.phone}</Text> : null}
                {maps ? <Text style={styles.link} onPress={() => Linking.openURL(maps)}>Map</Text> : null}
                {src ? <Text style={styles.link} onPress={() => Linking.openURL(src)}>Where found</Text> : null}
              </View>
              <View style={styles.actions}>
                {s.state === 'new' ? (
                  <>
                    <Btn label="Add to list" primary disabled={busy === s.id} onPress={() => act(s, 'add')} />
                    <Btn label="Already client" disabled={busy === s.id} onPress={() => act(s, 'client')} />
                    <Btn label="Remove" disabled={busy === s.id} onPress={() => act(s, 'dismissed')} />
                  </>
                ) : s.state !== 'added' ? (
                  <Btn label="Move back to New" disabled={busy === s.id} onPress={() => act(s, 'new')} />
                ) : (
                  <Text style={styles.small}>On your list. Delete it there to undo.</Text>
                )}
              </View>
            </View>
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  header: { backgroundColor: colors.ink, paddingHorizontal: 18, paddingBottom: 16 },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 24, fontWeight: '700', color: '#FFFFFF' },
  addBtn: { backgroundColor: colors.amber, borderRadius: 10, paddingHorizontal: 14, minHeight: 40, justifyContent: 'center' },
  addTxt: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
  searchBar: {
    marginTop: 14, backgroundColor: 'rgba(255,255,255,0.08)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.16)',
    borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 8,
  },
  searchIcon: { fontSize: 15, color: '#9FB3BC' },
  searchInput: { flex: 1, fontSize: 15, color: '#FFFFFF', padding: 0 },
  summary: { flexDirection: 'row', gap: 12, paddingHorizontal: 18, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.line },
  statNum: { fontFamily: monoFont, fontSize: 20, fontWeight: '600', color: colors.ink },
  statLabel: { fontSize: 11.5, color: colors.inkSoft, marginTop: 2 },
  tabs: { flexDirection: 'row', paddingHorizontal: 14, paddingTop: 10, gap: 8 },
  tab: { flex: 1, minHeight: 42, borderRadius: 10, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card },
  tabSel: { backgroundColor: colors.ink, borderColor: colors.ink },
  tabTxt: { fontWeight: '600', color: colors.inkSoft, fontSize: 13.5 },
  tabTxtSel: { color: '#FFFFFF' },
  section: { fontFamily: monoFont, fontSize: 12, color: colors.inkSoft, paddingHorizontal: 18, paddingTop: 16, paddingBottom: 6, backgroundColor: colors.bg },
  card: { backgroundColor: colors.card, marginHorizontal: 14, marginBottom: 8, borderRadius: 12, padding: 14, borderWidth: 1, borderColor: colors.line, gap: 4 },
  rowTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 },
  name: { flex: 1, fontSize: 16, fontWeight: '700', color: colors.ink },
  meta: { fontSize: 13, color: colors.inkSoft },
  small: { fontSize: 12, color: colors.inkSoft, flexShrink: 1 },
  why: { fontSize: 13.5, color: colors.ink, marginTop: 2 },
  badge: { borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3 },
  badgeTxt: { fontSize: 12, fontWeight: '700' },
  links: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginTop: 4 },
  link: { color: colors.teal, fontWeight: '600', fontSize: 13.5, paddingVertical: 4 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  chips: { flexDirection: 'row', gap: 6, paddingHorizontal: 14, paddingTop: 10, flexWrap: 'wrap' },
  chip: { borderRadius: 999, borderWidth: 1, borderColor: colors.line, paddingHorizontal: 12, minHeight: 34, justifyContent: 'center', backgroundColor: colors.card },
  chipSel: { backgroundColor: colors.ink, borderColor: colors.ink },
  chipTxt: { fontSize: 13, color: colors.inkSoft, fontWeight: '600' },
  chipTxtSel: { color: '#FFFFFF' },
  msg: { marginHorizontal: 14, marginTop: 10, padding: 10, borderRadius: 10, backgroundColor: colors.amberBg, color: colors.ink, fontWeight: '600' },
  footerBtn: { alignItems: 'center', padding: 16 },
  footerTxt: { color: colors.teal, fontWeight: '600' },
});
