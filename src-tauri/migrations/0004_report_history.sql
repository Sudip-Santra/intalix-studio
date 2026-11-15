-- Reports generated from the SQL Editor, newest first in the Reports page.
--
-- Each row is a snapshot of what produced the files: the SQL, the filters and their values,
-- and the template (with the orientation chosen), so "Run again" reproduces the report even
-- if the saved query or template has changed or been deleted since. `files` lists where the
-- files were saved. No result data and no credentials are stored.
CREATE TABLE report_history (
    id              TEXT PRIMARY KEY NOT NULL,
    title           TEXT NOT NULL,
    query_id        TEXT,
    query_name      TEXT NOT NULL,
    sql_text        TEXT NOT NULL,
    variables       TEXT NOT NULL CHECK (json_valid(variables) AND json_type(variables) = 'array'),
    filter_values   TEXT NOT NULL CHECK (json_valid(filter_values) AND json_type(filter_values) = 'object'),
    template_name   TEXT NOT NULL,
    template        TEXT NOT NULL CHECK (json_valid(template) AND json_type(template) = 'object'),
    connection_id   TEXT,
    connection_name TEXT NOT NULL,
    database_name   TEXT NOT NULL,
    row_count       INTEGER NOT NULL,
    files           TEXT NOT NULL CHECK (json_valid(files) AND json_type(files) = 'array'),
    warnings        TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(warnings) AND json_type(warnings) = 'array'),
    duration_ms     INTEGER NOT NULL,
    created_at      TEXT NOT NULL
);

CREATE INDEX report_history_created ON report_history (created_at DESC);
