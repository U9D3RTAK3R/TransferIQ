import { Platform } from 'react-native';

export function isLocalLoopbackUrl(url: string): boolean {
  const lower = url.trim().toLowerCase();
  return (
    lower.includes('://localhost') ||
    lower.includes('://127.0.0.1') ||
    lower.includes('://10.0.2.2')
  );
}

const RAW_API_BASE_URL = (
  process.env.EXPO_PUBLIC_API_BASE_URL ??
  process.env.EXPO_PUBLIC_API_URL ??
  ''
)
  .trim()
  .replace(/\/+$/, '');

// In standalone/production native APKs, never default to localhost / 10.0.2.2
const IS_NATIVE_PROD =
  typeof __DEV__ !== 'undefined' && !__DEV__ && Platform.OS !== 'web';

export const API_BASE_URL =
  IS_NATIVE_PROD && isLocalLoopbackUrl(RAW_API_BASE_URL) ? '' : RAW_API_BASE_URL;

export function getApiBaseUrl(): string {
  return API_BASE_URL;
}

export function isServerConfigured(): boolean {
  return API_BASE_URL.length > 0;
}

export function buildApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  if (!API_BASE_URL) return normalizedPath;
  if (API_BASE_URL.endsWith('/api') && normalizedPath.startsWith('/api/')) {
    return `${API_BASE_URL}${normalizedPath.slice(4)}`;
  }
  if (!isLocalLoopbackUrl(API_BASE_URL) && !API_BASE_URL.endsWith('/api') && normalizedPath.startsWith('/api/')) {
    return `${API_BASE_URL}${normalizedPath.slice(4)}`;
  }
  return `${API_BASE_URL}${normalizedPath}`;
}
