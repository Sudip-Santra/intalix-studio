/**
 * The Query Builder canvas: tables as cards, joins as lines between them.
 *
 * - The canvas is endless: drag its background to move around, Ctrl + wheel (or Ctrl + / −)
 *   to zoom, Ctrl + 0 to fit everything. The wheel alone scrolls.
 * - Drop a table from the list to add it. Drag a card by its title to move it.
 * - Tick a column to show it in the result.
 * - Drag a column onto a column of another table to join the two tables on them.
 * - Each joined column pair is drawn as a line from one column row to the other.
 * - Click a join's label to edit it.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, GripVertical, KeyRound, Link2, Loader2, Maximize, Minus, Plus, X } from "lucide-react";
import type { BuilderJoin, BuilderModel, BuilderTable } from "@/services/client";
import { Checkbox } from "@/components/ui/checkbox";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { tableKey, tableLabel, type Relations } from "./model";

export const TABLE_MIME = "application/x-intalix-table";
const COLUMN_MIME = "application/x-intalix-column";

const CARD_W = 236;
const HEAD_H = 32;
/** Column rows: height, the list's top padding, and the list's tallest size. */
const ROW_H = 24;
const LIST_PAD = 4;
const LIST_MAX_H = 264;
/** Tallest a card gets (title + column list), for fitting the view. */
const CARD_MAX_H = 300;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2;

/** Where the canvas is looking: screen = world × scale + (x, y). */
interface View {
  x: number;
  y: number;
  scale: number;
}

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
  const outer = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  /** The column being dragged to make a join. */
  const [dragging, setDragging] = useState<{ table: string; column: string } | null>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, scale: 1 });
  const pan = useRef<{ px: number; py: number; x: number; y: number } | null>(null);
  const [panning, setPanning] = useState(false);
  /** How far each table's column list is scrolled, so join lines follow the rows. */
  const [scrolls, setScrolls] = useState<Record<string, number>>({});
  const tablesRef = useRef(model.tables);
  tablesRef.current = model.tables;

  const endPan = useCallback(() => {
    pan.current = null;
    setPanning(false);
  }, []);
  // The release can happen where the canvas never hears it (e.g. the panel splitter takes it),
  // so a pan also ends on any release in the window.
  useEffect(() => {
    if (!panning) return;
    window.addEventListener("pointerup", endPan);
    window.addEventListener("pointercancel", endPan);
    window.addEventListener("blur", endPan);
    return () => {
      window.removeEventListener("pointerup", endPan);
      window.removeEventListener("pointercancel", endPan);
      window.removeEventListener("blur", endPan);
    };
  }, [panning, endPan]);

  /** Pointer position in canvas (world) coordinates. */
  const point = (clientX: number, clientY: number) => {
    const el = outer.current;
    if (!el) return { x: 0, y: 0 };
    const box = el.getBoundingClientRect();
    return { x: (clientX - box.left - view.x) / view.scale, y: (clientY - box.top - view.y) / view.scale };
  };

  /** Zooms keeping the given screen point (default: the centre) where it is. */
  const zoomAt = useCallback((factor: number, clientX?: number, clientY?: number) => {
    const el = outer.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const px = (clientX ?? box.left + box.width / 2) - box.left;
    const py = (clientY ?? box.top + box.height / 2) - box.top;
    setView((v) => {
      const scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.scale * factor));
      const k = scale / v.scale;
      return { scale, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
    });
  }, []);

  /** Shows every table, at 100% when they fit. */
  const fit = useCallback(() => {
    const el = outer.current;
    const tables = tablesRef.current;
    if (!el || tables.length === 0) return setView({ x: 0, y: 0, scale: 1 });
    const box = el.getBoundingClientRect();
    const left = Math.min(...tables.map((t) => t.x));
    const top = Math.min(...tables.map((t) => t.y));
    const w = Math.max(...tables.map((t) => t.x)) + CARD_W - left;
    const h = Math.max(...tables.map((t) => t.y)) + CARD_MAX_H - top;
    const scale = Math.min(1, Math.max(MIN_ZOOM, Math.min((box.width - 80) / w, (box.height - 80) / h)));
    setView({ scale, x: (box.width - w * scale) / 2 - left * scale, y: (box.height - h * scale) / 2 - top * scale });
  }, []);

  useEffect(() => {
    const el = outer.current;
    if (!el) return;
    // Not passive, so Ctrl + wheel zooms the canvas instead of the whole window.
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY);
        return;
      }
      // A long column list scrolls itself.
      const list = (e.target as Element).closest?.("[data-card-scroll]");
      if (list && list.scrollHeight > list.clientHeight) return;
      e.preventDefault();
      setView((v) => ({
        ...v,
        x: v.x - (e.shiftKey ? e.deltaY : e.deltaX),
        y: v.y - (e.shiftKey ? 0 : e.deltaY),
      }));
    };
    const onKey = (e: KeyboardEvent) => {
      // Only while the canvas is showing.
      if (!(e.ctrlKey || e.metaKey) || el.offsetParent === null) return;
      if (e.key === "=" || e.key === "+") zoomAt(1.2);
      else if (e.key === "-") zoomAt(1 / 1.2);
      else if (e.key === "0") fit();
      else return;
      e.preventDefault();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKey);
    return () => {
      el.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKey);
    };
  }, [zoomAt, fit]);

  return (
    <div
      ref={outer}
      className={cn(
        "relative h-full touch-none overflow-hidden bg-surface-sunken select-none",
        panning ? "cursor-grabbing" : "cursor-grab",
        over && "shadow-[inset_0_0_0_2px_var(--primary)]",
      )}
      style={{
        backgroundImage: "radial-gradient(var(--border) 1px, transparent 1px)",
        backgroundSize: `${20 * view.scale}px ${20 * view.scale}px`,
        backgroundPosition: `${view.x}px ${view.y}px`,
      }}
      // Drag the background (or use the middle button anywhere) to move around.
      onPointerDown={(e) => {
        const onCard = (e.target as Element).closest("[data-card], button");
        if (!(e.button === 1 || (e.button === 0 && !onCard))) return;
        // Something else (the panel splitter, whose grab zone reaches a few pixels into the
        // canvas) already took this press; and the very edges are left to the splitters.
        if (e.defaultPrevented) return;
        const box = e.currentTarget.getBoundingClientRect();
        const edge = 8;
        if (
          e.clientY > box.bottom - edge ||
          e.clientY < box.top + edge ||
          e.clientX > box.right - edge ||
          e.clientX < box.left + edge
        )
          return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        pan.current = { px: e.clientX, py: e.clientY, x: view.x, y: view.y };
        setPanning(true);
      }}
      onPointerMove={(e) => {
        const p = pan.current;
        if (!p) return;
        // No button held any more: the release went somewhere else.
        if ((e.buttons & 5) === 0) return endPan();
        setView((v) => ({ ...v, x: p.x + e.clientX - p.px, y: p.y + e.clientY - p.py }));
      }}
      onPointerUp={endPan}
      onPointerCancel={endPan}
      onLostPointerCapture={endPan}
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
          onAddTable(schema, name, Math.round(p.x - CARD_W / 2), Math.round(p.y - HEAD_H / 2));
        } catch {
          // Not one of our drags.
        }
      }}
    >
      <div
        className="absolute top-0 left-0"
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`, transformOrigin: "0 0" }}
      >
        <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={1} height={1} aria-hidden>
          {model.joins.map((j) => {
            const bad = problemIds.has(j.id);
            const color = bad ? "var(--danger)" : j.id === selectedJoin ? "var(--primary)" : "var(--subtle-foreground)";
            return joinLines(j, model.tables, relations, scrolls).map((line, i) => (
              <g key={`${j.id}-${i}`}>
                <path
                  d={line.path}
                  fill="none"
                  strokeWidth={j.id === selectedJoin ? 2 : 1.5}
                  stroke={color}
                  strokeDasharray={j.kind === "inner" ? undefined : "5 4"}
                />
                {/* A small square where the line meets each column. */}
                <rect x={line.x1 - 3} y={line.y1 - 3} width={6} height={6} fill={color} />
                <rect x={line.x2 - 3} y={line.y2 - 3} width={6} height={6} fill={color} />
              </g>
            ));
          })}
        </svg>

        {model.joins.map((j) => {
          const line = joinLines(j, model.tables, relations, scrolls)[0];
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
                  "absolute z-10 flex h-5 -translate-x-1/2 -translate-y-1/2 items-center gap-1 border bg-surface px-1.5 text-[10.5px] font-medium whitespace-nowrap outline-none focus-visible:shadow-[0_0_0_1px_var(--primary)]",
                  bad
                    ? "border-danger text-danger"
                    : j.id === selectedJoin
                      ? "border-primary text-foreground"
                      : "border-border-strong text-muted-foreground hover:text-foreground",
                )}
              >
                {bad ? <AlertTriangle className="size-3 shrink-0" /> : <Link2 className="size-3 shrink-0" />}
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
            scale={view.scale}
            onScrollList={(top) => setScrolls((m) => (m[t.id] === top ? m : { ...m, [t.id]: top }))}
            dragging={dragging}
            onDragColumn={setDragging}
            onMove={(x, y) => onMoveTable(t.id, x, y)}
            onRemove={() => onRemoveTable(t.id)}
            onToggle={(column) => onToggleColumn(t.id, column)}
            onConnect={onConnect}
          />
        ))}
      </div>

      {model.tables.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5 text-center">
          <p className="text-[15px] font-semibold">Drag a table here to start</p>
          <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
            Add more tables and they are joined automatically where they are linked. Tick the columns you want, then add
            filters on the right.
          </p>
        </div>
      )}

      <div className="absolute right-3 bottom-3 flex cursor-default items-center border border-border-strong bg-surface text-xs shadow-[0_4px_14px_-6px_rgb(0_0_0/0.4)]">
        <ZoomButton
          label="Zoom out"
          shortcut="Ctrl −"
          onClick={() => zoomAt(1 / 1.2)}
          disabled={view.scale <= MIN_ZOOM}
        >
          <Minus />
        </ZoomButton>
        <Tooltip content="Back to 100%">
          <button
            type="button"
            aria-label="Zoom level; click for 100%"
            onClick={() => zoomAt(1 / view.scale)}
            className="tabular h-7 w-12 border-x border-border text-center font-mono text-[11px] text-muted-foreground outline-none hover:text-foreground focus-visible:shadow-[inset_0_0_0_1px_var(--primary)]"
          >
            {Math.round(view.scale * 100)}%
          </button>
        </Tooltip>
        <ZoomButton label="Zoom in" shortcut="Ctrl +" onClick={() => zoomAt(1.2)} disabled={view.scale >= MAX_ZOOM}>
          <Plus />
        </ZoomButton>
        <span className="h-7 w-px bg-border" />
        <ZoomButton label="Fit all tables" shortcut="Ctrl 0" onClick={fit}>
          <Maximize />
        </ZoomButton>
      </div>
    </div>
  );
}

function ZoomButton({
  label,
  shortcut,
  disabled,
  onClick,
  children,
}: {
  label: string;
  shortcut: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tooltip content={label} shortcut={shortcut}>
      <button
        type="button"
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
        className="flex size-7 items-center justify-center text-muted-foreground outline-none hover:bg-surface-2 hover:text-foreground focus-visible:shadow-[inset_0_0_0_1px_var(--primary)] disabled:pointer-events-none disabled:opacity-35 [&_svg]:size-3.5"
      >
        {children}
      </button>
    </Tooltip>
  );
}

/**
 * Where a column's row sits on its card, in canvas coordinates: the middle of the row, kept
 * inside the visible part of the column list when the row is scrolled out of view. Falls back
 * to the title bar while the columns are loading.
 */
function rowY(table: BuilderTable, column: string, relations: Relations, scroll: number): number {
  const columns = relations[tableKey(table)]?.columns;
  const index = columns?.findIndex((c) => c.name === column) ?? -1;
  if (!columns || index < 0) return table.y + HEAD_H / 2;
  const listTop = table.y + 1 + HEAD_H;
  const listHeight = Math.min(LIST_MAX_H, LIST_PAD * 2 + columns.length * ROW_H);
  const y = listTop + LIST_PAD + index * ROW_H + ROW_H / 2 - scroll;
  return Math.min(listTop + listHeight - 6, Math.max(listTop + 6, y));
}

/**
 * One curve per joined column pair, from the column's row on one card to the matching row on
 * the other, leaving from the sides that face each other. A join without columns yet is drawn
 * between the title bars.
 */
function joinLines(j: BuilderJoin, tables: BuilderTable[], relations: Relations, scrolls: Record<string, number>) {
  const a = tables.find((t) => t.id === j.left);
  const b = tables.find((t) => t.id === j.right);
  if (!a || !b) return [];
  const aLeftOfB = a.x + CARD_W / 2 <= b.x + CARD_W / 2;
  const x1 = aLeftOfB ? a.x + CARD_W : a.x;
  const x2 = aLeftOfB ? b.x : b.x + CARD_W;
  const bend = Math.max(40, Math.abs(x2 - x1) / 2) * (aLeftOfB ? 1 : -1);
  const pairs = j.on.length > 0 ? j.on : [null];
  return pairs.map((pair) => {
    const y1 = pair ? rowY(a, pair.leftColumn, relations, scrolls[a.id] ?? 0) : a.y + HEAD_H / 2;
    const y2 = pair ? rowY(b, pair.rightColumn, relations, scrolls[b.id] ?? 0) : b.y + HEAD_H / 2;
    return {
      path: `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`,
      x1,
      y1,
      x2,
      y2,
      midX: (x1 + x2) / 2,
      midY: (y1 + y2) / 2,
    };
  });
}

function TableCard({
  table,
  first,
  detail,
  failed,
  problem,
  shown,
  joined,
  scale,
  onScrollList,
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
  /** The canvas zoom, so dragging follows the pointer. */
  scale: number;
  onScrollList: (top: number) => void;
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
      data-card
      style={{ left: table.x, top: table.y, width: CARD_W }}
      className={cn(
        "absolute cursor-default border bg-surface shadow-[0_4px_14px_-6px_rgb(0_0_0/0.4)]",
        problem ? "border-danger" : "border-border-strong",
      )}
    >
      <div
        style={{ height: HEAD_H }}
        className="flex cursor-grab touch-none items-center gap-1.5 border-b border-border bg-surface-2 pr-1 pl-1.5 select-none active:cursor-grabbing"
        onPointerDown={(e) => {
          if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          grab.current = { dx: e.clientX / scale - table.x, dy: e.clientY / scale - table.y };
        }}
        onPointerMove={(e) => {
          const g = grab.current;
          if (!g) return;
          // The release went somewhere else: stop dragging.
          if ((e.buttons & 1) === 0) {
            grab.current = null;
            return;
          }
          onMove(Math.round(e.clientX / scale - g.dx), Math.round(e.clientY / scale - g.dy));
        }}
        onPointerUp={() => (grab.current = null)}
        onPointerCancel={() => (grab.current = null)}
        onLostPointerCapture={() => (grab.current = null)}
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

      <div
        data-card-scroll
        className="max-h-[264px] overflow-y-auto py-1"
        onScroll={(e) => onScrollList(e.currentTarget.scrollTop)}
      >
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
