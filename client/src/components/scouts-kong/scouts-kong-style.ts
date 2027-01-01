export const focus = "outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black";
const button = `inline-flex min-h-12 items-center justify-center gap-2 rounded-full px-4 text-center text-base font-semibold leading-tight disabled:cursor-default disabled:opacity-60 ${focus}`;
export const main = `${button} bg-[#7c3aed] text-white hover:bg-[#8b4bf5]`;
export const quiet = `${button} border border-[#5d5870] text-white hover:bg-[#17131f]`;
export const chip = `min-h-11 rounded-full bg-[#25212f] px-4 text-[15px] text-white hover:bg-[#34303f] disabled:cursor-default disabled:opacity-60 ${focus}`;
export const textLink = `inline-flex min-h-11 items-center gap-1.5 rounded text-[15px] text-[#c9b2ff] underline underline-offset-4 disabled:opacity-60 ${focus}`;
export const field = `mt-1 block w-full rounded-xl border border-[#777089] bg-black px-3 py-2.5 text-base text-white placeholder:text-[#a9a4b8] ${focus}`;
export const wrap = "whitespace-pre-wrap [overflow-wrap:anywhere]";
