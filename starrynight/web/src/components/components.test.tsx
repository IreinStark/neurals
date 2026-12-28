import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { isSupabaseConfigured, requireSupabaseEnv } from "@/lib/env";
import { NewBoardButton } from "./NewBoardButton";
import { DjangoStatus } from "./ServiceStatus";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
afterEach(cleanup);

it("opens a new board or joins one by code", () => {
  render(<NewBoardButton />);
  fireEvent.click(screen.getByRole("button", { name: "New board" }));
  expect(push.mock.calls[0]![0]).toMatch(/^\/board\/[0-9a-f-]{36}$/);
  fireEvent.click(screen.getByRole("button", { name: "Join" }));
  expect(push).toHaveBeenCalledTimes(1); // an empty code goes nowhere
  fireEvent.change(screen.getByRole("textbox"), { target: { value: " Demo " } });
  fireEvent.click(screen.getByRole("button", { name: "Join" }));
  expect(push).toHaveBeenLastCalledWith("/board/demo");
});

it("shows whether Django answers", async () => {
  vi.stubGlobal("fetch", async () => new Response('{"status":"ok"}'));
  render(<DjangoStatus />);
  await screen.findByText("Reachable");
  cleanup();
  vi.stubGlobal("fetch", async () => Promise.reject(new Error("down")));
  render(<DjangoStatus />);
  await screen.findByText("Not reachable");
});

it("needs both Supabase settings", () => {
  const env = { supabaseUrl: "https://x.supabase.co", supabaseAnonKey: null, partykitHost: "", djangoUrl: "" };
  expect(isSupabaseConfigured(env)).toBe(false);
  expect(() => requireSupabaseEnv(env)).toThrow("not configured");
  expect(requireSupabaseEnv({ ...env, supabaseAnonKey: "k" })).toEqual({ url: "https://x.supabase.co", anonKey: "k" });
});
