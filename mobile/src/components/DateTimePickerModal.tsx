import { useEffect, useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  borderWidths,
  fonts,
  radius,
  spacing,
  typography,
  type NeoBrutalPalette,
} from '../theme/tokens';
import { BrutalButton } from './BrutalPrimitives';

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTES = ['00', '05', '10', '15', '20', '25', '30', '35', '40', '45', '50', '55'];

function parseDateParts(dateStr: string): { year: number; month: number; day: number } {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth(), day: now.getDate() };
  }
  return { year: y, month: m - 1, day: d };
}

function buildCalendarCells(year: number, monthIndex: number): Array<{ dateStr: string; day: number } | null> {
  const firstWeekday = new Date(Date.UTC(year, monthIndex, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const cells: Array<{ dateStr: string; day: number } | null> = [];
  for (let i = 0; i < firstWeekday; i += 1) cells.push(null);
  for (let day = 1; day <= daysInMonth; day += 1) {
    cells.push({
      dateStr: `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
      day,
    });
  }
  return cells;
}

interface DateTimePickerModalProps {
  visible: boolean;
  mode: 'date' | 'time';
  value: string;
  todayDateStr: string;
  palette: NeoBrutalPalette;
  title?: string;
  onSelectDate?: (dateStr: string) => void;
  onSelectTime?: (hhmm: string) => void;
  onClose: () => void;
}

export function DateTimePickerModal({
  visible,
  mode,
  value,
  todayDateStr,
  palette,
  title,
  onSelectDate,
  onSelectTime,
  onClose,
}: DateTimePickerModalProps) {
  const initialParts = useMemo(() => parseDateParts(mode === 'date' ? value : todayDateStr), [
    mode,
    value,
    todayDateStr,
  ]);
  const [viewYear, setViewYear] = useState(initialParts.year);
  const [viewMonth, setViewMonth] = useState(initialParts.month);
  const [minuteText, setMinuteText] = useState('00');

  useEffect(() => {
    if (!visible) return;
    if (mode === 'date') {
      const p = parseDateParts(value);
      setViewYear(p.year);
      setViewMonth(p.month);
    }
  }, [visible, mode, value]);

  const parsedTime = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  const selectedHour = parsedTime ? parsedTime[1].padStart(2, '0') : '06';
  const selectedMinute = parsedTime ? parsedTime[2].padStart(2, '0') : '00';

  useEffect(() => {
    if (!visible || mode !== 'time') return;
    setMinuteText(String(Number(selectedMinute)));
  }, [visible, mode, selectedMinute]);

  const cells = useMemo(
    () => buildCalendarCells(viewYear, viewMonth),
    [viewYear, viewMonth]
  );

  const shiftMonth = (delta: number) => {
    const shifted = new Date(Date.UTC(viewYear, viewMonth + delta, 1));
    setViewYear(shifted.getUTCFullYear());
    setViewMonth(shifted.getUTCMonth());
  };

  const handleMinuteInput = (raw: string) => {
    const digits = raw.replace(/\D/g, '').slice(0, 2);
    setMinuteText(digits);
    if (digits.length === 0) return;
    const n = Math.max(0, Math.min(59, Number(digits)));
    onSelectTime?.(`${selectedHour}:${String(n).padStart(2, '0')}`);
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <Pressable
          style={StyleSheet.absoluteFill}
          accessibilityLabel="Close picker"
          onPress={onClose}
        />
        <View
          style={[
            styles.sheet,
            { backgroundColor: palette.surface, borderColor: palette.border },
          ]}
        >
          <View
            style={[
              styles.header,
              { backgroundColor: palette.surfaceTint, borderBottomColor: palette.border },
            ]}
          >
            <Text style={[styles.headerTitle, { color: palette.ink }]}>
              {title ?? (mode === 'date' ? 'Choose travel date' : 'Choose time (IST)')}
            </Text>
            <BrutalButton
              palette={palette}
              label="Close"
              variant="toolbar"
              size="sm"
              accessibilityLabel="Close picker"
              onPress={onClose}
            />
          </View>

          <ScrollView
            style={styles.bodyScroll}
            contentContainerStyle={styles.body}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {mode === 'date' ? (
              <>
                <View style={styles.monthHeader}>
                  <BrutalButton
                    palette={palette}
                    label="<"
                    variant="toolbar"
                    size="sm"
                    accessibilityLabel="Previous month"
                    onPress={() => shiftMonth(-1)}
                  />
                  <Text style={[styles.monthTitle, { color: palette.ink }]}>
                    {MONTH_NAMES[viewMonth]} {viewYear}
                  </Text>
                  <BrutalButton
                    palette={palette}
                    label=">"
                    variant="toolbar"
                    size="sm"
                    accessibilityLabel="Next month"
                    onPress={() => shiftMonth(1)}
                  />
                </View>

                <View style={styles.weekdayRow}>
                  {WEEKDAYS.map((day) => (
                    <Text key={day} style={[styles.weekdayText, { color: palette.muted }]}>
                      {day}
                    </Text>
                  ))}
                </View>

                <View style={styles.calendarGrid}>
                  {cells.map((cell, idx) => {
                    if (!cell) {
                      return <View key={`empty-${idx}`} style={styles.dayCell} />;
                    }
                    const isSelected = cell.dateStr === value;
                    const isToday = cell.dateStr === todayDateStr;
                    return (
                      <View key={cell.dateStr} style={styles.dayCell}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ selected: isSelected }}
                          accessibilityLabel={cell.dateStr}
                          onPress={() => onSelectDate?.(cell.dateStr)}
                          style={[
                            styles.dayButton,
                            {
                              backgroundColor: isSelected ? palette.cobalt : palette.surface,
                              borderColor: isToday ? palette.cobalt : palette.border,
                              borderStyle: isToday && !isSelected ? 'dashed' : 'solid',
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.dayText,
                              { color: isSelected ? palette.cobaltInk : palette.ink },
                            ]}
                          >
                            {cell.day}
                          </Text>
                        </Pressable>
                      </View>
                    );
                  })}
                </View>

                <View style={styles.footerRow}>
                  <BrutalButton
                    palette={palette}
                    label={`Today (${todayDateStr})`}
                    variant="toolbar"
                    size="sm"
                    accessibilityLabel={`Select today ${todayDateStr}`}
                    onPress={() => onSelectDate?.(todayDateStr)}
                  />
                </View>
              </>
            ) : (
              <>
                <View style={styles.monthHeader}>
                  <Text style={[styles.monthTitle, { color: palette.ink }]}>Hour (IST)</Text>
                  <Text style={[styles.timeSummary, { color: palette.ink }]}>
                    {selectedHour}:{selectedMinute}
                  </Text>
                </View>

                <View style={styles.timeGrid}>
                  {HOURS.map((hh) => {
                    const isSelected = hh === selectedHour;
                    return (
                      <View key={hh} style={styles.timeCell}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ selected: isSelected }}
                          accessibilityLabel={`Hour ${hh}`}
                          onPress={() => onSelectTime?.(`${hh}:${selectedMinute}`)}
                          style={[
                            styles.timeButton,
                            {
                              backgroundColor: isSelected ? palette.cobalt : palette.surface,
                              borderColor: palette.border,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.dayText,
                              { color: isSelected ? palette.cobaltInk : palette.ink },
                            ]}
                          >
                            {hh}
                          </Text>
                        </Pressable>
                      </View>
                    );
                  })}
                </View>

                <View style={[styles.monthHeader, { marginTop: spacing.sm }]}>
                  <Text style={[styles.monthTitle, { color: palette.ink }]}>Minute</Text>
                  <TextInput
                    value={minuteText}
                    onChangeText={handleMinuteInput}
                    onBlur={() => {
                      if (minuteText.length === 0) {
                        setMinuteText('00');
                        onSelectTime?.(`${selectedHour}:00`);
                      }
                    }}
                    keyboardType="number-pad"
                    maxLength={2}
                    accessibilityLabel="Exact minute"
                    style={[
                      styles.minuteInput,
                      {
                        backgroundColor: palette.surface,
                        borderColor: palette.border,
                        color: palette.ink,
                      },
                    ]}
                  />
                </View>

                <View style={styles.timeGrid}>
                  {MINUTES.map((mm) => {
                    const isSelected = mm === selectedMinute;
                    return (
                      <View key={mm} style={styles.timeCell}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ selected: isSelected }}
                          accessibilityLabel={`Minute ${mm}`}
                          onPress={() => {
                            onSelectTime?.(`${selectedHour}:${mm}`);
                            onClose();
                          }}
                          style={[
                            styles.timeButton,
                            {
                              backgroundColor: isSelected ? palette.cobalt : palette.surface,
                              borderColor: palette.border,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.dayText,
                              { color: isSelected ? palette.cobaltInk : palette.ink },
                            ]}
                          >
                            :{mm}
                          </Text>
                        </Pressable>
                      </View>
                    );
                  })}
                </View>
              </>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.md,
    backgroundColor: 'rgba(17, 17, 17, 0.48)',
  },
  sheet: {
    width: '100%',
    maxWidth: 460,
    maxHeight: '88%',
    borderWidth: borderWidths.card,
    borderRadius: radius.md,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    padding: spacing.md,
    borderBottomWidth: borderWidths.thin,
  },
  headerTitle: {
    ...typography.titleLG,
    flex: 1,
  },
  bodyScroll: {
    flexGrow: 0,
  },
  body: {
    padding: spacing.md,
    gap: spacing.sm,
  },
  monthHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  monthTitle: {
    ...typography.headline,
    fontVariant: ['tabular-nums'],
  },
  timeSummary: {
    ...typography.monoBold,
    fontSize: 14,
  },
  weekdayRow: {
    flexDirection: 'row',
    marginTop: spacing.xs,
  },
  weekdayText: {
    ...typography.monoBold,
    width: '14.2857%',
    textAlign: 'center',
    fontSize: 11,
  },
  calendarGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  dayCell: {
    width: '14.2857%',
    padding: 2,
  },
  dayButton: {
    minHeight: 38,
    borderWidth: borderWidths.thin,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayText: {
    ...typography.monoBold,
    fontSize: 12,
  },
  footerRow: {
    flexDirection: 'row',
    justifyContent: 'flex-start',
    marginTop: spacing.xs,
  },
  timeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  timeCell: {
    width: '16.6667%',
    padding: 2,
  },
  timeButton: {
    minHeight: 36,
    borderWidth: borderWidths.thin,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  minuteInput: {
    minWidth: 68,
    minHeight: 38,
    borderWidth: borderWidths.control,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    textAlign: 'center',
    fontFamily: fonts.monoBold,
    fontSize: 14,
  },
});
