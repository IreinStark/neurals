import type { Metadata } from "next";
import Link from "next/link";
import { SUPPORT_URL } from "@/lib/site";

export const metadata: Metadata = {
  title: "Privacy",
  description: "What Neural Style keeps when you style photos, save works, sign in or draw on a shared board, where it is stored and how to have it removed.",
};

const h2 = "text-lg font-semibold";

export default function PrivacyPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-8 px-4 py-12 leading-relaxed">
      <header className="flex flex-col gap-2">
        <h1 className="text-3xl font-semibold">Privacy</h1>
        <p className="text-muted">In effect from 28 December 2026. Neural Style is a student project at Near East University, not a company.</p>
      </header>
      <section className="flex flex-col gap-2">
        <h2 className={h2}>Photos you style</h2>
        <p>
          Photos are painted in your browser. If your browser can&rsquo;t run a style, the photo is sent to our server, painted there and sent
          back. Recent paintings are kept in this browser so you can reopen them. For guests they go when the tab closes.
        </p>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className={h2}>Videos and webcam</h2>
        <p>
          Webcam effects run in your browser. Uploaded videos are painted by our server when it has the painting models, and otherwise in your
          browser, without being sent anywhere. The page shows which one it used. The Live Stream option always sends video to our server when
          you turn it on. The last few videos you styled are also kept in this browser, so you can continue them.
        </p>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className={h2}>Your account</h2>
        <p>
          An account holds your name, email address and a scrambled form of your password. If you sign in with Google, we receive your name,
          email address and Google account number, never your Google password. Works that you save are stored with your account until you delete
          them. Anyone with a share link can see that work and your name.
        </p>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className={h2}>Shared boards</h2>
        <p>Everything on a board, and your pointer while you are there, is visible to everyone who can open it. Boards are kept so you can come back to them.</p>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className={h2}>Where it is kept</h2>
        <p>
          The site runs on Vercel and Render, and accounts are stored in a Supabase database in Ireland. We use no advertising and no
          tracking. The site keeps your sign-in and theme choice in your browser. Google loads its own sign-in button when you open the login window.
        </p>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className={h2}>Removing your data</h2>
        <p>
          Delete works from your gallery at any time. To remove your account, or to ask a question,{" "}
          <a className="underline" href={SUPPORT_URL}>
            open a request on our GitHub page
          </a>
          . Requests there are public, so leave out anything private.
        </p>
      </section>
      <nav aria-label="More pages" className="flex gap-4">
        {/* "/" is a rewrite to the static studio page, so a full navigation, not next/link */}
        <a href="/" className="underline">
          Studio
        </a>
        <Link href="/boards" className="underline">
          Boards
        </Link>
      </nav>
    </main>
  );
}
