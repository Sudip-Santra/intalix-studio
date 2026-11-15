/**
 * The Query Builder's right panel: what to show (Columns), which rows (Filters), in what order
 * (Sort) and how the tables are linked (Joins).
 */
import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, BookOpen, ChevronDown, ChevronUp, Plus, Trash2, X } from "lucide-react";
import type {
  BuilderAggregate,
  BuilderColumn,
  BuilderCondition,
  BuilderFilterItem,
  BuilderGroup,
  BuilderJoin,
  BuilderJoinKind,
  BuilderModel,
  BuilderOp,
  BuilderSort,
  VariableDef,
} from "@/services/client";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Segmented, SegmentedItem } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ValueInput } from "@/features/sql-editor/ValueInput";
import { valueProblem } from "@/features/sql-editor/model";
import { BuilderGuide } from "./BuilderGuide";
import {
  AGGREGATE_LABELS,
  aggregatesFor,
  choiceKey,
  columnChoices,
  columnLabel,
  conditionKind,
  hasTotals,
  joinKindText,
  mapFilters,
  newCondition,
  newGroup,
  newId,
  opLabel,
  opNeedsValue,
  opsFor,
  parseChoice,
  pruneVariables,
  tableKey,
  tableLabel,
  updateCondition,
  type BuilderDoc,
  type ColumnChoice,
  type Relations,
} from "./model";

export type InspectorTab = "columns" | "filters" | "sort" | "joins";

type Props = {
  connectionId: string;
  doc: BuilderDoc;
  relations: Relations;
  /** The generated SQL, so Multi-select filters can list their column's values. */
  sql: string;
  tab: InspectorTab;
  onTab: (tab: InspectorTab) => void;
  selectedJoin: string | null;
  onSelectJoin: (id: string | null) => void;
  /** Ids of parts with a problem → the message. */
  problems: Map<string, string>;
  /** Run was pressed with a required value missing. */
  showProblems: boolean;
  onChange: (doc: BuilderDoc) => void;
};

const NONE = "\u0000none";

export function Inspector(props: Props) {
  const { doc, tab, onTab } = props;
  const { model } = doc;
  const [guideOpen, setGuideOpen] = useState(false);
  // Choosing a tab, or clicking a join on the canvas, brings the settings back in front.
  useEffect(() => setGuideOpen(false), [tab, props.selectedJoin]);
  const filters = countConditions(model.filters.items);
  const tabs: { id: InspectorTab; label: string; count: number }[] = [
    { id: "columns", label: "Columns", count: model.columns.length },
    { id: "filters", label: "Filters", count: filters },
    { id: "sort", label: "Sort", count: model.sort.length },
    { id: "joins", label: "Joins", count: model.joins.length },
  ];

  // With an empty canvas the panel is the guide; after that the guide waits at the bottom.
  if (model.tables.length === 0)
    return (
      <aside className="flex h-full min-h-0 flex-col bg-surface">
        <div className="flex h-10 shrink-0 items-center border-b border-border px-4">
          <h2 className="text-[13px] font-semibold">Builder guide</h2>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <BuilderGuide />
        </div>
      </aside>
    );

  return (
    <aside className="flex h-full min-h-0 flex-col bg-surface">
      <Segmented
        value={tab}
        onValueChange={(v) => {
          setGuideOpen(false);
          onTab(v as InspectorTab);
        }}
        aria-label="Query settings"
        className="shrink-0 border-x-0 border-t-0"
      >
        {tabs.map((t) => (
          <SegmentedItem key={t.id} value={t.id} className="h-10 gap-1.5 px-1 text-xs">
            {t.label}
            {t.count > 0 && <span className="text-[10.5px] text-subtle-foreground">{t.count}</span>}
          </SegmentedItem>
        ))}
      </Segmented>
      <div className={cn("min-h-0 flex-1 overflow-y-auto p-3", guideOpen && "hidden")}>
        {tab === "columns" ? (
          <ColumnsTab {...props} />
        ) : tab === "filters" ? (
          <FiltersTab {...props} />
        ) : tab === "sort" ? (
          <SortTab {...props} />
        ) : (
          <JoinsTab {...props} />
        )}
      </div>

      <section className={cn("flex flex-col border-t border-border", guideOpen && "min-h-0 flex-1")}>
        <button
          type="button"
          aria-expanded={guideOpen}
          onClick={() => setGuideOpen((o) => !o)}
          className="flex h-9 shrink-0 items-center gap-2 px-3 text-left outline-none hover:bg-surface-2 focus-visible:shadow-[inset_0_0_0_1px_var(--primary)]"
        >
          <BookOpen className="size-3.5 text-muted-foreground" />
          <span className="flex-1 text-[13px] font-semibold">Builder guide</span>
          {guideOpen ? (
            <ChevronDown className="size-3.5 text-muted-foreground" />
          ) : (
            <ChevronUp className="size-3.5 text-muted-foreground" />
          )}
        </button>
        {guideOpen && (
          <div className="min-h-0 flex-1 overflow-y-auto border-t border-border">
            <BuilderGuide />
          </div>
        )}
      </section>
    </aside>
  );
}

const countConditions = (items: BuilderFilterItem[]): number =>
  items.reduce((n, item) => n + (item.type === "group" ? countConditions(item.items) : 1), 0);

function setModel(props: Props, model: BuilderModel) {
  props.onChange(pruneVariables({ ...props.doc, model }));
}

const kindOf = (choices: ColumnChoice[], table: string | null, column: string) =>
  choices.find((c) => c.table.id === table && c.column === column)?.kind ?? "other";

/** A picker over every column of the tables on the canvas. */
function ColumnSelect({
  choices,
  value,
  onChange,
  label,
  placeholder = "Choose a column",
  many,
}: {
  choices: ColumnChoice[];
  value: string;
  onChange: (table: string, column: string) => void;
  label: string;
  placeholder?: string;
  /** Show the table name (more than one table on the canvas). */
  many: boolean;
}) {
  return (
    <Select
      value={value || undefined}
      onValueChange={(v) => {
        const { table, column } = parseChoice(v);
        onChange(table, column);
      }}
    >
      <SelectTrigger className="h-7 min-w-0 flex-1 text-xs" aria-label={label}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent className="max-h-[320px]">
        {choices.map((c) => (
          <SelectItem key={choiceKey(c.table.id, c.column)} value={choiceKey(c.table.id, c.column)}>
            {many ? `${tableLabel(c.table)}.${c.column}` : c.column}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/* ------------------------------------------------------------------------------------------
 * Columns
 * ---------------------------------------------------------------------------------------- */

function ColumnsTab(props: Props) {
  const { doc, relations } = props;
  const { model } = doc;
  const choices = columnChoices(model, relations);
  const many = model.tables.length > 1;
  const totals = hasTotals(model);
  const groupedBy = model.columns.filter((c) => c.aggregate === "none");

  const update = (id: string, patch: Partial<BuilderColumn>) =>
    setModel(props, { ...model, columns: model.columns.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
  const move = (index: number, by: number) => {
    const columns = [...model.columns];
    const [item] = columns.splice(index, 1);
    if (!item) return;
    columns.splice(index + by, 0, item);
    setModel(props, { ...model, columns });
  };
  const remove = (id: string) =>
    setModel(props, {
      ...model,
      columns: model.columns.filter((c) => c.id !== id),
      sort: model.sort.filter((s) => s.output !== id),
    });

  return (
    <div className="space-y-3">
      {model.columns.length === 0 ? (
        <p className="text-xs leading-relaxed text-subtle-foreground">
          Every column is shown. Tick columns on the tables to choose which ones, or add one below.
        </p>
      ) : (
        <ul className="space-y-1.5">
          {model.columns.map((c, i) => {
            const kind = kindOf(choices, c.table, c.column);
            return (
              <li key={c.id} className="space-y-1.5 border border-border bg-surface-2 p-2">
                <div className="flex items-center gap-1">
                  <span className="min-w-0 flex-1 truncate text-xs font-medium" title={columnLabel(c, model)}>
                    {columnLabel(c, model)}
                  </span>
                  <IconButton label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
                    <ArrowUp />
                  </IconButton>
                  <IconButton label="Move down" disabled={i === model.columns.length - 1} onClick={() => move(i, 1)}>
                    <ArrowDown />
                  </IconButton>
                  <IconButton label={`Remove ${columnLabel(c, model)}`} onClick={() => remove(c.id)}>
                    <X />
                  </IconButton>
                </div>
                <div className="flex items-center gap-1.5">
                  {c.table != null && (
                    <Select
                      value={c.aggregate}
                      onValueChange={(v) => update(c.id, { aggregate: v as BuilderAggregate })}
                    >
                      <SelectTrigger className="h-7 w-[112px] shrink-0 text-xs" aria-label="Summarise">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {aggregatesFor(kind).map((a) => (
                          <SelectItem key={a} value={a}>
                            {AGGREGATE_LABELS[a]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                  <Input
                    aria-label="Heading"
                    placeholder="Heading (optional)"
                    value={c.alias}
                    maxLength={60}
                    onChange={(e) => update(c.id, { alias: e.target.value })}
                    className="h-7 min-w-0 flex-1 text-xs"
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex flex-wrap gap-1.5">
        <ColumnSelect
          // Remounted after each pick so it goes back to its placeholder.
          key={model.columns.length}
          choices={choices}
          value=""
          many={many}
          label="Add a column"
          placeholder="Add a column…"
          onChange={(table, column) =>
            setModel(props, {
              ...model,
              columns: [...model.columns, { id: newId(), table, column, aggregate: "none", alias: "" }],
            })
          }
        />
        <Tooltip content="Add a column that counts the rows">
          <Button
            size="sm"
            onClick={() =>
              setModel(props, {
                ...model,
                columns: [...model.columns, { id: newId(), table: null, column: "", aggregate: "count", alias: "" }],
              })
            }
          >
            <Plus /> Row count
          </Button>
        </Tooltip>
      </div>

      {totals && (
        <p className="border border-border bg-surface-2 px-2.5 py-2 text-xs leading-relaxed text-muted-foreground">
          {groupedBy.length > 0 ? (
            <>
              One row for each{" "}
              <span className="text-foreground">{groupedBy.map((c) => columnLabel(c, model)).join(", ")}</span>, with
              the totals worked out for it.
            </>
          ) : (
            "One row with the totals of all rows."
          )}
        </p>
      )}

      <label className="flex cursor-pointer items-center gap-2 pt-1 text-xs">
        <Checkbox
          checked={model.distinct}
          onCheckedChange={(v) => setModel(props, { ...model, distinct: v === true })}
        />
        Remove duplicate rows
      </label>
    </div>
  );
}

function IconButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-6 shrink-0 items-center justify-center text-muted-foreground outline-none hover:bg-surface hover:text-foreground focus-visible:shadow-[inset_0_0_0_1px_var(--primary)] disabled:pointer-events-none disabled:opacity-35 [&_svg]:size-3.5"
    >
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------------------------------
 * Filters
 * ---------------------------------------------------------------------------------------- */

function MatchToggle({ value, onChange }: { value: "all" | "any"; onChange: (v: "all" | "any") => void }) {
  return (
    <Segmented value={value} onValueChange={(v) => onChange(v as "all" | "any")} aria-label="How filters combine">
      <SegmentedItem value="all" className="h-7 px-2 text-xs">
        Match all
      </SegmentedItem>
      <SegmentedItem value="any" className="h-7 px-2 text-xs">
        Match any
      </SegmentedItem>
    </Segmented>
  );
}

function FiltersTab(props: Props) {
  const { doc, relations } = props;
  const { model } = doc;
  const choices = columnChoices(model, relations);
  const first = choices[0];

  const setItems = (items: BuilderFilterItem[]) => setModel(props, { ...model, filters: { ...model.filters, items } });

  /** Adds a filter on the first column; the user then picks the column they want. */
  const add = (groupId: string | null) => {
    if (!first) return;
    const { condition, variable } = newCondition(doc, first.table.id, first.column, first.kind);
    const items = groupId
      ? mapFilters(model.filters.items, (item) =>
          item.type === "group" && item.id === groupId ? { ...item, items: [...item.items, condition] } : item,
        )
      : [...model.filters.items, condition];
    props.onChange({
      ...doc,
      variables: variable ? [...doc.variables, variable] : doc.variables,
      model: { ...model, filters: { ...model.filters, items } },
    });
  };
  const remove = (id: string) => setItems(mapFilters(model.filters.items, (item) => (item.id === id ? null : item)));
  const updateGroup = (id: string, patch: Partial<BuilderGroup>) =>
    setItems(
      mapFilters(model.filters.items, (item) =>
        item.type === "group" && item.id === id ? { ...item, ...patch } : item,
      ),
    );

  const row = (c: BuilderCondition) => (
    <ConditionRow key={c.id} {...props} condition={c} choices={choices} onRemove={() => remove(c.id)} />
  );

  return (
    <div className="space-y-3">
      {model.filters.items.length === 0 && (
        <p className="text-xs leading-relaxed text-subtle-foreground">
          No filters: every row is included. A filter keeps only the rows that match. Untick a filter to switch it off
          without removing it.
        </p>
      )}
      {model.filters.items.length > 1 && (
        <MatchToggle
          value={model.filters.match}
          onChange={(match) => setModel(props, { ...model, filters: { ...model.filters, match } })}
        />
      )}
      <ul className="space-y-1.5">
        {model.filters.items.map((item) =>
          item.type === "condition" ? (
            row(item)
          ) : (
            <li key={item.id} className="space-y-1.5 border border-border-strong p-2">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-muted-foreground">Group</span>
                <MatchToggle value={item.match} onChange={(match) => updateGroup(item.id, { match })} />
                <span className="flex-1" />
                <IconButton label="Remove group" onClick={() => remove(item.id)}>
                  <Trash2 />
                </IconButton>
              </div>
              <ul className="space-y-1.5">{item.items.map((c) => (c.type === "condition" ? row(c) : null))}</ul>
              <Button size="sm" variant="ghost" onClick={() => add(item.id)} disabled={!first}>
                <Plus /> Add filter to group
              </Button>
            </li>
          ),
        )}
      </ul>
      <div className="flex gap-1.5">
        <Button size="sm" onClick={() => add(null)} disabled={!first}>
          <Plus /> Add filter
        </Button>
        <Tooltip content='A group has its own "all" or "any", e.g. region is North AND (status is Open OR status is Late)'>
          <Button size="sm" variant="ghost" onClick={() => setItems([...model.filters.items, newGroup()])}>
            <Plus /> Add group
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}

function ConditionRow({
  connectionId,
  doc,
  sql,
  problems,
  showProblems,
  onChange,
  condition: c,
  choices,
  onRemove,
}: Props & { condition: BuilderCondition; choices: ColumnChoice[]; onRemove: () => void }) {
  const { model } = doc;
  const columnKindOf = kindOf(choices, c.table, c.column);
  const kind = conditionKind(columnKindOf, c.aggregate);
  const def: VariableDef | undefined = doc.variables.find((v) => v.name === c.variable);
  const applied = def ? def.required : true;
  const totals = hasTotals(model);
  const problem = problems.get(c.id);
  const valueMissing = showProblems && def != null && def.required && valueProblem(def, def.default) != null;

  const apply = (next: BuilderCondition, nextKind = columnKindOf) =>
    onChange(pruneVariables(updateCondition(doc, c.id, next, nextKind)));
  const setDef = (patch: Partial<VariableDef>) =>
    onChange({ ...doc, variables: doc.variables.map((v) => (v.name === c.variable ? { ...v, ...patch } : v)) });

  return (
    <li className={cn("space-y-1.5 border bg-surface-2 p-2", problem ? "border-danger" : "border-border")}>
      <div className="flex items-center gap-1.5">
        {def ? (
          <Tooltip content={applied ? "Filter is on. Untick to switch it off." : "Filter is off: all rows pass."}>
            <span className="flex">
              <Checkbox
                aria-label="Apply this filter"
                checked={applied}
                onCheckedChange={(v) => setDef({ required: v === true })}
              />
            </span>
          </Tooltip>
        ) : (
          <span className="size-4 shrink-0" />
        )}
        <ColumnSelect
          choices={choices}
          many={model.tables.length > 1}
          value={choiceKey(c.table, c.column)}
          label="Filter column"
          onChange={(table, column) => {
            const nextKind = kindOf(choices, table, column);
            const compared = conditionKind(nextKind, c.aggregate);
            const ops = opsFor(compared);
            apply(
              { ...c, table, column, text: nextKind === "text", op: ops.includes(c.op) ? c.op : ops[0]! },
              nextKind,
            );
          }}
        />
        <IconButton label="Remove filter" onClick={onRemove}>
          <X />
        </IconButton>
      </div>
      <div className={cn("flex items-center gap-1.5 pl-[22px]", !applied && "opacity-60")}>
        {totals && (
          <Select
            value={c.aggregate}
            onValueChange={(v) => {
              const aggregate = v as BuilderAggregate;
              const ops = opsFor(conditionKind(columnKindOf, aggregate));
              apply({ ...c, aggregate, op: ops.includes(c.op) ? c.op : ops[0]! });
            }}
          >
            <SelectTrigger className="h-7 w-[104px] shrink-0 text-xs" aria-label="Filter on each value or a total">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {aggregatesFor(columnKindOf).map((a) => (
                <SelectItem key={a} value={a}>
                  {AGGREGATE_LABELS[a]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <Select value={c.op} onValueChange={(v) => apply({ ...c, op: v as BuilderOp })}>
          <SelectTrigger className="h-7 min-w-0 flex-1 text-xs" aria-label="Comparison">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {opsFor(kind).map((op) => (
              <SelectItem key={op} value={op}>
                {opLabel(op, kind)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {def && opNeedsValue(c.op) && (
        <div className={cn("pl-[22px]", !applied && "opacity-60")}>
          <ValueInput
            connectionId={connectionId}
            def={def}
            value={def.default}
            onChange={(value) => setDef({ default: value })}
            invalid={valueMissing}
            label={`Value for ${c.column}`}
            sql={sql}
          />
          {valueMissing && <p className="mt-1 text-[11px] text-danger">Enter a value, or untick the filter.</p>}
        </div>
      )}
      {problem && <p className="pl-[22px] text-[11px] text-danger">{problem}</p>}
    </li>
  );
}

/* ------------------------------------------------------------------------------------------
 * Sort
 * ---------------------------------------------------------------------------------------- */

function SortTab(props: Props) {
  const { doc, relations } = props;
  const { model } = doc;
  const choices = columnChoices(model, relations);
  const many = model.tables.length > 1;
  // With chosen columns, sort by what is shown (the only valid choice once there are totals).
  const byOutput = model.columns.length > 0;

  const setSort = (sort: BuilderSort[]) => setModel(props, { ...model, sort });
  const update = (i: number, patch: Partial<BuilderSort>) =>
    setSort(model.sort.map((s, n) => (n === i ? { ...s, ...patch } : s)));
  const blank: BuilderSort | null = byOutput
    ? { output: model.columns[0]!.id, table: null, column: "", descending: false }
    : choices[0]
      ? { output: null, table: choices[0].table.id, column: choices[0].column, descending: false }
      : null;

  return (
    <div className="space-y-3">
      {model.sort.length === 0 && (
        <p className="text-xs leading-relaxed text-subtle-foreground">
          No sorting: rows come in the order the database returns them.
        </p>
      )}
      <ul className="space-y-1.5">
        {model.sort.map((s, i) => (
          <li key={i} className="flex items-center gap-1.5 border border-border bg-surface-2 p-2">
            {byOutput ? (
              <Select value={s.output ?? NONE} onValueChange={(v) => update(i, { output: v, table: null, column: "" })}>
                <SelectTrigger className="h-7 min-w-0 flex-1 text-xs" aria-label="Sort by">
                  <SelectValue placeholder="Choose a column" />
                </SelectTrigger>
                <SelectContent className="max-h-[320px]">
                  {model.columns.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.alias.trim() || columnLabel(c, model)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <ColumnSelect
                choices={choices}
                many={many}
                value={s.table ? choiceKey(s.table, s.column) : ""}
                label="Sort by"
                onChange={(table, column) => update(i, { output: null, table, column })}
              />
            )}
            <Tooltip content={s.descending ? "Largest or latest first" : "Smallest or earliest first"}>
              <Button size="sm" onClick={() => update(i, { descending: !s.descending })} className="w-[72px] shrink-0">
                {s.descending ? <ArrowDown /> : <ArrowUp />} {s.descending ? "Z → A" : "A → Z"}
              </Button>
            </Tooltip>
            <IconButton label="Remove sort" onClick={() => setSort(model.sort.filter((_, n) => n !== i))}>
              <X />
            </IconButton>
          </li>
        ))}
      </ul>
      <Button size="sm" onClick={() => blank && setSort([...model.sort, blank])} disabled={!blank}>
        <Plus /> Add sort
      </Button>

      <label className="flex items-center gap-2 border-t border-border pt-3 text-xs">
        <span className="shrink-0">Keep only the first</span>
        <Input
          aria-label="Limit rows"
          inputMode="numeric"
          placeholder="all"
          value={model.limit ?? ""}
          onChange={(e) => {
            const digits = e.target.value.replace(/\D/g, "").slice(0, 9);
            setModel(props, { ...model, limit: digits ? Number(digits) : null });
          }}
          className="tabular h-7 w-[84px] font-mono text-xs"
        />
        <span>rows</span>
      </label>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------
 * Joins
 * ---------------------------------------------------------------------------------------- */

const JOIN_KINDS: BuilderJoinKind[] = ["inner", "left", "right", "full"];

function JoinsTab(props: Props) {
  const { doc, relations, selectedJoin, onSelectJoin, problems } = props;
  const { model } = doc;

  const update = (id: string, patch: Partial<BuilderJoin>) =>
    setModel(props, { ...model, joins: model.joins.map((j) => (j.id === id ? { ...j, ...patch } : j)) });

  if (model.joins.length === 0)
    return (
      <p className="text-xs leading-relaxed text-subtle-foreground">
        {model.tables.length < 2
          ? "Add a second table and it is joined automatically when the two are linked by a key."
          : "These tables aren't joined yet. Drag a column of one table onto the matching column of the other."}
      </p>
    );

  return (
    <ul className="space-y-2">
      {model.joins.map((j) => {
        const left = model.tables.find((t) => t.id === j.left);
        const right = model.tables.find((t) => t.id === j.right);
        if (!left || !right) return null;
        const leftColumns = relations[tableKey(left)]?.columns ?? [];
        const rightColumns = relations[tableKey(right)]?.columns ?? [];
        const problem = problems.get(j.id);
        const text = joinKindText(j.kind, tableLabel(left), tableLabel(right));
        return (
          <li
            key={j.id}
            onFocus={() => onSelectJoin(j.id)}
            onClick={() => onSelectJoin(j.id)}
            className={cn(
              "space-y-2 border bg-surface-2 p-2",
              problem ? "border-danger" : j.id === selectedJoin ? "border-primary" : "border-border",
            )}
          >
            <div className="flex items-center gap-1">
              <span className="min-w-0 flex-1 truncate text-xs font-medium">
                {tableLabel(left)} ↔ {tableLabel(right)}
              </span>
              <IconButton
                label="Remove join"
                onClick={() => setModel(props, { ...model, joins: model.joins.filter((x) => x.id !== j.id) })}
              >
                <Trash2 />
              </IconButton>
            </div>
            <Select value={j.kind} onValueChange={(v) => update(j.id, { kind: v as BuilderJoinKind })}>
              <SelectTrigger className="h-7 text-xs" aria-label="Which rows to keep">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {JOIN_KINDS.map((k) => (
                  <SelectItem key={k} value={k}>
                    {joinKindText(k, tableLabel(left), tableLabel(right)).label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-[11px] leading-relaxed text-muted-foreground">{text.detail}</p>

            <div className="space-y-1">
              {j.on.map((pair, i) => {
                const setPair = (patch: Partial<typeof pair>) =>
                  update(j.id, { on: j.on.map((p, n) => (n === i ? { ...p, ...patch } : p)) });
                return (
                  <div key={i} className="flex items-center gap-1">
                    <PlainSelect
                      label={`${tableLabel(left)} column`}
                      value={pair.leftColumn}
                      options={leftColumns.map((c) => c.name)}
                      onChange={(leftColumn) => setPair({ leftColumn })}
                    />
                    <span className="shrink-0 text-xs text-subtle-foreground">=</span>
                    <PlainSelect
                      label={`${tableLabel(right)} column`}
                      value={pair.rightColumn}
                      options={rightColumns.map((c) => c.name)}
                      onChange={(rightColumn) => setPair({ rightColumn })}
                    />
                    <IconButton
                      label="Remove this column pair"
                      disabled={j.on.length === 1}
                      onClick={() => update(j.id, { on: j.on.filter((_, n) => n !== i) })}
                    >
                      <X />
                    </IconButton>
                  </div>
                );
              })}
            </div>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => update(j.id, { on: [...j.on, { leftColumn: "", rightColumn: "" }] })}
            >
              <Plus /> Match another column
            </Button>
            {problem && <p className="text-[11px] text-danger">{problem}</p>}
          </li>
        );
      })}
    </ul>
  );
}

function PlainSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: string[];
  onChange: (value: string) => void;
}) {
  return (
    <Select value={value || undefined} onValueChange={onChange}>
      <SelectTrigger className="h-7 min-w-0 flex-1 text-xs" aria-label={label}>
        <SelectValue placeholder="Column" />
      </SelectTrigger>
      <SelectContent className="max-h-[320px]">
        {options.map((o) => (
          <SelectItem key={o} value={o}>
            {o}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
