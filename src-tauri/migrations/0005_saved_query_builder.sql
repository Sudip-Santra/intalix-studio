-- A saved query made in the Query Builder keeps its design (tables on the canvas, joins,
-- columns, filters) so it can be reopened there. NULL for queries written as SQL.
ALTER TABLE saved_queries ADD COLUMN builder TEXT CHECK (builder IS NULL OR json_valid(builder));
