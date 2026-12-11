import { Pressable, StyleSheet, Text } from 'react-native';
import { colors } from '../theme';

/** Plain button with a 42px touch target. */
export function Btn({ label, onPress, primary, danger, disabled }: {
  label: string; onPress: () => void; primary?: boolean; danger?: boolean; disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      style={[styles.btn, primary && styles.pri, danger && styles.danger, disabled && { opacity: 0.5 }]}
    >
      <Text style={[styles.txt, primary && { color: '#FFFFFF' }, danger && { color: colors.danger }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  btn: {
    minHeight: 42, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: colors.line,
    alignItems: 'center', justifyContent: 'center', backgroundColor: colors.card,
  },
  pri: { backgroundColor: colors.teal, borderColor: colors.teal },
  danger: { borderColor: '#F3C4C4' },
  txt: { fontWeight: '700', color: colors.ink, fontSize: 14 },
});
