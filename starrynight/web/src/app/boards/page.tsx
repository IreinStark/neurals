import type { Metadata } from "next";
import Link from "next/link";
import { BoardsClient } from "./BoardsClient";

export const metadata: Metadata = {
  title: "Shared boards",
  description: "Open a whiteboard and share the link. Draw, add notes and pictures together in real time, and paint any part of the board in the style of a painting.",
};

export default function BoardsPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-8 px-4 py-12">
      <header className="flex flex-wrap items-baseline justify-between gap-3">
        <h1 className="text-3xl font-semibold">Boards</h1>
        <nav aria-label="Main pages" className="flex gap-4 text-sm">
          {/* "/" is a rewrite to the static studio page, so a full navigation, not next/link */}
          <a href="/" className="underline">
            Studio
          </a>
          <Link href="/benchmarks" className="underline">
            Benchmarks
          </Link>
        </nav>
      </header>
      <BoardsClient />
    </main>
  );
}
