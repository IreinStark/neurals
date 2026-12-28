import type { Metadata } from "next";
import Link from "next/link";
import { Dashboard } from "@/benchmarks/Dashboard";
import { loadBenchmarks } from "@/benchmarks/results";

export const metadata: Metadata = {
  title: "Benchmarks",
  description: "Measured results for Neural Style: how much flicker the video method removes, live stream speed, and how close each style stays to the original.",
};
export const dynamic = "force-static"; // results are read once, when the site is built

export default function BenchmarksPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-4xl flex-col gap-8 px-4 py-12">
      <header className="flex flex-wrap items-baseline justify-between gap-3">
        <h1 className="text-3xl font-semibold">Benchmarks</h1>
        <nav aria-label="Main pages" className="flex gap-4 text-sm">
          {/* "/" is a rewrite to the static studio page, so a full navigation, not next/link */}
          <a href="/" className="underline">
            Studio
          </a>
          <Link href="/boards" className="underline">
            Boards
          </Link>
        </nav>
      </header>
      <Dashboard data={loadBenchmarks()} />
    </main>
  );
}
