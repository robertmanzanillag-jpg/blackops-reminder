// The commands of KONG's own pull request checks, read from its published branch when a check starts: nothing about them is
// written in this public repository, and a pull request cannot change which ones run. Only the plain shape those files use is
// understood; anything else stops the check instead of guessing.
export type KongCheckJob = { minutes: number; env: Record<string, string>; steps: Array<{ run: string; env: Record<string, string> }> };
const stop = (why: string): never => { throw Error(`KONG_CHECK_PLAN_${why}`); };
type Line = { indent: number; text: string; raw: string };
const lines = (source: string): Line[] => source.replace(/\r/g, "").split("\n").map(raw => ({ raw, indent: raw.length - raw.trimStart().length, text: raw.trim() }));
const skip = (line: Line) => !line.text || line.text.startsWith("#");
/** The lines that belong to `rows[at]`. */
function inside(rows: Line[], at: number) { let end = at + 1; while (end < rows.length && (!rows[end].text || rows[end].indent > rows[at].indent)) end++; return rows.slice(at + 1, end); }
function keys(rows: Line[]) {
  const first = rows.find(row => !skip(row)); if (!first) return new Map<string, { value: string; at: number }>();
  const found = new Map<string, { value: string; at: number }>();
  rows.forEach((row, at) => {
    if (skip(row) || row.indent !== first.indent) return;
    const hit = /^([\w-]+):(?:\s+(.*))?$/.exec(row.text); if (!hit || found.has(hit[1])) stop("SHAPE"); found.set(hit![1], { value: hit![2] ?? "", at });
  });
  return found;
}
function scalar(value: string) {
  if (/\$\{\{/.test(value)) stop("EXPRESSION");
  if (/^'.*'$/.test(value)) return value.slice(1, -1).replace(/''/g, "'");
  if (/^".*"$/.test(value)) { try { return String(JSON.parse(value)); } catch { stop("SHAPE"); } }
  if (/^[&*!|>{[%@`"']/.test(value) || /\s#|:\s/.test(value)) stop("SHAPE");
  return value;
}
const block = (rows: Line[], at: number) => { const own = inside(rows, at), depth = Math.min(...own.filter(row => row.text).map(row => row.indent)); return own.map(row => row.raw.slice(depth)).join("\n").trimEnd() + "\n"; };
function environment(rows: Line[], map: Map<string, { value: string; at: number }>) {
  const env = map.get("env"); if (!env) return {}; if (env.value) stop("SHAPE");
  const own = inside(rows, env.at); return Object.fromEntries([...keys(own)].map(([name, row]) => [name, scalar(row.value)]));
}
/** Jobs that run for every pull request; [] when the file is about something else. */
export function readKongWorkflow(source: string): KongCheckJob[] {
  const rows = lines(source), top = new Map<string, number>(); rows.forEach((row, at) => { const hit = row.indent === 0 && /^(?:'on'|"on"|[\w-]+):/.exec(row.text); if (hit) top.set(hit[0].replace(/['":]/g, ""), at); });
  const on = top.get("on"), jobs = top.get("jobs"); if (on === undefined || jobs === undefined) return [];
  const events = keys(inside(rows, on)), pull = events.get("pull_request"); if (!pull || pull.value || inside(inside(rows, on), pull.at).some(row => !skip(row))) return [];
  const globalEnv = environment(rows, new Map([...top].map(([name, at]) => [name, { value: rows[at].text.slice(rows[at].text.indexOf(":") + 1).trim(), at }]))), body = inside(rows, jobs);
  return [...keys(body)].map(([, row]) => {
    const own = inside(body, row.at), map = keys(own), list = map.get("steps"); if (!list || map.has("strategy") || map.has("services") || map.has("container") || map.has("needs")) stop("SHAPE");
    const minutes = Number(map.get("timeout-minutes")?.value || 30); if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) stop("SHAPE");
    const stepRows = inside(own, list!.at), marker = stepRows.find(item => !skip(item))?.indent, starts = stepRows.flatMap((item, at) => item.indent === marker && item.text.startsWith("- ") ? [at] : []), steps: KongCheckJob["steps"] = [];
    starts.forEach((from, index) => {
      const part = stepRows.slice(from, starts[index + 1]).map((item, at) => at ? item : { ...item, indent: item.indent + 2, raw: item.raw.replace("- ", "  "), text: item.text.slice(2).trim() }), step = keys(part);
      if (step.has("uses")) { if (!/^actions\/(?:checkout|setup-node)@/.test(step.get("uses")!.value)) stop("ACTION"); return; }
      const run = step.get("run"); if (!run || step.has("shell") || step.has("working-directory") || step.has("continue-on-error")) stop("SHAPE");
      const when = step.get("if")?.value; if (when === "always()") return; if (when !== undefined) stop("CONDITION");
      const text = run!.value === "|" ? block(part, run!.at) : /^[|>]/.test(run!.value) ? stop("SHAPE") : inside(part, run!.at).some(item => item.text) ? stop("SHAPE") : /^["']/.test(run!.value) ? scalar(run!.value) : run!.value;
      if (/\$\{\{/.test(text) || text.length > 20_000) stop("EXPRESSION"); steps.push({ run: text, env: environment(part, step) });
    });
    if (!steps.length) stop("EMPTY"); return { minutes, env: { ...globalEnv, ...environment(own, map) }, steps };
  });
}
