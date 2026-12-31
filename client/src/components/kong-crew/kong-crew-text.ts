import type { KongCrewState } from "@shared/kong-crew";
/** Never by colour alone: every place that uses these also writes the word. */
export const KONG_CREW_DOT: Record<KongCrewState, { text: string; dot: string }> = {
  trabajando: { text: "text-[#c9b2ff]", dot: "bg-[#a274ff]" },
  problema: { text: "text-[#ff8089]", dot: "bg-[#ff3347]" },
  parado: { text: "text-[#a9a4b8]", dot: "bg-[#777089]" },
  "sin datos": { text: "text-[#a9a4b8]", dot: "border border-[#777089]" },
};
