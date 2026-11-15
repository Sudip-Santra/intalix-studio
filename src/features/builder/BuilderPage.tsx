/**
 * Query Builder: build a query without writing SQL.
 *
 * Left: saved designs and the database's tables (drag one onto the canvas). Centre: the canvas
 * with tables and joins, and below it the result and the generated SQL. Right: columns,
 * filters, sorting and joins.
 *
 * The design is turned into SQL by the backend on every change. That SQL plus the filter
 * values is exactly what the SQL Editor works with, so Run, Save and Report behave the same,
 * and "Open in SQL Editor" continues by hand where the builder stops.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import {
  AlertTriangle,
  Check,
  Eraser,
  Copy,
  FileCode2,
  FileOutput,
  Loader2,
  Play,
  Plus,
  Save,
  Search,
  Square,
  Table2,
  Trash2,
  Workflow,
} from "lucide-react";
import {
  client,
  type BuilderSql,
  type ConnectionProfile,
  type SavedQuery,
  type VariableDef,
  type VariableValue,
} from "@/services/client";
import { SqlEditor } from "@/components/sql-editor/SqlEditor";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Segmented, SegmentedItem } from "@/components/ui/segmented";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { QueryResults, type Run } from "@/features/workspace/QueryResults";
import { SEPARATOR_CLASS } from "@/features/workspace/styles";
import { useWorkspace } from "@/features/workspace/workspace-context";
import { ReportDialog } from "@/features/sql-editor/ReportDialog";
import { uniqueName, valueProblem } from "@/features/sql-editor/model";
import { Canvas, TABLE_MIME } from "./Canvas";
import { Inspector, type InspectorTab } from "./Inspector";
import {
  blankDoc,
  emptyModel,
  connect,
  docFromSaved,
  newId,
  pruneVariables,
  removeTable,
  sameDoc,
  suggestJoin,
  tableKey,
  toggleColumn,
  uniqueAlias,
  type BuilderDoc,
  type Relations,
} from "./model";

const ROW_LIMIT = 1000;
const NEW_NAME = "Untitled Design";
const isPlaceholderName = (name: string) => /^untitled design( \d+)?$/i.test(name.trim());

export interface BuilderHandoff {
  queryId: string | null;
  name: string;
  sql: string;
  variables: VariableDef[];
}

type Props = {
  profile: ConnectionProfile;
  /** True while this section is showing (keyboard shortcuts only apply then). */
  active: boolean;
  onOpenInEditor: (query: BuilderHandoff) => void;
};

export function BuilderPage({ profile, active, onOpenInEditor }: Props) {
  const { catalog, loadRelation } = useWorkspace();
  const [saved, setSaved] = useState<SavedQuery[]>([]);
  const [baseline, setBaseline] = useState<BuilderDoc>(() => blankDoc(NEW_NAME));
  const [doc, setDoc] = useState<BuilderDoc>(baseline);
  const [relations, setRelations] = useState<Relations>({});
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const [generated, setGenerated] = useState<BuilderSql>({ sql: "", problems: [] });
  const [tab, setTab] = useState<InspectorTab>("columns");
  const [selectedJoin, setSelectedJoin] = useState<string | null>(null);
  const [bottom, setBottom] = useState<"results" | "sql">("results");
  const [run, setRun] = useState<Run>({ status: "idle" });
  const [now, setNow] = useState(() => performance.now());
  const [showProblems, setShowProblems] = useState(false);
  const [tableSearch, setTableSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: "error" | "success" | "hint"; text: string } | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<(() => void) | null>(null);
  const [pendingDelete, setPendingDelete] = useState<SavedQuery | null>(null);
  const [copied, setCopied] = useState(false);
  const [pendingClear, setPendingClear] = useState(false);
  /** Bumped by Clear so the canvas goes back to its starting position and zoom. */
  const [canvasKey, setCanvasKey] = useState(0);

  /** Empties the design (tables, joins, columns, filters, sorting); the name is kept. */
  function clear() {
    setPendingClear(false);
    abortSilently();
    setDoc((d) => ({ ...d, model: emptyModel(), variables: [] }));
    setRun({ status: "idle" });
    setNotice(null);
    setShowProblems(false);
    setSelectedJoin(null);
    setTab("columns");
    setBottom("results");
    setCanvasKey((k) => k + 1);
  }

  const nameRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const runCounter = useRef(0);
  const docRef = useRef(doc);
  docRef.current = doc;
  const loading = useRef(new Set<string>());

  const changed = !sameDoc(doc, baseline);
  const designs = useMemo(() => saved.filter((q) => q.builder != null), [saved]);

  // Reloaded on each visit: the SQL Editor saves queries too.
  useEffect(() => {
    if (!active) return;
    let live = true;
    client.queries
      .list()
      .then((list) => live && setSaved(list))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [active]);

  /* ----------------------------- table details (columns, keys) ----------------------------- */

  const tableKeys = doc.model.tables.map(tableKey).join("|");
  useEffect(() => {
    for (const t of docRef.current.model.tables) {
      const key = tableKey(t);
      if (loading.current.has(key)) continue;
      loading.current.add(key);
      loadRelation(t.schema, t.name)
        .then((detail) => setRelations((r) => ({ ...r, [key]: detail })))
        .catch(() => {
          loading.current.delete(key);
          setFailed((f) => new Set(f).add(key));
        });
    }
  }, [tableKeys, loadRelation]);

  /* -------------------------------------- generated SQL -------------------------------------- */

  const modelJson = JSON.stringify(doc.model);
  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      client.builder
        .sql(docRef.current.model)
        .then((g) => live && setGenerated(g))
        .catch(
          (e: unknown) =>
            live &&
            setGenerated({
              sql: "",
              problems: [{ message: e instanceof Error ? e.message : "The query could not be built.", target: null }],
            }),
        );
    }, 120);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [modelJson]);

  const problems = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of generated.problems) if (p.target) map.set(p.target, p.message);
    return map;
  }, [generated.problems]);
  const problemIds = useMemo(() => new Set(problems.keys()), [problems]);

  /* ------------------------------------------ editing ------------------------------------------ */

  const update = useCallback((next: BuilderDoc) => {
    setNotice(null);
    setDoc(next);
  }, []);
  const setModel = (fn: (d: BuilderDoc) => BuilderDoc["model"]) =>
    setDoc((d) => {
      setNotice(null);
      return pruneVariables({ ...d, model: fn(d) });
    });

  const addTable = useCallback(
    (schema: string, name: string, x?: number, y?: number) => {
      const current = docRef.current.model;
      const n = current.tables.length;
      const table = {
        id: newId(),
        schema,
        name,
        alias: uniqueAlias(name, current.tables),
        x: x ?? 40 + (n % 4) * 360,
        y: y ?? 40 + Math.floor(n / 4) * 330 + (n % 2) * 24,
      };
      setNotice(null);
      setDoc((d) => ({ ...d, model: { ...d.model, tables: [...d.model.tables, table] } }));
      if (n === 0) return;
      // Join it to what is already there, using the keys that link them.
      const others = current.tables;
      Promise.all(
        [table, ...others].map((t) =>
          loadRelation(t.schema, t.name).then(
            (detail) => [tableKey(t), detail] as const,
            () => null,
          ),
        ),
      )
        .then((loaded) => {
          const details: Relations = Object.fromEntries(loaded.filter((x) => x !== null));
          setDoc((d) => {
            const still = d.model.tables.find((t) => t.id === table.id);
            const linked = d.model.joins.some((j) => j.left === table.id || j.right === table.id);
            if (!still || linked) return d;
            const join = suggestJoin(
              still,
              d.model.tables.filter((t) => t.id !== table.id),
              details,
            );
            if (!join) {
              setNotice({
                tone: "hint",
                text: `${still.alias} has no key linking it to the other tables. Drag one of its columns onto the matching column of another table to join them.`,
              });
              return d;
            }
            return { ...d, model: { ...d.model, joins: [...d.model.joins, join] } };
          });
        })
        .catch(() => undefined);
    },
    [loadRelation],
  );

  /* ------------------------------------------ running ------------------------------------------ */

  const abortSilently = () => {
    const controller = abortRef.current;
    abortRef.current = null;
    controller?.abort();
  };
  useEffect(() => abortSilently, []);
  useEffect(() => {
    if (run.status !== "running") return;
    const id = setInterval(() => setNow(performance.now()), 100);
    return () => clearInterval(id);
  }, [run.status]);

  const execute = () => {
    const sql = generated.sql;
    if (!sql) return;
    const current = docRef.current;
    if (current.variables.some((v) => v.required && valueProblem(v, v.default) != null)) {
      setShowProblems(true);
      setTab("filters");
      return;
    }
    setShowProblems(false);
    setBottom("results");
    abortSilently();
    const controller = new AbortController();
    abortRef.current = controller;
    const isCurrent = () => abortRef.current === controller;
    setRun({ status: "running", startedAt: performance.now(), sql });
    setNow(performance.now());
    const values: Record<string, VariableValue> = Object.fromEntries(current.variables.map((v) => [v.name, v.default]));
    client.sql
      .run(profile.id, sql, current.variables, values, { rowLimit: ROW_LIMIT }, controller.signal)
      .then((outcome) => {
        if (isCurrent()) setRun({ status: "done", outcome, sql, runId: ++runCounter.current });
      })
      .catch((e: unknown) => {
        if (!isCurrent()) return;
        if (e instanceof DOMException && e.name === "AbortError") setRun({ status: "cancelled", sql });
        else
          setRun({
            status: "done",
            sql,
            runId: ++runCounter.current,
            outcome: {
              ok: false,
              category: "connection_lost",
              message: "The query could not be completed.",
              hint: "Check the connection and try again.",
              position: null,
              durationMs: 0,
              simulated: client.simulated,
            },
          });
      })
      .finally(() => {
        if (isCurrent()) abortRef.current = null;
      });
  };
  const executeRef = useRef(execute);
  executeRef.current = execute;

  /* ------------------------------------- opening and saving ------------------------------------- */

  function guard(action: () => void) {
    if (changed) setPendingSwitch(() => action);
    else action();
  }

  function openDoc(next: BuilderDoc) {
    abortSilently();
    setDoc(next);
    setBaseline(next);
    setRun({ status: "idle" });
    setNotice(null);
    setShowProblems(false);
    setSelectedJoin(null);
    setTab("columns");
  }

  const startNew = () =>
    openDoc(
      blankDoc(
        uniqueName(
          NEW_NAME,
          saved.map((q) => q.name),
        ),
      ),
    );

  async function save() {
    if (saving) return;
    const current = docRef.current;
    if (!current.name.trim() || isPlaceholderName(current.name)) {
      setNotice({ tone: "error", text: "Name the design, then save." });
      requestAnimationFrame(() => {
        nameRef.current?.focus();
        nameRef.current?.select();
      });
      return;
    }
    if (!generated.sql) {
      setNotice({
        tone: "error",
        text: current.model.tables.length ? "Fix the problems shown before saving." : "Add a table before saving.",
      });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const stored = await client.queries.save(
        {
          name: current.name,
          description: "",
          sql: generated.sql,
          variables: current.variables,
          builder: current.model,
        },
        current.id || undefined,
      );
      setSaved((list) => [stored, ...list.filter((q) => q.id !== stored.id)]);
      const next = docFromSaved(stored);
      setDoc(next);
      setBaseline(next);
      setNotice({ tone: "success", text: "Saved" });
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : "The design could not be saved." });
    } finally {
      setSaving(false);
    }
  }
  const saveRef = useRef(save);
  saveRef.current = save;

  async function remove(q: SavedQuery) {
    setPendingDelete(null);
    try {
      await client.queries.remove(q.id);
      setSaved((list) => list.filter((x) => x.id !== q.id));
      if (doc.id === q.id) startNew();
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : "The design could not be deleted." });
    }
  }

  // Ctrl+S saves and Ctrl+Enter runs while this page is showing.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key.toLowerCase() === "s") {
        e.preventDefault();
        void saveRef.current();
      } else if (e.key === "Enter") {
        e.preventDefault();
        executeRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active]);

  /* -------------------------------------------- view -------------------------------------------- */

  const running = run.status === "running";
  const general = generated.problems;
  const search = tableSearch.trim().toLowerCase();
  const schemas = useMemo(
    () =>
      Object.entries(catalog ?? {})
        .map(([schema, relations]) => ({
          schema,
          tables: Object.keys(relations)
            .filter((name) => !search || name.toLowerCase().includes(search))
            .sort(),
        }))
        .filter((s) => s.tables.length > 0)
        .sort((a, b) => a.schema.localeCompare(b.schema)),
    [catalog, search],
  );
  const onCanvas = new Set(doc.model.tables.map(tableKey));

  const copySql = () => {
    navigator.clipboard
      .writeText(generated.sql)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => undefined);
  };

  return (
    <div className="flex h-full min-h-0">
      {/* ------------------------------ designs and tables ------------------------------ */}
      <aside className="flex w-[240px] shrink-0 flex-col border-r border-border bg-surface">
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-border pr-1.5 pl-4">
          <h2 className="text-[13px] font-semibold">Query Builder</h2>
          <Tooltip content="New design">
            <Button size="icon-sm" variant="ghost" aria-label="New design" onClick={() => guard(startNew)}>
              <Plus />
            </Button>
          </Tooltip>
        </div>
        <div className="max-h-[32%] shrink-0 overflow-y-auto border-b border-border py-1.5">
          {doc.id === "" && <DesignItem name={doc.name || NEW_NAME} detail="Not saved yet" selected />}
          {designs.map((q) => (
            <DesignItem
              key={q.id}
              name={q.name}
              detail={`${q.builder?.tables.length ?? 0} ${q.builder?.tables.length === 1 ? "table" : "tables"}`}
              selected={doc.id === q.id}
              onOpen={() => doc.id !== q.id && guard(() => openDoc(docFromSaved(q)))}
              onDelete={() => setPendingDelete(q)}
            />
          ))}
        </div>
        <div className="flex h-9 shrink-0 items-center px-4">
          <h3 className="text-[11px] font-medium text-subtle-foreground">Tables: drag onto the canvas</h3>
        </div>
        <div className="relative shrink-0 px-2 pb-2">
          <Search className="pointer-events-none absolute top-[7px] left-4 size-3.5 text-subtle-foreground" />
          <Input
            aria-label="Search tables"
            placeholder="Search tables"
            value={tableSearch}
            onChange={(e) => setTableSearch(e.target.value)}
            className="h-7 pl-7"
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pb-2">
          {!catalog && (
            <p className="mx-4 flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" /> Loading tables
            </p>
          )}
          {catalog && schemas.length === 0 && (
            <p className="mx-4 text-xs text-subtle-foreground">
              {search ? `No table matches “${tableSearch.trim()}”.` : "This database has no tables you can read."}
            </p>
          )}
          {schemas.map((s) => (
            <div key={s.schema}>
              <p className="px-4 pt-2 pb-1 text-[11px] font-medium text-subtle-foreground">{s.schema}</p>
              {s.tables.map((name) => (
                <button
                  key={name}
                  type="button"
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData(TABLE_MIME, JSON.stringify({ schema: s.schema, name }));
                    e.dataTransfer.effectAllowed = "copy";
                  }}
                  onDoubleClick={() => addTable(s.schema, name)}
                  title="Drag onto the canvas, or double-click to add"
                  className="flex h-7 w-full cursor-grab items-center gap-2 pr-3 pl-4 text-left text-xs outline-none hover:bg-surface-2 focus-visible:bg-surface-2 active:cursor-grabbing"
                >
                  <Table2 className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                  {onCanvas.has(`${s.schema}.${name}`) && <Check className="size-3 shrink-0 text-subtle-foreground" />}
                </button>
              ))}
            </div>
          ))}
        </div>
      </aside>

      {/* ------------------------------------ builder ------------------------------------ */}
      <section className="flex min-w-0 flex-1 flex-col bg-background">
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-surface px-3">
          <Input
            ref={nameRef}
            aria-label="Design name"
            value={doc.name}
            maxLength={120}
            onChange={(e) => update({ ...doc, name: e.target.value })}
            className="h-7 max-w-[240px] min-w-[120px] border-transparent bg-transparent px-1.5 text-[13px] font-semibold hover:border-border focus-visible:bg-surface-2"
          />
          {notice && notice.tone !== "hint" ? (
            <span
              role={notice.tone === "error" ? "alert" : "status"}
              className={cn("min-w-0 truncate text-[11px]", notice.tone === "error" ? "text-danger" : "text-success")}
              title={notice.text}
            >
              {notice.text}
            </span>
          ) : (
            (changed || doc.id === "") && (
              <span className="shrink-0 text-[11px] text-subtle-foreground">
                {doc.id === "" ? "Not saved yet" : "Unsaved changes"}
              </span>
            )
          )}

          <div className="ml-auto flex shrink-0 items-center gap-2">
            <Tooltip content="Remove everything from the canvas and start again">
              <Button
                size="sm"
                variant="ghost"
                className="text-danger hover:bg-danger-soft hover:text-danger"
                disabled={doc.model.tables.length === 0}
                onClick={() => setPendingClear(true)}
              >
                <Eraser /> Clear
              </Button>
            </Tooltip>
            <Tooltip content="Continue by hand: opens the generated SQL in the SQL Editor">
              <Button
                size="sm"
                variant="ghost"
                disabled={!generated.sql}
                onClick={() =>
                  onOpenInEditor({
                    queryId: doc.id || null,
                    name: doc.name,
                    sql: generated.sql,
                    variables: structuredClone(doc.variables),
                  })
                }
              >
                <FileCode2 /> Open in SQL Editor
              </Button>
            </Tooltip>
            <Tooltip content="Generate a PDF or Excel report">
              <Button size="sm" onClick={() => setReportOpen(true)} disabled={!generated.sql}>
                <FileOutput /> Report
              </Button>
            </Tooltip>
            <Tooltip content="Save" shortcut="Ctrl+S">
              <Button size="sm" onClick={() => void save()} disabled={saving}>
                {saving ? <Loader2 className="animate-spin" /> : <Save />} Save
              </Button>
            </Tooltip>
            {running ? (
              <Button size="sm" variant="danger" onClick={() => abortRef.current?.abort()}>
                <Square className="fill-current" /> Cancel
              </Button>
            ) : (
              <Tooltip content="Run the query" shortcut="Ctrl+Enter">
                <Button size="sm" variant="primary" onClick={execute} disabled={!generated.sql}>
                  <Play className="fill-current" /> Run
                </Button>
              </Tooltip>
            )}
          </div>
        </div>

        <Group orientation="horizontal" className="min-h-0 flex-1">
          <Panel minSize={360}>
            <Group orientation="vertical" className="h-full">
              <Panel defaultSize="58%" minSize={140}>
                <div className="flex h-full min-h-0 flex-col">
                  {(general.length > 0 || notice?.tone === "hint") && (
                    <ul className="shrink-0 border-b border-warning/40 bg-warning-soft px-3 py-1.5 text-xs">
                      {general.map((p) => (
                        <li key={p.message} className="flex items-start gap-2 py-0.5">
                          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />
                          {p.message}
                        </li>
                      ))}
                      {general.length === 0 && notice?.tone === "hint" && (
                        <li className="flex items-start gap-2 py-0.5">
                          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />
                          {notice.text}
                        </li>
                      )}
                    </ul>
                  )}
                  <div className="min-h-0 flex-1">
                    <Canvas
                      key={canvasKey}
                      model={doc.model}
                      relations={relations}
                      failed={failed}
                      problemIds={problemIds}
                      selectedJoin={selectedJoin}
                      onAddTable={addTable}
                      onMoveTable={(id, x, y) =>
                        setDoc((d) => ({
                          ...d,
                          model: { ...d.model, tables: d.model.tables.map((t) => (t.id === id ? { ...t, x, y } : t)) },
                        }))
                      }
                      onRemoveTable={(id) => setModel((d) => removeTable(d.model, id))}
                      onToggleColumn={(table, column) => setModel((d) => toggleColumn(d.model, table, column))}
                      onConnect={(from, to) => {
                        setModel((d) => connect(d.model, from, to));
                        setTab("joins");
                      }}
                      onSelectJoin={(id) => {
                        setSelectedJoin(id);
                        setTab("joins");
                      }}
                    />
                  </div>
                </div>
              </Panel>
              <Separator className={cn("h-px", SEPARATOR_CLASS)} />
              <Panel minSize={110}>
                <div className="flex h-full min-h-0 flex-col">
                  <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border bg-surface px-2">
                    <Segmented
                      value={bottom}
                      onValueChange={(v) => setBottom(v as "results" | "sql")}
                      aria-label="Result or SQL"
                      className="border-0 bg-transparent"
                    >
                      <SegmentedItem value="results" className="h-8 px-2.5 text-xs">
                        Result
                      </SegmentedItem>
                      <SegmentedItem value="sql" className="h-8 px-2.5 text-xs">
                        SQL
                      </SegmentedItem>
                    </Segmented>
                    {bottom === "sql" && generated.sql && (
                      <Button size="sm" variant="ghost" className="ml-auto" onClick={copySql}>
                        {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy SQL"}
                      </Button>
                    )}
                  </div>
                  <div className="min-h-0 flex-1">
                    {bottom === "results" ? (
                      <QueryResults run={run} now={now} rowLimit={ROW_LIMIT} />
                    ) : generated.sql ? (
                      <SqlEditor value={generated.sql} readOnly ariaLabel="Generated SQL" />
                    ) : (
                      <p className="p-4 text-xs text-subtle-foreground">
                        {doc.model.tables.length === 0
                          ? "The SQL appears here as you build the query."
                          : "The SQL appears here once the problems above are fixed."}
                      </p>
                    )}
                  </div>
                </div>
              </Panel>
            </Group>
          </Panel>
          <Separator className={cn("w-px", SEPARATOR_CLASS)} />
          <Panel defaultSize={340} minSize={300} maxSize="45%">
            <Inspector
              connectionId={profile.id}
              doc={doc}
              relations={relations}
              sql={generated.sql}
              tab={tab}
              onTab={setTab}
              selectedJoin={selectedJoin}
              onSelectJoin={setSelectedJoin}
              problems={problems}
              showProblems={showProblems}
              onChange={update}
            />
          </Panel>
        </Group>
      </section>

      <ReportDialog
        open={reportOpen}
        onOpenChange={setReportOpen}
        connectionId={profile.id}
        queryId={doc.id || null}
        queryName={doc.name}
        sql={generated.sql}
        variables={doc.variables}
      />
      <ConfirmDialog
        open={pendingSwitch !== null}
        title="Discard unsaved changes?"
        description={`"${doc.name}" has changes that haven't been saved. Continuing discards them.`}
        confirmLabel="Discard changes"
        tone="danger"
        onConfirm={() => {
          pendingSwitch?.();
          setPendingSwitch(null);
        }}
        onCancel={() => setPendingSwitch(null)}
      />
      <ConfirmDialog
        open={pendingClear}
        title="Clear the canvas?"
        description={
          doc.id
            ? "All tables, joins, columns, filters and sorting are removed. The saved design changes only when you save."
            : "All tables, joins, columns, filters and sorting are removed."
        }
        confirmLabel="Clear"
        tone="danger"
        onConfirm={clear}
        onCancel={() => setPendingClear(false)}
      />
      <ConfirmDialog
        open={pendingDelete !== null}
        title={`Delete ${pendingDelete?.name ?? "design"}?`}
        description="The saved design and its filters are deleted. This can't be undone."
        confirmLabel="Delete design"
        tone="danger"
        onConfirm={() => pendingDelete && void remove(pendingDelete)}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}

function DesignItem({
  name,
  detail,
  selected,
  onOpen,
  onDelete,
}: {
  name: string;
  detail: string;
  selected: boolean;
  onOpen?: () => void;
  onDelete?: () => void;
}) {
  return (
    <div className={cn("group relative flex", selected && "bg-surface-2")}>
      {selected && <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-primary" />}
      <button
        type="button"
        onClick={onOpen}
        aria-current={selected ? "true" : undefined}
        className="flex min-w-0 flex-1 items-center gap-2.5 py-1.5 pr-1 pl-4 text-left outline-none hover:bg-surface-2 focus-visible:bg-surface-2"
      >
        <Workflow className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium">{name}</span>
          <span className="block truncate text-[11px] text-subtle-foreground">{detail}</span>
        </span>
      </button>
      {onDelete && (
        <button
          type="button"
          aria-label={`Delete ${name}`}
          title="Delete design"
          onClick={onDelete}
          className="flex w-8 shrink-0 items-center justify-center text-muted-foreground opacity-0 outline-none group-hover:opacity-100 hover:text-danger focus-visible:opacity-100"
        >
          <Trash2 className="size-3.5" />
        </button>
      )}
    </div>
  );
}
