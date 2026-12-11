import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { Btn } from '../../src/components/Btn';
import { Choice, DateField, Field } from '../../src/components/FormBits';
import { useDeleteProspect, useProspects, useSaveProspect } from '../../src/hooks/useProspects';
import { colors } from '../../src/theme';
import { STATUSES, TYPES, dayOf, isDay, localDay } from '../../src/utils/prospects';
import type { ProspectStatus } from '../../src/api/prospects';

/** New prospect (no id) or edit one (?id=…). */
export default function ProspectEditScreen() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const router = useRouter();
  const p = useProspects().data?.find((x) => x.id === id);
  const save = useSaveProspect();
  const del = useDeleteProspect();
  const [confirmDel, setConfirmDel] = useState(false);
  const [err, setErr] = useState('');
  const [f, setF] = useState({
    name: p?.name ?? '', type: p?.type ?? '', area: p?.area ?? '', contact: p?.contact ?? '', phone: p?.phone ?? '',
    assignedTo: p?.assignedTo ?? '', status: (p?.status ?? 'to_visit') as ProspectStatus,
    nextVisit: p ? dayOf(p.nextVisit) : localDay(), notes: p?.notes ?? '',
  });
  const set = (k: keyof typeof f) => (val: string) => setF((x) => ({ ...x, [k]: val }));
  const ok = f.name.trim() !== '' && (f.nextVisit === '' || isDay(f.nextVisit));

  const submit = () => save.mutate({ id: p?.id, data: f }, {
    onSuccess: (r) => (p ? router.back() : router.replace(`/prospects/${r.id}`)),
    onError: () => setErr('Could not save, try again.'),
  });

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Stack.Screen options={{ title: p ? 'Edit place' : 'New place' }} />
      <ScrollView style={styles.screen} contentContainerStyle={{ padding: 16, paddingBottom: 48 }} keyboardShouldPersistTaps="handled">
        <Field label="Name of the place *" value={f.name} onChangeText={set('name')} autoFocus={!p} />
        <Choice label="Type" options={TYPES.map((t) => ({ v: t, label: t }))} value={f.type} onChange={set('type')} />
        <Field label="Area / town" value={f.area} onChangeText={set('area')} />
        <Field label="Contact person" value={f.contact} onChangeText={set('contact')} />
        <Field label="Phone" value={f.phone} onChangeText={set('phone')} keyboardType="phone-pad" />
        <Field label="Salesperson" value={f.assignedTo} onChangeText={set('assignedTo')} placeholder="Who goes there" />
        <Choice label="Status" options={STATUSES.map((s) => ({ v: s.v, label: s.label }))} value={f.status} onChange={set('status')} />
        <DateField label="Next visit" value={f.nextVisit} onChange={set('nextVisit')} allowNone />
        <Field label="Notes" value={f.notes} onChangeText={set('notes')} multiline placeholder="What they buy now, from whom, how much a week…" />
        {err ? <Text style={styles.err}>{err}</Text> : null}
        <Btn label={save.isPending ? 'Saving…' : 'Save'} primary disabled={!ok || save.isPending} onPress={submit} />

        {p && (
          <View style={{ marginTop: 28 }}>
            {confirmDel ? (
              <View style={{ gap: 8 }}>
                <Text style={styles.warn}>Delete {p.name} and all its visits? This cannot be undone.</Text>
                <Btn label="Yes, delete" danger disabled={del.isPending}
                  onPress={() => del.mutate(p.id, { onSuccess: () => router.dismissTo('/prospects') })} />
                <Btn label="Cancel" onPress={() => setConfirmDel(false)} />
              </View>
            ) : (
              <Btn label="Delete this place" danger onPress={() => setConfirmDel(true)} />
            )}
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  err: { color: colors.danger, marginBottom: 8, fontWeight: '600' },
  warn: { color: colors.ink, fontWeight: '600' },
});
