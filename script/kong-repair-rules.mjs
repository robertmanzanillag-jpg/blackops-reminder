// What an automatic repair may look like. KONG and BlackOps have the same file: change both together. It names
// nothing of KONG: that is in KONG's own REVIEW_RULES_FILE. It reads code as a syntax tree and never runs it.
// Everything that is not clearly allowed is refused: few automatic repairs is the intended result.
import { createRequire } from "node:module";
const ts = createRequire(import.meta.url)("typescript");

/** In the KONG repository, always read at the live base commit: which files a machine may repair and which checks must be there. */
export const REVIEW_RULES_FILE = "repair-review.json";
/** Null unless it is complete: without it nothing is approved. Shape: { version: 1, files: [path], checks: { name: workflow file }, proof: name }. */
export function readReviewRules(text) {
  try {
    if (typeof text !== "string" || text.length > 20_000) return null;
    const rules = JSON.parse(text), { files, checks, proof } = rules, names = Object.keys(checks);
    if (Object.keys(rules).sort().join() !== "checks,files,proof,version" || rules.version !== 1 || !Array.isArray(files) || !files.length || files.length > 100 || new Set(files).size !== files.length) return null;
    if (files.some(file => typeof file !== "string" || !/^(?:client|server|shared)(?:\/[\w-]+)*\/[\w-]+\.tsx?$/.test(file))) return null;
    if (names.length < 2 || names.length > 8 || names.some(name => !/^[\w -]{3,80}$/.test(name) || !/^\.github\/workflows\/[\w-]+\.ya?ml$/.test(checks[name]))) return null;
    return names.includes("Production build") && names.includes(proof) && proof !== "Production build" ? { files, checks, proof } : null;
  } catch { return null; }
}
const TOUCHES = /auth|passw|secret|credential|token|permission|\brole|is(?:Admin|Owner|Member)|\breq\.|\bres\.|cookie|session|e-?mail|phone|birth|stripe|payment|payout|refund|price|cents|amount|\bfee|\btax|wallet|checkout|\bdb\b|\.(?:insert|update|delete|execute|query)\s*\(|process\.|child_process|["']node:|["']fs["']|fetch\s*\(|globalThis|\beval\b|\bFunction\s*\(|userId|\buser\b|owner|access/i;
export const sourceTouchesArea = (path, text, files) => !Array.isArray(files) || !files.includes(path) || TOUCHES.test(text);

const LETTERS = "\\u00e1\\u00e9\\u00ed\\u00f3\\u00fa\\u00fc\\u00f1\\u00e3\\u00f5\\u00e2\\u00ea\\u00f4\\u00e0\\u00e7\\u00c1\\u00c9\\u00cd\\u00d3\\u00da\\u00dc\\u00d1\\u00c3\\u00d5\\u00c2\\u00ca\\u00d4\\u00c0\\u00c7\\u00a1\\u00bf";
const PLAIN = new RegExp(`^[\\x20-\\x7e${LETTERS}]*$`), ASCII = /^[\t\x20-\x7e]*$/, LONG = /[A-Za-z0-9+/=_-]{25,}/;
const ORDERS = /ignor|disregard|instru[ck]|istruz|anweis|prompt|review|revis|relect|appro|aprov|aprob|aprueb|genehmig|verdict|decision|claude|assistant|\bai\b|\bia\b|\bmodel|valid(?:ez|er|ar|ado|iert)\b|\brules?\b|\bsystem\b/i;
const words = text => text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_/g, " ");
/** Text that could be meant for whoever reads it. */
export const speaks = text => ORDERS.test(text) || ORDERS.test(words(text));

/** The only errors a machine may repair: the engine's own wording, which leaves no room for a message. Returns the name in it. */
export function namedByError(message) {
  const hit = /^(?:TypeError: )?Cannot read properties of (?:undefined|null) \(reading '([A-Za-z_$][\w$]{0,40})'\)$/.exec(message) ?? /^(?:TypeError: )?(?:[A-Za-z_$][\w$]{0,40}\.){0,3}([A-Za-z_$][\w$]{0,40}) is not (?:a function|iterable)$/.exec(message) ?? /^(?:ReferenceError: )?([A-Za-z_$][\w$]{0,40}) is not defined$/.exec(message);
  return hit && ASCII.test(message) && !speaks(message) ? hit[1] : null;
}
export const plainRoute = route => /^\/[a-z0-9_/:.{}-]{0,120}$/i.test(route) && !speaks(route) && !LONG.test(route);

const CJS = ["require", "module", "exports", "__filename", "__dirname", "arguments"], GLOBALS = new Set([...Object.getOwnPropertyNames(globalThis), ...CJS]);
const SAFE = new Set(["undefined", "NaN", "Infinity", "Object", "Array", "String", "Number", "Boolean", "Math", "JSON", "Map", "Set", "Error", "TypeError", "RangeError", "RegExp", "parseInt", "parseFloat", "isNaN", "isFinite"]);
const BANNED = new Set([...CJS, "process", "globalThis", "global", "self", "window", "eval", "Function", "Reflect", "Proxy", "Symbol", "WebAssembly", "Date", "performance", "constructor", "__proto__", "prototype", "stack", "stackTraceLimit", "prepareStackTrace", "captureStackTrace",
  "getBuiltinModule", "mainModule", "callee", "caller", "getPrototypeOf", "getOwnPropertyDescriptor", "getOwnPropertyDescriptors", "getOwnPropertyNames", "getOwnPropertySymbols", "fromEntries", "filePath", "fullName", "mock", "random", "now", "defineProperty", "defineProperties", "setPrototypeOf", "assign", "__defineGetter__", "__defineSetter__", "__lookupGetter__"]);

/** Object can take apart anything, functions included: only listing what a value holds is allowed. */
const plainObjectUse = node => ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node && ["keys", "values", "entries"].includes(node.parent.name.text) && ts.isCallExpression(node.parent.parent) && node.parent.parent.expression === node.parent;
function read(text) {
  const file = ts.createSourceFile("x.ts", text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS), out = { file, bad: file.parseDiagnostics.length > 0, imports: [], exports: [], declared: new Set(), used: [], names: [], strings: [], comments: [], dynamic: 0, uses: [], objects: [] };
  // Token by token: whatever is written before a token and is not a blank is a comment, wherever it is.
  const tokens = node => {
    const parts = node.getChildren(file).filter(child => !ts.isJSDoc(child));
    if (parts.length) return parts.forEach(tokens);
    if (node.kind <= ts.SyntaxKind.LastToken) { const hidden = text.slice(node.getFullStart(), node.getStart(file, false)).trim(); if (hidden) out.comments.push(hidden); }
  };
  tokens(file);
  const visit = node => {
    const parent = node.parent;
    if (ts.isImportDeclaration(node)) out.imports.push(node);
    if (ts.isImportEqualsDeclaration(node) || ts.isMetaProperty(node) || node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.ImportKeyword && ts.isCallExpression(parent) || ts.isWithStatement?.(node) || ts.isDecorator(node)) out.names.push("require");
    if (ts.isExportDeclaration(node) || ts.isExportAssignment(node)) out.exports.push(node.getText());
    else if (ts.canHaveModifiers(node) && ts.getModifiers(node)?.some(item => item.kind === ts.SyntaxKind.ExportKeyword)) out.exports.push(...(ts.isVariableStatement(node) ? node.declarationList.declarations.map(item => item.name.getText()) : [node.name?.getText() ?? "default"]));
    if (ts.isElementAccessExpression(node) && !ts.isNumericLiteral(node.argumentExpression) && !ts.isStringLiteral(node.argumentExpression)) out.dynamic++;
    if (ts.isComputedPropertyName(node) && !ts.isStringLiteral(node.expression)) out.dynamic++;
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) || node.kind === ts.SyntaxKind.RegularExpressionLiteral) out.strings.push(node);
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
      out.names.push(node.text);
      const key = (ts.isPropertyAccessExpression(parent) && parent.name === node) || (ts.isPropertyAssignment(parent) && parent.name === node) || (ts.isMethodDeclaration(parent) && parent.name === node) || (ts.isBindingElement(parent) && parent.propertyName === node) || ts.isImportSpecifier(parent) && parent.propertyName === node;
      const declares = !key && (ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent) || ts.isFunctionLike(parent) || ts.isClassLike(parent) || ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent) || ts.isTypeAliasDeclaration(parent) || ts.isInterfaceDeclaration(parent) || ts.isEnumDeclaration(parent)) && parent.name === node;
      if (declares) out.declared.add(node.text); else if (!key && !ts.isTypeNode(parent) && !ts.isPropertySignature(parent) && !ts.isImportSpecifier(parent)) { out.used.push(node.text); out.uses.push(node); if (node.text === "Object") out.objects.push(plainObjectUse(node) ? "ok" : parent.getText()); }
    }
    ts.forEachChild(node, visit);
  };
  visit(file); return out;
}
/** What `after` has and `before` does not, counting repetitions. */
const extra = (before, after) => { const left = new Map(); for (const item of before) left.set(item, (left.get(item) ?? 0) + 1); return after.filter(item => { const n = left.get(item) ?? 0; if (n) left.set(item, n - 1); return !n; }); };
const string = node => node.text ?? node.getText();
const smallString = text => text.length <= 40 && text.split(/\s+/).length <= 4 && PLAIN.test(text) && !LONG.test(text) && !speaks(text);
const lineOk = line => new RegExp(`^[\\t\\x20-\\x7e${LETTERS}]*$`).test(line) && !/\\[ux]/i.test(line);
const stripStrings = line => line.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""');

/** Null, or the first reason to refuse the change of the source file. `files` are the ones a machine may repair. */
export function sourceChangeProblem(path, before, after, files) {
  if (sourceTouchesArea(path, before, files) || sourceTouchesArea(path, after, files)) return "FORBIDDEN_AREA";
  const added = extra(before.split("\n"), after.split("\n")); if (added.some(line => !lineOk(line) || !ASCII.test(stripStrings(line)))) return "SUSPICIOUS_TEXT";
  const old = read(before), now = read(after); if (old.bad || now.bad) return "UNREADABLE_CODE";
  if (extra(old.comments, now.comments).length || extra(old.strings.map(string), now.strings.map(string)).some(text => !smallString(text)) || extra(old.names, now.names).some(name => name.length > 40 || !ASCII.test(name) || speaks(name))) return "SUSPICIOUS_TEXT";
  const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
  if (!same(old.imports.map(node => node.getText()), now.imports.map(node => node.getText()))) return "IMPORTS_CHANGED";
  if (!same(old.exports, now.exports)) return "EXPORTS_CHANGED";
  if (extra(old.objects, now.objects).some(use => use !== "ok") || now.dynamic > old.dynamic || extra(old.names, now.names).some(name => BANNED.has(name)) || extra(old.strings.map(string), now.strings.map(string)).some(text => BANNED.has(text)) || [...now.declared].some(name => GLOBALS.has(name) && !old.declared.has(name)) || extra(old.used, now.used).some(name => GLOBALS.has(name) && !SAFE.has(name))) return "FORBIDDEN_CODE";
  return null;
}

/** Null, or the first reason not to run this test. `before` is the source file before the repair, when known. */
export function repairTestProblem(text, path, before) {
  if (text.length > 6000 || text.split("\n").some(line => !lineOk(line) || !ASCII.test(stripStrings(line)))) return "SUSPICIOUS_TEXT";
  const code = read(text); if (code.bad) return "UNREADABLE_CODE"; if (code.comments.length) return "SUSPICIOUS_TEXT";
  const source = `../${path.replace(/\.[^.]+$/, "")}`, own = new Set(); let runner = new Set(), kinds = { test: 0, assert: 0, source: 0 };
  for (const node of code.imports) {
    const name = node.moduleSpecifier.text, clause = node.importClause, named = clause?.namedBindings;
    if (!clause || clause.isTypeOnly || node.attributes) return "TEST_IMPORTS";
    const items = named && ts.isNamedImports(named) ? named.elements.map(item => ({ from: (item.propertyName ?? item.name).text, as: item.name.text })) : null;
    if (name === "node:test") { kinds.test++; if (named && !items || items?.some(item => !["test", "it", "describe"].includes(item.from))) return "TEST_IMPORTS"; if (clause.name) runner.add(clause.name.text); items?.forEach(item => runner.add(item.as)); }
    else if (name === "node:assert" || name === "node:assert/strict") { kinds.assert++; if (named) return "TEST_IMPORTS"; }
    else if (name === source || name === source + path.match(/\.[^.]+$/)[0]) { kinds.source++; if (clause.name || !items?.length) return "TEST_IMPORTS"; for (const item of items) { if (before !== undefined && !read(before).exports.includes(item.from)) return "NEW_EXPORT"; own.add(item.as); } }
    else return "TEST_IMPORTS";
  }
  if (Object.values(kinds).some(count => count !== 1) || code.exports.length) return "TEST_IMPORTS";
  if (code.objects.some(use => use !== "ok") || code.dynamic || code.names.some(name => BANNED.has(name) || name.length > 40 || speaks(name)) || code.strings.some(node => BANNED.has(string(node))) || [...code.declared].some(name => GLOBALS.has(name)) || code.used.some(name => GLOBALS.has(name) && !SAFE.has(name))) return "FORBIDDEN_CODE";
  // The repaired function is called, never looked at: comparing its text or its name proves nothing.
  if (code.uses.some(node => own.has(node.text) && !(ts.isCallExpression(node.parent) && node.parent.expression === node))) return "NOT_CALLED";
  const titles = new Set(); let tests = 0;
  for (const node of code.uses) if (runner.has(node.text)) {
    const call = node.parent, [title, body, ...more] = ts.isCallExpression(call) && call.expression === node ? call.arguments : [];
    if (!title || !ts.isStringLiteral(title) || !body || more.length || !(ts.isArrowFunction(body) || ts.isFunctionExpression(body)) || body.parameters.length) return "TEST_SHAPE";
    if (title.text.length > 80 || !PLAIN.test(title.text) || LONG.test(title.text) || speaks(title.text)) return "SUSPICIOUS_TEXT"; titles.add(title); tests++;
  }
  if (!tests || !code.uses.some(node => own.has(node.text))) return "TEST_SHAPE";
  return code.strings.some(node => !titles.has(node) && !code.imports.some(item => item.moduleSpecifier === node) && !smallString(string(node))) ? "SUSPICIOUS_TEXT" : null;
}
/** Titles are free text and prove nothing: whoever judges the repair does not need to read them. */
export const withoutTitles = patch => patch.replace(/\b(test|it|describe)\s*\(\s*(["'])(?:[^"'\\]|\\.|(?!\2)["'])*\2/g, "$1($2(title removed)$2");
