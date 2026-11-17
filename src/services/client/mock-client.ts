/**
 * DEVELOPMENT-ONLY simulated backend. Nothing here touches a real database.
 *
 * Every result is flagged `simulated: true` so the UI can label it. Profiles live in memory
 * and disappear on reload; passwords are never kept, only a `hasStoredPassword` flag.
 *
 * To exercise the failure states while building the UI:
 *   host containing "fail"      -> connection_failed
 *   host containing "slow"      -> timeout (after the connect timeout, capped at 4s)
 *   password "wrong"            -> authentication_failed
 *   database "missing"          -> database_not_found
 *   sslMode verify-* with host containing "selfsigned" -> tls_error
 *
 * Every connection browses the same sample database from ./mock/catalog.ts.
 */
import type {
  ConnectionDraft,
  ConnectionProfile,
  ConnectionTestResult,
  IntalixClient,
  ReportRun,
  SaveConnectionResult,
  StoredTemplate,
} from "./types";
import {
  findRelation,
  generateRows,
  mockCompletionCatalog,
  mockObjects,
  mockSchemas,
  relationColumns,
  relationDetail,
} from "./mock/catalog";
import { mockBuilderSql } from "./mock/builder";
import { simulateQuery, wait } from "./mock/query";
import {
  loadMockQueries,
  mockAnalyze,
  mockCheck,
  mockComplete,
  mockRun,
  mockVariableOptions,
  removeMockQuery,
  saveMockQuery,
} from "./mock/sql";

const profiles: ConnectionProfile[] = [];
/** SSH servers whose (simulated) key the user trusted, as "host:port". */
const trustedSshHosts = new Set<string>();
const MOCK_FINGERPRINT = "SHA256:q0uM4k7hVZr1oYd3s2tXbN5e8wPpC6aLfJgH9iKmUvE";

function fail(
  category: Extract<ConnectionTestResult, { ok: false }>["category"],
  message: string,
  hint: string | null,
): Extract<ConnectionTestResult, { ok: false }> {
  return { ok: false, category, message, hint, simulated: true };
}

async function simulateTest(
  d: ConnectionDraft,
  signal?: AbortSignal,
  existingId?: string,
): Promise<ConnectionTestResult> {
  const host = d.host.toLowerCase();

  if (host.includes("slow")) {
    await wait(Math.min(d.connectTimeoutSecs * 1000, 4000), signal);
    return fail(
      "timeout",
      `No response from ${d.host}:${d.port} within ${d.connectTimeoutSecs}s.`,
      "The server may be overloaded or blocked by a firewall. Try a longer connect timeout under Advanced.",
    );
  }

  await wait(700 + Math.round(Math.random() * 500), signal);

  if (host.includes("fail")) {
    return fail(
      "connection_failed",
      `Could not reach ${d.host}:${d.port}.`,
      "Check the host name and port, and that you are on the right network or VPN.",
    );
  }
  if (d.sslMode.startsWith("verify") && host.includes("selfsigned")) {
    return fail(
      "tls_error",
      "The server certificate could not be verified.",
      "Provide the CA certificate that signed the server certificate, or ask your DBA for it.",
    );
  }
  if (d.ssh.enabled) {
    const sshHost = d.ssh.host.trim().toLowerCase();
    if (!trustedSshHosts.has(`${sshHost}:${d.ssh.port}`)) {
      return {
        ...fail(
          "ssh_host_key_unknown",
          `First connection to the SSH server ${d.ssh.host}:${d.ssh.port}.`,
          "Check the key fingerprint with your server administrator, then trust it.",
        ),
        sshHostKey: {
          host: sshHost,
          port: d.ssh.port,
          algorithm: "ssh-ed25519",
          fingerprint: MOCK_FINGERPRINT,
          previousFingerprint: null,
        },
      };
    }
    if (d.ssh.auth === "password" && d.ssh.secret === "wrong") {
      return fail(
        "ssh_auth_failed",
        `The SSH server rejected the password for user "${d.ssh.username}".`,
        "Check the SSH user and password, and that password sign-in is allowed.",
      );
    }
  }
  const hasPassword =
    d.password.length > 0 ||
    (existingId !== undefined && profiles.some((p) => p.id === existingId && p.hasStoredPassword));
  if (d.password === "wrong" || !hasPassword) {
    return fail(
      "authentication_failed",
      `Password authentication failed for user "${d.username}".`,
      hasPassword ? "Check the username and password." : "Enter the password for this user.",
    );
  }
  if (d.database === "missing") {
    return fail(
      "database_not_found",
      `Database "${d.database}" does not exist on this server.`,
      "Check the database name. Names are case-sensitive when created with quotes.",
    );
  }

  return {
    ok: true,
    serverVersion: "PostgreSQL 16.4",
    latencyMs: 12 + Math.round(Math.random() * 40),
    tls: d.sslMode === "disable" ? null : "TLS 1.3",
    simulated: true,
  };
}

export const mockClient: IntalixClient = {
  simulated: true,
  connections: {
    async list() {
      await wait(150);
      return profiles.map((p) => ({ ...p }));
    },

    test: simulateTest,

    async save(d, signal, id): Promise<SaveConnectionResult> {
      const test = await simulateTest(d, signal, id);
      if (!test.ok) return { test, profile: null };

      const now = new Date().toISOString();
      const existing = id ? profiles.find((p) => p.id === id) : undefined;
      const { password, savePassword, ssh, ...rest } = d;
      const { secret, ...sshRest } = ssh;
      const profile: ConnectionProfile = {
        ...rest,
        id: existing?.id ?? crypto.randomUUID(),
        hasStoredPassword: savePassword && (password.length > 0 || !!existing?.hasStoredPassword),
        ssh: {
          ...sshRest,
          hasStoredSecret: ssh.enabled && savePassword && (secret.length > 0 || !!existing?.ssh.hasStoredSecret),
        },
        createdAt: existing?.createdAt ?? now,
        lastConnectedAt: now,
      };
      if (existing) profiles.splice(profiles.indexOf(existing), 1, profile);
      else profiles.unshift(profile);
      return { test, profile: { ...profile } };
    },

    async remove(id) {
      await wait(120);
      const index = profiles.findIndex((p) => p.id === id);
      if (index >= 0) profiles.splice(index, 1);
    },

    async disconnect() {
      await wait(50);
    },

    async trustHostKey(host, port, fingerprint) {
      await wait(80);
      if (fingerprint !== MOCK_FINGERPRINT) throw new Error("Fingerprint does not match");
      trustedSshHosts.add(`${host.toLowerCase()}:${port}`);
    },

    async pickKeyFile() {
      await wait(50);
      return null;
    },
  },

  schema: {
    async database(connectionId) {
      await wait(120);
      const profile = profiles.find((p) => p.id === connectionId);
      return {
        name: profile?.database ?? "sample",
        serverVersion: "PostgreSQL 16.4",
        sizeBytes: 8_912_896_000,
        currentUser: profile?.username ?? "report_reader",
      };
    },
    async listSchemas() {
      await wait(180);
      return mockSchemas();
    },
    async listObjects(_connectionId, schema) {
      await wait(220);
      return mockObjects(schema);
    },
    async getRelation(_connectionId, schema, name) {
      await wait(200);
      const rel = findRelation(schema, name);
      if (!rel) throw new Error(`relation "${schema}.${name}" does not exist`);
      return relationDetail(rel);
    },
    async completionCatalog() {
      await wait(150);
      return mockCompletionCatalog();
    },
  },

  query: {
    execute: (_connectionId, sql, { rowLimit }, signal) => simulateQuery(sql, rowLimit, signal),

    async preview(_connectionId, schema, name, { rowLimit }, signal) {
      const started = performance.now();
      await wait(180 + Math.random() * 200, signal);
      const rel = findRelation(schema, name);
      if (!rel) {
        return {
          ok: false,
          category: "undefined_object",
          message: `relation "${schema}.${name}" does not exist`,
          hint: "It may have been dropped. Refresh the explorer.",
          position: null,
          durationMs: Math.round(performance.now() - started),
          simulated: true,
        };
      }
      const count = Math.min(rowLimit, rel.estimatedRows);
      return {
        ok: true,
        durationMs: Math.round(performance.now() - started),
        simulated: true,
        result: {
          columns: relationColumns(rel),
          rows: generateRows(rel, count),
          truncated: rel.estimatedRows > rowLimit,
          rowLimit,
        },
      };
    },
  },

  templates: {
    async list() {
      await wait(120);
      return loadMockTemplates();
    },

    async save(name, definition, id) {
      await wait(150);
      const list = loadMockTemplates();
      const now = new Date().toISOString();
      const existing = id ? list.find((t) => t.id === id) : undefined;
      if (id && !existing) throw new Error("This template no longer exists.");
      const saved: StoredTemplate = {
        id: existing?.id ?? crypto.randomUUID(),
        name: name.trim(),
        // Stored as a copy so later edits in the UI cannot change the saved version.
        definition: structuredClone(definition),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      storeMockTemplates([saved, ...list.filter((t) => t.id !== saved.id)]);
      return structuredClone(saved);
    },

    async remove(id) {
      await wait(100);
      storeMockTemplates(loadMockTemplates().filter((t) => t.id !== id));
    },
  },

  queries: {
    async list() {
      await wait(120);
      return loadMockQueries();
    },
    async save(draft, id) {
      await wait(150);
      return saveMockQuery(draft, id);
    },
    async remove(id) {
      await wait(100);
      removeMockQuery(id);
    },
  },

  builder: {
    sql: async (model) => mockBuilderSql(model),
  },

  reports: {
    async generate(connectionId, request, signal) {
      await wait(1400, signal);
      const stem = request.title.trim() || "Report";
      const files = [
        ...(request.pdf
          ? [
              {
                format: "pdf" as const,
                path: `C:\Reports\${stem}.pdf`,
                name: `${stem}.pdf`,
                sizeBytes: 182_400,
                pages: 4,
              },
            ]
          : []),
        ...(request.xlsx
          ? [
              {
                format: "xlsx" as const,
                path: `C:\Reports\${stem}.xlsx`,
                name: `${stem}.xlsx`,
                sizeBytes: 64_900,
                pages: null,
              },
            ]
          : []),
      ];
      const run: ReportRun = {
        id: crypto.randomUUID(),
        title: stem,
        queryId: request.queryId ?? null,
        queryName: request.queryName || stem,
        sql: request.sql,
        variables: structuredClone(request.variables),
        values: structuredClone(request.values),
        templateName: request.templateName || "Template",
        template: structuredClone(request.template),
        connectionId,
        connectionName: profiles.find((p) => p.id === connectionId)?.name ?? "Simulated",
        databaseName: profiles.find((p) => p.id === connectionId)?.database ?? "sample",
        rows: 128,
        files: files.map((f) => ({ ...f, exists: true })),
        warnings: [],
        durationMs: 1400,
        createdAt: new Date().toISOString(),
      };
      storeMockReports([run, ...loadMockReports()]);
      return { ok: true, files, reportId: run.id, rows: 128, warnings: [], fromPreview: false, durationMs: 1400 };
    },
    async preview(_connectionId, request, signal) {
      await wait(700, signal);
      const page = (request.template as { page?: { orientation?: string } } | null)?.page;
      const landscape = page?.orientation === "landscape";
      return {
        ok: true,
        pages: [mockPage(request.title, landscape, 1), mockPage(request.title, landscape, 2)],
        pageCount: 3,
        rows: 128,
        moreRows: false,
        shortened: false,
        crowded: false,
        durationMs: 700,
      };
    },
    async list() {
      await wait(150);
      return loadMockReports();
    },
    async open(id) {
      await wait(100);
      if (!loadMockReports().some((r) => r.id === id)) throw new Error("This report is no longer in the history.");
    },
    async saveCopy(id, format) {
      await wait(400);
      const file = loadMockReports()
        .find((r) => r.id === id)
        ?.files.find((f) => f.format === format);
      if (!file) throw new Error("This report has no file in that format.");
      return file.path.replace(/(\.\w+)$/, " (copy)$1");
    },
    async remove(id) {
      await wait(120);
      storeMockReports(loadMockReports().filter((r) => r.id !== id));
    },
  },

  sql: {
    analyze: async (sql, variables) => mockAnalyze(sql, variables),
    complete: async (_connectionId, sql, cursor, variables) => mockComplete(sql, cursor, variables),
    signature: async () => null,
    refreshCatalog: () => wait(200),
    check: (_connectionId, sql, variables, signal) => mockCheck(sql, variables, signal),
    run: (_connectionId, sql, variables, values, { rowLimit }, signal) =>
      mockRun(sql, variables, values, rowLimit, signal),
    variableOptions: (_connectionId, sql, signal) => mockVariableOptions(sql, signal),
    columnValues: async (_connectionId, _sql, variable, search, signal) => {
      const outcome = await mockVariableOptions("SELECT 1", signal);
      if (!outcome.ok) return outcome;
      const needle = search?.trim().toLowerCase() ?? "";
      const options = needle ? outcome.options.filter((o) => o.value.toLowerCase().includes(needle)) : outcome.options;
      return { ...outcome, options, column: `public.simulated.${variable}` };
    },
  },
};

/** A placeholder report page (the real preview is drawn by the backend). */
function mockPage(title: string, landscape: boolean, n: number): string {
  const [w, h] = landscape ? [842, 595] : [595, 842];
  const escape = (s: string) => s.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const rows = Array.from({ length: Math.floor((h - 190) / 22) }, (_, i) => {
    const y = 150 + i * 22;
    return `<rect x="40" y="${y}" width="${w - 80}" height="22" fill="${i % 2 ? "#f3f5f8" : "#fff"}"/>`;
  }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<rect width="100%" height="100%" fill="#fff"/>
${n === 1 ? `<text x="40" y="70" font-family="sans-serif" font-size="22" font-weight="700" fill="#1f2937">${escape(title || "Report")}</text>` : ""}
<rect x="40" y="120" width="${w - 80}" height="30" fill="#1e3a5f"/>${rows}
<text x="${w / 2}" y="${h / 2}" text-anchor="middle" font-family="sans-serif" font-size="16" fill="#9ca3af">Simulated preview</text>
<text x="${w - 40}" y="${h - 24}" text-anchor="end" font-family="sans-serif" font-size="9" fill="#6b7280">Page ${n} of 3</text>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** Generated reports in browser previews, kept like the templates. */
const REPORTS_KEY = "intalix.simulated.reports";

function loadMockReports(): ReportRun[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(REPORTS_KEY) ?? "[]");
    return Array.isArray(parsed) ? (parsed as ReportRun[]) : [];
  } catch {
    return [];
  }
}

function storeMockReports(list: ReportRun[]) {
  try {
    localStorage.setItem(REPORTS_KEY, JSON.stringify(list.slice(0, 200)));
  } catch {
    // Storage may be unavailable or full; the preview simply won't persist.
  }
}

/** Browser previews keep templates in localStorage so they survive a reload. */
const TEMPLATES_KEY = "intalix.simulated.templates";

function loadMockTemplates(): StoredTemplate[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(TEMPLATES_KEY) ?? "[]");
    return Array.isArray(parsed) ? (parsed as StoredTemplate[]) : [];
  } catch {
    return [];
  }
}

function storeMockTemplates(list: StoredTemplate[]) {
  try {
    localStorage.setItem(TEMPLATES_KEY, JSON.stringify(list));
  } catch {
    // Storage may be unavailable or full; the preview simply won't persist.
  }
}
