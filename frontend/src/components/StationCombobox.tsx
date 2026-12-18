import { useEffect, useMemo, useRef, useState } from 'react';

export interface ComboboxOption {
  code: string;
  name: string;
}

export type StationOption = ComboboxOption;

interface SearchableComboboxProps {
  id: string;
  label: string;
  value: string;
  options: ComboboxOption[];
  disabled?: boolean;
  invalid?: boolean;
  placeholder?: string;
  itemNoun?: string;
  onChange: (code: string) => void;
}

const MAX_RENDERED_OPTIONS = 120;

export function SearchableCombobox({
  id,
  label,
  value,
  options,
  disabled = false,
  invalid = false,
  placeholder = 'Type code or name',
  itemNoun = 'option',
  onChange,
}: SearchableComboboxProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(-1);

  const selectedOption = useMemo(
    () => options.find((o) => o.code === value),
    [options, value]
  );

  const displayValue = selectedOption ? `${selectedOption.code} — ${selectedOption.name}` : value;

  const { visibleOptions, totalMatches } = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return {
        visibleOptions: options.slice(0, MAX_RENDERED_OPTIONS),
        totalMatches: options.length,
      };
    }

    const codePrefix: ComboboxOption[] = [];
    const codeContains: ComboboxOption[] = [];
    const nameContains: ComboboxOption[] = [];

    for (const opt of options) {
      const codeLower = opt.code.toLowerCase();
      const nameLower = opt.name.toLowerCase();
      if (codeLower.startsWith(q)) {
        codePrefix.push(opt);
      } else if (codeLower.includes(q)) {
        codeContains.push(opt);
      } else if (nameLower.includes(q)) {
        nameContains.push(opt);
      }
    }

    const combined = [...codePrefix, ...codeContains, ...nameContains];
    return {
      visibleOptions: combined.slice(0, MAX_RENDERED_OPTIONS),
      totalMatches: combined.length,
    };
  }, [options, searchQuery]);

  const openDropdown = (preserveSearch = false) => {
    if (disabled) return;
    if (!preserveSearch) {
      setSearchQuery('');
    }
    const baseList = preserveSearch ? visibleOptions : options.slice(0, MAX_RENDERED_OPTIONS);
    const currentIdx = value ? baseList.findIndex((o) => o.code === value) : -1;
    setHighlightedIndex(currentIdx);
    setIsOpen(true);
  };

  const commitTypedOrSelect = (code: string) => {
    onChange(code);
    setSearchQuery('');
    setHighlightedIndex(-1);
    setIsOpen(false);
  };

  useEffect(() => {
    if (disabled && isOpen) {
      setIsOpen(false);
      setSearchQuery('');
      setHighlightedIndex(-1);
    }
  }, [disabled, isOpen]);

  useEffect(() => {
    if (!isOpen || highlightedIndex < 0) return;
    const activeEl = optionRefs.current[highlightedIndex];
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [isOpen, highlightedIndex]);

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        const trimmed = searchQuery.trim().toUpperCase();
        if (trimmed) {
          const exact = options.find((o) => o.code.toUpperCase() === trimmed);
          if (exact) onChange(exact.code);
        }
        setSearchQuery('');
        setHighlightedIndex(-1);
        setIsOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSearchQuery('');
        setHighlightedIndex(-1);
        setIsOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, searchQuery, options, onChange]);

  const listboxId = `${id}-listbox`;
  const activeOptionId =
    isOpen && highlightedIndex >= 0 && visibleOptions[highlightedIndex]
      ? `${id}-opt-${highlightedIndex}`
      : undefined;

  return (
    <div className="station-combobox" ref={containerRef}>
      <label htmlFor={id}>{label}</label>
      <div className="station-input-wrap">
        <input
          ref={inputRef}
          id={id}
          type="text"
          role="combobox"
          autoComplete="off"
          disabled={disabled}
          aria-expanded={isOpen}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={activeOptionId}
          aria-invalid={invalid}
          value={isOpen ? searchQuery : displayValue}
          placeholder={isOpen && displayValue ? displayValue : placeholder}
          onFocus={() => {
            if (!isOpen) openDropdown(false);
          }}
          onClick={() => {
            if (!isOpen) openDropdown(false);
          }}
          onChange={(e) => {
            const next = e.target.value;
            setSearchQuery(next);
            setHighlightedIndex(next.trim() ? 0 : -1);
            if (!isOpen) setIsOpen(true);
          }}
          onKeyDown={(e) => {
            if (disabled) return;

            if (e.key === 'ArrowDown') {
              e.preventDefault();
              if (!isOpen) {
                openDropdown(false);
                if (options.length > 0 && !value) {
                  setHighlightedIndex(0);
                }
                return;
              }
              if (visibleOptions.length > 0) {
                setHighlightedIndex((prev) =>
                  prev < 0 ? 0 : Math.min(visibleOptions.length - 1, prev + 1)
                );
              }
              return;
            }

            if (e.key === 'ArrowUp') {
              e.preventDefault();
              if (!isOpen) {
                openDropdown(false);
                return;
              }
              if (visibleOptions.length > 0) {
                setHighlightedIndex((prev) => (prev <= 0 ? 0 : prev - 1));
              }
              return;
            }

            if (e.key === 'Home' && isOpen && visibleOptions.length > 0) {
              e.preventDefault();
              setHighlightedIndex(0);
              return;
            }

            if (e.key === 'End' && isOpen && visibleOptions.length > 0) {
              e.preventDefault();
              setHighlightedIndex(visibleOptions.length - 1);
              return;
            }

            if (e.key === 'Enter') {
              e.preventDefault();
              if (isOpen && highlightedIndex >= 0 && highlightedIndex < visibleOptions.length) {
                commitTypedOrSelect(visibleOptions[highlightedIndex].code);
                return;
              }
              const trimmed = searchQuery.trim().toUpperCase();
              const exact = options.find((o) => o.code.toUpperCase() === trimmed);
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
          disabled={disabled}
          aria-label={`Toggle ${label} ${itemNoun} list`}
          tabIndex={-1}
          onClick={() => {
            if (isOpen) {
              setSearchQuery('');
              setHighlightedIndex(-1);
              setIsOpen(false);
            } else {
              openDropdown(false);
              inputRef.current?.focus();
            }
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
          aria-label={`${label} options`}
        >
          {visibleOptions.length === 0 ? (
            <div className="station-empty-note">
              No {itemNoun} matches &ldquo;{searchQuery.trim()}&rdquo;.
            </div>
          ) : (
            visibleOptions.map((opt, idx) => {
              const isSelected = opt.code === value;
              const isHighlighted = idx === highlightedIndex;
              return (
                <button
                  ref={(el) => {
                    optionRefs.current[idx] = el;
                  }}
                  id={`${id}-opt-${idx}`}
                  type="button"
                  key={opt.code}
                  role="option"
                  aria-selected={isSelected}
                  className={[
                    'station-option',
                    isSelected ? 'is-selected' : '',
                    isHighlighted ? 'is-highlighted' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onMouseEnter={() => setHighlightedIndex(idx)}
                  onMouseDown={(e) => {
                    // Prevent blur race before click commits selection
                    e.preventDefault();
                  }}
                  onClick={() => commitTypedOrSelect(opt.code)}
                >
                  <span className="station-option-code">{opt.code}</span>
                  <span className="station-option-name">{opt.name}</span>
                </button>
              );
            })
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

interface StationComboboxProps {
  id: string;
  label: string;
  value: string;
  stations: StationOption[];
  invalid?: boolean;
  placeholder?: string;
  onChange: (stationCode: string) => void;
}

export function StationCombobox({
  stations,
  placeholder = 'Type station code or name',
  ...rest
}: StationComboboxProps) {
  return (
    <SearchableCombobox
      {...rest}
      options={stations}
      placeholder={placeholder}
      itemNoun="station"
    />
  );
}
