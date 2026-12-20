import type { TextStyle } from 'react-native';

export type ThemeMode = 'light' | 'dark';

export interface NeoBrutalPalette {
  bg: string;
  dot: string;
  surface: string;
  surfaceTint: string;
  surfaceMuted: string;
  ink: string;
  muted: string;
  border: string;
  shadow: string;
  focusRing: string;

  // Signal palette (all >= 4.5:1 contrast with paired ink)
  amber: string;
  amberInk: string;
  amberSoft: string;
  emerald: string;
  emeraldInk: string;
  emeraldSoft: string;
  crimson: string;
  crimsonToast: string;
  crimsonInk: string;
  crimsonSoft: string;
  cobalt: string;
  cobaltInk: string;
  skySoft: string;
  lavenderSoft: string;
  neutralSoft: string;
  magenta: string;
  mint: string;
}

export const palettes: Record<ThemeMode, NeoBrutalPalette> = {
  light: {
    bg: '#f7f5ee',
    dot: 'rgba(17, 17, 17, 0.14)',
    surface: '#ffffff',
    surfaceTint: '#f1eadc',
    surfaceMuted: '#ebe3d2',
    ink: '#111111',
    muted: '#404040',
    border: '#111111',
    shadow: '#111111',
    focusRing: '#1d4ed8',

    amber: '#ffe500',
    amberInk: '#111111',
    amberSoft: '#fef3c7',
    emerald: '#4ade80',
    emeraldInk: '#111111',
    emeraldSoft: '#dcfce7',
    crimson: '#dc2626',
    crimsonToast: '#ef233c',
    crimsonInk: '#ffffff',
    crimsonSoft: '#fecaca',
    cobalt: '#0369a1',
    cobaltInk: '#ffffff',
    skySoft: '#bae6fd',
    lavenderSoft: '#ddd6fe',
    neutralSoft: '#e7e0d2',
    magenta: '#f51ad8',
    mint: '#52d6c4',
  },
  dark: {
    bg: '#121212',
    dot: 'rgba(245, 245, 245, 0.09)',
    surface: '#1e1e1e',
    surfaceTint: '#262626',
    surfaceMuted: '#323232',
    ink: '#f5f5f5',
    muted: '#cbd5e1',
    border: '#f5f5f5',
    shadow: '#000000',
    focusRing: '#38bdf8',

    amber: '#fbbf24',
    amberInk: '#111111',
    amberSoft: '#422006',
    emerald: '#4ade80',
    emeraldInk: '#111111',
    emeraldSoft: '#052e16',
    crimson: '#dc2626',
    crimsonToast: '#dc2626',
    crimsonInk: '#ffffff',
    crimsonSoft: '#450a0a',
    cobalt: '#38bdf8',
    cobaltInk: '#111111',
    skySoft: '#082f49',
    lavenderSoft: '#2e1065',
    neutralSoft: '#262626',
    magenta: '#f51ad8',
    mint: '#52d6c4',
  },
};

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
} as const;

export const radius = {
  xs: 2,
  sm: 4,
  md: 6,
  toast: 11,
  pill: 999,
} as const;

export const borderWidths = {
  thin: 2,
  control: 2.5,
  card: 3,
} as const;

export const shadowOffsets = {
  xs: 2,
  sm: 3,
  md: 4,
  card: 5,
} as const;

export const fonts = {
  displayBold: 'Archivo_700Bold',
  displayExtraBold: 'Archivo_800ExtraBold',
  sansRegular: 'SpaceGrotesk_400Regular',
  sansMedium: 'SpaceGrotesk_500Medium',
  sansSemiBold: 'SpaceGrotesk_600SemiBold',
  sansBold: 'SpaceGrotesk_700Bold',
  monoRegular: 'FiraCode_400Regular',
  monoSemiBold: 'FiraCode_600SemiBold',
  monoBold: 'FiraCode_700Bold',
} as const;

export const typography = {
  heroNumber: {
    fontFamily: fonts.monoBold,
    fontSize: 40,
    lineHeight: 44,
    letterSpacing: -1,
    fontVariant: ['tabular-nums'],
  },
  titleXL: {
    fontFamily: fonts.displayExtraBold,
    fontSize: 22,
    lineHeight: 26,
    letterSpacing: -0.5,
  },
  titleLG: {
    fontFamily: fonts.displayBold,
    fontSize: 17,
    lineHeight: 22,
    letterSpacing: -0.3,
  },
  headline: {
    fontFamily: fonts.sansBold,
    fontSize: 15,
    lineHeight: 20,
  },
  body: {
    fontFamily: fonts.sansRegular,
    fontSize: 15,
    lineHeight: 21,
  },
  bodyMedium: {
    fontFamily: fonts.sansMedium,
    fontSize: 14,
    lineHeight: 20,
  },
  label: {
    fontFamily: fonts.sansBold,
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.4,
  },
  mono: {
    fontFamily: fonts.monoRegular,
    fontSize: 13,
    lineHeight: 18,
    fontVariant: ['tabular-nums'],
  },
  monoBold: {
    fontFamily: fonts.monoBold,
    fontSize: 13,
    lineHeight: 18,
    fontVariant: ['tabular-nums'],
  },
  caption: {
    fontFamily: fonts.sansMedium,
    fontSize: 12,
    lineHeight: 16,
  },
} as const satisfies Record<string, TextStyle>;

export const motionDurations = {
  pressMs: 110,
  toastMs: 180,
  shakeMs: 520,
  redFlashMs: 1500,
} as const;
