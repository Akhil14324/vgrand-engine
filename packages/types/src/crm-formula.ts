/*
 * Formula columns of the CRM sheet: a small, closed expression language. It is parsed into a
 * tree and evaluated by this code only (never eval / Function), has no loops, no variables
 * and no access to anything but the row's own cell values, and is bounded in length, tokens
 * and nesting. The same code runs in the browser (cells) and on the API (export).
 *
 *   {Budget} * 0.1                       a column by its name (or key)
 *   IF({Score} >= 80, "Call now", "")    text in double quotes
 *   DAYS(TODAY(), {Created})             date arithmetic in days
 *   {Area} & " sq ft"                    joins text
 */

export const FORMULA_MAX_LENGTH = 500;
const MAX_TOKENS = 300;
const MAX_DEPTH = 30;
const MAX_TEXT = 500;

type Tok =
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "ref"; v: string }
  | { t: "id"; v: string }
  | { t: "op"; v: string }
  | { t: "(" }
  | { t: ")" }
  | { t: "," };

export type FormulaNode =
  | { k: "num"; v: number }
  | { k: "str"; v: string }
  | { k: "bool"; v: boolean }
  | { k: "ref"; name: string }
  | { k: "un"; op: string; a: FormulaNode }
  | { k: "bin"; op: string; a: FormulaNode; b: FormulaNode }
  | { k: "call"; fn: string; args: FormulaNode[] };

type Value = number | string | boolean | null;

class FormulaError extends Error {}

const FUNCTIONS: Record<string, [min: number, max: number]> = {
  IF: [2, 3], AND: [1, 20], OR: [1, 20], NOT: [1, 1],
  ROUND: [1, 2], FLOOR: [1, 1], CEIL: [1, 1], ABS: [1, 1], MIN: [1, 20], MAX: [1, 20], SUM: [1, 20], AVG: [1, 20],
  LEN: [1, 1], UPPER: [1, 1], LOWER: [1, 1], TRIM: [1, 1], CONCAT: [1, 20], LEFT: [2, 2], RIGHT: [2, 2], CONTAINS: [2, 2],
  ISBLANK: [1, 1], COALESCE: [1, 20], NUMBER: [1, 1], TEXT: [1, 1],
  TODAY: [0, 0], DAYS: [2, 2], DATEADD: [2, 2], YEAR: [1, 1], MONTH: [1, 1],
};
export const FORMULA_FUNCTIONS = Object.keys(FUNCTIONS);

function tokenize(src: string): Tok[] {
  if (src.length > FORMULA_MAX_LENGTH) throw new FormulaError(`A formula can be at most ${FORMULA_MAX_LENGTH} characters`);
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      const m = /^\d*\.?\d+(?:[eE][+-]?\d+)?/.exec(src.slice(i));
      if (!m) throw new FormulaError(`Unexpected "${ch}"`);
      out.push({ t: "num", v: Number(m[0]) });
      i += m[0].length;
    } else if (ch === '"') {
      let j = i + 1;
      let v = "";
      while (j < src.length && src[j] !== '"') {
        if (src[j] === "\\" && src[j + 1] === '"') {
          v += '"';
          j += 2;
        } else v += src[j++];
      }
      if (j >= src.length) throw new FormulaError("A text in quotes isn't closed");
      out.push({ t: "str", v });
      i = j + 1;
    } else if (ch === "{") {
      const j = src.indexOf("}", i);
      if (j < 0) throw new FormulaError("A {column} isn't closed");
      const name = src.slice(i + 1, j).trim();
      if (!name) throw new FormulaError("Empty {column}");
      out.push({ t: "ref", v: name });
      i = j + 1;
    } else if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      out.push({ t: "id", v: m[0].toUpperCase() });
      i += m[0].length;
    } else if (ch === "(" || ch === ")" || ch === ",") {
      out.push({ t: ch });
      i++;
    } else {
      const two = src.slice(i, i + 2);
      if (["<=", ">=", "<>", "!=", "=="].includes(two)) {
        out.push({ t: "op", v: two === "!=" ? "<>" : two === "==" ? "=" : two });
        i += 2;
      } else if ("+-*/%^&=<>".includes(ch)) {
        out.push({ t: "op", v: ch });
        i++;
      } else throw new FormulaError(`Unexpected "${ch}"`);
    }
    if (out.length > MAX_TOKENS) throw new FormulaError("The formula is too long");
  }
  return out;
}

/** Parses a formula, or says what is wrong with it. */
export function parseFormula(src: string): { ok: true; node: FormulaNode } | { ok: false; error: string } {
  try {
    const toks = tokenize(src.trim().replace(/^=/, ""));
    if (!toks.length) return { ok: false, error: "The formula is empty" };
    let p = 0;
    const peek = () => toks[p];
    const isOp = (...ops: string[]) => {
      const t = peek();
      return t?.t === "op" && ops.includes(t.v);
    };
    const take = () => toks[p++]!;
    const expr = (d: number): FormulaNode => {
      if (d > MAX_DEPTH) throw new FormulaError("The formula is nested too deeply");
      return comparison(d + 1);
    };
    const comparison = (d: number): FormulaNode => {
      let a = concat(d);
      while (isOp("=", "<>", "<", "<=", ">", ">=")) {
        const op = (take() as { v: string }).v;
        a = { k: "bin", op, a, b: concat(d) };
      }
      return a;
    };
    const concat = (d: number): FormulaNode => {
      let a = additive(d);
      while (isOp("&")) {
        take();
        a = { k: "bin", op: "&", a, b: additive(d) };
      }
      return a;
    };
    const additive = (d: number): FormulaNode => {
      let a = term(d);
      while (isOp("+", "-")) {
        const op = (take() as { v: string }).v;
        a = { k: "bin", op, a, b: term(d) };
      }
      return a;
    };
    const term = (d: number): FormulaNode => {
      let a = unary(d);
      while (isOp("*", "/", "%")) {
        const op = (take() as { v: string }).v;
        a = { k: "bin", op, a, b: unary(d) };
      }
      return a;
    };
    const unary = (d: number): FormulaNode => {
      if (d > MAX_DEPTH) throw new FormulaError("The formula is nested too deeply");
      if (isOp("-", "+")) {
        const op = (take() as { v: string }).v;
        return { k: "un", op, a: unary(d + 1) };
      }
      const a = primary(d);
      if (isOp("^")) {
        take();
        return { k: "bin", op: "^", a, b: unary(d + 1) };
      }
      return a;
    };
    const primary = (d: number): FormulaNode => {
      const t = peek();
      if (!t) throw new FormulaError("The formula ends too early");
      p++;
      if (t.t === "num") return { k: "num", v: t.v };
      if (t.t === "str") return { k: "str", v: t.v };
      if (t.t === "ref") return { k: "ref", name: t.v };
      if (t.t === "(") {
        const e = expr(d + 1);
        if (peek()?.t !== ")") throw new FormulaError("A bracket isn't closed");
        p++;
        return e;
      }
      if (t.t === "id") {
        if (t.v === "TRUE" || t.v === "FALSE") return { k: "bool", v: t.v === "TRUE" };
        const arity = FUNCTIONS[t.v];
        if (!arity) throw new FormulaError(`Unknown function ${t.v}. Columns go in braces, like {Budget}`);
        if (peek()?.t !== "(") throw new FormulaError(`${t.v} needs brackets, like ${t.v}(…)`);
        p++;
        const args: FormulaNode[] = [];
        if (peek()?.t !== ")") {
          for (;;) {
            args.push(expr(d + 1));
            if (peek()?.t === ",") {
              p++;
              continue;
            }
            break;
          }
        }
        if (peek()?.t !== ")") throw new FormulaError(`${t.v}( isn't closed`);
        p++;
        if (args.length < arity[0] || args.length > arity[1]) throw new FormulaError(`${t.v} takes ${arity[0] === arity[1] ? arity[0] : `${arity[0]} to ${arity[1]}`} values`);
        return { k: "call", fn: t.v, args };
      }
      throw new FormulaError(`Unexpected "${t.t === "op" ? t.v : t.t}"`);
    };
    const node = expr(0);
    if (p < toks.length) throw new FormulaError("Unexpected text after the formula");
    return { ok: true, node };
  } catch (e) {
    if (e instanceof FormulaError) return { ok: false, error: e.message };
    throw e;
  }
}

/** Column names a formula reads, as written in braces. */
export function formulaRefs(node: FormulaNode): string[] {
  const out = new Set<string>();
  const walk = (n: FormulaNode) => {
    if (n.k === "ref") out.add(n.name);
    else if (n.k === "un") walk(n.a);
    else if (n.k === "bin") {
      walk(n.a);
      walk(n.b);
    } else if (n.k === "call") n.args.forEach(walk);
  };
  walk(node);
  return [...out];
}

const DAY = /^(\d{4}-\d{2}-\d{2})/;
const isBlank = (v: Value) => v === null || v === "";
const toNum = (v: Value): number => {
  if (v === null || v === "") return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  const n = Number(v.replace(/,/g, ""));
  if (Number.isFinite(n)) return n;
  throw new FormulaError(`"${v.slice(0, 30)}" isn't a number`);
};
const toText = (v: Value): string => (v === null ? "" : typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : typeof v === "number" ? numText(v) : v);
const toBool = (v: Value): boolean => (typeof v === "boolean" ? v : typeof v === "number" ? v !== 0 : !!v && v.toLowerCase() !== "false");
const numText = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));
const dayNum = (v: Value): number => {
  const m = typeof v === "string" ? DAY.exec(v) : null;
  if (!m) throw new FormulaError(`"${toText(v).slice(0, 30)}" isn't a date`);
  return Date.parse(`${m[1]}T00:00:00Z`) / 86_400_000;
};

/**
 * Works a formula out for one row. `lookup` gives a column's value by name or key (undefined
 * when there is no such column). Returns the text to show, or an error like "#ERROR: …".
 */
export function evalFormula(node: FormulaNode, lookup: (name: string) => string | undefined, ctx: { today: string }): { ok: true; value: string } | { ok: false; error: string } {
  const ev = (n: FormulaNode): Value => {
    switch (n.k) {
      case "num": return n.v;
      case "str": return n.v;
      case "bool": return n.v;
      case "ref": {
        const v = lookup(n.name);
        if (v === undefined) throw new FormulaError(`No column called {${n.name}}`);
        return v === "" ? null : v;
      }
      case "un": {
        const a = toNum(ev(n.a));
        return n.op === "-" ? -a : a;
      }
      case "bin": {
        const av = ev(n.a);
        const bv = ev(n.b);
        if (n.op === "&") return (toText(av) + toText(bv)).slice(0, MAX_TEXT);
        if (["=", "<>", "<", "<=", ">", ">="].includes(n.op)) {
          const numeric = typeof av === "number" || typeof bv === "number";
          let c: number;
          if (numeric && !isBlank(av) && !isBlank(bv)) c = toNum(av) - toNum(bv);
          else {
            const x = toText(av).toLowerCase();
            const y = toText(bv).toLowerCase();
            c = x < y ? -1 : x > y ? 1 : 0;
          }
          return n.op === "=" ? c === 0 : n.op === "<>" ? c !== 0 : n.op === "<" ? c < 0 : n.op === "<=" ? c <= 0 : n.op === ">" ? c > 0 : c >= 0;
        }
        const a = toNum(av);
        const b = toNum(bv);
        switch (n.op) {
          case "+": return a + b;
          case "-": return a - b;
          case "*": return a * b;
          case "/":
            if (b === 0) throw new FormulaError("Division by zero");
            return a / b;
          case "%":
            if (b === 0) throw new FormulaError("Division by zero");
            return a % b;
          case "^": {
            const r = a ** b;
            if (!Number.isFinite(r)) throw new FormulaError("The number is too large");
            return r;
          }
        }
        throw new FormulaError(`Unknown operator ${n.op}`);
      }
      case "call": {
        const args = n.args;
        const all = () => args.map(ev);
        switch (n.fn) {
          case "IF": return toBool(ev(args[0]!)) ? ev(args[1]!) : args[2] ? ev(args[2]) : null;
          case "AND": return args.every((a) => toBool(ev(a)));
          case "OR": return args.some((a) => toBool(ev(a)));
          case "NOT": return !toBool(ev(args[0]!));
          case "ROUND": {
            const places = args[1] ? Math.max(0, Math.min(6, Math.trunc(toNum(ev(args[1]))))) : 0;
            const f = 10 ** places;
            return Math.round(toNum(ev(args[0]!)) * f) / f;
          }
          case "FLOOR": return Math.floor(toNum(ev(args[0]!)));
          case "CEIL": return Math.ceil(toNum(ev(args[0]!)));
          case "ABS": return Math.abs(toNum(ev(args[0]!)));
          case "MIN": return Math.min(...all().filter((v) => !isBlank(v)).map(toNum));
          case "MAX": return Math.max(...all().filter((v) => !isBlank(v)).map(toNum));
          case "SUM": return all().reduce<number>((s, v) => s + toNum(v), 0);
          case "AVG": {
            const vs = all().filter((v) => !isBlank(v)).map(toNum);
            return vs.length ? vs.reduce((s, v) => s + v, 0) / vs.length : null;
          }
          case "LEN": return toText(ev(args[0]!)).length;
          case "UPPER": return toText(ev(args[0]!)).toUpperCase();
          case "LOWER": return toText(ev(args[0]!)).toLowerCase();
          case "TRIM": return toText(ev(args[0]!)).trim();
          case "CONCAT": return all().map(toText).join("").slice(0, MAX_TEXT);
          case "LEFT": return toText(ev(args[0]!)).slice(0, Math.max(0, toNum(ev(args[1]!))));
          case "RIGHT": {
            const t = toText(ev(args[0]!));
            const k = Math.max(0, toNum(ev(args[1]!)));
            return k ? t.slice(-k) : "";
          }
          case "CONTAINS": return toText(ev(args[0]!)).toLowerCase().includes(toText(ev(args[1]!)).toLowerCase());
          case "ISBLANK": return isBlank(ev(args[0]!));
          case "COALESCE": {
            for (const a of args) {
              const v = ev(a);
              if (!isBlank(v)) return v;
            }
            return null;
          }
          case "NUMBER": return toNum(ev(args[0]!));
          case "TEXT": return toText(ev(args[0]!));
          case "TODAY": return ctx.today;
          case "DAYS": {
            const a = ev(args[0]!);
            const b = ev(args[1]!);
            if (isBlank(a) || isBlank(b)) return null;
            return Math.round(dayNum(a) - dayNum(b));
          }
          case "DATEADD": {
            const a = ev(args[0]!);
            if (isBlank(a)) return null;
            return new Date((dayNum(a) + Math.trunc(toNum(ev(args[1]!)))) * 86_400_000).toISOString().slice(0, 10);
          }
          case "YEAR": {
            const a = ev(args[0]!);
            return isBlank(a) ? null : new Date(dayNum(a) * 86_400_000).getUTCFullYear();
          }
          case "MONTH": {
            const a = ev(args[0]!);
            return isBlank(a) ? null : new Date(dayNum(a) * 86_400_000).getUTCMonth() + 1;
          }
        }
        throw new FormulaError(`Unknown function ${n.fn}`);
      }
    }
  };
  try {
    const v = ev(node);
    if (typeof v === "number" && !Number.isFinite(v)) return { ok: false, error: "#ERROR: not a number" };
    return { ok: true, value: toText(v).slice(0, MAX_TEXT) };
  } catch (e) {
    if (e instanceof FormulaError) return { ok: false, error: `#ERROR: ${e.message}` };
    throw e;
  }
}
