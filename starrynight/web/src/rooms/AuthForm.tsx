"use client";

import type { SupabaseClient } from "@supabase/supabase-js";
import { useState } from "react";
import { card, field, primary } from "./ui";

/** Email and password sign-in for boards. On success the session listener shows the next screen. */
export function AuthForm({ supabase }: { supabase: SupabaseClient }) {
  const [mode, setMode] = useState<"in" | "up">("in");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  const submit = async () => {
    setBusy(true);
    setMessage(null);
    try {
      if (mode === "in") {
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (error) setMessage({ text: error.message, error: true });
      } else {
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: { data: { display_name: name.trim() }, emailRedirectTo: window.location.href },
        });
        if (error) setMessage({ text: error.message, error: true });
        else if (!data.session) setMessage({ text: "Check your email and open the link to finish.", error: false });
      }
    } catch {
      setMessage({ text: "The sign-in service didn't answer. Check your connection and try again.", error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className={`${card} max-w-sm`}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2 className="text-lg font-medium">{mode === "in" ? "Sign in to your boards" : "Create an account"}</h2>
      {mode === "up" && (
        <label className="flex flex-col gap-1 text-sm">
          Your name
          <input className={field} value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} autoComplete="name" />
        </label>
      )}
      <label className="flex flex-col gap-1 text-sm">
        Email
        <input className={field} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Password
        <input
          className={field}
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          minLength={mode === "up" ? 8 : undefined}
          autoComplete={mode === "in" ? "current-password" : "new-password"}
        />
      </label>
      {message && (
        <p role={message.error ? "alert" : "status"} className={`text-sm ${message.error ? "text-warn" : "text-ok"}`}>
          {message.text}
        </p>
      )}
      <button type="submit" className={primary} disabled={busy}>
        {mode === "in" ? "Sign in" : "Create account"}
      </button>
      <button
        type="button"
        className="self-start text-sm underline"
        onClick={() => {
          setMode(mode === "in" ? "up" : "in");
          setMessage(null);
        }}
      >
        {mode === "in" ? "Create an account" : "I already have an account"}
      </button>
    </form>
  );
}
