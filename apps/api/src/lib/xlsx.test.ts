import { describe, expect, it } from "vitest";
import { buildXlsx, columnLetter, crc32 } from "./xlsx.js";

/** Reads the entries of a stored (uncompressed) ZIP, enough to look inside our .xlsx. */
function unzip(buf: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  let p = 0;
  while (buf.readUInt32LE(p) === 0x04034b50) {
    const size = buf.readUInt32LE(p + 18);
    const nameLen = buf.readUInt16LE(p + 26);
    const extra = buf.readUInt16LE(p + 28);
    const name = buf.subarray(p + 30, p + 30 + nameLen).toString("utf8");
    const start = p + 30 + nameLen + extra;
    out.set(name, buf.subarray(start, start + size).toString("utf8"));
    p = start + size;
  }
  return out;
}

describe("xlsx writer", () => {
  it("names columns like Excel", () => {
    expect([0, 25, 26, 27, 51, 52, 701, 702].map(columnLetter)).toEqual(["A", "Z", "AA", "AB", "AZ", "BA", "ZZ", "AAA"]);
  });

  it("computes the standard CRC-32", () => {
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
  });

  it("builds a valid package with every part Excel needs", () => {
    const file = buildXlsx([{ name: "Leads", columns: [{ header: "Name" }, { header: "Score" }], rows: [["Ramesh", 82]] }]);
    expect(file.subarray(0, 4).toString("binary")).toBe("PK\u0003\u0004");
    expect(file.readUInt32LE(file.length - 22)).toBe(0x06054b50); // end of central directory
    const parts = unzip(file);
    expect([...parts.keys()]).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/workbook.xml",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/worksheets/sheet1.xml",
    ]);
    const sheet = parts.get("xl/worksheets/sheet1.xml")!;
    expect(sheet).toContain('<c r="A2" s="3" t="inlineStr"><is><t xml:space="preserve">Ramesh</t></is></c>');
    expect(sheet).toContain('<c r="B2" s="3"><v>82</v></c>'); // numbers stay numbers
    expect(sheet).toContain('<autoFilter ref="A1:B2"/>');
    expect(sheet).toContain('state="frozen"');
    expect(sheet).toContain('<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>');
  });

  it("keeps Telugu text, escapes XML and never turns text into a formula", () => {
    const sheet = unzip(buildXlsx([{ name: "x", columns: [{ header: "A" }], rows: [["రమేష్ <b>&"], ["=HYPERLINK(\"evil\")"]] }])).get("xl/worksheets/sheet1.xml")!;
    expect(sheet).toContain("రమేష్ &lt;b&gt;&amp;");
    expect(sheet).toContain("=HYPERLINK(&quot;evil&quot;)");
    expect(sheet).not.toContain("<f>");
  });

  it("drops characters XML cannot hold and cleans sheet names", () => {
    const parts = unzip(buildXlsx([{ name: "Leads: V/Grand*", columns: [{ header: "A" }], rows: [[`a${String.fromCharCode(1)}b`]] }]));
    expect(parts.get("xl/worksheets/sheet1.xml")).toContain(">ab<");
    expect(parts.get("xl/workbook.xml")).toContain('name="Leads  V Grand"');
  });

  it("opens at the zoom asked for", () => {
    const zoomed = unzip(buildXlsx([{ name: "z", columns: [{ header: "A" }], rows: [], zoom: 85 }])).get("xl/worksheets/sheet1.xml")!;
    expect(zoomed).toContain('<sheetView workbookViewId="0" zoomScale="85">');
    const plain = unzip(buildXlsx([{ name: "p", columns: [{ header: "A" }], rows: [] }])).get("xl/worksheets/sheet1.xml")!;
    expect(plain).not.toContain("zoomScale");
  });

  it("writes several sheets", () => {
    const parts = unzip(buildXlsx([
      { name: "One", columns: [{ header: "A" }], rows: [] },
      { name: "Two", columns: [{ header: "B" }], rows: [] },
    ]));
    expect(parts.has("xl/worksheets/sheet2.xml")).toBe(true);
    expect(parts.get("xl/workbook.xml")).toContain('<sheet name="Two" sheetId="2" r:id="rId2"/>');
  });
});
