import { Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import { colors } from '../theme';
import { addDays, fmtDay, isDay, localDay } from '../utils/prospects';

export function Field({ label, ...props }: { label: string } & TextInputProps) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput placeholderTextColor="#9AA9B0" {...props} style={[styles.input, props.multiline && { minHeight: 84, textAlignVertical: 'top' }]} />
    </View>
  );
}

/** Pick one option from a short list (status, type…), as wrapping chips. */
export function Choice<T extends string>({ label, options, value, onChange }: {
  label: string; options: { v: T; label: string }[]; value: T | ''; onChange: (v: T) => void;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.chips}>
        {options.map((o) => (
          <Pressable key={o.v} onPress={() => onChange(o.v)} style={[styles.chip, value === o.v && styles.chipSel]}
            accessibilityRole="radio" accessibilityState={{ selected: value === o.v }}>
            <Text style={[styles.chipTxt, value === o.v && styles.chipTxtSel]}>{o.label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/** Date as YYYY-MM-DD with quick buttons (no native date picker needed). */
export function DateField({ label, value, onChange, allowNone, quick = [0, 1, 3, 7] }: {
  label: string; value: string; onChange: (v: string) => void; allowNone?: boolean; quick?: number[];
}) {
  const today = localDay();
  const names: Record<number, string> = { 0: 'Today', 1: 'Tomorrow', 3: 'In 3 days', 7: 'In a week', 14: 'In 2 weeks', [-1]: 'Yesterday' };
  const bad = value !== '' && !isDay(value);
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}{value && isDay(value) ? ` · ${fmtDay(value)}` : ''}</Text>
      <View style={styles.chips}>
        {quick.map((n) => {
          const d = addDays(today, n);
          return (
            <Pressable key={n} onPress={() => onChange(d)} style={[styles.chip, value === d && styles.chipSel]}>
              <Text style={[styles.chipTxt, value === d && styles.chipTxtSel]}>{names[n] ?? `+${n} days`}</Text>
            </Pressable>
          );
        })}
        {allowNone && (
          <Pressable onPress={() => onChange('')} style={[styles.chip, value === '' && styles.chipSel]}>
            <Text style={[styles.chipTxt, value === '' && styles.chipTxtSel]}>No date</Text>
          </Pressable>
        )}
      </View>
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder="YYYY-MM-DD"
        placeholderTextColor="#9AA9B0"
        keyboardType="numbers-and-punctuation"
        style={[styles.input, { marginTop: 6 }, bad && { borderColor: colors.danger }]}
      />
      {bad && <Text style={styles.err}>Write the date like 2026-12-25</Text>}
    </View>
  );
}

export const formStyles = StyleSheet.create({
  section: { fontSize: 13, fontWeight: '700', color: colors.inkSoft, marginTop: 18, marginBottom: 8 },
});

const styles = StyleSheet.create({
  field: { marginBottom: 12 },
  label: { fontSize: 13, fontWeight: '600', color: colors.inkSoft, marginBottom: 5 },
  input: {
    backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line, borderRadius: 10,
    paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, color: colors.ink, minHeight: 44,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { borderRadius: 999, borderWidth: 1, borderColor: colors.line, paddingHorizontal: 12, minHeight: 36, justifyContent: 'center', backgroundColor: colors.card },
  chipSel: { backgroundColor: colors.ink, borderColor: colors.ink },
  chipTxt: { fontSize: 13.5, color: colors.inkSoft, fontWeight: '600' },
  chipTxtSel: { color: '#FFFFFF' },
  err: { color: colors.danger, fontSize: 12, marginTop: 4 },
});
