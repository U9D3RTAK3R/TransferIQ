import { useEffect, useMemo, useRef, useState } from 'react';

export interface StationOption {
  code: string;
  name: string;
}

interface StationComboboxProps {
  id: string;
  label: string;
  value: string;
  stations: StationOption[];
  invalid?: boolean;
  placeholder?: string;
  onChange: (stationCode: string) => void;
}

const MAX_RENDERED_OPTIONS = 120;

export function StationCombobox({
  id,
  label,
  value,
  stations,
  invalid = false,
  placeholder = 'Type station code or name',
  onChange,
}: StationComboboxProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const selectedStation = useMemo(
    () => stations.find((s) => s.code === value),
    [stations, value]
  );

  const displayValue = selectedStation ? `${selectedStation.code} — ${selectedStation.name}` : value;

  const { visibleOptions, totalMatches } = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return {
        visibleOptions: stations.slice(0, MAX_RENDERED_OPTIONS),
        totalMatches: stations.length,
      };
    }

    const codePrefix: StationOption[] = [];
    const codeContains: StationOption[] = [];
    const nameContains: StationOption[] = [];

    for (const st of stations) {
      const codeLower = st.code.toLowerCase();
      const nameLower = st.name.toLowerCase();
      if (codeLower.startsWith(q)) {
        codePrefix.push(st);
      } else if (codeLower.includes(q)) {
        codeContains.push(st);
      } else if (nameLower.includes(q)) {
        nameContains.push(st);
      }
    }

    const combined = [...codePrefix, ...codeContains, ...nameContains];
    return {
      visibleOptions: combined.slice(0, MAX_RENDERED_OPTIONS),
      totalMatches: combined.length,
    };
  }, [stations, searchQuery]);

  const commitTypedOrSelect = (code: string) => {
    onChange(code);
    setSearchQuery('');
    setIsOpen(false);
  };

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        const trimmed = searchQuery.trim().toUpperCase();
        if (trimmed) {
          const exact = stations.find((s) => s.code.toUpperCase() === trimmed);
          if (exact) onChange(exact.code);
        }
        setSearchQuery('');
        setIsOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSearchQuery('');
        setIsOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, searchQuery, stations, onChange]);

  const listboxId = `${id}-listbox`;

  return (
    <div className="station-combobox" ref={containerRef}>
      <label htmlFor={id}>{label}</label>
      <div className="station-input-wrap">
        <input
          id={id}
          type="text"
          role="combobox"
          autoComplete="off"
          aria-expanded={isOpen}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-invalid={invalid}
          value={isOpen ? searchQuery : displayValue}
          placeholder={isOpen ? displayValue : placeholder}
          onFocus={() => {
            setSearchQuery('');
            setIsOpen(true);
          }}
          onClick={() => {
            if (!isOpen) {
              setSearchQuery('');
              setIsOpen(true);
            }
          }}
          onChange={(e) => {
            const next = e.target.value;
            setSearchQuery(next);
            if (!isOpen) setIsOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              const trimmed = searchQuery.trim().toUpperCase();
              const exact = stations.find((s) => s.code.toUpperCase() === trimmed);
              if (exact) {
                commitTypedOrSelect(exact.code);
              } else if (visibleOptions.length > 0) {
                commitTypedOrSelect(visibleOptions[0].code);
              }
            }
          }}
        />
        <button
          type="button"
          className="station-toggle-btn"
          aria-label={`Toggle ${label} station list`}
          tabIndex={-1}
          onClick={() => {
            setSearchQuery('');
            setIsOpen((prev) => !prev);
          }}
        >
          {isOpen ? '▲' : '▼'}
        </button>
      </div>

      {isOpen && (
        <div
          id={listboxId}
          className="station-dropdown"
          role="listbox"
          aria-label={`${label} stations`}
        >
          {visibleOptions.length === 0 ? (
            <div className="station-empty-note">
              No station matches &ldquo;{searchQuery.trim()}&rdquo;.
            </div>
          ) : (
            visibleOptions.map((st) => (
              <button
                type="button"
                key={st.code}
                role="option"
                aria-selected={st.code === value}
                className={st.code === value ? 'station-option is-selected' : 'station-option'}
                onMouseDown={(e) => {
                  // Prevent blur race before click commits selection
                  e.preventDefault();
                }}
                onClick={() => commitTypedOrSelect(st.code)}
              >
                <span className="station-option-code">{st.code}</span>
                <span className="station-option-name">{st.name}</span>
              </button>
            ))
          )}
          {totalMatches > MAX_RENDERED_OPTIONS && (
            <div className="station-count-hint tabular-nums">
              Showing {MAX_RENDERED_OPTIONS} of {totalMatches.toLocaleString()} matches — keep typing to narrow
            </div>
          )}
        </div>
      )}
    </div>
  );
}
