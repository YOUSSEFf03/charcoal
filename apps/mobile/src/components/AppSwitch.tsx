import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';

/** "Containers | Prospects" switch shown at the top of both main screens. */
export function AppSwitch({ current }: { current: 'containers' | 'prospects' }) {
  const router = useRouter();
  const items = [
    { key: 'containers', label: 'Containers', href: '/' },
    { key: 'prospects', label: 'Prospects', href: '/prospects' },
  ] as const;
  return (
    <View style={styles.wrap} accessibilityRole="tablist">
      {items.map((it) => {
        const sel = it.key === current;
        return (
          <Pressable
            key={it.key}
            accessibilityRole="tab"
            accessibilityState={{ selected: sel }}
            style={[styles.opt, sel && styles.sel]}
            onPress={() => !sel && router.replace(it.href)}
          >
            <Text style={[styles.txt, sel && styles.selTxt]}>{it.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderRadius: 12,
    padding: 3,
    marginBottom: 14,
  },
  opt: { flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 9 },
  sel: { backgroundColor: '#FFFFFF' },
  txt: { color: '#C9D8DC', fontWeight: '600', fontSize: 14 },
  selTxt: { color: '#0F2536' },
});
