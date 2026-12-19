import { useMemo, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { stationLocator } from '../services/stationLocator';
import {
  borderWidths,
  fonts,
  radius,
  spacing,
  typography,
  type NeoBrutalPalette,
} from '../theme/tokens';
import { BrutalButton } from './BrutalPrimitives';

export interface PickerOption {
  code: string;
  name: string;
  keywords?: string;
}

interface StationPickerModalProps {
  visible: boolean;
  title: string;
  itemNoun: 'station' | 'train';
  selectedCode: string;
  options: PickerOption[];
  emptyMessage: string;
  placeholder: string;
  palette: NeoBrutalPalette;
  allowGpsAction?: boolean;
  onSelect: (code: string) => void;
  onClose: () => void;
}

const MAX_RENDERED = 150;

export function StationPickerModal({
  visible,
  title,
  itemNoun,
  selectedCode,
  options,
  emptyMessage,
  placeholder,
  palette,
  allowGpsAction = false,
  onSelect,
  onClose,
}: StationPickerModalProps) {
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState('');
  const [gpsStatus, setGpsStatus] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);

  const { visibleOptions, totalMatches } = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return {
        visibleOptions: options.slice(0, MAX_RENDERED),
        totalMatches: options.length,
      };
    }

    const codePrefix: PickerOption[] = [];
    const codeContains: PickerOption[] = [];
    const nameWordPrefix: PickerOption[] = [];
    const nameContains: PickerOption[] = [];
    const tokenMatches: PickerOption[] = [];
    const tokens = q
      .split(/[\s—–-]+/)
      .map((t) => t.trim())
      .filter(Boolean);

    for (const opt of options) {
      const codeLower = opt.code.toLowerCase();
      const nameLower = opt.name.toLowerCase();
      const keywordsLower = opt.keywords ? opt.keywords.toLowerCase() : '';
      const combined = `${codeLower} ${nameLower} ${keywordsLower}`;
      if (codeLower.startsWith(q)) {
        codePrefix.push(opt);
      } else if (codeLower.includes(q)) {
        codeContains.push(opt);
      } else if (
        nameLower.startsWith(q) ||
        nameLower.includes(` ${q}`) ||
        keywordsLower.startsWith(q) ||
        keywordsLower.includes(` ${q}`)
      ) {
        nameWordPrefix.push(opt);
      } else if (nameLower.includes(q) || keywordsLower.includes(q)) {
        nameContains.push(opt);
      } else if (tokens.length > 1 && tokens.every((tok) => combined.includes(tok))) {
        tokenMatches.push(opt);
      }
    }

    const combinedList = [
      ...codePrefix,
      ...codeContains,
      ...nameWordPrefix,
      ...nameContains,
      ...tokenMatches,
    ];
    return {
      visibleOptions: combinedList.slice(0, MAX_RENDERED),
      totalMatches: combinedList.length,
    };
  }, [options, query]);

  const handleRequestGps = async () => {
    if (locating) return;
    setLocating(true);
    setGpsStatus(null);
    const fix = await stationLocator.getForegroundFixOnUserAction();
    setLocating(false);
    if (fix.latitude !== null && fix.longitude !== null) {
      setGpsStatus(
        `GPS fix: ${fix.latitude.toFixed(3)}, ${fix.longitude.toFixed(3)} (±${Math.round(fix.accuracyMeters ?? 0)}m)`
      );
    } else {
      setGpsStatus('Location permission unavailable or denied.');
    }
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      onRequestClose={() => {
        setQuery('');
        onClose();
      }}
    >
      <View
        style={[
          styles.modalRoot,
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
            {
              backgroundColor: palette.surface,
              borderColor: palette.border,
            },
          ]}
        >
          <View style={styles.headerTextWrap}>
            <Text style={[styles.headerTitle, { color: palette.ink }]}>{title}</Text>
            <Text style={[styles.headerCount, { color: palette.muted }]}>
              {totalMatches.toLocaleString()} {itemNoun}s
            </Text>
          </View>
          <BrutalButton
            palette={palette}
            label="Close"
            variant="toolbar"
            size="sm"
            accessibilityLabel={`Close ${title}`}
            onPress={() => {
              setQuery('');
              onClose();
            }}
          />
        </View>

        <View style={styles.searchRow}>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={placeholder}
            placeholderTextColor={palette.muted}
            autoCapitalize="characters"
            autoCorrect={false}
            returnKeyType="search"
            accessibilityLabel={`Search ${title}`}
            style={[
              styles.searchInput,
              {
                backgroundColor: palette.surface,
                borderColor: palette.border,
                color: palette.ink,
              },
            ]}
          />
          {query.length > 0 && (
            <BrutalButton
              palette={palette}
              label="Clear"
              variant="toolbar"
              size="sm"
              accessibilityLabel="Clear search query"
              onPress={() => setQuery('')}
            />
          )}
          {allowGpsAction && (
            <BrutalButton
              palette={palette}
              label={locating ? 'GPS…' : 'Use GPS'}
              variant="toolbar"
              size="sm"
              disabled={locating}
              accessibilityLabel="Use device GPS on demand"
              onPress={() => void handleRequestGps()}
            />
          )}
        </View>

        {gpsStatus ? (
          <Text selectable style={[styles.gpsNote, { color: palette.muted }]}>
            {gpsStatus}
          </Text>
        ) : null}

        <FlatList
          data={visibleOptions}
          keyExtractor={(item) => item.code}
          keyboardShouldPersistTaps="handled"
          initialNumToRender={20}
          maxToRenderPerBatch={24}
          windowSize={7}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={
            <View
              style={[
                styles.emptyCard,
                {
                  backgroundColor: palette.surface,
                  borderColor: palette.border,
                },
              ]}
            >
              <Text selectable style={[styles.emptyText, { color: palette.ink }]}>
                {query.trim()
                  ? `No ${itemNoun} matches “${query.trim()}”.`
                  : emptyMessage}
              </Text>
            </View>
          }
          ListFooterComponent={
            totalMatches > MAX_RENDERED ? (
              <Text style={[styles.footerHint, { color: palette.muted }]}>
                Showing top {MAX_RENDERED} of {totalMatches.toLocaleString()} matches — type to narrow
              </Text>
            ) : undefined
          }
          renderItem={({ item }) => {
            const isSelected = item.code === selectedCode;
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected }}
                accessibilityLabel={`${item.code}, ${item.name}`}
                onPress={() => {
                  onSelect(item.code);
                  setQuery('');
                  onClose();
                }}
                style={({ pressed }) => [
                  styles.optionRow,
                  {
                    backgroundColor: isSelected
                      ? palette.amber
                      : pressed
                        ? palette.surfaceTint
                        : palette.surface,
                    borderColor: palette.border,
                  },
                ]}
              >
                <View
                  style={[
                    styles.codeChip,
                    {
                      backgroundColor: isSelected ? '#111111' : palette.surfaceTint,
                      borderColor: palette.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.codeText,
                      { color: isSelected ? '#ffffff' : palette.ink },
                    ]}
                  >
                    {item.code}
                  </Text>
                </View>
                <Text
                  numberOfLines={2}
                  style={[
                    styles.nameText,
                    { color: isSelected ? '#111111' : palette.ink },
                  ]}
                >
                  {item.name}
                </Text>
              </Pressable>
            );
          }}
        />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalRoot: {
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
  headerTextWrap: {
    flex: 1,
    gap: 2,
  },
  headerTitle: {
    ...typography.titleLG,
  },
  headerCount: {
    ...typography.mono,
    fontSize: 12,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  searchInput: {
    flex: 1,
    minHeight: 48,
    borderWidth: borderWidths.control,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    fontFamily: fonts.sansMedium,
    fontSize: 15,
  },
  gpsNote: {
    ...typography.mono,
    fontSize: 12,
    paddingHorizontal: spacing.xs,
  },
  listContent: {
    gap: spacing.sm,
    paddingBottom: spacing.xxl,
  },
  optionRow: {
    minHeight: 54,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderWidth: borderWidths.thin,
    borderRadius: radius.md,
  },
  codeChip: {
    minWidth: 66,
    paddingHorizontal: spacing.sm,
    paddingVertical: 5,
    borderWidth: 1.5,
    borderRadius: radius.sm,
    alignItems: 'center',
  },
  codeText: {
    fontFamily: fonts.monoBold,
    fontSize: 13,
    fontVariant: ['tabular-nums'],
  },
  nameText: {
    flex: 1,
    fontFamily: fonts.sansMedium,
    fontSize: 14,
    lineHeight: 19,
  },
  emptyCard: {
    padding: spacing.lg,
    borderWidth: borderWidths.thin,
    borderStyle: 'dashed',
    borderRadius: radius.md,
  },
  emptyText: {
    ...typography.bodyMedium,
    textAlign: 'center',
  },
  footerHint: {
    ...typography.mono,
    fontSize: 12,
    textAlign: 'center',
    paddingVertical: spacing.md,
  },
});
