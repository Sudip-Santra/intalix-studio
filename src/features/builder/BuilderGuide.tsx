/**
 * How the Query Builder works, step by step. Fills the right panel while the canvas is empty;
 * afterwards it is a collapsible section at the bottom of the panel (like the SQL Editor's
 * guide).
 */
import { KeyRound, Link2 } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { GuideSection, Key } from "@/features/sql-editor/VariablesPanel";

/** A term being explained, followed by its explanation. */
function Term({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <li>
      <span className="font-medium text-foreground">{name}</span> · {children}
    </li>
  );
}

const JOIN_KINDS: { name: string; what: string }[] = [
  { name: "Matching rows only", what: "rows that have a match in both tables. The usual choice." },
  { name: "All of the first table", what: "every row of it, with the other table filled in where it matches." },
  { name: "All of the second table", what: "the same, the other way round." },
  { name: "All rows of both", what: "every row of both tables, matched where possible." },
];

const SUMMARIES: { name: string; what: string }[] = [
  { name: "Each value", what: "no summary: the column as it is." },
  { name: "Count", what: "how many rows have a value." },
  { name: "Count unique", what: "how many different values there are." },
  { name: "Sum / Average", what: "the total or the mean of a number column." },
  { name: "Smallest / Largest", what: "the lowest or highest number, or the first or last date." },
  { name: "Row count", what: "its own button: the number of rows in each group." },
];

const COMPARISONS: { name: string; what: string }[] = [
  { name: "Text", what: "is, is not, contains, starts with, ends with." },
  { name: "Number", what: "is, is more than, is at least, is less than, is at most." },
  { name: "Date", what: "is between (two dates, both included), is on, is before, is after." },
  { name: "Yes / no", what: "is yes, is no." },
  { name: "Is one of", what: "tick several values from a list of the column's own values." },
  { name: "Is empty / is not empty", what: "rows where the column has no value, or has one." },
];

export function BuilderGuide() {
  return (
    <div className="text-xs leading-relaxed text-muted-foreground">
      <GuideSection title="1. Start with a table">
        <p>
          Drag a table from the list on the left onto the canvas, or double-click it. The first table is where the query
          starts.
        </p>
        <p>With one table and nothing else chosen, Run shows all its columns and rows.</p>
      </GuideSection>

      <GuideSection title="2. Join more tables">
        <p>
          Add another table and it is joined automatically when a key links the two. A line with a label appears between
          them.
        </p>
        <ul className="space-y-1.5">
          <li className="flex items-start gap-2">
            <KeyRound className="mt-0.5 size-3 shrink-0 text-warning" />
            <span>Primary key: identifies each row of the table.</span>
          </li>
          <li className="flex items-start gap-2">
            <Link2 className="mt-0.5 size-3 shrink-0 text-subtle-foreground" />
            <span>Link: this column points to a row of another table.</span>
          </li>
        </ul>
        <p>
          <span className="font-medium text-foreground">No automatic join?</span> Drag a column of one table and drop it
          on the matching column of the other, for example <code className="font-mono">customer_id</code> onto{" "}
          <code className="font-mono">id</code>. Drag a second pair to match on two columns.
        </p>
        <p>Click a join's label to choose which rows to keep:</p>
        <ul className="space-y-1.5">
          {JOIN_KINDS.map((k) => (
            <Term key={k.name} name={k.name}>
              {k.what}
            </Term>
          ))}
        </ul>
        <p>Every table must be joined to the others. One that isn't is outlined in red and the query waits.</p>
      </GuideSection>

      <GuideSection title="3. Choose columns">
        <p>
          Tick the columns you want on the tables. With nothing ticked, every column is shown. In the{" "}
          <span className="font-medium text-foreground">Columns</span> tab you can change their order, give a column its
          own heading, and remove duplicate rows.
        </p>
      </GuideSection>

      <GuideSection title="4. Totals and groups">
        <p>
          In the Columns tab, change a column from "Each value" to a summary. The other columns then become the groups,
          and the panel tells you: "One row for each region".
        </p>
        <ul className="space-y-1.5">
          {SUMMARIES.map((s) => (
            <Term key={s.name} name={s.name}>
              {s.what}
            </Term>
          ))}
        </ul>
        <p>
          Example: tick <code className="font-mono">region</code>, add <code className="font-mono">amount</code> as Sum,
          and you get the total amount for each region.
        </p>
      </GuideSection>

      <GuideSection title="5. Filters">
        <p>
          In the <span className="font-medium text-foreground">Filters</span> tab, add a filter, pick the column, how to
          compare, and the value. The comparisons depend on the column:
        </p>
        <ul className="space-y-1.5">
          {COMPARISONS.map((c) => (
            <Term key={c.name} name={c.name}>
              {c.what}
            </Term>
          ))}
        </ul>
        <div className="flex gap-2.5">
          <Checkbox checked aria-hidden tabIndex={-1} className="pointer-events-none mt-0.5" />
          <p>
            <span className="font-medium text-foreground">Ticked: the filter is on.</span> It needs a value; the query
            won't run without one.
          </p>
        </div>
        <div className="flex gap-2.5">
          <Checkbox checked={false} aria-hidden tabIndex={-1} className="pointer-events-none mt-0.5" />
          <p>
            <span className="font-medium text-foreground">Unticked: the filter is off,</span> even if a value is filled
            in. All rows pass, and you can switch it back on later.
          </p>
        </div>
        <ul className="space-y-1.5">
          <Term name="Match all / Match any">rows must pass every filter, or at least one.</Term>
          <Term name="Group">
            filters with their own all or any, for example region is North and (status is Open or status is Late).
          </Term>
          <Term name="Filter on a total">
            once the query has summaries, a filter can test one, for example Sum of amount is at least 1000.
          </Term>
        </ul>
        <p>Filters appear in the header of a report, with the values used.</p>
      </GuideSection>

      <GuideSection title="6. Sort and limit">
        <p>
          In the <span className="font-medium text-foreground">Sort</span> tab, choose the columns to order by and the
          direction; the first sort wins, the next breaks ties. "Keep only the first N rows" gives a top list, such as
          the 10 largest orders.
        </p>
      </GuideSection>

      <GuideSection title="Moving around the canvas">
        <ul className="space-y-1.5">
          <li>Drag the background to move in any direction. The canvas has no edges.</li>
          <li>Drag a table by its title to place it.</li>
          <li>
            <Key>Ctrl</Key> + wheel zooms at the pointer. <Key>Ctrl</Key> + <Key>+</Key> and <Key>Ctrl</Key> +{" "}
            <Key>−</Key> also zoom.
          </li>
          <li>
            <Key>Ctrl</Key> + <Key>0</Key> fits every table into view.
          </li>
          <li>The wheel alone scrolls; with Shift it scrolls sideways.</li>
        </ul>
      </GuideSection>

      <GuideSection title="Run, save and report">
        <ul className="space-y-1.5">
          <li>
            <Key>Ctrl</Key> + <Key>Enter</Key> runs the query. The result appears below the canvas; the SQL tab shows
            the query the builder wrote.
          </li>
          <li>
            <Key>Ctrl</Key> + <Key>S</Key> saves the design. It reopens here with the canvas as you left it.
          </li>
          <li>Report makes a PDF or Excel file with a template, like in the SQL Editor.</li>
          <li>Clear empties the canvas to start again.</li>
        </ul>
      </GuideSection>

      <GuideSection title="When you need more">
        <p>
          The builder covers joins, columns, totals, filters and sorting. For calculations, sub-queries or anything
          else, <span className="font-medium text-foreground">Open in SQL Editor</span> hands over the query so you can
          continue by hand.
        </p>
        <p>
          A design whose SQL was changed by hand and saved becomes a plain SQL query and no longer opens in the builder.
        </p>
      </GuideSection>

      <GuideSection title="Safe by design">
        <p>
          Queries only read data. Filter values are sent to PostgreSQL separately from the query, so a value can never
          change it.
        </p>
      </GuideSection>
    </div>
  );
}
