import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { loadPersistedTheme, savePersistedTheme } from '../services/live-api-client';
import { palettes, type NeoBrutalPalette, type ThemeMode } from './tokens';

interface ThemeContextValue {
  theme: ThemeMode;
  palette: NeoBrutalPalette;
  isHydrated: boolean;
  setTheme: (next: ThemeMode) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemeMode>('light');
  const [isHydrated, setIsHydrated] = useState(false);

  useEffect(() => {
    let active = true;
    void loadPersistedTheme().then((saved) => {
      if (!active) return;
      if (saved === 'dark' || saved === 'light') {
        setThemeState(saved);
      }
      setIsHydrated(true);
    });
    return () => {
      active = false;
    };
  }, []);

  const setTheme = useCallback((next: ThemeMode) => {
    setThemeState(next);
    void savePersistedTheme(next);
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((curr) => {
      const next: ThemeMode = curr === 'light' ? 'dark' : 'light';
      void savePersistedTheme(next);
      return next;
    });
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme,
      palette: palettes[theme],
      isHydrated,
      setTheme,
      toggleTheme,
    }),
    [theme, isHydrated, setTheme, toggleTheme]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used inside ThemeProvider');
  }
  return ctx;
}
