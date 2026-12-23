// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Editable time value: shows the formatted timecode, click/tab in,
 * type "4:50", "04:50.000" or plain seconds "290.5", Enter applies,
 * Escape reverts. Faster than stepping with the transport buttons.
 * While not editing it follows the live value (playback, A/B set).
 */

import { useRef, useState } from 'react';
import { formatTimecode, parseTimeInput } from '../core/playback';

export interface TimeFieldProps {
  /** Current value in seconds; null renders the placeholder (unset A/B). */
  value: number | null;
  /** Called with parsed seconds on Enter/blur; null when cleared (if allowed). */
  onCommit: (seconds: number | null) => void;
  label: string;
  /** Tooltip explaining accepted formats. */
  hint: string;
  /** Tooltip shown while the typed value is invalid. */
  invalidHint: string;
  disabled?: boolean;
  /** Allow empty input to clear the value (A/B points). */
  clearable?: boolean;
  className?: string;
}

export function TimeField(props: TimeFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  // Enter/Escape already settled the value; the blur they trigger must not re-commit.
  const settledRef = useRef(false);
  const editing = draft !== null;
  const shown = editing
    ? draft
    : props.value !== null
      ? formatTimecode(props.value)
      : '';

  const commit = (text: string): boolean => {
    if (text.trim() === '' && props.clearable) {
      props.onCommit(null);
      setDraft(null);
      setInvalid(false);
      return true;
    }
    const parsed = parseTimeInput(text);
    if (parsed === null) {
      setInvalid(true);
      return false;
    }
    props.onCommit(parsed);
    setDraft(null);
    setInvalid(false);
    return true;
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      className={`time-field${invalid ? ' invalid' : ''}${props.className ? ` ${props.className}` : ''}`}
      value={shown}
      placeholder="--:--:--.---"
      disabled={props.disabled}
      aria-label={props.label}
      aria-invalid={invalid || undefined}
      title={invalid ? props.invalidHint : props.hint}
      spellCheck={false}
      autoComplete="off"
      onFocus={(e) => {
        setDraft(props.value !== null ? formatTimecode(props.value) : '');
        setInvalid(false);
        e.target.select();
      }}
      onChange={(e) => {
        setDraft(e.target.value);
        setInvalid(false);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (commit(e.currentTarget.value)) {
            settledRef.current = true;
            e.currentTarget.blur();
          }
        } else if (e.key === 'Escape') {
          e.preventDefault();
          settledRef.current = true;
          setDraft(null);
          setInvalid(false);
          e.currentTarget.blur();
        }
      }}
      onBlur={(e) => {
        if (settledRef.current) {
          settledRef.current = false;
          return;
        }
        if (!editing) return;
        // Invalid text on blur reverts instead of trapping focus.
        if (!commit(e.currentTarget.value)) {
          setDraft(null);
          setInvalid(false);
        }
      }}
    />
  );
}
