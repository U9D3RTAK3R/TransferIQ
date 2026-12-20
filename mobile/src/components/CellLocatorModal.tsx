import { Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  borderWidths,
  radius,
  spacing,
  typography,
  type NeoBrutalPalette,
} from '../theme/tokens';
import { BrutalButton } from './BrutalPrimitives';
import { CellLocatorDevPanel } from './CellLocatorDevPanel';

interface CellLocatorModalProps {
  visible: boolean;
  palette: NeoBrutalPalette;
  devModeEnabled: boolean;
  onToggleDevMode: (next: boolean) => void;
  onClose: () => void;
}

export function CellLocatorModal({
  visible,
  palette,
  devModeEnabled,
  onToggleDevMode,
  onClose,
}: CellLocatorModalProps) {
  const insets = useSafeAreaInsets();

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View
        style={[
          styles.root,
          {
            backgroundColor: palette.bg,
            paddingTop: insets.top + spacing.md,
            paddingBottom: insets.bottom + spacing.md,
          },
        ]}
      >
        <View
          style={[
            styles.headerBar,
            { backgroundColor: palette.surface, borderColor: palette.border },
          ]}
        >
          <View style={styles.headerText}>
            <Text style={[styles.title, { color: palette.ink }]}>Cell tower locator</Text>
            <Text style={[styles.sub, { color: palette.muted }]}>
              Diagnostic cellular tower scanner — separate from live train verdicts
            </Text>
          </View>
          <BrutalButton
            palette={palette}
            label="Close"
            variant="toolbar"
            size="sm"
            accessibilityLabel="Close cell tower locator"
            onPress={onClose}
          />
        </View>

        <ScrollView
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          <CellLocatorDevPanel
            palette={palette}
            devModeEnabled={devModeEnabled}
            onToggleDevMode={onToggleDevMode}
          />
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    paddingHorizontal: spacing.md,
    gap: spacing.md,
  },
  headerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    padding: spacing.md,
    borderWidth: borderWidths.card,
    borderRadius: radius.md,
  },
  headerText: {
    flex: 1,
    gap: 2,
  },
  title: {
    ...typography.titleLG,
  },
  sub: {
    ...typography.caption,
  },
  scrollContent: {
    paddingBottom: spacing.xxl,
  },
});
