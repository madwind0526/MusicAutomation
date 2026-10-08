/** One row of filter chips. Generic over the option lists so each row stays a single line. */
export function FilterGroup<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return <div className="filter-group">
    <span className="filter-group-label">{label}</span>
    <div className="filter-chips">
      {options.map((option) => <button
        key={option.value}
        type="button"
        className={option.value === value ? "on" : ""}
        aria-pressed={option.value === value}
        onClick={() => onChange(option.value)}
      >{option.label}</button>)}
    </div>
  </div>;
}
