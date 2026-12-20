import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type {
  ConnectionEvaluation,
  LiveTrainRouteSnapshot,
  StationMetadata,
  TrainObservation,
  TrainSchedule,
  Trip,
} from '../domain/models';
import {
  buildUnifiedRouteModel,
  getSegmentColor,
  type RouteStopPoint,
  type SegmentStatus,
} from '../domain/route-gauge';
import { formatDurationMinutes, formatIstTime, formatMsIst } from '../domain/time';
import {
  borderWidths,
  fonts,
  radius,
  shadowOffsets,
  spacing,
  typography,
  type NeoBrutalPalette,
} from '../theme/tokens';
import { BrutalBadge, BrutalButton } from './BrutalPrimitives';

interface UnifiedRouteGaugeProps {
  trip: Trip;
  evaluation: ConnectionEvaluation;
  stations: StationMetadata[];
  leg1Schedule: TrainSchedule | null;
  leg2Schedule: TrainSchedule | null;
  leg1Observation: TrainObservation | null;
  leg2Observation: TrainObservation | null;
  leg1Snapshot: LiveTrainRouteSnapshot | null;
  leg2Snapshot: LiveTrainRouteSnapshot | null;
  nowMs: number;
  palette: NeoBrutalPalette;
  cellPositionOverride?: {
    stationCode: string;
    capturedAtIso: string;
  } | null;
}

const TRACK_SIDE_PAD = 84;
const STOP_STEP_PX = 168;
const LABEL_CARD_WIDTH = 136;

function getSegmentFillColor(status: SegmentStatus, palette: NeoBrutalPalette): string {
  if (status === 'on_time') return palette.emerald;
  if (status === 'little_late') return palette.amber;
  if (status === 'very_late') return palette.crimson;
  return palette.surfaceMuted;
}

function getStopDelayText(stop: RouteStopPoint): string | null {
  if (stop.liveDelayMinutes === null) return null;
  if (stop.liveDelayMinutes <= 0) return 'On time';
  return `${formatDurationMinutes(stop.liveDelayMinutes, { signed: true })} late`;
}

function getStopSummaryText(stop: RouteStopPoint): string {
  return formatMsIst(
    stop.actualOrPredictedArrivalMs ??
      stop.actualOrPredictedDepartureMs ??
      stop.scheduledArrivalMs ??
      stop.scheduledDepartureMs
  );
}

export function UnifiedRouteGauge({
  trip,
  evaluation,
  stations,
  leg1Schedule,
  leg2Schedule,
  leg1Observation,
  leg2Observation,
  leg1Snapshot,
  leg2Snapshot,
  nowMs,
  palette,
  cellPositionOverride = null,
}: UnifiedRouteGaugeProps) {
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const scrollerRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const [viewportWidth, setViewportWidth] = useState(320);
  const [showAllStops, setShowAllStops] = useState(false);
  const [selectedStopId, setSelectedStopId] = useState<string | null>(null);
  const [activeLeg, setActiveLeg] = useState<'leg1' | 'leg2'>('leg1');

  const model = useMemo(
    () =>
      buildUnifiedRouteModel({
        trip,
        evaluation,
        stations,
        leg1Schedule,
        leg2Schedule,
        leg1Observation,
        leg2Observation,
        leg1Snapshot,
        leg2Snapshot,
        showAllStops,
        nowMs,
      }),
    [
      trip,
      evaluation,
      stations,
      leg1Schedule,
      leg2Schedule,
      leg1Observation,
      leg2Observation,
      leg1Snapshot,
      leg2Snapshot,
      showAllStops,
      nowMs,
    ]
  );

  const interchangeAllIdx = model.visibleStops.findIndex((s) => s.leg === 'interchange');
  const displayedStops = useMemo(() => {
    if (interchangeAllIdx === -1) return model.visibleStops;
    if (activeLeg === 'leg1') {
      return model.visibleStops.slice(0, interchangeAllIdx + 1);
    }
    const interStop = model.visibleStops[interchangeAllIdx];
    const nextLeg2Stop = model.visibleStops[interchangeAllIdx + 1];
    const leg2HasOwnLive =
      evaluation.leg2ObservationState !== 'unavailable' ||
      (nextLeg2Stop !== undefined && nextLeg2Stop.liveDelayMinutes !== null);
    const leg2InterDelay = leg2HasOwnLive
      ? (leg2Observation?.delayMinutes ?? nextLeg2Stop?.liveDelayMinutes ?? null)
      : null;
    const leg2InterDepMs =
      leg2InterDelay !== null && interStop.scheduledDepartureMs !== null
        ? interStop.scheduledDepartureMs + leg2InterDelay * 60_000
        : null;
    const leg2StartStop: RouteStopPoint = {
      ...interStop,
      id: `${interStop.id}-leg2-start`,
      roleLabel: 'Change station (Leg 2 departure)',
      scheduledArrivalMs: null,
      actualOrPredictedArrivalMs: null,
      actualOrPredictedDepartureMs: leg2InterDepMs,
      liveDelayMinutes: leg2InterDelay,
      isPredicted: leg2InterDelay !== null,
      dotStatus: getSegmentColor(leg2InterDelay),
    };
    return [leg2StartStop, ...model.visibleStops.slice(interchangeAllIdx + 1)];
  }, [model.visibleStops, interchangeAllIdx, activeLeg, evaluation.leg2ObservationState, leg2Observation]);

  const displayedSegments = useMemo(() => {
    if (interchangeAllIdx === -1) return model.segments;
    return activeLeg === 'leg1'
      ? model.segments.slice(0, interchangeAllIdx)
      : model.segments.slice(interchangeAllIdx);
  }, [model.segments, interchangeAllIdx, activeLeg]);

  const stopCount = displayedStops.length;
  const contentWidth = Math.max(
    viewportWidth,
    stopCount > 1 ? (stopCount - 1) * STOP_STEP_PX + TRACK_SIDE_PAD * 2 : viewportWidth
  );
  const lineWidth = Math.max(80, contentWidth - TRACK_SIDE_PAD * 2);

  const cellMatchedIdx = useMemo(() => {
    if (!cellPositionOverride?.stationCode) return -1;
    const target = cellPositionOverride.stationCode.toUpperCase();
    return displayedStops.findIndex((s) => s.stationCode.toUpperCase() === target);
  }, [cellPositionOverride, displayedStops]);

  const effectiveTrainPercent = useMemo(() => {
    if (cellMatchedIdx !== -1 && stopCount > 1) {
      return (cellMatchedIdx / (stopCount - 1)) * 100;
    }
    if (interchangeAllIdx === -1 || model.visibleStops.length <= 1) return model.trainPercent;
    const interchangePct = (interchangeAllIdx / (model.visibleStops.length - 1)) * 100;
    if (activeLeg === 'leg1') {
      if (model.trainPercent >= interchangePct) return 100;
      return interchangePct > 0 ? (model.trainPercent / interchangePct) * 100 : 0;
    }
    if (model.trainPercent <= interchangePct) return 0;
    const rem = 100 - interchangePct;
    return rem > 0 ? ((model.trainPercent - interchangePct) / rem) * 100 : 100;
  }, [cellMatchedIdx, stopCount, interchangeAllIdx, model.visibleStops.length, model.trainPercent, activeLeg]);

  const effectivePositionLabel = useMemo(() => {
    if (cellMatchedIdx !== -1) {
      const stop = displayedStops[cellMatchedIdx];
      const nextStop = displayedStops[cellMatchedIdx + 1];
      return nextStop
        ? `Between ${stop.stationCode} & ${nextStop.stationCode} (Cell)`
        : `TRAIN AT ${stop.stationCode} (Cell)`;
    }
    return model.positionLabel;
  }, [cellMatchedIdx, displayedStops, model.positionLabel]);

  const trainTargetX = TRACK_SIDE_PAD + (effectiveTrainPercent / 100) * lineWidth;
  const trainX = useSharedValue(trainTargetX);

  useEffect(() => {
    if (reducedMotion) {
      trainX.set(trainTargetX);
    } else {
      trainX.set(
        withTiming(trainTargetX, {
          duration: 320,
          easing: Easing.bezier(0.23, 1, 0.32, 1),
        })
      );
    }
  }, [trainTargetX, reducedMotion, trainX]);

  const trainMarkerAnimStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: trainX.get() - 9 }],
  }));

  useEffect(() => {
    if (contentWidth <= viewportWidth + 4) return;
    const desiredLeft = Math.max(0, trainTargetX - viewportWidth / 2);
    scrollerRef.current?.scrollTo({
      x: desiredLeft,
      animated: !reducedMotion,
    });
  }, [trainTargetX, contentWidth, viewportWidth, reducedMotion, trip.tripId]);

  const selectedStop: RouteStopPoint | null = useMemo(() => {
    if (!selectedStopId) return null;
    return displayedStops.find((s) => s.id === selectedStopId) ?? null;
  }, [displayedStops, selectedStopId]);

  const selectedSegment = useMemo(() => {
    if (!selectedStop) return null;
    return displayedSegments.find((seg) => seg.toStop.id === selectedStop.id) ?? null;
  }, [displayedSegments, selectedStop]);

  const interchangeIndex = displayedStops.findIndex((s) => s.leg === 'interchange');

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: palette.surface,
          borderColor: palette.border,
        },
      ]}
    >
      {/* Gauge Header */}
      <View style={styles.header}>
        <Text style={[styles.headerSummary, { color: palette.ink }]}>
          Worst-case spare time{' '}
          <Text style={styles.headerStrong}>
            {formatDurationMinutes(evaluation.conservativeSlackMinutes)}
          </Text>{' '}
          · alert limit{' '}
          <Text style={styles.headerStrong}>
            {formatDurationMinutes(trip.alertThresholdMinutes)}
          </Text>
        </Text>

        <View style={styles.headerActions}>
          <BrutalBadge
            palette={palette}
            label={effectivePositionLabel}
            tone={model.positionConfirmed || cellMatchedIdx !== -1 ? 'info' : 'neutral'}
            mono
          />
          {model.hasKeyStopReduction && (
            <BrutalButton
              palette={palette}
              label={
                showAllStops
                  ? `Key stops (${model.allStops.filter((s) => s.isKeyStop).length})`
                  : `All stops (${model.allStops.length})`
              }
              variant="toolbar"
              size="sm"
              accessibilityLabel="Toggle between key stops and all stops"
              onPress={() => setShowAllStops((prev) => !prev)}
            />
          )}
        </View>
      </View>

      {/* Leg 1 / Leg 2 Segmented Toggle */}
      <View
        style={[
          styles.legToggleRow,
          { borderColor: palette.border, backgroundColor: palette.surfaceTint },
        ]}
      >
        <Pressable
          accessibilityRole="tab"
          accessibilityState={{ selected: activeLeg === 'leg1' }}
          onPress={() => setActiveLeg('leg1')}
          style={[
            styles.legTabBtn,
            {
              backgroundColor: activeLeg === 'leg1' ? palette.amber : 'transparent',
              borderRightWidth: borderWidths.thin,
              borderRightColor: palette.border,
            },
          ]}
        >
          <Text
            numberOfLines={1}
            style={[
              styles.legTabText,
              { color: activeLeg === 'leg1' ? palette.amberInk : palette.ink },
            ]}
          >
            {`Leg 1 · ${trip.origin} → ${trip.interchange}`}
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="tab"
          accessibilityState={{ selected: activeLeg === 'leg2' }}
          onPress={() => setActiveLeg('leg2')}
          style={[
            styles.legTabBtn,
            {
              backgroundColor: activeLeg === 'leg2' ? palette.amber : 'transparent',
            },
          ]}
        >
          <Text
            numberOfLines={1}
            style={[
              styles.legTabText,
              { color: activeLeg === 'leg2' ? palette.amberInk : palette.ink },
            ]}
          >
            {`Leg 2 · ${trip.interchange} → ${trip.destination}`}
          </Text>
        </Pressable>
      </View>

      {/* Legend */}
      <View style={styles.legendRow} accessibilityLabel="Route segment color legend">
        <View
          style={[
            styles.legendChip,
            { backgroundColor: palette.emerald, borderColor: palette.border },
          ]}
        >
          <Text style={[styles.legendText, { color: palette.emeraldInk }]}>Green: On time</Text>
        </View>
        <View
          style={[
            styles.legendChip,
            { backgroundColor: palette.amber, borderColor: palette.border },
          ]}
        >
          <Text style={[styles.legendText, { color: palette.amberInk }]}>Yellow: 1–30m late</Text>
        </View>
        <View
          style={[
            styles.legendChip,
            { backgroundColor: palette.crimson, borderColor: palette.border },
          ]}
        >
          <Text style={[styles.legendText, { color: palette.crimsonInk }]}>Red: &gt;30m late</Text>
        </View>
        {model.hasUnfetchedStops && (
          <View
            style={[
              styles.legendChip,
              {
                backgroundColor: palette.surfaceMuted,
                borderColor: palette.border,
                borderStyle: 'dashed',
              },
            ]}
          >
            <Text style={[styles.legendText, { color: palette.ink }]}>No live data</Text>
          </View>
        )}
        <View
          style={[
            styles.legendChip,
            { backgroundColor: '#ffffff', borderColor: palette.border },
          ]}
        >
          <Text style={[styles.legendText, { color: '#111111' }]}>■ Train position</Text>
        </View>
      </View>

      {/* Horizontal Scrollable Route Track */}
      <View
        style={[
          styles.trackFrame,
          {
            backgroundColor: palette.surfaceTint,
            borderColor: palette.border,
          },
        ]}
        onLayout={(e) => {
          const w = Math.round(e.nativeEvent.layout.width);
          if (w > 0 && w !== viewportWidth) setViewportWidth(w);
        }}
      >
        <ScrollView
          ref={scrollerRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={[styles.trackScrollContent, { width: contentWidth }]}
          accessibilityLabel={`Route stoppage bar from ${trip.origin} through ${trip.interchange} to ${trip.destination}. ${effectivePositionLabel}.`}
        >
          {/* Fixed 200px 3-Zone Canvas: Top Labels (8..84) | Middle Track (88..112) | Bottom Labels (116..192) */}
          <View style={[styles.trackCanvas, { width: contentWidth }]} pointerEvents="box-none">
            {/* 1. Top Label Zone (even = station + official time; odd = opposite actual time) */}
            <View style={styles.topLabelZone} pointerEvents="box-none">
              {displayedStops.map((stop, idx) => {
                const centerX =
                  stopCount > 1 ? TRACK_SIDE_PAD + (idx / (stopCount - 1)) * lineWidth : TRACK_SIDE_PAD;
                if (idx % 2 !== 0) {
                  const schedFallback = stop.scheduledArrivalMs ?? stop.scheduledDepartureMs;
                  const liveMs =
                    stop.actualOrPredictedArrivalMs ??
                    stop.actualOrPredictedDepartureMs ??
                    (schedFallback !== null && stop.liveDelayMinutes !== null
                      ? schedFallback + stop.liveDelayMinutes * 60_000
                      : null);
                  const delayTxt = getStopDelayText(stop);
                  if (liveMs === null && !delayTxt) return null;
                  const isEst = stop.isPredicted || !model.positionConfirmed;
                  return (
                    <View
                      key={`top-live-${stop.id}`}
                      pointerEvents="none"
                      style={[styles.topLabelSlot, { left: centerX - LABEL_CARD_WIDTH / 2 }]}
                    >
                      <View
                        style={[
                          styles.oppositePill,
                          {
                            backgroundColor: palette.surface,
                            borderColor: palette.border,
                            borderStyle: isEst ? 'dashed' : 'solid',
                          },
                        ]}
                      >
                        <Text numberOfLines={1} style={[styles.oppositeTime, { color: palette.ink }]}>
                          {liveMs !== null
                            ? `${isEst ? 'EST ~' : 'Live '}${formatMsIst(liveMs)}`
                            : isEst
                              ? 'EST'
                              : 'Live'}
                        </Text>
                        {Boolean(delayTxt) && (
                          <Text
                            numberOfLines={1}
                            style={[
                              styles.oppositeDelay,
                              { color: getSegmentFillColor(stop.dotStatus.status, palette) },
                            ]}
                          >
                            {delayTxt}
                          </Text>
                        )}
                      </View>
                    </View>
                  );
                }
                const isSelected = selectedStop?.id === stop.id;
                const officialTime = formatMsIst(
                  stop.scheduledArrivalMs ?? stop.scheduledDepartureMs
                );
                return (
                  <View
                    key={`top-${stop.id}`}
                    pointerEvents="box-none"
                    style={[styles.topLabelSlot, { left: centerX - LABEL_CARD_WIDTH / 2 }]}
                  >
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${stop.stationCode} ${stop.stationName}, ${stop.dotStatus.label}. Tap for details.`}
                      hitSlop={6}
                      onPress={() => setSelectedStopId((curr) => (curr === stop.id ? null : stop.id))}
                      style={[
                        styles.stopLabelCard,
                        {
                          backgroundColor: isSelected ? palette.amber : palette.surface,
                          borderColor: palette.border,
                        },
                      ]}
                    >
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.stopLabelCode,
                          { color: isSelected ? '#111111' : palette.ink },
                        ]}
                      >
                        {stop.stationCode}
                        {stop.leg === 'interchange' ? ' ⇄' : ''}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.stopLabelName,
                          { color: isSelected ? '#111111' : palette.muted },
                        ]}
                      >
                        {stop.stationName}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.stopLabelTime,
                          { color: isSelected ? '#111111' : palette.muted },
                        ]}
                      >
                        {officialTime ? `SCH ${officialTime}` : 'Pass'}
                        {stop.haltMinutes ? ` · ${stop.haltMinutes}m` : ''}
                      </Text>
                    </Pressable>
                    <View
                      pointerEvents="none"
                      style={[styles.connectorTick, { backgroundColor: palette.border }]}
                    />
                  </View>
                );
              })}
            </View>

            {/* 2. Middle Track Zone (strictly reserved for track, dots, train marker) */}
            <View style={styles.middleTrackZone} pointerEvents="box-none">
              <View
                style={[
                  styles.trackBar,
                  {
                    left: TRACK_SIDE_PAD,
                    width: lineWidth,
                    borderColor: palette.border,
                    backgroundColor: palette.surfaceMuted,
                  },
                ]}
              >
                {displayedSegments.map((seg, segIdx) => {
                  const segColor = getSegmentFillColor(seg.colorInfo.status, palette);
                  const isUpcomingByCell =
                    cellMatchedIdx !== -1 ? segIdx >= cellMatchedIdx : seg.isUpcoming;
                  return (
                    <View
                      key={seg.id}
                      style={[
                        styles.segmentBlock,
                        {
                          backgroundColor: segColor,
                          opacity: isUpcomingByCell ? 0.78 : 1,
                          borderRightWidth: segIdx < displayedSegments.length - 1 ? 1.5 : 0,
                          borderRightColor: palette.border,
                        },
                        seg.colorInfo.status === 'no_data' && styles.segmentNoData,
                      ]}
                    >
                      {seg.colorInfo.status === 'no_data' && (
                        <View style={styles.stripeRow} pointerEvents="none">
                          <View style={styles.stripeBar} />
                          <View style={styles.stripeBar} />
                          <View style={styles.stripeBar} />
                          <View style={styles.stripeBar} />
                        </View>
                      )}
                    </View>
                  );
                })}
              </View>

              {interchangeIndex !== -1 && stopCount > 1 && (
                <View
                  pointerEvents="none"
                  style={[
                    styles.interchangePin,
                    {
                      left:
                        TRACK_SIDE_PAD + (interchangeIndex / (stopCount - 1)) * lineWidth - 1.5,
                      backgroundColor: palette.ink,
                    },
                  ]}
                />
              )}

              {displayedStops.map((stop, idx) => {
                const centerX =
                  stopCount > 1 ? TRACK_SIDE_PAD + (idx / (stopCount - 1)) * lineWidth : TRACK_SIDE_PAD;
                const isMajor = idx === 0 || idx === stopCount - 1 || stop.leg === 'interchange';
                const dotSize = isMajor ? 20 : 14;
                const dotBorder = getSegmentFillColor(stop.dotStatus.status, palette);

                return (
                  <Pressable
                    key={`dot-${stop.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={`${stop.stationCode} ${stop.stationName}, ${stop.dotStatus.label}. Tap for stop details.`}
                    hitSlop={10}
                    onPress={() => setSelectedStopId((curr) => (curr === stop.id ? null : stop.id))}
                    style={[
                      styles.dotTouchArea,
                      { left: centerX - 22 },
                    ]}
                  >
                    <View
                      style={[
                        styles.stationDot,
                        {
                          width: dotSize,
                          height: dotSize,
                          borderRadius: dotSize / 2,
                          borderColor:
                            stop.dotStatus.status === 'no_data' ? palette.border : dotBorder,
                          backgroundColor: '#ffffff',
                        },
                      ]}
                    />
                  </Pressable>
                );
              })}

              <Animated.View
                pointerEvents="none"
                accessibilityLabel={`Train marker: ${effectivePositionLabel}`}
                style={[styles.trainMarkerOuter, trainMarkerAnimStyle]}
              >
                <View style={styles.trainMarkerShadow} />
                <View style={styles.trainMarkerSquare} />
              </Animated.View>
            </View>

            {/* 3. Bottom Label Zone (odd = station + official time; even = opposite actual time) */}
            <View style={styles.bottomLabelZone} pointerEvents="box-none">
              {displayedStops.map((stop, idx) => {
                const centerX =
                  stopCount > 1 ? TRACK_SIDE_PAD + (idx / (stopCount - 1)) * lineWidth : TRACK_SIDE_PAD;
                if (idx % 2 === 0) {
                  const schedFallback = stop.scheduledArrivalMs ?? stop.scheduledDepartureMs;
                  const liveMs =
                    stop.actualOrPredictedArrivalMs ??
                    stop.actualOrPredictedDepartureMs ??
                    (schedFallback !== null && stop.liveDelayMinutes !== null
                      ? schedFallback + stop.liveDelayMinutes * 60_000
                      : null);
                  const delayTxt = getStopDelayText(stop);
                  if (liveMs === null && !delayTxt) return null;
                  const isEst = stop.isPredicted || !model.positionConfirmed;
                  return (
                    <View
                      key={`bot-live-${stop.id}`}
                      pointerEvents="none"
                      style={[styles.bottomLabelSlot, { left: centerX - LABEL_CARD_WIDTH / 2 }]}
                    >
                      <View
                        style={[
                          styles.oppositePill,
                          {
                            backgroundColor: palette.surface,
                            borderColor: palette.border,
                            borderStyle: isEst ? 'dashed' : 'solid',
                          },
                        ]}
                      >
                        <Text numberOfLines={1} style={[styles.oppositeTime, { color: palette.ink }]}>
                          {liveMs !== null
                            ? `${isEst ? 'EST ~' : 'Live '}${formatMsIst(liveMs)}`
                            : isEst
                              ? 'EST'
                              : 'Live'}
                        </Text>
                        {Boolean(delayTxt) && (
                          <Text
                            numberOfLines={1}
                            style={[
                              styles.oppositeDelay,
                              { color: getSegmentFillColor(stop.dotStatus.status, palette) },
                            ]}
                          >
                            {delayTxt}
                          </Text>
                        )}
                      </View>
                    </View>
                  );
                }
                const isSelected = selectedStop?.id === stop.id;
                const officialTime = formatMsIst(
                  stop.scheduledArrivalMs ?? stop.scheduledDepartureMs
                );
                return (
                  <View
                    key={`bot-${stop.id}`}
                    pointerEvents="box-none"
                    style={[styles.bottomLabelSlot, { left: centerX - LABEL_CARD_WIDTH / 2 }]}
                  >
                    <View
                      pointerEvents="none"
                      style={[styles.connectorTick, { backgroundColor: palette.border }]}
                    />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${stop.stationCode} ${stop.stationName}, ${stop.dotStatus.label}. Tap for details.`}
                      hitSlop={6}
                      onPress={() => setSelectedStopId((curr) => (curr === stop.id ? null : stop.id))}
                      style={[
                        styles.stopLabelCard,
                        {
                          backgroundColor: isSelected ? palette.amber : palette.surface,
                          borderColor: palette.border,
                        },
                      ]}
                    >
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.stopLabelCode,
                          { color: isSelected ? '#111111' : palette.ink },
                        ]}
                      >
                        {stop.stationCode}
                        {stop.leg === 'interchange' ? ' ⇄' : ''}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.stopLabelName,
                          { color: isSelected ? '#111111' : palette.muted },
                        ]}
                      >
                        {stop.stationName}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.stopLabelTime,
                          { color: isSelected ? '#111111' : palette.muted },
                        ]}
                      >
                        {officialTime ? `SCH ${officialTime}` : 'Pass'}
                        {stop.haltMinutes ? ` · ${stop.haltMinutes}m` : ''}
                      </Text>
                    </Pressable>
                  </View>
                );
              })}
            </View>
          </View>
        </ScrollView>
      </View>

      {/* Footnote */}
      <View style={styles.footnotes}>
        <Text style={[styles.footnoteText, { color: palette.muted }]}>
          Tap any station dot or label to inspect arrival, departure, extra delay, halt, and platform.
        </Text>
        {!model.hasFetchedApiStops && (
          <Text style={[styles.footnoteText, { color: palette.muted }]}>
            Showing start & destination until live stop updates arrive.
          </Text>
        )}
      </View>

      {/* Compact Neo-Brutalist Stop Detail Modal */}
      <Modal
        visible={selectedStop !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setSelectedStopId(null)}
      >
        <View style={styles.detailBackdrop}>
          {selectedStop && (
            <View
              style={[
                styles.detailSheetOuter,
                { marginBottom: insets.bottom + spacing.md },
              ]}
            >
              <View
                pointerEvents="none"
                style={[
                  styles.detailShadow,
                  { backgroundColor: palette.shadow },
                ]}
              />
              <View
                style={[
                  styles.detailSheet,
                  {
                    backgroundColor: palette.surface,
                    borderColor: palette.border,
                  },
                ]}
              >
                <View style={styles.detailHead}>
                  <View style={styles.detailTitleWrap}>
                    <Text selectable style={[styles.detailCode, { color: palette.ink }]}>
                      {selectedStop.stationCode} — {selectedStop.stationName}
                    </Text>
                    <Text style={[styles.detailRole, { color: palette.muted }]}>
                      {selectedStop.roleLabel}
                    </Text>
                  </View>
                  <BrutalBadge
                    palette={palette}
                    label={selectedStop.dotStatus.label}
                    tone={
                      selectedStop.dotStatus.status === 'on_time'
                        ? 'safe'
                        : selectedStop.dotStatus.status === 'little_late'
                          ? 'warn'
                          : selectedStop.dotStatus.status === 'very_late'
                            ? 'danger'
                            : 'neutral'
                    }
                  />
                </View>

                <View style={styles.detailGrid}>
                  <View
                    style={[
                      styles.detailMetric,
                      { backgroundColor: palette.surfaceTint, borderColor: palette.border },
                    ]}
                  >
                    <Text style={[styles.detailK, { color: palette.muted }]}>Scheduled</Text>
                    <Text selectable style={[styles.detailV, { color: palette.ink }]}>
                      {selectedStop.scheduledArrivalMs
                        ? formatIstTime(new Date(selectedStop.scheduledArrivalMs).toISOString())
                        : selectedStop.scheduledDepartureMs
                          ? formatIstTime(new Date(selectedStop.scheduledDepartureMs).toISOString())
                          : '—'}
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.detailMetric,
                      { backgroundColor: palette.surfaceTint, borderColor: palette.border },
                    ]}
                  >
                    <Text style={[styles.detailK, { color: palette.muted }]}>Live / Predicted</Text>
                    <Text selectable style={[styles.detailV, { color: palette.ink }]}>
                      {selectedStop.actualOrPredictedArrivalMs
                        ? formatIstTime(
                            new Date(selectedStop.actualOrPredictedArrivalMs).toISOString()
                          )
                        : selectedStop.actualOrPredictedDepartureMs
                          ? formatIstTime(
                              new Date(selectedStop.actualOrPredictedDepartureMs).toISOString()
                            )
                          : 'Unavailable'}
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.detailMetric,
                      { backgroundColor: palette.surfaceTint, borderColor: palette.border },
                    ]}
                  >
                    <Text style={[styles.detailK, { color: palette.muted }]}>Segment extra time</Text>
                    <Text selectable style={[styles.detailV, { color: palette.ink }]}>
                      {selectedSegment && selectedSegment.extraMinutes !== null
                        ? formatDurationMinutes(selectedSegment.extraMinutes, { signed: true })
                        : selectedStop.liveDelayMinutes !== null
                          ? formatDurationMinutes(selectedStop.liveDelayMinutes, { signed: true })
                          : '—'}
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.detailMetric,
                      { backgroundColor: palette.surfaceTint, borderColor: palette.border },
                    ]}
                  >
                    <Text style={[styles.detailK, { color: palette.muted }]}>Halt &amp; Platform</Text>
                    <Text selectable style={[styles.detailV, { color: palette.ink }]}>
                      {selectedStop.haltMinutes ? `${selectedStop.haltMinutes}m halt` : 'Pass/Terminal'} · PF{' '}
                      {selectedStop.platform ?? 'TBD'}
                    </Text>
                  </View>
                </View>

                <Text selectable style={[styles.detailSource, { color: palette.muted }]}>
                  Source: {selectedStop.sourceNote}
                </Text>

                <BrutalButton
                  palette={palette}
                  label="Done"
                  variant="primary"
                  size="md"
                  accessibilityLabel="Close station detail sheet"
                  onPress={() => setSelectedStopId(null)}
                />
              </View>
            </View>
          )}
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderWidth: borderWidths.control,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: spacing.md,
  },
  header: {
    gap: spacing.sm,
  },
  headerSummary: {
    ...typography.bodyMedium,
    fontSize: 13,
  },
  headerStrong: {
    fontFamily: fonts.monoBold,
    fontVariant: ['tabular-nums'],
  },
  headerActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
  },
  legendRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  legendChip: {
    borderWidth: 1.5,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
  },
  legendText: {
    fontFamily: fonts.sansBold,
    fontSize: 11,
  },
  trackFrame: {
    borderWidth: borderWidths.thin,
    borderRadius: radius.md,
    overflow: 'hidden',
  },
  trackScrollContent: {
    height: 200,
  },
  trackCanvas: {
    position: 'relative',
    height: 200,
  },
  topLabelZone: {
    position: 'absolute',
    top: 8,
    left: 0,
    right: 0,
    height: 76,
    zIndex: 1,
  },
  topLabelSlot: {
    position: 'absolute',
    width: LABEL_CARD_WIDTH,
    height: 76,
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  middleTrackZone: {
    position: 'absolute',
    top: 88,
    left: 0,
    right: 0,
    height: 24,
    justifyContent: 'center',
    zIndex: 2,
  },
  bottomLabelZone: {
    position: 'absolute',
    top: 116,
    left: 0,
    right: 0,
    height: 76,
    zIndex: 1,
  },
  bottomLabelSlot: {
    position: 'absolute',
    width: LABEL_CARD_WIDTH,
    height: 76,
    justifyContent: 'flex-start',
    alignItems: 'center',
  },
  connectorTick: {
    width: 2,
    height: 10,
  },
  oppositePill: {
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderRadius: radius.sm,
    paddingHorizontal: 6,
    paddingVertical: 3,
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: 4,
    maxWidth: LABEL_CARD_WIDTH,
  },
  oppositeTime: {
    fontFamily: fonts.monoBold,
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  oppositeDelay: {
    fontFamily: fonts.monoBold,
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  stopLabelCard: {
    width: LABEL_CARD_WIDTH,
    height: 60,
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderWidth: 1.5,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopLabelCode: {
    fontFamily: fonts.monoBold,
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  stopLabelName: {
    fontFamily: fonts.sansMedium,
    fontSize: 10,
  },
  stopLabelTime: {
    fontFamily: fonts.monoRegular,
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  trackBar: {
    position: 'absolute',
    top: 4,
    height: 16,
    borderWidth: 2,
    borderRadius: radius.sm,
    flexDirection: 'row',
    overflow: 'hidden',
    zIndex: 1,
  },
  segmentBlock: {
    flex: 1,
    height: '100%',
  },
  segmentNoData: {
    opacity: 0.78,
  },
  stripeRow: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    flexDirection: 'row',
    justifyContent: 'space-evenly',
    alignItems: 'center',
  },
  stripeBar: {
    width: 3,
    height: '140%',
    backgroundColor: 'rgba(255, 255, 255, 0.55)',
    transform: [{ rotate: '25deg' }],
  },
  legToggleRow: {
    flexDirection: 'row',
    borderWidth: borderWidths.control,
    borderRadius: radius.sm,
    overflow: 'hidden',
  },
  legTabBtn: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  legTabText: {
    ...typography.label,
    fontSize: 11,
  },
  interchangePin: {
    position: 'absolute',
    width: 3,
    height: 32,
    top: -4,
    zIndex: 1,
  },
  dotTouchArea: {
    position: 'absolute',
    width: 44,
    height: 44,
    top: -10,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2,
  },
  stationDot: {
    borderWidth: 3,
  },
  trainMarkerOuter: {
    position: 'absolute',
    left: 0,
    top: 3,
    width: 18,
    height: 18,
    zIndex: 3,
  },
  trainMarkerShadow: {
    position: 'absolute',
    top: 2,
    left: 2,
    width: 18,
    height: 18,
    backgroundColor: '#111111',
    borderRadius: 2,
  },
  trainMarkerSquare: {
    width: 18,
    height: 18,
    backgroundColor: '#ffffff',
    borderWidth: 2.5,
    borderColor: '#111111',
    borderRadius: 2,
  },
  footnotes: {
    gap: 4,
  },
  footnoteText: {
    ...typography.caption,
    fontSize: 11,
  },
  detailBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(17, 17, 17, 0.56)',
    justifyContent: 'flex-end',
    padding: spacing.md,
  },
  detailSheetOuter: {
    position: 'relative',
    marginRight: shadowOffsets.card,
  },
  detailShadow: {
    position: 'absolute',
    top: shadowOffsets.card,
    left: shadowOffsets.card,
    right: -shadowOffsets.card,
    bottom: -shadowOffsets.card,
    borderRadius: radius.md,
  },
  detailSheet: {
    borderWidth: borderWidths.card,
    borderRadius: radius.md,
    padding: spacing.lg,
    gap: spacing.md,
  },
  detailHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  detailTitleWrap: {
    flex: 1,
    gap: 2,
  },
  detailCode: {
    ...typography.titleLG,
  },
  detailRole: {
    ...typography.caption,
  },
  detailGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  detailMetric: {
    width: '48%',
    padding: spacing.sm,
    borderWidth: 1.5,
    borderRadius: radius.sm,
    gap: 2,
  },
  detailK: {
    ...typography.label,
    fontSize: 10,
    textTransform: 'uppercase',
  },
  detailV: {
    ...typography.monoBold,
    fontSize: 12,
  },
  detailSource: {
    ...typography.mono,
    fontSize: 11,
  },
});
