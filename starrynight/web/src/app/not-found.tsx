import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Page not found · StarryNight" };

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 px-4">
      <h1 className="text-3xl font-semibold tracking-tight">Page not found</h1>
      <p className="text-muted">Check the address, or start from one of these.</p>
      <nav aria-label="StarryNight" className="flex gap-4">
        {/* "/" is a rewrite to the static studio page, so a full navigation, not next/link */}
        <a href="/" className="underline">
          Studio
        </a>
        <Link href="/boards" className="underline">
          Boards
        </Link>
        <Link href="/benchmarks" className="underline">
          Benchmarks
        </Link>
      </nav>
    </main>
  );
}
