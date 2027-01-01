// Loads the rules of the owner's groups, from a private file that is NOT in this repository, as his data.
//   node --import tsx script/scouts-groups-load.ts --file=/private/path.md            (only reads and counts)
//   node --import tsx script/scouts-groups-load.ts --file=/private/path.md --apply    (writes; needs DATABASE_URL and DEFAULT_USER_ID)
// Prints counts only: logs may be public. Safe to repeat.
import "../server/env-loader";
import { readFileSync } from "node:fs";
import { getScoutStore, parseScoutGroups } from "../server/scouts-kong-store";

async function main() {
  const args = process.argv.slice(2), file = args.find(arg => arg.startsWith("--file="))?.slice(7); if (!file || args.some(arg => arg !== "--apply" && !arg.startsWith("--file="))) throw Error("USAGE");
  const groups = parseScoutGroups(readFileSync(file, "utf8")), count = (state: string) => groups.filter(group => group.rules_state === state && !group.excluded).length;
  const seen = { groups: groups.length, allowed: count("allowed"), forbidden: count("forbidden"), unknown: count("unknown"), neverProposed: groups.filter(group => group.excluded).length }; if (!groups.length) throw Error("EMPTY");
  if (!args.includes("--apply")) { console.log(JSON.stringify({ applied: false, ...seen })); return; }
  const owner = process.env.DEFAULT_USER_ID?.trim(); if (!owner || !process.env.DATABASE_URL?.trim()) throw Error("CONFIGURATION"); await (await getScoutStore()).setGroups(owner, groups, Date.now()); console.log(JSON.stringify({ applied: true, ...seen }));
}
void main().catch(error => { console.error(`Groups not loaded: ${/^(?:USAGE|EMPTY|CONFIGURATION)$/.test((error as Error).message) ? (error as Error).message : "could not read or write"}`); process.exitCode = 1; });
