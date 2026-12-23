import React, { useId } from 'react';

interface SwitchProps {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** The hint shown under the label. */
  children: React.ReactNode;
}

/** A checkbox with its label and a hint. */
export default function Switch({ label, checked, onChange, children }: SwitchProps) {
  const id = useId();
  return (
    <div className="switch">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <label htmlFor={id}>
        {label}
        <div className="hint">{children}</div>
      </label>
    </div>
  );
}
