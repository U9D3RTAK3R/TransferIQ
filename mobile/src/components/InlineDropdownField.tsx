import { useMemo, useState } from 'react';
import {
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  borderWidths,
  fonts,
  radius,
  shadowOffsets,
  spacing,
  typography,
  type NeoBrutalPalette,
} from '../theme/tokens';

export interface InlineDropdownOption {
  code: string;
  name?: string;
  title?: string;
  label?: string;
  keywords?: string;
  subtitle?: string;
}

interface InlineDropdownFieldProps {
  label: string;
  valueText: string;
  placeholder: string;
  options: InlineDropdownOption[];
  selectedCode: string;
  isOpen: boolean;
  isLoading?: boolean;
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyMessage?: string;
  invalid?: boolean;
  palette: NeoBrutalPalette;
  accessibilityLabel: string;
  onToggle: () => void;
  onSelect: (code: string) => void;
  onClose: () => void;
  onSearchChange?: (query: string) => void;
}

const ROW_HEIGHT = 54;
const VISIBLE_ROWS = 4;
const LIST_MAX_HEIGHT = ROW_HEIGHT * VISIBLE_ROWS;

function normalizeSearchText(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function InlineDropdownField({
  label,
  valueText,
  placeholder,
  options,
  selectedCode,
  isOpen,
  isLoading = false,
  searchable = false,
  searchPlaceholder = 'Search code or name…',
  emptyMessage = 'No matching options.',
  invalid = false,
  palette,
  accessibilityLabel,
  onToggle,
  onSelect,
  onClose,
  onSearchChange,
}: InlineDropdownFieldProps) {
  const [query, setQuery] = useState('');
  const hasVal = valueText.trim().length > 0;

  const filteredOptions = useMemo(() => {
    const qRaw = query.trim().toLowerCase();
    const qNorm = normalizeSearchText(query);
    if (!qRaw && !qNorm) return options;

    const codePrefix: InlineDropdownOption[] = [];
    const nameStartsWith: InlineDropdownOption[] = [];
    const nameContains: InlineDropdownOption[] = [];

    for (const opt of options) {
      const codeLow = opt.code.toLowerCase();
      const rawName = opt.title ?? opt.name ?? opt.label ?? '';
      const nameLow = rawName.toLowerCase();
      const nameNorm = normalizeSearchText(rawName);
      const kwNorm = normalizeSearchText(opt.keywords ?? '');
      const subLow = (opt.subtitle ?? '').toLowerCase();

      if (codeLow === qRaw || codeLow.startsWith(qRaw)) {
        codePrefix.push(opt);
      } else if (
        nameLow.startsWith(qRaw) ||
        nameNorm.startsWith(qNorm) ||
        nameNorm.split(' ').some((w) => w.startsWith(qNorm))
      ) {
        nameStartsWith.push(opt);
      } else if (
        codeLow.includes(qRaw) ||
        nameLow.includes(qRaw) ||
        (qNorm.length > 0 && (nameNorm.includes(qNorm) || kwNorm.includes(qNorm))) ||
        subLow.includes(qRaw)
      ) {
        nameContains.push(opt);
      }
    }

    return [...codePrefix, ...nameStartsWith, ...nameContains].slice(0, 120);
  }, [options, query]);

  return (
    <View style={[styles.fieldWrap, isOpen ? styles.fieldWrapOpen : undefined]}>
      <Text style={[styles.fieldLabel, { color: palette.ink }]}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ expanded: isOpen }}
        onPress={() => {
          if (isOpen) setQuery('');
          onToggle();
        }}
        style={({ pressed }) => [
          styles.fieldButton,
          {
            backgroundColor: palette.surface,
            borderColor: isOpen
              ? palette.focusRing
              : invalid
                ? palette.crimson
                : palette.border,
            opacity: pressed ? 0.88 : 1,
          },
        ]}
      >
        <Text
          numberOfLines={1}
          style={[
            styles.fieldValue,
            { color: hasVal ? palette.ink : palette.muted },
          ]}
        >
          {hasVal ? valueText : placeholder}
        </Text>
        <Text style={[styles.fieldChevron, { color: palette.ink }]}>
          {isOpen ? '▲' : '▼'}
        </Text>
      </Pressable>

      {isOpen && (
        <View
          style={[
            styles.dropdownPanel,
            {
              backgroundColor: palette.surface,
              borderColor: palette.border,
              shadowColor: palette.shadow,
            },
          ]}
        >
          {searchable && (
            <View
              style={[
                styles.searchRow,
                {
                  backgroundColor: palette.surfaceTint,
                  borderBottomColor: palette.border,
                },
              ]}
            >
              <TextInput
                value={query}
                onChangeText={(txt) => {
                  setQuery(txt);
                  onSearchChange?.(txt);
                }}
                placeholder={searchPlaceholder}
                placeholderTextColor={palette.muted}
                autoCapitalize="characters"
                autoCorrect={false}
                style={[styles.searchInput, { color: palette.ink }]}
              />
              {query.length > 0 && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Clear search"
                  onPress={() => {
                    setQuery('');
                    onSearchChange?.('');
                  }}
                  style={styles.clearBtn}
                >
                  <Text style={[styles.clearBtnText, { color: palette.ink }]}>✕</Text>
                </Pressable>
              )}
            </View>
          )}

          {isLoading && (
            <View
              style={[
                styles.loadingRow,
                { backgroundColor: palette.surfaceTint, borderBottomColor: palette.border },
              ]}
            >
              <Text style={[styles.loadingText, { color: palette.muted }]}>
                Fetching latest from backend…
              </Text>
            </View>
          )}

          {filteredOptions.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={[styles.emptyText, { color: palette.muted }]}>
                {emptyMessage}
              </Text>
            </View>
          ) : (
            <FlatList
              data={filteredOptions}
              keyExtractor={(item) => item.code}
              nestedScrollEnabled
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator
              style={{ maxHeight: LIST_MAX_HEIGHT }}
              getItemLayout={(_data, index) => ({
                length: ROW_HEIGHT,
                offset: ROW_HEIGHT * index,
                index,
              })}
              renderItem={({ item }) => {
                const isSelected = item.code === selectedCode;
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: isSelected }}
                    onPress={() => {
                      setQuery('');
                      onSearchChange?.('');
                      onSelect(item.code);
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
                        borderBottomColor: palette.border,
                      },
                    ]}
                  >
                    <View style={styles.optionLeft}>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.optionTitleLine,
                          { color: isSelected ? palette.amberInk : palette.ink },
                        ]}
                      >
                        <Text style={styles.optionCode}>{item.code}</Text>
                        {(item.title ?? item.name ?? item.label)
                          ? ` — ${item.title ?? item.name ?? item.label}`
                          : ''}
                      </Text>
                      {Boolean(item.subtitle) && (
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.optionSub,
                            { color: isSelected ? palette.amberInk : palette.muted },
                          ]}
                        >
                          {item.subtitle}
                        </Text>
                      )}
                    </View>
                  </Pressable>
                );
              }}
            />
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fieldWrap: {
    position: 'relative',
    gap: 4,
    overflow: 'visible',
    zIndex: 1,
  },
  fieldWrapOpen: {
    zIndex: 80,
    elevation: 10,
  },
  fieldLabel: {
    ...typography.label,
    fontSize: 12,
  },
  fieldButton: {
    minHeight: 46,
    borderWidth: borderWidths.control,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  fieldValue: {
    ...typography.bodyMedium,
    flex: 1,
  },
  fieldChevron: {
    fontFamily: fonts.monoBold,
    fontSize: 12,
  },
  dropdownPanel: {
    position: 'absolute',
    top: '100%',
    left: 0,
    right: 0,
    marginTop: 4,
    borderWidth: borderWidths.card,
    borderRadius: radius.sm,
    overflow: 'hidden',
    zIndex: 100,
    elevation: 12,
    shadowOffset: { width: shadowOffsets.sm, height: shadowOffsets.sm },
    shadowOpacity: 1,
    shadowRadius: 0,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: borderWidths.thin,
    paddingHorizontal: spacing.sm,
    minHeight: 42,
  },
  searchInput: {
    flex: 1,
    fontFamily: fonts.sansMedium,
    fontSize: 13,
    paddingVertical: 6,
  },
  clearBtn: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearBtnText: {
    fontFamily: fonts.monoBold,
    fontSize: 13,
  },
  emptyBox: {
    padding: spacing.md,
    alignItems: 'center',
  },
  emptyText: {
    ...typography.bodyMedium,
    fontSize: 12,
  },
  optionRow: {
    height: ROW_HEIGHT,
    paddingHorizontal: spacing.md,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  optionLeft: {
    flex: 1,
    gap: 2,
  },
  optionTitleLine: {
    fontFamily: fonts.sansMedium,
    fontSize: 13,
  },
  optionCode: {
    ...typography.monoBold,
    fontSize: 13,
  },
  optionTitle: {
    ...typography.caption,
    fontSize: 11,
  },
  optionSub: {
    ...typography.mono,
    fontSize: 10,
  },
  loadingRow: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderBottomWidth: 1,
  },
  loadingText: {
    ...typography.mono,
    fontSize: 11,
  },
});
