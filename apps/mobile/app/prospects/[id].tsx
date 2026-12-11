import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { Btn } from '../../src/components/Btn';
import { Choice, DateField, Field, formStyles } from '../../src/components/FormBits';
import { ErrorState, LoadingState } from '../../src/components/ScreenStates';
import { useAddVisit, useDeleteVisit, useProspects } from '../../src/hooks/useProspects';
import { colors, monoFont } from '../../src/theme';
import { STATUSES, dayOf, fmtDay, isDay, isFinal, localDay, statusOf, telUrl } from '../../src/utils/prospects';
import type { ProspectStatus } from '../../src/api/prospects';

export default function ProspectDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { data, isLoading, error } = useProspects();
  const addVisit = useAddVisit();
  const delVisit = useDeleteVisit();
  const p = data?.find((x) => x.id === id);

  const blank = () => ({
    date: localDay(),
    by: p?.assignedTo ?? '',
    status: (p && p.status !== 'to_visit' ? p.status : 'visited') as ProspectStatus,
    notes: '',
    nextVisit: '',
  });
  const [v, setV] = useState(blank);
  const [msg, setMsg] = useState('');
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  useEffect(() => { setV(blank()); }, [p?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (isLoading) return <LoadingState />;
  if (!p) return <ErrorState label={error ? "Couldn't load this place" : 'This place was deleted'} />;

  const st = statusOf(p.status);
  const final = isFinal(v.status);
  const canSave = isDay(v.date) && (final || v.nextVisit === '' || isDay(v.nextVisit)) && !addVisit.isPending;
  const facts = [
    ['Type', p.type], ['Area', p.area], ['Contact', p.contact], ['Salesperson', p.assignedTo],
    ['Next visit', p.nextVisit ? fmtDay(dayOf(p.nextVisit)) : null],
  ].filter(([, x]) => x) as [string, string][];

  const save = () => addVisit.mutate(
    { id: p.id, data: { ...v, nextVisit: final ? '' : v.nextVisit } },
    { onSuccess: () => { setMsg('Visit saved'); setV(blank()); }, onError: () => setMsg('Could not save the visit, try again.') },
  );

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Stack.Screen options={{ title: p.name, headerRight: () => <Text style={styles.edit} onPress={() => router.push(`/prospects/edit?id=${p.id}`)}>Edit</Text> }} />
      <ScrollView style={styles.screen} contentContainerStyle={{ padding: 16, paddingBottom: 48 }} keyboardShouldPersistTaps="handled">
        <View style={[styles.badge, { backgroundColor: st.bg }]}><Text style={[styles.badgeTxt, { color: st.fg }]}>{st.label}</Text></View>

        {p.phone ? (
          <Pressable style={styles.call} onPress={() => Linking.openURL(telUrl(p.phone!))} accessibilityRole="button">
            <Text style={styles.callTxt}>📞 Call {p.phone}</Text>
          </Pressable>
        ) : null}

        <View style={styles.card}>
          {facts.map(([k, x]) => (
            <View key={k} style={styles.fact}><Text style={styles.factK}>{k}</Text><Text style={styles.factV}>{x}</Text></View>
          ))}
          {p.notes ? <Text style={styles.notes}>{p.notes}</Text> : null}
          {!facts.length && !p.notes ? <Text style={styles.muted}>No details yet. Tap Edit to add them.</Text> : null}
        </View>

        <Text style={formStyles.section}>Log a visit</Text>
        <View style={styles.card}>
          <DateField label="Date" value={v.date} onChange={(date) => setV({ ...v, date })} quick={[0, -1]} />
          <Field label="Who went" value={v.by} onChangeText={(by) => setV({ ...v, by })} />
          <Choice label="Result" options={STATUSES.filter((s) => s.v !== 'to_visit').map((s) => ({ v: s.v, label: s.label }))}
            value={v.status} onChange={(status) => setV({ ...v, status })} />
          {!final && <DateField label="Next visit" value={v.nextVisit} onChange={(nextVisit) => setV({ ...v, nextVisit })} allowNone quick={[1, 3, 7, 14]} />}
          <Field label="What happened" value={v.notes} onChangeText={(notes) => setV({ ...v, notes })} multiline
            placeholder="Who you met, prices discussed, sample left…" />
          <Btn label={addVisit.isPending ? 'Saving…' : 'Save visit'} primary disabled={!canSave} onPress={save} />
          {msg ? <Text style={styles.msg}>{msg}</Text> : null}
        </View>

        <Text style={formStyles.section}>Visits ({p.visits.length})</Text>
        {p.visits.length === 0 && <Text style={styles.muted}>Not visited yet.</Text>}
        {p.visits.map((x) => {
          const s = statusOf(x.status);
          return (
            <View key={x.id} style={styles.visit}>
              <View style={styles.visitHead}>
                <Text style={styles.visitDate}>{fmtDay(dayOf(x.date))}{x.by ? ` · ${x.by}` : ''}</Text>
                <View style={[styles.badge, { backgroundColor: s.bg, marginBottom: 0 }]}><Text style={[styles.badgeTxt, { color: s.fg }]}>{s.label}</Text></View>
              </View>
              {x.notes ? <Text style={styles.visitNotes}>{x.notes}</Text> : null}
              {confirmDel === x.id ? (
                <View style={styles.row}>
                  <Btn label="Yes, delete this visit" danger onPress={() => delVisit.mutate(x.id, { onSettled: () => setConfirmDel(null) })} />
                  <Btn label="Cancel" onPress={() => setConfirmDel(null)} />
                </View>
              ) : (
                <Text style={styles.delLink} onPress={() => setConfirmDel(x.id)}>Delete</Text>
              )}
            </View>
          );
        })}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  edit: { color: colors.teal, fontWeight: '700', fontSize: 16, paddingHorizontal: 8, paddingVertical: 6 },
  badge: { alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, marginBottom: 10 },
  badgeTxt: { fontSize: 12.5, fontWeight: '700' },
  call: { backgroundColor: colors.teal, borderRadius: 12, minHeight: 48, alignItems: 'center', justifyContent: 'center', marginBottom: 10 },
  callTxt: { color: '#FFFFFF', fontWeight: '700', fontSize: 16 },
  card: { backgroundColor: colors.card, borderRadius: 12, borderWidth: 1, borderColor: colors.line, padding: 14 },
  fact: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingVertical: 5 },
  factK: { color: colors.inkSoft, fontSize: 13.5 },
  factV: { color: colors.ink, fontSize: 14.5, fontWeight: '600', flexShrink: 1, textAlign: 'right' },
  notes: { color: colors.ink, fontSize: 14, marginTop: 8 },
  muted: { color: colors.inkSoft, fontSize: 13.5 },
  msg: { marginTop: 10, color: colors.tealDeep, fontWeight: '600' },
  visit: { backgroundColor: colors.card, borderLeftWidth: 4, borderLeftColor: colors.amber, borderRadius: 10, padding: 12, marginBottom: 8 },
  visitHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  visitDate: { fontFamily: monoFont, fontSize: 13, color: colors.inkSoft, flexShrink: 1 },
  visitNotes: { color: colors.ink, fontSize: 14, marginTop: 6 },
  delLink: { color: colors.danger, fontSize: 13, marginTop: 8, alignSelf: 'flex-start', paddingVertical: 4 },
  row: { flexDirection: 'row', gap: 8, marginTop: 8, flexWrap: 'wrap' },
});
