/**
 * The real client: every call goes to the Rust backend through a Tauri command.
 *
 * Cancellation: long-running calls get a request id. When the caller's AbortSignal fires we
 * send `request_cancel`, which aborts the work in Rust (and sends PostgreSQL's own cancel
 * request for running queries). The promise then rejects with an AbortError, exactly like the
 * simulated client, so the screens don't need to know which client they use.
 */
import { invoke } from "@tauri-apps/api/core";
import type { ErrorCategory, IntalixClient } from "./types";

/** Error raised for backend failures, carrying the stable category and an optional hint. */
export class ClientError extends Error {
  constructor(
    readonly category: ErrorCategory,
    message: string,
    readonly hint: string | null,
  ) {
    super(message);
    this.name = "ClientError";
  }
}

interface BackendError {
  category: ErrorCategory;
  message: string;
  hint: string | null;
}

const isBackendError = (e: unknown): e is BackendError =>
  typeof e === "object" && e !== null && "category" in e && "message" in e;

const abortError = () => new DOMException("Aborted", "AbortError");

function toError(e: unknown): Error {
  if (isBackendError(e)) return new ClientError(e.category, e.message, e.hint ?? null);
  if (e instanceof Error) return e;
  return new ClientError("internal", typeof e === "string" ? e : "Something went wrong.", null);
}

/** Plain command call; backend errors become `ClientError`s. */
async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    throw toError(e);
  }
}

/** Command call that can be cancelled through an AbortSignal. */
async function cancellable<T>(command: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw abortError();
  const requestId = crypto.randomUUID();
  const onAbort = () => {
    invoke("request_cancel", { requestId }).catch(() => {
      // Nothing to do: the request may already have finished.
    });
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const result = await invoke<T>(command, { ...args, requestId });
    if (signal?.aborted) throw abortError();
    return result;
  } catch (e) {
    if (signal?.aborted || (isBackendError(e) && e.category === "cancelled")) throw abortError();
    throw toError(e);
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

export const tauriClient: IntalixClient = {
  simulated: false,

  connections: {
    list: () => call("connections_list"),
    test: (draft, signal, existingId) =>
      cancellable("connections_test", { draft, existingId: existingId ?? null }, signal),
    save: (draft, signal, id) => cancellable("connections_save", { draft, id: id ?? null }, signal),
    remove: (id) => call("connections_delete", { id }),
    disconnect: (id) => call("connections_disconnect", { id }),
    trustHostKey: (host, port, fingerprint) => call("ssh_trust_host_key", { host, port, fingerprint }),
    pickKeyFile: () => call("ssh_pick_key_file"),
  },

  schema: {
    database: (connectionId) => call("schema_database", { connectionId }),
    listSchemas: (connectionId) => call("schema_list", { connectionId }),
    listObjects: (connectionId, schema) => call("schema_objects", { connectionId, schema }),
    getRelation: (connectionId, schema, name) => call("schema_relation", { connectionId, schema, name }),
    completionCatalog: (connectionId) => call("schema_completion", { connectionId }),
  },

  query: {
    execute: (connectionId, sql, { rowLimit }, signal) =>
      cancellable("query_execute", { connectionId, sql, rowLimit }, signal),
    preview: (connectionId, schema, name, { rowLimit }, signal) =>
      cancellable("query_preview", { connectionId, schema, name, rowLimit }, signal),
  },

  templates: {
    list: () => call("templates_list"),
    save: (name, definition, id) => call("templates_save", { draft: { name, definition }, id: id ?? null }),
    remove: (id) => call("templates_delete", { id }),
  },

  queries: {
    list: () => call("queries_list"),
    save: (draft, id) => call("queries_save", { draft, id: id ?? null }),
    remove: (id) => call("queries_delete", { id }),
  },

  builder: {
    sql: (model) => call("builder_sql", { model }),
  },

  reports: {
    generate: (connectionId, request, signal) => cancellable("report_generate", { connectionId, request }, signal),
    preview: (connectionId, request, signal) => cancellable("report_preview", { connectionId, request }, signal),
    list: () => call("reports_list"),
    open: (id, format, reveal) => call("report_open", { id, format, reveal }),
    async saveCopy(id, format) {
      try {
        return await invoke<string>("report_save_copy", { id, format });
      } catch (e) {
        // Closing the Save dialog cancels.
        if (isBackendError(e) && e.category === "cancelled") throw abortError();
        throw toError(e);
      }
    },
    remove: (id, deleteFiles) => call("report_delete", { id, deleteFiles }),
  },

  sql: {
    analyze: (sql, variables) => call("sql_analyze", { sql, variables }),
    complete: (connectionId, sql, cursor, variables) => call("sql_complete", { connectionId, sql, cursor, variables }),
    signature: (connectionId, sql, cursor) => call("sql_signature", { connectionId, sql, cursor }),
    refreshCatalog: (connectionId) => call("sql_refresh_catalog", { connectionId }),
    check: (connectionId, sql, variables, signal) => cancellable("sql_check", { connectionId, sql, variables }, signal),
    run: (connectionId, sql, variables, values, { rowLimit }, signal) =>
      cancellable("sql_run", { connectionId, sql, variables, values, rowLimit }, signal),
    variableOptions: (connectionId, sql, signal) => cancellable("sql_variable_options", { connectionId, sql }, signal),
    columnValues: (connectionId, sql, variable, search, signal) =>
      cancellable("sql_column_values", { connectionId, sql, variable, search: search || null }, signal),
  },
};
