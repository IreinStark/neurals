export const field = "w-full rounded-lg border border-border bg-surface px-3 py-2 focus-visible:outline-2 focus-visible:outline-accent";
export const primary =
  "rounded-lg bg-accent px-4 py-2 font-medium text-white hover:opacity-90 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:text-black";
export const secondary =
  "rounded-lg border border-border bg-surface px-4 py-2 hover:bg-background disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-accent";
export const card = "flex flex-col gap-4 rounded-xl border border-border bg-surface p-6";
export const messageOf = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong. Try again.");
