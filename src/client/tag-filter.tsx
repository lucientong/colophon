import "./tag-filter.css";

export type Tags = { selected: string[]; all: boolean };
export const emptyTags: Tags = { selected: [], all: false };

export function matchesTags({ selected, all }: Tags, tags?: string[]) {
  if (!selected.length) return true;
  if (!tags?.length) return false;
  const includes = (tag: string) => tags.includes(tag);
  return all ? selected.every(includes) : selected.some(includes);
}

export function TagFilter({
  value,
  change,
  options,
  disabled,
}: {
  value: Tags;
  change: (next: Tags) => void;
  options?: string[];
  disabled: boolean;
}) {
  const { selected, all } = value;
  const remove = (name: string) =>
    change({ selected: selected.filter((t) => t !== name), all: selected.length > 2 && all });
  return (
    <>
      <select
        aria-label="标签"
        disabled={disabled}
        value=""
        className={selected.length ? "tag-active" : undefined}
        onChange={(event) => {
          const name = event.target.value;
          if (name) change({ selected: [...selected, name], all });
        }}
      >
        <option value="">{selected.length ? "添加标签筛选" : "全部标签"}</option>
        {options?.map((name) => (
          <option value={name} key={name} disabled={selected.includes(name)}>
            {name}
          </option>
        ))}
      </select>
      {selected.length > 0 && (
        <div className="chosen-tags">
          <div className="tag-chips">
            {selected.map((name) => (
              <button
                type="button"
                key={name}
                aria-label={`移除筛选 · ${name}`}
                onClick={() => remove(name)}
              >
                <span>#{name}</span> <span aria-hidden="true">×</span>
              </button>
            ))}
          </div>
          {selected.length > 1 && (
            <>
              <fieldset aria-label="标签匹配方式" className="tag-rule">
                {[false, true].map((flag) => (
                  <button
                    type="button"
                    key={String(flag)}
                    aria-pressed={all === flag}
                    onClick={() => change({ selected, all: flag })}
                  >
                    {flag ? "同时包含" : "任一标签"}
                  </button>
                ))}
              </fieldset>
              <button type="button" className="tag-clear" onClick={() => change(emptyTags)}>
                清空标签筛选
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}
