import { transform } from "esbuild";

export async function syntax(code: string, file: string) {
  const loader = file.endsWith(".tsx") ? "tsx" : file.endsWith(".ts") ? "ts" : file.endsWith(".jsx") ? "jsx" : "js";
  // Transform only. Never import, bundle, or execute model-generated code.
  const result = await transform(code, { loader, logLevel:"silent", target:"es2022" });
  if (result.warnings.length) throw Error("REVIEW_REQUIRED");
}
