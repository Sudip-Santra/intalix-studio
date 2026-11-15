/**
 * The Query Builder canvas: tables as cards, joins as lines between them.
 *
 * - Drop a table from the list to add it. Drag a card by its title to move it.
 * - Tick a column to show it in the result.
 * - Drag a column onto a column of another table to join the two tables on them.
 * - Click a join's label to edit it.
 */
import { useRef, useState } from "react";
import { AlertTriangle, GripVertical, KeyRound, Link2, Loader2, X } from "lucide-react";
import type { BuilderJoin, BuilderModel, BuilderTable } from "@/services/client";
import { Checkbox } from "@/components/ui/checkbox";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { tableKey, tableLabel, type Relations } from "./model";

export const TABLE_MIME = "application/x-intalix-table";
const COLUMN_MIME = "application/x-intalix-column";

const CARD_W = 236;
const HEAD_H = 32;

const JOIN_SHORT = { inner: "Matching", left: "All left", right: "All right", full: "All rows" } as const;

type Props = {
  model: BuilderModel;
  relations: Relations;
  /** Tables whose details failed to load. */
  failed: Set<string>;
  /** Ids of tables and joins with a problem. */
  problemIds: Set<string>;
  selectedJoin: string | null;
  onAddTable: (schema: string, name: string, x: number, y: number) => void;
  onMoveTable: (id: string, x: number, y: number) => void;
  onRemoveTable: (id: string) => void;
  onToggleColumn: (table: string, column: string) => void;
  onConnect: (from: { table: string; column: string }, to: { table: string; column: string }) => void;
  onSelectJoin: (id: string) => void;
};

export function Canvas({
  model,
  relations,
  failed,
  problemIds,
  selectedJoin,
  onAddTable,
  onMoveTable,
  onRemoveTable,
  onToggleColumn,
  onConnect,
  onSelectJoin,
}: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  /** The column being dragged to make a join. */
  const [dragging, setDragging] = useState<{ table: string; column: string } | null>(null);

  const width = Math.max(0, ...model.tables.map((t) => t.x)) + CARD_W + 400;
  const height = Math.max(0, ...model.tables.map((t) => t.y)) + 700;

  /** Pointer position in canvas coordinates. */
  const point = (clientX: number, clientY: number) => {
    const el = scroller.current;
    if (!el) return { x: 0, y: 0 };
    const box = el.getBoundingClientRect();
    return { x: clientX - box.left + el.scrollLeft, y: clientY - box.top + el.scrollTop };
  };

  return (
    <div
      ref={scroller}
      className={cn(
        "relative h-full overflow-auto bg-surface-sunken",
        over && "shadow-[inset_0_0_0_2px_var(--primary)]",
      )}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(TABLE_MIME)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        setOver(false);
        const raw = e.dataTransfer.getData(TABLE_MIME);
        if (!raw) return;
        e.preventDefault();
        try {
          const { schema, name } = JSON.parse(raw) as { schema: string; name: string };
          const p = point(e.clientX, e.clientY);
          onAddTable(schema, name, Math.max(8, p.x - CARD_W / 2), Math.max(8, p.y - HEAD_H / 2));
        } catch {
          // Not one of our drags.
        }
      }}
    >
      <div
        className="relative"
        style={{
          width,
          height,
          minWidth: "100%",
          minHeight: "100%",
          backgroundImage: "radial-gradient(var(--border) 1px, transparent 1px)",
          backgroundSize: "20px 20px",
        }}
      >
        <svg className="pointer-events-none absolute inset-0 size-full" aria-hidden>
          {model.joins.map((j) => {
            const line = joinLine(j, model.tables);
            if (!line) return null;
            const bad = problemIds.has(j.id);
            return (
              <path
                key={j.id}
                d={line.path}
                fill="none"
                strokeWidth={j.id === selectedJoin ? 2 : 1.5}
                stroke={bad ? "var(--danger)" : j.id === selectedJoin ? "var(--primary)" : "var(--subtle-foreground)"}
                strokeDasharray={j.kind === "inner" ? undefined : "5 4"}
              />
            );
          })}
        </svg>

        {model.joins.map((j) => {
          const line = joinLine(j, model.tables);
          if (!line) return null;
          const bad = problemIds.has(j.id);
          const left = model.tables.find((t) => t.id === j.left);
          const right = model.tables.find((t) => t.id === j.right);
          return (
            <Tooltip
              key={j.id}
              content={`${left ? tableLabel(left) : "?"} ↔ ${right ? tableLabel(right) : "?"}: ${
                j.on.map((p) => `${p.leftColumn} = ${p.rightColumn}`).join(", ") || "no columns yet"
              }`}
            >
              <button
                type="button"
                onClick={() => onSelectJoin(j.id)}
                aria-label={`Edit the join between ${left ? tableLabel(left) : ""} and ${right ? tableLabel(right) : ""}`}
                style={{ left: line.midX, top: line.midY }}
                className={cn(
                  "absolute z-10 flex h-5 -translate-x-1/2 -translate-y-1/2 items-center gap-1 border bg-surface px-1.5 text-[10.5px] font-medium outline-none focus-visible:shadow-[0_0_0_1px_var(--primary)]",
                  bad
                    ? "border-danger text-danger"
                    : j.id === selectedJoin
                      ? "border-primary text-foreground"
                      : "border-border-strong text-muted-foreground hover:text-foreground",
                )}
              >
                {bad ? <AlertTriangle className="size-3" /> : <Link2 className="size-3" />}
                {JOIN_SHORT[j.kind]}
              </button>
            </Tooltip>
          );
        })}

        {model.tables.map((t, i) => (
          <TableCard
            key={t.id}
            table={t}
            first={i === 0 && model.tables.length > 1}
            detail={relations[tableKey(t)]}
            failed={failed.has(tableKey(t))}
            problem={problemIds.has(t.id)}
            shown={new Set(model.columns.filter((c) => c.table === t.id).map((c) => c.column))}
            joined={
              new Set(
                model.joins.flatMap((j) =>
                  j.left === t.id
                    ? j.on.map((p) => p.leftColumn)
                    : j.right === t.id
                      ? j.on.map((p) => p.rightColumn)
                      : [],
                ),
              )
            }
            dragging={dragging}
            onDragColumn={setDragging}
            onMove={(x, y) => onMoveTable(t.id, x, y)}
            onRemove={() => onRemoveTable(t.id)}
            onToggle={(column) => onToggleColumn(t.id, column)}
            onConnect={onConnect}
          />
        ))}

        {model.tables.length === 0 && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5 text-center">
            <p className="text-[15px] font-semibold">Drag a table here to start</p>
            <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
              Add more tables and they are joined automatically where they are linked. Tick the columns you want, then
              add filters on the right.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

/** A curve between the title bars of two cards, leaving from the sides that face each other. */
function joinLine(j: BuilderJoin, tables: BuilderTable[]) {
  const a = tables.find((t) => t.id === j.left);
  const b = tables.find((t) => t.id === j.right);
  if (!a || !b) return null;
  const aLeftOfB = a.x + CARD_W / 2 <= b.x + CARD_W / 2;
  const x1 = aLeftOfB ? a.x + CARD_W : a.x;
  const x2 = aLeftOfB ? b.x : b.x + CARD_W;
  const y1 = a.y + HEAD_H / 2;
  const y2 = b.y + HEAD_H / 2;
  const bend = Math.max(40, Math.abs(x2 - x1) / 2) * (aLeftOfB ? 1 : -1);
  return {
    path: `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`,
    midX: (x1 + x2) / 2,
    midY: (y1 + y2) / 2,
  };
}

function TableCard({
  table,
  first,
  detail,
  failed,
  problem,
  shown,
  joined,
  dragging,
  onDragColumn,
  onMove,
  onRemove,
  onToggle,
  onConnect,
}: {
  table: BuilderTable;
  /** The table the query starts from (only marked when there are several). */
  first: boolean;
  detail: Relations[string];
  failed: boolean;
  problem: boolean;
  shown: Set<string>;
  joined: Set<string>;
  dragging: { table: string; column: string } | null;
  onDragColumn: (c: { table: string; column: string } | null) => void;
  onMove: (x: number, y: number) => void;
  onRemove: () => void;
  onToggle: (column: string) => void;
  onConnect: Props["onConnect"];
}) {
  const grab = useRef<{ dx: number; dy: number } | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const canDrop = dragging !== null && dragging.table !== table.id;

  return (
    <div
      style={{ left: table.x, top: table.y, width: CARD_W }}
      className={cn(
        "absolute border bg-surface shadow-[0_4px_14px_-6px_rgb(0_0_0/0.4)]",
        problem ? "border-danger" : "border-border-strong",
      )}
    >
      <div
        style={{ height: HEAD_H }}
        className="flex cursor-grab touch-none items-center gap-1.5 border-b border-border bg-surface-2 pr-1 pl-1.5 select-none active:cursor-grabbing"
        onPointerDown={(e) => {
          if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          grab.current = { dx: e.clientX - table.x, dy: e.clientY - table.y };
        }}
        onPointerMove={(e) => {
          const g = grab.current;
          if (g) onMove(Math.max(0, Math.round(e.clientX - g.dx)), Math.max(0, Math.round(e.clientY - g.dy)));
        }}
        onPointerUp={() => (grab.current = null)}
        onPointerCancel={() => (grab.current = null)}
      >
        <GripVertical className="size-3.5 shrink-0 text-subtle-foreground" />
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold" title={`${table.schema}.${table.name}`}>
          {tableLabel(table)}
          {table.alias !== table.name && <span className="font-normal text-subtle-foreground"> · {table.name}</span>}
        </span>
        {first && <span className="shrink-0 text-[10px] text-subtle-foreground">starts here</span>}
        <button
          type="button"
          aria-label={`Remove ${tableLabel(table)}`}
          onClick={onRemove}
          className="flex size-6 shrink-0 items-center justify-center text-muted-foreground outline-none hover:bg-surface hover:text-foreground focus-visible:shadow-[inset_0_0_0_1px_var(--primary)]"
        >
          <X className="size-3.5" />
        </button>
      </div>

      <div className="max-h-[264px] overflow-y-auto py-1">
        {!detail && !failed && (
          <p className="flex items-center gap-2 px-2.5 py-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> Loading columns
          </p>
        )}
        {failed && <p className="px-2.5 py-2 text-xs text-danger">The columns could not be loaded.</p>}
        {detail?.columns.map((c) => {
          const isTarget = canDrop && target === c.name;
          return (
            <label
              key={c.name}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(COLUMN_MIME, JSON.stringify({ table: table.id, column: c.name }));
                e.dataTransfer.effectAllowed = "link";
                onDragColumn({ table: table.id, column: c.name });
              }}
              onDragEnd={() => onDragColumn(null)}
              onDragOver={(e) => {
                if (!canDrop) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "link";
                setTarget(c.name);
              }}
              onDragLeave={() => setTarget((t) => (t === c.name ? null : t))}
              onDrop={(e) => {
                setTarget(null);
                if (!dragging || dragging.table === table.id) return;
                e.preventDefault();
                e.stopPropagation();
                onConnect(dragging, { table: table.id, column: c.name });
                onDragColumn(null);
              }}
              className={cn(
                "flex h-6 cursor-pointer items-center gap-2 px-2.5 text-xs hover:bg-surface-2",
                isTarget && "bg-primary-soft shadow-[inset_0_0_0_1px_var(--primary)]",
              )}
            >
              <Checkbox checked={shown.has(c.name)} onCheckedChange={() => onToggle(c.name)} />
              <span className="min-w-0 flex-1 truncate">{c.name}</span>
              {c.isPrimaryKey && (
                <Tooltip content="Primary key">
                  <KeyRound className="size-3 shrink-0 text-warning" />
                </Tooltip>
              )}
              {(c.foreignKey || joined.has(c.name)) && (
                <Tooltip
                  content={
                    c.foreignKey ? `Links to ${c.foreignKey.table}.${c.foreignKey.column}` : "Used to join this table"
                  }
                >
                  <Link2
                    className={cn(
                      "size-3 shrink-0",
                      joined.has(c.name) ? "text-primary-text" : "text-subtle-foreground",
                    )}
                  />
                </Tooltip>
              )}
              <span className="max-w-[72px] shrink-0 truncate text-[10.5px] text-subtle-foreground">{c.dataType}</span>
            </label>
          );
        })}
      </div>
    </div>
  );
}
