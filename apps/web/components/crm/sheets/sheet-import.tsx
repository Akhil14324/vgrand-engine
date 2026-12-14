"use client";

import { useMemo, useState } from "react";
import { Download, FileUp } from "lucide-react";
import {
  CRM_IMPORT_DUPLICATE_MODES,
  guessImportMapping,
  importableColumns,
  parseClipboard,
  parseCsv,
  readXlsxRows,
  type CrmImportDuplicateMode,
  type CrmSheetColumnDef,
  type CrmSheetImportReport,
} from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { downloadTemplate, useSheetImport } from "@/lib/crm-sheet-hooks";
import { errText } from "../labels";

const MAX_ROWS = 5000;
const MAX_FILE = 10 * 1024 * 1024;

const DUPLICATE_LABEL: Record<CrmImportDuplicateMode, string> = {
  skip: "Leave the existing lead as it is",
  fill: "Fill only the existing lead's empty cells",
  overwrite: "Replace the existing lead's values with the file's",
};

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Reads an .xlsx or .csv file (or pasted cells) into rows of text. Phone numbers and leading zeros stay as typed. */
async function readTable(file: File): Promise<string[][]> {
  if (file.size > MAX_FILE) throw new Error("That file is over 10 MB. Split it into smaller files.");
  const name = file.name.toLowerCase();
  if (name.endsWith(".xlsx")) return readXlsxRows(new Uint8Array(await file.arrayBuffer()), inflateRaw);
  if (name.endsWith(".xls")) throw new Error("Old .xls files can't be read. In Excel, use File → Save As → .xlsx, then try again.");
  return parseCsv(await file.text());
}

export function ImportDialog({ brandId, columns, onClose }: { brandId: string; columns: CrmSheetColumnDef[]; onClose: () => void }) {
  const run = useSheetImport(brandId);
  const targets = importableColumns(columns);
  const [table, setTable] = useState<string[][] | null>(null);
  const [fileName, setFileName] = useState("");
  const [paste, setPaste] = useState("");
  const [mapping, setMapping] = useState<(string | null)[]>([]);
  const [dupes, setDupes] = useState<CrmImportDuplicateMode>("fill");
  const [report, setReport] = useState<CrmSheetImportReport | null>(null);

  const load = (rows: string[][], name: string) => {
    const clean = rows.filter((r) => r.some((c) => c.trim()));
    if (clean.length < 2) return toast.error("Nothing to import: the first row should be the column names, then one lead per row.");
    if (clean.length - 1 > MAX_ROWS) return toast.error(`At most ${MAX_ROWS.toLocaleString()} leads per import. This has ${(clean.length - 1).toLocaleString()}.`);
    setTable(clean);
    setFileName(name);
    setMapping(guessImportMapping(clean[0]!, targets));
    setReport(null);
  };

  const headers = table?.[0] ?? [];
  const body = useMemo(() => table?.slice(1) ?? [], [table]);
  const rows = useMemo(
    () =>
      body.map((r) => {
        const out: Record<string, string> = {};
        mapping.forEach((key, i) => {
          if (key && r[i]?.trim()) out[key] = r[i]!.trim();
        });
        return out;
      }),
    [body, mapping],
  );
  const mapped = mapping.filter(Boolean) as string[];
  const canSend = rows.length > 0 && (mapped.includes("name") || mapped.includes("phone") || mapped.includes("email"));

  const send = (dryRun: boolean) =>
    run.mutate(
      { rows, duplicates: dupes, dryRun },
      {
        onSuccess: (r) => {
          setReport(r);
          if (!dryRun) toast.success(`Import finished: ${r.created} added, ${r.updated} updated${r.failed ? `, ${r.failed} failed` : ""}`);
        },
        onError: (e) => toast.error(errText(e, "The import failed")),
      },
    );

  const downloadReport = () => {
    if (!report) return;
    const lines = [["Row", "Result", "Message", ...headers], ...report.rows.map((r) => [String(r.row + 1), r.status, r.message ?? "", ...(body[r.row - 1] ?? [])])];
    const blob = new Blob(["\uFEFF" + lines.map((l) => l.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "import-report.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };

  const problems = report?.rows.filter((r) => r.status === "failed" || r.status === "skipped") ?? [];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Import leads</DialogTitle>
          <DialogDescription>
            From Excel (.xlsx) or CSV, or paste cells copied from a spreadsheet. Leads already in the CRM (same phone or email) are matched, not added twice.
          </DialogDescription>
        </DialogHeader>

        {!table ? (
          <div className="space-y-3">
            <label className="flex cursor-pointer flex-col items-center gap-2 rounded-md border border-dashed p-6 text-sm hover:bg-muted/40">
              <FileUp className="size-6 text-muted-foreground" />
              Choose an .xlsx or .csv file
              <input
                type="file"
                accept=".xlsx,.csv,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="sr-only"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (!f) return;
                  try {
                    load(await readTable(f), f.name);
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : "That file couldn't be read");
                  }
                }}
              />
            </label>
            <div className="space-y-1">
              <p className="text-xs font-medium">Or paste cells (with the header row)</p>
              <Textarea rows={4} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={"Name\tPhone\tEmail\nAsha Rao\t9876543210\tasha@example.com"} />
              <Button size="sm" variant="outline" disabled={!paste.trim()} onClick={() => load(paste.includes("\t") ? parseClipboard(paste) : parseCsv(paste), "Pasted cells")}>
                Use pasted cells
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              Start from the template:
              <Button size="sm" variant="ghost" onClick={() => downloadTemplate(brandId, "xlsx").catch((e) => toast.error(errText(e, "Download failed")))}>
                <Download className="size-4" /> Excel
              </Button>
              <Button size="sm" variant="ghost" onClick={() => downloadTemplate(brandId, "csv").catch((e) => toast.error(errText(e, "Download failed")))}>
                <Download className="size-4" /> CSV
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 truncate">
                <b>{fileName}</b>: {body.length.toLocaleString()} rows
              </span>
              <Button size="sm" variant="ghost" onClick={() => { setTable(null); setReport(null); }}>
                Choose another
              </Button>
            </div>

            <div className="space-y-1">
              <p className="text-sm font-semibold">Match the file&apos;s columns</p>
              <div className="max-h-64 overflow-auto rounded-md border">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-muted text-left text-xs">
                    <tr>
                      <th className="px-2 py-1">In the file</th>
                      <th className="px-2 py-1">Example</th>
                      <th className="px-2 py-1">Goes into</th>
                    </tr>
                  </thead>
                  <tbody>
                    {headers.map((h, i) => (
                      <tr key={i} className="border-t">
                        <td className="px-2 py-1 font-medium">{h || <span className="text-muted-foreground">(no name)</span>}</td>
                        <td className="max-w-48 truncate px-2 py-1 text-muted-foreground">{body.find((r) => r[i]?.trim())?.[i] ?? ""}</td>
                        <td className="px-2 py-1">
                          <Select
                            className="h-8"
                            aria-label={`Column for ${h}`}
                            value={mapping[i] ?? ""}
                            onChange={(e) => {
                              const v = e.target.value || null;
                              setMapping(mapping.map((m, k) => (k === i ? v : m === v ? null : m)));
                              setReport(null);
                            }}
                          >
                            <option value="">Leave out</option>
                            {targets.map((c) => (
                              <option key={c.key} value={c.key}>{c.label}</option>
                            ))}
                          </Select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!canSend && <p className="text-xs text-destructive">Match at least a Name, Phone or Email column.</p>}
            </div>

            <label className="block space-y-1 text-sm">
              <span className="font-semibold">When a lead is already in the CRM</span>
              <Select value={dupes} onChange={(e) => { setDupes(e.target.value as CrmImportDuplicateMode); setReport(null); }}>
                {CRM_IMPORT_DUPLICATE_MODES.map((m) => (
                  <option key={m} value={m}>{DUPLICATE_LABEL[m]}</option>
                ))}
              </Select>
            </label>

            {report && (
              <div className="space-y-2 rounded-md border p-3 text-sm">
                <p className="font-semibold">{report.dryRun ? "Check result (nothing saved yet)" : "Import finished"}</p>
                <p>
                  {report.created} {report.dryRun ? "to add" : "added"} · {report.updated} {report.dryRun ? "to update" : "updated"} · {report.unchanged} unchanged · {report.skipped} skipped ·{" "}
                  <span className={report.failed ? "font-semibold text-destructive" : ""}>{report.failed} with problems</span>
                </p>
                {problems.length > 0 && (
                  <ul className="max-h-40 space-y-0.5 overflow-y-auto text-xs">
                    {problems.slice(0, 200).map((r) => (
                      <li key={r.row}>
                        Row {r.row + 1}: {r.status === "skipped" ? "skipped" : "not imported"}
                        {r.message ? ` – ${r.message}` : ""}
                      </li>
                    ))}
                  </ul>
                )}
                <Button size="sm" variant="outline" onClick={downloadReport}>
                  <Download className="size-4" /> Download report
                </Button>
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              {report?.dryRun !== false ? (
                <>
                  <Button variant="outline" disabled={!canSend || run.isPending} onClick={() => send(true)}>
                    {run.isPending && !report ? "Checking…" : "Check first"}
                  </Button>
                  <Button disabled={!canSend || run.isPending} onClick={() => send(false)}>
                    {run.isPending ? "Working…" : `Import ${rows.length.toLocaleString()} rows`}
                  </Button>
                </>
              ) : (
                <Button onClick={onClose}>Done</Button>
              )}
              <Button variant="ghost" onClick={onClose}>Close</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

