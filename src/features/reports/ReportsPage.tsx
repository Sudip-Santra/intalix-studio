/**
 * Reports: every report generated from the SQL Editor, newest first.
 *
 * Left: the history, grouped by day, with search. Right: the selected report — its files (open,
 * show in folder, save a copy), what produced it (query, filters, template, connection) and
 * the SQL. "Run again" opens Generate Report with the same settings; "Open in SQL Editor"
 * opens the query with the filter values the report used.
 *
 * Files are checked each time the page is shown, so moved or deleted files are marked missing.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  BarChart3,
  Check,
  Copy,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Loader2,
  MoreVertical,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
} from "lucide-react";
import {
  client,
  type ConnectionProfile,
  type ReportFileFormat,
  type ReportRun,
  type SavedQuery,
  type VariableDef,
} from "@/services/client";
import { SqlEditor } from "@/components/sql-editor/SqlEditor";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Tooltip } from "@/components/ui/tooltip";
import { formatBytes, formatCount } from "@/lib/format";
import { cn } from "@/lib/utils";
import { normalizeDefinition } from "@/features/templates/model";
import { ReportDialog, filterSummary, type ReportInitial } from "@/features/sql-editor/ReportDialog";
import { TYPE_LABELS, labelFromName } from "@/features/sql-editor/model";

type Props = {
  profile: ConnectionProfile;
  /** True while this section is showing; the list reloads each time it becomes active. */
  active: boolean;
  onOpenInEditor: (run: ReportRun) => void;
  onGoToEditor: () => void;
};

type Load = { status: "loading" } | { status: "ready" } | { status: "failed"; message: string };

/** Variables with the values the report used. */
const usedVariables = (run: ReportRun): VariableDef[] =>
  run.variables.map((v) => ({ ...v, default: run.values[v.name] ?? v.default }));

const timeFormat = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" });

function when(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? { date: "", time: "" }
    : { date: dateFormat.format(d), time: timeFormat.format(d) };
}

/** "Today", "Yesterday" or the date, for grouping the list. */
function dayLabel(iso: string, today = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Earlier";
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(today) - start(d)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return dateFormat.format(d);
}

/** `C:\Reports\Sales.pdf` → `C:\Reports` */
const folderOf = (path: string) => path.replace(/[\\/][^\\/]*$/, "");

const formatLabel = (f: ReportFileFormat) => (f === "pdf" ? "PDF" : "Excel");

export function ReportsPage({ profile, active, onOpenInEditor, onGoToEditor }: Props) {
  const [runs, setRuns] = useState<ReportRun[]>([]);
  const [queries, setQueries] = useState<SavedQuery[]>([]);
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [rerun, setRerun] = useState<ReportRun | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ReportRun | null>(null);

  const reload = useCallback(async (select?: string | null) => {
    try {
      const [list, saved] = await Promise.all([client.reports.list(), client.queries.list().catch(() => [])]);
      setRuns(list);
      setQueries(saved);
      setLoad({ status: "ready" });
      if (select) setSelectedId(select);
    } catch (e) {
      setLoad({ status: "failed", message: e instanceof Error ? e.message : "Reports could not be loaded." });
    }
  }, []);

  // Each visit re-checks the files on disk.
  useEffect(() => {
    if (active) void reload();
  }, [active, reload]);

  const query = search.trim().toLowerCase();
  const shown = useMemo(
    () =>
      query
        ? runs.filter((r) =>
            [r.title, r.queryName, r.templateName, r.connectionName].some((t) => t.toLowerCase().includes(query)),
          )
        : runs,
    [runs, query],
  );
  const groups = useMemo(() => {
    const out: { label: string; runs: ReportRun[] }[] = [];
    for (const run of shown) {
      const label = dayLabel(run.createdAt);
      const last = out[out.length - 1];
      if (last?.label === label) last.runs.push(run);
      else out.push({ label, runs: [run] });
    }
    return out;
  }, [shown]);

  const selected = runs.find((r) => r.id === selectedId) ?? shown[0] ?? null;

  const rerunInitial = useMemo<ReportInitial | null>(() => {
    if (!rerun) return null;
    const first = rerun.files[0];
    return {
      title: rerun.title,
      template: rerun.template,
      templateName: rerun.templateName,
      pdf: rerun.files.some((f) => f.format === "pdf"),
      xlsx: rerun.files.some((f) => f.format === "xlsx"),
      folder: first ? folderOf(first.path) : null,
    };
  }, [rerun]);
  const rerunVariables = useMemo(() => (rerun ? usedVariables(rerun) : []), [rerun]);

  return (
    <div className="flex h-full min-h-0">
      {/* ---------------------------------- history ---------------------------------- */}
      <aside className="flex w-[280px] shrink-0 flex-col border-r border-border bg-surface">
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-border pr-1.5 pl-4">
          <h2 className="text-[13px] font-semibold">
            Reports
            {runs.length > 0 && <span className="ml-1.5 font-normal text-subtle-foreground">{runs.length}</span>}
          </h2>
          <Tooltip content="Refresh">
            <Button size="icon-sm" variant="ghost" aria-label="Refresh reports" onClick={() => void reload()}>
              <RefreshCw />
            </Button>
          </Tooltip>
        </div>
        {runs.length > 0 && (
          <div className="relative border-b border-border p-2">
            <Search className="pointer-events-none absolute top-1/2 left-4 size-3.5 -translate-y-1/2 text-subtle-foreground" />
            <Input
              aria-label="Search reports"
              placeholder="Search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-7 pl-7"
            />
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto pb-2">
          {load.status === "loading" && runs.length === 0 && (
            <p className="mx-4 mt-3 flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" /> Loading
            </p>
          )}
          {load.status === "failed" && (
            <p role="alert" className="mx-4 mt-3 text-xs text-danger">
              {load.message}
            </p>
          )}
          {groups.map((g) => (
            <div key={g.label}>
              <p className="px-4 pt-3 pb-1 text-[11px] font-medium text-subtle-foreground">{g.label}</p>
              {g.runs.map((run) => (
                <HistoryItem
                  key={run.id}
                  run={run}
                  selected={run.id === selected?.id}
                  onSelect={() => setSelectedId(run.id)}
                />
              ))}
            </div>
          ))}
          {query && shown.length === 0 && runs.length > 0 && (
            <p className="mx-4 mt-3 text-xs text-subtle-foreground">No report matches “{search.trim()}”.</p>
          )}
        </div>
      </aside>

      {/* ---------------------------------- details ---------------------------------- */}
      <section className="flex min-w-0 flex-1 flex-col bg-background">
        {selected ? (
          <ReportDetails
            key={selected.id}
            run={selected}
            profile={profile}
            queries={queries}
            onRunAgain={() => setRerun(selected)}
            onOpenInEditor={() => onOpenInEditor(selected)}
            onDelete={() => setPendingDelete(selected)}
            onFilesChanged={() => void reload()}
          />
        ) : (
          load.status === "ready" && <Empty onGoToEditor={onGoToEditor} />
        )}
      </section>

      <ReportDialog
        open={rerun !== null}
        onOpenChange={(open) => !open && setRerun(null)}
        connectionId={profile.id}
        queryId={rerun?.queryId ?? null}
        queryName={rerun?.queryName ?? ""}
        sql={rerun?.sql ?? ""}
        variables={rerunVariables}
        initial={rerunInitial}
        onGenerated={(id) => void reload(id)}
      />
      <DeleteDialog
        run={pendingDelete}
        onClose={() => setPendingDelete(null)}
        onDeleted={(id) => {
          setPendingDelete(null);
          setRuns((list) => list.filter((r) => r.id !== id));
          if (selectedId === id) setSelectedId(null);
        }}
      />
    </div>
  );
}

function HistoryItem({ run, selected, onSelect }: { run: ReportRun; selected: boolean; onSelect: () => void }) {
  const { time } = when(run.createdAt);
  const missing = run.files.some((f) => !f.exists);
  const formats = run.files.map((f) => formatLabel(f.format)).join(" + ");
  return (
    <div className={cn("relative", selected && "bg-surface-2")}>
      {selected && <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-primary" />}
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected ? "true" : undefined}
        className="flex w-full min-w-0 items-center gap-2.5 py-2 pr-3 pl-4 text-left outline-none hover:bg-surface-2 focus-visible:bg-surface-2"
      >
        <FileText className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium">{run.title}</span>
          <span className="block truncate text-[11px] text-subtle-foreground">
            {time} · {formats} · {formatCount(run.rows)} {run.rows === 1 ? "row" : "rows"}
          </span>
        </span>
        {missing && (
          <Tooltip content="A file was moved or deleted">
            <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-label="A file is missing" />
          </Tooltip>
        )}
      </button>
    </div>
  );
}

function ReportDetails({
  run,
  profile,
  queries,
  onRunAgain,
  onOpenInEditor,
  onDelete,
  onFilesChanged,
}: {
  run: ReportRun;
  profile: ConnectionProfile;
  queries: SavedQuery[];
  onRunAgain: () => void;
  onOpenInEditor: () => void;
  onDelete: () => void;
  onFilesChanged: () => void;
}) {
  const [notice, setNotice] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [copying, setCopying] = useState<ReportFileFormat | null>(null);
  const [sqlCopied, setSqlCopied] = useState(false);

  const { date, time } = when(run.createdAt);
  const template = useMemo(() => normalizeDefinition(run.template), [run.template]);
  const variables = useMemo(() => usedVariables(run), [run]);
  const saved = run.queryId ? queries.find((q) => q.id === run.queryId) : undefined;
  const queryStatus = !run.queryId
    ? "Not saved"
    : !saved
      ? "Saved query was deleted"
      : saved.sql !== run.sql
        ? "Saved query has changed since"
        : null;
  const otherConnection = run.connectionId !== profile.id;

  const fail = (e: unknown, fallback: string) => {
    setNotice({ tone: "error", text: e instanceof Error ? e.message : fallback });
    // A missing file is likely why it failed; refresh the marks.
    onFilesChanged();
  };
  const open = (format: ReportFileFormat, reveal: boolean) => {
    setNotice(null);
    client.reports.open(run.id, format, reveal).catch((e: unknown) => fail(e, "The file could not be opened."));
  };
  const saveCopy = async (format: ReportFileFormat) => {
    setNotice(null);
    setCopying(format);
    try {
      const path = await client.reports.saveCopy(run.id, format);
      setNotice({ tone: "success", text: `Saved a copy to ${path}` });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) fail(e, "The copy could not be saved.");
    } finally {
      setCopying(null);
    }
  };
  const copySql = () => {
    navigator.clipboard
      .writeText(run.sql)
      .then(() => {
        setSqlCopied(true);
        window.setTimeout(() => setSqlCopied(false), 1500);
      })
      .catch(() => undefined);
  };

  return (
    <>
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-surface px-4">
        <h2 className="min-w-0 truncate text-[13px] font-semibold" title={run.title}>
          {run.title}
        </h2>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button size="sm" onClick={onOpenInEditor}>
            <FileCode2 /> Open in SQL Editor
          </Button>
          <Tooltip content="Generate it again with the same query, filters and template">
            <Button size="sm" variant="primary" onClick={onRunAgain}>
              <RotateCcw /> Run again…
            </Button>
          </Tooltip>
          <DropdownMenu>
            <Tooltip content="More actions">
              <DropdownMenuTrigger asChild>
                <Button size="icon-sm" variant="ghost" aria-label="More actions">
                  <MoreVertical />
                </Button>
              </DropdownMenuTrigger>
            </Tooltip>
            <DropdownMenuContent align="end" className="min-w-[190px]">
              <DropdownMenuItem onSelect={copySql}>
                <Copy /> Copy SQL
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={onDelete}
                className="text-danger data-[highlighted]:bg-danger-soft data-[highlighted]:text-danger [&_svg]:text-danger!"
              >
                <Trash2 /> Delete report…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[920px] space-y-6 px-6 py-5">
          <p className="text-xs text-muted-foreground">
            Generated {date} at {time} · {formatCount(run.rows)} {run.rows === 1 ? "row" : "rows"} ·{" "}
            {(run.durationMs / 1000).toFixed(1)} s
          </p>

          {/* Files */}
          <section className="space-y-2">
            <h3 className="text-[13px] font-medium">Files</h3>
            <ul className="divide-y divide-border border border-border bg-surface">
              {run.files.map((f) => {
                const Icon = f.format === "pdf" ? FileText : FileSpreadsheet;
                return (
                  <li key={f.format} className="flex items-center gap-3 px-3 py-2.5">
                    <Icon
                      className={cn("size-5 shrink-0", f.exists ? "text-muted-foreground" : "text-subtle-foreground")}
                      strokeWidth={1.75}
                    />
                    <div className="min-w-0 flex-1">
                      <p className={cn("truncate text-[13px] font-medium", !f.exists && "text-muted-foreground")}>
                        {f.name}
                      </p>
                      <p className="truncate text-[11px] text-subtle-foreground" title={f.path}>
                        {f.exists ? (
                          <>
                            {formatLabel(f.format)} · {formatBytes(f.sizeBytes)}
                            {f.pages != null && ` · ${f.pages} ${f.pages === 1 ? "page" : "pages"}`} ·{" "}
                            {folderOf(f.path)}
                          </>
                        ) : (
                          <span className="text-warning">Moved or deleted from {folderOf(f.path)}</span>
                        )}
                      </p>
                    </div>
                    {f.exists ? (
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button size="sm" variant="primary" onClick={() => open(f.format, false)}>
                          Open
                        </Button>
                        <Button size="sm" onClick={() => open(f.format, true)}>
                          <FolderOpen /> Show in folder
                        </Button>
                        <Tooltip content="Save a copy somewhere else">
                          <Button
                            size="sm"
                            onClick={() => void saveCopy(f.format)}
                            disabled={copying !== null}
                            aria-label={`Save a copy of the ${formatLabel(f.format)} file`}
                          >
                            {copying === f.format ? <Loader2 className="animate-spin" /> : <Download />} Save a copy
                          </Button>
                        </Tooltip>
                      </div>
                    ) : (
                      <Button size="sm" onClick={onRunAgain}>
                        <RotateCcw /> Run again…
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
            {notice && (
              <p
                role={notice.tone === "error" ? "alert" : "status"}
                className={cn(
                  "flex items-start gap-1.5 text-xs break-all",
                  notice.tone === "error" ? "text-danger" : "text-success",
                )}
              >
                {notice.tone === "error" ? (
                  <AlertCircle className="mt-px size-3.5 shrink-0" />
                ) : (
                  <Check className="mt-px size-3.5 shrink-0" />
                )}
                {notice.text}
              </p>
            )}
            {run.warnings.map((w) => (
              <p
                key={w}
                className="flex items-start gap-2 border border-warning/40 bg-warning-soft px-3 py-2 text-xs text-foreground"
              >
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />
                {w}
              </p>
            ))}
          </section>

          {/* What produced it */}
          <section className="space-y-2">
            <h3 className="text-[13px] font-medium">Details</h3>
            <dl className="divide-y divide-border border border-border bg-surface text-xs">
              <Fact label="Query">
                {run.queryName}
                {queryStatus && <span className="text-subtle-foreground"> · {queryStatus}</span>}
              </Fact>
              <Fact label="Template">
                {run.templateName}
                <span className="text-subtle-foreground">
                  {" "}
                  · {template.page.size} {template.page.orientation}
                </span>
              </Fact>
              <Fact label="Connection">
                {run.connectionName || "Unknown"}
                {run.databaseName && <span className="text-subtle-foreground"> · {run.databaseName}</span>}
                {otherConnection && (
                  <span className="mt-0.5 block text-subtle-foreground">
                    Run again uses the current connection, {profile.name}.
                  </span>
                )}
              </Fact>
            </dl>
          </section>

          {variables.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-[13px] font-medium">Filters</h3>
              <dl className="divide-y divide-border border border-border bg-surface text-xs">
                {variables.map((v) => (
                  <Fact key={v.name} label={v.label.trim() || labelFromName(v.name)} hint={TYPE_LABELS[v.type]}>
                    <span className={cn(!v.required && "text-subtle-foreground")}>{filterSummary(v)}</span>
                  </Fact>
                ))}
              </dl>
            </section>
          )}

          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-[13px] font-medium">Query</h3>
              <Button size="sm" variant="ghost" onClick={copySql}>
                {sqlCopied ? <Check /> : <Copy />} {sqlCopied ? "Copied" : "Copy SQL"}
              </Button>
            </div>
            <div className="h-[280px] overflow-hidden border border-border">
              <SqlEditor value={run.sql} readOnly ariaLabel={`SQL of ${run.title}`} />
            </div>
          </section>
        </div>
      </div>
    </>
  );
}

function Fact({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3 px-3 py-2">
      <dt className="w-32 shrink-0 truncate text-muted-foreground" title={hint}>
        {label}
      </dt>
      <dd className="min-w-0 flex-1 break-words">{children}</dd>
    </div>
  );
}

function Empty({ onGoToEditor }: { onGoToEditor: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
      <BarChart3 className="size-8 text-subtle-foreground" strokeWidth={1.5} />
      <div>
        <p className="text-[15px] font-semibold">No reports yet</p>
        <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
          Generate a report from the SQL Editor with the Report button. Every report you generate appears here, ready to
          open, find on disk or run again.
        </p>
      </div>
      <Button variant="primary" onClick={onGoToEditor}>
        <FileCode2 /> Open SQL Editor
      </Button>
    </div>
  );
}

/** Removing a report from the history, optionally with its files. */
function DeleteDialog({
  run,
  onClose,
  onDeleted,
}: {
  run: ReportRun | null;
  onClose: () => void;
  onDeleted: (id: string) => void;
}) {
  const [deleteFiles, setDeleteFiles] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDeleteFiles(false);
    setError(null);
    setBusy(false);
  }, [run?.id]);

  const existing = run?.files.filter((f) => f.exists) ?? [];

  async function confirm() {
    if (!run) return;
    setBusy(true);
    setError(null);
    try {
      await client.reports.remove(run.id, deleteFiles);
      onDeleted(run.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The report could not be deleted.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={run !== null} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent
        title={`Delete ${run?.title ?? "report"}?`}
        description="The report is removed from this list."
        className="w-[min(460px,calc(100vw-32px))]"
      >
        <div className="space-y-4 px-5 py-4">
          {existing.length > 0 ? (
            <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
              <Checkbox className="mt-0.5" checked={deleteFiles} onCheckedChange={(v) => setDeleteFiles(v === true)} />
              <span>
                Also delete the {existing.length === 1 ? "file" : "files"} from disk
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  {existing.map((f) => f.name).join(", ")}. This can't be undone.
                </span>
              </span>
            </label>
          ) : (
            <p className="text-xs text-muted-foreground">Its files are no longer on disk.</p>
          )}
          {error && (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void confirm()} disabled={busy}>
              {busy && <Loader2 className="animate-spin" />}
              {deleteFiles ? "Delete report and files" : "Delete report"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
