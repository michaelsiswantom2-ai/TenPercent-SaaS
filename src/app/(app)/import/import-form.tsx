"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { MAX_BYTES, parseCsv, type ImportRow } from "@/domain/csv";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { ActionForm, Field, Submit } from "@/ui/form";
import { importCsv } from "./actions";

const SHOWN = 100;

const total = (rows: ImportRow[], pick: (r: ImportRow) => number | null) => formatMoney(rows.reduce((sum, r) => sum + (pick(r) ?? 0), 0));

export function ImportForm() {
  const [text, setText] = useState("");
  const [fileError, setFileError] = useState("");
  const result = useMemo(() => (text.trim() ? parseCsv(text) : null), [text]);

  async function choose(file: File | undefined) {
    if (!file) return;
    const tooBig = file.size > MAX_BYTES;
    setFileError(tooBig ? "This file is over 1 MB. Split it into smaller files." : "");
    setText(tooBig ? "" : await file.text());
  }

  return (
    <ActionForm action={importCsv} className="stack">
      <div className="form">
        <Field label="Choose a file" hint="A .csv file, up to 2,000 rows and 1 MB.">
          <input type="file" accept=".csv,.tsv,.txt,text/csv" onChange={(e) => choose(e.target.files?.[0])} />
        </Field>
        {fileError && <p className="note stop" role="alert">{fileError}</p>}
        <Field label="Or paste your rows" hint="Include the row of column names.">
          <textarea name="text" rows={8} value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
      </div>

      {result && (
        <section className="stack" aria-live="polite">
          <h2>Check before saving</h2>
          {result.errors.length > 0 && (
            <div className="note stop">
              <p className="strong">
                {result.rows.length ? "These rows have problems and will be left out. Fix them and import again." : "Nothing can be imported yet."}
              </p>
              <ul>
                {result.errors.slice(0, SHOWN).map((e) => (
                  <li key={e.row}>Row {e.row}: {e.message}</li>
                ))}
              </ul>
              {result.errors.length > SHOWN && <p>And {result.errors.length - SHOWN} more.</p>}
            </div>
          )}
          {result.ignored.length > 0 && <p className="note warn">We don&apos;t use these columns: {result.ignored.join(", ")}.</p>}
          {result.rows.length > 0 && (
            <>
              <p>
                {result.rows.length} {result.rows.length === 1 ? "row" : "rows"}: {total(result.rows, (r) => r.retainedCents)} retainage held,{" "}
                {total(result.rows, (r) => r.receivedCents)} received, {total(result.rows, (r) => r.billedCents)} billed.
              </p>
              {result.rows.some((r) => !r.invoiceNumber) && (
                <p className="muted small">
                  Rows without an invoice number can&apos;t be matched up if you change their amount or date later. Add invoice numbers if you can.
                </p>
              )}
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Row</th>
                      <th>GC</th>
                      <th>Job</th>
                      <th>State</th>
                      <th>Invoice</th>
                      <th>Work finished</th>
                      <th className="num">Billed</th>
                      <th className="num">Held</th>
                      <th className="num">Received</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.slice(0, SHOWN).map((r) => (
                      <tr key={r.row}>
                        <td>{r.row}</td>
                        <td>{r.gcName}</td>
                        <td>{r.jobName}</td>
                        <td>{r.state}</td>
                        <td>{r.invoiceNumber}</td>
                        <td>{formatDate(r.completedOn)}</td>
                        <td className="num">{r.billedCents === null ? "" : formatMoney(r.billedCents)}</td>
                        <td className="num">{formatMoney(r.retainedCents)}</td>
                        <td className="num">{r.receivedCents === null ? "" : formatMoney(r.receivedCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {result.rows.length > SHOWN && <p className="muted small">Showing the first {SHOWN} rows. All {result.rows.length} will be imported.</p>}
              <p className="row">
                <Submit busy="Importing…">
                  Import {result.rows.length} {result.rows.length === 1 ? "row" : "rows"}
                </Submit>
                <Link href="/jobs">Go to jobs</Link>
              </p>
            </>
          )}
        </section>
      )}
    </ActionForm>
  );
}
