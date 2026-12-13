import React, { useEffect, useState } from 'react';

/**
 * A whole-number input that only commits a valid value. Typing is free-form
 * (the field may be empty mid-edit); on blur or Enter the draft is clamped to
 * [min, max] and reported, or thrown away if it is not a number.
 */
interface MinutesInputProps extends Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  'value' | 'min' | 'max'
> {
  value: number;
  min?: number;
  max?: number;
  onCommit: (value: number) => void;
}

export default function MinutesInput({
  value,
  min = 1,
  max = 180,
  onCommit,
  ...rest
}: MinutesInputProps) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  function commit() {
    const n = Math.round(Number(draft));
    if (draft.trim() === '' || !Number.isFinite(n)) {
      setDraft(String(value));
      return;
    }
    const next = Math.min(max, Math.max(min, n));
    setDraft(String(next));
    if (next !== value) onCommit(next);
  }

  return (
    <input
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      step="1"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
      }}
      {...rest}
    />
  );
}
