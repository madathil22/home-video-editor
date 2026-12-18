export function Section({
  title,
  children,
  action,
  icon,
}: {
  title: string;
  children: React.ReactNode;
  action?: React.ReactNode;
  icon?: React.ReactNode;
}) {
  return (
    <div className="border-b border-edge/80 px-3.5 py-3.5">
      <div className="flex items-center justify-between mb-2.5">
        <div className="flex items-center gap-1.5">
          {icon}
          <h3 className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">
            {title}
          </h3>
        </div>
        {action}
      </div>
      <div className="space-y-2.5">{children}</div>
    </div>
  );
}

export function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex items-center gap-2 text-xs text-slate-400">
      <span className="w-20 shrink-0 text-[11px]">{label}</span>
      <div className="flex-1 flex items-center gap-2 min-w-0">{children}</div>
    </label>
  );
}

export function NumberField({
  value,
  onChange,
  min,
  max,
  step = 0.01,
  suffix,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
}) {
  return (
    <div className="flex items-center gap-1.5 flex-1">
      <input
        type="number"
        className="field py-1 px-2 text-xs font-mono tabular-nums"
        value={Number.isFinite(value) ? Number(value.toFixed(3)) : 0}
        min={min}
        max={max}
        step={step}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v)) onChange(v);
        }}
      />
      {suffix && (
        <span className="text-[10px] font-mono text-slate-400 shrink-0">{suffix}</span>
      )}
    </div>
  );
}

export function Slider({
  value,
  onChange,
  onCommit,
  onStart,
  min,
  max,
  step,
  disabled,
}: {
  value: number;
  onChange: (v: number) => void;
  onCommit?: () => void;
  onStart?: () => void;
  min: number;
  max: number;
  step: number;
  disabled?: boolean;
}) {
  return (
    <input
      type="range"
      className="flex-1 disabled:opacity-40 disabled:cursor-not-allowed"
      value={value}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      onMouseDown={onStart}
      onChange={(e) => onChange(Number(e.target.value))}
      onMouseUp={onCommit}
    />
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <label
      className={`flex items-center justify-between gap-2 text-xs text-slate-300 ${
        disabled ? "opacity-40 cursor-not-allowed" : "cursor-pointer"
      }`}
    >
      <span className="leading-snug">{label}</span>
      <span className="relative inline-flex items-center shrink-0">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          className="sr-only peer"
        />
        <span
          className={`w-8 h-[18px] rounded-full border transition-colors duration-150 flex items-center px-0.5
            peer-focus-visible:ring-2 peer-focus-visible:ring-cyan-400 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-panel ${
            checked
              ? "bg-cyan-600 border-cyan-400/50"
              : "bg-slate-800 border-slate-600"
          }`}
        >
          <span
            className={`w-3.5 h-3.5 rounded-full bg-white shadow transition-transform duration-150 ${
              checked ? "translate-x-[13px]" : "translate-x-0"
            }`}
          />
        </span>
      </span>
    </label>
  );
}
